import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Runs, RunStore, UncertainStep, type Recipe, type RunRecord } from "./runs.server.ts";

type Job = RunRecord & { note: string; result?: string };
const tick = () => new Promise((done) => setTimeout(done, 5));
const job = (id: string, status = "queued", createdAt = 1): Job => ({ id, status, createdAt, note: "" });
function kind(more: Partial<Recipe<Job>> = {}): Recipe<Job> {
  return {
    kind: "job", states: { planned: "planned", queued: "queued", running: "running", paused: "paused", completed: "completed", failed: "failed", stopped: "stopped", interrupted: "interrupted" },
    atOnce: 1, kept: 10, restart: () => undefined, valid: (row) => typeof row.note === "string",
    work: async (row) => { row.status = "completed"; }, failed: (row, error) => { row.status = "failed"; row.note = (error as Error).message; }, check: () => null, ...more,
  };
}
const memory = () => new RunStore(new DatabaseSync(":memory:"));

test("runs of a kind work so many at once, the longest waiting first, and each change of state is written down", async () => {
  const store = memory(), order: string[] = [], open: (() => void)[] = [];
  const runs = new Runs(store, kind({ atOnce: 2, work: async (row) => { order.push(row.id); await new Promise<void>((done) => open.push(done)); row.status = "completed"; } }));
  for (const id of ["a", "b", "c", "d"]) runs.add(job(id, "queued", order.length + 1));
  await tick(); assert.deepEqual(order, ["a", "b"]);
  open[0]!(); await tick(); assert.deepEqual(order, ["a", "b", "c"]);
  for (const done of open) done(); await tick(); open.at(-1)!(); await tick();
  assert.deepEqual(runs.list().map((row) => [row.id, row.status]), [["d", "completed"], ["c", "completed"], ["b", "completed"], ["a", "completed"]]);
  assert.deepEqual(store.changes("a").map((row) => [row.from, row.to]), [[null, "queued"], ["queued", "running"], ["running", "completed"]]);
});

test("a change of state that is not allowed is refused and nothing is saved", () => {
  const store = memory(), runs = new Runs(store, kind()), row = runs.add(job("a", "planned"));
  assert.throws(() => runs.change(row, { status: "completed" }), /planned cannot become completed/);
  assert.deepEqual([row.status, store.rows("job")[0]!.state], ["planned", "planned"]);
  assert.throws(() => runs.change(row, { status: "flying" }), /no status of a job/);
});

test("Stop returns when the work has ended, and what the work says afterwards does not count", async () => {
  let ended = false; const told: string[] = [];
  const runs = new Runs(memory(), kind({ ended: (row) => { told.push(row.id); }, work: (_row, { signal }) => new Promise((_, fail) => signal.addEventListener("abort", () => setTimeout(() => { ended = true; fail(new Error("cut off")); }, 20))) }));
  const row = runs.add(job("a")); await tick();
  row.status = "stopped"; await runs.halt("a");
  assert.deepEqual([ended, row.status, row.note, told], [true, "stopped", "", []]);
});

test("a result is checked before it counts as completed", async () => {
  const runs = new Runs(memory(), kind({ check: (row) => (row.result ? null : "There is no result.") }));
  const empty = runs.add(job("a")); await tick();
  assert.deepEqual([empty.status, empty.note], ["failed", "There is no result."]);
});

