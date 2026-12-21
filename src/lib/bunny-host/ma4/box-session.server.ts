/**
 * Agent boxes (sandbox phase 1): one long-lived, kernel-isolated Linux box per agent, inside the dedicated
 * BunnyA-Sandbox WSL2 distro. That distro has automount and Windows interop turned off in its wsl.conf, so it has no
 * /mnt/c and cannot start Windows programs; the box inside it adds user/mount/pid/net namespaces, pivot_root, cgroup
 * limits and seccomp (box-launcher.py). Files enter only through `put` after the Host checked them against the
 * approved folder; changes leave only through `snapshot`, as a diff the owner reviews. Nothing here falls back to a
 * plain subprocess: when the distro or its probe is not proven, the box is BLOCKED.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const BOX_DISTRO = "BunnyA-Sandbox";
export const BOX_BACKEND = "wsl2-box-userns-pivot_root-cgroupv2";
const launcherPath = fileURLToPath(new URL("./box-launcher.py", import.meta.url));

/**
 * The distro has no /mnt/c, so it cannot read the launcher from the install folder. The Host sends the launcher on
 * stdin instead; this bootstrap reads exactly that many bytes, checks the sha256 and only then runs it. The distro
 * therefore holds no Bunny code that could drift from the Host's copy.
 */
const BOOTSTRAP = `import hashlib,os,sys
sha,n=sys.argv[1],int(sys.argv[2])
if n<1 or n>4194304: sys.exit(3)
buf=b""
while len(buf)<n:
    c=os.read(0,n-len(buf))
    if not c: sys.exit(3)
    buf+=c
if hashlib.sha256(buf).hexdigest()!=sha: sys.exit(4)
d=os.path.expanduser("~/.bunny-box")
os.makedirs(d,mode=0o700,exist_ok=True)
p=os.path.join(d,sha+".py")
t=p+".%d"%os.getpid()
with open(t,"wb") as f: f.write(buf)
os.replace(t,p)
os.execv("/usr/bin/python3",["/usr/bin/python3","-I",p]+sys.argv[3:])
`;

export type Launcher = { source: Buffer; sha256: string };
export function loadLauncher(source: Buffer = readFileSync(launcherPath)): Launcher {
  return { source, sha256: createHash("sha256").update(source).digest("hex") };
}

/** The exact wsl.exe argv for one launcher invocation. One line, no shell: wsl.exe --exec passes it as is. */
export function wslArgs(launcher: Launcher, launcherArgs: string[]): string[] {
  const code = `import base64;exec(base64.b64decode('${Buffer.from(BOOTSTRAP).toString("base64")}'))`;
  return ["-d", BOX_DISTRO, "--exec", "/usr/bin/python3", "-I", "-c", code, launcher.sha256, String(launcher.source.length), ...launcherArgs];
}
export const bootstrapSource = (): string => BOOTSTRAP;

export type BoxChild = {
  stdin: { write(chunk: Buffer | string): boolean; end(chunk?: Buffer | string): void; on(event: "error", cb: (e: Error) => void): unknown };
  stdout: { on(event: "data", cb: (chunk: Buffer) => void): unknown };
  stderr: { on(event: "data", cb: (chunk: Buffer) => void): unknown };
  on(event: "close", cb: (code: number | null) => void): unknown;
  on(event: "error", cb: (error: Error) => void): unknown;
  kill(): boolean;
};
export type BoxSpawner = (args: string[]) => BoxChild;
export const wslSpawner: BoxSpawner = args => spawn("wsl.exe", args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true }) as unknown as BoxChild;

export const BoxLimitsSchema = z.object({
  memoryMb: z.number().int().min(64).max(4096).default(1024),
  pids: z.number().int().min(8).max(512).default(128),
  diskMb: z.number().int().min(16).max(2048).default(512),
}).strict();
export type BoxLimits = z.infer<typeof BoxLimitsSchema>;

const ProbeSchema = z.object({ op: z.literal("probe"), ok: z.boolean(), checks: z.record(z.string(), z.boolean()), kernel: z.string(), backend: z.string() });
/** The distro's own walls must be proven on, not assumed: a distro that still mounts C: or runs Windows programs is refused. */
export const REQUIRED_CHECKS = ["userns", "cgroupLimits", "seccomp", "noAutomount", "noInterop", "noWindowsPath"] as const;
export type BoxAvailability = { available: true; backend: string; kernel: string } | { available: false; reason: string; checks?: Record<string, boolean> };

