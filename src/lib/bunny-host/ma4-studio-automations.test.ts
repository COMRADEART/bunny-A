// Visual Automations Studio Host backend tests: research & goal schedule actions, schedule.run_now,
// schedule.update { approve: true }, specSummary & recentRuns projections, and paired-device authority.
import test from "node:test";
import assert from "node:assert/strict";
import { assertDeviceAction, deviceRight, WorkstationRequiredError } from "./device-authority.server.ts";
import { decide, ScheduleSpecSchema, type DecisionFacts } from "./ma4/proactive.ts";
import { PROACTIVE_ACTIONS, proactiveCommand } from "./ma4/proactive-commands.server.ts";
import { ProactiveStore } from "./ma4/proactive-store.server.ts";
import { ProactiveEngine, type ProactiveDeps } from "./ma4/proactive.server.ts";
import { DAY, HOUR, MIN, MODEL, PHONE, prig, schedule, T0, WS } from "./ma4-s2t3-fixtures.ts";

async function studioRig(o: { runResearch?: ProactiveDeps["runResearch"]; runGoal?: ProactiveDeps["runGoal"] } = {}) {
  const p = await prig();
  await p.engine.close();
  const events: { type: string; detail: string }[] = [];
  const engine = new ProactiveEngine({
    store: new ProactiveStore(p.db),
    runtime: p.rt,
    roots: p.connected.roots,
    sources: p.sources,
    modelAvailable: async m => p.models.up && m === MODEL,
    uiAttached: () => p.ui.attached,
    emit: (type, detail) => events.push({ type, detail }),
    now: () => p.clock.t,
    timers: false,
    maxSleepMs: MIN,
    runResearch: o.runResearch,
    runGoal: o.runGoal,
  });
  await engine.start();
  const tick = async () => { await engine.tick(); await p.drain(); await engine.tick(); };
  const at = async (t: number) => { p.clock.t = t; await tick(); };
  const notes = (category?: string) => engine.store.notifications(200).filter(n => !category || n.category === category);
  const close = async () => { await engine.close(); await p.close(); };
  return { p, engine, events, tick, at, notes, close };
}

const researchSpec = (o: Record<string, unknown> = {}) => ({
  title: "Morning AI brief",
  projectId: "personal",
  trigger: { type: "daily", time: "18:00", timeZone: "UTC" },
  action: { type: "research", question: "Latest local LLM benchmarks" },
  expiresAt: T0 + 30 * DAY,
  ...o,
});

const goalSpec = (o: Record<string, unknown> = {}) => ({
  title: "Weekly landing page polish",
  projectId: "personal",
  trigger: { type: "daily", time: "18:00", timeZone: "UTC" },
  action: { type: "goal", goal: "Polish the landing page layout and copy", hours: 2, model: MODEL },
  expiresAt: T0 + 30 * DAY,
  ...o,
});

