import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./http.server.ts";

const listen = async (server: ReturnType<typeof createServer>) => { await new Promise<void>((done) => server.listen(0, "127.0.0.1", done)); return (server.address() as { port: number }).port; };

test("a chat answer is counted on the Host and shown in its state", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "bunny-token-host-"))), old = process.env.OLLAMA_HOST;
  const ollama = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "fake:1b", model: "fake:1b", size: 1, details: { family: "fake" }, capabilities: ["completion"] }] }));
      if (req.url === "/api/ps") return res.end('{"models":[]}');
      if (req.url === "/api/show") return res.end(JSON.stringify({ capabilities: ["completion"], model_info: { "fake.context_length": 32768 } }));
      res.end(`${JSON.stringify({ model: "fake:1b", message: { content: "Hello." } })}\n${JSON.stringify({ model: "fake:1b", message: { content: "" }, done: true, prompt_eval_count: 321, eval_count: 12 })}\n`);
    });
  });
  process.env.OLLAMA_HOST = `http://127.0.0.1:${await listen(ollama)}`;
  const probe = createServer(), port = await listen(probe); await new Promise((done) => probe.close(done));
  const host = await startHost({ dataDirectory: join(directory, "data"), root: directory, port, adapters: [] });
  const headers = { authorization: `Bearer ${host.token}`, "content-type": "application/json" };
  const state = async () => (await (await fetch(`http://127.0.0.1:${port}/state`, { headers })).json()) as { tokenUse: { today: { read: number; written: number; by: Record<string, unknown> } } };
  try {
    assert.equal((await state()).tokenUse.today.written, 0);
    const answer = await fetch(`http://127.0.0.1:${port}/chat/stream`, { method: "POST", headers, body: JSON.stringify({ prompt: "hi", mode: "ask", localOnly: true }) });
    const text = await answer.text();
    assert.match(text, /Hello\./, text);
    const { today } = (await state()).tokenUse;
    assert.deepEqual([today.read, today.written, today.by], [321, 12, { chat: { read: 321, written: 12, answers: 1 } }]);
  } finally {
    await host.close(); ollama.closeAllConnections(); ollama.close();
    if (old === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = old;
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
