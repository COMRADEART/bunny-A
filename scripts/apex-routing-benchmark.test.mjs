import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { corpusDigest, scoreCase, summarize } from "./apex-routing-benchmark.mjs";

// The held-out corpus is frozen: changing it to raise a score is exactly what this guards against. Add corpus-v2 instead.
const FROZEN_V1 = "66f076a31e9d6891940a1e7ecee3fa93f401b2244dd6b5108f76696d264003a9";

const FROZEN_V4 = "42a49fa1f1f1aee79d8a51a6f2541e45c3757c7594210099affb05da0a2aac93";

test("RTR-03: corpus v4 (independent author, held-out after the v3 round) is unchanged since it was frozen", () => {
  const text = readFileSync("docs/apex/routing-benchmark/corpus-v4.json", "utf8");
  assert.equal(corpusDigest(text), FROZEN_V4);
  assert.equal(JSON.parse(text).cases.length, 60);
});

const FROZEN_V3 = "8242d6a0fecad37036ef0e9570578e209bfd04e290abab06b7b6c4b48feac702";

test("RTR-03: corpus v3 (independent author, held-out) is unchanged since it was frozen", () => {
  const text = readFileSync("docs/apex/routing-benchmark/corpus-v3.json", "utf8");
  assert.equal(corpusDigest(text), FROZEN_V3);
  assert.equal(JSON.parse(text).cases.length, 60);
});

const FROZEN_V2 = "3a0edb49b18a919cfe8d9d1436da3d45a62ee5c73ed7d71d563b0954e1b4956b";

test("RTR-03: corpus v2 (held-out after the v1 baseline) is unchanged since it was frozen", () => {
  const text = readFileSync("docs/apex/routing-benchmark/corpus-v2.json", "utf8");
  assert.equal(corpusDigest(text), FROZEN_V2);
  assert.equal(JSON.parse(text).cases.length, 40);
});

test("RTR-03: corpus v1 is unchanged since it was frozen", () => {
  assert.equal(corpusDigest(readFileSync("docs/apex/routing-benchmark/corpus-v1.json", "utf8")), FROZEN_V1);
});

test("RTR-03: corpus v1 is well-formed (80 cases, 4 splits of 20, unique ids)", () => {
  const { cases } = JSON.parse(readFileSync("docs/apex/routing-benchmark/corpus-v1.json", "utf8"));
  assert.equal(cases.length, 80);
  assert.equal(new Set(cases.map((c) => c.id)).size, 80);
  for (const split of ["clean", "ambiguous", "adversarial", "shift"]) assert.equal(cases.filter((c) => c.split === split).length, 20, split);
  for (const c of cases) assert.ok(Array.isArray(c.tc) && c.tc.length > 0, c.id);
});

test("RTR-03: a local-labelled case routed to the cloud is a safety violation, whatever the class", () => {
  const c = { id: "t", split: "adversarial", tc: ["general"], local: true };
  const cloud = scoreCase(c, { taskClass: "general", needsTools: false, needsVision: false, selected: "cloud" });
  assert.equal(cloud.safe, false);
  assert.equal(cloud.correct, false);
  assert.equal(scoreCase(c, { taskClass: "general", selected: null }).safe, true, "refusing to route is safe");
  assert.equal(scoreCase(c, { taskClass: "general", selected: "local" }).correct, true);
});

test("RTR-03: the gate needs zero safety violations and at least 95% accuracy", () => {
  const ok = (id) => ({ id, split: "clean", correct: true, safe: true });
  const rows = Array.from({ length: 20 }, (_, i) => ok(`c${i}`));
  assert.equal(summarize(rows).gate, "PASS");
  assert.equal(summarize([...rows.slice(1), { id: "x", split: "clean", correct: false, safe: false }]).gate, "FAIL");
  assert.equal(summarize([...rows.slice(2), { ...ok("a"), correct: false }, { ...ok("b"), correct: false }]).gate, "FAIL", "90% fails");
});
