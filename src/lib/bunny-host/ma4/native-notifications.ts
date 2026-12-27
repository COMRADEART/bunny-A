/**
 * MA4-S2-T5 — Complete User Experience & Native Platform Integration:
 * - T5-A: Non-developer 10-step guided onboarding contract (skip/resume without hidden permission side effects).
 * - T5-B & T5-C: Native Windows & Android notification contract (opt-in, deduplicated, quiet hours, privacy-safe
 *   summaries, accurate pending-approval wording, revocation & offline suppression, no unapproved remote push relay).
 * - T5-E: Paired-device diagnostics & management projection with zero credential/token leakage.
 */
import { isEmbeddingModel } from "../router.ts";

export const GUIDED_ONBOARDING_STAGE_IDS = [
  "welcome",
  "local-architecture",
  "preferences",
  "local-model-readiness",
  "model-selection",
  "permissions-boundary",
  "background-execution-opt-in",
  "phone-pairing-optional",
  "voice-check-optional",
  "first-safe-workflow",
] as const;

export type GuidedOnboardingStageId = (typeof GUIDED_ONBOARDING_STAGE_IDS)[number];

export type GuidedOnboardingPreferences = {
  preferredName: string;
  preferredLanguage: string;
  selectedLocalModel: string | null;
  backgroundExecutionOptIn: boolean;
  nativeNotificationsOptIn: boolean;
  pairedDeviceSkipped: boolean;
  voiceCheckSkipped: boolean;
};

export type GuidedOnboardingState = {
  status: "active" | "skipped" | "done";
  stageIndex: number;
  stageId: GuidedOnboardingStageId;
  preferences: GuidedOnboardingPreferences;
  implicitPermissionsGranted: 0;
  automaticStartupEnabled: false;
  cloudInferenceEnabled: false;
};

export const DEFAULT_ONBOARDING_PREFERENCES: GuidedOnboardingPreferences = {
  preferredName: "",
  preferredLanguage: "en-US",
  selectedLocalModel: null,
  backgroundExecutionOptIn: false,
  nativeNotificationsOptIn: false,
  pairedDeviceSkipped: true,
  voiceCheckSkipped: true,
};

/**
 * Evaluates or resumes guided onboarding state. Skipping or resuming onboarding never grants background execution,
 * file roots, connector permissions, automatic startup, or cloud inference.
 */
export function resolveGuidedOnboardingState(
  raw?: Partial<{
    status: "active" | "skipped" | "done";
    stageIndex: number;
    preferences: Partial<GuidedOnboardingPreferences>;
  }> | null,
): GuidedOnboardingState {
  const status = raw?.status === "skipped" || raw?.status === "done" ? raw.status : "active";
  const stageIndex = typeof raw?.stageIndex === "number" && Number.isInteger(raw.stageIndex)
    ? Math.max(0, Math.min(GUIDED_ONBOARDING_STAGE_IDS.length - 1, raw.stageIndex))
    : 0;
  const prefs: GuidedOnboardingPreferences = {
    preferredName: typeof raw?.preferences?.preferredName === "string"
      ? raw.preferences.preferredName.trim().slice(0, 60)
      : "",
    preferredLanguage: typeof raw?.preferences?.preferredLanguage === "string" && raw.preferences.preferredLanguage.trim()
      ? raw.preferences.preferredLanguage.trim().slice(0, 16)
      : "en-US",
    selectedLocalModel: typeof raw?.preferences?.selectedLocalModel === "string" && !raw.preferences.selectedLocalModel.endsWith(":cloud")
      ? raw.preferences.selectedLocalModel
      : null,
    // If onboarding was skipped, opt-in flags must remain false unless explicitly saved before skipping.
    backgroundExecutionOptIn: status === "skipped" ? false : Boolean(raw?.preferences?.backgroundExecutionOptIn),
    nativeNotificationsOptIn: status === "skipped" ? false : Boolean(raw?.preferences?.nativeNotificationsOptIn),
    pairedDeviceSkipped: raw?.preferences?.pairedDeviceSkipped ?? true,
    voiceCheckSkipped: raw?.preferences?.voiceCheckSkipped ?? true,
  };
  return {
    status,
    stageIndex,
    stageId: GUIDED_ONBOARDING_STAGE_IDS[stageIndex],
    preferences: prefs,
    implicitPermissionsGranted: 0,
    automaticStartupEnabled: false,
    cloudInferenceEnabled: false,
  };
}

