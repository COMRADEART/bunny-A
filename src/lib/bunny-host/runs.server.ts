import { copyFileSync, existsSync, readFileSync, renameSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { passingFault } from "./faults.ts";
import { atomically, cutOff, Receipts, Workers, type StepEffect } from "./run-parts.server.ts";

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
  queued: ["running", "paused", "failed", "stopped", "interrupted"], // failed: its turn came, and that could not be saved
  running: ["queued", "paused", "completed", "failed", "stopped", "interrupted"],
  paused: ["queued", "stopped"],
  // The owner may continue finished work.
  completed: ["queued"], failed: ["queued"], stopped: ["queued"], interrupted: ["queued"],
};
export const FINISHED: readonly RunState[] = ["completed", "failed", "stopped", "interrupted"];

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
  /** Work that was told to stop and has not ended yet leaves its place free: it holds nothing the next one needs. */
  stoppedFreesPlace?: boolean;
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
  readonly receipts: Receipts;
  constructor(db: DatabaseSync) {
    this.db = db;
    this.receipts = new Receipts(db);
    db.exec(`CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, record TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_kind ON runs(kind, created_at);
      CREATE TABLE IF NOT EXISTS run_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, from_state TEXT, to_state TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS run_changes_run ON run_changes(run_id, seq);
      CREATE TABLE IF NOT EXISTS run_imports(kind TEXT PRIMARY KEY, at INTEGER NOT NULL);`);
  }
  rows(kind: string) { return this.db.prepare("SELECT id, state, record FROM runs WHERE kind=? ORDER BY created_at DESC, rowid DESC").all(kind) as { id: string; state: RunState; record: string }[]; }
  changes(id: string) { return this.db.prepare("SELECT from_state AS 'from', to_state AS 'to', at FROM run_changes WHERE run_id=? ORDER BY seq").all(id) as { from: RunState | null; to: RunState; at: number }[]; }
  save(kind: string, record: RunRecord, from: RunState | null, to: RunState): void {
    const now = Date.now();
    atomically(this.db, () => {
      this.db.prepare("INSERT INTO runs(id, kind, state, created_at, changed_at, record) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state, changed_at=excluded.changed_at, record=excluded.record")
        .run(record.id, kind, to, record.createdAt, now, JSON.stringify(record));
      this.note(record.id, from, to, now);
    });
  }
  note(id: string, from: string | null, to: string, now = Date.now()): void { if (from !== to) this.db.prepare("INSERT INTO run_changes(run_id, from_state, to_state, at) VALUES(?,?,?,?)").run(id, from, to, now); }
  remove(id: string): void { atomically(this.db, () => { for (const [table, column] of [["runs", "id"], ["run_changes", "run_id"], ["run_steps", "run_id"]]) this.db.prepare(`DELETE FROM ${table} WHERE ${column}=?`).run(id); }); }
  /** Work saved before this engine is taken over once. Its old place stays as it was, or is renamed by the caller. */
  importOnce(kind: string, read: () => void): void {
    if (this.db.prepare("SELECT 1 FROM run_imports WHERE kind=?").get(kind)) return;
    atomically(this.db, () => { read(); this.db.prepare("INSERT INTO run_imports(kind, at) VALUES(?,?)").run(kind, Date.now()); });
  }
}

/** All runs of one kind. The records are the live ones: a recipe changes them and calls `save`. */
export class Runs<T extends RunRecord> {
  readonly store: RunStore;
  private readonly recipe: Recipe<T>;
  private records: T[] = [];
  private readonly saved = new Map<string, RunState>();
  private readonly working = new Workers();
  private closing = false;

  constructor(store: RunStore, recipe: Recipe<T>) {
    this.store = store;
    this.recipe = recipe;
    this.load();
  }

  /** Runs whose latest state is only in memory, because it could not be saved; and what is told once it is. */
  private readonly unsaved = new Map<T, (() => void) | null>();
  private later: ReturnType<typeof setTimeout> | null = null;

  private good(record: T): boolean {
    try { return !!record && typeof record.id === "string" && Number.isFinite(record.createdAt) && !!this.recipe.states[record.status] && this.recipe.valid(record); } catch { return false; }
  }
  /** A full disk passes. Until then what could not be saved is tried again, and whenever the Host closes. */
  private keep(record: T, told: (() => void) | null): void {
    this.unsaved.set(record, told);
    if (this.closing || this.later) return;
    this.later = setTimeout(() => { this.later = null; this.flush(); }, 5_000);
    this.later.unref();
  }
  private flush(): void {
    for (const [record, told] of [...this.unsaved]) try { this.save(record); told?.(); } catch (error) { if (this.unsaved.has(record) || passingFault(error)) this.keep(record, told); }
    this.next();
  }

