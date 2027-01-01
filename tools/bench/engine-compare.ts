/**
 * Measures Bunny's own engine against Ollama on the same GGUF model file, one engine in memory at a time.
 *
 * Usage (only when no Goal is running and enough memory is free):
 *   node --experimental-strip-types tools/bench/engine-compare.ts [--model qwen3:30b-a3b] [--rounds 2] [--out docs/superpowers/specs/2027-01-01-bunny-engine-measurement.md]
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { engineBinary, engineFile } from "../../src/lib/orch/engine-models.server.ts";
import { EngineProcess, freeMemory } from "../../src/lib/orch/engine-process.server.ts";
import { localOllamaUrl, ollamaInfo, ollamaUnload } from "../../src/lib/orch/model-gateway.server.ts";
import { FROZEN_BENCHMARK_TASKS, type BenchmarkTask } from "./live-benchmark.server.ts";

export interface CompareRow {
  name: string;
  ollama: number;
  engine: number;
  higherIsBetter: boolean;
}

export interface QualityScore {
  ollama: number;
  engine: number;
}

export interface CompareReport {
  date: string;
  model: string;
  hardware: string;
  rows: readonly CompareRow[];
  quality: QualityScore & { total: number };
  notes?: readonly string[];
  notMeasured: readonly string[];
}

const SLOWER_LIMIT = 0.05;
const EPS = 1e-9;

/**
 * Pass when every measured row is at most 5 % slower than Ollama and quality has at least as many correct answers.
 */
export function verdict(rows: readonly CompareRow[], quality: QualityScore): "pass" | "fail" {
  if (!Number.isFinite(quality.ollama) || !Number.isFinite(quality.engine)) return "fail";
  if (quality.engine < quality.ollama) return "fail";
  for (const row of rows) {
    if (!Number.isFinite(row.ollama) || !Number.isFinite(row.engine)) return "fail";
    if (row.ollama <= 0) {
      if (row.higherIsBetter ? row.engine < row.ollama : row.engine > row.ollama) return "fail";
      continue;
    }
    const worseRatio = row.higherIsBetter
      ? (row.ollama - row.engine) / row.ollama
      : (row.engine - row.ollama) / row.ollama;
    if (worseRatio > SLOWER_LIMIT + EPS) return "fail";
  }
  return "pass";
}

/** Formats one frozen task's prompt, including any reference files, independent of the frozen model constant. */
export function taskPrompt(task: BenchmarkTask): string {
  const entries = Object.entries(task.referenceFiles ?? {});
  if (!entries.length) return task.prompt;
  const context = entries.map(([name, content]) => `File: ${name}\n${content}`).join("\n---\n");
  return `${task.prompt}\n\n[FILE CONTEXT]:\n${context}\n[/FILE CONTEXT]`;
}

