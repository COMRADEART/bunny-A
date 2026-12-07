#!/usr/bin/env node
// APEX PRF-01 — reproducible performance baseline (directive §22).
//
//   node --experimental-strip-types scripts/apex-perf.mjs [--idle-seconds 30] [--out docs/apex/perf]
//
// Measures, on this machine:
//   1. Host cold start: spawn a disposable Host (scratch BUNNY_HOST_DATA_DIRECTORY, free port, never the
//      owner's installed Host or port 43119) and time until GET /health answers 200.
//   2. Idle CPU and memory of the Host process tree after a settle period (Windows only).
//   3. Warm routing decision core p50/p95/p99: the same analyzeModelTask → buildCandidates →
//      selectRoutingCandidate path TaskManager runs, in-process on a fixed provider fixture. It excludes
//      snapshot collection and provider probing, which the decision reads from caches.
//   4. Lotus retrieval p50/p95/p99: rank() over a corpus filled to Lotus's own storage limits for
//      4 agent scopes + 5 project scopes (the largest set one caller can be authorized to read in this
//      fixture), with seeded queries.
// Writes one JSON record per run; nothing is averaged across machines and no number is hard-coded.
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir, cpus, totalmem } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function percentiles(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const at = (p) => s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
  const r = (v) => Math.round(v * 1000) / 1000;
  return { n: s.length, p50: r(at(50)), p95: r(at(95)), p99: r(at(99)), max: r(s[s.length - 1]) };
}

