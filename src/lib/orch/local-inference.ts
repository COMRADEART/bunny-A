/**
 * MA5-S2 P4-2: the one admission point for local (Ollama) generations. Ollama queues requests first-in first-out and the
 * 6 GB GPU serves one at a time, so a spoken question used to wait behind every agent request already sent. Bunny now
 * holds local requests itself:
 * - at most `slots` generations run at once (one by default: one model context in GPU memory);
 * - a waiting interactive request (a voice turn) is admitted before waiting background requests; each class is FIFO;
 * - a running generation is never cancelled or pre-empted, so a voice turn waits at most for the one in flight;
 * - background work of the same model may run beside the first (up to `most`), once Ollama showed that it has a place for it
 *   (`prove`), and never in the place kept for the owner's next question;
 * - no starvation: after `maxInteractiveStreak` interactive admissions in a row while background work waits, the oldest
 *   background request is admitted next.
 * It only orders requests that already passed every model, provider and permission check; it never changes one.
 */
export type InferenceClass = "interactive" | "background";
export type Admission = { id: string; cls: InferenceClass; aheadAtEnqueue: number; queuedMs: number; overrode: boolean };

type Entry = { id: string; cls: InferenceClass; key: string; extra: boolean; shared: boolean };
type Waiter = Entry & { enqueuedAt: number; ahead: number; admit: () => void; signal?: AbortSignal; onAbort?: () => void };
/** Gives the place back. `shared` says whether other work ran beside this request, which makes one answer slower. */
export type Release = (() => void) & { shared: () => boolean };

export class LocalInferenceQueue {
  private active: Entry[] = [];
  /** For each running model: how many requests at once Ollama has shown it can answer. */
  private readonly proven = new Map<string, number>();
  /** And how many already filled it. */
  private readonly denied = new Map<string, number>();
  private waiters: Waiter[] = [];
  private streak = 0;
  private readonly admissions: Admission[] = [];
  private readonly counts = { interactive: 0, background: 0, starvationOverrides: 0 };

  private readonly slots: number;
  private readonly reserve: number;
  private readonly most: number;
  private readonly maxInteractiveStreak: number;
  private readonly now: () => number;

  /** `reserve`: places only interactive requests may use on top of `slots`, so that they need not wait for background work. `most`: background requests at once where there is proven room. */
  constructor(slots = 1, maxInteractiveStreak = 3, now: () => number = () => Date.now(), reserve = 0, most = slots) {
    this.reserve = reserve;
    this.most = most;
    this.slots = slots;
    this.maxInteractiveStreak = maxInteractiveStreak;
    this.now = now;
  }