/** Evaluates one model output against the task's deterministic check. */
export function checkTask(task: BenchmarkTask, output: string): boolean {
  if (task.validator) return task.validator(output, task.referenceFiles ?? {});
  if (task.expectedPattern) return task.expectedPattern.test(output.trim());
  if (task.expectedOutputSubstring) return output.includes(task.expectedOutputSubstring);
  return false;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function deltaLabel(row: CompareRow): string {
  if (row.ollama === 0) return "n/a";
  const pct = row.higherIsBetter
    ? ((row.engine - row.ollama) / row.ollama) * 100
    : ((row.ollama - row.engine) / row.ollama) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

/** Formats the measurement table and verdict as Markdown. */
export function formatReport(report: CompareReport): string {
  const outcome = verdict(report.rows, report.quality);
  const lines: string[] = [
    `# Bunny Engine vs Ollama: measured ${report.date}`,
    "",
    `${report.hardware}. Model: \`${report.model}\` (same GGUF file in both engines, one engine in memory at a time).`,
    "",
    "| Metric | Ollama | Bunny Engine | Difference |",
    "|---|---:|---:|---:|",
    ...report.rows.map((r) => `| ${r.name} | ${fmt(r.ollama)} | ${fmt(r.engine)} | ${deltaLabel(r)} |`),
    `| Frozen benchmark quality (temp 0) | ${report.quality.ollama} / ${report.quality.total} | ${report.quality.engine} / ${report.quality.total} | ${report.quality.engine - report.quality.ollama >= 0 ? "+" : ""}${report.quality.engine - report.quality.ollama} |`,
    "",
    `**Verdict:** ${outcome}`,
    "",
  ];
  if (report.notes?.length) {
    lines.push("## Notes", "", ...report.notes.map((n) => `- ${n}`), "");
  }
  lines.push("## Not measured", "", ...report.notMeasured.map((n) => `- ${n}`), "");
  return lines.join("\n");
}

// ---- Live measurement runner ----

type RunnerClient = {
  ask(input: {
    messages: { role: "system" | "user" | "assistant"; content: string }[];
    numPredict: number;
    temperature?: number;
    seed?: number;
  }): Promise<{ text: string; evalCount: number; firstWordMs: number; totalMs: number }>;
  restart(): Promise<void>;
  close(): Promise<void>;
  peakMemoryMiB(): number;
};

function rssMiB(pattern: string): number {
  try {
    const out = execFileSync("pgrep", ["-f", pattern], { encoding: "utf8" }).trim();
    const pids = out.split(/\s+/).filter(Boolean);
    if (!pids.length) return 0;
    const rssOut = execFileSync("ps", ["-o", "rss=", "-p", pids.join(",")], { encoding: "utf8" });
    const kb = rssOut.trim().split(/\s+/).reduce((sum, v) => sum + (Number(v) || 0), 0);
    return Math.round(kb / 1024);
  } catch {
    return 0;
  }
}

async function consumeStream(response: Response, startedAt: number): Promise<{ text: string; evalCount: number; firstWordMs: number; totalMs: number }> {
  if (!response.ok || !response.body) {
    throw new Error(`Model request failed with HTTP ${response.status}: ${await response.text().catch(() => "")}`);
  }
  const decoder = new TextDecoder();
  let buffer = "", text = "", evalCount = 0, firstWordMs = -1;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.trim()) continue;
      const part = JSON.parse(line) as { message?: { content?: string }; done?: boolean; eval_count?: number };
      const piece = part.message?.content ?? "";
      if (piece && firstWordMs < 0) firstWordMs = performance.now() - startedAt;
      text += piece;
      if (part.done) evalCount = part.eval_count ?? evalCount;
    }
  }
  if (buffer.trim()) {
    const part = JSON.parse(buffer) as { message?: { content?: string }; done?: boolean; eval_count?: number };
    const piece = part.message?.content ?? "";
    if (piece && firstWordMs < 0) firstWordMs = performance.now() - startedAt;
    text += piece;
    if (part.done) evalCount = part.eval_count ?? evalCount;
  }
  const totalMs = performance.now() - startedAt;
  return { text, evalCount: evalCount || Math.max(1, Math.ceil(text.length / 4)), firstWordMs: firstWordMs < 0 ? totalMs : firstWordMs, totalMs };
}

function makeLongDocument(salt: string): string {
  const paragraph = (i: number) =>
    `Section ${i} (${salt}): The scheduling subsystem assigns local inference work across bounded memory slots while keeping one interactive slot free for the owner. Batching reads tokens in fixed chunks so cancellation takes effect promptly and shared conversation prefixes avoid redundant prefill computation across follow-up steps.\n`;
  // ~85 paragraphs -> ~4,270 tokens for Qwen3 tokenizer.
  return Array.from({ length: 85 }, (_, i) => paragraph(i + 1)).join("\n");
}

function makeGoalSteps(salt: string): { title: string; file: string; body: string }[] {
  return Array.from({ length: 6 }, (_, i) => ({
    title: `Step ${i + 1}: update module-${i + 1}.ts`,
    file: `src/module-${i + 1}.ts`,
    body: `// ${salt} module ${i + 1}\n` + Array.from({ length: 20 }, (__, j) => `export function fn_${i + 1}_${j}(x: number): number { return x + ${i + j + 1}; }`).join("\n"),
  }));
}

