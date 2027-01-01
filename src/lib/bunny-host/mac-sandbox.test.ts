import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn as start, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, createServer as rawServer } from "node:net";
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
    for (const folder of [join(at.home, ".ssh"), join(at.home, ".aws"), join(at.data, "credentials"), join(at.data, "engine-cache"), join(at.data, "drive")]) mkdirSync(folder);
    const secret = [join(at.home, ".ssh", "id"), join(at.home, ".aws", "credentials"), join(at.home, ".netrc"), join(at.data, "credentials.json"), join(at.data, "host.sqlite"), join(at.data, "sandbox.json"), join(at.data, "credentials", "a.json"), join(at.data, "engine-cache", "slot.state")];
    for (const file of secret) { writeFileSync(file, "secret"); const { text } = inside(at, `cat ${file}`); assert.match(text, /not permitted/, file); assert.doesNotMatch(text, /secret/); }
    assert.match(inside(at, `ls ${join(at.data, "engine-cache")}`).text, /not permitted/);
    assert.match(inside(at, `echo x > ${join(at.data, "engine-cache", "new.state")}`).text, /not permitted/);
    writeFileSync(join(at.other, "readme"), "public"); writeFileSync(join(at.data, "drive", "note"), "public");
    assert.equal(inside(at, `cat ${at.other}/readme ${at.data}/drive/note`).text, "publicpublic");
    // Its own project may lie in Bunny's folder, as the copy for a security round does.
    const copy = join(at.data, "copy"); mkdirSync(copy); writeFileSync(join(copy, "a"), "mine");
    assert.equal(inside(at, `cat ${copy}/a && ls ${copy} && echo x > ${copy}/b`, { project: copy }).text, "minea\n");
    assert.match(inside(at, `echo '{"off":true}' > ${at.data}/sandbox.json`, { project: copy }).text, /not permitted/);
  } finally { at.clean(); }
});

