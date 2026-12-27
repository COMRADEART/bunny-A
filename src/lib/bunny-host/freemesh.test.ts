import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostDatabase } from "./persistence.server.ts";
import { ConnectionRegistry } from "./connections.server.ts";
import { TestProtector } from "./jev-secrets.server.ts";
import { DEFAULT_ROUTING_POLICY, defaultModeFor, evaluateDispatch, vendorFor } from "./connections.ts";
import { providerBase } from "./adapters.server.ts";
import { buildCandidates, selectRoutingCandidate, type CandidateInput } from "./routing.server.ts";
import { classifyRequirements } from "../orch/router-requirements.ts";
import type { ModelCapabilityRecord } from "./model-capability.server.ts";
import type { OrchTask, ProviderId, ProviderLive } from "../orch/types.ts";
import { ROUTING_PRIORITIES } from "./fairness.ts";
import {
  FREEMESH_EVIDENCE_MAX_AGE_MS, FREEMESH_REGISTRY, FREEMESH_UNKNOWN_CEILING, freeEligibility, meshScore, parseDuration, parseMeshModel,
  parseRateHeaders, quotaVerdict, vendorEntry, type Attestation, type EndpointState, type WindowUse,
} from "./freemesh.ts";
import { FreeMeshAdapter, FreeMeshStore, validateFreeMeshConfig } from "./freemesh.server.ts";

const T0 = Date.parse("2026-12-02T12:00:00.000Z");
// The registry's price facts expire after 30 days, so these tests run at the date the facts were read, not at today's.
mock.timers.enable({ apis: ["Date"], now: T0 });
const groq = vendorEntry("groq")!;
const google = vendorEntry("google")!;
const cohere = vendorEntry("cohere")!;
const zeroUse: WindowUse = { minuteRequests: 0, minuteTokens: 0, dayRequests: 0, dayTokens: 0, dayUnits: 0, monthRequests: 0, requestsSinceObservation: 0 };
const state = (patch: Partial<EndpointState> = {}): EndpointState => ({ cooldownUntil: 0, disabled: null, listed: null, lastProbeAt: null, live: { remainingRequests: null, remainingTokens: null, resetRequestsAt: null, resetTokensAt: null, observedAt: null }, ...patch });
const attest = (vendor: Attestation["vendor"], patch: Partial<Attestation> = {}): Attestation => ({ vendor, connectionId: "x", epoch: 3, acknowledgeTraining: false, nonCommercial: false, attestedAt: T0, attestedBy: "workstation", ...patch });
const conn = { epoch: 3, usable: true, reason: null };

// ------------------------------------------------------------------ pure rules ----

test("FM-01 registry: every vendor carries dated official sources; excluded providers are explained", () => {
  for (const e of FREEMESH_REGISTRY) {
    assert.ok(e.sources.length > 0 && e.sources.every((s) => s.startsWith("https://")), e.vendor);
    assert.ok(Number.isFinite(Date.parse(e.checkedAt)), e.vendor);
    assert.ok(e.attestation.length > 20 && e.billableWhen.length > 10, e.vendor);
  }
  assert.ok(ROUTING_PRIORITIES.includes("auto_free"));
});

test("FM-02 eligibility fails closed: undocumented model, stale evidence, no or stale attestation", () => {
  const base = { entry: groq, upstream: "openai/gpt-oss-120b", now: T0, connection: conn, attestation: attest("groq", { nonCommercial: true }), reverifiedAt: null, state: state() };
  assert.equal(freeEligibility(base), null);
  assert.match(freeEligibility({ ...base, upstream: "llama-3.3-70b-versatile" })!, /not documented as free/);
  assert.match(freeEligibility({ ...base, now: Date.parse(groq.checkedAt) + FREEMESH_EVIDENCE_MAX_AGE_MS + 1 })!, /stale/);
  assert.equal(freeEligibility({ ...base, now: Date.parse(groq.checkedAt) + FREEMESH_EVIDENCE_MAX_AGE_MS + 1, reverifiedAt: Date.parse(groq.checkedAt) + FREEMESH_EVIDENCE_MAX_AGE_MS }), null, "owner re-verification extends freshness");
  assert.match(freeEligibility({ ...base, attestation: null })!, /has not confirmed/);
  assert.match(freeEligibility({ ...base, attestation: attest("groq", { epoch: 2, nonCommercial: true }) })!, /has not confirmed/, "a new key/reconnect voids the attestation");
  assert.match(freeEligibility({ ...base, connection: { epoch: 3, usable: false, reason: "off" } })!, /^off$/);
});

