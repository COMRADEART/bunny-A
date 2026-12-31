import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { localInference } from "./local-inference.ts";
import { localOllamaUrl, ollamaBaseUrl, ollamaGenerate, type Generation } from "./model-gateway.server.ts";

/** An Ollama whose answers end when the test says so. */
async function fakeOllama() {
  const open: { body: { prompt: string }; line: (value: object) => void; end: () => void; gone: Promise<void> }[] = [];
  const waiting: (() => void)[] = [];
  const server = createServer((request, response) => {
    let text = "";
    request.on("data", (part) => { text += part; }).on("end", () => {
      const body = JSON.parse(text) as { prompt: string };
      if (body.prompt === "refuse") { response.writeHead(500).end("{}"); return; }
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.flushHeaders();
      open.push({ body, line: (value) => void response.write(`${JSON.stringify(value)}\n`), end: () => void response.end(), gone: new Promise((done) => response.once("close", done)) });
      waiting.shift()?.();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, open,
    arrived: async (count: number) => { while (open.length < count) await new Promise<void>((done) => waiting.push(done)); },
    close: () => { server.closeAllConnections(); return new Promise((done) => server.close(done)); },
  };
}
const ask = (base: string, prompt: string, more: Partial<Generation> = {}) =>
  ollamaGenerate({ base, path: "/api/generate", body: { prompt }, cls: "background", signal: new AbortController().signal, count: null, ...more });
const idle = () => localInference.stats().running === 0;
const soon = () => new Promise((done) => setTimeout(done, 30));

test("background work goes one at a time, and what the owner waits for does not wait for it", async () => {
  const ollama = await fakeOllama();
  try {
    const first = ask(ollama.base, "goal 1").then((response) => response.text());
    await ollama.arrived(1);
    const second = ask(ollama.base, "goal 2").then((response) => response.text());
    const chat = ask(ollama.base, "chat", { cls: "interactive" }).then((response) => response.text());
    await ollama.arrived(2);
    await soon();
    assert.deepEqual(ollama.open.map((one) => one.body.prompt), ["goal 1", "chat"]);
    ollama.open[0]!.end(); await first; await soon();
    assert.equal(ollama.open.length, 2, "the next goal also lets the chat finish");
    ollama.open[1]!.end(); await chat;
    await ollama.arrived(3);
    ollama.open[2]!.end(); await second;
    assert.ok(idle());
  } finally { await ollama.close(); }
});

test("the time limit starts when it is this request's turn", async () => {
  const ollama = await fakeOllama();
  try {
    const first = ask(ollama.base, "long").then((response) => response.text());
    await ollama.arrived(1);
    let started = false;
    const second = ask(ollama.base, "short limit", { timeoutMs: 150, started: () => { started = true; } }).then((response) => response.text());
    second.catch(() => undefined);
    await new Promise((done) => setTimeout(done, 300));
    assert.equal(started, false);
    ollama.open[0]!.end(); await first;
    await ollama.arrived(2);
    assert.equal(started, true);
    await assert.rejects(second, { name: "TimeoutError" });
    assert.ok(idle());
  } finally { await ollama.close(); }
});

test("the place is given back after a refusal, a stop, an answer that is left, and no Ollama at all", async () => {
  const ollama = await fakeOllama();
  try {
    assert.equal((await ask(ollama.base, "refuse")).status, 500);
    assert.ok(idle(), "refused");

    const stop = new AbortController();
    await ask(ollama.base, "stopped", { signal: stop.signal }); // nobody reads this answer
    stop.abort();
    assert.ok(idle(), "stopped");

    const left = await ask(ollama.base, "left");
    ollama.open.at(-1)!.line({ response: "a" });
    for await (const part of left.body as unknown as AsyncIterable<Uint8Array>) { assert.ok(part.length); break; }
    assert.ok(idle(), "left");
    await ollama.open.at(-1)!.gone; // and the model stops writing

    const queued = new AbortController();
    const running = await ask(ollama.base, "running");
    const waits = ask(ollama.base, "never sent", { signal: queued.signal });
    queued.abort();
    await assert.rejects(waits, /Stopped before/);
    await running.body!.cancel();
    assert.equal(ollama.open.some((one) => one.body.prompt === "never sent"), false);
  } finally { await ollama.close(); }
  await assert.rejects(ask(ollama.base, "nobody there"));
  assert.ok(idle(), "no Ollama");
});

test("the tokens are counted once, from Ollama's own last line, and never guessed", async () => {
  const ollama = await fakeOllama();
  const counted: unknown[] = [];
  const count = (read?: number, written?: number) => void counted.push([read, written]);
  try {
    const whole = ask(ollama.base, "whole", { count }).then((response) => response.text());
    await ollama.arrived(1);
    ollama.open[0]!.line({ response: 'it says "done": true, "eval_count": 999, ', done: false });
    ollama.open[0]!.line({ response: "x".repeat(200_000), done: true, prompt_eval_count: 12, eval_count: 34 });
    ollama.open[0]!.end();
    assert.match(await whole, /x{200000}/, "the answer itself is passed on whole");
    assert.deepEqual(counted, [[12, 34]]);

    const cut = ask(ollama.base, "cut", { count }).then((response) => response.text());
    await ollama.arrived(2);
    ollama.open[1]!.line({ response: "half", done: false }); ollama.open[1]!.end();
    await cut;
    assert.equal(counted.length, 1, "an answer that broke off reports nothing");
  } finally { await ollama.close(); }
});

test("local work stays on this computer when OLLAMA_HOST names another one", () => {
  const before = process.env.OLLAMA_HOST;
  try {
    process.env.OLLAMA_HOST = "10.0.0.9:11434";
    assert.equal(ollamaBaseUrl(), "http://10.0.0.9:11434");
    assert.equal(localOllamaUrl(), "http://127.0.0.1:11434");
    for (const [given, meant] of [["127.0.0.1", "http://127.0.0.1:11434"], ["0.0.0.0", "http://127.0.0.1:11434"], ["localhost", "http://localhost:11434"], ["[::1]", "http://[::1]:11434"], ["https://models.example", "https://models.example"]]) assert.equal(ollamaBaseUrl(given), meant);
    process.env.OLLAMA_HOST = "0.0.0.0:12000";
    assert.equal(localOllamaUrl(), "http://127.0.0.1:12000");
  } finally { if (before === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = before; }
});