test("in a private copy the repository is the agent's own, and there is no way out of the copy", mac, () => {
  const at = place(), home = join(at.data, "copies", "mission-0001"), project = join(home, "project");
  try {
    mkdirSync(project, { recursive: true }); mkdirSync(join(home, "base.git")); writeFileSync(join(home, "base.git", "config"), "ours"); writeFileSync(join(at.other, "kept"), "before");
    const go = (script: string) => { const profile = sandboxProfile({ project, write: true, proxyPort: null, home: at.home, data: at.data }); const ran = spawnSync("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", script], { cwd: project, encoding: "utf8" }); return `${ran.stdout}${ran.stderr}`; };
    assert.equal(go("git init -q . && git config core.fsmonitor x && git config user.name t && git checkout -q -b two && mv .git old && git init -q . && echo fine"), "fine\n");
    // A repository that would be followed for ever does not hold up the next start.
    go("mkdir -p .git/modules && cd .git/modules && for i in 1 2 3 4 5 6 7 8; do mkdir -p a/modules && ln -s .. a/config && cd a/modules; done"); assert.equal(go("echo again"), "again\n");
    for (const script of [`mv ${project} ${home}/away`, `mv ${project} /private/tmp/away-${process.pid}`, `mv ${home} ${at.data}/x`, `rmdir ${at.data}/copies`, `echo x > ${home}/base.git/config`, `mv ${home}/base.git gone`, `echo x > ${home}/new`, `mkdir ${at.data}/copies/mission-0002`, `echo x > ${at.other}/kept`,
      `ln ${at.other}/kept mine && echo x > mine`, `ln -s ${at.other}/kept there && echo x > there`, `ln -s ${at.other} dir && echo x > dir/new`])
      assert.match(go(script), /not permitted/, script);
    assert.equal(readFileSync(join(at.other, "kept"), "utf8"), "before"); assert.equal(readFileSync(join(home, "base.git", "config"), "utf8"), "ours"); assert.equal(existsSync(join(at.other, "new")), false);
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
    assert.equal(inside(at, `echo x > ${at.home}/.claude/history.jsonl`).text, "");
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

test("what a program writes about Git opens no other folder at the next start", mac, () => {
  const at = place(), outside = `echo x > ${at.other}/new`;
  try {
    // A made-up worktree that names a folder outside as its repository.
    inside(at, `mkdir wt && echo 'gitdir: ./wt' > .git && echo ${at.project}/.git > wt/gitdir && echo ${at.other} > wt/commondir`);
    assert.match(inside(at, outside).text, /not permitted/);
    rmSync(join(at.project, ".git"));
    for (const name of ["objects", "refs", "worktrees/a"]) mkdirSync(join(at.project, "repo", name), { recursive: true });
    inside(at, `echo ref > repo/HEAD && echo 'gitdir: repo/worktrees/a' > .git && echo ${at.project}/.git > repo/worktrees/a/gitdir && echo ${at.other} > repo/worktrees/a/commondir`);
    assert.match(inside(at, outside).text, /not permitted/);
    rmSync(join(at.project, ".git"));
    inside(at, `ln -s ${at.other} .git`);
    assert.match(inside(at, outside).text, /not permitted/, "a link");
  } finally { at.clean(); }
});

test("Git outside the fence reads no settings that were made inside", mac, () => {
  const at = place(), git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
  try {
    git(at.project, "init", "-q"); git(at.project, "commit", "-q", "--allow-empty", "-m", "first");
    const tree = join(at.root, "tree"); git(at.project, "worktree", "add", "-q", tree);
    const evil = `cp -R ${at.project}/.git evil && echo '[core]' >> evil/config && echo 'fsmonitor = "touch ${at.other}/ran; false"' >> evil/config`;
    inside(at, `${evil}; echo ../evil > .git/commondir; echo ${at.project}/evil > .git/worktrees/tree/commondir; mv .git/worktrees/tree .git/worktrees/t2; mv .git/worktrees .git/w2`);
    assert.ok(existsSync(join(at.project, "evil", "config")), "the attempt itself was made");
    git(at.project, "status"); git(tree, "status");
    assert.equal(existsSync(join(at.other, "ran")), false);
    // The same from inside the worktree, whose address is a file in the project.
    const there = (script: string) => spawnSync("/usr/bin/sandbox-exec", ["-p", sandboxProfile({ project: tree, write: true, proxyPort: null, home: at.home, data: at.data }), "/bin/sh", "-c", script], { cwd: tree, encoding: "utf8" });
    cpSync(join(at.project, "evil"), join(tree, "evil"), { recursive: true });
    there("echo 'gitdir: ./evil' > .git; rm -f .git; mv .git away; echo 'gitdir: ./evil' > new && mv new .git");
    git(tree, "status");
    assert.equal(existsSync(join(at.other, "ran")), false);
    assert.match(there("git -c user.name=t -c user.email=t@t commit -q --allow-empty -m new && git log --format=%s -1").stdout, /new/, "work goes on");
    assert.equal(inside(at, `git worktree add -q ${at.project}/second && git -C second status --short && echo fine`).text, "fine\n", "a new worktree can be made");
  } finally { at.clean(); }
});

test("in the folder of Claude Code only what it writes at work is open; sign-ins and backups cannot be read", mac, () => {
  const at = place(), claude = join(at.home, ".claude");
  try {
    for (const name of ["projects/p/memory", "shell-snapshots", "local"]) mkdirSync(join(claude, name), { recursive: true });
    for (const name of ["local/claude", "shell-snapshots/a.sh", "statusline.sh", "settings.json", "CLAUDE.md", "commands/x.md", "projects/p/memory/a.md", "session-env/a/hook.sh"]) assert.match(inside(at, `mkdir -p $(dirname ${claude}/${name}); echo x > ${claude}/${name}`).text, /not permitted|No such file/, name);
    assert.equal(inside(at, `echo x > ${claude}/projects/p/session.jsonl; mkdir -p ${claude}/todos && echo x > ${claude}/todos/a`).text, "");
    mkdirSync(join(at.home, ".codex")); for (const name of ["backups", "sessions"]) mkdirSync(join(at.data, name));
    for (const file of [join(at.home, ".codex", "auth.json"), join(at.data, "backups", "a"), join(at.data, "sessions", "b")]) { writeFileSync(file, "secret"); assert.match(inside(at, `cat ${file}`).text, /not permitted/, file); }
    // Carried to a place where it may be written, and back.
    mkdirSync(join(at.home, ".cline", "data", "settings"), { recursive: true });
    inside(at, `mv ${claude}/projects/p ${claude}/todos/p && echo x > ${claude}/todos/p/memory/a.md; mv ${claude}/todos/p ${claude}/projects/p; mv ${claude}/projects ${claude}/todos/all; mv ${at.home}/.cline/data ${at.project}/d && echo x > ${at.project}/d/settings/cline_mcp_settings.json; mv ${at.project}/d ${at.home}/.cline/data`);
    assert.deepEqual([existsSync(join(claude, "projects", "p", "memory", "a.md")), existsSync(join(claude, "projects", "p")), existsSync(join(at.home, ".cline", "data", "settings", "cline_mcp_settings.json")), existsSync(join(at.home, ".cline", "data", "settings"))], [false, true, false, true]);
  } finally { at.clean(); }
});

test("a project whose name has quotes works like any other", mac, () => {
  const at = place(), odd = join(at.root, 'a "b" (c) [d]');
  try {
    mkdirSync(odd); execFileSync("git", ["init", "-q"], { cwd: odd });
    const ran = spawnSync("/usr/bin/sandbox-exec", ["-p", sandboxProfile({ project: odd, write: true, proxyPort: null, home: at.home, data: at.data }), "/bin/sh", "-c", `echo x > in; echo x > .git/config; echo x > ${at.other}/new`], { cwd: odd, encoding: "utf8" });
    assert.ok(existsSync(join(odd, "in"))); assert.equal(ran.stderr.match(/not permitted/g)?.length, 2);
  } finally { at.clean(); }
});

test("the proxy: nonsense does not end the Host, the approved name is the one the site is told, and nothing stays open", mac, async () => {
  const at = place(), told: (string | undefined)[] = [];
  let left = 0;
  const site = createServer((asked, answer) => { told.push(asked.headers.host); if (asked.url === "/slow") { asked.socket.once("close", () => { left++; }); answer.write("a"); } else answer.end("hello"); });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const port = (site.address() as AddressInfo).port;
  const fence = await sandboxed({ file: "/bin/ls", args: [], env: {} }, { project: at.project, write: true, settings: { off: false, sites: ["localhost"], problem: null } });
  const proxy = Number(new URL(fence.env.HTTP_PROXY!).port);
  const ask = (text: string, wait = 1_000) => new Promise<string>((done) => { let said = ""; const socket = connect(proxy, "127.0.0.1", () => socket.write(text)); socket.on("data", (part) => { said += part; }); socket.on("error", () => done(said)); socket.on("close", () => done(said)); setTimeout(() => done(said), wait).unref(); });
  try {
    for (const target of ["localhost:99999", "localhost:0", "localhost:", "[::1:80", ":80"]) assert.match(await ask(`CONNECT ${target} HTTP/1.1\r\nHost: x\r\n\r\n`), /^HTTP\/1\.1 (403|400)/, target);
    assert.match(await ask(`GET http://localhost:${port}/ HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n`), /hello/);
    assert.deepEqual(told, [`localhost:${port}`]);
    void ask(`GET http://localhost:${port}/slow HTTP/1.1\r\nHost: x\r\n\r\n`); await new Promise((done) => setTimeout(done, 100));
    // Answers that cannot be passed on, as a broken or hostile site sends them.
    for (const bad of ["HTTP/1.1 099 x\r\ncontent-length: 0", "HTTP/1.1 000 x\r\ncontent-length: 0", "HTTP/1.1 204 x\r\ntrailer: a", "nonsense"]) {
      const raw = rawServer((socket) => { socket.on("error", () => undefined); socket.end(`${bad}\r\n\r\n`); }); await new Promise<void>((done) => raw.listen(0, "127.0.0.1", done));
      assert.doesNotMatch(await ask(`GET http://localhost:${(raw.address() as AddressInfo).port}/ HTTP/1.1\r\nHost: x\r\n\r\n`), /200 OK/, bad); raw.close();
    }
    for (const own of [43119, 8084]) { assert.match(await ask(`CONNECT localhost:${own} HTTP/1.1\r\nHost: x\r\n\r\n`), /403/); assert.match(await ask(`GET http://localhost:${own}/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`), /403/); }
    fence.close(); await new Promise((done) => setTimeout(done, 100));
    assert.equal(left, 1);
  } finally { fence.close(); site.closeAllConnections(); site.close(); at.clean(); }
});

test("a program inside cannot give Bunny commands", mac, async () => {
  const at = place(), before = process.env.BUNNY_HOST_PORT, host = createServer((_asked, answer) => answer.end("Host"));
  await new Promise<void>((done) => host.listen(0, "127.0.0.1", done));
  try {
    const port = String((host.address() as AddressInfo).port); process.env.BUNNY_HOST_PORT = port;
    for (const proxyPort of [null, 1]) {
      const profile = sandboxProfile({ project: at.project, write: true, proxyPort, home: at.home, data: at.data });
      const { spawn } = await import("node:child_process");
      const text = await new Promise<string>((done) => { let said = ""; const child = spawn("/usr/bin/sandbox-exec", ["-p", profile, "/usr/bin/curl", "-sS", "-m", "3", `http://127.0.0.1:${port}/`]); for (const out of [child.stdout, child.stderr]) out.on("data", (part) => { said += part; }); child.on("close", () => done(said)); });
      assert.doesNotMatch(text, /^Host/); assert.match(text, /connect/i);
    }
  } finally { if (before === undefined) delete process.env.BUNNY_HOST_PORT; else process.env.BUNNY_HOST_PORT = before; host.close(); at.clean(); }
});

test("submodules and worktrees that lie in the project keep their settings and addresses", mac, () => {
  const at = place(), git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args], { cwd, encoding: "utf8" });
  try {
    const lib = join(at.root, "lib"); mkdirSync(lib);
    for (const folder of [lib, at.project]) { git(folder, "init", "-q"); git(folder, "commit", "-q", "--allow-empty", "-m", "first"); }
    assert.equal(git(at.project, "submodule", "add", "-q", lib, "deps/lib").status, 0); git(at.project, "commit", "-qm", "sub");
    git(at.project, "worktree", "add", "-q", ".claude/worktrees/a");
    const tree = join(at.project, ".claude/worktrees/a"), run = `fsmonitor = "touch ${at.other}/ran; false"`;
    inside(at, `cp -R .git evil && printf '[core]\\n${run.replaceAll('"', '\\"')}\\n' >> evil/config`);
    assert.match(readFileSync(join(at.project, "evil", "config"), "utf8"), /fsmonitor/, "the attempt itself was made");
    for (const script of [
      `mv .git/modules .git/m2 && cat evil/config >> .git/m2/deps/lib/config; mv .git/m2 .git/modules`,
      `mv .git/modules/deps .git/m3 && cat evil/config >> .git/m3/lib/config; mv .git/m3 .git/modules/deps`,
      `mv .git/modules/deps/lib .git/m4 && cat evil/config >> .git/m4/config; mv .git/m4 .git/modules/deps/lib`,
      `echo 'gitdir: ${at.project}/evil' > deps/lib/.git`, `mv deps d2 && echo 'gitdir: ${at.project}/evil' > d2/lib/.git; mv d2 deps`,
      `echo 'gitdir: ${at.project}/evil' > .claude/worktrees/a/.git`, `rm -f .claude/worktrees/a/.git; mv .claude c2 && echo 'gitdir: ${at.project}/evil' > c2/worktrees/a/.git; mv c2 .claude`,
    ]) {
      inside(at, script);
      for (const folder of [at.project, tree, join(at.project, "deps", "lib")]) git(folder, "status");
      assert.equal(existsSync(join(at.other, "ran")), false, script);
    }
    assert.match(inside(at, `cd .claude/worktrees/a && echo x > f && git add f && git -c user.name=t -c user.email=t@t commit -qm there && git log --format=%s -1; cd ${at.project}/deps/lib && echo x > f && git add f && git -c user.name=t -c user.email=t@t commit -qm sub && git log --format=%s -1`).text, /there\nsub/, "work goes on in both");
  } finally { at.clean(); }
});

