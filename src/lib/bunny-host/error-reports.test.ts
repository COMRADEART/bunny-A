import { RunStore } from "./runs.server.ts";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { HostEvent } from "./contracts.ts";
import { ErrorReports, readReports, runningVersion, whatFor, wordsOf, type ErrorReport, type Found, type WorkSources } from "./error-reports.server.ts";
import { abilityWords, goalWords, isAbility, planWords, stepWords, taskWords } from "./error-own-words.ts";
import { CommandRefusedError, HostContainment, HostUnavailableError, registerDiagnosticSecret, safeError, type FailureIncident } from "./failure.server.ts";
import { GoalEngine, type GoalDeps } from "./goal-run.server.ts";
import { hostWithModels, type Body } from "./host-with-models.fixture.ts";
import { streamLocalChat } from "./ollama-local.server.ts";
import type { OrchTask } from "../orch/types.ts";
import type { Mission, MissionStep } from "../bunny-missions/types.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url)).replace(/[/\\]$/, "");
/** There every stop is a hard one, and files have no rights like 0600. */
const windows = process.platform === "win32";
const wait = (ms = 20) => new Promise<void>((done) => setTimeout(done, ms));
async function until<T>(what: string, read: () => T | undefined | false | null | Promise<T | undefined | false | null>): Promise<T> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value; await wait(20); }
  throw new Error(`Never happened: ${what}`);
}

/** A list in a folder of its own, with a clock and a version that the test sets. */
function rig() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bunny-errors-")));
  const clock = { now: 1_800_000_000_000, uptime: 900_000 }, version = { now: "v1" }, news: string[] = [];
  const file = join(dir, "logs", "error-reports.json"), mark = join(dir, "runtime", "host-running.json");
  const open = (listen = true) => {
    const reports = new ErrorReports({ diagnostics: join(dir, "logs"), runtime: join(dir, "runtime"), now: () => clock.now, uptime: () => clock.uptime, version: () => version.now });
    if (listen) reports.attach((what) => news.push(what));
    return reports;
  };
  const failed = (why: string, more: Partial<Found> = {}): Found => ({ kind: "command_failed", what: "Approving a mission", where: "mission.approve", why, ...more });
  return { dir, file, mark, clock, version, news, open, failed, onDisk: () => readReports(file).reports, clean: () => { chmodSync(dir, 0o700); rmSync(dir, { recursive: true, force: true }); } };
}
const incident = (error: Partial<FailureIncident["error"]>, owner: FailureIncident["owner"] = { subsystem: "http-command", action: "mission.approve" }): FailureIncident => ({ at: 0, instanceId: "i", owner, source: "boundary", failureClass: "OPERATION_FAILURE", action: "CONTINUE", error: { name: "Error", message: "", ...error } });

test("the same error is one report that counts, whatever its numbers, ids and folders are; another reason is another report", () => {
  const r = rig();
  try {
    const reports = r.open();
    const first = reports.record(r.failed("4 missions are active in /Users/someone/a.txt (id 3f2a9c1e-0b7d-4a51-9e0f-aa11bb22cc33)"))!;
    r.clock.now += 5_000; r.version.now = "v2";
    const again = reports.record(r.failed("12 missions are active in /Users/another/folder/b.txt (id 77aa9c1e-1b7d-4a51-9e0f-aa11bb22cc44)"))!;
    assert.equal(again.id, first.id);
    assert.match(first.id, /^er-[0-9a-f]{12}$/);
    assert.deepEqual([again.count, again.firstAt, again.lastAt, again.version, again.lastVersion], [2, 1_800_000_000_000, 1_800_000_005_000, "v1", "v2"]);
    for (const other of [r.failed("The mission is gone"), r.failed("4 missions are active in /Users/someone/a.txt (id 3f2a9c1e-0b7d-4a51-9e0f-aa11bb22cc33)", { where: "mission.start" }), r.failed("4 missions are active in /Users/someone/a.txt (id 3f2a9c1e-0b7d-4a51-9e0f-aa11bb22cc33)", { kind: "work_failed" })]) reports.record(other);
    const { open, reports: all } = reports.list();
    assert.deepEqual([open, all.length], [4, 4], "kind, place and reason tell errors apart");
    assert.deepEqual(Object.keys(all[0]!).sort(), ["count", "firstAt", "fixedAt", "id", "kind", "lastAt", "lastVersion", "reopened", "stack", "status", "version", "what", "where", "why"]);
  } finally { r.clean(); }
});

test("an error that comes again after it was fixed is open again and is told once; a repetition is not told", () => {
  const r = rig();
  try {
    const reports = r.open();
    const { id } = reports.record(r.failed("No room"))!;
    reports.record(r.failed("No room"));
    assert.deepEqual(r.news, ["Approving a mission"], "told once, with nothing but what it was");
    const fixed = reports.fixed(id);
    assert.deepEqual([fixed.status, fixed.fixedAt, reports.list().open], ["fixed", r.clock.now, 0]);
    r.clock.now += 60_000;
    reports.record(r.failed("No room"));
    const back = reports.record(r.failed("No room"))!;
    assert.deepEqual([back.status, back.fixedAt, back.reopened, back.count], ["open", null, 1, 4]);
    assert.equal(r.news.length, 2, "one event for coming back");
    reports.fixed(id);
    const opened = reports.reopen(id);
    assert.deepEqual([opened.status, opened.fixedAt, opened.reopened, r.news.length], ["open", null, 1, 2], "opened by the owner, not by an error");
    reports.fixed(id);
    assert.equal(reports.clearFixed(), 1);
    assert.deepEqual(reports.list(), { open: 0, reports: [] });
    for (const gone of [() => reports.fixed(id), () => reports.reopen(id), () => reports.fixed("../../x")]) assert.throws(gone, CommandRefusedError);
  } finally { r.clean(); }
});

test("what was told is not told again by the next Host, also when this one is killed in the next moment", () => {
  const r = rig();
  try {
    const { id } = r.open().record(r.failed("No room"))!; // killed: nothing is closed
    const second = r.open();
    assert.equal(r.news.length, 1);
    second.fixed(id); second.record(r.failed("No room"));
    r.open();
    assert.equal(r.news.length, 2);
  } finally { r.clean(); }
});

