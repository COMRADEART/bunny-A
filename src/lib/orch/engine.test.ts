// The door to Bunny's own engine. The engine itself is played by fake-engine.fixture.mjs, Ollama by a small server.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostWithModels } from "../bunny-host/host-with-models.fixture.ts";
import { localContextTokens, localModelProblem, streamLocalChat } from "../bunny-host/ollama-local.server.ts";
import { engineFile, engineTakes } from "./engine-models.server.ts";
import { CANNOT_OPEN, EngineProcess, NO_ROOM, parseFreeMemory, STOPPED } from "./engine-process.server.ts";
import { localInference } from "./local-inference.ts";
import { closeEngine, ollamaGenerate, ollamaUnload, roomFromOllama, type Generation } from "./model-gateway.server.ts";

const GB = 2 ** 30;
/** A program without a file name extension of its own starts through its first line, which Windows does not read. */
const programs = { skip: process.platform === "win32" ? "the fake engine starts through its first line" : false };
const mac = { skip: process.platform === "darwin" && process.arch === "arm64" ? false : "the engine runs only on Macs with Apple chips" };

const engineFolder = fileURLToPath(new URL("../../../native/engine/", import.meta.url));
const real = { binary: join(engineFolder, "build/bunny-engine"), model: join(engineFolder, "vendor/stories260K.gguf") };

type Line = { op?: string; id?: string; started?: number; ended?: number; env?: string[]; ctx?: number; slots?: number; cls?: string; kind?: string; body?: any; [key: string]: unknown };
type Layer = { kind: string; text: string };
const MODEL: Layer = { kind: "model", text: "GGUF and the rest" };

function folder(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), "bunny-engine-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
/** Waits for something that the other program does. Timers of the test may be fake, so this one takes none. */
async function until(what: string, ready: () => unknown) {
  const end = performance.now() + 15_000;
  while (!ready()) { assert.ok(performance.now() < end, `Never happened: ${what}`); await new Promise((done) => setImmediate(done)); }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Puts a model where Ollama keeps them. Returns the path of its largest part. */
function install(root: string, path: string, layers: Layer[] = [MODEL]) {
  mkdirSync(join(root, "blobs"), { recursive: true });
  const named = layers.map(({ kind, text }) => {
    const digest = createHash("sha256").update(text).digest("hex");
    writeFileSync(join(root, "blobs", `sha256-${digest}`), text);
    return { mediaType: `application/vnd.ollama.image.${kind}`, digest: `sha256:${digest}`, size: text.length };
  });
  manifest(root, path, named);
  return join(root, "blobs", named[0]!.digest.replace(":", "-"));
}
function manifest(root: string, path: string, layers: object[]) {
  const file = join(root, "manifests", path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ schemaVersion: 2, layers }));
}
/** The program to start, and what it wrote down: the lines it got, its number, its end. */
function fakeEngine(directory: string, settings: { room?: number; refuses?: string; silent?: string[]; stubborn?: boolean } = {}) {
  const binary = join(directory, "fake-engine.mjs"), log = join(directory, "engine.log");
  writeFileSync(log, "");
  writeFileSync(binary, `#!${process.execPath}\nglobalThis.fakeEngine = ${JSON.stringify({ ...settings, log })};\nawait import(${JSON.stringify(new URL("./fake-engine.fixture.mjs", import.meta.url).href)});\n`, { mode: 0o755 });
  const lines = () => readFileSync(log, "utf8").split("\n").slice(0, -1).map((line) => JSON.parse(line) as Line);
  return { binary, lines, ops: (op: string) => lines().filter((line) => line.op === op), pids: () => lines().flatMap((line) => line.started ?? []) };
}
function setEnv(t: TestContext, values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
}

/** An engine with two models, `m` and `other`, and enough memory. */
function rig(t: TestContext, settings: Parameters<typeof fakeEngine>[1] = {}, more: Partial<ConstructorParameters<typeof EngineProcess>[0]> = {}) {
  const directory = folder(t), models = join(directory, "models");
  install(models, "registry.ollama.ai/library/m/latest", [MODEL, { kind: "params", text: JSON.stringify({ temperature: 0.6, top_k: 20, stop: ["<end>"] }) }]);
  install(models, "registry.ollama.ai/library/other/latest", [{ kind: "model", text: "GGUF of another" }]);
  setEnv(t, { OLLAMA_MODELS: models });
  const fake = fakeEngine(directory, settings), cacheDir = join(directory, "state", "engine");
  const engine = new EngineProcess({ binary: fake.binary, cacheDir, freeMemory: async () => 64 * GB, ...more });
  t.after(() => engine.close());
  const ask = (prompt: string, { body = {}, ...request }: Partial<Parameters<EngineProcess["generate"]>[0]> = {}) =>
    engine.generate({ id: "same", model: "m", cls: "background", kind: "generate", signal: new AbortController().signal, ...request, body: { model: "m", prompt, ...body } });
  return { ...fake, directory, cacheDir, engine, ask };
}
const failure = async (response: Response) => [response.status, ((await response.json()) as { error: string }).error];

