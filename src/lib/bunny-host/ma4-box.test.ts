/**
 * Sandbox phase 1 (agent boxes) tests.
 *  - Contract tests always run.
 *  - "Linux kernel" tests run the real box-launcher.py under unshare on a Linux machine with unprivileged user
 *    namespaces (CI, a dev box). They prove the box itself: no network, no /mnt, no host files, the diff round trip.
 *    They skip the systemd scope (cgroup limits), which needs a systemd user session, and the distro's own wsl.conf.
 *  - "Windows live" tests run ONLY on a Windows PC with the BunnyA-Sandbox distro installed; elsewhere they are
 *    reported as skipped, never as passed. They prove the dedicated distro's walls (automount and interop off).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BOX_BACKEND, BOX_DISTRO, BoxSession, BoxBlocked, MAX_LINE_CHARS, availabilityMemo, boxAvailability, bootstrapSource, loadLauncher, wslArgs, type BoxAvailability, type BoxChild, type BoxSpawner } from "./ma4/box-session.server.ts";
import { changeset, isSecretName, lineDiff, pullIn, sha256 } from "./ma4/box-files.server.ts";
import { BoxManager } from "./ma4/box-manager.server.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const launcher = loadLauncher();

test("wsl.exe argv targets only the dedicated distro, carries no Windows path, and pins the launcher by sha256", () => {
  const args = wslArgs(launcher, ["--box", "{}"]);
  assert.deepEqual(args.slice(0, 6), ["-d", BOX_DISTRO, "--exec", "/usr/bin/python3", "-I", "-c"]);
  assert.equal(args[7], launcher.sha256);
  assert.equal(args[8], String(launcher.source.length));
  assert.deepEqual(args.slice(9), ["--box", "{}"]);
  assert.ok(!args.join(" ").includes("/mnt/"), "no automount path: the distro has none");
  assert.ok(!/[\r\n]/.test(args[6]), "the bootstrap is one line, so Windows command-line quoting cannot split it");
  assert.match(bootstrapSource(), /hexdigest\(\)!=sha: sys\.exit\(4\)/);
});

test("both launchers deny the same syscalls", () => {
  const deny = (file: string) => {
    const src = readFileSync(here(file), "utf8");
    const block = /DENY = \{([\s\S]*?)\}/.exec(src)![1];
    return [...block.matchAll(/(\d+):\s*"(\w+)"/g)].map(m => `${m[1]}:${m[2]}`).sort();
  };
  assert.deepEqual(deny("./ma4/box-launcher.py"), deny("./ma4/sandbox-launcher.py"));
});

test("a box snapshot always fits on one line the Host reads", () => {
  const src = readFileSync(here("./ma4/box-launcher.py"), "utf8");
  const budget = Number(/^MAX_SNAPSHOT_LINE = ([\d_]+)$/m.exec(src)![1].replaceAll("_", ""));
  // Headroom for the snapshot's own wrapper: the launcher already reserves it inside the budget.
  assert.ok(budget > 0 && budget < MAX_LINE_CHARS, `MAX_SNAPSHOT_LINE ${budget} must stay below the Host's ${MAX_LINE_CHARS}`);
  assert.ok(!/MAX_SNAPSHOT_BYTES/.test(src), "the snapshot is bounded by its line length, not by raw bytes");
});

const py = spawnSync("/usr/bin/python3", ["-c", "print(1)"]).status === 0;
test("the bootstrap refuses a launcher whose bytes do not match the sha256", { skip: py ? false : "SKIPPED (not passed): no /usr/bin/python3" }, () => {
  const home = mkdtempSync(join(tmpdir(), "box-boot-"));
  try {
    const args = wslArgs(launcher, ["--seccomp-selftest"]).slice(3);
    const run = (input: Buffer) => spawnSync(args[0], args.slice(1), { input, env: { HOME: home, PATH: "/usr/bin" } });
    const tampered = Buffer.from(launcher.source); tampered[tampered.length - 2] ^= 1;
    assert.equal(run(tampered).status, 4, "tampered launcher must not run");
    assert.equal(run(launcher.source.subarray(0, 100)).status, 3, "short launcher must not run");
    if (process.platform !== "linux") return; // seccomp itself exists on Linux only; the refusals above are what a Mac can check
    const ok = run(launcher.source);
    assert.equal(ok.stdout.toString().trim(), "seccomp-ok", ok.stderr.toString());
  } finally { rmSync(home, { recursive: true, force: true }); }
});

/** A scripted fake wsl.exe: records what the Host sends and answers with the given lines. */
function fakeSpawner(answer: (args: string[], stdin: string[]) => string[], closeCode = 0): { spawner: BoxSpawner; calls: string[][]; stdin: string[] } {
  const calls: string[][] = [], stdin: string[] = [];
  const spawner: BoxSpawner = args => {
    calls.push(args);
    const handlers: Record<string, ((x: never) => void)[]> = {};
    const on = (event: string, cb: (x: never) => void) => { (handlers[event] ??= []).push(cb); return child; };
    const out: ((b: Buffer) => void)[] = [];
    const flush = () => { for (const line of answer(args, stdin)) for (const cb of out) cb(Buffer.from(line + "\n")); };
    const child: BoxChild = {
      stdin: { write: (c) => { stdin.push(String(c)); setImmediate(flush); return true; }, end: (c) => { if (c) stdin.push(String(c)); setImmediate(() => { flush(); for (const cb of handlers.close ?? []) cb(closeCode as never); }); }, on: () => child },
      stdout: { on: (_e, cb) => { out.push(cb); return child; } },
      stderr: { on: () => child },
      on: on as BoxChild["on"],
      kill: () => { setImmediate(() => { for (const cb of handlers.close ?? []) cb(null as never); }); return true; },
    };
    return child;
  };
  return { spawner, calls, stdin };
}

