import type { HostDatabase } from "./persistence.server.ts";
import {
  LOTUS_LAYERS,
  LOTUS_LIMITS,
  LOTUS_SCHEMA,
  admit,
  canPromote,
  memoryHash,
  ownersWords,
  rank,
  summarize,
  type LotusExport,
  type LotusInput,
  type LotusLayer,
  type LotusMemory,
  type LotusScope,
} from "./lotus.ts";
import { clean } from "./personal-agents.ts";
import { looksSecret, speaksOfSecret } from "./intelligence.ts";

type Row = {
  id: string;
  scope: string;
  layer: string;
  key: string;
  value: string;
  trust: string;
  provenance: string;
  sources: string;
  revision: number;
  created_at: number;
  updated_at: number;
  local_only?: number;
  said_at?: number;
};

const toMemory = (row: Row): LotusMemory => ({
  id: row.id,
  scope: row.scope as LotusScope,
  layer: row.layer as LotusLayer,
  key: row.key,
  value: row.value,
  trust: row.trust as LotusMemory["trust"],
  provenance: row.provenance,
  sources: (() => {
    try {
      const parsed = JSON.parse(row.sources);
      return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  })(),
  ...(row.local_only ? { localOnly: true as const } : {}),
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  ...(row.said_at ? { saidAt: row.said_at } : {}),
});

const SUMMARY = "host:summary";

/**
 * M-A-3 T13.3 Gate C: Lotus memory on the Host's SQLite file (additive tables, created by their owner). Every read takes
 * an explicit list of scopes; deciding which scopes a caller may read is the Host's job, never the model's. Every change
 * keeps a revision row so corrections and summaries stay versioned until the memory itself is forgotten.
 */
const LOCAL_NOTES = "bunny-a.lotus.local-notes.v1";
export class LotusStore {
  host: HostDatabase;
  constructor(host: HostDatabase) {
    this.host = host;
    host.db.exec(`
      CREATE TABLE IF NOT EXISTS lotus_memories(id TEXT PRIMARY KEY, scope TEXT NOT NULL, layer TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, trust TEXT NOT NULL, provenance TEXT NOT NULL, sources TEXT NOT NULL, hash TEXT NOT NULL, revision INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS lotus_revisions(memory_id TEXT NOT NULL, revision INTEGER NOT NULL, layer TEXT NOT NULL, value TEXT NOT NULL, trust TEXT NOT NULL, provenance TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(memory_id, revision));
      CREATE INDEX IF NOT EXISTS lotus_scope_layer ON lotus_memories(scope, layer, updated_at);
      CREATE INDEX IF NOT EXISTS lotus_hash ON lotus_memories(scope, layer, hash);
      CREATE TABLE IF NOT EXISTS lotus_vectors(memory_id TEXT PRIMARY KEY, hash TEXT NOT NULL, vector BLOB NOT NULL);
      INSERT OR IGNORE INTO migrations(key) VALUES('${LOTUS_SCHEMA}');`);
    if (!(host.db.prepare("PRAGMA table_info(lotus_memories)").all() as { name: string }[]).some((column) => column.name === "local_only"))
      host.db.exec("ALTER TABLE lotus_memories ADD COLUMN local_only INTEGER NOT NULL DEFAULT 0");
    if (!(host.db.prepare("PRAGMA table_info(lotus_memories)").all() as { name: string }[]).some((column) => column.name === "said_at")) host.transaction(() => {
      host.db.exec("ALTER TABLE lotus_memories ADD COLUMN said_at INTEGER NOT NULL DEFAULT 0");
      // A changed or moved note: the day its present words first stood there.
      host.db.exec("UPDATE lotus_memories SET said_at=coalesce(CASE WHEN revision>1 THEN (SELECT min(at) FROM lotus_revisions r WHERE r.memory_id=lotus_memories.id AND r.revision>coalesce((SELECT max(revision) FROM lotus_revisions o WHERE o.memory_id=lotus_memories.id AND o.value<>lotus_memories.value),0)) END, updated_at)");
    });
    // Once: notes about a password from before the mark existed get it too. The owner can still take it away.
    if (!host.db.prepare("SELECT 1 FROM migrations WHERE key=?").get(LOCAL_NOTES)) host.transaction(() => {
      for (const row of host.db.prepare("SELECT id, key, value FROM lotus_memories WHERE scope='shared' AND local_only=0").all() as { id: string; key: string; value: string }[])
        if (speaksOfSecret(`${row.key} ${row.value}`)) host.db.prepare("UPDATE lotus_memories SET local_only=1 WHERE id=?").run(row.id);
      host.db.prepare("INSERT INTO migrations(key) VALUES(?)").run(LOCAL_NOTES);
    });
  }
  get db() { return this.host.db; }

  get(id: string): LotusMemory | null {
    const row = this.db.prepare("SELECT * FROM lotus_memories WHERE id=?").get(id) as Row | undefined;
    return row ? toMemory(row) : null;
  }

  /** Stores a memory, or refreshes the identical one already in that scope and layer. Returns where it actually sits. */
  write(raw: LotusInput, now: number): { memory: LotusMemory; duplicate: boolean } {
    const input = admit(raw);
    const hash = memoryHash(input.key, input.value);
    const existing = this.db.prepare("SELECT * FROM lotus_memories WHERE scope=? AND layer=? AND hash=?").get(input.scope, input.layer, hash) as Row | undefined;
    if (existing) {
      // Saying it again can add the mark, never take it away.
      // The day of the owner's words moves only when the owner says them again.
      const said = ownersWords(existing) && !ownersWords(input) ? 0 : (input.saidAt ?? now);
      this.db.prepare("UPDATE lotus_memories SET updated_at=?, said_at=max(said_at,?), local_only=max(local_only,?) WHERE id=?").run(now, said, input.localOnly ? 1 : 0, existing.id);
      // Now the owner says it too: from here on it is the owner's.
      if (ownersWords(input) && !ownersWords(existing))
        return { memory: this.revise(this.require(existing.id), { trust: "user", provenance: input.provenance }, now), duplicate: true };
      return { memory: this.require(existing.id), duplicate: true };
    }
    if (input.scope === "shared" && this.count("shared") >= LOTUS_LIMITS.shared) throw new Error("The shared memory is full. Forget something first.");
    const memory: LotusMemory = { id: crypto.randomUUID(), ...input, sources: input.sources ?? [], revision: 1, createdAt: now, updatedAt: now, saidAt: input.saidAt ?? now };
    this.insert(memory, hash);
    this.trim(memory.scope, memory.layer);
    return { memory, duplicate: false };
  }

  /** Stores several memories together: every input is admitted before anything is written, then all are written or none. */
  writeAll(raws: LotusInput[], now: number): { memory: LotusMemory; duplicate: boolean }[] {
    for (const raw of raws) admit(raw);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const written = raws.map((raw) => this.write(raw, now));
      this.db.exec("COMMIT");
      return written;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The user's correction replaces the value, becomes user-trusted and wins over any inference with the same name. */
  correct(id: string, value: unknown, now: number): LotusMemory {
    const current = this.require(id);
    const text = clean(value, LOTUS_LIMITS.value, "Memory");
    if (!text) throw new Error("A corrected memory needs a value.");
    if (looksSecret(text)) throw new Error("This looks like a credential. Lotus memory never stores credentials.");
    if (current.scope === "shared" && speaksOfSecret(text)) this.setLocalOnly(id, true);
    return this.revise(this.require(id), { value: text, trust: "user", provenance: "user:correction" }, now);
  }

  promote(id: string, to: LotusLayer, actor: "user" | "host", now: number): LotusMemory {
    const current = this.require(id);
    if (!canPromote(current, to, actor))
      throw new Error("Only you can raise a model's note or outside text into lasting memory.");
    return this.revise(current, { layer: to }, now);
  }

  setLocalOnly(id: string, localOnly: boolean): LotusMemory {
    if (this.require(id).scope !== "shared") throw new Error("Only an entry in the shared memory can be marked to stay on this Mac.");
    this.db.prepare("UPDATE lotus_memories SET local_only=? WHERE id=?").run(localOnly ? 1 : 0, id);
    return this.require(id);
  }

  /** Once: what the owner wrote for one Agent becomes shared. An Agent's own guesses and its conversation summary stay with it. */
  shareOwnerNotes(): number {
    const key = "bunny-a.lotus.shared-notes.v1";
    if (this.db.prepare("SELECT 1 FROM migrations WHERE key=?").get(key)) return 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.db.prepare("SELECT id, hash FROM lotus_memories WHERE scope LIKE 'agent:%' AND trust='user' AND layer='central' AND provenance<>? ORDER BY updated_at DESC, id").all(SUMMARY) as { id: string; hash: string }[];
      const seen = new Set<string>();
      for (const row of rows) {
        if (seen.has(row.hash)) this.forget(row.id);
        else this.db.prepare("UPDATE lotus_memories SET scope='shared' WHERE id=?").run(row.id);
        seen.add(row.hash);
      }
      this.db.prepare("INSERT INTO migrations(key) VALUES(?)").run(key);
      this.db.exec("COMMIT");
      return seen.size;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** The stored vectors of these entries, by id, only where the entry still says what the vector was made from. */
  vectors(scope: LotusScope): Map<string, Float32Array> {
    const rows = this.db.prepare("SELECT v.memory_id id, v.vector FROM lotus_vectors v JOIN lotus_memories m ON m.id=v.memory_id AND m.hash=v.hash WHERE m.scope=?").all(scope) as { id: string; vector: Uint8Array }[];
    return new Map(rows.map((row) => [row.id, new Float32Array(row.vector.slice().buffer)]));
  }
  saveVector(memory: LotusMemory, vector: Float32Array) {
    // The entry may have been corrected or forgotten while its vector was made.
    const hash = memoryHash(memory.key, memory.value);
    this.db.prepare("INSERT OR REPLACE INTO lotus_vectors(memory_id,hash,vector) SELECT id,hash,? FROM lotus_memories WHERE id=? AND hash=?").run(new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength), memory.id, hash);
  }
  count(scope: LotusScope): number {
    return (this.db.prepare("SELECT count(*) n FROM lotus_memories WHERE scope=?").get(scope) as { n: number }).n;
  }

  forget(id: string): boolean {
    this.db.prepare("DELETE FROM lotus_vectors WHERE memory_id=?").run(id);
    this.db.prepare("DELETE FROM lotus_revisions WHERE memory_id=?").run(id);
    return Number(this.db.prepare("DELETE FROM lotus_memories WHERE id=?").run(id).changes) > 0;
  }

  list(scopes: readonly LotusScope[], layers: readonly LotusLayer[] = LOTUS_LAYERS): LotusMemory[] {
    if (!scopes.length || !layers.length) return [];
    const rows = this.db
      .prepare(`SELECT * FROM lotus_memories WHERE scope IN (${scopes.map(() => "?").join(",")}) AND layer IN (${layers.map(() => "?").join(",")}) ORDER BY updated_at DESC, id`)
      .all(...scopes, ...layers) as Row[];
    return rows.map(toMemory);
  }

  revisions(id: string): { revision: number; layer: LotusLayer; value: string; trust: string; provenance: string; at: number }[] {
    return this.db.prepare("SELECT revision,layer,value,trust,provenance,at FROM lotus_revisions WHERE memory_id=? ORDER BY revision").all(id) as never;
  }

  /** The stem: ranked memories from the given (already authorized) scopes only. */
  retrieve(scopes: readonly LotusScope[], query: string, now: number, limit: number = LOTUS_LIMITS.retrieve): LotusMemory[] {
    return rank(this.list(scopes), query, now, limit);
  }

  export(scope: LotusScope, now: number): LotusExport {
    return { schema: LOTUS_SCHEMA, scope, exportedAt: now, memories: this.list([scope]) };
  }

  /** Session compaction: folds `sources` into the scope's versioned summary under `key`, then drops the folded buds. */
  compact(scope: LotusScope, key: string, sources: readonly LotusMemory[], now: number): LotusMemory | null {
    if (!sources.length) return null;
    const row = this.db.prepare("SELECT * FROM lotus_memories WHERE scope=? AND key=? AND provenance=?").get(scope, key, SUMMARY) as Row | undefined;
    const previous = row ? toMemory(row) : null;
    const next = summarize(scope, key, sources, previous);
    const safe = looksSecret(next.value) ? { ...next, value: "[a folded entry looked like a credential and was left out]" } : next;
    let memory: LotusMemory;
    if (previous) memory = this.revise(previous, { value: safe.value, trust: safe.trust, sources: safe.sources, provenance: SUMMARY }, now);
    else {
      memory = { id: crypto.randomUUID(), ...safe, revision: 1, createdAt: now, updatedAt: now, saidAt: now };
      this.insert(memory, memoryHash(memory.key, memory.value));
    }
    for (const source of sources) if (source.layer === "bud" && source.id !== memory.id) this.forget(source.id);
    return memory;
  }

  /** Retention: outer petals older than the TTL are dropped (summaries stay), then every layer is held to its cap. */
  prune(now: number): number {
    const old = Number(
      this.db.prepare("DELETE FROM lotus_memories WHERE layer='outer' AND provenance<>? AND updated_at<?").run(SUMMARY, now - LOTUS_LIMITS.outerTtlMs).changes,
    );
    this.db.exec("DELETE FROM lotus_revisions WHERE memory_id NOT IN (SELECT id FROM lotus_memories); DELETE FROM lotus_vectors WHERE memory_id NOT IN (SELECT id FROM lotus_memories)");
    let trimmed = 0;
    const pairs = this.db.prepare("SELECT DISTINCT scope, layer FROM lotus_memories").all() as { scope: string; layer: string }[];
    for (const pair of pairs) trimmed += this.trim(pair.scope as LotusScope, pair.layer as LotusLayer);
    return old + trimmed;
  }

  private require(id: string): LotusMemory {
    const memory = this.get(id);
    if (!memory) throw new Error("That memory no longer exists.");
    return memory;
  }

  private insert(memory: LotusMemory, hash: string) {
    this.db
      .prepare("INSERT INTO lotus_memories(id,scope,layer,key,value,trust,provenance,sources,hash,revision,created_at,updated_at,local_only,said_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(memory.id, memory.scope, memory.layer, memory.key, memory.value, memory.trust, memory.provenance, JSON.stringify(memory.sources), hash, memory.revision, memory.createdAt, memory.updatedAt, memory.localOnly ? 1 : 0, memory.saidAt ?? memory.updatedAt);
    this.db
      .prepare("INSERT INTO lotus_revisions(memory_id,revision,layer,value,trust,provenance,at) VALUES(?,?,?,?,?,?,?)")
      .run(memory.id, memory.revision, memory.layer, memory.value, memory.trust, memory.provenance, memory.updatedAt);
  }

  private revise(current: LotusMemory, patch: Partial<Pick<LotusMemory, "layer" | "value" | "trust" | "provenance" | "sources">>, now: number): LotusMemory {
    const next: LotusMemory = { ...current, ...patch, revision: current.revision + 1, updatedAt: now, saidAt: patch.value === undefined ? (current.saidAt ?? current.updatedAt) : now };
    this.db
      .prepare("UPDATE lotus_memories SET layer=?,value=?,trust=?,provenance=?,sources=?,hash=?,revision=?,updated_at=?,said_at=? WHERE id=?")
      .run(next.layer, next.value, next.trust, next.provenance, JSON.stringify(next.sources), memoryHash(next.key, next.value), next.revision, now, next.saidAt!, next.id);
    this.db
      .prepare("INSERT INTO lotus_revisions(memory_id,revision,layer,value,trust,provenance,at) VALUES(?,?,?,?,?,?,?)")
      .run(next.id, next.revision, next.layer, next.value, next.trust, next.provenance, now);
    this.trim(next.scope, next.layer);
    return next;
  }

  private trim(scope: LotusScope, layer: LotusLayer): number {
    if (scope === "shared") return 0;
    const removed = this.db
      .prepare("SELECT id FROM lotus_memories WHERE scope=? AND layer=? ORDER BY updated_at DESC, id LIMIT -1 OFFSET ?")
      .all(scope, layer, LOTUS_LIMITS.perLayer[layer]) as { id: string }[];
    for (const row of removed) this.forget(row.id);
    return removed.length;
  }
}
