// Runs the built engine with a model of about 1 MB, over the same lines the Host uses.
// `npm run test:engine`, after `npm run build:engine -- --tests`.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const engine = join(dirname(fileURLToPath(import.meta.url)), "..");
const binary = join(engine, "build/bunny-engine");
const runnerTest = join(engine, "build/runner-test");
const skip = process.platform !== "darwin" || process.arch !== "arm64" ? "the engine runs only on Macs with Apple chips"
  : !existsSync(binary) ? "the engine is not built: npm run build:engine -- --tests" : false;
const options = { skip, timeout: 120_000 };

/** The path of the tiny model. Fetched once; its hash is checked before every use. */
function tinyModel() {
  const pin = JSON.parse(readFileSync(join(engine, "tests/tiny-model.json"), "utf8"));
  const file = join(engine, "vendor", pin.file);
  const check = (path) => assert.equal(createHash("sha256").update(readFileSync(path)).digest("hex"), pin.sha256, `${path} is not the pinned test model`);
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}`;
    try {
      execFileSync("/usr/bin/curl", ["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--output", temporary, pin.url]);
      check(temporary);
      renameSync(temporary, file);
    } finally { rmSync(temporary, { force: true }); }
  }
  check(file);
  return file;
}

/** A running engine. Every event is kept; `until` waits for the first one that fits, also among those already there. */
function start(t) {
  const child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  const events = [], watchers = new Set();
  const look = () => { for (const watcher of watchers) watcher(); };
  let log = "", code;
  child.stderr.setEncoding("utf8").on("data", (text) => { log += text; });
  createInterface({ input: child.stdout }).on("line", (line) => { events.push(JSON.parse(line)); look(); });
  const closed = new Promise((resolve) => child.on("close", (exit, signal) => { code = exit ?? signal; look(); resolve(code); }));
  const until = (fits, from = 0) => new Promise((resolve, reject) => {
    const watcher = () => {
      const found = events.slice(from).find(fits);
      if (!found && code === undefined) return;
      watchers.delete(watcher);
      if (found) resolve(found);
      else reject(new Error(`the engine ended with ${code}\n${log.slice(-2000)}`));
    };
    watchers.add(watcher);
    watcher();
  });
  const raw = (text) => child.stdin.write(text);
  const send = (command) => raw(`${JSON.stringify(command)}\n`);
  /** Sends a command and waits for the next event of one of these names. */
  const ask = (command, ...names) => { const from = events.length; send(command); return until((event) => names.includes(event.event), from); };
  const parts = (id) => events.filter((event) => event.event === "part" && event.id === id).map((event) => event.data);
  const text = (id) => parts(id).map((data) => data.message?.content ?? data.response).join("");
  const end = (id) => until((event) => event.id === id && (event.event !== "part" || event.data.done));
  return {
    child, events, closed, until, raw, send, ask, parts, text, end, log: () => log,
    load: (fields = {}) => ask({ op: "load", model: "tiny", path: tinyModel(), ctx: 1024, slots: 3, ...fields }, "loaded", "error"),
    status: () => ask({ op: "status" }, "status"),
    chat: (id, content, body = {}, cls = "interactive") => send({ op: "generate", id, cls, kind: "chat",
      body: { model: "tiny", messages: [{ role: "user", content }], ...body, options: { temperature: 0, num_predict: 24, ...body.options } } }),
  };
}

const STORY = "Once upon a time there was a little girl named Lily. She liked to play in the park with her red ball.";
const words = (count) => Array.from({ length: count }, (_, i) => ["the", "cat", "ran", "to", "a", "big", "tree"][i % 7]).join(" ");

test("--version names the protocol and the pinned llama.cpp; anything else is a usage error", options, () => {
  const { commit } = JSON.parse(readFileSync(join(engine, "llama-pin.json"), "utf8"));
  assert.equal(execFileSync(binary, ["--version"], { encoding: "utf8" }), `{"engine":1,"llama":"${commit}"}\n`);
  assert.equal(spawnSync(binary, ["--help"]).status, 2);
});

test("the runner keeps its promises when llama.cpp fails", { ...options, skip: skip || (!existsSync(runnerTest) && "the C++ tests are not built: npm run build:engine -- --tests") }, () => {
  const result = spawnSync(runnerTest, [tinyModel()], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr.slice(-2000));
});

for (const name of ["scheduler", "protocol", "answer", "disk_cache"]) {
  const program = join(engine, `build/${name}-test`);
  test(`the C++ checks of ${name}`, { ...options, skip: skip || (!existsSync(program) && "the C++ tests are not built: npm run build:engine -- --tests") }, () => {
    const result = spawnSync(program, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stdout + result.stderr.slice(-2000));
  });
}

test("an answer streams in Ollama's form and ends with its counts", options, async (t) => {
  const engine = start(t);
  assert.deepEqual(await engine.load(), { event: "loaded", model: "tiny", slots: 3, ctx: 1024 });
  engine.chat("a", STORY);
  await engine.end("a");
  const parts = engine.parts("a"), last = parts.pop();
  assert.ok(parts.length > 1, "several parts");
  for (const part of parts) {
    assert.equal(part.model, "tiny");
    assert.equal(part.done, false);
    assert.equal(part.message.role, "assistant");
    assert.ok(Math.abs(Date.parse(part.created_at) - Date.now()) < 60_000);
  }
  assert.ok(engine.text("a").length > 10);
  assert.equal(last.done, true);
  assert.equal(last.model, "tiny");
  assert.ok(["stop", "length"].includes(last.done_reason));
  assert.ok(last.eval_count > 0 && last.eval_count <= 24);
  assert.ok(last.prompt_eval_count > 20);
  for (const name of ["total_duration", "load_duration", "prompt_eval_duration", "eval_duration"]) assert.ok(Number.isInteger(last[name]) && last[name] >= 0, name);
  assert.ok(last.total_duration >= last.prompt_eval_duration + last.eval_duration);
  assert.ok(last.prompt_eval_duration > 1_000, "nanoseconds");
});

test("a prompt is answered in /api/generate's form, and without streaming in one line", options, async (t) => {
  const engine = start(t);
  await engine.load();
  const ask = (id, kind, body) => engine.send({ op: "generate", id, cls: "background", kind, body: { model: "tiny", options: { temperature: 0, num_predict: 12 }, ...body } });
  ask("stream", "generate", { prompt: STORY });
  ask("single", "generate", { prompt: STORY, stream: false });
  ask("chat", "chat", { messages: [{ role: "user", content: STORY }], stream: false });
  await Promise.all([engine.end("stream"), engine.end("single"), engine.end("chat")]);
  assert.ok(engine.parts("stream").length > 2);
  const single = engine.parts("single"), chat = engine.parts("chat");
  assert.equal(single.length, 1);
  assert.equal(single[0].done, true);
  assert.equal(typeof single[0].response, "string");
  assert.equal(single[0].message, undefined);
  assert.equal(single[0].response, engine.text("stream"));
  assert.ok(single[0].eval_count > 0);
  assert.equal(chat.length, 1);
  assert.deepEqual(chat[0].message, { role: "assistant", content: engine.text("stream") });
});

test("temperature 0 and a fixed seed give the same text each time", options, async (t) => {
  const engine = start(t);
  await engine.load();
  for (const id of ["a", "b"]) { engine.chat(id, STORY); await engine.end(id); }
  assert.ok(engine.text("a").length > 10);
  assert.equal(engine.text("a"), engine.text("b"));
  const seeded = { options: { temperature: 1.5, seed: 7 } };
  for (const id of ["c", "d"]) { engine.chat(id, STORY, seeded); await engine.end(id); }
  assert.equal(engine.text("c"), engine.text("d"));
  engine.chat("e", STORY, { options: { temperature: 1.5, seed: 8 } });
  await engine.end("e");
  assert.notEqual(engine.text("e"), engine.text("c"));
});

test("stop words, num_predict and a format are kept", options, async (t) => {
  const engine = start(t);
  await engine.load();
  engine.chat("whole", STORY);
  await engine.end("whole");
  const stop = engine.text("whole").trim().split(" ")[3];
  engine.chat("stopped", STORY, { options: { stop: [stop] } });
  assert.equal((await engine.end("stopped")).data.done_reason, "stop");
  assert.equal(engine.text("stopped"), engine.text("whole").slice(0, engine.text("whole").indexOf(stop)));
  engine.chat("short", STORY, { options: { num_predict: 3 } });
  const { data } = await engine.end("short");
  assert.equal(data.done_reason, "length");
  assert.equal(data.eval_count, 3);
  // The model knows no JSON; only the grammar can bring it about.
  engine.chat("format", STORY, { think: false, stream: false, options: { num_predict: 200 }, format: { type: "object", properties: { colour: { enum: ["red", "blue"] } }, required: ["colour"], additionalProperties: false } });
  await engine.end("format");
  assert.ok(["red", "blue"].includes(JSON.parse(engine.text("format")).colour), engine.text("format"));
});

test("cancel stops a long text that is still being read, and the next request works", options, async (t) => {
  const engine = start(t);
  // Three tokens at a time: reading takes far more than a thousand steps.
  await engine.load({ ctx: 6000, batch: 3, slots: 1 });
  const long = words(2500);
  engine.chat("long", long);
  assert.equal((await engine.status()).running, 1, engine.log().slice(-2000));
  await engine.status(); // at least one batch was computed since the first answer
  const asked = performance.now();
  engine.send({ op: "cancel", id: "long" });
  assert.deepEqual(await engine.end("long"), { event: "cancelled", id: "long" });
  assert.ok(performance.now() - asked < 2_000);
  assert.deepEqual(engine.parts("long"), []);
  assert.equal((await engine.status()).running, 0);

  // It was really in the middle of reading.
  engine.chat("same", long);
  await engine.status(); // it gets its place after this
  const { reused } = await engine.status();
  assert.ok(reused > 0 && reused < 2_000, `${reused} tokens were read before the cancel`);
  engine.send({ op: "cancel", id: "same" });
  await engine.end("same");

  engine.chat("next", STORY);
  assert.equal((await engine.end("next")).data.done, true);
  assert.ok(engine.text("next").length > 10);
  // An id that is not running is answered too, so that the Host can wait for it.
  engine.send({ op: "cancel", id: "never" });
  assert.equal((await engine.end("never")).event, "cancelled");
});

test("three requests at once give the same texts as one after another", options, async (t) => {
  // The last digits of the values depend on what else is in a batch. In these answers the model never hesitates between two words.
  const prompts = [STORY, "One day Sara and Ben went to the park.", "Ben lost his hat in the wind."];
  const apart = start(t), together = start(t);
  await apart.load();
  for (const [i, prompt] of prompts.entries()) { apart.chat(`${i}`, prompt, { options: { num_predict: 40 } }); await apart.end(`${i}`); }
  await together.load();
  for (const [i, prompt] of prompts.entries()) together.chat(`${i}`, prompt, { options: { num_predict: 40 } });
  await Promise.all(prompts.map((_, i) => together.end(`${i}`)));
  const first = together.events.findIndex((event) => event.data?.done);
  assert.equal(new Set(together.events.slice(0, first).filter((event) => event.event === "part").map((event) => event.id)).size, 3, "they ran at the same time");
  for (const i of ["0", "1", "2"]) { assert.ok(apart.text(i).length > 20); assert.equal(together.text(i), apart.text(i)); }
});

test("more requests than places wait for their turn", options, async (t) => {
  const engine = start(t);
  await engine.load({ slots: 1 });
  const ids = ["a", "b", "c", "d"];
  for (const id of ids) engine.chat(id, STORY, {}, "background");
  for (const id of ids) assert.equal((await engine.end(id)).data.done, true);
  assert.equal(new Set(ids.map(engine.text)).size, 1);
});

test("a text longer than its place is refused with both numbers, and a full place ends the answer", options, async (t) => {
  const engine = start(t);
  await engine.load({ ctx: 300 });
  const refused = async (id, count) => {
    engine.chat(id, words(count));
    const error = await engine.end(id);
    assert.deepEqual([error.event, error.code], ["error", "TOO_LONG"]);
    const [length, room] = error.message.match(/\d+/g).map(Number);
    assert.equal(room, 300);
    return { length, message: error.message };
  };
  const long = await refused("long", 310);
  assert.ok(long.length > 310 && !long.message.includes("at least"), long.message);
  // One that is far too long is not even cut into tokens, so that the Host need not wait for the answer.
  const far = await refused("far", 20_000);
  assert.ok(far.length > 300 && far.message.includes("at least"), far.message);
  // Without a limit of its own the answer ends where the place does.
  engine.chat("full", STORY, { options: { num_predict: -1, temperature: 2, seed: 1, stop: [] } , format: { type: "string", minLength: 1500 } });
  const { data } = await engine.end("full");
  assert.equal(data.done_reason, "length");
  assert.equal(data.prompt_eval_count + data.eval_count, 301); // the last token is told and needs no place
});

test("a request that begins like the last one reads only the rest", options, async (t) => {
  const engine = start(t);
  await engine.load();
  assert.equal((await engine.status()).reused, 0);
  engine.chat("a", STORY);
  const read = (await engine.end("a")).data.prompt_eval_count;
  assert.equal((await engine.status()).reused, 0);
  engine.chat("b", `${STORY} Then a dog came.`);
  const { data } = await engine.end("b");
  const { reused, model, running } = await engine.status();
  assert.ok(reused > read / 2 && reused < data.prompt_eval_count, `${reused} of ${data.prompt_eval_count}`);
  assert.deepEqual({ model, running }, { model: "tiny", running: 0 });
  assert.ok(data.prompt_eval_count > read, "the whole text is counted, as Ollama does");
});

test("wrong lines and wrong requests are answered, and the program goes on", options, async (t) => {
  const engine = start(t);
  const bad = async (text, id) => {
    const from = engine.events.length;
    engine.raw(text);
    const event = await engine.until(() => true, from);
    assert.deepEqual([event.event, event.code, event.id], ["error", "BAD_REQUEST", id], String(text).slice(0, 100));
    return event.message;
  };
  await bad("{broken\n");
  await bad("\n");
  await bad(Buffer.from([0x22, 0xff, 0xfe, 0x22, 0x0a]));
  await bad(`${"[".repeat(300_000)}\n`);
  await bad('{"op":"load","model":"m"}\n');
  const request = (id, body, kind = "chat") => `${JSON.stringify({ op: "generate", id, cls: "interactive", kind, body })}\n`;
  const messages = [{ role: "user", content: "Hi" }];
  await bad(request("early", { messages }), "early");
  await engine.load();
  await bad(request("other", { model: "another", messages }), "other");
  await bad(request("options", { messages, options: { top_k: "many" } }), "options");
  await bad(request("images", { messages: [{ role: "user", content: "Hi", images: ["aGk="] }] }), "images");
  await bad(request("penalty", { messages, options: { repeat_penalty: 0 } }), "penalty");
  await bad(request("prompt", { prompt: [1] }, "generate"), "prompt");

  // While one runs: its id is taken, and the model cannot be changed. The running request goes on.
  engine.chat("runs", STORY, { options: { num_predict: 400 } });
  await engine.until((event) => event.id === "runs");
  const refusals = () => engine.events.filter((event) => event.event === "error" && event.id === undefined);
  const before = refusals().length;
  engine.chat("runs", STORY);
  engine.send({ op: "load", model: "tiny", path: tinyModel(), ctx: 1024, slots: 3 });
  assert.equal((await engine.end("runs")).data.done, true);
  await engine.status();
  assert.deepEqual(refusals().slice(before).map((event) => event.code), ["BAD_REQUEST", "BAD_REQUEST"]);
});

test("a line above 64 MiB is refused and the next one is read", options, async (t) => {
  const engine = start(t);
  const answer = engine.until((event) => event.event === "error");
  engine.raw(Buffer.alloc((64 << 20) + 1, 0x20));
  engine.raw("\n");
  assert.equal((await answer).code, "BAD_REQUEST");
  assert.equal((await engine.status()).model, null);
});

test("a model that is missing, broken or too large is refused, and a good one still loads", options, async (t) => {
  const engine = start(t);
  const broken = join(engine.child.spawnfile, "../broken-test.gguf");
  t.after(() => rmSync(broken, { force: true }));
  writeFileSync(broken, readFileSync(tinyModel()).subarray(0, 600_000));
  for (const path of ["/nowhere/model.gguf", broken, "/"]) {
    const event = await engine.load({ path });
    assert.deepEqual([event.event, event.code], ["error", "LOAD_FAILED"], path);
  }
  const large = await engine.load({ ctx: 700_000_000 });
  assert.deepEqual([large.event, large.code], ["error", "NO_MEMORY"]);
  for (const fields of [{ slots: 2, batch: 1 }, { slots: 100_000 }, { ctx: 0 }]) {
    assert.equal((await engine.load()).event, "loaded");
    assert.equal((await engine.load(fields)).code, "BAD_REQUEST");
    assert.equal((await engine.status()).model, null, JSON.stringify(fields));
  }
  assert.equal((await engine.load()).event, "loaded");
  engine.chat("a", STORY);
  assert.equal((await engine.end("a")).data.done, true);
  // Another load replaces the model; unloading is possible at any time.
  assert.equal((await engine.load({ slots: 1 })).slots, 1);
  for (let i = 0; i < 2; i++) assert.deepEqual(await engine.ask({ op: "unload" }, "unloaded"), { event: "unloaded" });
});

test("the end of the input ends the program, also in the middle of an answer", options, async (t) => {
  const idle = start(t);
  idle.child.stdin.end();
  assert.equal(await idle.closed, 0);

  const busy = start(t);
  await busy.load({ ctx: 6000, batch: 3 });
  busy.chat("a", words(4000));
  await busy.status();
  busy.child.stdin.end();
  assert.equal(await busy.closed, 0, busy.log().slice(-2000));
});

test("the log never holds the text of a request or an answer", options, async (t) => {
  const engine = start(t);
  await engine.load();
  const secret = "Xylophonia";
  const tools = [{ type: "function", function: { name: secret, description: secret, parameters: { type: "object", properties: { [secret]: { type: "string" } } } } }];
  engine.chat("a", `${secret} ${STORY}`, { tools });
  engine.chat("b", secret, { format: { type: "object", properties: { [secret]: { type: "nonsense" } } } });
  engine.chat("c", STORY, { format: { type: "string", pattern: `^${secret}$` } });
  // llama.cpp prints these itself, past its own log.
  engine.chat("d", STORY, { format: { type: "string", pattern: secret } });
  engine.chat("e", STORY, { format: { type: "object", properties: { a: { type: "string", pattern: `^(?=${secret})$` } } } });
  engine.raw(`{"${secret}\n`);
  await Promise.all(["a", "b", "c", "d", "e"].map(engine.end));
  engine.child.stdin.end();
  assert.equal(await engine.closed, 0);
  assert.ok(engine.log().length > 0, "llama.cpp's own log is there");
  assert.ok(!engine.log().includes(secret));
  const answer = engine.text("a").trim().slice(0, 20);
  assert.ok(answer.length > 5 && !engine.log().includes(answer));
});