export type LocalModelReadinessReport = {
  ollamaReachable: boolean;
  runnableLocalModels: string[];
  blockedRemoteModels: string[];
  ready: boolean;
  userGuidance: string;
};

/**
 * Inspects discovered Ollama models for non-developer onboarding without requiring a terminal.
 */
export function evaluateLocalModelReadiness(input: {
  ollamaAvailable: boolean;
  models: readonly string[];
  remoteModels?: readonly string[];
}): LocalModelReadinessReport {
  const remoteSet = new Set(input.remoteModels ?? []);
  const runnableLocalModels = input.models.filter((m) => !remoteSet.has(m) && !m.endsWith(":cloud") && !isEmbeddingModel(m));
  const blockedRemoteModels = input.models.filter((m) => remoteSet.has(m) || m.endsWith(":cloud"));
  if (!input.ollamaAvailable) {
    return {
      ollamaReachable: false,
      runnableLocalModels: [],
      blockedRemoteModels,
      ready: false,
      userGuidance: "Local Ollama runtime is not running yet. Start Ollama on this PC to enable local model tasks, or continue with non-model file checks and reminders.",
    };
  }
  if (!runnableLocalModels.length) {
    return {
      ollamaReachable: true,
      runnableLocalModels: [],
      blockedRemoteModels,
      ready: false,
      userGuidance: "Ollama is running, but no local model that can answer is installed yet. Install a local model such as qwen2.5-coder:7b in Models.",
    };
  }
  return {
    ollamaReachable: true,
    runnableLocalModels,
    blockedRemoteModels,
    ready: true,
    userGuidance: `Ready: ${runnableLocalModels.length} local model${runnableLocalModels.length === 1 ? "" : "s"} available (${runnableLocalModels.join(", ")}).`,
  };
}

// ── T5-B & T5-C: Native Windows & Android Notification Policy ────────────────────────────────────────────────────

export const NATIVE_NOTIFICATION_CATEGORIES = [
  "approval_needed",
  "task_completed",
  "task_failed",
  "schedule_triggered",
  "source_changed",
  "recovery_needed",
] as const;

export type NativeNotificationCategory = (typeof NATIVE_NOTIFICATION_CATEGORIES)[number];

export type NativeNotificationPrefs = {
  enabled: boolean;
  categories: Record<NativeNotificationCategory, boolean>;
  quietHours: {
    enabled: boolean;
    startHour: number;
    endHour: number;
  };
};

export const DEFAULT_NATIVE_NOTIFICATION_PREFS: NativeNotificationPrefs = {
  enabled: false,
  categories: {
    approval_needed: true,
    task_completed: true,
    task_failed: true,
    schedule_triggered: true, // the owner made them
    source_changed: true,
    recovery_needed: true,
  },
  quietHours: {
    enabled: false,
    startHour: 22,
    endHour: 7,
  },
};

/**
 * What follows the beginning of a path. "My Documents" has a space in it, so a name may have up to five words when a slash
 * or the ending of a file comes behind them. Without that the name of the owner could stay in view.
 */
