import { rmSync } from "node:fs";
import { sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

const opened: { path: string; db: DatabaseSync }[] = [];
/** A database file of a test. Windows deletes no folder in which one is open, so `removeFolder` closes it first. */
export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  opened.push({ path, db });
  return db;
}
export function removeFolder(dir: string): void {
  for (const one of opened) if (one.path.startsWith(dir + sep) && one.db.isOpen) one.db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
