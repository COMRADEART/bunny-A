// QW-A Host schedule engine and command tests: interval & monthly triggers, DST ordering/dedupe, maxRunsPerDay,
// long-pause single missed notice, schedule.draft, schedule.create { approve: true }, and paired-device authority.
import test from "node:test";
import assert from "node:assert/strict";
import { assertDeviceAction, deviceRight, WorkstationRequiredError } from "./device-authority.server.ts";
import { DEFAULT_NATIVE_NOTIFICATION_PREFS, evaluateNativeNotification, hostNotificationEvent } from "./ma4/native-notifications.ts";
import { localToUtc, nextSlot, sanitize, ScheduleSpecSchema, slotNote, slotsBetween, slotsPerDay, wallOf, type Trigger } from "./ma4/proactive.ts";
import { PROACTIVE_ACTIONS, proactiveCommand } from "./ma4/proactive-commands.server.ts";
import { DAY, HOUR, MODEL, PHONE, prig, schedule, T0, WS } from "./ma4-s2t3-fixtures.ts";

test("QW-A-T1 interval trigger: wall times, defaults, weekday filter, bounds and triggerText", async () => {
  // Defaults fill start="00:00" and end="23:59" and parse cleanly.
  const def = ScheduleSpecSchema.parse({
    title: "Hydrate", projectId: "personal", trigger: { type: "interval", everyMinutes: 60, timeZone: "UTC" },
    action: { type: "remind", text: "Drink water" }, maxRunsPerDay: 24, expiresAt: T0 + 30 * DAY,
  });
  assert.deepEqual(def.trigger, { type: "interval", everyMinutes: 60, start: "00:00", end: "23:59", timeZone: "UTC" });
  assert.equal(slotsPerDay(def.trigger), 24);

  // Bounds: 30..720 and start <= end.
  for (const bad of [
    { type: "interval", everyMinutes: 29, start: "09:00", end: "17:00", timeZone: "UTC" },
    { type: "interval", everyMinutes: 721, start: "09:00", end: "17:00", timeZone: "UTC" },
    { type: "interval", everyMinutes: 60, start: "17:00", end: "09:00", timeZone: "UTC" },
  ]) {
    assert.equal(ScheduleSpecSchema.safeParse({ title: "Bad", projectId: "p1", trigger: bad, action: { type: "remind", text: "x" }, expiresAt: T0 + DAY }).success, false);
  }

  // Exact wall times start + k * everyMinutes up to and including end, skipping non-listed days.
  const trig: Trigger = { type: "interval", everyMinutes: 120, start: "09:00", end: "15:00", timeZone: "UTC", days: [1, 3] }; // Mon, Wed
  const slots = slotsBetween(trig, Date.UTC(2026, 9, 25, 0, 0), Date.UTC(2026, 9, 29, 0, 0)); // Sun 25 .. Thu 29 Oct 2026
  assert.deepEqual(slots.map(t => new Date(t).toISOString().slice(0, 16)), [
    "2026-10-26T09:00", "2026-10-26T11:00", "2026-10-26T13:00", "2026-10-26T15:00",
    "2026-10-28T09:00", "2026-10-28T11:00", "2026-10-28T13:00", "2026-10-28T15:00",
  ]);

  const p = await prig();
  try {
    const view = p.engine.scheduleCreate({ spec: { title: "Work check", projectId: "personal", trigger: trig, action: { type: "remind", text: "Check" }, maxRunsPerDay: 4, expiresAt: T0 + 30 * DAY } }, WS);
    assert.equal(view.trigger, "Every 2 hours from 09:00 to 15:00, Mon, Wed (UTC)");
    assert.equal(view.trigger.includes("—"), false);
  } finally { await p.close(); }
});

