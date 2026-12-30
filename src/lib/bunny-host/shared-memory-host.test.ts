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
async function boot({ found = true, replies = [] as string[], refusal = null as string | null, refuseAfter = Infinity, hangUp = false as boolean | "midway" } = {}) {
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
      if (!body.format && asked.length > refuseAfter) { if (hangUp === "midway") { res.writeHead(200, { "content-length": "5000" }); res.write("{\"message\":"); return void setTimeout(() => req.socket.destroy(), 20); } if (hangUp) return req.socket.destroy(); res.statusCode = 500; return res.end(JSON.stringify({ error: "out of memory" })); }
      if (refusal && !body.format) { res.statusCode = 500; return res.end(JSON.stringify({ error: refusal })); }
      res.end(`${JSON.stringify({ model: body.model, message: { content: body.format ? "fine" : replies.shift() ?? "fine" }, load_duration: 25000000, done: true })}\n`);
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
    const reply = await h.chat("tell me a joke", { model: LOCAL, history });
    assert.equal(reply.find(l => l.type === "meta")!.privateContext, true, "local replies inherit private context");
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

test("chat exclusions, edits and privacy changes also apply to answers that depended on a note", async () => {
  const h = await boot();
  try {
    const [saved] = await remember(h);
    const id = saved.data.memory.id;
    const input = "which file type for a finished mesh";
    const first = await h.chat(input, { model: LOCAL, excludedMemoryIds: [id] });
    assert.doesNotMatch(last(h.asked.at(-1)!), /Always GLB/);
    const notes = first.find(l => l.type === "meta")!.memory as Body[];
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.scope, "shared");
    assert.equal(notes[0]!.revision, 1);
    assert.ok(notes[0]!.provenance);
    assert.ok(!("value" in notes[0]!));
    const timing = first.find(l => l.type === "done")!.timing as Record<string, number>;
    assert.ok(timing.firstTokenMs! >= timing.providerWaitMs! && timing.retrievalMs! >= 0);
    assert.equal(timing.loadMs, 25);
    const history = [{ role: "assistant", content: "Earlier conclusion", notes: [{ id, revision: 1 }] }];
    await h.chat("continue", { model: LOCAL, history, excludedMemoryIds: [id] });
    assert.doesNotMatch(JSON.stringify(h.asked.at(-1)), /Earlier conclusion/);
    const next = await h.chat("continue", { model: LOCAL, history });
    assert.match(JSON.stringify(h.asked.at(-1)), /Earlier conclusion/);
    assert.equal((next.find(l => l.type === "meta")!.historyMemory as Body[])[0]!.id, id);
    await h.ok("lotus.private", { id, localOnly: true });
    await h.chat("continue", { model: HOSTED, history });
    assert.doesNotMatch(JSON.stringify(h.asked.at(-1)), /Earlier conclusion/);
    await h.ok("lotus.correct", { id, value: "Always OBJ" });
    await h.chat("continue", { model: LOCAL, history });
    assert.doesNotMatch(JSON.stringify(h.asked.at(-1)), /Earlier conclusion/);
    await h.ok("lotus.forget", { id });
    await h.chat(input, { model: LOCAL, history });
    assert.doesNotMatch(JSON.stringify(h.asked.at(-1)), /Earlier conclusion|Always OBJ|Always GLB/);
  } finally { await h.close(); }
});

test("a fallback submitted from an excluded chat is memory-free at dispatch", async () => {
  const h = await boot();
  try {
    await remember(h);
    const { task } = await h.ok("submit", {
      prompt: "Make a finished mesh of a lighthouse", mode: "fast", override: "claude", withoutMemory: true,
    });
    await h.ok("approve", { id: task.id });
    const run = await h.until("fallback starts", () => h.launched[0]);
    assert.doesNotMatch(run.task.prompt, /Always GLB|birthday|<memory>/);
    run.finish({ ok: true, output: "done" });
  } finally { await h.close(); }
});

test("bounded revisions check length before emitting text on either chat path", async () => {
  const long = "A long draft which does not meet the requested length.";
  const h = await boot({ replies: [long, "3 crates ready.", "4 crates ready.", "3 crates ready."] });
  try {
    const input = "Shorten to at most 4 words. Keep the quantity. We have 3 crates ready for pickup.";
    const lines = await h.chat(input, { model: LOCAL });
    assert.deepEqual(lines.filter(row => row.type === "delta").map(row => row.delta), ["3 crates ready."]);
    assert.equal(lines.at(-1)!.type, "done");
    const response = await h.ok("chat.respond", { input, model: LOCAL });
    assert.equal(response.data.content, "3 crates ready.");
    assert.equal(h.asked.length, 4);
  } finally { await h.close(); }
});

test("an impossible revision is reported without a false done or partial draft", async () => {
  const h = await boot({replies:Array(4).fill("a much too long reply")});
  try {
    const lines = await h.chat("Make it half as long.", {model:LOCAL, history:[{role:"assistant",content:"The car is blue."}]});
    assert.ok(lines.some(row => row.type === "error"));
    assert.ok(!lines.some(row => row.type === "done" || row.type === "delta"));
  } finally {await h.close();}
});

