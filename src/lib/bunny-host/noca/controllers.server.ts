import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { Agent as HttpAgent, request as httpRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { connect as connectTcp, isIP, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";
import { runCommand } from "../../bunny-missions/capabilities/process.server.ts";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DEFAULT_SHIELDED_APPS, isShieldedTarget } from "../live-skydive.server.ts";
import { blockedHost, resolvePublic, safeUrl } from "../../bunny-missions/capabilities/browser-network.server.ts";
import { sha256Hex } from "./observations.server.ts";
import type { NocaObservation, NocaObservedNode, NocaProfile } from "./types.ts";

export type NocaControllerExecuteResult = {
  ok: boolean;
  uncertain?: boolean;
  summary: string;
  payload: string;
};

export interface NocaControllerAdapter {
  observe(ctx: {
    projectPath: string | null;
    url?: string;
    signal: AbortSignal;
  }): Promise<Omit<NocaObservation, "stateId" | "capturedAt" | "expiresAt">>;
  fingerprint(ctx: { projectPath: string | null; signal: AbortSignal }): Promise<string>;
  execute(
    action: string,
    args: Record<string, unknown>,
    ctx: { projectPath: string | null; observation: NocaObservation; signal: AbortSignal },
  ): Promise<NocaControllerExecuteResult>;
}

/** Strict per-profile action allowlist (NOCA profile separation). */
export const PROFILE_ACTIONS: Readonly<Record<NocaProfile, ReadonlySet<string>>> = {
  computer_use: new Set([
    "computer.observe",
    "computer.list_windows",
    "computer.focus_window",
    "computer.open_app",
  ]),
  browser_use: new Set([
    "browser.observe",
    "browser.navigate",
    "browser.extract",
  ]),
  terminal_use: new Set([
    "terminal.observe",
    "terminal.list_dir",
    "terminal.read_file",
    "terminal.write_file",
    "terminal.run",
  ]),
};

/** Actions that strictly read state and never mutate the host, desktop, or project files. */
export const NOCA_READ_ONLY_ACTIONS: ReadonlySet<string> = new Set([
  "computer.observe",
  "computer.list_windows",
  "browser.observe",
  "browser.navigate",
  "browser.extract",
  "terminal.observe",
  "terminal.read_file",
  "terminal.list_dir",
]);

/** Environment variables stripped from every child process spawned by NOCA (Separation of Authority). */
export const STRIPPED_SECRET_ENV_KEYS: readonly string[] = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "BUNNY_HOST_TOKEN",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_ACCESS_KEY_ID",
  "GOOGLE_API_KEY",
  "GEMINI_API_KEY",
  "HF_TOKEN",
];

const MAC_SAFE_APPS: Readonly<Record<string, string>> = {
  calculator: "Calculator",
  notepad: "TextEdit",
  textedit: "TextEdit",
  explorer: "Finder",
  finder: "Finder",
  preview: "Preview",
  safari: "Safari",
  terminal: "Terminal",
  notes: "Notes",
};

const WIN_SAFE_APPS: Readonly<Record<string, string>> = {
  calculator: "calc.exe",
  notepad: "notepad.exe",
  explorer: "explorer.exe",
  paint: "mspaint.exe",
  terminal: "wt.exe",
};

const BLOCKED_BASENAMES = new Set([
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  "credentials.json",
  "id_rsa",
  "id_ed25519",
]);

const BLOCKED_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".sqlite",
  ".db",
]);

const BLOCKED_BINARIES = new Set([
  "sh", "bash", "zsh", "dash", "fish", "ksh", "csh", "tcsh",
  "cmd", "cmd.exe", "powershell", "pwsh",
  "env", "xargs", "nohup", "eval", "exec",
  "sudo", "su", "doas", "chmod", "chown",
  "mkfs", "dd", "shutdown", "reboot", "halt",
  "diskutil", "fdisk", "launchctl", "killall", "osascript",
]);
const IGNORED_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", "target", "__pycache__", ".venv", ".idea"]);

const MAX_READ_BYTES = 16 * 1024;
const MAX_WRITE_BYTES = 512 * 1024;
const MAX_REDIRECT_HOPS = 5;
const MAX_CMD_OUTPUT_BYTES = 32 * 1024;
const CMD_TIMEOUT_MS = 25_000;