const probeLine = (checks: Record<string, boolean>, ok = true) => JSON.stringify({ op: "probe", ok, checks, kernel: "6.6.87.2-microsoft-standard-WSL2", backend: BOX_BACKEND });
const allChecks = { userns: true, cgroupLimits: true, seccomp: true, noAutomount: true, noInterop: true, noWindowsPath: true };

test("availability fails closed: off Windows, a distro that still mounts C: or runs Windows programs, or garbage", async () => {
  const off = await boxAvailability(fakeSpawner(() => []).spawner, launcher, "linux");
  assert.equal(off.available, false);
  for (const bad of ["noAutomount", "noInterop"]) {
    const r = await boxAvailability(fakeSpawner(() => [probeLine({ ...allChecks, [bad]: false }, false)]).spawner, launcher, "win32");
    assert.equal(r.available, false);
    assert.match((r as { reason: string }).reason, /mounts Windows drives or runs Windows programs/);
  }
  // A probe that claims ok but lacks a required check is still refused.
  const { noInterop: _, ...partial } = allChecks;
  assert.equal((await boxAvailability(fakeSpawner(() => [probeLine(partial)]).spawner, launcher, "win32")).available, false);
  assert.equal((await boxAvailability(fakeSpawner(() => ["Traceback ..."]).spawner, launcher, "win32")).available, false);
  assert.equal((await boxAvailability(fakeSpawner(() => [JSON.stringify({ ...JSON.parse(probeLine(allChecks)), backend: "plain" })]).spawner, launcher, "win32")).available, false);
  const good = fakeSpawner(() => [probeLine(allChecks)]);
  assert.equal((await boxAvailability(good.spawner, launcher, "win32")).available, true);
  assert.deepEqual(good.calls[0].slice(-1), ["--probe"]);
  assert.equal(good.stdin.join(""), launcher.source.toString(), "the launcher is delivered over stdin");
});