test("open reports come first, the newest on top, and 200 are kept: the oldest fixed ones go first, then the oldest open ones", () => {
  const r = rig();
  try {
    const reports = r.open(), ids: string[] = [], word = (i: number) => `${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;
    const add = (i: number) => { r.clock.now += 1_000; ids[i] = reports.record(r.failed(`Reason ${word(i)}`))!.id; };
    for (let i = 0; i < 200; i++) add(i);
    r.clock.now += 1_000; reports.fixed(ids[7]!);
    r.clock.now += 1_000; reports.fixed(ids[3]!);
    assert.deepEqual([reports.list().reports[0]!.id, reports.list().reports.at(-1)!.status, reports.list().open], [ids[199], "fixed", 198]);
    const left = () => new Set(reports.list().reports.map((one) => one.id));
    add(200); assert.deepEqual([left().size, left().has(ids[7]!), left().has(ids[3]!)], [200, false, true], "the one that was fixed first");
    add(201); assert.deepEqual([left().size, left().has(ids[3]!), left().has(ids[0]!)], [200, false, true]);
    add(202); assert.deepEqual([left().size, left().has(ids[0]!), left().has(ids[202]!)], [200, false, true], "then the oldest open one");
    assert.equal(r.onDisk().length, 200);
  } finally { r.clean(); }
});

test("the list survives a restart; a damaged file, a folder that cannot be written and a link in its place never stop anything", () => {
  const r = rig();
  try {
    const kept = r.open(), { id } = kept.record(r.failed("No room"))!;
    kept.record(r.failed("No room")); kept.close();
    if (!windows) assert.equal(statSync(r.file).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(join(r.dir, "logs")), ["error-reports.json"], "no half-written file is left");
    assert.deepEqual([r.open().list().reports[0]!.id, r.open().list().reports[0]!.count], [id, 2]);

    for (const damaged of ["{", "[]", "null", JSON.stringify({ schema: "bunny-error-reports/1", reports: [{ id: "er-1", why: 7 }, null, "x"] })]) {
      writeFileSync(r.file, damaged);
      const reports = r.open();
      assert.deepEqual(reports.list(), { open: 0, reports: [] }, damaged);
      reports.record(r.failed("After the damage"));
      assert.deepEqual(r.onDisk().map((one) => one.why), ["After the damage"], "and it makes no report about itself");
    }

    if (!windows) {
      chmodSync(join(r.dir, "logs"), 0o500);
      const locked = r.open();
      locked.record(r.failed("Nowhere to write"));
      assert.equal(locked.list().open, 2, "known until the end of this run");
      chmodSync(join(r.dir, "logs"), 0o700);
      locked.record(r.failed("A third")); // the next one writes all of them
      assert.equal(r.onDisk().length, 3);
    }

    const foreign = join(r.dir, "foreign.json"), before = readFileSync(r.file, "utf8");
    for (const link of windows ? [linkSync] : [symlinkSync, linkSync]) {
      rmSync(r.file); writeFileSync(foreign, before); link(foreign, r.file);
      const reports = r.open();
      assert.equal(reports.list().open, 0, "what a link leads to is not read");
      reports.record(r.failed("Behind a link"));
      assert.equal(readFileSync(foreign, "utf8"), before, "nor changed");
      assert.deepEqual(r.onDisk().map((one) => one.why), ["Behind a link"]);
    }
    const nowhere = new ErrorReports({ diagnostics: null });
    nowhere.record(r.failed("Only in memory"));
    assert.equal(nowhere.list().open, 1);
  } finally { r.clean(); }
});

test("the owner's words, secrets, addresses and folders are not in a report, and what helps to repair it is", () => {
  const r = rig();
  try {
    registerDiagnosticSecret("the-token-of-this-host");
    const reports = r.open(), prompt = "Write a story about my divorce from Alex and\nsend it to alex@example.org", title = "Write a story about my divorce";
    const why = (text: string, hide: string[] = [title, prompt], answer?: string) => reports.record(r.failed(text, { hide, answer }))!.why;
    assert.equal(why(`Mission m1 "${title}" needs you`), 'Mission m1 "[your text]" needs you');
    assert.equal(why("Goal paused: Write a story about my di…: no model"), "Goal paused: [your text]: no model");
    assert.equal(why("Goal paused: Write a story…: Write a story about...: no model"), "Goal paused: [your text]: [your text]: no model");
    assert.equal(why("WRITE A STORY ABOUT MY DIVORCE FROM ALEX is too long, said the model of write a story about my divorce"), "[your text] is too long, said the model of [your text]");
    assert.equal(why('The model refused: "my divorce from Alex and send it to" is private'), 'The model refused: "[your text]" is private');
    assert.doesNotMatch(why(`The answer ${"x".repeat(900)} Write a story about my divorce from Al`), /story|divorce/);
    const poem = 'Roses "are" red\nViolets\nblue';
    assert.equal(why(`Cannot use ${JSON.stringify(poem)} here`, [poem]), 'Cannot use "[your text]" here', "also as a program writes it");
    // A short title is hidden where it stands for itself, and does not eat the reason.
    assert.equal(why('Mission "a" failed: a step has no answer', ["a"]), 'Mission "[your text]" failed: a step has no answer');
    assert.equal(why("a: the test failed after a while", ["a"]), "[your text]: the test failed after a while");
    assert.equal(why('Task "test" failed: npm test ended with 1', ["test"]), 'Task "[your text]" failed: npm test ended with 1');
    assert.equal(why("写一个关于离婚的故事 没有回答", ["写一个关于离婚的故事"]), "[your text] 没有回答");
    assert.equal(why('Mission "" failed', ["", "   "]), 'Mission "" failed');
    // What a model wrote and what stands in a file.
    assert.doesNotMatch(why("The provider said: Alex left on a Tuesday in the rain, sadly", [], "Then Alex left on a Tuesday in the rain."), /Tuesday/);
    assert.equal(why(`SyntaxError: Unexpected token 'D', "Dear diary" is not valid JSON`), "SyntaxError: The text is not valid JSON");
    assert.equal(why('Bunny-A verification failed: Bunny-A read /Users/bob/x.txt from disk: "my \\"secret\\" diary" (9 bytes). Does not exactly match "hello".'), 'Bunny-A verification failed: Bunny-A read [path] from disk: "[content]" (9 bytes). Does not exactly match "[content]".');
    // Secrets, addresses, folders.
    const cleaned = why("Bearer abcdefgh123 the-token-of-this-host sk-abcdefghijklmnopqrstuvwx password=hunter2 bob@example.org in '/Users/bob/My Diary/day one.md' and /home/eve/x C:\\Users\\Eve\\notes.txt ~/private/a and /Volumes/Disk/b.txt Diary/secret.md", []);
    for (const leak of ["abcdefgh123", "the-token", "hunter2", "example.org", "bob", "Diary", "day one", "eve", "Eve", "private", "Volumes", "secret.md"]) assert.ok(!cleaned.includes(leak), `${leak} in ${cleaned}`);
    assert.equal(why("ENOENT: no such file or directory, open '/Users/bob/Bob's Diary/x.md'", []), "ENOENT: no such file or directory, open '[path]'");
    assert.equal(why("fetch https://ollama.com/library/x?q=me and https://bob.example.net/ill failed after http://127.0.0.1:11434/api/chat?x=1", []), "fetch https://ollama.com/… and [address] failed after http://127.0.0.1:11434/api/chat");
    assert.equal(why(`Cannot find ${ROOT}/src/lib/bunny-host/http.server.ts:12:3, see src/lib/bunny-host/http.server.ts`, []), "Cannot find src/lib/bunny-host/http.server.ts:12:3, see src/lib/bunny-host/http.server.ts");
    assert.equal(why("GET /state answered HTTP/1.1 500 and/or nothing", []), "GET /state answered HTTP/1.1 500 and/or nothing");
    assert.ok(why("word ".repeat(400), []).length <= 300);
    assert.equal(why("", []), "No reason was given.");
    assert.equal(why("a\u001b[31mred\u009b0m\u202e text", []), "a[31mred0m text", "nothing that steers a terminal");
    assert.doesNotMatch(readFileSync(r.file, "utf8"), /divorce|hunter2|bob|Diary|离婚/i);
  } finally { r.clean(); }
});

test("what stands in a file is hidden also when the text is cut off in the middle of it", () => {
  const r = rig();
  try {
    const reports = r.open();
    for (let more = 0; more < 12; more++) {
      const { why } = reports.record(r.failed(`Bunny read from disk: ${JSON.stringify("x".repeat(more) + 'Dear "Sam" and\n'.repeat(200))}. It does not match.`))!;
      assert.equal(why, 'Bunny read from disk: "[content]"', `${more} more characters`);
    }
  } finally { r.clean(); }
});

test("what a command was given counts as the owner's words, but not ids and names of models", () => {
  const data = { id: "m-1", model: "qwen2.5-coder:7b", apiKey: "zx81-opaque-key", items: [{ title: "Diary", state: "open" }], text: "a b", mode: "fast mode", count: 3, deep: { path: "Diary/x.md" } };
  assert.deepEqual(wordsOf(data).sort(), ["Diary", "Diary/x.md", "a b", "fast mode", "zx81-opaque-key"]);
  let ring: Body = {}; ring.ring = ring; ring = { ring, title: "x" };
  assert.deepEqual(wordsOf(ring), ["x"]);
  assert.deepEqual([wordsOf(null), wordsOf("one two"), wordsOf([["a b"]])], [[], ["one two"], ["a b"]]);
});

test("a stack keeps file and line of our own source and hides every other folder and the message", () => {
  const r = rig();
  try {
    const reports = r.open(), message = "It broke while it was looking for something to eat\n    at the beach (with /Users/bob/x:1:2)";
    reports.failure(incident({ name: "TypeError", message, stack: [`TypeError: ${message}`, `    at approve (${pathToFileURL(ROOT).href}/src/lib/bunny-missions/manager.server.ts:960:13)`, `    at async ${ROOT}/src/lib/bunny-host/http.server.ts:2210:9`, "    at run (/Users/bob/My (old) Work/secret.ts:4:5)", "    at /Users/bob/other.js:1:1", "    at parse (file:///Users/bob/app/node_modules/zod/index.js:7:8)", "    at node:internal/process/task_queues:104:5", "    at new Promise (<anonymous>)", "    at Object.run [as call] (node:vm:1:2)", "    at my secret diary (/Users/bob/x.ts:1:2)", "    said bob"].join("\n"), cause: { name: "Error", message: "connect ECONNREFUSED 127.0.0.1:11434" } }));
    const [report] = reports.list().reports;
    assert.deepEqual([report!.kind, report!.what, report!.where, report!.why], ["command_failed", "Approving a mission", "mission.approve", "TypeError: It broke while it was looking for something to eat: connect ECONNREFUSED 127.0.0.1:11434"]);
    assert.deepEqual(report!.stack!.split("\n"), ["at approve (src/lib/bunny-missions/manager.server.ts:960:13)", "at async src/lib/bunny-host/http.server.ts:2210:9", "at run ([path]:4:5)", "at [path]:1:1", "at parse (node_modules/zod/index.js:7:8)", "at node:internal/process/task_queues:104:5", "at new Promise (<anonymous>)", "at Object.run [as call] (node:vm:1:2)", "at [name] ([path]:1:2)"]);
    reports.failure(incident({ message: "Deep", stack: `Error: Deep\n${`    at deep (${ROOT}/src/lib/x.ts:1:1)\n`.repeat(400)}` }));
    assert.ok(reports.list().reports.find((one) => one.why === "Deep")!.stack!.length <= 2_000);
  } finally { r.clean(); }
});

test("the stack of a real error is kept, and an accessor that somebody else wrote is still never run", () => {
  assert.match(safeError(new TypeError("x")).stack ?? "", /error-reports\.test\.ts:\d+:\d+/);
  let ran = false;
  const odd = Object.defineProperty(new Error("odd"), "stack", { get() { ran = true; return "from a stranger"; } });
  assert.equal(safeError(odd).stack, undefined);
  assert.equal(ran, false);
});

test("numbers that say what went wrong tell errors apart: the state of an answer and what a program ended with", () => {
  const r = rig();
  try {
    const reports = r.open(), id = (why: string) => reports.record(r.failed(why))!.id;
    for (const [one, other] of [["Ollama returned HTTP 404.", "Ollama returned HTTP 500."], ["The answer had status 404", "The answer had status 503"], ["Bad status code: 401 from the service", "Bad status code: 429 from the service"], ["HTTP/1.1 404 Not Found", "HTTP/1.1 502 Not Found"], ["node exited with 1.", "node exited with 137."], ["exit code 1", "exit code 2"], ["exit_code=1", "exit_code=-9"]] as const) {
      assert.notEqual(id(one), id(other), `${one} / ${other}`); assert.equal(id(one), id(one));
    }
    for (const [one, other] of [["No answer after 500 seconds", "No answer after 404 seconds"], ["Task 101 stopped", "Task 202 stopped"], ["HTTP 500 for request 71 at port 43119", "HTTP 500 for request 8 at port 43964"], ["The status of 404 files is unknown", "The status of 500 files is unknown"]] as const) assert.equal(id(one), id(other), `${one} / ${other}`);
  } finally { r.clean(); }
});

test("a report that comes back shows what happened now, and not what was repaired", () => {
  const r = rig();
  try {
    const reports = r.open(), at = (line: number) => `Error: x\n    at save (${ROOT}/src/lib/bunny-host/persistence.server.ts:${line}:3)`;
    const { id } = reports.record(r.failed("Task 7 could not be saved", { stack: at(10) }))!;
    const again = reports.record(r.failed("Task 8 could not be saved", { stack: at(20) }))!;
    assert.deepEqual([again.id, again.count, again.why, again.stack], [id, 2, "Task 7 could not be saved", "at save (src/lib/bunny-host/persistence.server.ts:10:3)"], "while it is open the first one stays");
    reports.fixed(id);
    const back = reports.record(r.failed("Task 9 could not be saved", { stack: at(30) }))!;
    assert.deepEqual([back.id, back.status, back.reopened, back.why, back.stack], [id, "open", 1, "Task 9 could not be saved", "at save (src/lib/bunny-host/persistence.server.ts:30:3)"]);
    reports.fixed(id);
    assert.equal(reports.record(r.failed("Task 10 could not be saved"))!.stack, null, "no stack is better than the old one");
    assert.deepEqual(r.onDisk().map((one) => [one.why, one.stack]), [["Task 10 could not be saved", null]]);
  } finally { r.clean(); }
});

test("the second line of a short reason is kept, but not behind 'Command failed: ', where the system puts what a program wrote", () => {
  const r = rig();
  try {
    const why = (text: string) => r.open().record({ kind: "work_failed", what: "A task", where: "tasks", why: text })!.why;
    assert.equal(why("Command failed.\nEACCES: permission denied"), "Command failed. EACCES: permission denied");
    let real = "";
    try { execFileSync("git", ["Rosalind"], { stdio: "pipe" }); } catch (error) { real = (error as Error).message; }
    assert.match(real, /^Command failed: git Rosalind\n.*Rosalind/s, "this is how the engine tells it");
    assert.equal(why(real.replace("git Rosalind\n", "git\n")), "Command failed: git");
  } finally { r.clean(); }
});

test("a command is named only when its name looks like one", () => {
  const r = rig();
  try {
    const reports = r.open();
    for (const action of ["mission.approve", "what is\nthis", "x".repeat(200), "", undefined]) reports.failure(incident({ message: `Reason ${String(action).length}` }, { subsystem: "http-command", ...(action === undefined ? {} : { action }) }));
    assert.deepEqual([...new Set(reports.list().reports.map((one) => one.where))].sort(), ["http-command", "mission.approve"]);
    assert.equal(whatFor("mission.approve"), "Approving a mission");
    for (const action of ["submit", "approve", "skydrive.trash.purge", "goalrun.start", "ui.design.set_local_only", "nobody.knows", "constructor", "mission.constructor"]) assert.match(whatFor(action), /^[A-Z][A-Za-z' ]+$/, action);
    assert.doesNotMatch(whatFor("nobody.knows"), /nobody|knows/);
  } finally { r.clean(); }
});

test("awkward text is cleaned in a moment", () => {
  const r = rig();
  try {
    const reports = r.open();
    const texts = ["(", "[", "{", '"', "'", "`", "/", "'/", "/a", "a/", "\\", "~/", ".", "...", "…", "-", " ", "\n", "a.b@", "token", "eyJ-", "at ", "    at x (", "1", "a1-", "https://", "C:\\", '\\"', "\ud83d\ude00", "\u0130"].map((piece) => piece.repeat(Math.ceil(100_000 / piece.length)));
    for (const text of texts) {
      const from = performance.now();
      reports.record(r.failed(text, { hide: [text, text.slice(1), text.slice(0, 40), "a"], answer: text, stack: text }));
      reports.failure(incident({ message: text.slice(0, 1024), stack: `Error: ${text}`.slice(0, 4096) }), () => [text]);
      try { reports.appCrash({ kind: "app_crash", why: text, stack: text, at: r.clock.now - 1, version: text }); } catch (error) { assert.ok(error instanceof CommandRefusedError, String(error)); }
      const took = performance.now() - from;
      assert.ok(took < 500, `${JSON.stringify(text.slice(0, 8))} took ${Math.round(took)} ms`);
    }
    for (const one of reports.list().reports) assert.ok(one.why.length <= 300 && (one.stack?.length ?? 0) <= 2_000);
  } finally { r.clean(); }
});

