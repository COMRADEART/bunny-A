import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bringBack, copyHome, CopyHeld, dropCopy, makeCopy } from "./private-copy.server.ts";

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
    assert.deepEqual((await bringBack(at.data, at.id, at.root, base)).changed, [], "once more after a crash changes nothing"); assert.equal(at.read("readme"), "read");
    dropCopy(at.data, at.id); assert.equal(existsSync(copyHome(at.data, at.id)), false);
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
      const back = await bringBack(at.data, at.id, root, base), rules = kind !== "part" && kind !== "empty";
      assert.equal(readFileSync(join(root, "n.txt"), "utf8"), "n", kind);
      assert.deepEqual(back.left.sort(), rules ? [".env", "dist/"] : [], kind); assert.equal(existsSync(join(root, "dist")), !rules, kind); assert.equal(existsSync(join(root, "node_modules")), false);
    } finally { at.clean(); }
  }
  // Kept in the repository although the rules leave it out.
  const at = await place({ files: { "kept.log": "1" } });
  try { const { project, base } = await at.make(); at.put(project, { "kept.log": "2" }); assert.deepEqual((await bringBack(at.data, at.id, at.root, base)).changed, ["kept.log"]); } finally { at.clean(); }
});