test("FM-03 privacy and licence caveats need explicit owner acknowledgement", () => {
  const g = { entry: google, upstream: "gemini-3.8-flash", now: T0, connection: conn, reverifiedAt: null, state: state({ listed: true }) };
  assert.match(freeEligibility({ ...g, attestation: attest("google") })!, /training/);
  assert.equal(freeEligibility({ ...g, attestation: attest("google", { acknowledgeTraining: true }) }), null);
  assert.match(freeEligibility({ ...g, state: state({ listed: null }), attestation: attest("google", { acknowledgeTraining: true }) })!, /not confirmed in the provider's live model list/);
  assert.match(freeEligibility({ ...g, upstream: "gemini-4-carbon", attestation: attest("google", { acknowledgeTraining: true }) })!, /not documented as free/);
  const c = { entry: cohere, upstream: "command-a-03-2025", now: T0, connection: conn, reverifiedAt: null, state: state({ listed: true }) };
  assert.match(freeEligibility({ ...c, attestation: attest("cohere", { acknowledgeTraining: true }) })!, /not permitted/);
  assert.equal(freeEligibility({ ...c, state: state(), attestation: attest("cohere", { acknowledgeTraining: true, nonCommercial: true }) }), null, "exact Cohere ids need no live list");
  assert.match(freeEligibility({ entry: groq, upstream: "openai/gpt-oss-20b", now: T0, connection: conn, reverifiedAt: null, state: state(), attestation: attest("groq") })!, /UNKNOWN/);
});

test("FM-04 billing signal and cooldown exclude; pattern families need live listing", () => {
  const base = { entry: groq, upstream: "openai/gpt-oss-120b", now: T0, connection: conn, attestation: attest("groq", { nonCommercial: true }), reverifiedAt: null };
  assert.match(freeEligibility({ ...base, state: state({ disabled: "billing signal" }) })!, /billing signal/);
  assert.match(freeEligibility({ ...base, state: state({ cooldownUntil: T0 + 5000 }) })!, /rate limited until/);
  assert.match(freeEligibility({ ...base, state: state({ listed: false }) })!, /not in the provider's current model list/);
});

test("FM-05 quota: published windows, Bunny ceilings for UNKNOWN, live remaining from headers", () => {
  const l = { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000, rpMonth: null, unitsPerDay: null };
  assert.equal(quotaVerdict(l, zeroUse, { tokens: 100, units: 0 }, null, T0), null);
  assert.match(quotaVerdict(l, { ...zeroUse, minuteRequests: 30 }, { tokens: 1, units: 0 }, null, T0)!, /per-minute/);
  assert.match(quotaVerdict(l, { ...zeroUse, minuteTokens: 7950 }, { tokens: 100, units: 0 }, null, T0)!, /Tokens-per-minute/);
  assert.match(quotaVerdict(l, { ...zeroUse, dayRequests: 1000 }, { tokens: 1, units: 0 }, null, T0)!, /Daily request/);
  const unknown = { rpm: null, rpd: null, tpm: null, tpd: null, rpMonth: null, unitsPerDay: null };
  assert.match(quotaVerdict(unknown, { ...zeroUse, dayRequests: FREEMESH_UNKNOWN_CEILING.rpd }, { tokens: 1, units: 0 }, null, T0)!, /Daily request/, "UNKNOWN is never unlimited");
  assert.match(quotaVerdict({ ...unknown, rpMonth: 1000 }, { ...zeroUse, monthRequests: 1000 }, { tokens: 1, units: 0 }, null, T0)!, /Monthly/);
  assert.match(quotaVerdict({ ...unknown, unitsPerDay: 10000 }, { ...zeroUse, dayUnits: 9990 }, { tokens: 1, units: 20 }, null, T0)!, /unit allowance/);
  const live = { remainingRequests: 2, remainingTokens: null, resetRequestsAt: T0 + 60_000, resetTokensAt: null, observedAt: T0 - 1000 };
  assert.equal(quotaVerdict(l, { ...zeroUse, requestsSinceObservation: 1 }, { tokens: 1, units: 0 }, live, T0), null);
  assert.match(quotaVerdict(l, { ...zeroUse, requestsSinceObservation: 2 }, { tokens: 1, units: 0 }, live, T0)!, /no requests left/);
  assert.equal(quotaVerdict(l, { ...zeroUse, requestsSinceObservation: 2 }, { tokens: 1, units: 0 }, { ...live, resetRequestsAt: T0 - 1 }, T0), null, "an elapsed reset no longer blocks");
});

test("FM-06 provider headers: Groq durations and remaining counts", () => {
  assert.equal(parseDuration("2m59.56s"), 179_560);
  assert.equal(parseDuration("350ms"), 350);
  assert.equal(parseDuration("1h2m"), 3_720_000);
  assert.equal(parseDuration("soon"), null);
  const h = new Headers({ "x-ratelimit-remaining-requests": "14370", "x-ratelimit-reset-requests": "2m59.56s", "x-ratelimit-remaining-tokens": "17997", "x-ratelimit-reset-tokens": "7.66s" });
  assert.deepEqual(parseRateHeaders(h, T0), { remainingRequests: 14370, remainingTokens: 17997, resetRequestsAt: T0 + 179_560, resetTokensAt: T0 + 7660, observedAt: T0 });
  assert.equal(parseRateHeaders(new Headers(), T0).observedAt, null);
});

test("FM-07 measured scoring only: unproven reliability and UNKNOWN quota stay neutral", () => {
  assert.equal(meshScore(null, null).points, 0);
  assert.equal(meshScore(null, { ok: 4, failed: 0, medianLatencyMs: null }).points, 0, "below the sample minimum");
  assert.ok(meshScore(1, { ok: 10, failed: 0, medianLatencyMs: 900 }).points > meshScore(0.1, { ok: 5, failed: 5, medianLatencyMs: 5000 }).points);
});

test("FM-08 model ids and connection families route each vendor to its own account", () => {
  assert.deepEqual(parseMeshModel("groq/openai/gpt-oss-120b"), { vendor: "groq", upstream: "openai/gpt-oss-120b", runtime: null });
  assert.deepEqual(parseMeshModel("local/llama/qwen.gguf"), { vendor: "local", upstream: "qwen.gguf", runtime: "llama" });
  assert.equal(parseMeshModel("openai/gpt-5"), null);
  assert.equal(vendorFor("freemesh", "google/gemini-3.8-flash"), "google");
  assert.equal(vendorFor("freemesh", "local/llama/x"), "local");
  assert.equal(vendorFor("freemesh", "garbage"), "groq", "unparseable is treated as leaving the PC");
  assert.deepEqual(defaultModeFor("freemesh", "google/gemini-3.8-flash"), { catalog: "gemini", mode: "api_key" });
  assert.deepEqual(defaultModeFor("freemesh", "local/llama/x"), { catalog: "localruntime", mode: "local_runtime" });
  assert.equal(defaultModeFor("freemesh", null), null);
  assert.throws(() => validateFreeMeshConfig({ localRuntimes: [{ id: "x", kind: "llamacpp", baseUrl: "http://10.0.0.5:8080/v1" }] }), /loopback/);
  assert.throws(() => validateFreeMeshConfig({ cloudflareAccountId: "nope" }), /32 lowercase hex/);
});

// ------------------------------------------------------------------ Host fixture ----

type Call = { url: string; model: string | null; auth: string | null };
function fixture(opts: { reply?: (call: Call) => Response | Promise<Response>; dbPath?: string; now?: () => number } = {}) {
  const db = new HostDatabase(opts.dbPath ?? ":memory:");
  const registry = new ConnectionRegistry({ db, emit: () => {}, protector: new TestProtector(), launcher: () => { throw new Error("no native launch"); }, fetch: async () => new Response("{}", { status: 200 }) });
  const calls: Call[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) as { model?: string } : null;
    const call = { url, model: body?.model ?? null, auth: new Headers(init?.headers).get("authorization") };
    calls.push(call);
    if (opts.reply) return opts.reply(call);
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "openai/gpt-oss-120b" }, { id: "openai/gpt-oss-20b" }, { id: "qwen/qwen3.8-27b" }] });
    return Response.json({ model: call.model, choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
  }) as typeof fetch;
  const store = new FreeMeshStore(db);
  const adapter = new FreeMeshAdapter(store, { connections: () => registry.views(), key: (id) => registry.inferenceKey(id), observeLocal: (r, d) => registry.observeLocalRuntime(r, d), fetcher, now: opts.now });
  const connect = async (catalog: string, allowTasks = true) => {
    const id = `${catalog}:api_key:default`;
    await registry.command("connections.credential.save", { id, apiKey: `FIXTURE_${catalog.toUpperCase()}_KEY_abcdef` }, "workstation");
    await registry.command("connections.check", { id }, "workstation");
    await registry.command("connections.consent.set", { id, consent: { allowTasks, billingOptIn: false, strictBudget: true, projects: "all", maxRequestsPerDay: null, maxUsdPerDay: null } }, "workstation");
    return id;
  };
  const run = async (model: string, prompt = "Summarize: hello", outputTokens = 16) => {
    const events: string[] = [];
    const session = adapter.launch({ id: crypto.randomUUID(), prompt, model, maxRuntimeMs: 10_000, constraints: { outputTokens } } as unknown as OrchTask,
      { event: (type, detail) => events.push(`${type}: ${detail}`), session: () => {}, output: () => {} });
    return { ...(await session.done), events };
  };
  return { db, registry, store, adapter, calls, connect, run, close: () => { registry.close(); } };
}
const GROQ = "groq/openai/gpt-oss-120b";

