import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { arrivedBefore, bringBack, copyHome, CopyHeld, dropCopy, fold, makeCopy, sweepCopies, thaw } from "./private-copy.server.ts";

const mac = { skip: process.platform === "darwin" ? false : "private copies are made on a Mac" };
const git = (cwd: string, ...args: string[]) => execFileSync("/usr/bin/git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
async function place(more: { git?: boolean; files?: Record<string, string> } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bunny-copy-"))), root = join(dir, "owner"), data = join(dir, "data"), id = "mission-0001";
  const put = (at: string, files: Record<string, string>) => { for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(at, name)), { recursive: true }); writeFileSync(join(at, name), text); } };
  mkdirSync(root); put(root, { "a.txt": "one\ntwo\nthree\nfour\nfive\n", "src/b.ts": "b\n", ".gitignore": "dist/\n.env\nkept.log\n", ...more.files });
  if (more.git !== false) { git(root, "init", "-q", "-b", "work"); git(root, "add", "-A"); git(root, "add", "-f", "."); git(root, "commit", "-qm", "first"); }
  return { dir, root, data, id, put, make: () => makeCopy(data, id, root), read: (name: string) => readFileSync(join(root, name), "utf8"), clean: () => rmSync(dir, { recursive: true, force: true }) };
}

test("the owner's folder changes only at the end: new, changed, removed, renamed files, links and programs", mac, async () => {
  const at = await place({ files: { "gone/old.txt": "x", "README": "read" } });
  try {
    writeFileSync(join(at.root, "a.txt"), "one\ntwo\nthree\nfour\nfive, not committed\n");
    const { project, base } = await at.make();
    assert.equal(git(project, "log", "--format=%s"), "first", "the agent sees the history");
    assert.equal(git(project, "status", "--porcelain"), "M a.txt", "and what is not committed yet");
    at.put(project, { "a.txt": "ONE\ntwo\nthree\nfour\nfive, not committed\n", "new/deep/c.txt": "c", "run.sh": "echo" });
    chmodSync(join(project, "run.sh"), 0o755); symlinkSync("a.txt", join(project, "link")); rmSync(join(project, "gone"), { recursive: true });
    git(project, "mv", "README", "readme"); git(project, "add", "-A"); git(project, "commit", "-qm", "of the agent");
    assert.match(at.read("a.txt"), /^one/); assert.equal(existsSync(join(at.root, "new")), false);
    const back = await bringBack(at.data, at.id, at.root, base);
    assert.deepEqual([back.changed.sort(), back.removed.sort(), back.runsLater], [["a.txt", "link", "new/deep/c.txt", "readme", "run.sh"], ["README", "gone/old.txt"], ["run.sh"]]);
    assert.match(at.read("a.txt"), /^ONE[^]*not committed\n$/); assert.equal(at.read("readme"), "read"); assert.equal(existsSync(join(at.root, "gone")), false);
    assert.ok(lstatSync(join(at.root, "run.sh")).mode & 0o100); assert.ok(lstatSync(join(at.root, "link")).isSymbolicLink());
    assert.equal(git(at.root, "log", "--format=%s"), "first", "no commit appears by itself");
    const inode = lstatSync(join(at.root, "a.txt")).ino; assert.deepEqual(await bringBack(at.data, at.id, at.root, base), back, "once more after a crash says the same"); assert.equal(lstatSync(join(at.root, "a.txt")).ino, inode, "and writes nothing"); assert.equal(at.read("readme"), "read");
    await dropCopy(at.data, at.id); assert.equal(existsSync(copyHome(at.data, at.id)), false);
  } finally { at.clean(); }
});

test("what the owner changed meanwhile is merged, or everything is held back", mac, async () => {
  const at = await place();
  try {
    const { project, base } = await at.make();
    at.put(project, { "a.txt": "ONE\ntwo\nthree\nfour\nfive\n", "other.txt": "agent" });
    at.put(at.root, { "a.txt": "one\ntwo\nthree\nfour\nFIVE\n", "mine.txt": "owner" });
    assert.deepEqual((await bringBack(at.data, at.id, at.root, base)).merged, ["a.txt"]);
    assert.equal(at.read("a.txt"), "ONE\ntwo\nthree\nfour\nFIVE\n"); assert.equal(at.read("mine.txt"), "owner");
    at.put(project, { "a.txt": "agent\n", "third.txt": "agent" });
    await assert.rejects(bringBack(at.data, at.id, at.root, base), (error: Error) => error instanceof CopyHeld && /you changed a file.*a\.txt/.test(error.message));
    assert.equal(existsSync(join(at.root, "third.txt")), false, "not even the files without a conflict");
    at.put(project, { "a.txt": "one\ntwo\nthree\nfour\nfive\n", "mine.txt": "agent" }); rmSync(join(project, "third.txt"));
    await assert.rejects(bringBack(at.data, at.id, at.root, base), /mine\.txt/, "a new file of the same name");
  } finally { at.clean(); }
});