  private load(): void {
    for (const row of this.store.rows(this.recipe.kind)) {
      let record: T | null = null;
      try { record = JSON.parse(row.record) as T; if (!this.good(record)) record = null; } catch { /* left out, and kept in its row */ }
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
    const good = found.records.filter((record) => this.good(record));
    try { atomically(this.store.db, () => {
      for (const record of [...good].reverse()) if (!this.saved.has(record.id)) this.store.save(this.recipe.kind, record, null, this.state(record));
      found.more?.();
    }); } catch (error) {
      if (!passingFault(error)) throw error;
      // The Host starts all the same. The file stays and is taken over at a later start; until then its runs are only in memory.
      console.error(`${file} could not be taken over yet:`, (error as Error).message);
      for (const record of good) if (!this.get(record.id)) { if (["running", "queued"].includes(this.state(record))) this.recipe.restart(record); this.records.push(record); this.keep(record, null); }
      return;
    }
    if (good.length < given) try { copyFileSync(file, damaged()); } catch { /* the whole file stays as .imported */ }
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
    try { this.store.save(this.recipe.kind, record, from, to); }
    catch (error) { if (passingFault(error)) this.keep(record, null); throw error; }
    this.saved.set(record.id, to);
    this.unsaved.delete(record);
  }
  /** Changes a record and saves it, or leaves it as it was. */
  change(record: T, to: Partial<T>): T {
    const before = { ...record };
    Object.assign(record, to);
    try { this.save(record); } catch (error) { Object.assign(record, before); throw error; }
    return record;
  }
  add(record: T): T {
    try { this.save(record); } catch (error) { this.unsaved.delete(record); throw error; } // it never began
    this.records.unshift(record);
    for (const old of this.records.slice(this.recipe.kept)) if (FINISHED.includes(this.state(old))) {
      this.records.splice(this.records.indexOf(old), 1);
      this.saved.delete(old.id);
      this.unsaved.delete(old);
      this.store.remove(old.id);
      this.recipe.removed?.(old);
    }
    this.next();
    return record;
  }
  /** Ends the work on a run, whose new status is set already, and waits for it. */
  halt(id: string, reason?: Error): Promise<void> { return this.working.halt(id, reason); }
  async close(patience = Infinity): Promise<void> {
    this.closing = true;
    const all = this.working.haltAll(new Error("Bunny is closing."));
    let late: ReturnType<typeof setTimeout> | undefined;
    await (patience === Infinity ? all : Promise.race([all, new Promise((done) => { late = setTimeout(done, patience); })]));
    clearTimeout(late);
    if (this.later) clearTimeout(this.later);
    this.flush();
  }

  /** Puts the next runs to work, first those a restart interrupted. The Host calls it once it is ready. */
  next(): void {
    if (this.closing) return;
    const oldest = [...this.records].reverse().filter((record) => !this.working.has(record.id) && !this.unsaved.has(record)); // work begins only when its state is kept
    const waiting = [...oldest.filter((record) => this.state(record) === "running"), ...oldest.filter((record) => this.state(record) === "queued")];
    for (const record of waiting) {
      const taken = this.recipe.stoppedFreesPlace ? [...this.working.values()].filter(({ abort }) => !abort.signal.aborted).length : this.working.size;
      if (taken >= this.recipe.atOnce) return;
      this.begin(record);
    }
  }
  private begin(record: T): void {
    const running = Object.keys(this.recipe.states).find((status) => this.recipe.states[status] === "running")!;
    if (this.state(record) !== "running") record.status = running;
    this.working.begin(record.id, {}, async ({ abort: { signal } }) => {
      try {
        this.save(record);
        await this.recipe.work(record, { signal, step: (key, effect, act) => this.step(record.id, key, effect, act, signal) });
        const wrong = !signal.aborted && this.state(record) === "completed" ? this.recipe.check(record) : null;
        if (wrong) throw new Error(wrong);
      } catch (error) {
        if (!signal.aborted) this.recipe.failed(record, error); // Stop, Pause or the end of the Host said why already
      }
      this.settle(record, signal);
    }, () => {
      this.next();
      if (!this.working.size && !this.closing) this.recipe.idle?.();
    });
  }
  private settle(record: T, signal: AbortSignal): void {
    const told = () => { if (!signal.aborted && !this.closing) this.recipe.ended?.(record); };
    try { this.save(record); told(); }
    catch (error) {
      console.error(`The state of a ${this.recipe.kind} could not be saved:`, error instanceof Error ? error.message : String(error));
      // A full disk is often why it failed. It must not end the Host as well; when the run goes on before that, this is no news any more.
      if (passingFault(error)) this.keep(record, told);
    }
  }
  private async step<R>(id: string, stepId: string, category: StepEffect, act: () => Promise<R> | R, signal: AbortSignal): Promise<R> {
    signal.throwIfAborted();
    const { receipts } = this.store, key = `${id}:${stepId}`, before = receipts.get(key);
    if (before?.state === "succeeded") return (before.receipt === null ? undefined : JSON.parse(before.receipt)) as R;
    if (before?.state === "started") receipts.end(key, cutOff(before.category), Date.now()); // the Host ended in the middle of it
    if (receipts.get(key)?.state === "uncertain") throw new UncertainStep(stepId);
    receipts.start({ key, owner: id, stepId, category }, Date.now());
    let result: R;
    try { result = await act(); }
    catch (error) {
      // When this cannot be written it stays "started", and the next start judges it by the same rule.
      try { receipts.end(key, signal.aborted ? cutOff(category) : "failed", Date.now()); } catch { /* the error below counts */ }
      throw error;
    }
    // Reading that was stopped halfway may give half an answer. An effect that came back did happen, stopped or not.
    if (signal.aborted && category === "read_only") receipts.end(key, "interrupted", Date.now());
    else receipts.end(key, "succeeded", Date.now(), result === undefined ? null : JSON.stringify(result));
    return result;
  }
}
