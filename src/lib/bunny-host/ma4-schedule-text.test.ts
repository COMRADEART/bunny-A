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
  research?: string;
  goal?: { goal: string; hours?: number; model?: string | null };
  title?: string;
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

  // ── research and goal actions (and remind-me keeping reminders as reminders) ──
  ["/every weekday at 8:00 research AI chip news", { ok: true, trigger: { type: "daily", time: "08:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, research: "AI chip news", title: "Research: AI chip news" }],
  ["every day at 9:00 research: local LLM benchmarks", { ok: true, trigger: { type: "daily", time: "09:00", timeZone: "UTC" }, research: "local LLM benchmarks", title: "Research: local LLM benchmarks" }],
  ["research AI chip news every weekday at 8:00", { ok: true, trigger: { type: "daily", time: "08:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] }, research: "AI chip news", title: "Research: AI chip news" }],
  ["/every friday at 18:00 run goal polish the landing page", { ok: true, trigger: { type: "daily", time: "18:00", timeZone: "UTC", days: [5] }, goal: { goal: "polish the landing page", hours: 1, model: "qwen2.5-coder:7b" }, title: "Goal: polish the landing page" }],
  ["every monday at 9:00 goal: clean up the changelog", { ok: true, trigger: { type: "daily", time: "09:00", timeZone: "UTC", days: [1] }, goal: { goal: "clean up the changelog", hours: 1, model: "qwen2.5-coder:7b" }, title: "Goal: clean up the changelog" }],
  ["every monday at 9:00 goal build a status dashboard", { ok: true, trigger: { type: "daily", time: "09:00", timeZone: "UTC", days: [1] }, goal: { goal: "build a status dashboard", hours: 1, model: null }, title: "Goal: build a status dashboard", ctx: { model: undefined } }],
  ["run goal polish the landing page every friday at 18:00", { ok: true, trigger: { type: "daily", time: "18:00", timeZone: "UTC", days: [5] }, goal: { goal: "polish the landing page", hours: 1, model: "qwen2.5-coder:7b" }, title: "Goal: polish the landing page" }],
  ["remind me tomorrow at 9:00 to research AI chip news", { ok: true, trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" }, remind: "research AI chip news" }],
  ["remind me tomorrow at 9:00 to run goal polish the landing page", { ok: true, trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" }, remind: "run goal polish the landing page" }],
  ["every weekday at 8:00 research", { ok: false, problemMatch: /What should I research/i }],
  ["every friday at 18:00 run goal", { ok: false, problemMatch: /What should the goal work on/i }],
  ["every friday at 18:00 goal", { ok: false, problemMatch: /What should the goal work on/i }],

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
      if (expected.research !== undefined) {
        assert.deepEqual(result.spec.action, { type: "research", question: expected.research }, sentence);
        assert.equal(result.file, null, sentence);
      }
      if (expected.goal !== undefined) {
        assert.deepEqual(result.spec.action, { type: "goal", goal: expected.goal.goal, hours: expected.goal.hours ?? 1, model: expected.goal.model ?? null }, sentence);
        assert.equal(result.file, null, sentence);
      }
      if (expected.title !== undefined) assert.equal(result.spec.title, expected.title, sentence);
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

/** Sun 27 Dec 2026 12:00 UTC: 5 January is next year. */
const WINTER: DraftContext = { ...CTX, now: Date.UTC(2026, 11, 27, 12, 0) };

test("a time that is only half understood is asked back, never set for another day or only once", () => {
  for (const sentence of [
    // a repeat with a start or an end is not one single reminder
    "water the plants every day starting january 5 at 9:00", "water the plants every monday starting january 5 at 9:00", "pay the rent every month starting january 5 at 9:00",
    "team sync every two weeks starting january 5 at 9:00", "take pills every day through january 5 at 9:00", "team lunch every friday, first on january 8 at 12:00", "water the plants every day beginning january 5 at 9:00",
    "backup every day effective january 5 at 9:00", "water the plants every day starting tomorrow at 9:00", "water the plants every day starting 2027-01-10 at 9:00", "pay tax once a year on january 5 at 9:00",
    "remind me every day at 9:00 to water the plants starting january 5", "remind me every day at 9:00 to take pills until january 5",
    // a verb or a count is not a date
    "/remind at 7:00 march 9 miles", "remind me at 7:00 march 10 km", "/remind me at 18:00 may 2 people come",
    // several days
    "remind me at 9:00 on january 5, 6 and 7 to water the plants", "remind me at 9:00 on january 5 to january 7 to water the plants", "remind me at 9:00 on january 5 through january 9 to water the plants", "remind me at 9:00 january 5 - 7 to water the plants",
    "water the plants jan 5, jan 6 at 9:00", "water the plants january 5 and 6 at 9:00", "water the plants january 5 through january 9 at 9:00", "january 5 through january 9 at 9:00 water the plants", "remind me on january 5 and 6 at 9:00 to water the plants",
    // a year or a spelling that is not known
    "at 9:00 on january 5 28 renew the passport", "at 9:00 on january 5 '28 renew the passport", "at 9:00 on january 5, 2128 renew the passport", "at 9:00 on january 5 1999 renew the passport",
    "renew the passport on january fifth at 9:00", "renew the passport 5-jan-2027 at 9:00", "renew the passport on jan-5 at 9:00", "go skiing january 5–7 at 9:00", "at 9:00 5-jan-2027 renew the passport", "remind me at 9:00 to renew the passport on january fifth",
    "go skiing 5 – 7 january at 9:00", "go skiing 5, 6 january at 9:00", "go skiing from january 5 to january 7 at 9:00", "remind me on january 5 at 9, 12 and 18 to take pills", "remind me january 5 at 9:00 to water the plants and january 6", "remind me on january 5 at 9:00 to water the plants and again on january 6",
    "remind me on 12/31 to celebrate at 9:00", "remind me 12/31 to celebrate at 9:00", "remind me at 10:00 to go next fri", "remind me at 10:00 to go this mon", "call Sam a week from now at 9:00", "wrap the gifts on christmas eve at 18:00", "open champagne new year's eve at 23:00",
    "remind me new year's eve to call mom", "remind me thanksgiving to call mom", "remind me the twenty-fifth to pay rent", "remind me january to pay", "remind me at 18:00 to call Sam january 5 about the contract",
    // the day stands behind the words
    "remind me at 10 to go next friday", "remind me at 18:00 to go on 1/2", "remind me at 9:00 to renew the passport january 5",
  ]) {
    const r = parseSchedule(sentence, WINTER);
    assert.equal(r.ok, false, `${sentence} was accepted: ${r.ok ? r.say : ""}`);
    if (r.ok) continue;
    const again = parseSchedule(r.example, WINTER);
    assert.ok(again.ok, `${sentence}: ${r.example}`);
    // Copied, the example may only set what it shows: nothing of the time may be left over in the words.
    const words = again.ok && again.spec.action.type === "remind" ? again.spec.action.text : "";
    assert.doesNotMatch(words, /\d|january|friday|\band\b|\bto\b/i, `${sentence}: ${r.example}`);
  }
});

test("months, numbers and days inside the owner's words stay words", () => {
  const today = "2026-12-27T18:00", next = "2026-12-28T07:00";
  for (const [sentence, at, words] of [
    ["remind me at 7:00 to march 9 miles", next, "march 9 miles"], ["remind me to march 9 miles at 7:00", next, "march 9 miles"], ["remind me at 18:00 that dec 3 boxes arrive", today, "dec 3 boxes arrive"],
    ["remind me at 18:00 to prepare the january 5 meeting", today, "prepare the january 5 meeting"], ["remind me to prepare the january 5 meeting at 18:00", today, "prepare the january 5 meeting"],
    ["remind me at 18:00 about the december 24 party", today, "the december 24 party"], ["remind me at 18:00 to pay the sept 5 invoice", today, "pay the sept 5 invoice"], ["remind me at 18:00 to ask if 2 may come", today, "ask if 2 may come"],
    ["remind me to book a table for january 5 tomorrow at 9:00", "2026-12-28T09:00", "book a table for january 5"], ["remind me to check the flight for january 5 in 2 hours", "2026-12-27T14:00", "check the flight for january 5"], ["remind me at 18:00 to book a table for the 5th of january", today, "book a table for the 5th of january"],
    ["remind me at 18:00 to book the hotel from january 5 to january 7", today, "book the hotel from january 5 to january 7"], ["remind me at 18:00 to send the invoice of 5 january", today, "send the invoice of 5 january"],
    ["remind me to push the release through at 18:00", today, "push the release through"], ["remind me to think it through tomorrow at 18:00", "2026-12-28T18:00", "think it through"], ["remind me to watch the ending at 18:00", today, "watch the ending"], ["remind me to rewrite the beginning tomorrow at 9:00", "2026-12-28T09:00", "rewrite the beginning"],
    ["remind me to make every minute count tomorrow at 9:00", "2026-12-28T09:00", "make every minute count"], ["remind me to cancel the every monday meeting tomorrow at 9:00", "2026-12-28T09:00", "cancel the every monday meeting"], ["remind me to read the daily report tomorrow at 9:00", "2026-12-28T09:00", "read the daily report"],
    ["remind me to read pages 5 to 7 at 18:00", today, "read pages 5 to 7"], ["christmas shopping at 18:00", today, "christmas shopping"], ["march to the store at 18:00", today, "march to the store"], ["remind me to read for 20 minutes at 18:00", today, "read for 20 minutes"], ["remind me to book a table for four on january 5 at 9:00", "2027-01-05T09:00", "book a table for four"], ["remind me to finish chapter 5 and 6 on january 5 at 9:00", "2027-01-05T09:00", "finish chapter 5 and 6"], ["remind me to call Eve at 18:00", today, "call Eve"], ["remind me to give two to April and one to Sam at 18:00", today, "give two to April and one to Sam"], ["remind me to buy the christmas gifts at 18:00", today, "buy the christmas gifts"], ["remind me to order 5 tomorrow at 9:00", "2026-12-28T09:00", "order 5"],
    ["remind me to finish first at 18:00", today, "finish first"], ["remind me at 18:00 to walk through the park", today, "walk through the park"], ["remind me to buy the 5 to 7 march tickets at 18:00", today, "buy the 5 to 7 march tickets"],
    ["remind me at 18:00 to call jan 2 times", today, "call jan 2 times"], ["remind me at 18:00 that this sun is hot", today, "this sun is hot"], ["remind me at 18:00 to work on 1/2 of the essay", today, "work on 1/2 of the essay"],
    ["remind me on january 5 at 9:00 to march 9 miles", "2027-01-05T09:00", "march 9 miles"], ["call Sam january 5 at 9:00", "2027-01-05T09:00", "call Sam"], ["renew the passport on january the 5th at 9:00", "2027-01-05T09:00", "renew the passport"],
    ["remind me at 9:00 january 5 to renew the passport", "2027-01-05T09:00", "renew the passport"], ["remind me january 5 9 am to renew the passport", "2027-01-05T09:00", "renew the passport"],
  ] as const) {
    const r = parseSchedule(sentence, WINTER);
    assert.ok(r.ok, `${sentence}: ${r.ok ? "" : r.problem}`);
    if (r.ok) assert.deepEqual([r.spec.trigger, r.spec.action], [{ type: "once", at, timeZone: "UTC" }, { type: "remind", text: words }], sentence);
  }
  for (const [sentence, words] of [["send the numbers for january 5 every monday at 9:00", "send the numbers for january 5"], ["every day at 8:00 read through the news", "read through the news"], ["every day at 8:00 meditate for 20 minutes", "meditate for 20 minutes"], ["every monday at 9:00 review the numbers for january", "review the numbers for january"], ["every weekday at 8:00 work until lunch", "work until lunch"]]) {
    const r = parseSchedule(sentence, WINTER);
    assert.deepEqual([r.ok && r.spec.trigger.type, r.ok && r.spec.action], ["daily", { type: "remind", text: words }], sentence);
  }
  const file = parseSchedule("summarize march 5 notes.md in Notes at 18:00", WINTER);
  assert.equal(file.ok && file.file?.path, "march 5 notes.md");
  for (const sentence of ["remind me that Sam may call", "remind me to buy sun cream", "remind me to march"]) {
    const r = parseSchedule(sentence, WINTER);
    assert.match(r.ok ? "" : r.problem, /^When should that happen/, sentence);
  }
});

/** 5 January 2027 in 41 spellings, some of them odd on purpose. */
const SPELLINGS = ["january 5", "on january 5", "5 january", "on 5 january", "the 5th of january", "on the 5th of january", "jan 5th", "Jan. 5", "january 5 2027", "january 5, 2027", "on january 5, 2027", "january 5,2027", "on january 5,2027", "january the 5th", "january fifth",
  "on january fifth", "the fifth of january", "5-jan-2027", "jan-5", "on jan-5", "jan.5", "5.jan", "jan5", "on jan5", "january five", "(january 5)", "on 1/5", "1/5", "on 1/5/2027", "5.1.2027", "2027-01-05", "on 2027-01-05", "tuesday january 5", "on tuesday, january 5", "january 5 (tuesday)", "2027 january 5",
  "next tue", "next tuesday", "janurary 5", "9 days from now", "in 9 days"];
const ORDERS: ((day: string) => string)[] = [d => `remind me ${d} at 9:00 to renew the passport`, d => `remind me ${d} to renew the passport at 9:00`, d => `remind me at 9:00 ${d} to renew the passport`, d => `remind me at 9:00 to renew the passport ${d}`, d => `remind me to renew the passport ${d} at 9:00`,
  d => `remind me to renew the passport at 9:00 ${d}`, d => `${d} at 9:00 renew the passport`, d => `${d} renew the passport at 9:00`, d => `at 9:00 ${d} renew the passport`, d => `at 9:00 renew the passport ${d}`, d => `/remind ${d} renew the passport at 9:00`, d => `${d} at 9:00 remind me to renew the passport`,
  d => `${d} remind me to renew the passport at 9:00`, d => `remind me ${d} about the passport at 9:00`, d => `remind me at 9:00 to renew the passport ${d} please`, d => `remind me at 9:00 to renew the passport ${d} with Sam`];

test("a day is set right or asked back, wherever it stands and however it is spelled", () => {
  let right = 0;
  for (const spelling of SPELLINGS) for (const order of ORDERS) {
    const sentence = order(spelling), r = parseSchedule(sentence, WINTER);
    if (r.ok) { right++; assert.deepEqual([r.spec.trigger, r.spec.action], [{ type: "once", at: "2027-01-05T09:00", timeZone: "UTC" }, { type: "remind", text: "renew the passport" }], sentence); continue; }
    const again = parseSchedule(r.example, WINTER), t = again.ok ? again.spec : null;
    // The example is one of the fixed ones, or it is the same reminder on the day that was meant.
    assert.ok(t && t.action.type === "remind" && (/^(call Sam|stand up|pay the rent|drink water)$/.test(t.action.text) || (t.trigger.type === "once" && t.trigger.at === "2027-01-05T09:00" && /^(renew )?the passport( please| with Sam)?$/.test(t.action.text))), `${sentence}: ${r.example}`);
  }
  // Many of these spellings are odd on purpose; this only keeps the parser from asking about everything.
  assert.ok(right >= 100, `only ${right} were understood`);
});

test("a repeat is never set as one reminder, and never without the day it starts or ends", () => {
  for (const every of ["every day", "daily", "every monday", "every weekday", "every month", "every year", "every january", "once a year", "twice a day", "3 times a week", "each week", "every two weeks", "every 2 hours", "yearly", "weekly"]) for (const sentence of [
    `remind me on january 5 at 9:00 to pay tax ${every}`, `on january 5 at 9:00 pay tax ${every}`, `remind me tomorrow at 9:00 to pay tax ${every}`, `remind me at 9:00 to pay tax ${every}`, `pay tax ${every} at 9:00`,
    `pay tax ${every} starting january 5 at 9:00`, `pay tax ${every} from january 5 at 9:00`, `pay tax starting january 5 ${every} at 9:00`, `${every} pay tax starting january 5 at 9:00`, `remind me ${every} to pay tax starting january 5 at 9:00`, `starting january 5 at 9:00 pay tax ${every}`,
    `remind me at 9:00 ${every} starting january 5 to pay tax`, `pay tax ${every} as of january 5 at 9:00`, `pay tax ${every}, first on january 5 at 9:00`,
    ...["starting january 5", "until january 5", "from january 5", "except january 5", "until friday", "until tomorrow", "until the end of january", "for 2 weeks", "for a month", "starting on monday", "starting next week", "but not on january 5", "except weekends"].map(b => `${every} at 9:00 pay tax ${b}`),
  ]) {
    const r = parseSchedule(sentence, WINTER);
    if (!r.ok) continue;
    assert.notEqual(r.spec.trigger.type, "once", `${sentence}: ${r.say}`);
    assert.deepEqual(r.spec.action, { type: "remind", text: "pay tax" }, `${sentence}: ${r.say}`);
  }
});

/** Days in the words of every day that the grammar cannot count out. A number: it can, and this many days from today is right. */
const LOOSE_DAYS: readonly (string | [string, number])[] = [["tomorrow", 1], ["in 3 days", 3], ["in two weeks", 14], ["the day after tomorrow", 2], ["day after tomorrow", 2], "in a month", "in 3 months", "in a year", "in a few days", "in a couple of days", "in the next few days", "in january", "in march", "on the weekend", "at the weekend", "over the weekend",
  "after the weekend", "during the week", "at the end of the month", "at the end of january", "the end of the month", "the day before christmas", "two days before christmas", "after christmas", "on christmas day", "a week from tomorrow", "a week from friday", "one week from today", "exactly one week from now", "a fortnight from now",
  "next month", "next week", "early next week", "later this week", "the following friday", "the 15th", "on the 15th", "friday", "on friday", "first thing monday", "a day later", "two weeks later", "the week after next", "mid january", "early in january", "in the new year", "on new year's day", "boxing day", "the last day of january", "on the last friday of january",
  "in 5 to 7 days", "in 2-3 weeks", "in 3 weeks' time", "3 days before january 5", "after january 5", "the day before the exam", "sometime in january", "in the summer"];
const LOOSE_ORDERS: ((day: string) => string)[] = [d => `remind me ${d} to call Sam at 9:00`, d => `remind me ${d} at 9:00 to call Sam`, d => `remind me to call Sam ${d} at 9:00`, d => `remind me at 9:00 to call Sam ${d}`, d => `remind me at 9:00 ${d} to call Sam`, d => `call Sam ${d} at 9:00`, d => `${d} call Sam at 9:00`, d => `${d} at 9:00 call Sam`,
  d => `at 9:00 call Sam ${d}`, d => `at 9:00 ${d} call Sam`, d => `/remind ${d} call Sam at 9:00`, d => `${d} remind me to call Sam at 9:00`, d => `remind me ${d} about Sam at 9:00`, d => `remind me at 9:00 to call Sam ${d} please`];

test("a day in words of every day is set right or asked back, also when it stands apart from the time", () => {
  for (const entry of LOOSE_DAYS) for (const order of LOOSE_ORDERS) {
    const [day, away] = typeof entry === "string" ? [entry, null] : entry, sentence = order(day), r = parseSchedule(sentence, WINTER);
    if (r.ok) {
      assert.notEqual(away, null, `${sentence} was accepted: ${r.say}`);
      const at = `${new Date(WINTER.now + away! * DAY).toISOString().slice(0, 10)}T09:00`;
      assert.ok(r.spec.trigger.type === "once" && r.spec.trigger.at === at && r.spec.action.type === "remind" && /^(call )?Sam$/.test(r.spec.action.text), `${sentence}: ${r.say}`);
      continue;
    }
    const again = parseSchedule(r.example, WINTER);
    assert.ok(again.ok && again.spec.action.type === "remind" && /^((call )?Sam( please)?|stand up|pay the rent|drink water|plan the week)$/.test(again.spec.action.text), `${sentence}: ${r.example}`);
  }
});

test("a repeat with an end, an exception or a second time is asked back; the same words about a thing stay words", () => {
  for (const rest of ["for the next 2 weeks", "for the next ten days", "for the next week", "for the next few days", "for the rest of the week", "for the rest of the month", "for a few days", "for a couple of weeks", "for several weeks", "over the next 2 weeks", "until the 15th", "until the end of the month", "till next friday", "starting the 15th", "starting on the 15th", "from the 1st to the 15th",
    "starting in january", "starting in 2 weeks", "in july", "during july", "only in july", "this week", "this month", "up to january 5", "up to the 15th", "up until january 5", "before january 5", "before christmas", "by january 5", "excluding sundays", "except on sundays", "but not on sundays", "apart from sunday", "only on weekdays", "on weekdays",
    "and at 20:00", "and 20:00", "and again at 20:00", "and at 8pm", ", last time january 5", "from february on", "from next week on", "from tomorrow", "from now on until friday", "as of february"])
    for (const sentence of [`every day at 8:00 take pills ${rest}`, `remind me every day at 8:00 to take pills ${rest}`, `take pills ${rest} every day at 8:00`]) {
      const r = parseSchedule(sentence, WINTER);
      assert.equal(r.ok, false, `${sentence} was accepted: ${r.ok ? r.say : ""}`);
      assert.ok(!r.ok && parseSchedule(r.example, WINTER).ok, sentence);
    }
  for (const [when, words] of [
    ["every monday at 9:00", "review the tasks from last week"], ["every month on the 1st at 9:00", "pay the bills from last month"], ["every friday at 16:00", "clean up the emails from the week"], ["every friday at 16:00", "send the report for the week"], ["every sunday at 18:00", "plan meals for the week"],
    ["every sunday at 18:00", "cook for the next 3 days"], ["every friday at 16:00", "plan for the next week"], ["every weekday at 17:00", "plan the next day"], ["every weekday at 17:00", "prepare for the next day"], ["every weekday at 8:00", "write what is due today"], ["every day at 8:00", "check the weather for tomorrow"], ["every friday at 16:00", "list what is open this week"],
    ["every friday at 15:00", "book the room for monday"], ["every friday at 16:00", "finish the report by monday"], ["every weekday at 9:00", "post the plan of the day"], ["every day at 7:00", "run for an hour"], ["every day at 9:00", "meditate for ten minutes"], ["every monday at 9:00", "review the numbers for january"], ["every day at 8:00", "review the plan for the end of the month"], ["every day at 8:00", "read the first of the two reports"],
  ] as const) for (const sentence of [`${when} ${words}`, `remind me ${when} to ${words}`]) {
    const r = parseSchedule(sentence, WINTER);
    assert.ok(r.ok && r.spec.trigger.type !== "once", `${sentence}: ${r.ok ? r.say : r.problem}`);
    assert.deepEqual(r.ok && r.spec.action, { type: "remind", text: words }, sentence);
  }
  for (const sentence of ["remind me tomorrow at 9:00 to exercise on mondays", "remind me tomorrow at 9:00 to exercise on mondays and thursdays", "remind me at 9:00 to exercise on weekends", "remind me tomorrow at 9:00 to take pills, then every 8 hours", "remind me tomorrow at 9:00 to take pills every morning", "remind me tomorrow at 9:00 to pay the rent monthly from now on",
    "remind me at 8:00 to take pills and at 20:00", "remind me tomorrow at 8:00 to take pills and at 20:00", "remind me tomorrow at 9:00 to take pills and repeat it every day"]) {
    const r = parseSchedule(sentence, WINTER);
    assert.equal(r.ok, false, `${sentence} was accepted: ${r.ok ? r.say : ""}`);
  }
});

test("a part of the day that does not fit the time is asked back", () => {
  for (const sentence of ["remind me in the evening to call Sam at 9:00", "remind me at 9:00 to call Sam in the evening", "in the evening call Sam at 9:00", "remind me in the morning to call Sam at 20:00", "remind me at 10:00 to lock the door at night", "remind me later to call Sam at 9:00", "remind me sometime to call Sam at 9:00"]) {
    const r = parseSchedule(sentence, WINTER);
    assert.equal(r.ok, false, `${sentence} was accepted: ${r.ok ? r.say : ""}`);
    assert.ok(!r.ok && parseSchedule(r.example, WINTER).ok, sentence);
  }
});

test("a day inside the owner's words is not a question when the day of the reminder is clear, or when it is about a thing", () => {
  for (const [sentence, at, words] of [
    ["remind me tomorrow at 9:00 to book a table for the day after tomorrow", "2026-12-28T09:00", "book a table for the day after tomorrow"], ["remind me tomorrow at 9:00 to review what we sold in january", "2026-12-28T09:00", "review what we sold in january"], ["remind me on january 5 at 9:00 to plan the trip in march", "2027-01-05T09:00", "plan the trip in march"],
    ["remind me at 18:00 to review notes from last week", "2026-12-27T18:00", "review notes from last week"], ["remind me at 18:00 to book flights for christmas", "2026-12-27T18:00", "book flights for christmas"], ["remind me at 18:00 to plan meals for the week", "2026-12-27T18:00", "plan meals for the week"], ["remind me at 18:00 to finish the report before the weekend", "2026-12-27T18:00", "finish the report before the weekend"],
    ["remind me at 18:00 to pay the bill by the end of the month", "2026-12-27T18:00", "pay the bill by the end of the month"], ["remind me at 18:00 to send the january report to Sam", "2026-12-27T18:00", "send the january report to Sam"], ["at 18:00 send the january report to Sam", "2026-12-27T18:00", "send the january report to Sam"], ["remind me at 18:00 send the report to Sam", "2026-12-27T18:00", "send the report to Sam"],
    ["remind me at 18:00 to call April", "2026-12-27T18:00", "call April"], ["remind me at 18:00 to look into the day shift", "2026-12-27T18:00", "look into the day shift"], ["end of month report at 18:00", "2026-12-27T18:00", "end of month report"], ["remind me at 18:00 to read the end of the book", "2026-12-27T18:00", "read the end of the book"], ["remind me in 2 hours to ask about the day after tomorrow", "2026-12-27T14:00", "ask about the day after tomorrow"],
    ["remind me at 18:00 to go for a walk in the evening", "2026-12-27T18:00", "go for a walk in the evening"], ["remind me in the evening to call Sam at 20:00", "2026-12-27T20:00", "in the evening to call Sam"], ["remind me at 18:00 to sit in the sun", "2026-12-27T18:00", "sit in the sun"], ["remind me at 18:00 to write down what I did during the day", "2026-12-27T18:00", "write down what I did during the day"],
    ["remind me at 18:00 to buy milk and eggs", "2026-12-27T18:00", "buy milk and eggs"], ["remind me at 18:00 to meet on the 2nd floor", "2026-12-27T18:00", "meet on the 2nd floor"], ["remind me at 18:00 to turn to the 5th page", "2026-12-27T18:00", "turn to the 5th page"],
  ] as const) {
    const r = parseSchedule(sentence, WINTER);
    assert.ok(r.ok, `${sentence}: ${r.ok ? "" : r.problem}`);
    if (r.ok) assert.deepEqual([r.spec.trigger, r.spec.action], [{ type: "once", at, timeZone: "UTC" }, { type: "remind", text: words }], sentence);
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

test("again at <time> and every single day are accepted cleanly", () => {
  const again = parseSchedule("remind me to call Sam again at 18:00", WINTER);
  assert.ok(again.ok, again.ok ? "" : again.problem);
  if (again.ok) {
    assert.deepEqual(again.spec.trigger, { type: "once", at: "2026-12-27T18:00", timeZone: "UTC" });
    assert.deepEqual(again.spec.action, { type: "remind", text: "call Sam again" });
  }
  const single = parseSchedule("every single day at 9:00 stand up", WINTER);
  assert.ok(single.ok, single.ok ? "" : single.problem);
  if (single.ok) {
    assert.equal(single.spec.trigger.type, "daily");
    assert.deepEqual(single.spec.action, { type: "remind", text: "stand up" });
  }
});