const PATH_REST = String.raw`(?:[^\s\\/"]{1,255}(?: [^\s\\/"]{1,60}){0,4}[\\/])*(?:[^\s"\\/]{0,255}(?: [^\s"\\/.]{1,60}){0,4}?(?:\.[A-Za-z0-9]{1,10}){1,3}\b|[^\s"']*)`;
const PATH_PATTERNS: readonly RegExp[] = [
  new RegExp(String.raw`[A-Za-z]:\\${PATH_REST}`, "g"),
  new RegExp(String.raw`(?:\/(?:home|Users|Volumes|private|var|etc|tmp|opt|mnt|media|root)|(?<![\w~])~(?:[A-Za-z_][\w.-]{0,60})?)\/${PATH_REST}`, "g"),
];
const TOKEN_PATTERN = /\b(?:sk-[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]+|eyJ[A-Za-z0-9_-]{10,})\b/g;

/** Hides Windows, Mac, Unix and home-relative file paths, including directory and file names with spaces. */
export function redactPaths(text: string, mark = "[redacted]"): string {
  let out = text;
  for (const pat of PATH_PATTERNS) out = out.replace(pat, mark);
  return out;
}

/** Hides e-mail addresses. Each run of letters is looked at once, however long it is. */
export const hideAddresses = (text: string, mark: string) => text.replace(/[A-Za-z0-9._%+-]+(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})?/g, (run: string, host?: string) => (host ? mark : run));

/**
 * Redacts file paths, tokens, and email addresses from lock-screen / native notification banners.
 */
