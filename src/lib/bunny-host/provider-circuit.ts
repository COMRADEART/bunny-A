/**
 * APEX RTR-05: per-provider circuit breaker for BunnyRouter (no second router).
 *
 * Only failures that say something about the provider's health count: transport resets and an
 * unavailable provider. Quota, model, capability, verification and policy outcomes are judged by
 * their own rules elsewhere and never trip the breaker. Pure: the caller passes `now`.
 */
import type { ProviderId } from "../orch/types.ts";
import type { RoutingFailureTaxonomy } from "./routing.server.ts";

export const CIRCUIT_POLICY = {
  /** Consecutive health failures inside the window that open the circuit. */
  threshold: 3,
  windowMs: 5 * 60_000,
  /** First cool-down; doubles after each failed half-open probe, up to maxCooldownMs. */
  cooldownMs: 60_000,
  maxCooldownMs: 10 * 60_000,
} as const;

const HEALTH_FAILURES: ReadonlySet<RoutingFailureTaxonomy> = new Set(["TRANSIENT_TRANSPORT", "PROVIDER_UNAVAILABLE"]);

export type CircuitState = "closed" | "open" | "half_open";
export type CircuitView = { state: CircuitState; failures: number; retryAt: number | null; note: string };

type Entry = { failures: number[]; openedAt: number | null; cooldownMs: number };

export class ProviderCircuit {
  private readonly entries = new Map<ProviderId, Entry>();

  private entry(provider: ProviderId): Entry {
    let entry = this.entries.get(provider);
    if (!entry) this.entries.set(provider, (entry = { failures: [], openedAt: null, cooldownMs: CIRCUIT_POLICY.cooldownMs }));
    return entry;
  }

  failure(provider: ProviderId, taxonomy: RoutingFailureTaxonomy, now: number): void {
    if (!HEALTH_FAILURES.has(taxonomy)) return;
    const entry = this.entry(provider);
    if (this.view(provider, now).state === "half_open") {
      // A probe after the cool-down failed: reopen with a longer cool-down.
      entry.cooldownMs = Math.min(entry.cooldownMs * 2, CIRCUIT_POLICY.maxCooldownMs);
      entry.openedAt = now;
      return;
    }
    entry.failures = [...entry.failures.filter((at) => now - at <= CIRCUIT_POLICY.windowMs), now];
    if (entry.failures.length >= CIRCUIT_POLICY.threshold) entry.openedAt = now;
  }

  success(provider: ProviderId): void {
    this.entries.delete(provider);
  }

  view(provider: ProviderId, now: number): CircuitView {
    const entry = this.entries.get(provider);
    if (!entry) return { state: "closed", failures: 0, retryAt: null, note: "No recorded failures for this candidate." };
    const recent = entry.failures.filter((at) => now - at <= CIRCUIT_POLICY.windowMs).length;
    if (entry.openedAt == null) {
      return { state: "closed", failures: recent, retryAt: null, note: recent ? `${recent} recent provider health failure(s); circuit closed.` : "No recorded failures for this candidate." };
    }
    const retryAt = entry.openedAt + entry.cooldownMs;
    if (now < retryAt) return { state: "open", failures: recent, retryAt, note: `Circuit open after repeated provider health failures; retry after ${new Date(retryAt).toISOString()}.` };
    return { state: "half_open", failures: recent, retryAt: null, note: "Circuit half-open: provider eligible again; the next health failure reopens it with a longer cool-down." };
  }
}
