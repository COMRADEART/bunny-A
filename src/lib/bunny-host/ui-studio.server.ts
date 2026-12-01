import type { HostDatabase } from "./persistence.server.ts";
import { cleanTitle, UI_STUDIO_LIMITS, type SettledVersion, type UiDesign, type UiStudioView, type UiVersion, type UiVersionMeta } from "./ui-studio.ts";

const MIGRATION = "bunny-a.ui-studio.v1";

export class UiStudioRefusal extends Error {}

type DesignRow = { id: string; title: string; project_id: string | null; local_only: number; created_at: number; updated_at: number };
type VersionRow = {
  id: string; design_id: string; n: number; instruction: string; base_version_id: string | null; html: string | null; html_sha256: string | null;
  problems: string; raw_reply: string | null; task_id: string | null; state: UiVersion["state"]; provider: string | null; model: string | null; created_at: number; finished_at: number | null;
};

const design = (row: DesignRow): UiDesign => ({ id: row.id, title: row.title, projectId: row.project_id, localOnly: row.local_only === 1, createdAt: row.created_at, updatedAt: row.updated_at });
const version = (row: VersionRow): UiVersion => {
  let problems: string[] = [];
  try { problems = JSON.parse(row.problems) as string[]; } catch { problems = ["Stored problems are unreadable."]; }
  return {
    id: row.id, designId: row.design_id, n: row.n, instruction: row.instruction, baseVersionId: row.base_version_id, html: row.html, htmlSha256: row.html_sha256,
    problems, rawReply: row.raw_reply, taskId: row.task_id, state: row.state, provider: row.provider, model: row.model, createdAt: row.created_at, finishedAt: row.finished_at,
  };
};
const meta = ({ html: _html, rawReply: _raw, ...rest }: UiVersion): UiVersionMeta => rest;

/**
 * UI Studio designs and their versions. Presentation data only: nothing here launches work, grants authority or
 * touches a Mission, Lotus memory or an approval. Generation tasks are submitted and settled by the Host actions.
 */
export class UiStudioStore {
  private readonly db: HostDatabase;
  constructor(db: HostDatabase) {
    this.db = db;
    db.db.exec(`CREATE TABLE IF NOT EXISTS ui_designs(id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT, local_only INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ui_versions(id TEXT PRIMARY KEY, design_id TEXT NOT NULL, n INTEGER NOT NULL, instruction TEXT NOT NULL, base_version_id TEXT, html TEXT, html_sha256 TEXT,
        problems TEXT NOT NULL, raw_reply TEXT, task_id TEXT, state TEXT NOT NULL, provider TEXT, model TEXT, created_at INTEGER NOT NULL, finished_at INTEGER);
      CREATE INDEX IF NOT EXISTS ui_versions_design ON ui_versions(design_id, n);`);
    db.db.prepare("INSERT OR IGNORE INTO migrations(key) VALUES (?)").run(MIGRATION);
  }

  design(id: string): UiDesign | null {
    const row = this.db.db.prepare("SELECT * FROM ui_designs WHERE id=?").get(id) as DesignRow | undefined;
    return row ? design(row) : null;
  }
  version(id: string): UiVersion | null {
    const row = this.db.db.prepare("SELECT * FROM ui_versions WHERE id=?").get(id) as VersionRow | undefined;
    return row ? version(row) : null;
  }
  private required(id: string): UiDesign {
    const found = this.design(id);
    if (!found) throw new UiStudioRefusal("That design no longer exists.");
    return found;
  }
  private touch(id: string, now: number) {
    this.db.db.prepare("UPDATE ui_designs SET updated_at=? WHERE id=?").run(now, id);
  }

