import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { hostStatePaths } from "./state-paths.server.ts";

/**
 * The fence around programs that work for Bunny on a Mac: Claude Code, Cline, and the commands of Missions and /noca. It
 * holds for everything they start, and asks nobody. "Bypass" decides whether Bunny asks; this decides what can go wrong.
 *
 * - Writing: only the project, temporary folders, the caches of build tools and the agent's own folder.
 * - Reading: everything except keys, sign-ins, mail, messages, browser profiles and Bunny's own records.
 * - Network: this computer directly; other machines only through a small proxy that knows the approved sites.
 * - No way around it: no Apple events, no opening of apps, no background jobs, no Docker, no Git hooks or Git settings of
 *   an existing project, no settings of Claude Code, which would run later outside the fence.
 *
 * Codex brings a sandbox of its own, and macOS does not allow one inside another, so Codex keeps its own.
 *
 * The owner's file `sandbox.json` beside Bunny's data: { "sites": ["example.com"] } approves more sites, "*" all of them;
 * { "off": true } takes the fence away. It is read again at each start of a program, which cannot write it.
 */

/** Sites that building software needs. A name also stands for everything below it. */
export const APPROVED_SITES: readonly string[] = [
  // the agents' own services
  "anthropic.com", "claude.ai", "claude.com", "openai.com", "chatgpt.com", "cline.bot", "openrouter.ai",
  // source code and packages
  "github.com", "githubusercontent.com", "gitlab.com", "bitbucket.org",
  "npmjs.org", "npmjs.com", "yarnpkg.com", "jsr.io", "nodejs.org", "bun.sh", "deno.land",
  "pypi.org", "pythonhosted.org", "crates.io", "rust-lang.org", "golang.org", "go.dev", "rubygems.org",
  "maven.org", "gradle.org", "maven.google.com", "dl.google.com", "nuget.org", "cocoapods.org", "swift.org",
  "jsdelivr.net", "unpkg.com", "esm.sh", "cdnjs.cloudflare.com", "fonts.googleapis.com", "fonts.gstatic.com",
  "playwright.dev", "developer.mozilla.org",
];

export interface SandboxSettings { off: boolean; sites: string[]; /** Set when the file could not be understood: the fence then stands as it is by default. */ problem: string | null }
export function sandboxSettings(file = join(hostStatePaths().data, "sandbox.json")): SandboxSettings {
  if (!existsSync(file)) return { off: false, sites: [], problem: null };
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as { off?: unknown; sites?: unknown };
    const sites = Array.isArray(value.sites) ? value.sites.filter((site): site is string => typeof site === "string").map((site) => site.trim().toLowerCase().replace(/^\*\./, "")) : [];
    return { off: value.off === true, sites: sites.filter((site) => site === "*" || /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(site)), problem: null };
  } catch { return { off: false, sites: [], problem: "sandbox.json could not be read, so only the usual sites are approved." }; }
}

export const siteApproved = (host: string, sites: readonly string[]): boolean => {
  const name = host.toLowerCase().replace(/\.$/, "");
  return sites.some((site) => site === "*" || name === site || name.endsWith(`.${site}`));
};

const real = (path: string): string => {
  // A folder that does not exist yet counts below its nearest real parent.
  try { return realpathSync(path); } catch { const up = dirname(path); return up === path ? path : join(real(up), path.slice(up.length).replace(/^\/+/, "")); }
};
const quoted = (path: string) => JSON.stringify(path);
const below = (path: string) => `(subpath ${quoted(path)})`;
const only = (path: string) => `(literal ${quoted(path)})`;
const pattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A folder and all that hold it. */
const upward = (path: string): string[] => { const up = dirname(path); return up === path ? [] : [path, ...upward(up)]; };

/** The Git folders of a project: its own, and for a worktree the one it belongs to. */
function gitFolders(project: string): string[] {
  const at = join(project, ".git");
  try {
    if (statSync(at).isDirectory()) return [real(at)];
    const own = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(at, "utf8"))?.[1];
    if (!own) return [];
    const folder = real(isAbsolute(own) ? own : resolve(project, own));
    const common = join(folder, "commondir");
    // Only a real worktree is followed: Git writes its address in the folder itself. A `.git` file that merely names another place opens nothing.
    if (!existsSync(join(folder, "gitdir")) || real(readFileSync(join(folder, "gitdir"), "utf8").trim()) !== real(at)) return [];
    return existsSync(common) ? [folder, real(resolve(folder, readFileSync(common, "utf8").trim()))] : [folder];
  } catch { return []; }
}