/** The longest protocol line the Host reads from a box. box-launcher.py keeps every snapshot under MAX_SNAPSHOT_LINE, below this. */
export const MAX_LINE_CHARS = 16_000_000;

function lines(onLine: (line: string) => void) {
  let buffer = "";
  return (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    if (buffer.length > MAX_LINE_CHARS) { buffer = ""; onLine("\u0000overflow"); return; }
    let index: number;
    while ((index = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, index); buffer = buffer.slice(index + 1); if (line.trim()) onLine(line); }
  };
}

/**
 * Remembers a passing probe for the Host's lifetime, but never a failing one: a failure is forgotten as soon as it
 * settles, so the next box start probes again. Installing the distro after the Host started, or one probe that timed
 * out, therefore no longer leaves every box Blocked until the Host restarts. Callers that ask while a probe is still
 * running share it, so a burst of box starts runs one probe, not one each.
 */
export function availabilityMemo(probe: () => Promise<BoxAvailability>): { get(): Promise<BoxAvailability>; reset(): void } {
  let current: Promise<BoxAvailability> | null = null;
  return {
    get() {
      if (current) return current;
      const run = probe().catch((e: unknown): BoxAvailability => ({ available: false, reason: `The sandbox distro probe failed: ${e instanceof Error ? e.message : String(e)}` }));
      current = run;
      void run.then(r => { if (!r.available && current === run) current = null; });
      return run;
    },
    reset() { current = null; },
  };
}

const wslAvailability = availabilityMemo(() => probeBox(wslSpawner, undefined, process.platform));
/** Runs the launcher's --probe in the dedicated distro. Fails closed on any error, timeout or missing check. */
export function boxAvailability(spawner: BoxSpawner = wslSpawner, launcher?: Launcher, platform = process.platform): Promise<BoxAvailability> {
  return spawner === wslSpawner ? wslAvailability.get() : probeBox(spawner, launcher, platform);
}
export function resetBoxAvailability(): void { wslAvailability.reset(); }

function probeBox(spawner: BoxSpawner, launcher: Launcher | undefined, platform: string): Promise<BoxAvailability> {
  return new Promise<BoxAvailability>(resolve => {
    if (platform === "darwin") {
      const child = spawn("docker", ["info", "--format", "{{.ServerVersion}}"], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      const t = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolve({ available: false, reason: "macOS Docker/OrbStack container daemon check timed out. Start Docker Desktop to prepare macOS Agent Boxes." }); }, 3000);
      child.stdout?.on("data", (d: Buffer) => { out += d.toString("utf8"); });
      child.on("error", () => { clearTimeout(t); resolve({ available: false, reason: "macOS Agent Boxes require Docker Desktop / OrbStack (or Linux/WSL2 sandbox). Docker CLI was not found." }); });
      child.on("close", (code) => {
        clearTimeout(t);
        const ver = out.trim();
        if (code === 0 && ver) {
          resolve({ available: false, reason: `Docker Engine ${ver} detected on macOS; Linux WSL2 systemd-nspawn qualification image is not active (fail-closed).` });
        } else {
          resolve({ available: false, reason: "Docker Desktop is installed on macOS but not currently running. Start Docker.app for container workflows; WSL2 qualification boxes remain Windows-only." });
        }
      });
      return;
    }
    if (platform !== "win32") return resolve({ available: false, reason: "Agent boxes need a Windows host with WSL2 and the BunnyA-Sandbox distro." });
    let child: BoxChild;
    const last: string[] = [];
    const done = (value: BoxAvailability) => { clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => { try { child?.kill(); } catch { /* gone */ } done({ available: false, reason: "The sandbox distro probe timed out." }); }, 60_000);
    try {
      const l = launcher ?? loadLauncher();
      child = spawner(wslArgs(l, ["--probe"]));
      child.stdout.on("data", lines(line => { last.push(line); if (last.length > 4) last.shift(); }));
      child.stderr.on("data", () => undefined);
      child.stdin.on("error", () => undefined);
      child.on("error", e => done({ available: false, reason: `The sandbox distro could not start: ${e.message}. Run "npm run sandbox:distro -- install" on this PC.` }));
      child.on("close", code => {
        try {
          const probe = ProbeSchema.parse(JSON.parse(last.at(-1) ?? ""));
          const missing = REQUIRED_CHECKS.filter(k => probe.checks[k] !== true);
          if (code === 0 && probe.ok && probe.backend === BOX_BACKEND && missing.length === 0) return done({ available: true, backend: BOX_BACKEND, kernel: probe.kernel });
          done({ available: false, reason: missing.includes("noAutomount") || missing.includes("noInterop") ? "The sandbox distro still mounts Windows drives or runs Windows programs. Re-run the sandbox distro setup." : "Sandbox prerequisites are missing in the BunnyA-Sandbox distro.", checks: probe.checks });
        } catch {
          done({ available: false, reason: `The BunnyA-Sandbox distro is not installed or did not answer (exit ${code}). Run "npm run sandbox:distro -- install" on this PC.` });
        }
      });
      child.stdin.end(l.source);
    } catch (e) {
      done({ available: false, reason: `The sandbox distro probe failed: ${e instanceof Error ? e.message : String(e)}` });
    }
  });
}

