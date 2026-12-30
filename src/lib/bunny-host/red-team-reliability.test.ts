import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HostContainment } from "./failure.server.ts";
import { startHost } from "./http.server.ts";
import { hostWithModels } from "./host-with-models.fixture.ts";
import { HostDatabase } from "./persistence.server.ts";
import { SkyDriveVault } from "./skydrive.server.ts";
import { SkyDiveEngine } from "./skydive.server.ts";
import { TaskStore } from "./ma4/task-store.server.ts";
import { CapabilityBus } from "../bunny-missions/capabilities/bus.server.ts";
import type { OrchTask } from "../orch/types.ts";

// Found by attacking Bunny on purpose: what each test names could happen before.
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const folder = () => mkdtempSync(join(tmpdir(), "bunny-red-rel-"));
const clean = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
const freePort = async () => { const s = createServer(); await new Promise<void>((done) => s.listen(0, "127.0.0.1", done)); const port = (s.address() as { port: number }).port; await new Promise((done) => s.close(done)); return port; };
const open = async (dir: string) => startHost({ dataDirectory: join(dir, "data"), root: dir, port: await freePort(), adapters: [] });
const full = () => Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 });

test("while nothing can be saved Bunny pauses, and then notes what ended and goes on by itself", { timeout: 20_000 }, async () => {
  let disk = "full"; const ended: string[] = [], exits: number[] = [];
  const host = new HostContainment({ persist: () => { if (disk === "full") throw full(); }, probe: () => { if (disk === "full") throw full(); }, exit: (code) => { exits.push(code); } });
  await host.contain(full(), "boundary", { owner: { subsystem: "task", taskId: "t" }, fail: () => { if (disk === "full") throw full(); ended.push("t"); } });
  await host.contain(full(), "unhandledRejection");
  assert.deepEqual([exits, host.snapshot().operationalState, host.allows("task")], [[], "degraded", false]); assert.match(host.snapshot().reason!, /goes on by itself/);
  await sleep(2_300); assert.equal(host.allows("task"), false, "still full");
  disk = "free"; await sleep(2_300);
  assert.deepEqual([ended, host.snapshot().operationalState, host.allows("task")], [["t"], "healthy", true]);
  // The fault of one part passes with the pause; a real one that comes during it stays.
  disk = "full"; await host.contain(full(), "boundary", { owner: { subsystem: "browser" }, failureClass: "SUBSYSTEM_FAILURE" });
  disk = "free"; await sleep(2_300); assert.equal(host.allows("browser"), true);
  host.pause(); host.degrade("noca", "broken"); await sleep(2_300); assert.deepEqual([host.allows("noca"), host.allows("task"), host.snapshot().reason], [false, true, "broken"]);
  await host.contain(new Error("a real bug"), "unhandledRejection"); await sleep(300); assert.deepEqual(exits, [70], "anything else still ends it");
});

test("a write that SQLite itself took back is not taken for a broken database", () => {
  const db = new HostDatabase(":memory:"), seen: boolean[] = []; db.onFailure = (_error, broken) => { seen.push(broken); };
  assert.throws(() => db.transaction(() => { db.db.exec("ROLLBACK"); throw full(); }), /full/); assert.deepEqual(seen, [false]); db.close();
});

test("a second Host does not take over the folder of a running one", { timeout: 30_000 }, async () => {
  const dir = folder(), first = await open(dir);
  try { await sleep(200); (globalThis as { gc?: () => void }).gc?.(); await assert.rejects(open(dir), /Another Bunny Host is already using/); } finally { await first.close(); }
  await (await open(dir)).close(); clean(dir);
});