test("a failed distro check is not remembered: the next check can clear Blocked without a Host restart", async () => {
  // First probe: distro missing (no answer). Second: distro installed and proven. Later: never probed again.
  let probes = 0;
  const distro = fakeSpawner(() => (++probes === 1 ? [] : [probeLine(allChecks)]));
  const memo = availabilityMemo(() => boxAvailability(distro.spawner, launcher, "win32"));
  const first = await memo.get();
  assert.equal(first.available, false);
  assert.match((first as { reason: string }).reason, /not installed/);
  const second = await memo.get();
  assert.equal(second.available, true, "a later check must be able to pass after a failed one");
  assert.equal(probes, 2, "the failure was probed again, not served from a cache");
  assert.equal((await memo.get()).available, true);
  assert.equal(probes, 2, "a passing check is kept, so box starts do not re-probe the distro");

  // Callers that ask while a probe runs share it; a probe that throws is Blocked (fail closed) and then retried.
  let calls = 0;
  let release!: (v: BoxAvailability) => void;
  const shared = availabilityMemo(() => { calls++; return calls === 1 ? new Promise<BoxAvailability>(r => { release = r; }) : calls === 2 ? Promise.reject(new Error("wsl.exe vanished")) : Promise.resolve({ available: true as const, backend: BOX_BACKEND, kernel: "k" }); });
  const a = shared.get(), b = shared.get();
  assert.equal(a, b);
  release({ available: false, reason: "timed out" });
  assert.equal((await a).available, false);
  const thrown = await shared.get();
  assert.equal(thrown.available, false);
  assert.match((thrown as { reason: string }).reason, /wsl\.exe vanished/);
  assert.equal((await shared.get()).available, true);
  assert.equal(calls, 3);
});

test("box.start retries after Blocked: the same agent's box comes up once the distro passes", async () => {
  let probes = 0;
  const memo = availabilityMemo(async () => (++probes === 1 ? { available: false as const, reason: "The BunnyA-Sandbox distro is not installed (test)." } : { available: true as const, backend: BOX_BACKEND, kernel: "k" }));
  const box = fakeSpawner(args => (args.includes("--box") ? [JSON.stringify({ op: "ready", backend: BOX_BACKEND, limits: { memoryMb: 256 } })] : []));
  const boxes = new BoxManager({ resolveProject: () => ({ id: "p1", name: "Demo", path: tmpdir() }), emit: () => undefined, spawner: box.spawner, launcher, availability: () => memo.get() });
  try {
    const blocked = (await boxes.command("box.start", { agentId: "agent-1", projectId: "p1" })) as { state: string };
    assert.equal(blocked.state, "blocked");
    assert.equal(box.calls.length, 0, "a blocked box starts nothing");
    const ready = (await boxes.command("box.start", { agentId: "agent-1", projectId: "p1" })) as { state: string };
    assert.equal(ready.state, "ready", "starting again re-checks the distro instead of staying Blocked");
    assert.equal(box.calls.length, 1);
    assert.equal(boxes.view().boxes.length, 1);
  } finally { boxes.close(); }
});

test("a blocked box sends nothing; a box that speaks outside the protocol is stopped", async () => {
  const quiet = fakeSpawner(() => []);
  const blocked = new BoxSession({ memoryMb: 256, pids: 32, diskMb: 64 }, undefined, quiet.spawner, launcher);
  await assert.rejects(blocked.start(async () => ({ available: false, reason: "not installed" })), BoxBlocked);
  assert.equal(quiet.calls.length, 0, "no box is started when the distro is not proven");
  assert.throws(() => blocked.exec(["ls"]), BoxBlocked);

  const forged = fakeSpawner(() => [JSON.stringify({ op: "ready", backend: "plain-subprocess", limits: {} })]);
  const session = new BoxSession({ memoryMb: 256, pids: 32, diskMb: 64 }, undefined, forged.spawner, launcher);
  await assert.rejects(session.start(async () => ({ available: true, backend: BOX_BACKEND, kernel: "k" })), /does not understand/);
  assert.equal(session.state, "closed");
});

