/**
 * BunnyRouter FreeMesh (AUTO_FREE): the pure zero-cost contract.
 *
 * BunnyRouter stays the only router. FreeMesh only (1) describes free inference tiers from dated official evidence,
 * (2) decides whether ONE endpoint is verifiably zero-cost right now, (3) decides whether one more request fits the
 * provider's published and live-reported quota, and (4) contributes measured score points. It never selects a model.
 *
 * Fail-closed rules: stale or missing pricing evidence, an unattested account, an unacknowledged training/commercial
 * caveat, a billing signal, a cooldown or an exhausted quota each make an endpoint ineligible. UNKNOWN never counts
 * as free, unlimited or available. Model-generated text is never evidence.
 *
 * Pure: no node: imports, no I/O.
 */
import type { CatalogId } from "./connections.ts";

export const FREEMESH_REGISTRY_VERSION = "bunny-a.freemesh-registry.2026-12-02.v1";
/** Pricing evidence older than this is stale: the endpoint drops out of AUTO_FREE until re-verified. */
export const FREEMESH_EVIDENCE_MAX_AGE_MS = 30 * 86_400_000;
/** Bunny's own ceilings where a provider publishes no number (UNKNOWN is never unlimited). */
export const FREEMESH_UNKNOWN_CEILING = { rpm: 5, rpd: 100 } as const;
/** Measured reliability needs this many settled requests before it moves the score. */
export const FREEMESH_MIN_SAMPLES = 5;

export type FreeVendor = "groq" | "google" | "cloudflare" | "cohere";
export type MeshVendor = FreeVendor | "local";
/** Rolling windows. Rolling 24 h / 30 d counts never exceed a calendar-day/month allowance either. null = UNKNOWN. */
export type Limits = { rpm: number | null; rpd: number | null; tpm: number | null; tpd: number | null; rpMonth: number | null; unitsPerDay: number | null };
export type FreeModel = {
  /** Exact upstream id, or a family pattern (pattern models must also appear in the provider's live model list). */
  id: string; pattern?: true;
  context: number | null; maxOutput: number | null; structured: boolean | null;
  limits?: Partial<Limits>;
  /** Cloudflare neurons per million tokens (input, output); converts tokens into the daily unit allowance. */
  unitsPerMTok?: readonly [number, number];
};
export type VendorEntry = {
  vendor: FreeVendor; catalog: CatalogId; name: string;
  /** OpenAI-compatible base URL; "{account}" is the owner's Cloudflare account id. */
  baseUrl: string;
  /** Whether the live model list must contain a model before dispatch. */
  listPath: string | null;
  freeBasis: string; billableWhen: string; atLimit: string;
  /** What the Windows owner confirms about THIS account before AUTO_FREE may use it. */
  attestation: string;
  trainsOnFreeData: boolean | null; retention: string; commercialUse: boolean | null; commercialNote: string;
  limitHeaders: "groq" | "none";
  defaultLimits: Limits;
  models: readonly FreeModel[];
  sources: readonly string[];
  /** The provider's own page where the owner creates their key. Bunny never ships or shares a key. */
  keyUrl: string;
  checkedAt: string;
};
export type ExcludedProvider = { name: string; reason: string; sources: readonly string[]; checkedAt: string };

const CHECKED = "2026-12-02T00:00:00.000Z";
const none: Limits = { rpm: null, rpd: null, tpm: null, tpd: null, rpMonth: null, unitsPerDay: null };