  createDesign(input: { title: string; projectId: string | null; localOnly: boolean }, now: number): UiDesign {
    const count = (this.db.db.prepare("SELECT COUNT(*) AS n FROM ui_designs").get() as { n: number }).n;
    if (count >= UI_STUDIO_LIMITS.designs) throw new UiStudioRefusal(`UI Studio keeps at most ${UI_STUDIO_LIMITS.designs} designs; delete one first.`);
    const row: DesignRow = { id: crypto.randomUUID(), title: cleanTitle(input.title, ""), project_id: input.projectId, local_only: input.localOnly ? 1 : 0, created_at: now, updated_at: now };
    this.db.db.prepare("INSERT INTO ui_designs(id,title,project_id,local_only,created_at,updated_at) VALUES(?,?,?,?,?,?)")
      .run(row.id, row.title, row.project_id, row.local_only, row.created_at, row.updated_at);
    return design(row);
  }

  addVersion(designId: string, input: { instruction: string; baseVersionId: string | null }, now: number): UiVersion {
    this.required(designId);
    if (input.instruction.length > UI_STUDIO_LIMITS.instruction) throw new UiStudioRefusal(`Keep the description under ${UI_STUDIO_LIMITS.instruction} characters.`);
    const n = ((this.db.db.prepare("SELECT MAX(n) AS n FROM ui_versions WHERE design_id=?").get(designId) as { n: number | null }).n ?? 0) + 1;
    const id = crypto.randomUUID();
    this.db.db.prepare("INSERT INTO ui_versions(id,design_id,n,instruction,base_version_id,problems,state,created_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(id, designId, n, input.instruction, input.baseVersionId, "[]", "generating", now);
    // Keep version 1 (the original brief) and the newest ones.
    const ids = this.db.db.prepare("SELECT id FROM ui_versions WHERE design_id=? ORDER BY n").all(designId) as { id: string }[];
    for (const extra of ids.slice(1, Math.max(1, ids.length - (UI_STUDIO_LIMITS.versionsPerDesign - 1)))) this.db.db.prepare("DELETE FROM ui_versions WHERE id=?").run(extra.id);
    this.touch(designId, now);
    return this.version(id)!;
  }

  linkTask(versionId: string, taskId: string): void {
    this.db.db.prepare("UPDATE ui_versions SET task_id=? WHERE id=?").run(taskId, versionId);
  }

  settle(versionId: string, result: SettledVersion, now: number): UiVersion | null {
    const current = this.version(versionId);
    if (!current || !this.design(current.designId)) return null;
    this.db.db.prepare("UPDATE ui_versions SET state=?, html=?, html_sha256=?, problems=?, raw_reply=?, provider=?, model=?, finished_at=? WHERE id=?")
      .run(result.state, result.html, result.htmlSha256, JSON.stringify(result.problems), result.rawReply, result.provider, result.model, now, versionId);
    this.touch(current.designId, now);
    return this.version(versionId);
  }

  generating(): UiVersion[] {
    return (this.db.db.prepare("SELECT * FROM ui_versions WHERE state='generating' ORDER BY created_at").all() as VersionRow[]).map(version);
  }

  rename(id: string, title: string, now: number): UiDesign {
    this.required(id);
    this.db.db.prepare("UPDATE ui_designs SET title=?, updated_at=? WHERE id=?").run(cleanTitle(title, ""), now, id);
    return this.design(id)!;
  }

  setLocalOnly(id: string, localOnly: boolean, now: number): UiDesign {
    this.required(id);
    this.db.db.prepare("UPDATE ui_designs SET local_only=?, updated_at=? WHERE id=?").run(localOnly ? 1 : 0, now, id);
    return this.design(id)!;
  }

  deleteDesign(id: string): boolean {
    if (!this.design(id)) return false;
    this.db.db.prepare("DELETE FROM ui_versions WHERE design_id=?").run(id);
    this.db.db.prepare("DELETE FROM ui_designs WHERE id=?").run(id);
    return true;
  }

  view(): UiStudioView {
    const designs = (this.db.db.prepare("SELECT * FROM ui_designs ORDER BY updated_at DESC, created_at DESC").all() as DesignRow[]).map(design);
    return {
      designs: designs.map((d) => ({
        ...d,
        versions: (this.db.db.prepare("SELECT * FROM ui_versions WHERE design_id=? ORDER BY n").all(d.id) as VersionRow[]).map((row) => meta(version(row))),
      })),
    };
  }
}
