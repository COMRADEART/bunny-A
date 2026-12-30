/**
 * BunnyRouter FreeMesh, Host side: persistent quota ledger, owner attestations, endpoint state, and the "freemesh"
 * execution adapter. Selection stays in BunnyRouter (routing.server.ts); this adapter only executes the model the
 * router chose, after re-checking zero-cost eligibility and reserving quota in one SQLite transaction.
 *
 * Stored: counts, timings, outcomes and provider-reported limits. Never prompts, outputs or credentials.
 */
import type { HostDatabase } from "./persistence.server.ts";
import type { AdapterHooks, ProviderAdapter, RunningSession } from "./contracts.ts";
import type { OrchTask, ProviderLive } from "../orch/types.ts";
import type { ModelCapabilityRecord } from "./model-capability.server.ts";
import { isRemoteModelName, type ConnectionView } from "./connections.ts";
import { FEATURES, providerBase } from "./adapters.server.ts";
import { AdmissionQueue } from "./ma4/adapter.server.ts";
import { CompatibleProvider, InferenceError, retryDelay } from "./ma4/transport.server.ts";
import {
  FREEMESH_EXCLUDED, FREEMESH_REGISTRY, FREEMESH_REGISTRY_VERSION, FREEMESH_EVIDENCE_MAX_AGE_MS,
  effectiveLimits, evidenceAge, freeEligibility, freeModel, limitsFor, meshModelId, meshScore, parseMeshModel, parseRateHeaders,
  quotaHeadroom, quotaVerdict, unitsFor, vendorEntry,
  type Attestation, type EndpointState, type FreeVendor, type Limits, type MeshScore, type VendorEntry, type WindowUse,
} from "./freemesh.ts";

export type LocalRuntime = { id: string; kind: "llamacpp" | "openvino" | "other"; baseUrl: string };
export type FreeMeshConfig = {
  version: 1;
  cloudflareAccountId: string | null;
  localRuntimes: LocalRuntime[];
  /** Concurrent in-flight requests per vendor (and per local runtime). */
  vendorConcurrency: number;
  /** Owner re-verification of a vendor's official pricing pages (epoch ms). Extends evidence freshness. */
  reverified: Partial<Record<FreeVendor, number>>;
};
/**
 * First launch of a new Host: start in AUTO_FREE, so nothing paid or plan-metered can run before the owner chooses.
 * Any sign of an existing Host (a Task, a saved routing priority, an onboarding record) leaves it untouched.
 */
export function seedZeroCostFirstRun(db: HostDatabase): boolean {
  db.db.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)");
  const used = db.db.prepare("SELECT 1 FROM settings WHERE key IN ('routing_priority','guided_onboarding_v1') UNION ALL SELECT 1 FROM tasks LIMIT 1").get();
  if (used) return false;
  db.db.prepare("INSERT INTO settings(key,value) VALUES('routing_priority','auto_free')").run();
  return true;
}

export const DEFAULT_FREEMESH_CONFIG: FreeMeshConfig = { version: 1, cloudflareAccountId: null, localRuntimes: [], vendorConcurrency: 1, reverified: {} };
const VENDORS: FreeVendor[] = ["groq", "google", "cloudflare", "cohere"];
const LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{2,5}(?:\/[A-Za-z0-9._~/-]*)?$/;

export function validateFreeMeshConfig(raw: unknown, current: FreeMeshConfig = DEFAULT_FREEMESH_CONFIG): FreeMeshConfig {
  if (!raw || typeof raw !== "object") throw new Error("FreeMesh settings must be an object.");
  const r = raw as Partial<FreeMeshConfig>;
  const next: FreeMeshConfig = structuredClone(current);
  if (r.cloudflareAccountId !== undefined) {
    if (r.cloudflareAccountId !== null && (typeof r.cloudflareAccountId !== "string" || !/^[a-f0-9]{32}$/.test(r.cloudflareAccountId))) throw new Error("A Cloudflare account id is 32 lowercase hex characters.");
    next.cloudflareAccountId = r.cloudflareAccountId;
  }
  if (r.vendorConcurrency !== undefined) {
    if (!Number.isInteger(r.vendorConcurrency) || r.vendorConcurrency < 1 || r.vendorConcurrency > 4) throw new Error("Per-provider concurrency must be 1 to 4.");
    next.vendorConcurrency = r.vendorConcurrency;
  }
  if (r.localRuntimes !== undefined) {
    if (!Array.isArray(r.localRuntimes) || r.localRuntimes.length > 4) throw new Error("Up to four local runtimes.");
    const ids = new Set<string>();
    next.localRuntimes = r.localRuntimes.map((x) => {
      const rt = x as LocalRuntime;
      if (!rt || typeof rt.id !== "string" || !/^[a-z0-9-]{1,32}$/.test(rt.id) || ids.has(rt.id)) throw new Error("Each runtime needs a unique short id (a-z, 0-9, -).");
      if (!["llamacpp", "openvino", "other"].includes(rt.kind)) throw new Error("Runtime kind must be llamacpp, openvino or other.");
      if (typeof rt.baseUrl !== "string" || !LOOPBACK.test(rt.baseUrl)) throw new Error("A local runtime must be an http loopback URL such as http://127.0.0.1:8080/v1.");
      ids.add(rt.id);
      return { id: rt.id, kind: rt.kind, baseUrl: rt.baseUrl.replace(/\/$/, "") };
    });
  }
  if (r.reverified !== undefined) throw new Error("Re-verification is recorded with freemesh.reverify.");
  return next;
}

