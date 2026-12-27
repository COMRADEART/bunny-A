import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_NATIVE_NOTIFICATION_PREFS,
  evaluateLocalModelReadiness,
  evaluateNativeNotification,
  GUIDED_ONBOARDING_STAGE_IDS,
  hostNotificationEvent,
  mapEventToNativeCategory,
  NOTICE_EVENT_TYPES,
  projectDeviceDiagnostics,
  resolveGuidedOnboardingState,
  sanitizeNotificationText,
} from "./ma4/native-notifications.ts";
import { buildSchedule, type ScheduleDraft } from "../../components/island/proactive-forms.ts";
import { ScheduleSpecSchema } from "./ma4/proactive.ts";

test("T5-A: 10-step guided onboarding preserves safe defaults and grants zero implicit permissions on skip", () => {
  assert.equal(GUIDED_ONBOARDING_STAGE_IDS.length, 10);
  const initial = resolveGuidedOnboardingState(null);
  assert.equal(initial.status, "active");
  assert.equal(initial.stageId, "welcome");
  assert.equal(initial.preferences.backgroundExecutionOptIn, false);
  assert.equal(initial.preferences.nativeNotificationsOptIn, false);
  assert.equal(initial.implicitPermissionsGranted, 0);
  assert.equal(initial.automaticStartupEnabled, false);
  assert.equal(initial.cloudInferenceEnabled, false);

  const skipped = resolveGuidedOnboardingState({
    status: "skipped",
    stageIndex: 6,
    preferences: {
      preferredName: "Comrade",
      selectedLocalModel: "deepseek-v3:cloud",
      backgroundExecutionOptIn: true,
      nativeNotificationsOptIn: true,
    },
  });
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.preferences.selectedLocalModel, null, "cloud models rejected");
  assert.equal(skipped.preferences.backgroundExecutionOptIn, false, "skipping never enables background execution");
  assert.equal(skipped.preferences.nativeNotificationsOptIn, false, "skipping never enables native notifications");
});

test("T5-A2: evaluateLocalModelReadiness distinguishes offline Ollama, empty models, and runnable local models", () => {
  const down = evaluateLocalModelReadiness({ ollamaAvailable: false, models: [] });
  assert.equal(down.ready, false);
  assert.equal(down.ollamaReachable, false);

  const cloudOnly = evaluateLocalModelReadiness({
    ollamaAvailable: true,
    models: ["kimi-k2:cloud", "glm-5:cloud"],
    remoteModels: ["kimi-k2:cloud"],
  });
  assert.equal(cloudOnly.ready, false);
  assert.deepEqual(cloudOnly.runnableLocalModels, []);
  assert.equal(cloudOnly.blockedRemoteModels.length, 2);

  const ready = evaluateLocalModelReadiness({
    ollamaAvailable: true,
    models: ["qwen2.5-coder:7b", "deepseek-r1:7b", "kimi-k2:cloud"],
  });
  assert.equal(ready.ready, true);
  assert.deepEqual(ready.runnableLocalModels, ["qwen2.5-coder:7b", "deepseek-r1:7b"]);
  const comparing = evaluateLocalModelReadiness({ ollamaAvailable: true, models: ["nomic-embed-text:latest", "bge-m3:latest"] });
  assert.deepEqual([comparing.ready, comparing.runnableLocalModels], [false, []], "a model that only compares texts cannot be chosen for answers");
});