test("revision limits count only the supplied passage or retained assistant turn", async () => {
  const {revisionLimit} = await import("./revision-limit.ts");
  const history = [{role:"assistant",content:"Six books are ready and three remain on hold."}];
  assert.equal(revisionLimit("Make it half as long. Keep the risks.", history)?.max,5);
  assert.equal(revisionLimit("Make it half as long.", []) , undefined);
  assert.equal(revisionLimit("Shorten by half: a b c d e f", history)?.max,3);
  assert.equal(revisionLimit("Cut this in half:\nOne two three four five", [])?.max,3);
  assert.equal(revisionLimit("Make an icon with at most 3 words.", history), undefined);
  assert.equal(revisionLimit("Why shorten a text to half its length?", history), undefined);
  assert.equal(revisionLimit("Shorten to at most 8 words. Keep numbers. Cost: $49.99 before taxes.", [])?.problem("Cost: $50.")?.includes("numbers"), true);
  assert.equal(revisionLimit("Shorten this to half its word count: In 2025 we produced 50 boxes.", [])?.problem("Produced 50 boxes."), undefined);
});

test("the assistant may not reuse a filtered private draft as a remote rewrite source", async () => {
  const h = await boot();
  try {
    await h.chat("Make it half as long.", {model:HOSTED, history:[{role:"assistant",content:"private example text", private:true}]});
    assert.doesNotMatch(JSON.stringify(h.asked[0]!.messages), /private example|at most/);
  } finally { await h.close(); }
});

test("an overlong hosted revision does not trigger extra provider requests", async () => {
  const h = await boot({replies: ["More than two words"]});
  try {
    const lines = await h.chat("Shorten this to at most 2 words: A small cat sleeps.", {model:HOSTED});
    assert.ok(lines.some(row => row.type === "error"));
    assert.equal(h.asked.length,1);
  } finally { await h.close(); }
});

test("summary ranges reject a short response, count both endpoints, and preserve ordinary chat", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const input = "Summarize this in 4 to 5 words: The riders left at noon.";
  const range = revisionLimit(input, []);
  assert.ok(range);
  assert.ok(range.problem("They left."));
  assert.equal(range.problem("Riders left at noon."), undefined);
  assert.equal(range.problem("The riders left at noon."), undefined);
  assert.ok(range.problem("The two riders left at noon."));
  assert.equal(revisionLimit("Summarize this in 15-10 words.", []), undefined);
  assert.equal(revisionLimit("Compare 25 to 30 words.", []), undefined);
  const h = await boot({replies: ["They left.", "Riders left at noon."]});
  try {
    const lines = await h.chat(input, {model:LOCAL});
    assert.deepEqual(lines.filter(row => row.type === "delta").map(row => row.delta), ["Riders left at noon."]);
  } finally { await h.close(); }
});

test("ranged summaries preserve the source quantity and revise the actual failed draft", async () => {
  const h = await boot({ replies:["All thirteen gates are closed.", "All 13 gates are closed."] });
  try {
    const input = "Summarize in 4–6 words. Keep the decision. They decided to close all 13 gates.";
    const lines = await h.chat(input, {model:LOCAL});
    assert.deepEqual(lines.filter(row=>row.type==="delta").map(row=>row.delta),["All 13 gates are closed."]);
    assert.ok(h.asked[1]!.messages.some((m:Body) => m.role==="assistant" && m.content==="All thirteen gates are closed."));
  } finally {await h.close();}
});

test("bounded prose plans a sentence budget and adjusts retries by the measured deficit", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const limit = revisionLimit("Summarize in 50 to 70 words: Sample", []);
  assert.match(limit!.instruction, /5 full sentences of 12 words/);
  assert.match(limit!.problem(Array(44).fill("short").join(" "))!, /16 words/);
  assert.match(limit!.problem(Array(72).fill("long").join(" "))!, /12 words/);
  assert.doesNotMatch(revisionLimit("Summarize in 30 to 40 words. Use bullets. Sample", [])!.instruction, /full sentences/);
});

test("strict summaries reject invented purposes while allowing details in the source", async () => {
  const {revisionLimit} = await import("./revision-limit.ts");
  const prefix = "Summarize in 5 to 16 words. Do not add details. ";
  const note = "We agreed on 24 bronze cabinets. Inspection is open.";
  const added = "We chose 24 bronze cabinets for the installation plan. Inspection is open.";
  const valid = "We agreed on 24 bronze cabinets. Inspection remains open.";
  const rule = revisionLimit(prefix + note, [])!;
  assert.match(rule.problem(added)!, /installation/i);
  assert.ok(rule.problem("We chose 24 bronze cabinets for the design. Inspection remains open."));
  const purpose = "We chose 24 bronze cabinets for installation purposes. Inspection remains open.";
  assert.match(rule.problem(purpose)!, /installation/i);
  assert.equal(revisionLimit(prefix + purpose, [])!.problem(purpose), undefined);
  assert.ok(rule.problem("We chose 24 bronze cabinets to renovate the lobby. Inspection remains open."));
  assert.equal(rule.problem(valid), undefined);
  assert.equal(revisionLimit(prefix + added, [])!.problem(added), undefined);
  assert.equal(revisionLimit("Rewrite in 5 to 16 words: " + note, [])!.problem(added), undefined);
  const h = await boot({replies:[added,valid]});
  try {
    const rows = await h.chat(prefix + note, {model:LOCAL});
    assert.deepEqual(rows.filter(row=>row.type==="delta").map(row=>row.delta),[valid]);
    assert.equal(h.asked.length,2);
  } finally {await h.close();}
});

