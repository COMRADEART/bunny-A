import test from "node:test";
import assert from "node:assert/strict";
import { confirmationNeeds, healthText, quotaText, summaryText } from "./free-mesh-model.ts";
import type { FreeMeshEndpointView, FreeMeshView } from "../../lib/bunny-host/freemesh.server.ts";

const ep = (patch: Partial<FreeMeshEndpointView> = {}): FreeMeshEndpointView => ({
  model: "groq/openai/gpt-oss-120b", vendor: "groq", upstream: "openai/gpt-oss-120b", name: "Groq", zeroCost: "VERIFIED_FREE", reason: null,
  quota: { headroom: null, requestsToday: 0, dailyLimit: null, dailyLimitSource: "none", providerRemaining: null, resetAt: null },
  cooldownUntil: null, stats: { ok: 0, failed: 0, medianLatencyMs: null }, lastProbeAt: null, ...patch,
});

test("FreeMesh UI shows UNKNOWN instead of invented quota, latency or reliability", () => {
  const q = quotaText(ep());
  assert.match(q, /limit UNKNOWN/); assert.match(q, /headroom UNKNOWN/); assert.match(q, /provider remaining UNKNOWN/);
  assert.match(healthText(ep(), 0), /no settled requests yet · latency unmeasured/);
  assert.match(quotaText(ep({ quota: { headroom: 0.5, requestsToday: 3, dailyLimit: 100, dailyLimitSource: "bunny_ceiling", providerRemaining: 7, resetAt: null } })), /3 today · 100\/day \(Bunny ceiling; provider limit UNKNOWN\) · 50% headroom · provider reports 7 left/);
  assert.match(quotaText(ep({ zeroCost: "LOCAL" })), /runs on this PC/);
  assert.match(healthText(ep({ cooldownUntil: 5000 }), 1000), /cooling down 4 s/);
});

test("FreeMesh UI summary and confirmation needs", () => {
  const view = { endpoints: [ep(), ep({ zeroCost: "BLOCKED" })], localFallback: "unavailable", totals: { requestsToday: 2 } } as unknown as FreeMeshView;
  assert.equal(summaryText(view, true), "AUTO_FREE is on · 1 of 2 endpoints usable at zero cost · local fallback unavailable · today 2 requests, $0.00");
  assert.deepEqual(confirmationNeeds({ trainsOnFreeData: true, commercialUse: false } as FreeMeshView["vendors"][number]), { training: true, nonCommercial: true });
  assert.deepEqual(confirmationNeeds({ trainsOnFreeData: false, commercialUse: true } as FreeMeshView["vendors"][number]), { training: false, nonCommercial: false });
});
