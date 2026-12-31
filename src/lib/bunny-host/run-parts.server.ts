import type { DatabaseSync } from "node:sqlite";

/**
 * What every kind of long work is made of: goals, security rounds, SkyDives and research (`runs.server.ts`), persistent
 * tasks and the automations that start them (`ma4/task-runtime.server.ts`), and Missions (`bunny-missions/`). The rules
 * about doing a thing twice, stopping and waking are here once. What a kind adds is its own: who may start it, what it asks.
 */

/** All of it or nothing. Inside a transaction that is under way already it is a part of that one. */
export function atomically<R>(db: DatabaseSync, work: () => R): R {
  if (db.isTransaction) return work();
  db.exec("BEGIN IMMEDIATE");
  try { const result = work(); db.exec("COMMIT"); return result; }
  catch (error) { // A full disk makes SQLite take everything back by itself.
    if (db.isTransaction) try { db.exec("ROLLBACK"); } catch (rollback) { throw new AggregateError([error, rollback], "The change could not be saved, and not taken back either."); }
    throw error;
  }
}

/** What a step does to the world. */
export type StepEffect = "read_only" | "idempotent" | "irreversible";
export type ReceiptState = "started" | "succeeded" | "failed" | "interrupted" | "needs_verify" | "uncertain";
/**
 * The one rule for a step that was cut off, so that nobody knows how far it came: reading is done again, what can be looked
 * up or repeated without harm is looked up first, and everything else waits for the owner.
 */
export function cutOff(effect: StepEffect): ReceiptState { return effect === "read_only" ? "interrupted" : effect === "idempotent" ? "needs_verify" : "uncertain"; }

export type Receipt = { key: string; owner: string; stepId: string; category: StepEffect; state: ReceiptState; attempts: number; fence: number; receipt: string | null };
/**
 * A receipt for each step, written before the step has any effect. This is what keeps a thing from happening twice: a step
 * that started, succeeded or is uncertain never starts again. Only one that surely did nothing, or only read, may.
 */
export class Receipts {
  private readonly db: DatabaseSync;
  private readonly table: string;
  private readonly owner: string;
  private readonly refuse: (why: string) => Error;
  constructor(db: DatabaseSync, table = "run_steps", owner = "run_id", refuse: (why: string) => Error = (why) => new Error(why)) {
    this.db = db; this.table = table; this.owner = owner; this.refuse = refuse;
    db.exec(`CREATE TABLE IF NOT EXISTS ${table}(key TEXT PRIMARY KEY,${owner} TEXT NOT NULL,step_id TEXT NOT NULL,category TEXT NOT NULL,state TEXT NOT NULL,attempts INTEGER NOT NULL,fence INTEGER NOT NULL,started_at INTEGER,finished_at INTEGER,receipt TEXT);
      CREATE INDEX IF NOT EXISTS ${table}_${owner === "run_id" ? "run" : "task"} ON ${table}(${owner});`);
  }
  private select(where: string) { return this.db.prepare(`SELECT key,${this.owner} AS owner,step_id AS stepId,category,state,attempts,fence,receipt FROM ${this.table} WHERE ${where}`); }
  get(key: string): Receipt | null { return (this.select("key=?").get(key) as Receipt | undefined) ?? null; }
  of(owner: string): Receipt[] { return this.select(`${this.owner}=? ORDER BY key`).all(owner) as Receipt[]; }
  /** Throws when this step may not start. For work that is launched before its receipt can be written. */
  check(key: string): void {
    const before = this.get(key);
    if (before && !["failed", "interrupted", "needs_verify"].includes(before.state)) throw this.refuse(`Operation ${key} is already ${before.state}; it will not be started again.`);
    if (before?.state === "interrupted" && before.category === "irreversible") throw this.refuse(`Operation ${key} is irreversible and was interrupted; only the owner may resolve it.`);
  }
  start(step: { key: string; owner: string; stepId: string; category: StepEffect }, now: number, fence = 0): void {
    this.check(step.key);
    this.db.prepare(`INSERT INTO ${this.table}(key,${this.owner},step_id,category,state,attempts,fence,started_at,finished_at,receipt) VALUES(?,?,?,?,'started',1,?,?,NULL,NULL) ON CONFLICT(key) DO UPDATE SET category=excluded.category,state='started',attempts=attempts+1,fence=excluded.fence,started_at=excluded.started_at,finished_at=NULL,receipt=NULL`)
      .run(step.key, step.owner, step.stepId, step.category, fence, now);
  }
  end(key: string, state: ReceiptState, now: number, receipt: string | null = null): void {
    if (!this.get(key)) throw this.refuse(`Operation ${key} was never started.`);
    this.db.prepare(`UPDATE ${this.table} SET state=?,finished_at=?,receipt=COALESCE(?,receipt) WHERE key=?`).run(state, now, receipt, key);
  }
}

export type Worker = { abort: AbortController; done: Promise<void> };
/** Who is at work now. To stop means: the signal ends, and one waits until the work has really ended. */
export class Workers<X extends object = object> extends Map<string, Worker & X> {
  /** The entry stands before the work begins, which may end at once. `after` comes when the entry is gone. */
  begin(id: string, more: X, work: (worker: Worker & X) => Promise<void>, after: () => void): void {
    const worker: Worker & X = { ...more, abort: new AbortController(), done: Promise.resolve() };
    this.set(id, worker);
    worker.done = (async () => { try { await work(worker); } finally { this.delete(id); after(); } })();
  }
  async halt(id: string, reason?: unknown): Promise<void> { const worker = this.get(id); worker?.abort.abort(reason); await worker?.done; }
  haltAll(reason?: unknown): Promise<unknown> { for (const { abort } of this.values()) abort.abort(reason); return this.ended(); }
  ended(): Promise<unknown> { return Promise.allSettled([...this.values()].map(({ done }) => done)); }
}

/** Calls for a look at what to do next. Many calls are one look; one that comes during a look makes exactly one more. */
export class Wakes {
  private readonly look: (key: string) => void;
  private readonly called = new Map<string, ReturnType<typeof setImmediate>>();
  private readonly looking = new Set<string>();
  private readonly again = new Set<string>();
  private closed = false;
  constructor(look: (key: string) => void) { this.look = look; }
  /** A look is called for and has not begun. */
  get waiting(): boolean { return this.called.size > 0; }
  call(key = ""): void {
    if (this.closed || this.called.has(key)) return;
    this.called.set(key, setImmediate(() => { this.called.delete(key); this.look(key); }));
  }
  /** Never two looks for the same at once. */
  async alone(key: string, work: () => Promise<void>): Promise<void> {
    if (this.looking.has(key)) { this.again.add(key); return; }
    this.looking.add(key);
    try { await work(); } finally { this.looking.delete(key); if (this.again.delete(key)) this.call(key); }
  }
  drop(key: string): void { this.again.delete(key); clearImmediate(this.called.get(key)); this.called.delete(key); }
  close(): void { this.closed = true; for (const handle of this.called.values()) clearImmediate(handle); this.called.clear(); }
}
