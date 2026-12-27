import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * How many tokens Bunny used, per day and by what used them. Counted when an answer ends, from what the model reported.
 * An answer that was cut off reports nothing and is not guessed at. Only numbers are kept, never text.
 */
export type TokenKind = "chat" | "goal" | "security" | "skydive" | "live" | "test" | "task" | "research";
export type TokenSum = { read: number; written: number; answers: number };
export type TokenDay = TokenSum & { by: Partial<Record<TokenKind, TokenSum>> };
export type TokenUseSnapshot = { today: TokenDay; week: TokenDay };

const KEPT = 60;
const none = (): TokenDay => ({ read: 0, written: 0, answers: 0, by: {} });
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);
/** The owner's own day, not the one in London. */
const dayOf = (at: number, back = 0) => { const date = new Date(at); date.setDate(date.getDate() - back); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; };
const plus = (sum: TokenSum, more: TokenSum) => { sum.read += more.read; sum.written += more.written; sum.answers += more.answers; };

export class TokenUse {
  private readonly file: string;
  private readonly now: () => number;
  private days: Record<string, TokenDay> = {};

  constructor(file: string, now: () => number = Date.now) {
    this.file = file; this.now = now;
    if (!existsSync(file)) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { days?: Record<string, Partial<Record<TokenKind, TokenSum>>> };
      for (const [day, by] of Object.entries(saved.days ?? {})) for (const [kind, sum] of Object.entries(by)) this.put(day, kind as TokenKind, { read: count(sum.read), written: count(sum.written), answers: count(sum.answers) });
    } catch { this.days = {}; /* a count is not worth stopping for */ }
  }
  private put(day: string, kind: TokenKind, sum: TokenSum) {
    const total = (this.days[day] ??= none());
    plus(total, sum);
    plus((total.by[kind] ??= { read: 0, written: 0, answers: 0 }), sum);
  }
  add(kind: TokenKind, read: number | null | undefined, written: number | null | undefined) {
    const sum = { read: count(read), written: count(written), answers: 1 };
    if (!sum.read && !sum.written) return;
    this.put(dayOf(this.now()), kind, sum);
    for (const old of Object.keys(this.days).sort().slice(0, -KEPT)) delete this.days[old];
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify({ days: Object.fromEntries(Object.entries(this.days).map(([day, { by }]) => [day, by])) }), { mode: 0o600 });
      renameSync(`${this.file}.tmp`, this.file);
    } catch { /* the answer matters more than its count */ }
  }
  snapshot(): TokenUseSnapshot {
    const week = none(), now = this.now();
    for (let back = 0; back < 7; back++) {
      const day = this.days[dayOf(now, back)];
      if (!day) continue;
      plus(week, day);
      for (const [kind, sum] of Object.entries(day.by)) plus((week.by[kind as TokenKind] ??= { read: 0, written: 0, answers: 0 }), sum);
    }
    return structuredClone({ today: this.days[dayOf(now)] ?? none(), week });
  }
}
