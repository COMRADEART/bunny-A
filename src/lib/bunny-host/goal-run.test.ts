import { RunStore } from "./runs.server.ts";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addedTwice, checkFile, copiedEntry, entriesWanted, fitCode, fitText, lostEntries, onlyLooks, withoutRepeats, codeClues, fitHistory, fitMemory, GoalEngine, GOAL_FORMAT, GOAL_SCHEMA, joinReply, looseFind, mergeOutput, missingReferences, parseOutput, stitch, type GoalChat, type GoalDeps } from "./goal-run.server.ts";
import { openDb, removeFolder } from "./test-db.fixture.ts";
/** Everything the engine wrote down. */
const savedRuns = (dir: string) => { const db = new DatabaseSync(join(dir, "runs.sqlite")); try { return JSON.stringify([db.prepare("SELECT * FROM runs").all(), db.prepare("SELECT * FROM run_steps").all()]); } finally { db.close(); } };

const signalless = (text: string, truncated = false) => ({ text, truncated, outputTokens: 1, model: "fake" });
const file = (name: string, body: string, notes = "") => `=== FILE: ${name} ===\n${body}\n=== END FILE ===\n${notes ? `=== NOTES ===\n${notes}\n=== END NOTES ===` : ""}`;
const plan = (...titles: string[]) => JSON.stringify({ steps: titles.map((title) => ({ title, detail: title, files: [`${title}.js`] })) });
const verdict = (complete: boolean, ...titles: string[]) => JSON.stringify({ complete, summary: "sum", steps: titles.map((title) => ({ title, detail: title, files: [`${title}.js`] })) });
type Ask = { kind: "plan" | "review" | "step"; prompt: string; tokens: number; model: string | null };

/** Final checks answer "nothing to change" unless a test says otherwise. */
const FINE = "=== NOTES ===\nfine\n=== END NOTES ===";
function rig(answer: (ask: Ask, index: number, signal: AbortSignal) => ReturnType<GoalChat> | string, options: { context?: number; dir?: string; files?: Map<string, string>; checks?: boolean; outageDelaysMs?: number[]; /** What using the page showed. */ page?: string[] } & Pick<GoalDeps, "memory" | "memoryMs" | "pickModel" | "tryPage"> = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "bunny-goal-test-"));
  const files = options.files ?? new Map<string, string>(), asks: Ask[] = [];
  let clock = 0;
  const awake = { now: 0, times: 0 }, events: { type: string; detail: string }[] = [];
  const times = new Map<string, number>();
  const deps: GoalDeps = {
    tryPage: options.tryPage,
    runs: new RunStore(openDb(join(dir, "runs.sqlite"))), stateFile: join(dir, "goals.json"),
    contextTokens: async () => options.context ?? 32_768,
    retryDelaysMs: [1, 1, 1],
    outageDelaysMs: options.outageDelaysMs ?? [],
    keepAwake: () => { awake.now++; awake.times++; return () => { awake.now--; }; },
    files: {
      list: (folder) => [...files].filter(([path]) => path.startsWith(`${folder}/`)).map(([path, text]) => ({ path, size: text.length, updatedAt: times.get(path) ?? 0 })),
      read: (path) => files.get(path)!,
      write: (path, content) => { files.set(path, content); times.set(path, ++clock); },
    },
    memory: options.memory, memoryMs: options.memoryMs, pickModel: options.pickModel,
    onUpdate: (type, detail) => { events.push({ type, detail }); },
    chat: async ({ model, messages, schema, maxTokens, signal }) => {
      const prompt = messages.map((message) => message.content).join("\n");
      const ask: Ask = { kind: !schema ? "step" : "complete" in (schema as { properties: object }).properties ? "review" : "plan", prompt, tokens: Math.ceil(prompt.length / 3) + maxTokens, model };
      asks.push(ask);
      const reply = /THIS STEP: Check:/.test(prompt) && !options.checks ? FINE : await answer(ask, asks.length - 1, signal);
      return typeof reply === "string" ? signalless(reply) : reply;
    },
  };
  if (options.page) deps.tryPage = async () => ({ problems: [], log: options.page! });
  const freed: string[] = [];
  deps.unload = async (model) => { freed.push(model); throw new Error("Ollama is gone"); };
  const engine = new GoalEngine(deps);
  const until = async (id: string, status: string) => {
    for (let i = 0; i < 600; i++) { if (engine.get(id).status === status) return engine.get(id); await new Promise((done) => setTimeout(done, 10)); }
    assert.fail(`still ${engine.get(id).status}: ${engine.get(id).reason}`);
  };
  return { engine, files, asks, events, freed, awake, dir, until, clean: async () => { await engine.close(); removeFolder(dir); } };
}
const inFolder = (files: Map<string, string>, folder: string, name: string) => files.get(`${folder}/${name}`);

test("goal: plans, builds every step, extends itself after a review and finishes", async () => {
  let reviews = 0;
  const r = rig((ask) => ask.kind === "plan" ? plan("a", "b") : ask.kind === "review" ? (++reviews === 1 ? verdict(false, "c") : verdict(true))
    : file(`${/THIS STEP: (\w+)/.exec(ask.prompt)![1]}.js`, "let ok = 1;", "remember ok"));
  try {
    const run = await r.until(r.engine.start({ goal: "make it" }).id, "completed");
    assert.deepEqual(run.steps.map((step) => `${step.title}:${step.state}`), ["a:done", "b:done", "Check: follow everything from start to end:done", "c:done"]);
    for (const name of ["a.js", "b.js", "c.js"]) assert.equal(inFolder(r.files, run.folder, name), "let ok = 1;\n");
    assert.match(r.asks.at(-1)!.prompt, /remember ok/, "notes reach later calls");
  } finally { await r.clean(); }
});

test("goal: the model's memory is given back when no goal is left, not between goals", async () => {
  let go = () => {}, plans = 0;
  const held = new Promise<void>((done) => { go = done; });
  const r = rig(async (ask) => ask.kind === "plan" ? (++plans === 2 && await held, signalless(plan("a"))) : ask.kind === "review" ? signalless(verdict(true)) : signalless(file("a.js", "let ok = 1;")));
  try {
    const first = r.engine.start({ goal: "one" }), second = r.engine.start({ goal: "two" });
    await r.until(first.id, "completed");
    await r.until(second.id, "running");
    assert.deepEqual(r.freed, [], "the next goal needs the same model");
    go();
    await r.until(second.id, "completed");
    await new Promise((done) => setTimeout(done, 20));
    assert.deepEqual(r.freed, ["fake"], "once, and a failure to unload harms nothing");
    assert.equal(r.engine.get(second.id).status, "completed");
  } finally { go(); await r.clean(); }
});

test("goal: work far larger than the window never sends more than the window", async () => {
  const big = `let x = "${"y".repeat(9_000)}";`;
  const names = Array.from({ length: 10 }, (_, i) => `part${i}`);
  let reviews = 0;
  const r = rig((ask) => ask.kind === "plan" ? plan(...names) : ask.kind === "review" ? verdict(++reviews > 3, "more") : /Shorten these/.test(ask.prompt) ? "short notes"
    : file(`${/THIS STEP: (\w+)/.exec(ask.prompt)![1]}.js`, big, "n".repeat(700)), { context: 8_192 });
  try {
    const run = await r.until(r.engine.start({ goal: "huge", seed: "s".repeat(90_000) }).id, "completed");
    const total = [...r.files.values()].reduce((sum, text) => sum + text.length, 0);
    assert.ok(total > 8_192 * 3 * 4, "the work is several windows large");
    assert.ok(Math.max(...r.asks.map((ask) => ask.tokens)) <= 8_192, `largest call ${Math.max(...r.asks.map((ask) => ask.tokens))}`);
    assert.ok(run.notes.length <= 6_800);
  } finally { await r.clean(); }
});