test("a crash of the Mac app is checked, cleaned and counted once, however often it is told", () => {
  const r = rig();
  try {
    const reports = r.open(), at = r.clock.now - 60_000;
    const crash = { kind: "app_crash", why: "EXC_BREAKPOINT in /Users/bob/x", stack: "ChatView.body.getter\n\nclosure #1 in send(_:) bob@example.org\n" + "x".repeat(5_000), at, version: "1.4.2 (88)" };
    const first = reports.appCrash(crash);
    assert.deepEqual([first.kind, first.what, first.where, first.why, first.count, first.firstAt, first.version], ["app_crash", "The Mac app", "app", "EXC_BREAKPOINT in [path]", 1, at, "1.4.2 (88)"]);
    assert.deepEqual(first.stack!.split("\n").slice(0, 2), ["ChatView.body.getter", "closure #1 in send(_:) [REDACTED_EMAIL]"]);
    assert.equal(reports.appCrash(crash).count, 1, "told twice");
    assert.equal(reports.appCrash({ ...crash, at: at + 1_000 }).count, 2);
    reports.close();
    const later = r.open();
    assert.equal(later.appCrash(crash).count, 2, "also after a restart, and when another came in between");
    // It happened before the owner marked it as fixed, so it did not come back.
    later.fixed(first.id);
    assert.deepEqual([later.appCrash({ ...crash, at: at + 2_000 }).status, r.news.length], ["fixed", 1]);
    later.clearFixed();
    assert.equal(later.appCrash(crash).id, first.id, "told again after it was cleared");
    assert.equal(later.list().reports.length, 0);
    r.clock.now += 5_000;
    assert.equal(later.appCrash({ ...crash, at: r.clock.now }).status, "open");
    for (const bad of [{ kind: "service_crash" }, { kind: undefined }, { at: "now" }, { at: undefined }, { at: Number.NaN }, { at: Infinity }, { at: -1 }, { at: 0 }]) assert.throws(() => later.appCrash({ ...crash, ...bad }), CommandRefusedError, JSON.stringify(bad));
    const plain = later.appCrash({ kind: "app_crash", why: "SIGABRT", stack: null, at: at + 9, version: "<b>\u0000".repeat(50) });
    assert.deepEqual([plain.stack, plain.version], [null, "unknown"]);
  } finally { r.clean(); }
});

test("crashes of the app with the same reason are told apart by the first three lines of the stack", () => {
  const r = rig();
  try {
    const reports = r.open(), why = "EXC_BREAKPOINT (SIGTRAP)", more = "\nSwiftUI ViewGraph.update()\nAppKit -[NSApplication run]";
    let at = r.clock.now - 60_000;
    const crash = (stack: string | null) => reports.appCrash({ kind: "app_crash", why, stack, at: ++at, version: "1.4.2" });
    const chat = crash(`Bunny $s5Bunny8ChatViewV4bodyQrvg\nBunny ChatModel.send(_:)\nlibswiftCore.dylib _assertionFailure(_:_:file:line:flags:)${more}`);
    const notes = crash(`Bunny $s5Bunny9NotesViewV4bodyQrvg\nBunny ChatModel.send(_:)\nlibswiftCore.dylib _assertionFailure(_:_:file:line:flags:)${more}`);
    assert.notEqual(chat.id, notes.id, "also when only a mangled name differs");
    const third = crash(`Bunny $s5Bunny8ChatViewV4bodyQrvg\nBunny ChatModel.send(_:)\nBunny ChatModel.stop()${more}`);
    assert.equal(new Set([chat.id, notes.id, third.id]).size, 3, "the third line counts");
    assert.deepEqual([crash(`Bunny $s5Bunny8ChatViewV4bodyQrvg\nBunny ChatModel.send(_:)\nlibswiftCore.dylib _assertionFailure(_:_:file:line:flags:)\nAnother way here`).id, crash("No functions were recorded.").id === crash("No functions were recorded.").id], [chat.id, true], "what follows does not");
    // The other kinds are the same error wherever the stack began.
    const failed = (line: number) => reports.record(r.failed("No room", { stack: `Error\n    at a${line} (${ROOT}/src/lib/x.ts:${line}:1)` }))!.id;
    assert.equal(failed(1), failed(2));
  } finally { r.clean(); }
});

test("a crash of the app is never refused for its text, and an older one is counted into the same report", () => {
  const r = rig();
  try {
    const reports = r.open(), now = r.clock.now;
    const send = (data: object) => reports.appCrash({ kind: "app_crash", why: "SIGABRT", stack: "Bunny main", at: now, version: "1.0", ...data });
    const first = send({ at: now - 1_000 }), older = send({ at: now - 90_000 }), newer = send({ at: now });
    assert.deepEqual([older.id, newer.id, newer.count, newer.firstAt, newer.lastAt], [first.id, first.id, 3, now - 90_000, now]);
    let at = now - 1_000_000;
    for (const odd of [{ why: "x".repeat(100_000) }, { why: "" }, { why: 7 }, { why: undefined }, { why: "\ud800\u0000\u202e" }, { stack: "a b\n".repeat(50_000) }, { stack: "\udfff".repeat(5_000) }, { stack: 7 }, { stack: undefined }, { version: "v".repeat(500) }, { version: null }, { why: null, stack: {}, version: [] }]) {
      const report = send({ ...odd, at: ++at });
      assert.ok(report.why.length > 0 && report.why.length <= 300 && (report.stack?.length ?? 0) <= 2_000 && report.version.length <= 40, JSON.stringify(odd).slice(0, 60));
    }
    // The clock of the computer was wrong: refused for ever, it would hold back all later ones.
    assert.equal(send({ at: 1_000, why: "Long ago" }).firstAt, 1_000);
    const ahead = { at: now + 9 * 86_400_000, why: "Tomorrow" };
    assert.deepEqual([send(ahead).lastAt, send(ahead).count, send({ at: now - 5.5, why: "Between" }).lastAt], [now, 1, now - 6]);
    reports.close();
    const saved = r.onDisk();
    assert.equal(saved.length, reports.list().reports.length, "all of them can be read again");
  } finally { r.clean(); }
});