test("T5-B & T5-C: native notifications enforce opt-in, deduplication, quiet hours, redaction, and device revocation", () => {
  const delivered = new Set<string>();
  const event = {
    category: "approval_needed" as const,
    sourceId: "ptask-42",
    revision: 1,
    title: "Write C:\\Users\\owner\\Documents\\secret.txt",
    detail: "Contact owner@example.com with token sk-1234567890abcdefghijklmnop",
    localHour: 14,
  };

  // Default OFF
  const offDecision = evaluateNativeNotification(event, DEFAULT_NATIVE_NOTIFICATION_PREFS, delivered);
  assert.equal(offDecision.deliver, false);
  assert.equal(offDecision.suppressedReason, "disabled_globally");

  // Opt-in enabled
  const activePrefs = {
    ...DEFAULT_NATIVE_NOTIFICATION_PREFS,
    enabled: true,
    quietHours: { enabled: true, startHour: 22, endHour: 7 },
  };
  const first = evaluateNativeNotification(event, activePrefs, delivered);
  assert.equal(first.deliver, true);
  assert.equal(first.impliesCompleted, false, "approval_needed never implies completion");
  assert.ok(first.bannerBody.startsWith("Not started yet. "));
  assert.ok(!first.bannerTitle.includes("C:\\Users\\owner"), "Windows path redacted");
  assert.ok(!first.bannerBody.includes("owner@example.com"), "email redacted");
  assert.ok(!first.bannerBody.includes("sk-1234567890"), "secret token redacted");
  assert.equal(first.remotePushRelayUsed, false);

  // Duplicate suppressed
  const dup = evaluateNativeNotification(event, activePrefs, delivered);
  assert.equal(dup.deliver, false);
  assert.equal(dup.suppressedReason, "duplicate");

  // Quiet hours suppressed
  const quietEvent = { ...event, revision: 2, localHour: 23 };
  const quiet = evaluateNativeNotification(quietEvent, activePrefs, delivered);
  assert.equal(quiet.deliver, false);
  assert.equal(quiet.suppressedReason, "quiet_hours");

  // Revoked or offline Android device suppressed
  const revoked = evaluateNativeNotification(
    { ...event, revision: 3 },
    activePrefs,
    delivered,
    { isPairedDevice: true, revoked: true, connected: true },
  );
  assert.equal(revoked.deliver, false);
  assert.equal(revoked.suppressedReason, "revoked_device");

  const offline = evaluateNativeNotification(
    { ...event, revision: 4 },
    activePrefs,
    delivered,
    { isPairedDevice: true, revoked: false, connected: false },
  );
  assert.equal(offline.deliver, false);
  assert.equal(offline.suppressedReason, "device_offline");
});

test("T5-D: ScheduleDraft supports linking a task schedule to a Goal Criterion (closing BLK-T3R1-03)", () => {
  const now = new Date(2026, 9, 24, 12, 0).getTime();
  const baseDraft: ScheduleDraft = {
    title: "Atlas status check",
    projectId: "personal",
    when: "daily",
    date: "",
    time: "18:00",
    timeZone: "UTC",
    days: [],
    monitorId: "",
    starts: "",
    expires: "2026-11-30",
    task: "check",
    text: "",
    root: "atlas-project",
    paths: "STATUS.md",
    model: "",
    review: false,
    missedPolicy: "skip",
    background: false,
    maxModelCalls: 0,
    maxMinutes: 15,
    maxRunsPerDay: 2,
    notifyCompleted: true,
    notifyFailed: true,
    goalId: "goal-atlas-beta",
    criterionId: "status-verified-1",
  };
  const built = buildSchedule(baseDraft, now);
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.deepEqual(built.spec.goal, { id: "goal-atlas-beta", criterionId: "status-verified-1" });
    assert.equal(ScheduleSpecSchema.safeParse(built.spec).success, true);
  }

  const missingCrit = buildSchedule({ ...baseDraft, criterionId: "" }, now);
  assert.equal(missingCrit.ok, false);
  if (!missingCrit.ok) {
    assert.equal(missingCrit.errors.criterionId, "Choose the goal criterion this schedule serves.");
  }
});

test("T5-E: projectDeviceDiagnostics reports connection state accurately and leaks zero tokens", () => {
  const now = 1_700_000_000_000;
  const diag = projectDeviceDiagnostics(
    {
      id: "dev-sm-s948u",
      name: "Samsung SM-S948U",
      createdAt: now - 3_600_000,
      lastSeenAt: now - 15_000,
      expiresAt: now + 86_400_000,
      token: "secret-raw-token",
      tokenHash: "sha256-secret-hash",
    },
    now,
  );
  assert.equal(diag.connectionStatus, "connected");
  assert.equal(diag.canSuperviseTasks, true);
  assert.equal(diag.canGrantWorkstationPermissions, false);
  assert.equal(diag.exposedSecretsOrTokens, 0);
  assert.equal("token" in diag, false);
  assert.equal("tokenHash" in diag, false);
  assert.equal(sanitizeNotificationText("Path C:\\Users\\owner\\secret.json"), "Path [redacted]");
});