test("goal: a reply cut off by the model is continued and joined", async () => {
  const whole = file("a.js", `let start = 1;\n${Array.from({ length: 40 }, (_, i) => `// line of code ${i}\n`).join("")}let end = 2;`);
  const r = rig((ask) => ask.kind === "plan" ? plan("a") : ask.kind === "review" ? verdict(true) : /was cut off/.test(ask.prompt) ? signalless(`\`\`\`js\n${whole.slice(260)}`) as never : signalless(whole.slice(0, 300), true) as never);
  try {
    const run = await r.until(r.engine.start({ goal: "long" }).id, "completed");
    assert.equal(inFolder(r.files, run.folder, "a.js"), parseOutput(whole).files[0]!.content);
  } finally { await r.clean(); }
});

test("goal: broken code goes back for repair and never replaces a working file", async () => {
  let steps = 0;
  const r = rig((ask) => {
    if (ask.kind === "plan") return plan("a", "again");
    if (ask.kind === "review") return verdict(true);
    steps++;
    if (steps === 1) return file("a.js", "const dirLight.position.set(20, 30, 10);");
    if (steps === 2) { assert.match(ask.prompt, /last attempt has these problems[\s\S]*a\.js/); return file("a.js", "let works = 1;"); }
    return file("a.js", "let broken = ;");
  });
  try {
    const run = await r.until(r.engine.start({ goal: "fix" }).id, "completed");
    assert.equal(inFolder(r.files, run.folder, "a.js"), "let works = 1;\n");
    assert.deepEqual(run.steps.map((step) => step.state), ["done", "problem", "done"]);
    assert.match(run.steps[1]!.note!, /a\.js/);
  } finally { await r.clean(); }
});

test("goal: cannot be finished while a page loads a file that does not exist", async () => {
  let reviews = 0;
  const r = rig((ask) => ask.kind === "plan" ? plan("page") : ask.kind === "review" ? (reviews++, verdict(true))
    : /Fix remaining/.test(ask.prompt.split("THIS STEP:")[1]!) ? file("game.js", "let g = 1;") : file("index.html", '<html><script src="game.js"></script></html>'));
  try {
    const run = await r.until(r.engine.start({ goal: "page" }).id, "completed");
    assert.equal(reviews, 2);
    assert.ok(inFolder(r.files, run.folder, "game.js"));
  } finally { await r.clean(); }
});

test("goal: a file name cannot leave the goal's folder", async () => {
  const bad = ["../../escape.js", "/../../escape.js", "a/../../escape.js", "..\\..\\escape.js", ".hidden/x.js"];
  let at = 0;
  const r = rig((ask) => ask.kind === "plan" ? plan("a", "b") : ask.kind === "review" ? verdict(true) : file(bad[at++ % bad.length]!, "let x = 1;"));
  try {
    const run = await r.until(r.engine.start({ goal: "escape" }).id, "completed");
    assert.deepEqual([...r.files.keys()], []);
    assert.deepEqual(run.steps.map((step) => step.state), ["problem", "problem"]);
  } finally { await r.clean(); }
});

test("goal: a restart continues the interrupted step and keeps finished ones", async () => {
  const files = new Map<string, string>();
  const first = rig((ask, _i, signal) => ask.kind === "plan" ? plan("a", "b") : /THIS STEP: a/.test(ask.prompt) ? file("a.js", "let a;")
    : new Promise((_done, fail) => signal.addEventListener("abort", () => fail(new Error("aborted")))) as never, { files });
  const id = first.engine.start({ goal: "resume" }).id;
  while (first.engine.get(id).steps[1]?.state !== "running") await new Promise((done) => setTimeout(done, 5));
  await first.engine.close();
  const second = rig((ask) => { assert.notEqual(ask.kind, "plan"); return ask.kind === "review" ? verdict(true) : file("b.js", "let b;"); }, { dir: first.dir, files });
  try {
    second.engine.resumeAll();
    const run = await second.until(id, "completed");
    assert.deepEqual(second.asks.map((ask) => ask.kind), ["step", "step", "review"]);
    assert.deepEqual(run.steps.map((step) => step.state), ["done", "done", "done"]);
  } finally { await second.clean(); }
});

test("goal: outages and unreadable plans are retried; a lasting one pauses with the reason, and Continue works", async () => {
  let down = true, calls = 0;
  const r = rig((ask) => {
    calls++;
    if (down) throw new Error("fetch failed");
    if (ask.kind === "plan") return calls % 2 ? "{not json" : plan("a");
    return ask.kind === "review" ? verdict(true) : file("a.js", "let a;");
  });
  try {
    const id = r.engine.start({ goal: "outage" }).id;
    assert.match((await r.until(id, "paused")).reason!, /fetch failed/);
    assert.equal(calls, 4);
    down = false;
    r.engine.resume(id);
    await r.until(id, "completed");
  } finally { await r.clean(); }
});

test("goal: pause, stop, notes and the queue", async () => {
  let release = () => {}, hold = true;
  const r = rig((ask, _i, signal) => {
    if (ask.kind === "plan") return plan("a");
    if (ask.kind === "review") return verdict(true);
    if (!hold) return file(/Your note/.test(ask.prompt.split("THIS STEP:")[1]!) ? "note.js" : "a.js", "let a;");
    return new Promise((done, fail) => { release = () => done(signalless(file("a.js", "let a;"))); signal.addEventListener("abort", () => fail(new Error("aborted"))); }) as never;
  });
  try {
    const one = r.engine.start({ goal: "one" }).id, two = r.engine.start({ goal: "two" }).id;
    while (r.engine.get(one).steps[0]?.state !== "running") await new Promise((done) => setTimeout(done, 5));
    assert.equal(r.engine.get(two).status, "queued", "one goal at a time");
    await r.engine.stop(two);
    assert.equal((await r.engine.stop(one, "paused")).steps[0]!.state, "pending");
    hold = false; release();
    r.engine.steer(one, "make it green");
    const run = await r.until(one, "completed");
    assert.ok(r.asks.some((ask) => /THE OWNER ADDED:\n- make it green/.test(ask.prompt)));
    assert.equal(run.steps.length, 3);
    assert.equal(r.engine.get(two).status, "stopped");
    assert.throws(() => r.engine.start({ goal: " " }));
    assert.throws(() => r.engine.start({ goal: "x", hours: 1000 }));
  } finally { await r.clean(); }
});

test("goal: a damaged state file is set aside", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-goal-test-"));
  writeFileSync(join(dir, "goals.json"), "{broken");
  const r = rig(() => "", { dir });
  assert.deepEqual(r.engine.snapshot().runs, []);
  await r.clean();
});

test("goal: entries and names that a change adds a second time are found, ordinary repetition is not", () => {
  const list = (...names: string[]) => `const heroes = [\n${names.map((name) => `  { name: "${name}", "team": "Solo", "size": 1 },\n`).join("")}];\n`;
  const map = (...names: string[]) => `const ICONS = { // "Loki": here\n  ${names.map((name) => `"${name}": "{"`).join(", ")}\n};\n`;
  assert.deepEqual(addedTwice(list("Hulk", "Thor", "Loki"), list("Hulk", "Thor", "Loki", "Wasp", "Thor")), ["Thor"]);
  assert.deepEqual(addedTwice(map("Loki", "Blade"), map("Loki", "Blade", "Namor", "Loki", "Blade")), ["Loki", "Blade"]);
  const long = `  { name: "Thor", powers: "Flight, and control over thunder and lightning." },\n`, rows = (n: number) => `const heroes = [\n${long.repeat(n)}];\n`;
  assert.deepEqual([copiedEntry(rows(1), rows(2)), copiedEntry(rows(2), rows(2)), copiedEntry("", rows(1)), copiedEntry("", "  { x: 0, y: 0 },\n".repeat(9))], [long.trim(), null, null, null], "one entry copied word for word is a mistake already; short equal rows are not");
  assert.deepEqual(addedTwice(map("Loki", "Loki"), map("Loki", "Loki", "Namor")), [], "it was so before this change");
  assert.deepEqual(addedTwice("", list("Hulk", "Thor", "Wasp") + map("Hulk", "Thor") + map("Hulk", "Thor").replace("ICONS", "COLORS")), [], "the same name in different lists");
});
test("goal: a step that wants many more entries in a list is told from other steps", () => {
  assert.equal(entriesWanted("Expand dataset to a comprehensive Marvel hero list. Add many more heroes across more teams", 50), 40);
  assert.equal(entriesWanted("Expand the dataset. Add many more heroes (100+) across more teams", 50), 40, "never more than that in one step");
  assert.equal(entriesWanted("Add 20 more recipes", 12), 20);
  assert.equal(entriesWanted("Extend the list to 60 heroes", 45), 15);
  assert.equal(entriesWanted("Extend the list to 60 heroes", 60), 0);
  for (const other of ["Extend the list with sorting", "Add 20 px of padding to the cards", "Add 3 more heroes", "Extend HERO_GLYPHS with a unique emoji per new hero", "Remove 20 duplicate heroes from the list", "Add a list view"]) assert.equal(entriesWanted(other, 50), 0, other);
});
test("goal: list entries are known whatever stands before their name, and lists inside them are not", () => {
  const list = (...names: string[]) => `const all = [\n${names.map((name, i) => `  { id: ${i + 1}, "class": 'Bird', name: "${name}" },\n`).join("")}];\n`;
  assert.deepEqual(lostEntries(list("Owl", "Emu", "Kiwi"), list("Owl", "Kiwi"), "Check the filter"), ["Emu"]);
  assert.deepEqual(addedTwice(list("Owl", "Emu", "Kiwi"), list("Owl", "Emu", "Kiwi", "Owl", "Emu", "Kiwi")), ["Owl", "Emu", "Kiwi"]);
  const films = (...heroes: string[]) => `const all = [\n${heroes.map((name) => `  {\n    name: "${name}",\n    films: [\n      { title: "One" },\n      { title: "Two" },\n      { title: "Three" },\n    ],\n  },\n`).join("")}];\n`;
  assert.deepEqual(addedTwice(films("Hulk"), films("Hulk", "Thor")), [], "two heroes may be in the same films");
});
test("goal: lists that repeat names on purpose are left alone", () => {
  const types = `const TYPES = [\n${["slime", "bat", "ghost", "boss"].map((name) => `  { name: "${name}", hp: 3, speed: 2 },\n`).join("")}];\n`;
  const at = (...places: [string, number][]) => `const LEVEL = [\n${places.map(([name, x]) => `  { name: "${name}", x: ${x}, y: 20 },\n`).join("")}];\n`;
  const level = at(["slime", 10], ["slime", 50], ["bat", 90], ["bat", 120], ["ghost", 150], ["ghost", 180]);
  for (const [before, after] of [["", level], [types, types + level], [at(["slime", 10], ["bat", 90], ["ghost", 150]), level]] as const) {
    assert.equal(withoutRepeats(before, after), after);
    assert.deepEqual(addedTwice(before, after), []);
  }
  assert.deepEqual(lostEntries(level, at(["slime", 10], ["bat", 90]), "Make the level easier"), []);
  const note = `  { freq: 440, duration: 0.25, type: "square", volume: 0.5 },\n`;
  assert.equal(copiedEntry("", `const song = [\n${note}${note}];`), null);
});
test("goal: entries added once more are taken out and the new ones stay", () => {
  const line = (name: string, more = "") => `  { id: 1, name: "${name}", team: "x"${more} },\n`, list = (...lines: string[]) => `const all = [\n${lines.join("")}];\n`;
  const old = list(line("Owl"), line("Emu"), line("Rhea"));
  assert.equal(withoutRepeats(old, list(line("Owl"), line("Emu"), line("Rhea"), line("Kiwi"), line("Owl", ", big: 1"), line("Emu"))), list(line("Owl"), line("Emu"), line("Rhea"), line("Kiwi")));
  assert.equal(withoutRepeats(old, list(line("Owl", ", big: 1"), line("Kiwi"), line("Owl"), line("Emu"))), list(line("Kiwi"), line("Owl"), line("Emu")), "the one that was there stays, wherever the new one stands");
  assert.equal(withoutRepeats(old, list(line("Owl"), line("Emu"), line("Kiwi"), line("Kiwi"))), list(line("Owl"), line("Emu"), line("Kiwi")), "new ones count too");
  for (const kept of [list(line("Owl", ", big: 1"), line("Emu")), list(line("Emu"))]) assert.equal(withoutRepeats(old, kept), kept, "changed or removed is not repeated");
  const twice = list(line("Owl"), line("Owl"));
  assert.equal(withoutRepeats(twice, twice), twice, "what was there twice before is not this change's doing");
});
test("goal: list entries that vanish without being asked to are found", () => {
  const list = (...names: string[]) => `const heroes = [\n${names.map((name) => `  { name: "${name}", team: "x" },\n`).join("")}];\n`;
  const all = list("Hulk", "Thor", "Wasp"), less = list("Hulk", "Wasp");
  assert.deepEqual(lostEntries(all, less, "Sanity-check the filters"), ["Thor"]);
  assert.deepEqual(lostEntries(list("Hulk", "Thor", "Thor"), list("Hulk"), "Remove duplicate Thor entry"), ["Thor"], "one of two should stay");
  assert.deepEqual(lostEntries(list("Hulk", "Thor", "Thor"), list("Hulk", "Thor"), "Clean up"), []);
  for (const step of ["Remove Thor from the list", "Merge similar heroes", "Simplify the list", "Rewrite the heroes with better balance"]) assert.deepEqual(lostEntries(all, less, step), [], "asked for");
  assert.deepEqual(lostEntries(all, list("Hulk", "Thor Odinson", "Wasp"), "Improve the names"), [], "renamed, not lost");
  assert.deepEqual(lostEntries(all, "const heroes = load();", "Move the data to data.js"), [], "the whole list went elsewhere");
});
test("goal: a step that only looks again is told from one that changes something", () => {
  for (const title of ["Final verification", "Verify the filters", "Test everything", "Sanity-check rendering and filters after expansion", "Double check the modal", "Final Check", "Quick review of the code", "Re-verify counts and rendering after rebalancing", "Recheck the filter"]) assert.ok(onlyLooks(title), title);
  for (const title of ["Checkout page", "Add a check for empty names", "Fix the quick filter", "Final polish", "Testimonials section", "Reviews list", "Retest button for the quiz", "Reviewer names", "Check-in page", "Review section for products", "Test mode for the quiz", "Check boxes for each task", "Test data"]) assert.ok(!onlyLooks(title), title);
});
test("goal: edits, checks and joining", async () => {
  const edit = parseOutput("=== EDIT: a.js ===\n<<<<<<< FIND\nold\n=======\nnew\n>>>>>>> REPLACE\n=== END EDIT ===");
  assert.deepEqual(edit.edits, [{ path: "a.js", find: "old", replace: "new" }]);
  assert.equal(parseOutput("=== FILE: a.js ===\nlet a").open, true);
  assert.equal(stitch("const theLongValueName = 12", "const theLongValueName = 1234;"), "const theLongValueName = 1234;");
  assert.deepEqual(await checkFile("m.js", "import * as T from './t.js';\nexport const a = 1;"), []);
  assert.equal((await checkFile("m.js", "import x from './t.js';\nlet a = ;")).length, 1);
  assert.equal((await checkFile("i.html", "<html><script>let a = 1;")).length, 2);
  assert.deepEqual(await checkFile("i.html", '<html><script type="importmap">{"imports":{}}</script><script>let a = 1;</script></html>'), []);
  assert.equal((await checkFile("a.js", "let a = 1;\n// ... rest of the code\n")).length, 1);
  assert.deepEqual(missingReferences(new Map([["index.html", '<script src="https://x.y/a.js"></script><script src="js/a.js"></script>'], ["js/a.js", ""]])), []);
});