export function buildSanitizedEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...base };
  for (const key of STRIPPED_SECRET_ENV_KEYS) {
    delete clean[key];
  }
  // Anything else named like a credential goes too; PATH, HOME, LANG and ordinary settings stay.
  for (const key of Object.keys(clean)) {
    if (/(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?|DATABASE_URL|_DSN)$/i.test(key)) {
      delete clean[key];
    }
  }
  return clean;
}

function runExec(
  file: string,
  args: string[],
  options: { cwd?: string; signal: AbortSignal; timeoutMs?: number; env?: NodeJS.ProcessEnv },
): Promise<{ ok: boolean; code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolveExec) => {
    execFile(
      file,
      args,
      {
        cwd: options.cwd,
        env: options.env ?? buildSanitizedEnv(),
        timeout: options.timeoutMs ?? CMD_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
        signal: options.signal,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        const out = String(stdout ?? "").slice(0, MAX_CMD_OUTPUT_BYTES);
        const errOut = String(stderr ?? "").slice(0, MAX_CMD_OUTPUT_BYTES);
        if (!err) {
          resolveExec({ ok: true, code: 0, stdout: out, stderr: errOut, timedOut: false });
          return;
        }
        const e = err as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; signal?: NodeJS.Signals | string | null };
        const numericCode = typeof e.code === "number" ? e.code : null;
        const timedOut = Boolean(e.killed && (e.signal === "SIGTERM" || e.code === "ETIMEDOUT"));
        resolveExec({
          ok: false,
          code: numericCode,
          stdout: out,
          stderr: errOut || err.message,
          timedOut,
        });
      },
    );
  });
}

/** One approved command as Missions run them: contained, so its descendants end with it on a timeout or Stop. */
async function runTerminal(argv: string[], cwd: string, signal: AbortSignal): ReturnType<typeof runExec> {
  try {
    const run = await runCommand(argv[0]!, argv.slice(1), { cwd, signal, timeoutMs: CMD_TIMEOUT_MS, maxOutput: MAX_CMD_OUTPUT_BYTES, env: buildSanitizedEnv(), fence: cwd });
    return { ok: run.exitCode === 0 && !run.aborted, code: run.exitCode, stdout: run.stdout, stderr: run.stderr || (run.aborted ? "Stopped." : ""), timedOut: run.timedOut };
  } catch (error) {
    return { ok: false, code: null, stdout: "", stderr: error instanceof Error ? error.message : String(error), timedOut: false };
  }
}