/** Versioned registry. Facts read from official documentation on 2026-12-02; every list here expires with the evidence. */
export const FREEMESH_REGISTRY: readonly VendorEntry[] = [
  {
    vendor: "groq", catalog: "groq", keyUrl: "https://console.groq.com/keys", name: "Groq (Free plan)", baseUrl: "https://api.groq.com/openai/v1", listPath: "/models",
    freeBasis: "Groq Free plan: organization-scoped free limits; no payment method is needed until an upgrade to the Developer tier.",
    billableWhen: "The organization was upgraded to the Developer tier (payment method on file): tokens are billed at month end.",
    atLimit: "HTTP 429 Too Many Requests; retry-after is set on 429.",
    attestation: "This Groq organization is on the Free plan with no payment method and was never upgraded to the Developer tier.",
    trainsOnFreeData: false, retention: "No default retention of inference data; abuse/reliability logs up to 30 days.",
    commercialUse: null, commercialNote: "No official page states commercial-use terms for the Free plan (UNKNOWN).",
    limitHeaders: "groq",
    defaultLimits: { ...none, rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 },
    models: [
      { id: "openai/gpt-oss-120b", context: null, maxOutput: null, structured: null },
      { id: "openai/gpt-oss-20b", context: null, maxOutput: null, structured: null },
      { id: "qwen/qwen3.8-27b", context: null, maxOutput: null, structured: null },
    ],
    sources: ["https://console.groq.com/docs/rate-limits", "https://console.groq.com/docs/billing-faqs", "https://console.groq.com/docs/spend-limits", "https://console.groq.com/docs/your-data", "https://console.groq.com/docs/legal/services-agreement", "https://console.groq.com/docs/openai"],
    checkedAt: CHECKED,
  },
  {
    vendor: "google", catalog: "gemini", keyUrl: "https://aistudio.google.com/app/apikey", name: "Google Gemini API (Free tier)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", listPath: "/models",
    freeBasis: "Gemini API Free tier: unpaid quota on a project with no linked Cloud Billing account.",
    billableWhen: "A billing account is linked to the project (Tier 1+); AI Studio usage stays free unless a paid key is linked.",
    atLimit: "HTTP 429 RESOURCE_EXHAUSTED; failed requests count against quota but are not billed.",
    attestation: "This key's Google Cloud project has no linked billing account (Free tier only).",
    trainsOnFreeData: true, retention: "Free-tier content is used to improve Google products and may be read by human reviewers; retention period UNKNOWN.",
    commercialUse: true, commercialNote: "Professional/business use is allowed; in the EEA, Switzerland and the UK only Paid Services may serve API clients to users.",
    limitHeaders: "none",
    defaultLimits: none, // Per-model free limits are shown only inside AI Studio: UNKNOWN here.
    models: [
      { id: "^gemini-(?:3\\.8-flash|3\\.6-flash|3\\.5-flash-lite|3\\.1-flash-lite|3-flash-preview|2\\.5-flash-lite)(?:-[0-9a-z-]+)?$", pattern: true, context: null, maxOutput: null, structured: null },
    ],
    sources: ["https://aistudio.google.com/docs/pricing", "https://aistudio.google.com/docs/billing", "https://aistudio.google.com/docs/rate-limits", "https://aistudio.google.com/docs/terms", "https://aistudio.google.com/docs/openai"],
    checkedAt: CHECKED,
  },
  {
    vendor: "cloudflare", catalog: "cloudflare", keyUrl: "https://dash.cloudflare.com/profile/api-tokens", name: "Cloudflare Workers AI (Workers Free plan)", baseUrl: "https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1", listPath: null,
    freeBasis: "10,000 neurons per day at no charge, resetting at 00:00 UTC; on the Workers Free plan further operations fail.",
    billableWhen: "The account is on Workers Paid ($0.011 / 1,000 neurons above the free allocation, uncapped) or uses prepaid AI Gateway credits.",
    atLimit: "HTTP 429 error 3036 (daily free allocation used); paid-only models return HTTP 403 error 5035 on Free.",
    attestation: "This Cloudflare account is on the Workers Free plan (not Workers Paid) and has no prepaid AI Gateway credits.",
    trainsOnFreeData: false, retention: "No training on Customer Content; zero data retention after processing (storage and AI Gateway logging excepted).",
    commercialUse: null, commercialNote: "Workers AI docs do not address commercial use on the Free plan (UNKNOWN).",
    limitHeaders: "none",
    defaultLimits: { ...none, rpm: 300, unitsPerDay: 10000 },
    models: [{ id: "@cf/meta/llama-3.1-8b-instruct-fp8-fast", context: null, maxOutput: null, structured: null, unitsPerMTok: [4119, 34868] }],
    sources: ["https://developers.cloudflare.com/workers-ai/platform/pricing/", "https://developers.cloudflare.com/workers-ai/platform/errors/", "https://developers.cloudflare.com/workers-ai/platform/limits/", "https://developers.cloudflare.com/workers-ai/platform/data-usage/", "https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/"],
    checkedAt: CHECKED,
  },
  {
    vendor: "cohere", catalog: "cohere", keyUrl: "https://dashboard.cohere.com/api-keys", name: "Cohere (Trial key)", baseUrl: "https://api.cohere.ai/compatibility/v1", listPath: null,
    freeBasis: "API calls made from a Trial API key are free and rate-limited.",
    billableWhen: "A Production key is used instead (metered per token).",
    atLimit: "HTTP 429 naming the Trial key limit; 1,000 calls per month.",
    attestation: "The saved key is a Cohere Trial key (not a Production key).",
    trainsOnFreeData: true, retention: "Trial data falls under the Terms of Use (may be used to improve the service); logs deleted after 30 days.",
    commercialUse: false, commercialNote: "Trial keys are not permitted for production or commercial purposes.",
    limitHeaders: "none",
    defaultLimits: { ...none, rpm: 20, rpMonth: 1000 },
    // Exact ids: the compatibility API documents no model list, so a family pattern could never be confirmed. A wrong id fails closed (404 disables it).
    models: [
      { id: "command-a-03-2025", context: null, maxOutput: null, structured: null },
      { id: "command-r7b-12-2024", context: null, maxOutput: null, structured: null },
    ],
    sources: ["https://cohere.com/pricing", "https://docs.cohere.com/docs/rate-limits", "https://docs.cohere.com/reference/errors", "https://docs.cohere.com/docs/compatibility-api", "https://cohere.com/data-usage-policy"],
    checkedAt: CHECKED,
  },
];