test("notices: the list of events is the one the Mac app has, and each has its category and a title of its own", () => {
  assert.deepEqual(NOTICE_EVENT_TYPES, {
    approval_needed: ["approval.required", "mission.approval_required", "mission.permission_required", "agent.waiting_for_approval"],
    task_completed: ["task.completed", "mission.completed", "ptask.notification", "goal.completed", "securityround.completed", "research.completed"],
    task_failed: ["task.failed", "mission.failed", "research.failed"],
    schedule_triggered: ["proactive.notification"],
    recovery_needed: ["agent.waiting_for_input", "mission.waiting_for_user", "goal.needs_owner"],
  });
  for (const [category, types] of Object.entries(NOTICE_EVENT_TYPES)) for (const type of types) assert.equal(mapEventToNativeCategory(type), category);
  for (const type of ["goal.paused", "goal.stopped", "research.changed", "securityround.stopped", "constructor", ""]) assert.equal(mapEventToNativeCategory(type), null, type);
  assert.equal(DEFAULT_NATIVE_NOTIFICATION_PREFS.categories.schedule_triggered, true, "the owner made the reminders");
});

const banner = (type: string, detail: string) => {
  const made = hostNotificationEvent({ type, sequence: 1, taskId: null, detail, localHour: 10 });
  assert.ok(made.ok);
  const { bannerTitle, bannerBody, impliesCompleted } = evaluateNativeNotification(made.event, { ...DEFAULT_NATIVE_NOTIFICATION_PREFS, enabled: true }, new Set());
  return { said: [bannerTitle, bannerBody], category: made.event.category, impliesCompleted };
};

test("notices: a banner says in plain words what happened, and no internal word", () => {
  const mission = "Mission 7f3a-22";
  for (const [type, detail, ...said] of [
    ["proactive.notification", "reminder_due: Pills — Take the pills", "Reminder", "Take the pills"],
    ["proactive.notification", "reminder_due: Call Mira — the cake… — Call Mira — the cake and the candles", "Reminder", "Call Mira — the cake and the candles"],
    ["proactive.notification", "reminder_due: Pills", "Reminder", "Pills"],
    ["proactive.notification", `reminder_due: Pills — ${"take one ".repeat(40)}`.slice(0, 240), "Reminder", `${"take one ".repeat(40).slice(0, 139)}…`],
    ["proactive.notification", `reminder_due: ${"T".repeat(120)} — ${"w".repeat(200)}`.slice(0, 240), "Reminder", `${"w".repeat(103)}…`],
    ["proactive.notification", "schedule_missed: Morning check — 2 runs were missed.", "Automation missed a run", "Morning check: 2 runs were missed."],
    ["proactive.notification", "approval_required: Morning check — Approve this schedule before it can run.", "Needs your approval", "Morning check: Approve this schedule before it can run."],
    ["proactive.notification", "some_new_word: Morning check — It went well.", "Automation", "Morning check: It went well."],
    ["ptask.notification", "completed: Check the site: completed", "Task finished", "Check the site"],
    ["ptask.notification", "recovery_blocked: Check the site: an action may or may not have happened; your decision is needed", "Task needs you", "Check the site: an action may or may not have happened; your decision is needed"],
    ["approval.required", "Provider is ready.", "Needs your approval", "Not started yet. Provider is ready."],
    ["mission.approval_required", `${mission} "Lighthouse" needs approval: WRITE; capabilities filesystem.write; no model calls.`, "Needs your approval", "Not started yet. Lighthouse"],
    ["mission.permission_required", `${mission} request 91-c: Builder needs permission for filesystem.write (WRITE): It saves a new file.`, "Needs your approval", "Not started yet. Builder needs permission: It saves a new file."],
    ["mission.completed", 'Mission "Paint "Blue"": 2/2 steps completed.', "Mission finished", 'Paint "Blue": 2/2 steps completed.'],
    ["mission.failed", 'Mission "Lighthouse" failed (host_failure): OUTCOME_UNCERTAIN: the Host restarted.', "Mission failed", "Lighthouse: the Host restarted."],
    ["mission.waiting_for_user", `${mission}: Builder needs you — FILE_CONFLICT: two files differ.`, "Mission needs you", "Builder needs you: two files differ."],
    ["goal.completed", "Goal completed: a farm game", "Goal finished", "a farm game"],
    ["goal.needs_owner", "Goal paused: a farm game: The time limit was reached.", "Goal needs you", "a farm game: The time limit was reached."],
    ["securityround.completed", "Security round completed: Shop", "Security round finished", "Shop"],
    ["research.completed", "Goal setting: which method works — and why?", "Research finished", "Goal setting: which method works — and why?"],
    ["research.failed", "Which database works offline?", "Research failed", "Which database works offline?"],
    ["task.failed", "Provider process failed.", "Task failed", "Provider process failed."],
  ] as const) assert.deepEqual(banner(type, detail).said, said, detail);
  for (const type of Object.values(NOTICE_EVENT_TYPES).flat()) assert.doesNotMatch(banner(type, "x").said.join(" "), /Bunny-A|_|\w\.\w/, type);
  // All notices of Bunny's own tasks have one type. One that failed or waits must not count as done.
  assert.deepEqual(["completed", "failed", "deadline_missed", "approval_required", "recovery_blocked"].map((kind) => { const made = banner("ptask.notification", `${kind}: Check: x`); return [made.category, made.impliesCompleted]; }),
    [["task_completed", true], ["task_failed", false], ["task_failed", false], ["approval_needed", false], ["recovery_needed", false]]);
});

