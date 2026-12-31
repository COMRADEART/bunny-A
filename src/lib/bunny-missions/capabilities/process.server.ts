import { spawn } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, extname, join, resolve } from "node:path";
import { killOwnedTree, OWN_GROUP, trackOwnedChild } from "../../bunny-host/owned-processes.server.ts";
import { runWindowsOwnedProcess, type ProcessOwner, type OwnedProcessRecord } from "../../bunny-host/owned-process-group.server.ts";
import { sandboxed } from "../../bunny-host/mac-sandbox.server.ts";
import { networkPath } from "../paths.server.ts";

/** How a command is actually launched: always a real executable plus argv, never a shell string. */
export type Resolved = { file: string; prefix: string[]; display: string; owned?: boolean };

function onPath(name: string): string | null {
  const exts = process.platform === "win32" ? [".exe", ".com"] : [""];
  const hasExt = extname(name) !== "";
  for (const folder of (process.env.PATH ?? process.env.Path ?? "").split(delimiter).filter(Boolean)) {
    for (const ext of hasExt ? [""] : exts) {
      const candidate = join(folder, name + ext);
      try { if (existsSync(candidate) && statSync(candidate).isFile()) return candidate; } catch { /* unreadable PATH entry */ }
    }
  }
  return null;
}

/** This Node's own bundled npm/npx CLI: beside node.exe on Windows, under <prefix>/lib on macOS and Linux. Never searched on PATH. */
export function bundledNpmCli(name: "npm" | "npx", execPath = process.execPath, platform = process.platform): string | null {
  const folder = dirname(execPath);
  const modules = platform === "win32" ? join(folder, "node_modules") : join(dirname(folder), "lib", "node_modules");
  const cli = join(modules, "npm", "bin", `${name}-cli.js`);
  return existsSync(cli) ? realpathSync(cli) : null;
}

/**
 * Resolves a command name to an executable. npm/npx run through this Node's bundled npm CLI so no
 * `.cmd` shim (and therefore no cmd.exe shell) is involved. Scripts (.cmd/.bat/.ps1) are refused.
 */