// ---- The files of Ollama ----

test("a model name leads to its file, as Ollama stores it", (t) => {
  const root = folder(t);
  const path = install(root, "registry.ollama.ai/library/qwen3/30b-a3b", [MODEL, { kind: "template", text: "{{ .Prompt }}" }, { kind: "params", text: '{"temperature":0.6}' }]);
  install(root, "registry.ollama.ai/library/plain/latest");
  install(root, "registry.ollama.ai/robit/x/q4");
  install(root, "hf.co/someone/Model-GGUF/Q4_K_M");
  const digest = createHash("sha256").update(MODEL.text).digest("hex");
  assert.deepEqual(engineFile("qwen3:30b-a3b", root), { path, digest: `sha256:${digest}`, size: MODEL.text.length, options: { temperature: 0.6 } });
  for (const name of ["plain", "plain:latest", "robit/x:q4", "hf.co/someone/Model-GGUF:Q4_K_M"]) assert.equal(engineFile(name, root)?.path, path, name);
  assert.equal(engineFile("qwen3", root), null, "another tag");
});

test("no file for a name or a store that is not as it should be", (t) => {
  const root = folder(t), at = (name: string) => `registry.ollama.ai/library/${name}/latest`;
  const good = install(root, at("good")), digest = `sha256:${good.slice(-64)}`, media = "application/vnd.ollama.image.model";
  install(root, "outside/x/y/latest");
  for (const name of ["", "..", "../good", "good:..", "a/../good", "..\\good", "a\\good", "/good", join(root, "manifests", at("good")), "a/b/c/good", "good:", "good\0", "good latest"]) assert.equal(engineFile(name, root), null, name);

  install(root, at("sees"), [MODEL, { kind: "projector", text: "eyes" }]);
  install(root, at("adapted"), [MODEL, { kind: "adapter", text: "more weights" }]);
  install(root, at("instructed"), [MODEL, { kind: "system", text: "You are a pirate." }]);
  install(root, at("split"), [{ kind: "tensor", text: "`..." }]);
  install(root, at("other-format"), [{ kind: "model", text: "GGML" }]);
  install(root, at("bad-params"), [MODEL, { kind: "params", text: "[1]" }]);
  for (const [name, wrong] of Object.entries({ "up": "sha256:../../manifests/x", "short": "sha256:abc", "other-hash": digest.replace("sha256", "sha512"), "capital": digest.toUpperCase(), "missing": `sha256:${"0".repeat(64)}` })) { manifest(root, at(name), [{ mediaType: media, digest: wrong }]); assert.equal(engineFile(name, root), null, name); }
  const link = "1".repeat(64), directory = "2".repeat(64);
  if (process.platform !== "win32") symlinkSync(good, join(root, "blobs", `sha256-${link}`));
  mkdirSync(join(root, "blobs", `sha256-${directory}`));
  manifest(root, at("link"), [{ mediaType: media, digest: `sha256:${link}` }]);
  manifest(root, at("directory"), [{ mediaType: media, digest: `sha256:${directory}` }]);
  manifest(root, at("damaged"), []);
  writeFileSync(join(root, "manifests", at("damaged")), "{");
  for (const name of ["sees", "adapted", "instructed", "split", "other-format", "bad-params", "link", "directory", "damaged", "never-installed"]) assert.equal(engineFile(name, root), null, name);
  assert.ok(engineFile("good", root));
});

test("the engine takes only models that are named, here and built, and no pictures", mac, (t) => {
  const { binary } = rig(t);
  setEnv(t, { BUNNY_ENGINE_BINARY: binary, BUNNY_ENGINE_MODELS: "" });
  assert.equal(engineTakes("m", {}), false, "nobody named it");
  process.env.BUNNY_ENGINE_MODELS = " x:1 , m:latest";
  assert.equal(engineTakes("m", {}), true);
  assert.equal(engineTakes("m:latest", { messages: [{ content: "a", images: [] }] }), true);
  assert.equal(engineTakes("other", {}), false);
  assert.equal(engineTakes("x:1", {}), false, "no file");
  assert.equal(engineTakes("m", { images: ["aGk="] }), false);
  assert.equal(engineTakes("m", { messages: [{ content: "a", images: ["aGk="] }, { content: "b" }] }), false);
  process.env.BUNNY_ENGINE_BINARY = `${binary}.missing`;
  assert.equal(engineTakes("m", {}), false, "not built");
});