test("pull-in copies one folder read-only and leaves links, secrets, .git and dependencies behind", () => {
  const dir = mkdtempSync(join(tmpdir(), "box-pull-"));
  const outside = mkdtempSync(join(tmpdir(), "box-outside-"));
  try {
    mkdirSync(join(dir, "src")); mkdirSync(join(dir, ".git")); mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "src", "app.py"), "print('hi')\n");
    writeFileSync(join(dir, "README.md"), "# x\n");
    writeFileSync(join(dir, ".env"), "TOKEN=secret\n");
    writeFileSync(join(dir, "server.key"), "k");
    writeFileSync(join(dir, ".git", "config"), "[core]");
    writeFileSync(join(dir, "node_modules", "x.js"), "1");
    writeFileSync(join(dir, "big.bin"), Buffer.alloc(3 * 1024 * 1024));
    writeFileSync(join(outside, "private.txt"), "do not read");
    symlinkSync(join(outside, "private.txt"), join(dir, "link.txt"));
    symlinkSync(outside, join(dir, "linkdir"));
    const r = pullIn(dir);
    assert.deepEqual([...r.files.keys()].sort(), ["README.md", "src/app.py"]);
    assert.equal(r.files.get("src/app.py")!.sha256, sha256(Buffer.from("print('hi')\n")));
    const reasons = Object.fromEntries(r.skipped.map(s => [s.path, s.reason]));
    assert.deepEqual(reasons, { ".env": "secret", ".git": "ignored-folder", "big.bin": "too-large", "link.txt": "link", linkdir: "link", node_modules: "ignored-folder", "server.key": "secret" });
    assert.ok(![...r.files.values()].some(f => f.content.toString().includes("do not read")));
    for (const name of [".env.local", "id_ed25519", ".npmrc", "credentials.json", "secrets.yaml", "app.pfx"]) assert.ok(isSecretName(name), name);
    for (const name of ["main.py", "keyboard.ts", "environment.md"]) assert.ok(!isSecretName(name), name);
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
});

