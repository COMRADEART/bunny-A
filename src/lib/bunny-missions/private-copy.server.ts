import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, constants, createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync, type BigIntStats, type Stats } from "node:fs";
import { copyFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { canonical } from "./paths.server.ts";

/**
 * Agents of a Mission work in a private copy of the project. The owner's folder and its Git data stay out of their reach,
 * and only checked files come back at the end.
 *
 *   <data>/copies/<mission>/project   the copy: agents write here, with a throwaway `.git` that knows the real history
 *   <data>/copies/<mission>/base.git  Bunny's own record of the beginning, outside every folder an agent may write
 *   <data>/copies/<mission>/frozen    the copy while Bunny looks at it: moved there, no agent can change it any more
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

/** The owner changed the same place, or a file may not come back. */
export class CopyHeld extends Error {}
/** How many files had arrived in the owner's folder when bringing back failed. */
export const arrivedBefore = (error: unknown): number => (error as { arrived?: number } | null)?.arrived ?? 0;
/** More than this does not come back by itself. */
const MOST_BYTES = 2 * 1024 ** 3, MOST_FILES = 200_000, MOST_DEPTH = 120, MERGE_BYTES = 20 * 1024 ** 2;

const run = (file: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; timeout?: number; ok?: number[] } = {}) => new Promise<{ code: number; out: Buffer; err: string }>((done, fail) => {
  const child = execFile(file, args, { cwd: options.cwd, env: options.env, timeout: options.timeout ?? GIT_MS, killSignal: "SIGKILL", maxBuffer: 512 * 1024 * 1024, encoding: "buffer" }, (error, out, err) => {
    const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
    if (code === 0 || options.ok?.includes(code)) done({ code, out, err: err.toString("utf8") }); else fail(new Error(`${basename(file)} ${args.find((arg) => !arg.startsWith("-")) ?? ""} failed: ${err.toString("utf8").trim().slice(-300) || error?.message}`));
  });
  child.stdin?.on("error", () => undefined); child.stdin?.end(options.input ?? "");
});
/** Without the owner's and the computer's settings, so none of them can start a program or change a file on its way. */
const bare = (): NodeJS.ProcessEnv => ({ PATH: "/usr/bin:/bin", HOME: "/var/empty", LC_ALL: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" });
const own = (home: string, work = join(home, "project"), index?: string) => (args: string[], options: { input?: string; ok?: number[] } = {}) =>
  run(GIT, args, { ...options, cwd: work, env: { ...bare(), GIT_DIR: join(home, "base.git"), GIT_WORK_TREE: work, ...(index ? { GIT_INDEX_FILE: index } : {}) } });
const parts = (out: Buffer) => out.toString("utf8").split("\0").filter(Boolean);
/** Names that the disk of a Mac takes for the same, in other letters or with accents written another way, become equal. */
export const fold = (path: string) => path.normalize("NFD").split("\u0131").map((part) => part.toLowerCase().toUpperCase().toLowerCase()).join("\u0131").normalize("NFC"); // the disk keeps the i without a dot apart
const missing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as { code?: string }).code ?? "");
const stat = (path: string): Stats | undefined => { try { return lstatSync(path); } catch (error) { if (missing(error)) return undefined; throw error; } };

/** Only for a folder out of every agent's reach: a swapped folder would lead these programs elsewhere. Opens what is locked or unreadable, and takes away pipes and sockets, on which every reader would wait. */
const unlock = (folder: string) => run("/usr/bin/find", [folder,
  "(", "-flags", "+uchg,uappnd", "-exec", "/usr/bin/chflags", "-h", "nouchg,nouappnd", "{}", ";", "-false", ")",
  "-o", "(", "!", "-type", "l", "-acl", "-exec", "/bin/chmod", "-N", "{}", ";", "-false", ")",
  "-o", "(", "-type", "d", "!", "-perm", "-0700", "-exec", "/bin/chmod", "u+rwx", "{}", ";", "-false", ")",
  "-o", "(", "-type", "f", "!", "-perm", "-0400", "-exec", "/bin/chmod", "u+r", "{}", ";", "-false", ")",
  "-o", "(", "(", "-type", "p", "-o", "-type", "s", "-o", "-type", "b", "-o", "-type", "c", ")", "-exec", "/bin/rm", "-f", "{}", ";", ")"], { ok: [1] });