test("a service that ended without a goodbye is reported, but not after a clean stop, a restart of the computer or a fatal error that is known", { skip: windows && "every stop on Windows is a hard one" }, async () => {
  const r = rig();
  /** The number of a process that has ended. */
  const gone = spawnSync(process.execPath, ["-e", "0"]).pid;
  const left = () => { const mark = JSON.parse(readFileSync(r.mark, "utf8")); writeFileSync(r.mark, JSON.stringify({ ...mark, pid: gone })); };
  const crashes = (reports: ErrorReports) => reports.list().reports.filter((one) => one.kind === "service_crash");
  try {
    const first = r.open(); first.started();
    assert.deepEqual([statSync(r.mark).mode & 0o777, crashes(first).length], [0o600, 0]);
    first.goodbye(); first.close();
    assert.equal(existsSync(r.mark), false);
    const second = r.open(); second.started();
    assert.equal(crashes(second).length, 0, "a clean stop");

    left(); r.version.now = "v2"; r.clock.now += 60_000; r.clock.uptime += 60;
    const third = r.open(); third.started();
    assert.deepEqual(crashes(third).map((one) => [one.what, one.where, one.count, one.version]), [["Bunny's service", "service", 1, "v1"]], "the version is the one that ended");
    assert.deepEqual(r.news, ["Bunny's service"]);

    left(); r.clock.now += 60_000; r.clock.uptime = 20;
    const fourth = r.open(); fourth.started();
    assert.equal(crashes(fourth)[0]!.count, 1, "the computer was started again in between");

    // A Host that still runs, in this process or in another, did not end.
    const beside = r.open(); beside.started();
    assert.equal(crashes(beside)[0]!.count, 1);
    fourth.goodbye();
    assert.ok(existsSync(r.mark), "a Host takes away only its own mark");
    const sleeper = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"]);
    try {
      writeFileSync(r.mark, JSON.stringify({ ...JSON.parse(readFileSync(r.mark, "utf8")), pid: sleeper.pid }));
      const other = r.open(); other.started();
      assert.equal(crashes(other)[0]!.count, 1);
      other.crash(incident({ message: "The disk is full" }, { subsystem: "persistence" }));
      assert.equal(existsSync(r.mark), false, "a fatal error is a goodbye");
    } finally { sleeper.kill(); }
    const last = r.open(); last.started();
    assert.deepEqual(crashes(last).map((one) => [one.where, one.count]).sort(), [["persistence", 1], ["service", 1]]);

    for (const odd of ["", "{", "[]", '{"pid":"x"}', JSON.stringify({ pid: -1, at: 1 })]) { writeFileSync(r.mark, odd); const reports = r.open(); reports.started(); assert.equal(crashes(reports).length, 2, odd); }
    const elsewhere = rig();
    try { const other = elsewhere.open(); other.started(); assert.equal(crashes(other).length, 0, "another folder is another Host"); } finally { elsewhere.clean(); }
  } finally { r.clean(); }
});

test("a second start while Bunny runs is refused and is no error; a port taken by another program is one", () => {
  const r = rig(), taken = incident({ message: "listen EADDRINUSE: address already in use 127.0.0.1:43119" }, { subsystem: "startup" });
  try {
    const running = r.open(); running.started();
    r.open(false).crash(taken);
    assert.equal(existsSync(r.file), false, "the list of the Host that runs is left alone");
    assert.ok(existsSync(r.mark));
    running.goodbye();
    r.open(false).crash(taken);
    assert.deepEqual(r.onDisk().map((one) => [one.kind, one.what]), [["service_crash", "Bunny's service"]]);
  } finally { r.clean(); }
});

test("every contained failure is reported before the filter of one a minute; refusals are not; a fatal error is on disk before the end", async () => {
  const r = rig();
  try {
    let atExit: ErrorReport[] = [];
    const reports = r.open(false), containment = new HostContainment({ diagnosticDirectory: join(r.dir, "logs"), runtimeDirectory: join(r.dir, "runtime"), reports, shutdownMs: 50, exit: () => { atExit = r.onDisk(); } });
    const owner = { subsystem: "http-command", action: "mission.approve" };
    await containment.contain(new Error("The first"), "boundary", { owner });
    await containment.contain(new Error("The second"), "boundary", { owner });
    await containment.contain(new Error('Mission "Diary" is gone'), "boundary", { owner, words: () => ["Diary"] });
    await containment.contain(new CommandRefusedError("Not now"), "boundary", { owner });
    await containment.contain(new HostUnavailableError(), "boundary", { owner });
    assert.deepEqual(reports.list().reports.map((one) => one.why).sort(), ['Mission "[your text]" is gone', "The first", "The second"]);
    assert.equal(readFileSync(join(r.dir, "logs", "host-failures.jsonl"), "utf8").trim().split("\n").length, 1, "the old file still filters");
    // Words that cannot be read, or a list that is broken, must not reach the one who reports.
    await containment.contain(new Error("The third"), "boundary", { owner, words: () => { throw new Error("no words"); } });
    assert.ok(reports.list().reports.some((one) => one.why === "The third"));

    containment.fatal(new Error("The database is gone"), { subsystem: "persistence" });
    const [first] = r.onDisk().filter((one) => one.kind === "service_crash");
    assert.deepEqual([first?.what, first?.where, first?.why], ["Bunny's service", "persistence", "The database is gone"], "written before fatal() returns");
    await containment.contain(new Error("Everything else falls too"), "boundary", { owner });
    await containment.fatalExit;
    assert.equal(atExit.filter((one) => one.kind === "service_crash").length, 1);
    assert.ok(!atExit.some((one) => /falls too/.test(one.why)), "what breaks while it ends is not news");
    // Nobody could be told any more, so the next start does it, once.
    const next = r.open(); assert.deepEqual(r.news, ["Approving a mission", "Approving a mission", "Approving a mission", "Approving a mission", "Bunny's service"]);
    next.close(); r.open(); assert.equal(r.news.length, 5);

    const broken = new HostContainment({ reports: { failure() { throw new Error("broken list"); }, crash() { throw new Error("broken list"); } }, exit: () => {} });
    await broken.contain(new Error("x"), "boundary", { owner });
    assert.equal(broken.health.operationalState, "healthy");
    await broken.fatal(new Error("y"));
  } finally { r.clean(); }
});

test("a client that hangs up is no error of Bunny", () => {
  const r = rig();
  try {
    const reports = r.open();
    for (const message of ["write EPIPE", "read ECONNRESET", "aborted"]) for (const subsystem of ["sse", "http"]) reports.failure(incident({ message }, { subsystem }));
    assert.equal(reports.list().open, 0);
    reports.failure(incident({ message: "read ECONNRESET" }, { subsystem: "provider-discovery" }));
    assert.equal(reports.list().open, 1);
  } finally { r.clean(); }
});