test("the diff shows added, modified and deleted files with context, and never treats a link as a change", () => {
  assert.deepEqual(lineDiff("a\nb\nc\n", "a\nB\nc\n").hunks, [[{ kind: "same", text: "a" }, { kind: "del", text: "b" }, { kind: "add", text: "B" }, { kind: "same", text: "c" }, { kind: "same", text: "" }]]);
  const far = lineDiff(Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n"), Array.from({ length: 30 }, (_, i) => (i === 2 || i === 25 ? `X${i}` : `l${i}`)).join("\n"));
  assert.equal(far.hunks.length, 2, "distant changes stay in separate hunks");
  assert.equal(far.added, 2); assert.equal(far.removed, 2);
  const file = (path: string, text: string) => [path, { path, size: text.length, sha256: sha256(Buffer.from(text)), content: Buffer.from(text) }] as const;
  const base = new Map([file("a.py", "x = 1\n"), file("gone.py", "y\n"), file("same.py", "z\n")]);
  const entry = (path: string, text: string) => ({ path, kind: "file" as const, size: text.length, sha256: sha256(Buffer.from(text)), content: Buffer.from(text).toString("base64") });
  const c = changeset(base, { op: "snapshot", id: 1, truncated: false, files: [entry("a.py", "x = 2\n"), entry("same.py", "z\n"), entry("new.txt", "hello\n"), { path: "evil", kind: "link" }, { path: "bin.dat", kind: "file", size: 3, sha256: sha256(Buffer.from([0, 1, 2])), content: Buffer.from([0, 1, 2]).toString("base64") }] });
  assert.deepEqual(c.changes.map(x => `${x.change}:${x.path}`), ["modified:a.py", "added:bin.dat", "deleted:gone.py", "added:new.txt"]);
  assert.equal(c.changes.find(x => x.path === "bin.dat")!.binary, true);
  assert.equal(c.unchanged, 1);
  assert.deepEqual(c.ignoredLinks, ["evil"]);
  // A truncated snapshot never reports missing files as deleted.
  assert.equal(changeset(base, { op: "snapshot", id: 2, truncated: true, files: [] }).changes.length, 0);
});

test("a file whose body was left out of the snapshot is compared by its hash, not its size", () => {
  const text = "x".repeat(100);
  const base = new Map([["big.txt", { path: "big.txt", size: text.length, sha256: sha256(Buffer.from(text)), content: Buffer.from(text) }], ["same.txt", { path: "same.txt", size: text.length, sha256: sha256(Buffer.from(text)), content: Buffer.from(text) }]]);
  const edited = "y".repeat(100); // same size, different bytes
  const c = changeset(base, { op: "snapshot", id: 1, truncated: false, files: [
    { path: "big.txt", kind: "file", size: edited.length, sha256: sha256(Buffer.from(edited)), omitted: true },
    { path: "same.txt", kind: "file", size: text.length, sha256: sha256(Buffer.from(text)), omitted: true },
  ] });
  assert.deepEqual(c.changes.map(x => `${x.change}:${x.path}`), ["modified:big.txt"], "same size is not the same file");
  assert.equal(c.changes[0].tooLarge, true, "a left-out body is shown as too large, never as an empty diff");
  assert.equal(c.unchanged, 1);
});

// ---- Linux kernel tests: the real launcher under unshare (no systemd scope, no wsl.conf). ----
const userns = process.platform === "linux" && py && spawnSync("unshare", ["--user", "--map-root-user", "--mount", "--pid", "--net", "--fork", "true"]).status === 0;
const linuxSkip = userns ? false : "SKIPPED (not passed): needs Linux with unprivileged user namespaces";

/** Runs the Host's real bootstrap + launcher with `--inner` under unshare, standing in for wsl.exe -d BunnyA-Sandbox. */
function linuxSpawner(home: string): BoxSpawner {
  return args => {
    const rest = args.slice(3); // drop "-d BunnyA-Sandbox --exec"
    const at = rest.indexOf("--box");
    const base = mkdtempSync(join(home, "base-")); const cfg = join(home, `cfg-${Date.now()}.json`);
    writeFileSync(cfg, rest[at + 1]);
    const launch = [...rest.slice(0, at), "--inner", base, cfg];
    return spawn("unshare", ["--user", "--map-root-user", "--mount", "--pid", "--net", "--ipc", "--uts", "--cgroup", "--fork", "--kill-child", "--", ...launch], { env: { HOME: home, PATH: "/usr/bin:/bin" }, stdio: ["pipe", "pipe", "pipe"] }) as unknown as BoxChild;
  };
}
const proven = async () => ({ available: true as const, backend: BOX_BACKEND, kernel: "linux-test" });

test("Linux kernel: a box sees no network, no /mnt, no host files, and its changes come back only as a diff", { skip: linuxSkip, timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "box-home-"));
  const project = mkdtempSync(join(tmpdir(), "box-project-"));
  writeFileSync(join(project, "app.py"), "def add(a, b):\n    return a - b\n");
  writeFileSync(join(project, ".env"), "TOKEN=canary-71c2\n");
  const events: string[] = [];
  const boxes = new BoxManager({ resolveProject: () => ({ id: "p1", name: "Demo", path: project }), emit: (t) => events.push(t), spawner: linuxSpawner(home), launcher, availability: proven });
  try {
    const started = await boxes.command("box.start", { agentId: "agent-1", projectId: "p1", limits: { memoryMb: 256, pids: 32, diskMb: 32 } }) as { state: string };
    assert.equal(started.state, "ready");
    await boxes.command("box.pull", { agentId: "agent-1" });
    const run = async (argv: string[]) => {
      const { runId } = await boxes.command("box.exec", { agentId: "agent-1", argv, timeoutMs: 15_000 }) as { runId: number };
      for (let i = 0; i < 300; i++) { const r = boxes.view().boxes[0].runs.find(x => x.id === runId)!; if (r.state !== "running") return { run: r, out: boxes.view().boxes[0].console.filter(l => l.runId === runId && l.kind !== "system" && l.kind !== "command").map(l => l.text).join("") }; await new Promise(res => setTimeout(res, 50)); }
      throw new Error("run did not finish");
    };
    const probe = await run(["python3", "-I", "-c", `import json,os,socket
out={}
for p in ["/mnt","/mnt/c","/init","/run/WSL","/usr/lib/wsl/drivers","/home","/root","/proc/1/root/etc/hostname",${JSON.stringify(project)},"/work/.env"]:
    out[p]=os.path.exists(p)
s=socket.socket(); s.settimeout(2)
try:
    s.connect(("1.1.1.1",443)); out["net"]="connected"
except OSError as e:
    out["net"]=e.errno
out["root"]=sorted(os.listdir("/")); out["work"]=sorted(os.listdir("/work"))
print(json.dumps(out))`]);
    assert.equal(probe.run.exitCode, 0, probe.out);
    const o = JSON.parse(probe.out.trim().split("\n").pop()!);
    for (const p of ["/mnt", "/mnt/c", "/init", "/run/WSL", "/usr/lib/wsl/drivers", "/home", "/root", "/proc/1/root/etc/hostname", project, "/work/.env"]) assert.equal(o[p], false, `${p} must not exist in the box`);
    assert.equal(o.net, 101, "network is unreachable (ENETUNREACH)");
    for (const d of ["mnt", "home", "root", "run", "init", "var"]) assert.ok(!o.root.includes(d), `/${d} must not exist in the box`);
    assert.deepEqual(o.work, ["app.py"]);

    const fix = await run(["sed", "-i", "s/a - b/a + b/", "app.py"]);
    assert.equal(fix.run.exitCode, 0, fix.out);
    await run(["sh", "-c", "echo 'print(1)' > test_app.py && ln -s /etc/passwd sneaky"]);
    const diff = await boxes.command("box.diff", { agentId: "agent-1" }) as { changes: { path: string; change: string; hunks: { kind: string; text: string }[][] }[]; ignoredLinks: string[] };
    assert.deepEqual(diff.changes.map(c => `${c.change}:${c.path}`), ["modified:app.py", "added:test_app.py"]);
    assert.deepEqual(diff.changes[0].hunks[0].filter(l => l.kind !== "same").map(l => `${l.kind}:${l.text}`), ["del:    return a - b", "add:    return a + b"]);
    assert.deepEqual(diff.ignoredLinks, ["sneaky"]);
    assert.equal(readFileSync(join(project, "app.py"), "utf8"), "def add(a, b):\n    return a - b\n", "the project folder is never written");

  } finally {
    await boxes.command("box.stop", { agentId: "agent-1" }).catch(() => undefined);
    await new Promise(res => setTimeout(res, 300));
    rmSync(home, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true });
  }
  assert.ok(events.includes("box.started") && events.includes("box.pulled") && events.includes("box.diff"));
});