test("chat history: an answer longer than the room keeps its ending, and the newest turns win", () => {
  const long = `${"a".repeat(30_000)}THE END`;
  const kept = fitHistory([{ content: "oldest" }, { content: long }, { content: "continue" }], 5_000);
  assert.equal(kept.length, 2);
  assert.ok(kept[0]!.content.endsWith("THE END") && kept[0]!.content.length <= 5_000);
  assert.equal(kept[1]!.content, "continue");
});

const BROKEN = `const ctx = document.getElementById("c").getContext("2d");
const player = { x: 1, y: 2, width: 50, height: 50 };
let bits = [];
function hit(a, b) { return !(b.x > a.x + a.w || b.y > a.y + a.h); }
function boom() { bits.push({ x: 1, y: 1, life: 1.0 }); }
function draw() { for (const p of bits) ctx.fillRect(p.x, p.y, player.width, player.height); if (hit(player, player)) boom(); requestAnimationFrame(draw); }
draw();`;

test("goal: names that do not add up are found, and working code raises no clue", () => {
  const page = '<html><canvas id="c"></canvas><script src="g.js"></script></html>';
  const clues = codeClues(new Map([["index.html", page], ["g.js", BROKEN]]));
  assert.equal(clues.length, 2, clues.join("\n"));
  assert.match(clues[0]!, /never set anywhere.*\.w, a?\.?.*h/s);
  assert.match(clues[1]!, /never used.*life/s);
  assert.deepEqual(codeClues(new Map([["index.html", page], ["g.js", BROKEN.replace("a.w", "a.width").replace("a.h", "a.height").replace(", life: 1.0", "")]])), []);
  assert.match(codeClues(new Map([["index.html", page], ["g.js", 'document.getElementById("nope").remove();']]))[0]!, /nope/);
});

const change = (find: string, replace: string, path = "a.js") => `=== EDIT: ${path} ===\n<<<<<<< FIND\n${find}\n=======\n${replace}\n>>>>>>> REPLACE\n=== END EDIT ===`;
test("goal: changes in labelled sections are read, however the model closes them", () => {
  const part = (find: string, replace: string, end = "=== END EDIT ===") => `=== EDIT: a.js ===\n--- FIND ---\n${find}\n--- REPLACE ---\n${replace}${replace && "\n"}${end}`;
  const read = (text: string) => { const out = parseOutput(text); return [out.open, out.edits.map((item) => [item.path, item.find, item.replace])]; };
  for (const end of ["=== END EDIT ===", "--- END EDIT ===", "--- END EDIT ---", "=== END EDIT ---", `--- END EDIT ${"=".repeat(60)}`, "=== END EDIT ======  ", "--- REPLACE ---\n=== END EDIT ===", "--- END REPLACE ---\n=== END EDIT ==="])
    assert.deepEqual(read(`${part("a\n  b", "c", end)}\n\n${part("d", "", end)}\n=== NOTES ===\nn\n=== END NOTES ===`), [false, [["a.js", "a\n  b", "c"], ["a.js", "d", ""]]], end);
  assert.deepEqual(read("=== EDIT: a.js ===\n--- FIND ---\na\n--- REPLACE ---\nb\n--- FIND ---\nc\n--- REPLACE ---\nd\n=== END EDIT ==="), [false, [["a.js", "a", "b"], ["a.js", "c", "d"]]], "two changes in one block");
  assert.deepEqual(read(part("a", "b\n---")), [false, [["a.js", "a", "b"]]], "a mark begun and left is no code");
  assert.deepEqual(read(part("a", "---", "=== END EDIT ===").replace("a.js", "a.md")), [false, [["a.md", "a", "---"]]], "in a text it is a line");
  for (const [find, replace] of [["--- FIND ---", "=== REPLACE ---"], ["=== FIND ===", "=== REPLACE ==="], ["--- FIND ---", "--- REPLACE ==="]])
    assert.deepEqual(read(part("a", "b").replace("--- FIND ---", find!).replace("--- REPLACE ---", replace!)), [false, [["a.js", "a", "b"]]], `${find} ${replace}`);
  const open = (find: string, replace: string) => part(find, replace, "--- REPLACE ---\n");
  assert.deepEqual(read(`${open("a", "b")}\n${open("c", "")}\n=== NOTES ===\nn\n=== END NOTES ===`), [false, [["a.js", "a", "b"], ["a.js", "c", ""]]], "the next block begins, so this one is over");
  assert.equal(read(`${open("a", "b")}\n=== FILE: b.js ===\nlet b`)[0], true, "a file that is not finished stays open");
  assert.equal(parseOutput(file("a.md", "=== REPLACE ---")).files[0]!.content, "=== REPLACE ---\n", "in a whole file it is a line like any other");
  assert.equal(parseOutput("=== EDIT: a.js ===\n--- FIND ---\na\n--- REPLACE ---\nb").open, true);
  // Closing with a line that looks like the divider is what small models trip over.
  assert.doesNotMatch(GOAL_FORMAT, /^={5,}$/m);
  assert.equal(parseOutput(GOAL_FORMAT.slice(GOAL_FORMAT.indexOf("=== FILE"))).edits.length, 1, "the format shown to the model is one that is read");
});
test("goal: a line break the model forgot between two blocks loses nothing", () => {
  const out = parseOutput(`${change("a", "b")}${change("c", "d")}=== NOTES ===\nn\n=== END NOTES ===`);
  assert.deepEqual([out.open, out.edits.map((item) => item.find + item.replace), out.notes], [false, ["ab", "cd"], "n"]);
  assert.equal(parseOutput(change("a", "b").replace("REPLACE\n", "REPLACE")).edits.length, 1);
  const text = "const line = '=== END EDIT ===';\nconst eq = a === b;";
  assert.equal(parseOutput(file("a.js", text)).files[0]!.content, `${text}\n`, "ordinary code is left as it is");
});
test("goal: a continuation that starts over replaces the unfinished part, and keeps what was finished", () => {
  const before = `${file("done.js", "let d = 1;")}\n=== FILE: a.js ===\nlet half = `;
  const joined = parseOutput(joinReply(before, file("a.js", "let whole = 1;", "n")));
  assert.deepEqual([joined.open, joined.files.map((item) => `${item.path}:${item.content.trim()}`)], [false, ["done.js:let d = 1;", "a.js:let whole = 1;"]]);
  assert.equal(parseOutput(joinReply(`${change("a", "b")}\n=== EDIT: a.js ===\n<<<<<<< FIND`, change("a", "c"))).edits.length, 1, "the same file is not changed twice");
  assert.equal(parseOutput(joinReply(before, "1;\n=== END FILE ===")).files[1]!.content, "let half = 1;\n", "a real continuation is still joined");
});
test("goal: a cut-off reply whose continuation starts over still gives one whole file", async () => {
  let builds = 0;
  const r = rig(async (ask) => ask.kind === "plan" ? signalless(plan("a")) : ask.kind === "review" ? signalless(verdict(true))
    : ++builds === 1 ? { ...signalless("=== FILE: a.js ===\nlet half = "), truncated: true } : signalless(file("a.js", "let whole = 1;")));
  try {
    const run = await r.until(r.engine.start({ goal: "one" }).id, "completed");
    assert.equal(inFolder(r.files, run.folder, "a.js"), "let whole = 1;\n");
    assert.equal(builds, 2);
  } finally { await r.clean(); }
});
test("goal: a reply the model ended by itself without closing it is not continued again and again", async () => {
  let builds = 0;
  const r = rig((ask) => ask.kind === "plan" ? plan("a") : ask.kind === "review" ? verdict(true) : (builds++, "=== FILE: a.js ===\nlet x = 1;\n"));
  try {
    await r.until(r.engine.start({ goal: "one" }).id, "completed");
    assert.ok(builds <= 12, `${builds} calls for one step`);
  } finally { await r.clean(); }
});