test("SA-1 research & goal actions: schema defaults, preview, secret refusal, firing, settling and never calling runtime.view", async () => {
  // Goal defaults: hours -> 1, model -> null.
  const parsedGoal = ScheduleSpecSchema.parse({
    title: "Default goal", projectId: "personal",
    trigger: { type: "daily", time: "09:00", timeZone: "UTC" },
    action: { type: "goal", goal: "Audit docs" },
    expiresAt: T0 + 10 * DAY,
  });
  assert.deepEqual(parsedGoal.action, { type: "goal", goal: "Audit docs", hours: 1, model: null });
  // Goal hours bounds (0.25..24).
  assert.equal(ScheduleSpecSchema.safeParse(goalSpec({ action: { type: "goal", goal: "Too short", hours: 0.1 } })).success, false);
  assert.equal(ScheduleSpecSchema.safeParse(goalSpec({ action: { type: "goal", goal: "Too long", hours: 25 } })).success, false);

  const researchCalls: string[] = [];
  const goalCalls: { goal: string; hours: number; model: string | null }[] = [];
  const rig = await studioRig({
    runResearch: async (q) => { researchCalls.push(q); return { ok: true, id: "res-42" }; },
    runGoal: async (input) => { goalCalls.push(input); return { ok: true, id: "goal-99" }; },
  });
  try {
    // Spy on runtime.view to prove it is NEVER called with "research:..." or "goal:..." IDs.
    const origView = rig.p.rt.view.bind(rig.p.rt);
    const seenExternalViews: string[] = [];
    rig.p.rt.view = (taskId: string) => {
      if (taskId.startsWith("research:") || taskId.startsWith("goal:")) seenExternalViews.push(taskId);
      return origView(taskId);
    };

    // Preview for research & goal.
    const rPrev = rig.engine.previewSchedule(researchSpec(), WS);
    assert.equal(rPrev.ok, true);
    assert.ok("willDo" in rPrev);
    assert.match(rPrev.willDo[0], /^Runs a web research briefing:/);
    assert.deepEqual(rPrev.reads, ["Web search (checked sources)"]);

    const gPrev = rig.engine.previewSchedule(goalSpec(), WS);
    assert.equal(gPrev.ok, true);
    assert.ok("willDo" in gPrev);
    assert.match(gPrev.willDo[0], /^Runs a local Goal for 2 hours:/);
    assert.deepEqual(gPrev.reads, ["SkyDrive workspace and shared memory"]);

    // Secret refusal on both research.question and goal.goal (create, preview, draft).
    assert.throws(() => rig.engine.scheduleCreate({ spec: researchSpec({ action: { type: "research", question: "Check key sk-1234567890abcdef1234567890abcdef" } }) }, WS), /credential/i);
    assert.throws(() => rig.engine.scheduleCreate({ spec: goalSpec({ action: { type: "goal", goal: "Use ghp_1234567890abcdef1234567890abcdef1234 to push" } }) }, WS), /credential/i);
    const badPrev = rig.engine.previewSchedule(researchSpec({ action: { type: "research", question: "sk-1234567890abcdef1234567890abcdef" } }), WS);
    assert.equal(badPrev.ok, false);
    assert.match(badPrev.problems.join(" "), /credential/i);

    // Create & approve both schedules, then advance clock to 18:00 UTC.
    const rs = rig.engine.scheduleCreate({ spec: researchSpec(), approve: true }, WS);
    const gs = rig.engine.scheduleCreate({ spec: goalSpec(), approve: true }, WS);
    assert.equal(rs.action, "research");
    assert.equal(gs.action, "goal");

    await rig.at(T0 + 6 * HOUR + 5_000);
    assert.deepEqual(researchCalls, ["Latest local LLM benchmarks"]);
    assert.deepEqual(goalCalls, [{ goal: "Polish the landing page layout and copy", hours: 2, model: MODEL }]);

    // Both occurrences recorded with prefixed IDs, dispatched & settled; proactive.dispatched emitted.
    const rOccs = rig.engine.store.occurrences(rs.id, 10);
    assert.equal(rOccs.length, 1);
    assert.equal(rOccs[0].outcome, "execute");
    assert.equal(rOccs[0].taskId, "research:res-42");
    assert.equal(rOccs[0].dispatched, true);
    assert.equal(rOccs[0].settled, true);

    const gOccs = rig.engine.store.occurrences(gs.id, 10);
    assert.equal(gOccs.length, 1);
    assert.equal(gOccs[0].outcome, "execute");
    assert.equal(gOccs[0].taskId, "goal:goal-99");
    assert.equal(gOccs[0].dispatched, true);
    assert.equal(gOccs[0].settled, true);

    assert.equal(rig.events.filter(e => e.type === "proactive.dispatched").length, 2);
    assert.equal(rig.engine.store.openOccurrences().length, 0);
    // Running away() and another tick must still never pass external IDs to runtime.view.
    rig.engine.away(rig.p.clock.t);
    await rig.tick();
    assert.deepEqual(seenExternalViews, [], "runtime.view must never be called for research: or goal: IDs");
  } finally { await rig.close(); }
});

