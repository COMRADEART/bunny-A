import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./http.server.ts";
import { providerBase } from "./adapters.server.ts";
import type { AdapterResult, ProviderAdapter } from "./contracts.ts";
import type { OrchTask, ProviderId } from "../orch/types.ts";

/** Categories at the real Host: work goes to the category's agent, with the notes that belong to it, and waits for approval. */

type Body = Record<string, any>;
const LOCAL = "small:7b";
const modelProbes = {
  ollamaProbe: async () => ({ up: true, models: [LOCAL], remote: [] }), ollamaShow: async () => ({ capabilities: ["completion"] }), ollamaPs: async () => null,
  codexLaunch: () => null, codexCatalog: async () => ({ model: "none", models: [], limited: false, usageRead: false }),
};

async function boot() {
  const directory = mkdtempSync(join(tmpdir(), "bunny-categories-host-")), root = join(directory, "project");
  mkdirSync(root, { recursive: true });
  const asked: string[] = [];
  const ollama = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: LOCAL }] }));
      if (req.url !== "/api/chat") return res.end("{}");
      const said = (JSON.parse(text) as Body).messages.at(-1).content as string;
      asked.push(said);
      res.end(JSON.stringify({ message: { content: JSON.stringify({ field: /lighthouse|glb|polygon/i.test(said) ? "3D" : "none" }) } }));
    });
  });
  await new Promise<void>((done) => ollama.listen(0, "127.0.0.1", done));
  const saved = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`;
  const launched: { task: OrchTask; finish: (result: AdapterResult) => void }[] = [];
  const adapters: ProviderAdapter[] = (["claude", "ollama"] as ProviderId[]).map((id) => ({
    id,
    detect: async () => ({ ...providerBase(id), installed: true, authenticated: true, availability: "ready" as const, ...(id === "ollama" ? { current_model: LOCAL, models: [LOCAL], remoteModels: [] } : { current_model: "fixture", capabilities: ["text", "code", "filesystem", "shell"] }) }),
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
  const host = await startHost({ dataDirectory: directory, root, port, adapters, modelProbes });
  const post = (path: string, body: unknown, token = host.token) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const command = async (action: string, data: unknown = {}, token = host.token) => { const r = await post("/command", { action, data }, token); return { status: r.status, body: (await r.json()) as Body }; };
  const ok = async (action: string, data: unknown = {}) => { const r = await command(action, data); assert.equal(r.status, 200, `${action}: ${JSON.stringify(r.body)}`); return r.body; };
  const state = async (token = host.token) => (await (await fetch(`http://127.0.0.1:${port}/state`, { headers: { authorization: `Bearer ${token}` } })).json()) as Body;
  const until = async <T,>(what: string, read: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> => {
    for (let i = 0; i < 200; i++) { const value = await read(); if (value) return value; await new Promise((done) => setTimeout(done, 25)); }
    throw new Error(`Never happened: ${what}`);
  };
  await until("models are known", async () => ((await state()).providers as Body[]).some((row) => row.id === "ollama" && row.models?.includes(LOCAL)));
  await ok("mission.configure", { enabled: true });
  return {
    asked, launched, command, ok, state, until,
    pair: async () => ((await (await post("/pair", { code: (await ok("pairing.create")).pairCode ?? (await ok("pairing.create")).data.pairCode, name: "Phone" })).json()) as { token: string }).token,
    close: async () => {
      for (const run of launched) run.finish({ ok: true, output: "done" });
      await host.close(); ollama.closeAllConnections(); ollama.close();
      if (saved === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = saved;
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
const entries = (state: Body) => Object.fromEntries((state.sharedMemory.entries as Body[]).map((row) => [row.key, row.category ?? null]));

test("work in a category goes to its agent, with the notes of the category and of the agent, after approval", async () => {
  const h = await boot();
  try {
    await h.ok("lotus.remember", { scope: "shared", text: "Export: always GLB" });
    await h.ok("lotus.remember", { scope: "shared", text: "Coffee: from Halden Roasters" });
    await h.ok("lotus.remember", { scope: "agent:1", key: "Lamp", value: "The lamp turns clockwise" });
    const { data: { category } } = await h.ok("category.save", { text: "3D for Gada: models and scenes" });
    assert.deepEqual([category.name, category.slot], ["3D", 1]);
    await h.until("the notes are sorted", async () => entries(await h.state()).Export === category.id);
    await h.until("the other note was looked at", () => h.asked.some((text) => /Halden/.test(text)));
    assert.equal(entries(await h.state()).Coffee, null);

    const prepared = (await h.ok("composer.prepare", { input: "Build a lighthouse and save it", mode: "build" })).data;
    assert.deepEqual(prepared.category, { id: category.id, name: "3D", slot: 1, agent: "Gada" });
    const { mission } = await h.ok("mission.create", { categoryId: category.id, objective: prepared.enrichedPrompt, mode: "fast", localOnly: false });
    const data = { missionId: mission.id as string };
    const waiting = (await h.state()).missions.missions.find((row: Body) => row.id === data.missionId);
    assert.equal(waiting.state, "waiting_for_approval");
    assert.equal(waiting.steps.length, 1, "as fast as without an agent");
    assert.deepEqual((await h.state()).sharedMemory.work, { [mission.id]: category.id });
    assert.equal(h.launched.length, 0, "nothing runs before approval");
    await h.ok("mission.approve", { id: data.missionId, start: true });
    const run = await h.until("the Mission starts", () => h.launched[0]);
    const agentState = async () => (await h.state()).agents.agents.find((row: Body) => row.missionId === data.missionId).state;
    assert.equal(await agentState(), "RUNNING", "its agent is seen at work");
    assert.match(run.task.prompt, /<memory>[\s\S]*The lamp turns clockwise[\s\S]*always GLB[\s\S]*<\/memory>/);
    await h.ok("mission.stop", { id: data.missionId });
    await h.until("the agent stops with its Mission", async () => (await agentState()) === "STOPPED");
  } finally { await h.close(); }
});

test("without a category that fits, or without any, a Mission is prepared as before", async () => {
  const h = await boot();
  try {
    const calls = h.asked.length;
    assert.equal((await h.ok("composer.prepare", { input: "Build a snake game", mode: "build" })).data.category, null);
    assert.equal(h.asked.length, calls, "no categories, no question to a model");
    const { data: { category } } = await h.ok("category.save", { text: "3D: models" });
    assert.equal((await h.ok("composer.prepare", { input: "Build a snake game", mode: "build" })).data.category, null);
    assert.deepEqual((await h.ok("composer.prepare", { input: "Build a lighthouse", mode: "build" })).data.category, { id: category.id, name: "3D", slot: null, agent: null });
    assert.equal((await h.ok("composer.prepare", { input: "Build a lighthouse", mode: "ask" })).data.category, null, "only work has a category");
  } finally { await h.close(); }
});

test("the owner's own choice for a note stays, and phones neither see nor change categories", async () => {
  const h = await boot();
  try {
    const { data: { memory } } = await h.ok("lotus.remember", { scope: "shared", text: "Export: always GLB" });
    const three = (await h.ok("category.save", { text: "3D: models" })).data.category, shop = (await h.ok("category.save", { text: "Shop: orders" })).data.category;
    await h.until("sorted", async () => entries(await h.state()).Export === three.id);
    await h.ok("category.note", { id: memory.id, category: shop.id });
    await h.ok("lotus.remember", { scope: "shared", text: "Polygons: under 20,000" });
    await h.until("the new note is sorted", async () => entries(await h.state()).Polygons === three.id);
    assert.equal(entries(await h.state()).Export, shop.id);
    const phone = await h.pair();
    assert.doesNotMatch(JSON.stringify(await h.state(phone)), /Polygons|"3D"/);
    for (const [action, data] of [["category.save", { text: "X" }], ["category.forget", { name: "3D" }], ["category.note", { id: memory.id, category: null }]] as const) assert.notEqual((await h.command(action, data, phone)).status, 200, action);
    await h.ok("category.forget", { name: "shop" });
    await h.until("its note is sorted again", async () => entries(await h.state()).Export === three.id);
  } finally { await h.close(); }
});

test("an agent takes work as long as a Mission's", async () => {
  const h = await boot();
  try {
    const long = `Build a lighthouse. ${"Keep the light. ".repeat(480)}`.slice(0, 7_900);
    assert.equal((await h.command("personal_agent.delegate", { slot: 2, objective: long, localOnly: false })).status, 200);
    assert.equal((await h.command("personal_agent.delegate", { slot: 2, objective: "x".repeat(8_001), localOnly: false })).status, 400);
  } finally { await h.close(); }
});

test("an agent's character shows its new work once the old work is over", async () => {
  const h = await boot();
  try {
    const { data: { category } } = await h.ok("category.save", { text: "3D for Gada: models" });
    const work = async (what: string) => (await h.ok("mission.create", { categoryId: category.id, objective: `Build ${what}`, mode: "fast", localOnly: false })).mission.id as string;
    const shown = async () => (await h.state()).personalAgents.slots.find((row: Body) => row.slot === 1).agent?.missionId;
    const first = await work("a lighthouse"), second = await work("a harbour");
    assert.equal(await shown(), first, "it stays with what is not finished");
    await h.ok("mission.stop", { id: first });
    const third = await work("a boat");
    assert.equal(await shown(), third);
    assert.notEqual(second, third);
  } finally { await h.close(); }
});

test("when every agent's place is taken, work is prepared without one", async () => {
  const h = await boot();
  try {
    const { data: { category } } = await h.ok("category.save", { text: "3D for Gada: models" });
    for (let i = 0; i < 11; i++) {
      const { mission } = await h.ok("mission.create", { categoryId: category.id, objective: `Build lighthouse ${i}`, mode: "fast", localOnly: false });
      assert.equal(mission.state, "waiting_for_approval");
    }
    const state = await h.state();
    assert.equal(state.agents.agents.length, 10);
    assert.equal(Object.values(state.sharedMemory.work).filter((id) => id === category.id).length, 11);
  } finally { await h.close(); }
});

test("stopping prepared work frees its agent again", async () => {
  const h = await boot();
  try {
    const { data } = await h.ok("personal_agent.delegate", { slot: 2, objective: "Build a lighthouse", localOnly: false });
    await h.ok("mission.stop", { id: data.missionId });
    const agent = (await h.state()).agents.agents.find((row: Body) => row.missionId === data.missionId);
    assert.ok(["STOPPED", "FAILED"].includes(agent.state), agent.state);
  } finally { await h.close(); }
});