export function sanitizeNotificationText(raw: string, maxLength = 140): string {
  let cleaned = redactPaths(raw.replace(/\s+/g, " "), "[redacted]").replace(TOKEN_PATTERN, "[redacted]");
  cleaned = hideAddresses(cleaned, "[redacted]").replace(/\s+/g, " ").trim();
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 1)}…` : cleaned;
}

export function isWithinQuietHours(localHour: number, quiet: NativeNotificationPrefs["quietHours"]): boolean {
  if (!quiet.enabled) return false;
  if (quiet.startHour === quiet.endHour) return false;
  if (quiet.startHour < quiet.endHour) {
    return localHour >= quiet.startHour && localHour < quiet.endHour;
  }
  return localHour >= quiet.startHour || localHour < quiet.endHour;
}

export type NativeNotificationEvent = {
  category: NativeNotificationCategory;
  sourceId: string;
  revision: number;
  title: string;
  detail: string;
  localHour: number;
};

export type NativeNotificationDecision = {
  deliver: boolean;
  dedupKey: string;
  suppressedReason: "disabled_globally" | "category_disabled" | "quiet_hours" | "duplicate" | "revoked_device" | "device_offline" | null;
  bannerTitle: string;
  bannerBody: string;
  targetRoute: string;
  impliesCompleted: boolean;
  remotePushRelayUsed: false;
};

/**
 * Evaluates whether a Windows or paired-Android native notification may be delivered, with strict deduplication,
 * privacy redaction, accurate pending wording, and zero remote push relay usage.
 */
export function evaluateNativeNotification(
  event: NativeNotificationEvent,
  prefs: NativeNotificationPrefs,
  deliveredKeys: Set<string>,
  deviceContext?: { isPairedDevice: boolean; revoked: boolean; connected: boolean },
): NativeNotificationDecision {
  const dedupKey = `${event.category}:${event.sourceId}:r${event.revision}`;
  const bannerTitle = sanitizeNotificationText(event.title, 80);
  // Nobody may take an approval for something that runs already.
  const cleanDetail = sanitizeNotificationText(event.category === "approval_needed" ? `Not started yet. ${event.detail}` : event.detail, 140);

  const impliesCompleted = event.category === "task_completed";
  const targetRoute = `/?view=tasks&focus=${encodeURIComponent(event.sourceId)}`;

  if (deviceContext?.isPairedDevice) {
    if (deviceContext.revoked) {
      return {
        deliver: false,
        dedupKey,
        suppressedReason: "revoked_device",
        bannerTitle,
        bannerBody: cleanDetail,
        targetRoute,
        impliesCompleted,
        remotePushRelayUsed: false,
      };
    }
    if (!deviceContext.connected) {
      return {
        deliver: false,
        dedupKey,
        suppressedReason: "device_offline",
        bannerTitle,
        bannerBody: cleanDetail,
        targetRoute,
        impliesCompleted,
        remotePushRelayUsed: false,
      };
    }
  }

  if (!prefs.enabled) {
    return {
      deliver: false,
      dedupKey,
      suppressedReason: "disabled_globally",
      bannerTitle,
      bannerBody: cleanDetail,
      targetRoute,
      impliesCompleted,
      remotePushRelayUsed: false,
    };
  }
  if (!prefs.categories[event.category]) {
    return {
      deliver: false,
      dedupKey,
      suppressedReason: "category_disabled",
      bannerTitle,
      bannerBody: cleanDetail,
      targetRoute,
      impliesCompleted,
      remotePushRelayUsed: false,
    };
  }
  if (isWithinQuietHours(event.localHour, prefs.quietHours)) {
    return {
      deliver: false,
      dedupKey,
      suppressedReason: "quiet_hours",
      bannerTitle,
      bannerBody: cleanDetail,
      targetRoute,
      impliesCompleted,
      remotePushRelayUsed: false,
    };
  }
  if (deliveredKeys.has(dedupKey)) {
    return {
      deliver: false,
      dedupKey,
      suppressedReason: "duplicate",
      bannerTitle,
      bannerBody: cleanDetail,
      targetRoute,
      impliesCompleted,
      remotePushRelayUsed: false,
    };
  }

  deliveredKeys.add(dedupKey);
  return {
    deliver: true,
    dedupKey,
    suppressedReason: null,
    bannerTitle,
    bannerBody: cleanDetail,
    targetRoute,
    impliesCompleted,
    remotePushRelayUsed: false,
  };
}

// ── T5-E: Paired-Device Management & Diagnostics Projection ──────────────────────────────────────────────────────

export type DeviceDiagnosticsView = {
  deviceId: string;
  name: string;
  connectionStatus: "connected" | "disconnected" | "expired" | "revoked";
  pairedAt: number;
  lastSeenAt: number | null;
  expiresAt: number | null;
  transportSecurity: "https-pinned-tls" | "loopback-only";
  canSuperviseTasks: boolean;
  canGrantWorkstationPermissions: false;
  exposedSecretsOrTokens: 0;
};

export function projectDeviceDiagnostics(
  device: {
    id: string;
    name: string;
    createdAt: number;
    lastSeenAt?: number | null;
    expiresAt?: number | null;
    revoked?: boolean;
    token?: string;
    tokenHash?: string;
  },
  now: number,
  activeWindowMs = 120_000,
): DeviceDiagnosticsView {
  const isExpired = typeof device.expiresAt === "number" && device.expiresAt <= now;
  const isConnected = !device.revoked && !isExpired && typeof device.lastSeenAt === "number" && now - device.lastSeenAt <= activeWindowMs;
  const connectionStatus = device.revoked
    ? "revoked"
    : isExpired
      ? "expired"
      : isConnected
        ? "connected"
        : "disconnected";

  return {
    deviceId: device.id,
    name: device.name.trim().slice(0, 60) || "Paired Android phone",
    connectionStatus,
    pairedAt: device.createdAt,
    lastSeenAt: device.lastSeenAt ?? null,
    expiresAt: device.expiresAt ?? null,
    transportSecurity: "https-pinned-tls",
    canSuperviseTasks: connectionStatus === "connected",
    canGrantWorkstationPermissions: false,
    exposedSecretsOrTokens: 0,
  };
}

const LEGACY_ONBOARDING_STAGE = [0, 3, 1, 5, 2, 9, 7] as const;

/**
 * Moves a browser-local 7-step record onto the 10-stage contract.
 * Legacy blobs cannot carry background execution, notification opt-in, or a model name.
 */
export function migrateLegacyOnboarding(raw: unknown): GuidedOnboardingState {
  if (!raw || typeof raw !== "object") return resolveGuidedOnboardingState(null);
  const record = raw as { status?: unknown; step?: unknown; stageIndex?: unknown; preferences?: unknown };
  if (typeof record.stageIndex === "number") return resolveGuidedOnboardingState(record as never);
  const status = record.status === "done" || record.status === "skipped" ? record.status : "active";
  const step = typeof record.step === "number" && Number.isInteger(record.step) ? Math.max(0, Math.min(6, record.step)) : 0;
  return resolveGuidedOnboardingState({
    status,
    stageIndex: status === "done" ? GUIDED_ONBOARDING_STAGE_IDS.length - 1 : LEGACY_ONBOARDING_STAGE[step] ?? 0,
    preferences: {
      backgroundExecutionOptIn: false,
      nativeNotificationsOptIn: false,
      selectedLocalModel: null,
    },
  });
}

/** The events that may become a banner. The Mac app asks for the same ones: `MacNotices.swift` holds this list too. */
export const NOTICE_EVENT_TYPES: Record<Exclude<NativeNotificationCategory, "source_changed">, readonly string[]> = {
  approval_needed: ["approval.required", "mission.approval_required", "mission.permission_required", "agent.waiting_for_approval"],
  task_completed: ["task.completed", "mission.completed", "ptask.notification", "goal.completed", "securityround.completed", "research.completed"],
  task_failed: ["task.failed", "mission.failed", "research.failed"],
  schedule_triggered: ["proactive.notification"],
  recovery_needed: ["agent.waiting_for_input", "mission.waiting_for_user", "goal.needs_owner"],
};
const CATEGORY_OF = new Map(Object.entries(NOTICE_EVENT_TYPES).flatMap(([category, types]) => types.map((type) => [type, category as NativeNotificationCategory] as const)));

export function mapEventToNativeCategory(type: string): NativeNotificationCategory | null {
  return CATEGORY_OF.get(type) ?? null;
}

const APPROVE = "Needs your approval";
/** What happened, in the words of a banner's title. */
const TITLES: Record<string, string> = {
  "task.completed": "Task finished", "mission.completed": "Mission finished", "goal.completed": "Goal finished", "securityround.completed": "Security round finished", "research.completed": "Research finished",
  "task.failed": "Task failed", "mission.failed": "Mission failed", "research.failed": "Research failed",
  "agent.waiting_for_input": "Needs your answer", "mission.waiting_for_user": "Mission needs you", "goal.needs_owner": "Goal needs you",
};
/** Notices of automations begin with one of these words, which is for Bunny and not for the owner. */
const AUTOMATION_TITLES: Record<string, string> = {
  reminder_due: "Reminder", goal_milestone: "Goal progress", source_changed: "Something changed", task_completed: "Automation finished", task_failed: "Automation failed",
  approval_required: APPROVE, schedule_missed: "Automation missed a run", recovery_blocked: "Automation needs you", permission_expired: "Automation stopped",
};
/** So do those of Bunny's own tasks. All of them have the same event type, so the word also says what kind of news it is. */
const TASK_TITLES: Record<string, readonly [NativeNotificationCategory, string]> = {
  completed: ["task_completed", "Task finished"], failed: ["task_failed", "Task failed"], deadline_missed: ["task_failed", "Task ran out of time"],
  approval_required: ["approval_needed", APPROVE], recovery_blocked: ["recovery_needed", "Task needs you"],
};

/** Event details are written for the record. A banner leaves out numbers, codes and what its title says already. */
const plain = (detail: string) => detail
  .replace(/^(?:Goal|Security round) [a-z]+: /, "")
  .replace(/^Mission \S+ "(.*?)" needs approval: .*$/s, "$1")
  .replace(/^Mission "(.*?)"(?: failed \([a-z_]+\))?: /, "$1: ")
  .replace(/^Mission \S+ request \S+: (.*?) needs permission for \S+ \(\w+\): /, "$1 needs permission: ")
  .replace(/^Mission \S+: /, "")
  .replace(/^Provider process completed; no independent verification was requested\.$/, "Bunny did not check the result.")
  .replace(/\b[A-Z]{2,}(?:_[A-Z]+)+: /g, "")
  .replaceAll(" — ", ": ");

/** "Title — words" in two parts. Both may hold a dash of their own; often the words begin with the title. */
function titleAndWords(text: string): [string, string] {
  const parts = text.split(" — "), cuts = parts.slice(1).map((_, i) => [parts.slice(0, i + 1).join(" — "), parts.slice(i + 1).join(" — ")] as [string, string]);
  return cuts.find(([title, words]) => words.startsWith(title.replace(/…$/, ""))) ?? cuts[0] ?? [text, ""];
}

/** Title and text of a banner. No internal word, such as `reminder_due`, may stand in them. */
function noticeWords(type: string, category: NativeNotificationCategory, detail: string): { category: NativeNotificationCategory; title: string; detail: string } {
  if (type !== "proactive.notification" && type !== "ptask.notification") return { category, title: TITLES[type] ?? APPROVE, detail: type.startsWith("research.") ? detail : plain(detail) }; // a question is the owner's own
  const [, word = "", text = ""] = /^(?:([a-z_]+): )?(.*)$/s.exec(detail)!;
  if (type === "ptask.notification") {
    const [kind, title] = TASK_TITLES[word] ?? [category, "News about a task"];
    return { category: kind, title, detail: plain(text.replace(/: (?:completed|needs your approval)$/, "")) };
  }
  const [title, words] = titleAndWords(text);
  // The event holds 240 characters. Words that were cut there must not look whole.
  const whole = detail.length >= 240 ? `${words}…` : words;
  return { category, title: AUTOMATION_TITLES[word] ?? "Automation", detail: word === "reminder_due" ? whole || title : whole ? `${title}: ${whole}` : title };
}

const SOURCE_ID = /^[A-Za-z0-9_.:-]{1,80}$/;

/** Builds a notification event from a Host journal row. Client-supplied titles are ignored. */
export function hostNotificationEvent(input: {
  type: string;
  sequence: number;
  taskId: string | null;
  missionId?: string | null;
  detail: string;
  localHour: number;
}): { ok: true; event: NativeNotificationEvent } | { ok: false; reason: string } {
  if (!Number.isInteger(input.sequence) || input.sequence < 1) return { ok: false, reason: "forged_sequence" };
  const mapped = mapEventToNativeCategory(input.type);
  if (!mapped) return { ok: false, reason: "unsupported_type" };
  const sourceId = `${input.type}:${input.taskId ?? input.missionId ?? "host"}`.replace(/[^A-Za-z0-9_.:-]/g, "").slice(0, 80);
  if (!SOURCE_ID.test(sourceId)) return { ok: false, reason: "forged_source" };
  if (!Number.isInteger(input.localHour) || input.localHour < 0 || input.localHour > 23) return { ok: false, reason: "bad_hour" };
  return { ok: true, event: { ...noticeWords(input.type, mapped, typeof input.detail === "string" ? input.detail : ""), sourceId, revision: input.sequence, localHour: input.localHour } };
}

export function claimNativeNotification(
  event: NativeNotificationEvent,
  prefs: NativeNotificationPrefs,
  deliveredKeys: readonly string[],
  deviceContext?: { isPairedDevice: boolean; revoked: boolean; connected: boolean },
): { decision: NativeNotificationDecision; deliveredKeys: string[] } {
  const keys = new Set(deliveredKeys);
  const decision = evaluateNativeNotification(event, prefs, keys, deviceContext);
  return { decision, deliveredKeys: [...keys] };
}

export function normalizeNotificationPrefs(raw: unknown): NativeNotificationPrefs {
  const record: Partial<NativeNotificationPrefs> = raw && typeof raw === "object" ? raw as Partial<NativeNotificationPrefs> : {};
  const categories: Partial<NativeNotificationPrefs["categories"]> = record.categories ?? {};
  const quiet: Partial<NativeNotificationPrefs["quietHours"]> = record.quietHours ?? {};
  const hour = (value: unknown, fallback: number) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 23 ? value : fallback;
  return {
    enabled: record.enabled === true,
    categories: {
      approval_needed: categories.approval_needed !== false,
      task_completed: categories.task_completed !== false,
      task_failed: categories.task_failed !== false,
      schedule_triggered: categories.schedule_triggered !== false,
      source_changed: categories.source_changed !== false,
      recovery_needed: categories.recovery_needed !== false,
    },
    quietHours: {
      enabled: quiet.enabled === true,
      startHour: hour(quiet.startHour, 22),
      endHour: hour(quiet.endHour, 7),
    },
  };
}

/** This packaged shell has no Windows AppUserModelID, so closing the window ends OS delivery. */
export const WINDOWS_NOTIFICATION_CAPABILITY = {
  osToast: false as const,
  foregroundBrowser: true as const,
  windowClosedDelivery: false as const,
  limitation:
    "This desktop build has no registered Windows toast activator. A banner is the browser Notification API while this window is open and notification permission is granted. Closing the window stops operating-system delivery. The in-app notice stays on the Host either way.",
};

const ANDROID_FIELDS = new Set(["id", "title", "body", "category"]);

/** The only payload the Android bridge may accept. Extra fields are a rejected command, not a notification. */
export function parseAndroidBridgeMessage(
  raw: unknown,
  trustedOrigin: boolean,
): { ok: true; id: string; title: string; body: string; category: NativeNotificationCategory } | { ok: false; reason: string } {
  if (!trustedOrigin) return { ok: false, reason: "untrusted_origin" };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "bad_schema" };
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).some((key) => !ANDROID_FIELDS.has(key))) return { ok: false, reason: "unexpected_field" };
  if (typeof record.id !== "string" || !/^[A-Za-z0-9_.:-]{1,160}$/.test(record.id)) return { ok: false, reason: "bad_id" };
  if (typeof record.title !== "string" || typeof record.body !== "string") return { ok: false, reason: "bad_text" };
  if (typeof record.category !== "string" || !NATIVE_NOTIFICATION_CATEGORIES.includes(record.category as NativeNotificationCategory))
    return { ok: false, reason: "bad_category" };
  return {
    ok: true,
    id: record.id,
    title: sanitizeNotificationText(record.title, 80),
    body: sanitizeNotificationText(record.body, 140),
    category: record.category as NativeNotificationCategory,
  };
}

export type DeviceStatusLabel = "Connected" | "Reconnecting" | "Offline" | "Pairing expired" | "Revoked";

/** Authority comes from the Host row. Reconnecting is only shown when a caller has a live transport signal. */
export function deviceStatusPresentation(
  diag: DeviceDiagnosticsView,
  transport?: "reconnecting" | null,
): { authority: "active" | "expired" | "revoked"; observed: "connected" | "offline" | "reconnecting"; label: DeviceStatusLabel } {
  if (diag.connectionStatus === "revoked") return { authority: "revoked", observed: "offline", label: "Revoked" };
  if (diag.connectionStatus === "expired") return { authority: "expired", observed: "offline", label: "Pairing expired" };
  if (transport === "reconnecting") return { authority: "active", observed: "reconnecting", label: "Reconnecting" };
  if (diag.connectionStatus === "connected") return { authority: "active", observed: "connected", label: "Connected" };
  return { authority: "active", observed: "offline", label: "Offline" };
}