const SPARSE = "Summarize this in 30 to 40 words. Keep the decision and open issue. Do not add details. Silo project. The group agreed on 82 pine shelves. Delivery is still unresolved. There are no dates or owners.";
const SHORT = "The group agreed on 82 pine shelves. Delivery is unresolved, with no dates or owners.";

test("a source shorter than the requested minimum gets small exact corrections, not a new sentence count", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const rule = revisionLimit(SPARSE, [])!;
  assert.match(rule.instruction, /separate sentence/i);
  const low = rule.problem("82 " + Array(27).fill("word").join(" "))!;
  assert.match(low, /28 words/);
  assert.match(low, /Add 2 to 12 words/);
  assert.doesNotMatch(low, /complete sentences/);
  const high = rule.problem("82 " + Array(40).fill("word").join(" "))!;
  assert.match(high, /Remove 1 to 11 words/);
  // A long source keeps the ordinary sentence plan.
  const long = SPARSE + " " + Array(20).fill("Shelves are stored on site.").join(" ");
  assert.doesNotMatch(revisionLimit(long, [])!.instruction, /separate sentence/i);
});

test("a summary the notes cannot fill comes back short with the reason, never as an error", async () => {
  const h = await boot({ replies: [SHORT, SHORT + " " + Array(40).fill("extra").join(" "), "Shelves agreed.", SHORT] });
  try {
    const rows = await h.chat(SPARSE, { model: LOCAL });
    const text = rows.filter(row => row.type === "delta").map(row => row.delta).join("");
    assert.ok(text.startsWith(SHORT + "\n\n"));
    assert.match(text, /Shorter than the length you asked for/);
    // "Make it shorter" works on the summary alone: the note adds no words and no figures.
    const { revisionLimit } = await import("./revision-limit.ts");
    const next = revisionLimit("Make it half as long. Keep the quantity.", [{ role: "assistant", content: text }])!;
    assert.equal(next.max, 8);
    assert.equal(next.problem("82 pine shelves agreed; delivery unresolved."), undefined);
    assert.equal(rows.at(-1)!.type, "done");
    assert.ok(!rows.some(row => row.type === "error"));
    assert.equal(h.asked.length, 4);
  } finally { await h.close(); }
});

test("a short summary with a wrong number or an invented purpose is still refused", async () => {
  for (const bad of ["The group agreed on 80 pine shelves. Delivery is unresolved.", "The group agreed on 82 pine shelves for the renovation. Delivery is unresolved."]) {
    const h = await boot({ replies: Array(4).fill(bad) });
    try {
      const rows = await h.chat(SPARSE, { model: LOCAL });
      assert.ok(rows.some(row => row.type === "error"));
      assert.ok(!rows.some(row => row.type === "delta" || row.type === "done"));
    } finally { await h.close(); }
  }
});

test("a draft that is too long only by an empty closing line loses that line, never a fact", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const rule = revisionLimit(SPARSE, [])!;
  const facts = "The Silo project group agreed on exactly 82 pine shelves. The delivery status remains unresolved with no dates assigned. There are also no owners designated for this work.";
  const filler = "These particular remarks represent everything which was known at the present moment in time.";
  assert.equal(rule.withoutFiller!(facts + " " + filler), undefined, "still too short without it");
  // Padding with another negative statement is itself a reason to retry.
  assert.ok(rule.problem(facts + " Nobody has been given responsibility for it so far."));
  const full = facts.replace("The Silo project group", "The group working on the Silo project");
  assert.equal(rule.withoutFiller!(full + " " + filler), full);
  // The only sentence with the owners stays, although the text is too long.
  const needed = "The Silo project group agreed on exactly 82 pine shelves after a careful and lengthy discussion between everyone who attended. The delivery status remains unresolved with no dates assigned by anyone at all so far. There are no owners.";
  assert.doesNotMatch(rule.withoutFiller!(needed) ?? "owners", /^(?!.*owners)/s);
  const h = await boot({ replies: [full + " " + filler] });
  try {
    const rows = await h.chat(SPARSE, { model: LOCAL });
    assert.deepEqual(rows.filter(row => row.type === "delta").map(row => row.delta), [full]);
    assert.equal(h.asked.length, 1);
  } finally { await h.close(); }
});

test("a local model that runs out of memory says so on either chat path, without the runner's own text", async () => {
  const panic = "mlx runner failed: panic: mlx: [METAL] Command buffer execution failed: Insufficient Memory (kIOGPUCommandBufferCallbackErrorOutOfMemory). at /Users/runner/work/transforms.cpp:73";
  for (const refusal of [panic, "model requires more system memory (20.1 GiB) than is available (9.0 GiB)"]) {
    const h = await boot({ refusal });
    try {
      for (const input of ["Tell me about bridges.", SPARSE]) {
        const said = JSON.stringify(await h.chat(input, { model: LOCAL }));
        assert.match(said, /ran out of memory/, input);
        assert.match(said, /smaller model/);
        assert.doesNotMatch(said, /METAL|panic|transforms|HTTP 500/);
      }
    } finally { await h.close(); }
  }
  const h = await boot({ refusal: "template: broken at secret-path" });
  try {
    const said = JSON.stringify(await h.chat("Tell me about bridges.", { model: LOCAL }));
    assert.match(said, /HTTP 500/);
    assert.doesNotMatch(said, /ran out of memory|secret-path/);
  } finally { await h.close(); }
});

