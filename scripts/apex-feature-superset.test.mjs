import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

// APEX §6/§30: the capability registry may not claim more than the repository can show.
const doc = JSON.parse(readFileSync("docs/apex/FEATURE_SUPERSET.json", "utf8"));
const snapshot = JSON.parse(readFileSync("docs/apex/competitor-snapshot.json", "utf8"));
const known = new Set(snapshot.repos.flatMap((r) => [r.repo, r.resolved].filter(Boolean)));

test("capability ids are unique and statuses come from the APEX vocabulary", () => {
  const ids = doc.capabilities.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const c of doc.capabilities) assert.ok(doc.statuses.includes(c.status), `${c.id}: ${c.status}`);
});

test("every cited Bunny evidence path exists", () => {
  for (const c of doc.capabilities) for (const p of c.bunnyEvidence) assert.ok(existsSync(p), `${c.id}: missing ${p}`);
});

test("implemented claims cite evidence; verified claims cite qualification", () => {
  for (const c of doc.capabilities) {
    if (c.status === "IMPLEMENTED_UNVERIFIED") assert.ok(c.bunnyEvidence.length > 0, `${c.id} claims implementation without evidence`);
    if (c.status.startsWith("VERIFIED_")) assert.ok(c.qualificationEvidence?.length, `${c.id} claims ${c.status} without qualification evidence`);
  }
});

test("competitor references point at registry entries", () => {
  for (const c of doc.capabilities) for (const r of c.competitorRefs) assert.ok(known.has(r), `${c.id}: ${r} not in competitor registry`);
});
