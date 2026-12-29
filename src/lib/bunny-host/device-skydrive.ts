import { normalizeVirtualPath, type HidePath, SkyDriveError, type SkyDriveVault } from "./skydrive.server.ts";

/** What a paired device may do with the shared drive. */
export type DeviceDrive = Pick<SkyDriveVault, "list" | "read" | "write" | "mkdir" | "move" | "remove" | "search" | "versions" | "restoreVersion" | "listTrash" | "restoreTrash"
  | "manifest" | "createShare" | "listShares" | "revokeShare" | "summary">;

/** Bunny saves the report of every SkyDive in the one folder, and the work on a goal, with the chat it grew out of, in the other. */
const REPORTS = "skydive", GOALS = "goals";
/** The top folder, compared the way the file system does it: it ignores case and folds look-alike letters (see `isReservedSegment` in skydrive.server.ts). */
const top = (path: string) => path.split("/")[0]!.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase().replace(/[. ]+$/, "");

/**
 * Owner decision of 2026-12-29: a device reads its own requests and the SkyDives it started itself. Their reports lie in
 * the shared drive, so the drive a device gets hides every file in the report folder but its own, and all goals, which
 * only the workstation starts. The rest of the drive is shared as before.
 * `own` holds the exact paths the Host saved for this device; another spelling of a path is not one of them.
 */
export function driveForDevice(drive: SkyDriveVault, own: ReadonlySet<string>): DeviceDrive {
  const shown = (path: string) => (top(path) !== REPORTS && top(path) !== GOALS) || own.has(path);
  /** The report folder itself may be seen, so that a device finds its own reports; it may not be moved, removed or filled. */
  const folder = (path: string) => top(path) === REPORTS && !path.includes("/");
  const hide: HidePath = (path, kind) => !shown(path) && !(kind === "folder" && folder(path));
  const listed = (row: { path: string; kind: "file" | "folder" }) => !hide(row.path, row.kind);
  const refuse = (path: string): never => { throw new SkyDriveError("NOT_FOUND", `Not available on this device: /${path}`, 404); };
  const open = (raw: unknown) => {
    const path = normalizeVirtualPath(raw, false);
    if (!shown(path)) refuse(path);
    return path;
  };
  const trashed = (id: string) => drive.listTrash().find((item) => item.id === id);
  return {
    list: (raw) => { const path = normalizeVirtualPath(raw, true); if (path && hide(path, "folder")) refuse(path); const page = drive.list(raw); return { ...page, entries: page.entries.filter(listed) }; },
    read: (raw, options) => drive.read(open(raw), options),
    write: (raw, input) => drive.write(open(raw), input),
    mkdir: (raw) => drive.mkdir(open(raw)),
    move: (from, to) => drive.move(open(from), open(to)),
    remove: (raw, options) => drive.remove(open(raw), options),
    search: (query, options = {}) => drive.search(query, { ...options, hide }),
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
    summary: () => drive.summary(hide),
  };
}