test("one happening is one report: the events of tasks, missions, research and goals", async () => {
  const r = rig();
  const tasks = new Map<string, Partial<OrchTask>>(), missions = new Map<string, Partial<Mission>>(), steps = new Map<string, Partial<MissionStep>>();
  let research: ReturnType<WorkSources["research"]> = null, goal: ReturnType<WorkSources["goal"]> = null, sequence = 0;
  const rolledBack = new Set<number>();
  const event = (type: string, more: Partial<HostEvent> = {}): HostEvent => ({ sequence: ++sequence, at: 0, type, taskId: null, missionId: null, detail: "", ...more });
  try {
    const reports = r.open();
    reports.attach((what) => r.news.push(what), {
      committed: (one) => !rolledBack.has(one.sequence), task: (id) => (tasks.get(id) as OrchTask) ?? null, mission: (id) => (missions.get(id) as Mission) ?? null,
      steps: (id) => [...steps.values()].filter((step) => step.missionId === id) as MissionStep[], research: () => research, goal: () => goal,
    });
    const see = async (...events: HostEvent[]) => { const before = new Map(reports.list().reports.map((one) => [one.id, one.count])); for (const one of events) reports.saw(one); await new Promise<void>((done) => setImmediate(() => setImmediate(done))); await wait(20); return reports.list().reports.filter((one) => one.count !== before.get(one.id)).map((one) => [one.kind, one.what, one.where, one.why]); };

    tasks.set("t1", { id: "t1", title: "My diary of May", prompt: "My diary of May is long", error: 'No model for "My diary of May"' });
    assert.deepEqual(await see(event("task.failed", { taskId: "t1", detail: "raw My diary of May" })), [["work_failed", "A task", "tasks", 'No model for "[your text]"']]);
    tasks.set("t2", { id: "t2", title: "Runtime limit reached", prompt: "Runtime limit reached", stopReason: "Runtime limit reached. No new text for 2 minutes." });
    assert.deepEqual(await see(event("task.stopped", { taskId: "t2", detail: "Runtime limit reached. No new text for 2 minutes. No OS process belonged to this session (in-process request)." })), [["work_cut_off", "A task", "tasks", "Runtime limit reached. No new text for 2 minutes."]]);
    assert.deepEqual(await see(event("task.stopped", { taskId: "t2", detail: "User stopped the selected task." }), event("task.stopped", { taskId: "t2", detail: "Host shutdown stopped this owned task." }), event("task.completed", { taskId: "t1" })), []);
    tasks.set("t4", { id: "t4", title: "Letters", prompt: "Letters", persistentTaskId: "p1", error: "Step step-test failed 3 time(s): Test execution failed: Test process exited with non-zero code 7.\nStdout: Sam" });
    assert.deepEqual(await see(event("task.failed", { taskId: "t4" })), [["work_failed", "A task", "tasks", "A step failed: The test process exited with 7."]]);
    tasks.set("t5", { id: "t5", title: "Letters", prompt: "Letters", persistentTaskId: "p2", error: "Step step-work failed 3 time(s): Sam was here" });
    assert.deepEqual(await see(event("task.failed", { taskId: "t5" })), [["work_failed", "A task", "tasks", "A step failed."]]);
    const undone = event("task.failed", { taskId: "t1" }); rolledBack.add(undone.sequence);
    assert.deepEqual(await see(undone), [], "a change that was taken back did not happen");

    // A mission: the run of a step, the step and the mission end one after the other.
    const mission = (id: string, more: Partial<Mission> = {}) => missions.set(id, { id, title: "Tidy my letters", objective: "Tidy my letters to Alex", request: "", ...more });
    const step = (id: string, missionId: string, category: string, detail: string, more: Partial<MissionStep> = {}) => steps.set(id, { id, missionId, role: "Writer", objective: "Read my letters", state: "failed", failure: { category, detail } as MissionStep["failure"], verification: [], executor: { kind: "model" } as MissionStep["executor"], ...more });
    const stepFailed = (id: string, missionId: string) => event("mission.step.failed", { missionId, detail: `Writer failed: … (step ${id})` });
    mission("m1", { failure: { category: "provider_failed", detail: "Writer failed: The provider ended with 23", stepId: "s1" } });
    step("s1", "m1", "provider_failed", "The provider ended with 23 at Tidy my letters");
    tasks.set("t3", { id: "t3", error: "The provider ended with 23", mission: { missionId: "m1", stepId: "s1" } });
    assert.deepEqual(await see(event("task.failed", { taskId: "t3", missionId: "m1" }), stepFailed("s1", "m1"), event("mission.failed", { missionId: "m1" })), [["work_failed", "A mission", "missions", "The provider ended with 23 at [your text]"]]);
    step("s2", "m1", "timeout", "Runtime limit reached.");
    assert.deepEqual(await see(stepFailed("s2", "m1"), event("mission.waiting_for_user", { missionId: "m1", detail: "Mission m1: Writer needs you" })), [["work_cut_off", "A mission", "missions", "Runtime limit reached."]]);
    for (const intended of ["permission_denied", "permission_required", "user_stopped", "host_restart"]) {
      step("s3", "m2", intended, "No"); mission("m2", { failure: { category: intended as never, detail: "Writer failed: No", stepId: "s3" } });
      assert.deepEqual(await see(stepFailed("s3", "m2"), event("mission.failed", { missionId: "m2" }), event("mission.waiting_for_user", { missionId: "m2", detail: "Mission m2 is waiting for 1 permission decision(s)." })), [], intended);
    }
    step("s6", "m1", "provider_unavailable", "No ready executor is left.", { attempts: [{ outcome: "failed", category: "provider_failed", detail: "The model broke at Tidy my letters" }, { outcome: "failed", category: "provider_unavailable", detail: "No ready executor is left." }] as MissionStep["attempts"] });
    assert.deepEqual((await see(stepFailed("s6", "m1"))).map((one) => one[3]), ["The model broke at [your text]: No ready executor is left."], "the first try says what broke");
    step("s4", "m1", "verification_failed", "Bad", { team: { supersededBy: "s5" } as MissionStep["team"] });
    assert.deepEqual(await see(stepFailed("s4", "m1")), [], "Bunny is already working on it again");
    mission("m3", { failure: { category: "invalid_plan", detail: "The planner gave no steps for Tidy my letters", stepId: null } });
    assert.deepEqual(await see(event("mission.failed", { missionId: "m3" })), [["work_failed", "A mission", "missions", "The planner gave no steps for [your text]"]]);
    mission("m6", { failure: { category: "capability_failed", detail: "Writer failed: node a.mjs exited with 3. My diary of May", stepId: "s9" } });
    step("s9", "m6", "capability_failed", "", { state: "ready", failure: null, executor: { kind: "capability", action: "terminal.exec", params: { command: "node", args: ["a.mjs"] } } });
    assert.deepEqual(await see(event("mission.failed", { missionId: "m6" })), [["work_failed", "A mission", "missions", "node … exited with 3."]], "also when the step itself has not told it");
    mission("m4", { failure: { category: "budget_exceeded", detail: "Mission runtime limit (30 min) reached.", stepId: null } });
    assert.deepEqual(await see(event("mission.failed", { missionId: "m4" })), [["work_cut_off", "A mission", "missions", "Mission runtime limit (30 min) reached."]]);
    assert.deepEqual((await see(event("mission.waiting_for_user", { missionId: "m1", detail: "The team plan could not be installed: Tidy my letters has no writer" }))).map((one) => one[3]), ["The team plan could not be installed."], "the check of a plan quotes what a model wrote in it");

    // A contained failure says more than the events it leads to.
    reports.failure(incident({ message: "Boom in the adapter" }, { subsystem: "tasks", taskId: "t4" }));
    tasks.set("t4", { id: "t4", error: "Boom in the adapter" });
    assert.deepEqual(await see(event("task.failed", { taskId: "t4" })), []);
    reports.failure(incident({ message: "Boom in the step" }, { subsystem: "missions", missionId: "m5" }));
    mission("m5", { failure: { category: "host_failure", detail: "Boom in the step", stepId: null } }); step("s5", "m5", "host_failure", "Boom in the step");
    assert.deepEqual(await see(stepFailed("s5", "m5"), event("mission.failed", { missionId: "m5" })), []);
    step("s5", "m5", "provider_failed", "Something else"); assert.equal((await see(stepFailed("s5", "m5"))).length, 1, "but not more than those");

    r.clock.now += 61_000; // the same words much later are another happening
    step("s5", "m5", "host_failure", "Boom in the step"); assert.equal((await see(stepFailed("s5", "m5"))).length, 1);
    reports.failure(incident({ message: "Boom in the first try" }, { subsystem: "tasks", taskId: "t6" }));
    step("s7", "m1", "provider_unavailable", "No ready executor is left.", { attempts: [{ outcome: "failed", category: "host_failure", detail: "Boom in the first try", taskId: "t6" }] as MissionStep["attempts"] });
    assert.deepEqual(await see(stepFailed("s7", "m1")), [], "nor does the second try add anything");
    reports.failure(incident({ message: "Boom in a file" }, { subsystem: "filesystem", missionId: "m1", stepId: "s8" }));
    assert.deepEqual(reports.list().reports.filter((one) => one.where === "filesystem").map((one) => one.what), ["A mission"]);

    tasks.set("t7", { id: "t7", tools: "web" });
    reports.failure(incident({ message: "Boom in a search" }, { subsystem: "tasks", taskId: "t7" }));
    research = { question: "Who?", parts: [], error: "Boom in a search" };
    assert.deepEqual(await see(event("research.failed")), [], "the search has said it");
    tasks.set("t5", { id: "t5", tools: "web", error: "The search is closed" });
    research = { question: "Who is Alex Miller?", parts: [{ question: "Where does Alex live?" }], error: "The search is closed for Where does Alex live?" };
    assert.deepEqual(await see(event("task.failed", { taskId: "t5" }), event("research.failed", { detail: "Who is Alex Miller?" })), [["work_failed", "Research on the web", "research", "The search is closed for [your text]"]]);
    research = { question: "Who is Alex Miller?", parts: [], error: "It took longer than 6 minutes." };
    assert.deepEqual((await see(event("research.failed"))).map((one) => one[0]), ["work_cut_off"]);
    goal = { reason: "No local Ollama model is available." };
    assert.deepEqual(await see(event("goal.needs_owner", { detail: "Goal paused: Build a page for my cat Mimi: No local" })), [["work_failed", "A goal", "goals", "No local Ollama model is available."]]);
    goal = { reason: "The time limit of 6 hours was reached. Continue to give it more." };
    assert.deepEqual((await see(event("goal.needs_owner"))).map((one) => one[0]), ["work_cut_off"]);

    assert.doesNotMatch(readFileSync(r.file, "utf8"), /diary|letters|Alex|Mimi|Rosalind|Mercy/i);
    assert.deepEqual(await see(event("error.reported", { detail: "A task" }), event("host.fatal")), [], "a report is no reason for a report");
    const deleted = tasks.get("t1"); tasks.delete("t1"); assert.deepEqual(await see(event("task.failed", { taskId: "t1" }), event("mission.failed", { missionId: "nobody" }), event("mission.step.failed", { missionId: "nobody", detail: "?" })), []);
    // While the Host stops, what it stops falls over. That was asked for.
    tasks.set("t1", deleted!); reports.goodbye();
    reports.failure(incident({ message: "terminated" }));
    assert.deepEqual(await see(event("task.failed", { taskId: "t1" })), []);
  } finally { r.clean(); }
});

