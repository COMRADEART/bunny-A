import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { freemem, totalmem } from "node:os";

/** macOS keeps closed files in inactive pages and hands them back on demand, so "free" alone badly understates what a model can use. */
export function parseVmStat(text: string): number | null {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const pages = (name: string) => Number(new RegExp(`^Pages ${name}:\\s+(\\d+)`, "m").exec(text)?.[1]);
  const bytes = page * (pages("free") + pages("inactive") + pages("speculative"));
  return Number.isFinite(bytes) && bytes > 0 ? bytes : null;
}
/** Linux MemAvailable counts reclaimable cache as free; os.freemem() (MemFree) does not and overstates pressure. */
function linuxAvailable(): number | null {
  try {
    const match = /^MemAvailable:\s+(\d+)\s*kB/m.exec(readFileSync("/proc/meminfo", "utf8"));
    return match ? Number(match[1]) * 1024 : null;
  } catch { return null; }
}

let sampled = { at: -Infinity, bytes: null as number | null };
/** Asked on every scheduling decision, so one reading serves for a second. */
function macAvailable(): number | null {
  const now = performance.now();
  if (now - sampled.at < 1_000) return sampled.bytes;
  let bytes: number | null = null;
  try { bytes = parseVmStat(execFileSync("/usr/bin/vm_stat", { encoding: "utf8", timeout: 1_000, stdio: ["ignore", "pipe", "ignore"] })); } catch { /* fall back to os.freemem */ }
  sampled = { at: now, bytes };
  return bytes;
}

/** Memory a new local model could use without swapping. */
export function availableMemoryBytes(): number {
  const reading = process.platform === "darwin" ? macAvailable() : process.platform === "linux" ? linuxAvailable() : null;
  return Math.min(totalmem(), reading ?? freemem());
}
