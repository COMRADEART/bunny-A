// Local fixture benchmark. Do not substitute personal chat history.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { cpus, platform, release } from "node:os";
import { decideNeed } from "../../src/lib/bunny-host/request-need.server.ts";
const model = process.argv[2];
if (!model) throw Error("Pass an installed local Ollama model name.");
const base = "http://127.0.0.1:11434";
const tags = await (await fetch(base + "/api/tags")).json();
const tag = tags.models.find(
  (m) =>
    m.name === model && m.size > 0 && !m.remote_host && !m.remote_model && !/cloud/i.test(m.name),
);
if (!tag) throw Error("Expected an installed local model");
const fixture =
  process.argv[3] === "--phase4"
    ? "intent-phase4.txt"
    : process.argv[3] === "--holdout"
      ? "intent-holdout.txt"
      : "intent.txt";
const cases = readFileSync(new URL(fixture, import.meta.url), "utf8")
  .trim()
  .split(/\r?\n/);
const loaded = (await (await fetch(base + "/api/ps")).json()).models.some((m) => m.name === model);
const report = {
  loadedAtStart: loaded,
  fixture,
  revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  dirty: Boolean(execFileSync("git", ["status", "--porcelain"]).length),
  os: [platform(), release()],
  hardware: cpus()[0]?.model,
  model,
  digest: tag.digest,
  context: 8192,
  cases: [],
};
let expected;
for (const line of cases) {
  if (line.startsWith("[")) {
    expected = line.slice(1, -1);
    continue;
  }
  const start = performance.now();
  const decision = await decideNeed({
    text: line,
    before: null,
    base,
    model,
    context: report.context,
    signal: new AbortController().signal,
  });
  const entry = {
    id: report.cases.length + 1,
    expected,
    ...decision,
    ms: Math.round(performance.now() - start),
  };
  report.cases.push(entry);
  if (expected !== entry.needs) console.error(entry.id, expected, entry.needs, entry.by);
}
const counts = ["answer", "work", "research"].map((kind) => {
  const rows = report.cases.filter((r) => r.expected === kind);
  if (rows.length !== 40) throw Error(kind + " count " + rows.length);
  return rows.filter((r) => r.needs === kind).length;
});
console.error(counts, "unsure", report.cases.filter((r) => r.by === "unsure").length);
console.log(JSON.stringify({ ...report, counts }, null, 2));
if (Math.min(...counts) < 36 || counts.reduce((a, b) => a + b) < 114) process.exitCode = 1;