function assertConfinedPath(
  rootDir: string,
  relPath: string,
  opts: { allowCreate?: boolean; allowRoot?: boolean } = {},
): string {
  if (typeof relPath !== "string" || relPath.includes("\0")) {
    throw new Error("Null byte or invalid path refused.");
  }
  const rootReal = realpathSync(resolve(rootDir));
  const raw = relPath.replace(/\\/g, "/").trim();
  if (!raw || raw.split("/").includes("..")) {
    throw new Error(`Path traversal or invalid path refused: "${relPath}"`);
  }

  let candidate: string;
  if (isAbsolute(raw)) {
    const abs = resolve(raw);
    if (existsSync(abs)) {
      candidate = realpathSync(abs);
    } else {
      let anc = dirname(abs);
      const tail: string[] = [basename(abs)];
      while (!existsSync(anc) && anc !== dirname(anc)) {
        tail.unshift(basename(anc));
        anc = dirname(anc);
      }
      candidate = resolve(realpathSync(anc), ...tail);
    }
  } else {
    // Also resolve nearest existing ancestor for relative paths to catch parent-directory symlinks!
    const joined = resolve(rootReal, raw);
    if (existsSync(joined)) {
      candidate = realpathSync(joined);
    } else {
      let anc = dirname(joined);
      const tail: string[] = [basename(joined)];
      while (!existsSync(anc) && anc !== dirname(anc)) {
        tail.unshift(basename(anc));
        anc = dirname(anc);
      }
      candidate = resolve(realpathSync(anc), ...tail);
    }
  }

  const relCheck = relative(rootReal, candidate);
  if (relCheck === "") {
    if (opts.allowRoot) return rootReal;
    throw new Error(`Path must point to a file or subfolder inside root: "${relPath}"`);
  }
  if (relCheck.startsWith("..") || isAbsolute(relCheck)) {
    throw new Error(`Path traversal or symlink escape outside root refused: "${relPath}"`);
  }

  const relPosix = relCheck.replace(/\\/g, "/");
  // Any case (macOS and Windows open .GIT as .git) and any depth (submodules and nested repositories).
  if ([raw, relPosix].some((path) => path.split("/").some((segment) => segment.toLowerCase() === ".git"))) {
    throw new Error("Refused access to .git metadata/hooks directory.");
  }

  // Check BOTH requested path leaf and real resolved target leaf against secret file rules.
  for (const checkPath of [raw, relPosix, candidate]) {
    const b = basename(checkPath).toLowerCase();
    const ext = extname(checkPath).toLowerCase();
    if (BLOCKED_BASENAMES.has(b) || b.startsWith(".env.") || BLOCKED_EXTENSIONS.has(ext)) {
      throw new Error(`Refused access to sensitive file "${b}".`);
    }
  }

  if (existsSync(candidate)) {
    const realTarget = realpathSync(candidate);
    if (realTarget !== rootReal && !realTarget.startsWith(rootReal + sep)) {
      throw new Error(`Symlink escapes confined root: "${relPath}"`);
    }
    const lst = lstatSync(candidate);
    if (lst.isSymbolicLink()) {
      const targetBase = basename(realTarget).toLowerCase();
      const targetExt = extname(realTarget).toLowerCase();
      if (BLOCKED_BASENAMES.has(targetBase) || targetBase.startsWith(".env.") || BLOCKED_EXTENSIONS.has(targetExt)) {
        throw new Error(`Symlink targets sensitive file "${targetBase}".`);
      }
    }
  } else if (!opts.allowCreate) {
    throw new Error(`File not found: "${relPosix}"`);
  } else {
    let anc = dirname(candidate);
    while (!existsSync(anc) && anc !== rootReal && anc !== dirname(anc)) {
      anc = dirname(anc);
    }
    const ancReal = realpathSync(anc);
    if (ancReal !== rootReal && !ancReal.startsWith(rootReal + sep)) {
      throw new Error(`Parent path escapes confined root: "${relPath}"`);
    }
  }
  return candidate;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseHtmlSummary(html: string): { title: string; nodes: NocaObservedNode[]; textPreview: string } {
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(cleaned);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]) : "";
  const nodes: NocaObservedNode[] = [];
  let idx = 1;

  // Headings (h1..h3)
  const headingRe = /<(h[1-3])[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = headingRe.exec(cleaned)) !== null && nodes.length < 12) {
    const name = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, " "));
    if (name) {
      nodes.push({ nodeId: `dom_${idx++}`, role: m[1].toLowerCase(), name: name.slice(0, 120), interactive: false });
    }
  }

  // Links (a href)
  const linkRe = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  while ((m = linkRe.exec(cleaned)) !== null && nodes.length < 25) {
    const href = m[1].trim();
    const label = decodeHtmlEntities(m[2].replace(/<[^>]+>/g, " "));
    if (label && /^https?:\/\//i.test(href)) {
      nodes.push({ nodeId: `dom_${idx++}`, role: "link", name: label.slice(0, 100), value: href.slice(0, 200), interactive: true });
    }
  }

  const textPreview = decodeHtmlEntities(cleaned.replace(/<[^>]+>/g, " ")).slice(0, 2000);
  return { title, nodes, textPreview };
}

function isDangerousCommandArgv(argv: string[]): string | null {
  if (argv.length === 0) return "Empty command argv.";
  const bin = basename(argv[0]).toLowerCase();
  if (BLOCKED_BINARIES.has(bin)) {
    return `Refused privileged/shell/destructive command "${bin}".`;
  }
  if (bin === "rm") {
    for (const rawArg of argv.slice(1)) {
      const arg = String(rawArg ?? "");
      if (arg === "--recursive" || /^-[a-z]*[rR]/.test(arg)) {
        return "Refused recursive rm flag.";
      }
      if (arg === "/" || arg === "~" || arg.startsWith("~/") || arg.split("/").includes("..") || isAbsolute(arg)) {
        return `Refused unsafe rm target "${arg}".`;
      }
    }
  }
  return null;
}

/** Windows a plan may see: a protected app stays hidden when it is open behind the front window, not only in front. */
export function visibleWindows<T extends { name: string; title: string }>(windows: readonly T[]): T[] {
  return windows.filter((window) => !isShieldedTarget(window.name, window.title, DEFAULT_SHIELDED_APPS));
}

