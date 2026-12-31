import assert from "node:assert/strict";
import { createServer, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./http.server.ts";
import { providerBase } from "./adapters.server.ts";
import type { AdapterResult, ProviderAdapter } from "./contracts.ts";
import type { OrchTask, ProviderId } from "../orch/types.ts";
import type { PageReader } from "./quote-check.server.ts";

/** A real Host with a stand-in for Ollama and for Claude, for tests of what the local model decides. */

export type Body = Record<string, any>;
const LOCAL = "small:7b";
const modelProbes = {
  ollamaProbe: async () => ({ up: true, models: [LOCAL], remote: [] }), ollamaShow: async () => ({ capabilities: ["completion"] }), ollamaPs: async () => null,
  codexLaunch: () => null, codexCatalog: async () => ({ model: "none", models: [], limited: false, usageRead: false }),
};

/** A reply in plain words, for `decide`; `length` says that the model ran into its limit. */
export class Words {
  text: string;
  reason: "stop" | "length";
  constructor(text: string, reason: "stop" | "length" = "stop") { this.text = text; this.reason = reason; }
}

/** `decide` is what the local model answers to a question with a fixed form; a chat message is answered with "Fine.". */
export async function hostWithModels(decide: (asked: string, body: Body) => unknown, more: { /** What Bunny reads instead of the web. */ pages?: () => PageReader; modelRegistry?: (url: string) => Promise<Response>; /** Answers in place of the stand-in for Ollama, or says no. */ ollama?: (path: string, body: string, res: ServerResponse) => boolean; /** The raw lines of Ollama for a chat message. */ streamed?: () => string; claude?: "authentication_required" } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "bunny-host-models-")), root = join(directory, "project");
  mkdirSync(root, { recursive: true });
  const asked: string[] = [];
  const ollama = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      if (more.ollama?.(req.url!, text, res)) return;
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: LOCAL }] }));
      if (req.url !== "/api/chat") return res.end("{}");
      const body = JSON.parse(text) as Body, said = body.messages.at(-1).content as string;
      if (body.stream) return res.end(more.streamed?.() ?? `${JSON.stringify({ message: { content: "Fine." }, done: true })}\n`);
      asked.push(said);
      const reply = decide(said, body);
      res.end(JSON.stringify(reply instanceof Words ? { message: { content: reply.text }, done_reason: reply.reason } : { message: { content: JSON.stringify(reply) } }));
    });
  });
  await new Promise<void>((done) => ollama.listen(0, "127.0.0.1", done));
  const saved = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`;
  const launched: { task: OrchTask; finish: (result: AdapterResult) => void }[] = [];
  const adapters: ProviderAdapter[] = (["claude", "ollama"] as ProviderId[]).map((id) => ({
    id,
    detect: async () => ({ ...providerBase(id), installed: true, authenticated: true, availability: "ready" as const, ...(id === "claude" && more.claude ? { authenticated: false, availability: more.claude } : {}), ...(id === "ollama" ? { current_model: LOCAL, models: [LOCAL], remoteModels: [] } : { current_model: "fixture", capabilities: ["text", "code", "filesystem", "shell"] }) }),
    launch: (task, hooks) => {
      let finish!: (result: AdapterResult) => void;
      const result = new Promise<AdapterResult>((resolve) => (finish = resolve));
      launched.push({ task, finish });
      return { done: Promise.resolve(hooks.beforeDispatch?.()).then(() => result), stop: async () => finish({ ok: false, output: "", stopped: true }) };
    },
  }));
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((done) => probe.close(() => done()));
  const host = await startHost({ dataDirectory: directory, root, port, adapters, modelProbes, pages: more.pages, modelRegistry: more.modelRegistry });
  const post = (path: string, body: unknown, token = host.token) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const command = async (action: string, data: unknown = {}, token = host.token) => { const r = await post("/command", { action, data }, token); return { status: r.status, body: (await r.json()) as Body }; };
  const ok = async (action: string, data: unknown = {}) => { const r = await command(action, data); assert.equal(r.status, 200, `${action}: ${JSON.stringify(r.body)}`); return r.body; };
  const state = async (token = host.token) => (await (await fetch(`http://127.0.0.1:${port}/state`, { headers: { authorization: `Bearer ${token}` } })).json()) as Body;
  /** What the activity stream sends in its first moments. */
  const stream = async (query: string, token = host.token) => {
    const ending = new AbortController(), r = await fetch(`http://127.0.0.1:${port}/events?${query}`, { headers: { authorization: `Bearer ${token}` }, signal: ending.signal });
    assert.equal(r.status, 200);
    const reader = r.body!.getReader(), parts: Uint8Array[] = [];
    setTimeout(() => ending.abort(), 300);
    try { for (let part = await reader.read(); !part.done; part = await reader.read()) parts.push(part.value); } catch { /* ended here */ }
    return Buffer.concat(parts).toString();
  };
  const until = async <T,>(what: string, read: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> => {
    for (let i = 0; i < 200; i++) { const value = await read(); if (value) return value; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error(`Never happened: ${what}`);
  };
  await until("models are known", async () => ((await state()).providers as Body[]).some((row) => row.id === "ollama" && row.models?.includes(LOCAL)));
  await ok("mission.configure", { enabled: true });
  return {
    directory, asked, launched, command, ok, state, stream, until, manager: host.manager, missions: host.missions,
    /** One message typed in the Mac chat, answered by the local model. */
    chat: async (input: string, more: Body = {}) => { const r = await post("/chat/stream", { input, mode: "ask", ...more }); const text = await r.text(); assert.match(text, /"done"/, text); },
    /** The same, and what the app is told about it, row by row. */
    talk: async (input: string, data: Body = {}) => (await (await post("/chat/stream", { input, mode: "ask", ...data })).text()).trim().split("\n").map((line) => JSON.parse(line) as Body),
    pair: async () => ((await (await post("/pair", { code: (await ok("pairing.create")).pairCode ?? (await ok("pairing.create")).data.pairCode, name: "Phone" })).json()) as { token: string }).token,
    close: async () => {
      for (const run of launched) run.finish({ ok: true, output: "done" });
      await host.close(); ollama.closeAllConnections(); ollama.close();
      if (saved === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = saved;
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