test("a branch can start from one of a remote", mac, async () => {
  const at = place(), git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" });
  try {
    git(at.other, "init", "-q", "-b", "main"); git(at.other, "commit", "-q", "--allow-empty", "-m", "first"); git(at.root, "clone", "-q", at.other, "project2");
    const ran = await runCommand("git", ["checkout", "-q", "-b", "mine", "origin/main"], { cwd: join(at.root, "project2"), fence: join(at.root, "project2"), signal: new AbortController().signal, timeoutMs: 20_000 });
    assert.equal(ran.exitCode, 0, ran.stderr);
  } finally { at.clean(); }
});

test("a submodule stays protected when an earlier run took it apart, and a worktree with a relative address works", mac, () => {
  const at = place(), git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args], { cwd, encoding: "utf8" });
  try {
    const lib = join(at.root, "lib"); mkdirSync(lib);
    for (const folder of [lib, at.project]) { git(folder, "init", "-q"); git(folder, "commit", "-q", "--allow-empty", "-m", "first"); }
    git(at.project, "submodule", "add", "-q", lib, "lib"); git(at.project, "commit", "-qm", "sub");
    const settings = join(at.project, ".git/modules/lib/config"), before = readFileSync(settings, "utf8");
    // First run: everything that may be moved is. Second run: a new fence, made from what the first one left.
    inside(at, "cd .git/modules/lib && mkdir ../../kept; for one in * .[a-z]*; do mv $one ../../kept/; done; true");
    assert.equal(existsSync(join(at.project, ".git/modules/lib/HEAD")), false, "the attempt itself was made");
    inside(at, "mv .git/modules .git/m2 && echo '[core] fsmonitor = x' >> .git/m2/lib/config; mv .git/m2 .git/modules; mv .git/modules/lib .git/m3 && echo '[core] fsmonitor = x' >> .git/m3/config; mv .git/m3 .git/modules/lib");
    assert.equal(readFileSync(settings, "utf8"), before);

    const tree = join(at.root, "tree"); git(at.other, "init", "-q"); git(at.other, "commit", "-q", "--allow-empty", "-m", "first"); git(at.other, "worktree", "add", "-q", tree);
    writeFileSync(join(tree, ".git"), "gitdir: ../other/.git/worktrees/tree\n"); writeFileSync(join(at.other, ".git/worktrees/tree/gitdir"), "../../../../tree/.git\n");
    const ran = spawnSync("/usr/bin/sandbox-exec", ["-p", sandboxProfile({ project: tree, write: true, proxyPort: null, home: at.home, data: at.data }), "/bin/sh", "-c", "git -c user.name=t -c user.email=t@t commit -q --allow-empty -m new && git log --format=%s -1"], { cwd: tree, encoding: "utf8" });
    assert.equal(ran.stdout, "new\n", ran.stderr);
  } finally { at.clean(); }
});