test("SA-2 research & goal failure handling: transient deferral inside grace vs fail_safe + sanitized task_failed notice", async () => {
  let attempt = 0;
  const rig = await studioRig({
    runResearch: async () => {
      attempt++;
      if (attempt === 1) return { ok: false, reason: "Another research is already running.", transient: true };
      return { ok: true, id: "res-retry-ok" };
    },
    runGoal: async () => ({
      ok: false,
      reason: "Failed reading /Users/Jane Doe/Secret/token.txt with sk-1234567890abcdef1234567890abcdef",
      transient: false,
    }),
  });
  try {
    const rs = rig.engine.scheduleCreate({ spec: researchSpec(), approve: true }, WS);
    const gs = rig.engine.scheduleCreate({ spec: goalSpec(), approve: true }, WS);

    // 18:00:05 -> research hits transient deferral (retries in 1 min), goal fails permanently (fail_safe).
    await rig.at(T0 + 6 * HOUR + 5_000);
    assert.equal(attempt, 1);
    const rAfter1 = rig.engine.store.get("schedule", rs.id).record;
    assert.equal(rAfter1.lastAttempt?.outcome, "defer");
    assert.ok(rAfter1.retryAt !== null && rAfter1.retryAt > rig.p.clock.t, "transient error schedules retry");
    assert.equal(rig.engine.store.occurrences(rs.id, 10).length, 0, "deferred slot not yet permanently spent");

    const gOccs = rig.engine.store.occurrences(gs.id, 10);
    assert.equal(gOccs.length, 1);
    assert.equal(gOccs[0].outcome, "fail_safe");
    assert.equal(gOccs[0].taskId, null);
    const failedNotes = rig.notes("task_failed");
    assert.equal(failedNotes.length, 1);
    assert.equal(failedNotes[0].reason.includes("Jane Doe"), false, "path redacted in failure notice");
    assert.equal(failedNotes[0].reason.includes("sk-1234"), false, "secret redacted in failure notice");
    assert.ok(failedNotes[0].reason.includes("[path]") && failedNotes[0].reason.includes("[redacted]"));

    // 18:01:10 -> research retries inside grace and succeeds.
    await rig.at(T0 + 6 * HOUR + 70_000);
    assert.equal(attempt, 2);
    const rOccs = rig.engine.store.occurrences(rs.id, 10);
    assert.equal(rOccs.length, 1);
    assert.equal(rOccs[0].outcome, "execute");
    assert.equal(rOccs[0].taskId, "research:res-retry-ok");
  } finally { await rig.close(); }
});

test("SA-3 decide() enforces the same authority, policy, budget, concurrency and unattended gates for research and goal", () => {
  const base = (action: "research" | "goal"): DecisionFacts => ({
    now: T0,
    intact: true,
    state: "ACTIVE",
    specSha256: "abc",
    approval: { by: "workstation", at: T0 - HOUR, expiresAt: T0 + DAY, specSha256: "abc" },
    expiresAt: T0 + 10 * DAY,
    envelopeExpiresAt: null,
    goal: null,
    change: "meaningful",
    action,
    overlapping: false,
    runsToday: 0,
    maxRunsPerDay: 2,
    proactiveEnabled: true,
    activeTasks: 0,
    maxConcurrentTasks: 1,
    modelCallsToday: 0,
    maxModelCallsPerDay: 40,
    modelSteps: 0,
    modelsAvailable: true,
    mayRunUnattended: true,
    approvalLive: true,
  });

  for (const action of ["research", "goal"] as const) {
    assert.equal(decide(base(action)).outcome, "execute", action);
    assert.equal(decide({ ...base(action), intact: false }).outcome, "fail_safe", `${action} intact`);
    assert.equal(decide({ ...base(action), expiresAt: T0 }).outcome, "stop_expired", `${action} expired`);
    assert.equal(decide({ ...base(action), approval: { by: "workstation", at: T0 - HOUR, expiresAt: T0 + DAY, specSha256: "wrong" } }).outcome, "request_approval", `${action} hash mismatch`);
    assert.equal(decide({ ...base(action), proactiveEnabled: false }).outcome, "defer", `${action} disabled`);
    assert.equal(decide({ ...base(action), runsToday: 2, maxRunsPerDay: 2 }).outcome, "defer", `${action} runsToday`);
    assert.equal(decide({ ...base(action), overlapping: true }).outcome, "defer", `${action} overlapping`);
    assert.equal(decide({ ...base(action), activeTasks: 1, maxConcurrentTasks: 1 }).outcome, "defer", `${action} concurrency`);
    assert.equal(decide({ ...base(action), mayRunUnattended: false }).outcome, "defer", `${action} unattended`);
  }
});