test("FM-09 free-tier connection: no billing opt-in, device cannot authorize, consent off refuses", async () => {
  const f = fixture();
  try {
    await f.connect("groq");
    const views = f.registry.views();
    const row = views.find((r) => r.id === "groq:api_key:default")!;
    assert.equal(row.billing, "free_tier");
    assert.equal(row.consent.billingOptIn, false);
    const advice = (origin: "workstation" | "device") => evaluateDispatch({ kind: "advice", provider: "freemesh", model: GROQ, projectId: null, origin, route: null }, views, DEFAULT_ROUTING_POLICY, { requestsToday: {}, usdToday: {} });
    assert.equal(advice("workstation").ok, true);
    assert.equal(advice("device").ok, false, "a paired device never authorizes cloud dispatch");
    assert.ok(await f.registry.inferenceKey("groq:api_key:default"));
    await f.registry.command("connections.consent.set", { id: "groq:api_key:default", consent: { allowTasks: false, billingOptIn: false, strictBudget: true, projects: "all", maxRequestsPerDay: null, maxUsdPerDay: null } }, "workstation");
    await assert.rejects(f.registry.inferenceKey("groq:api_key:default"), /not approved/);
    assert.match(f.adapter.exclusion(GROQ)!, /Allow Bunny to send Tasks/);
  } finally { f.close(); }
});