test("a sentence with a negation, a figure or a word of the notes is never taken for filler", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const ask = "Summarize this in 20 to 25 words. Do not add details. ";
  for (const [source, draft] of [
    ["The wall is not safe. The roof is safe. The door is not painted.", "The roof is safe, as the notes say quite clearly. The door is not painted, and the wall is another item in these notes. The wall is not safe."],
    ["The wall is not safe. The roof is safe.", "The roof is safe, as the notes say quite clearly here today. The wall is another item that these notes mention as well. The wall isn't safe."],
    ["Anna owes Ben money. Ben owes Carl money.", "Anna owes Ben money, which is what the notes say about her first of all. Carl is another person that they mention. Ben owes Carl money."],
    ["Shelf A has 3 boxes. Shelf B has 3 boxes.", "Shelf A has 3 boxes, which is what the notes say first of all. Shelf B is another one that the notes mention. Shelf B has 3 boxes."],
  ]) {
    const rule = revisionLimit(ask + source, [])!;
    assert.ok(rule.problem(draft!), draft);
    assert.equal(rule.withoutFiller!(draft!), undefined, draft);
  }
});

test("a short draft that turns the notes around, refuses or skips most of them is not handed over", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const rule = revisionLimit(SPARSE, [])!;
  assert.ok(rule.shortfall!(SHORT));
  const project = "The group agreed on 82 pine shelves. Delivery is unresolved. The Silo project has no dates or owners.";
  assert.ok(rule.shortfall!(project));
  assert.equal(rule.shortfall!(project.replace("The Silo project", "Peter")), undefined);
  assert.ok(rule.shortfall!(SHORT.replace("no dates or owners", "no assigned dates or designated owners")));
  for (const bad of ["The group rejected 82 pine shelves. Delivery is complete and the owner is Peter Miller today.", "I cannot summarize this text, sorry. 82", "The group agreed on 82 pine shelves.", "The group agreed on 82 pine shelves. Delivery is unresolved and has dates and owners."])
    assert.equal(rule.shortfall!(bad), undefined, bad);
});

test("a valid short draft survives a later correction that fails", async () => {
  for (const hangUp of [false, true, "midway"] as const) {
  const h = await boot({ replies: [SHORT], refuseAfter: 1, hangUp });
  try {
    const rows = await h.chat(SPARSE, { model: LOCAL });
    assert.ok(rows.some(row => row.type === "delta" && String(row.delta).startsWith(SHORT)));
    assert.equal(rows.at(-1)!.type, "done");
    assert.equal(h.asked.length, 2);
  } finally { await h.close(); }
  }
});

test("the open issue is never dropped because the draft words it differently", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const draft = "The Silo project group agreed on exactly 82 pine shelves, and this is the decision which was recorded in the supplied notes. There are no dates or owners recorded anywhere in the same notes. The shipment question remains undecided at present.";
  const rule = revisionLimit(SPARSE, [])!;
  assert.ok(rule.problem(draft));
  assert.equal(rule.withoutFiller!(draft), undefined);
});

test("short factual summaries keep the negation with the same subject and predicate", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const ask = "Summarize this in 20 to 26 words. Do not add details. ";
  for (const [source, changed, valid] of [
    ["The wall is not safe. The roof is safe.", "The wall is safe. The roof is not safe.", "The roof is safe. The wall isn't safe."],
    ["Room A is not painted. Room B is painted.", "Room A is painted. Room B is not painted.", "Room B is painted. Room A is not painted."],
    ["Maya has no tickets. Jo has tickets.", "Jo has no tickets. Maya has tickets.", "Jo has tickets. Maya has no tickets."],
    ["Anna approved the plan but did not sign it.", "Anna did not approve the plan but signed it.", "Anna approved the plan but didn't sign it."],
    ["There are no dates or owners. Delivery is unresolved.", "There are dates but no owners. Delivery is unresolved.", "Delivery is unresolved. There are no dates and no owners."],
  ] as const) {
    const rule = revisionLimit(ask + source, [])!;
    assert.equal(rule.shortfall!(changed), undefined, changed);
    assert.ok(rule.shortfall!(valid), valid);
    assert.match(rule.problem(changed)!, /negation/i);
  }
  const bad = "The Silo group did not agree on 82 pine shelves. Delivery is unresolved with dates and owners.";
  const h = await boot({ replies: [bad, bad, bad, bad] });
  try {
    const rows = await h.chat(SPARSE, { model: LOCAL });
    assert.ok(rows.some(row => row.type === "error"));
    assert.ok(!rows.some(row => row.type === "delta" || row.type === "done"));
  } finally { await h.close(); }
});

