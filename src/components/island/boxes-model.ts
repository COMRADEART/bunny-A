/** Agent boxes card model (sandbox phase 1). Pure: the card and its tests read the same helpers. */
import type { BoxDiff, BoxRecord, ConsoleLine, Skipped } from "../../lib/bunny-host/ma4/box-types.ts";

export type Tone = "ok" | "busy" | "warn" | "off";

export function boxStatus(box: BoxRecord): { label: string; tone: Tone } {
  if (box.state === "blocked") return { label: "Blocked", tone: "warn" };
  if (box.state === "closed") return { label: "Stopped", tone: "off" };
  if (box.state === "starting") return { label: "Starting", tone: "busy" };
  return box.runs.some((run) => run.state === "running") ? { label: "Running a command", tone: "busy" } : { label: "Ready", tone: "ok" };
}

/**
 * Splits a typed command into argv the way a shell would for plain words and quotes, with no expansion, pipes or
 * variables (the box gets argv, never a shell line). Returns null for an empty or unbalanced line.
 */
export function parseCommand(line: string): string[] | null {
  const argv: string[] = [];
  let word = "", quote: '"' | "'" | null = null, started = false, escaped = false;
  for (const char of line) {
    // Backslashes follow sh rules: outside quotes one escapes any character; inside double quotes only " \ $ and `
    // (so python3 -c "print(\"hi\")" works and "a\nb" keeps its \n); inside single quotes nothing is special.
    if (escaped) { word += quote === '"' && !'"\\$`'.includes(char) ? "\\" + char : char; escaped = false; started = true; continue; }
    if (char === "\\" && quote !== "'") { escaped = true; started = true; continue; }
    if (quote) { if (char === quote) quote = null; else word += char; continue; }
    if (char === '"' || char === "'") { quote = char; started = true; continue; }
    if (/\s/.test(char)) { if (started) { argv.push(word); word = ""; started = false; } continue; }
    word += char; started = true;
  }
  if (quote || escaped) return null;
  if (started) argv.push(word);
  return argv.length ? argv : null;
}

export function diffSummary(diff: BoxDiff | null): string {
  if (!diff) return "No diff taken yet.";
  if (!diff.changes.length) return "No changes in the box.";
  const added = diff.changes.reduce((n, c) => n + c.added, 0), removed = diff.changes.reduce((n, c) => n + c.removed, 0);
  return `${diff.changes.length} file${diff.changes.length === 1 ? "" : "s"} changed, +${added} −${removed}${diff.truncated ? " (box too large to list fully)" : ""}`;
}

const REASONS: Record<Skipped["reason"], string> = { link: "links", secret: "secrets", "ignored-folder": "ignored folders", "too-large": "too large", limit: "over the limit", unreadable: "unreadable", name: "unusable names", outside: "outside the folder" };
export function skippedSummary(skipped: Skipped[]): string {
  if (!skipped.length) return "Nothing left behind.";
  const counts = new Map<string, number>();
  for (const s of skipped) counts.set(REASONS[s.reason], (counts.get(REASONS[s.reason]) ?? 0) + 1);
  return `Left behind: ${[...counts].map(([reason, n]) => `${n} ${reason}`).join(", ")}.`;
}

/** The console as one text block, newest last. Commands are prefixed so the owner sees what ran. */
export function consoleText(lines: ConsoleLine[]): string {
  return lines.map((line) => (line.kind === "system" ? `# ${line.text}\n` : line.kind === "command" ? `${line.text}\n` : line.text)).join("");
}