async function createOllamaClient(base: string, model: string): Promise<RunnerClient> {
  let peak = 0;
  const sample = () => { peak = Math.max(peak, rssMiB("ollama")); };
  const waitUnloaded = async () => {
    await ollamaUnload(base, model);
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const res = await ollamaInfo(base, "/api/ps", AbortSignal.timeout(4_000));
      const data = (await res.json()) as { models?: { name?: string }[] };
      if (!data.models?.length) return;
      await new Promise((r) => setTimeout(r, 300));
    }
  };
  return {
    async ask({ messages, numPredict, temperature = 0, seed = 1 }) {
      const started = performance.now();
      const response = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model, stream: true, think: false, messages, options: { num_predict: numPredict, temperature, seed } }),
      });
      const out = await consumeStream(response, started);
      sample();
      return out;
    },
    async restart() {
      await waitUnloaded();
    },
    async close() {
      await waitUnloaded();
    },
    peakMemoryMiB() { return peak; },
  };
}

async function createEngineClient(model: string, cacheDir: string): Promise<RunnerClient> {
  let peak = 0;
  const binary = engineBinary();
  let proc = new EngineProcess({ binary, cacheDir, freeMemory });
  let seq = 0;
  const sample = () => { peak = Math.max(peak, rssMiB("bunny-engine")); };
  return {
    async ask({ messages, numPredict, temperature = 0, seed = 1 }) {
      const started = performance.now();
      const response = await proc.generate({
        id: `bench-${++seq}`,
        model,
        cls: "background",
        kind: "chat",
        body: { model, stream: true, think: false, messages, options: { num_predict: numPredict, temperature, seed } },
        signal: new AbortController().signal,
      });
      const out = await consumeStream(response, started);
      sample();
      return out;
    },
    async restart() {
      await proc.close();
      proc = new EngineProcess({ binary, cacheDir, freeMemory });
    },
    async close() {
      await proc.close();
    },
    peakMemoryMiB() { return peak; },
  };
}

async function measureThroughput(client: RunnerClient, count: number, longDoc: boolean, round: number): Promise<{ tokPerSec: number; ttftMs: number }> {
  const started = performance.now();
  const requests = Array.from({ length: count }, (_, i) => {
    const salt = `r${round}-c${count}-i${i}-${Date.now()}`;
    const content = longDoc
      ? `${makeLongDocument(salt)}\n\nSummarize the main mechanism in 3 concise paragraphs.`
      : `Write a short technical note about local model slot scheduling (ref ${salt}).`;
    return client.ask({ messages: [{ role: "user", content }], numPredict: 200, temperature: 0, seed: 1 });
  });
  const results = await Promise.all(requests);
  const wallSec = (performance.now() - started) / 1000;
  const totalTokens = results.reduce((sum, r) => sum + r.evalCount, 0);
  const avgTtft = results.reduce((sum, r) => sum + r.firstWordMs, 0) / results.length;
  return { tokPerSec: totalTokens / wallSec, ttftMs: avgTtft };
}

async function measureGoal(client: RunnerClient, salt: string): Promise<number> {
  const steps = makeGoalSteps(salt);
  const sharedSystem = `You are implementing a 6-file TypeScript utility (${salt}). Keep every response concise.\n\n${makeLongDocument(salt)}`;
  const started = performance.now();
  let accumulated = "";
  for (const step of steps) {
    accumulated += `\n--- ${step.file} ---\n${step.body}\n`;
    await client.ask({
      messages: [
        { role: "system", content: sharedSystem },
        { role: "user", content: `${accumulated}\nReview ${step.title} and list one sentence of verification.` },
      ],
      numPredict: 60,
      temperature: 0,
      seed: 1,
    });
  }
  return (performance.now() - started) / 1000;
}

async function measureQuality(client: RunnerClient): Promise<number> {
  let passed = 0;
  for (const task of FROZEN_BENCHMARK_TASKS) {
    const res = await client.ask({
      messages: [{ role: "user", content: taskPrompt(task) }],
      numPredict: 256,
      temperature: 0,
      seed: 1,
    });
    if (checkTask(task, res.text)) passed++;
  }
  return passed;
}