test("nothing an agent leaves in the copy runs outside or reaches the owner's repository", mac, async () => {
  const at = await place({ files: { "sub/keep": "k" } }), mark = join(at.dir, "ran");
  try {
    const before = readFileSync(join(at.root, ".git/config"), "utf8"), { project, base } = await at.make(), evil = `touch ${mark}; false`;
    writeFileSync(join(project, ".git/hooks-x"), ""); git(project, "config", "core.fsmonitor", evil); git(project, "config", "core.hooksPath", "h"); git(project, "config", "filter.x.clean", evil);
    at.put(project, { ".gitattributes": "* filter=x diff=x merge=x text eol=crlf\n", "h/post-index-change": `#!/bin/sh\n${evil}\n`, "tool/readme": "of the tool" }); chmodSync(join(project, "h/post-index-change"), 0o755);
    execFileSync("/usr/bin/git", ["init", "-q", join(project, "tool")]); git(join(project, "tool"), "config", "core.fsmonitor", evil);
    rmSync(mark, { force: true });
    const back = await bringBack(at.data, at.id, at.root, base);
    assert.equal(existsSync(mark), false);
    assert.equal(at.read("tool/readme"), "of the tool", "its files come back"); assert.equal(existsSync(join(at.root, "tool/.git")), false, "its repository does not");
    assert.deepEqual(back.runsLater.sort(), [".gitattributes", "h/post-index-change"]);
    git(at.root, "status"); assert.equal(existsSync(mark), false);
    assert.equal(readFileSync(join(at.root, ".git/config"), "utf8"), before);
    assert.equal(at.read(".gitattributes"), "* filter=x diff=x merge=x text eol=crlf\n", "byte for byte");
  } finally { at.clean(); }
});

test("a folder that Git would take for a repository, and links that lead out, are held back", mac, async () => {
  for (const [files, link, said] of [
    [{ "HEAD": "ref: refs/heads/x", "objects/a": "", "refs/a": "", "config": "[core]" }, null, /Git repository of its own/],
    [{ "x/y/Head": "ref: refs/heads/x", "x/y/COMMONDIR": "../z" }, null, /x\/y\/.*Git repository/],
    [{}, "/etc/hosts", /leads out/], [{}, "../../x", /leads out/], [{}, ".git/hooks", /leads out/]] as [Record<string, string>, string | null, RegExp][]) {
    const at = await place();
    try {
      const { project, base } = await at.make(); at.put(project, { ...files, "fine.txt": "x" }); if (link) symlinkSync(link, join(project, "out"));
      await assert.rejects(bringBack(at.data, at.id, at.root, base), (error: Error) => error instanceof CopyHeld && said.test(error.message));
      assert.equal(existsSync(join(at.root, "fine.txt")), false);
    } finally { at.clean(); }
  }
  // The owner's folder may have got a link meanwhile: nothing is written through it.
  const at = await place();
  try {
    const { project, base } = await at.make(), away = join(at.dir, "away"); mkdirSync(away);
    at.put(project, { "src/new.ts": "x" }); rmSync(join(at.root, "src"), { recursive: true }); symlinkSync(away, join(at.root, "src"));
    await assert.rejects(bringBack(at.data, at.id, at.root, base), CopyHeld); assert.equal(existsSync(join(away, "new.ts")), false);
  } finally { at.clean(); }
});