/** Investigated and excluded (2026-12-02). Shown in the UI so "missing" is explained, not silent. */
export const FREEMESH_EXCLUDED: readonly ExcludedProvider[] = [
  { name: "GitHub Models", reason: "Retired on 2026-07-30; the inference API is no longer available.", sources: ["https://docs.github.com/en/github-models"], checkedAt: CHECKED },
  { name: "Mistral AI Studio", reason: "Free mode includes no API usage (HTTP 402 until paid credits are enabled).", sources: ["https://docs.mistral.ai/deployment/ai-studio/tier"], checkedAt: CHECKED },
  { name: "Cerebras", reason: "Time- and credit-bounded trial (expires after 30 days), not a permanent free tier.", sources: ["https://inference-docs.cerebras.ai/support/rate-limits"], checkedAt: CHECKED },
  { name: "SambaNova Cloud", reason: "Evaluation-only preview models, and official pages conflict on whether a payment method is required: zero charge cannot be guaranteed.", sources: ["https://docs.sambanova.ai/docs/en/models/rate-limits", "https://cloud.sambanova.ai/plans"], checkedAt: CHECKED },
  { name: "NVIDIA NIM API catalog", reason: "Trial credits for internal testing and evaluation only, not production.", sources: ["https://docs.api.nvidia.com/nim/docs/faq"], checkedAt: CHECKED },
  { name: "Hugging Face Inference Providers", reason: "Free users have no monthly credits; usage requires purchased credits.", sources: ["https://huggingface.co/docs/inference-providers/pricing"], checkedAt: CHECKED },
  { name: "OpenRouter (\":free\" variants)", reason: "Not part of FreeMesh: already routed by the OpenRouter adapter, which AUTO_FREE admits only for zero-priced \":free\" models sent with max_price 0.", sources: ["https://openrouter.ai/docs/api-reference/limits"], checkedAt: CHECKED },
];

// ------------------------------------------------------------------ model ids ----

/** Router model id: "<vendor>/<upstream id>" for cloud, "local/<runtime id>/<upstream id>" for loopback runtimes. */
export function meshModelId(vendor: MeshVendor, upstream: string, runtime?: string): string {
  return vendor === "local" ? `local/${runtime}/${upstream}` : `${vendor}/${upstream}`;
}
export function parseMeshModel(id: string | null | undefined): { vendor: MeshVendor; upstream: string; runtime: string | null } | null {
  if (!id) return null;
  const local = /^local\/([a-z0-9-]{1,32})\/(.{1,180})$/.exec(id);
  if (local) return { vendor: "local", runtime: local[1], upstream: local[2] };
  const cloud = /^(groq|google|cloudflare|cohere)\/(.{1,180})$/.exec(id);
  return cloud ? { vendor: cloud[1] as FreeVendor, upstream: cloud[2], runtime: null } : null;
}
export const vendorEntry = (vendor: MeshVendor): VendorEntry | null => FREEMESH_REGISTRY.find((e) => e.vendor === vendor) ?? null;
export function freeModel(entry: VendorEntry, upstream: string): FreeModel | null {
  return entry.models.find((m) => (m.pattern ? new RegExp(m.id).test(upstream) : m.id === upstream)) ?? null;
}
export function limitsFor(entry: VendorEntry, model: FreeModel): Limits {
  return { ...entry.defaultLimits, ...model.limits };
}

// ------------------------------------------------------------------ eligibility ----

