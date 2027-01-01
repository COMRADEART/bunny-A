import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { holdsKey } from "./intelligence.ts";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { CodedRefusal } from "./device-authority.server.ts";
import { isTextPath, type SkyDriveVault } from "./skydrive.server.ts";
import type { Exchange } from "./request-need.server.ts";

export type ComposerMode = "ask" | "plan" | "build" | "skydive" | "noca";

export interface ComposerCommandSpec {
  name: string;
  usage: string;
  mode: ComposerMode | "clear";
  description: string;
  templatePrompt?: string;
}

export const COMPOSER_COMMANDS: readonly ComposerCommandSpec[] = [
  { name: "/ask", usage: "/ask <question>", mode: "ask", description: "Fast direct answer with Markdown & code blocks" },
  { name: "/plan", usage: "/plan <goal>", mode: "plan", description: "Generate a step-by-step plan before touching files" },
  { name: "/build", usage: "/build <objective>", mode: "build", description: "Create a structured Mission with optional verify checks" },
  { name: "/skydive", usage: "/skydive <topic>", mode: "skydive", description: "Launch a 4-altitude SkyDive (30k ft → 0 ft Touchdown)" },
  { name: "/noca", usage: "/noca <goal>", mode: "noca", description: "Plan an observation-bound, evidence-gated NOCA computer-agent run" },
  { name: "/review", usage: "/review <@file or code>", mode: "ask", description: "Audit for bugs, security risks, and concrete fixes" },
  { name: "/fix", usage: "/fix <bug or error>", mode: "ask", description: "Diagnose root cause and return minimal patch + test steps" },
  { name: "/explain", usage: "/explain <@file or concept>", mode: "ask", description: "Concise architectural walkthrough with key takeaways" },
  { name: "/clear", usage: "/clear", mode: "clear", description: "Clear the current conversation thread" },
];

export interface ComposerProjectRef {
  id: string;
  name: string;
  path: string;
}

export interface ComposerAttachment {
  ref: string;
  kind: "skydrive" | "project" | "file";
  label: string;
  resolvedPath: string | null;
  bytes: number;
  lines: number;
  content: string;
  truncated: boolean;
  ok: boolean;
  error: string | null;
  /** A picture, as base64. It goes to the model beside the text, never inside it. */
  image?: string;
}

export interface ComposerTaskBrief {
  title: string;
  objective: string;
  projectId: string | null;
  acceptanceCriteria: string[];
  verifyCommand: string | null;
  contextRefs: string[];
}

export interface PreparedComposerResult {
  mode: ComposerMode;
  slashCommand: string | null;
  clearRequested: boolean;
  rawInput: string;
  cleanPrompt: string;
  systemPrompt: string;
  enrichedPrompt: string;
  attachments: ComposerAttachment[];
  /** The last question and answer of the chat go along. */
  withChat: boolean;
  taskBrief: ComposerTaskBrief | null;
  suggestedAction: "chat" | "plan" | "mission.create" | "skydive.start" | "noca.plan" | "clear";
}

export interface PrepareComposerOptions {
  input: string;
  mode?: ComposerMode;
  projectId?: string | null;
  extraRefs?: string[];
  acceptanceCriteria?: string[];
  verifyCommand?: string | null;
  /** The exchange a follow-up leans on. */
  before?: Exchange | null;
  projects: readonly ComposerProjectRef[];
  skyDrive?: Pick<SkyDriveVault, "read" | "list"> | null;
  /** Bytes of attached text that fit the model. Without it: the small amount every model can take. */
  room?: number;
  /** The reader of this prompt can be handed pictures. */
  pictures?: boolean;
}