test("FM-10 attestation is owner-bound to the key epoch; rotating the key revokes it", async () => {
  const f = fixture();
  try {
    await f.connect("groq");
    assert.match(f.adapter.exclusion(GROQ)!, /has not confirmed/);
    assert.throws(() => f.adapter.attest({ vendor: "groq", nonCommercial: true }), /Confirm explicitly/);
    f.adapter.attest({ vendor: "groq", nonCommercial: true, confirm: true });
    assert.equal(f.adapter.exclusion(GROQ), null);
    await f.connect("groq"); // new key => new epoch
    assert.match(f.adapter.exclusion(GROQ)!, /has not confirmed/);
  } finally { f.close(); }
});

test("FM-11 dispatch sends only the documented free upstream model, records usage and live headers", async () => {
  const f = fixture({ reply: (c) => c.url.endsWith("/models") ? Response.json({ data: [] })
    : new Response(JSON.stringify({ model: c.model, choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } }),
      { headers: { "content-type": "application/json", "x-ratelimit-remaining-requests": "999", "x-ratelimit-reset-requests": "1m" } }) });
  try {
    await f.connect("groq"); f.adapter.attest({ vendor: "groq", nonCommercial: true, confirm: true });
    const r = await f.run(GROQ);
    assert.equal(r.ok, true);
    const sent = f.calls.filter((c) => c.url.endsWith("/chat/completions"));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, "https://api.groq.com/openai/v1/chat/completions");
    assert.equal(sent[0].model, "openai/gpt-oss-120b");
    assert.match(sent[0].auth!, /^Bearer FIXTURE_GROQ_KEY/);
    assert.equal(f.store.state(GROQ).live.remainingRequests, 999);
    assert.equal(f.store.totals(Date.now()).requestsToday, 1);
    assert.equal(f.adapter.view().totals.usd, 0);
    // An undocumented model is refused before anything is sent.
    const before = f.calls.length;
    const bad = await f.run("groq/llama-3.3-70b-versatile");
    assert.equal(bad.ok, false); assert.equal((bad as { dispatched?: boolean }).dispatched, false);
    assert.equal(f.calls.length, before);
  } finally { f.close(); }
});

