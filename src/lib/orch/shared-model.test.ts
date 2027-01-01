import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { localInference } from "./local-inference.ts";
import { ollamaGenerate, timeLimit, type Generation } from "./model-gateway.server.ts";

type Body = { model: string; prompt?: string; options?: { num_ctx?: number; num_predict?: number } };
/** An Ollama that answers `places` requests at once, first come first served, and says so nowhere. */
async function fakeOllama(places: number, format = "safetensors") {
  const running = new Map<string, ServerResponse>(), waiting: { body: Body; response: ServerResponse }[] = [], opened: Body[] = [];
  let loaded = false, probes = 0;
  const next = () => {
    while (running.size < places && waiting.length) {
      const { body, response } = waiting.shift()!;
      if (body.options?.num_predict === 1) { probes++; response.end(JSON.stringify({ response: "H", done: true })); continue; }
      running.set(body.prompt!, response);
      response.once("close", () => { running.delete(body.prompt!); next(); });
    }
  };
  const server = createServer((request, response) => {
    if (request.url === "/api/ps") return void response.end(JSON.stringify({ models: loaded ? [{ name: "m:latest" }] : [] }));
    if (request.url === "/api/tags") return void response.end(JSON.stringify({ models: [{ name: "m:latest", details: { format } }] }));
    let text = "";
    request.on("data", (part) => { text += part; }).on("end", () => {
      const body = JSON.parse(text) as Body;
      if (!loaded) { loaded = true; opened.push(body); }
      if (!body.prompt) return void response.end(JSON.stringify({ done: true }));
      const one = { body, response };
      response.once("close", () => { const at = waiting.indexOf(one); if (at >= 0) waiting.splice(at, 1); });
      waiting.push(one); next();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const until = async (what: string, ready: () => boolean) => { const end = Date.now() + 8_000; while (!ready()) { assert.ok(Date.now() < end, `${what}: ${[...running.keys()]}`); await new Promise((done) => setTimeout(done, 10)); } };
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, opened, until, probes: () => probes, running: () => [...running.keys()],
    end: (prompt: string) => { running.get(prompt)!.end(JSON.stringify({ response: prompt, done: true })); },
    close: () => { server.closeAllConnections(); return new Promise((done) => server.close(done)); },
  };
}
const ask = (base: string, prompt: string, more: Partial<Generation> = {}) =>
  ollamaGenerate({ base, path: "/api/generate", body: { model: "m", prompt, stream: false }, cls: "background", signal: new AbortController().signal, count: null, ...more }).then((response) => response.text());
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

for (const [places, together] of [[8, 3], [4, 3], [3, 2]] as const) test(`with ${places} places at Ollama, ${together} background answers run at once and a question of the owner still fits`, async () => {
  const ollama = await fakeOllama(places);
  try {
    const all = ["a", "b", "c", "d"].map((prompt) => ask(ollama.base, prompt));
    await ollama.until("side by side", () => ollama.running().length === Math.min(3, places));
    if (places === 3) { await pause(3_500); ollama.end("a"); await ollama.until("a is over", () => !ollama.running().includes("a")); await pause(100); }
    assert.equal(ollama.running().length, together);
    const chat = ask(ollama.base, "chat", { cls: "interactive" });
    await ollama.until("chat", () => ollama.running().includes("chat"));
    ollama.end("chat"); await chat;
    for (const prompt of ["a", "b", "c", "d"]) if (places !== 3 || prompt !== "a") { await ollama.until(prompt, () => ollama.running().includes(prompt)); ollama.end(prompt); }
    assert.equal((await Promise.all(all)).length, 4);
    assert.equal(localInference.stats().running, 0);
    assert.equal(ollama.opened.length, 1);
    assert.deepEqual([ollama.opened[0]!.options, ollama.opened[0]!.prompt], [{ num_ctx: 16_384 }, undefined], "opened for several conversations");
  } finally { await ollama.close(); }
});

test("an Ollama with one place gets one background answer at a time, as before", async () => {
  const ollama = await fakeOllama(1, "gguf");
  try {
    const first = ask(ollama.base, "a"), second = ask(ollama.base, "b");
    await ollama.until("a", () => ollama.running().includes("a"));
    await pause(3_000); // the question for a free place was taken back
    assert.deepEqual([ollama.running(), localInference.stats().running, ollama.probes()], [["a"], 1, 0]);
    ollama.end("a"); await first;
    await ollama.until("b", () => ollama.running().includes("b"));
    ollama.end("b"); await second;
    assert.equal(ollama.opened[0]!.prompt, "a", "other engines are opened by the request itself");
  } finally { await ollama.close(); }
});

test("one request alone asks for no free place", async () => {
  const ollama = await fakeOllama(4);
  try {
    const only = ask(ollama.base, "a");
    await ollama.until("a", () => ollama.running().includes("a"));
    await pause(700);
    assert.equal(ollama.probes(), 0);
    ollama.end("a"); await only;
  } finally { await ollama.close(); }
});

test("the time limit is doubled once for a request that shared the model", async () => {
  const at = Date.now(), ended = (shared: boolean) => new Promise<number>((done) => { timeLimit(100, () => shared, () => done(Date.now() - at)); });
  const [alone, together] = await Promise.all([ended(false), ended(true), pause(400)]);
  assert.ok(alone! < 190 && together! >= 195, `${alone} ${together}`);
  let late = false;
  timeLimit(30, () => true, () => { late = true; })();
  await pause(100);
  assert.equal(late, false);
});