const MAX_PAGE_BYTES = 512 * 1024;
/**
 * GET from the address that was checked. fetch() would look the name up again, and a hostile DNS server can answer the
 * second lookup with a private address. TLS still verifies the certificate for the name. Reading stops at MAX_PAGE_BYTES.
 */
function fetchPinned(url: URL, address: string, headers: Record<string, string>, signal: AbortSignal, dial?: (address: string, port: number) => Socket): Promise<Response> {
  const secure = url.protocol === "https:";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || (secure ? 443 : 80));
  return new Promise((done, fail) => {
    const socket = dial ? dial(address, port) : connectTcp({ host: address, port });
    // An Agent of its own: a createConnection passed as a request option is ignored, and the name would be looked up again.
    const agent = secure ? new HttpsAgent({ keepAlive: false }) : new HttpAgent({ keepAlive: false });
    agent.createConnection = () => (secure ? connectTls({ socket, host, ...(isIP(host) ? {} : { servername: host }) }) : socket);
    const request = (secure ? httpsRequest : httpRequest)(url, {
      agent,
      signal,
      headers: { ...headers, "accept-encoding": "identity" },
    }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => {
        const status = response.statusCode ?? 502;
        const location = response.headers.location;
        const body = status === 204 || status === 205 || status === 304 ? null : Buffer.concat(chunks);
        done(new Response(body, { status, headers: location ? { location } : {} }));
        request.destroy();
      };
      response.on("data", (chunk: Buffer) => { chunks.push(chunk); size += chunk.length; if (size >= MAX_PAGE_BYTES) finish(); });
      response.on("end", finish);
      response.on("error", fail);
    });
    request.on("error", (error) => { socket.destroy(); fail(error); });
    request.end();
  });
}

export type LocalNocaControllersOptions = {
  skyDriveRoot: string;
  /** Test seam: override public DNS resolution (production uses `resolvePublic`). */
  resolveUrl?: (url: URL) => Promise<string>;
  /** Test seam: override fetch (production dials the checked address, see `fetchPinned`). */
  fetchImpl?: typeof fetch;
  /** Test seam: the TCP connection to the checked address. */
  connect?: (address: string, port: number) => Socket;
};

