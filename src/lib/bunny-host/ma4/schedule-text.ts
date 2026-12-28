/**
 * Typed automations: one sentence with a "when" and a "what" becomes a schedule specification. A fixed grammar, no model.
 * It never guesses: a sentence that can be read in two ways, or a time word it does not know beside the "when", is a
 * question with an example, because a wrong hour is worse than a question. Pure: the engine previews, the owner starts it.
 */
import { localToUtc, slotsPerDay, validTimeZone, wallOf, type Trigger } from "./proactive.ts";
import { clock, fileAction } from "./schedule-template.ts";

export type DraftContext = {
  now: number; timeZone: string; projectId?: string;
  /** The local model for summaries. */
  model?: string;
  /** Folders the owner registered. Names only: a path never reaches an answer. */
  folders: readonly { id: string; label: string }[];
};
export type DraftSpec = {
  title: string; projectId: string; trigger: Trigger;
  action: { type: "remind"; text: string } | { type: "research"; question: string } | { type: "goal"; goal: string; hours: number; model: string | null } | ReturnType<typeof fileAction>;
  missedPolicy: "skip" | "run_once"; maxRunsPerDay: number; expiresAt: number;
};
export type Draft = { ok: true; spec: DraftSpec; say: string; file: { root: string; path: string } | null } | Ask;
type Ask = { ok: false; problem: string; example: string };

export const EXAMPLE = "remind me tomorrow at 9:00 to call Sam";
const REPEAT = "every weekday at 8:00 stand up", HOURLY = "every hour from 9:00 to 17:00 drink water", MONTHLY = "on the 1st of every month at 9:00 pay the rent";
/** A sentence, not a document: every search below stays short. */
const MAX_TEXT = 600;
const MINUTE = 60_000, DAY = 86_400_000;
const ask = (problem: string, example = EXAMPLE): Ask => ({ ok: false, problem, example });
const quote = (s: string) => `"${s.length > 60 ? `${cut(s, 57)}...` : s}"`;
/** Shortened without leaving half of a character that needs two units (an emoji). */
const cut = (s: string, max: number) => s.slice(0, max).replace(/[\uD800-\uDBFF]$/, "");
export const everyText = (minutes: number) => minutes === 60 ? "hour" : minutes % 60 ? `${minutes} minutes` : `${minutes / 60} hours`;

// ── words ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH_OF = new Map<string, number>([...MONTHS.flatMap((m, i) => [[m.toLowerCase(), i + 1], [m.slice(0, 3).toLowerCase(), i + 1]] as [string, number][]), ["sept", 9]]);
const SHORT_DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_OF = new Map<string, number>([...DAYS.flatMap((d, i) => [[d.toLowerCase(), i], [`${d.toLowerCase()}s`, i]] as [string, number][]), ...SHORT_DAYS.map((d, i) => [d, i] as [string, number]), ["tues", 2], ["thur", 4], ["thurs", 4]]);
const NUMBER = new Map(["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"].map((w, i) => [w, i + 1]).concat([["a", 1], ["an", 1], ["fifteen", 15], ["twenty", 20], ["thirty", 30], ["forty-five", 45], ["ninety", 90]]) as [string, number][]);
const UNIT = new Map<string, number>([["minute", 1], ["minutes", 1], ["min", 1], ["mins", 1], ["hour", 60], ["hours", 60], ["hr", 60], ["hrs", 60], ["h", 60], ["day", 1440], ["days", 1440], ["week", 10_080], ["weeks", 10_080]]);
const PERIODS = new Set(["morning", "mornings", "afternoon", "afternoons", "evening", "evenings", "night", "nights", "week", "weeks", "weekend", "weekends", "month", "months", "quarter", "year", "years"]);
const TIME_WORDS = new Set([...PERIODS, "today", "tomorrow", "tonight", "yesterday", "noon", "midday", "midnight", "day", "days", "daily", "weekday", "weekdays", "weekly", "biweekly", "fortnightly", "monthly", "quarterly", "yearly", "annually", "nightly",
  "hour", "hours", "hourly", "minute", "minutes", "min", "mins", "once", "twice", "am", "pm", "a.m", "p.m", "o'clock", "oclock", ...MONTHS.map(m => m.toLowerCase()), ...MONTHS.map(m => m.slice(0, 3).toLowerCase()), "sept"]);
/** Single words that also describe a thing ("the daily report"): a "when" only at the edge of the sentence. */
const ADJECTIVES = new Set(["daily", "hourly", "monthly", "weekly", "biweekly", "fortnightly", "quarterly", "yearly", "annually", "nightly"]);
const PREPOSITIONS = new Set(["until", "till", "from", "to", "between", "before", "after", "by", "for", "since", "than", "around", "about", "of"]);
/** After a "when", these words would go on with it. */
const GOES_ON = new Set([...PREPOSITIONS, "and", "or", "&", "except", "but", "starting", "beginning", "at", "on", "in", "every", "each", "next", "last", "this", "then", "not"]);
/** Between two days, these words make a list or a range of them. */
const JOINS = new Set(["and", "&", "or", "plus", "to", "until", "till", "through", "thru", "-", "–"]);
/** These words make a day the start, the end or the exception of a repeat. */
const BOUNDS = new Set(["starting", "beginning", "commencing", "effective", "ending", "from", "until", "till", "through", "thru", "except", "for", "of", "not"]);
const ALWAYS_BOUNDS = new Set(["starting", "beginning", "commencing", "effective", "ending", "until", "till", "through", "thru", "except", "excluding", "skipping", "not", "only"]);
const ARTICLES = new Set(["the", "a", "an", "my", "our", "your", "his", "her", "their", "that", "this"]);
const ORDINALS = new Set(["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth", "thirtieth"]);
const COUNTS = new Set([...ORDINALS, "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty", "thirty"]);
const HOLIDAYS = new Set(["christmas", "xmas", "easter", "thanksgiving", "halloween", "diwali", "eid", "hanukkah", "ramadan", "valentine's", "valentines", "year's", "years'", "eve"]);
const MISSPELLED = new Set(["janurary", "januray", "janury", "febuary", "feburary", "febraury", "agust", "augest", "septemer", "setember", "septmber", "octobor", "novemeber", "novmber", "decemeber", "decmber"]);
/**
 * The words that a date can be made of, one letter each, to find a date that the grammar does not know ("jan-5", "january fifth", "5–7 january").
 * M month, N number, I a whole date in digits, S 1/5, W weekday, D a word like tomorrow, U days or longer, H holiday, n next/this/on, o of/the, j a word between two days, w now, a.
 */
const LETTER = new Map<string, string>([...[...MONTH_OF.keys(), ...MISSPELLED].map(w => [w, "M"]), ...[...DAY_OF.keys()].map(w => [w, "W"]), ...[...COUNTS].map(w => [w, "N"]), ...[...HOLIDAYS].map(w => [w, "H"]), ...["today", "tomorrow", "tonight"].map(w => [w, "D"]),
  ...["day", "days", "week", "weeks", "weekend", "weekends", "weekday", "weekdays", "fortnight", "month", "months", "quarter", "year", "years"].map(w => [w, "U"]), ...["next", "this", "last", "following", "on"].map(w => [w, "n"]), ...["the", "of"].map(w => [w, "o"]), ...[...JOINS].map(w => [w, "j"]),
  ["from", "j"], ["now", "w"], ["a", "a"], ["an", "a"], ["new", "a"], ["end", "a"]] as [string, string][]);
/** A day, spelled in any way. "two to april" and "5 and january" are none. */
const SOME_DAY = /Mo*N|No*M|I|nW|U[oj]*w|HH|na*H/;
/**
 * A second look with one letter for every word, so that a place in the string is a place in the sentence: "the day after tomorrow" is "auAD".
 * M month, W weekday, D today or tomorrow, U week and longer, u day, H holiday, Q season, I a date in one word, S 1/5, T 15th, N number, a article, o of, f a word that
 * goes with these ("next", "few", "end", "mid"), i in/on/at/over/during, A after, B before, F from, j and/to, l later, w now, P a part of the day, and "." for all other words.
 */
