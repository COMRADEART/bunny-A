import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, posix, resolve, sep } from "node:path";

/**
 * Bunny SkyDrive — Local-First Private Cloud Drive hosted by Bunny A.
 *
 * Security & durability invariants:
 * - Strictly confined inside a single root directory (default ~/BunnySkyDrive).
 * - Rejects path traversal (..), null bytes, drive prefixes, reserved .skydrive paths, and symlinks on every segment.
 * - Automatic SHA-256 content-addressed version snapshots before every overwrite (no silent data loss).
 * - Optional compare-and-swap (`expectedSha256`) to prevent blind concurrent overwrites across devices.
 * - Soft-delete into `.skydrive/trash/` with explicit restore; permanent purge stays workstation-only.
 * - All read/search responses carry `untrusted: true` so AI agents treat file content as untrusted data.
 */

export const SKYDRIVE_SCHEMA = "bunny.skydrive.v1" as const;
export const SKYDRIVE_META_DIR = ".skydrive";
export const SKYDRIVE_MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB per file
export const SKYDRIVE_MAX_TEXT_SEARCH_BYTES = 512 * 1024; // 512 KiB per file scanned for text search

export class SkyDriveError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "SkyDriveError";
    this.code = code;
    this.status = status;
  }
}

export type SkyDriveEntry = {
  path: string;
  name: string;
  kind: "file" | "folder";
  size: number;
  sha256: string | null;
  mimeType: string;
  updatedAt: number;
  versionCount: number;
};

export type SkyDriveVersion = {
  id: string;
  path: string;
  sha256: string;
  size: number;
  createdAt: number;
  actor: string;
};

export type SkyDriveTrashItem = {
  id: string;
  originalPath: string;
  name: string;
  kind: "file" | "folder";
  size: number;
  sha256: string | null;
  deletedAt: number;
  actor: string;
};

export type SkyDriveSummary = {
  schema: typeof SKYDRIVE_SCHEMA;
  root: string;
  fileCount: number;
  folderCount: number;
  totalBytes: number;
  versionCount: number;
  trashCount: number;
  shareCount: number;
  syncCursor: string;
  recentFiles: SkyDriveEntry[];
};

export type SkyDriveManifestEntry = {
  path: string;
  kind: "file" | "folder";
  size: number;
  sha256: string | null;
  updatedAt: number;
};

export type SkyDriveSyncManifest = {
  schema: "bunny.skydrive.sync.v1";
  cursor: string;
  generatedAt: number;
  entries: SkyDriveManifestEntry[];
};

export type SkyDriveShareLink = {
  id: string;
  token: string;
  path: string;
  createdAt: number;
  expiresAt: number;
  actor: string;
  revoked: boolean;
};

export type SkyDriveReadResult = {
  path: string;
  name: string;
  size: number;
  sha256: string;
  mimeType: string;
  encoding: "utf8" | "base64";
  content: string;
  updatedAt: number;
  untrusted: true;
};

/** Says which entries a reader does not get. */
export type HidePath = (path: string, kind: "file" | "folder") => boolean;

export type SkyDriveSearchHit = {
  path: string;
  name: string;
  kind: "file" | "folder";
  size: number;
  updatedAt: number;
  matchKind: "name" | "content";
  snippet: string | null;
  untrusted: true;
};

const MIME_MAP: Record<string, string> = {
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".swift": "text/plain; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
};

const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".json", ".yaml", ".yml", ".csv", ".html", ".css",
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".swift", ".py",
  ".sh", ".toml", ".ini", ".xml", ".log", ".env", ".sql", ".c", ".h", ".cs", ".java",
]);

/**
 * Whether a folder name opens the metadata folder. macOS and Windows ignore case, macOS also folds compatibility
 * letters (U+017F is "s", U+212A is "k"), and Windows drops trailing dots and spaces, so an exact match is not enough.
 */
function isReservedSegment(segment: string): boolean {
  return segment.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase().replace(/[. ]+$/, "") === SKYDRIVE_META_DIR;
}
const SHA256 = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function normalizeMacSystemPath(p: string): string {
  if (process.platform !== "darwin") return p;
  if (p === "/var" || p.startsWith("/var/")) return `/private${p}`;
  if (p === "/tmp" || p.startsWith("/tmp/")) return `/private${p}`;
  if (p === "/etc" || p.startsWith("/etc/")) return `/private${p}`;
  return p;
}