async function remove(folder: string) {
  if (!stat(folder)) return;
  await run("/bin/rm", ["-rf", folder]).catch(async () => { await unlock(folder); await run("/bin/rm", ["-rf", folder]); });
}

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
async function ignored(home: string, git = own(home), work = join(home, "project")): Promise<Record<string, string>> {
  const { out } = await git(["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"]);
  return Object.fromEntries(parts(out).map((path) => { const info = path.endsWith("/") ? undefined : stat(join(work, path)); return [path, info ? `${info.size}:${info.mtimeMs}` : ""]; }));
}

/** Makes the copy, or throws and leaves nothing. */
export async function makeCopy(data: string, id: string, root: string): Promise<{ project: string; base: string }> {
  const home = copyHome(data, id), project = join(home, "project");
  await dropCopy(data, id); mkdirSync(project, { recursive: true, mode: 0o700 }); mkdirSync(home, { recursive: true, mode: 0o700 });
  try {
    // Shares the disk blocks with the original until one side changes. Takes a second for 10,000 files.
    // Without the repository: it is not needed, and Git may be changing it right now.
    const all = readdirSync(root).filter((name) => !/^\.git$/i.test(name)).map((name) => join(root, name));
    for (let i = 0; i < all.length; i += 500) {
      const { code, err } = await run("/bin/cp", ["-c", "-R", "-p", ...all.slice(i, i + 500), `${project}/`], { timeout: COPY_MS, ok: [1] });
      // A build or a server that is running takes files away meanwhile; the copy is then as if made a moment later.
      if (code && (!err.trim() || err.trim().split("\n").some((line) => !line.endsWith(": No such file or directory")))) throw new Error(`cp failed: ${err.trim().slice(-300)}`);
    }
    await unlock(project);
    for (const path of await nested(project)) await remove(path);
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
  } catch (error) { await dropCopy(data, id).catch(() => undefined); throw error; }
}

/** First away from the agents, who may write only below `<id>/project`, then removed. */
export async function dropCopy(data: string, id: string) {
  const home = copyHome(data, id), old = join(data, COPIES, `.old-${id}-${randomUUID()}`);
  if (!stat(home)) return;
  renameSync(home, old); await remove(old);
}

/** Gives the copy back to the agents, also after a crash in the middle of bringing back. What a process left running put in its place meanwhile is not the work, and goes aside. */
export function thaw(data: string, id: string) {
  const home = copyHome(data, id), project = join(home, "project"), frozen = join(home, "frozen");
  for (let tries = 0; stat(frozen); tries++) {
    try { if (stat(project)) renameSync(project, join(home, `astray-${randomUUID()}`)); renameSync(frozen, project); }
    catch (error) { if (tries > 1000) throw error; } // it was put there again in between
  }
}

interface Change { path: string; kind: "file" | "link" | "gone"; mode: string; before: string; from: string | null; to: string | null }
export interface Returned { changed: string[]; removed: string[]; merged: string[]; /** Files that run later, by themselves or with the next usual command. */ runsLater: string[]; /** Left in the copy, because the project's rules leave them out. */ left: string[] }