test("without a repository, in a part of one, in a worktree and with ignored files", mac, async () => {
  for (const kind of ["plain", "part", "tree", "empty"] as const) {
    const at = await place({ git: kind !== "plain" && kind !== "empty" });
    try {
      let root = at.root;
      if (kind === "part") root = join(at.root, "src");
      if (kind === "tree") { root = join(at.dir, "tree"); git(at.root, "worktree", "add", "-q", root, "-b", "other"); }
      if (kind === "empty") { root = join(at.dir, "empty"); mkdirSync(root); }
      const { project, base } = await makeCopy(at.data, at.id, root);
      if (kind === "tree") { assert.equal(git(project, "branch", "--show-current"), "other"); assert.match(git(project, "branch"), /work/); }
      at.put(project, { "n.txt": "n", "dist/app.js": "built", ".env": "KEY=1", "node_modules/m/index.js": "" });
      const back = await bringBack(at.data, at.id, root, base), rules = kind !== "empty";
      assert.equal(readFileSync(join(root, "n.txt"), "utf8"), "n", kind);
      assert.deepEqual(back.left.sort(), !rules ? [] : [".env", kind === "part" ? "dist/app.js" : "dist/"], kind); assert.equal(existsSync(join(root, "dist")), !rules, kind); assert.equal(existsSync(join(root, "node_modules")), false);
    } finally { at.clean(); }
  }
  // Kept in the repository although the rules leave it out.
  const at = await place({ files: { "kept.log": "1" } });
  try { const { project, base } = await at.make(); at.put(project, { "kept.log": "2" }); assert.deepEqual((await bringBack(at.data, at.id, at.root, base)).changed, ["kept.log"]); } finally { at.clean(); }
});

test("a process that an agent left running has lost its hold before Bunny looks", mac, async () => {
  const at = await place();
  try {
    const { project, base } = await at.make(); let seen = "";
    at.put(project, { "b.txt": "agent" });
    await bringBack(at.data, at.id, at.root, base, () => { seen = readdirSync(copyHome(at.data, at.id)).sort().join(); });
    assert.match(seen, /frozen/); assert.doesNotMatch(seen, /project/, "the one folder agents may write is away while Bunny reads and compares");
    assert.ok(existsSync(project), "and back afterwards");
    // A crash in between: the next run goes on.
    renameSync(project, join(copyHome(at.data, at.id), "frozen")); assert.deepEqual((await bringBack(at.data, at.id, at.root, base)).changed, ["b.txt"]); assert.ok(existsSync(project));
  } finally { at.clean(); }
});

test("what the owner saves at the last moment is not written over", mac, async () => {
  const at = await place();
  try {
    const { project, base } = await at.make(); at.put(project, { "a.txt": "agent\n", "b.txt": "agent" }); rmSync(join(project, "src/b.ts"));
    await assert.rejects(bringBack(at.data, at.id, at.root, base, () => at.put(at.root, { "a.txt": "owner\n", "src/b.ts": "owner" })), (error: Error) => /last moment: .*a\.txt|last moment: src\/b\.ts, a\.txt/.test(error.message) && arrivedBefore(error) === 1);
    assert.deepEqual([at.read("a.txt"), at.read("src/b.ts"), at.read("b.txt")], ["owner\n", "owner", "agent"]);
    assert.deepEqual(readdirSync(at.root).filter((name) => name.endsWith(".part")), []);
  } finally { at.clean(); }
});

test("the owner's rights to a file and a new spelling of its name stay", mac, async () => {
  const at = await place({ files: { "t.sh": "one\n", "README": "read\n" } });
  try {
    const { project, base } = await at.make(); at.put(project, { "t.sh": "two\n" }); chmodSync(join(at.root, "t.sh"), 0o755);
    await bringBack(at.data, at.id, at.root, base); assert.equal(at.read("t.sh"), "two\n"); assert.equal(statSync(join(at.root, "t.sh")).mode & 0o777, 0o755);
    chmodSync(join(at.root, "a.txt"), 0o644); chmodSync(join(project, "a.txt"), 0o755); at.put(at.root, { "a.txt": "owner\n" });
    assert.deepEqual((await bringBack(at.data, at.id, at.root, base)).merged, ["a.txt"]); assert.equal(at.read("a.txt"), "owner\n"); assert.ok(statSync(join(at.root, "a.txt")).mode & 0o100, "the agent's part of the change");
    renameSync(join(project, "README"), join(project, "readme")); renameSync(join(at.root, "README"), join(at.root, "ReadMe")); at.put(at.root, { "ReadMe": "owner\n" });
    await assert.rejects(bringBack(at.data, at.id, at.root, base), /readme/); assert.equal(at.read("ReadMe"), "owner\n");
  } finally { at.clean(); }
});