export interface Fence { project: string; write: boolean; proxyPort: number | null; home?: string; data?: string }
/** The rules for macOS. Of two rules that fit, the later one counts. */
export function sandboxProfile(fence: Fence): string {
  const home = real(fence.home ?? homedir()), data = real(fence.data ?? hostStatePaths().data), project = real(fence.project);
  const git = gitFolders(project);
  const caches = [".npm", ".cache", ".yarn", ".pnpm-store", ".bun/install/cache", ".cargo/registry", ".cargo/git", ".gradle", ".m2", "go/pkg", ".nuget", ".swiftpm", "Library/Caches", "Library/pnpm", "Library/Developer/Xcode/DerivedData"];
  const secrets = [".ssh", ".aws", ".azure", ".gnupg", ".kube", ".config/gh", ".config/gcloud", ".docker", ".password-store", "Library/Messages", "Library/Mail", "Library/Cookies", "Library/Safari", "Library/Containers/com.apple.Safari",
    "Library/Application Support/Google/Chrome", "Library/Application Support/Microsoft Edge", "Library/Application Support/BraveSoftware", "Library/Application Support/Firefox", "Library/Application Support/Arc"];
  const secretFiles = [".netrc", ".npmrc", ".pypirc", ".git-credentials"];
  // Claude Code signs in and works without writing ~/.claude.json, where its MCP servers are listed.
  const later = [".claude/settings.json", ".claude/settings.local.json", ".claude/CLAUDE.md"], laterFolders = [".claude/commands", ".claude/agents", ".claude/skills", ".claude/plugins", ".claude/hooks"];
  return [
    "(version 1)", "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${["/private/tmp", "/private/var/folders", ...caches.map((path) => join(home, path)), join(home, ".claude"), join(home, ".cline"), ...(fence.write ? [project, ...git] : [])].map(below).join(" ")})`,
    `(allow file-write* ${["/dev/null", "/dev/zero", "/dev/dtracehelper", "/dev/ptmx"].map(only).join(" ")} (regex #"^/dev/(tty|fd/)"))`,
    // What runs later, outside this fence.
    `(deny file-write* ${[...later.map((path) => only(join(home, path))), ...laterFolders.map((path) => below(join(home, path)))].join(" ")})`,
    // `git init` may make them; those of a repository that is already there stay as they are.
    ...(fence.write && git.length ? [`(deny file-write* ${git.map((folder) => `(regex #"^${pattern(folder)}/(modules/.+/)?(hooks(/|$)|config(\\.lock|\\.worktree)?$)")`).join(" ")})`] : []),
    `(deny file-read-data ${[...secrets.map((path) => below(join(home, path))), ...secretFiles.map((path) => only(join(home, path)))].join(" ")})`,
    // Bunny's records and keys lie directly in its folder. Projects and drives have folders of their own below it.
    `(deny file-read-data file-write* (regex #"^${pattern(data)}/[^/]+$") ${below(join(data, "credentials"))} ${below(join(data, "settings"))})`,
    ...(project === data || dirname(project) === data ? [`(allow file-read-data ${only(project)})`] : []),
    // Nor may a folder that holds something protected be carried away, changed there and brought back.
    `(deny file-write-unlink ${[...new Set([project, ...git, join(home, ".claude"), data].flatMap(upward))].map(only).join(" ")})`,
    "(deny appleevent-send)", "(deny lsopen)", "(deny job-creation)",
    ...(fence.proxyPort === null ? [] : ["(deny network-outbound)", '(allow network-outbound (remote ip "localhost:*") (remote unix-socket))']),
    '(deny network-outbound (regex #"/docker\\.sock$") (regex #"/(ssh-agent|agent)\\.[0-9]+$") (regex #"/com\\.apple\\.launchd\\.[^/]+/Listeners$"))',
  ].join("\n");
}

/** Usage reports of the tools themselves. They stay refused, and are not worth a word to the owner. */
const REPORTS = ["datadoghq.com", "sentry.io", "statsig.com", "statsigapi.net", "posthog.com", "segment.io"];

const REFUSED = (host: string) => `Bunny's sandbox does not allow ${host}. The owner can approve it in sandbox.json.`;

/** Lets one program reach the approved sites, and remembers the others it asked for. */
async function siteProxy(sites: readonly string[]): Promise<{ port: number; refused: Set<string>; close: () => void }> {
  const refused = new Set<string>(), sockets = new Set<Socket>();
  const allowed = (host: string) => { if (siteApproved(host, sites)) return true; if (refused.size < 50 && !siteApproved(host, REPORTS)) refused.add(host.toLowerCase().slice(0, 200)); return false; };
  const server: Server = createServer((asked, answer) => {
    let url: URL;
    try { url = new URL(asked.url ?? ""); } catch { answer.writeHead(400).end(); return; }
    if (url.protocol !== "http:" || !allowed(url.hostname)) { answer.writeHead(403, { "content-type": "text/plain" }).end(REFUSED(url.hostname)); return; }
    const { "proxy-connection": _one, "proxy-authorization": _two, ...headers } = asked.headers;
    const onward = httpRequest(url, { method: asked.method, headers }, (reply: IncomingMessage) => { answer.writeHead(reply.statusCode ?? 502, reply.headers); reply.pipe(answer); });
    onward.on("error", () => { if (!answer.headersSent) answer.writeHead(502); answer.end(); });
    asked.pipe(onward);
  });
  server.on("connection", (socket) => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  server.on("connect", (asked: IncomingMessage, near: Socket, head: Buffer) => {
    const [, host, port] = /^\[?([^\]]+?)\]?:(\d+)$/.exec(asked.url ?? "") ?? [];
    near.on("error", () => near.destroy());
    if (!host || !allowed(host)) { near.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${REFUSED(host ?? "this address")}`); return; }
    const far = connect(Number(port), host, () => { near.write("HTTP/1.1 200 Connection established\r\n\r\n"); if (head.length) far.write(head); far.pipe(near); near.pipe(far); });
    sockets.add(far);
    far.on("error", () => near.destroy());
    far.once("close", () => { sockets.delete(far); near.destroy(); });
    near.once("close", () => far.destroy());
  });
  await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", done); });
  server.unref();
  return { port: (server.address() as { port: number }).port, refused, close: () => { server.close(); for (const socket of sockets) socket.destroy(); } };
}

export interface Launch { file: string; args: string[]; env: Record<string, string | undefined> }
export interface Sandboxed extends Launch {
  /** Sites it asked for and did not get, in words for the owner, or null. */
  refused: () => string | null;
  /** The program has ended. */
  close: () => void;
}
/** Puts a program behind the fence. On other systems, and when the owner took the fence away, it is returned as it was. */
export async function sandboxed(launch: Launch, options: { project: string; write: boolean; /** Reading the web is its work, and it has no commands or files. */ anySite?: boolean; settings?: SandboxSettings }): Promise<Sandboxed> {
  const settings = options.settings ?? sandboxSettings();
  if (process.platform !== "darwin" || settings.off) return { ...launch, refused: () => null, close: () => undefined };
  // Said here: past this point the fence itself starts, and a missing program would look like one that ran.
  if (isAbsolute(launch.file)) accessSync(launch.file, constants.X_OK);
  const proxy = options.anySite || settings.sites.includes("*") ? null : await siteProxy([...APPROVED_SITES, ...settings.sites]);
  const at = proxy && `http://127.0.0.1:${proxy.port}`;
  const env = at ? { ...launch.env, HTTP_PROXY: at, HTTPS_PROXY: at, ALL_PROXY: at, http_proxy: at, https_proxy: at, all_proxy: at, NO_PROXY: "localhost,127.0.0.1,::1", no_proxy: "localhost,127.0.0.1,::1", NODE_USE_ENV_PROXY: "1" } : launch.env;
  return {
    file: "/usr/bin/sandbox-exec",
    args: ["-p", sandboxProfile({ project: options.project, write: options.write, proxyPort: proxy?.port ?? null }), launch.file, ...launch.args],
    env,
    refused: () => [settings.problem, proxy?.refused.size ? `Bunny's sandbox did not let it reach: ${[...proxy.refused].join(", ")}. To approve a site, add it to "sites" in ${join(hostStatePaths().data, "sandbox.json")}.` : null].filter(Boolean).join(" ") || null,
    close: () => proxy?.close(),
  };
}