const SHAPE = new Map<string, string>([...["days", "week", "weeks", "weekend", "weekends", "weekday", "weekdays", "fortnight", "month", "months", "quarter", "year", "years"].map(w => [w, "U"]), ["day", "u"], ...["summer", "autumn", "winter", "spring", "fall"].map(w => [w, "Q"]), ...["the", "a", "an"].map(w => [w, "a"]), ["of", "o"],
  ...["next", "this", "last", "past", "previous", "following", "coming", "few", "couple", "several", "end", "start", "beginning", "middle", "early", "late", "mid", "new", "rest", "remaining", "exactly", "whole"].map(w => [w, "f"]),
  ...["in", "on", "at", "over", "during", "within", "throughout", "around", "onwards", "onward"].map(w => [w, "i"]), ["after", "A"], ["before", "B"], ["from", "F"], ...["and", "&", "or", "to", "until", "till", "through"].map(w => [w, "j"]), ...["later", "sometime", "someday", "soon"].map(w => [w, "l"]), ...["morning", "afternoon", "evening", "night"].map(w => [w, "P"]), ["now", "w"]] as [string, string][]);
/** A day in words of every day: "in 3 months", "on the weekend", "the day before christmas", "a week from friday", "a day later", "the end of the month", "mid january", "new year's day", "the 15th". */
const LOOSE_DAY = "[fl]*[iA](?:[afoiNTUuMWHDIQS]|NjN)*(?:[UMWHDIQTS]|MN)|f*[iA]f*H+u|[afN]+[Uu][ABF][afoN]*(?:[UuMWHDIQTwf]|MN)|[Uu][ABF][afoN]*(?:[MWHDIQTw]|MN)|[afN]+[Uu]A|[afN]+[Uu]l|f+[MQ]|f?H+u|aT";
const ENDS_WITH_DAY = new RegExp(`(?:${LOOSE_DAY}|a?[fN]u?oa?f*[UMQ]|[aN]+[Uu][AB]a\\.{1,2})$`), STARTS_WITH_DAY = new RegExp(`^(?:${LOOSE_DAY}|a[fN]u?oa?f*[UMQ]|[afN]+[Uu][AB]|lj)`);
/** When a part of the day begins and ends, generously. "at 9:00 ... in the evening" does not fit. */
const PART_OF_DAY: Record<string, [number, number]> = { morning: [180, 780], afternoon: [660, 1140], evening: [900, 1440], night: [1020, 1800] };
/** How many days a repeat may be limited to. */
const UNIT_DAYS: Record<string, number> = { day: 1, weekend: 2, weekday: 5, week: 7, fortnight: 14, month: 30, quarter: 90, year: 365 };
const PLURAL_DAYS = new Set(["weekdays", "weekends", ...DAYS.map(d => `${d.toLowerCase()}s`)]);
/** Before a "when", these words belong to it. */
const LEADS_IN = new Set(["and", "or", "&", "except", "not", "every", "each", "next", "last", "this", "the", "a", "an"]);

// ── the "when": parts, and which of them make one ──────────────────────────────────────────────────────────────────

type Kind = "relative" | "date" | "time" | "daily" | "days" | "month" | "monthday" | "interval" | "window" | "other";
type Part = {
  kind: Kind; end: number;
  /** Minutes, a day of the month, or an offset; the end of a window; weekdays; a date. */
  n?: number; to?: number; days?: number[]; date?: string;
  /** Times without "at", weekdays without "every", days of a month without "every month", "midnight". */
  bare?: boolean; single?: boolean; monthly?: boolean; midnight?: boolean;
  /** Understood as this part, but not possible or not clear. */
  ask?: Ask;
};
type When = { parts: Partial<Record<Kind, Part>>; start: number; end: number };
const TOGETHER: readonly Kind[][] = [["relative"], ["date", "time"], ["daily", "time"], ["days", "time"], ["month", "monthday", "time"], ["interval", "window", "daily"], ["interval", "window", "days"], ["interval", "window", "other"], ["other", "time"]];
const fits = (kinds: string[]) => TOGETHER.some(set => kinds.every(k => (set as string[]).includes(k)));

