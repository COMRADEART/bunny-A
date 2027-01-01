// A stand-in for native/engine/build/bunny-engine, speaking the lines of native/engine/protocol.h. A test starts it through a
// small program that sets `globalThis.fakeEngine` first (see `fakeEngine` in engine.test.ts). What an answer does is the first
// word of the question; every line that arrives is written to the log file.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

/**
 * @typedef {object} Settings
 * @property {string} log
 * @property {number} [room] so many tokens fit in all places together
 * @property {string} [refuses] every load fails with this message
 * @property {string[]} [silent] commands that get no reply
 * @property {boolean} [stubborn] stays when its input ends
 */
const settings = /** @type {Settings} */ (/** @type {any} */ (globalThis).fakeEngine);
const log = (/** @type {object} */ entry) => appendFileSync(settings.log, `${JSON.stringify(entry)}\n`);
const emit = (/** @type {object} */ event) => void process.stdout.write(`${JSON.stringify(event)}\n`);

/** @type {string | null} */
let loaded = null;
const running = new Set();

/** @type {Record<string, (line: any) => void>} */
const commands = {
  load: ({ model, ctx, slots }) => {
    loaded = null;
    if (settings.refuses) return emit({ event: "error", code: "LOAD_FAILED", message: settings.refuses });
    if (ctx * slots > (settings.room ?? Infinity)) return emit({ event: "error", code: "NO_MEMORY", message: "The model with its places needs 9 MiB, and the graphics chip can use 1 MiB." });
    loaded = model;
    emit({ event: "loaded", model, slots, ctx });
  },
  generate: ({ id, kind, body }) => {
    const question = kind === "chat" ? body.messages.at(-1).content : body.prompt;
    const [word] = question.split(" ");
    const error = (/** @type {string} */ code, /** @type {string} */ message) => { running.delete(id); emit({ event: "error", id, code, message }); };
    const part = (/** @type {string} */ text, /** @type {object | null} */ last = null) => {
      if (last) running.delete(id);
      emit({ event: "part", id, data: { model: loaded, created_at: "2027-01-01T00:00:00.000000Z", ...(kind === "chat" ? { message: { role: "assistant", content: text } } : { response: text }), done: !!last, ...last } });
    };
    if (word === "lost") return emit({ event: "error", code: "BAD_REQUEST", message: "The line is not valid JSON in UTF-8." });
    if (!loaded) return error("BAD_REQUEST", "No model is loaded.");
    running.add(id);
    if (word === "mute") return;
    if (word === "hold") return part("held");
    if (word === "crash") { process.stderr.write("bunny-engine: last words\n"); process.exit(3); }
    if (word === "die") { part("half"); return void process.stdout.write("", () => process.exit(3)); }
    if (word === "fail") return error(question.split(" ")[1], question.split(" ").slice(2).join(" "));
    if (word === "break") { part("half"); return error("COMPUTE_FAILED", "The model could not go on computing (llama.cpp says -3)."); }
    if (word === "close") { loaded = null; return error("COMPUTE_FAILED", "The model could not go on computing (llama.cpp says -3)."); }
    if (word === "flood") { for (let i = 0; i < 200; i++) part("x".repeat(65_536)); return; }
    const last = { done_reason: "stop", prompt_eval_count: 12, eval_count: 34 };
    if (body.stream === false) return part("Hello\u2028🙂", last);
    part("Hello"); part("\u2028🙂"); part("", last);
  },
  cancel: ({ id }) => { running.delete(id); emit({ event: "cancelled", id }); },
  unload: () => { loaded = null; emit({ event: "unloaded" }); },
  status: () => emit({ event: "status", model: loaded, running: running.size, reused: 0 }),
};

log({ started: process.pid, env: Object.keys(process.env) });
if (settings.stubborn) setInterval(() => undefined, 1_000);
createInterface({ input: process.stdin }).on("line", (text) => {
  const line = JSON.parse(text);
  log(line);
  if (!settings.silent?.includes(line.op)) commands[line.op]?.(line);
}).on("close", () => { log({ ended: process.pid }); if (!settings.stubborn) process.exit(0); });
