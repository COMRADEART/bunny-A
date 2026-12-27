// QW-A typed automation grammar tests: pure, fixed clock and time zones, no model, never guesses.
import test from "node:test";
import assert from "node:assert/strict";
import { ScheduleSpecSchema, slotsPerDay, type Trigger } from "./ma4/proactive.ts";
import { parseSchedule, type DraftContext } from "./ma4/schedule-text.ts";

/** Sat 24 Oct 2026 12:00 UTC. */
const NOW = Date.UTC(2026, 9, 24, 12, 0);
const DAY = 86_400_000;
const FOLDERS = [
  { id: "atlas-docs", label: "Atlas Docs" },
  { id: "notes", label: "Notes" },
] as const;
const CTX: DraftContext = { now: NOW, timeZone: "UTC", model: "qwen2.5-coder:7b", folders: FOLDERS };

type OkExpect = {
  ok: true;
  trigger: Trigger;
  remind?: string;
  file?: { task: "check" | "summarize"; root: string; path: string };
  projectId?: string;
  missedPolicy?: "skip" | "run_once";
  maxRunsPerDay?: number;
  sayMatch?: RegExp;
  ctx?: Partial<DraftContext>;
};
type AskExpect = {
  ok: false;
  problemMatch: RegExp;
  noPaths?: boolean;
  ctx?: Partial<DraftContext>;
};
type Case = [sentence: string, expect: OkExpect | AskExpect];

