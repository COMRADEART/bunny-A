import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { runCommand } from "../bunny-missions/capabilities/process.server.ts";
import { APPROVED_SITES, sandboxed, sandboxProfile, sandboxSettings, siteApproved } from "./mac-sandbox.server.ts";

const mac = { skip: process.platform === "darwin" ? false : "the sandbox of macOS" };
/** Not in a temporary folder: those may be written from inside. */
function place() {
  const here = realpathSync(process.cwd());
  const root = realpathSync(mkdtempSync(join(/^\/private\/(tmp|var)\//.test(here) ? homedir() : here, ".tmp-fence-")));
  const at = { root, project: join(root, "project"), other: join(root, "other"), home: join(root, "home"), data: join(root, "data") };
  for (const folder of [at.project, at.other, at.home, at.data]) mkdirSync(folder);
  return { ...at, clean: () => rmSync(root, { recursive: true, force: true }) };
}
type Place = ReturnType<typeof place>;
const inside = (at: Place, script: string, more: { write?: boolean; project?: string } = {}) => {
  const profile = sandboxProfile({ project: more.project ?? at.project, write: more.write ?? true, proxyPort: null, home: at.home, data: at.data });
  const ran = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", script], { cwd: at.project, encoding: "utf8" });
  return { code: ran.status, text: `${ran.stdout}${ran.stderr}` };
};

test("a program writes in its project and in temporary folders, and nowhere else", mac, () => {
  const at = place();
  try {
    assert.equal(inside(at, "mkdir -p a/b && echo hi > a/b/c && cat a/b/c && t=$(mktemp) && echo x > $t && rm $t").text, "hi\n");
    writeFileSync(join(at.other, "kept"), "before");
    for (const script of [`echo x > ${at.other}/new`, `echo x > ${at.other}/kept`, `rm ${at.other}/kept`, `mv ${at.other}/kept ./taken`, `ln -s ${at.other} link; echo x > link/new`, `echo x > ${at.home}/.zshrc`, `/bin/sh -c '/bin/sh -c "echo x > ${at.other}/new"'`])
      assert.match(inside(at, script).text, /not permitted/, script);
    assert.equal(readFileSync(join(at.other, "kept"), "utf8"), "before");
    assert.equal(existsSync(join(at.other, "new")), false);
    assert.match(inside(at, "echo x > reading", { write: false }).text, /not permitted/, "a task that only reads");
  } finally { at.clean(); }
});

test("keys, sign-ins and Bunny's own records cannot be read, other files can", mac, () => {
  const at = place();
  try {
    for (const folder of [join(at.home, ".ssh"), join(at.home, ".aws"), join(at.data, "credentials"), join(at.data, "drive")]) mkdirSync(folder);
    const secret = [join(at.home, ".ssh", "id"), join(at.home, ".aws", "credentials"), join(at.home, ".netrc"), join(at.data, "credentials.json"), join(at.data, "host.sqlite"), join(at.data, "sandbox.json"), join(at.data, "credentials", "a.json")];
    for (const file of secret) { writeFileSync(file, "secret"); const { text } = inside(at, `cat ${file}`); assert.match(text, /not permitted/, file); assert.doesNotMatch(text, /secret/); }
    writeFileSync(join(at.other, "readme"), "public"); writeFileSync(join(at.data, "drive", "note"), "public");
    assert.equal(inside(at, `cat ${at.other}/readme ${at.data}/drive/note`).text, "publicpublic");
    // Its own project may lie in Bunny's folder, as the copy for a security round does.
    const copy = join(at.data, "copy"); mkdirSync(copy); writeFileSync(join(copy, "a"), "mine");
    assert.equal(inside(at, `cat ${copy}/a && ls ${copy} && echo x > ${copy}/b`, { project: copy }).text, "minea\n");
    assert.match(inside(at, `echo '{"off":true}' > ${at.data}/sandbox.json`, { project: copy }).text, /not permitted/);
  } finally { at.clean(); }
});

test("nothing can be left behind that runs later outside the fence", mac, () => {
  const at = place(), git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", stdio: "pipe" });
  const commit = "git -c user.name=t -c user.email=t@t commit -q --allow-empty -m new && git log --format=%s -1";
  try {
    assert.match(inside(at, "git init -q . && ls .git/config").text, /\.git\/config/, "a new repository can be made");
    git(at.project, "commit", "-q", "--allow-empty", "-m", "first");
    assert.equal(inside(at, commit).text, "new\n", "and used");
    for (const script of ["mkdir -p .git/hooks; echo x > .git/hooks/pre-commit", "git config core.fsmonitor /tmp/x", "echo x >> .git/config", "mv .git/config .git/c2", "rm -rf .git/hooks"]) assert.notEqual(inside(at, script).code, 0, script);

    // Carried to a place where it may be written, changed there and carried back.
    const away = mkdtempSync(join("/private/tmp", "fence-"));
    try {
      const before = readFileSync(join(at.project, ".git", "config"), "utf8");
      for (const folder of [join(at.project, ".git"), at.project]) {
        inside(at, `mv ${folder} ${away}/taken && echo '[core] fsmonitor = x' >> $(ls -d ${away}/taken/.git/config ${away}/taken/config 2>/dev/null | head -1); mv ${away}/taken ${folder}`);
        assert.equal(readFileSync(join(at.project, ".git", "config"), "utf8"), before, folder);
      }
      mkdirSync(join(at.home, ".claude"), { recursive: true }); writeFileSync(join(at.home, ".claude", "settings.json"), "{}");
      inside(at, `mv ${at.home}/.claude ${away}/c && echo x > ${away}/c/settings.json; mv ${away}/c ${at.home}/.claude`);
      assert.equal(readFileSync(join(at.home, ".claude", "settings.json"), "utf8"), "{}");
    } finally { rmSync(away, { recursive: true, force: true }); }

    const tree = join(at.root, "tree"); git(at.project, "worktree", "add", "-q", tree);
    const there = (script: string) => { const ran = spawnSync("/usr/bin/sandbox-exec", ["-p", sandboxProfile({ project: tree, write: true, proxyPort: null, home: at.home, data: at.data }), "/bin/sh", "-c", script], { cwd: tree, encoding: "utf8" }); return `${ran.stdout}${ran.stderr}`; };
    assert.equal(there(commit), "new\n", "a worktree commits into its repository");
    assert.match(there(`echo x > ${at.project}/file`), /not permitted/, "and writes nothing else there");
    assert.match(there(`echo x > ${at.project}/.git/hooks/pre-commit`), /not permitted/);
    // A made-up address opens no other repository.
    const fake = join(at.root, "fake"); mkdirSync(fake); writeFileSync(join(fake, ".git"), `gitdir: ${at.other}\n`);
    assert.doesNotMatch(sandboxProfile({ project: fake, write: true, proxyPort: null, home: at.home, data: at.data }), new RegExp(at.other));

    assert.match(inside(at, `echo x > ${at.home}/.claude/settings.json`).text, /not permitted/);
    assert.match(inside(at, `echo x > ${at.home}/.claude.json`).text, /not permitted/);
    assert.equal(inside(at, `echo x > ${at.home}/.claude/history`).text, "");
    assert.notEqual(inside(at, "open -g -a Calculator").code, 0);
    assert.match(inside(at, `osascript -e 'tell application "Finder" to count windows'`).text, /-1743|-600|not (?:permitted|allowed|authori[sz]ed)|isn.t running/i);
  } finally { at.clean(); }
});

test("sites: a name stands for everything below it and for nothing else", () => {
  assert.ok(siteApproved("registry.npmjs.org", APPROVED_SITES) && siteApproved("GitHub.com.", APPROVED_SITES));
  for (const host of ["evilgithub.com", "github.com.evil.example", "example.com", "", "169.254.169.254"]) assert.equal(siteApproved(host, APPROVED_SITES), false, host);
  assert.ok(siteApproved("example.com", ["*"]));
});

test("the owner's file adds sites or takes the fence away; a broken one does neither", () => {
  const at = place(), file = join(at.data, "sandbox.json");
  try {
    assert.deepEqual(sandboxSettings(file), { off: false, sites: [], problem: null });
    writeFileSync(file, JSON.stringify({ sites: ["Example.com", "*.docs.example.org", "not a site", 7] }));
    assert.deepEqual(sandboxSettings(file).sites, ["example.com", "docs.example.org"]);
    writeFileSync(file, '{"off": "yes"'); assert.equal(sandboxSettings(file).off, false); assert.match(sandboxSettings(file).problem!, /could not be read/);
    writeFileSync(file, '{"off": true}'); assert.equal(sandboxSettings(file).off, true);
  } finally { at.clean(); }
});

test("the network: this computer directly, approved sites through the proxy, everything else is refused and named", mac, async () => {
  const at = place(), site = createServer((_asked, answer) => answer.end("hello"));
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const port = (site.address() as AddressInfo).port;
  const run = async (script: string, settings = { off: false, sites: [] as string[], problem: null }) => {
    const fence = await sandboxed({ file: "/bin/sh", args: ["-c", script], env: { PATH: process.env.PATH, HOME: process.env.HOME } }, { project: at.project, write: true, settings });
    // Beside, not in front: the proxy lives in this process.
    const { spawn } = await import("node:child_process");
    const text = await new Promise<string>((done) => { let said = ""; const child = spawn(fence.file, fence.args, { cwd: at.project, env: fence.env as NodeJS.ProcessEnv }); child.stdout.on("data", (part) => { said += part; }); child.stderr.on("data", (part) => { said += part; }); child.on("close", () => done(said)); });
    const refused = fence.refused(); fence.close();
    return { text, refused };
  };
  try {
    assert.deepEqual(await run(`curl -sS -m 5 http://127.0.0.1:${port}/`), { text: "hello", refused: null });
    const other = await run("curl -sS -m 5 https://not-approved.example/ ; curl -sS -m 5 http://plain.example/");
    assert.match(other.text, /403|does not allow plain\.example/); assert.match(other.refused!, /not-approved\.example, plain\.example/);
    assert.match((await run("curl -sS -m 5 --noproxy '*' https://1.1.1.1/")).text, /Failed to connect|not permitted|Could(?:n't| not) connect/i, "going past the proxy");
    // An approved name reaches its site, here one on this computer.
    const named = await run(`curl -sS -m 5 --noproxy '' -x "$http_proxy" http://localhost:${port}/`, { off: false, sites: ["localhost"], problem: null });
    assert.deepEqual(named, { text: "hello", refused: null });
    assert.equal((await sandboxed({ file: "/bin/ls", args: [], env: {} }, { project: at.project, write: true, settings: { off: true, sites: [], problem: null } })).file, "/bin/ls");
  } finally { site.close(); at.clean(); }
});

test("a command of a Mission runs behind the fence, and its result names what was refused", mac, async () => {
  const at = place();
  try {
    const script = `const fs = require("node:fs"); fs.writeFileSync("in", "x"); try { fs.writeFileSync(${JSON.stringify(join(at.other, "out"))}, "x"); } catch (error) { console.log(error.code); } fetch("https://not-approved.example/").catch(() => console.log("no site"));`;
    const ran = await runCommand("node", ["-e", script], { cwd: at.project, fence: at.project, signal: new AbortController().signal, timeoutMs: 20_000 });
    assert.equal(ran.exitCode, 0, ran.stderr);
    assert.match(ran.stdout, /EPERM\s+no site/);
    assert.match(ran.stderr, /did not let it reach: not-approved\.example/);
    assert.ok(existsSync(join(at.project, "in")) && !existsSync(join(at.other, "out")));
  } finally { at.clean(); }
});