test("goal: a reply that got stuck repeating itself is asked for again, never continued", async () => {
  for (const stuckTimes of [1, 99]) {
    let builds = 0;
    const good = file("a.js", "let ok = 1;");
    const r = rig(async (ask) => ask.kind === "plan" ? signalless(plan("a")) : ask.kind === "review" ? signalless(verdict(true))
      : (assert.ok(!/Your reply was cut off/.test(ask.prompt)), ++builds <= stuckTimes ? { ...signalless(`=== EDIT: a.js ===\n${"=======\n".repeat(300)}`), looped: true } : signalless(good)));
    try {
      const run = await r.until(r.engine.start({ goal: "one" }).id, "completed");
      assert.equal(run.steps[0]!.state, stuckTimes === 1 ? "done" : "problem", "it is not asked for ever");
      if (stuckTimes === 1) assert.equal(builds, 2);
    } finally { await r.clean(); }
  }
});

test("goal: a model that ends without writing anything is asked once more, then in another way", async () => {
  for (const emptyTimes of [1, 99]) {
    let written = 0, listed = 0;
    const r = rig((ask) => {
      if (ask.kind === "review") return verdict(true);
      if (ask.kind === "plan" && !/THIS STEP/.test(ask.prompt)) return plan("a");
      if (ask.kind === "plan") { listed++; return JSON.stringify({ changes: [{ file: "a.js", find: "", replace: "let ok = 1;" }], notes: "" }); }
      return ++written <= emptyTimes ? "" : file("a.js", "let ok = 1;");
    });
    try {
      const run = await r.until(r.engine.start({ goal: "one" }).id, "completed");
      assert.equal(run.steps[0]!.state, "done");
      assert.equal(inFolder(r.files, run.folder, "a.js")!.trim(), "let ok = 1;");
      assert.equal(written, 2, "the same request is not sent again and again");
      assert.equal(listed, emptyTimes === 1 ? 0 : 1, "JSON is the other way, and only when needed");
    } finally { await r.clean(); }
  }
});

test("goal: a change that quotes the file wrongly is answered with the lines that are really there", () => {
  const code = "const speed = 4;\nfunction drawHero(ctx, hero) {\n  ctx.fillStyle = hero.color;\n  ctx.fillRect(hero.x, hero.y, 20, 30);\n}\nfunction drawCar(ctx, car) {\n  ctx.fillStyle = car.color;\n  ctx.fillRect(car.x, car.y, 40, 20);\n}\n";
  const say = (find: string) => mergeOutput(new Map([["game.js", code]]), { files: [], edits: [{ path: "game.js", find, replace: "x" }] }).problems[0]!;
  const said = say("function drawHero(ctx, hero) {\n  ctx.fillStyle = 'green';\n  ctx.fillRect(hero.x, hero.y, 20, 30);");
  assert.match(said.split("\n")[0]!, /does not match the file/);
  assert.ok(said.includes("function drawHero(ctx, hero) {\n  ctx.fillStyle = hero.color;\n  ctx.fillRect(hero.x, hero.y, 20, 30);"), said);
  assert.ok(!said.includes("drawCar"), "only the place that was meant");
  assert.equal(say("import { nothing } from 'elsewhere';\nstartEverything();").includes("\n"), false, "no guess when nothing is close");
});

test("goal: a change that cannot be read is asked for again, also in a check, where changing nothing is allowed", async () => {
  const checks: string[] = [];
  const r = rig((ask) => {
    if (ask.kind === "plan") return plan("a", "Check everything");
    if (ask.kind === "review") return verdict(true);
    if (/THIS STEP: a/.test(ask.prompt)) return file("a.js", "let speed = 4;");
    checks.push(ask.prompt);
    return checks.length === 1 ? "=== EDIT: a.js ===\nFIND:\nlet speed = 4;\nREPLACE:\nlet speed = 5;\n=== END EDIT ===" : change("let speed = 4;", "let speed = 5;");
  });
  try {
    const run = await r.until(r.engine.start({ goal: "one" }).id, "completed");
    assert.equal(checks.length, 2);
    assert.match(checks[1]!, /a\.js.*could not be read/);
    assert.equal(inFolder(r.files, run.folder, "a.js"), "let speed = 5;\n");
  } finally { await r.clean(); }
});

test("goal: a step whose work is there already is not sent back for changing nothing", async () => {
  const run = async (says: string, files = ["a.js"]) => {
    let asked = 0;
    const r = rig((ask) => {
      if (ask.kind === "plan") return JSON.stringify({ steps: [{ title: "a", detail: "a", files: ["a.js"] }, { title: "b", detail: "b", files }] });
      if (ask.kind === "review") return verdict(true);
      if (/THIS STEP: a/.test(ask.prompt)) return file("a.js", "let speed = 4;");
      return ++asked === 1 ? `=== NOTES ===\n${says}\n=== END NOTES ===` : files.map((name) => file(name, "let speed = 5;")).join("\n");
    });
    try { const done = await r.until(r.engine.start({ goal: "one" }).id, "completed"); return [asked, done.steps[1]!.state, done.steps[1]!.note]; } finally { await r.clean(); }
  };
  for (const says of ["- Balances are already implemented in a.js.\n- No changes needed this step; file kept as-is.", "No change needed: the rule already has 4 columns.", "- No file changes needed this step."])
    assert.deepEqual(await run(says), [1, "done", "This was there already, so nothing was changed."], says);
  assert.equal((await run("Speed is 4."))[0], 2, "it has to say so");
  assert.equal((await run("No changes needed.", ["b.js"]))[0], 2, "a file that does not exist is not there already");
});

test("goal: the model gets the closest lines on its next try, the person a short sentence", async () => {
  const steps: string[] = [];
  const r = rig((ask) => {
    if (ask.kind === "plan") return plan("a", "b");
    if (ask.kind === "review") return verdict(true);
    if (/THIS STEP: a/.test(ask.prompt)) return file("a.js", "let speed = 4;\nlet lives = 3;");
    steps.push(ask.prompt);
    return "=== EDIT: a.js ===\n--- FIND ---\nlet speed = 5;\nlet lives = 3;\n--- REPLACE ---\nlet speed = 6;\nlet lives = 3;\n=== END EDIT ===";
  });
  try {
    const run = await r.until(r.engine.start({ goal: "one" }).id, "completed");
    assert.match(steps[1]!, /closest lines in it are:\nlet speed = 4;\nlet lives = 3;/);
    assert.equal(run.steps[1]!.state, "problem");
    assert.match(run.steps[1]!.note!, /does not match the file/);
    assert.doesNotMatch(run.steps[1]!.note!, /closest lines/);
  } finally { await r.clean(); }
});

const manyHeroes = Array.from({ length: 60 }, (_, i) => `function drawHero${i}(ctx, hero) {\n  ctx.fillStyle = hero.palette.color${i};\n  ctx.fillRect(hero.x - ${i}, hero.y, 20, 30);\n  ctx.strokeRect(hero.x, hero.y, ${i}, 30);\n  ctx.fillText("Hero number ${i} of the long list", hero.x, hero.y);\n}`).join("\n") + "\n";
test("goal: a file too long to show is cut around what the step is about", () => {
  const shown = fitCode(manyHeroes, 3_000, "Make drawHero31 bigger\nChange only the size in `drawHero31`.");
  assert.ok(shown.length <= 3_000, `${shown.length}`);
  assert.ok(shown.includes('function drawHero31(ctx, hero) {\n  ctx.fillStyle = hero.palette.color31;') && shown.includes("Hero number 31 of"), "the whole function that is meant");
  assert.ok(shown.startsWith("function drawHero0("), "and the start of the file");
  assert.match(shown, /left out/);
  assert.equal(fitCode(manyHeroes, 3_000, "Polish the look"), fitText(manyHeroes, 3_000), "nothing named: start and end, as before");
  assert.equal(fitCode("let a;", 3_000, "drawHero31"), "let a;");
});