export type Attestation = {
  vendor: FreeVendor; connectionId: string; epoch: number;
  acknowledgeTraining: boolean; nonCommercial: boolean;
  attestedAt: number; attestedBy: "workstation";
};
export type EndpointState = {
  /** Provider-reported (headers) or Retry-After cooldown. */
  cooldownUntil: number;
  /** A billing/credential signal; cleared only by a new owner attestation. */
  disabled: string | null;
  /** Live model list membership: true/false when probed, null when the provider has no list or it was never read. */
  listed: boolean | null;
  lastProbeAt: number | null;
  live: { remainingRequests: number | null; remainingTokens: number | null; resetRequestsAt: number | null; resetTokensAt: number | null; observedAt: number | null };
};
export type EligibilityInput = {
  entry: VendorEntry; upstream: string; now: number;
  connection: { epoch: number; usable: boolean; reason: string | null } | null;
  attestation: Attestation | null;
  reverifiedAt: number | null;
  state: EndpointState | null;
};

export function evidenceAge(entry: VendorEntry, reverifiedAt: number | null, now: number): number {
  return now - Math.max(Date.parse(entry.checkedAt), reverifiedAt ?? 0);
}

/** null = verifiably zero-cost right now; otherwise the first fail-closed reason. */
export function freeEligibility(input: EligibilityInput): string | null {
  const { entry, upstream, now, attestation, state } = input;
  const model = freeModel(entry, upstream);
  if (!model) return `${entry.name}: ${upstream} is not documented as free; AUTO_FREE never assumes a catalogue is free.`;
  const age = evidenceAge(entry, input.reverifiedAt, now);
  if (!Number.isFinite(age) || age < 0 || age > FREEMESH_EVIDENCE_MAX_AGE_MS)
    return `${entry.name}: free-tier pricing evidence is stale or unknown; re-verify it before AUTO_FREE uses it.`;
  if (!input.connection) return `${entry.name}: no connection is configured.`;
  if (!input.connection.usable) return input.connection.reason ?? `${entry.name}: the connection is not usable.`;
  if (!attestation || attestation.vendor !== entry.vendor || attestation.epoch !== input.connection.epoch)
    return `${entry.name}: the owner has not confirmed this account's free eligibility (${entry.attestation}).`;
  if (entry.trainsOnFreeData !== false && !attestation.acknowledgeTraining)
    return `${entry.name}: the free tier may use prompts for training or human review; not acknowledged by the owner.`;
  if (entry.commercialUse !== true && !attestation.nonCommercial)
    return `${entry.name}: free-tier commercial use is ${entry.commercialUse === false ? "not permitted" : "UNKNOWN"}; the owner has not declared non-commercial use.`;
  if (state?.disabled) return state.disabled;
  if (state && state.cooldownUntil > now) return `${entry.name}: rate limited until ${new Date(state.cooldownUntil).toISOString()}.`;
  if (model.pattern && state?.listed !== true) return `${entry.name}: ${upstream} matches a free family but is not confirmed in the provider's live model list.`;
  if (entry.listPath && state?.listed === false) return `${entry.name}: ${upstream} is not in the provider's current model list.`;
  return null;
}

// ------------------------------------------------------------------ quota ----

export type WindowUse = { minuteRequests: number; minuteTokens: number; dayRequests: number; dayTokens: number; dayUnits: number; monthRequests: number; requestsSinceObservation: number };
export type QuotaAsk = { tokens: number; units: number };

/** Effective ceilings: published values, else Bunny's conservative UNKNOWN ceilings (requests only). */
export function effectiveLimits(limits: Limits): Limits {
  return { ...limits, rpm: limits.rpm ?? FREEMESH_UNKNOWN_CEILING.rpm, rpd: limits.rpd ?? FREEMESH_UNKNOWN_CEILING.rpd };
}

/** null = one more request fits every known window; reservations already counted include in-flight requests. */
export function quotaVerdict(limits: Limits, use: WindowUse, ask: QuotaAsk, live: EndpointState["live"] | null, now: number): string | null {
  const l = effectiveLimits(limits);
  if (use.minuteRequests + 1 > l.rpm!) return "Requests-per-minute allowance reserved.";
  if (use.dayRequests + 1 > l.rpd!) return "Daily request allowance reserved.";
  if (l.tpm !== null && use.minuteTokens + ask.tokens > l.tpm) return "Tokens-per-minute allowance reserved.";
  if (l.tpd !== null && use.dayTokens + ask.tokens > l.tpd) return "Daily token allowance reserved.";
  if (l.rpMonth !== null && use.monthRequests + 1 > l.rpMonth) return "Monthly request allowance reserved.";
  if (l.unitsPerDay !== null && use.dayUnits + ask.units > l.unitsPerDay) return "Daily free unit allowance reserved.";
  if (live?.observedAt != null) {
    if (live.remainingRequests !== null && live.resetRequestsAt !== null && live.resetRequestsAt > now && use.requestsSinceObservation + 1 > live.remainingRequests)
      return "Provider reports no requests left before its reset.";
    if (live.remainingTokens !== null && live.resetTokensAt !== null && live.resetTokensAt > now && ask.tokens > live.remainingTokens)
      return "Provider reports too few tokens left before its reset.";
  }
  return null;
}