const emptyState = (): EndpointState => ({ cooldownUntil: 0, disabled: null, listed: null, lastProbeAt: null, live: { remainingRequests: null, remainingTokens: null, resetRequestsAt: null, resetTokensAt: null, observedAt: null } });

/** Additive Host-owned tables. Reservations are never refunded: a failed or uncertain request still spent quota. */
export class FreeMeshStore {
  db: HostDatabase;
  constructor(db: HostDatabase) {
    this.db = db;
    db.db.exec(`CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS freemesh_usage(id INTEGER PRIMARY KEY,at INTEGER NOT NULL,vendor TEXT NOT NULL,model TEXT NOT NULL,tokens INTEGER NOT NULL,units INTEGER NOT NULL,outcome TEXT NOT NULL,input_tokens INTEGER,output_tokens INTEGER,latency_ms INTEGER);
      CREATE INDEX IF NOT EXISTS freemesh_usage_model_at ON freemesh_usage(model,at);
      CREATE INDEX IF NOT EXISTS freemesh_usage_vendor_at ON freemesh_usage(vendor,at);
      CREATE TABLE IF NOT EXISTS freemesh_state(model TEXT PRIMARY KEY,record TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS freemesh_attestations(vendor TEXT PRIMARY KEY,record TEXT NOT NULL);`);
    // A Host restart cannot know whether a pending request reached the provider: it stays counted.
    db.db.prepare("UPDATE freemesh_usage SET outcome='unknown_restart' WHERE outcome='pending'").run();
  }
  private setting(key: string): string | null {
    return (this.db.db.prepare("SELECT value FROM settings WHERE key=?").get(key) as { value: string } | undefined)?.value ?? null;
  }
  private put(key: string, value: string) {
    this.db.db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }
  config(): FreeMeshConfig {
    try {
      const raw = this.setting("freemesh_config_v1");
      if (!raw) return structuredClone(DEFAULT_FREEMESH_CONFIG);
      const parsed = JSON.parse(raw) as FreeMeshConfig;
      const { reverified, ...rest } = parsed;
      const valid = validateFreeMeshConfig(rest);
      for (const v of VENDORS) if (Number.isSafeInteger(reverified?.[v])) valid.reverified[v] = reverified[v];
      return valid;
    } catch { return structuredClone(DEFAULT_FREEMESH_CONFIG); } // Corruption never grants authority.
  }
  configure(raw: unknown): FreeMeshConfig {
    const next = validateFreeMeshConfig(raw, this.config());
    this.put("freemesh_config_v1", JSON.stringify(next));
    return next;
  }
  reverify(vendor: FreeVendor, now: number) {
    const c = this.config(); c.reverified[vendor] = now;
    this.put("freemesh_config_v1", JSON.stringify(c));
  }
  attestation(vendor: FreeVendor): Attestation | null {
    const row = this.db.db.prepare("SELECT record FROM freemesh_attestations WHERE vendor=?").get(vendor) as { record: string } | undefined;
    if (!row) return null;
    try {
      const a = JSON.parse(row.record) as Attestation;
      return a.vendor === vendor && Number.isSafeInteger(a.epoch) && a.attestedBy === "workstation" ? a : null;
    } catch { return null; }
  }
  attest(a: Attestation) {
    this.db.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.db.prepare("INSERT INTO freemesh_attestations(vendor,record) VALUES(?,?) ON CONFLICT(vendor) DO UPDATE SET record=excluded.record").run(a.vendor, JSON.stringify(a));
      this.db.db.prepare("DELETE FROM settings WHERE key=?").run(`freemesh_stop_${a.vendor}`);
      // A fresh attestation is the only thing that clears a billing/credential stop for that vendor.
      for (const row of this.db.db.prepare("SELECT model,record FROM freemesh_state WHERE model LIKE ?").all(`${a.vendor}/%`) as { model: string; record: string }[]) {
        const s = { ...emptyState(), ...(JSON.parse(row.record) as EndpointState), disabled: null };
        this.db.db.prepare("UPDATE freemesh_state SET record=? WHERE model=?").run(JSON.stringify(s), row.model);
      }
      this.db.db.exec("COMMIT");
    } catch (e) { if (this.db.db.isTransaction) this.db.db.exec("ROLLBACK"); throw e; }
  }
  revoke(vendor: FreeVendor) { this.db.db.prepare("DELETE FROM freemesh_attestations WHERE vendor=?").run(vendor); }
  state(model: string): EndpointState {
    const row = this.db.db.prepare("SELECT record FROM freemesh_state WHERE model=?").get(model) as { record: string } | undefined;
    if (!row) return emptyState();
    try { return { ...emptyState(), ...(JSON.parse(row.record) as EndpointState) }; } catch { return { ...emptyState(), disabled: "FreeMesh state was unreadable; re-confirm the account." }; }
  }
  patch(model: string, change: (s: EndpointState) => EndpointState) {
    const next = change(this.state(model));
    this.db.db.prepare("INSERT INTO freemesh_state(model,record) VALUES(?,?) ON CONFLICT(model) DO UPDATE SET record=excluded.record").run(model, JSON.stringify(next));
  }
  states(): Map<string, EndpointState> {
    const map = new Map<string, EndpointState>();
    for (const row of this.db.db.prepare("SELECT model FROM freemesh_state").all() as { model: string }[]) map.set(row.model, this.state(row.model));
    return map;
  }
  /** Vendor-wide stop (billing or credential signal): covers every model, including ones never used yet. */
  disableVendor(vendor: FreeVendor, reason: string) { this.put(`freemesh_stop_${vendor}`, reason); }
  vendorStop(vendor: FreeVendor): string | null { return this.setting(`freemesh_stop_${vendor}`); }
  use(vendor: string, model: string, now: number, observedAt: number | null): WindowUse {
    const q = (sql: string, ...args: (string | number)[]) => this.db.db.prepare(sql).get(...args) as { n: number; tokens: number; units: number };
    const sum = "SELECT COUNT(*) AS n,COALESCE(SUM(tokens),0) AS tokens,COALESCE(SUM(units),0) AS units FROM freemesh_usage";
    const minute = q(`${sum} WHERE model=? AND at>?`, model, now - 60_000);
    const day = q(`${sum} WHERE model=? AND at>?`, model, now - 86_400_000);
    const vendorDay = q(`${sum} WHERE vendor=? AND at>?`, vendor, now - 86_400_000);
    const month = q(`${sum} WHERE vendor=? AND at>?`, vendor, now - 30 * 86_400_000);
    const since = observedAt === null ? { n: 0 } : q(`${sum} WHERE model=? AND at>?`, model, observedAt);
    return { minuteRequests: minute.n, minuteTokens: minute.tokens, dayRequests: day.n, dayTokens: day.tokens, dayUnits: vendorDay.units, monthRequests: month.n, requestsSinceObservation: since.n };
  }
  /** One IMMEDIATE transaction: concurrent requests (and other Host processes) can never oversubscribe a window. */
  reserve(vendor: string, model: string, limits: Limits, tokens: number, units: number, now: number): number {
    if (!Number.isSafeInteger(tokens) || tokens <= 0 || !Number.isSafeInteger(units) || units < 0) throw new Error("Invalid FreeMesh reservation.");
    this.db.db.exec("BEGIN IMMEDIATE");
    try {
      const s = this.state(model);
      const refusal = quotaVerdict(limits, this.use(vendor, model, now, s.live.observedAt), { tokens, units }, s.live, now);
      if (refusal) throw new Error(`quota_reserved: ${refusal}`);
      const result = this.db.db.prepare("INSERT INTO freemesh_usage(at,vendor,model,tokens,units,outcome) VALUES(?,?,?,?,?,'pending')").run(now, vendor, model, tokens, units);
      this.db.db.exec("COMMIT");
      return Number(result.lastInsertRowid);
    } catch (e) { if (this.db.db.isTransaction) this.db.db.exec("ROLLBACK"); throw e; }
  }
  settle(id: number, outcome: "completed" | "failed" | "uncertain", input: number | null, output: number | null, latencyMs: number | null) {
    this.db.db.prepare("UPDATE freemesh_usage SET outcome=?,input_tokens=?,output_tokens=?,latency_ms=? WHERE id=? AND outcome='pending'").run(outcome, input, output, latencyMs, id);
  }
  stats(model: string, now: number): { ok: number; failed: number; medianLatencyMs: number | null } {
    const rows = this.db.db.prepare("SELECT outcome,latency_ms FROM freemesh_usage WHERE model=? AND at>? AND outcome IN ('completed','failed') ORDER BY at DESC LIMIT 200").all(model, now - 7 * 86_400_000) as { outcome: string; latency_ms: number | null }[];
    const lat = rows.filter((r) => r.outcome === "completed" && r.latency_ms !== null).map((r) => r.latency_ms!).slice(0, 50).sort((a, b) => a - b);
    return { ok: rows.filter((r) => r.outcome === "completed").length, failed: rows.filter((r) => r.outcome === "failed").length, medianLatencyMs: lat.length ? lat[Math.floor(lat.length / 2)] : null };
  }
  totals(now: number): { requestsToday: number; tokensToday: number; pending: number } {
    const r = this.db.db.prepare("SELECT COUNT(*) AS n,COALESCE(SUM(COALESCE(input_tokens,0)+COALESCE(output_tokens,0)),0) AS t,SUM(outcome='pending') AS p FROM freemesh_usage WHERE at>?").get(now - 86_400_000) as { n: number; t: number; p: number | null };
    return { requestsToday: r.n, tokensToday: r.t, pending: r.p ?? 0 };
  }
}

