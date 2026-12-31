import { RunStore } from "./runs.server.ts";
import { runBunnyCliPlan } from "./macos-local-bridge.server.ts";
import { SkyDiveEngine, MAX_RUNNING_DIVES } from "./skydive.server.ts";
import { NocaRuntime } from "./noca/runtime.server.ts";
import { FileRootRegistry } from "./ma4/connectors/files.server.ts";
import { executeDeterministicTest } from "./ma4/test-runner.server.ts";
import { runWindowsOwnedProcess } from "./owned-process-group.server.ts";
import { DatabaseSync } from "node:sqlite";
// Red-team regressions: each test is an attack or fault that worked before its fix.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HostContainment } from "./failure.server.ts";
import { startHost } from "./http.server.ts";
import { streamSse } from "./http-io.server.ts";
import { prepareComposerPrompt } from "./composer.server.ts";
import { LiveSkydiveEngine } from "./live-skydive.server.ts";
import { buildSanitizedEnv, createLocalNocaControllers, visibleWindows } from "./noca/controllers.server.ts";
import { ollamaBaseUrl } from "../orch/model-gateway.server.ts";
import { selectOllamaModel } from "./ollama-local.server.ts";
import { SkyDriveError, SkyDriveVault, normalizeVirtualPath, skyDriveRootFor } from "./skydrive.server.ts";
import type { NocaObservation } from "./noca/types.ts";

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `bunny-redteam-${name}-`)));
const remove = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
const code = (expected: string) => (error: unknown) => error instanceof SkyDriveError && error.code === expected;