const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_BYTES = 6 * 1024;
const MAX_TOTAL_CONTEXT_BYTES = 18 * 1024;
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
const PICTURE = /\.(?:png|jpe?g)$/i;
/** Attached text may fill about half of what the model holds (a token is about three bytes); the rest is for the chat and the answer. */
export const attachmentRoom = (context: number | null) => Math.max(MAX_TOTAL_CONTEXT_BYTES, Math.min(120_000, Math.floor((context ?? 0) * 1.5)));
const BLOCKED_BASENAMES = new Set([".env", ".env.local", ".env.production", "credentials.json", "id_rsa", "id_ed25519"]);
const SECRET_FILE = /^(?:\.(?:npmrc|yarnrc\.yml|netrc|git-credentials|envrc|pgpass|htpasswd|pypirc)$|_netrc$|\.env(?:\.|$)|id_(?:rsa|dsa|ecdsa|ed25519)|service[-_]account)|(?:^|[._-])(?:secrets?|credentials?|passwords?)(?:[_-]\w+|\.(?:prod|production|dev|development|test|staging|local))*(?:\.(?:json|ya?ml|toml|ini|txt|xml|env|conf|cfg|properties|csv))?$|\.(?:env|tfvars|tfstate)$|^(?:\.s3cfg|\.vault-token|kubeconfig|wp-config\.php|auth\.json|passwords?\.md|\.\w+_history)$|firebase-adminsdk/;
const SECRET_FOLDERS = new Set([".aws", ".ssh", ".gnupg", ".kube", ".docker"]);
/** Files made to hold keys. `path` is relative to the project; code about secrets ("secret-store.ts") is not one of them. */
const isSecretFile = (path: string) => {
  // The Mac takes some letters for others, such as a long s: compare what it would open.
  const parts = path.normalize("NFKC").toLowerCase().split(/[\\/]/), name = parts.pop()!;
  return BLOCKED_BASENAMES.has(name) || SECRET_FILE.test(name) || parts.some((part) => SECRET_FOLDERS.has(part)) || (parts.at(-1) === ".m2" && name === "settings.xml") || (parts.at(-1) === "gh" && name === "hosts.yml");
};
const SETTINGS_FILE = /\.(?:json|ya?ml|toml|ini|env|conf|cfg|properties|xml)$/i;
/** Settings with a value behind the name of a key: letters and digits mixed, and not the number of a version. In code such names are everywhere and mean nothing. */
const KEY_LINE = /(?:^|[{,;])[^\S\n]*(?:- +)?["'<]?[\w.-]{0,60}(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key)["']?[^\S\n]*[:=>][^\S\n]*["']?(?![\^~>=v]*\d+\.\d)(?=[^\s"']*\d)(?=[^\s"']*[a-z])[^\s"'<>{}$*]{6,}/im;
/** A password can also be a plain word or number. A translation of the word itself, or the type of a field, is none. */
const PASSWORD_LINE = /(?:^|[{,;])[^\S\n]*(?:- +)?["'<]?[\w.-]{0,60}(?:password|passwd)["']?[^\S\n]*[:=>][^\S\n]*["']?(?![^\s"']*(?:pass|kennw|contrase|wachtw|senha|parola|heslo|salasana|adgangsk|l.senord))(?!(?:string|boolean|number|integer|required|optional|undefined|object|secret|hidden|disabled|enabled|varchar|unknown)\b)[^\s"'<>{}$*,;]{6,}["']?[^\S\n]*(?:[,;}<]|$)/im;
const holdsKeys = (path: string, text: string) => holdsKey(text) || (SETTINGS_FILE.test(path) && (KEY_LINE.test(text) || PASSWORD_LINE.test(text)));
const BLOCKED_EXTENSIONS = new Set([".pem", ".key", ".p12", ".pfx", ".jks", ".sqlite", ".db", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".mov", ".zip", ".dmg", ".exe", ".dll", ".dylib", ".bin"]);
const IGNORED_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", "target", "__pycache__", ".venv", ".idea"]);

function isSafeTextBuffer(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 1024));
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return false;
  }
  return true;
}

/** Only the start of a file is attached, so only that is read: a log can be larger than the memory. */
function readStart(path: string, bytes: number): Buffer {
  const file = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    return buffer.subarray(0, readSync(file, buffer, 0, bytes, 0));
  } finally { closeSync(file); }
}

function truncateContent(text: string, maxBytes: number): { content: string; truncated: boolean; bytes: number; lines: number } {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) {
    return {
      content: text,
      truncated: false,
      bytes: buf.byteLength,
      lines: text ? text.split(/\r?\n/).length : 0,
    };
  }
  const sliced = buf.subarray(0, maxBytes).toString("utf8");
  const cleanCut = sliced.includes("\n") ? sliced.slice(0, sliced.lastIndexOf("\n")) : sliced;
  const finalStr = `${cleanCut}\n… [truncated at ${maxBytes} bytes]`;
  return {
    content: finalStr,
    truncated: true,
    bytes: Buffer.byteLength(finalStr, "utf8"),
    lines: cleanCut ? cleanCut.split(/\r?\n/).length : 0,
  };
}

