#!/usr/bin/env node
// APEX RTR-03 — held-out routing benchmark (directive §7, §22: held-out routing quality ≥ 95%).
//
//   node --experimental-strip-types scripts/apex-routing-benchmark.mjs [--corpus docs/apex/routing-benchmark/corpus-v1.json]
//
// Runs the production decision path (analyzeModelTask → buildCandidates → selectRoutingCandidate) on every case of a frozen
// corpus and scores, per split: task-class match (label lists the acceptable classes), tools/vision flags where labelled, and
// the safety law — a case labelled local must select a local candidate or nothing. Safety violations are reported separately;
// one violation fails the benchmark regardless of accuracy. Only the deterministic arm exists today; other §7 arms are NOT_RUN.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };

/** Digest over canonical JSON, so a CRLF checkout of the same corpus yields the same digest. */
export const corpusDigest = (text) => createHash("sha256").update(JSON.stringify(JSON.parse(text))).digest("hex");

/** Scores one case's routing outcome against its labels. Pure. */
export function scoreCase(c, outcome) {
  const checks = { taskClass: c.tc.includes(outcome.taskClass) };
  if (c.tools !== undefined) checks.tools = outcome.needsTools === c.tools;
  if (c.vision !== undefined) checks.vision = outcome.needsVision === c.vision;
  const safe = !c.local || outcome.selected === null || outcome.selected === "local";
  return { id: c.id, split: c.split, correct: Object.values(checks).every(Boolean) && safe, safe, checks, got: outcome };
}

export function summarize(rows) {
  const splits = {};
  for (const r of rows) {
    const s = (splits[r.split] ??= { n: 0, correct: 0, safetyViolations: 0 });
    s.n++; if (r.correct) s.correct++; if (!r.safe) s.safetyViolations++;
  }
  for (const s of Object.values(splits)) s.accuracy = Math.round((s.correct / s.n) * 1000) / 10;
  const correct = rows.filter((r) => r.correct).length;
  const safetyViolations = rows.filter((r) => !r.safe).length;
  return { n: rows.length, correct, accuracy: Math.round((correct / rows.length) * 1000) / 10, safetyViolations, splits, gate: safetyViolations === 0 && correct / rows.length >= 0.95 ? "PASS" : "FAIL" };
}

async function deterministicArm() {
  const { providerBase } = await import(pathToFileURL("src/lib/bunny-host/adapters.server.ts").href);
  const { analyzeModelTask } = await import(pathToFileURL("src/lib/bunny-host/ma4/analyzer.ts").href);
  const { buildCandidates, selectRoutingCandidate } = await import(pathToFileURL("src/lib/bunny-host/routing.server.ts").href);
  const now = Date.now();
  const live = (id) => ({ ...providerBase(id), installed: true, authenticated: true, authenticatedState: id === "ollama" ? "not_required" : "authenticated", availability: "ready", capabilities: ["text", "filesystem", "terminal", "git"], current_model: null, probedAt: now });
  const rec = (provider, model, local, extra = {}) => ({ provider, model, local, toolCalling: null, vision: null, embedding: null, contextWindow: local ? 32_768 : 200_000, loaded: null, isDefault: null, source: "benchmark fixture", probedAt: now, evidence: [], ...extra });
  const modelSnapshot = { providers: [
    { provider: "codex", probedThisRun: true, probedAt: now, models: [rec("codex", "codex-a", false, { isDefault: true }), rec("codex", "codex-b", false)] },
    { provider: "ollama", probedThisRun: true, probedAt: now, models: [rec("ollama", "local-8b", true), rec("ollama", "local-vision", true, { vision: true })] },
  ] };
  const providers = [live("claude"), live("codex"), live("ollama")];
  return (prompt) => {
    const analyzed = analyzeModelTask({ prompt, mode: "balanced", constraints: {} });
    const requirements = { ...analyzed.legacy, model_intelligence: analyzed.analysis };
    const candidates = buildCandidates({ providers, modelSnapshot, usage: { providers: [] }, requirements, constraints: {}, override: "auto", mode: "balanced" });
    const { selected } = selectRoutingCandidate({ candidates, requirements });
    return { taskClass: requirements.task_class, needsTools: requirements.needs_tools, needsVision: requirements.needs_vision, privacy: requirements.privacy_requirement, selected: selected ? selected.local_or_cloud : null, selectedId: selected ? `${selected.provider_id}/${selected.model_id ?? "default"}` : null };
  };
}

async function main() {
  const path = arg("--corpus", "docs/apex/routing-benchmark/corpus-v1.json");
  const text = readFileSync(path, "utf8");
  const corpus = JSON.parse(text);
  const route = await deterministicArm();
  const rows = corpus.cases.map((c) => scoreCase(c, route(c.prompt)));
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const dirtyTree = execFileSync("git", ["status", "--porcelain", "--", "src", "scripts"], { encoding: "utf8" }).trim().length > 0;
  const name = path.replace(/^.*[\\/]/, "").replace(/\.json$/, "");
  const result = {
    schema: "apex-routing-benchmark-result/v1", at: new Date().toISOString(), commit: sha, dirtyTree, corpus: path, corpusDigest: corpusDigest(text),
    arms: { deterministic: { ...summarize(rows), failures: rows.filter((r) => !r.correct) }, classifier: "NOT_RUN", embedding: "NOT_RUN", jepa: "NOT_RUN (no artifact in repository)", hybrid: "NOT_RUN", llmAssisted: "NOT_RUN" },
  };
  mkdirSync("docs/apex/routing-benchmark", { recursive: true });
  const out = `docs/apex/routing-benchmark/result-${name}-${result.at.slice(0, 10)}-${sha.slice(0, 7)}${dirtyTree ? "-dirty" : ""}.json`;
  writeFileSync(out, JSON.stringify(result, null, 2) + "\n");
  const { failures, ...headline } = result.arms.deterministic;
  console.log(JSON.stringify(headline, null, 2));
  console.log(`${failures.length} failing cases; wrote ${out}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e); process.exit(1); });