const CASES: readonly Case[] = [
  // ── intervals: every hour, hourly, every N hours/minutes, windows, weekdays, both orders ──
  ["every hour drink water", { ok: true, trigger: { type: "interval", everyMinutes: 60, start: "00:00", end: "23:59", timeZone: "UTC" }, remind: "drink water", maxRunsPerDay: 24 }],
  ["hourly stand up", { ok: true, trigger: { type: "interval", everyMinutes: 60, start: "00:00", end: "23:59", timeZone: "UTC" }, remind: "stand up", maxRunsPerDay: 24 }],
  ["every 2 hours stretch", { ok: true, trigger: { type: "interval", everyMinutes: 120, start: "00:00", end: "23:59", timeZone: "UTC" }, remind: "stretch", maxRunsPerDay: 12 }],
  ["every 45 minutes check posture", { ok: true, trigger: { type: "interval", everyMinutes: 45, start: "00:00", end: "23:59", timeZone: "UTC" }, remind: "check posture", maxRunsPerDay: 32 }],
  ["every 30 minutes check inbox", { ok: true, trigger: { type: "interval", everyMinutes: 30, start: "00:00", end: "23:59", timeZone: "UTC" }, remind: "check inbox", maxRunsPerDay: 48 }],
  ["every hour from 9 to 17 drink water", { ok: true, trigger: { type: "interval", everyMinutes: 60, start: "09:00", end: "17:00", timeZone: "UTC" }, remind: "drink water", maxRunsPerDay: 9 }],
  ["every hour from 9 to 17 on weekdays drink water", { ok: true, trigger: { type: "interval", everyMinutes: 60, start: "09:00", end: "17:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, remind: "drink water", maxRunsPerDay: 9 }],
  ["every hour on weekdays from 9 to 17 drink water", { ok: true, trigger: { type: "interval", everyMinutes: 60, start: "09:00", end: "17:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, remind: "drink water", maxRunsPerDay: 9 }],
  ["every 2 hours between 9am and 5pm on weekdays rest eyes", { ok: true, trigger: { type: "interval", everyMinutes: 120, start: "09:00", end: "17:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, remind: "rest eyes", maxRunsPerDay: 5 }],
  ["every 45 minutes from 9 to 5pm hydrate", { ok: true, trigger: { type: "interval", everyMinutes: 45, start: "09:00", end: "17:00", timeZone: "UTC" }, remind: "hydrate", maxRunsPerDay: 11 }],
  ["drink water every hour from 9 to 17 on weekdays", { ok: true, trigger: { type: "interval", everyMinutes: 60, start: "09:00", end: "17:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, remind: "drink water", maxRunsPerDay: 9 }],
  ["remind me every 2 hours from 09:00 to 17:00 to blink", { ok: true, trigger: { type: "interval", everyMinutes: 120, start: "09:00", end: "17:00", timeZone: "UTC" }, remind: "blink", maxRunsPerDay: 5 }],
  ["every 12 hours take medicine", { ok: true, trigger: { type: "interval", everyMinutes: 720, start: "00:00", end: "23:59", timeZone: "UTC" }, remind: "take medicine", maxRunsPerDay: 4 }],
  ["every half an hour from 9 to 12 check the oven", { ok: true, trigger: { type: "interval", everyMinutes: 30, start: "09:00", end: "12:00", timeZone: "UTC" }, remind: "check the oven", maxRunsPerDay: 7 }],

  // ── daily and weekdays ──
  ["every day at 8:00 review the plan", { ok: true, trigger: { type: "daily", time: "08:00", timeZone: "UTC" }, remind: "review the plan" }],
  ["daily at 20:30 close tabs", { ok: true, trigger: { type: "daily", time: "20:30", timeZone: "UTC" }, remind: "close tabs" }],
  ["every weekday at 8am stand up", { ok: true, trigger: { type: "daily", time: "08:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, remind: "stand up" }],
  ["weekends at 10:00 water plants", { ok: true, trigger: { type: "daily", time: "10:00", timeZone: "UTC", days: [0, 6] }, remind: "water plants" }],
  ["every monday and thursday at 9:00 check invoices", { ok: true, trigger: { type: "daily", time: "09:00", timeZone: "UTC", days: [1, 4] }, remind: "check invoices" }],
  ["stand up every weekday at 8:00", { ok: true, trigger: { type: "daily", time: "08:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, remind: "stand up" }],
  ["remind me to take vitamins every day at 8.30 pm", { ok: true, trigger: { type: "daily", time: "20:30", timeZone: "UTC" }, remind: "take vitamins" }],
  ["every day at noon eat lunch", { ok: true, trigger: { type: "daily", time: "12:00", timeZone: "UTC" }, remind: "eat lunch" }],
  ["every day at midnight rotate logs", { ok: true, trigger: { type: "daily", time: "00:00", timeZone: "UTC" }, remind: "rotate logs" }],

  // ── monthly ──
  ["every month on the 15th at 9:00 pay rent", { ok: true, trigger: { type: "monthly", day: 15, time: "09:00", timeZone: "UTC" }, remind: "pay rent" }],
  ["on the 1st of every month at 9:00 export budget", { ok: true, trigger: { type: "monthly", day: 1, time: "09:00", timeZone: "UTC" }, remind: "export budget" }],
  ["on the last day of every month at 18:00 close books", { ok: true, trigger: { type: "monthly", day: 31, time: "18:00", timeZone: "UTC" }, remind: "close books", sayMatch: /last day of every month/ }],
  ["every month on the 30th at 10:00 send report", { ok: true, trigger: { type: "monthly", day: 30, time: "10:00", timeZone: "UTC" }, remind: "send report", sayMatch: /shorter month/ }],
  ["pay rent on the 1st of every month at 9:00", { ok: true, trigger: { type: "monthly", day: 1, time: "09:00", timeZone: "UTC" }, remind: "pay rent" }],
  ["remind me to archive receipts every month on the 15th at 19:00", { ok: true, trigger: { type: "monthly", day: 15, time: "19:00", timeZone: "UTC" }, remind: "archive receipts" }],

  // ── one-time: today, tomorrow, ISO date, relative, bare "at 18:00" ──
  ["today at 18:00 buy milk", { ok: true, trigger: { type: "once", at: "2026-10-24T18:00", timeZone: "UTC" }, remind: "buy milk", missedPolicy: "run_once" }],
  ["tomorrow at 9:00 call Sam", { ok: true, trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" }, remind: "call Sam", missedPolicy: "run_once" }],
  ["on 2027-01-05 at 9:00 renew license", { ok: true, trigger: { type: "once", at: "2027-01-05T09:00", timeZone: "UTC" }, remind: "renew license", missedPolicy: "run_once", sayMatch: /30 days/ }],
  ["remind me in 20 minutes to check the kettle", { ok: true, trigger: { type: "once", at: "2026-10-24T12:20", timeZone: "UTC" }, remind: "check the kettle", missedPolicy: "run_once" }],
  ["remind me in 2 hours to join the call", { ok: true, trigger: { type: "once", at: "2026-10-24T14:00", timeZone: "UTC" }, remind: "join the call", missedPolicy: "run_once" }],
  ["remind me to check the kettle in 20 minutes", { ok: true, trigger: { type: "once", at: "2026-10-24T12:20", timeZone: "UTC" }, remind: "check the kettle", missedPolicy: "run_once" }],
  ["at 18:00 shut down the test rig", { ok: true, trigger: { type: "once", at: "2026-10-24T18:00", timeZone: "UTC" }, remind: "shut down the test rig", missedPolicy: "run_once" }],
  ["at 09:00 check the oven", { ok: true, trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" }, remind: "check the oven", missedPolicy: "run_once" }],
  ["remind me on january 5 at 9:00 to renew the passport", { ok: true, trigger: { type: "once", at: "2027-01-05T09:00", timeZone: "UTC" }, remind: "renew the passport", sayMatch: /Tuesday 5 January 2027/ }],
  ["remind me Dec 24th at 18:00 to wrap gifts", { ok: true, trigger: { type: "once", at: "2026-12-24T18:00", timeZone: "UTC" }, remind: "wrap gifts" }],
  ["renew the passport on the 5th of January 2027 at 9:00", { ok: true, trigger: { type: "once", at: "2027-01-05T09:00", timeZone: "UTC" }, remind: "renew the passport" }],
  ["remind me on 24 October at 18:00 to call Sam", { ok: true, trigger: { type: "once", at: "2026-10-24T18:00", timeZone: "UTC" }, remind: "call Sam" }],
  ["remind me tomorrow at 9:00 to prepare the January 5 meeting", { ok: true, trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" }, remind: "prepare the January 5 meeting" }],
  ["remind me at midnight to lock the door", { ok: true, trigger: { type: "once", at: "2026-10-25T00:00", timeZone: "UTC" }, remind: "lock the door", missedPolicy: "run_once" }],

  // ── time zones, capitals, extra spaces, "a.m." / "p.m.", owner's exact words ──
  ["  REMIND   ME   TOMORROW   AT   8:30   a.m.   to   Email Dr. O'Connor about Q4 KPIs!  ", { ok: true, trigger: { type: "once", at: "2026-10-25T08:30", timeZone: "UTC" }, remind: "Email Dr. O'Connor about Q4 KPIs!" }],
  ["EVERY WEEKDAY AT 8.30 P.M. read a chapter", { ok: true, trigger: { type: "daily", time: "20:30", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, remind: "read a chapter" }],
  ["remind me tomorrow at 8a.m. to take the train", { ok: true, trigger: { type: "once", at: "2026-10-25T08:00", timeZone: "UTC" }, remind: "take the train" }],
  ["remind me in 20 minutes to call Priya", { ok: true, trigger: { type: "once", at: "2026-10-24T17:50", timeZone: "Asia/Kolkata" }, remind: "call Priya", ctx: { timeZone: "Asia/Kolkata" } }],
  ["remind me today at 09:00 to review notes", { ok: true, trigger: { type: "once", at: "2026-10-24T09:00", timeZone: "America/New_York" }, remind: "review notes", ctx: { timeZone: "America/New_York" } }],

  // ── slash commands: /every and /remind stripping ──
  ["/every weekday at 8:00 stand up", { ok: true, trigger: { type: "daily", time: "08:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, remind: "stand up" }],
  ["/every every day at 9:00 check mail", { ok: true, trigger: { type: "daily", time: "09:00", timeZone: "UTC" }, remind: "check mail" }],
  ["/every hour from 9 to 17 drink water", { ok: true, trigger: { type: "interval", everyMinutes: 60, start: "09:00", end: "17:00", timeZone: "UTC" }, remind: "drink water" }],
  ["/remind me tomorrow at 9:00 to call Sam", { ok: true, trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" }, remind: "call Sam" }],
  ["/remind tomorrow at 9:00 to call Sam", { ok: true, trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" }, remind: "call Sam" }],
  ["/REMIND remind me at 18:00 to feed the cat", { ok: true, trigger: { type: "once", at: "2026-10-24T18:00", timeZone: "UTC" }, remind: "feed the cat" }],

  // ── reminders whose words contain times / "every" / "in" / adjectives / file verbs ──
  ["remind me tomorrow at 9 to call the 8:30 team", { ok: true, trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" }, remind: "call the 8:30 team" }],
  ["remind me to check every door at 18:00", { ok: true, trigger: { type: "once", at: "2026-10-24T18:00", timeZone: "UTC" }, remind: "check every door" }],
  ["remind me at 18:00 to check notes in the office", { ok: true, trigger: { type: "once", at: "2026-10-24T18:00", timeZone: "UTC" }, remind: "check notes in the office" }],
  ["remind me tomorrow at 9:00 to read the daily report", { ok: true, trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" }, remind: "read the daily report" }],
  ["remind me tomorrow at 9:00 to check STATUS.md in Atlas Docs", { ok: true, trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" }, remind: "check STATUS.md in Atlas Docs" }],
  ["daily standup every weekday at 9:00", { ok: true, trigger: { type: "daily", time: "09:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, remind: "daily standup" }],

  // ── file tasks: check and summarize, both orders, case-insensitive folder match ──
  ["every day at 18:00 summarize STATUS.md in atlas docs", { ok: true, trigger: { type: "daily", time: "18:00", timeZone: "UTC" }, file: { task: "summarize", root: "atlas-docs", path: "STATUS.md" } }],
  ["summarize STATUS.md in ATLAS DOCS every weekday at 18:00", { ok: true, trigger: { type: "daily", time: "18:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, file: { task: "summarize", root: "atlas-docs", path: "STATUS.md" } }],
  ["every hour from 9 to 17 check todo.txt in Notes", { ok: true, trigger: { type: "interval", everyMinutes: 60, start: "09:00", end: "17:00", timeZone: "UTC" }, file: { task: "check", root: "notes", path: "todo.txt" } }],
  ["check build/log.txt in the Notes folder on the 1st of every month at 9:00", { ok: true, trigger: { type: "monthly", day: 1, time: "09:00", timeZone: "UTC" }, file: { task: "check", root: "notes", path: "build/log.txt" } }],
  ["every day at 18:00 check todo.txt in Notes", { ok: true, trigger: { type: "daily", time: "18:00", timeZone: "UTC" }, file: { task: "check", root: "notes", path: "todo.txt" }, projectId: "proj-1", ctx: { projectId: "proj-1" } }],

  // ── refusals and clarifications: never guesses ──
  ["", { ok: false, problemMatch: /what to do and when/i }],
  ["     ", { ok: false, problemMatch: /what to do and when/i }],
  ["remind me at 5 to call Sam", { ok: false, problemMatch: /05:00 or 17:00/ }],
  ["remind me tomorrow at 3:30 to call Sam", { ok: false, problemMatch: /03:30 or 15:30/ }],
  ["remind me tomorrow to call Sam", { ok: false, problemMatch: /At what time/ }],
  ["every weekday stand up", { ok: false, problemMatch: /At what time/ }],
  ["every month at 9:00 pay rent", { ok: false, problemMatch: /which day of the month/i }],
  ["on the 15th at 9:00 pay rent", { ok: false, problemMatch: /every month, or once/i }],
  ["from 9 to 17 drink water", { ok: false, problemMatch: /How often between 09:00 and 17:00/ }],
  ["remind me tomorrow at 25:00 to call Sam", { ok: false, problemMatch: /not a time of day/ }],
  ["remind me tomorrow at 13pm to call Sam", { ok: false, problemMatch: /not a time of day/ }],
  ["remind me tomorrow at 09:75 to call Sam", { ok: false, problemMatch: /not a time of day/ }],
  ["remind me on 2026-02-30 at 9:00 to call Sam", { ok: false, problemMatch: /not a date/ }],
  ["remind me on 2025-01-05 at 9:00 to call Sam", { ok: false, problemMatch: /in the past/ }],
  ["remind me today at 09:00 to call Sam", { ok: false, problemMatch: /already passed/ }],
  ["on the 32nd of every month at 9:00 pay rent", { ok: false, problemMatch: /no day 32/ }],
  ["every 15 minutes drink water", { ok: false, problemMatch: /shortest repeat is every 30 minutes/i }],
  ["every 13 hours drink water", { ok: false, problemMatch: /longest repeat within a day is every 12 hours/i }],
  ["every hour from 17:00 to 09:00 drink water", { ok: false, problemMatch: /ends before it starts/i }],
  ["every hour from 8 to 10pm drink water", { ok: false, problemMatch: /morning or in the evening/i }],
  ["remind me tomorrow at midnight to lock up", { ok: false, problemMatch: /00:00 or 23:59/ }],
  ["remind me in 0 minutes to call Sam", { ok: false, problemMatch: /at least one minute/i }],
  ["monday at 9:00 call Sam", { ok: false, problemMatch: /one day or every week/i }],
  ["remind me tonight to call Sam", { ok: false, problemMatch: /do not know/i }],
  ["every day at 18:00 check STATUS.md in SecretFolder", { ok: false, problemMatch: /know no folder.*Atlas Docs, Notes/, noPaths: true }],
  ["every day at 18:00 summarize STATUS.md in Atlas Docs", { ok: false, problemMatch: /Choose a local model first/i, ctx: { model: undefined } }],
  ["remind me next friday at 10 to go", { ok: false, problemMatch: /2026-10-30 or 2026-11-06/ }],
  ["remind me this friday at 10 to go", { ok: false, problemMatch: /2026-10-30/ }],
  ["remind me on 12/31 at 9:00 to celebrate", { ok: false, problemMatch: /year-month-day/ }],
  ["remind me on february 30 at 9:00 to call Sam", { ok: false, problemMatch: /not a date/ }],
  ["remind me on january 5 to renew the passport", { ok: false, problemMatch: /At what time/ }],
  ["remind me to take pills every day at 8 and 20", { ok: false, problemMatch: /do not understand the time/i }],
  ["remind me 10 min before 5pm to leave", { ok: false, problemMatch: /do not understand the time/i }],
  ["remind me tomorrow at 9:00", { ok: false, problemMatch: /What should I remind you of/i }],
  ["call Sam", { ok: false, problemMatch: /When should that happen/i }],
  ["remind me tomorrow to call Sam at 9:00", { ok: false, problemMatch: /whole time in one place/i }],
  ["every day at 9:00 stand up", { ok: false, problemMatch: /time zone/i, ctx: { timeZone: "Mars/Olympus" } }],
];

test(`QW-A parser table (${CASES.length} sentences): every accepted form validates and every refusal asks clearly`, () => {
  assert.ok(CASES.length >= 60, `expected at least 60 table cases, got ${CASES.length}`);
  for (const [sentence, expected] of CASES) {
    const ctx: DraftContext = { ...CTX, ...expected.ctx };
    const result = parseSchedule(sentence, ctx);
    if (expected.ok) {
      assert.equal(result.ok, true, `expected ok for ${JSON.stringify(sentence)}, got: ${!result.ok ? result.problem : ""}`);
      if (!result.ok) continue;
      assert.deepEqual(result.spec.trigger, expected.trigger, sentence);
      assert.equal(result.spec.projectId, expected.projectId ?? "personal", sentence);
      assert.equal(result.spec.missedPolicy, expected.missedPolicy ?? (expected.trigger.type === "once" ? "run_once" : "skip"), sentence);
      if (expected.maxRunsPerDay !== undefined) assert.equal(result.spec.maxRunsPerDay, expected.maxRunsPerDay, sentence);
      if (expected.remind !== undefined) {
        assert.deepEqual(result.spec.action, { type: "remind", text: expected.remind }, sentence);
        assert.equal(result.file, null, sentence);
      }
      if (expected.file) {
        assert.equal(result.spec.action.type, "task", sentence);
        assert.deepEqual(result.file, { root: expected.file.root, path: expected.file.path }, sentence);
        const kinds = result.spec.action.type === "task" ? result.spec.action.spec.steps.map(s => s.kind) : [];
        assert.deepEqual(kinds, expected.file.task === "check" ? ["file.stat"] : ["file.read", "local.generate", "local.review"], sentence);
      }
      if (expected.sayMatch) assert.match(result.say, expected.sayMatch, sentence);
      // Every accepted spec passes the Host's Zod schema and fits its maxRunsPerDay.
      const parsed = ScheduleSpecSchema.safeParse(result.spec);
      assert.ok(parsed.success, `${sentence}: ${!parsed.success ? JSON.stringify(parsed.error.issues) : ""}`);
      assert.ok(slotsPerDay(result.spec.trigger) <= result.spec.maxRunsPerDay, `${sentence}: slotsPerDay <= maxRunsPerDay`);
      // Expiry rules: one-time ends 1 day after run, repeating lasts 1 year.
      if (result.spec.trigger.type !== "once") assert.equal(result.spec.expiresAt, ctx.now + 365 * DAY, sentence);
      else assert.ok(result.spec.expiresAt > ctx.now + DAY - 60_000, sentence);
      // No em dashes in user-facing output.
      assert.equal(result.say.includes("—"), false, `em dash in say for ${sentence}: ${result.say}`);
    } else {
      assert.equal(result.ok, false, `expected ask for ${JSON.stringify(sentence)}, got ok: ${result.ok ? result.say : ""}`);
      if (result.ok) continue;
      assert.match(result.problem, expected.problemMatch, sentence);
      assert.ok(result.example.length > 0, `${sentence}: empty example`);
      assert.equal(result.problem.includes("—"), false, `em dash in problem for ${sentence}`);
      assert.equal(result.example.includes("—"), false, `em dash in example for ${sentence}`);
      if (ctx.timeZone === "UTC") {
        const ex = parseSchedule(result.example, ctx);
        assert.equal(ex.ok, true, `example for ${JSON.stringify(sentence)} failed to parse: ${JSON.stringify(result.example)} -> ${!ex.ok ? ex.problem : ""}`);
      }
    }
  }
});

test("an example never carries a time that was not understood: copied, it would set the wrong day", () => {
  for (const sentence of ["remind me next friday at 10 to go", "remind me on 12/31 at 9:00 to celebrate", "remind me 12/31 at 9:00 to celebrate", "remind me to take pills every day at 8 and 20", "remind me sometime in march to renew the passport"]) {
    const r = parseSchedule(sentence, CTX);
    assert.equal(r.ok, false, sentence);
    const again = parseSchedule(r.ok ? "" : r.example, CTX);
    assert.ok(again.ok && again.spec.action.type === "remind", sentence);
    if (again.ok && again.spec.action.type === "remind") assert.equal(again.spec.action.text, "call Sam", sentence);
  }
});

test("QW-A parser handles 10,000-character input immediately with no slow regex", () => {
  const huge = `remind me tomorrow at 9:00 to ${"every day at 18:00 ".repeat(600)}`;
  assert.ok(huge.length > 10_000);
  const t0 = performance.now();
  const r = parseSchedule(huge, CTX);
  const elapsed = performance.now() - t0;
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.match(r.problem, /too long/i);
    assert.equal(r.problem.includes("—"), false);
  }
  assert.ok(elapsed < 50, `expected < 50 ms, took ${elapsed.toFixed(1)} ms`);
});
