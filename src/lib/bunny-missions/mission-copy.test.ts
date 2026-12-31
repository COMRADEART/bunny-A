import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { providerBase } from "../bunny-host/adapters.server.ts";
import type { AdapterResult } from "../bunny-host/contracts.ts";
import { TaskManager } from "../bunny-host/manager.server.ts";
import { ModelCapabilityRegistry } from "../bunny-host/model-capability.server.ts";
import { HostDatabase } from "../bunny-host/persistence.server.ts";
import type { OrchTask } from "../orch/types.ts";
import { FilesystemCapability, GitCapability, TerminalCapability } from "./capabilities/local.server.ts";
import { MissionManager } from "./manager.server.ts";
import { copyHome } from "./private-copy.server.ts";

const mac = { skip: process.platform === "darwin" ? false : "private copies are made on a Mac" };
const git = (cwd: string, ...args: string[]) => execFileSync("/usr/bin/git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const until = async (check: () => boolean, label: string) => { const start = Date.now(); while (!check()) { if (Date.now() - start > 6_000) throw new Error(`Timed out waiting for ${label}`); await new Promise((r) => setTimeout(r, 10)); } };
type Launched = { task: OrchTask; finish: (result: AdapterResult) => void };

async function setup() {
  // Not in a temporary folder, which may be written from inside the fence, nor in a repository, where Bunny keeps no data.
  const dir = realpathSync(mkdtempSync(join(homedir(), ".tmp-fence-"))), data = process.env.BUNNY_HOST_DATA_DIRECTORY;
  process.env.BUNNY_HOST_DATA_DIRECTORY = dir;
  const root = join(dir, "project"), launched: Launched[] = [];
  mkdirSync(root); writeFileSync(join(root, "a.txt"), "old\n"); writeFileSync(join(root, ".gitignore"), "dist/\n");
  git(root, "init", "-q", "-b", "main"); git(root, "add", "-A"); git(root, "commit", "-qm", "first");
  const db = new HostDatabase(join(dir, "host.sqlite"));
  const adapter = { id: "claude" as const, detect: async () => ({ ...providerBase("claude"), installed: true, authenticated: true, availability: "ready" as const, capabilities: ["filesystem", "terminal", "text"] as never }),
    launch: (task: OrchTask) => { let finish!: (result: AdapterResult) => void; const done = new Promise<AdapterResult>((resolve) => (finish = resolve)); launched.push({ task, finish }); return { done, stop: async () => finish({ ok: false, output: "", stopped: true }) }; } };
  const tasks = new TaskManager(db, root, [adapter], { modelRegistry: new ModelCapabilityRegistry(db, { availableProviders: () => [] }) });
  await tasks.discover();
  const open = () => new MissionManager(tasks, { dataDirectory: dir, adapters: [new FilesystemCapability(), new TerminalCapability(), new GitCapability(dir)] });
  const missions = open(); missions.configure({ enabled: true }, "test"); await missions.bus.refreshHealth();
  const start = async (steps: unknown[]) => { const made = missions.create({ objective: "change the project", mode: "fast", origin: "workstation", steps }); missions.approve(made.id, "workstation"); return made.id; };
  const turn = async (n: number) => { await until(() => launched.length >= n, `agent ${n}`); return launched[n - 1]!; };
  return { dir, root, db, missions, launched, start, turn, tasks, read: (name: string) => readFileSync(join(root, name), "utf8"), state: (id: string) => missions.mission(id).state,
    clean: async () => { await missions.close(); try { db.close(); } catch { /* closed */ } if (data === undefined) delete process.env.BUNNY_HOST_DATA_DIRECTORY; else process.env.BUNNY_HOST_DATA_DIRECTORY = data; rmSync(dir, { recursive: true, force: true }); } };
}
const agent = (role: string, more: Record<string, unknown> = {}) => ({ role, objective: `${role} the project`, dependsOn: [], executor: { kind: "model" }, access: "write", ...more });
const done = { ok: true, output: "done" };

test("agents share one private copy; the owner's folder changes once, after the checks", mac, async () => {
  const at = await setup();
  try {
    const id = await at.start([agent("Builder", { verification: [{ kind: "git_diff_nonempty" }, { kind: "file_exists", path: "b.txt" }] }), agent("Reviewer", { access: "read", dependsOn: [0] })]);
    const first = await at.turn(1), copy = first.task.cwd!;
    assert.ok(copy.startsWith(join(at.dir, "copies"))); assert.match(first.task.prompt, new RegExp(`private copy of ${at.root}`));
    // What an agent sets up there must not run when Bunny itself asks Git for the changes.
    git(copy, "config", "core.fsmonitor", `touch ${join(copy, "asked")}; touch ${join(at.root, "ran")}; false`);
    writeFileSync(join(copy, "a.txt"), "new\n"); writeFileSync(join(copy, "b.txt"), "b\n"); mkdirSync(join(copy, "dist")); writeFileSync(join(copy, "dist/x"), "x");
    first.finish(done);
    const second = await at.turn(2);
    assert.equal(second.task.cwd, copy); assert.equal(at.read("a.txt"), "old\n"); assert.equal(existsSync(join(at.root, "b.txt")), false); assert.equal(existsSync(join(at.root, "ran")), false); assert.ok(existsSync(join(copy, "asked")), "it was started, behind the fence"); rmSync(join(copy, "asked"));
    second.finish(done);
    await until(() => at.state(id) === "completed", "the end");
    assert.equal(at.read("a.txt"), "new\n"); assert.equal(at.read("b.txt"), "b\n");
    const mission = at.missions.mission(id);
    assert.equal(mission.copy?.state, "returned"); assert.match(mission.result!.summary, /Brought 2 files into your folder: a\.txt, b\.txt\. Nothing was committed\..*dist\//);
    assert.equal(git(at.root, "log", "--format=%s"), "first"); assert.deepEqual(at.missions.store.locks(), []);
    assert.ok(existsSync(join(copy, "dist/x")), "kept, because something stayed behind");
  } finally { await at.clean(); }
});

test("a conflict holds everything back; Retry brings it in, even when the approval has run out", mac, async () => {
  const at = await setup();
  try {
    const id = await at.start([agent("Builder")]), { task, finish } = await at.turn(1);
    writeFileSync(join(task.cwd!, "a.txt"), "agent\n"); writeFileSync(join(task.cwd!, "b.txt"), "b\n"); writeFileSync(join(at.root, "a.txt"), "owner\n");
    finish(done);
    await until(() => at.state(id) === "waiting_for_user", "the question");
    assert.match(at.missions.mission(id).copy!.note!, /not in your folder yet: you changed a file .*a\.txt/); assert.equal(at.read("a.txt"), "owner\n"); assert.equal(existsSync(join(at.root, "b.txt")), false);
    const envelope = at.missions.store.authorization(at.missions.mission(id).authorizationId!)!; at.missions.store.saveAuthorization({ ...envelope, expiresAt: 1 });
    writeFileSync(join(task.cwd!, "a.txt"), "owner\n"); at.missions.retry(id, "workstation");
    await until(() => at.state(id) === "completed", "the end");
    assert.equal(at.read("b.txt"), "b\n"); assert.equal(at.launched.length, 1, "no agent worked again"); await until(() => !existsSync(copyHome(at.dir, id)), "the copy to go");
  } finally { await at.clean(); }
});

test("a stopped or failed Mission leaves the owner's folder as it was and says where the work is", mac, async () => {
  const at = await setup();
  try {
    const id = await at.start([agent("Builder")]), { task } = await at.turn(1); writeFileSync(join(task.cwd!, "a.txt"), "half\n");
    await at.missions.stop(id, "workstation");
    assert.equal(at.read("a.txt"), "old\n"); assert.equal(readFileSync(join(task.cwd!, "a.txt"), "utf8"), "half\n");
    assert.ok(at.db.recentEvents().some((event) => event.type === "mission.stopped" && /Your folder was not changed; the work so far stays in/.test(JSON.stringify(event))));
  } finally { await at.clean(); }
});

test("work that needs the owner's own folder or repository goes there, as before", mac, async () => {
  const at = await setup();
  try {
    for (const steps of [
      [agent("Reader", { access: "read" })],
      [agent("Builder"), { role: "Committer", objective: "commit", dependsOn: [0], executor: { kind: "capability", action: "git.commit", params: { message: "x" } } }],
      [agent("Builder", { verification: [{ kind: "file_exists", path: join(at.root, "a.txt") }] })],
    ]) {
      const before = at.launched.length, id = await at.start(steps), { task } = await at.turn(before + 1);
      assert.equal(task.cwd, at.root); assert.equal(at.missions.mission(id).copy, undefined);
      await at.missions.stop(id, "workstation");
    }
  } finally { await at.clean(); }
});

test("a worker uses the copy of the Mission it works for", mac, async () => {
  const at = await setup();
  try {
    const parent = await at.start([agent("Builder")]), first = await at.turn(1);
    at.missions.missionParent = (id) => (id === parent ? null : parent);
    let open = 1; at.missions.missionDelegated = (id) => ({ open: id === parent ? open : 0, verified: 0, unverified: 0 });
    writeFileSync(join(first.task.cwd!, "a.txt"), "parent\n"); first.finish(done);
    const child = await at.start([agent("Helper")]), second = await at.turn(2);
    assert.equal(second.task.cwd, first.task.cwd); assert.equal(readFileSync(join(second.task.cwd!, "a.txt"), "utf8"), "parent\n");
    writeFileSync(join(second.task.cwd!, "c.txt"), "child\n"); second.finish(done);
    await until(() => at.state(child) === "completed", "the worker"); assert.equal(existsSync(join(at.root, "c.txt")), false, "the parent brings it back");
    open = 0; at.missions.schedule(parent);
    await until(() => at.state(parent) === "completed", "the parent"); assert.equal(at.read("a.txt") + at.read("c.txt"), "parent\nchild\n");
  } finally { await at.clean(); }
});

test("a new plan after a conflict still brings the work back, and Stop waits for files on their way", mac, async () => {
  const at = await setup();
  try {
    const id = await at.start([agent("Builder")]), { task, finish } = await at.turn(1);
    writeFileSync(join(task.cwd!, "a.txt"), "agent\n"); writeFileSync(join(at.root, "a.txt"), "owner\n"); finish(done);
    await until(() => at.state(id) === "waiting_for_user", "the conflict");
    await at.missions.replan(id, "workstation", [agent("Fixer")]); at.missions.approve(id, "workstation");
    const second = await at.turn(2); assert.equal(second.task.cwd, task.cwd);
    writeFileSync(join(task.cwd!, "a.txt"), "owner\n"); for (let i = 0; i < 400; i++) writeFileSync(join(task.cwd!, `n${i}.txt`), "n");
    second.finish(done);
    await until(() => existsSync(join(at.root, "n0.txt")), "the first file");
    await assert.rejects(at.missions.stop(id, "workstation"), /already ended/);
    assert.equal(at.state(id), "completed"); assert.equal(at.read("n399.txt"), "n"); assert.match(at.missions.mission(id).result!.summary, /whole list/);
  } finally { await at.clean(); }
});

test("a worker that comes during the return waits, and works in the copy before anything arrives", mac, async () => {
  const at = await setup();
  try {
    const id = await at.start([agent("Builder")]), { task, finish } = await at.turn(1); let open = 0, child = "";
    for (let i = 0; i < 1500; i++) writeFileSync(join(task.cwd!, `n${i}.txt`), `${i}`);
    at.missions.missionParent = (one) => (one === child ? id : null); at.missions.missionDelegated = ((one: string) => ({ open: one === id ? open : 0 })) as never;
    finish(done); await until(() => existsSync(join(copyHome(at.dir, id), "frozen")), "the return");
    open = 1; const plan = at.missions.create({ objective: "Help", mode: "fast", origin: "workstation" } as never); child = plan.id;
    await until(() => !at.missions.returning.has(id), "the return to give way"); assert.equal(existsSync(join(at.root, "n0.txt")), false); assert.equal(at.state(id), "running");
    assert.ok(existsSync(join(task.cwd!, "n0.txt")), "the copy is in its place for the worker");
    open = 0; at.missions.schedule(id); await until(() => at.state(id) === "completed", "the end"); assert.equal(at.read("n1499.txt"), "1499");
  } finally { await at.clean(); }
});

test("a worker approved for the copy never works in the owner's folder instead", mac, async () => {
  const at = await setup();
  try {
    const id = await at.start([agent("Builder")]), first = await at.turn(1); let child = "";
    for (let i = 0; i < 2500; i++) writeFileSync(join(first.task.cwd!, `n${i}.txt`), `${i}`);
    at.missions.missionParent = (one) => (one === id ? null : id);
    first.finish(done); await until(() => at.missions.arriving.has(id), "the first file");
    // The Host refuses such a worker; this one got past it.
    child = await at.start([agent("Helper")]); await until(() => at.state(child) === "waiting_for_user", "the refusal");
    assert.equal(at.launched.length, 1, "it never began"); assert.match(at.missions.store.steps(child)[0]!.failure!.detail, /already on its way into your folder/);
    await until(() => at.state(id) === "completed", "the parent"); assert.equal(at.read("n2499.txt"), "2499");
  } finally { await at.clean(); }
});

test("a return that gives way to a worker goes on by itself when that worker has ended meanwhile", mac, async () => {
  const at = await setup();
  try {
    const id = await at.start([agent("Builder")]), { task, finish } = await at.turn(1); let asked = 0;
    writeFileSync(join(task.cwd!, "b.txt"), "b"); at.missions.missionDelegated = (() => ({ open: at.missions.returning.has(id) && asked++ === 0 ? 1 : 0 })) as never;
    finish(done); await until(() => at.state(id) === "completed", "the end"); assert.ok(asked > 1, "it gave way once"); assert.equal(at.read("b.txt"), "b");
  } finally { await at.clean(); }
});

test("a worker is approved only while its Mission's copy is in use", mac, async () => {
  const at = await setup();
  try {
    const create = (role: string) => at.missions.create({ objective: "change the project", mode: "fast", origin: "workstation", steps: [agent(role)] }).id;
    const id = create("Builder"), child = create("Helper"), late = create("Helper"); at.missions.missionParent = (one) => (one === id ? null : id);
    assert.throws(() => at.missions.approve(child, "workstation"), /Start the Mission first/); assert.equal(at.state(child), "waiting_for_approval", "it can still be approved later");
    at.missions.approve(id, "workstation"); const first = await at.turn(1); at.missions.approve(child, "workstation");
    writeFileSync(join(first.task.cwd!, "b.txt"), "b"); first.finish(done);
    await until(() => at.launched.length === 2 || at.state(id) === "completed", "the next");
    await until(() => at.state(id) === "completed", "the end");
    assert.ok(at.launched.slice(1).every(({ task }) => task.cwd === first.task.cwd), "never in the owner's folder");
    assert.throws(() => at.missions.approve(late, "workstation"), /already on its way/);
  } finally { await at.clean(); }
});
