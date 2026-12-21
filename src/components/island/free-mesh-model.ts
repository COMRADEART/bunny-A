import type { FreeMeshEndpointView, FreeMeshView } from "@/lib/bunny-host/freemesh.server";

/** Display text only. UNKNOWN stays UNKNOWN: no number is ever invented for a quota, latency or cost. */
export const ZERO_COST_LABEL: Record<FreeMeshEndpointView["zeroCost"], string> = {
  VERIFIED_FREE: "Verified free",
  LOCAL: "Local · this PC",
  BLOCKED: "Not eligible",
};

export function quotaText(e: FreeMeshEndpointView): string {
  if (e.zeroCost === "LOCAL") return "No provider quota (runs on this PC)";
  const limit = e.quota.dailyLimit === null ? "limit UNKNOWN" : `${e.quota.dailyLimit}/day ${e.quota.dailyLimitSource === "published" ? "(published)" : "(Bunny ceiling; provider limit UNKNOWN)"}`;
  const head = e.quota.headroom === null ? "headroom UNKNOWN" : `${Math.round(e.quota.headroom * 100)}% headroom`;
  const remaining = e.quota.providerRemaining === null ? "provider remaining UNKNOWN" : `provider reports ${e.quota.providerRemaining} left`;
  return `${e.quota.requestsToday} today · ${limit} · ${head} · ${remaining}`;
}

export function healthText(e: FreeMeshEndpointView, now: number): string {
  const n = e.stats.ok + e.stats.failed;
  const rate = n === 0 ? "no settled requests yet" : `${Math.round((e.stats.ok / n) * 100)}% success over ${n}`;
  const latency = e.stats.medianLatencyMs === null ? "latency unmeasured" : `median ${Math.round(e.stats.medianLatencyMs)} ms`;
  const cool = e.cooldownUntil && e.cooldownUntil > now ? ` · cooling down ${Math.ceil((e.cooldownUntil - now) / 1000)} s` : "";
  return `${rate} · ${latency}${cool}`;
}

export function summaryText(view: FreeMeshView, autoFree: boolean): string {
  const free = view.endpoints.filter((e) => e.zeroCost !== "BLOCKED").length;
  return `${autoFree ? "AUTO_FREE is on" : "AUTO_FREE is off"} · ${free} of ${view.endpoints.length} endpoint${view.endpoints.length === 1 ? "" : "s"} usable at zero cost · local fallback ${view.localFallback} · today ${view.totals.requestsToday} requests, $0.00`;
}

/** Which acknowledgements the owner must give before a vendor can be confirmed. */
export function confirmationNeeds(v: FreeMeshView["vendors"][number]): { training: boolean; nonCommercial: boolean } {
  return { training: v.trainsOnFreeData !== false, nonCommercial: v.commercialUse !== true };
}