const SnapshotFile = z.object({
  path: z.string(), kind: z.enum(["file", "link", "other"]), size: z.number().int().optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(), content: z.string().optional(), omitted: z.boolean().optional(),
});
export const BoxMessageSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("ready"), backend: z.literal(BOX_BACKEND), limits: z.record(z.string(), z.number()) }),
  z.object({ op: z.literal("output"), id: z.number().int(), stream: z.enum(["stdout", "stderr"]), data: z.string() }),
  z.object({ op: z.literal("exit"), id: z.number().int(), exitCode: z.number().int().nullable(), signal: z.number().int().nullable(), timedOut: z.boolean(), cancelled: z.boolean(), outputTruncated: z.boolean(), durationMs: z.number().int() }),
  z.object({ op: z.literal("put"), id: z.number().int(), ok: z.literal(true), written: z.number().int(), bytes: z.number().int() }),
  z.object({ op: z.literal("snapshot"), id: z.number().int(), files: z.array(SnapshotFile), truncated: z.boolean() }),
  z.object({ op: z.literal("error"), id: z.number().int().nullable(), error: z.string() }),
  z.object({ op: z.literal("fatal"), error: z.string() }),
  z.object({ op: z.literal("closed"), unit: z.string(), code: z.number().int().nullable(), workspaceRemoved: z.boolean() }),
]);
export type BoxMessage = z.infer<typeof BoxMessageSchema>;
export type BoxSnapshot = Extract<BoxMessage, { op: "snapshot" }>;
export type BoxExit = Extract<BoxMessage, { op: "exit" }>;
export type BoxExecOptions = { cwd?: string; timeoutMs?: number; outputBytes?: number };

export class BoxBlocked extends Error { readonly code = "BOX_BLOCKED"; }
type Pending = { resolve: (m: BoxMessage) => void; reject: (e: Error) => void; output?: { stdout: string; stderr: string } };

/** One agent box. Every byte to and from the box goes through this object's pipe; the box has no other channel. */
export class BoxSession {
  private child: BoxChild | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private readyWait: { resolve: () => void; reject: (e: Error) => void } | null = null;
  state: "starting" | "ready" | "closed" = "starting";
  closeReason = "";
  onClosed: (reason: string) => void = () => undefined;

  readonly limits: BoxLimits;
  private readonly onMessage: (m: BoxMessage) => void;
  private readonly spawner: BoxSpawner;
  private readonly launcher: Launcher;
  constructor(limits: BoxLimits, onMessage: (m: BoxMessage) => void = () => undefined, spawner: BoxSpawner = wslSpawner, launcher: Launcher = loadLauncher()) {
    this.limits = limits; this.onMessage = onMessage; this.spawner = spawner; this.launcher = launcher;
  }

