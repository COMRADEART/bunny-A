import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./http.server.ts";
import { providerBase } from "./adapters.server.ts";
import type { ProviderAdapter } from "./contracts.ts";
import type { ProviderId } from "../orch/types.ts";

/** One chat for everything, at the real Host: who decides what a request needs, and what goes along into a Mission. */

type Body = Record<string, any>;
const LOCAL = "small:7b", HOSTED = "big:cloud";
const modelProbes = {
  ollamaProbe: async () => ({ up: true, models: [LOCAL, HOSTED], remote: [HOSTED] }), ollamaShow: async () => ({ capabilities: ["completion"] }), ollamaPs: async () => null,
  codexLaunch: () => null, codexCatalog: async () => ({ model: "none", models: [], limited: false, usageRead: false }),
};

async function boot() {
  const directory = mkdtempSync(join(tmpdir(), "bunny-need-host-"));
  const root = join(directory, "project");
  mkdirSync(root, { recursive: true });
  const asked: Body[] = [];
  const requests: string[] = [];
  const ollama = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      requests.push(req.url ?? "");
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: LOCAL }, { name: HOSTED, remote_host: "https://ollama.com" }] }));
      if (req.url !== "/api/chat") return res.end("{}");
      asked.push(JSON.parse(text) as Body);
      res.end(JSON.stringify({ message: { content: '{"needs":"work"}' } }));
    });
  });
  await new Promise<void>((done) => ollama.listen(0, "127.0.0.1", done));
  const saved = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`;
  const adapters: ProviderAdapter[] = (["claude", "ollama"] as ProviderId[]).map((id) => ({
    id,
    detect: async () => ({ ...providerBase(id), installed: true, authenticated: true, availability: "ready" as const, ...(id === "ollama" ? { current_model: LOCAL, models: [LOCAL, HOSTED], remoteModels: [HOSTED] } : {}) }),
    launch: () => ({ done: Promise.resolve({ ok: true, output: "done" }), stop: async () => {} }),
  }));
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((done) => probe.close(() => done()));
  const host = await startHost({ dataDirectory: directory, root, port, adapters, modelProbes });
  const post = (path: string, body: unknown, token = host.token) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const command = async (action: string, data: unknown = {}, token = host.token) => { const r = await post("/command", { action, data }, token); return { status: r.status, body: (await r.json()) as Body }; };
  const ok = async (action: string, data: unknown = {}) => { const r = await command(action, data); assert.equal(r.status, 200, `${action}: ${JSON.stringify(r.body)}`); return (r.body.data ?? r.body) as Body; };
  return {
    asked, requests, command, ok,
    pair: async () => ((await (await post("/pair", { code: (await ok("pairing.create")).pairCode, name: "Phone" })).json()) as { token: string }).token,
    close: async () => {
      await host.close(); ollama.closeAllConnections(); ollama.close();
      if (saved === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = saved;
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
const before = { owner: "which colours for the shop", bunny: "Dark blue and warm white." };

test("a model on this Mac decides, also when a cloud model is chosen for the chat", async () => {
  const h = await boot();
  try {
    for (const model of [undefined, LOCAL, HOSTED, "claude-opus"]) {
      assert.deepEqual(await h.ok("chat.decide", { input: "build a snake game for the browser", ...(model ? { model } : {}) }), { needs: "work", by: "model", leans: false });
      assert.equal(h.asked.at(-1)!.model, LOCAL, String(model));
    }
    const calls = h.asked.length;
    const probes = h.requests.length;
    assert.equal((await h.ok("chat.decide", { input: "why is the sky blue" })).by, "words");
    assert.equal(h.asked.length, calls);
    assert.ok(((await h.command("chat.decide", { input: "why is the sky blue" })).body.timing as { classificationMs: number }).classificationMs >= 0);
    assert.deepEqual(h.requests.slice(probes), [], "plain questions skip all model probes");
    assert.equal((await h.command("chat.decide", { input: "  " })).status, 400);
    const phone = await h.command("chat.decide", { input: "build a game" }, await h.pair());
    assert.notEqual(phone.status, 200);
    assert.match(JSON.stringify(phone.body), /workstation access/i);
    assert.equal(h.asked.length, calls);
  } finally { await h.close(); }
});

test("a follow-up takes the last exchange along; an answer written with a private entry only when all stays here", async () => {
  const h = await boot();
  try {
    const prepare = async (more: object) => (await h.ok("composer.prepare", { input: "build it in those", mode: "build", ...more }));
    const plain = await prepare({ before });
    assert.match(plain.enrichedPrompt, /^<context>\n[\s\S]*which colours for the shop[\s\S]*Dark blue and warm white\.[\s\S]*<\/context>\n\nbuild it in those$/);
    assert.equal(plain.withChat, true);
    const secret = { ...before, private: true };
    const cloud = await prepare({ before: secret });
    assert.doesNotMatch(cloud.enrichedPrompt, /Dark blue/);
    assert.equal(cloud.withChat, false);
    assert.match((await prepare({ before: secret, localOnly: true })).enrichedPrompt, /Dark blue/);
    assert.equal((await prepare({})).enrichedPrompt, "build it in those");
    const alone = { input: "write a menu for the shop", before };
    assert.equal((await prepare(alone)).withChat, false, "a request that stands on its own takes nothing along");
    assert.equal((await prepare({ ...alone, useBefore: true })).withChat, true, "the owner turned the answer itself into work");
  } finally { await h.close(); }
});

test("chat.decide recognizes direct evidence requests and combined patch requests without running work", async () => {
  const h = await boot();
  try {
    for (const [input, needs] of [
      ["What are the latest React releases with citations?", "research"],
      ["What is the latest price of gold according to three independent publications?", "research"],
      ["How do I fix this bug and apply the patch?", "work"],
      ["What is a citation?", "answer"],
    ]) assert.equal((await h.ok("chat.decide", { input, model: HOSTED })).needs, needs, input);
    assert.equal(h.asked.length, 0);
  } finally { await h.close(); }
});
