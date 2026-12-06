/**
 * Agent boxes: what goes in and what comes out.
 *  - pullIn reads ONE approved project folder, read-only, into memory: links and junctions are skipped (never
 *    followed), every file is re-checked inside the folder after canonicalization, and secrets, .git and dependency
 *    folders stay behind. The box receives copies; it never sees the Windows folder.
 *  - changeset compares what went in with a box snapshot and produces a line diff for the owner to review. Nothing is
 *    written back to the project here; applying a change is a separate, owner-approved step (phase 2).
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, sep } from "node:path";
import { canonical, within } from "../../bunny-missions/paths.server.ts";
import type { BoxSnapshot } from "./box-session.server.ts";
import type { DiffLine, Skipped } from "./box-types.ts";
export type { DiffLine, Skipped } from "./box-types.ts";

export const PULL_LIMITS = { maxFiles: 5000, maxBytes: 64 * 1024 * 1024, maxFileBytes: 2 * 1024 * 1024, maxDepth: 32 };
const SKIP_DIRS = new Set([".git", ".hg", ".svn", "node_modules", ".venv", "venv", "__pycache__", ".next", ".turbo", "dist", "build", ".cache"]);
const SECRET = [/^\.env(\..*)?$/i, /\.(pem|key|p12|pfx|keystore|jks|kdbx)$/i, /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, /^\.(npmrc|pypirc|netrc|git-credentials)$/i, /^credentials(\..*)?$/i, /secrets?\.(json|ya?ml|toml)$/i];
const SEGMENT = /^[^/\\\0]{1,255}$/;

export type PulledFile = { path: string; size: number; sha256: string; content: Buffer };
export type PullIn = { root: string; files: Map<string, PulledFile>; skipped: Skipped[]; bytes: number; truncated: boolean };

export const isSecretName = (name: string): boolean => SECRET.some(rule => rule.test(name));
export const sha256 = (data: Buffer): string => createHash("sha256").update(data).digest("hex");

/** Reads the approved folder. `root` must already be the registered, verified project path. */
export function pullIn(root: string, limits = PULL_LIMITS): PullIn {
  const base = canonical(root);
  const files = new Map<string, PulledFile>();
  const skipped: Skipped[] = [];
  let bytes = 0, truncated = false;
  const walk = (dir: string, rel: string[], depth: number) => {
    if (truncated) return;
    let entries: string[];
    try { entries = readdirSync(dir).sort(); } catch { skipped.push({ path: rel.join("/") || ".", reason: "unreadable" }); return; }
    for (const name of entries) {
      const path = [...rel, name].join("/");
      if (!SEGMENT.test(name)) { skipped.push({ path, reason: "name" }); continue; }
      const full = join(dir, name);
      let info;
      try { info = lstatSync(full); } catch { skipped.push({ path, reason: "unreadable" }); continue; }
      // Links and junctions could point anywhere on the PC: they are listed, never followed.
      if (info.isSymbolicLink()) { skipped.push({ path, reason: "link" }); continue; }
      if (info.isDirectory()) {
        if (SKIP_DIRS.has(name) || depth >= limits.maxDepth) { skipped.push({ path, reason: "ignored-folder" }); continue; }
        walk(full, [...rel, name], depth + 1);
        if (truncated) return;
        continue;
      }
      if (!info.isFile()) continue;
      if (isSecretName(name)) { skipped.push({ path, reason: "secret" }); continue; }
      if (!within(base, full)) { skipped.push({ path, reason: "outside" }); continue; }
      if (info.size > limits.maxFileBytes) { skipped.push({ path, reason: "too-large" }); continue; }
      if (files.size >= limits.maxFiles || bytes + info.size > limits.maxBytes) { skipped.push({ path, reason: "limit" }); truncated = true; return; }
      let content: Buffer;
      try { content = readFileSync(full); } catch { skipped.push({ path, reason: "unreadable" }); continue; }
      bytes += content.length;
      files.set(path, { path, size: content.length, sha256: sha256(content), content });
    }
  };
  walk(base, [], 0);
  return { root: base, files, skipped, bytes, truncated };
}

/** A pull-in path written back with the platform separator, for display only. */
export const displayPath = (rel: string): string => rel.split("/").join(sep);