test("goal: a file the model saw only in part cannot be rewritten without its other functions", async () => {
  const run = async (context: number) => {
    const steps: string[] = [];
    const r = rig((ask) => {
      if (ask.kind === "plan") return JSON.stringify({ steps: [{ title: "a", detail: "a", files: ["a.js"] }, { title: "b", detail: "make drawHero31 bigger", files: ["a.js"] }] });
      if (ask.kind === "review") return verdict(true);
      if (/THIS STEP: a/.test(ask.prompt)) return file("a.js", manyHeroes);
      steps.push(ask.prompt);
      return file("a.js", manyHeroes.split("\n").slice(0, 6 * 40).join("\n"));
    }, { context });
    try {
      const done = await r.until(r.engine.start({ goal: "one" }).id, "completed");
      return { steps, step: done.steps[1]!, text: inFolder(r.files, done.folder, "a.js")! };
    } finally { await r.clean(); }
  };
  const small = await run(8_192);
  assert.ok(!small.steps[0]!.includes(manyHeroes.trim()) && small.steps[0]!.includes("Hero number 31 of"), "it sees a part, with the function that is meant");
  assert.ok(small.text.includes("drawHero59"), "nothing is lost");
  assert.match(small.steps[1]!, /only a part of a\.js.*drawHero40/);
  const large = await run(65_536);
  assert.ok(large.steps[0]!.includes(manyHeroes.trim()));
  assert.ok(!large.text.includes("drawHero59"), "who saw all of it may remove something");
});

test("goal: spreading a list and the browser's own form names are not signs of a bug", () => {
  const code = 'const all = [...new Set(items.map((i) => i.kind))].sort(); const f = document.querySelector("form"); f.onsubmit = () => items.push({ kind: f.elements["kind"].value }); const items = []; draw(all, f.kind.selectedIndex); function draw(a) { return a; }';
  assert.deepEqual(codeClues(new Map([["index.html", "<form></form>"], ["g.js", code]])), []);
});

test("goal: signs of a bug become repair steps before the run may finish, each asked once", async () => {
  const r = rig((ask) => ask.kind === "plan" ? plan("g") : ask.kind === "review" ? verdict(true)
    : /THIS STEP: Check: These properties/.test(ask.prompt) ? "=== EDIT: g.js ===\n<<<<<<< FIND\na.x + a.w || b.y > a.y + a.h\n=======\na.x + a.width || b.y > a.y + a.height\n>>>>>>> REPLACE\n=== END EDIT ==="
    : /THIS STEP: Check:/.test(ask.prompt) ? FINE : file("g.js", BROKEN), { checks: true });
  try {
    const run = await r.until(r.engine.start({ goal: "game" }).id, "completed");
    assert.match(inFolder(r.files, run.folder, "g.js")!, /a\.width/);
    assert.equal(run.steps.filter((step) => step.check).length, 3);
    assert.ok(run.steps.every((step) => step.state === "done" || /too many files/.test(step.note!)), "every step is done, or says which limit it met");
  } finally { await r.clean(); }
});

test("goal: a page is not judged a second time when the repair found nothing to change", async () => {
  for (const repairs of [false, true]) {
    let judged = 0;
    const r = rig((ask) => /was used in a real browser\. Each line/.test(ask.prompt) ? (judged++, JSON.stringify({ checks: [{ line: 1, expected: "all entries come back", happened: "one is missing", matches: judged > (repairs ? 1 : 9) }] }))
      : ask.kind === "plan" ? plan("index") : ask.kind === "review" ? verdict(true)
      : /THIS STEP: Repair:/.test(ask.prompt) ? (repairs ? file("index.html", "<p>all of them</p>") : Promise.resolve({ ...signalless(""), looped: true }))
      : file("index.html", "<p>some of them</p>"), { page: ["Emptied the search -> some of them"] });
    try {
      const run = await r.until(r.engine.start({ goal: "a list" }).id, "completed"), found = run.steps.filter((step) => step.title.startsWith("Repair:"));
      assert.equal(found.length, 1, "asked about the same page again, it says the same again");
      assert.equal(judged, repairs ? 2 : 1, "a page that changed is judged again");
      assert.deepEqual(found.map((step) => [step.state, step.note]), [["done", repairs ? null : "Looked for this in the code and changed nothing."]]);
    } finally { await r.clean(); }
  }
});

test("goal: a change that does not parse is corrected where it breaks, not written again", async () => {
  const whole = "function a() { return 1; }\nlet b = 2;\nfunction c() { return 3; }", edit = (name: string, find: string, replace: string) => `=== EDIT: ${name} ===\n--- FIND ---\n${find}\n--- REPLACE ---\n${replace}\n=== END EDIT ===`;
  const tryOut = async (first: string, second: (prompt: string) => string) => {
    const again: string[] = [];
    const r = rig((ask) => ask.kind === "plan" ? plan("a", "b") : ask.kind === "review" ? verdict(true) : /THIS STEP: a/.test(ask.prompt) ? file("a.js", whole) + file("o.js", "let o = 1;")
      : /last attempt/.test(ask.prompt) ? (again.push(ask.prompt), again.length === 1 ? second(ask.prompt) : edit("a.js", "= = 4;", "= 4;")) : first);
    try { const run = await r.until(r.engine.start({ goal: "x" }).id, "completed"); return { again, saved: inFolder(r.files, run.folder, "a.js")!, other: inFolder(r.files, run.folder, "o.js")!, step: run.steps[1]! }; } finally { await r.clean(); }
  };
  const slip = edit("a.js", "let b = 2;", "let d = 5;\nlet b = = 4;"), mended = whole.replace("let b = 2;", "let d = 5;\nlet b = 4;") + "\n";
  const one = await tryOut(slip, () => edit("a.js", "= = 4;", "= 4;"));
  assert.match(one.again[0]!, /--- a\.js ---\nfunction a[^\n]*\nlet d = 5;\nlet b = = 4;/, "it sees its own change");
  assert.match(one.again[0]!, /a\.js: Unexpected token '=' \(line 3\)\nThe files above already hold your change to a\.js, but it is not saved until this is corrected\. Correct only what is wrong, with EDIT blocks\. There it reads:\n1: function a\(\) \{ return 1; \}\n2: let d = 5;\n3: let b = = 4;/);
  assert.deepEqual([one.saved, one.step.state, one.again.length], [mended, "done", 1]);
  const elsewhere = await tryOut(slip, () => edit("o.js", "let o = 1;", "let o = 2;"));
  assert.deepEqual([elsewhere.saved, elsewhere.other, elsewhere.again.length], [mended, "let o = 2;\n", 2], "a change left lying is not forgotten");
  const never = await tryOut(slip, () => slip.replace("let b = 2;", "let d = 5;"));
  assert.ok(!/= =/.test(never.saved), "what does not parse is never saved");
  const cut = await tryOut(file("a.js", "function a() { return 1; }\nlet b = ("), () => edit("a.js", "let b = 2;", "let b = 4;"));
  assert.match(cut.again[0]!, /--- a\.js ---\nfunction a[^\n]*\nlet b = 2;\nfunction c/, "a version that lost functions is not built on");
  assert.equal(cut.saved, whole.replace("let b = 2;", "let b = 4;") + "\n");
});

test("goal: an edit still fits when only the spaces differ, but never by guessing between two places", () => {
  const text = "function a() {\n    let x = 1;\n    return x;\n}\n";
  const at = looseFind(text, "let x = 1;\n  return x;")!;
  assert.equal(text.slice(...at), "    let x = 1;\n    return x;");
  assert.equal(looseFind(text + text, "let x = 1;\n  return x;"), null);
  assert.equal(looseFind(text, "let y = 1;\n  return y;"), null);
  assert.equal(looseFind(text, "}"), null, "too little to be sure");
});

test("goal: a prompt full of data still fits the model's window, so nothing of it is dropped unseen", async () => {
  const heroes = (count: number) => `const heroes = [\n${Array.from({ length: count }, (_, i) => `  { id: ${i}, name: "Hero ${i}", year: ${1960 + (i % 60)}, power: ${(i * 37) % 100} },`).join("\n")}\n];`;
  const real = (text: string) => Math.ceil(text.length / 2), sizes: number[] = []; // a list takes two characters per token, not three
  const r = rig((ask) => {
    sizes.push(real(ask.prompt) + ask.tokens - Math.ceil(ask.prompt.length / 3));
    const text = ask.kind === "plan" ? plan("a", "b") : ask.kind === "review" ? verdict(true) : /THIS STEP: a/.test(ask.prompt) ? file("a.js", heroes(1_800)) : file("b.js", "let ok = 1;");
    return Promise.resolve({ ...signalless(text), promptTokens: real(ask.prompt) });
  }, { context: 16_384, checks: true });
  try {
    await r.until(r.engine.start({ goal: "make it" }).id, "completed");
    assert.ok(r.asks.some((ask) => ask.prompt.includes("Hero 1799")), "the list is shown");
    assert.ok(Math.max(...sizes) <= 16_384, `${Math.max(...sizes)} tokens`);
  } finally { await r.clean(); }
});

test("goal: it waits for hours until there is memory or Ollama is back, but not for what will never change", async () => {
  let down = 0;
  const r = rig((ask) => { if (ask.kind === "plan" && ++down <= 9) throw new Error("Ollama returned HTTP 500: model requires more system memory (20.1 GiB) than is available (9.4 GiB)"); return ask.kind === "plan" ? plan("a") : ask.kind === "review" ? verdict(true) : file("a.js", "let ok = 1;"); }, { outageDelaysMs: Array<number>(8).fill(1) });
  try { await r.until(r.engine.start({ goal: "make it" }).id, "completed"); assert.equal(down, 10); } finally { await r.clean(); }
  for (const trouble of ["The local model ran out of memory. Close other apps.", "Not enough free memory for this model. Close other apps or wait until other work is done.", "The model stopped unexpectedly. Try again."]) {
    let full = 0;
    const later = rig((ask) => { if (ask.kind === "plan" && ++full <= 6) throw new Error(trouble); return ask.kind === "plan" ? plan("a") : ask.kind === "review" ? verdict(true) : file("a.js", "let ok = 1;"); }, { outageDelaysMs: Array<number>(8).fill(1) });
    try { await later.until(later.engine.start({ goal: "make it" }).id, "completed"); assert.equal(full, 7); } finally { await later.clean(); }
  }
  let asked = 0;
  const never = rig(() => { asked++; throw new Error("No local Ollama model is available."); }, { outageDelaysMs: Array<number>(8).fill(1) });
  try { const run = await never.until(never.engine.start({ goal: "make it" }).id, "paused"); assert.match(run.reason!, /No local Ollama model/); assert.equal(asked, 4); } finally { await never.clean(); }
});

