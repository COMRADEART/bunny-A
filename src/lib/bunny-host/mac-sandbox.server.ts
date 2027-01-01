import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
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
 *   an existing project, nothing of Claude Code that would run later outside the fence, no commands to Bunny itself.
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

const matching = (expression: string) => `(regex ${quoted(expression)})`;

/** A folder and all that hold it. */
const upward = (path: string): string[] => { const up = dirname(path); return up === path ? [] : [path, ...upward(up)]; };

/** The Git folders of a project: its own, and for a worktree the one it belongs to. What the project itself says is not believed: a program may have written it. */
function gitFolders(project: string): string[] {
  const at = join(project, ".git");
  try {
    const kind = lstatSync(at);
    if (kind.isDirectory()) return [real(at)];
    if (!kind.isFile()) return []; // a link could lead anywhere
    const own = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(at, "utf8"))?.[1];
    if (!own) return [];
    const folder = real(isAbsolute(own) ? own : resolve(project, own)), common = dirname(dirname(folder));
    // Only a real worktree is followed: it lies in the `worktrees` of a repository outside the project, and names the project itself.
    if (dirname(folder) !== join(common, "worktrees") || folder === project || folder.startsWith(`${project}/`)) return [];
    if (!lstatSync(join(common, "config")).isFile()) return []; // the one file of a repository that no program inside may touch
    if (real(resolve(folder, readFileSync(join(folder, "gitdir"), "utf8").trim())) !== real(at) || real(resolve(folder, readFileSync(join(folder, "commondir"), "utf8").trim())) !== common) return [];
    return [folder, common];
  } catch { return []; }
}
/** What cannot be listed cannot be protected, so then nothing starts. A program inside may not change who can read these folders. */
const folders = (path: string): string[] => {
  try { return readdirSync(path, { withFileTypes: true }).filter((one) => one.isDirectory()).map((one) => join(path, one.name)); }
  catch (error) { if ((error as { code?: string }).code === "ENOENT") return []; throw new Error(`Bunny's sandbox cannot protect this Git repository, because ${path} cannot be read. Nothing was started. Check the permissions of that folder.`); }
};
/** What a repository has beside itself: worktrees and submodules. Each has a folder in the repository, and a `.git` file elsewhere that leads to it. Every later `git` follows both. */
function gitAddresses(git: string[]): { trees: string[]; modules: string[]; files: string[] } {
  // Known by its settings, the one file in it that no program inside may move or change.
  const inside = (folder: string): string[] => folders(folder).flatMap((one) => [...(existsSync(join(one, "config")) ? [one] : inside(one)), ...inside(join(one, "modules"))]);
  const modules = git.flatMap((folder) => inside(join(folder, "modules"))), trees = [...git, ...modules].flatMap((folder) => folders(join(folder, "worktrees")));
  const named = (from: string, file: string, line: RegExp, rest: string) => { try { const found = line.exec(readFileSync(join(from, file), "utf8"))?.[1]; return found ? [real(resolve(from, found, rest))] : []; }
    catch (error) { if ((error as { code?: string }).code === "ENOENT") return []; throw new Error(`Bunny's sandbox cannot protect this Git repository, because ${join(from, file)} cannot be read. Nothing was started.`); } };
  return { trees, modules, files: [...trees.flatMap((tree) => named(tree, "gitdir", /^(.+?)\s*$/m, ".")), ...modules.flatMap((one) => named(one, "config", /^\s*worktree\s*=\s*"?(.+?)"?\s*$/m, ".git"))] };
}

/** Bunny's own doors on this computer: its Host, and the web app, which takes a caller on this computer for the owner. */
const ownPorts = (): number[] => [...new Set([43119, Number(process.env.BUNNY_HOST_PORT) || 43119, 8084])];

/** What Claude Code writes while it works. The rest of its folder holds settings, commands, skills and scripts, which run or are read later outside the fence. */
const CLAUDE_FOLDERS = ["projects", "sessions", "todos", "tasks", "plans", "file-history", "paste-cache", "image-cache", "cache", "debug", "logs", "statsig", "telemetry", "uploads", "downloads"];
const CLAUDE_FILES = ["history.jsonl", "history.jsonl.lock", "stats-cache.json", "mcp-needs-auth-cache.json", ".credentials.json", ".credentials.lock", ".last-cleanup"];

