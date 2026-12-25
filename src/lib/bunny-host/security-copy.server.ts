import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";

/**
 * The closed-off copy a security round works on, and the only way back into the owner's project. Nothing is written
 * back over a file that changed since the copy was made, and nothing outside the project folder is ever touched.
 */
export const COPY_LIMITS = { files: 300, chars: 200_000, /** Names kept of what was left out. */ named: 2_000 } as const;
const SKIPPED = new Set(["node_modules", "dist", "build"]);
export type Refused = { file: string; why: string };

const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
}
/** Only the owner may read it: a project can hold passwords. Replaced in one go, so a crash leaves the old or the new file. */
function put(path: string, content: string | Uint8Array, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.bunny-${process.pid}.tmp`;
  try { writeFileSync(tmp, content, { mode, flag: "wx" }); chmodSync(tmp, mode); renameSync(tmp, path); } catch (error) { rmSync(tmp, { force: true }); throw error; }
}

export function copyProject(root: string, to: string): { left: string[]; hashes: Record<string, string> } {
  const left: string[] = [], hashes: Record<string, string> = {};
  let count = 0;
  mkdirSync(to, { recursive: true, mode: 0o700 });
  const leave = (name: string) => { if (left.length < COPY_LIMITS.named) left.push(name); };
  const list = (folder: string) => readdirSync(join(root, folder), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  const walk = (entries: ReturnType<typeof list>, folder: string) => {
    for (const entry of entries) {
      const name = posix.join(folder, entry.name), full = count >= COPY_LIMITS.files;
      if (full || entry.name.startsWith(".") || SKIPPED.has(entry.name) || (!entry.isFile() && !entry.isDirectory())) { leave(name); continue; }
      if (entry.isDirectory()) {
        let inside: ReturnType<typeof list>;
        try { inside = list(name); } catch { leave(name); continue; } // may not be opened, or is gone by now
        walk(inside, name);
        continue;
      }
      const path = join(root, name);
      let bytes: Buffer | null = null;
      // One character is at most four bytes, so a larger file need not even be read.
      try { if (lstatSync(path).size <= COPY_LIMITS.chars * 4) bytes = readFileSync(path); } catch { /* left out below */ }
      const text = bytes && textOf(bytes);
      if (!bytes || text === null || text.length > COPY_LIMITS.chars) { leave(name); continue; }
      put(join(to, name), bytes);
      hashes[name] = sha(bytes);
      count++;
    }
  };
  walk(list(""), "");
  return { left, hashes };
}

export function readCopy(folder: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name), text = textOf(readFileSync(path));
    if (text !== null) files.set(relative(folder, path).split(sep).join("/"), text);
  }
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
}
/** Writes into the copy only. */
export const writeCopy = (folder: string, file: string, content: string) => put(place(folder, file), content);

/** The full path of a project file. Throws for anything that is or leads outside, links included. */
function place(root: string, file: string): string {
  if (!file || file.startsWith("/") || file.includes("\\") || file.includes("\0") || posix.normalize(file) !== file || file.split("/").some((part) => part.startsWith("."))) throw new Error("This is not a file of the project.");
  let path = root;
  for (const part of file.split("/")) {
    path = join(path, part);
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("A link leads somewhere else here.");
  }
  return path;
}
const hashAt = (path: string) => (existsSync(path) ? sha(readFileSync(path)) : null);
const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Saved = { file: string; before: string | null; after: string; mode: number; /** Folders that did not exist before, deepest first. */ folders: string[] };

export function applyFixes(input: { root: string; copy: string; hashes: Readonly<Record<string, string>>; files: readonly string[]; backup: string; /** Only says what would be refused. */ dryRun?: boolean }): { written: string[]; refused: Refused[] } {
  const written: string[] = [], refused: Refused[] = [], ready: (Saved & { path: string; content: Buffer })[] = [];
  for (const file of input.files) {
    try {
      const path = place(input.root, file), now = hashAt(path);
      if (now !== (input.hashes[file] ?? null)) throw new Error("It changed since the copy was made, so your version stays.");
      const fixed = place(input.copy, file);
      if (!existsSync(fixed)) throw new Error("Bunny's repaired version of it is no longer there.");
      const content = readFileSync(fixed), folders: string[] = [];
      for (let folder = posix.dirname(file); folder !== "." && !existsSync(join(input.root, folder)); folder = posix.dirname(folder)) folders.push(folder);
      ready.push({ file, path, content, before: now, after: sha(content), mode: now === null ? 0o644 : lstatSync(path).mode & 0o777, folders });
    } catch (error) { refused.push({ file, why: why(error) }); }
  }
  if (input.dryRun) return { written, refused };
  // Everything needed to go back is on disk before the first file of the project changes.
  for (const item of ready) if (item.before !== null) put(join(input.backup, "files", item.file), readFileSync(item.path));
  put(join(input.backup, "saved.json"), JSON.stringify(ready.map(({ file, before, after, mode, folders }): Saved => ({ file, before, after, mode, folders }))));
  for (const item of ready) {
    try {
      mkdirSync(dirname(item.path), { recursive: true });
      put(item.path, item.content, item.mode);
      written.push(item.file);
    } catch (error) { refused.push({ file: item.file, why: why(error) }); }
  }
  return { written, refused };
}

export function undoFixes(input: { root: string; backup: string }): { restored: string[]; refused: Refused[] } {
  const saved = JSON.parse(readFileSync(join(input.backup, "saved.json"), "utf8")) as Saved[], restored: string[] = [], refused: Refused[] = [];
  for (const item of saved) {
    try {
      const path = place(input.root, item.file), now = hashAt(path);
      if (now === item.before) continue; // never written, or already back
      if (now !== item.after) throw new Error("It changed after the fix, so your version stays.");
      if (item.before === null) {
        rmSync(path);
        for (const folder of item.folders) if (!readdirSync(join(input.root, folder)).length) rmdirSync(join(input.root, folder));
      } else put(path, readFileSync(join(input.backup, "files", item.file)), item.mode);
      restored.push(item.file);
    } catch (error) { refused.push({ file: item.file, why: why(error) }); }
  }
  return { restored, refused };
}

export type DiffLine = { kind: " " | "-" | "+" | "…"; text: string };
/** What changed, with three lines around it. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before ? before.split("\n") : [], b = after.split("\n"), all: DiffLine[] = [];
  let start = 0, end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end), y = b.slice(start, b.length - end);
  for (const text of a.slice(0, start)) all.push({ kind: " ", text });
  if (x.length * y.length > 4_000_000) all.push(...x.map((text): DiffLine => ({ kind: "-", text })), ...y.map((text): DiffLine => ({ kind: "+", text })));
  else {
    const width = y.length + 1, same = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) same[i * width + j] = x[i] === y[j] ? same[(i + 1) * width + j + 1]! + 1 : Math.max(same[(i + 1) * width + j]!, same[i * width + j + 1]!);
    for (let i = 0, j = 0; i < x.length || j < y.length;) {
      if (i < x.length && j < y.length && x[i] === y[j]) { all.push({ kind: " ", text: x[i]! }); i++; j++; }
      else if (i < x.length && (j >= y.length || same[(i + 1) * width + j]! >= same[i * width + j + 1]!)) all.push({ kind: "-", text: x[i++]! });
      else all.push({ kind: "+", text: y[j++]! });
    }
  }
  for (const text of a.slice(a.length - end)) all.push({ kind: " ", text });
  if (all.every((line) => line.kind === " ")) return [];
  const near = all.map((_, index) => all.slice(Math.max(0, index - 3), index + 4).some((line) => line.kind !== " "));
  return all.flatMap((line, index): DiffLine[] => (near[index] ? [line] : index === 0 || near[index - 1] ? [{ kind: "…", text: "" }] : []));
}
