import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyFixes, copyProject, diffLines, readCopy, undoFixes } from "./security-copy.server.ts";

const windows = process.platform === "win32";
function rig(files: Record<string, string | Buffer>) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "bunny-security-copy-"))), root = join(base, "project"), copy = join(base, "copy"), backup = join(base, "backup");
  const put = (folder: string, name: string, body: string | Buffer) => { mkdirSync(dirname(join(folder, name)), { recursive: true }); writeFileSync(join(folder, name), body); };
  mkdirSync(root);
  for (const [name, body] of Object.entries(files)) put(root, name, body);
  const all = () => (readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => { const path = join(entry.parentPath, entry.name); return [path.slice(root.length + 1).replaceAll("\\", "/"), readFileSync(path, "utf8")]; }) as [string, string][]).sort();
  return { root, copy, backup, put, all, read: (name: string) => readFileSync(join(root, name), "utf8"), clean: () => rmSync(base, { recursive: true, force: true }) };
}

test("copy: takes the text files, changes nothing in the project and names what it left out", () => {
  const r = rig({ "index.html": "<p>é</p>", "src/a.js": "let a;", ".git/config": "x", "node_modules/m/i.js": "x", "dist/o.js": "x", ".env": "KEY=1", "pic.png": Buffer.from([0x89, 0x50, 0, 1, 2]), "latin.txt": Buffer.from([0x63, 0xe9]), "big.js": "x".repeat(200_001), "edge.js": "x".repeat(200_000) });
  try {
    if (windows) writeFileSync(join(r.root, "hosts.txt"), Buffer.from([0])); // links to files need special rights there
    else symlinkSync("/etc/hosts", join(r.root, "hosts.txt"));
    symlinkSync(r.root, join(r.root, "loop"), "junction");
    const before = r.all(), { left, hashes } = copyProject(r.root, r.copy);
    assert.deepEqual([...readCopy(r.copy).keys()].sort(), ["edge.js", "index.html", "src/a.js"]);
    assert.equal(readCopy(r.copy).get("index.html"), "<p>é</p>");
    assert.deepEqual(Object.keys(hashes).sort(), ["edge.js", "index.html", "src/a.js"]);
    assert.deepEqual([...left].sort(), [".env", ".git", "big.js", "dist", "hosts.txt", "latin.txt", "loop", "node_modules", "pic.png"]);
    assert.deepEqual(r.all(), before);
    if (!windows) assert.deepEqual([r.copy, join(r.copy, "src/a.js")].map((path) => statSync(path).mode & 0o777), [0o700, 0o600]);
  } finally { r.clean(); }
});

test("copy: stops at 300 files and names the rest", () => {
  const r = rig(Object.fromEntries(Array.from({ length: 303 }, (_, i) => [`f${String(i).padStart(3, "0")}.js`, "1"])));
  try {
    const { left } = copyProject(r.root, r.copy);
    assert.equal(readCopy(r.copy).size, 300);
    assert.deepEqual(left, ["f300.js", "f301.js", "f302.js"]);
  } finally { r.clean(); }
});

test("apply: writes fixes, refuses what changed meanwhile, and undo brings back the exact bytes", () => {
  const r = rig({ "a.js": "old a\r\n", "b.js": "old b", "c.js": "same" });
  try {
    const { hashes } = copyProject(r.root, r.copy);
    r.put(r.copy, "a.js", "new a"); r.put(r.copy, "b.js", "new b"); r.put(r.copy, "security-tests/x.test.mjs", "t"); r.put(r.copy, "taken.js", "mine");
    r.put(r.root, "b.js", "the owner's work"); r.put(r.root, "taken.js", "the owner's file");
    const result = applyFixes({ root: r.root, copy: r.copy, hashes, files: ["a.js", "b.js", "security-tests/x.test.mjs", "taken.js"], backup: r.backup });
    assert.deepEqual(result.written, ["a.js", "security-tests/x.test.mjs"]);
    assert.deepEqual(result.refused.map((item) => item.file), ["b.js", "taken.js"]);
    for (const item of result.refused) assert.match(item.why, /changed since the copy/);
    assert.deepEqual([r.read("a.js"), r.read("b.js"), r.read("taken.js")], ["new a", "the owner's work", "the owner's file"]);

    assert.deepEqual(undoFixes({ root: r.root, backup: r.backup }), { restored: ["a.js", "security-tests/x.test.mjs"], refused: [] });
    assert.equal(r.read("a.js"), "old a\r\n");
    assert.equal(existsSync(join(r.root, "security-tests")), false, "a folder it made goes too");
    assert.equal(r.read("b.js"), "the owner's work");
  } finally { r.clean(); }
});