test("a file becomes a folder, a folder a file or a link", mac, async () => {
  const at = await place({ files: { "d": "file", "e/x": "x", "e/y": "y", "lib/z": "z" } });
  try {
    const { project, base } = await at.make();
    rmSync(join(project, "d")); at.put(project, { "d/x": "in" }); rmSync(join(project, "e"), { recursive: true }); at.put(project, { "e": "now a file" }); renameSync(join(project, "lib"), join(project, "lib2")); symlinkSync("lib2", join(project, "lib"));
    at.put(at.root, { "e/mine": "owner" });
    await assert.rejects(bringBack(at.data, at.id, at.root, base), CopyHeld); assert.equal(at.read("e/mine"), "owner"); assert.equal(at.read("d"), "file"); rmSync(join(at.root, "e/mine"));
    await bringBack(at.data, at.id, at.root, base);
    assert.deepEqual([at.read("d/x"), at.read("e"), at.read("lib/z")], ["in", "now a file", "z"]); assert.ok(lstatSync(join(at.root, "lib")).isSymbolicLink());
  } finally { at.clean(); }
});

test("a Git repository in parts, and links by way of links, are held back too", mac, async () => {
  const at = await place();
  try {
    const { project, base } = await at.make();
    at.put(at.root, { "t/objects/x": "", "t/refs/x": "" }); at.put(project, { "t/HEAD": "ref: refs/heads/x", "t/config": "[core]" });
    await assert.rejects(bringBack(at.data, at.id, at.root, base), /t\/ would be a Git repository/); rmSync(join(project, "t"), { recursive: true });
    mkdirSync(join(project, "p/q/r"), { recursive: true }); symlinkSync("../../..", join(project, "p/q/r/d"));
    for (const target of ["p/q/r/d/../outside", "p/q/r/d/.git/hooks"]) { symlinkSync(target, join(project, "h")); await assert.rejects(bringBack(at.data, at.id, at.root, base), /h is a link that leads out/); rmSync(join(project, "h")); }
    symlinkSync("p/q/r/d/src", join(project, "h")); await bringBack(at.data, at.id, at.root, base); assert.equal(at.read("h/b.ts"), "b\n", "a harmless one arrives");
  } finally { at.clean(); }
});

test("locked and unreadable folders, pipes, very deep folders and huge files", mac, async () => {
  const at = await place({ files: { "ro/x": "x", "src/c": "c" } });
  try {
    chmodSync(join(at.root, "ro"), 0o555); execFileSync("chflags", ["uchg", join(at.root, "a.txt")]);
    const { project, base } = await at.make();
    at.put(project, { "ro/x": "agent", "b.txt": "b" }); chmodSync(join(project, "src"), 0o000); execFileSync("mkfifo", [join(project, "pipe")]); mkdirSync(join(project, "shut/in"), { recursive: true }); chmodSync(join(project, "shut"), 0o555);
    chmodSync(join(at.root, "ro"), 0o755);
    const back = await bringBack(at.data, at.id, at.root, base); assert.deepEqual([back.changed.sort(), back.removed], [["b.txt", "ro/x"], []], "a folder that cannot be read is not a removed one");
    mkdirSync(join(project, ...Array.from({ length: 130 }, () => "d")), { recursive: true }); await assert.rejects(bringBack(at.data, at.id, at.root, base), /deep/); rmSync(join(project, "d"), { recursive: true });
    execFileSync("mkfile", ["-n", "3g", join(project, "huge")]); await assert.rejects(bringBack(at.data, at.id, at.root, base), /more than Bunny brings back/);
    await dropCopy(at.data, at.id); assert.equal(existsSync(copyHome(at.data, at.id)), false);
  } finally { execFileSync("chflags", ["-R", "nouchg", at.root]); at.clean(); }
});

