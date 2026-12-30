import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { RootIdentity } from "./project-types.ts";

const MACOS_SYSTEM_ROOT_LINKS = new Set(["/var", "/tmp", "/etc"]);

/** Reject path grammars that cannot be safely represented by the local Host contract. */
export function regularPath(path: string): string {
  if (
    typeof path !== "string" ||
    !path ||
    path.length > 4096 ||
    [...path].some((char) => char.charCodeAt(0) < 32)
  )
    throw new Error("Invalid workspace path.");
  if (
    process.platform === "win32" &&
    (/^[\\/]{2}/.test(path) ||
      path.slice(2).includes(":") ||
      /(^|[\\/])(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|[\\/]|$)/i.test(path) ||
      path.split(/[\\/]/).some((part) => /[. ]$/.test(part) && part !== "." && part !== ".."))
  )
    throw new Error("UNC, device, alternate stream and ambiguous Windows paths are unsupported.");
  let full = resolve(path);
  if (process.platform === "darwin") {
    for (const prefix of MACOS_SYSTEM_ROOT_LINKS) {
      if (full === prefix || full.startsWith(`${prefix}/`)) {
        full = `/private${full}`;
        break;
      }
    }
  }
  return full;
}
export function noLinks(path: string): string {
  const full = regularPath(path);
  for (let folder = full; ; folder = dirname(folder)) {
    if (existsSync(folder) && lstatSync(folder).isSymbolicLink())
      throw new Error("Workspace symlinks and junctions are not permitted.");
    if (dirname(folder) === folder) break;
  }
  return full;
}
export function fileIdentity(path: string): string {
  noLinks(path);
  const info = statSync(path, { bigint: true });
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}
/**
 * Whether two identities ("disk:number:birth time") name the same file or folder. macOS and Linux may give a disk another
 * number after every restart, so there the file's own number and its birth time decide. On Windows the disk number is
 * the serial number of the volume and stays. Without a birth time (FAT, exFAT) nothing tells two disks apart but that number.
 */
export function sameIdentity(one: string | null | undefined, other: string | null | undefined): boolean {
  if (!one || !other) return false;
  if (one === other) return true;
  if (process.platform === "win32") return false;
  const own = (identity: string) => /^\d+:([1-9]\d*:[1-9]\d*(?:\.\d+)?)$/.exec(identity)?.[1];
  return !!own(one) && own(one) === own(other);
}
export function inspectRoot(path: string): RootIdentity {
  const full = noLinks(path);
  if (!statSync(full).isDirectory())
    throw new Error("Project root must be an accessible directory.");
  const root = realpathSync.native(full);
  noLinks(root);
  return { path: root, identity: fileIdentity(root) };
}
export function contained(root: string, path: string): boolean {
  const rel = relative(regularPath(root), regularPath(path));
  return (
    rel === "" ||
    (rel !== ".." &&
      !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) &&
      !isAbsolute(rel))
  );
}
export function validateIdentity(ref: RootIdentity): void {
  const current = inspectRoot(ref.path);
  if (!sameIdentity(current.identity, ref.identity))
    throw new Error("CONTEXT_CHANGED: directory identity changed; relink and review access.");
}