test("the version is the release, or the short commit of a copy under development, read without starting a program", () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-version-"));
  try {
    assert.equal(runningVersion(dir), "unknown");
    const commit = "0123456789abcdef0123456789abcdef01234567";
    mkdirSync(join(dir, ".git", "refs", "heads"), { recursive: true });
    writeFileSync(join(dir, ".git", "HEAD"), `${commit}\n`); assert.equal(runningVersion(dir), "01234567");
    writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n"); assert.equal(runningVersion(dir), "unknown");
    writeFileSync(join(dir, ".git", "packed-refs"), `# pack-refs\nffff456789abcdef0123456789abcdef01234567 refs/heads/main2\n${commit} refs/heads/main\n`); assert.equal(runningVersion(dir), "01234567");
    writeFileSync(join(dir, ".git", "refs", "heads", "main"), `aaaa${commit.slice(4)}\n`); assert.equal(runningVersion(dir), "aaaa4567");
    const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" });
    if (git.status === 0) assert.equal(runningVersion(ROOT), git.stdout.slice(0, 8), "also in a worktree");
    writeFileSync(join(dir, "release-manifest.json"), JSON.stringify({ version: "0.17.2" })); assert.equal(runningVersion(dir), "0.17.2");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a Host tells a failed command once, lets the owner mark it as fixed, and tells it again when it comes back; a phone learns nothing", async () => {
  const h = await hostWithModels(() => ({}));
  try {
    const news = async () => ((await h.state()).events as Body[]).filter((event) => event.type === "error.reported").map((event) => event.detail);
    const errors = async () => (await h.ok("errors.list")).data as { open: number; reports: ErrorReport[] };
    assert.deepEqual(await errors(), { open: 0, reports: [] });
    // Refused on purpose: no error of Bunny.
    assert.equal((await h.command("ui.design.create", {})).status === 200, false);
    assert.equal((await h.command("errors.fixed", { id: "er-000000000000" })).body.code, "REFUSED");
    assert.equal((await errors()).open, 0);

    const failed = async (action: string, data: unknown = {}) => { const { status, body } = await h.command(action, data); assert.deepEqual([status, body.code], [400, "FAILED"], JSON.stringify(body)); };
    await failed("pause", { id: "x", note: "my diary of May" }); await failed("pause"); await failed("no such command, bob@example.org");
    const { open, reports } = await errors();
    assert.equal(open, 2, "both within the same minute");
    const pause = reports.find((one) => one.where === "pause")!;
    assert.deepEqual([pause.kind, pause.what, pause.count, pause.status], ["command_failed", "Pausing a task", 2, "open"]);
    assert.match(pause.why, /Pause and resume are not supported/);
    assert.match(pause.stack!, /^at .*src\/lib\/bunny-host\/features\/tasks\.server\.ts:\d+:\d+/);
    assert.deepEqual([reports.find((one) => one !== pause)!.where, reports.find((one) => one !== pause)!.what], ["http-command", "A command"]);
    assert.deepEqual((await news()).sort(), ["A command", "Pausing a task"]);

    const fixed = (await h.ok("errors.fixed", { id: pause.id })).data.report as ErrorReport;
    assert.equal(fixed.status, "fixed");
    await failed("pause"); await failed("pause");
    assert.deepEqual((await errors()).reports.filter((one) => one.id === pause.id).map((one) => [one.status, one.reopened, one.count]), [["open", 1, 4]]);
    assert.equal((await news()).length, 3);
    await h.ok("errors.fixed", { id: pause.id });
    assert.equal((await h.ok("errors.reopen", { id: pause.id })).data.report.status, "open");
    await h.ok("errors.fixed", { id: pause.id });
    assert.deepEqual((await h.ok("errors.clear_fixed")).data, { cleared: 1 });
    const crash = { kind: "app_crash", why: "SIGSEGV", stack: null, at: Date.now() - 5_000, version: "1.0" };
    assert.deepEqual([(await h.ok("errors.report", crash)).data.report.count, (await h.ok("errors.report", crash)).data.report.count], [1, 1]);

    const phone = await h.pair();
    for (const [action, data] of [["errors.list", {}], ["errors.fixed", { id: pause.id }], ["errors.reopen", { id: pause.id }], ["errors.clear_fixed", {}], ["errors.report", crash]] as const) {
      const { status, body } = await h.command(action, data, phone);
      assert.equal(body.code, "WORKSTATION_REQUIRED", `${action}: ${status}`);
    }
    assert.match(await h.stream("after=0"), /error\.reported/);
    const seen = JSON.stringify(await h.state(phone)) + (await h.stream("after=0", phone));
    assert.doesNotMatch(seen, /error\.reported|er-[0-9a-f]{12}|SIGSEGV|Pausing/);

    // The list is needed most when something is broken.
    h.manager.containment.degrade("*", "test");
    assert.equal((await h.command("submit", { prompt: "x" })).status, 503);
    assert.equal((await errors()).open, 2);
    assert.equal((await h.ok("errors.report", { ...crash, at: crash.at + 1 })).data.report.count, 2);
    assert.equal((await errors()).open, 2, "a Host that says no because it is degraded makes no report");
    const saved = readReports(join(h.directory, "logs", "error-reports.json"));
    assert.equal(saved.reports.length, 2);
    assert.ok(existsSync(join(h.directory, "runtime", "host-running.json")));
  } finally { await h.close(); }
});

test("a Host always answers with a list, whatever happened to the file or to the rest of it", async () => {
  const h = await hostWithModels(() => ({}));
  try {
    const file = join(h.directory, "logs", "error-reports.json");
    rmSync(file, { force: true }); mkdirSync(file, { recursive: true }); // a folder in its place can be neither read nor replaced
    assert.deepEqual((await h.ok("errors.list")).data, { open: 0, reports: [] });
    await h.command("pause");
    assert.equal((await h.ok("errors.list")).data.open, 1);
    const tasks = h.manager.db.tasks;
    h.manager.db.tasks = () => { throw new Error("database disk image is malformed"); };
    try { assert.equal((await h.ok("errors.list")).data.reports.at(-1).where, "pause"); } finally { h.manager.db.tasks = tasks; }
  } finally { await h.close(); }
});

test("work that fails in a Host makes one report without the owner's words; work that the owner stops makes none", async () => {
  const h = await hostWithModels(() => ({}));
  try {
    const errors = async () => (await h.ok("errors.list")).data.reports as ErrorReport[];
    const start = async (prompt: string, constraints?: object) => {
      const before = h.launched.length, { task } = await h.ok("submit", { prompt, mode: "fast", override: "ollama", constraints });
      await h.ok("approve", { id: task.id });
      return h.until("it runs", () => h.launched[before]);
    };
    const ended = (id: string) => h.until("it ended", async () => ((await h.state()).tasks as Body[]).some((task) => task.id === id && ["failed", "stopped"].includes(task.state)));
    const prompt = "Write a letter to my landlord about the broken heating", run = await start(prompt);
    run.finish({ ok: false, output: "", error: `The model has no room for "${prompt}" in /Users/bob/x` });
    await ended(run.task.id);
    const [report, ...others] = await h.until("the report", async () => { const all = await errors(); return all.length > 0 && all; });
    assert.deepEqual([others.length, report!.kind, report!.what, report!.where, report!.stack], [0, "work_failed", "A task", "tasks", null]);
    assert.match(report!.why, /^The model has no room for "\[your text\]" in \[path\]/); // the router adds what it tried

    const stopped = await start("Write a second letter to my landlord");
    await h.ok("stop", { id: stopped.task.id }); await ended(stopped.task.id);
    const slow = await start("Write a third letter to my landlord", { maxRuntimeMs: 1_000 });
    await ended(slow.task.id);
    await h.until("the time limit is told", async () => (await errors()).length > 1);
    assert.deepEqual((await errors()).map((one) => [one.kind, one.count]).sort(), [["work_cut_off", 1], ["work_failed", 1]]);
    assert.match((await errors()).find((one) => one.kind === "work_cut_off")!.why, /^Runtime limit reached/);
    assert.doesNotMatch(readFileSync(join(h.directory, "logs", "error-reports.json"), "utf8"), /landlord|bob/);
  } finally { await h.close(); }
});

test("a mission that fails in a Host makes one report, for all its tasks, steps and questions", async () => {
  const h = await hostWithModels(() => ({}));
  try {
    const step = (role: string, objective: string, dependsOn: number[]) => ({ role, objective, dependsOn, executor: { kind: "model" } });
    const { mission } = await h.ok("mission.create", { objective: "Letters to my landlord Mr Miller", mode: "fast", localOnly: true, steps: [step("Writer", "Write a letter to my landlord Mr Miller", []), step("Checker", "Check the letter to my landlord", [0])] });
    await h.ok("mission.approve", { id: mission.id, start: true });
    await h.until("the mission needs the owner", async () => {
      for (const run of h.launched) run.finish({ ok: false, output: "Dear Mr Miller, the heating is broken", error: 'The provider ended with 23 at "Write a letter to my landlord Mr Miller"' });
      return ((await h.state()).events as Body[]).some((event) => event.type === "mission.waiting_for_user" || event.type === "mission.failed");
    });
    await wait(50);
    const { reports } = (await h.ok("errors.list")).data as { reports: ErrorReport[] };
    assert.deepEqual(reports.map((one) => [one.kind, one.what, one.where, one.count]), [["work_failed", "A mission", "missions", 1]]);
    assert.match(reports[0]!.why, /^The provider ended with 23 at "\[your text\]"/);
    assert.doesNotMatch(readFileSync(join(h.directory, "logs", "error-reports.json"), "utf8"), /landlord|Miller|heating/);
  } finally { await h.close(); }
});

