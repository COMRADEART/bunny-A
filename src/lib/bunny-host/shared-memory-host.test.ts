import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./http.server.ts";
import { providerBase } from "./adapters.server.ts";
import type { AdapterResult, ProviderAdapter } from "./contracts.ts";
import type { OrchTask, ProviderId } from "../orch/types.ts";

/** The shared memory at the real Host: what the chat, a task and a Mission hand to a model, and what never leaves this Mac. */

type Body = Record<string, any>;
const LOCAL = "small:7b", HOSTED = "big:cloud";

// Model facts are fixtures: the Host never reads this computer's own Ollama or Codex.
const modelProbes = {
  ollamaProbe: async () => ({ up: true, models: [LOCAL, HOSTED], remote: [HOSTED] }), ollamaShow: async () => ({ capabilities: ["completion"] }), ollamaPs: async () => null,
  codexLaunch: () => null, codexCatalog: async () => ({ model: "none", models: [], limited: false, usageRead: false }),
};

/** Meaning as plain directions: 3D work, money, everything else. */
const direction = (text: string) => {
  const t = text.toLowerCase();
  return [/glb|3d|model|mesh/.test(t) ? 1 : 0, /stripe|buyer|pay/.test(t) ? 1 : 0, 0.2];
};

/** `found: false`: Ollama started after Bunny looked for models. */
async function boot({ found = true } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "bunny-shared-host-"));
  const root = join(directory, "project");
  mkdirSync(root, { recursive: true });
  const asked: Body[] = [], formed: Body[] = [];
  const tags: Body[] = [{ name: LOCAL }, { name: HOSTED, remote_host: "https://ollama.com" }];
  const ollama = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: tags }));
      if (req.url === "/api/embed") return res.end(JSON.stringify({ embeddings: (JSON.parse(text) as { input: string[] }).input.map(direction) }));
      if (req.url !== "/api/chat") return res.end("{}");
      const body = JSON.parse(text) as Body;
      (body.format ? formed : asked).push(body); // what Bunny asks for itself, in a fixed form, is not a chat message
      res.end(`${JSON.stringify({ model: body.model, message: { content: "fine" }, done: true })}\n`);
    });
  });
  await new Promise<void>((done) => ollama.listen(0, "127.0.0.1", done));
  const saved = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`;
  const launched: { id: ProviderId; task: OrchTask; finish: (result: AdapterResult) => void }[] = [];
  const adapters: ProviderAdapter[] = (["claude", "ollama"] as ProviderId[]).map((id) => ({
    id,
    detect: async () => !found && id === "ollama" ? { ...providerBase(id), installed: true, availability: "offline", models: [], remoteModels: [] } : ({ ...providerBase(id), installed: true, authenticated: true, availability: "ready", ...(id === "ollama" ? { current_model: LOCAL, models: [LOCAL, HOSTED], remoteModels: [HOSTED] } : { current_model: "fixture", capabilities: ["text", "code", "filesystem", "shell"] }) }),
    launch: (task, hooks) => {
      let finish!: (result: AdapterResult) => void;
      const result = new Promise<AdapterResult>((resolve) => (finish = resolve));
      launched.push({ id, task, finish });
      return { done: Promise.resolve(hooks.beforeDispatch?.()).then(() => result), stop: async () => finish({ ok: false, output: "", stopped: true }) };
    },
  }));
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((done) => probe.close(() => done()));
  const host = await startHost({ dataDirectory: directory, root, port, adapters, modelProbes, sample: async () => ({ at: Date.now(), cpu: { utilization: null, clockMhz: null, temperatureC: null }, memory: { usedBytes: 0, availableBytes: 1, totalBytes: 1 }, gpus: [], notes: [] }) });
  const base = `http://127.0.0.1:${port}`;
  const post = (path: string, body: unknown, token = host.token) => fetch(`${base}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const command = async (action: string, data: unknown = {}, token = host.token) => { const r = await post("/command", { action, data }, token); return { status: r.status, body: (await r.json()) as Body }; };
  const ok = async (action: string, data: unknown = {}, token = host.token) => { const r = await command(action, data, token); assert.equal(r.status, 200, `${action}: ${JSON.stringify(r.body)}`); return r.body; };
  const state = async (token = host.token) => (await (await fetch(`${base}/state`, { headers: { authorization: `Bearer ${token}` } })).json()) as Body;
  while (found && !((await state()).providers as Body[]).some((row) => row.id === "ollama" && row.models?.includes(LOCAL))) await new Promise((done) => setTimeout(done, 25));
  return {
    directory, asked, formed, tags, launched, command, ok, state,
    chat: async (input: string, more: object = {}) => (await (await post("/chat/stream", { input, ...more })).text()).trim().split("\n").map((line) => JSON.parse(line) as Body),
    pair: async () => ((await (await post("/pair", { code: (await ok("pairing.create")).pairCode, name: "Phone" })).json()) as { token: string }).token,
    until: async <T,>(what: string, read: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> => {
      for (let i = 0; i < 200; i++) { const value = await read(); if (value) return value; await new Promise((done) => setTimeout(done, 25)); }
      throw new Error(`Never happened: ${what}`);
    },
    close: async () => {
      for (const run of launched) run.finish({ ok: true, output: "done" });
      await host.close(); ollama.closeAllConnections(); ollama.close();
      if (saved === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = saved;
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
const remember = (h: Awaited<ReturnType<typeof boot>>) => Promise.all([
  h.ok("lotus.remember", { scope: "shared", key: "Export", value: "Always GLB" }),
  h.ok("lotus.remember", { scope: "shared", key: "Private mesh", value: "The dragon model is a birthday surprise", localOnly: true }),
]);
const last = (body: Body) => (body.messages as { role: string; content: string }[]).at(-1)!.content;

test("the chat is given the entries that fit and says which; private ones only to a model on this Mac", async () => {
  const h = await boot();
  try {
    await remember(h);
    const lines = await h.chat("which file type for a finished mesh", { model: LOCAL });
    assert.match(last(h.asked[0]!), /^<memory>[\s\S]*Always GLB[\s\S]*<\/memory>\n\nwhich file type for a finished mesh$/);
    assert.match(last(h.asked[0]!), /birthday/);
    assert.deepEqual((lines.find((line) => line.type === "meta")!.memory as Body[]).map((m) => m.key).sort(), ["Export", "Private mesh"]);
    await h.chat("which file type for a finished mesh", { model: HOSTED });
    assert.match(last(h.asked[1]!), /Always GLB/);
    assert.doesNotMatch(JSON.stringify(h.asked[1]), /birthday/);
    const other = await h.chat("tell me something about the weather in May", { model: LOCAL });
    assert.doesNotMatch(JSON.stringify(h.asked[2]), /<memory>/, "a question nothing fits stays as it was");
    assert.deepEqual(other.find((line) => line.type === "meta")!.memory, []);
  } finally { await h.close(); }
});

const said = [{ role: "assistant", content: "A telescope.", private: true }];

test("a hosted model that was added after Bunny last looked gets no private entry and no private answer", async () => {
  const h = await boot();
  try {
    await remember(h);
    h.tags.push({ name: "my-writer:latest", remote_host: "https://ollama.com" });
    for (const model of ["my-writer:latest", "my-writer", "not-there:7b"]) {
      await h.chat("which file type for a finished mesh", { model, history: said });
      await h.ok("chat.respond", { input: "which file type for a finished mesh", model, history: said });
      assert.equal(h.asked.length, 2);
      for (const body of h.asked.splice(0)) {
        assert.match(last(body), /Always GLB/);
        assert.doesNotMatch(JSON.stringify(body), /birthday|telescope/, `private text for ${model}`);
      }
    }
  } finally { await h.close(); }
});

test("when Ollama starts after Bunny, a model on this Mac gets the private entries and a hosted one does not", async () => {
  const h = await boot({ found: false });
  try {
    await remember(h);
    h.tags.push({ name: "my-writer:latest", remote_host: "https://ollama.com" });
    await h.chat("which file type for a finished mesh", { model: LOCAL, history: said });
    assert.match(JSON.stringify(h.asked[0]), /birthday/);
    assert.match(JSON.stringify(h.asked[0]), /telescope/);
    await h.chat("which file type for a finished mesh", { model: "my-writer", history: said });
    assert.doesNotMatch(JSON.stringify(h.asked[1]), /birthday|telescope/);
  } finally { await h.close(); }
});

test("a task cannot start with a model Bunny has not looked at", async () => {
  const h = await boot();
  try {
    h.tags.push({ name: "my-writer:latest", remote_host: "https://ollama.com" });
    const r = await h.command("submit", { prompt: "Make a finished mesh of a lighthouse", mode: "fast", override: "ollama", modelOverride: "my-writer:latest" });
    assert.notEqual(r.status, 200, JSON.stringify(r.body).slice(0, 300));
    assert.equal(h.launched.length, 0);
  } finally { await h.close(); }
});

test("a task is given the memory when it starts; its saved text stays the owner's own words", async () => {
  const h = await boot();
  try {
    await remember(h);
    const prompt = "Make a finished mesh of a lighthouse";
    for (const override of ["claude", "ollama"] as const) {
      const { task } = await h.ok("submit", { prompt, mode: "fast", override, ...(override === "ollama" ? { modelOverride: LOCAL } : {}) }) as { task: OrchTask };
      await h.ok("approve", { id: task.id });
      const run = await h.until(`${override} starts`, () => h.launched.find((entry) => entry.id === override));
      assert.match(run.task.prompt, /Always GLB/);
      assert.ok(run.task.prompt.endsWith(prompt));
      assert.equal(/birthday/.test(run.task.prompt), override === "ollama", `private entry for ${override}`);
      const kept = ((await h.state()).tasks as OrchTask[]).find((row) => row.id === task.id)!;
      assert.equal(kept.prompt, prompt);
      run.finish({ ok: true, output: "done" });
    }
  } finally { await h.close(); }
});

test("a Mission's step is given what fits the Mission's goal", async () => {
  const h = await boot();
  try {
    await remember(h);
    await h.ok("mission.configure", { enabled: true });
    await h.ok("lotus.remember", { scope: "shared", key: "Checkout", value: "Stripe in test mode" });
    const { mission } = await h.ok("mission.create", { objective: "Review how our finished mesh files are saved and report what you find", mode: "fast" }) as { mission: { id: string } };
    await h.ok("mission.approve", { id: mission.id, start: true });
    const run = await h.until("a step starts", () => h.launched[0]);
    assert.match(run.task.prompt, /Always GLB/);
    assert.doesNotMatch(run.task.prompt, /birthday/);
    assert.match(run.task.prompt, /Stripe in test mode/, "work also gets rules that fit less well");
  } finally { await h.close(); }
});

test("a Mission gives a private entry to a local step only when all of it stays here, because steps read each other's results", async () => {
  // A fast Mission may call cloud models twice; its third step then runs on this computer.
  for (const localOnly of [false, true]) {
    const h = await boot();
    try {
      await remember(h);
      await h.ok("mission.configure", { enabled: true });
      const steps = [0, 1, 2].slice(localOnly ? 2 : 0).map((n) => ({ role: "Research", objective: `Name file type ${n}`, executor: { kind: "model" }, dependsOn: n && !localOnly ? [n - 1] : [] }));
      const { mission } = await h.ok("mission.create", { objective: "Research which file type suits a finished mesh and explain it", mode: "fast", localOnly, steps }) as { mission: { id: string } };
      await h.ok("mission.approve", { id: mission.id, start: true });
      for (let n = 0; n < steps.length - 1; n++) (await h.until(`step ${n} starts`, () => h.launched[n])).finish({ ok: true, output: "GLB" });
      const run = await h.until("the local step starts", () => h.launched[steps.length - 1]);
      assert.equal(run.id, "ollama");
      assert.match(run.task.prompt, /Always GLB/);
      assert.equal(/birthday/.test(run.task.prompt), localOnly);
    } finally { await h.close(); }
  }
});

test("a phone neither sees, uses nor changes the shared memory", async () => {
  const h = await boot();
  try {
    await remember(h);
    assert.equal((await h.state()).sharedMemory.total, 2);
    const phone = await h.pair();
    assert.equal(JSON.stringify(await h.state(phone)).includes("Always GLB"), false);
    assert.equal((await h.state(phone)).sharedMemory, undefined);
    assert.notEqual((await h.command("lotus.remember", { scope: "shared", key: "a", value: "b" }, phone)).status, 200);
    await h.command("chat.respond", { input: "which file type for a finished mesh" }, phone);
    const body = await h.ok("submit", { prompt: "Make a finished mesh of a lighthouse", mode: "fast", override: "ollama", modelOverride: LOCAL }, phone);
    await h.ok("approve", { id: body.task.id });
    await h.until("the phone was answered", () => h.asked.length && h.launched.length);
    assert.doesNotMatch(JSON.stringify([h.asked, h.launched]), /Always GLB|birthday/);
    const { body: made } = await h.command("mission.create", { objective: "Review how our finished mesh files are saved", mode: "fast" }, phone);
    assert.equal(made.code, "WORKSTATION_REQUIRED", "nor can it start a Mission that would read it");
  } finally { await h.close(); }
});

test("the owner adds entries in plain words, marks one private, searches by meaning and asks an agent", async () => {
  const h = await boot();
  try {
    const { data } = await h.ok("lotus.remember", { scope: "shared", text: "Export: Always GLB" });
    assert.deepEqual([data.memory.key, data.memory.value], ["Export", "Always GLB"]);
    const long = (await h.ok("lotus.remember", { scope: "shared", text: "Buyers in the shop always pay by card and never by invoice" })).data.memory;
    assert.equal(long.value, "Buyers in the shop always pay by card and never by invoice");
    assert.ok(long.key.length > 0 && long.key.length < 60);
    assert.equal((await h.ok("lotus.private", { id: long.id, localOnly: true })).data.memory.localOnly, true);
    const found = (await h.ok("lotus.recall", { scope: "shared", query: "a finished mesh for the game" })).data;
    assert.deepEqual(found.memories.map((m: Body) => m.key), ["Export"]);
    assert.match(found.lines[0], /Always GLB/);
    const reply = (await h.ok("personal_agent.converse", { slot: 3, text: "which type for a finished mesh" })).data.reply;
    assert.match(reply.text, /Always GLB/, "every agent reads the shared memory");
    const refused = await h.command("lotus.remember", { scope: "agent:1", key: "a", value: "b", localOnly: true });
    assert.notEqual(refused.status, 200, "only the shared memory can keep that promise");
  } finally { await h.close(); }
});

test("an answer written with a private entry stays out of the history a hosted model is given", async () => {
  const h = await boot();
  try {
    const history = [{ role: "user", content: "what does Mira get" }, { role: "assistant", content: "A telescope.", private: true }, { role: "assistant", content: "Anything else?" }];
    await h.chat("tell me a joke", { model: HOSTED, history });
    assert.doesNotMatch(JSON.stringify(h.asked.at(-1)), /telescope/);
    assert.match(JSON.stringify(h.asked.at(-1)), /Anything else/);
    await h.chat("tell me a joke", { model: LOCAL, history });
    assert.match(JSON.stringify(h.asked.at(-1)), /telescope/);
    await h.ok("chat.respond", { input: "tell me a joke", model: HOSTED, history });
    assert.doesNotMatch(JSON.stringify(h.asked.at(-1)), /telescope/);
  } finally { await h.close(); }
});

test("a Goal reads the shared memory: private entries only for a model that is surely on this Mac, and nothing of it is saved", async () => {
  const h = await boot();
  try {
    await remember(h);
    h.tags.push({ name: "my-writer:latest", remote_host: "https://ollama.com" });
    for (const [model, reads, isPrivate] of [["auto", true, true], [LOCAL, true, true], ["not-there:7b", true, false], ["my-writer", false, false], [HOSTED, false, false]] as const) {
      h.formed.length = 0;
      const { data: { run } } = await h.ok("goalrun.start", { goal: "Make a finished mesh of a lighthouse", model });
      if (reads) await h.until(`${model} plans`, () => h.formed.length);
      else await h.until(`${model} is refused`, async () => ((await h.state()).goals.runs as Body[]).find((row) => row.id === run.id && /Model problem/.test(row.activity)));
      await h.ok("goalrun.stop", { id: run.id });
      const prompts = h.formed.map(last);
      assert.equal(prompts.length > 0, reads, model);
      for (const prompt of prompts) {
        assert.match(prompt, /GOAL:\nMake a finished mesh of a lighthouse\n\n<memory>\n[\s\S]*Always GLB[\s\S]*\n<\/memory>\n\n/);
        assert.equal(/birthday/.test(prompt), isPrivate, `private entry for ${model}`);
      }
    }
    const { goals, events } = await h.state();
    assert.doesNotMatch(readFileSync(join(h.directory, "goals.json"), "utf8") + JSON.stringify([goals, events]), /Always GLB|birthday/);
  } finally { await h.close(); }
});
