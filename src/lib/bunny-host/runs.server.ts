import { copyFileSync, existsSync, readFileSync, renameSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { passingFault } from "./faults.ts";

/**
 * The one engine under all long work: goals, security rounds, SkyDives and research. A kind of work is a recipe, which
 * says what to do; everything around that is the same for all and is here:
 *
 * - Storage: one row for each run in Bunny's database, every change of its state in a list that only grows, and a
 *   receipt for each step, written before the step has any effect.
 * - States and the changes allowed between them. A change that is not allowed is an error, never saved.
 * - The queue: how many runs of a kind work at once, the longest waiting first.
 * - Stop: the run's signal ends, and Stop returns when the work has really ended.
 * - A restart of the Host: a run goes on, or says that it was interrupted, as its recipe says. A step with an effect that
 *   cannot be taken back, and that may have happened already, is never done again by itself.
 * - Before "completed" the recipe's own check looks at the result.
 */
export const RUN_STATES = ["planned", "queued", "running", "paused", "completed", "failed", "stopped", "interrupted"] as const;
export type RunState = (typeof RUN_STATES)[number];
const NEXT: Record<RunState, readonly RunState[]> = {
  planned: ["queued", "running", "stopped"],
  queued: ["running", "paused", "stopped", "interrupted"],
  running: ["queued", "paused", "completed", "failed", "stopped", "interrupted"],
  paused: ["queued", "stopped"],
  // The owner may continue finished work.
  completed: ["queued"], failed: ["queued"], stopped: ["queued"], interrupted: ["queued"],
};
export const FINISHED: readonly RunState[] = ["completed", "failed", "stopped", "interrupted"];

/** What a step does to the world. It decides what happens when nobody knows whether it was finished. */
export type StepEffect = "read_only" | "idempotent" | "irreversible";
export class UncertainStep extends Error {
  constructor(key: string) { super(`Bunny was interrupted during "${key}" and cannot know whether it happened. Look at the result, then decide.`); }
}

export interface RunRecord { id: string; status: string; createdAt: number }
export interface Work { signal: AbortSignal; /** Does something once: a step that has its receipt gives back its result, also after a restart. */ step<R>(key: string, effect: StepEffect, work: () => Promise<R> | R): Promise<R> }
export interface Recipe<T extends RunRecord> {
  kind: string;
  /** The state behind each status this kind of work has. */
  states: Readonly<Record<string, RunState>>;
  atOnce: number;
  /** So many runs are kept; older ones go when they are finished. Infinity keeps them all. */
  kept: number;
  /** The Host was restarted while this run worked or waited. Left as it is, it goes on; or it gets an ended status here. */
  restart(record: T): void;
  work(record: T, run: Work): Promise<void>;
  /** The work threw, and nobody had stopped it. Sets the status that follows. */
  failed(record: T, error: unknown): void;
  /** What is wrong with a result that calls itself completed, or null. */
  check(record: T): string | null;
  /** It ended by itself, and that is saved. */
  ended?(record: T): void;
  /** No run of this kind works or waits any more. */
  idle?(): void;
  /** A finished run is removed. */
  removed?(record: T): void;
  /** Whether a stored record still has the form this version expects. */
  valid(record: T): boolean;
}

export class RunStore {
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, record TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_kind ON runs(kind, created_at);
      CREATE TABLE IF NOT EXISTS run_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, from_state TEXT, to_state TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS run_changes_run ON run_changes(run_id, seq);
      CREATE TABLE IF NOT EXISTS run_steps(run_id TEXT NOT NULL, key TEXT NOT NULL, effect TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL, result TEXT, at INTEGER NOT NULL, PRIMARY KEY(run_id, key));
      CREATE TABLE IF NOT EXISTS run_imports(kind TEXT PRIMARY KEY, at INTEGER NOT NULL);`);
  }
  /** All of it or nothing. Also inside a transaction that is under way already. */
  all<R>(work: () => R): R {
    if (this.db.isTransaction) return work();
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = work(); this.db.exec("COMMIT"); return result; }
    catch (error) { if (this.db.isTransaction) this.db.exec("ROLLBACK"); throw error; }
  }
  rows(kind: string) { return this.db.prepare("SELECT id, state, record FROM runs WHERE kind=? ORDER BY created_at DESC, rowid DESC").all(kind) as { id: string; state: RunState; record: string }[]; }
  changes(id: string) { return this.db.prepare("SELECT from_state AS 'from', to_state AS 'to', at FROM run_changes WHERE run_id=? ORDER BY seq").all(id) as { from: RunState | null; to: RunState; at: number }[]; }
  steps(id: string) { return this.db.prepare("SELECT key, effect, state, attempts FROM run_steps WHERE run_id=? ORDER BY rowid").all(id) as { key: string; effect: StepEffect; state: "started" | "done" | "failed"; attempts: number }[]; }
  save(kind: string, record: RunRecord, from: RunState | null, to: RunState): void {
    const now = Date.now();
    this.all(() => {
      this.db.prepare("INSERT INTO runs(id, kind, state, created_at, changed_at, record) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state, changed_at=excluded.changed_at, record=excluded.record")
        .run(record.id, kind, to, record.createdAt, now, JSON.stringify(record));
      if (from !== to) this.db.prepare("INSERT INTO run_changes(run_id, from_state, to_state, at) VALUES(?,?,?,?)").run(record.id, from, to, now);
    });
  }
  remove(id: string): void { this.all(() => { for (const [table, column] of [["runs", "id"], ["run_changes", "run_id"], ["run_steps", "run_id"]]) this.db.prepare(`DELETE FROM ${table} WHERE ${column}=?`).run(id); }); }
  step(id: string, key: string) { return this.db.prepare("SELECT effect, state, result FROM run_steps WHERE run_id=? AND key=?").get(id, key) as { effect: StepEffect; state: string; result: string | null } | undefined; }
  begin(id: string, key: string, effect: StepEffect): void {
    this.db.prepare("INSERT INTO run_steps(run_id, key, effect, state, attempts, result, at) VALUES(?,?,?,'started',1,NULL,?) ON CONFLICT(run_id, key) DO UPDATE SET state='started', attempts=attempts+1, at=excluded.at").run(id, key, effect, Date.now());
  }
  finish(id: string, key: string, state: "done" | "failed", result: string | null): void { this.db.prepare("UPDATE run_steps SET state=?, result=?, at=? WHERE run_id=? AND key=?").run(state, result, Date.now(), id, key); }
  /** Work saved before this engine is taken over once. Its old place stays as it was, or is renamed by the caller. */
  importOnce(kind: string, read: () => void): void {
    if (this.db.prepare("SELECT 1 FROM run_imports WHERE kind=?").get(kind)) return;
    this.all(() => { read(); this.db.prepare("INSERT INTO run_imports(kind, at) VALUES(?,?)").run(kind, Date.now()); });
  }
}

/** All runs of one kind. The records are the live ones: a recipe changes them and calls `save`. */
export class Runs<T extends RunRecord> {
  readonly store: RunStore;
  private readonly recipe: Recipe<T>;
  private records: T[] = [];
  private readonly saved = new Map<string, RunState>();
  private readonly working = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private closing = false;

  constructor(store: RunStore, recipe: Recipe<T>) {
    this.store = store;
    this.recipe = recipe;
    this.load();
  }

  private load(): void {
    for (const row of this.store.rows(this.recipe.kind)) {
      let record: T | null = null;
      try { record = JSON.parse(row.record) as T; if (!this.recipe.valid(record)) record = null; } catch { /* left out, and kept in its row */ }
      if (!record) { console.error(`A saved ${this.recipe.kind} (${row.id}) could not be read and is left out.`); continue; }
      this.records.push(record);
      this.saved.set(record.id, row.state);
    }
    for (const record of this.records) if (this.state(record) === "running" || this.state(record) === "queued") {
      this.recipe.restart(record);
      // Read well, only not written: a full disk is no reason to forget it.
      try { this.save(record); } catch (error) { if (!passingFault(error)) throw error; }
    }
  }
  /** Takes over what an older Bunny kept in a file of its own. `read` gives its records, the newest first. */
  importFile(file: string, read: (parsed: Record<string, unknown>) => { records: T[]; more?: () => void }): void {
    if (!existsSync(file)) return;
    const damaged = () => { let at = Date.now(); while (existsSync(`${file}.damaged-${at}`)) at++; return `${file}.damaged-${at}`; };
    let found: ReturnType<typeof read>, given = 0;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      found = read(parsed);
      given = found.records.length;
    } catch (error) {
      if (passingFault(error)) throw error;
      renameSync(file, damaged()); // kept for recovery, never overwritten
      return;
    }
    const good = found.records.filter((record) => { try { return !!record && typeof record.id === "string" && !!this.recipe.states[record.status] && this.recipe.valid(record); } catch { return false; } });
    this.store.all(() => {
      for (const record of [...good].reverse()) if (!this.saved.has(record.id)) this.store.save(this.recipe.kind, record, null, this.state(record));
      found.more?.();
    });
    if (good.length < given) copyFileSync(file, damaged());
    renameSync(file, `${file}.imported`);
    this.records = []; this.saved.clear();
    this.load();
  }

  state(record: T): RunState {
    const state = this.recipe.states[record.status];
    if (!state) throw new Error(`"${record.status}" is no status of a ${this.recipe.kind}.`);
    return state;
  }
  list(): readonly T[] { return this.records; }
  get(id: string): T | null { return this.records.find((record) => record.id === id) ?? null; }
  /** Whether it is at work now. */
  isWorking(id?: string): boolean { return id === undefined ? this.working.size > 0 : this.working.has(id); }

  save(record: T): void {
    const from = this.saved.get(record.id) ?? null, to = this.state(record);
    if (from && from !== to && !NEXT[from].includes(to)) throw new Error(`A ${this.recipe.kind} that is ${from} cannot become ${to}.`);
    this.store.save(this.recipe.kind, record, from, to);
    this.saved.set(record.id, to);
  }
  /** Changes a record and saves it, or leaves it as it was. */
  change(record: T, to: Partial<T>): T {
    const before = { ...record };
    Object.assign(record, to);
    try { this.save(record); } catch (error) { Object.assign(record, before); throw error; }
    return record;
  }
  add(record: T): T {
    this.save(record);
    this.records.unshift(record);
    for (const old of this.records.slice(this.recipe.kept)) if (FINISHED.includes(this.state(old))) {
      this.records.splice(this.records.indexOf(old), 1);
      this.saved.delete(old.id);
      this.store.remove(old.id);
      this.recipe.removed?.(old);
    }
    this.next();
    return record;
  }
  /** Ends the work on a run, whose new status is set already, and waits for it. */
  async halt(id: string, reason?: Error): Promise<void> {
    const at = this.working.get(id);
    at?.controller.abort(reason);
    await at?.done;
  }
  async close(patience = Infinity): Promise<void> {
    this.closing = true;
    for (const { controller } of this.working.values()) controller.abort(new Error("Bunny is closing."));
    const all = Promise.allSettled([...this.working.values()].map(({ done }) => done));
    let late: ReturnType<typeof setTimeout> | undefined;
    await (patience === Infinity ? all : Promise.race([all, new Promise((done) => { late = setTimeout(done, patience); })]));
    clearTimeout(late);
  }

  /** Puts the next runs to work, first those a restart interrupted. The Host calls it once it is ready. */
  next(): void {
    if (this.closing) return;
    const oldest = [...this.records].reverse().filter((record) => !this.working.has(record.id));
    const waiting = [...oldest.filter((record) => this.state(record) === "running"), ...oldest.filter((record) => this.state(record) === "queued")];
    for (const record of waiting) { if (this.working.size >= this.recipe.atOnce) return; this.begin(record); }
  }
  private begin(record: T): void {
    const controller = new AbortController(), { signal } = controller;
    const running = Object.keys(this.recipe.states).find((status) => this.recipe.states[status] === "running")!;
    if (this.state(record) !== "running") record.status = running;
    let ended = () => {};
    const done = new Promise<void>((resolve) => { ended = resolve; });
    // The entry stands before the work begins, which may end at once.
    this.working.set(record.id, { controller, done });
    const work = async () => {
      try {
        this.save(record);
        await this.recipe.work(record, { signal, step: (key, effect, act) => this.step(record.id, key, effect, act, signal) });
        const wrong = !signal.aborted && this.state(record) === "completed" ? this.recipe.check(record) : null;
        if (wrong) throw new Error(wrong);
      } catch (error) {
        if (!signal.aborted) this.recipe.failed(record, error); // Stop, Pause or the end of the Host said why already
      }
    };
    void work().then(() => this.settle(record, signal)).finally(ended);
  }
  private async settle(record: T, signal: AbortSignal): Promise<void> {
    const tell = () => { this.save(record); if (!signal.aborted && !this.closing) this.recipe.ended?.(record); };
    try { tell(); }
    catch (error) {
      console.error(`The state of a ${this.recipe.kind} could not be saved:`, error instanceof Error ? error.message : String(error));
      // A full disk is often why it failed. It passes, and must not end the Host as well.
      if (!passingFault(error)) return this.leave(record);
      const again = () => { if (!this.closing) try { tell(); } catch { setTimeout(again, 5_000).unref(); } };
      setTimeout(again, 5_000).unref();
    }
    this.leave(record);
  }
  private leave(record: T): void {
    this.working.delete(record.id);
    this.next();
    if (!this.working.size && !this.closing) this.recipe.idle?.();
  }
  private async step<R>(id: string, key: string, effect: StepEffect, act: () => Promise<R> | R, signal: AbortSignal): Promise<R> {
    signal.throwIfAborted();
    const before = this.store.step(id, key);
    if (before?.state === "done") return (before.result === null ? undefined : JSON.parse(before.result)) as R;
    if (before?.state === "started" && before.effect === "irreversible") throw new UncertainStep(key);
    this.store.begin(id, key, effect);
    let result: R;
    try { result = await act(); }
    // One that was cut off keeps its "started": nobody knows how far it came.
    catch (error) { if (!signal.aborted) this.store.finish(id, key, "failed", null); throw error; }
    if (signal.aborted) return result; // cut off as well, and the work said so in its own way
    this.store.finish(id, key, "done", result === undefined ? null : JSON.stringify(result));
    return result;
  }
}