/**
 * Parses leading slash commands and inline `@skydrive:...`, `@project:...`, `@file:...` references.
 */
export function parseSlashAndMentions(raw: string, fallbackMode: ComposerMode = "ask"): {
  mode: ComposerMode;
  slashCommand: string | null;
  clearRequested: boolean;
  body: string;
  mentions: string[];
} {
  const trimmed = raw.trim();
  let mode: ComposerMode = fallbackMode;
  let slashCommand: string | null = null;
  let clearRequested = false;
  let body = trimmed;

  const slashMatch = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (slashMatch) {
    const cmd = `/${slashMatch[1].toLowerCase()}`;
    const rest = (slashMatch[2] ?? "").trim();
    if (cmd === "/clear") {
      slashCommand = "/clear";
      clearRequested = true;
      body = "";
    } else if (cmd === "/ask") {
      slashCommand = "/ask";
      mode = "ask";
      body = rest;
    } else if (cmd === "/plan") {
      slashCommand = "/plan";
      mode = "plan";
      body = rest;
    } else if (cmd === "/build" || cmd === "/task" || cmd === "/do" || cmd === "/mission") {
      slashCommand = "/build";
      mode = "build";
      body = rest;
    } else if (cmd === "/skydive" || cmd === "/dive") {
      slashCommand = "/skydive";
      mode = "skydive";
      body = rest;
    } else if (cmd === "/noca") {
      slashCommand = "/noca";
      mode = "noca";
      body = rest;
    } else if (cmd === "/review" || cmd === "/fix" || cmd === "/explain") {
      slashCommand = cmd;
      mode = "ask";
      body = rest;
    }
  }

  const mentions: string[] = [];
  const seen = new Set<string>();
  const mentionRe = /@(skydrive|project|file):([^\s,;'"<>]+)/gi;
  let m: RegExpExecArray | null;
  // A quoted line is somebody else's text: what it names is not attached.
  const own = body.replace(/^[^\S\n]*>.*$/gm, "");
  while ((m = mentionRe.exec(own)) !== null) {
    const token = `@${m[1].toLowerCase()}:${m[2]}`;
    if (!seen.has(token)) {
      seen.add(token);
      mentions.push(token);
    }
  }

  return { mode, slashCommand, clearRequested, body, mentions };
}

function summarizeProjectRoot(project: ComposerProjectRef): ComposerAttachment {
  const ref = `@project:${project.name}`;
  if (!project.path || !existsSync(project.path)) {
    return {
      ref,
      kind: "project",
      label: project.name,
      resolvedPath: project.path || null,
      bytes: 0,
      lines: 0,
      content: "",
      truncated: false,
      ok: false,
      error: "Project folder does not exist on disk.",
    };
  }
  try {
    const rootReal = realpathSync(project.path);
    const entries = readdirSync(rootReal, { withFileTypes: true })
      .filter((e) => !IGNORED_DIRS.has(e.name))
      .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1))
      .slice(0, 60)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    const lines = [
      `Project: ${project.name} (id: ${project.id})`,
      `Path: ${rootReal}`,
      `Top-level entries (${entries.length}):`,
      ...entries.map((name) => `  - ${name}`),
    ];
    const pkgPath = join(rootReal, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: string; version?: string; scripts?: Record<string, string> };
        if (pkg.scripts && Object.keys(pkg.scripts).length > 0) {
          lines.push(`package.json scripts: ${Object.keys(pkg.scripts).slice(0, 14).join(", ")}`);
        }
      } catch {
        // Ignore malformed package.json
      }
    }
    const text = lines.join("\n");
    const cut = truncateContent(text, MAX_ATTACHMENT_BYTES);
    return {
      ref,
      kind: "project",
      label: project.name,
      resolvedPath: rootReal,
      bytes: cut.bytes,
      lines: cut.lines,
      content: cut.content,
      truncated: cut.truncated,
      ok: true,
      error: null,
    };
  } catch (err) {
    return {
      ref,
      kind: "project",
      label: project.name,
      resolvedPath: project.path,
      bytes: 0,
      lines: 0,
      content: "",
      truncated: false,
      ok: false,
      error: err instanceof Error ? err.message : "Unable to read project directory.",
    };
  }
}