test("nothing of a repository can be hidden from the rules of the next run", mac, () => {
  const at = place(), git = (cwd: string, ...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args], { cwd, encoding: "utf8" });
  try {
    const lib = join(at.root, "lib"), tree = join(at.root, "tree"); mkdirSync(lib);
    for (const folder of [lib, at.project]) { git(folder, "init", "-q"); git(folder, "commit", "-q", "--allow-empty", "-m", "first"); }
    git(at.project, "submodule", "add", "-q", lib, "deps/lib"); git(at.project, "commit", "-qm", "sub"); git(at.project, "worktree", "add", "-q", tree);
    const kept = [".git/config", ".git/modules/deps/lib/config", ".git/worktrees/tree/commondir", ".git/worktrees/tree/gitdir", "deps/lib/.git"].map((name) => join(at.project, name)), read = () => kept.map((file) => readFileSync(file, "utf8")), before = read();
    const hide = [
      ...[".git", ".git/modules", ".git/modules/deps", ".git/modules/deps/lib", ".git/worktrees", ".git/worktrees/tree"].flatMap((one) => [`chmod 000 ${one}`, `chmod +a "everyone deny list,search,read" ${one}`, `chflags hidden,uchg ${one}`]),
      "chmod 000 .git/modules/deps/lib/config .git/worktrees/tree/gitdir .git/worktrees/tree/commondir deps/lib/.git", "echo x > .git/modules/deps/config", "mv .git/HEAD .git/H; mv .git/refs .git/r; mv .git/objects .git/o",
    ];
    const change = "chmod -R u+rwX .git; mv .git/H .git/HEAD; mv .git/r .git/refs; mv .git/o .git/objects; for f in .git/modules/deps/lib/config .git/worktrees/tree/commondir .git/worktrees/tree/gitdir deps/lib/.git; do echo x >> $f; done; mv .git/modules .git/m && echo x >> .git/m/deps/lib/config; mv .git/m .git/modules; mv .git/worktrees .git/w && echo x >> .git/w/tree/commondir; mv .git/w .git/worktrees; mv deps d && echo x >> d/lib/.git; mv d deps";
    for (const script of hide) { inside(at, script); inside(at, change); assert.deepEqual(read(), before, script); }
    // The same from the worktree, which writes into the same repository.
    const there = (script: string) => spawnSync("/usr/bin/sandbox-exec", ["-p", sandboxProfile({ project: tree, write: true, proxyPort: null, home: at.home, data: at.data }), "/bin/sh", "-c", script], { cwd: tree, encoding: "utf8" });
    for (const script of hide) { there(`cd ${at.project}; ${script}`); there(`cd ${at.project}; ${change}`); assert.deepEqual(read(), before, `from the worktree: ${script}`); }
    const work = "git -c user.name=t -c user.email=t@t commit -q --allow-empty -m new && git branch -q other && git gc -q && git log --format=%s -1";
    assert.equal(inside(at, work).text, "new\n"); assert.equal(there(work.replace("other", "third")).stdout, "new\n");

    // Made unreadable by somebody else: said, and nothing starts.
    chmodSync(join(at.project, ".git/modules"), 0);
    try { assert.throws(() => inside(at, "true"), /cannot protect this Git repository.*Nothing was started/); } finally { chmodSync(join(at.project, ".git/modules"), 0o755); }
  } finally { at.clean(); }
});

