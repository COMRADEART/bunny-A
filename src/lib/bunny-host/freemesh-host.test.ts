import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerBase } from "./adapters.server.ts";
import { ModelCapabilityRegistry, type CodexCatalogLike } from "./model-capability.server.ts";
import type { Launchable } from "./discovery.server.ts";
import { HostDatabase } from "./persistence.server.ts";
import { TaskManager } from "./manager.server.ts";
import { seedZeroCostFirstRun } from "./freemesh.server.ts";
import { startHost } from "./http.server.ts";
import { createServer, type AddressInfo } from "node:net";
import type { AdapterHooks, AdapterResult, ProviderAdapter } from "./contracts.ts";
import type { OrchTask, ProviderId, ProviderLive } from "../orch/types.ts";

// End-to-end seam: the real TaskManager under AUTO_FREE, with scripted (never real) provider adapters.
const RESEARCH = "Summarize the tradeoffs of two approaches";

function scripted(id: ProviderId) {
  const state: ProviderLive = {
    ...providerBase(id), installed: true, authenticated: true, authenticatedState: id === "ollama" ? "not_required" : "authenticated", availability: "ready",
    capabilities: id === "ollama" ? ["text"] : ["text", "filesystem", "terminal", "git"], probedAt: Date.now(),
    ...(id === "codex" ? { models: ["gpt-5.3"], current_model: "gpt-5.3" } : id === "ollama" ? { models: ["qwen3:8b"], current_model: "qwen3:8b" } : { current_model: "claude-default" }),
  };
  const launched: { task: OrchTask; hooks: AdapterHooks; finish: (r: AdapterResult) => void }[] = [];
  const adapter: ProviderAdapter = {
    id, detect: async () => state, health: async (p) => p, usage: async () => null,
    launch: (task, hooks) => { let finish!: (r: AdapterResult) => void; const done = new Promise<AdapterResult>((r) => { finish = r; }); launched.push({ task, hooks, finish }); return { done, stop: async () => finish({ ok: false, output: "", stopped: true }), pid: () => null }; },
  };
  return { adapter, launched };
}