test("SA-4 schedule.run_now runs remind, task, research, and goal immediately without shifting cursor or nextAt", async () => {
  const researchCalls: string[] = [];
  const goalCalls: { goal: string; hours: number; model: string | null }[] = [];
  const rig = await studioRig({
    runResearch: async (q) => { researchCalls.push(q); return { ok: true, id: "r-now-1" }; },
    runGoal: async (input) => { goalCalls.push(input); return { ok: true, id: "g-now-1" }; },
  });
  try {
    rig.p.root("atlas", { "STATUS.md": "Green\n" });

    // 1) Remind (one-time future schedule — Run now must NOT shift cursor/nextAt or complete it).
    const remind = await proactiveCommand(rig.engine, "schedule.create", {
      spec: {
        title: "Call Sam", projectId: "personal",
        trigger: { type: "once", at: "2026-10-25T09:00", timeZone: "UTC" },
        action: { type: "remind", text: "Call Sam about launch" },
        expiresAt: T0 + 10 * DAY,
      },
      approve: true,
    }, WS) as { id: string; nextAt: number };
    const remindBefore = rig.engine.store.get("schedule", remind.id).record;
    const remindRes = await proactiveCommand(rig.engine, "schedule.run_now", { id: remind.id }, WS) as Record<string, any>;
    assert.equal(remindRes.outcome, "notify");
    assert.equal(remindRes.runId, null);
    assert.equal(remindRes.schedule.state, "ACTIVE", "one-time schedule stays ACTIVE after manual run");
    assert.equal(remindRes.schedule.nextAt, remind.nextAt, "nextAt unchanged");
    const remindAfter = rig.engine.store.get("schedule", remind.id).record;
    assert.equal(remindAfter.cursor, remindBefore.cursor, "cursor unchanged");
    assert.equal(remindAfter.nextAt, remindBefore.nextAt, "nextAt unchanged in store");
    assert.equal(rig.notes("reminder_due").length, 1);
    assert.equal(remindRes.schedule.recentRuns.length, 1);
    assert.equal(remindRes.schedule.recentRuns[0].manual, true);
    assert.match(remindRes.schedule.recentRuns[0].key, /:manual:/);

    // 2) Task (runs through decide() and dispatches S2-T1 task without shifting cursor/nextAt).
    const taskSch = await proactiveCommand(rig.engine, "schedule.create", { spec: schedule(), approve: true }, WS) as { id: string; nextAt: number };
    const taskBefore = rig.engine.store.get("schedule", taskSch.id).record;
    const taskRes = await proactiveCommand(rig.engine, "schedule.run_now", { id: taskSch.id }, WS) as Record<string, any>;
    assert.equal(taskRes.outcome, "queue");
    assert.ok(typeof taskRes.runId === "string" && taskRes.runId.startsWith("ptask-"));
    const taskAfter = rig.engine.store.get("schedule", taskSch.id).record;
    assert.equal(taskAfter.cursor, taskBefore.cursor);
    assert.equal(taskAfter.nextAt, taskBefore.nextAt);
    await rig.p.drain();
    const tView = rig.p.rt.view(taskRes.runId);
    assert.ok(!tView.corrupt);
    if (!tView.corrupt) assert.equal(tView.state, "COMPLETED");
    await rig.tick(); // settle the completed task so activeTasks drops to 0

    // 3) Research
    const resSch = await proactiveCommand(rig.engine, "schedule.create", { spec: researchSpec(), approve: true }, WS) as { id: string; nextAt: number };
    const resBefore = rig.engine.store.get("schedule", resSch.id).record;
    const resRun = await proactiveCommand(rig.engine, "schedule.run_now", { id: resSch.id }, WS) as Record<string, any>;
    assert.equal(resRun.outcome, "execute");
    assert.equal(resRun.runId, "research:r-now-1");
    assert.deepEqual(researchCalls, ["Latest local LLM benchmarks"]);
    assert.equal(rig.engine.store.get("schedule", resSch.id).record.cursor, resBefore.cursor);
    assert.equal(rig.engine.store.get("schedule", resSch.id).record.nextAt, resBefore.nextAt);
    assert.equal(resRun.schedule.recentRuns[0].manual, true);
    assert.equal(resRun.schedule.recentRuns[0].taskId, "research:r-now-1");

    // 4) Goal
    const goalSch = await proactiveCommand(rig.engine, "schedule.create", { spec: goalSpec(), approve: true }, WS) as { id: string; nextAt: number };
    const goalBefore = rig.engine.store.get("schedule", goalSch.id).record;
    const goalRun = await proactiveCommand(rig.engine, "schedule.run_now", { id: goalSch.id }, WS) as Record<string, any>;
    assert.equal(goalRun.outcome, "execute");
    assert.equal(goalRun.runId, "goal:g-now-1");
    assert.deepEqual(goalCalls, [{ goal: "Polish the landing page layout and copy", hours: 2, model: MODEL }]);
    assert.equal(rig.engine.store.get("schedule", goalSch.id).record.cursor, goalBefore.cursor);
    assert.equal(rig.engine.store.get("schedule", goalSch.id).record.nextAt, goalBefore.nextAt);
    assert.equal(goalRun.schedule.recentRuns[0].manual, true);
    assert.equal(goalRun.schedule.recentRuns[0].taskId, "goal:g-now-1");
  } finally { await rig.close(); }
});

