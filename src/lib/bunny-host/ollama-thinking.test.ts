import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { leastThinking, streamLocalChat } from "./ollama-local.server.ts";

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
    assert.deepEqual(await leastThinking(base, "levels", signal), { think: "minimal", thinks: true });
    assert.deepEqual(await leastThinking("http://127.0.0.1:1", "levels", signal), { think: false, thinks: false }, "Ollama not answering is not a reason to fail here");
  } finally { server.close(); }
});