async function host(providers: ProviderId[], opts: { factLess?: boolean; ollamaUp?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "bunny-freemesh-"));
  const db = new HostDatabase(join(directory, "host.sqlite"));
  const modelRegistry = opts.factLess
    ? new ModelCapabilityRegistry(db, { availableProviders: () => [] })
    : new ModelCapabilityRegistry(db, {
      availableProviders: () => providers,
      ollamaProbe: async () => ({ up: opts.ollamaUp !== false, models: opts.ollamaUp === false ? [] : ["qwen3:8b"], remote: [] }),
      ollamaShow: async () => ({ context_length: 8192 }),
      ollamaPs: async () => ({ models: [] }),
      codexLaunch: () => ({ command: "fixture-codex", args: [], kind: "native" }) as unknown as Launchable,
      codexCatalog: async () => ({ model: "gpt-5.3", models: ["gpt-5.3"], limited: false, usageRead: false }) satisfies CodexCatalogLike,
    });
  const parts = Object.fromEntries(providers.map((id) => [id, scripted(id)])) as Record<ProviderId, ReturnType<typeof scripted>>;
  const tasks = new TaskManager(db, directory, providers.map((id) => parts[id].adapter), { modelRegistry });
  await tasks.discover();
  tasks.setRoutingPriority("auto_free");
  const launches = () => providers.reduce((n, id) => n + parts[id].launched.length, 0);
  return { db, tasks, parts, launches, cleanup: () => { db.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test("FMH-01 AUTO_FREE routes to the local model, never to Codex or Claude", async () => {
  const env = await host(["codex", "claude", "ollama"]);
  try {
    const task = env.tasks.submit({ prompt: RESEARCH, mode: "balanced" });
    assert.equal(task.provider, "ollama");
    assert.equal(task.model, "qwen3:8b");
    const excluded = (task.decision.candidates ?? []).filter((c) => c.provider_id !== "ollama");
    assert.ok(excluded.length >= 2 && excluded.every((c) => !c.eligible));
    // Control: the same Host under "balanced" does pick a cloud candidate, so the exclusion above is AUTO_FREE's doing.
    env.tasks.setRoutingPriority("balanced");
    assert.notEqual(env.tasks.submit({ prompt: RESEARCH, mode: "balanced" }).provider, "ollama");
  } finally { env.cleanup(); }
});

test("FMH-02 AUTO_FREE on a fact-less Host refuses instead of the legacy provider pick", async () => {
  const env = await host(["codex", "ollama"], { factLess: true });
  try {
    assert.throws(() => env.tasks.submit({ prompt: RESEARCH, mode: "balanced" }), /AUTO_FREE: no verified zero-cost model/);
    assert.equal(env.launches(), 0);
  } finally { env.cleanup(); }
});

test("FMH-03 AUTO_FREE refuses a manual paid provider and a retarget to it", async () => {
  const env = await host(["codex", "claude", "ollama"]);
  try {
    assert.throws(() => env.tasks.submit({ prompt: RESEARCH, mode: "balanced", override: "codex" }), /AUTO_FREE/);
    assert.throws(() => env.tasks.submit({ prompt: RESEARCH, mode: "balanced", override: "claude" }), /AUTO_FREE/);
    const task = env.tasks.submit({ prompt: RESEARCH, mode: "balanced" });
    assert.throws(() => env.tasks.retarget(task.id, "codex"), /AUTO_FREE/);
    assert.equal(env.db.get(task.id).provider, "ollama");
    assert.equal(env.launches(), 0);
  } finally { env.cleanup(); }
});

test("FMH-04 AUTO_FREE with no local model and no free tier is an explicit unavailable state", async () => {
  const env = await host(["codex", "claude", "ollama"], { ollamaUp: false });
  try {
    assert.throws(() => env.tasks.submit({ prompt: RESEARCH, mode: "balanced" }), /AUTO_FREE/);
    assert.equal(env.launches(), 0);
  } finally { env.cleanup(); }
});

test("FMH-05 the Host snapshot carries the FreeMesh view with UNKNOWN-honest quotas and $0 totals", async () => {
  const env = await host(["ollama"]);
  try {
    const view = env.tasks.snapshot().freeMesh!;
    assert.equal(view.schema, "bunny-a.freemesh.v1");
    assert.equal(view.totals.usd, 0);
    assert.equal(view.vendors.length, 4);
    assert.ok(view.vendors.every((v) => !v.connected && !v.attested));
    assert.ok(view.vendors.every((v) => v.keyUrl.startsWith("https://")), "each provider links to its own key page");
    assert.ok(view.excluded.some((e) => e.name === "GitHub Models"));
  } finally { env.cleanup(); }
});

test("FMH-06 a brand-new Host is seeded into AUTO_FREE once; an existing Host is never switched", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bunny-freemesh-seed-"));
  try {
    const fresh = new HostDatabase(join(directory, "fresh.sqlite"));
    assert.equal(seedZeroCostFirstRun(fresh), true);
    assert.equal(new TaskManager(fresh, directory, []).routingPriority, "auto_free");
    assert.equal(seedZeroCostFirstRun(fresh), false, "second launch does not re-seed");
    const chosen = new TaskManager(fresh, directory, []);
    chosen.setRoutingPriority("balanced");
    assert.equal(seedZeroCostFirstRun(fresh), false);
    assert.equal(new TaskManager(fresh, directory, []).routingPriority, "balanced", "the owner's later choice stands");
    fresh.close();
    const used = new HostDatabase(join(directory, "used.sqlite"));
    used.db.prepare("INSERT INTO tasks(id,record) VALUES('t1','{}')").run();
    assert.equal(seedZeroCostFirstRun(used), false, "a Host with any Task keeps its routing");
    used.close();
    const onboarded = new HostDatabase(join(directory, "onboarded.sqlite"));
    onboarded.db.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)");
    onboarded.db.prepare("INSERT INTO settings(key,value) VALUES('guided_onboarding_v1','{}')").run();
    assert.equal(seedZeroCostFirstRun(onboarded), false, "a Host that already ran setup keeps its routing");
    onboarded.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("FMH-07 the real Host entry option starts a new data directory in AUTO_FREE; test Hosts without it stay balanced", async () => {
  const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => resolve(p)); }); });
  const seeded = mkdtempSync(join(tmpdir(), "bunny-freemesh-entry-"));
  const plain = mkdtempSync(join(tmpdir(), "bunny-freemesh-plain-"));
  try {
    const first = await startHost({ dataDirectory: seeded, root: seeded, port: await freePort(), adapters: [], zeroCostFirstRun: true });
    try { assert.equal(first.manager.routingPriority, "auto_free"); first.manager.setRoutingPriority("balanced"); } finally { await first.close(); }
    const again = await startHost({ dataDirectory: seeded, root: seeded, port: await freePort(), adapters: [], zeroCostFirstRun: true });
    try { assert.equal(again.manager.routingPriority, "balanced", "restart keeps the owner's choice"); } finally { await again.close(); }
    const control = await startHost({ dataDirectory: plain, root: plain, port: await freePort(), adapters: [] });
    try { assert.equal(control.manager.routingPriority, "balanced"); } finally { await control.close(); }
  } finally { rmSync(seeded, { recursive: true, force: true }); rmSync(plain, { recursive: true, force: true }); }
});