test("SA-5 schedule.run_now refuses unapproved, paused, expired, disabled policy, and paired phone", async () => {
  // Device authority checks.
  assert.ok(PROACTIVE_ACTIONS.has("schedule.run_now"));
  assert.equal(deviceRight("schedule.run_now"), null);
  assert.throws(() => assertDeviceAction("schedule.run_now"), WorkstationRequiredError);

  const rig = await studioRig({
    runResearch: async () => ({ ok: true, id: "should-not-run" }),
  });
  try {
    // Unapproved schedule refused.
    const unapproved = await proactiveCommand(rig.engine, "schedule.create", { spec: researchSpec() }, WS) as { id: string };
    await assert.rejects(proactiveCommand(rig.engine, "schedule.run_now", { id: unapproved.id }, WS), /only active schedules/i);

    // Approve -> paired phone MUST get WorkstationRequiredError.
    await proactiveCommand(rig.engine, "schedule.approve", { id: unapproved.id }, WS);
    await assert.rejects(proactiveCommand(rig.engine, "schedule.run_now", { id: unapproved.id }, PHONE), WorkstationRequiredError);

    // Paused schedule refused.
    await proactiveCommand(rig.engine, "schedule.pause", { id: unapproved.id }, WS);
    await assert.rejects(proactiveCommand(rig.engine, "schedule.run_now", { id: unapproved.id }, WS), /only active schedules/i);

    // Resume -> policy.enabled === false refused.
    await proactiveCommand(rig.engine, "schedule.resume", { id: unapproved.id }, WS);
    await proactiveCommand(rig.engine, "proactive.policy", { policy: { enabled: false } }, WS);
    await assert.rejects(proactiveCommand(rig.engine, "schedule.run_now", { id: unapproved.id }, WS), /turned off/i);
    await proactiveCommand(rig.engine, "proactive.policy", { policy: { enabled: true } }, WS);

    // Expired schedule refused.
    rig.p.clock.t = T0 + 31 * DAY;
    await assert.rejects(proactiveCommand(rig.engine, "schedule.run_now", { id: unapproved.id }, WS), /end date/i);
  } finally { await rig.close(); }
});

test("SA-6 schedule.update { approve: true } activates cleanly with zero approval_required notices; without approve resets to AWAITING_APPROVAL", async () => {
  const rig = await studioRig({
    runResearch: async () => ({ ok: true, id: "r-updated" }),
  });
  try {
    const created = await proactiveCommand(rig.engine, "schedule.create", { spec: researchSpec(), approve: true }, WS) as { id: string; version: number };
    assert.deepEqual(rig.notes("approval_required"), []);

    // Update WITH approve: true -> stays ACTIVE under new specSha256, zero approval_required notices.
    const updatedSpec = researchSpec({ title: "Evening AI brief", trigger: { type: "daily", time: "20:00", timeZone: "UTC" }, action: { type: "research", question: "New question" } });
    const updated = await proactiveCommand(rig.engine, "schedule.update", { id: created.id, version: created.version, spec: updatedSpec, approve: true }, WS) as Record<string, any>;
    assert.equal(updated.state, "ACTIVE");
    assert.equal(updated.title, "Evening AI brief");
    assert.ok(updated.approvedUntil > T0);
    assert.deepEqual(rig.notes("approval_required"), [], "zero approval_required notices when approve: true");
    const rec = rig.engine.store.get("schedule", created.id).record;
    assert.equal(rec.approval?.specSha256, rec.specSha256, "approval hash matches updated spec");

    // Update WITHOUT approve: true -> resets to AWAITING_APPROVAL and emits approval_required notice.
    const updated2 = await proactiveCommand(rig.engine, "schedule.update", {
      id: created.id,
      version: updated.version,
      spec: researchSpec({ title: "Needs re-approval", trigger: { type: "daily", time: "21:00", timeZone: "UTC" } }),
    }, WS) as Record<string, any>;
    assert.equal(updated2.state, "AWAITING_APPROVAL");
    assert.equal(updated2.approvedUntil, null);
    assert.equal(rig.notes("approval_required").length, 1);

    // Paired phone still refused for schedule.update with approve: true.
    await assert.rejects(proactiveCommand(rig.engine, "schedule.update", { id: created.id, spec: updatedSpec, approve: true }, PHONE), WorkstationRequiredError);
  } finally { await rig.close(); }
});

