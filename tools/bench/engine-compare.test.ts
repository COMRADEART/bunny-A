import test from "node:test";
import assert from "node:assert/strict";
import { FROZEN_BENCHMARK_TASKS } from "./live-benchmark.server.ts";
import { checkTask, formatReport, taskPrompt, verdict, type CompareRow } from "./engine-compare.ts";

const baselineRows = (): CompareRow[] => [
  { name: "1 short question (tok/s)", ollama: 100, engine: 100, higherIsBetter: true },
  { name: "4 short questions (tok/s)", ollama: 200, engine: 210, higherIsBetter: true },
  { name: "Time to first word (ms)", ollama: 400, engine: 380, higherIsBetter: false },
];

test("verdict: 5 % slower in one row passes, 6 % slower fails", () => {
  // higherIsBetter: 95 vs 100 is 5 % slower (pass), 94 vs 100 is 6 % slower (fail).
  const okHigh = baselineRows();
  okHigh[0]!.engine = 95;
  assert.equal(verdict(okHigh, { ollama: 58, engine: 58 }), "pass");

  const failHigh = baselineRows();
  failHigh[0]!.engine = 94;
  assert.equal(verdict(failHigh, { ollama: 58, engine: 58 }), "fail");

  // lowerIsBetter: 420 vs 400 is 5 % slower (pass), 424 vs 400 is 6 % slower (fail).
  const okLow = baselineRows();
  okLow[2]!.engine = 420;
  assert.equal(verdict(okLow, { ollama: 58, engine: 58 }), "pass");

  const failLow = baselineRows();
  failLow[2]!.engine = 424;
  assert.equal(verdict(failLow, { ollama: 58, engine: 58 }), "fail");
});

test("verdict: one fewer correct answer than Ollama fails, equal or better passes", () => {
  assert.equal(verdict(baselineRows(), { ollama: 55, engine: 54 }), "fail");
  assert.equal(verdict(baselineRows(), { ollama: 55, engine: 55 }), "pass");
  assert.equal(verdict(baselineRows(), { ollama: 55, engine: 56 }), "pass");
});

test("verdict: non-finite values fail", () => {
  const nanRow = baselineRows();
  nanRow[0]!.engine = Number.NaN;
  assert.equal(verdict(nanRow, { ollama: 50, engine: 50 }), "fail");
  assert.equal(verdict(baselineRows(), { ollama: 50, engine: Number.NaN }), "fail");
});

test("frozen benchmark prompts and checks work independently of the frozen model constant", () => {
  assert.equal(FROZEN_BENCHMARK_TASKS.length, 60);
  const direct = FROZEN_BENCHMARK_TASKS.find((t) => t.id === "DIR-02")!;
  assert.equal(checkTask(direct, "1081"), true);
  assert.equal(checkTask(direct, "1082"), false);

  const withFiles = FROZEN_BENCHMARK_TASKS.find((t) => t.referenceFiles && Object.keys(t.referenceFiles).length > 0)!;
  const prompt = taskPrompt(withFiles);
  assert.match(prompt, /\[FILE CONTEXT\]:/);
  for (const name of Object.keys(withFiles.referenceFiles!)) assert.ok(prompt.includes(name));
});

test("formatReport includes every row, quality score, verdict, and not-measured section", () => {
  const md = formatReport({
    date: "2027-01-01",
    model: "qwen3:30b-a3b",
    hardware: "Apple Silicon, 32 GB",
    rows: [
      { name: "1 short question (tok/s)", ollama: 50, engine: 47, higherIsBetter: true },
      { name: "Goal after restart (s)", ollama: 20, engine: 8, higherIsBetter: false },
    ],
    quality: { ollama: 58, engine: 58, total: 60 },
    notMeasured: ["Windows", "Embeddings", "Images"],
  });
  assert.match(md, /qwen3:30b-a3b/);
  assert.match(md, /1 short question \(tok\/s\).*50.*47/);
  assert.match(md, /58 \/ 60/);
  assert.match(md, /Verdict:\*\* fail/i);
  assert.match(md, /Not measured/i);
});