export interface Fence { project: string; write: boolean; proxyPort: number | null; home?: string; data?: string }
/** The rules for macOS. Of two rules that fit, the later one counts. */
export function sandboxProfile(fence: Fence): string {
  const home = real(fence.home ?? homedir()), data = real(fence.data ?? hostStatePaths().data), project = real(fence.project);
  // The repository of a private copy belongs to the agents; nothing outside this fence ever asks it anything.
  const copies = `${join(data, "copies")}/`, copy = project.startsWith(copies) && /^[^/]+\/project$/.test(project.slice(copies.length));
  const git = copy ? [] : gitFolders(project), { trees, modules, files } = gitAddresses(git), gitFile = join(project, ".git"), fixed = !copy && git[0] !== real(gitFile) && lstatSync(gitFile, { throwIfNoEntry: false }) ? [gitFile] : [], addresses = [...fixed, ...files], claude = join(home, ".claude");
  const caches = [".npm", ".cache", ".yarn", ".pnpm-store", ".bun/install/cache", ".cargo/registry", ".cargo/git", ".gradle", ".m2", "go/pkg", ".nuget", ".swiftpm", "Library/Caches", "Library/pnpm", "Library/Developer/Xcode/DerivedData"];
  const secrets = [".ssh", ".aws", ".azure", ".gnupg", ".kube", ".config/gh", ".config/gcloud", ".docker", ".password-store", "Library/Messages", "Library/Mail", "Library/Cookies", "Library/Safari", "Library/Containers/com.apple.Safari",
    "Library/Application Support/Google/Chrome", "Library/Application Support/Microsoft Edge", "Library/Application Support/BraveSoftware", "Library/Application Support/Firefox", "Library/Application Support/Arc", "Library/Application Support/Chromium", "Library/Application Support/Vivaldi", "Library/Application Support/com.operasoftware.Opera"];
  const secretFiles = [".netrc", ".npmrc", ".pypirc", ".git-credentials", ".codex/auth.json", ".cargo/credentials", ".cargo/credentials.toml"];
  return [
    "(version 1)", "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${["/private/tmp", "/private/var/folders", ...caches.map((path) => join(home, path)), ...CLAUDE_FOLDERS.map((name) => join(claude, name)), join(home, ".cline"), ...(fence.write ? [project, ...git] : [])].map(below).join(" ")} ${[claude, ...CLAUDE_FILES.map((name) => join(claude, name))].map(only).join(" ")})`,
    `(allow file-write* ${["/dev/null", "/dev/zero", "/dev/dtracehelper", "/dev/ptmx"].map(only).join(" ")} (regex #"^/dev/(tty|fd/)"))`,
    // What is read as instructions, or started, later and outside this fence: Claude Code's notes, Cline's tools and rules.
    `(deny file-write* ${matching(`^${pattern(claude)}/projects/[^/]+/memory(/|$)`)} ${matching(`^${pattern(join(home, ".cline"))}/(.+/)?(cline_mcp_settings\\.json|hooks|rules|skills|workflows|plugins)(/|$)`)})`,
    // `git init` may make them; those of a repository that is already there stay as they are.
    ...(fence.write && (git.length || addresses.length) ? [`(deny file-write* ${[...git.map((folder) => matching(`^${pattern(folder)}/(modules/.+/)?(hooks(/|$)|commondir$|config(\\.lock|\\.worktree)?$)`)), ...trees.flatMap((tree) => ["commondir", "gitdir", "config.worktree"].map((name) => only(join(tree, name)))), ...addresses.map(only)].join(" ")})`] : []),
    ...(fence.write && git.length ? [`(deny file-write-mode file-write-acl file-write-owner file-write-flags (require-all (vnode-type DIRECTORY) (require-any ${git.map(below).join(" ")})))`] : []),
    `(deny file-read-data ${[...secrets.map((path) => below(join(home, path))), ...secretFiles.map((path) => only(join(home, path)))].join(" ")})`,
    // Ollama keeps what was said to local models: in its cache, its history and its log, and those of its app. Its models may be read.
    `(deny file-read-data file-write* ${["Library/Caches/ollama", "Library/Caches/com.electron.ollama", "Library/Application Support/Ollama", "Library/WebKit/com.electron.ollama", ".ollama/cache", ".ollama/logs", ".ollama/backup"].map((name) => below(join(home, name))).join(" ")} ${matching(`^${pattern(join(home, ".ollama"))}/(history|id_[^/]+)$`)})`,
    // Bunny's records and keys lie directly in its folder. Projects and drives have folders of their own below it.
    `(deny file-read-data file-write* ${matching(`^${pattern(data)}/[^/]+$`)} ${["credentials", "settings", "backups", "sessions", "logs", "runtime", "engine-cache"].map((name) => below(join(data, name))).join(" ")} ${matching(`^${pattern(join(home, ".local/state/Bunny-A"))}/backup[^/]*(/|$)`)})`,
    ...(project === data || dirname(project) === data ? [`(allow file-read-data ${only(project)})`] : []),
    // Nor may a folder that holds something protected be carried away, changed there and brought back.
    `(deny file-write-unlink ${[...new Set([project, ...git, ...trees, ...modules, ...addresses, claude, join(claude, "projects"), join(home, ".cline/data/settings"), data].flatMap(upward))].map(only).join(" ")} ${matching(`^${pattern(claude)}/projects/[^/]+$`)})`,
    "(deny appleevent-send)", "(deny lsopen)", "(deny job-creation)",
    // Two calls that change a file through a handle for reading, past every rule about writing.
    "(deny system-fcntl (fcntl-command 80 110))",
    // Other programs of the owner, Bunny's Host among them, cannot be stopped from inside, and no disk is put over a folder.
    "(deny signal)", "(allow signal (target same-sandbox))", "(deny file-mount file-unmount mach-priv-task-port process-info-setcontrol)",
    ...(fence.proxyPort === null ? [] : ["(deny network-outbound)", '(allow network-outbound (remote ip "localhost:*") (remote unix-socket))']),
    // A caller on this computer counts as the owner there.
    `(deny network-outbound ${ownPorts().map((port) => `(remote ip "localhost:${port}")`).join(" ")})`,
    '(deny network-outbound (regex #"/docker\\.sock$") (regex #"/(ssh-agent|agent)\\.[0-9]+$") (regex #"/com\\.apple\\.launchd\\.[^/]+/Listeners$"))',
  ].join("\n");
}