/** Remaining fraction (0..1) of the tightest known request/token window, or null when nothing is known. */
export function quotaHeadroom(limits: Limits, use: WindowUse): number | null {
  const pairs: [number | null, number][] = [[limits.rpm, use.minuteRequests], [limits.rpd, use.dayRequests], [limits.tpm, use.minuteTokens], [limits.tpd, use.dayTokens], [limits.rpMonth, use.monthRequests], [limits.unitsPerDay, use.dayUnits]];
  const known = pairs.filter((p): p is [number, number] => p[0] !== null && p[0] > 0).map(([limit, used]) => Math.max(0, 1 - used / limit));
  return known.length ? Math.min(...known) : null;
}

export function unitsFor(model: FreeModel, inputTokens: number, outputTokens: number): number {
  if (!model.unitsPerMTok) return 0;
  return Math.ceil((inputTokens * model.unitsPerMTok[0] + outputTokens * model.unitsPerMTok[1]) / 1_000_000);
}

// ------------------------------------------------------------------ provider headers ----

/** Groq-style durations: "2m59.56s", "7.66s", "1h2m", "350ms". */
export function parseDuration(value: string | null): number | null {
  if (!value) return null;
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let total = 0, matched = "";
  for (let m = re.exec(value); m; m = re.exec(value)) {
    total += Number(m[1]) * (m[2] === "ms" ? 1 : m[2] === "s" ? 1000 : m[2] === "m" ? 60_000 : 3_600_000);
    matched += m[0];
  }
  return matched === value.trim() && Number.isFinite(total) ? total : null;
}
const count = (value: string | null): number | null => (value !== null && /^\d+$/.test(value.trim()) ? Number(value) : null);

export function parseRateHeaders(headers: { get(name: string): string | null }, now: number): EndpointState["live"] {
  const reqReset = parseDuration(headers.get("x-ratelimit-reset-requests"));
  const tokReset = parseDuration(headers.get("x-ratelimit-reset-tokens"));
  const remainingRequests = count(headers.get("x-ratelimit-remaining-requests"));
  const remainingTokens = count(headers.get("x-ratelimit-remaining-tokens"));
  const any = remainingRequests !== null || remainingTokens !== null;
  return { remainingRequests, remainingTokens, resetRequestsAt: reqReset === null ? null : now + reqReset, resetTokensAt: tokReset === null ? null : now + tokReset, observedAt: any ? now : null };
}

// ------------------------------------------------------------------ scoring ----

export type MeshStats = { ok: number; failed: number; medianLatencyMs: number | null };
export type MeshScore = { points: number; detail: string };

/** Measured signals only: quota headroom, settled success rate (after FREEMESH_MIN_SAMPLES), median latency. */
export function meshScore(headroom: number | null, stats: MeshStats | null): MeshScore {
  const parts: string[] = [];
  let points = 0;
  if (headroom === null) parts.push("quota UNKNOWN (neutral)");
  else { points += Math.round(headroom * 40) / 10; parts.push(`${Math.round(headroom * 100)}% quota headroom`); }
  const n = (stats?.ok ?? 0) + (stats?.failed ?? 0);
  if (!stats || n < FREEMESH_MIN_SAMPLES) parts.push(`reliability unproven (${n}/${FREEMESH_MIN_SAMPLES} samples)`);
  else { const rate = stats.ok / n; points += Math.round((rate * 6 - 3) * 10) / 10; parts.push(`${Math.round(rate * 100)}% success over ${n}`); }
  if (stats?.medianLatencyMs == null) parts.push("latency unmeasured");
  else { points += stats.medianLatencyMs < 1500 ? 2 : stats.medianLatencyMs < 4000 ? 1 : 0; parts.push(`median ${Math.round(stats.medianLatencyMs)} ms`); }
  return { points: Math.round(points * 10) / 10, detail: `FreeMesh measured: ${parts.join("; ")}.` };
}