test("a draft in range cannot swap a negation or pad itself by repeating a sentence", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const rule = revisionLimit(SPARSE, [])!;
  const changed = "The Silo project group has not agreed to the proposed 82 pine shelves. Delivery for this project is still unresolved, with both dates and owners already set for the work.";
  assert.match(rule.problem(changed)!, /negation/i);
  const urgent = SHORT.replace("unresolved", "unresolved and requires attention immediately");
  assert.match(rule.problem(urgent)!, /urgency/i);
  assert.equal(rule.shortfall!(urgent), undefined);
  assert.ok(revisionLimit(SPARSE.replace("unresolved", "unresolved and requires attention immediately"), [])!.shortfall!(urgent));
  const repeated = SHORT + " " + SHORT;
  assert.match(rule.problem(repeated)!, /repeat/i);
  const meta = "This summary is exactly thirty-five words, removing filler while preserving all original facts and negations regarding the open issue.";
  assert.match(rule.problem(SHORT + " " + meta)!, /commentary/i);
  assert.equal(rule.shortfall!(SHORT + " This summary fits the word count."), undefined);
  assert.equal(rule.shortfall!("Delivery is unresolved. " + SHORT), undefined);
  const valid = "The group working on the Silo project agreed on 82 pine shelves. Delivery is still unresolved. There are no dates for delivery and there are no owners assigned to it.";
  const h = await boot({ replies: [changed, repeated, valid] });
  try {
    const rows = await h.chat(SPARSE, { model: LOCAL });
    assert.deepEqual(rows.filter(row => row.type === "delta").map(row => row.delta), [valid]);
  } finally { await h.close(); }
});

test("a recap about missing details cannot bury an accurate short summary", async () => {
  const facts = "The Silo project group agreed on 82 pine shelves. Delivery remains unresolved with no dates assigned. No owners have been designated for this delivery issue.";
  const extra = " These missing details remain open without further specification.";
  const {revisionLimit} = await import("./revision-limit.ts");
  const rule = revisionLimit(SPARSE, [])!;
  const boilerplate = " These missing details remain open issues. The decision stands as stated without further elaboration. All facts are presented exactly as supplied.";
  assert.equal(rule.shortfall!(facts + boilerplate)?.text, facts);
  assert.equal(rule.shortfall!(facts + " The agreement lacks specific completion timelines and responsible individuals.")?.text, facts);
  assert.equal(rule.shortfall!(facts + " The matter lacks specific completion timelines.")?.text, facts);
  assert.equal(rule.shortfall!(facts + " These missing details persist without further specification.")?.text, facts);
  assert.equal(rule.shortfall!(facts + " These missing details persist without authorization from Maya."), undefined);
  assert.equal(rule.shortfall!(facts.replace("no dates", "dates") + boilerplate), undefined);
  assert.equal(rule.shortfall!(facts.replace("82", "83") + boilerplate), undefined);
  assert.equal(rule.shortfall!(facts.replace(/delivery/gi, "item") + boilerplate), undefined);
  const h = await boot({ replies: Array(4).fill(facts + extra) });
  try {
    const rows = await h.chat(SPARSE, { model: LOCAL });
    const text = rows.filter(row => row.type === "delta").map(row => row.delta).join("");
    assert.equal(text.split("\n\n")[0], facts);
    assert.match(text, /Shorter than/);
  } finally { await h.close(); }
});

test("a requested material stays with the quantity and item when shortening the answer", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const notes = "The group agreed on 36 ceramic tiles. Shipping is unresolved. No owners are assigned.";
  const ask = "Shorten this update to at most half its word count. Preserve quantity, material, item and unresolved issue. Return just the shorter version. ";
  const rule = revisionLimit(ask + notes, [])!;
  const bad = "36 tiles agreed; shipping unresolved.";
  const good = "36 ceramic tiles agreed; shipping unresolved.";
  assert.match(rule.problem(bad)!, /ceramic tiles/i);
  assert.equal(rule.problem(good), undefined);
  assert.equal(revisionLimit(ask.replace("material, item and ", "") + notes, [])!.problem(bad), undefined);
  const h = await boot({ replies: [bad, good] });
  try {
    const rows = await h.chat(ask + notes, { model: LOCAL });
    assert.deepEqual(rows.filter(row => row.type === "delta").map(row => row.delta), [good]);
  } finally { await h.close(); }
});

test("a summary may not invent a purchase to fill space", async () => {
  const { revisionLimit } = await import("./revision-limit.ts");
  const rule = revisionLimit(SPARSE, [])!;
  const draft = SHORT.replace("shelves.", "shelves for purchase.");
  assert.match(rule.problem(draft)!, /purchase/);
  assert.equal(rule.shortfall!(draft), undefined);
});