test("SA-7 specSummary and recentRuns projections are sanitized, path-safe, and capped at 8 most recent runs", async () => {
  const rig = await studioRig({
    runResearch: async () => ({ ok: true, id: "r-proj" }),
    runGoal: async () => ({ ok: true, id: "g-proj" }),
  });
  try {
    rig.p.root("atlas", { "STATUS.md": "All good\n" });

    // Create one schedule of each type, with path-like strings in remind/research/goal text.
    const remind = rig.engine.scheduleCreate({
      spec: {
        title: "Pathy remind", projectId: "personal",
        trigger: { type: "daily", time: "08:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] },
        action: { type: "remind", text: "Check /Users/Alice Smith/Docs/plan.md" },
        maxRunsPerDay: 12, missedPolicy: "skip", expiresAt: T0 + 30 * DAY,
      },
      approve: true,
    }, WS);
    const res = rig.engine.scheduleCreate({
      spec: researchSpec({ action: { type: "research", question: "Compare /Users/Alice Smith/bench.txt notes" } }),
      approve: true,
    }, WS);
    const goal = rig.engine.scheduleCreate({
      spec: goalSpec({ action: { type: "goal", goal: "Clean C:\\Users\\Alice Smith\\notes.md copy", hours: 3, model: MODEL } }),
      approve: true,
    }, WS);
    const task = rig.engine.scheduleCreate({ spec: schedule(), approve: true }, WS);

    // specSummary checks: sanitized and no raw envelope leaked for task.
    assert.deepEqual(remind.specSummary, {
      trigger: { type: "daily", time: "08:00", timeZone: "UTC", days: [1, 2, 3, 4, 5] },
      action: { type: "remind", text: "Check [path]" },
      maxRunsPerDay: 12,
      missedPolicy: "skip",
    });
    assert.equal(remind.specSummary.action.type === "remind" && remind.specSummary.action.text.includes("Alice"), false);

    assert.deepEqual(res.specSummary.action, { type: "research", question: "Compare [path] notes" });
    assert.deepEqual(goal.specSummary.action, { type: "goal", goal: "Clean [path] copy", hours: 3, model: MODEL });
    assert.deepEqual(task.specSummary.action, { type: "task" });

    // Trigger 10 manual runs on remind -> recentRuns must cap at 8, ordered newest first, with manual: true.
    for (let i = 0; i < 10; i++) {
      rig.p.clock.t = T0 + (i + 1) * 1_000;
      await proactiveCommand(rig.engine, "schedule.run_now", { id: remind.id }, WS);
    }
    const snap = rig.engine.snapshot();
    const row = snap.schedules.find(x => x.id === remind.id)!;
    assert.equal(row.recentRuns.length, 8, "recentRuns capped at 8");
    assert.ok(row.recentRuns[0].at >= row.recentRuns[7].at, "ordered newest first");
    assert.ok(row.recentRuns.every(r => r.manual === true && r.outcome === "notify"));
  } finally { await rig.close(); }
});

test("SA-8 schedule.draft supports research and goal, refuses secrets, and schedule.run_now handles runner failure cleanly", async () => {
  const rig = await studioRig({
    runResearch: async () => ({ ok: false, reason: "Searching the web needs Claude. Claude is not installed." }),
    runGoal: async () => ({ ok: true, id: "goal-draft-1" }),
  });
  try {
    // schedule.draft parses research and goal cleanly and produces valid previews.
    const rDraft = await proactiveCommand(rig.engine, "schedule.draft", {
      text: "/every weekday at 8:00 research AI chip news",
      timeZone: "UTC",
    }, WS) as Record<string, any>;
    assert.equal(rDraft.ok, true, JSON.stringify(rDraft));
    assert.deepEqual(rDraft.spec.action, { type: "research", question: "AI chip news" });
    assert.equal(rDraft.spec.title, "Research: AI chip news");
    assert.equal(rDraft.preview.ok, true);
    assert.deepEqual(rDraft.preview.reads, ["Web search (checked sources)"]);

    const gDraft = await proactiveCommand(rig.engine, "schedule.draft", {
      text: "/every friday at 18:00 run goal polish the landing page",
      timeZone: "UTC",
      model: MODEL,
    }, WS) as Record<string, any>;
    assert.equal(gDraft.ok, true, JSON.stringify(gDraft));
    assert.deepEqual(gDraft.spec.action, { type: "goal", goal: "polish the landing page", hours: 1, model: MODEL });
    assert.equal(gDraft.spec.title, "Goal: polish the landing page");
    assert.equal(gDraft.preview.ok, true);
    assert.deepEqual(gDraft.preview.reads, ["SkyDrive workspace and shared memory"]);

    // Secret in drafted research/goal is refused.
    const secretDraft = await proactiveCommand(rig.engine, "schedule.draft", {
      text: "/every weekday at 8:00 research sk-1234567890abcdef1234567890abcdef",
      timeZone: "UTC",
    }, WS) as Record<string, any>;
    assert.equal(secretDraft.ok, false);
    assert.match(secretDraft.problem, /credential/i);

    // Run now on failing research records fail_safe + task_failed without shifting cursor or nextAt.
    const active = await proactiveCommand(rig.engine, "schedule.create", { spec: rDraft.spec, approve: true }, WS) as { id: string; nextAt: number };
    const before = rig.engine.store.get("schedule", active.id).record;
    const ran = await proactiveCommand(rig.engine, "schedule.run_now", { id: active.id }, WS) as Record<string, any>;
    assert.equal(ran.outcome, "fail_safe");
    assert.equal(ran.runId, null);
    assert.match(ran.reason, /needs Claude/i);
    assert.equal(rig.notes("task_failed").length, 1);
    const after = rig.engine.store.get("schedule", active.id).record;
    assert.equal(after.cursor, before.cursor);
    assert.equal(after.nextAt, before.nextAt);
    assert.equal(ran.schedule.recentRuns[0].manual, true);
    assert.equal(ran.schedule.recentRuns[0].outcome, "fail_safe");
  } finally { await rig.close(); }
});

test("SA-9 specSummary preserves full research (500) and goal (1000) prompts on edit and previewSchedule warns when runners are unavailable", async () => {
  const longQuestion = "Compare local quantization accuracy across ".padEnd(360, "q");
  const longGoal = "Audit every module and write regression tests ".padEnd(620, "g");
  const rig = await studioRig();
  try {
    const r = await proactiveCommand(rig.engine, "schedule.create", {
      spec: {
        title: "Long research", projectId: "personal",
        trigger: { type: "daily", time: "08:00", timeZone: "UTC" },
        action: { type: "research", question: longQuestion },
        expiresAt: T0 + 30 * DAY,
      },
      approve: true,
    }, WS) as { specSummary: { action: { question: string } } };
    assert.equal(r.specSummary.action.question.length, 360);
    assert.equal(r.specSummary.action.question, longQuestion);

    const g = await proactiveCommand(rig.engine, "schedule.create", {
      spec: {
        title: "Long goal", projectId: "personal",
        trigger: { type: "daily", time: "17:00", timeZone: "UTC" },
        action: { type: "goal", goal: longGoal, hours: 2, model: MODEL },
        expiresAt: T0 + 30 * DAY,
      },
      approve: true,
    }, WS) as { specSummary: { action: { goal: string; model: string | null } } };
    assert.equal(g.specSummary.action.goal.length, 620);
    assert.equal(g.specSummary.action.goal, longGoal);
    assert.equal(g.specSummary.action.model, MODEL);
  } finally { await rig.close(); }

  // Without runResearch / runGoal deps wired, previewSchedule reports a clear problem.
  const bare = await prig();
  try {
    const rPreview = await proactiveCommand(bare.engine, "schedule.preview", {
      spec: {
        title: "No runner research", projectId: "personal",
        trigger: { type: "daily", time: "08:00", timeZone: "UTC" },
        action: { type: "research", question: "AI news" },
        expiresAt: T0 + 30 * DAY,
      },
    }, WS) as { ok: boolean; problems: string[] };
    assert.equal(rPreview.ok, false);
    assert.ok(rPreview.problems.some(p => /research is not available/i.test(p)));
  } finally { await bare.close(); }
});
