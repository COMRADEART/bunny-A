import test from "node:test";
import assert from "node:assert/strict";
import { percentiles, mulberry32 } from "./apex-perf.mjs";

test("percentiles use nearest-rank on sorted samples", () => {
  const p = percentiles(Array.from({ length: 100 }, (_, i) => 100 - i));
  assert.deepEqual(p, { n: 100, p50: 50, p95: 95, p99: 99, max: 100 });
  assert.equal(percentiles([7]).p95, 7);
});

test("seeded PRNG is deterministic", () => {
  const a = mulberry32(42), b = mulberry32(42);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
});