test("goal: the computer is kept awake while a goal works, and only then", async () => {
  const seen: number[] = [];
  const r = rig((ask) => { seen.push(r.awake.now); return ask.kind === "plan" ? plan("a") : ask.kind === "review" ? verdict(true) : file("a.js", "let ok = 1;"); });
  try {
    await r.until(r.engine.start({ goal: "make it" }).id, "completed");
    assert.ok(seen.length > 2 && seen.every((count) => count === 1), String(seen));
    assert.deepEqual(r.awake, { now: 0, times: 1 });
  } finally { await r.clean(); }
});

test("goal: a very long goal stays within its window, its limits and its state file", { timeout: 60_000 }, async () => {
  let reviews = 0, written = 0, shortened = 0;
  const r = rig((ask) => {
    if (ask.kind === "plan") return plan(...Array.from({ length: 12 }, (_, i) => `part${i}`));
    // Never satisfied, always with something really new.
    if (ask.kind === "review") { reviews++; return verdict(false, ...["wolf", "tower", "harbour", "garden", "engine", "violin"].map((word) => `${word}${reviews}`)); }
    if (ask.prompt.includes("Shorten these working notes")) { shortened++; return "all parts are finished"; }
    const name = /THIS STEP: (\w+)/.exec(ask.prompt)![1]!;
    return file(`${name}.js`, `// ${name}\nconst v${++written} = [${"1234567, ".repeat(900)}];`, `${name} is finished and holds numbers. `.repeat(12));
  }, { context: 16_384 });
  try {
    const run = await r.until(r.engine.start({ goal: "make it big", hours: 72 }).id, "paused");
    assert.match(run.reason!, /Paused after 12 rounds/);
    assert.ok(run.steps.length > 60, `${run.steps.length} steps were worked on`);
    assert.ok(run.steps.every((step) => step.state === "done" || /too many files/.test(step.note!)), "every step is done, or says which limit it met");
    assert.ok(Math.max(...r.asks.map((ask) => ask.tokens)) <= 16_384, "no prompt grows with the work");
    const late = r.asks.slice(-10).map((ask) => ask.prompt.length), early = r.asks.slice(20, 30).map((ask) => ask.prompt.length);
    assert.ok(Math.max(...late) < Math.max(...early) * 1.5, `${Math.max(...early)} at first, ${Math.max(...late)} at the end`);
    assert.ok(shortened > 2, "its memory is tidied again and again");
    assert.ok(run.notes.length <= 6_000 + 700, `${run.notes.length} characters of notes`);
    assert.ok(savedRuns(r.dir).length < 200_000);
    assert.equal(r.awake.now, 0);
  } finally { await r.clean(); }
});

test("goal: every answer counts towards its tokens, also one that was thrown away", async () => {
  let steps = 0;
  const used = (text: string, more: object = {}) => ({ text, truncated: false, promptTokens: 100, outputTokens: 10, model: "fake", looped: false, ...more });
  const r = rig((ask) => ask.kind === "plan" ? used(plan("a")) as never : ask.kind === "review" ? used(verdict(true)) as never
    : (++steps === 1 ? used("", { looped: true, outputTokens: 3_000 }) : used(file("a.js", "let ok = 1;"))) as never);
  try {
    const run = await r.until(r.engine.start({ goal: "make it" }).id, "completed");
    const shown = r.engine.snapshot().runs[0]!, thrown = 1, plain = r.asks.filter((ask) => !/THIS STEP: Check:/.test(ask.prompt)).length - thrown, checks = r.asks.length - plain - thrown;
    assert.equal(shown.outputTokens, 3_000 + plain * 10 + checks);
    assert.equal(shown.inputTokens, (plain + thrown) * 100);
    assert.equal(run.modelCalls, r.asks.length);
  } finally { await r.clean(); }
});

test("goal: one from before reading was counted says so instead of showing too little", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-goal-old-"));
  const old = { id: "old", goal: "g", model: null, status: "completed", folder: "Goals/g", steps: [], notes: "", guidance: [], round: 1, activity: "Done", reason: null, modelUsed: "m", modelCalls: 5, outputTokens: 50, activeMs: 1, limitMs: 2, createdAt: 1, updatedAt: 1, finishedAt: 1 };
  writeFileSync(join(dir, "goals.json"), JSON.stringify({ schema: GOAL_SCHEMA, runs: [old] }));
  const r = rig(() => FINE, { dir });
  try { assert.deepEqual([r.engine.snapshot().runs[0]!.inputTokens, r.engine.snapshot().runs[0]!.outputTokens], [null, 50]); }
  finally { await r.clean(); }
});

const BLOCK = (...notes: string[]) => `<memory>\nFrom the owner's memory. Use what fits.\n${notes.map((note) => `- ${note}`).join("\n")}\n</memory>`;
const simple = (ask: Ask) => ask.kind === "plan" ? plan("a") : ask.kind === "review" ? verdict(true) : file("a.js", "let ok = 1;", "a is there");

test("goal: what the owner told Bunny to remember stands behind the goal in every brief, and is saved nowhere", async () => {
  const about: string[] = [];
  const r = rig(simple, { memory: async (text) => { about.push(text); return BLOCK("Colours: always teal (you told me)"); } });
  try {
    const id = r.engine.start({ goal: "make it" }).id;
    const run = await r.until(id, "completed");
    assert.ok(r.asks.length >= 4);
    for (const ask of r.asks) assert.match(ask.prompt, /GOAL:\nmake it\n\n<memory>\n.*\n- Colours: always teal \(you told me\)\n<\/memory>\n\n(?:PLAN|FILES|--- a\.js ---)/, ask.kind);
    assert.deepEqual([...new Set(about)], ["make it"]);
    r.engine.steer(id, "add a map");
    await r.until(id, "completed");
    assert.equal(about.at(-1), "make it\nadd a map");
    assert.match(r.asks.at(-1)!.prompt, /<\/memory>\n\n--- a\.js ---\n[^]*\n\nTHE OWNER ADDED:\n- add a map\n\nPLAN:/);
    for (const [where, text] of [["the database", savedRuns(r.dir)], ["the snapshot", JSON.stringify(r.engine.snapshot())], ["the run", JSON.stringify(run)], ["the events", JSON.stringify(r.events)]]) assert.doesNotMatch(text!, /teal|<memory>/, where);
  } finally { await r.clean(); }
});

test("goal: without fitting notes, or when the lookup fails or takes too long, every request is what it was", async () => {
  const prompts = async (memory?: GoalDeps["memory"]) => {
    const r = rig(simple, { memory, memoryMs: 20 });
    try { await r.until(r.engine.start({ goal: "make it" }).id, "completed"); return r.asks.map((ask) => ask.prompt); } finally { await r.clean(); }
  };
  const plainOnes = await prompts();
  assert.deepEqual(await prompts(async () => ""), plainOnes, "nothing fits");
  assert.deepEqual(await prompts(async () => { throw new Error("no memory today"); }), plainOnes, "it fails");
  assert.deepEqual(await prompts(() => { throw new Error("no memory today"); }), plainOnes, "it fails at once");
  assert.deepEqual(await prompts(() => new Promise(() => {})), plainOnes, "it never answers");
});

test("goal: Pause does not wait for the memory", async () => {
  let given: AbortSignal | undefined;
  const r = rig(simple, { memoryMs: 60_000, memory: (_about, _model, signal) => { given = signal; return new Promise(() => {}); } });
  try {
    const { id } = r.engine.start({ goal: "make it" });
    for (let i = 0; i < 100 && !given; i++) await new Promise((done) => setTimeout(done, 5));
    const from = performance.now();
    await r.engine.stop(id, "paused");
    assert.ok(performance.now() - from < 1_000);
    assert.equal(given!.aborted, true, "the lookup is told too");
    assert.equal(r.asks.length, 0);
  } finally { await r.clean(); }
});

test("goal: when a second model takes over a step, the notes are asked for anew, for that model", async () => {
  const r = rig((ask) => ask.kind === "plan" ? plan("a") : ask.kind === "review" ? verdict(true) : file("a.js", ask.model === "second" ? "let ok = 1;" : "let broken = ;"), {
    pickModel: (role, avoid) => role === "code" && avoid.includes("first") ? "second" : "first",
    memory: async (_about, model) => BLOCK("Export: always GLB", ...(model === "first" ? ["Party: a surprise"] : [])),
  });
  try {
    await r.until(r.engine.start({ goal: "make it" }).id, "completed");
    const second = r.asks.filter((ask) => ask.model === "second");
    assert.ok(second.length > 0);
    for (const ask of r.asks) { assert.match(ask.prompt, /always GLB/); assert.equal(/surprise/.test(ask.prompt), ask.model === "first", `${ask.kind} for ${ask.model}`); }
  } finally { await r.clean(); }
});

test("goal: only whole notes are left out, and the closest stay", () => {
  const block = BLOCK("one: 1111111111", "two: 2222222222222222222222222222", "three: 3");
  assert.equal(fitMemory(block, block.length), block);
  assert.equal(fitMemory(block, block.length - 1), BLOCK("one: 1111111111", "two: 2222222222222222222222222222"));
  assert.equal(fitMemory(block, BLOCK("one: 1111111111", "three: 3").length), BLOCK("one: 1111111111", "three: 3"));
  assert.equal(fitMemory(block, 60), "");
  for (const max of [0, -50]) assert.equal(fitMemory(block, max), "");
  assert.equal(fitMemory("", -50), "");
});