test("QW-A-T2 monthly trigger: clamps to last day of shorter months and explains it in preview", async () => {
  const trig: Trigger = { type: "monthly", day: 31, time: "09:00", timeZone: "UTC" };
  const slots = slotsBetween(trig, Date.UTC(2027, 0, 1, 0, 0), Date.UTC(2028, 3, 1, 0, 0));
  assert.deepEqual(slots.map(t => new Date(t).toISOString().slice(0, 16)), [
    "2027-01-31T09:00", "2027-02-28T09:00", "2027-03-31T09:00", "2027-04-30T09:00",
    "2027-05-31T09:00", "2027-06-30T09:00", "2027-07-31T09:00", "2027-08-31T09:00",
    "2027-09-30T09:00", "2027-10-31T09:00", "2027-11-30T09:00", "2027-12-31T09:00",
    "2028-01-31T09:00", "2028-02-29T09:00", "2028-03-31T09:00",
  ]);
  assert.equal(slotNote(trig, Date.UTC(2027, 0, 31, 9, 0)), null);
  const febNote = slotNote(trig, Date.UTC(2027, 1, 28, 9, 0));
  assert.ok(febNote && /February has only 28 days/.test(febNote), String(febNote));
  assert.equal(febNote.includes("—"), false);
  const leapNote = slotNote(trig, Date.UTC(2028, 1, 29, 9, 0));
  assert.ok(leapNote && /February has only 29 days/.test(leapNote), String(leapNote));

  const p = await prig();
  try {
    p.clock.t = Date.UTC(2027, 0, 15, 12, 0);
    const preview = p.engine.previewSchedule({ title: "Close books", projectId: "personal", trigger: trig, action: { type: "remind", text: "Close" }, expiresAt: p.clock.t + 120 * DAY }, WS);
    assert.equal(preview.ok, true);
    assert.ok("next" in preview);
    assert.equal(preview.trigger, "Monthly on day 31 at 09:00 (UTC)");
    assert.equal(preview.trigger.includes("—"), false);
    assert.equal(preview.next.length, 3);
    assert.equal(preview.next[0].note, null);
    assert.match(preview.next[1].note ?? "", /February has only 28 days/);
    assert.equal(preview.next[2].note, null);
  } finally { await p.close(); }
});

test("QW-A-T3 DST spring-forward and fall-back: interval instants are sorted, deduplicated and annotated", () => {
  const tz = "America/New_York";
  // Spring forward 2026-03-08: 02:00..02:59 does not exist (02:00->03:00, 02:30->03:30), colliding with 03:00 and 03:30.
  const spring: Trigger = { type: "interval", everyMinutes: 30, start: "01:00", end: "04:00", timeZone: tz };
  const sAfter = localToUtc(tz, { y: 2026, m: 3, d: 8, h: 0, mi: 30 }).utc;
  const sUntil = localToUtc(tz, { y: 2026, m: 3, d: 8, h: 4, mi: 30 }).utc;
  const sSlots = slotsBetween(spring, sAfter, sUntil);
  // Strictly increasing and unique: 01:00, 01:30, 03:00 (02:00 & 03:00 deduplicated), 03:30 (02:30 & 03:30 deduplicated), 04:00.
  for (let i = 1; i < sSlots.length; i++) assert.ok(sSlots[i] > sSlots[i - 1], "strictly increasing instants");
  assert.deepEqual(sSlots.map(t => { const w = wallOf(tz, t); return `${String(w.h).padStart(2, "0")}:${String(w.mi).padStart(2, "0")}`; }),
    ["01:00", "01:30", "03:00", "03:30", "04:00"]);
  // nextSlot walks the exact same unique instants.
  const walked: number[] = [];
  for (let t = nextSlot(spring, sAfter); t !== null && t <= sUntil; t = nextSlot(spring, t)) walked.push(t);
  assert.deepEqual(walked, sSlots);

  // When 02:30 springs to 03:30 and 03:30 is not itself a requested wall time, slotNote explains the shift.
  const springSkip: Trigger = { type: "interval", everyMinutes: 120, start: "00:30", end: "04:30", timeZone: tz };
  const shifted = slotsBetween(springSkip, sAfter - 2 * HOUR, sUntil + HOUR);
  assert.match(slotNote(springSkip, shifted[1]) ?? "", /02:30 does not exist.*runs at 03:30/);

  // Fall back 2026-11-01: 01:30 happens twice; it fires once at the earlier (EDT) instant.
  const fall: Trigger = { type: "interval", everyMinutes: 60, start: "00:30", end: "03:30", timeZone: tz };
  const fAfter = localToUtc(tz, { y: 2026, m: 11, d: 1, h: 0, mi: 0 }).utc;
  const fUntil = localToUtc(tz, { y: 2026, m: 11, d: 1, h: 4, mi: 0 }).utc;
  const fSlots = slotsBetween(fall, fAfter, fUntil);
  assert.equal(fSlots.length, 4);
  for (let i = 1; i < fSlots.length; i++) assert.ok(fSlots[i] > fSlots[i - 1]);
  assert.equal(fSlots[2] - fSlots[1], 2 * HOUR, "01:30 EDT to 02:30 EST is 2 hours apart");
  assert.match(slotNote(fall, fSlots[1]) ?? "", /01:30 happens twice.*runs once, at the first/);
});