export type FileChange = {
  path: string;
  change: "added" | "modified" | "deleted";
  binary: boolean;
  tooLarge: boolean;
  before?: string;
  after?: string;
  afterSha256?: string;
  hunks: DiffLine[][];
  added: number;
  removed: number;
};
export type Changeset = { changes: FileChange[]; unchanged: number; ignoredLinks: string[]; truncated: boolean };

const textOf = (data: Buffer): string | null => (data.includes(0) ? null : data.toString("utf8"));
const MAX_DIFF_LINES = 4000;

/** Line diff by longest common subsequence, grouped into hunks with up to 3 lines of context. */
export function lineDiff(before: string, after: string, context = 3): { hunks: DiffLine[][]; added: number; removed: number } {
  const a = before === "" ? [] : before.split("\n"), b = after === "" ? [] : after.split("\n");
  const n = a.length, m = b.length;
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const lines: DiffLine[] = [];
  let i = 0, j = 0, added = 0, removed = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { lines.push({ kind: "same", text: a[i] }); i++; j++; }
    else if (j < m && (i >= n || table[i][j + 1] > table[i + 1][j])) { lines.push({ kind: "add", text: b[j++] }); added++; }
    else { lines.push({ kind: "del", text: a[i++] }); removed++; }
  }
  return { hunks: hunksOf(lines, context), added, removed };
}

/** Groups diff lines into hunks with exact leading and trailing context; changes closer than 2x context merge. */
function hunksOf(lines: DiffLine[], context: number): DiffLine[][] {
  const changes = lines.map((l, i) => (l.kind === "same" ? -1 : i)).filter(i => i >= 0);
  if (!changes.length) return [];
  const out: DiffLine[][] = [];
  let start = Math.max(0, changes[0] - context), end = Math.min(lines.length - 1, changes[0] + context);
  for (const index of changes.slice(1)) {
    if (index - context <= end + 1) end = Math.min(lines.length - 1, index + context);
    else { out.push(lines.slice(start, end + 1)); start = Math.max(0, index - context); end = Math.min(lines.length - 1, index + context); }
  }
  out.push(lines.slice(start, end + 1));
  return out;
}

/** What changed in the box compared with what was pulled in. A pure function of its inputs. */
export function changeset(baseline: Map<string, PulledFile>, snapshot: BoxSnapshot): Changeset {
  const changes: FileChange[] = [];
  const seen = new Set<string>();
  const ignoredLinks: string[] = [];
  let unchanged = 0;
  for (const file of snapshot.files) {
    if (file.kind !== "file") { ignoredLinks.push(file.path); continue; }
    seen.add(file.path);
    const before = baseline.get(file.path);
    if (before && file.sha256 === before.sha256) { unchanged++; continue; }
    // A body left out of the snapshot is compared by its sha256 above. Only an old-style entry with no hash falls back to size.
    if (before && file.omitted && file.sha256 === undefined && file.size === before.size) { unchanged++; continue; }
    const afterData = file.content !== undefined ? Buffer.from(file.content, "base64") : null;
    const beforeText = before ? textOf(before.content) : "";
    const afterText = afterData ? textOf(afterData) : null;
    const binary = beforeText === null || (afterData !== null && afterText === null);
    const tooLarge = afterData === null;
    const change: FileChange = { path: file.path, change: before ? "modified" : "added", binary, tooLarge, afterSha256: file.sha256, hunks: [], added: 0, removed: 0 };
    if (!binary && !tooLarge && beforeText !== null && afterText !== null) {
      change.before = beforeText; change.after = afterText;
      if (beforeText.split("\n").length + afterText.split("\n").length <= MAX_DIFF_LINES * 2) Object.assign(change, lineDiff(beforeText, afterText));
      else change.tooLarge = true;
    }
    changes.push(change);
  }
  if (!snapshot.truncated) {
    for (const [path, file] of baseline) {
      if (seen.has(path)) continue;
      const text = textOf(file.content);
      const change: FileChange = { path, change: "deleted", binary: text === null, tooLarge: false, before: text ?? undefined, hunks: [], added: 0, removed: 0 };
      if (text !== null && text.split("\n").length <= MAX_DIFF_LINES) Object.assign(change, lineDiff(text, ""));
      changes.push(change);
    }
  }
  changes.sort((x, y) => x.path.localeCompare(y.path));
  return { changes, unchanged, ignoredLinks, truncated: snapshot.truncated };
}