test("goal: in a small window the goal and the notes stay whole, and there is still room for files", async () => {
  const notes = Array.from({ length: 8 }, (_, i) => `Rule ${i}: ${"keep this in mind ".repeat(12)}end${i} (you told me)`);
  for (const [context, goal] of [[4_096, "build a small farm game with a map"], [32_768, `build a farm game. ${"It has fields and a barn. ".repeat(60)}`], [4_096, `build a farm game. ${"It has fields and a barn. ".repeat(130)}`]] as const) {
    const code = "let ok = 1; // the start\n" + "// more of it\n".repeat(30);
    const r = rig((ask) => ask.kind === "plan" ? plan("a", "b") : ask.kind === "review" ? verdict(true) : /THIS STEP: a/.test(ask.prompt) ? file("a.js", code, "n".repeat(600)) : file("b.js", "let b = 1;"), { context, memory: async () => BLOCK(...notes) });
    try {
      await r.until(r.engine.start({ goal }).id, "completed");
      const long = goal.length > 2_000;
      for (const ask of r.asks) {
        const block = /<memory>\n[\s\S]*?\n<\/memory>/.exec(ask.prompt)?.[0] ?? "";
        assert.equal(!block, long, `${ask.kind} at ${context}`);
        if (block) {
          assert.ok(block.length <= Math.min(1_500, context * 0.6 * 3 * 0.15), `${block.length} characters at ${context}`); // three characters a token, and 40 % is kept for the reply
          assert.ok(ask.prompt.includes(`GOAL:\n${goal.trim()}\n\n${block}\n\n`));
          for (const line of block.split("\n").slice(2, -1)) assert.ok(notes.includes(line.slice(2)), line);
        } else assert.doesNotMatch(ask.prompt, /<\/?memory>/);
        assert.ok(ask.tokens <= context);
      }
      if (!long) assert.ok(r.asks.filter((ask) => ask.kind !== "plan").slice(1).every((ask) => ask.prompt.includes("--- a.js ---\nlet ok = 1; // the start")), "files are shown");
    } finally { await r.clean(); }
  }
});

test("goal: a reply that is continued is not asked for with half of the notes", async () => {
  const whole = file("b.js", `let start = 1;\n${"// line\n".repeat(200)}let end = 2;`);
  let left = 0;
  for (const goal of [0, 20, 30, 40].map((times) => `make it. ${"It has fields and a barn. ".repeat(times)}`)) {
    const r = rig((ask) => ask.kind === "plan" ? plan("a", "b") : ask.kind === "review" ? verdict(true) : /THIS STEP: a/.test(ask.prompt) ? file("a.js", "// all of a\n".repeat(180))
      : Promise.resolve(/was cut off/.test(ask.prompt) ? signalless(whole.slice(700)) : signalless(whole.slice(0, 700), true)), { context: 4_096, memory: async () => BLOCK(...Array.from({ length: 5 }, (_, i) => `Rule ${i}: ${"word ".repeat(20)}.`)) });
    try {
      await r.until(r.engine.start({ goal }).id, "completed");
      const more = r.asks.filter((ask) => /was cut off/.test(ask.prompt));
      assert.ok(more.length > 0);
      for (const { prompt } of more) {
        const block = /<memory>\n.*\n(?:- Rule \d: (?:word ){20}\.\n)+<\/memory>\n/;
        if (!block.test(prompt)) left++;
        assert.doesNotMatch(prompt.replace(block, ""), /memory>|Rule \d/, `${goal.length} characters of goal`);
      }
    } finally { await r.clean(); }
  }
  assert.ok(left > 0, "some had no room for them");
});

test("goal: only an end that nobody asked for says that the goal needs its owner", async () => {
  const ends = (events: { type: string }[]) => events.map((event) => event.type).filter((type) => /completed|needs_owner|paused|stopped/.test(type));
  const stuck = rig((ask) => ask.kind === "plan" ? "not a plan" : verdict(true));
  try {
    const run = await stuck.until(stuck.engine.start({ goal: "make a farm" }).id, "paused");
    assert.deepEqual(ends(stuck.events), ["goal.needs_owner"]);
    assert.equal(stuck.events.at(-1)!.detail, `Goal paused: make a farm: ${run.reason}`);
  } finally { await stuck.clean(); }
  const r = rig(async (ask, _index, signal) => { if (ask.kind !== "plan") await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("stopped")))); return signalless(plan("a")); });
  try {
    const { id } = r.engine.start({ goal: "make a farm" });
    for (let i = 0; i < 200 && !r.asks.some((ask) => ask.kind === "step"); i++) await new Promise((done) => setTimeout(done, 5));
    await r.engine.stop(id, "paused");
    await r.engine.stop(id);
    assert.deepEqual(ends(r.events), ["goal.paused", "goal.stopped"]);
  } finally { await r.clean(); }
  const fine = rig(simple);
  try { await fine.until(fine.engine.start({ goal: "make a farm" }).id, "completed"); assert.deepEqual(ends(fine.events), ["goal.completed"]); assert.equal(fine.events.at(-1)!.detail, "Goal completed: make a farm"); } finally { await fine.clean(); }
});

test("goal: short meeting notes reach both the writer and final reviewer, even if the plan lists only outputs", async () => {
  const seed = "Cedar uses SQLite. Pilot date remains open.";
  const r = rig((ask) => ask.kind === "plan"
    ? JSON.stringify({ steps: [{ title: "Write update", files: ["update.md"] }] })
    : ask.kind === "review" ? verdict(true) : file("update.md", "Project update"));
  try {
    await r.until(r.engine.start({ goal: "Write a one-page update.md using my notes", seed }).id, "completed");
    assert.match(r.asks[0]!.prompt, /single writing step/);
    for (const kind of ["plan", "step", "review"]) {
      assert.ok(r.asks.find(ask => ask.kind === kind)?.prompt.includes(seed), kind);
    }
  } finally { await r.clean(); }
});

test("goal: a one-page Markdown update retries a whole HTML page before saving", async () => {
  let attempts = 0;
  const r = rig((ask) => {
    if (ask.kind === "plan") return JSON.stringify({ steps: [{ title: "Write update", files: ["update.md"] }] });
    if (ask.kind === "review") return verdict(true);
    return file("update.md", ++attempts === 1 ? "<!DOCTYPE html>\n<html><body>Cedar</body></html>" : "# Cedar\n\n- SQLite");
  });
  try {
    const run = await r.until(r.engine.start({ goal: "Write a one-page project update in update.md", seed: "Cedar uses SQLite." }).id, "completed");
    assert.equal(attempts, 2);
    assert.match(r.asks.filter(ask => ask.kind === "step")[1]!.prompt, /update\.md.*Markdown/);
    assert.equal(inFolder(r.files, run.folder, "update.md"), "# Cedar\n\n- SQLite\n");
  } finally { await r.clean(); }
});

test("goal: a short summary can use a Markdown source for a different target format", async () => {
  const r = rig(ask => ask.kind === "plan"
    ? JSON.stringify({ steps: [{ title: "Write summary", files: ["summary.txt"] }] })
    : ask.kind === "review" ? verdict(true) : file("summary.txt", "SQLite"));
  try {
    const run = await r.until(r.engine.start({ goal: "Use notes.md to write a one-page summary.txt", seed: "SQLite" }).id, "completed");
    assert.equal(inFolder(r.files, run.folder, "summary.txt"), "SQLite\n");
    assert.ok(r.asks.every(ask => !ask.prompt.includes("Write .md output")));
  } finally { await r.clean(); }
});

test("goal: a reviewer cannot pass a missing Markdown update after repeated HTML output", async () => {
  let reviews = 0;
  const r = rig(ask => {
    if (ask.kind === "plan") return JSON.stringify({ steps: [{ title: "Write update", files: ["update.md"] }] });
    if (ask.kind === "review") { reviews++; return verdict(true); }
    return file("update.md", reviews ? "# Cedar" : "<html lang='en'><body>Cedar</body></html>");
  });
  try {
    const run = await r.until(r.engine.start({ goal: "Save a one-page update.md", seed: "Cedar" }).id, "completed");
    assert.equal(reviews, 2);
    assert.equal(inFolder(r.files, run.folder, "update.md"), "# Cedar\n");
  } finally { await r.clean(); }
});

test("goal: preserve the original chat notes when a report also echoes its input", async () => {
  const seed = "Mean score. orange: 16. violet: 10.";
  const r = rig((ask) => ask.kind === "plan" ? plan("report") : ask.kind === "review" ? verdict(true)
    : file("from-chat.md", seed) + file("scores.md", "# Mean score\nTotal: 13"));
  try {
    const run = await r.until(r.engine.start({ goal: "Save a short Markdown report in scores.md using from-chat.md.", seed }).id, "completed");
    assert.equal(inFolder(r.files, run.folder, "from-chat.md"), seed);
    assert.equal(inFolder(r.files, run.folder, "scores.md"), "# Mean score\nTotal: 13\n");
    assert.match(r.asks[0]!.prompt, /single writing step/);
    assert.match(r.asks[1]!.prompt, /from-chat\.md is read-only/);
    assert.ok(r.asks.every(ask => !ask.prompt.includes("One page describes")));
  } finally { await r.clean(); }
});

test("goal: normalized FILE and EDIT paths cannot overwrite the source notes", () => {
  const files = new Map([["from-chat.md", "original"]]);
  const output = parseOutput(file("./FROM-CHAT.MD", "other") + change("original", "changed", "draft/../from-chat.md") + file("out.md", "done"));
  const { pending, problems } = mergeOutput(files, output);
  assert.deepEqual([...pending], [["out.md", "done\n"]]);
  assert.deepEqual(problems, []);
});