test("QW-A-T4 maxRunsPerDay refusal in plain words and calendar-day run counting across slightly late runs", async () => {
  const p = await prig();
  try {
    p.root("atlas", { "STATUS.md": "OK\n" });
    // Mismatch refused in plain words (no em dashes).
    const bad = {
      title: "Hourly check", projectId: "p1",
      trigger: { type: "interval", everyMinutes: 60, start: "09:00", end: "17:00", timeZone: "UTC" },
      action: { type: "remind", text: "Check" }, maxRunsPerDay: 4, expiresAt: T0 + 30 * DAY,
    };
    assert.throws(() => p.engine.scheduleCreate({ spec: bad }, WS), err => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /runs 9 times a day, but it allows only 4 runs a day/);
      assert.equal(err.message.includes("—"), false);
      return true;
    });

    // Rolling-24h tolerance: 4 runs/day schedule (00:00, 06:00, 12:00, 18:00) with maxRunsPerDay: 4.
    // Day 1's 00:00 run fires 30 seconds late; Day 2's 00:00 run fires on time (inside 24h of Day 1's actual start)
    // and must NOT be blocked by yesterday's late run.
    p.clock.t = Date.UTC(2026, 9, 24, 23, 50);
    const s = p.engine.scheduleCreate({
      spec: schedule({
        title: "Six-hour check",
        trigger: { type: "interval", everyMinutes: 360, start: "00:00", end: "18:00", timeZone: "UTC" },
        action: { type: "task", spec: { title: "Stat", projectId: "p1", steps: [{ id: "r", kind: "file.stat", input: { root: "atlas", path: "STATUS.md" }, model: null }], acceptance: { requiredSteps: ["r"] } },
          envelope: { capabilities: ["file.stat"], providers: ["ollama"], localOnly: true, models: [], projectScopes: ["p1"], sideEffects: false, background: true, budgets: { maxModelCalls: 0, maxWallMs: HOUR }, expiresAt: T0 + 60 * DAY, grants: { files: [{ root: "atlas", access: "read" }] } } },
        maxRunsPerDay: 4, expiresAt: T0 + 30 * DAY,
      }),
      approve: true,
    }, WS);
    // Fire all 4 runs of Day 1 (Oct 25), first one 30 s late.
    await p.at(Date.UTC(2026, 9, 25, 0, 0, 30));
    await p.at(Date.UTC(2026, 9, 25, 6, 0, 10));
    await p.at(Date.UTC(2026, 9, 25, 12, 0, 10));
    await p.at(Date.UTC(2026, 9, 25, 18, 0, 10));
    // Fire Day 2's 00:00 slot on the dot (23h 59m 30s after Day 1's first run).
    await p.at(Date.UTC(2026, 9, 26, 0, 0, 0));
    const occs = p.engine.store.occurrences(s.id, 20);
    assert.equal(occs.length, 5);
    assert.ok(occs.every(o => o.outcome === "execute"), `all 5 runs executed, got: ${occs.map(o => `${o.outcome}:${o.reason}`).join(", ")}`);
  } finally { await p.close(); }
});