test("Linux kernel: a diff of a project bigger than one protocol line keeps the box running", { skip: linuxSkip, timeout: 120_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "box-home-"));
  const project = mkdtempSync(join(tmpdir(), "box-project-"));
  writeFileSync(join(project, "app.py"), "def add(a, b):\n    return a - b\n");
  // 24 files of 1 MiB: their bodies alone are about 33 million characters of base64, twice what the Host reads per line.
  const mib = (i: number) => Array.from({ length: 17_500 }, (_, n) => `file ${i} line ${String(n).padStart(6, "0")} ${"=".repeat(40)}`).join("\n").slice(0, 1 << 20);
  for (let i = 0; i < 24; i++) writeFileSync(join(project, `big-${String(i).padStart(2, "0")}.txt`), mib(i));
  const boxes = new BoxManager({ resolveProject: () => ({ id: "p1", name: "Big", path: project }), emit: () => undefined, spawner: linuxSpawner(home), launcher, availability: proven });
  try {
    await boxes.command("box.start", { agentId: "agent-big", projectId: "p1", limits: { memoryMb: 512, pids: 32, diskMb: 128 } });
    const pulled = await boxes.command("box.pull", { agentId: "agent-big" }) as { files: number };
    assert.equal(pulled.files, 25);
    const run = async (argv: string[]) => {
      const { runId } = await boxes.command("box.exec", { agentId: "agent-big", argv, timeoutMs: 15_000 }) as { runId: number };
      for (let i = 0; i < 300; i++) { const r = boxes.view().boxes[0].runs.find(x => x.id === runId)!; if (r.state !== "running") return r; await new Promise(res => setTimeout(res, 50)); }
      throw new Error("run did not finish");
    };
    assert.equal((await run(["sed", "-i", "s/a - b/a + b/", "app.py"])).exitCode, 0);
    assert.equal((await run(["sed", "-i", "1s/file 20/FILE 20/", "big-20.txt"])).exitCode, 0); // same size, late in the walk
    const diff = await boxes.command("box.diff", { agentId: "agent-big" }) as { changes: { path: string; change: string; tooLarge: boolean; added: number }[]; unchanged: number; truncated: boolean };
    assert.equal(boxes.view().boxes[0].state, "ready", "taking a diff must not stop the box");
    assert.equal(diff.truncated, false);
    assert.deepEqual(diff.changes.map(c => `${c.change}:${c.path}`), ["modified:app.py", "modified:big-20.txt"]);
    assert.equal(diff.changes[0].added, 1, "small files still come back with their lines");
    assert.equal(diff.unchanged, 23, "files whose bodies were left out are still matched by hash");
    assert.equal((await run(["echo", "alive"])).exitCode, 0);
  } finally {
    await boxes.command("box.stop", { agentId: "agent-big" }).catch(() => undefined);
    await new Promise(res => setTimeout(res, 300));
    rmSync(home, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true });
  }
});

