// The long regression runs on several machines at once. This keeps the split complete: a stage or a share that no
// machine runs, or a final check that passes without them, would look green on GitHub.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { load } = createRequire(import.meta.url)("js-yaml");
const { jobs } = load(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"));
const stages = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts.test.split(" && ");

test("CI regression: every npm test stage runs, and a divided stage runs all its shares", () => {
  const runs = jobs["regression-part"].strategy.matrix.include.flatMap((part) => part.stages.trim().split(/\s+/));
  const byStage = new Map();
  for (const run of runs) {
    const [stage, share = "1/1"] = run.split(":");
    byStage.set(Number(stage), [...(byStage.get(Number(stage)) ?? []), share]);
  }
  assert.deepEqual([...byStage.keys()].sort(), stages.map((_, index) => index));
  for (const [stage, shares] of byStage) {
    const total = Number(shares[0].split("/")[1]);
    assert.deepEqual(shares.sort(), Array.from({ length: total }, (_, i) => `${i + 1}/${total}`), `stage ${stage}`);
    if (total > 1) assert.match(stages[stage], / --test( |$)/, "only a node --test command can be divided");
  }
});

test("CI regression: the required check passes only when every part passed", () => {
  const gate = jobs.regression;
  assert.equal(gate.name, "full MA3/MA4 regression (npm test)", "main's protection asks for this name");
  assert.deepEqual([gate.needs].flat(), ["regression-part"]);
  assert.match(String(gate.if), /always\(\)/, "GitHub counts a skipped required check as passed");
  assert.match(gate.steps[0].run, /\[ "\$RESULT" = success \]/);
  assert.equal(gate.steps[0].env.RESULT, "${{ needs.regression-part.result }}");
  assert.equal(jobs["regression-part"]["continue-on-error"], undefined);
  assert.ok(jobs["regression-part"].steps.every((step) => step["continue-on-error"] === undefined || step.id === "code"));
});

test("CI: fetching the code may hang once, but a job never goes on without it", () => {
  for (const [name, job] of Object.entries(jobs).filter(([name]) => name !== "regression")) {
    const [first, second] = job.steps;
    assert.match(first.uses, /^actions\/checkout@/, name);
    assert.deepEqual([first.id, first["continue-on-error"], first["timeout-minutes"] <= 5], ["code", true, true], name);
    assert.deepEqual([second.uses, second.if, second["continue-on-error"], second["timeout-minutes"] <= 5], [first.uses, "steps.code.outcome != 'success'", undefined, true], name);
    assert.deepEqual(second.with, first.with, "the second try fetches the same");
    assert.equal(job.steps.filter((step) => step["continue-on-error"]).length, 1, name);
  }
});