test("free memory is read from what the Mac says", () => {
  assert.equal(parseFreeMemory("The system has 34359738368 (2097152 pages with a page size of 16384).\nSystem-wide memory free percentage: 25%\n", 32 * GB), 8 * GB);
  assert.throws(() => parseFreeMemory("something else", 32 * GB));
});

// ---- The program ----

test("an answer comes line by line in Ollama's form, and the program gets what it needs", programs, async (t) => {
  setEnv(t, { SECRET_TOKEN: "do not pass on", GGML_METAL_LOG: "1" });
  const r = rig(t);
  const response = await r.ask("", { kind: "chat", cls: "interactive", model: "m:latest", body: { model: "m:latest", prompt: undefined, messages: [{ role: "user", content: "Hi \ud83d there" }], options: { temperature: 0, top_k: undefined } } });
  assert.deepEqual([response.status, response.headers.get("content-type")], [200, "application/x-ndjson"]);
  const parts = (await response.text()).split("\n");
  assert.equal(parts.pop(), "");
  const read = parts.map((line) => JSON.parse(line));
  assert.equal(read.map((part) => part.message.content).join(""), "Hello\u2028🙂");
  assert.ok(read.every((part) => part.model === "m:latest"), "the name that was asked for");
  assert.deepEqual([read.at(-1).done, read.at(-1).done_reason, read.at(-1).prompt_eval_count, read.at(-1).eval_count], [true, "stop", 12, 34]);

  const [begin, load, generate] = r.lines();
  assert.deepEqual(begin!.env!.filter((name) => !["HOME", "TMPDIR", "__CF_USER_TEXT_ENCODING"].includes(name)), []);
  const file = engineFile("m")!;
  assert.deepEqual(load, { op: "load", model: "m:latest", path: file.path, ctx: 16_384, slots: 3, cacheDir: r.cacheDir, digest: file.digest });
  assert.equal(statSync(r.cacheDir).mode & 0o777, 0o700);
  assert.notEqual(generate!.id, "same", "the caller's name is not used as an id");
  assert.deepEqual({ ...generate, id: "" }, { op: "generate", id: "", cls: "interactive", kind: "chat", body: { messages: [{ role: "user", content: "Hi \ufffd there" }], options: { temperature: 0, top_k: 20, stop: ["<end>"] } } });
});

test("without streaming the answer is one object", programs, async (t) => {
  const r = rig(t), response = await r.ask("Hi", { body: { stream: false } });
  assert.match(response.headers.get("content-type")!, /^application\/json/);
  const answer = (await response.json()) as Record<string, unknown>;
  assert.deepEqual([answer.response, answer.done, answer.eval_count], ["Hello\u2028🙂", true, 34]);
});

test("the program dies in the middle of an answer: the stream fails, and the next request starts a new one", programs, async (t) => {
  const r = rig(t), said = t.mock.method(console, "error", () => undefined);
  const beside = await r.ask("hold"), response = await r.ask("die");
  await assert.rejects(response.text(), { message: "The model stopped unexpectedly. Try again." });
  await assert.rejects(beside.text(), { message: STOPPED });
  assert.match(await (await r.ask("Hi")).text(), /Hello/);
  assert.equal(r.pids().length, 2);
  assert.deepEqual(await failure(await r.ask("crash")), [500, STOPPED]);
  assert.match(String(said.mock.calls.at(-1)?.arguments.join(" ")), /last words/, "its last words are in the log of the Host");
  assert.match(await (await r.ask("Hi")).text(), /Hello/);
});

test("a request that is stopped, left or not wanted any more is cancelled in the engine", programs, async (t) => {
  const r = rig(t), stop = new AbortController(), silent = new AbortController();
  const streaming = await r.ask("hold", { signal: stop.signal });
  stop.abort(new Error("the owner said so"));
  await assert.rejects(streaming.text(), /the owner said so/);
  await (await r.ask("hold")).body!.cancel();
  const waiting = r.ask("mute", { signal: silent.signal });
  await until("it arrived", () => r.ops("generate").length === 3);
  silent.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  await assert.rejects(r.ask("Hi", { signal: AbortSignal.abort() }), { name: "AbortError" });
  const done = new AbortController();
  assert.match(await (await r.ask("Hi", { signal: done.signal })).text(), /Hello/);
  done.abort(); // aborting after completion must not throw on the closed stream
  assert.match(await (await r.ask("Hi")).text(), /Hello/);
  assert.deepEqual(r.ops("cancel").map((line) => line.id), r.ops("generate").slice(0, 3).map((line) => line.id));
});

