import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { leastThinking, repeats, streamLocalChat } from "./ollama-local.server.ts";

test("local chat: a model is asked for the least thinking it really supports, and its thoughts stay out of the answer", async () => {
  const levels: Record<string, unknown> = { levels: [false, "none", "minimal", "low", "high"], onoff: [false, true], always: [true] };
  const sent: unknown[] = [];
  const server = createServer((req, res) => {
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
  const server = createServer((req, res) => {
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
  for (const fine of [map, list, "x".repeat(300), ""]) assert.equal(repeats(fine), false);
  for (const stuck of ["a".repeat(2_500), "I am sorry. ".repeat(200), `start\n${"\n".repeat(2_100)}`]) assert.equal(repeats(stuck), true);
});