test("what a process left running puts in the place of the copy is never taken for the work", mac, async () => {
  const at = await place();
  try {
    const { project, base } = await at.make(), victim = join(at.data, "victim"); at.put(victim, { "secret": "s" }); at.put(project, { "b.txt": "work" });
    at.put(at.root, { "a.txt": "owner\n" }); at.put(project, { "a.txt": "agent\n" });
    await assert.rejects(bringBack(at.data, at.id, at.root, base, () => undefined).finally(() => undefined), CopyHeld);
    // Another folder, or a link, while the work is away.
    for (const fake of [() => at.put(project, { "fake": "f" }), () => symlinkSync(victim, project)]) {
      renameSync(project, join(copyHome(at.data, at.id), "frozen")); fake(); thaw(at.data, at.id);
      assert.ok(lstatSync(project).isDirectory()); assert.deepEqual(readdirSync(project).filter((name) => /fake|secret|b\.txt/.test(name)), ["b.txt"]);
    }
    at.put(project, { "a.txt": "owner\n", "second.txt": "2" });
    assert.deepEqual((await bringBack(at.data, at.id, at.root, base, () => at.put(project, { "fake": "f" }))).changed.sort(), ["a.txt", "b.txt", "second.txt"]);
    assert.equal(existsSync(join(project, "fake")), false);
    rmSync(project, { recursive: true }); symlinkSync(victim, project);
    await assert.rejects(bringBack(at.data, at.id, at.root, base), /copy is gone/); assert.equal(existsSync(join(at.root, "secret")), false);
  } finally { at.clean(); }
});

test("a copy is removed only where no agent can reach it, and leftovers go at the next start", mac, async () => {
  const at = await place();
  try {
    const { project } = await at.make(); mkdirSync(join(project, "ro")); at.put(project, { "ro/x": "x" }); execFileSync("chflags", ["uchg", join(project, "ro/x")]);
    const dropping = dropCopy(at.data, at.id); assert.equal(existsSync(copyHome(at.data, at.id)), false, "away in the first step"); await dropping;
    const copies = join(at.data, "copies"); assert.deepEqual(readdirSync(copies), []);
    mkdirSync(join(copies, ".old-mission-0001-x/project"), { recursive: true }); await sweepCopies(at.data, () => true); assert.deepEqual(readdirSync(copies), []);
  } finally { at.clean(); }
});

test("rules that the agents changed count as they left them; rules above the project stay the owner's", mac, async () => {
  const at = await place({ files: { ".gitignore": ".env*\n" } });
  try {
    const { project, base } = await at.make(); at.put(project, { ".gitignore": ".env*\n!.env.example\n", ".env.example": "A=", ".env.local": "secret", ":!odd": "o" });
    const back = await bringBack(at.data, at.id, at.root, base);
    assert.deepEqual([back.changed.sort(), back.left], [[".env.example", ".gitignore", ":!odd"], [".env.local"]]);
  } finally { at.clean(); }
  const part = await place();
  try {
    const sub = join(part.root, "sub"); part.put(part.root, { ".gitignore": "*.log\ndist\n", "sub/.gitignore": "tmp\n", "sub/kept.log": "k", "sub/a": "a" });
    execFileSync("git", ["add", "-A"], { cwd: part.root }); execFileSync("git", ["add", "-f", "sub/kept.log"], { cwd: part.root });
    const { project, base } = await makeCopy(part.data, part.id, sub);
    part.put(project, { ".gitignore": "!good.log\n", "good.log": "g", "bad.log": "b", "dist/x": "x", "kept.log": "changed", "tmp/y": "y", ":(exclude)z": "z" });
    const back = await bringBack(part.data, part.id, sub, base);
    assert.deepEqual([back.changed.sort(), back.left.sort()], [[".gitignore", ":(exclude)z", "good.log", "kept.log", "tmp/y"], ["bad.log", "dist/x"]]);
  } finally { part.clean(); }
});

test("a folder makes way although empty folders and Finder's file are in it; accents cannot hide a link", mac, async () => {
  const at = await place({ files: { "d/x": "x" } });
  try {
    mkdirSync(join(at.root, "d/empty/deep"), { recursive: true }); at.put(at.root, { "d/.DS_Store": "f", "d/empty/.DS_Store": "f" });
    const { project, base } = await at.make(); rmSync(join(project, "d"), { recursive: true }); at.put(project, { "d": "file" });
    await bringBack(at.data, at.id, at.root, base); assert.equal(at.read("d"), "file");
    mkdirSync(join(project, "p/q/r"), { recursive: true }); symlinkSync("../../..", join(project, "p/q/r", "\u00e9")); symlinkSync("p/q/r/e\u0301/../outside", join(project, "out"));
    await assert.rejects(bringBack(at.data, at.id, at.root, base), /out is a link that leads out/);
  } finally { at.clean(); }
});