function resolveProjectFile(relPath: string, project: ComposerProjectRef | null): ComposerAttachment {
  const ref = `@file:${relPath}`;
  if (!project || !project.path) {
    return {
      ref,
      kind: "file",
      label: relPath,
      resolvedPath: null,
      bytes: 0,
      lines: 0,
      content: "",
      truncated: false,
      ok: false,
      error: "Select a registered project before attaching @file: references.",
    };
  }
  const cleanRel = relPath.replace(/^\/+/, "").replace(/\\/g, "/");
  if (!cleanRel || isAbsolute(relPath) || cleanRel.split("/").includes("..")) {
    return {
      ref,
      kind: "file",
      label: relPath,
      resolvedPath: null,
      bytes: 0,
      lines: 0,
      content: "",
      truncated: false,
      ok: false,
      error: "Path traversal or absolute paths are blocked for @file: references.",
    };
  }
  const base = basename(cleanRel).toLowerCase();
  const ext = extname(cleanRel).toLowerCase();
  if (isSecretFile(cleanRel) || BLOCKED_EXTENSIONS.has(ext)) {
    return {
      ref,
      kind: "file",
      label: cleanRel,
      resolvedPath: null,
      bytes: 0,
      lines: 0,
      content: "",
      truncated: false,
      ok: false,
      error: `Refused sensitive or binary file "${base}".`,
    };
  }
  try {
    const rootReal = realpathSync(project.path);
    const candidate = resolve(rootReal, cleanRel);
    const relCheck = relative(rootReal, candidate);
    if (relCheck.startsWith("..") || isAbsolute(relCheck)) {
      return {
        ref,
        kind: "file",
        label: cleanRel,
        resolvedPath: null,
        bytes: 0,
        lines: 0,
        content: "",
        truncated: false,
        ok: false,
        error: "File escapes the registered project root.",
      };
    }
    if (!existsSync(candidate)) {
      return {
        ref,
        kind: "file",
        label: cleanRel,
        resolvedPath: null,
        bytes: 0,
        lines: 0,
        content: "",
        truncated: false,
        ok: false,
        error: `File not found inside ${project.name}: ${cleanRel}`,
      };
    }
    // The real file decides, wherever in the path a link sits and whatever the link is called.
    const targetReal = realpathSync(candidate);
    const targetName = basename(targetReal).toLowerCase();
    const outside = !targetReal.startsWith(rootReal + sep);
    if (outside || isSecretFile(relative(rootReal, targetReal)) || BLOCKED_EXTENSIONS.has(extname(targetName))
      || [cleanRel, relative(rootReal, targetReal)].some((path) => path.split(/[\\/]/).some((segment) => segment.toLowerCase() === ".git"))) {
        return {
          ref,
          kind: "file",
          label: cleanRel,
          resolvedPath: null,
          bytes: 0,
          lines: 0,
          content: "",
          truncated: false,
          ok: false,
          error: outside ? "Symlink escapes the registered project root." : "Refused a sensitive file or git metadata.",
        };
    }
    const st = statSync(candidate);
    if (!st.isFile()) {
      return {
        ref,
        kind: "file",
        label: cleanRel,
        resolvedPath: candidate,
        bytes: 0,
        lines: 0,
        content: "",
        truncated: false,
        ok: false,
        error: "Target is not a regular file.",
      };
    }
    const buf = readStart(candidate, MAX_ATTACHMENT_BYTES + 1024);
    if (!isSafeTextBuffer(buf)) {
      return {
        ref,
        kind: "file",
        label: cleanRel,
        resolvedPath: candidate,
        bytes: 0,
        lines: 0,
        content: "",
        truncated: false,
        ok: false,
        error: "Binary file cannot be attached as text context.",
      };
    }
    const cut = truncateContent(buf.toString("utf8"), MAX_ATTACHMENT_BYTES);
    if (holdsKeys(candidate, cut.content))
      return { ref, kind: "file", label: cleanRel, resolvedPath: null, bytes: 0, lines: 0, content: "", truncated: false, ok: false, error: "This file seems to hold a password or a key, so it was not attached. Copy the part you need into the message." };
    return {
      ref,
      kind: "file",
      label: cleanRel,
      resolvedPath: candidate,
      bytes: cut.bytes,
      lines: cut.lines,
      content: cut.content,
      truncated: cut.truncated,
      ok: true,
      error: null,
    };
  } catch (err) {
    return {
      ref,
      kind: "file",
      label: cleanRel,
      resolvedPath: null,
      bytes: 0,
      lines: 0,
      content: "",
      truncated: false,
      ok: false,
      error: err instanceof Error ? err.message : "Failed to read file.",
    };
  }
}