test("FM-12 concurrency: 60 simultaneous requests never oversubscribe the published windows", async () => {
  const f = fixture();
  try {
    await f.connect("groq"); f.adapter.attest({ vendor: "groq", nonCommercial: true, confirm: true });
    f.store.configure({ vendorConcurrency: 4 });
    const results = await Promise.all(Array.from({ length: 60 }, () => f.run(GROQ, "x".repeat(40), 8)));
    const sent = f.calls.filter((c) => c.url.endsWith("/chat/completions")).length;
    const ok = results.filter((r) => r.ok).length;
    assert.equal(sent, ok, "every provider call is a reserved, successful request");
    const use = f.store.use("groq", GROQ, Date.now(), null);
    assert.ok(use.minuteRequests <= 30, `rpm ${use.minuteRequests}`);
    assert.ok(use.minuteTokens <= 8000, `tpm ${use.minuteTokens}`);
    assert.ok(ok > 0 && ok < 60);
    assert.ok(results.filter((r) => !r.ok).every((r) => /allowance|reserved|left|queue full/.test(String((r as { error?: string }).error))));
  } finally { f.close(); }
});

test("FM-13 provider exhaustion (429 + Retry-After) cools down; 402 disables the vendor until re-attested; 401 revokes", async () => {
  let status = 429;
  const f = fixture({ reply: (c) => c.url.endsWith("/models") ? Response.json({ data: [{ id: "openai/gpt-oss-120b" }] }) : new Response("{}", { status, headers: { "retry-after": "30" } }) });
  try {
    await f.connect("groq"); f.adapter.attest({ vendor: "groq", nonCommercial: true, confirm: true });
    const r = await f.run(GROQ);
    assert.equal(r.ok, false);
    assert.ok(r.events.some((e) => e.startsWith("provider.rate_limited")));
    assert.match(f.adapter.exclusion(GROQ)!, /rate limited until/);
    assert.ok(f.store.state(GROQ).cooldownUntil >= Date.now() + 29_000, "Retry-After is a floor");
    f.store.patch(GROQ, (s) => ({ ...s, cooldownUntil: 0 }));
    status = 402;
    await f.run(GROQ);
    assert.match(f.adapter.exclusion(GROQ)!, /402/);
    assert.match(f.adapter.exclusion("groq/openai/gpt-oss-20b") ?? "", /402/, "the whole vendor stops, not just one model");
    f.adapter.attest({ vendor: "groq", nonCommercial: true, confirm: true });
    assert.equal(f.adapter.exclusion(GROQ), null, "only a fresh owner confirmation clears a billing stop");
    status = 401;
    await f.run(GROQ);
    assert.match(f.adapter.exclusion(GROQ)!, /rejected|401/);
    // The view is projected to paired phones: it must never carry account identity or key wording.
    const text = JSON.stringify(f.adapter.view());
    for (const forbidden of ["connectionId", "accountFingerprint", "maskedIdentity", "credential", "ciphertext", "FIXTURE_GROQ_KEY"]) assert.ok(!text.includes(forbidden), forbidden);
  } finally { f.close(); }
});

test("FM-14 network failure is uncertain: the reservation stays counted and nothing is retried inside the adapter", async () => {
  const f = fixture({ reply: (c) => { if (c.url.endsWith("/models")) return Response.json({ data: [] }); throw new TypeError("network down"); } });
  try {
    await f.connect("groq"); f.adapter.attest({ vendor: "groq", nonCommercial: true, confirm: true });
    const r = await f.run(GROQ);
    assert.equal(r.ok, false);
    assert.equal(f.calls.filter((c) => c.url.endsWith("/chat/completions")).length, 1, "exactly one attempt");
    const row = f.db.db.prepare("SELECT outcome FROM freemesh_usage").get() as { outcome: string };
    assert.equal(row.outcome, "uncertain");
    assert.equal(f.store.use("groq", GROQ, Date.now(), null).dayRequests, 1);
  } finally { f.close(); }
});