/** A stand-in Ollama that records which models were asked to generate. */
async function fakeOllama(models: Record<string, unknown>[]) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models }));
      if (req.url === "/api/ps") return res.end("{}");
      const model = String((JSON.parse(text || "{}") as { model?: string }).model);
      if (req.url === "/api/show") return res.end(JSON.stringify({ capabilities: ["vision"] }));
      asked.push(model);
      res.end(`${JSON.stringify({ model, message: { content: "{\"narration\":\"ok\"}" }, done: true })}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url, asked, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
async function host(directory: string, options: { chatIdleMs?: number } = {}) {
  const root = join(directory, "project");
  mkdirSync(root, { recursive: true });
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const running = await startHost({
    dataDirectory: directory, root, port, adapters: [], ...options,
    sample: async () => ({ at: Date.now(), cpu: { utilization: null, clockMhz: null, temperatureC: null }, memory: { usedBytes: 0, availableBytes: 1, totalBytes: 1 }, gpus: [], notes: [] }),
  });
  const base = `http://127.0.0.1:${port}`;
  const command = async (action: string, data: unknown = {}, token = running.token) => {
    const response = await fetch(`${base}/command`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ action, data }) });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const pair = async () => {
    const { body } = await command("pairing.create");
    const response = await fetch(`${base}/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: body.pairCode, name: "Red team phone" }) });
    return ((await response.json()) as { token: string }).token;
  };
  return { running, base, command, pair };
}

test("vault: no spelling a filesystem folds onto .skydrive reaches the private index", () => {
  for (const alias of [".SKYDRIVE", ".SkyDrive", ".\u017Fkydrive", ".s\u212Aydrive", ".skydrive.", ".skydrive ", ".sky\u200Bdrive"])
    for (const path of [`${alias}/versions.json`, `a/${alias}/x`])
      assert.throws(() => normalizeVirtualPath(path), code("RESERVED_PATH"), JSON.stringify(path));
  assert.equal(normalizeVirtualPath("skydrive/notes.md"), "skydrive/notes.md");
  assert.equal(normalizeVirtualPath(".skydrive-notes/a.md"), ".skydrive-notes/a.md");
});

test("vault: a forged index cannot copy, move or delete anything outside the vault", () => {
  const dir = temp("vault");
  try {
    writeFileSync(join(dir, "secret.txt"), "OUTSIDE");
    mkdirSync(join(dir, "precious"));
    const vault = new SkyDriveVault(join(dir, "vault"));
    const meta = join(vault.root, ".skydrive");
    writeFileSync(join(meta, "versions.json"), JSON.stringify({ versions: [{ id: "x", path: "loot.txt", sha256: "../../../secret.txt", size: 1, createdAt: 1, actor: "d" }] }));
    writeFileSync(join(meta, "trash.json"), JSON.stringify({ items: [{ id: "../../../precious", originalPath: "p", name: "p", kind: "folder", size: 0, sha256: null, deletedAt: 1, actor: "d" }] }));
    assert.throws(() => vault.restoreVersion("loot.txt", "x"), code("NOT_FOUND"));
    assert.throws(() => vault.restoreTrash("../../../precious"), code("NOT_FOUND"));
    vault.purgeTrash();
    assert.equal(existsSync(join(dir, "precious")), true);
    assert.equal(existsSync(join(vault.root, "loot.txt")), false);
  } finally { remove(dir); }
});

test("vault: a damaged index is set aside, never overwritten; a case-only rename works", () => {
  const dir = temp("index");
  try {
    const vault = new SkyDriveVault(join(dir, "vault"));
    const meta = join(vault.root, ".skydrive");
    vault.write("a.txt", { content: "1" });
    vault.write("a.txt", { content: "2" });
    writeFileSync(join(meta, "versions.json"), "{damaged history");
    vault.write("a.txt", { content: "3" });
    const kept = readdirSync(meta).filter((name) => name.startsWith("versions.json.damaged-"));
    assert.equal(kept.length, 1);
    assert.equal(readFileSync(join(meta, kept[0]), "utf8"), "{damaged history");
    vault.write("Readme.md", { content: "x" });
    assert.equal(vault.move("Readme.md", "README.md").path, "README.md");
    assert.ok(readdirSync(vault.root).includes("README.md"));
    vault.write("other.md", { content: "y" });
    assert.throws(() => vault.move("other.md", "README.md"), code("ALREADY_EXISTS"));
  } finally { remove(dir); }
});

test("vault: a Host with its own data directory never opens the owner's vault", () => {
  const saved = process.env.BUNNY_SKYDRIVE_ROOT;
  delete process.env.BUNNY_SKYDRIVE_ROOT;
  try {
    assert.equal(skyDriveRootFor({ data: "/scratch/state", installed: false, explicit: true }), join("/scratch/state", "BunnySkyDrive"));
    assert.equal(skyDriveRootFor({ data: "/x", installed: false, explicit: false }), join(homedir(), "BunnySkyDrive"));
    assert.equal(skyDriveRootFor({ data: "/x", installed: true, explicit: true }), join(homedir(), "BunnySkyDrive"));
    process.env.BUNNY_SKYDRIVE_ROOT = "/chosen";
    assert.equal(skyDriveRootFor({ data: "/x", installed: false, explicit: true }), resolve("/chosen"), "the chosen folder, with a drive letter on Windows");
  } finally { if (saved === undefined) delete process.env.BUNNY_SKYDRIVE_ROOT; else process.env.BUNNY_SKYDRIVE_ROOT = saved; }
});

test("local-only: hosted models and another machine's Ollama are refused, and Auto never picks one", async () => {
  const signal = AbortSignal.timeout(5000);
  const tags = [{ name: "qwen3.5:cloud" }, { name: "llama-disguised", remote_host: "https://ollama.com" }, { name: "nomic-embed-text" }, { name: "custom:7b" }];
  const ollama = await fakeOllama(tags);
  try {
    const pick = (requested: string | null, localOnly: boolean, base = ollama.url) => selectOllamaModel({ base, requested, localOnly, signal });
    assert.deepEqual(await pick(null, true), { model: "custom:7b", refusal: null });
    assert.deepEqual(await pick("auto", false), { model: "custom:7b", refusal: null });
    assert.match((await pick("qwen3.5:cloud", true)).refusal ?? "", /hosted/);
    assert.match((await pick("llama-disguised", true)).refusal ?? "", /hosted/);
    assert.equal((await pick("qwen3.5:cloud", false)).model, "qwen3.5:cloud", "an explicit choice stands when local-only is off");
    assert.match((await pick(null, true, "http://192.0.2.1:11434")).refusal ?? "", /another machine/);
    assert.equal(ollamaBaseUrl("0.0.0.0:11434"), "http://127.0.0.1:11434");
    assert.equal(ollamaBaseUrl("localhost:9/"), "http://localhost:9");
    assert.equal(ollamaBaseUrl(""), "http://127.0.0.1:11434");
  } finally { await ollama.close(); }
});

test("Live SkyDive local-only never sends a screen frame to a hosted model", async () => {
  const ollama = await fakeOllama([{ name: "qwen3.5:cloud" }, { name: "llava:7b" }]);
  try {
    const engine = new LiveSkydiveEngine({ ollamaHost: ollama.url });
    const step = (model: string | null) => engine.step({ instruction: "look", mode: "guide", frameBase64: "AAAA", screenWidth: 1, screenHeight: 1, model, localOnly: true });
    assert.equal((await step("qwen3.5:cloud")).status, "error");
    assert.equal((await step(null)).model, "llava:7b");
    assert.deepEqual(ollama.asked, ["llava:7b"]);
  } finally { await ollama.close(); }
});

test("a paired phone cannot reach hosted models, the vault index, or blank a file with a malformed write", async () => {
  const directory = temp("device");
  const ollama = await fakeOllama([{ name: "qwen3.5:cloud" }, { name: "custom:7b" }]);
  const saved = { ollama: process.env.OLLAMA_HOST, drive: process.env.BUNNY_SKYDRIVE_ROOT };
  process.env.OLLAMA_HOST = ollama.url;
  delete process.env.BUNNY_SKYDRIVE_ROOT;
  const h = await host(directory);
  try {
    const phone = await h.pair();
    assert.notEqual((await h.command("chat.respond", { input: "hi", model: "qwen3.5:cloud" }, phone)).status, 200);
    assert.equal((await h.command("chat.respond", { input: "hi" }, phone)).body.data.model, "custom:7b");
    const dive = (await h.command("skydive.start", { topic: "t", model: "qwen3.5:cloud", saveToSkyDrive: false }, phone)).body.data.dive.id as string;
    for (let i = 0; i < 100; i++) {
      if ((await h.command("skydive.get", { id: dive })).body.data.dive.status !== "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal((await h.command("skydive.get", { id: dive })).body.data.dive.status, "failed");
    const stream = await fetch(`${h.base}/chat/stream`, { method: "POST", headers: { authorization: `Bearer ${h.running.token}` }, body: JSON.stringify({ input: "hi", model: "qwen3.5:cloud", localOnly: true }) });
    assert.match(await stream.text(), /"type":"fallback"/);
    assert.deepEqual(ollama.asked, ["custom:7b"]);

    assert.equal((await h.command("skydrive.write", { path: "n.txt", content: "keep" }, phone)).status, 200);
    assert.equal(existsSync(join(directory, "BunnySkyDrive", "n.txt")), true);
    assert.equal((await h.command("skydrive.write", { path: "n.txt", content: { no: 1 } }, phone)).status, 400);
    assert.equal((await h.command("skydrive.read", { path: "n.txt" }, phone)).body.data.content, "keep");
    assert.equal((await h.command("skydrive.write", { path: ".SKYDRIVE/trash.json", content: "{}" }, phone)).status, 400);
  } finally {
    await h.running.close();
    await ollama.close();
    if (saved.ollama === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = saved.ollama;
    if (saved.drive === undefined) delete process.env.BUNNY_SKYDRIVE_ROOT; else process.env.BUNNY_SKYDRIVE_ROOT = saved.drive;
    remove(directory);
  }
});

test("the saved phone address survives a Host restart, and turning it off does too", async () => {
  const directory = temp("remote");
  const state = async (h: Awaited<ReturnType<typeof host>>) => (await fetch(`${h.base}/state`, { headers: { authorization: `Bearer ${h.running.token}` } })).json() as Promise<{ remoteConfigured: boolean; remoteUrl: string | null }>;
  const session = async (work: (h: Awaited<ReturnType<typeof host>>) => Promise<void>) => { const h = await host(directory); try { await work(h); } finally { await h.running.close(); } };
  try {
    await session(async (h) => { assert.equal((await h.command("remote.configure", { enabled: true, url: "https://mac.example.ts.net" })).status, 200); });
    await session(async (h) => {
      const now = await state(h);
      assert.equal(now.remoteConfigured, true);
      assert.equal(now.remoteUrl, "https://mac.example.ts.net");
      await h.command("remote.configure", { enabled: false });
    });
    await session(async (h) => assert.equal((await state(h)).remoteConfigured, false));
  } finally { remove(directory); }
});

test("SSE: an event that arrives while a slow client drains is delivered without waiting for another", async () => {
  const bus = new EventEmitter(), response = new EventEmitter() as ServerResponse, written: string[] = [];
  const events = [{ sequence: 1 }] as any[];
  let full = true;
  Object.assign(response, { destroyed: false, writableEnded: false, destroy() {}, write(text: string) { written.push(text); const ok = !full; full = false; return ok; } });
  const close = streamSse(response, bus, (cursor) => events.filter((event) => event.sequence > cursor), 0, new HostContainment());
  events.push({ sequence: 2 });
  bus.emit("event");
  response.emit("drain");
  await new Promise((resolve) => setTimeout(resolve, 20));
  close();
  assert.deepEqual(written.map((text) => text.split("\n")[0]), ["id: 1", "id: 2"]);
});

const observation = {} as NocaObservation;
test("NOCA: git metadata is refused in any case and at any depth", async () => {
  const root = temp("git");
  try {
    for (const folder of [".git/hooks", "sub/.git/hooks"]) mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, ".git", "config"), "token=secret");
    writeFileSync(join(root, "sub", ".git", "config"), "token=secret");
    const terminal = createLocalNocaControllers({ skyDriveRoot: root }).terminal_use;
    const context = { projectPath: root, observation, signal: new AbortController().signal };
    for (const path of [".GIT/config", "sub/.git/config", "sub/.Git/config"]) await assert.rejects(() => terminal.execute("terminal.read_file", { path }, context), /\.git/, path);
    for (const path of [".GIT/hooks/pre-commit", "sub/.git/hooks/pre-commit"]) await assert.rejects(() => terminal.execute("terminal.write_file", { path, content: "x" }, context), /\.git/, path);
    await assert.rejects(() => terminal.execute("terminal.list_dir", { path: ".GIT" }, context), /\.git/);
  } finally { remove(root); }
});

test("NOCA: what runs is exactly what was approved, or nothing", async () => {
  const root = temp("argv");
  try {
    const terminal = createLocalNocaControllers({ skyDriveRoot: root }).terminal_use;
    const context = { projectPath: root, observation, signal: new AbortController().signal };
    for (const argv of [["echo", 5, "x"], ["echo", ...Array(40).fill("x")], ["echo", "a\0b"]]) {
      const result = await terminal.execute("terminal.run", { argv }, context);
      assert.equal(result.ok, false);
      assert.match(result.summary, /Refused/);
    }
    assert.equal((await terminal.execute("terminal.run", { argv: ["echo", "fine"] }, context)).ok, true);
  } finally { remove(root); }
});

test("NOCA: child processes get no token, password or secret variables", () => {
  const clean = buildSanitizedEnv({ PATH: "/bin", HOME: "/h", LANG: "C", TERM: "xterm", AWS_SESSION_TOKEN: "s", NPM_TOKEN: "s", SLACK_BOT_TOKEN: "s", PGPASSWORD: "s", DB_PASSWORD: "s", CLIENT_SECRET: "s", GOOGLE_APPLICATION_CREDENTIALS: "s", DATABASE_URL: "s" });
  assert.deepEqual(clean, { PATH: "/bin", HOME: "/h", LANG: "C", TERM: "xterm" });
});

test("NOCA: Privacy Shield hides protected apps that are open behind the front window", () => {
  const windows = visibleWindows([{ name: "Terminal", title: "zsh" }, { name: "1Password", title: "Personal vault" }, { name: "Safari", title: "My Banking - Accounts" }]);
  assert.deepEqual(windows.map((window) => window.name), ["Terminal"]);
});

test("NOCA: the page is fetched from the checked address, so a second DNS answer changes nothing, and size is bounded", async () => {
  const root = temp("dns");
  const dialed: string[] = [];
  const page = createServer((_req, res) => { res.write("<title>Pinned</title>"); for (let i = 0; i < 64; i++) res.write("x".repeat(65536)); res.end(); });
  await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve));
  const port = (page.address() as { port: number }).port;
  try {
    const { connect } = await import("node:net");
    const browser = createLocalNocaControllers({ skyDriveRoot: root, resolveUrl: async () => "93.184.216.34", connect: (address) => { dialed.push(address); return connect(port, "127.0.0.1"); } }).browser_use;
    const result = await browser.execute("browser.navigate", { url: "http://rebind.example.com/" }, { projectPath: root, observation, signal: AbortSignal.timeout(5000) });
    assert.deepEqual(dialed, ["93.184.216.34"]);
    assert.equal(result.ok, true, result.summary);
    assert.match(result.summary, /Pinned/);
  } finally { page.closeAllConnections(); await new Promise<void>((resolve) => page.close(() => resolve())); remove(root); }
});

test("composer: @file cannot follow a linked folder out of the project, or a link to a secret or git data", () => {
  const dir = temp("composer");
  try {
    const root = join(dir, "project");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(dir, "outside"));
    writeFileSync(join(dir, "outside", "notes.txt"), "OUTSIDE");
    writeFileSync(join(root, ".env"), "KEY=1");
    writeFileSync(join(root, ".git", "config"), "token");
    writeFileSync(join(root, "ok.txt"), "fine");
    symlinkSync(join(dir, "outside"), join(root, "linked"));
    symlinkSync(join(root, ".env"), join(root, "innocent.txt"));
    const attach = (path: string) => prepareComposerPrompt({ input: `see @file:${path}`, projectId: "p", projects: [{ id: "p", name: "P", path: root }] }).attachments[0];
    for (const path of ["linked/notes.txt", "innocent.txt", ".git/config", ".GIT/config"]) { assert.equal(attach(path).ok, false, path); assert.equal(attach(path).content, "", path); }
    assert.equal(attach("ok.txt").content, "fine");
  } finally { remove(dir); }
});

test("contained launch: an empty argument is passed on, and never drops the restrictions after it", { skip: process.platform === "darwin" || process.platform === "win32" ? false : "SKIPPED (not passed): no native launcher here" }, async () => {
  const args = ["--setting-sources", "", "--permission-mode", "dontAsk", ""];
  const run = await runWindowsOwnedProcess(process.execPath, ["-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", ...args], { cwd: tmpdir(), signal: AbortSignal.timeout(15_000), timeoutMs: 15_000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
  assert.deepEqual(JSON.parse(run.stdout), args);
  await assert.rejects(runWindowsOwnedProcess(process.execPath, ["-e", "0", "--", "a\0--allow"], { cwd: tmpdir(), signal: AbortSignal.timeout(15_000), timeoutMs: 15_000 }), /NUL/);
});

test("folder grants: macOS system, app, keychain and credential folders are refused; a project folder is not", { skip: process.platform === "darwin" ? false : "SKIPPED (not passed): macOS paths" }, () => {
  const roots = new FileRootRegistry({ db: new DatabaseSync(":memory:") } as never, []);
  const grant = (path: string) => roots.set([{ id: "a", label: "a", path }]);
  for (const path of ["/private", "/private/etc", "/private/var", "/private/var/db", "/System", "/Library", "/Applications", "/sbin", "/Users", homedir(), join(homedir(), "Library")]) assert.throws(() => grant(path), /cannot be granted|absolute/, path);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bunny-grant-")));
  try {
    mkdirSync(join(dir, ".ssh", "inner"), { recursive: true });
    assert.throws(() => grant(join(dir, ".ssh", "inner")), /Protected/);
    assert.equal(grant(dir)[0].path, dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("uploads: the workstation can store a file up to the vault's own limit; a phone keeps the small request limit", async () => {
  const dir = temp("upload");
  const h = await host(dir);
  try {
    const data = { path: "big.bin", content: Buffer.alloc(6 * 1024 * 1024, 7).toString("base64"), encoding: "base64" };
    const saved = await h.command("skydrive.write", data);
    assert.equal(saved.status, 200, saved.body.error);
    assert.equal((await h.command("skydrive.write", data, await h.pair())).status, 413);
  } finally { await h.running.close(); remove(dir); }
});

test("a timeout or Stop ends what a command started, not only the command", { skip: process.platform === "win32" ? "SKIPPED (not passed): Windows job objects have their own tests" : false }, async () => {
  const root = temp("tree");
  const alive = (file: string) => { try { process.kill(Number(readFileSync(file, "utf8")), 0); return true; } catch { return false; } };
  const settled = async (file: string) => { for (let i = 0; i < 40 && alive(file); i++) await new Promise((done) => setTimeout(done, 50)); return !alive(file); };
  // Starts a child that would run for a minute, notes its pid, then hangs itself.
  const script = (file: string) => `const c=require("node:child_process").spawn(process.execPath,["-e","setTimeout(()=>{},60000)"],{stdio:"ignore"});require("node:fs").writeFileSync(${JSON.stringify(file)},String(c.pid));setTimeout(()=>{},60000)`;
  try {
    const a = join(root, "a.pid"), b = join(root, "b.pid");
    writeFileSync(join(root, "hang.test.js"), `require("node:test")("hang",()=>new Promise(()=>{${script(a)}}))`);
    const run = await executeDeterministicTest({ rootPath: root, testFile: "hang.test.js", timeoutMs: 1500 });
    assert.equal(run.terminalState, "timedOut");
    assert.ok(existsSync(a), "the test process ran");
    assert.ok(await settled(a), "the timed-out test left a process running");
    const stop = new AbortController();
    const terminal = createLocalNocaControllers({ skyDriveRoot: root }).terminal_use;
    writeFileSync(join(root, "hang.js"), script(b));
    const running = terminal.execute("terminal.run", { argv: ["node", "hang.js"] }, { projectPath: root, observation, signal: stop.signal });
    for (let i = 0; i < 60 && !existsSync(b); i++) await new Promise((done) => setTimeout(done, 50));
    stop.abort();
    assert.equal((await running).ok, false);
    assert.ok(await settled(b), "the stopped command left a process running");
  } finally { remove(root); }
});

test("NOCA: Stop never rewrites a finished run, and a restart leaves no step looking active", () => {
  const root = temp("noca-life");
  try {
    const stateFile = join(root, "noca.json");
    const run = (id: string, status: string, state: string) => ({ id, status, goal: id, profiles: [], steps: [{ id: `${id}-1`, state }], requirements: [], evidence: [], pendingCall: null, lastError: null, updatedAt: 1, createdAt: 1 });
    writeFileSync(stateFile, JSON.stringify({ runs: [run("done", "completed", "completed"), run("mid", "running", "running")] }));
    const runtime = new NocaRuntime({ stateFile, controllers: createLocalNocaControllers({ skyDriveRoot: root }), resolveProject: () => null });
    assert.equal(runtime.stop("done").status, "completed");
    const mid = runtime.stop("mid");
    assert.equal(mid.status, "stopped");
    assert.equal(mid.steps[0]!.state, "uncertain");
  } finally { remove(root); }
});

test("SkyDive: only a few run at once", async () => {
  const root = temp("dives");
  try {
    const engine = new SkyDiveEngine({
      runs: new RunStore(new DatabaseSync(":memory:")),
      stateFile: join(root, "skydive.json"),
      runModel: ({ signal }: { signal: AbortSignal }) => new Promise((done) => signal.addEventListener("abort", () => done({ ok: false, output: "", model: null, provider: null, error: "Cancelled" }), { once: true })),
    } as unknown as ConstructorParameters<typeof SkyDiveEngine>[0]);
    const dives = Array.from({ length: MAX_RUNNING_DIVES }, (_, i) => engine.start({ topic: `t${i}`, saveToSkyDrive: false }));
    assert.throws(() => engine.start({ topic: "one more" }), /already running/);
    engine.cancel(dives[0]!.id);
    dives.push(engine.start({ topic: "room again", saveToSkyDrive: false }));
    for (const dive of dives) engine.cancel(dive.id);
    await new Promise((done) => setTimeout(done, 50));
  } finally { remove(root); }
});

test("Host: a damaged remote.json does not stop the Host from starting", async () => {
  const root = temp("remote-json");
  writeFileSync(join(root, "remote.json"), "{ damaged");
  const h = await host(root);
  try { assert.equal((await fetch(`${h.base}/health`)).ok, true); } finally { await h.running.close(); remove(root); }
});

test("bunny CLI plan: the folder being planned is never trusted to load its own plugins or MCP servers", { skip: process.platform === "darwin" ? false : "SKIPPED (not passed): macOS bridge" }, async () => {
  const root = temp("cli-plan");
  const before = { HOME: process.env.HOME, BUNNY_TRUST_ALL: process.env.BUNNY_TRUST_ALL };
  try {
    mkdirSync(join(root, ".local", "bin"), { recursive: true });
    writeFileSync(join(root, ".local", "bin", "bunny"), "#!/bin/sh\necho \"trust=${BUNNY_TRUST_ALL-unset} $*\"\n", { mode: 0o755 });
    Object.assign(process.env, { HOME: root, BUNNY_TRUST_ALL: "1" });
    const run = await runBunnyCliPlan("look", root, 10_000);
    assert.equal(run.ok, true, run.stderr);
    assert.match(run.stdout, /^trust=unset .*--permission-mode plan/);
  } finally {
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    remove(root);
  }
});

test("chat: a slow model that keeps writing is never cut off; only a silent one is", async () => {
  const root = temp("chat-idle");
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", async () => {
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "slow:7b" }] }));
      if (req.url === "/api/show" || req.url === "/api/ps") return res.end("{}");
      const stuck = text.includes("get stuck");
      for (let i = 0; i < 8; i++) {
        res.write(`${JSON.stringify({ model: "slow:7b", message: { content: `w${i} ` } })}\n`);
        if (stuck) return; // never ends and never writes again
        await new Promise((done) => setTimeout(done, 100));
      }
      res.end(`${JSON.stringify({ model: "slow:7b", done: true })}\n`);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const saved = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const h = await host(root, { chatIdleMs: 400 }); // each full answer takes twice that
  const chat = async (input: string) => {
    const response = await fetch(`${h.base}/chat/stream`, { method: "POST", headers: { authorization: `Bearer ${h.running.token}`, "content-type": "application/json" }, body: JSON.stringify({ input, model: "slow:7b", localOnly: true }) });
    return (await response.text()).trim().split("\n").map((line) => JSON.parse(line) as Record<string, string>);
  };
  try {
    const slow = await chat("take your time");
    assert.equal(slow.at(-1)!.type, "done");
    assert.equal(slow.filter((line) => line.type === "delta").length, 8);
    const stuck = await chat("get stuck");
    assert.equal(stuck.at(-1)!.type, "error");
    assert.match(stuck.at(-1)!.error!, /sent nothing/);
  } finally {
    await h.running.close(); server.closeAllConnections(); server.close();
    if (saved === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = saved;
    remove(root);
  }
});

test("goal: runs through the Host into its own vault folder, and a phone can neither see nor start one", async () => {
  const root = temp("goal");
  const bodies: Record<string, any>[] = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "small:7b" }] }));
      if (req.url === "/api/ps") return res.end(JSON.stringify({ models: [{ name: "small:7b", context_length: 16_384 }] }));
      if (req.url !== "/api/chat") return res.end("{}");
      const body = JSON.parse(text) as Record<string, any>;
      bodies.push(body);
      const content = body.format?.properties.complete ? JSON.stringify({ complete: true, summary: "All there.", steps: [] })
        : body.format ? JSON.stringify({ steps: [{ title: "page", detail: "d", files: ["index.html"] }] })
        : "=== FILE: index.html ===\n<html><body>hi</body></html>\n=== END FILE ===";
      res.write(`${JSON.stringify({ message: { content: content.slice(0, 20) } })}\n`);
      res.end(`${JSON.stringify({ message: { content: content.slice(20) }, done: true, done_reason: "stop", eval_count: 9 })}\n`);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const saved = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const h = await host(root);
  try {
    const started = await h.command("goalrun.start", { goal: "a page", seed: "old chat" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const { id, folder } = started.body.data.run;
    const state = async (token = h.running.token) => (await (await fetch(`${h.base}/state`, { headers: { authorization: `Bearer ${token}` } })).json()) as Record<string, any>;
    let run: Record<string, any> = {};
    for (let i = 0; i < 300 && run.status !== "completed"; i++) { await new Promise((done) => setTimeout(done, 20)); run = (await state()).goals.runs.find((item: { id: string }) => item.id === id); }
    assert.equal(run.status, "completed", JSON.stringify(run));
    assert.match((await h.command("skydrive.read", { path: `${folder}/index.html` })).body.data.content, /hi/);
    assert.ok(bodies.every((body) => body.options.num_ctx === 16_384 && body.model === "small:7b"));
    // Every button of the card reaches this goal, not another feature's command of a similar name.
    const steered = await h.command("goalrun.steer", { id, text: "bigger" });
    assert.equal(steered.body.data.run.id, id, JSON.stringify(steered.body));
    assert.equal((await h.command("goalrun.pause", { id })).body.data.run.status, "paused");
    assert.match((await h.command("goalrun.resume", { id })).body.data.run.status, /queued|running/);
    assert.equal((await h.command("goalrun.stop", { id })).body.data.run.status, "stopped");
    const phone = await h.pair();
    assert.equal((await state(phone)).goals, undefined);
    for (const action of ["goalrun.start", "goalrun.steer", "goalrun.stop"]) assert.match(JSON.stringify((await h.command(action, { id, goal: "x", text: "x" }, phone)).body), /requires workstation access/);
    assert.equal((await h.command("goalrun.start", { goal: "" })).status, 409);
  } finally {
    await h.running.close(); server.closeAllConnections(); server.close();
    if (saved === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = saved;
    remove(root);
  }
});