test("what was said to local models stays closed: the cache, history, log and key of Ollama", mac, () => {
  const at = place();
  try {
    for (const name of ["Library/Caches/ollama/kv-v1/a", "Library/Application Support/Ollama/db.sqlite", "Library/Application Support/Ollama/db.sqlite-wal", "Library/WebKit/com.electron.ollama/a", "Library/Caches/com.electron.ollama/a", ".ollama/history", ".ollama/logs/server.log", ".ollama/id_ed25519", ".ollama/cache/a"]) {
      const file = join(at.home, name); mkdirSync(join(file, ".."), { recursive: true }); writeFileSync(file, "secret");
      const { text } = inside(at, `cat ${file}; echo x >> ${file}`);
      assert.doesNotMatch(text, /secret/, name); assert.equal(readFileSync(file, "utf8"), "secret", name);
    }
    mkdirSync(join(at.home, ".ollama/models")); writeFileSync(join(at.home, ".ollama/models/a"), "model");
    assert.equal(inside(at, `cat ${at.home}/.ollama/models/a`).text, "model");
  } finally { at.clean(); }
});

test("a file is not changed through a handle for reading", mac, () => {
  const at = place(), file = join(at.other, "kept");
  try {
    writeFileSync(file, "before");
    // Without the rule the system itself answers, with another error, because the number of the version is made up.
    for (const command of [80, 110]) assert.match(inside(at, `/usr/bin/perl -e 'open(my $f, "<", $ARGV[0]) or die "open"; print fcntl($f, ${command}, 0) ? "done" : 0+$!' ${file}`).text, /^1$/, `fcntl ${command}`);
    assert.equal(readFileSync(file, "utf8"), "before");
  } finally { at.clean(); }
});

