import { createHash, randomUUID } from "node:crypto";
import type { NocaObservation, NocaProfile } from "./types.ts";

export class NocaStaleStateError extends Error {
  readonly code = "STALE_STATE" as const;
  readonly status = 409 as const;

  constructor(message: string) {
    super(message);
    this.name = "NocaStaleStateError";
  }
}

export const DEFAULT_OBSERVATION_TTL_MS = 60_000;
const MAX_OBSERVATIONS = 200;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = canonicalize(v);
    }
    return out;
  }
  return value;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function computeCallDigest(input: {
  runId: string;
  stepId: string;
  profile: NocaProfile;
  action: string;
  stateId: string;
  args: Record<string, unknown>;
}): string {
  return sha256Hex(JSON.stringify(canonicalize(input)));
}

/**
 * Bounded LRU ledger of observation states (`stateId`).
 * Enforces optimistic concurrency: an action bound to `stateId` is rejected
 * with `NocaStaleStateError` if unknown, wrong profile, expired, or drifted.
 */
export class ObservationLedger {
  private readonly entries = new Map<string, NocaObservation>();
  private readonly now: () => number;
  private readonly defaultTtlMs: number;
  private readonly maxEntries: number;

  constructor(options: { now?: () => number; defaultTtlMs?: number; maxEntries?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_OBSERVATION_TTL_MS;
    this.maxEntries = options.maxEntries ?? MAX_OBSERVATIONS;
  }

  record(
    obs: Omit<NocaObservation, "stateId" | "capturedAt" | "expiresAt"> & { ttlMs?: number },
  ): NocaObservation {
    const capturedAt = this.now();
    const ttlMs = typeof obs.ttlMs === "number" && obs.ttlMs > 0 ? obs.ttlMs : this.defaultTtlMs;
    const stateId = `st_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const stored: NocaObservation = {
      stateId,
      profile: obs.profile,
      targetFingerprint: obs.targetFingerprint,
      capturedAt,
      expiresAt: capturedAt + ttlMs,
      summary: obs.summary,
      appOrUrl: obs.appOrUrl,
      ...(obs.cwd !== undefined ? { cwd: obs.cwd } : {}),
      nodes: obs.nodes,
      frameSha256: obs.frameSha256 ?? null,
    };
    this.entries.set(stateId, stored);
    if (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) this.entries.delete(oldestKey);
    }
    return stored;
  }

  get(stateId: string): NocaObservation | null {
    const found = this.entries.get(stateId);
    if (!found) return null;
    // Touch LRU order
    this.entries.delete(stateId);
    this.entries.set(stateId, found);
    return found;
  }

  assertFresh(
    stateId: string,
    expectedProfile: NocaProfile,
    currentFingerprint: string,
  ): NocaObservation {
    const obs = this.get(stateId);
    if (!obs) {
      throw new NocaStaleStateError(
        `Observation stateId "${stateId}" is unknown or evicted; take a fresh observation before executing.`,
      );
    }
    if (obs.profile !== expectedProfile) {
      throw new NocaStaleStateError(
        `Observation stateId "${stateId}" belongs to profile "${obs.profile}", not "${expectedProfile}".`,
      );
    }
    const now = this.now();
    if (now > obs.expiresAt) {
      throw new NocaStaleStateError(
        `Observation stateId "${stateId}" expired (${now - obs.expiresAt}ms past TTL); re-observe before executing.`,
      );
    }
    if (obs.targetFingerprint !== currentFingerprint) {
      throw new NocaStaleStateError(
        `Observation stateId "${stateId}" drifted: live target fingerprint changed since capture; re-observe and re-approve before executing.`,
      );
    }
    return obs;
  }
}