test("goal: retry a sum offered as a mean before writing, even if the reviewer would accept it", async () => {
  let attempts = 0;
  const r = rig(ask => ask.kind === "plan" ? plan("report") : ask.kind === "review" ? verdict(true)
    : file("result.md", "# Reading\n\nEast: 24\nWest: 12\nTotal: " + (++attempts === 1 ? 36 : 18)));
  try {
    const run = await r.until(r.engine.start({ goal: "Use from-chat.md to write a short Markdown report in result.md. Include one line beginning Total: followed by the result. Operation: average the two numbers.", seed: "Reading. East: 24. West: 12." }).id, "completed");
    assert.equal(attempts, 2);
    assert.match(inFolder(r.files, run.folder, "result.md")!, /Total: 18/);
    assert.match(r.asks.find(ask => ask.kind === "step")!.prompt, /Total: 18/);
  } finally { await r.clean(); }
});

test("report calculations verify explicit operations, duplicate lines and ambiguous inputs", async () => {
  const {reportCalculation} = await import("./report-calculation.ts");
  const report = (op:string, seed="Group A: 7. Group B: 4.") => reportCalculation(
    "Write report.md using from-chat.md. Calculate the " + op + ". Use the label Result:", seed);
  for (const [op, expected] of [["sum",11],["product",28],["mean",5.5],["average",5.5]] as const) {
    const check = report(op);
    assert.ok(check);
    assert.equal(check.problem("**Result:** " + expected), undefined);
    assert.ok(check.problem(undefined));
    assert.ok(check.problem("Result: " + expected + "\nResult: 22"));
    assert.ok(check.problem("Result: " + (expected+1)));
  }
  for (const seed of ["October 2026. Group A: 10. Group B: 20.", "Scale: 6:30", "A: 7%. B: 5%.", "Row: 10", "A: 1. B: 2. C: 3."]) {
    assert.equal(report("average",seed), undefined);
  }
  assert.equal(report("subtract"), undefined);
  assert.equal(report("mean", "A: -11. B: 13.")?.expected, "Result: 1");
});

test("live calculated pages get input and restoration instructions before generating code", async () => {
  const r = rig((ask) => ask.kind === "plan" ? plan("build") : ask.kind === "review" ? verdict(true) : file("index.html","<p>ok</p>"));
  try {
    const run = r.engine.start({goal:"Build a web page that updates totals on input and persists the entries across reloads."});
    await r.until(run.id,"completed");
    const prompt = r.asks.find(a=>a.kind==="step")!.prompt;
    assert.match(prompt,/input event/i);
    assert.match(prompt,/restore.*once/i);
    assert.match(prompt,/current.*values/i);
  } finally {await r.clean();}
});

test("goal: pause after an unchanged failed page repair, resume with corrected code", async () => {
  let fixed = false;
  const r = rig((ask) => ask.kind === "plan" ? plan("build") : ask.kind === "review" ? verdict(true)
    : file("index.html", fixed ? "<p>fixed</p>" : "<p>stale</p>"), {
      tryPage: async files => ({log:[],problems: files.get("index.html")?.includes("fixed") ? [] : ["After editing, the total was unchanged."]}),
    });
  try {
    const {id} = r.engine.start({goal:"Build a calculated page"});
    const paused = await r.until(id,"paused");
    assert.match(paused.reason!, /total was unchanged/);
    assert.equal(r.events.filter(e=>e.type==="goal.repair").length,1);
    assert.ok(!r.events.some(e=>e.type==="goal.completed"));
    fixed=true;
    r.engine.resume(id);
    await r.until(id,"completed");
    assert.match(inFolder(r.files,paused.folder,"index.html")!,/fixed/);
  } finally {await r.clean();}
});

const meanReport = {
  goal: "Use from-chat.md to write a short Markdown report in result.md. Include both labels and one line beginning Total: followed by the result. Operation: average the two numbers.",
  seed: "Reading. East: 24. West: 12.",
};
const correct = "# Reading\nEast: 24\nWest: 12\nTotal: 18";

test("goal: a stalled report repair gets one focused attempt, never another round or a false success", async () => {
  let reviews = 0;
  const r = rig(ask => ask.kind === "plan" ? plan("report") : ask.kind === "review"
    ? verdict(false, "Polish layout " + ++reviews, "Add extra examples") : file("result.md", correct));
  try {
    const run = await r.until(r.engine.start(meanReport).id, "paused");
    assert.equal(reviews, 2);
    assert.equal(r.asks.filter(a => a.kind === "step").length, 2);
    assert.match(run.reason!, /unchanged/i);
    assert.equal(inFolder(r.files, run.folder, "result.md"), correct + "\n");
  } finally { await r.clean(); }
});

test("goal: verified arithmetic still needs a review and a missing label can be repaired", async () => {
  let reviews = 0;
  const r = rig(ask => ask.kind === "plan" ? plan("report") : ask.kind === "review"
    ? ++reviews === 1 ? verdict(false, "Include missing West label") : verdict(true)
    : file("result.md", reviews ? correct : "# Reading\nEast: 24\nTotal: 18"));
  try {
    const run = await r.until(r.engine.start(meanReport).id, "completed");
    assert.equal(reviews, 2);
    assert.equal(inFolder(r.files, run.folder, "result.md"), correct + "\n");
    assert.match(r.asks.find(a => a.kind === "review")!.prompt, /verified.*Total: 18/i);
  } finally { await r.clean(); }
});

test("goal: what did not change stands first and in one order, so the model reads only the rest anew", async () => {
  const big = (name: string, version: number) => `const ${name}Version = ${version};\n${Array.from({ length: 60 }, (_, i) => `function ${name}${i}(value) { return value * ${i} + ${version}; }`).join("\n")}`;
  const order = ["a", "b", "c", "c", "b", "c", "b"];
  let made = 0;
  const r = rig((ask) => {
    if (ask.kind === "plan") return JSON.stringify({ steps: order.map((name, i) => ({ title: `step${i}`, detail: `work on ${name}`, files: [`${name}.js`] })) });
    if (ask.kind === "review") return verdict(true);
    const at = made++;
    return at < 3 ? file(`${order[at]}.js`, big(order[at]!, 1), `made ${order[at]}`) : `=== EDIT: ${order[at]}.js ===\n--- FIND ---\nconst ${order[at]}Version =\n--- REPLACE ---\nconst ${order[at]}Version = ${at} +\n=== END EDIT ===\n=== NOTES ===\nchanged ${at}\n=== END NOTES ===`;
  });
  try {
    await r.until(r.engine.start({ goal: "make it" }).id, "completed");
    const steps = r.asks.filter((ask) => /THIS STEP: step/.test(ask.prompt)).map((ask) => ask.prompt);
    assert.equal(steps.length, order.length);
    const names = (prompt: string) => [...prompt.matchAll(/^--- (\w)\.js ---$/gm)].map((hit) => hit[1]).join("");
    assert.deepEqual(steps.map(names), ["", "a", "ab", "abc", "abc", "acb", "abc"], "the file changed last stands last, whatever the step names");
    const same = (a: string, b: string) => { let i = 0; while (a[i] === b[i]) i++; return i; };
    for (let i = 3; i < steps.length; i++) assert.ok(same(steps[i - 1]!, steps[i]!) >= steps[i]!.indexOf("\n--- ", steps[i]!.indexOf("--- a.js ---") + 5), `step ${i} begins like the one before, up to the first changed file`);
    for (const prompt of steps.slice(1)) assert.ok(prompt.indexOf("--- a.js ---") < prompt.indexOf("\nPLAN:\n") && prompt.indexOf("\nPLAN:\n") < prompt.indexOf("THIS STEP:"), "plan, notes and task come last");
  } finally { await r.clean(); }
});

test("goal: a model that answers with a broken tool call is asked once more at once, and then for JSON", async () => {
  const broken = () => Promise.reject(new Error("invalid Inkling2 tool call: invalid character '\"' after object key"));
  for (const times of [1, 2]) {
    let failed = 0;
    const r = rig((ask) => {
      if (/"changes": each one/.test(ask.prompt)) return JSON.stringify({ changes: [{ file: "a.js", find: "", replace: "let ok = 1;" }], notes: "as JSON" });
      if (ask.kind === "plan") return plan("a");
      if (ask.kind === "review") return verdict(true);
      return failed++ < times ? broken() : file("a.js", "let ok = 1;", "as blocks");
    });
    try {
      const run = await r.until(r.engine.start({ goal: "make it" }).id, "completed");
      assert.equal(run.steps[0]!.state, "done");
      assert.equal(inFolder(r.files, run.folder, "a.js")?.trim(), "let ok = 1;");
      assert.match(run.notes, times === 1 ? /as blocks/ : /as JSON/);
      assert.equal(r.asks.filter((ask) => /THIS STEP: a\n/.test(ask.prompt)).length, times === 1 ? 2 : 3);
      assert.ok(!r.events.some((event) => event.type === "goal.waiting"), "it does not wait");
    } finally { await r.clean(); }
  }
});

test("goal: a very long goal leaves room for the plan and what the owner added", async () => {
  const r = rig(simple, { context: 4_096 });
  try {
    const { id } = r.engine.start({ goal: `make it ${"with many details ".repeat(500)}`.slice(0, 7_900) });
    await r.until(id, "completed");
    r.engine.steer(id, "add a map");
    await r.until(id, "completed");
    const steps = r.asks.filter((ask) => /THIS STEP: (?!Check)/.test(ask.prompt));
    assert.match(steps[0]!.prompt, /\n\nPLAN:\n\[running\] a\n/);
    assert.match(steps.at(-1)!.prompt, /\n\nTHE OWNER ADDED:\n- add a map\n\nPLAN:\n/);
  } finally { await r.clean(); }
});