test("damaged records are set aside and named, and Bunny still starts and shows everything else", { timeout: 40_000 }, async () => {
  const dir = folder(); await (await open(dir)).close();
  const db = new DatabaseSync(join(dir, "data", "host.sqlite"));
  const one = (table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  assert.ok(one("policies")); db.exec("INSERT INTO projects(id,record) VALUES('p-broken','{broken'); UPDATE policies SET record='{broken'"); db.close();
  const host = await open(dir);
  try {
    const state = await fetch(`http://127.0.0.1:${host.port}/state`, { headers: { authorization: `Bearer ${host.token}` } }); assert.equal(state.status, 200);
    const text = JSON.stringify(((await state.json()) as { events: unknown }).events); assert.match(text, /unreadable record\(s\) in projects/); assert.match(text, /in policies/);
  } finally { await host.close(); }
  const after = new DatabaseSync(join(dir, "data", "host.sqlite")); assert.ok(Number((after.prepare("SELECT COUNT(*) AS n FROM damaged_records").get() as { n: number }).n) >= 2, "kept"); after.close(); clean(dir);
});

test("a database of a newer Bunny is refused and left as it is", () => {
  const dir = folder(), path = join(dir, "host.sqlite"); new HostDatabase(path).close();
  let db = new DatabaseSync(path); db.exec("PRAGMA user_version=9"); db.close();
  assert.throws(() => new HostDatabase(path), /newer Bunny/);
  db = new DatabaseSync(path); assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 9); db.close(); clean(dir);
});

test("a damaged SkyDive or SkyDrive list is kept for recovery", () => {
  const dir = folder(), kept = (where: string, name: string) => readdirSync(where).some((file) => file.startsWith(`${name}.damaged-`));
  for (const text of ["", "null", '{"dives":[{"id":"x"']) {
    writeFileSync(join(dir, "skydive.json"), text); new SkyDiveEngine({ stateFile: join(dir, "skydive.json") } as never); assert.ok(kept(dir, "skydive.json"), JSON.stringify(text)); clean(dir); mkdirSync(dir);
  }
  const vault = new SkyDriveVault(join(dir, "vault")), meta = join(vault.root, ".skydrive"); writeFileSync(join(meta, "trash.json"), "null"); assert.deepEqual(vault.listTrash(), []); assert.ok(kept(meta, "trash.json")); assert.ok(existsSync(meta)); clean(dir);
});

test("screens get the newest tasks and every unfinished one, not all there ever were", () => {
  const db = new HostDatabase(":memory:"), put = db.db.prepare("INSERT INTO tasks VALUES(?,?)");
  for (let n = 0; n < 500; n++) put.run(`t${n}`, JSON.stringify({ id: `t${n}`, createdAt: n, state: n === 3 ? "waiting_for_approval" : "completed" } as Partial<OrchTask>));
  const ids = db.recentTasks().map((task) => task.id); assert.equal(ids.length, 301); assert.equal(ids[0], "t499"); assert.equal(ids.at(-1), "t3");
  // A decision that waits for the owner never slides out of view.
  put.run("open", JSON.stringify({ id: "open", createdAt: 1, state: "failed", reconciliation: { required: true } })); assert.ok(db.recentTasks().some((task) => task.id === "open")); db.close();
});

test("a task that was only queued when Bunny ended does not keep it from starting", { timeout: 30_000 }, async () => {
  const dir = folder(); await (await open(dir)).close();
  const db = new DatabaseSync(join(dir, "data", "host.sqlite")), put = db.prepare("INSERT INTO tasks VALUES(?,?)");
  put.run("q1", JSON.stringify({ id: "q1", createdAt: 1, state: "queued", prompt: "x", provider: "ollama", logs: [], decision: {} })); put.run("odd", JSON.stringify({ id: "odd", createdAt: 2, state: "running" }));
  db.exec("INSERT INTO missions SELECT 'm', state, created_at, updated_at, 'null' FROM (SELECT 'running' AS state, 1 AS created_at, 1 AS updated_at)"); db.close();
  const host = await open(dir);
  try { assert.deepEqual([host.manager.db.get("q1").state, host.missions.store.missions().length], ["failed", 0]); assert.match(host.manager.db.get("q1").error!, /Nothing of it ran/); } finally { await host.close(); }
  clean(dir);
});

test("finished work waits until it can be saved, and its result is kept", { timeout: 20_000 }, async () => {
  let disk = "full", tries = 0; const waiting: boolean[] = [], host = new HostContainment({ probe: () => { if (disk === "full") throw full(); }, waiting: (on) => { waiting.push(on); } });
  const saved = host.save(() => { tries++; if (disk === "full") throw full(); return "the answer"; });
  await sleep(300); assert.deepEqual([tries, host.allows("task")], [1, false], "one try, then it waits"); disk = "free";
  assert.equal(await saved, "the answer"); assert.deepEqual([tries, waiting, host.allows("task")], [2, [true, false], true]);
  await assert.rejects(host.save(() => { throw new Error("a real bug"); }), /real bug/);
});