test("FM-15 changed catalogue: a model removed from the live list or refused with 403 drops out", async () => {
  let list = [{ id: "openai/gpt-oss-120b" }];
  const f = fixture({ reply: (c) => c.url.endsWith("/models") ? Response.json({ data: list }) : new Response("{}", { status: 403 }) });
  try {
    await f.connect("groq"); f.adapter.attest({ vendor: "groq", nonCommercial: true, confirm: true });
    await f.adapter.discover();
    assert.equal(f.adapter.exclusion(GROQ), null);
    list = [];
    await f.adapter.discover();
    assert.match(f.adapter.exclusion(GROQ)!, /current model list/);
    list = [{ id: "openai/gpt-oss-120b" }];
    await f.adapter.discover();
    await f.run(GROQ);
    assert.match(f.adapter.exclusion(GROQ)!, /HTTP 403/);
  } finally { f.close(); }
});

test("FM-16 accounting persists across a Host restart; pending becomes unknown_restart and still counts", () => {
  const dir = mkdtempSync(join(tmpdir(), "freemesh-"));
  try {
    const path = join(dir, "host.db");
    let db = new HostDatabase(path);
    let store = new FreeMeshStore(db);
    const limits = { rpm: 30, rpd: 2, tpm: null, tpd: null, rpMonth: null, unitsPerDay: null };
    const now = Date.now();
    store.reserve("groq", GROQ, limits, 10, 0, now);
    store.reserve("groq", GROQ, limits, 10, 0, now + 1);
    db.db.close();
    db = new HostDatabase(path);
    store = new FreeMeshStore(db);
    assert.equal((db.db.prepare("SELECT COUNT(*) AS n FROM freemesh_usage WHERE outcome='unknown_restart'").get() as { n: number }).n, 2);
    assert.throws(() => store.reserve("groq", GROQ, limits, 10, 0, now + 2), /Daily request allowance/);
    db.db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("FM-17b a loopback runtime that lists cloud-proxied models never presents them as local", async () => {
  const f = fixture({ reply: (c) => c.url.endsWith("/models") ? Response.json({ data: [{ id: "gpt-oss:120b-cloud" }, { id: "deepseek-v4.1-flash:cloud" }, { id: "qwen2.5:1.5b" }] }) : new Response("{}", { status: 500 }) });
  try {
    f.store.configure({ localRuntimes: [{ id: "ollama", kind: "other", baseUrl: "http://127.0.0.1:11434/v1" }] });
    await f.adapter.discover();
    assert.deepEqual(f.adapter.endpoints().map((e) => e.model), ["local/ollama/qwen2.5:1.5b"]);
    assert.match(f.adapter.exclusion("local/ollama/gpt-oss:120b-cloud")!, /cloud model behind a local runtime/);
  } finally { f.close(); }
});

test("FM-17 verified local fallback: a loopback runtime is listed, dispatched without a key, and shown as LOCAL", async () => {
  const f = fixture({ reply: (c) => c.url === "http://127.0.0.1:8080/v1/models" ? Response.json({ data: [{ id: "qwen3-8b.gguf" }] })
    : c.url === "http://127.0.0.1:8080/v1/chat/completions" ? Response.json({ model: c.model, choices: [{ message: { content: "local ok" }, finish_reason: "stop" }] })
    : new Response("{}", { status: 500 }) });
  try {
    f.store.configure({ localRuntimes: [{ id: "llama", kind: "llamacpp", baseUrl: "http://127.0.0.1:8080/v1" }] });
    await f.adapter.discover();
    const model = "local/llama/qwen3-8b.gguf";
    assert.equal(f.adapter.exclusion(model), null);
    const r = await f.run(model);
    assert.equal(r.ok, true);
    assert.equal(f.calls.find((c) => c.url.endsWith("/chat/completions"))!.auth, null, "no credential leaves for a local runtime");
    const view = f.adapter.view();
    assert.equal(view.endpoints.find((e) => e.model === model)!.zeroCost, "LOCAL");
    assert.equal(view.localFallback, "ready");
    assert.equal(f.registry.views().find((r) => r.id === "localruntime:local_runtime:default")!.tool, "ready");
    assert.deepEqual(evaluateDispatch({ kind: "advice", provider: "freemesh", model, projectId: null, origin: "device", route: null }, f.registry.views(), DEFAULT_ROUTING_POLICY, { requestsToday: {}, usdToday: {} }).ok, true, "local work stays allowed for a device");
  } finally { f.close(); }
});

// ------------------------------------------------------------------ BunnyRouter AUTO_FREE ----

const now = Date.now();
const live = (id: ProviderId): ProviderLive => ({ ...providerBase(id), installed: true, authenticated: true, authenticatedState: "authenticated", availability: "ready", capabilities: ["text"], probedAt: now });
const rec = (provider: ProviderId, model: string, local: boolean): ModelCapabilityRecord => ({ provider, model, local, toolCalling: false, vision: false, embedding: false, contextWindow: 131072, isDefault: false, source: "fixture", probedAt: now, evidence: [] } as unknown as ModelCapabilityRecord);
function routeInput(priority: CandidateInput["priority"], zeroCost: CandidateInput["zeroCost"]): CandidateInput {
  return {
    providers: [live("codex"), live("claude"), live("ollama"), live("openrouter"), live("freemesh")],
    modelSnapshot: { providers: [
      { provider: "codex", probedThisRun: true, probedAt: now, models: [rec("codex", "gpt-5.3", false)] },
      { provider: "ollama", probedThisRun: true, probedAt: now, models: [rec("ollama", "qwen3:8b", true), rec("ollama", "big:cloud", false)] },
      { provider: "openrouter", probedThisRun: true, probedAt: now, models: [rec("openrouter", "paid/model", false), rec("openrouter", "some/model:free", false)] },
      { provider: "freemesh", probedThisRun: true, probedAt: now, models: [rec("freemesh", GROQ, false), rec("freemesh", "cohere/command-a-03-2025", false)] },
    ] },
    usage: { providers: [] },
    requirements: classifyRequirements({ prompt: "Summarize this paragraph in two sentences.", mode: "balanced" }),
    constraints: {}, override: "auto", mode: "balanced", priority, zeroCost,
  };
}
const gate = (provider: ProviderId, model: string | null) =>
  provider === "freemesh" ? (model === GROQ ? null : "Cohere: not permitted") : provider === "openrouter" ? (model?.endsWith(":free") ? null : "OpenRouter: priced") : `${provider}: not verified`;

test("FM-18 AUTO_FREE adversarial: paid, plan-metered and cloud-Ollama candidates are never eligible", () => {
  const candidates = buildCandidates(routeInput("auto_free", gate));
  const eligible = candidates.filter((c) => c.eligibility === "eligible").map((c) => `${c.provider_id}:${c.model_id}`).sort();
  assert.deepEqual(eligible, ["freemesh:groq/openai/gpt-oss-120b", "ollama:qwen3:8b", "openrouter:some/model:free"]);
  for (const c of candidates.filter((x) => x.eligibility === "excluded")) assert.ok(c.exclusion_reasons.some((r) => r.startsWith("AUTO_FREE")), `${c.provider_id}:${c.model_id}`);
  // No zeroCost gate supplied: every non-local candidate fails closed.
  const strict = buildCandidates(routeInput("auto_free", undefined)).filter((c) => c.eligibility === "eligible");
  assert.deepEqual(strict.map((c) => c.model_id), ["qwen3:8b"]);
  // Other priorities are unchanged by FreeMesh.
  assert.ok(buildCandidates(routeInput("balanced", gate)).some((c) => c.provider_id === "codex" && c.eligibility === "eligible"));
});

test("FM-19 AUTO_FREE with every cloud tier exhausted falls back to local, then to an explicit no-candidate state", () => {
  const exhausted = (provider: ProviderId) => `${provider}: quota reserved`;
  const sel = selectRoutingCandidate({ candidates: buildCandidates(routeInput("auto_free", exhausted)), requirements: routeInput("auto_free", exhausted).requirements });
  assert.equal(sel.selected?.provider_id, "ollama");
  const noLocal = routeInput("auto_free", exhausted);
  noLocal.providers = noLocal.providers.filter((p) => p.id !== "ollama");
  const none = selectRoutingCandidate({ candidates: buildCandidates(noLocal), requirements: noLocal.requirements });
  assert.equal(none.selected, null);
});

test("FM-20 freemesh candidates carry the measured FreeMesh score component", () => {
  const input = { ...routeInput("auto_free", gate), freeMesh: () => ({ points: 3.5, detail: "FreeMesh measured: test." }) };
  const c = buildCandidates(input).find((x) => x.model_id === GROQ)!;
  assert.equal(c.score_components!.find((s) => s.name === "freemesh")!.points, 3.5);
});
