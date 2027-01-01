import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { totalmem } from "node:os";
import { leastThinking, localContextTokens, repeats, streamLocalChat, localModelProblem } from "./ollama-local.server.ts";

test("local chat: a model is asked for the least thinking it really supports, and its thoughts stay out of the answer", async () => {
  const levels: Record<string, unknown> = { levels: [false, "none", "minimal", "low", "high"], onoff: [false, true], always: [true] };
  const sent: unknown[] = [];
  const server = createServer((req, res) => { if (req.url === "/api/tags" || req.url === "/api/ps") return void res.end("{}");
    let text = "";
    req.on("data", (chunk) => { text += chunk; }).on("end", () => {
      const input = JSON.parse(text) as { model: string; think: unknown };
      if (req.url === "/api/show") return void res.end(JSON.stringify(levels[input.model] ? { thinking: { values: levels[input.model] } } : {}));
      sent.push(input.think);
      res.end(`${JSON.stringify({ message: { thinking: "hmm" } })}\n${JSON.stringify({ message: { content: "answer" }, done: true, done_reason: "stop", eval_count: 2 })}\n`);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, signal = new AbortController().signal;
  try {
    for (const model of ["levels", "onoff", "always", "plain"]) assert.equal((await streamLocalChat({ base, model, messages: [], options: {}, signal })).text, "answer");
    assert.deepEqual(sent, ["minimal", false, true, false]);
    sent.length = 0;
    for (const model of ["levels", "always"]) await streamLocalChat({ base, model, messages: [], options: {}, format: { type: "object" }, signal });
    assert.deepEqual(sent, [false, false], "a JSON answer cannot hold thoughts, and thinking first would use up the room for it");
    assert.deepEqual(await leastThinking(base, "levels", signal), { think: "minimal", thinks: true });
    assert.deepEqual(await leastThinking("http://127.0.0.1:1", "levels", signal), { think: false, thinks: false }, "Ollama not answering is not a reason to fail here");
  } finally { server.close(); }
});

test("local chat: a model that got stuck repeating itself is stopped early; ordinary repetition is not", async () => {
  let sent = 0, gone: () => void = () => {};
  const closed = new Promise<void>((done) => { gone = done; });
  const server = createServer((req, res) => { if (req.url === "/api/tags" || req.url === "/api/ps") return void res.end("{}");
    if (req.url === "/api/show") return void res.end("{}");
    const say = (content: string) => res.write(`${JSON.stringify({ message: { content } })}\n`);
    say("let good = 1;\n");
    const timer = setInterval(() => { sent += 40; say("=======\n".repeat(40)); }, 2);
    res.on("close", () => { clearInterval(timer); gone(); });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const reply = await streamLocalChat({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: "m", messages: [], options: {}, signal: new AbortController().signal });
    assert.equal(reply.looped, true);
    assert.match(reply.text, /^let good = 1;/);
    await closed; // so the model stops working on it, too
    assert.ok(sent < 2_000, `stopped after ${sent} lines`);
  } finally { server.closeAllConnections(); server.close(); }
  const map = Array.from({ length: 14 }, () => `  "${".".repeat(40)}",\n`).join(""), list = Array.from({ length: 200 }, (_, i) => `  { id: ${i}, x: 0, y: 0 },\n`).join("");
  const block = (n: number) => `function part${n}() {\n${Array.from({ length: 20 }, (_, i) => `  const value${i} = ${i} * 2;\n`).join("")}}\n`;
  for (const fine of [map, list, Array.from({ length: 12 }, (_, n) => block(n)).join(""), block(1).repeat(2), "x".repeat(300), ""]) assert.equal(repeats(fine), false);
  for (const stuck of ["a".repeat(2_500), "I am sorry. ".repeat(200), `start\n${"\n".repeat(2_100)}`, `start\n${block(1).repeat(9)}`, `start\n${block(1).repeat(9).slice(0, -77)}`]) assert.equal(repeats(stuck), true);
});

test("local chat: a model that asked to think little goes in circles unseen is stopped; normal thinking is not", async () => {
  for (const [size, values, looped] of [[8_000, ["minimal"], false], [60_000, ["minimal"], true], [60_000, [true], false]] as const) {
    let sent = 0;
    const server = createServer((req, res) => { if (req.url === "/api/tags" || req.url === "/api/ps") return void res.end("{}");
      if (req.url === "/api/show") return void res.end(JSON.stringify({ thinking: { values } }));
      const timer = setInterval(() => {
        if (sent < size) { sent += 1_000; res.write(`${JSON.stringify({ message: { content: "", thinking: `Wait, ${sent}. `.padEnd(1_000, "hm ") } })}\n`); return; }
        clearInterval(timer); res.end(`${JSON.stringify({ message: { content: "done" }, done: true, eval_count: 1 })}\n`);
      }, 1);
      res.on("close", () => clearInterval(timer));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const reply = await streamLocalChat({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: `think-${size}-${values[0]}`, messages: [], options: {}, signal: new AbortController().signal });
      assert.deepEqual([reply.looped, reply.text], looped ? [true, ""] : [false, "done"], `${size} ${values[0]}`);
      if (looped) assert.ok(sent < 30_000, `stopped after ${sent}`);
    } finally { server.closeAllConnections(); server.close(); }
  }
});

test("local chat: a full memory is named in our words, also in the middle of an answer; other reasons are passed on", async () => {
  const panic = "mlx runner failed: panic: [METAL] Insufficient Memory at /Users/runner/transforms.cpp:73";
  for (const [status, error, expected] of [
    [500, panic, /^Ollama returned HTTP 500: The local model ran out of memory\./], [200, panic, /^The local model ran out of memory\./],
    [500, "template: broken", /^Ollama returned HTTP 500: template: broken$/],
  ] as const) {
    const server = createServer((req, res) => { req.resume(); if (req.url === "/api/show") return void res.end("{}"); res.statusCode = status; res.end(`${JSON.stringify({ error })}\n`); });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      await assert.rejects(streamLocalChat({ base, model: "a", messages: [], options: {}, signal: new AbortController().signal }), (thrown: Error) => {
        assert.match(thrown.message, expected);
        assert.doesNotMatch(thrown.message, /METAL|runner\//);
        return true;
      });
    } finally { server.close(); }
  }
});

test("local chat: when Ollama cannot answer, its own reason is passed on", async () => {
  const server = createServer((req, res) => { req.resume(); if (req.url === "/api/show") return void res.end("{}"); res.statusCode = 500; res.end(JSON.stringify({ error: "model requires more system memory (20.1 GiB) than is available (9.4 GiB)" })); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try { await assert.rejects(streamLocalChat({ base, model: "a", messages: [], options: {}, signal: new AbortController().signal }), /HTTP 500: The local model ran out of memory/); } finally { server.close(); }
});

test("local chat: a loaded model keeps its window, and another gets what this computer and the model can hold", async () => {
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => { text += chunk; }).on("end", () => {
      if (req.url === "/api/ps") return void res.end(JSON.stringify({ models: [{ name: "loaded:latest", context_length: 12_345 }, { name: "huge", context_length: 16_384, runner: "mlx" }] }));
      const most: Record<string, number> = { small: 4_096, huge: 1_000_000, loaded: 1_000_000 };
      const { model } = JSON.parse(text) as { model: string };
      res.end(JSON.stringify(most[model] ? { model_info: { "arch.context_length": most[model] } } : {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, signal = new AbortController().signal;
  try {
    assert.equal(await localContextTokens(base, "loaded", signal), 12_345, "another size would load it again");
    assert.equal(await localContextTokens(base, "small", signal), 4_096);
    assert.equal(await localContextTokens(base, "huge", signal), totalmem() < 24 * 2 ** 30 ? 16_384 : 32_768, "this engine reads more than it was opened for");
    assert.equal(await localContextTokens(base, "unknown", signal), null);
    assert.equal(await localContextTokens("http://127.0.0.1:1", "huge", signal), null);
  } finally { server.close(); }
});

test("a model that is not installed is named as the cause, without the runner's own text", () => {
  assert.equal(localModelProblem(JSON.stringify({ error: "model 'gone:1b' not found" })), "This model is not installed in Ollama. Choose another model, or install it first.");
  assert.equal(localModelProblem('model "gone:1b" not found, try pulling it first'), "This model is not installed in Ollama. Choose another model, or install it first.");
  assert.equal(localModelProblem("open /Users/someone/blob: file not found"), undefined);
});