test("a full disk while a Mission or a persistent task notes something is a pause, not the end", () => {
  const exits: number[] = [], containment = new HostContainment({ probe: () => { throw full(); }, exit: (code) => { exits.push(code); } });
  const bus = new CapabilityBus({} as never, {} as never, "/x", () => { throw full(); }, containment);
  assert.throws(() => bus.emit("a", "b", null), /full/); assert.deepEqual([exits, containment.fatalExit, containment.allows("task")], [[], null, false]);
  const db = new HostDatabase(":memory:"), store = new TaskStore(db) as unknown as { tx(work: () => void): void };
  assert.throws(() => store.tx(() => { db.db.exec("ROLLBACK"); throw full(); }), (error: Error) => !(error instanceof AggregateError)); db.close();
});

/** Another program holds the database of this Host. */
const hold = (host: { directory: string }) => { const db = new DatabaseSync(join(host.directory, "host.sqlite")); db.exec("BEGIN IMMEDIATE"); return () => { db.exec("ROLLBACK"); db.close(); }; };

test("while nothing can be saved Stop of an Agent ends its work at once, and nothing of it goes on afterwards", { timeout: 60_000 }, async () => {
  const host = await hostWithModels(() => ({ need: "answer", category: null }));
  try {
    const model = { role: "Writer", objective: "Write a poem", executor: { kind: "model" }, providers: ["ollama"] };
    await host.ok("agent.create", { name: "Ann", role: "Helper", objective: "Write a poem", steps: [model, { ...model, dependsOn: [0] }] });
    const agent = (await host.state()).agents.agents[0]; await host.ok("mission.approve", { id: agent.missionId });
    const run = await host.until("the model", () => host.launched[0]);
    let ended = false; const finish = run.finish; run.finish = (result) => finish(result);
    const session = (host.manager as unknown as { sessions: Map<string, { stop(): Promise<void> }> }).sessions.get(run.task.id)!, stop = session.stop.bind(session);
    session.stop = async () => { ended = true; return stop(); };
    const free = hold(host); const answer = host.command("agent.stop", { id: agent.id });
    await host.until("the end of the model", () => ended); free();
    assert.equal((await answer).status, 200); await sleep(1_000);
    const state = await host.state(); assert.deepEqual([host.launched.length, state.agents.agents[0].state, host.missions.store.mission(agent.missionId).state], [1, "STOPPED", "stopped"]);
  } finally { await host.close(); }
});

test("a finished answer is not lost when its time limit passes while it waits to be saved", { timeout: 60_000 }, async () => {
  const host = await hostWithModels(() => ({ need: "answer", category: null })), containment = (host.manager as unknown as { containment: HostContainment }).containment, probe = containment.options.probe!;
  try {
    const { task } = await host.ok("submit", { prompt: "Write a poem", mode: "balanced", constraints: { maxRuntimeMs: 1_500 } }); await host.command("approve", { id: task.id });
    const run = await host.until("the model", () => host.launched[0]);
    containment.options.probe = () => { throw full(); }; run.finish({ ok: true, output: "the poem" }); await sleep(2_500); containment.options.probe = probe;
    const done = await host.until("the end", async () => { const now = (host.manager as unknown as { db: { get(id: string): OrchTask } }).db.get(task.id); return ["completed", "failed", "stopped"].includes(now.state) && now; });
    assert.deepEqual([done.state, done.output], ["completed", "the poem"]);
  } finally { containment.options.probe = probe; await host.close(); }
});

test("what goes wrong while Bunny quits is told, and only what can no longer be noted is not", async () => {
  const exits: number[] = [], host = new HostContainment({ exit: (code) => { exits.push(code); } }), background = (subsystem: string, fatal: boolean) => host.background({ subsystem }, async () => { throw new Error("database is not open"); }, fatal ? undefined : () => { throw new Error("database is not open"); }, fatal ? "HOST_FATAL" : "OPERATION_FAILURE");
  await host.lastWords(); background("tasks", false); await sleep(50); assert.deepEqual([exits, host.fatalExit], [[], null]);
  background("shutdown", true); await sleep(50); assert.ok(host.fatalExit, "a fault of the quitting itself ends Bunny as a fault");
});