test("after a restart a run goes on without repeating finished steps, or says that it was interrupted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-runs-")), open = () => new RunStore(new DatabaseSync(join(dir, "runs.sqlite")));
  try {
    const did: string[] = []; let hang = true;
    const work: Recipe<Job>["work"] = async (row, { step, signal }) => {
      const first = await step("first", "read_only", () => { did.push("first"); return { n: 7 }; });
      await step("second", "idempotent", async () => { did.push("second"); if (hang) await new Promise((_, fail) => signal.addEventListener("abort", () => fail(signal.reason))); });
      row.result = String(first.n); row.status = "completed";
    };
    const before = new Runs(open(), kind({ work })); before.add(job("a")); await tick(); await before.close();
    assert.deepEqual([did, before.get("a")!.status], [["first", "second"], "running"]);
    hang = false;
    const store = open(), after = new Runs(store, kind({ work }));
    await tick(); assert.equal(did.length, 2, "nothing works before the Host says so");
    after.next(); await tick();
    assert.deepEqual([did, after.get("a")!.status, after.get("a")!.result], [["first", "second", "second"], "completed", "7"]);
    assert.deepEqual(store.receipts.of("a").map((row) => [row.stepId, row.state, row.attempts]), [["first", "succeeded", 1], ["second", "succeeded", 2]]);

    const other = new Runs(open(), kind({ kind: "other", work: () => new Promise(() => undefined) })); other.add(job("b")); await tick();
    const told = new Runs(open(), kind({ kind: "other", restart: (row) => { row.status = "interrupted"; } }));
    assert.equal(told.get("b")!.status, "interrupted");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a step that cannot be taken back is never done twice when nobody knows whether it happened", async () => {
  const store = memory(); let sent = 0, cut = true;
  const work: Recipe<Job>["work"] = async (row, { step, signal }) => { await step("send", "irreversible", async () => { sent++; if (cut) await new Promise((_, fail) => signal.addEventListener("abort", () => fail(signal.reason))); }); row.status = "completed"; };
  const first = new Runs(store, kind({ work })); first.add(job("a")); await tick(); await first.close();
  cut = false;
  let why: unknown; const second = new Runs(store, kind({ work, failed: (row, error) => { why = error; row.status = "paused"; } })); second.next(); await tick();
  assert.equal(sent, 1); assert.ok(why instanceof UncertainStep); assert.equal(second.get("a")!.status, "paused");
});

test("a full disk does not lose the end of a run, and a start that cannot be saved changes nothing", async () => {
  const store = memory(); let full = false; const save = store.save.bind(store);
  store.save = (...given) => { if (full) throw Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 }); save(...given); };
  const runs = new Runs(store, kind()), row = runs.add(job("a", "planned"));
  full = true;
  assert.throws(() => runs.change(row, { status: "queued" }), /full/); assert.equal(row.status, "planned");
  assert.throws(() => runs.add(job("b")), /full/); assert.equal(runs.list().length, 1);
});

test("finished runs make room, and what goes with them goes too; unfinished ones stay", () => {
  const store = memory(), gone: string[] = [], runs = new Runs(store, kind({ kept: 2, removed: (row) => { gone.push(row.id); } }));
  runs.add(job("old", "completed")); runs.add(job("waiting", "paused")); runs.add(job("c", "completed")); runs.add(job("d", "completed"));
  assert.deepEqual([gone, runs.list().map((row) => row.id)], [["old"], ["d", "c", "waiting"]]);
  assert.equal(store.changes("old").length, 0);
});