test("QW-A-T5 long pause on a half-hourly schedule produces ONE missed notice and advances the cursor cleanly", async () => {
  const p = await prig();
  try {
    p.clock.t = Date.UTC(2026, 9, 25, 0, 0);
    const s = p.engine.scheduleCreate({
      spec: {
        title: "Half-hourly stretch", projectId: "personal",
        trigger: { type: "interval", everyMinutes: 30, start: "00:00", end: "23:59", timeZone: "UTC" },
        action: { type: "remind", text: "Stretch" }, missedPolicy: "skip", maxRunsPerDay: 48, expiresAt: p.clock.t + 60 * DAY,
      },
      approve: true,
    }, WS);
    // Machine sleeps for 10 days + 20 minutes (480 missed slots, latest 20 min ago > 15 min grace).
    const wakeAt = Date.UTC(2026, 10, 4, 0, 20);
    await p.at(wakeAt);
    const missedNotices = p.notes("schedule_missed");
    assert.equal(missedNotices.length, 1, "one missed notice for the whole 10-day pause");
    assert.match(missedNotices[0].reason, /480 runs were missed/);
    const after = p.engine.store.get("schedule", s.id).record;
    assert.equal(after.cursor, Date.UTC(2026, 10, 4, 0, 0));
    assert.equal(after.nextAt, Date.UTC(2026, 10, 4, 0, 30));
    assert.equal(p.engine.store.occurrences(s.id, 50).length, 1);

    // Next slot fires normally as a reminder.
    await p.at(Date.UTC(2026, 10, 4, 0, 30, 5));
    assert.equal(p.notes("reminder_due").length, 1);
  } finally { await p.close(); }
});

test("QW-A-T6 schedule.draft: pure, roots lookup (labels only, no paths), personal project, credentials and budgets", async () => {
  const p = await prig();
  try {
    const folderPath = p.root("atlas", { "STATUS.md": "All green.\n", ".env": "SECRET=1\n" });
    p.connected.roots.set([{ id: "atlas", label: "Atlas Docs", path: folderPath }]);

    // Pure reminder draft with omitted / null / empty projectId defaults to "personal".
    for (const extra of [{}, { projectId: null }, { projectId: "" }]) {
      const drafted = await proactiveCommand(p.engine, "schedule.draft", { text: "every weekday at 8:00 stand up", timeZone: "UTC", ...extra }, WS) as Record<string, any>;
      assert.equal(drafted.ok, true, JSON.stringify(drafted));
      assert.equal(drafted.spec.projectId, "personal");
      assert.equal(drafted.preview.ok, true);
      assert.equal(drafted.preview.next.length, 3);
      assert.equal(drafted.say.includes("—"), false);
    }
    assert.equal(p.engine.store.list("schedule").length, 0, "schedule.draft mutates nothing");
    assert.equal(p.notes().length, 0, "schedule.draft creates no notifications");

    // Case-insensitive folder lookup for summarize and check.
    const sumDraft = await proactiveCommand(p.engine, "schedule.draft", { text: "every day at 18:00 summarize STATUS.md in atlas docs", timeZone: "UTC", model: MODEL }, WS) as Record<string, any>;
    assert.equal(sumDraft.ok, true, JSON.stringify(sumDraft));
    assert.equal(sumDraft.spec.projectId, "personal");
    assert.equal(sumDraft.preview.model.runs, true);
    assert.deepEqual(sumDraft.preview.reads, ['Folder "Atlas Docs" (read)']);

    // File task with projectId="personal" creates, approves, runs and completes end-to-end.
    const createdFile = await proactiveCommand(p.engine, "schedule.create", { spec: sumDraft.spec, approve: true }, WS) as Record<string, any>;
    assert.equal(createdFile.state, "ACTIVE");
    assert.equal(createdFile.projectId, "personal");
    await p.at(T0 + 6 * HOUR + 5_000);
    assert.equal(p.tasks().length, 1);
    assert.equal(p.tasks()[0].state, "COMPLETED");
    assert.equal(p.tasks()[0].projectId, "personal");

    // Unknown folder lists registered labels ONLY, never filesystem paths.
    const unknown = await proactiveCommand(p.engine, "schedule.draft", { text: "every day at 18:00 check STATUS.md in mystery", timeZone: "UTC" }, WS) as Record<string, any>;
    assert.equal(unknown.ok, false);
    assert.match(unknown.problem, /Atlas Docs/);
    assert.equal(unknown.problem.includes(folderPath), false, "no filesystem path leaked");
    assert.equal(unknown.example.includes(folderPath), false, "no filesystem path in example");

    // Missing file adds a gentle note while still allowing the draft; protected file is refused.
    const missing = await proactiveCommand(p.engine, "schedule.draft", { text: "every day at 18:00 check future.md in Atlas Docs", timeZone: "UTC" }, WS) as Record<string, any>;
    assert.equal(missing.ok, true);
    assert.match(missing.say, /There is no future\.md in that folder yet/);
    const protectedFile = await proactiveCommand(p.engine, "schedule.draft", { text: "every day at 18:00 check .env in Atlas Docs", timeZone: "UTC" }, WS) as Record<string, any>;
    assert.equal(protectedFile.ok, false);
    assert.match(protectedFile.problem, /protected/i);
    assert.equal(protectedFile.problem.includes(folderPath), false);

    // Credential in reminder text is refused by schedule.draft.
    const secret = await proactiveCommand(p.engine, "schedule.draft", { text: "remind me tomorrow at 9:00 to send sk-1234567890abcdef1234567890abcdef", timeZone: "UTC" }, WS) as Record<string, any>;
    assert.equal(secret.ok, false);
    assert.match(secret.problem, /credential/i);

    // Model calls exceeding daily automation budget are refused.
    const budgetExceeded = await proactiveCommand(p.engine, "schedule.draft", { text: "every 30 minutes summarize STATUS.md in Atlas Docs", timeZone: "UTC", model: MODEL }, WS) as Record<string, any>;
    assert.equal(budgetExceeded.ok, false);
    assert.match(budgetExceeded.problem, /limit for automations is 40/i);
  } finally { await p.close(); }
});

