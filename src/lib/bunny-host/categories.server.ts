import { randomUUID } from "node:crypto";
import { looksSecret } from "./intelligence.ts";
import type { HostDatabase } from "./persistence.server.ts";
import { clean, type SlotId } from "./personal-agents.ts";

/**
 * Categories the owner makes up: what belongs together, which agent does the work in it, and which notes of the shared
 * memory go with it. A category grants nothing. See docs/superpowers/specs/2026-12-26-categories-design.md.
 */
export interface Category { id: string; name: string; about: string; slot: SlotId | null }
/** `slot` left out keeps the agent as it is, null takes it away. */
export interface CategoryInput { name: string; about?: string; slot?: SlotId | null }

/** They are part of every question to the local model about where something belongs. */
export const MOST_CATEGORIES = 12;
const NAME = 40, ABOUT = 200;

function checked(input: CategoryInput): CategoryInput {
  const name = clean(input.name, NAME, "The name of a category");
  if (!name || name.toLowerCase() === "none") throw new Error("A category needs a name, for example: /category 3D for Gada: models and scenes in Blender");
  const about = input.about === undefined ? undefined : clean(input.about, ABOUT, "The description of a category");
  if (looksSecret(name) || looksSecret(about ?? "")) throw new Error("This looks like a credential. A category never stores credentials.");
  return { name, ...(about === undefined ? {} : { about }), ...(input.slot === undefined ? {} : { slot: input.slot }) };
}

/** "3D for Gada: models and scenes in Blender". Only an agent's own name is taken for an agent, so "Toys for kids" stays a name. */
export function readCategory(line: string, agents: readonly { slot: SlotId; names: readonly string[] }[]): CategoryInput {
  const text = line.trim().replace(/\s+/g, " "), colon = text.indexOf(":");
  const head = (colon < 0 ? text : text.slice(0, colon)).trim(), about = colon < 0 ? "" : text.slice(colon + 1).trim();
  const cut = head.toLowerCase().lastIndexOf(" for ");
  const agent = cut < 0 ? undefined : agents.find((row) => row.names.some((name) => name.toLowerCase() === head.slice(cut + 5).trim().toLowerCase()));
  return checked({ name: agent ? head.slice(0, cut) : head, ...(about ? { about } : {}), ...(agent ? { slot: agent.slot } : {}) });
}

export class CategoryStore {
  private host: HostDatabase;
  constructor(host: HostDatabase) {
    this.host = host;
    // `category_notes`: no row means nobody looked at the note yet, an empty category that none fits, "-" that the owner wants none.
    host.db.exec(`
      CREATE TABLE IF NOT EXISTS categories(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, about TEXT NOT NULL, slot INTEGER, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS category_notes(memory_id TEXT PRIMARY KEY, category_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS category_missions(mission_id TEXT PRIMARY KEY, category_id TEXT NOT NULL);`);
  }
  private get db() { return this.host.db; }

  list(): Category[] { return this.db.prepare("SELECT id,name,about,slot FROM categories ORDER BY created_at, name").all() as unknown as Category[]; }
  find(nameOrId: string): Category | null { return this.list().find((row) => row.id === nameOrId || row.name.toLowerCase() === nameOrId.trim().toLowerCase()) ?? null; }
  private require(nameOrId: string): Category {
    const found = this.find(nameOrId);
    if (!found) throw new Error(`There is no category "${nameOrId.trim().slice(0, NAME)}".`);
    return found;
  }

  /** A new category, or a change to the one with this name. Notes that fitted nowhere are looked at again. */
  save(raw: CategoryInput, now: number): Category {
    const input = checked(raw), old = this.find(input.name);
    if (!old && this.list().length >= MOST_CATEGORIES) throw new Error(`There is room for ${MOST_CATEGORIES} categories. Remove one first: /category forget <name>`);
    const next: Category = { id: old?.id ?? randomUUID(), name: old?.name ?? input.name, about: input.about ?? old?.about ?? "", slot: input.slot === undefined ? old?.slot ?? null : input.slot };
    this.db.prepare("INSERT INTO categories(id,name,about,slot,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET about=excluded.about,slot=excluded.slot").run(next.id, next.name, next.about, next.slot, now);
    this.db.prepare("DELETE FROM category_notes WHERE category_id=''").run();
    return next;
  }
  /** Its notes stay and are sorted again. */
  forget(nameOrId: string): Category {
    const gone = this.require(nameOrId);
    this.db.prepare("DELETE FROM category_notes WHERE category_id IN (?,'')").run(gone.id);
    this.db.prepare("DELETE FROM category_missions WHERE category_id=?").run(gone.id);
    this.db.prepare("DELETE FROM categories WHERE id=?").run(gone.id);
    return gone;
  }

  file(memoryId: string, category: string | null, byOwner = false): void {
    const id = category === null ? (byOwner ? "-" : "") : this.require(category).id;
    this.db.prepare("INSERT INTO category_notes(memory_id,category_id) VALUES(?,?) ON CONFLICT(memory_id) DO UPDATE SET category_id=excluded.category_id").run(memoryId, id);
  }
  /** Note to category, for the notes that have one. */
  notes(): Map<string, string> { return new Map((this.db.prepare("SELECT memory_id,category_id FROM category_notes WHERE category_id NOT IN ('','-')").all() as { memory_id: string; category_id: string }[]).map((row) => [row.memory_id, row.category_id])); }
  unsorted(memoryIds: readonly string[]): string[] {
    const seen = new Set((this.db.prepare("SELECT memory_id FROM category_notes").all() as { memory_id: string }[]).map((row) => row.memory_id));
    return memoryIds.filter((id) => !seen.has(id));
  }
  /** The note is gone. */
  release(memoryId: string): void { this.db.prepare("DELETE FROM category_notes WHERE memory_id=?").run(memoryId); }

  setMission(missionId: string, category: string): void {
    this.db.prepare("INSERT INTO category_missions(mission_id,category_id) VALUES(?,?) ON CONFLICT(mission_id) DO UPDATE SET category_id=excluded.category_id").run(missionId, this.require(category).id);
  }
  /** Mission to category, for those of these Missions that have one. */
  missions(ids: readonly string[]): Record<string, string> {
    const wanted = new Set(ids);
    return Object.fromEntries((this.db.prepare("SELECT mission_id,category_id FROM category_missions").all() as { mission_id: string; category_id: string }[]).filter((row) => wanted.has(row.mission_id)).map((row) => [row.mission_id, row.category_id]));
  }
  ofMission(missionId: string): Category | null {
    const row = this.db.prepare("SELECT category_id FROM category_missions WHERE mission_id=?").get(missionId) as { category_id: string } | undefined;
    return row ? this.find(row.category_id) : null;
  }
}