/** Usage reports of the tools themselves. They stay refused, and are not worth a word to the owner. */
const REPORTS = ["datadoghq.com", "sentry.io", "statsig.com", "statsigapi.net", "posthog.com", "segment.io"];

const REFUSED = (host: string) => `Bunny's sandbox does not allow ${host}. The owner can approve it in sandbox.json.`;

/** Lets one program reach the approved sites, and remembers the others it asked for. */
async function siteProxy(sites: readonly string[]): Promise<{ port: number; refused: Set<string>; close: () => void }> {
  const refused = new Set<string>(), sockets = new Set<Socket>(), own = ownPorts();
  const allowed = (host: string) => { if (siteApproved(host, sites)) return true; if (refused.size < 50 && !siteApproved(host, REPORTS)) refused.add(host.toLowerCase().slice(0, 200)); return false; };
  const server: Server = createServer((asked, answer) => {
    let url: URL;
    try { url = new URL(asked.url ?? ""); } catch { answer.writeHead(400).end(); return; }
    if (url.protocol !== "http:" || own.includes(Number(url.port)) || !allowed(url.hostname)) { answer.writeHead(403, { "content-type": "text/plain" }).end(REFUSED(url.hostname)); return; }
    const { "proxy-connection": _one, "proxy-authorization": _two, ...headers } = asked.headers;
    // The site that was approved is also the one that is named to it.
    const onward = httpRequest(url, { method: asked.method, headers: { ...headers, host: url.host }, agent: false }, (reply: IncomingMessage) => {
      reply.on("error", () => answer.destroy());
      // A site can send what may not be passed on. Thrown here, it would end the Host.
      try { answer.writeHead(reply.statusCode ?? 502, reply.headers); reply.pipe(answer); } catch { onward.destroy(); answer.destroy(); }
    });
    onward.on("socket", (socket) => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
    onward.on("error", () => { if (answer.headersSent) answer.destroy(); else answer.writeHead(502).end(); });
    answer.once("close", () => onward.destroy());
    asked.pipe(onward);
  });
  server.on("connection", (socket) => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  server.on("connect", (asked: IncomingMessage, near: Socket, head: Buffer) => {
    const [, host, port] = /^\[?([^\]]+?)\]?:(\d+)$/.exec(asked.url ?? "") ?? [];
    near.on("error", () => near.destroy());
    // An impossible port would be thrown here, in the Host itself.
    if (!host || !(Number(port) > 0 && Number(port) < 65_536) || own.includes(Number(port)) || !allowed(host)) { near.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${REFUSED(host ?? "this address")}`); return; }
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
  let profile: string;
  try { profile = sandboxProfile({ project: options.project, write: options.write, proxyPort: proxy?.port ?? null }); } catch (error) { proxy?.close(); throw error; }
  const at = proxy && `http://127.0.0.1:${proxy.port}`;
  // The settings of a repository stay closed, so a new branch does not note there where it came from; `git checkout -b` would fail over it.
  const count = Number(launch.env.GIT_CONFIG_COUNT) || 0, own = { ...launch.env, GIT_CONFIG_COUNT: String(count + 1), [`GIT_CONFIG_KEY_${count}`]: "branch.autoSetupMerge", [`GIT_CONFIG_VALUE_${count}`]: "false" };
  const env = at ? { ...own, HTTP_PROXY: at, HTTPS_PROXY: at, ALL_PROXY: at, http_proxy: at, https_proxy: at, all_proxy: at, NO_PROXY: "localhost,127.0.0.1,::1", no_proxy: "localhost,127.0.0.1,::1", NODE_USE_ENV_PROXY: "1" } : own;
  return {
    file: "/usr/bin/sandbox-exec",
    args: ["-p", profile, launch.file, ...launch.args],
    env,
    refused: () => [settings.problem, proxy?.refused.size ? `Bunny's sandbox did not let it reach: ${[...proxy.refused].join(", ")}. To approve a site, add it to "sites" in ${join(hostStatePaths().data, "sandbox.json")}.` : null].filter(Boolean).join(" ") || null,
    close: () => proxy?.close(),
  };
}