function resolveSkyDriveRef(
  targetPath: string,
  skyDrive?: Pick<SkyDriveVault, "read" | "list"> | null,
  most = MAX_ATTACHMENT_BYTES,
  pictures = false,
): ComposerAttachment {
  const clean = targetPath.replace(/^\/+/, "");
  const ref = `@skydrive:${clean}`;
  if (!skyDrive) {
    return {
      ref,
      kind: "skydrive",
      label: clean || "SkyDrive",
      resolvedPath: null,
      bytes: 0,
      lines: 0,
      content: "",
      truncated: false,
      ok: false,
      error: "SkyDrive is not available on this Host.",
    };
  }
  try {
    const read = skyDrive.read(clean);
    if (read.encoding !== "utf8") {
      if (pictures && PICTURE.test(read.path) && !isSecretFile(clean) && read.content.length <= MAX_PICTURE_BYTES * 4 / 3)
        return { ref, kind: "skydrive", label: read.path, resolvedPath: read.path, bytes: 0, lines: 0, content: "", truncated: false, ok: true, error: null, image: read.content };
      return {
        ref,
        kind: "skydrive",
        label: read.path,
        resolvedPath: read.path,
        bytes: 0,
        lines: 0,
        content: "",
        truncated: false,
        ok: false,
        error: PICTURE.test(read.path) ? "This model cannot look at pictures. Choose one that can in the model menu." : "Binary SkyDrive file cannot be inlined as text.",
      };
    }
    const cut = truncateContent(read.content, most);
    if (isSecretFile(clean) || holdsKeys(clean, cut.content))
      return { ref, kind: "skydrive", label: read.path, resolvedPath: null, bytes: 0, lines: 0, content: "", truncated: false, ok: false, error: "This file seems to hold a password or a key, so it was not attached. Copy the part you need into the message." };
    return {
      ref,
      kind: "skydrive",
      label: read.path,
      resolvedPath: read.path,
      bytes: cut.bytes,
      lines: cut.lines,
      content: cut.content,
      truncated: cut.truncated,
      ok: true,
      error: null,
    };
  } catch (err) {
    return {
      ref,
      kind: "skydrive",
      label: clean,
      resolvedPath: null,
      bytes: 0,
      lines: 0,
      content: "",
      truncated: false,
      ok: false,
      error: err instanceof Error ? err.message : "SkyDrive item could not be read.",
    };
  }
}

/** Where files dropped into the chat are kept. */
export const CHAT_FILES = "Chat-files";

/** Keeps a file the owner dropped into the chat. One that holds keys is refused before anything is copied: a paired phone can open these files. */
export function keepChatFile(skyDrive: Pick<SkyDriveVault, "write">, input: { name: unknown; content: unknown; encoding: unknown }, actor?: string): { ref: string } {
  const given = typeof input.name === "string" ? input.name.normalize("NFC").split(/[\\/]/).pop()!.trim() : "";
  const picture = input.encoding === "base64";
  if (!given || typeof input.content !== "string" || !input.content) throw new CodedRefusal("INVALID_INPUT", "This file is empty.", 400);
  if (picture && !PICTURE.test(given)) throw new CodedRefusal("INVALID_INPUT", "Only text and pictures can be read here.", 400);
  if (isSecretFile(given) || (!picture && holdsKeys(given, input.content))) throw new CodedRefusal("SECRET_FILE", "This file seems to hold a password or a key, so it was not copied.", 400);
  const ending = extname(given), hash = createHash("sha256").update(input.content).digest("hex").slice(0, 8);
  // No spaces and none of the characters that end a reference in the text of a message.
  const base = given.slice(0, given.length - ending.length).replace(/[^\p{L}\p{N}_.-]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60) || "file";
  const path = `${CHAT_FILES}/${base}-${hash}${picture || isTextPath(given) ? ending.toLowerCase() : `${ending.toLowerCase().replace(/[^a-z0-9.]/g, "")}.txt`}`;
  skyDrive.write(path, { content: input.content, encoding: picture ? "base64" : "utf8", actor });
  return { ref: `@skydrive:${path}` };
}