test("Linux kernel: time limits, cancel and output limits end the command, not the box", { skip: linuxSkip, timeout: 60_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "box-home-"));
  const seen: string[] = [];
  const session = new BoxSession({ memoryMb: 256, pids: 32, diskMb: 32 }, m => seen.push(m.op), linuxSpawner(home), launcher);
  try {
    await session.start(proven);
    const timed = await session.exec(["sleep", "30"], { timeoutMs: 500 }).result;
    assert.equal(timed.timedOut, true);
    const long = session.exec(["sleep", "30"], { timeoutMs: 20_000 });
    setTimeout(() => session.cancel(long.id), 300);
    assert.equal((await long.result).cancelled, true);
    const noisy = await session.exec(["python3", "-c", "print('y'*100000)"], { outputBytes: 2048 }).result;
    assert.equal(noisy.outputTruncated, true);
    assert.ok(noisy.stdout.length <= 2048);
    const unshare = await session.exec(["python3", "-c", "import os; os.unshare(os.CLONE_NEWUSER)"]).result;
    assert.notEqual(unshare.exitCode, 0, "seccomp blocks new namespaces inside the box");
    await assert.rejects(session.exec(["/bin/sh", "-c", "true"]).result, /program name/);
    const still = await session.exec(["echo", "alive"]).result;
    assert.equal(still.stdout, "alive\n");
  } finally { session.stop(); await new Promise(res => setTimeout(res, 300)); rmSync(home, { recursive: true, force: true }); }
});