export function mulberry32(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const freePort = () => new Promise((resolve, reject) => { const s = createServer(); s.unref(); s.on("error", reject); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

/** CPU seconds and memory of a Windows process tree rooted at pid. */
function windowsTree(pid) {
  const ps = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name;
$ids = @(${pid}); $i = 0
while ($i -lt $ids.Count) { $p = $ids[$i]; $ids += @($all | Where-Object { $_.ParentProcessId -eq $p } | ForEach-Object { $_.ProcessId }); $i++ }
$procs = Get-Process -Id $ids -ErrorAction SilentlyContinue
[pscustomobject]@{ names = @($procs | ForEach-Object { $_.ProcessName }); cpuSeconds = [double](($procs | ForEach-Object { $_.TotalProcessorTime.TotalSeconds }) | Measure-Object -Sum).Sum; workingSet = [double](($procs | ForEach-Object { $_.WorkingSet64 }) | Measure-Object -Sum).Sum; privateBytes = [double](($procs | ForEach-Object { $_.PrivateMemorySize64 }) | Measure-Object -Sum).Sum } | ConvertTo-Json -Compress`;
  const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8" });
  const { names, cpuSeconds, workingSet, privateBytes } = JSON.parse(out);
  return { names: [].concat(names ?? []), cpuSeconds, workingSet, privateBytes };
}

async function measureHost(idleSeconds) {
  const data = mkdtempSync(join(tmpdir(), "apex-perf-host-"));
  const port = await freePort();
  const t0 = performance.now();
  const child = spawn(process.execPath, ["--experimental-strip-types", "scripts/bunny-host.mjs"], {
    env: { ...process.env, BUNNY_HOST_DATA_DIRECTORY: data, BUNNY_HOST_PORT: String(port) },
    stdio: "ignore", windowsHide: true,
  });
  let exited = null;
  child.on("exit", (code) => { exited = code; });
  const result = { port, startupMs: null, idle: null, error: null };
  try {
    for (;;) {
      if (exited !== null) throw new Error(`Host exited with code ${exited} before /health answered`);
      if (performance.now() - t0 > 120_000) throw new Error("Host did not answer /health within 120 s");
      try { const res = await fetch(`http://127.0.0.1:${port}/health`); if (res.ok) break; } catch { /* not listening yet */ }
      await sleep(25);
    }
    result.startupMs = Math.round(performance.now() - t0);
    if (process.platform !== "win32") { result.idle = { skipped: "idle tree sampling is implemented for Windows only" }; return result; }
    // shortcut: Windows-only tree sampling via CIM; add a /proc reader if a Linux or macOS baseline is ever needed.
    await sleep(15_000); // settle: startup probes and first snapshots finish
    const a = windowsTree(child.pid); const ta = performance.now();
    await sleep(idleSeconds * 1000);
    const b = windowsTree(child.pid); const tb = performance.now();
    const wall = (tb - ta) / 1000;
    result.idle = {
      windowSeconds: Math.round(wall * 10) / 10,
      settleSeconds: 15,
      logicalCores: cpus().length,
      cpuPercentOfMachine: Math.round(((b.cpuSeconds - a.cpuSeconds) / (wall * cpus().length)) * 100 * 1000) / 1000,
      cpuPercentOfOneCore: Math.round(((b.cpuSeconds - a.cpuSeconds) / wall) * 100 * 1000) / 1000,
      workingSetMB: Math.round(b.workingSet / 1048576),
      privateMB: Math.round(b.privateBytes / 1048576),
      processes: b.names,
    };
  } catch (error) {
    result.error = String(error.message ?? error);
  } finally {
    if (process.platform === "win32") { try { execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* already gone */ } }
    else child.kill("SIGKILL");
    await sleep(500);
    try { rmSync(data, { recursive: true, force: true }); } catch { /* best effort; scratch dir */ }
  }
  return result;
}

const PROMPTS = [
  "Summarize the tradeoffs of two caching approaches", "Fix the failing unit test in the parser module", "Refactor this repository to remove the duplicated config loader",
  "What is 17 times 23?", "Write a haiku about autumn", "Restart the service and report status", "Review this diff for security issues",
  "Translate this paragraph into French", "Plan a three step migration from REST to gRPC", "Explain why the build is slow",
  "Generate a JSON schema for a user profile", "Research the latest approaches to speculative decoding", "Rename the variable foo to bar across the project",
  "Draft an email declining the meeting politely", "Prove that the sum of two even numbers is even", "Find the memory leak in the voice worker",
  "List the files changed in the last commit", "Compare SQLite and Postgres for a local-first app", "Write integration tests for the pairing flow",
  "Keep this private: summarize my medical notes", "Describe the architecture of the notch window", "Optimize this SQL query",
  "Convert the CSV export to markdown", "Verify the release checksum matches", "Brainstorm names for a productivity app",
  "Debug the race condition in the scheduler", "Implement pagination for the missions list", "What changed between version 2 and 3?",
  "Outline a talk about local AI", "Check whether the approval flow handles revocation",
];

async function measureRouting() {
  const { providerBase } = await import(pathToFileURL("src/lib/bunny-host/adapters.server.ts").href);
  const { analyzeModelTask } = await import(pathToFileURL("src/lib/bunny-host/ma4/analyzer.ts").href);
  const { buildCandidates, selectRoutingCandidate } = await import(pathToFileURL("src/lib/bunny-host/routing.server.ts").href);
  const now = Date.now();
  const live = (id) => ({ ...providerBase(id), installed: true, authenticated: true, authenticatedState: id === "ollama" ? "not_required" : "authenticated", availability: "ready", capabilities: ["text", "filesystem", "terminal", "git"], current_model: null, probedAt: now });
  const rec = (provider, model, local, extra = {}) => ({ provider, model, local, toolCalling: null, vision: null, embedding: null, contextWindow: local ? 32_768 : 200_000, loaded: null, isDefault: null, source: "apex-perf fixture", probedAt: now, evidence: [], ...extra });
  const modelSnapshot = { providers: [
    { provider: "codex", probedThisRun: true, probedAt: now, models: [rec("codex", "codex-a", false, { isDefault: true }), rec("codex", "codex-b", false), rec("codex", "codex-c", false)] },
    { provider: "ollama", probedThisRun: true, probedAt: now, models: [rec("ollama", "local-8b", true), rec("ollama", "local-14b", true), rec("ollama", "local-vision", true, { vision: true }), rec("ollama", "local-coder", true)] },
  ] };
  const providers = [live("claude"), live("codex"), live("ollama")];
  const decide = (prompt) => {
    const analyzed = analyzeModelTask({ prompt, mode: "balanced", constraints: {} });
    const requirements = { ...analyzed.legacy, model_intelligence: analyzed.analysis };
    const candidates = buildCandidates({ providers, modelSnapshot, usage: { providers: [] }, requirements, constraints: {}, override: "auto", mode: "balanced" });
    return selectRoutingCandidate({ candidates, requirements });
  };
  for (let i = 0; i < 300; i++) decide(PROMPTS[i % PROMPTS.length]); // warm-up (JIT)
  const samples = [];
  let selected = 0;
  for (let round = 0; round < 50; round++) for (const prompt of PROMPTS) {
    const t = performance.now(); const s = decide(prompt); samples.push(performance.now() - t); if (s.selected) selected++;
  }
  return { unit: "ms", scope: "analyzeModelTask + buildCandidates + selectRoutingCandidate, in-process, 3 providers / 8 candidates, 30 prompts × 50 rounds after 300 warm-up", selectedRate: selected / samples.length, ...percentiles(samples) };
}

async function measureLotus() {
  const { rank, LOTUS_LIMITS, LOTUS_LAYERS } = await import(pathToFileURL("src/lib/bunny-host/lotus.ts").href);
  const rnd = mulberry32(20261130);
  const vocab = "project notch voice router memory approval android pairing theme glass agent mission schedule calendar email invoice budget travel recipe python rust windows driver latency battery release signing contract meeting family music workout reading garden".split(" ");
  const pick = () => vocab[Math.floor(rnd() * vocab.length)];
  const phrase = (n) => Array.from({ length: n }, pick).join(" ");
  const trusts = ["user", "host", "model", "untrusted"];
  const scopes = [...[1, 2, 3, 4].map((n) => `agent:${n}`), ...[1, 2, 3, 4, 5].map((n) => `project:p${n}`)];
  const now = Date.now();
  const memories = [];
  for (const scope of scopes) for (const layer of LOTUS_LAYERS) for (let i = 0; i < LOTUS_LIMITS.perLayer[layer]; i++)
    memories.push({ id: `${scope}-${layer}-${i}`, scope, layer, key: phrase(2), value: phrase(12 + Math.floor(rnd() * 30)), trust: trusts[Math.floor(rnd() * 4)], provenance: "apex-perf", sources: [], revision: 1, createdAt: now - Math.floor(rnd() * 30 * 864e5), updatedAt: now - Math.floor(rnd() * 30 * 864e5) });
  const queries = Array.from({ length: 200 }, () => phrase(3 + Math.floor(rnd() * 4)));
  for (let i = 0; i < 20; i++) rank(memories, queries[i], now);
  const samples = []; let hits = 0;
  for (const q of queries) { const t = performance.now(); hits += rank(memories, q, now).length; samples.push(performance.now() - t); }
  return { unit: "ms", scope: `rank() over ${memories.length} memories (${scopes.length} scopes at storage limits), 200 seeded queries, limit ${LOTUS_LIMITS.retrieve}`, corpus: memories.length, meanHits: hits / queries.length, ...percentiles(samples) };
}

async function main() {
  const idleSeconds = Number(arg("--idle-seconds", "30"));
  const out = arg("--out", "docs/apex/perf");
  const sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const dirty = execFileSync("git", ["status", "--porcelain", "--", "src", "scripts", "native"], { encoding: "utf8" }).trim().length > 0;
  const record = {
    schema: "apex-perf/v1", at: new Date().toISOString(), commit: sha, dirtyTree: dirty,
    machine: { platform: process.platform, cpu: cpus()[0]?.model, logicalCores: cpus().length, totalMemGB: Math.round(totalmem() / 1073741824), node: process.version },
    routing: await measureRouting(),
    lotus: await measureLotus(),
    host: await measureHost(idleSeconds),
  };
  mkdirSync(out, { recursive: true });
  const file = join(out, `perf-${record.at.slice(0, 10)}-${sha.slice(0, 7)}.json`);
  writeFileSync(file, JSON.stringify(record, null, 2) + "\n");
  console.log(JSON.stringify(record, null, 2));
  console.log(`wrote ${file}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e); process.exit(1); });