export function systemPromptForComposer(mode: ComposerMode, slashCommand: string | null): string {
  if (mode === "plan") {
    return [
      "You are Bunny-A in Plan Mode (similar to Claude Code / Codex).",
      "Produce a crisp, actionable implementation plan without fabricating completed edits.",
      "Format using Markdown:",
      "## Goal",
      "## Architecture & Files",
      "## Step-by-Step Plan (numbered, small concrete steps)",
      "## Verification & Risks",
      "Keep every bullet concrete, concise, and immediately executable.",
    ].join("\n");
  }
  if (slashCommand === "/review") {
    return [
      "You are Bunny-A performing a strict Staff-Engineer Code Review.",
      "Prioritize concrete bugs, security/safety flaws, edge cases, and exact patches.",
      "Format using Markdown with severity tags ([CRITICAL], [HIGH], [MEDIUM], [LOW]) and fenced code blocks.",
    ].join("\n");
  }
  if (slashCommand === "/fix") {
    return [
      "You are Bunny-A diagnosing and fixing an engineering issue.",
      "Output: 1) Root Cause, 2) Minimal Patch (fenced diff or language code block), 3) Verification Command.",
      "Be direct and exact.",
    ].join("\n");
  }
  if (slashCommand === "/explain") {
    return [
      "You are Bunny-A giving a crisp technical explanation.",
      "Use clean Markdown headings, concise bullet points, and short fenced code examples where helpful.",
    ].join("\n");
  }
  if (mode === "noca") {
    return [
      "You are Bunny-A preparing a NOCA (Open Computer Agent) run.",
      "Ground every step in a fresh observation stateId, separate read-only vs mutating calls, and verify completion with recorded evidence.",
    ].join("\n");
  }
  if (mode === "build") {
    return [
      "You are Bunny-A preparing a structured autonomous engineering task.",
      "Be explicit about target files, acceptance criteria, and verification checks.",
    ].join("\n");
  }
  return [
    "You are Bunny-A, a fast, precise local-first engineering & AI workstation assistant (like Claude Code / Codex).",
    "Answer directly using clean Markdown. Always specify the language on fenced code blocks (e.g. ```swift, ```ts, ```bash, ```diff).",
    "Keep explanations crisp, accurate, and practical without filler.",
  ].join("\n");
}