test("QW-A-T7 schedule.create { spec, approve: true } activates immediately with ZERO approval_required notices", async () => {
  const events: { type: string; detail: string }[] = [];
  const p = await prig();
  // Capture notifications emitted through engine.
  const origEmit = (p.engine as unknown as { deps: { emit?: (type: string, detail: string) => void } }).deps.emit;
  (p.engine as unknown as { deps: { emit?: (type: string, detail: string) => void } }).deps.emit = (type, detail) => {
    events.push({ type, detail });
    origEmit?.(type, detail);
  };
  try {
    const drafted = await proactiveCommand(p.engine, "schedule.draft", { text: "remind me tomorrow at 9:00 to call Sam", timeZone: "UTC" }, WS) as { ok: true; spec: unknown };
    assert.equal(drafted.ok, true);

    const active = await proactiveCommand(p.engine, "schedule.create", { spec: drafted.spec, approve: true }, WS) as Record<string, any>;
    assert.equal(active.state, "ACTIVE");
    assert.equal(active.projectId, "personal");
    assert.ok(active.approvedUntil > T0);
    assert.deepEqual(p.notes("approval_required"), [], "no approval_required notice left in store");
    await p.tick();
    assert.equal(events.some(e => e.type === "proactive.notification" && e.detail.includes("approval_required")), false, "no approval_required event emitted");

    // Without approve: true, schedule.create still asks for approval.
    const waiting = await proactiveCommand(p.engine, "schedule.create", { spec: drafted.spec }, WS) as Record<string, any>;
    assert.equal(waiting.state, "AWAITING_APPROVAL");
    assert.equal(p.notes("approval_required").length, 1);

    // The approved reminder fires cleanly the next morning (the unapproved one does not).
    await p.at(Date.UTC(2026, 9, 25, 9, 0, 5));
    assert.equal(p.notes("reminder_due").length, 1);
    assert.equal(p.notes("reminder_due")[0].reason, "call Sam");
  } finally { await p.close(); }
});