export function createLocalNocaControllers(options: LocalNocaControllersOptions): Record<NocaProfile, NocaControllerAdapter> {
  const defaultRoot = resolve(options.skyDriveRoot);
  let lastBrowserUrl = "";
  let lastBrowserSnapshot: { url: string; title: string; nodes: NocaObservedNode[]; textPreview: string } = {
    url: "",
    title: "No page loaded",
    nodes: [],
    textPreview: "",
  };

  async function probeMacDesktop(signal: AbortSignal): Promise<{ frontmostApp: string; windowTitle: string; nodes: NocaObservedNode[]; shieldedApp: string | null }> {
    const jxa = `
      const se = Application("System Events");
      const procs = se.applicationProcesses.whose({ backgroundOnly: false })();
      let frontmostApp = "";
      let windowTitle = "";
      const windows = [];
      for (const p of procs) {
        try {
          const name = String(p.name());
          const pid = Number(p.unixId());
          const isFront = Boolean(p.frontmost());
          let title = name;
          try {
            const ws = p.windows();
            if (ws.length > 0) title = String(ws[0].name() || name);
          } catch (e) {}
          if (isFront) { frontmostApp = name; windowTitle = title; }
          windows.push({ pid, name, title, front: isFront });
        } catch (e) {}
      }
      JSON.stringify({ frontmostApp, windowTitle, windows });
    `;
    const res = await runExec("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], { signal, timeoutMs: 8000 });
    if (!res.ok) {
      return { frontmostApp: "macOS Desktop", windowTitle: "", nodes: [], shieldedApp: null };
    }
    try {
      const parsed = JSON.parse(res.stdout.trim()) as {
        frontmostApp?: string;
        windowTitle?: string;
        windows?: Array<{ pid: number; name: string; title: string; front: boolean }>;
      };
      const frontmostApp = parsed.frontmostApp ?? "";
      const windowTitle = parsed.windowTitle ?? "";
      const shieldedApp = isShieldedTarget(frontmostApp, windowTitle, DEFAULT_SHIELDED_APPS);
      if (shieldedApp) {
        return { frontmostApp, windowTitle: "[SHIELDED]", nodes: [], shieldedApp };
      }
      const nodes: NocaObservedNode[] = visibleWindows(parsed.windows ?? []).slice(0, 30).map((w, i) => ({
        nodeId: `win_${w.pid || i + 1}`,
        role: w.front ? "frontmost_window" : "window",
        name: w.name,
        value: w.title,
        interactive: true,
      }));
      return { frontmostApp, windowTitle, nodes, shieldedApp: null };
    } catch {
      return { frontmostApp: "macOS Desktop", windowTitle: "", nodes: [], shieldedApp: null };
    }
  }

  async function probeWindowsDesktop(signal: AbortSignal): Promise<{ frontmostApp: string; windowTitle: string; nodes: NocaObservedNode[]; shieldedApp: string | null }> {
    const script = `
      Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
      $all = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
      $wins = @()
      foreach ($w in $all) {
        $n = $w.Current.Name
        if ($n) { $wins += @{ pid = $w.Current.ProcessId; name = $n; title = $n } }
        if ($wins.Count -ge 30) { break }
      }
      ConvertTo-Json -Compress @{ windows = $wins }
    `;
    const res = await runExec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { signal, timeoutMs: 8000 });
    if (!res.ok) return { frontmostApp: "Windows Desktop", windowTitle: "", nodes: [], shieldedApp: null };
    try {
      const parsed = JSON.parse(res.stdout.trim()) as { windows?: Array<{ pid: number; name: string; title: string }> };
      const list = parsed.windows ?? [];
      const front = list[0]?.name ?? "Windows Desktop";
      const shieldedApp = isShieldedTarget(front, front, DEFAULT_SHIELDED_APPS);
      if (shieldedApp) return { frontmostApp: front, windowTitle: "[SHIELDED]", nodes: [], shieldedApp };
      return {
        frontmostApp: front,
        windowTitle: front,
        shieldedApp: null,
        nodes: visibleWindows(list).map((w, i) => ({ nodeId: `win_${w.pid || i + 1}`, role: "window", name: w.name, value: w.title, interactive: true })),
      };
    } catch {
      return { frontmostApp: "Windows Desktop", windowTitle: "", nodes: [], shieldedApp: null };
    }
  }

  async function probeDesktop(signal: AbortSignal) {
    return process.platform === "darwin"
      ? probeMacDesktop(signal)
      : process.platform === "win32"
        ? probeWindowsDesktop(signal)
        : { frontmostApp: "Linux Desktop", windowTitle: "", nodes: [] as NocaObservedNode[], shieldedApp: null };
  }

  const computerController: NocaControllerAdapter = {
    async observe({ signal }) {
      const d = await probeDesktop(signal);
      const fingerprint = sha256Hex(`${d.frontmostApp}|${d.windowTitle}|${d.nodes.length}|${d.shieldedApp ?? ""}`);
      return {
        profile: "computer_use",
        targetFingerprint: fingerprint,
        summary: d.shieldedApp
          ? `Privacy Shield active for "${d.shieldedApp}" — 0 sensitive nodes captured.`
          : `Frontmost: ${d.frontmostApp || "unknown"} (${d.nodes.length} windows visible)`,
        appOrUrl: d.frontmostApp || "Desktop",
        nodes: d.nodes,
      };
    },
    async fingerprint({ signal }) {
      const d = await probeDesktop(signal);
      return sha256Hex(`${d.frontmostApp}|${d.windowTitle}|${d.nodes.length}|${d.shieldedApp ?? ""}`);
    },
    async execute(action, args, { signal }) {
      if (!PROFILE_ACTIONS.computer_use.has(action)) {
        return { ok: false, summary: `Refused action "${action}" outside computer_use profile allowlist.`, payload: "" };
      }
      if (action === "computer.observe" || action === "computer.list_windows") {
        const d = await probeDesktop(signal);
        return {
          ok: true,
          summary: d.shieldedApp
            ? `Shielded "${d.shieldedApp}"`
            : `Listed ${d.nodes.length} window(s); frontmost: ${d.frontmostApp}`,
          payload: JSON.stringify({ frontmostApp: d.frontmostApp, windowTitle: d.windowTitle, windows: d.nodes }, null, 2),
        };
      }
      if (action === "computer.focus_window") {
        const target = String(args.title ?? args.app ?? "").trim();
        if (target.length < 2) {
          return { ok: false, summary: "Refused focus target shorter than 2 characters.", payload: "" };
        }
        const shielded = isShieldedTarget(target, target, DEFAULT_SHIELDED_APPS);
        if (shielded) {
          return { ok: false, summary: `Privacy Shield refused focusing protected app "${shielded}".`, payload: "" };
        }
        if (process.platform === "darwin") {
          const jxa = `
            const se = Application("System Events");
            const needle = ${JSON.stringify(target.toLowerCase())};
            const shielded = ${JSON.stringify(DEFAULT_SHIELDED_APPS)};
            let hit = null;
            for (const p of se.applicationProcesses.whose({ backgroundOnly: false })()) {
              try {
                const name = String(p.name());
                if (name.toLowerCase().includes(needle) && !shielded.some((entry) => name.toLowerCase().includes(entry))) { p.frontmost = true; hit = name; break; }
              } catch (e) {}
            }
            if (!hit) throw new Error("Window not found: " + needle);
            hit;
          `;
          const r = await runExec("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], { signal });
          return {
            ok: r.ok,
            summary: r.ok ? `Focused window "${r.stdout.trim()}"` : `Focus failed: ${r.stderr}`,
            payload: r.ok ? r.stdout.trim() : r.stderr,
          };
        }
        return { ok: false, summary: "computer.focus_window is currently wired for macOS System Events.", payload: "" };
      }
      if (action === "computer.open_app") {
        const rawApp = String(args.app ?? "").trim().toLowerCase();
        const table = process.platform === "win32" ? WIN_SAFE_APPS : MAC_SAFE_APPS;
        const resolvedApp = table[rawApp];
        if (!resolvedApp) {
          return {
            ok: false,
            summary: `Refused app "${rawApp}" — only allowlisted safe apps (${Object.keys(table).join(", ")}) may be launched.`,
            payload: "",
          };
        }
        const r =
          process.platform === "darwin"
            ? await runExec("/usr/bin/open", ["-a", resolvedApp], { signal })
            : await runExec(resolvedApp, [], { signal });
        return {
          ok: r.ok,
          summary: r.ok ? `Opened ${resolvedApp}` : `Failed opening ${resolvedApp}: ${r.stderr}`,
          payload: r.ok ? resolvedApp : r.stderr,
        };
      }
      return { ok: false, summary: `Unsupported computer_use action: "${action}"`, payload: "" };
    },
  };

  const resolveUrl = options.resolveUrl ?? ((u: URL) => resolvePublic(u, { allowLoopback: false }));

  async function fetchPublicPage(rawUrl: string, signal: AbortSignal) {
    let current = rawUrl.trim();
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const parsed = safeUrl(current, false);
      if (blockedHost(parsed.hostname, false)) {
        throw new Error(`Blocked host: ${parsed.hostname}`);
      }
      // DNS-rebinding protection: verify ALL resolved answers are globally routable public IPs BEFORE dialing.
      const address = await resolveUrl(parsed);

      const bounded = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
      const headers = { "user-agent": "BunnyA-NOCA/2.4" };
      const res = options.fetchImpl
        ? await options.fetchImpl(parsed.toString(), { method: "GET", redirect: "manual", headers, signal: bounded })
        : await fetchPinned(parsed, address, headers, bounded, options.connect);

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) throw new Error(`Redirect HTTP ${res.status} missing Location header.`);
        if (hop === MAX_REDIRECT_HOPS) throw new Error(`Exceeded maximum redirect hops (${MAX_REDIRECT_HOPS}).`);
        const nextUrl = new URL(loc, parsed).toString();
        safeUrl(nextUrl, false);
        current = nextUrl;
        continue;
      }

      const html = (await res.text()).slice(0, 120_000);
      const summary = parseHtmlSummary(html);
      lastBrowserUrl = parsed.toString();
      lastBrowserSnapshot = { url: lastBrowserUrl, ...summary };
      return { status: res.status, ...lastBrowserSnapshot };
    }
    throw new Error("Redirect loop rejected.");
  }

  const browserController: NocaControllerAdapter = {
    async observe({ url, signal }) {
      if (url && url.trim()) {
        try {
          const page = await fetchPublicPage(url.trim(), signal);
          const linksHash = sha256Hex(page.nodes.map((n) => `${n.role}:${n.name}`).join("|"));
          return {
            profile: "browser_use",
            targetFingerprint: sha256Hex(`${page.url}|${page.title}|${linksHash}`),
            summary: `Loaded ${page.url} (${page.status}) — ${page.nodes.length} DOM nodes`,
            appOrUrl: page.url,
            nodes: page.nodes,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            profile: "browser_use",
            targetFingerprint: sha256Hex(`error|${url}|${msg}`),
            summary: `Browser observation refused/failed: ${msg}`,
            appOrUrl: url,
            nodes: [],
          };
        }
      }
      const linksHash = sha256Hex(lastBrowserSnapshot.nodes.map((n) => `${n.role}:${n.name}`).join("|"));
      return {
        profile: "browser_use",
        targetFingerprint: sha256Hex(`${lastBrowserSnapshot.url}|${lastBrowserSnapshot.title}|${linksHash}`),
        summary: lastBrowserUrl
          ? `Current page: ${lastBrowserSnapshot.url} (${lastBrowserSnapshot.nodes.length} nodes)`
          : "Browser idle (no URL navigated yet).",
        appOrUrl: lastBrowserUrl || "about:blank",
        nodes: lastBrowserSnapshot.nodes,
      };
    },
    async fingerprint() {
      const linksHash = sha256Hex(lastBrowserSnapshot.nodes.map((n) => `${n.role}:${n.name}`).join("|"));
      return sha256Hex(`${lastBrowserSnapshot.url}|${lastBrowserSnapshot.title}|${linksHash}`);
    },
    async execute(action, args, { signal }) {
      if (!PROFILE_ACTIONS.browser_use.has(action)) {
        return { ok: false, summary: `Refused action "${action}" outside browser_use profile allowlist.`, payload: "" };
      }
      if (action === "browser.observe") {
        return {
          ok: true,
          summary: `Observed ${lastBrowserSnapshot.url || "about:blank"} (${lastBrowserSnapshot.nodes.length} nodes)`,
          payload: JSON.stringify(lastBrowserSnapshot, null, 2),
        };
      }
      if (action === "browser.navigate") {
        const url = String(args.url ?? "").trim();
        if (!url) return { ok: false, summary: "Missing url argument for browser.navigate.", payload: "" };
        try {
          const page = await fetchPublicPage(url, signal);
          return {
            ok: page.status >= 200 && page.status < 400,
            summary: `Fetched ${page.url} (HTTP ${page.status}) — "${page.title || "untitled"}"`,
            payload: JSON.stringify({ url: page.url, title: page.title, status: page.status, nodes: page.nodes, textPreview: page.textPreview.slice(0, 1200) }, null, 2),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return { ok: false, summary: `Navigation refused/failed: ${msg}`, payload: msg };
        }
      }
      if (action === "browser.extract") {
        const query = String(args.query ?? "").trim().toLowerCase();
        const matches = query
          ? lastBrowserSnapshot.nodes.filter(
              (n) => n.name.toLowerCase().includes(query) || (n.value ?? "").toLowerCase().includes(query),
            )
          : lastBrowserSnapshot.nodes;
        return {
          ok: true,
          summary: `Extracted ${matches.length} matching node(s) from ${lastBrowserSnapshot.url || "about:blank"}`,
          payload: JSON.stringify({ url: lastBrowserSnapshot.url, matches, textPreview: lastBrowserSnapshot.textPreview.slice(0, 1200) }, null, 2),
        };
      }
      return { ok: false, summary: `Unsupported browser_use action: "${action}"`, payload: "" };
    },
  };

  async function probeTerminalRoot(projectPath: string | null, signal: AbortSignal) {
    const cwd = projectPath && existsSync(projectPath) ? realpathSync(projectPath) : defaultRoot;
    mkdirSync(cwd, { recursive: true });
    let entries: string[] = [];
    try {
      entries = readdirSync(cwd, { withFileTypes: true })
        .filter((e) => !IGNORED_DIRS.has(e.name))
        .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1))
        .slice(0, 40)
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    } catch {
      entries = [];
    }
    let gitHead = "nogit";
    if (existsSync(join(cwd, ".git"))) {
      const g = await runExec("git", ["rev-parse", "--short", "HEAD"], { cwd, signal, timeoutMs: 4000 });
      if (g.ok) gitHead = g.stdout.trim();
    }
    const fingerprint = sha256Hex(`${cwd}|${entries.join(",")}|${gitHead}`);
    return { cwd, entries, gitHead, fingerprint };
  }

  const terminalController: NocaControllerAdapter = {
    async observe({ projectPath, signal }) {
      const info = await probeTerminalRoot(projectPath, signal);
      const nodes: NocaObservedNode[] = info.entries.map((name, i) => ({
        nodeId: `fs_${i + 1}`,
        role: name.endsWith("/") ? "directory" : "file",
        name,
        interactive: false,
      }));
      return {
        profile: "terminal_use",
        targetFingerprint: info.fingerprint,
        summary: `${info.cwd} (${info.entries.length} entries, git:${info.gitHead})`,
        appOrUrl: info.cwd,
        cwd: info.cwd,
        nodes,
      };
    },
    async fingerprint({ projectPath, signal }) {
      const info = await probeTerminalRoot(projectPath, signal);
      return info.fingerprint;
    },
    async execute(action, args, { projectPath, signal }) {
      if (!PROFILE_ACTIONS.terminal_use.has(action)) {
        return { ok: false, summary: `Refused action "${action}" outside terminal_use profile allowlist.`, payload: "" };
      }
      const cwd = projectPath && existsSync(projectPath) ? realpathSync(projectPath) : defaultRoot;
      if (action === "terminal.observe" || action === "terminal.list_dir") {
        const sub = typeof args.path === "string" && args.path.trim() ? args.path.trim() : "";
        const target = sub ? assertConfinedPath(cwd, sub, { allowRoot: true }) : cwd;
        const entries = readdirSync(target, { withFileTypes: true })
          .filter((e) => !IGNORED_DIRS.has(e.name))
          .slice(0, 80)
          .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
        return {
          ok: true,
          summary: `Listed ${entries.length} entries in ${sub || "."}`,
          payload: entries.join("\n"),
        };
      }
      if (action === "terminal.read_file") {
        const rel = String(args.path ?? "").trim();
        const full = assertConfinedPath(cwd, rel);
        const st = statSync(full);
        if (!st.isFile()) return { ok: false, summary: `Not a file: ${rel}`, payload: "" };
        const buf = readFileSync(full);
        const text = buf.subarray(0, MAX_READ_BYTES).toString("utf8");
        const truncated = buf.byteLength > MAX_READ_BYTES;
        return {
          ok: true,
          summary: `Read ${rel} (${Math.min(buf.byteLength, MAX_READ_BYTES)} bytes${truncated ? ", truncated" : ""})`,
          payload: text,
        };
      }
      if (action === "terminal.write_file") {
        const rel = String(args.path ?? "").trim();
        if (typeof args.content !== "string") {
          return { ok: false, summary: "Refused terminal.write_file: content must be a string.", payload: "" };
        }
        const byteLen = Buffer.byteLength(args.content, "utf8");
        if (byteLen > MAX_WRITE_BYTES) {
          return { ok: false, summary: `Refused terminal.write_file: ${byteLen} bytes exceeds ${MAX_WRITE_BYTES} byte limit.`, payload: "" };
        }
        const full = assertConfinedPath(cwd, rel, { allowCreate: true });
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, args.content, "utf8");
        return {
          ok: true,
          summary: `Wrote ${byteLen} bytes to ${rel}`,
          payload: `sha256:${sha256Hex(args.content)}`,
        };
      }
      if (action === "terminal.run") {
        // The approval covers these exact arguments, so a malformed list is refused, never trimmed into another command.
        const argv = Array.isArray(args.argv) ? (args.argv as string[]) : [];
        if (argv.length > 32 || argv.some((a) => typeof a !== "string" || a.includes("\0"))) {
          const reason = "Refused command: argv must be at most 32 plain strings.";
          return { ok: false, summary: reason, payload: reason };
        }
        const danger = isDangerousCommandArgv(argv);
        if (danger) return { ok: false, summary: danger, payload: danger };
        const r = await runTerminal(argv, cwd, signal);
        if (r.timedOut) {
          return {
            ok: false,
            uncertain: true,
            summary: `Command "${argv.join(" ")}" timed out — outcome uncertain; reconcile before replay.`,
            payload: (r.stdout + "\n" + r.stderr).trim(),
          };
        }
        return {
          ok: r.ok,
          summary: `exit ${r.code ?? "err"} for "${argv.join(" ")}"`,
          payload: (r.stdout + (r.stderr ? `\nSTDERR:\n${r.stderr}` : "")).trim().slice(0, MAX_CMD_OUTPUT_BYTES),
        };
      }
      return { ok: false, summary: `Unsupported terminal_use action: "${action}"`, payload: "" };
    },
  };

  return {
    computer_use: computerController,
    browser_use: browserController,
    terminal_use: terminalController,
  };
}
