import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { OllamaAdapter } from "./adapters.server.ts";
import type { AdapterHooks } from "./contracts.ts";
import type { OrchTask } from "../orch/types.ts";

test("a Fast task on a local model thinks as little as the model can; the other modes and JSON answers are as before", async () => {
  const asked: { model: string; think?: unknown; format?: unknown }[] = [];
  const server = createServer(async (req, res) => {
    let body = ""; for await (const part of req) body += part;
    const { model } = JSON.parse(body || "{}") as { model: string };
    if (req.url === "/api/tags") return void res.end(JSON.stringify({ models: [{ name: "plain:1b" }, { name: "thinker:1b" }] }));
    if (req.url === "/api/show") return void res.end(JSON.stringify(model === "thinker:1b" ? { thinking: { values: ["minimal", "high"] } } : {}));
    if (req.url !== "/api/generate") return void res.end("{}");
    asked.push(JSON.parse(body));
    res.end(`${JSON.stringify({ model, response: "{}", done: true, done_reason: "stop" })}\n`);
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const before = process.env.OLLAMA_HOST; process.env.OLLAMA_HOST = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const hooks = { event() {}, output() {}, session() {} } as unknown as AdapterHooks;
  let id = 0;
  const launch = (model: string, mode: string, constraints = {}) => new OllamaAdapter().launch({ id: `t${++id}`, prompt: "Hello", model, mode, constraints } as unknown as OrchTask, hooks);
  try {
    for (const [model, mode, constraints] of [["plain:1b", "fast", {}], ["thinker:1b", "fast", {}], ["thinker:1b", "deep", {}], ["plain:1b", "balanced", {}], ["thinker:1b", "fast", { responseFormat: { type: "object" } }]] as const) {
      const result = await launch(model, mode, constraints).done; assert.equal(result.ok, true, result.error ?? "");
    }
    assert.deepEqual(asked.map((one) => one.think), [false, "minimal", undefined, undefined, false]);
    const stopped = launch("plain:1b", "fast"); await stopped.stop(); assert.equal((await stopped.done).stopped, true); assert.equal(asked.length, 5);
  } finally { if (before === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = before; await new Promise((closed) => { server.close(closed); server.closeAllConnections(); }); }
});