export function sha256Buffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function mimeTypeForPath(virtualPath: string): string {
  const ext = extname(virtualPath).toLowerCase();
  return MIME_MAP[ext] ?? "application/octet-stream";
}

export function isTextPath(virtualPath: string): boolean {
  const ext = extname(virtualPath).toLowerCase();
  return TEXT_EXTENSIONS.has(ext) || ext === "";
}

/**
 * Validates and normalizes a SkyDrive virtual path into a clean POSIX path without leading slash.
 * Root folder is represented as "".
 */
export function normalizeVirtualPath(raw: unknown, allowRoot = false): string {
  if (raw === undefined || raw === null || raw === "") {
    if (allowRoot) return "";
    throw new SkyDriveError("INVALID_PATH", "A SkyDrive file or folder path is required.");
  }
  if (typeof raw !== "string") {
    throw new SkyDriveError("INVALID_PATH", "SkyDrive path must be a string.");
  }
  if (raw.includes("\0")) {
    throw new SkyDriveError("INVALID_PATH", "SkyDrive path contains forbidden null bytes.");
  }
  if (/^[A-Za-z]:/.test(raw.trim())) {
    throw new SkyDriveError("INVALID_PATH", "Drive-letter paths are not allowed inside SkyDrive.");
  }
  const unified = raw.replace(/\\/g, "/").trim().replace(/^\/+/, "").replace(/\/+$/, "");
  if (!unified) {
    if (allowRoot) return "";
    throw new SkyDriveError("INVALID_PATH", "A SkyDrive file or folder path is required.");
  }
  const rawSegments = unified.split("/");
  for (const seg of rawSegments) {
    if (!seg || seg === "." || seg === "..") {
      throw new SkyDriveError("PATH_TRAVERSAL", "Path traversal segments ('.', '..', empty) are not allowed.");
    }
    if (isReservedSegment(seg)) {
      throw new SkyDriveError("RESERVED_PATH", "The internal .skydrive metadata folder cannot be accessed directly.");
    }
    if (/[<>:"|?*]/.test(seg)) {
      throw new SkyDriveError("INVALID_PATH", `Filename segment "${seg}" contains unsupported characters.`);
    }
  }
  const normalized = posix.normalize(rawSegments.join("/"));
  if (normalized === "." || normalized === ".." || normalized.startsWith("../") || normalized.startsWith("/")) {
    throw new SkyDriveError("PATH_TRAVERSAL", "Invalid SkyDrive path.");
  }
  return normalized;
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf8");
  renameSync(tmp, filePath);
}

function readJsonOr<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback;
  const text = readFileSync(filePath, "utf8");
  try {
    const value = JSON.parse(text) as T;
    if (value === null || typeof value !== typeof fallback || Array.isArray(value) !== Array.isArray(fallback)) throw new Error("not what this file holds");
    return value;
  } catch {
    // The next save would replace it, and with it the only record of the history or Trash. Keep it for recovery.
    renameSync(filePath, `${filePath}.damaged-${Date.now()}`);
    return fallback;
  }
}

export function defaultSkyDriveRoot(): string {
  const env = process.env.BUNNY_SKYDRIVE_ROOT?.trim();
  if (env) return resolve(env);
  return join(homedir(), "BunnySkyDrive");
}

/**
 * The vault a Host opens. A Host given its own data directory (tests, rigs, disposable Hosts) keeps its vault there, so it
 * can never read or change the owner's files; the owner's own Host, installed or default, uses the shared folder.
 */
export function skyDriveRootFor(state: { data: string; installed: boolean; explicit: boolean }): string {
  if (process.env.BUNNY_SKYDRIVE_ROOT?.trim() || state.installed || !state.explicit) return defaultSkyDriveRoot();
  return join(state.data, "BunnySkyDrive");
}

export class SkyDriveVault {
  readonly root: string;
  private readonly metaDir: string;
  private readonly versionsDir: string;
  private readonly trashDir: string;
  private readonly versionsIndexFile: string;
  private readonly trashIndexFile: string;
  private readonly sharesIndexFile: string;