test("undo: leaves a file alone that was edited after the fix", () => {
  const r = rig({ "a.js": "old", "b.js": "old b" });
  try {
    const { hashes } = copyProject(r.root, r.copy);
    r.put(r.copy, "a.js", "new"); r.put(r.copy, "b.js", "new b");
    applyFixes({ root: r.root, copy: r.copy, hashes, files: ["a.js", "b.js"], backup: r.backup });
    r.put(r.root, "a.js", "new, and more by the owner");
    const result = undoFixes({ root: r.root, backup: r.backup });
    assert.deepEqual(result.restored, ["b.js"]);
    assert.match(result.refused[0]!.why, /changed after the fix/);
    assert.equal(r.read("a.js"), "new, and more by the owner");
  } finally { r.clean(); }
});

test("apply: never writes outside the project, not even through a link", () => {
  const r = rig({ "sub/a.js": "old" });
  try {
    const { hashes } = copyProject(r.root, r.copy), outside = join(dirname(r.root), "outside");
    mkdirSync(outside); writeFileSync(join(outside, "a.js"), "old");
    r.put(r.copy, "sub/a.js", "new"); r.put(r.copy, "sub/n.js", "new");
    renameSync(join(r.root, "sub"), join(r.root, "was")); symlinkSync(outside, join(r.root, "sub"), "junction");
    const files = ["sub/a.js", "sub/n.js", "../x.js", "/tmp/x.js", "sub/../../x.js", ".git/hooks/pre-commit"];
    const result = applyFixes({ root: r.root, copy: r.copy, hashes, files, backup: r.backup });
    assert.deepEqual(result.written, []);
    assert.deepEqual(result.refused.map((item) => item.file), files);
    assert.deepEqual(readdirSync(outside), ["a.js"]);
    assert.equal(readFileSync(join(outside, "a.js"), "utf8"), "old");
  } finally { r.clean(); }
});

test("diff: shows what changed with three lines around it", () => {
  const show = (a: string, b: string) => diffLines(a, b).map((line) => line.kind + line.text);
  const old = "1\n2\n3\n4\n5\n6\n7\n8\n9";
  assert.deepEqual(show(old, old.replace("8", "x")), ["…", " 5", " 6", " 7", "-8", "+x", " 9"]);
  assert.deepEqual(show("", "a\nb"), ["+a", "+b"]);
  assert.deepEqual(show("a\nb\nc", "a\nc"), [" a", "-b", " c"]);
  assert.deepEqual(show(old, old), []);
  assert.deepEqual(show("a\nk\nb", "x\nk\ny"), ["-a", "+x", " k", "-b", "+y"]);
});

test("copy: a file or folder that may not be read is left out, not the end of it", { skip: windows || process.getuid?.() === 0 ? "needs file rights" : false }, () => {
  const r = rig({ "a.js": "1", "locked.js": "2", "closed/b.js": "3" });
  try {
    chmodSync(join(r.root, "locked.js"), 0); chmodSync(join(r.root, "closed"), 0);
    assert.deepEqual(copyProject(r.root, r.copy).left, ["closed", "locked.js"]);
    assert.deepEqual([...readCopy(r.copy).keys()], ["a.js"]);
  } finally { chmodSync(join(r.root, "closed"), 0o700); r.clean(); }
});

test("applying: a repaired version that is gone is said in plain words, without where Bunny keeps it", () => {
  const base = mkdtempSync(join(tmpdir(), "bunny-gone-"));
  try {
    mkdirSync(join(base, "root"));
    const { written, refused } = applyFixes({ root: join(base, "root"), copy: join(base, "copy"), hashes: {}, files: ["a.js"], backup: join(base, "backup") });
    assert.deepEqual([written, refused], [[], [{ file: "a.js", why: "Bunny's repaired version of it is no longer there." }]]);
    assert.equal(existsSync(join(base, "root", "a.js")), false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
