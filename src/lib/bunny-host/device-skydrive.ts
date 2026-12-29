import { normalizeVirtualPath, SkyDriveError, type SkyDriveVault } from "./skydrive.server.ts";

/** What a paired device may do with the shared drive. */
export type DeviceDrive = Pick<SkyDriveVault, "list" | "read" | "write" | "mkdir" | "move" | "remove" | "search" | "versions" | "restoreVersion" | "listTrash" | "restoreTrash"
  | "manifest" | "createShare" | "listShares" | "revokeShare" | "summary">;

/** Bunny saves the report of every SkyDive in this folder of the drive. */
const REPORTS = "skydive";
/** Compared the way the file system does it, which ignores case and folds look-alike letters (see `isReservedSegment` in skydrive.server.ts). */
const isReports = (path: string) =>
  path.split("/")[0]!.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase().replace(/[. ]+$/, "") === REPORTS;

/**
 * Owner decision of 2026-12-29: a device reads the SkyDives it started itself. Their reports lie in the shared drive, so
 * the drive a device gets hides every file in the report folder but its own; the rest of the drive is shared as before.
 * `own` holds the exact paths the Host saved for this device; another spelling of a path is not one of them.
 */
export function driveForDevice(drive: SkyDriveVault, own: ReadonlySet<string>): DeviceDrive {
  const shown = (path: string) => !isReports(path) || own.has(path);
  /** The folder itself may be seen, so that a device finds its own reports; it may not be moved, removed or filled. */
  const listed = (row: { path: string; kind: "file" | "folder" }) => shown(row.path) || (row.kind === "folder" && !row.path.includes("/"));
  const open = (raw: unknown) => {
    const path = normalizeVirtualPath(raw, false);
    if (!shown(path)) throw new SkyDriveError("NOT_FOUND", `Not available on this device: /${path}`, 404);
    return path;
  };
  const trashed = (id: string) => drive.listTrash().find((item) => item.id === id);
  return {
    list: (raw) => { const page = drive.list(raw); return { ...page, entries: page.entries.filter(listed) }; },
    read: (raw, options) => drive.read(open(raw), options),
    write: (raw, input) => drive.write(open(raw), input),
    mkdir: (raw) => drive.mkdir(open(raw)),
    move: (from, to) => drive.move(open(from), open(to)),
    remove: (raw, options) => drive.remove(open(raw), options),
    search: (query, options = {}) => drive.search(query, { ...options, maxResults: 100 }).filter(listed).slice(0, Math.min(Math.max(options.maxResults ?? 40, 1), 100)),
    versions: (raw) => drive.versions(open(raw)),
    restoreVersion: (raw, id, options) => drive.restoreVersion(open(raw), id, options),
    listTrash: () => drive.listTrash().filter((item) => shown(item.originalPath)),
    restoreTrash: (id, to) => {
      const item = trashed(id);
      if (item && !shown(item.originalPath)) throw new SkyDriveError("NOT_FOUND", "Not available on this device.", 404);
      return drive.restoreTrash(id, to === undefined || to === null || to === "" ? to : open(to));
    },
    manifest: () => { const all = drive.manifest(); return { ...all, entries: all.entries.filter(listed) }; },
    createShare: (raw, options) => drive.createShare(open(raw), options),
    listShares: () => drive.listShares().filter((share) => shown(share.path)),
    revokeShare: (id) => drive.revokeShare(id),
    summary: () => { const all = drive.summary(); return { ...all, recentFiles: all.recentFiles.filter(listed) }; },
  };
}