/** Hooks and settings of tools, package scripts, builds, CI, and everything marked as a program. */
const RUNS_LATER = new RegExp([
  String.raw`(^|/)(package\.json|deno\.jsonc?|lerna\.json|pnpm-workspace\.yaml|brewfile|\.(lldbinit|gdbinit|gitconfig)|npm-shrinkwrap\.json|[^/]*lock[^/]*\.(json|ya?ml)|(yarn|cargo|uv|poetry|flake|deno|bun)\.lockb?|\.(npm|yarn|pnpm|env|bazel|mocha|eslint|babel|prettier|swc|lintstaged|stylelint)rc(\.[^/]*)?|\.yarnrc\.yml|\.pnp\.[^/]*|\.pnpmfile\.[^/]*|bunfig\.toml|\.gitmodules|\.gitattributes|\.mcp\.json|\.pre-commit-config\.yaml|lefthook[^/]*|\.?mise\.toml|\.tool-versions|\.travis\.yml|\.gitlab-ci\.yml|azure-pipelines\.yml|jenkinsfile[^/]*|appveyor\.yml)$`,
  String.raw`(^|/)((gnu)?makefile|[^/]*\.mk|cmakelists\.txt|[^/]*\.cmake|\.?justfile|taskfile\.ya?ml|rakefile|gemfile|podfile|fastfile|vagrantfile|procfile|dockerfile[^/]*|[^/]*\.dockerfile|(docker-)?compose[^/]*\.ya?ml|build(\.bazel)?|workspace(\.bazel)?|module\.bazel|meson\.build|pom\.xml|[^/]*\.gradle(\.kts)?|gradle[^/]*\.properties|gradlew?|mvnw|build\.(rs|zig|sbt|sh)|cargo\.toml|go\.(mod|work)|package\.swift|project\.pbxproj|[^/]*\.(podspec|gemspec|xcconfig|xcscheme|csproj|fsproj|vbproj|vcxproj|sln|props|targets|nix|command|sh|zsh|bash|fish|ps1|bat|cmd|code-workspace|pth))$`,
  String.raw`(^|/)(setup\.(py|cfg)|conftest\.py|sitecustomize\.py|noxfile\.py|tox\.ini|pytest\.ini|pyproject\.toml|pipfile|manage\.py|(claude|agents|gemini)\.md|\.cursorrules|\.clinerules|\.windsurfrules|[^/]*\.config\.[cm]?[jt]s|(gulpfile|gruntfile|jakefile)\.[^/]*)$`,
  String.raw`(^|/)(\.husky|\.githooks|\.git-hooks|\.github|\.gitlab|\.circleci|\.buildkite|\.vscode|\.idea|\.fleet|\.zed|\.claude|\.cursor|\.codex|\.gemini|\.clinerules|\.windsurf|\.devcontainer|\.cargo|\.mvn|\.yarn|\.config|\.bundle)/`,
].join("|"), "i");
const list = (paths: string[]) => paths.slice(0, 5).join(", ") + (paths.length > 5 ? ` and ${paths.length - 5} more` : "");
const pause = () => new Promise((done) => setImmediate(done));

/** What is at a place now, so that a later look tells whether anybody changed it since. */
const print = (path: string): string => { let info: BigIntStats; try { info = lstatSync(path, { bigint: true }); } catch (error) { if (missing(error)) return "none"; throw error; } return info.isDirectory() ? "folder" : `${info.ino}:${info.size}:${info.mode}:${info.mtimeNs}:${info.ctimeNs}`; };
async function hashOf(path: string, info: Stats): Promise<string> {
  const hash = createHash("sha1");
  if (info.isSymbolicLink()) { const target = Buffer.from(readlinkSync(path)); return hash.update(`blob ${target.length}\0`).update(target).digest("hex"); }
  hash.update(`blob ${info.size}\0`); for await (const part of createReadStream(path)) hash.update(part as Buffer);
  return hash.digest("hex");
}

/**
 * Brings the finished work into the owner's folder. Everything is looked at first: a file the owner changed meanwhile is
 * merged, or everything is held back. May be repeated after a crash: what is already there counts as done.
 * `still` is asked once, at the last moment before the first file is written; it throws to stop.
 */
export async function bringBack(data: string, id: string, root: string, base: string, still: () => void = () => undefined): Promise<Returned> {
  const home = copyHome(data, id), frozen = join(home, "frozen"), state = { arrived: 0 };
  thaw(data, id);
  if (!stat(join(home, "project"))) throw new CopyHeld("the private copy is gone");
  // Agents may write only below `project`. A process that one of them left running loses its hold with this one step.
  renameSync(join(home, "project"), frozen);
  try {
    // Asked now, when nobody can put a link in its place any more.
    if (!stat(frozen)?.isDirectory()) throw new CopyHeld("the private copy is gone");
    return await compareAndWrite(id, home, frozen, realpathSync(root), base, still, state);
  } catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { arrived: state.arrived }); }
  finally { thaw(data, id); }
}

async function compareAndWrite(id: string, home: string, frozen: string, top: string, base: string, still: () => void, state: { arrived: number }): Promise<Returned> {
  // A list of its own each time: a run that was cut off may have left the shared one locked, or may still be writing it.
  // Made from the first tree, it knows no lengths and times, so Git reads every file. An edit may leave both as they were:
  // within one second, with the date put back, or through mapped memory while the program still runs.
  const index = join(home, `index-${randomUUID()}`);
  try { await own(home, frozen, index)(["read-tree", base]); return await compare(id, home, frozen, top, base, still, state, own(home, frozen, index)); } finally { rmSync(index, { force: true }); rmSync(`${index}.lock`, { force: true }); }
}