function realDate(date: string) {
  const [y, m, d] = date.split("-").map(Number), t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

class Sentence {
  readonly raw: string[];
  readonly words: string[];
  readonly ctx: DraftContext;
  /** The first word of the sentence or after "remind me": a day here is the "when", not a thing. */
  head = -1;
  constructor(text: string, ctx: DraftContext) {
    this.raw = text.split(/\s+/).filter(Boolean);
    this.words = this.raw.map(x => x.toLowerCase().replace(/’/g, "'").replace(/^[([{]+|[)\]}.,;:!?]+$/g, ""));
    this.ctx = ctx;
  }
  w(i: number) { return this.words[i] ?? ""; }
  text(from: number, to: number) { return this.raw.slice(from, to).join(" ").replace(/[,;:]+$/, ""); }
  /** A calendar day from today, on the owner's own calendar. */
  day(offset: number) { const t = wallOf(this.ctx.timeZone, this.ctx.now); return new Date(Date.UTC(t.y, t.m - 1, t.d + offset)).toISOString().slice(0, 10); }

  /** "20 minutes", "2h", "an hour", "half an hour". */
  private duration(i: number): { minutes: number; unit: number; end: number } | null {
    if (this.w(i) === "half") { const j = this.w(i + 1) === "an" || this.w(i + 1) === "a" ? i + 2 : i + 1; return this.w(j) === "hour" ? { minutes: 30, unit: 1, end: j + 1 } : null; }
    const joined = /^(\d{1,4})([a-z]+)$/.exec(this.w(i)), count = joined ? joined[1] : this.w(i), unit = UNIT.get(joined ? joined[2] : this.w(i + 1));
    const n = /^\d{1,4}$/.test(count) ? Number(count) : NUMBER.get(count);
    return n === undefined || !unit ? null : { minutes: n * unit, unit, end: joined ? i + 1 : i + 2 };
  }
  /** One clock time. `loose` also takes a number alone ("at 9", "from 9 to 17"). */
  private clock(i: number, loose: boolean): { n: number; hour: number; half: string | null; plain: boolean; midnight: boolean; end: number; ask?: Ask } | null {
    const w = this.w(i), named = w === "noon" || w === "midday" ? 720 : w === "midnight" ? 0 : null;
    if (named !== null) return { n: named, hour: named / 60, half: null, plain: false, midnight: named === 0, end: i + 1 };
    const m = /^(\d{1,2})(?:[:.](\d{2}))?(am|pm|a\.m|p\.m)?$/.exec(w);
    if (!m) return null;
    let end = i + 1, half = m[3] ?? null;
    if (/^o'?clock$/.test(this.w(end))) end++;
    if (!half && /^(am|pm|a\.m|p\.m)$/.test(this.w(end))) half = this.w(end++);
    if (!loose && !m[2] && !half) return null;
    const hour = Number(m[1]), minute = Number(m[2] ?? 0), said = this.text(i, end);
    const base = { hour, half: half && half[0], plain: !half && !m[1].startsWith("0") && hour >= 1 && hour <= 12, midnight: false, end };
    if (minute > 59 || (half ? hour < 1 || hour > 12 : hour > 23)) return { ...base, n: 0, ask: ask(`${quote(said)} is not a time of day.`) };
    if (half) return { ...base, n: (hour % 12 + (half[0] === "p" ? 12 : 0)) * 60 + minute };
    const n = hour * 60 + minute;
    // From 1 to 6 people mean the morning as often as the afternoon.
    return base.plain && hour <= 6 ? { ...base, n, ask: ask(`${quote(said)} can be ${clock(n)} or ${clock(n + 720)}. Say which one, such as ${hour}${m[2] ? `:${m[2]}` : ""}am or ${hour}${m[2] ? `:${m[2]}` : ""}pm.`, `remind me at ${clock(n + 720)} to call Sam`) } : { ...base, n };
  }
  /** "from 9 to 17", "between 9am and 5pm". */
  private window(i: number): Part | null {
    const between = this.w(i) === "between";
    if (!between && this.w(i) !== "from") return null;
    const a = this.clock(i + 1, true);
    if (!a || !(between ? ["and"] : ["to", "until", "till"]).includes(this.w(a.end))) return null;
    const b = this.clock(a.end + 1, true);
    if (!b) return null;
    const part: Part = { kind: "window", end: b.end, n: a.n, to: b.midnight ? 1439 : b.n, ask: a.ask ?? b.ask };
    if (a.plain && b.half) {
      // "8 to 10pm" may start at 08:00 or at 20:00; "9 to 5pm" can only start at 09:00.
      const minutes = a.n % 60, morning = a.hour % 12 * 60 + minutes, same = morning + (b.half === "p" ? 720 : 0);
      if (same === a.n) part.ask = b.ask;
      else if (same < b.n) return { ...part, ask: ask(`"${this.text(i, b.end)}" can start in the morning or in the evening. Say am or pm for both times.`, HOURLY) };
      else { part.n = a.hour === 12 ? 720 : morning; part.ask = b.ask; }
    }
    if (!part.ask && part.to! <= part.n!) part.ask = ask(`${quote(this.text(i, b.end))} ends before it starts.`, HOURLY);
    return part;
  }
  /** "monday", "mondays and thursdays", "mon, wed and fri", "monday to friday". */
  private weekdays(i: number, named: boolean): { days: number[]; end: number; plural: boolean } | null {
    const range = (a: number, b: number) => Array.from({ length: (b - a + 7) % 7 + 1 }, (_, k) => (a + k) % 7);
    const joined = /^([a-z]+)[-–]([a-z]+)$/.exec(this.w(i)), from = joined && DAY_OF.get(joined[1]), to = joined && DAY_OF.get(joined[2]);
    if (typeof from === "number" && typeof to === "number") return { days: range(from, to), end: i + 1, plural: false };
    // "sun" and "sat" alone are ordinary words.
    if (!named && SHORT_DAYS.includes(this.w(i))) return null;
    const days: number[] = [];
    let end = i, plural = false;
    for (let j = i; DAY_OF.has(this.w(j));) {
      days.push(DAY_OF.get(this.w(j))!); plural ||= this.w(j).endsWith("days"); end = j + 1;
      const last = DAY_OF.get(this.w(end + 1));
      if (days.length === 1 && ["to", "through", "until", "-", "–"].includes(this.w(end)) && last !== undefined) return { days: range(days[0], last), end: end + 2, plural };
      j = end;
      if (this.w(j) === "and" || this.w(j) === "&") j++;
      else if (!/,$/.test(this.raw[end - 1])) break;
      if (["every", "each", "on"].includes(this.w(j))) j++;
    }
    return days.length ? { days: [...new Set(days)].sort(), end, plural } : null;
  }
  /** "on the 15th", "on day 15", "on the last day", each also with "of every month". */
  private monthday(i: number): Part | null {
    const on = this.w(i) === "on";
    let j = on ? i + 1 : i;
    if (this.w(j) === "the") j++;
    const nth = /^(\d{1,2})(st|nd|rd|th)$/.exec(this.w(j));
    let n: number;
    if (nth) { n = Number(nth[1]); j++; }
    else if (this.w(j) === "first" && this.w(j + 1) === "of") { n = 1; j++; }
    else if ((this.w(j) === "last" || this.w(j) === "first") && this.w(j + 1) === "day") { n = this.w(j) === "last" ? 31 : 1; j += 2; }
    else if (this.w(j) === "day" && /^\d{1,2}$/.test(this.w(j + 1))) { n = Number(this.w(j + 1)); j += 2; }
    else return null;
    let monthly = false;
    if (this.w(j) === "of" && this.w(j + 2) === "month" && ["every", "each", "the"].includes(this.w(j + 1))) { monthly = this.w(j + 1) !== "the"; j += 3; }
    if (!on && !monthly) return null;
    return { kind: "monthday", n, monthly, end: j, ask: n < 1 || n > 31 ? ask(`A month has no day ${n}.`, MONTHLY) : undefined };
  }
  private time(i: number) { return this.w(i) === "at" ? this.clock(i + 1, true) : this.clock(i, false); }
  /**
   * Without "on", a day is only meant as the "when" beside a time, or at the end of the sentence. Elsewhere it belongs to the
   * owner's words: "march 9 miles", "the january 5 meeting", "call jan 2 times".
   */
  private atEdge(i: number, end: number, afterTime: boolean) { return !!this.time(end) || end >= this.words.length || ((afterTime || i === this.head) && ["to", "that", "about"].includes(this.w(end))); }
  private dayNumber(i: number) { const m = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(this.w(i)); return m ? Number(m[1]) : null; }
  /** "january 5", "5 january", "on the 5th of january", each also with a year. Without one, the next time that day comes. */
  private namedDate(i: number, afterTime: boolean): Part | null {
    const on = this.w(i) === "on";
    let j = on ? i + 1 : i;
    if (this.w(j) === "the") j++;
    let month = MONTH_OF.get(this.w(j));
    if (month && this.w(j + 1) === "the") j++;
    const day = this.dayNumber(month ? j + 1 : j);
    if (day === null) return null;
    if (!month) { if (this.w(j + 1) === "of") j++; month = MONTH_OF.get(this.w(j + 1)); }
    if (!month) return null;
    let end = j + 2;
    const text = (year: number) => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, today = this.day(0), thisYear = Number(today.slice(0, 4));
    const said = /^20\d{2}$/.test(this.w(end)) ? Number(this.w(end++)) : null, date = text(said ?? (text(thisYear) < today ? thisYear + 1 : thisYear)), more = this.anotherDay(end);
    // "at 9:00 5 january renew the passport": unlike "may 2 people come", this cannot be read in another way.
    const plain = afterTime && (said !== null || /\D/.test(this.w(j)) !== MONTH_OF.has(this.w(j)) || !MONTH_OF.has(this.w(j)));
    if (!on && !plain && !this.atEdge(i, end, afterTime) && !(afterTime && more)) return null;
    return { kind: "date", date, end, ask: more ? ask(`I can take one day at a time, and I am not sure what comes after ${quote(this.text(i, end))}.`, this.onDay()) : realDate(date) ? undefined : ask(`${quote(this.text(i, end))} is not a date.`, this.onDay()) };
  }
  /** Whether a date goes on: "january 5, 6 and 7", "january 5 to january 7", "january 5 '28". */
  private anotherDay(end: number) {
    const j = JOINS.has(this.w(end)) ? end + 1 : end, w = this.w(j);
    if (/^'?\d{1,4}(st|nd|rd|th)?$/.test(w)) return !this.clock(j, false);
    return j > end && ((MONTH_OF.has(w) && this.dayNumber(j + 1) !== null) || /^\d{4}-\d/.test(w) || DAY_OF.has(w) || w === "tomorrow");
  }
  /** The letters of a word that can be part of a date, or "" ("jan-5" is "MN"). */
  private letters(i: number) {
    const w = this.w(i);
    if (/^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{1,2}\.\d{1,2}\.\d{4})$/.test(w)) return "I";
    if (/^\d{1,2}\/\d{1,2}$/.test(w)) return "S";
    const known = LETTER.get(w);
    if (known) return known;
    const all = w.split(/[-–/.,]+|(?<=[a-z])(?=\d)/).filter(Boolean).map(x => LETTER.get(x) ?? (/^'?\d{1,4}(st|nd|rd|th)?$/.test(x) ? "N" : ""));
    return all.length && all.every(Boolean) ? all.join("") : "";
  }
  /** The sentence with one letter for every word; see SHAPE. */
  private get shape(): string { return this.shaped ??= this.words.map((_, i) => this.shapeOf(i)).join(""); }
  private shaped: string | null = null;
  private shapeOf(i: number): string {
    const w = this.w(i), inTime = (k: number) => this.w(k + 1) === "time" && /^(day|week|fortnight|month|year)s?'s?$/.test(this.w(k));
    if (w === "boxing" && this.w(i + 1) === "day") return "H";
    // "in 3 weeks' time"
    if (inTime(i)) return "f";
    if (i > 0 && inTime(i - 1)) return "U";
    // "in the sun", "on the march"
    if ((MONTH_OF.has(w) || SHORT_DAYS.includes(w)) && ARTICLES.has(this.w(i - 1))) return ".";
    if (/^\d{1,2}(st|nd|rd|th)$/.test(w)) return "T";
    const known = SHAPE.get(w), code = known ? "" : this.letters(i);
    return known ?? (code.length < 2 ? (/^[MWDHNIS]$/.test(code) ? code : ".") : /^N+$/.test(code) ? "N" : /[MIWH]/.test(code) ? "I" : ".");
  }
  /** The words from here on that can all be part of a date. */
  private run(from: number, to: number) { let end = from, code = ""; for (let x; end < to && (x = this.letters(end)); end++) code += x; return { end, code }; }
  private isDate(from: number, to: number) { const r = this.run(from, to); return r.end === to && SOME_DAY.test(r.code); }
  /**
   * The first word of a day that is left in the owner's words from `from` to `to`, although it may belong to the "when"; else -1.
   * `at`: the "when" stands before or behind these words. `own`: it names its day itself, so a day "for", "by" or "from" which
   * something is done belongs to the words. Without that, "the january 5 meeting" and "march 9 miles" after "to" still do.
   */
  strayDay(from: number, to: number, at: "before" | "behind", own: boolean, linked: boolean): number {
    while (to > from && ["please", "thanks", "thank", "you"].includes(this.w(to - 1))) to--;
    for (let i = from; i < to; i++) {
      const r = this.run(i, to);
      if (!r.code) continue;
      const a = i, first = this.w(a), last = this.w(r.end - 1);
      i = r.end;
      const loose = at === "behind" && r.end === to, open = loose && /N/.test(r.code) && /M/.test(r.code) && (JOINS.has(last) || this.raw[r.end - 1].endsWith(","));
      // "remind me thanksgiving to ...", "remind me the 5th about ...": what stands before the link is the day.
      const link = last === "to" || ["that", "about"].includes(this.w(r.end));
      if (a === from && !linked && (SOME_DAY.test(r.code) || /^n?o*S/.test(r.code) || (link && (/^n?o*[HM]/.test(r.code) || (/^n?o*N/.test(r.code) && /\D/.test(this.text(a, r.end - 1))))))) return a;
      // "1/5" is a day at the end, but not in "work on 1/2 of the essay".
      if (!SOME_DAY.test(r.code) && !(r.end === to ? r.code.includes("S") : /S$/.test(r.code))) continue;
      const again = ["and", "&", "or", "plus"].includes(first) || this.w(a - 1) === "again", governed = PREPOSITIONS.has(first) || (a > from && PREPOSITIONS.has(this.w(a - 1)));
      if (open || (again && r.end === to)) return a;
      if (own ? at === "before" || governed : at === "before" && governed) continue;
      if (r.end === to || (a > from && (!ARTICLES.has(first) || /^oN/.test(r.code)) && !ARTICLES.has(this.w(a - 1)) && (PREPOSITIONS.has(this.w(r.end)) || PREPOSITIONS.has(last) || ["with", "because", "if", "when", "so", "at"].includes(this.w(r.end))))) return a;
    }
    return -1;
  }
  /** "january 5" or "2027-01-05", not "tomorrow". */
  namesDay(when: When) { return !!when.parts.date && SOME_DAY.test(this.run(when.start, when.end).code); }
  /** Whether a "when" that starts with a month or a day goes on to the left: "5 – 7 january", "5, 6 january", "2027 january 5". */
  hasMoreBefore(when: When, from: number) {
    const k = when.start - 1, isNumber = (i: number) => i >= from && /^N+$/.test(this.letters(i));
    return /^o*[MN]/.test(this.run(when.start, when.end).code) && !!when.parts.date && (isNumber(k) || (JOINS.has(this.w(k)) && isNumber(k - 1)));
  }
  /** "read for 20 minutes": how long, not when. */
  howLong(before: number) { return [1, 2].some(k => { const d = this.w(before - k) === "for" ? this.duration(before - k + 1) : null; return !!d && d.unit < 1440 && d.end === before + 1; }); }
  /** "at 9, 12 and 18": more than one time. */
  moreTimes(when: When, j: number) { return !!when.parts.time && this.raw[when.end - 1].endsWith(",") && !!this.clock(j, true) && (this.raw[j].endsWith(",") || JOINS.has(this.w(j + 1))); }
  /** "every day", "once a year", "weekly" at the end of these words, or before a start or an end: they ask for a repeat. */
  repeats(from: number, to: number) {
    while (to > from && ["please", "thanks"].includes(this.w(to - 1))) to--;
    const closes = (end: number) => end === to || (end < to && (BOUNDS.has(this.w(end)) || ["first", "as", "but", "on", "at", "next", "and"].includes(this.w(end))));
    for (let i = from; i < to; i++) {
      const w = this.w(i), unit = (k: number) => UNIT.has(this.w(k)) || PERIODS.has(this.w(k));
      if (i > from && ARTICLES.has(this.w(i - 1))) continue;
      if (this.pluralDays(i, to)) return true;
      if ((ADJECTIVES.has(w) || w === "everyday") && closes(i + 1)) return true;
      if (w === "every" || w === "each") {
        const end = this.when(i)?.end ?? 0, r = this.run(i + 1, to);
        if ((end && closes(end)) || (/^[aN]*[MWU]/.test(r.code) && closes(r.end))) return true;
      }
      if (/^(once|twice|times)$/.test(w) && ["a", "an", "per", "each", "every"].includes(this.w(i + 1)) && unit(i + 2) && closes(i + 3)) return true;
    }
    return false;
  }
  private polite(from: number, to: number) { while (to > from && ["please", "thanks", "thank", "you", ""].includes(this.w(to - 1))) to--; return to; }
  /**
   * The first word of a day in words of every day ("in 3 months", "the day before christmas") that is left at an edge of the owner's words, else -1.
   * Only for a time that has no day of its own: "tomorrow at 9:00 to review what we sold in january" is clear.
   */
  looseDay(from: number, to: number, at: "before" | "behind", linked: boolean, minutes: number): number {
    to = this.polite(from, to);
    const part = [linked ? null : /^i[af]*P/.exec(this.shape.slice(from, to)), /i[af]*P$/.exec(this.shape.slice(from, to))].find(m => {
      const [start, end] = PART_OF_DAY[m ? this.w(from + m.index + m[0].length - 1) : ""] ?? [0, 2880];
      return ![minutes, minutes + 1440].some(x => x >= start && x <= end);
    });
    if (part) return from + part.index;
    if (!linked && STARTS_WITH_DAY.test(this.shape.slice(from, to))) return from;
    for (let end = to; end > from; end--) {
      if (end < to && !["with", "because", "if", "when", "so", "at", "about"].includes(this.w(end))) continue;
      const m = ENDS_WITH_DAY.exec(this.shape.slice(from, end));
      // "a table for the day after tomorrow", "by the end of the month": a day that something is for, not the day of the reminder.
      if (m && !(at === "before" && m.index > 0 && PREPOSITIONS.has(this.w(from + m.index - 1)))) return from + m.index;
    }
    return -1;
  }
  /** "take pills and at 20:00": a second time, else -1. "between 14:00 and 15:00" is none. */
  secondTime(from: number, to: number): number {
    to = this.polite(from, to);
    for (let i = from; i < to; i++) {
      if (!["and", "&", "or", "plus", "then", "again"].includes(this.w(i))) continue;
      const j = this.w(i + 1) === "again" ? i + 2 : i + 1;
      if (j >= to) continue;
      if (this.w(j) === "at" ? this.clock(j + 1, true) : this.clock(j, false)?.end === to && !(i > from && (this.clock(i - 1, true) || /^([ap]\.?m|o'?clock)$/.test(this.w(i - 1))))) return i;
    }
    return -1;
  }
  /** "on weekdays", "mondays and thursdays" up to the end of these words. */
  private pluralDays(i: number, to: number) {
    const j = this.w(i) === "on" ? i + 1 : i;
    return j < to && !ARTICLES.has(this.w(i - 1)) && !PREPOSITIONS.has(this.w(i - 1)) && PLURAL_DAYS.has(this.w(to - 1)) && this.words.slice(j, to).every(w => PLURAL_DAYS.has(w) || w === "and" || w === "&" || w === "on");
  }
  /** The first word of what starts, ends or thins out a repeat ("until friday", "for the next 2 weeks", "in july", "on weekdays") at an edge of these words, else -1. `gap`: days between two runs. */
  limit(from: number, to: number, gap: number, linked: boolean): number {
    to = this.polite(from, to);
    // "every 2 hours ... starting january 5 at 9:00"
    for (let k = Math.max(from + 1, to - 3); k < to; k++) if (this.time(k)?.end === to) { to = k; break; }
    // A limit is a few words: more of them make a sentence of their own.
    for (let i = Math.max(from, to - 12); i < to; i++) if (this.limits(i, to, from, gap)) return i;
    if (!linked) for (let end = from + 2; end <= Math.min(to, from + 9); end++) if (this.limits(from, end, from, gap)) return from;
    return -1;
  }
  private limits(i: number, to: number, from: number, gap: number): boolean {
    const w = this.w(i), before = i > from ? this.w(i - 1) : "", rest = this.words.slice(i + 1, to), code = this.shape.slice(i + 1, to), has = (...x: string[]) => x.some(y => rest.includes(y));
    if (this.pluralDays(i, to)) return true;
    // "january 5" that nothing leads in: "take pills, last time january 5". "first on january 5" too.
    if ((!PREPOSITIONS.has(before) && !ARTICLES.has(before) && !["on", "in", "at"].includes(before) && w !== "on") || (w === "on" && ["first", "last", "next", "again"].includes(before)))
      if (this.isDate(i, to) && /M.*[NT]|[NT].*M|I/.test(this.shape.slice(i, to))) return true;
    if (!code || code.includes(".") || ARTICLES.has(before)) return false;
    const day = /[UMWHDIQTS]/.test(code), past = has("last", "past", "previous");
    if (ALWAYS_BOUNDS.has(w) || (w === "to" && before === "up") || (w === "of" && before === "as")) return day;
    // "the tasks from last week" and "the emails from the week" are things; "from next week on" is a start.
    if (w === "from") return !past && (/[MWHDIQTS]/.test(code) || has("next") || (day && /^on(wards?)?$/.test(rest[rest.length - 1])));
    if (w === "before" || w === "by") return /I|H|T|M.*N|N.*M/.test(code);
    if ((w === "in" || w === "during" || w === "over" || w === "throughout") && /^a?f*[MQ]$/.test(code)) return !past;
    const unit = UNIT_DAYS[rest[rest.length - 1].replace(/s$/, "")];
    if (!unit || past) return false;
    // "take pills this week", but not "the plan for this week".
    if (w === "this") return rest.length === 1 && !PREPOSITIONS.has(before) && unit > gap;
    // "cook for the next 3 days" every Sunday is a thing to do; the same words every day are an end. "for the week" names no length.
    if (w !== "for" && w !== "over" && w !== "during" && w !== "throughout") return false;
    const counted = rest.find(x => /^\d+$/.test(x) || COUNTS.has(x)), count = counted ? Number(counted) || NUMBER.get(counted) || 2 : has("few", "couple", "several") ? 2 : 1;
    return (!!counted || w === "during" || w === "throughout" || ["a", "an"].includes(rest[0]) || has("next", "coming", "following", "few", "couple", "several", "rest", "remaining", "whole")) && count * unit > gap;
  }
  /** An example with a date that is surely ahead. */
  onDay(day = this.day(7)) { return `remind me on ${day} at 9:00 to call Sam`; }
  private unknown(i: number, end: number, hint: string, example = REPEAT): Part { return { kind: "other", end, ask: ask(`I do not know ${quote(this.text(i, end))}. ${hint}`, example) }; }

  /** The part of a "when" that starts at this word, or null. `afterTime`: a time of day stands right before it. */
  private part(i: number, afterTime: boolean): Part | null {
    const w = this.w(i), next = this.w(i + 1), on = w === "on" ? 1 : 0;
    if (w === "in") {
      const d = this.duration(i + 1);
      if (!d) return null;
      return d.unit >= 1440 ? { kind: "date", date: this.day(d.minutes / 1440), end: d.end } : { kind: "relative", n: d.minutes, end: d.end };
    }
    if (w === "today" || w === "tomorrow") return { kind: "date", date: this.day(w === "today" ? 0 : 1), end: i + 1 };
    const later = w === "the" ? i + 1 : i;
    if (this.w(later) === "day" && this.w(later + 1) === "after" && this.w(later + 2) === "tomorrow") return { kind: "date", date: this.day(2), end: later + 3 };
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(this.w(i + on));
    if (iso) {
      const date = `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
      return { kind: "date", date, end: i + on + 1, ask: realDate(date) ? undefined : ask(`${date} is not a date.`, this.onDay()) };
    }
    const named = this.namedDate(i, afterTime);
    if (named) return named;
    // 5/1 is in May for some and in January for others.
    if (on && /^\d{1,2}\/\d{1,2}(\/\d{2,4})?$/.test(next) && this.atEdge(i, i + 2, afterTime)) return { kind: "date", end: i + 2, ask: ask(`${quote(next)} can be read in two ways. Write the date as year-month-day, such as ${this.day(7)}.`, this.onDay()) };
    const weekday = this.w(i + on) === "next" || this.w(i + on) === "this" ? DAY_OF.get(this.w(i + on + 1)) ?? -1 : -1;
    if (weekday >= 0 && this.atEdge(i, i + on + 2, afterTime)) {
      const away = (weekday - new Date(`${this.day(0)}T00:00Z`).getUTCDay() + 7) % 7 || 7, first = this.day(away), end = i + on + 2, said = quote(this.text(i + on, end));
      return { kind: "date", end, ask: ask(this.w(i + on) === "next" ? `${said} can be ${first} or ${this.day(away + 7)}. Say which date.` : `Say the date for ${said}, such as ${first}.`, this.onDay(first)) };
    }
    if (w === "daily" || w === "everyday") return { kind: "daily", end: i + 1 };
    if (w === "hourly") return { kind: "interval", n: 60, end: i + 1 };
    if (w === "monthly") return { kind: "month", end: i + 1 };
    if (w === "tonight") return this.unknown(i, i + 1, `Say "today" and a time such as 20:00.`, EXAMPLE);
    if (ADJECTIVES.has(w)) return this.unknown(i, i + 1, "Say which days, or which day of the month.");
    if (PERIODS.has(next) && (w === "this" || w === "next")) return this.unknown(i, i + 2, `Say "today", "tomorrow" or a date such as ${this.day(7)}, and a time.`, `remind me on ${this.day(7)} at 9:00 to call Sam`);
    if (this.w(i + on) === "weekdays") return { kind: "days", days: [1, 2, 3, 4, 5], end: i + on + 1 };
    if (this.w(i + on) === "weekends") return { kind: "days", days: [0, 6], end: i + on + 1 };
    const every = this.w(i + on) === "every" || this.w(i + on) === "each", j = i + on + (every ? 1 : 0);
    if (every) {
      const x = this.w(j);
      if (x === "day") return { kind: "daily", end: j + 1 };
      if (x === "single" && this.w(j + 1) === "day") return { kind: "daily", end: j + 2 };
      if (x === "weekday" || x === "weekdays") return { kind: "days", days: [1, 2, 3, 4, 5], end: j + 1 };
      if (x === "weekend" || x === "weekends") return { kind: "days", days: [0, 6], end: j + 1 };
      if (x === "month") return { kind: "month", end: j + 1 };
      if (x === "week") return this.unknown(i, j + 1, `Say which day, such as "every Monday".`, "every monday at 9:00 plan the week");
      if (x === "quarter" || x === "year") return this.unknown(i, j + 1, "The longest repeat is every month.", MONTHLY);
      if (PERIODS.has(x)) return this.unknown(i, j + 1, `Say "every day" and a time such as 20:00.`);
      if (x === "other" || x === "second") return this.unknown(i, j + 2, "I can repeat on days of the week, every month, or every few hours or minutes.");
      const d = x === "hour" || x === "minute" ? { minutes: UNIT.get(x)!, unit: 1, end: j + 1 } : this.duration(j);
      if (d && d.unit >= 1440) return this.unknown(i, d.end, "I can repeat on days of the week, every month, or every few hours or minutes.");
      if (d) return { kind: "interval", n: d.minutes, end: d.end, ask: d.minutes < 30 ? ask("The shortest repeat is every 30 minutes.", "every 30 minutes from 9:00 to 17:00 drink water") : d.minutes > 720 ? ask(`The longest repeat within a day is every 12 hours. For more, say "every day" and a time.`, REPEAT) : undefined };
    }
    const days = this.weekdays(j, every || !!on);
    if (days) return { kind: "days", days: days.days, single: !every && !days.plural, end: days.end };
    const monthday = this.monthday(i);
    if (monthday) return monthday;
    const window = this.window(i);
    if (window) return window;
    const at = w === "at", t = this.clock(at ? i + 1 : i, at);
    return t ? { kind: "time", n: t.n, midnight: t.midnight, bare: !at, end: t.end, ask: t.ask } : null;
  }
  /** The longest "when" that starts at this word. A time alone needs "at": "read page 8:30" names no time. */
  when(start: number): When | null {
    const parts: When["parts"] = {};
    let end = start;
    for (let p = this.part(end, false); p && !parts[p.kind] && fits([...Object.keys(parts), p.kind]); p = this.part(end, !!parts.time)) { parts[p.kind] = p; end = p.end; }
    const kinds = Object.keys(parts);
    return !kinds.length || (kinds.length === 1 && parts.time?.bare) ? null : { parts, start, end };
  }
  /** Another "when" between these words that would complete the first one: the owner may mean both together. */
  also(first: When, from: number, to: number): When | null {
    for (let i = from; i < to; i++) {
      const x = this.when(i);
      if (!x || x.end > to) continue;
      i = x.end - 1;
      // "the daily report", "on the 2nd floor", "pack for tomorrow": there the time words describe the thing itself.
      if (x.end !== to && ((x.end === x.start + 1 && ADJECTIVES.has(this.w(x.start))) || (x.parts.monthday && !x.parts.month && !x.parts.monthday.monthly))) continue;
      if (x.start > from && PREPOSITIONS.has(this.w(x.start - 1))) continue;
      const kinds = Object.keys(x.parts);
      if (kinds.every(k => !(k in first.parts)) && fits([...Object.keys(first.parts), ...kinds])) return x;
    }
    return null;
  }
  isTimeWord(i: number) {
    const w = this.w(i);
    return TIME_WORDS.has(w) || DAY_OF.has(w) || /^\d{1,2}(st|nd|rd|th)$/.test(w) || /^\d{1,2}[:.]\d{2}/.test(w) || /^\d{1,2}([ap]\.?m)$/.test(w) || /^\d{1,4}[-/.]\d{1,2}([-/.]\d{1,4})?$/.test(w)
      || this.isDate(i, i + 1);
  }
  /** Like isTimeWord, but "may", "march" and "sun" only where they stand for a month or a day. */
  meansTime(i: number) {
    const w = this.w(i), before = this.w(i - 1);
    if (HOLIDAYS.has(w)) return ["on", "at", "this", "next"].includes(before) || HOLIDAYS.has(before);
    if (MONTH_OF.has(w)) return this.dayNumber(i + 1) !== null || this.dayNumber(i - 1) !== null || ORDINALS.has(this.w(i + 1)) || ["in", "on", "of", "by", "until", "next", "last", "this", "every", "each"].includes(before);
    return SHORT_DAYS.includes(w) ? ["on", "next", "last", "this", "every", "each"].includes(before) : this.isTimeWord(i) && !this.isThing(i);
  }
  /** "plan the week": a thing to do, not a time. "later in the week" is a time. */
  isThing(i: number) {
    return ["the", "my", "our", "your", "a"].includes(this.w(i - 1)) && !PREPOSITIONS.has(this.w(i - 2)) && !["in", "on", "at", "during"].includes(this.w(i - 2));
  }
}

/** The parts of one "when" → its trigger, or what is missing or not possible. */
function resolve(parts: When["parts"], s: Sentence): { trigger: Trigger } | (Ask & { missing?: true }) {
  const { now, timeZone } = s.ctx, unclear = Object.values(parts).find(p => p.ask);
  if (unclear) return unclear.ask!;
  const { relative, date, time, days, month, monthday, interval, window } = parts;
  const missing = (problem: string, example: string) => ({ ...ask(problem, example), missing: true as const });
  const once = (day: string, minutes: number): { trigger: Trigger; at: number } => {
    const [y, m, d] = day.split("-").map(Number);
    return { trigger: { type: "once", at: `${day}T${clock(minutes)}`, timeZone }, at: localToUtc(timeZone, { y, m, d, h: Math.floor(minutes / 60), mi: minutes % 60 }).utc };
  };
  const onDay = `remind me on ${s.day(7)} at 9:00 to call Sam`;
  if (relative) {
    if (!relative.n) return ask("That is now. Say at least one minute.", "remind me in 20 minutes to call Sam");
    // A schedule knows whole minutes: rounded up, so it is never early.
    const at = Math.ceil((now + relative.n * MINUTE) / MINUTE) * MINUTE, w = wallOf(timeZone, at);
    const r = once(`${w.y}-${String(w.m).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`, w.h * 60 + w.mi);
    if (at > now + 364 * DAY) return ask("That is more than a year away.", onDay);
    // In the hour that a clock change repeats, the wall time names the first one, which may be over.
    return r.at === at ? { trigger: r.trigger } : ask("The clocks go back around then, so that moment has no clear time. Say a date and a time.", onDay);
  }
  if (days?.single && !(interval && days.days!.length > 1)) {
    const name = DAYS[days.days![0]], today = new Date(`${s.day(0)}T00:00Z`).getUTCDay();
    return ask(`${quote(name)} can be one day or every week. Say "every ${name}", or a date such as ${s.day((days.days![0] - today + 7) % 7 || 7)}.`, `every ${name} at 9:00 call Sam`);
  }
  const list = days?.days && days.days.length < 7 ? { days: days.days } : {};
  if (interval) {
    const trigger: Trigger = { type: "interval", everyMinutes: interval.n!, start: clock(window?.n ?? 0), end: clock(window?.to ?? 1439), timeZone, ...list };
    return { trigger };
  }
  if (window) return missing(`How often between ${clock(window.n!)} and ${clock(window.to!)}? Say "every hour" or "every 2 hours" in front of it.`, HOURLY);
  if (month || monthday) {
    if (!monthday) return missing(`On which day of the month? Say "on the 1st" or "on the last day".`, MONTHLY);
    if (!month && !monthday.monthly) return ask(`Is that every month, or once? Say "of every month", or a date such as ${s.day(7)}.`, MONTHLY);
  }
  if (!time) return missing("At what time?", date ? EXAMPLE : monthday ? MONTHLY : REPEAT);
  if (time.midnight && (date || days || monthday)) return ask("Midnight is both the start and the end of a day. Say 00:00 or 23:59.", "remind me tomorrow at 23:59 to call Sam");
  if (monthday) return { trigger: { type: "monthly", day: monthday.n!, time: clock(time.n!), timeZone } };
  if (parts.daily || days) return { trigger: { type: "daily", time: clock(time.n!), timeZone, ...list } };
  let r = once(date?.date ?? s.day(0), time.n!);
  // Only "at 18:00" means the next one; a day that is said stays that day.
  if (!date && r.at <= now) r = once(s.day(1), time.n!);
  if (r.at <= now) return ask(date!.date === s.day(0) ? `${clock(time.n!)} today has already passed.` : `${date!.date} ${clock(time.n!)} is in the past.`);
  if (r.at > now + 364 * DAY) return ask("That is more than a year away.", onDay);
  return { trigger: r.trigger };
}

// ── the "what" ─────────────────────────────────────────────────────────────────────────────────────────────────────

const plainName = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
const unquote = (s: string) => /^["'“‘](.+)["'”’]$/.exec(s)?.[1].trim() ?? s;
type Work = { file: { task: "check" | "summarize"; root: string; label: string; path: string } } | { research: string } | { goal: string } | { remind: string } | Ask;

/** "check <file> in <folder>", "summarize <file> in <folder>", "research <question>", and "run goal / goal <text>"; all other words are a reminder. */
function work(s: Sentence, from: number, reminder: boolean): Work {
  const n = s.words.length, verb = s.w(from), task = verb === "check" ? "check" as const : verb === "summarize" || verb === "summarise" ? "summarize" as const : null;
  const text = s.text(from, n), rest = s.text(from + 1, n);
  if (!text) return ask("What should I remind you of?");
  if (!reminder && verb === "research") {
    if (!rest) return ask("What should I research?", "every weekday at 8:00 research AI chip news");
    return rest.length > 500 ? ask("A research question has at most 500 characters.", "every weekday at 8:00 research AI chip news") : { research: rest };
  }
  if (!reminder && ((verb === "run" && s.w(from + 1) === "goal") || verb === "goal")) {
    const goalText = verb === "run" ? s.text(from + 2, n) : rest;
    if (!goalText) return ask("What should the goal work on?", "every friday at 18:00 run goal polish the landing page");
    return goalText.length > 1000 ? ask("A goal has at most 1000 characters.", "every friday at 18:00 run goal polish the landing page") : { goal: goalText };
  }
  if (!reminder && task) {
    const splits = s.words.flatMap((w, k) => w === "in" && k > from + 1 && k < n - 1 ? [k] : []), folders = s.ctx.folders;
    const listed = folders.length ? `I may read: ${folders.map(f => f.label).join(", ")}.` : "You have not added a folder yet.";
    const example = folders.length ? `every day at 18:00 check notes.md in ${folders[0].label}` : REPEAT;
    for (const k of splits) {
      const said = unquote(s.raw.slice(k + 1).join(" ").replace(/[.,;:!?]+$/, "")), names = [said, said.replace(/^the /i, "").replace(/ folder$/i, "")].map(plainName);
      const byLabel = folders.filter(f => names.includes(plainName(f.label))), found = byLabel.length ? byLabel : folders.filter(f => names.includes(f.id));
      if (found.length > 1) return ask(`Two folders are called ${quote(found[0].label)}. Give one of them another name first.`);
      if (!found.length) continue;
      const path = unquote(s.text(from + 1, k));
      if (/,|\.\w{1,8}["'”’]? and \S/.test(path)) return ask("I can take one file at a time.", example);
      if (task === "summarize" && !s.ctx.model) return ask("A summary needs a model on this computer. Choose a local model first.", example);
      return { file: { task, root: found[0].id, label: found[0].label, path } };
    }
    if (splits.length) return ask(`I know no folder ${quote(s.text(splits[splits.length - 1] + 1, n))}. ${listed} For a reminder, begin with "remind me to".`, example);
    if (/\.[a-z0-9]{1,8}$/i.test(unquote(rest))) return ask(`In which folder is ${quote(rest)}? ${listed}`, example);
  }
  return text.length > 200 ? ask("A reminder has at most 200 characters.") : { remind: text };
}

const list = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
function whenText(t: Trigger, s: Sentence): string {
  if (t.type === "condition") return "";
  if (t.type === "once") {
    const [date, time] = t.at.split("T"), [y, m, d] = date.split("-").map(Number);
    return `${date === s.day(0) ? "Today" : date === s.day(1) ? "Tomorrow" : `On ${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]} ${y}`} at ${time}`;
  }
  if (t.type === "monthly") return t.day === 31 ? `On the last day of every month at ${t.time}` : `On day ${t.day} of every month at ${t.time}${t.day > 28 ? " (on the last day of a shorter month)" : ""}`;
  // Monday first, as people read a week.
  const days = [...t.days ?? []].sort((a, b) => (a + 6) % 7 - (b + 6) % 7), names = days.join() === "1,2,3,4,5" ? "weekday" : list(days.map(d => DAYS[d]));
  if (t.type === "daily") return `Every ${names || "day"} at ${t.time}`;
  return `Every ${everyText(t.everyMinutes)} ${t.start === "00:00" && t.end === "23:59" ? "day and night" : `from ${t.start} to ${t.end}`}${names ? `, every ${names}` : ""}`;
}

// ── the sentence ───────────────────────────────────────────────────────────────────────────────────────────────────

function read(text: string, ctx: DraftContext): Draft {
  const typed = text.trim();
  if (!typed) return ask("Tell me what to do and when.");
  if (typed.length > MAX_TEXT) return ask(`That is too long. An automation has at most ${MAX_TEXT} characters.`);
  if (!ctx.timeZone || !validTimeZone(ctx.timeZone)) return ask("I need your time zone to plan this.");
  // "/every weekday 8:00 stand up" is the sentence without the slash; "/every every day" is one "every" too many.
  const command = /^\/(every|remind)(?=\s|$)/i.exec(typed)?.[1].toLowerCase();
  const s = new Sentence(command ? typed.slice(1).replace(/^(\w+)\s+\1(?=\s|$)/i, "$1") : typed, ctx), n = s.words.length;
  /** The word after "remind me" (only "/remind" may leave out "me"), or the same word. */
  const intro = (i: number) => s.w(i) !== "remind" ? i : s.w(i + 1) === "me" ? i + 2 : command === "remind" && i === 0 ? 1 : i;
  const linkAt = (i: number, reminder: boolean) => s.w(i) === "to" || (reminder && ["about", "that", "of"].includes(s.w(i)));
  const skip = (i: number) => { while (i < n && !s.w(i).replace(/[-–—|]/g, "")) i++; return i; };
  /** The owner's own words in an order that is clear. */
  const clearly = (when: string, words: string) => {
    // What may be a leftover of the time stays out of the example: copied with it, it would set another day than the one that was meant.
    const x = new Sentence(words, ctx);
    if (!x.words.length || GOES_ON.has(x.w(0)) || /\d/.test(words) || x.words.some((w, i) => x.isTimeWord(i) || ORDINALS.has(w) || HOLIDAYS.has(w) || MISSPELLED.has(w) || ["now", "later", "soon", "fortnight"].includes(w))) return s.onDay();
    return !reminder && /^(check|summari[sz]e) .+ in /i.test(words) ? `${when} ${words}` : !reminder && /^(research|run goal|goal:?)\s+/i.test(words) ? `${when} ${words}` : `remind me ${when} to ${words}`;
  };
  const both = (a: When, b: When, words: string) => {
    const r = resolve({ ...a.parts, ...b.parts }, s);
    return "trigger" in r || r.missing ? ask("Say the whole time in one place, so I do not mix it up with your words.", clearly(`${s.text(a.start, a.end)} ${s.text(b.start, b.end)}`, words)) : r;
  };
  const wrong = (known: string, other: string) => ask(`I understood ${quote(known)}, but not ${quote(other)} beside it.`, `remind me on ${s.day(7)} at 9:00 to call Sam`);

  /** What is left in the owner's words, from `a` to `b`, although it belongs to the "when"; null when nothing is. */
  const leftover = (trigger: Trigger, w: When, a: number, b: number, at: "before" | "behind"): Ask | null => {
    const once = trigger.type === "once", own = !once || !!w.parts.date || !!w.parts.relative, known = s.text(w.start, w.end);
    if (once && s.repeats(a, b)) return ask("Is that once, or again and again? I cannot start or end a repeat on a date yet.", REPEAT);
    const stray = s.strayDay(a, b, at, own, linked), loose = stray >= 0 || own ? stray : s.looseDay(a, b, at, linked, w.parts.time?.n ?? 0), more = loose >= 0 ? loose : s.secondTime(a, b);
    if (more >= 0) return wrong(known, s.text(more, b));
    const days = trigger.type === "daily" || trigger.type === "interval" ? trigger.days?.length ?? 7 : 0;
    const limit = once ? -1 : s.limit(a, b, days ? 7 / days : 31, linked);
    return limit < 0 ? null : ask(`I cannot start, end or skip a repeat on a date yet, and I am not sure about ${quote(s.text(limit, b))}. Leave that out, and stop it when you no longer need it.`, REPEAT);
  };

  let from = skip(intro(0)), reminder = from > 0, end = n;
  let linked = reminder && linkAt(from, true);
  if (linked) from++;
  if (!linked) s.head = from;
  let when = linked ? null : s.when(from);
  if (when) {
    let j = skip(when.end);
    if (!reminder && intro(j) > j) { j = intro(j); reminder = true; }
    linked = linkAt(j, reminder);
    if (linked) j++;
    const r = resolve(when.parts, s), other = s.also(when, j, n);
    if (!("trigger" in r) && !r.missing) return r;
    if (other) return both(when, other, [s.text(j, other.start), s.text(other.end, n)].filter(Boolean).join(" "));
    if (!("trigger" in r)) {
      // "daily standup every weekday at 9:00": the first word only describes the thing.
      if (when.end !== when.start + 1 || !ADJECTIVES.has(s.w(when.start)) || when.end === n) return r;
      when = null;
    } else {
      const going = j < n && (linked ? /^\d{1,2}([:.]\d{2})?([ap]\.?m)?$/.test(s.w(j)) : GOES_ON.has(s.w(j)) || s.isTimeWord(j));
      if (going || s.moreTimes(when, j)) return wrong(s.text(when.start, when.end), s.text(j, Math.min(j + 2, n)));
      const left = leftover(r.trigger, when, j, n, "before");
      if (left) return left;
      from = j;
    }
  }
  if (!when) {
    for (let i = from; i < n && !when; i++) { const x = s.when(i); if (x?.end === n) when = x; }
    if (!when) {
      for (let i = from; i < n; i++) if (s.meansTime(i)) return ask(`I do not understand the time in this. Say one time at the start or at the end, with a date such as ${s.day(7)}.`, s.onDay());
      // Between "remind me" and "to" there may be a day that this grammar does not know.
      return ask("When should that happen? Say it at the start or at the end.", reminder && !linked ? s.onDay() : clearly("tomorrow at 9:00", s.text(from, n)));
    }
    const before = when.start - 1, r = resolve(when.parts, s);
    if (!("trigger" in r) && !r.missing) return r;
    const other = s.also(when, from, when.start);
    if (other) return both(other, when, [s.text(from, other.start), s.text(other.end, when.start)].filter(Boolean).join(" "));
    if (!("trigger" in r)) return r;
    const left = leftover(r.trigger, when, from, when.start, "behind");
    if (left) return left;
    const w = s.w(before), thing = ARTICLES.has(s.w(before - 1));
    // "push the release through at 18:00" is a thing to do; "pills through january 5" is not.
    const bound = ["starting", "beginning", "commencing"].includes(w) ? !thing : ["effective", "ending", "through", "thru"].includes(w) && !thing && s.namesDay(when);
    if (before >= from && (LEADS_IN.has(w) || bound || s.hasMoreBefore(when, from) || (PREPOSITIONS.has(w) && s.w(when.start) !== "at") || (s.isTimeWord(before) && !s.isThing(before) && !s.howLong(before))))
      return wrong(s.text(when.start, when.end), s.text(Math.max(from, before - 1), when.start));
    end = when.start;
  }
  const r = resolve(when.parts, s);
  if (!("trigger" in r)) return r;
  const what = work(new Sentence(s.text(skip(from), end).replace(/\s[-–—|]$/, ""), ctx), 0, reminder);
  if ("ok" in what) return what;

  const { trigger } = r, projectId = ctx.projectId ?? "personal";
  const [y, m, d, h, mi] = trigger.type === "once" ? trigger.at.split(/[-T:]/).map(Number) : [];
  const at = trigger.type === "once" ? localToUtc(trigger.timeZone, { y, m, d, h, mi }).utc : null;
  const expiresAt = at === null ? ctx.now + 365 * DAY : at + DAY;
  const file = "file" in what ? what.file : null;
  const research = "research" in what ? what.research : null;
  const goal = "goal" in what ? what.goal : null;
  const words = file
    ? `${file.task === "check" ? "Check" : "Summarize"} ${file.path}`
    : research !== null
      ? `Research: ${research}`
      : goal !== null
        ? `Goal: ${goal}`
        : (what as { remind: string }).remind;
  const title = words.length > 120 ? `${cut(words, 119)}…` : words;
  const action = file
    ? fileAction({ task: file.task, root: file.root, files: [file.path], model: ctx.model ?? "", review: true, title, projectId, background: false, maxModelCalls: file.task === "check" ? 0 : 4, maxMinutes: 30, expiresAt: expiresAt + DAY })
    : research !== null
      ? { type: "research" as const, question: research }
      : goal !== null
        ? { type: "goal" as const, goal, hours: 1, model: ctx.model ?? null }
        : { type: "remind" as const, text: words };
  const doing = file
    ? `${words.replace(/^./, c => c.toLowerCase())} in ${quote(file.label)}${file.task === "summarize" ? ` with ${ctx.model}` : ""}`
    : research !== null
      ? `research "${research}"`
      : goal !== null
        ? `run goal "${goal}"`
        : `remind you "${words}"`;
  return {
    ok: true, file: file && { root: file.root, path: file.path },
    spec: { title, projectId, trigger, action, expiresAt, maxRunsPerDay: Math.max(4, slotsPerDay(trigger)),
      // A one-time reminder that is late because the computer slept still helps; a repeating one simply comes again.
      missedPolicy: trigger.type === "once" ? "run_once" : "skip" },
    say: `${whenText(trigger, s)}: ${doing}.${at !== null && at > ctx.now + 30 * DAY ? " Your approval lasts 30 days, so I ask you again after that." : ""}`,
  };
}

/** The answer to one typed sentence. An example that would not work itself is replaced by one that does. */
export function parseSchedule(text: string, ctx: DraftContext): Draft {
  const r = read(text, ctx);
  return r.ok || r.example === EXAMPLE || read(r.example, ctx).ok ? r : { ...r, example: EXAMPLE };
}