test("names count as the same exactly when the disk takes them for the same", mac, async () => {
  const at = await place();
  try {
    for (const [n, [a, b]] of [["i", "\u0131"], ["I", "\u0131"], ["\u1e9e", "\u00df"], ["\u1e9e", "ss"], ["\u00e9", "E\u0301"], ["\u017f", "s"], ["\u03c2", "\u03a3"], ["\u0130", "i"], ["\ufb01", "fi"]].entries()) {
      at.put(at.root, { [`n${n}/${a}`]: "" }); assert.equal(fold(a!) === fold(b!), existsSync(join(at.root, `n${n}`, b!)), `${a} ${b}`);
    }
    const { project, base } = await at.make();
    mkdirSync(join(project, "p/q/r"), { recursive: true }); symlinkSync("../../..", join(project, "p/q/r/i")); symlinkSync(".", join(project, "p/q/r/\u0131")); symlinkSync("p/q/r/i/../outside", join(project, "out"));
    await assert.rejects(bringBack(at.data, at.id, at.root, base), /out is a link that leads out/); rmSync(join(project, "out"));
    at.put(at.root, { "t/commondir": "../z", "t/\u0131": "" }); at.put(project, { "t/HEAD": "ref: refs/heads/x", "t/commond\u0131r": "" }); rmSync(join(project, "t/commond\u0131r"));
    await assert.rejects(bringBack(at.data, at.id, at.root, base), /t\/ would be a Git repository/);
  } finally { at.clean(); }
});

test("a repository of its own below the project follows its own rules only", mac, async () => {
  const at = await place();
  try {
    const sub = join(at.root, "sub"), lib = join(sub, "lib"); at.put(at.root, { ".gitignore": "*.log\n", "sub/a": "a", "sub/lib/kept.log": "k" }); execFileSync("git", ["init", "-q"], { cwd: lib });
    const { project, base } = await makeCopy(at.data, at.id, sub); at.put(project, { "lib/kept.log": "changed", "mine.log": "m" });
    const back = await bringBack(at.data, at.id, sub, base); assert.deepEqual([back.changed, back.left], [["lib/kept.log"], ["mine.log"]]);
  } finally { at.clean(); }
});

test("a lock that a crash left behind does not hold the work back", mac, async () => {
  const at = await place();
  try {
    const { project, base } = await at.make(); at.put(project, { "b.txt": "b" }); at.put(copyHome(at.data, at.id), { "base.git/index.lock": "" });
    assert.deepEqual((await bringBack(at.data, at.id, at.root, base)).changed, ["b.txt"]);
    assert.deepEqual(readdirSync(copyHome(at.data, at.id)).filter((name) => name.startsWith("index-")), []);
  } finally { at.clean(); }
});

test("an edit right after the copy was made, of the same length and with the old date, is seen", mac, async () => {
  const at = await place();
  try {
    await new Promise((next) => setTimeout(next, 1010 - (Date.now() % 1000))); // the whole copy fits into one second
    const { project, base } = await at.make(), file = join(project, "a.txt"), before = statSync(file);
    writeFileSync(file, "X".repeat(before.size)); utimesSync(file, before.atime, before.mtime);
    assert.deepEqual((await bringBack(at.data, at.id, at.root, base)).changed, ["a.txt"]);
  } finally { at.clean(); }
});

test("an edit through mapped memory is seen while the program that made it still runs", mac, async () => {
  const at = await place();
  let child: ReturnType<typeof spawn> | null = null;
  try {
    const { project, base } = await at.make(), before = readFileSync(join(project, "a.txt"), "utf8");
    await new Promise((next) => setTimeout(next, 1500)); // so the dates alone say: unchanged
    child = spawn("/usr/bin/python3", ["-c", "import mmap,time\nf=open('a.txt','r+b'); m=mmap.mmap(f.fileno(),0); m[0:1]=b'Y'; print('ready',flush=True); time.sleep(30)"], { cwd: project, stdio: ["ignore", "pipe", "ignore"] });
    await new Promise((next) => child!.stdout!.once("data", next));
    assert.deepEqual((await bringBack(at.data, at.id, at.root, base)).changed, ["a.txt"]);
    assert.equal(readFileSync(join(at.root, "a.txt"), "utf8"), `Y${before.slice(1)}`);
  } finally { child?.kill("SIGKILL"); at.clean(); }
});