test("a correct summary that words a negation differently is delivered with a note, a reversed one never", async () => {
  const { revisionLimit, WORDING_NOTE } = await import("./revision-limit.ts");
  const one = "The Silo project group agreed on 82 pine shelves. Delivery is still unresolved. No delivery dates have been set for it so far, and no owners have been assigned to the delivery.";
  const two = "The Silo project group agreed on 82 pine shelves in total. The delivery is still unresolved at this point, because dates and owners have not been set for it so far.";
  const rule = revisionLimit(SPARSE, [])!;
  for (const good of [one, two]) assert.equal(rule.shortfall!(good)?.note, WORDING_NOTE, good);
  for (const bad of [
    "The Silo project group did not agree on 82 pine shelves at all. Delivery is still unresolved at this point. There are no dates for the delivery and there are no owners for it.",
    "The Silo project group agreed on 82 pine shelves in total. The delivery is still unresolved at this point, because the dates are known but owners have not been set for it.",
  ]) { assert.ok(rule.problem(bad)); assert.equal(rule.shortfall!(bad), undefined, bad); }
  const ask = "Summarize this in 20 to 26 words. Do not add details. ";
  const ours = revisionLimit(ask + "We chose the blue paint. We have no budget for brushes. The order is open.", [])!;
  for (const good of ["The team chose the blue paint. The team has no budget for brushes. The order is open.", "The blue paint was chose. There is no budget available for brushes. The order is open."]) assert.ok(ours.shortfall!(good), good);
  assert.ok(revisionLimit(ask + "I do not have the keys. The door is open.", [])!.shortfall!("The owner does not have the keys. The door is open."));
  assert.ok(revisionLimit(ask + "The date is not confirmed. The room is booked.", [])!.shortfall!("The date is not yet officially confirmed. The room is booked."));
  const h = await boot({ replies: [one, two, one, two] });
  try {
    const rows = await h.chat(SPARSE, { model: LOCAL });
    const text = rows.filter(row => row.type === "delta").map(row => row.delta).join("");
    assert.ok([one, two].includes(text.split("\n\n")[0]!));
    assert.ok(text.endsWith(WORDING_NOTE));
  } finally { await h.close(); }
});

