import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { canonical } from "./paths.server.ts";

/**
 * Agents of a Mission work in a private copy of the project. The owner's folder and its Git data stay out of their reach,
 * and only checked files come back at the end.
 *
 *   <data>/copies/<mission>/project   the copy: agents write here, with a throwaway `.git` that knows the real history
 *   <data>/copies/<mission>/base.git  Bunny's own record of the beginning, outside every folder an agent may write
 *
 * Bunny never runs Git on the copy's `.git`, because its settings are the agents' and can start programs. It compares with
 * `base.git`, whose settings are its own. File contents pass untouched: no filter, line-end rule or hook applies.
 */
const GIT = "/usr/bin/git", COPY_MS = 60_000, GIT_MS = 120_000;
export const COPIES = "copies";
export const copyHome = (data: string, id: string) => {
  if (!/^[\w-]{8,64}$/.test(id)) throw new Error("Invalid copy id.");
  return join(data, COPIES, id);
};
export const copyProject = (data: string, id: string) => join(copyHome(data, id), "project");

/** The private copy that holds this folder, or null. */
export function copyAround(data: string, folder: string): string | null {
  const all = canonical(join(data, COPIES)), at = canonical(folder), [id, project] = at.startsWith(`${all}/`) ? at.slice(all.length + 1).split("/") : [];
  return id && project === "project" ? join(all, id, project) : null;
}

/** The owner changed the same place, or a file may not come back. Nothing was written. */
export class CopyHeld extends Error {}