export function resolveCommand(command: string, cwd = process.cwd()): Resolved | null {
  const name = command.trim();
  if (!name || /[\s|&;<>^`$]/.test(name) && !/^[A-Za-z]:[\\/]/.test(name)) return null;
  if (/\.(cmd|bat|ps1|vbs|js|mjs)$/i.test(name)) return null;
  const lower = name.toLowerCase().replace(/\.exe$/, "");
  if (lower === "node") return { file: realpathSync(process.execPath), prefix: [], display: "node" };
  if (lower === "npm" || lower === "npx") {
    const cli = bundledNpmCli(lower);
    return cli ? { file: realpathSync(process.execPath), prefix: [cli], display: lower } : null;
  }
  if (/[\\/]/.test(name)) {
    const path = resolve(cwd, name);
    if (networkPath(path)) return null;
    return existsSync(path) && statSync(path).isFile() && (process.platform !== "win32" || /\.(exe|com)$/i.test(name)) ? { file: realpathSync(path), prefix: [], display: name, owned: /[\\/]git(?:\.exe)?$/i.test(path) } : null;
  }
  const found = onPath(name);
  return found ? { file: realpathSync(lower === "git" ? realGit(found) : found), prefix: [], display: lower, owned: lower === "git" } : null;
}

/**
 * Historical M-A-1 resolution optimization, retained for compatibility.
 * T4 containment works independently for cmd/bin/worker/wrapper roots; it does
 * not depend on this launcher shortcut or on executable names.
 * Git for Windows puts a launcher (<Git>\cmd\git.exe) on PATH that re-spawns the real git outside the
 * Host's process job: Stop's tree kill still reaches it, but after a Host crash it keeps running and
 * can finish an operation Bunny recorded as interrupted. Launch the real binary next to it instead.
 */
export function realGit(found: string, platform = process.platform): string {
  if (platform !== "win32" || !/^cmd$/i.test(dirname(found).split(/[\\/]/).at(-1) ?? "")) return found;
  const root = dirname(dirname(found));
  // ucrt64: the x64 layout since Git for Windows 2.5x (hosted runners ship it); mingw64 is the older x64 layout.
  return ["ucrt64", "mingw64", "clangarm64", "mingw32"].map((folder) => join(root, folder, "bin", "git.exe")).find((candidate) => existsSync(candidate)) ?? found;
}

export type RunResult = { exitCode: number | null; stdout: string; stderr: string; durationMs: number; timedOut: boolean; aborted: boolean; ownership?: OwnedProcessRecord };
export type RunOptions = { cwd: string; signal: AbortSignal; timeoutMs: number; maxOutput?: number; env?: NodeJS.ProcessEnv; owned?: boolean; owner?: ProcessOwner; /** The project whose code runs: on a Mac behind the fence of `mac-sandbox.server.ts`, which lets it write only there. */ fence?: string };

async function runFenced(resolved: Resolved, args: string[], options: RunOptions): Promise<RunResult> {
  const fence = await sandboxed({ file: resolved.file, args: [...resolved.prefix, ...args], env: options.env ?? process.env }, { project: options.fence!, write: true });
  try {
    const result = await runProcess({ file: fence.file, prefix: [], display: resolved.display, owned: resolved.owned }, fence.args, { ...options, env: fence.env, fence: undefined });
    const refused = fence.refused();
    return refused ? { ...result, stderr: `${result.stderr}${result.stderr ? "\n" : ""}${refused}` } : result;
  } finally { fence.close(); }
}

/** Runs one owned process (argv, no shell) with bounded output; abort ends exactly that process tree. */
export function runProcess(resolved: Resolved, args: string[], options: RunOptions): Promise<RunResult> {
  if (options.fence && process.platform === "darwin") return runFenced(resolved, args, options);
  if(options.owned || resolved.owned) options={...options,env:{...(options.env??process.env),GIT_TERMINAL_PROMPT:"0",GCM_INTERACTIVE:"never",GIT_EDITOR:"false",GIT_SEQUENCE_EDITOR:"false",GIT_PAGER:"cat"}};
  // M-A-3 T9R-F04 (review round 1, LOW-2): on Windows and macOS every Mission process runs in a Bunny-owned process group; there is no unowned branch.
  if (process.platform === "win32" || process.platform === "darwin") return runWindowsOwnedProcess(resolved.file, [...resolved.prefix, ...args], options);
  const max = options.maxOutput ?? 200_000; const started = Date.now();
  return new Promise((resolveRun, reject) => {
    if (options.signal.aborted) { reject(new Error("Aborted before start.")); return; }
    const child = trackOwnedChild(spawn(resolved.file, [...resolved.prefix, ...args], { ...OWN_GROUP, cwd: options.cwd, shell: false, windowsHide: true, env: options.env ?? process.env, stdio: ["ignore", "pipe", "pipe"] }));
    let stdout = ""; let stderr = ""; let timedOut = false; let aborted = false;
    const append = (current: string, chunk: Buffer) => current.length >= max ? current : (current + chunk.toString("utf8")).slice(0, max);
    child.stdout.on("data", (chunk: Buffer) => { stdout = append(stdout, chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk); });
    const kill = () => killOwnedTree(child);
    const timer = setTimeout(() => { timedOut = true; kill(); }, options.timeoutMs);
    const onAbort = () => { aborted = true; kill(); };
    options.signal.addEventListener("abort", onAbort, { once: true });
    child.on("error", (error) => { clearTimeout(timer); options.signal.removeEventListener("abort", onAbort); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer); options.signal.removeEventListener("abort", onAbort);
      resolveRun({ exitCode: code, stdout, stderr, durationMs: Date.now() - started, timedOut, aborted });
    });
  });
}

export async function runCommand(command: string, args: string[], options: RunOptions): Promise<RunResult> {
  const resolved = resolveCommand(command, options.cwd);
  if (!resolved) throw new Error(`Command "${command}" is not an executable Bunny-A can launch without a shell.`);
  return runProcess(resolved, args, options);
}

export function tail(text: string, max = 1500) { return text.length > max ? `…${text.slice(-max)}` : text; }