export type FreeMeshEndpointView = {
  model: string; vendor: string; upstream: string; name: string;
  /** VERIFIED_FREE (eligible now), LOCAL (on this PC), or BLOCKED with the fail-closed reason. */
  zeroCost: "VERIFIED_FREE" | "LOCAL" | "BLOCKED";
  reason: string | null;
  quota: { headroom: number | null; requestsToday: number; dailyLimit: number | null; dailyLimitSource: "published" | "bunny_ceiling" | "none"; providerRemaining: number | null; resetAt: number | null };
  cooldownUntil: number | null;
  stats: { ok: number; failed: number; medianLatencyMs: number | null };
  lastProbeAt: number | null;
};
export type FreeMeshView = {
  schema: "bunny-a.freemesh.v1";
  registryVersion: string;
  vendors: { vendor: FreeVendor; name: string; connected: boolean; attested: boolean; evidenceCheckedAt: string; evidenceStale: boolean; reverifiedAt: number | null; attestation: string; trainsOnFreeData: boolean | null; commercialUse: boolean | null; commercialNote: string; retention: string; atLimit: string; billableWhen: string; sources: readonly string[]; keyUrl: string }[];
  localRuntimes: { id: string; kind: string; baseUrl: string; reachable: boolean | null; models: number; lastProbeAt: number | null }[];
  endpoints: FreeMeshEndpointView[];
  excluded: typeof FREEMESH_EXCLUDED;
  /** usd is 0 by construction (only verified-free endpoints are dispatched); provider invoices are not read by Bunny. */
  totals: { requestsToday: number; tokensToday: number; pending: number; usd: 0; usdBasis: string };
  localFallback: "ready" | "unavailable";
  config: { cloudflareAccountId: string | null; vendorConcurrency: number };
};