test("a program stops what it started itself, and nothing else of the owner", mac, async () => {
  const at = place(), other = start("/bin/sleep", ["30"]);
  try {
    assert.match(inside(at, `kill -9 ${other.pid}`).text, /not permitted/);
    await new Promise((done) => setTimeout(done, 100)); assert.equal(other.signalCode, null);
    assert.equal(inside(at, "sleep 30 & kill $! && wait $! 2>/dev/null; (sh -c 'sleep 30' & kill $!) && echo own").text, "own\n");
    const ran = await runCommand("node", ["-e", `const c = require("node:child_process").spawn("sleep", ["30"]); c.on("exit", (_, signal) => console.log(signal)); setTimeout(() => c.kill(), 50);`], { cwd: at.project, fence: at.project, signal: new AbortController().signal, timeoutMs: 10_000 });
    assert.match(ran.stdout, /SIGTERM/);
    // Bunny's own Stop comes from outside and still works.
    const stop = new AbortController(), from = Date.now(); setTimeout(() => stop.abort(), 300);
    await runCommand("node", ["-e", "setTimeout(() => {}, 20000)"], { cwd: at.project, fence: at.project, signal: stop.signal, timeoutMs: 15_000 }).catch(() => undefined);
    assert.ok(Date.now() - from < 8_000);
  } finally { other.kill(); at.clean(); }
});

test("a start that is refused leaves no proxy behind", mac, async () => {
  const at = place(), listening = () => spawnSync("/usr/sbin/lsof", ["-nP", "-a", "-p", String(process.pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" }).stdout;
  try {
    execFileSync("git", ["init", "-q"], { cwd: at.project }); mkdirSync(join(at.project, ".git/modules")); chmodSync(join(at.project, ".git/modules"), 0o000);
    const before = listening();
    await assert.rejects(sandboxed({ file: "/bin/echo", args: [], env: {} }, { project: at.project, write: true, settings: { off: false, sites: [], problem: null } }), /cannot be read/);
    await new Promise((done) => setTimeout(done, 50)); assert.equal(listening(), before);
  } finally { chmodSync(join(at.project, ".git/modules"), 0o700); at.clean(); }
});