test("no kind of summary may put the \"not\" on the other of two similar facts", async () => {
  const { revisionLimit, WORDING_NOTE } = await import("./revision-limit.ts");
  const asks = ["Summarize this in 3 to 60 words. Do not add details. ", "Summarize this in 3 to 60 words. ", "Summarize this in at most 60 words. ", "Shorten this to at most 60 words. ", "Rewrite this in 3 to 60 words. "];
  // The notes; drafts that turn a whole fact around; drafts that may do so; correct drafts.
  const cases: [string, string[], string[], string[]][] = [
    ["The patient is allergic to nuts. The patient is not allergic to milk.",
      ["The patient is not allergic to nuts, as noted here. The patient is allergic to milk, as is also noted here.", "The patient is allergic to milk but not nuts."], ["The patient is allergic to milk.", "The patient isn't allergic to nuts.", "The patient is allergic to nuts and milk."],
      ["The patient is allergic to nuts but not milk.", "The patient isn't allergic to milk, only to nuts.", "Allergic to nuts, not milk.", "The patient has a nut allergy and may drink milk.", "The patient must not eat nuts. Milk is safe.", "The patient is allergic to nuts and is not allergic to milk.", "The patient is allergic to nuts not milk.", "Unlike milk, nuts cause an allergy.", "The patient is allergic to nuts.", "The patient is not allergic to milk and is allergic to nuts.", "The patient is not allergic to milk (allergic to nuts).", "Not allergic to milk — allergic to nuts."]],
    ["The patient is allergic to nuts. She is not allergic to milk.", ["She is allergic to milk, not nuts."], ["The patient is allergic to milk."], ["The patient is allergic to nuts but not to milk."]],
    ["Maya has no tickets. Jo has tickets.", ["Jo has no tickets. Maya has tickets."], ["Maya and Jo have no tickets.", "Maya and Jo have tickets."], ["Jo has tickets. Maya has none.", "Jo has tickets and Maya has no tickets.", "Only Jo has tickets.", "Maya doesn't have tickets but Jo does.", "Maya has no tickets and Jo has tickets."]],
    ["Tom paid the rent. Lena did not pay the rent.", [], ["Tom and Lena did not pay the rent.", "Lena paid the rent."], ["Tom paid the rent; Lena didn't.", "Lena still owes the rent.", "Lena did not pay the rent, but Tom did.", "Lena did not pay the rent and Tom did."]],
    ["Room A is painted. Room B is not painted.", ["Room B is painted. Room A is not painted."], [], ["Room A is painted, Room B isn't.", "Only Room A is painted.", "Room B is not painted and Room A is painted."]],
    ["The committee approved the budget. The committee did not approve the plan.", ["The committee approved the plan and did not approve the budget."], ["The committee approved the plan."], ["The committee approved the budget and rejected the plan.", "The budget was approved, the plan was not."]],
    ["The wall is not safe. The roof is safe.", ["The wall is safe. The roof is not safe."], [], ["The wall is not safe and the roof is safe.", "The roof is safe and the wall is not.", "The wall is not safe – the roof is safe.", "The wall is not safe - the roof is safe.", "The wall is not safe—the roof is safe.", "The wall is not safe (the roof is safe).", "The roof is safe. Is the wall safe?"]],
    // Two facts joined by "and", and words like "until" that do not simply deny.
    ["The old printer does not work. The new printer works.", [], [], ["The old printer does not work and the new printer works."]],
    ["Weekly meeting. Sales grew in April. Sales did not grow in March. Peter will send the figures on Friday. The hiring plan was not approved. The travel plan was approved.", ["The hiring plan was approved, the travel plan was not."], ["The hiring plan was approved."], ["Sales did not grow in March and grew in April. The hiring plan was not approved and the travel plan was approved. Peter will send the figures on Friday."]],
    ["The meeting did not start until 3 pm. The meeting ended at 5 pm.", [], [], ["The meeting started at 3 pm and ended at 5 pm."]],
    ["The shop does not open until 10. The shop closes at 18.", [], [], ["The shop opens at 10 and closes at 18."]],
    ["Payment is not due until May 1. Payment is by card.", [], [], ["Payment is due May 1 by card."]],
    ["The new office will not open before June. The old office closes in May.", [], [], ["The old office closes in May. The new office opens in June."]],
    ["Dogs are not allowed inside without a leash. Dogs are allowed in the garden.", [], [], ["Dogs are allowed inside with a leash."]],
    ["There is no doubt that the project is on track. The project needs two more people.", [], [], ["The project is on track but needs two more people."]],
    ["The contract is not signed yet. The contract needs a review by Anna.", [], [], ["The contract needs to be signed and needs a review by Anna."]],
    ["Payment is due no later than Friday. The report is due on Monday.", [], [], ["Payment is due by Friday. The report is due on Monday."]],
    ["The permit is not approved. The budget is approved.", ["The permit is approved, the budget is not."], ["The permit is approved."], ["The budget is approved. Open question: is the permit approved?"]],
    ["Water the plants so they do not die. Water the lawn on Friday.", [], [], ["Water the plants. Water the lawn on Friday."]],
    ["The hiring plan was not approved. The travel plan was approved.", ["Hiring plan: approved. Travel plan: not approved."], [], ["Travel plan: approved. Hiring plan: not approved.", "Approved: travel plan. Not approved: hiring plan.", "The hiring plan, however, was not approved. The travel plan was approved."]],
    ["Take the red pill daily. Never take the blue pill.", ["Take the blue pill daily. Never take the red pill."], [], ["Take the red pill daily, never the blue one."]],
    ["The parcel is not from Anna. It is for Anna. The letter is from Anna.", [], ["The parcel is for Anna and the letter is from Anna."], []],
    // A limit on the one fact is not the other fact turned around: never an error.
    ["Max can't take aspirin. He can take ibuprofen up to three times a day.", ["Max can take aspirin but can't take ibuprofen."], [], ["Max can take ibuprofen, but not more than three times a day.", "Max can take ibuprofen up to three times a day, but not aspirin."]],
    ["The patient can't eat nuts. She can eat fish twice a week.", [], ["The patient can eat nuts."], ["The patient can eat fish, but not more than twice a week.", "The patient can eat fish twice a week but no nuts."]],
    ["The guests can't park in the yard. They can park on the street until 8 pm.", [], [], ["The guests can park on the street until 8 pm, but not in the yard."]],
    ["The shop is not open on Sunday. It is open on Saturday from 9 to 12.", [], ["The shop is open on Sunday."], ["The shop is open on Saturday from 9 to 12, not on Sunday."]],
    ["Dogs are not allowed in the house. They are allowed in the garden on a leash.", [], ["Dogs are allowed in the house."], ["Dogs are allowed in the garden on a leash, not in the house."]],
    // Who "she" is: what the notes say about her is right, what they say about somebody else is not.
    ["Emma can't come on Saturday. She can come on Sunday after lunch.", ["Emma can come on Saturday, not on Sunday."], ["Emma can come on Saturday."], ["Emma can come on Sunday after lunch, not on Saturday."]],
    ["Maya has no tickets. She has a pass. Jo has tickets.", ["Maya has tickets, Jo doesn't have tickets."], ["Maya has tickets."], ["Maya has a pass but no tickets. Jo has tickets."]],
    ["The wall is not safe. It is old. The roof is safe.", [], ["The wall is safe."], ["The wall is old and is not safe. The roof is safe."]],
    ["Tom does not eat meat. Lena eats meat. He eats fish.", [], ["Tom eats meat."], ["Tom eats fish but not meat. Lena eats meat."]],
    ["Anna can't take aspirin. Ben has a cold. He can take aspirin.", [], ["Anna can take aspirin. Ben has a cold."], ["Anna can't take aspirin. Ben has a cold and can take aspirin."]],
    ["The mother is not allergic to nuts. The son has asthma. He is allergic to nuts.", [], ["The mother is allergic to nuts. The son has asthma."], ["The son has asthma and is allergic to nuts, the mother is not."]],
    ["Ben can take aspirin. Anna is pregnant. She can't take aspirin.", [], ["Ben can't take aspirin. Anna can take aspirin."], ["Ben can take aspirin, Anna can't."]],
    ["The father is not vaccinated. The daughter is five. She is vaccinated.", [], ["The father is vaccinated. The daughter is five."], ["The father is not vaccinated. The daughter is vaccinated."]],
    ["Paul signed the contract. Maria read the contract. She did not sign the contract.", [], ["Maria signed the contract. Paul did not sign the contract."], ["Paul signed the contract. Maria did not sign the contract."]],
    ["Tom has not paid the rent. Lena moved in on Monday. She has paid the rent.", [], ["Tom has paid the rent. Lena moved in on Monday."], ["Lena has paid the rent, Tom has not."]],
    ["Sara must not lift heavy boxes. Jon helps in the warehouse. He may lift heavy boxes.", [], ["Sara may lift heavy boxes. Jon helps in the warehouse."], ["Jon may lift heavy boxes, Sara must not."]],
    ["Leni may not go home yet. Karl feels better. He may go home on Friday.", [], ["Leni may go home on Friday. Karl feels better."], ["Karl feels better and may go home on Friday. Leni may not go home yet."]],
    ["Hugo sent the report. Greta was on holiday. She did not send the report.", [], ["Hugo did not send the report. Greta was on holiday."], ["Hugo sent the report. Greta did not send the report."]],
    ["Oskar can't take ibuprofen in the morning. Ida has a headache. She can take ibuprofen twice a day.", [], ["Oskar can take ibuprofen twice a day. Ida has a headache."], ["Ida can take ibuprofen twice a day."]],
    ["Oskar did not get the vaccine on Monday. Ida was ill. She got the vaccine on Tuesday.", [], ["Oskar got the vaccine on Tuesday. Ida was ill.", "Oskar got the vaccine. Ida was ill."], ["Ida got the vaccine on Tuesday."]],
    ["Grandpa does not need insulin. Grandma is diabetic. She needs insulin every day.", [], ["Grandpa has insulin every day."], ["Grandma has insulin every day."]],
    ["Mia did not have surgery. Paul had surgery in March. He had surgery on the knee.", [], ["Mia had surgery on the knee."], ["Paul had surgery on the knee in March. Mia did not have surgery."]],
    ["Peter can't drive the van. Julia can drive the car. She can drive the van on Sundays.", [], ["Peter can drive the van on Sundays. Julia can drive the car."], ["Julia can drive the van on Sundays. Peter can't drive the van."]],
    ["Dora may not drive the truck. Finn may drive the bus. He may drive the truck at night.", [], ["Dora may drive the truck at night. Finn may drive the bus."], ["Finn may drive the truck at night, Dora may not."]],
    ["Peter is not a member. Julia is a member. She is a member of the board.", [], ["Peter is a member of the board."], ["Julia is a member of the board."]],
    ["The first test was not positive. The second test was positive. It was positive for flu.", [], ["The first test was positive for flu."], ["The second test was positive for flu."]],
    ["The nurse did not call the family. The doctor called the family. She will call on Monday.", [], ["The nurse called the family.", "The nurse called."], ["The doctor called the family. The nurse will call on Monday."]],
    ["Anna won't travel. Ben will travel.", ["Anna will travel, Ben won't."], ["Anna will travel."], ["Ben will travel, Anna won't."]],
    // A plan or an exception can make it true: a note, never an error.
    ["The invoice is not paid. The deposit is paid. It will be paid on Monday.", ["The invoice is paid, the deposit is not."], ["The invoice is paid."], ["The deposit is paid. The invoice will be paid on Monday.", "The deposit is paid and the invoice will be paid on Monday.", "Invoice paid: no. Deposit paid: yes.", "Deposit paid: yes. Invoice paid: not yet.", "- Invoice paid: no\n- Deposit paid: yes"]],
    ["The passport was not renewed. The visa was renewed. This will happen in May.", [], ["The visa was renewed. The passport will be renewed in May."], []],
    ["The delivery is not complete. The payment is complete. Two boxes are missing.", ["The delivery is complete, the payment is not."], ["The delivery is complete.", ...["except for two boxes", ", except for two boxes", ", but two boxes are missing", ", apart from two boxes", " but for two boxes", " (except two boxes)", " — minus two boxes"].map((but) => `The payment is complete. The delivery is complete ${but}.`)], []],
    ["Anna is coming on Friday. Ben isn't coming on Friday. He will come on Monday.", ["Ben is coming on Friday, Anna isn't."], ["Ben is coming on Friday."], ["Anna is coming on Friday, Ben is not.", "Anna is coming on Friday and Ben is coming on Monday."]],
  ];
  const wrongly: string[] = [];
  for (const [notes, clear, perhaps, right] of cases)
    for (const ask of asks) {
      const rule = revisionLimit(ask + notes, [])!;
      const told = (text: string) => !/wrong fact/.test(rule.problem(text) ?? "") ? "right" : rule.shortfall?.(text)?.note === WORDING_NOTE ? "perhaps" : "clear";
      for (const [want, texts] of [["clear", clear], ["perhaps", perhaps], ["right", right]] as const)
        for (const text of texts) if (told(text) !== want) wrongly.push(`${told(text)}, not ${want}: ${ask}${notes} -> ${text}`);
    }
  assert.deepEqual(wrongly, []);
  const notes = "The patient is allergic to nuts. The patient is not allergic to milk.";
  const wrong = "The patient is allergic to milk but not nuts.", right = "The patient is allergic to nuts but not milk.";
  const unsure = "Lena paid the rent.";
  const h = await boot({ replies: [wrong, right, wrong, wrong, wrong, wrong, unsure, unsure, unsure, unsure] });
  try {
    const ask = async (text: string) => {
      const rows = await h.chat("Summarize this in at most 12 words. " + text, { model: LOCAL });
      return { text: rows.filter(row => row.type === "delta").map(row => row.delta).join(""), failed: rows.some(row => row.type === "error") };
    };
    assert.deepEqual(await ask(notes), { text: right, failed: false });
    assert.deepEqual(await ask(notes), { text: "", failed: true });
    assert.deepEqual(await ask("Tom paid the rent. Lena did not pay the rent."), { text: `${unsure}\n\n${WORDING_NOTE}`, failed: false });
  } finally { await h.close(); }
});