const run = (file: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; timeout?: number; ok?: number[] } = {}) => new Promise<{ code: number; out: Buffer }>((done, fail) => {
  const child = execFile(file, args, { cwd: options.cwd, env: options.env, timeout: options.timeout ?? GIT_MS, killSignal: "SIGKILL", maxBuffer: 512 * 1024 * 1024, encoding: "buffer" }, (error, out, err) => {
    const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
    if (code === 0 || options.ok?.includes(code)) done({ code, out }); else fail(new Error(`${basename(file)} ${args.find((arg) => !arg.startsWith("-")) ?? ""} failed: ${err.toString("utf8").trim().slice(-300) || error?.message}`));
  });
  child.stdin?.on("error", () => undefined); child.stdin?.end(options.input ?? "");
});
/** Without the owner's and the computer's settings, so none of them can start a program or change a file on its way. */
const bare = (): NodeJS.ProcessEnv => ({ PATH: "/usr/bin:/bin", HOME: "/var/empty", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" });
const own = (home: string) => (args: string[], options: { input?: string; ok?: number[] } = {}) =>
  run(GIT, args, { ...options, cwd: join(home, "project"), env: { ...bare(), GIT_DIR: join(home, "base.git"), GIT_WORK_TREE: join(home, "project") } });
const parts = (out: Buffer) => out.toString("utf8").split("\0").filter(Boolean);
const stat = (path: string): Stats | undefined => lstatSync(path, { throwIfNoEntry: false });

/** Whether a file is there under exactly this name: the disk of a Mac takes "README" and "readme" for the same. */
const exactly = (root: string) => { const seen = new Map<string, Set<string>>(); return (path: string): boolean => {
  let at = root;
  for (const name of path.split("/")) {
    if (!seen.has(at)) { let names: string[] = []; try { names = readdirSync(at); } catch { /* no folder */ } seen.set(at, new Set(names.map((one) => one.normalize("NFC")))); }
    if (!seen.get(at)!.has(name.normalize("NFC"))) return false;
    at = join(at, name);
  }
  return true;
}; };

/** Repositories inside the copy, never its own `.git`. Found by name, in any spelling the disk takes for the same. */
async function nested(project: string): Promise<string[]> {
  const { out } = await run("/usr/bin/find", [project, "-mindepth", "2", "-iname", ".git", "-prune", "-print0"], { ok: [1] });
  return parts(out);
}

/** The project's history for the agents: the objects are read from the real repository, nothing is written there. */
async function lendHistory(root: string, project: string) {
  const ask = (...args: string[]) => run(GIT, ["-c", "core.fsmonitor=false", ...args], { cwd: root, env: { ...bare(), HOME: homedir(), GIT_CONFIG_GLOBAL: undefined, GIT_CONFIG_NOSYSTEM: undefined } }).then(({ out }) => out.toString("utf8").trim(), () => "");
  const git = (args: string[], input?: string) => run(GIT, args, { cwd: project, env: bare(), input });
  const [top, objects, head, branch, format, name, email, shallow, refs] = await Promise.all([ask("rev-parse", "--show-toplevel"), ask("rev-parse", "--git-path", "objects"), ask("rev-parse", "--verify", "-q", "HEAD^{commit}"), ask("symbolic-ref", "-q", "--short", "HEAD"),
    ask("rev-parse", "--show-object-format"), ask("config", "--get", "user.name"), ask("config", "--get", "user.email"), ask("rev-parse", "--git-path", "shallow"), ask("for-each-ref", "--format=create %(refname) %(objectname)", "refs/heads", "refs/remotes", "refs/tags")]);
  const known = !!top && !!head && realpathSync(top) === realpathSync(root), at = known && branch ? branch : "main";
  await git(["init", "-q", "--template=", `--object-format=${known && format ? format : "sha1"}`, "-b", at]);
  if (name) await git(["config", "user.name", name]);
  if (email) await git(["config", "user.email", email]);
  if (!known) return;
  writeFileSync(join(project, ".git/objects/info/alternates"), `${realpathSync(resolve(root, objects))}\n`);
  const cut = resolve(root, shallow);
  if (shallow && existsSync(cut)) writeFileSync(join(project, ".git/shallow"), readFileSync(cut));
  await git(["update-ref", "HEAD", head]);
  const others = refs.split("\n").filter((line) => line && !line.startsWith(`create refs/heads/${at} `));
  // A branch with an unusual state is not worth a failed copy.
  if (others.length) await git(["update-ref", "--stdin"], `${others.join("\n")}\n`).catch(() => undefined);
  await git(["read-tree", "HEAD"]);
}

/** What the project's rules leave out: build results, installed packages, local settings. A folder stands for all in it. */
async function ignored(home: string): Promise<Record<string, string>> {
  const { out } = await own(home)(["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"]);
  return Object.fromEntries(parts(out).map((path) => { const info = path.endsWith("/") ? undefined : stat(join(home, "project", path)); return [path, info ? `${info.size}:${info.mtimeMs}` : ""]; }));
}

/** Makes the copy, or throws and leaves nothing. */
export async function makeCopy(data: string, id: string, root: string): Promise<{ project: string; base: string }> {
  const home = copyHome(data, id), project = join(home, "project");
  rmSync(home, { recursive: true, force: true }); mkdirSync(home, { recursive: true, mode: 0o700 });
  try {
    // Shares the disk blocks with the original until one side changes. Takes a second for 10,000 files.
    await run("/bin/cp", ["-c", "-R", "-p", `${root}/`, project], { timeout: COPY_MS });
    for (const path of [join(project, ".git"), ...(await nested(project))]) rmSync(path, { recursive: true, force: true });
    const git = own(home);
    await run(GIT, ["init", "-q", "--bare", "--template=", "--object-format=sha1", join(home, "base.git")], { env: bare() });
    for (const [key, value] of [["core.bare", "false"], ["core.autocrlf", "false"], ["core.safecrlf", "false"], ["core.fileMode", "true"], ["core.ignoreCase", "false"], ["core.symlinks", "true"], ["core.protectHFS", "true"], ["core.protectNTFS", "true"], ["gc.auto", "0"], ["core.looseCompression", "0"]]) await git(["config", key!, value!]);
    mkdirSync(join(home, "base.git/info"), { recursive: true });
    // The last word on every file: its bytes stay as they are, whatever the project's own rules say.
    writeFileSync(join(home, "base.git/info/attributes"), "* -text -eol -crlf -filter -ident -working-tree-encoding -diff -merge\n");
    const asked = (args: string[]) => run(GIT, args, { cwd: root, env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined } }).then(({ out }) => out.toString("utf8").trim(), () => "");
    const [exclude, wide] = await Promise.all([asked(["rev-parse", "--git-path", "info/exclude"]), asked(["config", "--path", "--get", "core.excludesFile"])]);
    const rules = [exclude && resolve(root, exclude), wide || join(homedir(), ".config/git/ignore")].flatMap((file) => { try { return file ? [readFileSync(file, "utf8")] : []; } catch { return []; } });
    writeFileSync(join(home, "base.git/info/exclude"), [".DS_Store", "node_modules/", ...rules, ""].join("\n"));
    await lendHistory(root, project);
    // Files the project keeps although its rules leave them out count too.
    const { out: kept } = await run(GIT, ["ls-files", "-z"], { cwd: project, env: bare() });
    const there = parts(kept).filter((path) => { const info = stat(join(project, path)); return info?.isFile() || info?.isSymbolicLink(); });
    if (there.length) await git(["update-index", "--add", "-z", "--stdin"], { input: there.join("\0") });
    await git(["add", "-A"]);
    const base = (await git(["write-tree"])).out.toString("utf8").trim();
    writeFileSync(join(home, "ignored.json"), JSON.stringify(await ignored(home)));
    return { project: realpathSync(project), base };
  } catch (error) { dropCopy(data, id); throw error; }
}

export function dropCopy(data: string, id: string) { rmSync(copyHome(data, id), { recursive: true, force: true, maxRetries: 3 }); }

interface Change { path: string; kind: "file" | "link" | "gone"; mode: string; from: string | null; to: string | null }
export interface Returned { changed: string[]; removed: string[]; merged: string[]; /** Files that run later, by themselves or with the next usual command. */ runsLater: string[]; /** Left in the copy, because the project's rules leave them out. */ left: string[] }

/** Git hooks and settings of tools, package scripts, builds, CI, and everything marked as a program. */
const RUNS_LATER = /(^|\/)(package\.json|[^/]*lock[^/]*\.(json|ya?ml)|yarn\.lock|\.npmrc|\.envrc|\.gitmodules|\.gitattributes|\.mcp\.json|Makefile|Rakefile|Gemfile|Dockerfile|[^/]*\.(gradle|gradle\.kts|podspec|xcconfig|command|sh|zsh|bash)|setup\.(py|cfg)|conftest\.py|pyproject\.toml|build\.rs|CLAUDE\.md|AGENTS\.md|[^/]*\.config\.[cm]?[jt]s|project\.pbxproj)$|(^|\/)(\.husky|\.githooks|\.github|\.gitlab|\.circleci|\.vscode|\.idea|\.claude|\.cursor|\.codex|\.devcontainer)\//i;
const blob = (bytes: Buffer) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
const list = (paths: string[]) => paths.slice(0, 5).join(", ") + (paths.length > 5 ? ` and ${paths.length - 5} more` : "");

/**
 * Brings the finished work into the owner's folder. Everything is looked at first: a file the owner changed meanwhile is
 * merged, or everything is held back. May be repeated after a crash: what is already there counts as done.
 */
export async function bringBack(data: string, id: string, root: string, base: string, still: () => void = () => undefined): Promise<Returned> {
  const home = copyHome(data, id), project = join(home, "project"), git = own(home), top = realpathSync(root);
  if (!stat(project)?.isDirectory()) throw new CopyHeld("the private copy is gone");
  // A repository an agent made inside would hide its files. The files come back, the repository does not.
  for (const path of await nested(project)) rmSync(path, { recursive: true, force: true });
  // From nothing, so that a name which only changed its letters counts as changed. Files kept against the rules come after.
  await git(["read-tree", "--empty"]); await git(["add", "-A"]);
  const [known, seen] = await Promise.all([git(["ls-tree", "-r", "-z", "--name-only", base]), git(["ls-files", "-z"])]), have = new Set(parts(seen.out)), inCopy = exactly(project);
  const kept = parts(known.out).filter((path) => !have.has(path) && inCopy(path) && !stat(join(project, path))!.isDirectory());
  if (kept.length) await git(["update-index", "--add", "-z", "--stdin"], { input: kept.join("\0") });
  const after = (await git(["write-tree"])).out.toString("utf8").trim();
  const raw = parts((await git(["diff-tree", "-r", "-z", "--no-renames", base, after])).out), changes: Change[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [, mode, from, to] = raw[i]!.slice(1).split(" ") as [string, string, string, string], none = /^0+$/;
    if (!["000000", "100644", "100755", "120000"].includes(mode)) throw new CopyHeld(`${raw[i + 1]} is a repository of its own`);
    changes.push({ path: raw[i + 1]!, mode, kind: mode === "000000" ? "gone" : mode === "120000" ? "link" : "file", from: none.test(from) ? null : from, to: none.test(to) ? null : to });
  }
  await checkRepositories(git, after, changes);

  const out = join(home, "out"); rmSync(out, { recursive: true, force: true }); mkdirSync(out);
  const wanted = changes.filter((change) => change.to);
  // From Bunny's own record, not from the copy: what was checked is what arrives.
  if (wanted.length) await git(["checkout-index", "-f", "-z", "--stdin", `--prefix=${out}/`], { input: wanted.map((change) => change.path).join("\0") });

  const gone = new Set(changes.filter((change) => change.kind === "gone").map((change) => change.path.toLowerCase()));
  const named = exactly(top), conflicts: string[] = [], todo: { change: Change; bytes?: Buffer; target?: string }[] = [], merged: string[] = [];
  for (const change of changes) {
    const at = join(top, change.path), up = dirname(at);
    if (isAbsolute(change.path) || change.path.split("/").some((part) => part === ".." || /^\.git$/i.test(part))) throw new CopyHeld(`${change.path} is no place for a file of the project`);
    // No folder on the way may lead somewhere else.
    for (let folder = up; folder !== top; folder = dirname(folder)) { const info = stat(folder); if (info && !info.isDirectory()) { if (info.isSymbolicLink() || !gone.has(relative(top, folder).toLowerCase())) conflicts.push(change.path); break; } }
    const now = stat(at), there = !now ? null : now.isSymbolicLink() ? { link: true, bytes: Buffer.from(readlinkSync(at)) } : now.isFile() ? { link: false, bytes: readFileSync(at) } : "folder" as const;
    if (there === "folder") { conflicts.push(change.path); continue; }
    const hash = there && blob(there.bytes);
    if (change.kind === "gone") { if (!there || !named(change.path)) continue; if (hash !== change.from) conflicts.push(change.path); else todo.push({ change }); continue; }
    const from = join(out, change.path), target = change.kind === "link" ? readlinkSync(from) : undefined, bytes = change.kind === "file" ? readFileSync(from) : undefined;
    if (target !== undefined && (isAbsolute(target) || relative(top, resolve(up, target)).split("/")[0] === ".." || resolve(up, target).toLowerCase().startsWith(join(top, ".git").toLowerCase()))) throw new CopyHeld(`${change.path} is a link that leads out of the project`);
    // The same name in other letters, which this change removes.
    const renamed = there && !change.from && gone.has(change.path.toLowerCase()) && !named(change.path);
    if (there && !renamed && hash === change.to && there.link === (change.kind === "link") && (change.kind === "link" || !!(now!.mode & 0o111) === (change.mode === "100755"))) continue;
    if (hash === change.from || hash === change.to || renamed) { todo.push({ change, bytes, target }); continue; }
    const both = there && !there.link && change.from && bytes ? await merge(git, home, there.bytes, change.from, bytes) : null;
    if (both) { todo.push({ change, bytes: both }); merged.push(change.path); } else conflicts.push(change.path);
  }
  if (conflicts.length) throw new CopyHeld(`you changed ${conflicts.length === 1 ? "a file" : "files"} there meanwhile that the agent changed too: ${list(conflicts)}`);

  // The last moment to stop: from here to the end nothing else gets a turn.
  still();
  const changed: string[] = [], removed: string[] = [];
  for (const { change } of todo.filter((one) => one.change.kind === "gone")) {
    unlinkSync(join(top, change.path)); removed.push(change.path);
    for (let up = dirname(join(top, change.path)); up !== top && !readdirSync(up).length; up = dirname(up)) rmdirSync(up);
  }
  for (const { change, bytes, target } of todo.filter((one) => one.change.kind !== "gone")) {
    const at = join(top, change.path), fresh = join(dirname(at), `.bunny-${randomUUID().slice(0, 8)}`), before = stat(at);
    mkdirSync(dirname(at), { recursive: true });
    try {
      if (target !== undefined) symlinkSync(target, fresh);
      else {
        writeFileSync(fresh, bytes!, { flag: "wx" });
        const mode = before?.isFile() ? before.mode & 0o777 : stat(fresh)!.mode & 0o777;
        chmodSync(fresh, change.mode === "100755" ? mode | 0o100 | ((mode & 0o044) >> 2) : mode & ~0o111);
      }
      renameSync(fresh, at);
    } catch (error) { rmSync(fresh, { force: true }); throw error; }
    changed.push(change.path);
  }
  const before = JSON.parse(readFileSync(join(home, "ignored.json"), "utf8")) as Record<string, string>;
  const left = Object.entries(await ignored(home)).filter(([path, state]) => before[path] !== state && !/(^|\/)(node_modules\/|\.DS_Store$)/.test(path)).map(([path]) => path);
  const program = new Set(changes.filter((change) => change.mode === "100755").map((change) => change.path));
  return { changed, removed, merged, runsLater: changed.filter((path) => program.has(path) || RUNS_LATER.test(path)), left };
}

/** Git takes any folder with these names for a repository and reads its settings, which can start programs. */
async function checkRepositories(git: ReturnType<typeof own>, tree: string, changes: Change[]) {
  const near = new Set(changes.filter((change) => change.to).flatMap(({ path }) => { const found = /^(.*?\/)?(HEAD|config|commondir|objects|refs)(\/|$)/i.exec(path); return found ? allPlaces(path) : []; }));
  if (!near.size) return;
  const all = new Set<string>();
  for (const path of parts((await git(["ls-tree", "-r", "-z", "--name-only", tree])).out)) { const names = path.toLowerCase().split("/"); for (let i = 1; i <= names.length; i++) all.add(names.slice(0, i).join("/")); }
  for (const place of near) { const has = (name: string) => all.has(`${place}${name}`); if (has("head") && (has("commondir") || (has("objects") && has("refs")))) throw new CopyHeld(`${place || "the project folder "}would become a Git repository of its own`); }
}
const allPlaces = (path: string) => { const names = path.toLowerCase().split("/"); return names.flatMap((name, i) => (/^(head|config|commondir|objects|refs)$/.test(name) ? [names.slice(0, i).map((one) => `${one}/`).join("")] : [])); };

/** Both sides' changes in one text, or null where they touch the same lines. */
async function merge(git: ReturnType<typeof own>, home: string, mine: Buffer, base: string, theirs: Buffer): Promise<Buffer | null> {
  if (mine.includes(0) || theirs.includes(0)) return null;
  const folder = join(home, "merge"); rmSync(folder, { recursive: true, force: true }); mkdirSync(folder);
  const files = ["mine", "base", "theirs"].map((name) => join(folder, name));
  writeFileSync(files[0]!, mine); writeFileSync(files[1]!, (await git(["cat-file", "blob", base])).out); writeFileSync(files[2]!, theirs);
  return git(["merge-file", "-p", "-q", ...files]).then(({ out }) => out, () => null);
}

/** Copies nobody needs any more. */
export function sweepCopies(data: string, keep: (id: string) => boolean) {
  let names: string[] = []; try { names = readdirSync(join(data, COPIES)); } catch { return; }
  for (const id of names) if (/^[\w-]{8,64}$/.test(id) && !keep(id)) { try { dropCopy(data, id); } catch { /* the next start tries again */ } }
}