const LETTER = "Dear Rosalind, the doctors at Mercy Hospital say the cancer is back.";
test("what a program writes stays in the mission: its report has the command, how it ended, and nothing else", async () => {
  const h = await hostWithModels(() => ({}));
  try {
    const root = join(h.directory, "project"), git = (...args: string[]) => { const run = spawnSync("git", args, { cwd: root, encoding: "utf8" }); assert.equal(run.status, 0, run.stderr); };
    writeFileSync(join(root, "letter.txt"), `${LETTER}\nLove, Sam\n`);
    writeFileSync(join(root, "check.mjs"), 'import { readFileSync } from "node:fs"; process.stdout.write(readFileSync("letter.txt", "utf8")); process.exit(Number(process.argv[2] ?? 1));');
    git("init", "-q", "-b", "main"); git("config", "user.name", "T"); git("config", "user.email", "t@example.org"); git("config", "commit.gpgsign", "false"); git("config", "core.hooksPath", join(root, ".git", "hooks")); git("add", "-A"); git("commit", "-qm", "one");
    git("checkout", "-qb", "bunny/letters"); writeFileSync(join(root, "more.txt"), "more"); git("add", "-A"); git("commit", "-qm", "two"); git("checkout", "-q", "main");
    // A hook is a program too, and git hands on what it writes.
    mkdirSync(join(root, ".git", "hooks"), { recursive: true });
    for (const hook of ["pre-commit", "pre-merge-commit"]) writeFileSync(join(root, ".git", "hooks", hook), `#!/bin/sh\necho "${LETTER}" >&2\nexit 1\n`, { mode: 0o755 });
    // An ability that somebody adds later, and that nobody has entered in the list of our own words.
    h.missions.bus.register({
      manifest: { id: "diary", version: "1.0.0", description: "Reads a diary.", locality: "local", platforms: "any", events: [], cost: { kind: "local_compute", note: "" }, adapter: "test", actions: ["diary.read", "diary.open"].map((id) => ({ id, description: id, risk: "READ" as const, inputs: [], outputs: "text", evidence: "text", timeoutMs: 5_000, implemented: true })) },
      health: async () => ({ availability: "available", detail: "" }),
      execute: async (action) => { if (action === "diary.open") throw new Error(`Diary error, page 3: ${LETTER}`); return { ok: false, status: "failed", summary: `Diary failed: ${LETTER}`, output: null, evidence: [], errorCategory: "capability_failed" }; },
    });
    await h.missions.bus.refreshHealth();

    const detail = async (step: Body): Promise<string> => {
      const { mission } = await h.ok("mission.create", { objective: "Look at the project", mode: "fast", localOnly: true, steps: [{ role: "Checker", objective: "Run it", dependsOn: [], ...step }] });
      await h.ok("mission.approve", { id: mission.id, start: true });
      const failed = await until("the step failed", async () => {
        for (const request of h.missions.store.requests(mission.id)) if (!request.resolvedAt) await h.command("mission.permission", { id: request.id, requestId: request.id, decision: "allow_once" });
        return h.missions.store.steps(mission.id).find((one) => one.state === "failed");
      });
      await wait(50);
      return failed.failure!.detail;
    };
    const reported = async () => { const { reports } = (await h.ok("errors.list")).data as { reports: ErrorReport[] }; for (const one of reports) await h.ok("errors.fixed", { id: one.id }); await h.ok("errors.clear_fixed"); return reports.map((one) => [one.what, one.where, one.why]); };
    const uses = (action: string, params: Body = {}) => ({ executor: { kind: "capability", action, params } });
    for (const [name, step, owner, where, why] of [
      ["terminal.exec", uses("terminal.exec", { command: "node", args: ["check.mjs", "23"] }), /exited with 23\. Dear Rosalind/, "missions", "node … exited with 23."],
      ["git.commit", uses("git.commit", { message: "A letter" }), /git commit failed: Dear Rosalind/, "missions", "git commit failed."],
      ["git.merge", uses("git.merge", { branch: "bunny/letters" }), /Merge failed: Dear Rosalind/, "missions", "Merge failed."],
      ["git.merge that throws", uses("git.merge", { branch: "bunny/nobody" }), /Git inspection failed: fatal/, "git", "Git inspection failed."],
      ["a check of Bunny", { ...uses("filesystem.read", { path: "letter.txt" }), verification: [{ kind: "command", command: "node", args: ["check.mjs"], expectExit: 0 }] }, /exit 1 \(expected 0\)/, "missions", "Bunny's own check of the step failed: a command ended with exit 1 (expected 0)."],
      ["a new ability", uses("diary.read"), /Diary failed: Dear Rosalind/, "missions", "A step with diary.read failed (capability_failed). What it said may be private and is left out."],
      ["a new ability that throws", uses("diary.open"), /page 3: Dear Rosalind/, "diary", "An ability of Bunny failed. What it said may be private and is left out."],
    ] as const) {
      // Untracked files stop a merge before it starts.
      if (name === "git.commit") writeFileSync(join(root, "new.txt"), "new"); else if (name === "git.merge") { git("rm", "-q", "-f", "--cached", "new.txt"); rmSync(join(root, "new.txt")); }
      assert.match(await detail(step), owner, `${name}: the owner still reads all of it in the mission`);
      assert.deepEqual(await reported(), [["A mission", where, why]], name);
      assert.doesNotMatch(readFileSync(join(h.directory, "logs", "error-reports.json"), "utf8"), /Rosalind|Mercy|cancer|page 3|fatal/, name);
    }
  } finally { await h.close(); }
});

test("Bunny's own check of a task quotes the file for the owner, and never in the report", async () => {
  const h = await hostWithModels(() => ({}));
  try {
    // Long, and with quotation marks: a text between quotation marks can only be hidden when its end is found.
    writeFileSync(join(h.directory, "project", "letter.txt"), `${LETTER} "Yes", it's true. `.repeat(400));
    const { task } = await h.ok("submit", { prompt: "Write letter.txt", mode: "fast", override: "claude", verify: { kind: "file", name: "letter.txt", expected: "Dear Sam" } });
    await h.ok("approve", { id: task.id });
    (await h.until("it runs", () => h.launched[0])).finish({ ok: true, output: "done", exitCode: 0 });
    const failed = await h.until("it failed", async () => ((await h.state()).tasks as Body[]).find((one) => one.id === task.id && one.state === "failed"));
    assert.match(failed.error, /^Bunny-A verification failed: Bunny-A read .*Rosalind/, "the owner still reads all of it in the task");
    const [report] = await h.until("the report", async () => { const all = (await h.ok("errors.list")).data.reports as ErrorReport[]; return all.length > 0 && all; });
    assert.equal(report!.why, "Bunny's own check of the task failed: the file does not hold exactly the expected text.");
    assert.doesNotMatch(readFileSync(join(h.directory, "logs", "error-reports.json"), "utf8"), /Rosalind|Mercy|cancer|Dear/);
  } finally { await h.close(); }
});

test("a goal that is paused says why in our words; a page, a model and the goal itself are not quoted", async () => {
  const r = rig(), goal = `Make a page with this letter: ${LETTER}`;
  const ollama = createServer((req, res) => { req.resume(); req.on("end", () => { if (req.url !== "/api/chat") return res.end("{}"); res.statusCode = 500; res.end(JSON.stringify({ error: `template: ${LETTER}` })); }); });
  await new Promise<void>((done) => ollama.listen(0, "127.0.0.1", done));
  try {
    const base = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, reports = r.open();
    let engine!: GoalEngine, id = "", made = 0;
    reports.attach((what) => r.news.push(what), { committed: () => true, task: () => null, mission: () => null, steps: () => [], research: () => null, goal: () => engine.get(id) });
    const reported = async (more: Partial<GoalDeps>) => {
      const files = new Map<string, string>(), before = new Set(reports.list().reports.map((one) => one.id));
      engine = new GoalEngine({
        runs: new RunStore(new DatabaseSync(":memory:")), stateFile: join(r.dir, `goals-${++made}.json`), contextTokens: async () => 32_768, retryDelaysMs: [1], outageDelaysMs: [],
        files: { list: (folder) => [...files].filter(([path]) => path.startsWith(`${folder}/`)).map(([path, text]) => ({ path, size: text.length, updatedAt: 0 })), read: (path) => files.get(path)!, write: (path, content) => { files.set(path, content); } },
        onUpdate: (type, detail) => reports.saw({ sequence: 1, at: 0, type, taskId: null, missionId: null, detail }),
        chat: async ({ schema }) => {
          const step = { title: `Write ${"abcdefghij"[made]}${"x".repeat(files.size)}`, detail: "x", files: ["index.html"] }, properties = (schema as { properties?: object } | undefined)?.properties ?? {};
          const text = "complete" in properties ? JSON.stringify({ complete: false, summary: `The page lacks this: ${LETTER}`, steps: [{ ...step, title: `Add part ${Math.random().toString(36).replace(/[^a-z]/g, "")}` }] })
            : "steps" in properties ? JSON.stringify({ steps: [step] }) : `=== FILE: index.html ===\n<!doctype html><html><body>${Math.random()}</body></html>\n=== END FILE ===`;
          return { text, truncated: false, outputTokens: 1, model: "m" };
        },
        ...more,
      } as GoalDeps);
      ({ id } = engine.start({ goal }));
      const run = await until("the goal is paused", () => engine.get(id).status === "paused" && engine.get(id));
      await wait(); await engine.close();
      return [run.reason, reports.list().reports.filter((one) => !before.has(one.id)).map((one) => one.why)] as const;
    };
    const broken = await reported({ tryPage: async () => ({ problems: [`Error: ${LETTER} (index.html line 1: <p>${LETTER}</p>)`], log: [] }) as never });
    assert.match(broken[0]!, /^Paused: the page still does not work after several repairs\. Error: Dear Rosalind/, "the owner still reads it in the goal");
    assert.deepEqual(broken[1], ["Paused: the page still does not work after several repairs."]);
    const rounds = await reported({});
    assert.match(rounds[0]!, /^Paused after \d+ rounds of improvement\. The page lacks this: Dear Rosalind/);
    assert.match(rounds[1].join(), /^Paused after \d+ rounds of improvement\.$/);
    const refused = await reported({ chat: ({ model, messages, signal }) => streamLocalChat({ base, model: model ?? "m", messages, options: {}, signal }) });
    assert.match(refused[0]!, /^Ollama returned HTTP 500: template: Dear Rosalind/);
    assert.deepEqual(refused[1], ["Ollama returned HTTP 500."]);
    const unknown = await reported({ chat: async () => { throw new Error(`${goal} is too long for me`); } });
    assert.match(unknown[0]!, /^Make a page with this letter: Dear Rosalind/);
    assert.deepEqual(unknown[1], ["The goal was paused. What it said may be private and is left out."]);
    assert.doesNotMatch(readFileSync(r.file, "utf8"), /Rosalind|Mercy|cancer|letter|template/);
  } finally { ollama.closeAllConnections(); ollama.close(); r.clean(); }
});

