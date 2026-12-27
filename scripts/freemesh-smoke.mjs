#!/usr/bin/env node
/**
 * BunnyRouter FreeMesh real-provider smoke test (owner-run). Disposable in-memory Host state: the installed Host,
 * its database and its saved keys are never touched. Keys come from the environment only and are never printed.
 *
 *   node --experimental-strip-types scripts/freemesh-smoke.mjs --local http://127.0.0.1:11434/v1 --local-model qwen2.5:1.5b
 *   FREEMESH_SMOKE_GROQ_KEY=... node --experimental-strip-types scripts/freemesh-smoke.mjs --confirm-free-plan groq
 *
 * Cloud vendors: groq, google, cloudflare (also FREEMESH_SMOKE_CLOUDFLARE_ACCOUNT), cohere. Passing
 * --confirm-free-plan is the owner's attestation that each named account is on its free plan with no billing.
 * Each vendor gets ONE tiny request (16 output tokens) to its first documented free model that the live list confirms.
 */
import { HostDatabase } from "../src/lib/bunny-host/persistence.server.ts";
import { ConnectionRegistry } from "../src/lib/bunny-host/connections.server.ts";
import { TestProtector } from "../src/lib/bunny-host/jev-secrets.server.ts";
import { FreeMeshAdapter, FreeMeshStore } from "../src/lib/bunny-host/freemesh.server.ts";
import { FREEMESH_REGISTRY, meshModelId } from "../src/lib/bunny-host/freemesh.ts";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const confirm = args.includes("--confirm-free-plan");
const vendors = args.filter((a, i) => ["groq", "google", "cloudflare", "cohere"].includes(a) && args[i - 1] !== "--local-model");
const localUrl = flag("--local");
const localModel = flag("--local-model");
if (vendors.length && !confirm) { console.error("Refusing: pass --confirm-free-plan to attest that each named account is on its free plan with no billing."); process.exit(2); }

const db = new HostDatabase(":memory:");
const registry = new ConnectionRegistry({ db, emit: () => {}, protector: new TestProtector(), launcher: () => { throw new Error("no native launch"); } });
const store = new FreeMeshStore(db);
const adapter = new FreeMeshAdapter(store, { connections: () => registry.views(), key: (id) => registry.inferenceKey(id), observeLocal: (r, d) => registry.observeLocalRuntime(r, d) });
const results = [];
const run = async (label, model) => {
  const events = [];
  const exclusion = adapter.exclusion(model);
  if (exclusion) return results.push({ label, model, ok: false, sent: false, reason: exclusion });
  const started = Date.now();
  const r = await adapter.launch({ id: `smoke-${label}-${started}`, prompt: "Reply with exactly the word: PONG", model, maxRuntimeMs: 120000, constraints: { outputTokens: 16 } },
    { event: (type, detail) => events.push(`${type}: ${detail}`), session() {}, output() {}, usage: (u) => events.push(`usage in=${u.inputTokens} out=${u.outputTokens}`) }).done;
  results.push({ label, model, ok: r.ok, sent: r.dispatched !== false, latencyMs: Date.now() - started, output: (r.ok ? r.output : r.error ?? "").slice(0, 80), events, state: store.state(model).live });
};
try {
  if (localUrl) {
    store.configure({ localRuntimes: [{ id: "smoke", kind: "other", baseUrl: localUrl }] });
    await adapter.discover();
    const listed = adapter.endpoints().filter((e) => e.vendor === "local").map((e) => e.upstream);
    const pick = localModel ?? listed[0];
    if (!pick) results.push({ label: "local", ok: false, sent: false, reason: "The runtime listed no local (non-cloud) model." });
    else await run("local", meshModelId("local", pick, "smoke"));
  }
  if (vendors.includes("cloudflare")) store.configure({ cloudflareAccountId: process.env.FREEMESH_SMOKE_CLOUDFLARE_ACCOUNT ?? null });
  for (const vendor of vendors) {
    const entry = FREEMESH_REGISTRY.find((e) => e.vendor === vendor);
    const key = process.env[`FREEMESH_SMOKE_${vendor.toUpperCase()}_KEY`];
    if (!key) { results.push({ label: vendor, ok: false, sent: false, reason: `FREEMESH_SMOKE_${vendor.toUpperCase()}_KEY is not set.` }); continue; }
    const id = `${entry.catalog}:api_key:default`;
    await registry.command("connections.credential.save", { id, apiKey: key }, "workstation");
    await registry.command("connections.check", { id }, "workstation");
    await registry.command("connections.consent.set", { id, consent: { allowTasks: true, billingOptIn: false, strictBudget: true, projects: "all", maxRequestsPerDay: null, maxUsdPerDay: null } }, "workstation");
    adapter.attest({ vendor, acknowledgeTraining: true, nonCommercial: true, confirm: true });
    await adapter.discover();
    const ep = adapter.endpoints().find((e) => e.vendor === vendor && adapter.exclusion(e.model) === null) ?? adapter.endpoints().find((e) => e.vendor === vendor);
    if (!ep) { results.push({ label: vendor, ok: false, sent: false, reason: "Key check failed or no documented free model is listed for this account.", connection: registry.views().find((r) => r.id === id)?.detail }); continue; }
    await run(vendor, ep.model);
  }
} finally { registry.close(); }
console.log(JSON.stringify({ at: new Date().toISOString(), results }, null, 1));
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