test("saved work survives unload and restart, and foreign or damaged files are ignored and deleted", options, async (t) => {
  const cacheDir = mkdtempSync(join(tmpdir(), "bunny-engine-cache-"));
  t.after(() => rmSync(cacheDir, { recursive: true, force: true }));
  const long = `${STORY} ${words(2100)}`;

  // 1. Short conversation (< 2048 default saveFrom) is not saved on unload.
  const first = start(t);
  await first.load({ ctx: 6000, slots: 1, cacheDir, digest: "sha256:tiny-a" });
  first.chat("short", STORY);
  await first.end("short");
  await first.ask({ op: "unload" }, "unloaded");
  assert.deepEqual(readdirSync(cacheDir), [], "short conversation stays off disk");

  // 2. Long conversation (>= 2048 tokens) is saved on unload with 0700 dir and 0600 files.
  await first.load({ ctx: 6000, slots: 1, cacheDir, digest: "sha256:tiny-a" });
  first.chat("long", long);
  const ev1 = await first.end("long");
  assert.equal(ev1.event, "part", JSON.stringify(ev1));
  const done1 = ev1.data;
  const answer1 = first.text("long");
  assert.ok(done1.prompt_eval_count >= 2048, `expected >= 2048 tokens, got ${done1.prompt_eval_count}`);
  await first.ask({ op: "unload" }, "unloaded");
  first.child.stdin.end();
  assert.equal(await first.closed, 0);

  assert.equal(statSync(cacheDir).mode & 0o777, 0o700);
  const files = readdirSync(cacheDir);
  assert.equal(files.length, 2, `expected .meta and .state, got ${files}`);
  for (const name of files) assert.equal(statSync(join(cacheDir, name)).mode & 0o777, 0o600, name);

  // 3. New process reuses saved work on disk and gives the exact same answer at temperature 0.
  const second = start(t);
  await second.load({ ctx: 6000, slots: 1, cacheDir, digest: "sha256:tiny-a" });
  second.chat("again", long);
  const ev2 = await second.end("again");
  assert.equal(ev2.event, "part", JSON.stringify(ev2));
  const done2 = ev2.data;
  const { reused } = await second.status();
  assert.equal(second.text("again"), answer1);
  assert.ok(reused >= done2.prompt_eval_count - 512, `reused ${reused} of ${done2.prompt_eval_count}`);
  assert.equal(reused, done2.prompt_eval_count - 1);
  // Closing stdin (without unload) also saves to disk.
  second.child.stdin.end();
  assert.equal(await second.closed, 0);

  // 4. Corrupting every saved state file causes them to be ignored and deleted on next load.
  const stateNames = readdirSync(cacheDir).filter((name) => name.endsWith(".state"));
  assert.ok(stateNames.length >= 1);
  for (const stateName of stateNames) {
    const statePath = join(cacheDir, stateName);
    const buf = Buffer.from(readFileSync(statePath));
    buf[Math.floor(buf.length / 2)] ^= 0xff;
    writeFileSync(statePath, buf);
  }

  const third = start(t);
  await third.load({ ctx: 6000, slots: 1, cacheDir, digest: "sha256:tiny-a" });
  assert.deepEqual(readdirSync(cacheDir), [], "damaged entry deleted on load");
  third.chat("fresh", long);
  assert.equal((await third.end("fresh")).event, "part");
  assert.equal((await third.status()).reused, 0);
  assert.equal(third.text("fresh"), answer1);
  await third.ask({ op: "unload" }, "unloaded");
  third.child.stdin.end();
  assert.equal(await third.closed, 0);
  assert.equal(readdirSync(cacheDir).length, 2);

  // 5. Loading a different model digest sweeps the old cache entries.
  const fourth = start(t);
  await fourth.load({ ctx: 6000, slots: 1, cacheDir, digest: "sha256:tiny-b" });
  assert.deepEqual(readdirSync(cacheDir), [], "foreign key deleted on load");
  // 6. Ending the program by closing stdin saves with a custom saveFrom, and a new process reuses it.
  fourth.chat("end", STORY);
  const doneEnd = (await fourth.end("end")).data;
  const answerEnd = fourth.text("end");
  fourth.child.stdin.end();
  assert.equal(await fourth.closed, 0);
  assert.deepEqual(readdirSync(cacheDir), [], "still below default 2048");

  const fifth = start(t);
  await fifth.load({ ctx: 1024, slots: 1, cacheDir, digest: "sha256:tiny-b", saveFrom: 16 });
  fifth.chat("small-saved", STORY);
  await fifth.end("small-saved");
  fifth.child.stdin.end();
  assert.equal(await fifth.closed, 0);
  assert.equal(readdirSync(cacheDir).length, 2, "saved on stdin close");

  const sixth = start(t);
  await sixth.load({ ctx: 1024, slots: 1, cacheDir, digest: "sha256:tiny-b", saveFrom: 16 });
  sixth.chat("small-reused", STORY);
  await sixth.end("small-reused");
  assert.equal((await sixth.status()).reused, doneEnd.prompt_eval_count - 1);
  assert.equal(sixth.text("small-reused"), answerEnd);
  sixth.child.stdin.end();
  assert.equal(await sixth.closed, 0);
});