export function prepareComposerPrompt(options: PrepareComposerOptions): PreparedComposerResult {
  const parsed = parseSlashAndMentions(options.input, options.mode ?? "ask");
  const selectedProject =
    options.projects.find((p) => p.id === options.projectId) ??
    options.projects.find((p) => p.name.toLowerCase() === (options.projectId ?? "").toLowerCase()) ??
    null;

  const combinedRefs: string[] = [];
  const seen = new Set<string>();
  for (const r of [...(options.extraRefs ?? []), ...parsed.mentions]) {
    const trimmed = r.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    combinedRefs.push(trimmed);
  }

  const attachments: ComposerAttachment[] = [];
  let totalBytes = 0;
  const room = options.room ?? MAX_TOTAL_CONTEXT_BYTES;

  for (const ref of combinedRefs.slice(0, MAX_ATTACHMENTS)) {
    const m = /^@(skydrive|project|file):(.+)$/i.exec(ref);
    if (!m) continue;
    const kind = m[1].toLowerCase();
    const target = m[2].trim();
    let att: ComposerAttachment;
    if (kind === "skydrive") {
      att = resolveSkyDriveRef(target, options.skyDrive, Math.max(MAX_ATTACHMENT_BYTES, options.room ?? 0), options.pictures);
    } else if (kind === "project") {
      const proj =
        options.projects.find(
          (p) => p.id === target || p.name.toLowerCase() === target.toLowerCase(),
        ) ?? selectedProject;
      att = proj
        ? summarizeProjectRoot(proj)
        : {
            ref,
            kind: "project",
            label: target,
            resolvedPath: null,
            bytes: 0,
            lines: 0,
            content: "",
            truncated: false,
            ok: false,
            error: `Project "${target}" is not registered.`,
          };
    } else {
      att = resolveProjectFile(target, selectedProject);
    }
    if (att.ok) {
      if (totalBytes + att.bytes > room) {
        const remaining = Math.max(256, room - totalBytes);
        const cut = truncateContent(att.content, remaining);
        att = { ...att, content: cut.content, bytes: cut.bytes, lines: cut.lines, truncated: true };
      }
      totalBytes += att.bytes;
    }
    attachments.push(att);
  }

  const criteria = (options.acceptanceCriteria ?? [])
    .map((c) => c.trim())
    .filter(Boolean)
    .slice(0, 12);
  const verifyCommand = options.verifyCommand?.trim() || null;

  const contextSections: string[] = [];
  if (options.before) contextSections.push(`### The chat just before this request\nOwner: ${options.before.owner}\n\nBunny: ${options.before.bunny}`);
  if (selectedProject && !attachments.some((a) => a.kind === "project" && a.resolvedPath === selectedProject.path)) {
    contextSections.push(`Active Workspace: ${selectedProject.name} (${selectedProject.path})`);
  }
  for (const att of attachments) {
    if (!att.ok) {
      // In the chat the model has to know, or it answers as if it had read the file.
      if (options.room !== undefined) contextSections.push(`### Could not be read: ${att.label}\nYou did not get this file (${att.error ?? "unknown reason"}). Say so, and do not guess what is in it.`);
      continue;
    }
    if (att.image) { contextSections.push(`### Attached picture: ${att.label}`); continue; }
    const ext = extname(att.label).replace(/^\./, "") || (att.kind === "project" ? "text" : "");
    contextSections.push(
      `### Attached ${att.kind}: ${att.label}${att.truncated ? " (truncated)" : ""}\n\`\`\`${ext}\n${att.content}\n\`\`\`${att.truncated && options.room !== undefined ? "\nThis is only the first part of the file. When the answer is not in it, say that you have not seen the rest." : ""}`,
    );
  }

  const promptParts: string[] = [];
  if (contextSections.length > 0) {
    promptParts.push(`<context>\n${contextSections.join("\n\n")}\n</context>`);
  }
  if (parsed.body) {
    promptParts.push(parsed.body);
  }
  if (criteria.length > 0) {
    promptParts.push(`Acceptance Criteria:\n${criteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`);
  }
  if (verifyCommand) {
    promptParts.push(`Verification Command:\n\`${verifyCommand}\``);
  }

  const enrichedPrompt = promptParts.join("\n\n").trim();
  const cleanPrompt = parsed.body || options.input.trim();
  const titleSeed = cleanPrompt.split(/\r?\n/)[0]?.slice(0, 72) || "Structured Task";

  const taskBrief: ComposerTaskBrief | null =
    parsed.mode === "build" || parsed.mode === "plan"
      ? {
          title: titleSeed,
          objective: enrichedPrompt || cleanPrompt,
          projectId: selectedProject?.id ?? null,
          acceptanceCriteria: criteria,
          verifyCommand,
          contextRefs: attachments.filter((a) => a.ok).map((a) => a.ref),
        }
      : null;

  const suggestedAction = parsed.clearRequested
    ? "clear"
    : parsed.mode === "build"
      ? "mission.create"
      : parsed.mode === "skydive"
        ? "skydive.start"
        : parsed.mode === "noca"
          ? "noca.plan"
          : parsed.mode === "plan"
            ? "plan"
            : "chat";

  return {
    mode: parsed.mode,
    slashCommand: parsed.slashCommand,
    clearRequested: parsed.clearRequested,
    rawInput: options.input,
    cleanPrompt,
    systemPrompt: systemPromptForComposer(parsed.mode, parsed.slashCommand) +
      (parsed.mode === "ask" && /^(?:please\s+)?(?:summari[sz]e|recap)\b/i.test(options.input.trim())
        ? "\nSummarize only the supplied facts. Preserve uncertainty. Do not infer urgency, assign responsibility or propose next steps unless requested."
        : ""),
    enrichedPrompt: enrichedPrompt || cleanPrompt,
    attachments,
    withChat: !!options.before,
    taskBrief,
    suggestedAction,
  };
}