test("errors before the first part are a status, later ones end the stream", programs, async (t) => {
  const r = rig(t);
  for (const [prompt, status, text] of [
    ["fail BAD_REQUEST The option \"seed\" must be a whole number.", 400, 'The option "seed" must be a whole number.'],
    ["fail BAD_REQUEST broken at /Users/someone/llama.cpp:3", 400, "The model cannot take this request."],
    ["fail TOO_LONG The text has 20000 tokens, and there is room for 16384.", 400, "The text has 20000 tokens, and there is room for 16384."],
    ["fail NO_MEMORY There is not enough memory for this.", 503, NO_ROOM],
    ["fail COMPUTE_FAILED llama.cpp says -3", 500, STOPPED],
  ] as const) assert.deepEqual(await failure(await r.ask(prompt)), [status, text]);
  await assert.rejects((await r.ask("break")).text(), { message: STOPPED });
});

test("an error without an id ends what was sent and has no answer yet, and nothing that is being answered", programs, async (t) => {
  const r = rig(t), answering = await r.ask("hold"), reader = answering.body!.getReader();
  const quiet = r.ask("mute");
  await until("it arrived", () => r.ops("generate").length === 2);
  assert.deepEqual(await failure(await r.ask("lost")), [400, "The line is not valid JSON in UTF-8."]);
  assert.equal((await quiet).status, 400);
  assert.match(new TextDecoder().decode((await reader.read()).value), /held/);
  assert.match(await (await r.ask("Hi")).text(), /Hello/);
  assert.deepEqual(r.ops("cancel").map((line) => line.id), r.ops("generate").slice(1, 3).map((line) => line.id), "the engine forgets them too");
  await reader.cancel();
});

test("a model that closed itself after a failure is opened again", programs, async (t) => {
  const r = rig(t);
  assert.deepEqual(await failure(await r.ask("close")), [500, STOPPED]);
  assert.match(await (await r.ask("Hi")).text(), /Hello/);
  assert.match(await (await r.ask("break")).text().catch(() => "failed"), /failed/);
  assert.match(await (await r.ask("Hi")).text(), /Hello/);
  assert.deepEqual([r.ops("load").length, r.pids().length], [2, 1], "only when it is really closed");
});

test("too little free memory, or none that can be read: refused, and nothing is loaded", programs, async (t) => {
  const r = rig(t), size = engineFile("m")!.size, needed = size * 1.15 + GB;
  let free = async () => needed - 1;
  const engine = new EngineProcess({ binary: r.binary, cacheDir: r.cacheDir, freeMemory: () => free() });
  t.after(() => engine.close());
  const ask = () => engine.generate({ id: "a", model: "m", cls: "interactive", kind: "generate", body: { prompt: "Hi" }, signal: new AbortController().signal });
  assert.deepEqual(await failure(await ask()), [503, "Not enough free memory for this model. Close other apps or wait until other work is done."]);
  free = async () => { throw new Error("no such program"); };
  assert.deepEqual(await failure(await ask()), [503, NO_ROOM]);
  assert.deepEqual(r.lines(), []);
  free = async () => needed;
  assert.equal((await ask()).status, 200);
});

test("room is asked for once when memory is short, and measured again", programs, async (t) => {
  let free = GB / 2;
  const missing: number[] = [];
  const r = rig(t, {}, { freeMemory: async () => free, makeRoom: async (bytes) => { missing.push(bytes); free = 4 * GB; } });
  assert.match(await (await r.ask("Hi")).text(), /Hello/);
  assert.match(await (await r.ask("Hi")).text(), /Hello/);
  assert.equal(missing.length, 1);
  assert.ok(Math.abs(missing[0]! - GB / 2) < 100);
});

test("fewer places are tried before shorter ones, and the size stays as it was opened", programs, async (t) => {
  const r = rig(t, { room: 16_384 });
  let places = -1;
  await (await r.ask("Hi", { body: { options: { num_ctx: 32_768 } }, loaded: (slots) => { places = slots; } })).text();
  assert.deepEqual(r.ops("load").map(({ ctx, slots }) => [ctx, slots]), [[32_768, 3], [32_768, 2], [32_768, 1], [16_384, 3], [16_384, 2], [16_384, 1]]);
  assert.deepEqual([places, r.engine.slots(), r.engine.context("m:latest"), r.engine.context("other")], [1, 1, 16_384, null]);
  await (await r.ask("Hi", { body: { options: { num_ctx: 4_096 } } })).text();
  assert.equal(r.ops("load").length, 6, "another size is no reason to open it again");

  const none = rig(t, { room: 1_000 });
  assert.deepEqual(await failure(await none.ask("Hi", { body: { options: { num_ctx: 4_096 } } })), [503, NO_ROOM]);
  assert.deepEqual(none.ops("load").map(({ ctx, slots }) => [ctx, slots]), [[4_096, 3], [4_096, 2], [4_096, 1]], "never larger than asked for");
});