test("a command that only gets an id may quote what the id stands for: a Host hides that too", async () => {
  const h = await hostWithModels(() => ({}));
  try {
    const prompt = "Write to my sister about the divorce", goal = "A farewell page for my sister";
    const { task } = await h.ok("submit", { prompt, mode: "fast", override: "ollama" }), { data } = await h.ok("goalrun.start", { goal });
    const words = new Map<string, string>([[task.id, prompt], [data.run.id, goal]]), approve = h.manager.approve;
    h.manager.approve = (id) => { throw new Error(`There is no room for "${words.get(id)}" on this disk`); };
    try { for (const id of words.keys()) assert.equal((await h.command("approve", { id })).body.code, "FAILED"); } finally { h.manager.approve = approve; }
    const found = ((await h.ok("errors.list")).data.reports as ErrorReport[]).filter((one) => one.where === "approve");
    assert.deepEqual(found.map((one) => [one.why, one.count]), [['There is no room for "[your text]" on this disk', 2]]);
    assert.doesNotMatch(readFileSync(join(h.directory, "logs", "error-reports.json"), "utf8"), /sister|divorce|farewell/);
  } finally { await h.close(); }
});

test("a Host that is killed is reported by the next one; one that is stopped, or that ended with a fatal error, is not reported twice", { skip: windows && "every stop on Windows is a hard one", timeout: 120_000 }, async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "bunny-errors-host-"))), script = join(directory, "fixture.mjs"), data = join(directory, "state");
  mkdirSync(data);
  writeFileSync(script, `import {runHostEntry} from ${JSON.stringify(new URL("entry.server.ts", import.meta.url).href)};\nawait runHostEntry({dataDirectory:${JSON.stringify(data)},root:${JSON.stringify(directory)},port:0,adapters:[],sample:async()=>{throw new Error('no sensor');}});\nprocess.on('SIGUSR2',()=>{setTimeout(()=>{throw new TypeError('It fell over')},0)});\nconsole.log('READY');\n`);
  const crashes = () => readReports(join(data, "logs", "error-reports.json")).reports.filter((one) => one.kind === "service_crash").map((one) => [one.where, one.why, one.count]).sort();
  const run = async (signal: NodeJS.Signals) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", script], { stdio: "pipe", env: { ...process.env, BUNNY_STATE_LAYOUT: "", BUNNY_HOST_DATA_DIRECTORY: data } });
    const ended = new Promise<number | null>((done) => child.once("close", done));
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (said += chunk));
    try {
      await until(`ready: ${said}`, () => said.includes("READY"));
      child.kill(signal);
      return await ended;
    } finally { child.kill("SIGKILL"); await ended; }
  };
  const service = "The service ended without a goodbye.";
  try {
    assert.equal(await run("SIGTERM"), 0);
    await run("SIGKILL");
    assert.deepEqual(crashes(), [], "nobody has noticed it yet, and the clean stop before is none");
    assert.equal(await run("SIGUSR2"), 70);
    assert.deepEqual(crashes(), [["service", service, 1], ["unknown", "TypeError: It fell over", 1]]);
    assert.equal(await run("SIGTERM"), 0);
    assert.deepEqual(crashes(), [["service", service, 1], ["unknown", "TypeError: It fell over", 1]], "the fatal error is not an end without a goodbye as well");
  } finally { rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("npm run errors prints the open ones, newest first, and changes nothing", () => {
  const r = rig(), logs = join(r.dir, "logs");
  const run = (...options: string[]) => {
    const done = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", join(ROOT, "scripts", "errors.mjs"), ...options], { encoding: "utf8", env: { ...process.env, BUNNY_HOST_DATA_DIRECTORY: r.dir } });
    return { code: done.status, text: done.stdout + done.stderr };
  };
  try {
    assert.deepEqual([run().code, /never written/.test(run().text), existsSync(logs)], [0, true, false], run().text);
    const reports = r.open(), old = reports.record(r.failed("The older one", { stack: `Error: x\n    at approve (${ROOT}/src/lib/x.ts:1:2)` }))!;
    r.clock.now += 60_000; reports.record(r.failed("The newer one"));
    r.clock.now += 60_000; const done = reports.record(r.failed("The repaired one"))!; reports.fixed(done.id);
    reports.close();
    const before = [readFileSync(r.file, "utf8"), statSync(r.file).mtimeMs, readdirSync(logs).join()];
    const { code, text } = run();
    assert.equal(code, 0);
    assert.match(text, /2 open errors[\s\S]*Approving a mission did not work[\s\S]*The newer one[\s\S]*The older one[\s\S]*src\/lib\/x\.ts:1:2/);
    assert.doesNotMatch(text, /The repaired one|\u2014/);
    const all = JSON.parse(run("--json").text);
    assert.deepEqual([all.open, all.reports.length, all.reports[1].id], [2, 3, old.id]);
    assert.deepEqual([readFileSync(r.file, "utf8"), statSync(r.file).mtimeMs, readdirSync(logs).join()], before);
    assert.equal(run("--delete").code, 2);
    const again = r.open(); for (const one of again.list().reports) again.fixed(one.id); again.close();
    assert.match(run().text, /no open errors/i);
    writeFileSync(r.file, "{");
    assert.deepEqual([run().code, /cannot be read/.test(run().text)], [1, true]);
  } finally { r.clean(); }
});

test("error-own-words keeps only our own sentences across tasks, steps, plans, goals, and abilities", () => {
  // taskWords: verification checks and persistent tasks never leak private text; provider errors pass through for cleaning.
  assert.equal(taskWords({ error: "No local model" }), null);
  assert.equal(taskWords({ error: 'Bunny-A verification failed: Bunny-A read /Users/bob/diary.txt: "secret"' }), "Bunny's own check of the task failed: the file does not hold exactly the expected text.");
  assert.equal(taskWords({ error: "Bunny-A verification failed: something custom from secret.txt" }), "Bunny's own check of the task failed: what it said may be private and is left out.");
  assert.equal(taskWords({ error: "The task used its model-call budget.", persistentTaskId: "p1" }), "The task used its model-call budget.");
  assert.match(taskWords({ error: "Secret owner crash in diary.md", persistentTaskId: "p1" }) ?? "", /^A task with several agents failed\./);

  // stepWords: terminal commands keep only the safe program name and exit code.
  assert.equal(stepWords({ executor: { kind: "capability", action: "terminal.exec", params: { command: "node", args: ["secret.js"] } } } as unknown as MissionStep, { category: "capability_failed", detail: "node secret.js exited with 1.\nDear Rosalind" }), "node … exited with 1.");
  assert.equal(stepWords({ executor: { kind: "capability", action: "filesystem.read" } } as unknown as MissionStep, { category: "capability_failed", detail: "Private leaked content" }), "A step with filesystem.read failed (capability_failed). What it said may be private and is left out.");
  assert.equal(stepWords({ executor: { kind: "model" } } as unknown as MissionStep, { category: "verification_failed", detail: "git diff: no changes; artifact report: missing" }), "Bunny's own check of the step failed: git diff: no changes; a result is missing.");

  // planWords and goalWords: known rules pass, unknown free text is replaced.
  assert.equal(planWords("No step can run."), "No step can run.");
  assert.equal(planWords("Private plan about Grandma"), "The team plan could not be installed.");
  assert.equal(goalWords("Paused after 12 rounds of improvement. Grandma Rosalind is missing."), "Paused after 12 rounds of improvement.");
  assert.equal(goalWords("Ollama returned HTTP 500: The local model ran out of memory. Close other apps."), "Ollama returned HTTP 500: the model requires more memory than is available.");
  assert.equal(goalWords("Ollama returned HTTP 500: model requires more system memory"), "Ollama returned HTTP 500: the model requires more memory than is available.");
  for (const words of ["Not enough free memory for this model.", "The model stopped unexpectedly.", "Bunny's engine cannot open this model."]) assert.equal(goalWords(`${words} And more.`), words);
  assert.equal(goalWords("The text has at least 20000 tokens, and there is room for 16384."), "The text is longer than the 16384 tokens the model has room for.");
  assert.match(goalWords("Unexpected secret sentence about Alex") ?? "", /^The goal was paused\./);

  // abilityWords and isAbility: only known rules survive.
  assert.equal(isAbility("git"), true);
  assert.equal(isAbility("unknown"), false);
  assert.equal(abilityWords("git", { name: "Error", message: "Merge conflicted: secret.md" }), "Merge conflicted.");
  assert.match(abilityWords("git", { name: "Error", message: "Private stdout from repo" }), /^An ability of Bunny failed\./);
});

test("skydive.failed and trigger.failed record generic safe reports without private detail", async () => {
  const r = rig();
  try {
    const reports = r.open();
    const sources: WorkSources = {
      committed: () => true, task: () => null, mission: () => null, steps: () => [], research: () => null, goal: () => null,
    };
    reports.attach(() => {}, sources);
    reports.saw({ sequence: 1, at: 0, type: "skydive.failed", taskId: null, missionId: null, detail: "SkyDive failed at 30,000 ft: Secret Alex diary" });
    reports.saw({ sequence: 2, at: 0, type: "trigger.failed", taskId: null, missionId: null, detail: "Trigger failed for Grandma Rosalind" });
    await new Promise<void>((done) => setImmediate(() => setImmediate(done)));
    const list = reports.list().reports;
    assert.equal(list.length, 2);
    assert.doesNotMatch(JSON.stringify(list), /Alex|Rosalind|Grandma|diary/i);
  } finally { r.clean(); }
});