  /** Resolves with an idempotent release once admitted; rejects if `signal` aborts first (the request then never ran). */
  acquire(id: string, cls: InferenceClass, signal?: AbortSignal, key = ""): Promise<Release> {
    if (signal?.aborted) return Promise.reject(new Error("Stopped before local inference."));
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        id, cls, key, extra: false, shared: false, signal, enqueuedAt: this.now(), ahead: this.active.length + this.waiters.length,
        admit: () => {
          let released = false;
          resolve(Object.assign(() => {
            if (released) return;
            released = true;
            this.active.splice(this.active.indexOf(waiter), 1);
            this.pump();
            for (const known of [this.proven, this.denied]) for (const model of known.keys()) if (!this.active.some((one) => one.key === model)) known.delete(model);
          }, { shared: () => waiter.shared }));
        },
      };
      if (signal) {
        waiter.onAbort = () => {
          const at = this.waiters.indexOf(waiter);
          if (at < 0) return;
          this.waiters.splice(at, 1);
          reject(new Error("Stopped before local inference."));
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.waiters.push(waiter);
      this.pump();
    });
  }

  /** True while `id` waits for a slot (its request has not been sent to the model yet). */
  isWaiting(id: string): boolean {
    return this.waiters.some((w) => w.id === id);
  }

  /**
   * Whether it is worth asking Ollama for one more place: background work of this model could use it, or already runs beside
   * other work and it is not known whether a question of the owner still fits.
   */
  wantsRoom(key: string): boolean {
    const running = this.active.length, next = this.waiters.find((w) => w.cls === "background"), first = this.active[0];
    if (!key || !first || first.key !== key || !this.mayShare(first) || running < (this.proven.get(key) ?? 1)) return false;
    return (this.denied.get(key) ?? running) >= running && (this.active.some((one) => one.extra) || (next?.key === key && running < this.most));
  }

  /** Ollama answered another request while `running` were being answered, so it has a place more than that. */
  prove(key: string, running: number) {
    if (!this.active.some((one) => one.key === key)) return;
    this.proven.set(key, Math.max(this.proven.get(key) ?? 1, running + 1));
    if ((this.denied.get(key) ?? Infinity) <= running) this.denied.delete(key);
    this.pump();
  }

  /** Ollama had no place beside `running` requests. One of them gives its place back when it is done, for the owner. */
  deny(key: string, running: number) {
    if (this.active.some((one) => one.key === key)) this.denied.set(key, running);
  }

  /** New work slows an answer the owner is reading, and another model would need memory of its own. */
  private mayShare(next: Entry): boolean {
    return !this.waiters.some((w) => w.cls === "interactive") && this.active.every((one) => one.cls === "background" && one.key === next.key);
  }

  stats() {
    const waiting = (cls: InferenceClass) => this.waiters.filter((w) => w.cls === cls).length;
    return { slots: this.slots, running: this.active.length, waiting: { interactive: waiting("interactive"), background: waiting("background") }, admitted: { ...this.counts } };
  }

  /** How many requests had their turn so far. */
  admitted(): number { return this.counts.interactive + this.counts.background; }

  /** The last 200 admissions, oldest first (bounded; for measurement and receipts, never persisted). */
  recent(): readonly Admission[] {
    return this.admissions;
  }

  private pump() {
    while (this.waiters.length > 0) {
      const interactive = this.waiters.find((w) => w.cls === "interactive");
      const background = this.waiters.find((w) => w.cls === "background");
      const extras = this.active.filter((one) => one.extra), ordinary = this.active.length - extras.length;
      const full = ordinary >= this.slots;
      const room = background ? (this.denied.get(background.key) ?? Infinity) - 1 : 0;
      // Beside work that shares a model, another model waits until it is done, and the place of the owner stays free.
      const held = !!background && extras.length > 0 && (extras[0]!.key !== background.key || this.active.length >= room);
      const extra = !!background && full && !!background.key && this.mayShare(background)
        && this.active.length < Math.min(this.most, this.proven.get(background.key) ?? 1, room);
      if (!extra && full && (!interactive || ordinary >= this.slots + this.reserve)) return;
      if (!interactive && held) return;
      // Background work has its turn in the ordinary places. The reserved one is never held back for it.
      const overrode = !full && !!interactive && !!background && !held && this.streak >= this.maxInteractiveStreak;
      const next = (interactive && !overrode ? interactive : background)!;
      next.extra = extra;
      this.waiters.splice(this.waiters.indexOf(next), 1);
      if (next.onAbort) next.signal!.removeEventListener("abort", next.onAbort);
      this.streak = next.cls === "interactive" && background ? this.streak + 1 : 0;
      this.counts[next.cls] += 1;
      if (overrode) this.counts.starvationOverrides += 1;
      this.admissions.push({ id: next.id, cls: next.cls, aheadAtEnqueue: next.ahead, queuedMs: this.now() - next.enqueuedAt, overrode });
      if (this.admissions.length > 200) this.admissions.shift();
      this.active.push(next);
      if (this.active.some((one) => one.extra)) for (const one of this.active) one.shared = true;
      next.admit();
    }
  }
}

/**
 * The Host-wide queue every local generation passes through (`model-gateway.server.ts`). Background work goes one at a time,
 * or up to three at once on one model where Ollama has room for them and for a question of the owner. What the owner waits for has a place of its own: Ollama then decides whether both fit in the memory, as it did before.
 */
export const localInference = new LocalInferenceQueue(1, 3, undefined, 1, 3);