type Endpoint = { model: string; vendor: FreeVendor | "local"; upstream: string; entry: VendorEntry | null; runtime: LocalRuntime | null };

export type FreeMeshSeams = {
  connections: () => readonly ConnectionView[];
  key: (connectionId: string) => Promise<string>;
  observeLocal?: (ready: boolean, detail: string) => void;
  /** Ollama local models count as local fallback in the view. */
  ollamaLocalReady?: () => boolean;
  fetcher?: typeof fetch;
  now?: () => number;
};

const connectionIdFor = (entry: VendorEntry) => `${entry.catalog}:api_key:default`;

export class FreeMeshAdapter implements ProviderAdapter {
  id = "freemesh" as const;
  store: FreeMeshStore;
  private seams: FreeMeshSeams;
  private queues = new Map<string, AdmissionQueue>();
  /** Local runtime discovery is in memory: models re-listed each probe, never assumed between Host runs. */
  private localModels = new Map<string, { reachable: boolean; models: string[]; at: number }>();
  constructor(store: FreeMeshStore, seams: FreeMeshSeams) { this.store = store; this.seams = seams; }
  private now() { return this.seams.now?.() ?? Date.now(); }
  capabilities() { return FEATURES.freemesh; }
  private connection(entry: VendorEntry): ConnectionView | null { return this.seams.connections().find((r) => r.id === connectionIdFor(entry)) ?? null; }
  private connectionFacts(entry: VendorEntry) {
    const row = this.connection(entry);
    if (!row) return null;
    const usable = row.lifecycle === "active" && row.session === "signed_in" && !!row.accountFingerprint && row.consent.allowTasks
      && !["exhausted", "rate_limited", "billing_problem", "not_entitled"].includes(row.entitlement);
    const reason = usable ? null : row.lifecycle !== "active" ? `${entry.name}: connection is ${row.lifecycle}.`
      : !row.accountFingerprint ? `${entry.name}: save an API key in Connected Accounts.`
      : row.session !== "signed_in" ? `${entry.name}: check the key in Connected Accounts (metadata check, no inference).`
      : !row.consent.allowTasks ? `${entry.name}: "Allow Bunny to send Tasks" is off.` : `${entry.name}: provider reports no usable entitlement.`;
    return { epoch: row.epoch, usable, reason };
  }
  private baseUrl(entry: VendorEntry): string | null {
    if (!entry.baseUrl.includes("{account}")) return entry.baseUrl;
    const account = this.store.config().cloudflareAccountId;
    return account ? entry.baseUrl.replace("{account}", account) : null;
  }
  /** Every endpoint FreeMesh knows: documented free models for vendors with a saved key, plus listed local models. */
  endpoints(): Endpoint[] {
    const out: Endpoint[] = [];
    const states = this.store.states();
    for (const entry of FREEMESH_REGISTRY) {
      if (!this.connection(entry)?.accountFingerprint) continue;
      const seen = new Set<string>();
      for (const m of entry.models) {
        if (m.pattern) continue;
        seen.add(m.id); out.push({ model: meshModelId(entry.vendor, m.id), vendor: entry.vendor, upstream: m.id, entry, runtime: null });
      }
      // Pattern families appear only once the provider's live list confirmed a matching id.
      for (const [model, s] of states) {
        const parsed = parseMeshModel(model);
        if (parsed?.vendor === entry.vendor && s.listed === true && !seen.has(parsed.upstream) && freeModel(entry, parsed.upstream)) {
          seen.add(parsed.upstream); out.push({ model, vendor: entry.vendor, upstream: parsed.upstream, entry, runtime: null });
        }
      }
    }
    for (const runtime of this.store.config().localRuntimes)
      for (const upstream of this.localModels.get(runtime.id)?.models ?? [])
        out.push({ model: meshModelId("local", upstream, runtime.id), vendor: "local", upstream, entry: null, runtime });
    return out;
  }
  private endpoint(model: string): Endpoint | null {
    const parsed = parseMeshModel(model);
    if (!parsed) return null;
    if (parsed.vendor === "local") {
      const runtime = this.store.config().localRuntimes.find((r) => r.id === parsed.runtime) ?? null;
      return runtime ? { model, vendor: "local", upstream: parsed.upstream, entry: null, runtime } : null;
    }
    const entry = vendorEntry(parsed.vendor);
    return entry ? { model, vendor: parsed.vendor, upstream: parsed.upstream, entry, runtime: null } : null;
  }
  /** null = dispatchable at zero cost right now (eligibility AND one request of quota). Fail closed otherwise. */
  exclusion(model: string | null, now = this.now()): string | null {
    const ep = model ? this.endpoint(model) : null;
    if (!ep) return "FreeMesh: unknown or unparseable model.";
    if (ep.runtime) {
      const local = this.localModels.get(ep.runtime.id);
      if (!local?.reachable) return `Local runtime ${ep.runtime.id} is not reachable; probe it first.`;
      if (isRemoteModelName(ep.upstream)) return `${ep.upstream} is a cloud model behind a local runtime; it is not local and not verified free.`;
      if (!local.models.includes(ep.upstream)) return `Local runtime ${ep.runtime.id} does not list ${ep.upstream}.`;
      return null;
    }
    const entry = ep.entry!;
    if (!this.baseUrl(entry)) return `${entry.name}: set the Cloudflare account id in FreeMesh.`;
    const stop = this.store.vendorStop(entry.vendor);
    if (stop) return stop;
    const state = this.store.state(ep.model);
    const reason = freeEligibility({ entry, upstream: ep.upstream, now, connection: this.connectionFacts(entry), attestation: this.store.attestation(entry.vendor), reverifiedAt: this.store.config().reverified[entry.vendor] ?? null, state });
    if (reason) return reason;
    const model_ = freeModel(entry, ep.upstream)!;
    return quotaVerdict(limitsFor(entry, model_), this.store.use(entry.vendor, ep.model, now, state.live.observedAt), { tokens: 1, units: unitsFor(model_, 1, 1) }, state.live, now);
  }
  score(model: string | null, now = this.now()): MeshScore | null {
    const ep = model ? this.endpoint(model) : null;
    if (!ep) return null;
    const stats = this.store.stats(ep.model, now);
    if (ep.runtime) return meshScore(null, stats);
    const m = freeModel(ep.entry!, ep.upstream);
    if (!m) return null;
    return meshScore(quotaHeadroom(effectiveLimits(limitsFor(ep.entry!, m)), this.store.use(ep.entry!.vendor, ep.model, now, null)), stats);
  }
  modelRecords(): ModelCapabilityRecord[] {
    const now = this.now();
    return this.endpoints().map((ep) => {
      const m = ep.entry ? freeModel(ep.entry, ep.upstream) : null;
      return { provider: this.id, model: ep.model, contextWindow: m?.context ?? null, toolCalling: false, vision: false, embedding: false, isDefault: false,
        local: ep.vendor === "local", structuredOutput: m?.structured ?? null, outputTokens: m?.maxOutput ?? null, languages: [],
        source: ep.entry ? `FreeMesh registry ${FREEMESH_REGISTRY_VERSION} (documented free tier; capabilities UNKNOWN unless documented)` : `Listed by local runtime ${ep.runtime!.id}`,
        probedAt: ep.runtime ? (this.localModels.get(ep.runtime.id)?.at ?? now) : (this.store.state(ep.model).lastProbeAt ?? Date.parse(ep.entry!.checkedAt)),
        evidence: ep.entry ? [...ep.entry.sources] : [ep.runtime!.baseUrl] } satisfies ModelCapabilityRecord;
    });
  }
  private lastDiscover = 0;
  async detect(): Promise<ProviderLive> {
    // Metadata-only listing (never inference), at most every 10 minutes, on the registry's own probe cadence.
    if (this.now() - this.lastDiscover > 600_000) { this.lastDiscover = this.now(); await this.discover().catch(() => undefined); }
    const models = this.endpoints().map((e) => e.model);
    const ready = models.filter((m) => this.exclusion(m) === null);
    return { ...providerBase(this.id), installed: true, authenticated: ready.length > 0, authenticatedState: ready.length > 0 ? "authenticated" : "not_authenticated",
      availability: ready.length ? "ready" : "unavailable", current_model: ready[0] ?? null, models, capabilities: ["text"],
      active_jobs: [...this.queues.values()].reduce((n, q) => n + q.active, 0),
      detail: ready.length ? `${ready.length} verified zero-cost endpoint(s); Host re-checks eligibility and quota before every request.` : "No FreeMesh endpoint is verifiably zero-cost right now; see FreeMesh for each reason.",
      probedAt: this.now(), usage_note: "FreeMesh quota ledger (published limits, live provider headers, Bunny ceilings where UNKNOWN)." };
  }
  async health() { return this.detect(); }
  /** Lists models: cloud vendors with a usable key (credentialed GET /models) and every configured loopback runtime. */
  async discover(): Promise<void> {
    this.lastDiscover = this.now();
    const fetcher = this.seams.fetcher ?? fetch;
    const now = this.now();
    for (const entry of FREEMESH_REGISTRY) {
      const base = this.baseUrl(entry);
      const facts = this.connectionFacts(entry);
      if (!entry.listPath || !base || !facts?.usable) continue;
      let ids: string[] | null = null;
      try {
        const key = await this.seams.key(connectionIdFor(entry));
        const r = await fetcher(base + entry.listPath, { headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(8000) });
        if (r.ok) {
          const body = await r.json() as { data?: { id?: unknown }[] };
          ids = (body.data ?? []).map((d) => (typeof d.id === "string" ? d.id.replace(/^models\//, "") : "")).filter(Boolean);
        } else await r.body?.cancel();
      } catch { ids = null; }
      if (!ids) continue; // An unreadable list is UNKNOWN, never "everything is listed".
      const listed = new Set(ids);
      const candidates = new Set([...entry.models.filter((m) => !m.pattern).map((m) => m.id), ...ids.filter((id) => freeModel(entry, id))]);
      for (const upstream of candidates) this.store.patch(meshModelId(entry.vendor, upstream), (s) => ({ ...s, listed: listed.has(upstream), lastProbeAt: now }));
    }
    let anyReady = false;
    for (const runtime of this.store.config().localRuntimes) {
      try {
        const r = await fetcher(runtime.baseUrl + "/models", { redirect: "error", signal: AbortSignal.timeout(4000) });
        if (!r.ok) { await r.body?.cancel(); throw new Error(); }
        const body = await r.json() as { data?: { id?: unknown }[]; models?: { name?: unknown; model?: unknown }[] };
        // A loopback server can still proxy to the cloud (Ollama lists ":cloud" tags on /v1/models): those never count as local.
        const models = [...(body.data ?? []).map((d) => d.id), ...(body.models ?? []).map((d) => d.model ?? d.name)].filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 180 && !isRemoteModelName(x));
        this.localModels.set(runtime.id, { reachable: true, models: [...new Set(models)], at: now });
        anyReady ||= models.length > 0;
      } catch { this.localModels.set(runtime.id, { reachable: false, models: [], at: now }); }
    }
    if (this.store.config().localRuntimes.length) this.seams.observeLocal?.(anyReady, anyReady ? "A loopback runtime listed models." : "No configured loopback runtime listed a model.");
  }
  private queue(key: string) { let q = this.queues.get(key); if (!q) { q = new AdmissionQueue(); this.queues.set(key, q); } return q; }

  launch(task: OrchTask, hooks: AdapterHooks): RunningSession {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.max(1, Math.min(task.maxRuntimeMs ?? 60000, 300000)))]);
    const done = (async () => {
      let release: (() => void) | undefined; let dispatched = false; let reservation: number | null = null;
      const ep = this.endpoint(task.model);
      try {
        if (!ep) throw new Error("FreeMesh: unknown model; nothing was sent.");
        release = await this.queue(ep.runtime ? `local/${ep.runtime.id}` : ep.vendor).enter(() => this.store.config().vendorConcurrency, signal);
        signal.throwIfAborted();
        // Re-check after waiting: consent, attestation, evidence, cooldown and quota may all have changed.
        const reason = this.exclusion(ep.model);
        if (reason) throw new Error(reason);
        const contextTokens = Math.max(task.constraints?.contextTokens ?? 0, new TextEncoder().encode(task.prompt).length + 256);
        const model = ep.entry ? freeModel(ep.entry, ep.upstream)! : null;
        const outputTokens = Math.min(task.constraints?.outputTokens ?? 1024, model?.maxOutput ?? 4096);
        const base = ep.runtime ? ep.runtime.baseUrl : this.baseUrl(ep.entry!)!;
        const connId = ep.entry ? connectionIdFor(ep.entry) : null;
        const transport = new CompatibleProvider(base, async () => (connId ? this.seams.key(connId) : null), this.seams.fetcher);
        await hooks.beforeDispatch?.();
        signal.throwIfAborted();
        const started = this.now();
        if (ep.entry && model) reservation = this.store.reserve(ep.vendor, ep.model, limitsFor(ep.entry, model), contextTokens + outputTokens, unitsFor(model, contextTokens, outputTokens), started);
        dispatched = true;
        hooks.billingSource?.(ep.runtime ? "local_device" : "free_tier");
        hooks.event("agent.working", ep.runtime ? `FreeMesh: local runtime ${ep.runtime.id} (this PC).` : `FreeMesh: ${ep.entry!.name}, documented free model ${ep.upstream}.`);
        const result = await transport.generate({ requestId: task.id, model: ep.upstream, prompt: task.prompt, maxTokens: outputTokens, timeoutMs: task.maxRuntimeMs ?? 60000, signal,
          structured: !!task.constraints?.responseFormat,
          onHeaders: (h) => { if (ep.entry?.limitHeaders === "groq") { const live = parseRateHeaders(h, this.now()); if (live.observedAt !== null) this.store.patch(ep.model, (s) => ({ ...s, live })); } } });
        signal.throwIfAborted();
        if (reservation !== null) this.store.settle(reservation, "completed", result.inputTokens, result.outputTokens, this.now() - started);
        if (result.inputTokens !== null && result.outputTokens !== null) hooks.usage?.({ inputTokens: result.inputTokens, outputTokens: result.outputTokens, cachedInputTokens: 0, source: ep.runtime ? "Local runtime reported" : "Provider-reported; billed USD 0 (free tier)" });
        hooks.output(result.text);
        hooks.event("agent.completed", "Model output received; Host task verification still applies.");
        return { ok: true, output: result.text };
      } catch (e) {
        const now = this.now();
        if (reservation !== null) this.store.settle(reservation, e instanceof InferenceError && ![408, 503].includes(e.status) ? "failed" : "uncertain", null, null, null);
        if (ep?.entry && e instanceof InferenceError) this.react(ep, e, now, hooks);
        if (controller.signal.aborted) return { ok: false, stopped: true, output: "", error: "Cancelled.", ...(!dispatched ? { dispatched: false as const } : {}) };
        const message = e instanceof Error ? e.message : "FreeMesh request failed.";
        return { ok: false, output: "", error: signal.aborted ? "Provider timeout." : message, ...(!dispatched ? { dispatched: false as const } : {}) };
      } finally { release?.(); }
    })();
    return { done, stop: async () => { controller.abort(); await done; }, pid: () => null };
  }
  /** Provider refusals: honour Retry-After/reset, stop on any billing or credential signal (fail closed). */
  private react(ep: Endpoint, e: InferenceError, now: number, hooks: AdapterHooks) {
    const entry = ep.entry!;
    if (e.status === 429) {
      const s = this.store.state(ep.model);
      const reset = Math.max(s.live.resetRequestsAt ?? 0, s.live.resetTokensAt ?? 0);
      const until = now + retryDelay(0, Math.max(e.retryAfterMs ?? 0, reset > now ? reset - now : 0, 1000));
      this.store.patch(ep.model, (st) => ({ ...st, cooldownUntil: Math.max(st.cooldownUntil, until) }));
      hooks.event("provider.rate_limited", `${entry.name}: provider limit reached; FreeMesh waits until ${new Date(until).toISOString()}.`);
    } else if (e.status === 402) {
      this.store.disableVendor(entry.vendor, `${entry.name}: the provider answered 402 (payment/billing). Free eligibility cannot be confirmed; re-confirm the account before AUTO_FREE uses it.`);
      this.store.patch(ep.model, (s) => ({ ...s, disabled: `${entry.name}: billing signal (HTTP 402).` }));
      hooks.event("provider.failed", `${entry.name}: billing signal; vendor disabled for AUTO_FREE.`);
    } else if (e.status === 401) {
      this.store.disableVendor(entry.vendor, `${entry.name}: the key was rejected (revoked or expired). Check the key, then re-confirm the account.`);
      this.store.patch(ep.model, (s) => ({ ...s, disabled: `${entry.name}: key rejected (HTTP 401).` }));
    } else if (e.status === 403 || e.status === 404) {
      // Cloudflare 403/5035 = paid-only model on the Free plan; 404 = model gone. Either way this endpoint is not free here.
      this.store.patch(ep.model, (s) => ({ ...s, disabled: `${entry.name}: ${ep.upstream} was refused (HTTP ${e.status}); it may need a paid plan or no longer exist.` }));
    }
  }
  view(now = this.now()): FreeMeshView {
    const config = this.store.config();
    const endpoints: FreeMeshEndpointView[] = this.endpoints().map((ep) => {
      const reason = this.exclusion(ep.model, now);
      const stats = this.store.stats(ep.model, now);
      const s = this.store.state(ep.model);
      const m = ep.entry ? freeModel(ep.entry, ep.upstream) : null;
      const limits = ep.entry && m ? limitsFor(ep.entry, m) : null;
      const use = ep.entry ? this.store.use(ep.entry.vendor, ep.model, now, null) : null;
      return { model: ep.model, vendor: ep.vendor, upstream: ep.upstream, name: ep.entry?.name ?? `Local runtime ${ep.runtime!.id}`,
        zeroCost: ep.runtime ? (reason ? "BLOCKED" : "LOCAL") : reason ? "BLOCKED" : "VERIFIED_FREE", reason,
        quota: { headroom: limits && use ? quotaHeadroom(effectiveLimits(limits), use) : null, requestsToday: use?.dayRequests ?? 0,
          dailyLimit: limits ? effectiveLimits(limits).rpd : null, dailyLimitSource: !limits ? "none" : limits.rpd !== null ? "published" : "bunny_ceiling",
          providerRemaining: s.live.resetRequestsAt !== null && s.live.resetRequestsAt > now ? s.live.remainingRequests : null, resetAt: s.live.resetRequestsAt },
        cooldownUntil: s.cooldownUntil > now ? s.cooldownUntil : null, stats, lastProbeAt: s.lastProbeAt };
    });
    const localReady = endpoints.some((e) => e.zeroCost === "LOCAL") || (this.seams.ollamaLocalReady?.() ?? false);
    return {
      schema: "bunny-a.freemesh.v1", registryVersion: FREEMESH_REGISTRY_VERSION,
      vendors: FREEMESH_REGISTRY.map((entry) => {
        const row = this.connection(entry);
        const a = this.store.attestation(entry.vendor);
        const age = evidenceAge(entry, config.reverified[entry.vendor] ?? null, now);
        return { vendor: entry.vendor, name: entry.name, connected: !!row?.accountFingerprint && row.session === "signed_in",
          attested: !!a && !!row && a.epoch === row.epoch, evidenceCheckedAt: entry.checkedAt, evidenceStale: !(age >= 0 && age <= FREEMESH_EVIDENCE_MAX_AGE_MS),
          reverifiedAt: config.reverified[entry.vendor] ?? null, attestation: entry.attestation, trainsOnFreeData: entry.trainsOnFreeData, commercialUse: entry.commercialUse,
          commercialNote: entry.commercialNote, retention: entry.retention, atLimit: entry.atLimit, billableWhen: entry.billableWhen, sources: entry.sources, keyUrl: entry.keyUrl };
      }),
      localRuntimes: config.localRuntimes.map((r) => { const l = this.localModels.get(r.id); return { id: r.id, kind: r.kind, baseUrl: r.baseUrl, reachable: l ? l.reachable : null, models: l?.models.length ?? 0, lastProbeAt: l?.at ?? null }; }),
      endpoints, excluded: FREEMESH_EXCLUDED,
      totals: { ...this.store.totals(now), usd: 0, usdBasis: "Only endpoints verified free at dispatch were used; Bunny does not read provider invoices." },
      localFallback: localReady ? "ready" : "unavailable",
      config: { cloudflareAccountId: config.cloudflareAccountId, vendorConcurrency: config.vendorConcurrency },
    };
  }
  /** Workstation-only owner attestation, bound to the connection's current epoch (a new key or reconnect voids it). */
  attest(raw: { vendor?: unknown; acknowledgeTraining?: unknown; nonCommercial?: unknown; confirm?: unknown }, now = this.now()): Attestation {
    const vendor = raw.vendor as FreeVendor;
    const entry = VENDORS.includes(vendor) ? vendorEntry(vendor) : null;
    if (!entry) throw new Error("Unknown FreeMesh provider.");
    if (raw.confirm !== true) throw new Error(`Confirm explicitly: ${entry.attestation}`);
    const row = this.connection(entry);
    if (!row?.accountFingerprint) throw new Error("Save and check the key first; the confirmation is bound to that exact key.");
    const a: Attestation = { vendor, connectionId: row.id, epoch: row.epoch, acknowledgeTraining: raw.acknowledgeTraining === true, nonCommercial: raw.nonCommercial === true, attestedAt: now, attestedBy: "workstation" };
    this.store.attest(a);
    return a;
  }
}