test("a file that cannot be opened is said without its path", programs, async (t) => {
  const r = rig(t, { refuses: "llama.cpp cannot open the model file: /Users/someone/blob" });
  assert.deepEqual(await failure(await r.ask("Hi")), [500, CANNOT_OPEN]);
  assert.equal(r.ops("load").length, 1);
});

test("another model waits until the running answers are done", programs, async (t) => {
  const r = rig(t), stop = new AbortController(), gone = new AbortController();
  const first = await r.ask("hold", { signal: stop.signal });
  const given = r.ask("Hi", { model: "other", signal: gone.signal });
  gone.abort();
  await assert.rejects(given, { name: "AbortError" });
  assert.match(await (await r.ask("Hi")).text(), /Hello/, "who gave up waiting holds nobody up");
  const other = r.ask("Hi", { model: "other" });
  const reader = first.body!.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /held/);
  assert.equal(r.ops("load").length, 1);
  stop.abort();
  assert.match(await (await other).text(), /"model":"other"/);
  assert.deepEqual(r.lines().flatMap((line) => line.op ?? []).slice(-4), ["cancel", "unload", "load", "generate"]);
});

test("after a while without work the model is closed and the program ends", programs, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const r = rig(t, {}, { idleMs: 1_000 });
  const held = await r.ask("hold");
  t.mock.timers.tick(5_000);
  await held.body!.cancel();
  await (await r.ask("Hi")).text();
  t.mock.timers.tick(999);
  assert.equal(r.ops("unload").length, 0);
  t.mock.timers.tick(1);
  await until("the end", () => r.lines().at(-1)?.ended);
  assert.equal(r.ops("unload").length, 1);
  assert.match(await (await r.ask("Hi")).text(), /Hello/);
});

test("a model is closed on request, at once or after its last answer", programs, async (t) => {
  const r = rig(t);
  await r.engine.unload("m");
  assert.deepEqual(r.lines(), [], "nothing was open");
  await (await r.ask("Hi")).text();
  await r.engine.unload("other");
  assert.equal(r.ops("unload").length, 0);
  await r.engine.unload("m:latest");
  assert.deepEqual([r.ops("unload").length, r.engine.slots()], [1, 0]);
  const held = await r.ask("hold");
  await r.engine.unload("m");
  assert.equal(r.ops("unload").length, 1, "an answer is not broken off");
  await held.body!.cancel();
  await until("closed", () => r.ops("unload").length === 2);
});

test("a program that says nothing is ended, and nobody waits for ever", programs, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "error", () => undefined);
  const deaf = rig(t, { silent: ["cancel"] }), stop = new AbortController();
  const held = await deaf.ask("hold", { signal: stop.signal });
  stop.abort();
  await assert.rejects(held.text());
  const other = deaf.ask("Hi", { model: "other" });
  await until("the cancel", () => deaf.ops("cancel").length);
  t.mock.timers.tick(30_000);
  assert.match(await (await other).text(), /Hello/);
  assert.equal(deaf.pids().length, 2);

  const stuck = rig(t, { silent: ["load"] }), answer = stuck.ask("Hi");
  await until("the load", () => stuck.ops("load").length);
  t.mock.timers.tick(5 * 60_000);
  assert.deepEqual(await failure(await answer), [500, STOPPED]);
});

test("an answer that nobody reads is given up, and does not hold up the others", programs, async (t) => {
  const r = rig(t), slow = await r.ask("flood");
  assert.match(await (await r.ask("Hi")).text(), /Hello/);
  await assert.rejects(slow.text(), /was not read/);
  assert.deepEqual(r.ops("cancel").map((line) => line.id), [r.ops("generate")[0]!.id]);
});

test("closing ends the program, also one that does not listen", programs, async (t) => {
  const r = rig(t);
  const held = await r.ask("hold"), ending = assert.rejects(held.text(), { message: STOPPED });
  await Promise.all([r.engine.close(), r.engine.close()]);
  await ending;
  assert.ok(r.lines().at(-1)!.ended);
  assert.equal(alive(r.pids()[0]!), false);
  assert.deepEqual(await failure(await r.ask("Hi")), [500, STOPPED], "a closed one starts nothing");
  assert.equal(r.pids().length, 1);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stubborn = rig(t, { stubborn: true });
  await (await stubborn.ask("Hi")).text();
  const closed = stubborn.engine.close();
  await until("its input ended", () => stubborn.lines().at(-1)?.ended);
  assert.ok(alive(stubborn.pids()[0]!));
  t.mock.timers.tick(5_000);
  await closed;
  assert.equal(alive(stubborn.pids()[0]!), false);
});