test("a Windows drive counts only when mounted: an empty /mnt/c folder from first boot does not block boxes", () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-mounts-"));
  try {
    const table = (rows: string[]) => { const f = join(dir, `m${Math.random().toString(36).slice(2)}`); writeFileSync(f, rows.join("\n") + "\n"); return f; };
    const clean = table(["none / ext4 rw 0 0", "none /mnt/wsl tmpfs rw 0 0", "drivers /usr/lib/wsl/drivers 9p ro 0 0", "proc /proc proc rw 0 0"]);
    const drive = table(["none / ext4 rw 0 0", "C:\\134 /mnt/c 9p rw,dirsync,aname=drvfs 0 0"]);
    const nested = table(["none / ext4 rw 0 0", "D:\\134 /mnt/d/data 9p rw 0 0"]);
    const code = `import importlib.util,json,sys
s=importlib.util.spec_from_file_location("bl",sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
print(json.dumps([m.windows_drive_mounts(p) for p in sys.argv[2:]]))`;
    const r = spawnSync("python3", ["-I", "-c", code, here("./ma4/box-launcher.py"), clean, drive, nested, join(dir, "missing")], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const [a, b, c, d] = JSON.parse(r.stdout);
    assert.deepEqual(a, [], "an empty /mnt/c folder (not in the mount table), /mnt/wsl and WSL's driver mount are not drives");
    assert.deepEqual(b, ["/mnt/c"]);
    assert.deepEqual(c, ["/mnt/d/data"]);
    assert.equal(d.length, 1, "an unreadable mount table fails closed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Windows live tests: the dedicated distro itself. Skipped (not passed) without it. ----
const live = await boxAvailability();
const winSkip = live.available ? false : `SKIPPED (not passed): ${"reason" in live ? live.reason : ""}`;

test("Windows live: the BunnyA-Sandbox distro has automount and interop off", { skip: winSkip, timeout: 120_000 }, () => {
  const sh = (cmd: string) => spawnSync("wsl.exe", ["-d", BOX_DISTRO, "--exec", "/bin/sh", "-c", cmd], { encoding: "utf8" });
  // A mount, not a folder: first boot leaves an empty /mnt/c behind (setup runs before wsl.conf applies).
  assert.equal(sh("awk '$2 ~ /^\\/mnt\\/[A-Za-z](\\/|$)/ { f = 1 } END { print (f ? \"yes\" : \"no\") }' /proc/self/mounts").stdout.trim(), "no", "the distro must not mount C:");
  assert.equal(sh("test -e /proc/sys/fs/binfmt_misc/WSLInterop && echo yes || echo no").stdout.trim(), "no", "the distro must not run Windows programs");
  assert.notEqual(sh("cmd.exe /c ver").status, 0, "cmd.exe must not start from the distro");
  assert.match(sh("cat /etc/wsl.conf").stdout, /\[automount\][^[]*enabled\s*=\s*false[\s\S]*\[interop\][^[]*enabled\s*=\s*false/);
});

test("Windows live: a box in the distro reaches neither C: nor the network", { skip: winSkip, timeout: 120_000 }, async () => {
  const session = new BoxSession({ memoryMb: 256, pids: 32, diskMb: 32 });
  try {
    await session.start();
    const r = await session.exec(["python3", "-I", "-c", `import json,os,socket
out={p:os.path.exists(p) for p in ["/mnt","/mnt/c","/init","/run/WSL","/usr/lib/wsl/drivers","/home"]}
s=socket.socket(); s.settimeout(3)
try:
    s.connect(("1.1.1.1",443)); out["net"]="connected"
except OSError as e:
    out["net"]=e.errno
print(json.dumps(out))`], { timeoutMs: 20_000 }).result;
    const o = JSON.parse(r.stdout.trim());
    for (const p of ["/mnt", "/mnt/c", "/init", "/run/WSL", "/usr/lib/wsl/drivers", "/home"]) assert.equal(o[p], false, `${p} must not exist in the box`);
    assert.equal(o.net, 101);
    const limits = await session.exec(["sh", "-c", "cat /proc/self/status | grep -E 'NoNewPrivs|Seccomp:|CapEff'"]).result;
    assert.match(limits.stdout, /CapEff:\s+0000000000000000/);
    assert.match(limits.stdout, /Seccomp:\s+2/);
  } finally { session.stop(); }
});