async function compare(id: string, home: string, frozen: string, top: string, base: string, still: () => void, state: { arrived: number }, git: ReturnType<typeof own>): Promise<Returned> {
  const part = `.bunny-${createHash("sha256").update(id).digest("hex").slice(0, 12)}.part`;
  await unlock(frozen);
  if ((await run("/usr/bin/find", [frozen, "-name", "node_modules", "-prune", "-o", "-mindepth", String(MOST_DEPTH), "-print", "-quit"])).out.length) throw new CopyHeld(`folders lie more than ${MOST_DEPTH} deep in each other there`);
  // A repository an agent made inside would hide its files. The files come back, the repository does not.
  for (const path of await nested(frozen)) await remove(path);
  let bytes = 0; const touched = new Set(parts((await git(["ls-files", "-m", "-o", "--exclude-standard", "-z"])).out));
  for (const path of touched) bytes += stat(join(frozen, path))?.size ?? 0;
  if (bytes > MOST_BYTES || touched.size > MOST_FILES) throw new CopyHeld(`it is more than Bunny brings back by itself (${touched.size} files, ${Math.round(bytes / 1024 ** 2)} MB)`);
  await git(["add", "-A"]);
  // A name that only changed its letters is still found on a Mac under the old one.
  const inCopy = exactly(frozen), stale = parts((await git(["ls-files", "-z"])).out).filter((path) => !inCopy(path));
  if (stale.length) await git(["update-index", "--force-remove", "-z", "--stdin"], { input: stale.join("\0") });
  const after = (await git(["write-tree"])).out.toString("utf8").trim();
  const raw = parts((await git(["diff-tree", "-r", "-z", "--no-renames", base, after])).out), found: Change[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [before, mode, from, to] = raw[i]!.slice(1).split(" ") as [string, string, string, string], none = /^0+$/;
    if (!["000000", "100644", "100755", "120000"].includes(mode)) throw new CopyHeld(`${raw[i + 1]} is a repository of its own`);
    found.push({ path: raw[i + 1]!, before, mode, kind: mode === "000000" ? "gone" : mode === "120000" ? "link" : "file", from: none.test(from) ? null : from, to: none.test(to) ? null : to });
  }
  for (const { path } of found) if (isAbsolute(path) || path.split("/").some((name) => name === ".." || /^\.git$/i.test(name) || name === part)) throw new CopyHeld(`${path} is no place for a file of the project`);
  const tree = parts((await git(["ls-tree", "-r", "-z", after])).out).map((line) => ({ link: line.startsWith("120000 "), path: line.slice(line.indexOf("\t") + 1) }));
  const outside = await leftOut(home, frozen, top, found.map((change) => change.path), tree), changes = found.filter((change) => !outside.has(change.path));
  const gone = new Map(changes.filter((change) => change.kind === "gone").map((change) => [fold(change.path), change]));
  checkRepositories(top, tree, changes, gone);

  const out = join(home, "out"); await remove(out); mkdirSync(out);
  const wanted = changes.filter((change) => change.to);
  // From Bunny's own record, not from the copy: what was checked is what arrives.
  if (wanted.length) await git(["checkout-index", "-f", "-z", "--stdin", `--prefix=${out}/`], { input: wanted.map((change) => change.path).join("\0") });
  checkLinks(top, tree, changes, (path) => readlinkSync(join(out, path)), gone);

  const named = exactly(top), conflicts: string[] = [], merged: string[] = [], todo: { change: Change; seen: string }[] = [];
  /** No folder on the way may lead somewhere else. */
  const way = (path: string, planned: boolean) => { const names = path.split("/").slice(0, -1); for (let i = 1; i <= names.length; i++) { const folder = names.slice(0, i).join("/"), info = stat(join(top, folder)); if (!info) return true; if (!info.isDirectory()) return planned && gone.has(fold(folder)); } return true; };
  const program = (mode: string | number) => (typeof mode === "string" ? mode === "100755" : !!(mode & 0o111));
  for (const change of changes) {
    const at = join(top, change.path), seen = print(at), now = stat(at);
    if (!way(change.path, true)) { if (change.kind !== "gone") conflicts.push(change.path); continue; }
    if (change.kind === "gone") {
      if (!now || !named(change.path)) continue;
      if (now.isDirectory() || (!now.isFile() && !now.isSymbolicLink()) || await hashOf(at, now) !== change.from) conflicts.push(change.path); else todo.push({ change, seen });
      continue;
    }
    if (!now) { todo.push({ change, seen }); continue; }
    // A folder makes way only when the agents removed all that is in it.
    if (now.isDirectory()) { if (inFolder(at).filter((path) => basename(path) !== ".DS_Store").every((path) => gone.has(fold(join(change.path, path))))) todo.push({ change, seen: "none" }); else conflicts.push(change.path); continue; }
    if (!now.isFile() && !now.isSymbolicLink()) { conflicts.push(change.path); continue; }
    const hash = await hashOf(at, now), old = named(change.path) ? undefined : gone.get(fold(change.path));
    // The same name in other letters: it goes first, if the owner left it as it was.
    if (!named(change.path)) { if (old && named(old.path) && hash === old.from) todo.push({ change, seen: "none" }); else conflicts.push(change.path); continue; }
    const sameKind = now.isSymbolicLink() === (change.kind === "link"), own = change.from === null || program(change.mode) === program(change.before);
    if (hash === change.to && sameKind && (change.kind === "link" || own || program(now.mode) === program(change.mode))) continue;
    if (hash === change.from || (hash === change.to && sameKind)) { todo.push({ change, seen }); continue; }
    const both = sameKind && change.kind === "file" && change.from && change.before !== "120000" ? await merge(git, home, at, change.from, join(out, change.path)) : null;
    if (both === null) conflicts.push(change.path); else { merged.push(change.path); if (both || !own) todo.push({ change, seen }); }
  }
  if (conflicts.length) throw new CopyHeld(`you changed ${conflicts.length === 1 ? "a file" : "files"} there meanwhile that the agent changed too: ${list(conflicts)}`);
  const before = JSON.parse(readFileSync(join(home, "ignored.json"), "utf8")) as Record<string, string>;
  const ruled = Object.entries(await ignored(home, git, frozen)).filter(([path, now]) => before[path] !== now && !/(^|\/)(node_modules\/|\.DS_Store$)/.test(path)).map(([path]) => path);
  for (const folder of new Set(todo.map(({ change }) => dirname(change.path)))) if (way(join(folder, "x"), false)) rmSync(join(top, folder, part), { force: true }); // of a run that was cut off

  still();
  const late: string[] = [];
  for (const [n, { change, seen }] of todo.filter((one) => one.change.kind === "gone").entries()) {
    const at = join(top, change.path); if (n % 200 === 199) await pause();
    if (!way(change.path, false) || print(at) !== seen) { late.push(change.path); continue; }
    unlinkSync(at); state.arrived++;
    for (let up = dirname(at); up !== top && !readdirSync(up).length; up = dirname(up)) rmdirSync(up);
  }
  for (const { change, seen } of todo.filter((one) => one.change.kind !== "gone")) {
    const at = join(top, change.path), fresh = join(dirname(at), part), from = join(out, change.path);
    if (!way(change.path, false)) { late.push(change.path); continue; }
    mkdirSync(dirname(at), { recursive: true });
    try {
      if (change.kind === "link") symlinkSync(readlinkSync(from), fresh);
      else {
        await copyFile(from, fresh, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
        const mine = stat(at), mode = mine?.isFile() ? mine.mode & 0o777 : stat(from)!.mode & 0o777;
        chmodSync(fresh, mine?.isFile() && program(change.mode) === program(change.before) ? mode : program(change.mode) ? mode | 0o100 | ((mode & 0o044) >> 2) : mode & ~0o111);
      }
      if (way(change.path, false) && stat(at)?.isDirectory()) try { clear(at); } catch { late.push(change.path); continue; }
      // Looked at once more in the same moment: what the owner saved since then is not written over.
      if (!way(change.path, false) || print(at) !== seen) { late.push(change.path); continue; }
      renameSync(fresh, at); state.arrived++;
    } finally { rmSync(fresh, { force: true }); }
  }
  if (late.length) throw new CopyHeld(`you changed ${late.length === 1 ? "a file" : "files"} there at the last moment: ${list(late)}`);
  const back = (kind: boolean) => changes.filter((change) => (change.kind === "gone") === kind).map((change) => change.path), depth = (path: string) => path.split("/").length;
  const programs = new Set(changes.filter((change) => program(change.mode)).map((change) => change.path));
  return { changed: back(false), removed: back(true), merged, runsLater: back(false).filter((path) => programs.has(path) || RUNS_LATER.test(path)).sort((a, b) => depth(a) - depth(b) || a.localeCompare(b)), left: [...ruled, ...outside] };
}

/** Everything in a folder but folders. */
const inFolder = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((one) => (one.isDirectory() ? inFolder(join(folder, one.name)).map((path) => join(one.name, path)) : [one.name]));

/** Takes away a folder that holds nothing but empty folders and what Finder writes. Throws at anything else. */
function clear(folder: string) {
  for (const one of readdirSync(folder, { withFileTypes: true })) if (one.isDirectory()) clear(join(folder, one.name)); else if (one.name === ".DS_Store") unlinkSync(join(folder, one.name));
  rmdirSync(folder);
}

/** What the owner's repository leaves out by rules the copy does not know, such as those in a folder above the project. */
async function leftOut(home: string, frozen: string, top: string, paths: string[], tree: { path: string; link: boolean }[]): Promise<Set<string>> {
  const ask = (cwd: string, args: string[], input?: string) => run(GIT, ["-c", "core.fsmonitor=false", ...args], { cwd, input, ok: [1, 128], env: { ...bare(), HOME: homedir(), GIT_CONFIG_GLOBAL: undefined, GIT_CONFIG_NOSYSTEM: undefined } });
  // A repository of its own below the project follows its own rules only.
  const apart = new Map<string, boolean>(), other = (folder: string): boolean => { if (folder === ".") return false; if (!apart.has(folder)) apart.set(folder, other(dirname(folder)) || !!stat(join(top, folder, ".git"))); return apart.get(folder)!; };
  const { code, out } = await ask(top, ["rev-parse", "--show-toplevel"]), told = code === 0 ? out.toString("utf8").trim() : "", repository = told && realpathSync(told);
  // The rules of the project itself were followed already, as the agents left them.
  if (!repository || repository === top || !paths.length) return new Set();
  const inside = relative(repository, top);
  // A project that is left out as a whole follows no rules from there.
  if ((await ask(repository, ["check-ignore", "-q", "--no-index", "--", `./${inside}`])).code === 0) return new Set();
  // A folder with nothing but the rules: the owner's above the project, the agents' within.
  const rules = join(home, "rules"), take = async (from: string, to: string) => { if (!stat(from)?.isFile()) return; mkdirSync(dirname(to), { recursive: true }); await copyFile(from, to); };
  await remove(rules); mkdirSync(join(rules, inside), { recursive: true });
  await run(GIT, ["init", "-q", "--template=", rules], { env: bare() });
  for (let up = dirname(inside); ; up = dirname(up)) { await take(join(repository, up, ".gitignore"), join(rules, up, ".gitignore")); if (up === ".") break; }
  await take(resolve(repository, (await ask(repository, ["rev-parse", "--git-path", "info/exclude"])).out.toString("utf8").trim()), join(rules, ".git/info/exclude"));
  for (const { path, link } of tree) if (!link && basename(path) === ".gitignore") await take(join(frozen, path), join(rules, inside, path));
  const [ruled, tracked] = await Promise.all([ask(rules, ["check-ignore", "-z", "--no-index", "--stdin"], paths.map((path) => `${join(inside, path)}\0`).join("")), ask(top, ["ls-files", "-z"])]);
  if (ruled.code === 128 || tracked.code) throw new CopyHeld("Git could not say which of the files it leaves out");
  const kept = new Set(parts(tracked.out));
  return new Set(parts(ruled.out).map((path) => path.slice(inside.length + 1)).filter((path) => !kept.has(path) && !other(dirname(path))));
}

/** Git takes any folder with these names for a repository and reads its settings, which can start programs. Counted is what will be there: from the agents, and already in the owner's folder. */
function checkRepositories(top: string, tree: { path: string }[], changes: Change[], gone: Map<string, Change>) {
  const near = new Set(changes.filter((change) => change.to).flatMap(({ path }) => { const names = fold(path).split("/"); return names.flatMap((name, i) => (/^(head|config|commondir|objects|refs)$/.test(name) ? [names.slice(0, i).map((one) => `${one}/`).join("")] : [])); }));
  if (!near.size) return;
  const all = new Set<string>();
  for (const { path } of tree) { const names = fold(path).split("/"); for (let i = 1; i <= names.length; i++) all.add(names.slice(0, i).join("/")); }
  for (const place of near) { const has = (name: string) => all.has(`${place}${name}`) || (!!stat(join(top, place, name)) && !gone.has(`${place}${name}`)); if (has("head") && (has("commondir") || (has("objects") && has("refs")))) throw new CopyHeld(`${place || "the project folder"} would be a Git repository of its own`); }
}

/** No link may lead out of the project or into its repository, also not by way of another link. */
function checkLinks(top: string, tree: { path: string; link: boolean }[], changes: Change[], target: (path: string) => string, gone: Map<string, Change>) {
  const fresh = new Map(changes.filter((change) => change.kind === "link").map((change) => [fold(change.path), target(change.path)]));
  if (!fresh.size) return;
  const other = new Set(changes.filter((change) => change.kind === "file").map((change) => fold(change.path)));
  const there = (path: string) => { const info = stat(join(top, path)); return info?.isSymbolicLink() ? readlinkSync(join(top, path)) : undefined; };
  const then = (path: string) => { const key = fold(path); return fresh.get(key) ?? (other.has(key) || gone.has(key) ? undefined : there(path)); };
  const inside = (link: string, to: string, look: (path: string) => string | undefined): boolean => {
    let hops = 0;
    const walk = (from: string[], text: string): string[] | null => {
      if (isAbsolute(text) || ++hops > 40) return null;
      let at = from;
      for (const name of text.split("/")) {
        if (!name || name === ".") continue;
        if (name === "..") { if (!at.length) return null; at = at.slice(0, -1); continue; }
        if (/^\.git$/i.test(name)) return null;
        const next = [...at, name], on = look(next.join("/"));
        if (on === undefined) at = next; else { const led = walk(at, on); if (!led) return null; at = led; }
      }
      return at;
    };
    return !!walk(link.split("/").slice(0, -1), to);
  };
  for (const change of changes) if (change.kind === "link" && !inside(change.path, target(change.path), then)) throw new CopyHeld(`${change.path} is a link that leads out of the project`);
  for (const { path, link } of tree) { const to = link && !fresh.has(fold(path)) ? there(path) : undefined; if (to !== undefined && inside(path, to, there) && !inside(path, to, then)) throw new CopyHeld(`${path} would become a link that leads out of the project`); }
}

/** Both sides' changes in one text, written over `theirs`: true, false when the owner's file has them all already, null where they touch the same lines. */
async function merge(git: ReturnType<typeof own>, home: string, at: string, base: string, theirs: string): Promise<boolean | null> {
  if (stat(at)!.size > MERGE_BYTES || stat(theirs)!.size > MERGE_BYTES || Number((await git(["cat-file", "-s", base])).out) > MERGE_BYTES) return null;
  const mine = readFileSync(at), agents = readFileSync(theirs); if (mine.includes(0) || agents.includes(0)) return null;
  const folder = join(home, "merge"); await remove(folder); mkdirSync(folder);
  const files = ["mine", "base", "theirs"].map((name) => join(folder, name));
  writeFileSync(files[0]!, mine); writeFileSync(files[1]!, (await git(["cat-file", "blob", base])).out); writeFileSync(files[2]!, agents);
  const both = await git(["merge-file", "-p", "-q", ...files]).then(({ out }) => out, () => null);
  if (!both) return null;
  writeFileSync(theirs, both); return !both.equals(mine);
}

/** Copies nobody needs any more. */
export async function sweepCopies(data: string, keep: (id: string) => boolean) {
  let names: string[] = []; try { names = readdirSync(join(data, COPIES)); } catch { return; }
  for (const id of names) if (id.startsWith(".old-")) await remove(join(data, COPIES, id)).catch(() => undefined);
  else if (/^[\w-]{8,64}$/.test(id) && !keep(id)) await dropCopy(data, id).catch(() => undefined); // the next start tries again
}