test("a program that cannot be started is an error, not a crash", programs, async (t) => {
  const r = rig(t, {}, { binary: join(tmpdir(), "bunny-no-such-engine") });
  t.mock.method(console, "error", () => undefined);
  assert.deepEqual(await failure(await r.ask("Hi")), [500, STOPPED]);
});

test("when the Host crashes, the program ends by itself", programs, async (t) => {
  const r = rig(t);
  const host = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `
    import { EngineProcess } from ${JSON.stringify(new URL("./engine-process.server.ts", import.meta.url).href)};
    const engine = new EngineProcess({ binary: ${JSON.stringify(r.binary)}, cacheDir: ${JSON.stringify(r.cacheDir)}, freeMemory: async () => 1e12 });
    await engine.generate({ id: "a", model: "m", cls: "interactive", kind: "generate", body: { prompt: "hold" }, signal: new AbortController().signal });
    process.kill(process.pid, "SIGKILL");
  `], { stdio: "ignore" });
  const signal = await new Promise((done) => host.once("close", (_, by) => done(by)));
  assert.equal(signal, "SIGKILL");
  const [pid] = r.pids();
  assert.ok(pid);
  await until("the program is gone", () => !alive(pid));
});

// ---- The door ----

type Loaded = { name: string; size?: number; expires_at?: string; context_length?: number };
/** A small Ollama. It answers everything at once and remembers what it was asked. */
async function smallOllama(t: TestContext) {
  const asked: { path: string; body: any }[] = [], state = { loaded: [] as Loaded[] };
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (part) => { text += part; }).on("end", () => {
      const body = text ? JSON.parse(text) : null, path = request.url!;
      asked.push({ path, body });
      if (path === "/api/ps") return void response.end(JSON.stringify({ models: state.loaded }));
      if (path === "/api/show") return void response.end(JSON.stringify({ model_info: { "arch.context_length": body.model === "small" ? 4_096 : 262_144 } }));
      if (path === "/api/tags") return void response.end(JSON.stringify({ models: [] }));
      if (body?.keep_alive === 0) state.loaded = state.loaded.filter((one) => one.name !== `${body.model}:latest`);
      response.end(JSON.stringify({ response: "from Ollama", done: true }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked, state, generated: () => asked.filter((one) => one.path === "/api/generate" || one.path === "/api/chat") };
}
/** The gateway with the fake engine, which answers for `m`. */
async function door(t: TestContext, settings: Parameters<typeof fakeEngine>[1] = {}) {
  const ollama = await smallOllama(t), r = rig(t, settings);
  setEnv(t, { BUNNY_ENGINE_BINARY: r.binary, BUNNY_ENGINE_MODELS: "m", BUNNY_HOST_DATA_DIRECTORY: join(r.directory, "host") });
  t.after(closeEngine);
  const ask = (prompt: string, { body = {}, ...request }: Partial<Generation> = {}) =>
    ollamaGenerate({ base: ollama.base, path: "/api/generate", cls: "background", signal: new AbortController().signal, count: null, ...request, body: { model: "m", prompt, ...body } });
  return { ...r, ollama, ask };
}

test("nothing named: Ollama gets every request, and nothing is started", mac, async (t) => {
  const r = await door(t);
  process.env.BUNNY_ENGINE_MODELS = "";
  assert.match(await (await r.ask("Hi")).text(), /from Ollama/);
  assert.deepEqual(r.ollama.generated().map((one) => one.body), [{ model: "m", prompt: "Hi" }]);
  assert.deepEqual(r.lines(), []);
});

test("a named model is answered by the engine and counted; pictures, other models and other machines are not its work", mac, async (t) => {
  const r = await door(t), counted: unknown[] = [];
  const count = (read?: number, written?: number) => void counted.push([read, written]);
  assert.match(await (await r.ask("Hi", { count })).text(), /Hello/);
  const whole = await r.ask("Hi", { count, body: { stream: false } });
  assert.equal(((await whole.json()) as { done: boolean }).done, true);
  assert.deepEqual(counted, [[12, 34], [12, 34]]);
  assert.deepEqual(r.ollama.asked, [], "Ollama is not even asked what it has loaded");
  assert.equal(r.ops("load")[0]!.cacheDir, join(r.directory, "host", "engine-cache"));

  assert.match(await (await r.ask("Hi", { body: { images: ["aGk="] } })).text(), /from Ollama/);
  assert.match(await (await r.ask("Hi", { body: { model: "other" } })).text(), /from Ollama/);
  await assert.rejects(r.ask("Hi", { base: "http://engine-test.invalid:1" }));
  assert.equal(r.ops("generate").length, 2);
  assert.equal(localInference.stats().running, 0);
});

test("a model larger than the memory of this Mac is refused before anything is loaded", mac, async (t) => {
  const r = await door(t);
  truncateSync(engineFile("m")!.path, 2 ** 42); // a hole, it takes no room on the disk
  assert.deepEqual(await failure(await r.ask("Hi")), [503, NO_ROOM]);
  assert.deepEqual(r.lines(), []);
  assert.equal(localInference.stats().running, 0);
});

test("with three places two background answers run, a third waits in Bunny, and a question of the owner starts at once", mac, async (t) => {
  const r = await door(t), stop = new AbortController();
  const first = await r.ask("hold 1", { signal: stop.signal }), second = await r.ask("hold 2");
  let begun = false;
  const third = r.ask("hold 3").then((response) => { begun = true; return response; });
  const chat = await r.ask("hold chat", { cls: "interactive" });
  assert.deepEqual(localInference.stats().waiting, { interactive: 0, background: 1 });
  assert.deepEqual([begun, r.ops("generate").map((line) => line.body.prompt)], [false, ["hold 1", "hold 2", "hold chat"]]);
  await chat.body!.cancel();
  assert.equal(localInference.stats().waiting.background, 1, "the owner's place stays free");
  stop.abort();
  await assert.rejects(first.text());
  await (await third).body!.cancel();
  await second.body!.cancel();
  await until("the engine knows", () => r.ops("cancel").length === 4);
  assert.equal(localInference.stats().running, 0);
});

test("three background requests that arrive together do not fill the owner's place", mac, async (t) => {
  const r = await door(t), stop = new AbortController();
  const all = [1, 2, 3].map((n) => r.ask(`hold ${n}`, { signal: stop.signal }));
  await Promise.all(all.slice(0, 2));
  assert.deepEqual([localInference.stats().running, localInference.stats().waiting.background], [2, 1]);
  stop.abort();
  await assert.rejects(all[2]!);
  assert.equal(r.ops("generate").length, 2);
  assert.equal(localInference.stats().running, 0);
});

test("with one place background work goes one at a time, as today", mac, async (t) => {
  const r = await door(t, { room: 16_384 }), first = await r.ask("hold 1"), second = r.ask("hold 2");
  const chat = await r.ask("Hi", { cls: "interactive" });
  assert.match(await chat.text(), /Hello/, "what the owner waits for is passed on");
  assert.equal(localInference.stats().waiting.background, 1);
  await first.body!.cancel();
  await (await second).body!.cancel();
  assert.equal(localInference.stats().running, 0);
});

test("the chat is told how long a conversation the engine can read", mac, async (t) => {
  const r = await door(t, { room: 10_000 }), { signal } = new AbortController();
  assert.equal(await localContextTokens(r.ollama.base, "m", signal), 16_384);
  await (await r.ask("Hi")).text();
  assert.equal(await localContextTokens(r.ollama.base, "m", signal), 8_192, "the size of the place");
  assert.equal(await localContextTokens("http://127.0.0.1:1", "m", signal), 8_192, "also without Ollama");
  process.env.BUNNY_ENGINE_MODELS = "small";
  install(process.env.OLLAMA_MODELS!, "registry.ollama.ai/library/small/latest");
  assert.equal(await localContextTokens(r.ollama.base, "small", signal), 4_096, "never more than the model supports");
});

test("unloading a model of the engine closes it there", mac, async (t) => {
  const r = await door(t);
  await (await r.ask("Hi")).text();
  await ollamaUnload(r.ollama.base, "m");
  assert.equal(r.ops("unload").length, 1);
  assert.deepEqual(r.ollama.asked, []);
  await ollamaUnload(r.ollama.base, "other");
  assert.deepEqual(r.ollama.generated().map((one) => one.body), [{ model: "other", keep_alive: 0 }]);
});

test("Ollama's model makes room only when it was Bunny's last one and nobody else uses it", async (t) => {
  const ollama = await smallOllama(t), soon = () => new Date(Date.now() + 5 * 60_000).toISOString();
  const unloaded = () => ollama.generated().filter((one) => one.body.keep_alive === 0).length;
  const ask = () => ollamaGenerate({ base: ollama.base, path: "/api/generate", body: { model: "mine", prompt: "Hi" }, cls: "background", signal: new AbortController().signal, count: null });
  ollama.state.loaded = [{ name: "mine:latest", size: 5 * GB, expires_at: soon() }];
  const running = await ask();
  await roomFromOllama(GB);
  assert.equal(unloaded(), 0, "Bunny itself still uses it");
  await running.text();
  for (const [why, loaded] of Object.entries<Loaded[]>({
    "another model": [{ name: "theirs", size: 20 * GB, expires_at: soon() }],
    "it would not be enough": [{ name: "mine:latest", size: GB / 2, expires_at: soon() }],
    "somebody used it later": [{ name: "mine:latest", size: 5 * GB, expires_at: new Date(Date.now() + 7 * 60_000).toISOString() }],
    "nothing said about its use": [{ name: "mine:latest", size: 5 * GB }],
  })) { ollama.state.loaded = loaded; await roomFromOllama(GB); assert.equal(unloaded(), 0, why); }
  ollama.state.loaded = [{ name: "theirs", size: 2 * GB }, { name: "mine:latest", size: 5 * GB, expires_at: soon() }];
  await roomFromOllama(GB);
  assert.equal(unloaded(), 1);
  assert.deepEqual(ollama.generated().at(-1)!.body, { model: "mine", keep_alive: 0 });
});

// ---- What the owner reads, and the Host ----

test("the owner reads the engine's reason, not a number of Ollama", mac, async (t) => {
  const r = await door(t), long = "The text has at least 20000 tokens, and there is room for 16384.";
  for (const text of [NO_ROOM, STOPPED, CANNOT_OPEN, long]) assert.equal(localModelProblem(JSON.stringify({ error: text })), text);
  const ask = (content: string) => streamLocalChat({ base: r.ollama.base, model: "m", messages: [{ role: "user", content }], options: {}, signal: new AbortController().signal });
  await assert.rejects(ask(`fail TOO_LONG ${long}`), { message: long });
  await assert.rejects(ask("fail NO_MEMORY x"), { message: NO_ROOM });
  assert.equal((await ask("Hi")).text, "Hello\u2028🙂");
});

test("in the chat a model that dies is an error, and closing the Host leaves no program behind", mac, async (t) => {
  const r = rig(t);
  install(process.env.OLLAMA_MODELS!, "registry.ollama.ai/library/small/7b");
  setEnv(t, { BUNNY_ENGINE_BINARY: r.binary, BUNNY_ENGINE_MODELS: "small:7b", BUNNY_HOST_DATA_DIRECTORY: join(r.directory, "host") });
  t.after(closeEngine);
  t.mock.method(console, "error", () => undefined);
  const host = await hostWithModels(() => ({}));
  let open = true;
  const close = async () => { if (open) { open = false; await host.close(); } };
  t.after(close);
  const rows = await host.talk("die in the middle");
  assert.deepEqual(rows.filter((row) => row.type === "error" || row.type === "done"), [{ type: "error", error: STOPPED }]);
  assert.equal(rows.find((row) => row.type === "meta")?.provider, "bunny-engine");
  const okRows = await host.talk("Hi");
  assert.equal(okRows.find((row) => row.type === "meta")?.provider, "bunny-engine");
  assert.equal(okRows.find((row) => row.type === "done")?.provider, "bunny-engine");
  const held = await ollamaGenerate({ base: process.env.OLLAMA_HOST!, path: "/api/generate", body: { model: "small:7b", prompt: "hold" }, cls: "background", signal: new AbortController().signal, count: null });
  const ending = assert.rejects(held.text(), { message: STOPPED }), pids = r.pids();
  assert.ok(alive(pids.at(-1)!));
  await close();
  await ending;
  assert.deepEqual(pids.map(alive), pids.map(() => false));
});

test("the real program answers the real lines", { skip: mac.skip || (existsSync(real.binary) && existsSync(real.model) ? false : "the engine or its small model is missing: npm run build:engine, npm run test:engine") }, async (t) => {
  const r = rig(t, {}, { binary: real.binary });
  install(process.env.OLLAMA_MODELS!, "registry.ollama.ai/library/tiny/latest", [{ kind: "model", text: "GGUF, replaced below" }]);
  const tiny = readFileSync(real.model), digest = createHash("sha256").update(tiny).digest("hex");
  writeFileSync(join(process.env.OLLAMA_MODELS!, "blobs", `sha256-${digest}`), tiny);
  manifest(process.env.OLLAMA_MODELS!, "registry.ollama.ai/library/tiny/latest", [{ mediaType: "application/vnd.ollama.image.model", digest: `sha256:${digest}` }]);
  const answer = await r.ask("Once upon a time", { model: "tiny", body: { model: "tiny", stream: false, options: { num_ctx: 256, num_predict: 5, seed: 1 } } });
  const said = (await answer.json()) as Record<string, unknown>;
  assert.deepEqual([said.model, said.done, said.eval_count], ["tiny", true, 5]);
  assert.deepEqual(await failure(await r.ask("word ".repeat(2_000), { model: "tiny", body: { model: "tiny" } })).then(([status]) => status), 400);
});