test("the file of an older Bunny is taken over once; damaged entries and files are kept aside", () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-runs-")), file = join(dir, "jobs.json"), read = (parsed: Record<string, unknown>) => { if (!Array.isArray(parsed.jobs)) throw new Error("no jobs"); return { records: parsed.jobs as Job[] }; };
  try {
    const store = memory();
    writeFileSync(file, JSON.stringify({ jobs: [job("new", "completed", 2), { id: "broken", status: "completed" }, job("cut", "running", 1)] }));
    const runs = new Runs(store, kind({ restart: (row) => { row.status = "interrupted"; } })); runs.importFile(file, read);
    assert.deepEqual(runs.list().map((row) => [row.id, row.status]), [["new", "completed"], ["cut", "interrupted"]]);
    assert.ok(!existsSync(file) && existsSync(`${file}.imported`)); assert.equal(readdirSync(dir).filter((name) => name.includes(".damaged-")).length, 1);
    assert.deepEqual(new Runs(store, kind()).list().map((row) => row.id), ["new", "cut"]);
    writeFileSync(file, "{broken"); runs.importFile(file, read);
    assert.equal(runs.list().length, 2); assert.equal(readdirSync(dir).filter((name) => name.includes(".damaged-")).length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const full = (store: RunStore) => { const save = store.save.bind(store), disk = { full: false }; store.save = (...given) => { if (disk.full) throw Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 }); save(...given); }; return disk; };

test("a Stop that could not be saved is saved later, at the latest when the Host closes", async () => {
  const store = memory(), disk = full(store), runs = new Runs(store, kind({ work: () => new Promise(() => undefined) }));
  runs.add(job("busy")); const row = runs.add(job("waits", "queued", 2));
  disk.full = true; row.status = "stopped"; assert.throws(() => runs.save(row), /full/);
  disk.full = false; await runs.close(1);
  assert.equal(store.rows("job").find((one) => one.id === "waits")!.state, "stopped");
});

test("news that could not be saved is dropped when the owner lets the run go on before that", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settled = () => new Promise((done) => setImmediate(() => setImmediate(done))), store = memory(), disk = full(store), told: string[] = []; let fail = true;
  const runs = new Runs(store, kind({ ended: (row) => { told.push(row.status); }, failed: (row) => { row.status = "paused"; }, work: async (_row, { signal }) => { if (fail) { disk.full = true; throw new Error("no room"); } await new Promise((_, stop) => signal.addEventListener("abort", () => stop(signal.reason))); } }));
  const row = runs.add(job("a")); await settled(); assert.equal(row.status, "paused");
  disk.full = fail = false; row.status = "queued"; runs.save(row); runs.next(); await settled();
  t.mock.timers.tick(6_000); await settled();
  assert.deepEqual([told, row.status], [[], "running"]); t.mock.timers.reset(); await runs.close();
});

test("a full disk at the first start keeps the old file and shows its runs; rows this version does not know are left out", () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-runs-")), file = join(dir, "jobs.json"), read = (parsed: Record<string, unknown>) => ({ records: parsed.jobs as Job[] });
  try {
    const { createdAt: _none, ...undated } = job("undated", "completed");
    writeFileSync(file, JSON.stringify({ jobs: [job("a", "paused"), undated] }));
    const store = memory(), disk = full(store), first = new Runs(store, kind()); disk.full = true; first.importFile(file, read);
    assert.deepEqual([first.list().map((row) => row.id), existsSync(file)], [["a"], true]);
    disk.full = false; const second = new Runs(store, kind()); second.importFile(file, read);
    assert.deepEqual([second.list().map((row) => row.id), existsSync(file)], [["a"], false]);
    store.save("job", { ...job("later"), status: "flying" }, null, "queued");
    assert.deepEqual(new Runs(store, kind()).list().map((row) => row.id), ["a"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("where a recipe says so, work that ignores Stop does not hold up the next run", async () => {
  for (const stoppedFreesPlace of [true, false]) {
    const began: string[] = [], runs = new Runs(memory(), kind({ stoppedFreesPlace, work: (row) => { began.push(row.id); return new Promise(() => undefined); } }));
    const row = runs.add(job("deaf")); row.status = "stopped"; void runs.halt("deaf"); runs.add(job("next", "queued", 2)); await tick();
    assert.deepEqual(began, stoppedFreesPlace ? ["deaf", "next"] : ["deaf"]);
  }
});

test("a run the owner lets go on while the disk is full begins once that can be saved", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settled = () => new Promise((done) => setImmediate(() => setImmediate(done))), store = memory(), disk = full(store), began: string[] = [];
  const runs = new Runs(store, kind({ work: async (row) => { began.push(row.id); row.status = "completed"; } }));
  const row = runs.add(job("a", "paused"));
  disk.full = true; row.status = "queued"; assert.throws(() => runs.save(row), /full/);
  runs.next(); await settled(); assert.deepEqual([began, row.status], [[], "queued"]);
  disk.full = false; t.mock.timers.tick(6_000); await settled();
  assert.deepEqual([began, row.status], [["a"], "completed"]);
  t.mock.timers.reset(); await runs.close();
});