test("QW-A-T8 device authority refuses schedule.draft and schedule.create { approve: true } from a paired phone", async () => {
  // Default-deny HTTP boundary in device-authority.server.ts.
  assert.ok(PROACTIVE_ACTIONS.has("schedule.draft"));
  assert.equal(deviceRight("schedule.draft"), null);
  assert.equal(deviceRight("schedule.create"), null);
  assert.throws(() => assertDeviceAction("schedule.draft"), WorkstationRequiredError);
  assert.throws(() => assertDeviceAction("schedule.create"), WorkstationRequiredError);

  // Command dispatch boundary in proactive-commands.server.ts.
  const p = await prig();
  try {
    const drafted = await proactiveCommand(p.engine, "schedule.draft", { text: "remind me tomorrow at 9:00 to call Sam", timeZone: "UTC" }, WS) as { ok: true; spec: unknown };
    assert.equal(drafted.ok, true);
    await assert.rejects(proactiveCommand(p.engine, "schedule.draft", { text: "remind me tomorrow at 9:00 to call Sam", timeZone: "UTC" }, PHONE), WorkstationRequiredError);
    await assert.rejects(proactiveCommand(p.engine, "schedule.create", { spec: drafted.spec, approve: true }, PHONE), WorkstationRequiredError);
    assert.equal(p.engine.store.list("schedule").length, 0, "phone created nothing");
  } finally { await p.close(); }
});

test("QW-A-T9 proactive.notification redacts Mac, Windows (with spaces), and ~/ paths before banner formatting", async () => {
  assert.equal(sanitize("check /Users/Jane Doe/Secret Project/notes.txt now"), "check [path] now");
  assert.equal(sanitize("check C:\\Users\\Jane Doe\\My Documents\\secret.pdf now"), "check [path] now");
  assert.equal(sanitize("check ~/My Folder/notes.txt now"), "check [path] now");

  const events: Array<{ type: string; detail: string }> = [];
  const p = await prig();
  const origEmit = (p.engine as unknown as { deps: { emit?: (type: string, detail: string) => void } }).deps.emit;
  (p.engine as unknown as { deps: { emit?: (type: string, detail: string) => void } }).deps.emit = (type, detail) => {
    events.push({ type, detail });
    origEmit?.(type, detail);
  };
  try {
    const prefs = { ...DEFAULT_NATIVE_NOTIFICATION_PREFS, enabled: true };
    for (const [idx, sentence, leaked] of [
      [1, "every day at 10:00 remind me to check /Users/Jane Doe/Secret Project/notes.txt", ["Jane", "Doe", "Secret", "notes.txt"]],
      [2, "every day at 10:00 remind me to check C:\\Users\\Jane Doe\\My Documents\\secret.pdf", ["Jane", "Doe", "Documents", "secret.pdf"]],
      [3, "every day at 10:00 remind me to check ~/My Folder/private.md", ["My Folder", "private.md"]],
    ] as const) {
      const drafted = await proactiveCommand(p.engine, "schedule.draft", { text: sentence, timeZone: "UTC" }, WS) as { ok: true; spec: unknown };
      assert.equal(drafted.ok, true);
      const before = events.length;
      await proactiveCommand(p.engine, "schedule.create", { spec: drafted.spec }, WS);
      await p.tick();
      const emitted = events.slice(before).find((e) => e.type === "proactive.notification");
      assert.ok(emitted, "expected proactive.notification event");
      const made = hostNotificationEvent({ sequence: idx, taskId: null, type: emitted.type, detail: emitted.detail, localHour: 10 });
      assert.ok(made.ok);
      const decision = evaluateNativeNotification(made.event, prefs, new Set<string>());
      assert.equal(decision.deliver, true);
      for (const word of leaked) {
        assert.equal(decision.bannerBody.includes(word), false, `leaked "${word}" in bannerBody: ${decision.bannerBody}`);
      }
      assert.ok(decision.bannerBody.includes("[path]"), `expected [path] marker in bannerBody: ${decision.bannerBody}`);
    }
  } finally { await p.close(); }
});