  /** Proves the distro first, then starts the box. Resolves once the box reports ready. */
  async start(availability: () => Promise<BoxAvailability> = () => boxAvailability(this.spawner, this.launcher)): Promise<void> {
    const proven = await availability();
    if (!proven.available) { this.state = "closed"; this.closeReason = proven.reason; throw new BoxBlocked(proven.reason); }
    const limits = BoxLimitsSchema.parse(this.limits);
    await new Promise<void>((resolve, reject) => {
      this.readyWait = { resolve, reject };
      const child = this.spawner(wslArgs(this.launcher, ["--box", JSON.stringify(limits)]));
      this.child = child;
      child.stdout.on("data", lines(line => this.receive(line)));
      child.stderr.on("data", () => undefined);
      child.stdin.on("error", () => undefined);
      child.on("error", e => this.close(`The box could not start: ${e.message}`));
      child.on("close", code => this.close(this.closeReason || `The box ended (exit ${code}).`));
      child.stdin.write(this.launcher.source);
    });
  }

  private receive(line: string): void {
    let message: BoxMessage;
    try { message = BoxMessageSchema.parse(JSON.parse(line)); } catch {
      // A box that speaks anything but the protocol is not trusted to keep running.
      this.closeReason = "The box sent a message Bunny does not understand, so it was stopped.";
      this.kill();
      return;
    }
    if (message.op === "ready") { this.state = "ready"; this.readyWait?.resolve(); this.readyWait = null; }
    if (message.op === "fatal") this.closeReason = message.error;
    if (message.op === "closed") this.closeReason ||= "The box was stopped.";
    if (message.op === "output") {
      const p = this.pending.get(message.id);
      if (p?.output && p.output.stdout.length + p.output.stderr.length < 4_194_304) p.output[message.stream] += message.data;
    }
    if ((message.op === "exit" || message.op === "put" || message.op === "snapshot") && this.pending.has(message.id)) {
      const p = this.pending.get(message.id)!;
      this.pending.delete(message.id);
      p.resolve(message);
    }
    if (message.op === "error" && message.id !== null && this.pending.has(message.id)) {
      const p = this.pending.get(message.id)!;
      this.pending.delete(message.id);
      p.reject(new Error(message.error));
    }
    this.onMessage(message);
  }

  private send(request: Record<string, unknown>, output = false): { id: number; done: Promise<BoxMessage> } {
    if (this.state !== "ready" || !this.child) throw new BoxBlocked(this.closeReason || "The box is not running.");
    const id = this.nextId++;
    const done = new Promise<BoxMessage>((resolve, reject) => this.pending.set(id, { resolve, reject, output: output ? { stdout: "", stderr: "" } : undefined }));
    this.child.stdin.write(JSON.stringify({ ...request, id }) + "\n");
    return { id, done };
  }

  async put(files: Map<string, Buffer>): Promise<{ written: number; bytes: number }> {
    const body: Record<string, string> = {};
    for (const [path, content] of files) body[path] = content.toString("base64");
    const m = await this.send({ op: "put", files: body }).done;
    return m.op === "put" ? { written: m.written, bytes: m.bytes } : { written: 0, bytes: 0 };
  }

  /** Starts a command; its output arrives through onMessage as it happens. Returns the run id and its final result. */
  exec(argv: string[], options: BoxExecOptions = {}): { id: number; result: Promise<BoxExit & { stdout: string; stderr: string }> } {
    const { id, done } = this.send({ op: "exec", argv, ...options }, true);
    const pending = this.pending.get(id)!;
    return { id, result: done.then(m => ({ ...(m as BoxExit), stdout: pending.output!.stdout, stderr: pending.output!.stderr })) };
  }

  cancel(id: number): void { if (this.state === "ready") this.child?.stdin.write(JSON.stringify({ op: "cancel", id }) + "\n"); }

  async snapshot(): Promise<BoxSnapshot> { return (await this.send({ op: "snapshot" }).done) as BoxSnapshot; }

  stop(): void {
    if (this.state === "closed" || !this.child) return;
    this.closeReason ||= "The box was stopped.";
    try { this.child.stdin.end(JSON.stringify({ op: "stop", id: 0 }) + "\n"); } catch { /* already closed */ }
    const child = this.child;
    setTimeout(() => { if (this.state !== "closed") try { child.kill(); } catch { /* gone */ } }, 10_000).unref?.();
  }

  private kill(): void { try { this.child?.kill(); } catch { /* gone */ } }

  private close(reason: string): void {
    if (this.state === "closed") return;
    this.state = "closed";
    this.closeReason = reason;
    const error = new BoxBlocked(reason);
    this.readyWait?.reject(error);
    this.readyWait = null;
    for (const p of this.pending.values()) p.reject(error);
    this.pending.clear();
    this.onClosed(reason);
  }
}