  constructor(rootDir: string = defaultSkyDriveRoot()) {
    const resolved = normalizeMacSystemPath(resolve(rootDir));
    mkdirSync(resolved, { recursive: true });
    const real = normalizeMacSystemPath(realpathSync(resolved));
    this.root = real;
    this.metaDir = join(this.root, SKYDRIVE_META_DIR);
    this.versionsDir = join(this.metaDir, "versions");
    this.trashDir = join(this.metaDir, "trash");
    this.versionsIndexFile = join(this.metaDir, "versions.json");
    this.trashIndexFile = join(this.metaDir, "trash.json");
    this.sharesIndexFile = join(this.metaDir, "shares.json");
    mkdirSync(this.versionsDir, { recursive: true });
    mkdirSync(this.trashDir, { recursive: true });
  }

  /** Resolves a normalized virtual path to an absolute path while rejecting any symlink along the path. */
  private resolveSafe(virtualPath: string): string {
    if (!virtualPath) return this.root;
    const segments = virtualPath.split("/");
    let cursor = this.root;
    for (const seg of segments) {
      cursor = join(cursor, seg);
      // lstat, not existsSync: a link whose target is missing is still a link.
      const st = lstatSync(cursor, { throwIfNoEntry: false });
      if (st?.isSymbolicLink()) {
        throw new SkyDriveError("SYMLINK_REJECTED", `Symbolic links are not permitted inside SkyDrive (${virtualPath}).`, 403);
      }
      // Whatever the spelling (a Windows short name, for example), the metadata folder itself is never entered.
      if (st?.isDirectory() && this.sameEntry(cursor, this.metaDir)) {
        throw new SkyDriveError("RESERVED_PATH", "The internal .skydrive metadata folder cannot be accessed directly.");
      }
    }
    const normalizedCursor = normalizeMacSystemPath(resolve(cursor));
    if (normalizedCursor !== this.root && !normalizedCursor.startsWith(`${this.root}${sep}`)) {
      throw new SkyDriveError("PATH_TRAVERSAL", "Resolved path escaped SkyDrive root.", 403);
    }
    return normalizedCursor;
  }

  private sameEntry(a: string, b: string): boolean {
    const x = lstatSync(a, { bigint: true, throwIfNoEntry: false }), y = lstatSync(b, { bigint: true, throwIfNoEntry: false });
    return !!x && !!y && x.ino === y.ino && x.dev === y.dev;
  }

  // Index values become file names below, so only the shapes this vault writes are accepted from disk.
  private loadVersions(): SkyDriveVersion[] {
    const data = readJsonOr<{ versions?: SkyDriveVersion[] }>(this.versionsIndexFile, {});
    return Array.isArray(data.versions) ? data.versions.filter((v) => typeof v?.path === "string" && SHA256.test(v.sha256)) : [];
  }

  private saveVersions(versions: SkyDriveVersion[]): void {
    writeJsonAtomic(this.versionsIndexFile, { schema: SKYDRIVE_SCHEMA, versions });
  }

  private loadTrash(): SkyDriveTrashItem[] {
    const data = readJsonOr<{ items?: SkyDriveTrashItem[] }>(this.trashIndexFile, {});
    return Array.isArray(data.items) ? data.items.filter((i) => typeof i?.originalPath === "string" && UUID.test(i.id)) : [];
  }

  private saveTrash(items: SkyDriveTrashItem[]): void {
    writeJsonAtomic(this.trashIndexFile, { schema: SKYDRIVE_SCHEMA, items });
  }

  private loadShares(): SkyDriveShareLink[] {
    const data = readJsonOr<{ shares?: SkyDriveShareLink[] }>(this.sharesIndexFile, {});
    return Array.isArray(data.shares) ? data.shares : [];
  }

  private saveShares(shares: SkyDriveShareLink[]): void {
    writeJsonAtomic(this.sharesIndexFile, { schema: SKYDRIVE_SCHEMA, shares });
  }