async function measureSide(factory: () => Promise<RunnerClient>, rounds: number) {
  const client = await factory();
  try {
    // Warm load so model load time is separated from steady-state measurements.
    await client.ask({ messages: [{ role: "user", content: "Say ready." }], numPredict: 8, temperature: 0, seed: 1 });
    const short1: number[] = [], short4: number[] = [], long1: number[] = [], long4: number[] = [], ttft: number[] = [];
    for (let r = 1; r <= rounds; r++) {
      const s1 = await measureThroughput(client, 1, false, r);
      short1.push(s1.tokPerSec);
      ttft.push(s1.ttftMs);
      short4.push((await measureThroughput(client, 4, false, r)).tokPerSec);
      long1.push((await measureThroughput(client, 1, true, r)).tokPerSec);
      long4.push((await measureThroughput(client, 4, true, r)).tokPerSec);
    }
    const goalSalt = `goal-${Date.now()}`;
    const goalSec = await measureGoal(client, goalSalt);
    await client.restart();
    const goalAfterRestartSec = await measureGoal(client, goalSalt);
    const quality = await measureQuality(client);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    return {
      short1: mean(short1),
      short4: mean(short4),
      long1: mean(long1),
      long4: mean(long4),
      ttftMs: mean(ttft),
      goalSec,
      goalAfterRestartSec,
      peakMiB: client.peakMemoryMiB(),
      quality,
    };
  } finally {
    await client.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string, fallback: string) => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
  };
  const model = flag("--model", "qwen3:30b-a3b");
  const rounds = Number(flag("--rounds", "2"));
  const outPath = args.includes("--out") ? flag("--out", "") : "";
  const force = args.includes("--force");

  if (!existsSync(engineBinary())) throw new Error("Engine binary is not built. Run: npm run build:engine");
  if (!engineFile(model)) throw new Error(`Model ${model} has no single GGUF file in Ollama's store.`);

  const base = localOllamaUrl();
  const ps = (await (await ollamaInfo(base, "/api/ps", AbortSignal.timeout(4_000))).json()) as { models?: { name?: string }[] };
  if (ps.models?.length && !force) {
    throw new Error(`Ollama already has a model loaded (${ps.models.map((m) => m.name).join(", ")}). Make sure no Goal is running, unload it, or pass --force.`);
  }

  const cacheDir = mkdtempSync(join(tmpdir(), "bunny-engine-bench-"));
  try {
    const ollama = await measureSide(() => createOllamaClient(base, model), rounds);
    const engine = await measureSide(() => createEngineClient(model, cacheDir), rounds);

    const rows: CompareRow[] = [
      { name: "1 short question (tok/s)", ollama: ollama.short1, engine: engine.short1, higherIsBetter: true },
      { name: "4 short questions (tok/s)", ollama: ollama.short4, engine: engine.short4, higherIsBetter: true },
      { name: "1 question about a long file (tok/s)", ollama: ollama.long1, engine: engine.long1, higherIsBetter: true },
      { name: "4 questions about a long file (tok/s)", ollama: ollama.long4, engine: engine.long4, higherIsBetter: true },
      { name: "Time to first word (ms)", ollama: ollama.ttftMs, engine: engine.ttftMs, higherIsBetter: false },
      { name: "Scripted Goal of six files (s)", ollama: ollama.goalSec, engine: engine.goalSec, higherIsBetter: false },
      { name: "Scripted Goal after restart (s)", ollama: ollama.goalAfterRestartSec, engine: engine.goalAfterRestartSec, higherIsBetter: false },
      { name: "Peak memory (MiB)", ollama: ollama.peakMiB, engine: engine.peakMiB, higherIsBetter: false },
    ];

    const report: CompareReport = {
      date: new Date().toISOString().slice(0, 10),
      model,
      hardware: `${cpus()[0]?.model ?? "Apple Silicon"}, ${Math.round(totalmem() / 2 ** 30)} GB`,
      rows,
      quality: { ollama: ollama.quality, engine: engine.quality, total: FROZEN_BENCHMARK_TASKS.length },
      notMeasured: [
        "Other models (split MLX models such as qwen3.5:9b and inkling-2-mini stay on Ollama in part 1)",
        "Images and embeddings (always routed to Ollama)",
        "Windows or Linux",
      ],
    };

    const markdown = formatReport(report);
    if (outPath) writeFileSync(outPath, markdown);
    process.stdout.write(markdown);
  } finally {
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