test("notices: a path does not give away the owner's name, also with spaces or a ~ in it, and long texts are quick", () => {
  for (const [text, shown] of [
    ["Saved /Users/ada/My Documents/Ada Lovelace/tax 2026.pdf now", "Saved [redacted] now"],
    ["see ~/Documents/Ada/x.txt, then go", "see [redacted], then go"],
    ["~ada/notes or so", "[redacted] or so"],
    ["/tmp/a: not saved because the disk is full, see docs/disk", "[redacted] not saved because the disk is full, see docs/disk"],
    ["on /Volumes/Ada's Disk/a b.txt", "on [redacted]"],
    ["file:///Users/ada/My%20Files/a.txt", "file://[redacted]"],
    ["C:\\Users\\Ada Lovelace\\My Files\\a b.docx was saved", "[redacted] was saved"],
    ["/Users/ada/project was saved. See report.txt", "[redacted] was saved. See report.txt"],
    ["about ~5/10 done, 1/2 left, https://a.org/b", "about ~5/10 done, 1/2 left, https://a.org/b"],
  ]) assert.equal(sanitizeNotificationText(text!), shown);
  for (const text of ["/Users/".repeat(30_000), `/Users/${"a ".repeat(100_000)}`, `/tmp/${"a.".repeat(100_000)}`, `~/${" a".repeat(100_000)}`, "~a".repeat(100_000), "/tmp/ \" ".repeat(30_000), `C:\\${"a b.".repeat(50_000)}`]) {
    const from = performance.now();
    sanitizeNotificationText(text);
    assert.ok(performance.now() - from < 1_000, `${text.slice(0, 12)} took ${Math.round(performance.now() - from)} ms`);
  }
});

test("notices: MacNotices.swift noticeTypes matches Host NOTICE_EVENT_TYPES", () => {
  const swiftPath = resolve(fileURLToPath(import.meta.url), "../../../../native/macos/BunnyA/MacNotices.swift");
  const source = readFileSync(swiftPath, "utf8");
  const blockMatch = /let\s+noticeTypes\s*:\s*\[String:\s*\[String\]\]\s*=\s*\[([\s\S]*?)\n\]/.exec(source);
  assert.ok(blockMatch, "MacNotices.swift must declare noticeTypes as a plain [String: [String]] literal");
  const parsed: Record<string, string[]> = {};
  for (const entry of blockMatch[1]!.matchAll(/"([^"]+)"\s*:\s*\[([^\]]*)\]/g)) {
    const key = entry[1]!;
    const values = Array.from(entry[2]!.matchAll(/"([^"]+)"/g), (m) => m[1]!);
    parsed[key] = values;
  }
  assert.deepEqual(parsed, NOTICE_EVENT_TYPES);
});