  manifest(): SkyDriveSyncManifest {
    const entries: SkyDriveManifestEntry[] = [];
    const walk = (dirVirtual: string, dirFull: string) => {
      for (const dirent of readdirSync(dirFull, { withFileTypes: true })) {
        if (isReservedSegment(dirent.name) || dirent.isSymbolicLink()) continue;
        const childVirtual = dirVirtual ? `${dirVirtual}/${dirent.name}` : dirent.name;
        const childFull = join(dirFull, dirent.name);
        const st = lstatSync(childFull);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          entries.push({ path: childVirtual, kind: "folder", size: 0, sha256: null, updatedAt: Math.round(st.mtimeMs) });
          walk(childVirtual, childFull);
        } else if (st.isFile()) {
          const sha = st.size <= SKYDRIVE_MAX_FILE_BYTES ? sha256Buffer(readFileSync(childFull)) : null;
          entries.push({ path: childVirtual, kind: "file", size: st.size, sha256: sha, updatedAt: Math.round(st.mtimeMs) });
        }
      }
    };
    walk("", this.root);
    entries.sort((a, b) => a.path.localeCompare(b.path));
    const cursor = createHash("sha256")
      .update(entries.map((e) => `${e.kind}:${e.path}:${e.sha256 ?? e.size}`).join("\n"))
      .digest("hex")
      .slice(0, 16);
    return { schema: "bunny.skydrive.sync.v1", cursor, generatedAt: Date.now(), entries };
  }

  createShare(rawPath: unknown, opts: { ttlMinutes?: number; actor?: string } = {}): SkyDriveShareLink {
    const filePath = normalizeVirtualPath(rawPath, false);
    const full = this.resolveSafe(filePath);
    if (!existsSync(full) || lstatSync(full).isDirectory()) {
      throw new SkyDriveError("NOT_FOUND", `Shareable file not found: /${filePath}`, 404);
    }
    const ttlMs = Math.min(Math.max(opts.ttlMinutes ?? 60, 5), 60 * 24 * 7) * 60_000;
    const now = Date.now();
    const link: SkyDriveShareLink = {
      id: randomUUID(),
      token: createHash("sha256").update(`${randomUUID()}:${filePath}:${now}`).digest("hex").slice(0, 32),
      path: filePath,
      createdAt: now,
      expiresAt: now + ttlMs,
      actor: opts.actor ?? "workstation",
      revoked: false,
    };
    const shares = this.loadShares();
    shares.unshift(link);
    this.saveShares(shares.slice(0, 200));
    return link;
  }

  listShares(now = Date.now()): SkyDriveShareLink[] {
    return this.loadShares().filter((s) => !s.revoked && s.expiresAt > now);
  }

  revokeShare(shareId: string): { revoked: boolean } {
    const shares = this.loadShares();
    const target = shares.find((s) => s.id === shareId || s.token === shareId);
    if (!target) throw new SkyDriveError("NOT_FOUND", `Share link not found: ${shareId}`, 404);
    target.revoked = true;
    this.saveShares(shares);
    return { revoked: true };
  }

  resolveShareToken(token: string, now = Date.now()): SkyDriveReadResult {
    const match = this.loadShares().find((s) => s.token === token && !s.revoked && s.expiresAt > now);
    if (!match) throw new SkyDriveError("SHARE_INVALID", "Share link is expired, revoked, or invalid.", 404);
    return this.read(match.path);
  }

  private versionCountMap(): Map<string, number> {
    const map = new Map<string, number>();
    for (const v of this.loadVersions()) {
      map.set(v.path, (map.get(v.path) ?? 0) + 1);
    }
    return map;
  }

  private buildEntry(virtualPath: string, fullPath: string, vCounts: Map<string, number>, includeHash = true): SkyDriveEntry {
    const st = lstatSync(fullPath);
    if (st.isSymbolicLink()) {
      throw new SkyDriveError("SYMLINK_REJECTED", `Symbolic link rejected: ${virtualPath}`, 403);
    }
    const isDir = st.isDirectory();
    let sha: string | null = null;
    if (!isDir && includeHash && st.size <= SKYDRIVE_MAX_FILE_BYTES) {
      sha = sha256Buffer(readFileSync(fullPath));
    }
    return {
      path: virtualPath,
      name: basename(virtualPath),
      kind: isDir ? "folder" : "file",
      size: isDir ? 0 : st.size,
      sha256: sha,
      mimeType: isDir ? "inode/directory" : mimeTypeForPath(virtualPath),
      updatedAt: Math.round(st.mtimeMs),
      versionCount: isDir ? 0 : (vCounts.get(virtualPath) ?? 0),
    };
  }

  private snapshotVersion(virtualPath: string, existingFullPath: string, actor: string): SkyDriveVersion {
    const buf = readFileSync(existingFullPath);
    const sha = sha256Buffer(buf);
    const blobPath = join(this.versionsDir, sha);
    if (!existsSync(blobPath)) {
      const tmp = `${blobPath}.${randomUUID()}.tmp`;
      writeFileSync(tmp, buf);
      renameSync(tmp, blobPath);
    }
    const ver: SkyDriveVersion = {
      id: randomUUID(),
      path: virtualPath,
      sha256: sha,
      size: buf.length,
      createdAt: Date.now(),
      actor,
    };
    const versions = this.loadVersions();
    versions.push(ver);
    this.saveVersions(versions);
    return ver;
  }

  list(rawDirPath: unknown = ""): { path: string; entries: SkyDriveEntry[] } {
    const dirPath = normalizeVirtualPath(rawDirPath, true);
    const fullDir = this.resolveSafe(dirPath);
    if (!existsSync(fullDir)) {
      throw new SkyDriveError("NOT_FOUND", `Folder not found: /${dirPath}`, 404);
    }
    const st = lstatSync(fullDir);
    if (!st.isDirectory()) {
      throw new SkyDriveError("NOT_A_FOLDER", `Path is a file, not a folder: /${dirPath}`, 400);
    }
    const vCounts = this.versionCountMap();
    const entries: SkyDriveEntry[] = [];
    for (const dirent of readdirSync(fullDir, { withFileTypes: true })) {
      if (isReservedSegment(dirent.name)) continue;
      if (dirent.isSymbolicLink()) continue;
      const childVirtual = dirPath ? `${dirPath}/${dirent.name}` : dirent.name;
      const childFull = join(fullDir, dirent.name);
      entries.push(this.buildEntry(childVirtual, childFull, vCounts, true));
    }
    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return { path: dirPath, entries };
  }

  mkdir(rawDirPath: unknown): SkyDriveEntry {
    const dirPath = normalizeVirtualPath(rawDirPath, false);
    const fullDir = this.resolveSafe(dirPath);
    if (existsSync(fullDir) && !lstatSync(fullDir).isDirectory()) {
      throw new SkyDriveError("ALREADY_EXISTS", `A file already exists at /${dirPath}`, 409);
    }
    mkdirSync(fullDir, { recursive: true });
    return this.buildEntry(dirPath, fullDir, new Map(), false);
  }

  read(rawFilePath: unknown, opts: { encoding?: "utf8" | "base64" } = {}): SkyDriveReadResult {
    const filePath = normalizeVirtualPath(rawFilePath, false);
    const fullPath = this.resolveSafe(filePath);
    if (!existsSync(fullPath)) {
      throw new SkyDriveError("NOT_FOUND", `File not found: /${filePath}`, 404);
    }
    const st = lstatSync(fullPath);
    if (st.isDirectory()) {
      throw new SkyDriveError("IS_A_FOLDER", `Cannot read a folder as file: /${filePath}`, 400);
    }
    if (st.size > SKYDRIVE_MAX_FILE_BYTES) {
      throw new SkyDriveError("FILE_TOO_LARGE", `File exceeds ${SKYDRIVE_MAX_FILE_BYTES} byte SkyDrive read limit.`, 413);
    }
    const buf = readFileSync(fullPath);
    const encoding: "utf8" | "base64" = opts.encoding ?? (isTextPath(filePath) ? "utf8" : "base64");
    return {
      path: filePath,
      name: basename(filePath),
      size: buf.length,
      sha256: sha256Buffer(buf),
      mimeType: mimeTypeForPath(filePath),
      encoding,
      content: encoding === "base64" ? buf.toString("base64") : buf.toString("utf8"),
      updatedAt: Math.round(st.mtimeMs),
      untrusted: true,
    };
  }

  write(
    rawFilePath: unknown,
    opts: { content: string; encoding?: "utf8" | "base64"; expectedSha256?: string | null; actor?: string },
  ): { entry: SkyDriveEntry; previousVersionId: string | null } {
    const filePath = normalizeVirtualPath(rawFilePath, false);
    if (typeof opts.content !== "string") {
      throw new SkyDriveError("INVALID_CONTENT", "File content must be a string (utf8 or base64).");
    }
    const encoding = opts.encoding === "base64" ? "base64" : "utf8";
    const buf = Buffer.from(opts.content, encoding);
    if (buf.length > SKYDRIVE_MAX_FILE_BYTES) {
      throw new SkyDriveError("FILE_TOO_LARGE", `Upload exceeds ${SKYDRIVE_MAX_FILE_BYTES} byte SkyDrive limit.`, 413);
    }
    const fullPath = this.resolveSafe(filePath);
    const actor = opts.actor ?? "workstation";
    let previousVersionId: string | null = null;

    if (existsSync(fullPath)) {
      const st = lstatSync(fullPath);
      if (st.isDirectory()) {
        throw new SkyDriveError("IS_A_FOLDER", `Cannot overwrite folder /${filePath} with a file.`, 409);
      }
      const currentSha = sha256Buffer(readFileSync(fullPath));
      if (opts.expectedSha256 && opts.expectedSha256 !== currentSha) {
        throw new SkyDriveError(
          "VERSION_CONFLICT",
          `File /${filePath} changed concurrently (expected ${opts.expectedSha256.slice(0, 12)}, found ${currentSha.slice(0, 12)}).`,
          409,
        );
      }
      if (currentSha !== sha256Buffer(buf)) {
        previousVersionId = this.snapshotVersion(filePath, fullPath, actor).id;
      }
    } else if (opts.expectedSha256) {
      throw new SkyDriveError("VERSION_CONFLICT", `Expected existing file /${filePath} with sha256 ${opts.expectedSha256}, but file does not exist.`, 409);
    }

    mkdirSync(dirname(fullPath), { recursive: true });
    // Re-check confinement after mkdirSync in case parent was created
    this.resolveSafe(filePath);
    const tmp = `${fullPath}.${randomUUID()}.tmp`;
    writeFileSync(tmp, buf);
    renameSync(tmp, fullPath);

    return {
      entry: this.buildEntry(filePath, fullPath, this.versionCountMap(), true),
      previousVersionId,
    };
  }

  move(rawFrom: unknown, rawTo: unknown): SkyDriveEntry {
    const fromPath = normalizeVirtualPath(rawFrom, false);
    const toPath = normalizeVirtualPath(rawTo, false);
    if (fromPath === toPath) {
      const full = this.resolveSafe(fromPath);
      if (!existsSync(full)) throw new SkyDriveError("NOT_FOUND", `Source not found: /${fromPath}`, 404);
      return this.buildEntry(fromPath, full, this.versionCountMap(), true);
    }
    if (toPath.startsWith(`${fromPath}/`)) {
      throw new SkyDriveError("INVALID_MOVE", "Cannot move a folder inside itself.");
    }
    const fullFrom = this.resolveSafe(fromPath);
    const fullTo = this.resolveSafe(toPath);
    if (!existsSync(fullFrom)) {
      throw new SkyDriveError("NOT_FOUND", `Source not found: /${fromPath}`, 404);
    }
    // On a case-insensitive disk "Readme.md" already "exists" as "README.md"; that is a rename, not a collision.
    const caseOnly = fromPath.normalize("NFC").toLowerCase() === toPath.normalize("NFC").toLowerCase() && this.sameEntry(fullFrom, fullTo);
    if (existsSync(fullTo) && !caseOnly) {
      throw new SkyDriveError("ALREADY_EXISTS", `Destination already exists: /${toPath}`, 409);
    }
    mkdirSync(dirname(fullTo), { recursive: true });
    renameSync(fullFrom, fullTo);

    // Keep version history attached to moved paths
    const versions = this.loadVersions();
    let changed = false;
    for (const v of versions) {
      if (v.path === fromPath) {
        v.path = toPath;
        changed = true;
      } else if (v.path.startsWith(`${fromPath}/`)) {
        v.path = `${toPath}${v.path.slice(fromPath.length)}`;
        changed = true;
      }
    }
    if (changed) this.saveVersions(versions);

    return this.buildEntry(toPath, fullTo, this.versionCountMap(), true);
  }

  remove(rawPath: unknown, opts: { actor?: string } = {}): SkyDriveTrashItem {
    const targetPath = normalizeVirtualPath(rawPath, false);
    const fullTarget = this.resolveSafe(targetPath);
    if (!existsSync(fullTarget)) {
      throw new SkyDriveError("NOT_FOUND", `Path not found: /${targetPath}`, 404);
    }
    const st = lstatSync(fullTarget);
    const isDir = st.isDirectory();
    const id = randomUUID();
    const trashBlob = join(this.trashDir, id);
    const sha = !isDir && st.size <= SKYDRIVE_MAX_FILE_BYTES ? sha256Buffer(readFileSync(fullTarget)) : null;
    renameSync(fullTarget, trashBlob);

    const item: SkyDriveTrashItem = {
      id,
      originalPath: targetPath,
      name: basename(targetPath),
      kind: isDir ? "folder" : "file",
      size: isDir ? 0 : st.size,
      sha256: sha,
      deletedAt: Date.now(),
      actor: opts.actor ?? "workstation",
    };
    const items = this.loadTrash();
    items.unshift(item);
    this.saveTrash(items);
    return item;
  }

  listTrash(): SkyDriveTrashItem[] {
    return this.loadTrash();
  }

  restoreTrash(trashId: string, overridePath?: unknown): SkyDriveEntry {
    const items = this.loadTrash();
    const idx = items.findIndex((i) => i.id === trashId);
    if (idx === -1) {
      throw new SkyDriveError("NOT_FOUND", `Trash item not found: ${trashId}`, 404);
    }
    const item = items[idx];
    const destVirtual = normalizeVirtualPath(overridePath || item.originalPath, false);
    const destFull = this.resolveSafe(destVirtual);
    if (existsSync(destFull)) {
      throw new SkyDriveError("ALREADY_EXISTS", `Cannot restore: /${destVirtual} already exists.`, 409);
    }
    const trashBlob = join(this.trashDir, item.id);
    if (!existsSync(trashBlob)) {
      throw new SkyDriveError("NOT_FOUND", "Trash payload is missing on disk.", 404);
    }
    mkdirSync(dirname(destFull), { recursive: true });
    renameSync(trashBlob, destFull);
    items.splice(idx, 1);
    this.saveTrash(items);
    return this.buildEntry(destVirtual, destFull, this.versionCountMap(), true);
  }

  purgeTrash(trashId?: string | null): { purged: number } {
    const items = this.loadTrash();
    if (trashId) {
      const idx = items.findIndex((i) => i.id === trashId);
      if (idx === -1) throw new SkyDriveError("NOT_FOUND", `Trash item not found: ${trashId}`, 404);
      const blob = join(this.trashDir, items[idx].id);
      if (existsSync(blob)) rmSync(blob, { recursive: true, force: true });
      items.splice(idx, 1);
      this.saveTrash(items);
      return { purged: 1 };
    }
    let purged = 0;
    for (const item of items) {
      const blob = join(this.trashDir, item.id);
      if (existsSync(blob)) rmSync(blob, { recursive: true, force: true });
      purged++;
    }
    this.saveTrash([]);
    return { purged };
  }

  versions(rawFilePath: unknown): SkyDriveVersion[] {
    const filePath = normalizeVirtualPath(rawFilePath, false);
    return this.loadVersions()
      .filter((v) => v.path === filePath)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  restoreVersion(rawFilePath: unknown, versionId: string, opts: { actor?: string } = {}): SkyDriveEntry {
    const filePath = normalizeVirtualPath(rawFilePath, false);
    const versions = this.loadVersions();
    const target = versions.find((v) => v.id === versionId && v.path === filePath);
    if (!target) {
      throw new SkyDriveError("NOT_FOUND", `Version ${versionId} not found for /${filePath}.`, 404);
    }
    const blobPath = join(this.versionsDir, target.sha256);
    if (!existsSync(blobPath)) {
      throw new SkyDriveError("NOT_FOUND", `Version blob ${target.sha256.slice(0, 12)} missing on disk.`, 404);
    }
    const fullPath = this.resolveSafe(filePath);
    if (existsSync(fullPath) && lstatSync(fullPath).isDirectory()) {
      throw new SkyDriveError("IS_A_FOLDER", `A folder now exists at /${filePath}.`, 409);
    }
    if (existsSync(fullPath)) {
      const currentSha = sha256Buffer(readFileSync(fullPath));
      if (currentSha !== target.sha256) {
        this.snapshotVersion(filePath, fullPath, opts.actor ?? "workstation");
      }
    }
    mkdirSync(dirname(fullPath), { recursive: true });
    const tmp = `${fullPath}.${randomUUID()}.tmp`;
    copyFileSync(blobPath, tmp);
    renameSync(tmp, fullPath);
    return this.buildEntry(filePath, fullPath, this.versionCountMap(), true);
  }

  search(rawQuery: unknown, opts: { maxResults?: number; includeContent?: boolean; /** Left out before the results are counted. */ hide?: HidePath } = {}): SkyDriveSearchHit[] {
    const query = typeof rawQuery === "string" ? rawQuery.trim().toLowerCase() : "";
    if (!query) return [];
    const maxResults = Math.min(Math.max(opts.maxResults ?? 40, 1), 100);
    const includeContent = opts.includeContent !== false;
    const hits: SkyDriveSearchHit[] = [];

    const walk = (dirVirtual: string, dirFull: string) => {
      if (hits.length >= maxResults) return;
      for (const dirent of readdirSync(dirFull, { withFileTypes: true })) {
        if (hits.length >= maxResults) return;
        if (isReservedSegment(dirent.name) || dirent.isSymbolicLink()) continue;
        const childVirtual = dirVirtual ? `${dirVirtual}/${dirent.name}` : dirent.name;
        if (opts.hide?.(childVirtual, dirent.isDirectory() ? "folder" : "file")) {
          if (dirent.isDirectory()) walk(childVirtual, join(dirFull, dirent.name));
          continue;
        }
        const childFull = join(dirFull, dirent.name);
        const st = statSync(childFull);

        if (dirent.name.toLowerCase().includes(query) || childVirtual.toLowerCase().includes(query)) {
          hits.push({
            path: childVirtual,
            name: dirent.name,
            kind: dirent.isDirectory() ? "folder" : "file",
            size: dirent.isDirectory() ? 0 : st.size,
            updatedAt: Math.round(st.mtimeMs),
            matchKind: "name",
            snippet: null,
            untrusted: true,
          });
        } else if (
          includeContent &&
          dirent.isFile() &&
          isTextPath(childVirtual) &&
          st.size <= SKYDRIVE_MAX_TEXT_SEARCH_BYTES
        ) {
          const text = readFileSync(childFull, "utf8");
          const idx = text.toLowerCase().indexOf(query);
          if (idx !== -1) {
            const start = Math.max(0, idx - 40);
            const end = Math.min(text.length, idx + query.length + 80);
            hits.push({
              path: childVirtual,
              name: dirent.name,
              kind: "file",
              size: st.size,
              updatedAt: Math.round(st.mtimeMs),
              matchKind: "content",
              snippet: text.slice(start, end).replace(/\s+/g, " ").trim(),
              untrusted: true,
            });
          }
        }

        if (dirent.isDirectory()) {
          walk(childVirtual, childFull);
        }
      }
    };

    walk("", this.root);
    return hits;
  }

  summary(hide?: HidePath): SkyDriveSummary {
    let fileCount = 0;
    let folderCount = 0;
    let totalBytes = 0;
    const files: SkyDriveEntry[] = [];
    const vCounts = this.versionCountMap();

    const walk = (dirVirtual: string, dirFull: string) => {
      for (const dirent of readdirSync(dirFull, { withFileTypes: true })) {
        if (isReservedSegment(dirent.name) || dirent.isSymbolicLink()) continue;
        const childVirtual = dirVirtual ? `${dirVirtual}/${dirent.name}` : dirent.name;
        const childFull = join(dirFull, dirent.name);
        const st = lstatSync(childFull);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          if (!hide?.(childVirtual, "folder")) folderCount++;
          walk(childVirtual, childFull);
        } else if (st.isFile()) {
          if (hide?.(childVirtual, "file")) continue;
          fileCount++;
          totalBytes += st.size;
          files.push({
            path: childVirtual,
            name: dirent.name,
            kind: "file",
            size: st.size,
            sha256: null,
            mimeType: mimeTypeForPath(childVirtual),
            updatedAt: Math.round(st.mtimeMs),
            versionCount: vCounts.get(childVirtual) ?? 0,
          });
        }
      }
    };

    walk("", this.root);
    files.sort((a, b) => b.updatedAt - a.updatedAt);

    const syncCursor = createHash("sha256")
      .update(files.map((f) => `${f.path}:${f.size}:${f.updatedAt}`).sort().join("\n"))
      .digest("hex")
      .slice(0, 16);

    return {
      schema: SKYDRIVE_SCHEMA,
      root: this.root,
      fileCount,
      folderCount,
      totalBytes,
      versionCount: this.loadVersions().filter((version) => !hide?.(version.path, "file")).length,
      trashCount: this.loadTrash().filter((item) => !hide?.(item.originalPath, "file")).length,
      shareCount: this.listShares().filter((share) => !hide?.(share.path, "file")).length,
      syncCursor,
      recentFiles: files.slice(0, 12),
    };
  }
}
