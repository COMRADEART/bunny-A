import type { AgenticProjection } from "../bunny-missions/agentic-types.ts";
import { passingFault } from "./faults.ts";
import { workTitle } from "../orch/work-title.ts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { CommandRefusedError } from "./failure.server.ts";
import type { ActionManifest, RiskClass } from "../bunny-missions/types.ts";
import type { HostSnapshot, SnapshotViewer } from "./contracts.ts";
import type { OrchTask } from "../orch/types.ts";
import type { LiveSkydiveSessionState } from "./live-skydive.server.ts";
import type { NocaSnapshot } from "./noca/types.ts";
import type { ProjectDetail } from "./project-types.ts";
import { connectionDeviceView } from "./connections.ts";
import { publicTask } from "./presentation.ts";
import { isRemoteOllamaTag } from "../orch/exec.server.ts";
import { redactSecrets } from "./ma4/action-broker.server.ts";

/**
 * M-A-3 T9: the Host-side authority for paired devices. A paired device is a thin remote client of
 * this Host; it never gains a second runtime, scheduler or authorization engine. Everything here only
 * narrows what the existing Host commands already allow.
 */

/** Absolute device session lifetime: the existing gateway cookie Max-Age (31536000 s), now enforced by the Host. */
export const DEVICE_SESSION_MS = 365 * 24 * 60 * 60 * 1000;
/** A device unused for this long must pair again; the workstation issues the new code. */
export const DEVICE_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const DEVICE_ROLE = "paired-device" as const;
/**
 * Risk classes whose approval stays on the Windows Host: the Host's own always-ask set (external side
 * effects, destructive changes). Paired devices keep their existing MA0/MA2 right to answer other exact
 * Host offers; this boundary only removes what needs local owner consent.
 */
export const WORKSTATION_ONLY_RISKS: readonly RiskClass[] = ["EXTERNAL_SIDE_EFFECT", "DESTRUCTIVE"];
/** Provider routes a paired device may launch: text-only local generation with no workspace tools. */
export const TOOL_FREE_PROVIDERS: ReadonlySet<string> = new Set(["ollama"]);
/**
 * A task a paired device may launch: local tool-free inference only, never a hosted (cloud) Ollama tag. M-A-3
 * T9R: a tag Ollama's own probe reported as remote (remote_host/remote_model, kept in `remoteModels`) is hosted
 * even without a cloud suffix, and an empty model is never launchable.
 */
export function deviceMayLaunch(task: Pick<OrchTask, "provider" | "model">, remoteModels: readonly string[] = []) {
  const model = task.model ?? "";
  return TOOL_FREE_PROVIDERS.has(task.provider) && !!model && !isRemoteOllamaTag({ name: model }) && !remoteModels.includes(model);
}
/** The newest answers a device gets with every state, and how much of each: the state is read again every few seconds. */
export const DEVICE_ANSWERS = 10;
export const DEVICE_ANSWER_LENGTH = 20_000;
/**
 * Owner decision of 2026-12-29: a paired device may read the answers to the chats it started itself, and no other model
 * text. The Host stamps `submittedBy` from the authenticated device, so no request can claim another one's chat. Only
 * finished text of a local model without tools counts: research, missions, spoken turns and agents that work on files
 * keep theirs on the workstation. A device that is paired again is a new device and does not get its earlier answers.
 */
export function deviceMayReadAnswer(task: OrchTask, principal: Pick<DevicePrincipal, "id">, localModels: readonly string[]) {
  return task.submittedBy?.deviceId === principal.id && task.state === "completed" && !!task.output.trim()
    && !task.mission && !task.tools && task.routingPrompt === undefined && deviceMayLaunch(task) && localModels.includes(task.model ?? "");
}
/** The models Ollama itself lists as stored here ("busy" is a reached Ollama at work), or null while it gives no list. */
export function modelsStoredHere(providers: HostSnapshot["providers"]): string[] | null {
  const ollama = providers.find((provider) => provider.id === "ollama");
  return ollama?.availability === "ready" || ollama?.availability === "busy" ? (ollama.models ?? []).filter((model) => !ollama.remoteModels?.includes(model)) : null;
}
/** The list from before the restart; none when the file is missing or damaged. */
export function readStoredModels(file: string): string[] {
  try {
    const list: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(list) ? list.filter((model): model is string => typeof model === "string") : [];
  } catch { return []; }
}
/** Puts those answers back into a projection that has lost all model text. */
export function withOwnAnswers(view: HostSnapshot, tasks: readonly OrchTask[], principal: Pick<DevicePrincipal, "id">, localModels: readonly string[]): HostSnapshot {
  const answers = new Map(tasks.filter((task) => deviceMayReadAnswer(task, principal, localModels))
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, DEVICE_ANSWERS)
    .map((task) => {
      const text = hidePaths(redactSecrets(task.output));
      return [task.id, text.length > DEVICE_ANSWER_LENGTH ? `${text.slice(0, DEVICE_ANSWER_LENGTH)}…\n\nThe rest is on your workstation.` : text];
    }));
  return { ...view, tasks: view.tasks.map((task) => (answers.has(task.id) ? { ...task, output: answers.get(task.id)! } : task)) };
}
export const APPROVAL_ON_HOST = "Approval required on Windows Host.";

/** A refusal whose bounded explanation the phone renders as "requires the Windows Host". */
export class WorkstationRequiredError extends CommandRefusedError {
  code = "WORKSTATION_REQUIRED" as const;
  constructor(message: string) {
    super(message);
    this.name = "WorkstationRequiredError";
  }
}
export const isDeviceActor = (actor: string) => actor.startsWith("device:");

export type DeviceRight = "read" | "supervise" | "answer" | "chat" | "self";
/**
 * Default-deny rights of the single paired-device role. An action absent here is refused at the HTTP
 * boundary before any dispatch. "answer" actions are further limited by the device approval ceiling in
 * the canonical mission/agent command paths; "self" actions only ever target the calling device.
 */
export const DEVICE_RIGHTS: Readonly<Record<string, DeviceRight>> = {
  "connections.review_request": "chat",
  "agent.list": "read",
  "agent.get": "read",
  "mission.get": "read",
  "project.list": "read",
  "project.get": "read",
  "project.artifact": "read",
  "operation.status": "read",
  // MA4-S2-T1: a phone sees and supervises persistent tasks; creating, approving and resolving them stay on the PC.
  "ptask.list": "read",
  "ptask.get": "read",
  "ptask.pause": "supervise",
  "ptask.resume": "supervise",
  "ptask.cancel": "supervise",
  "ptask.notification.ack": "supervise",
  // MA4-S2-T3: a phone sees goals, schedules and monitors and may pause, resume (re-checked by the Host), cancel, disable a
  // monitor and dismiss or snooze notifications. Creating, approving, changing and linking stay on the PC.
  "proactive.list": "read",
  "goal.pause": "supervise",
  "goal.resume": "supervise",
  "goal.cancel": "supervise",
  "schedule.pause": "supervise",
  "schedule.resume": "supervise",
  "schedule.cancel": "supervise",
  "monitor.pause": "supervise",
  "monitor.resume": "supervise",
  "monitor.disable": "supervise",
  "proactive.notification.dismiss": "supervise",
  "proactive.notification.snooze": "supervise",
  "proactive.away.ack": "supervise",
  "agent.pause": "supervise",
  "agent.resume": "supervise",
  "agent.stop": "supervise",
  "agent.authorization.deny": "supervise",
  "agent.authorization.revoke": "supervise",
  "mission.stop": "supervise",
  "mission.revoke_batch": "supervise",
  "inbox.ack": "supervise",
  stop: "supervise",
  "agent.authorization.approve": "answer",
  "mission.approve": "answer",
  "mission.start": "answer",
  "mission.respond": "answer",
  approve: "answer",
  submit: "chat",
  "task.feedback": "chat",
  "device.revoke": "self",
  // Bunny SkyDrive: paired devices can browse, search, upload, version-restore, and soft-delete; permanent purge stays on the workstation.
  "skydrive.list": "read",
  "skydrive.read": "read",
  "skydrive.search": "read",
  "skydrive.versions": "read",
  "skydrive.trash.list": "read",
  "skydrive.stats": "read",
  "skydrive.manifest": "read",
  "skydrive.share.list": "read",
  "skydrive.mkdir": "chat",
  "skydrive.write": "chat",
  "skydrive.move": "chat",
  "skydrive.delete": "chat",
  "skydrive.trash.restore": "chat",
  "skydrive.restoreVersion": "chat",
  "skydrive.share.create": "chat",
  "skydrive.share.revoke": "chat",
  // Bunny SkyDive: paired devices can start local-only deep dives, watch altitude progress, cancel, and read briefings.
  "skydive.list": "read",
  "skydive.get": "read",
  "skydive.start": "chat",
  "skydive.cancel": "supervise",
  "skydive.export": "chat",
  // Live Skydive: screen vision stays strictly workstation-only; paired devices may only read status or emergency-stop.
  "live_skydive.status": "read",
  "live_skydive.stop": "supervise",
  // NOCA (Open Computer Agent): observing, planning, approving, and executing stay strictly workstation-only; paired devices may inspect and stop.
  "noca.list": "read",
  "noca.get": "read",
  "noca.stop": "supervise",
  // Claude-Code / Codex-style structured composer & fast local chat
  "composer.catalog": "read",
  "composer.prepare": "read",
  "chat.respond": "chat",
};
export function deviceRight(action: string): DeviceRight | null {
  return Object.hasOwn(DEVICE_RIGHTS, action) ? DEVICE_RIGHTS[action] : null;
}
/** Refuses a device action outside the paired-device role before it reaches any command path. */
export function assertDeviceAction(action: string): DeviceRight {
  const right = deviceRight(action);
  if (!right)
    throw new WorkstationRequiredError(
      `${action || "This action"} requires workstation access on the Windows Host.`,
    );
  return right;
}
/** Actions that change Host state. Reads are never ledgered or epoch-bound. */
export function mutating(action: string) {
  return deviceRight(action) !== "read" && action !== "session.get";
}

/**
 * Why a paired device may not answer this Host-offered request, or null when it may. Applied inside the
 * canonical decision paths, so no client field can widen what the device approves.
 */
export function deviceApprovalRefusal(
  risk: RiskClass | null | undefined,
  manifest: Pick<ActionManifest, "sensitive" | "hardApproval"> | null | undefined,
): string | null {
  if (!risk || WORKSTATION_ONLY_RISKS.includes(risk) || manifest?.sensitive || manifest?.hardApproval)
    return APPROVAL_ON_HOST;
  return null;
}

export type DevicePrincipal = {
  kind: "device";
  id: string;
  name: string;
  pairedAt: number;
  expiresAt: number;
};
export type Principal = { kind: "workstation" } | DevicePrincipal;
export type DeviceAuthFailure = "AUTH_REQUIRED" | "DEVICE_REVOKED" | "DEVICE_EXPIRED";
export type DeviceAuth = { ok: true; device: DevicePrincipal } | { ok: false; code: DeviceAuthFailure };
export const actorOf = (principal: Principal) =>
  principal.kind === "workstation" ? "workstation" : `device:${principal.id}`;

/** Additive tables only: the protected `devices` rows are never rewritten by authentication or presence. */
export function ensureDeviceSchema(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS host_identity(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS device_presence(device_id TEXT PRIMARY KEY, last_seen_at INTEGER NOT NULL, last_action TEXT);`);
}
/** One stable identity per Host installation; the per-boot instanceId remains the epoch. */
export function hostId(db: DatabaseSync): string {
  db.prepare("INSERT OR IGNORE INTO host_identity(key,value) VALUES('host_id',?)").run(randomUUID());
  return (db.prepare("SELECT value FROM host_identity WHERE key='host_id'").get() as { value: string }).value;
}

/**
 * Authenticates one presented device credential on every request: present, unrevoked, within its
 * absolute lifetime and not idle beyond DEVICE_IDLE_MS (measured from the last authenticated use, or
 * from pairing when the device was never seen). The expiry is the earlier of the two bounds.
 */
const LOCKED_OUT = new WeakMap<DatabaseSync, Set<string>>();
/** Phones revoked while nothing could be saved: refused from that moment on, and not only once it is written. */
export function lockedOut(db: DatabaseSync): Set<string> {
  let set = LOCKED_OUT.get(db);
  if (!set) LOCKED_OUT.set(db, (set = new Set()));
  return set;
}
export function authenticateDevice(
  db: DatabaseSync,
  tokenHash: string,
  now = Date.now(),
  limits: { sessionMs?: number; idleMs?: number } = {},
): DeviceAuth {
  const sessionMs = limits.sessionMs ?? DEVICE_SESSION_MS;
  const idleMs = limits.idleMs ?? DEVICE_IDLE_MS;
  const row = db
    .prepare(
      "SELECT d.id,d.name,d.created_at AS createdAt,d.revoked_at AS revokedAt,p.last_seen_at AS lastSeenAt FROM devices d LEFT JOIN device_presence p ON p.device_id=d.id WHERE d.token_hash=?",
    )
    .get(tokenHash) as
    | { id: string; name: string; createdAt: number; revokedAt: number | null; lastSeenAt: number | null }
    | undefined;
  if (!row) return { ok: false, code: "AUTH_REQUIRED" };
  if (row.revokedAt !== null || lockedOut(db).has(row.id)) return { ok: false, code: "DEVICE_REVOKED" };
  const expiresAt = deviceExpiresAt(row.createdAt, row.lastSeenAt, sessionMs, idleMs);
  if (expiresAt <= now) return { ok: false, code: "DEVICE_EXPIRED" };
  return { ok: true, device: { kind: "device", id: row.id, name: row.name, pairedAt: row.createdAt, expiresAt } };
}
/** Re-checks the exact credential for an open stream: still present, unrevoked and unexpired. */
export function deviceStillValid(
  db: DatabaseSync,
  id: string,
  tokenHash: string,
  now = Date.now(),
  limits: { sessionMs?: number; idleMs?: number } = {},
) {
  const auth = authenticateDevice(db, tokenHash, now, limits);
  return auth.ok && auth.device.id === id;
}

/**
 * last_seen_at is written at most once per interval per device. It extends the idle bound only, never
 * the absolute lifetime, and it is never written for a refused credential.
 */
export class DevicePresence {
  db: DatabaseSync;
  intervalMs: number;
  written = new Map<string, number>();
  constructor(db: DatabaseSync, intervalMs = 30_000) {
    this.db = db;
    this.intervalMs = intervalMs;
  }
  /** False when it could not be saved just now. */
  touch(deviceId: string, action: string, now = Date.now()): boolean {
    const last = this.written.get(deviceId) ?? 0;
    if (now - last < this.intervalMs) return true;
    this.written.delete(deviceId);
    this.written.set(deviceId, now);
    if (this.written.size > 1000) this.written.delete(this.written.keys().next().value!);
    try {
    this.db
      .prepare(
        "INSERT INTO device_presence(device_id,last_seen_at,last_action) VALUES(?,?,?) ON CONFLICT(device_id) DO UPDATE SET last_seen_at=excluded.last_seen_at,last_action=excluded.last_action",
      )
      .run(deviceId, now, action.slice(0, 80));
    } catch (error) {
      // When it was last seen is not worth refusing what a phone asks, least of all its sign-out.
      if (!passingFault(error)) throw error;
      return false;
    }
    return true;
  }
  lastSeen(deviceId: string): number | null {
    const row = this.db.prepare("SELECT last_seen_at AS at FROM device_presence WHERE device_id=?").get(deviceId) as
      | { at: number }
      | undefined;
    return row?.at ?? null;
  }
}

/** Fixed-window counter per key. Every request counts (not only failures) — this bounds paired-device load. */
export class WindowLimiter {
  limit: number;
  windowMs: number;
  maxKeys: number;
  entries = new Map<string, { count: number; resetAt: number }>();
  constructor(limit: number, windowMs: number, maxKeys = 1000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }
  /** Returns null when admitted, or the milliseconds until the window resets. */
  take(key: string, now = Date.now()): number | null {
    let entry = this.entries.get(key);
    if (!entry || entry.resetAt <= now) {
      this.entries.delete(key);
      if (this.entries.size >= this.maxKeys) {
        for (const [k, v] of this.entries) if (v.resetAt <= now) this.entries.delete(k);
        if (this.entries.size >= this.maxKeys) this.entries.delete(this.entries.keys().next().value!);
      }
      entry = { count: 0, resetAt: now + this.windowMs };
      this.entries.set(key, entry);
    }
    if (entry.count >= this.limit) return entry.resetAt - now;
    entry.count++;
    return null;
  }
}

/** Open device event streams, so revocation can close them immediately instead of at the next delivery. */
export class DeviceStreams {
  perDevice: number;
  total: number;
  open = new Map<string, Set<() => void>>();
  constructor(perDevice = 3, total = 24) {
    this.perDevice = perDevice;
    this.total = total;
  }
  count() {
    let n = 0;
    for (const set of this.open.values()) n += set.size;
    return n;
  }
  admit(deviceId: string) {
    return (this.open.get(deviceId)?.size ?? 0) < this.perDevice && this.count() < this.total;
  }
  add(deviceId: string, close: () => void) {
    const set = this.open.get(deviceId) ?? new Set();
    set.add(close);
    this.open.set(deviceId, set);
    return () => {
      set.delete(close);
      if (!set.size && this.open.get(deviceId) === set) this.open.delete(deviceId);
    };
  }
  closeDevice(deviceId: string) {
    const set = this.open.get(deviceId);
    if (!set) return 0;
    const closers = [...set];
    this.open.delete(deviceId);
    for (const close of closers) close();
    return closers.length;
  }
}

export type OperationState = "in_progress" | "applied" | "refused" | "failed";
export type OperationOutcome = {
  operationId: string;
  action: string;
  state: OperationState;
  at: number;
  status?: number;
  code?: string;
  error?: string;
  /** MA5-S1R2: the task an applied operation created, so a client that lost the answer can follow it. */
  taskId?: string;
};
export const OPERATION_ID = /^[A-Za-z0-9-]{8,64}$/;
/**
 * Bounded per-epoch idempotency ledger. A replayed operation id returns its recorded outcome and never
 * re-executes. Keys include the principal, so one device can neither read nor replay another's outcome;
 * the caller authenticates before every lookup, so a revoked or expired device never reaches it. The
 * ledger is memory only: a new Host epoch answers "unknown" and the client reconciles from canonical state.
 */
export class OperationLedger {
  ttlMs: number;
  maxTotal: number;
  maxPerPrincipal: number;
  entries = new Map<string, OperationOutcome>();
  constructor(ttlMs = 10 * 60_000, maxTotal = 2000, maxPerPrincipal = 200) {
    this.ttlMs = ttlMs;
    this.maxTotal = maxTotal;
    this.maxPerPrincipal = maxPerPrincipal;
  }
  private key(principal: string, operationId: string) {
    return `${principal}\u0000${operationId}`;
  }
  private prune(now: number) {
    for (const [key, value] of this.entries)
      if (value.at + this.ttlMs <= now && value.state !== "in_progress") this.entries.delete(key);
  }
  get(principal: string, operationId: string, now = Date.now()): OperationOutcome | null {
    const found = this.entries.get(this.key(principal, operationId));
    if (!found) return null;
    if (found.state !== "in_progress" && found.at + this.ttlMs <= now) {
      this.entries.delete(this.key(principal, operationId));
      return null;
    }
    return found;
  }
  begin(principal: string, operationId: string, action: string, now = Date.now()): OperationOutcome {
    this.prune(now);
    const prefix = `${principal}\u0000`;
    const inFlight = [...this.entries.entries()].filter(([, value]) => value.state === "in_progress");
    if (inFlight.length >= this.maxTotal || inFlight.filter(([key]) => key.startsWith(prefix)).length >= this.maxPerPrincipal)
      throw new CodedRefusal("RATE_LIMITED", "Too many operations are still being confirmed. Try again shortly.", 429);
    const own = [...this.entries.entries()].filter(([key, value]) => key.startsWith(prefix) && value.state !== "in_progress");
    if (own.length >= this.maxPerPrincipal) this.entries.delete(own[0][0]);
    if (this.entries.size >= this.maxTotal) {
      const oldest = [...this.entries.entries()].find(([, value]) => value.state !== "in_progress");
      if (oldest) this.entries.delete(oldest[0]);
    }
    const outcome: OperationOutcome = { operationId, action, state: "in_progress", at: now };
    this.entries.set(this.key(principal, operationId), outcome);
    return outcome;
  }
  finish(
    principal: string,
    operationId: string,
    result: Omit<OperationOutcome, "operationId" | "action" | "at">,
    now = Date.now(),
  ) {
    const found = this.entries.get(this.key(principal, operationId));
    if (!found) return;
    Object.assign(found, result, { at: now });
  }
}

/** The public description of a principal; never carries a credential or its hash. */
export function viewerOf(principal: Principal, presence: DevicePresence): SnapshotViewer {
  return principal.kind === "workstation"
    ? { kind: "workstation" }
    : {
        kind: "device",
        deviceId: principal.id,
        name: principal.name,
        role: DEVICE_ROLE,
        pairedAt: principal.pairedAt,
        expiresAt: principal.expiresAt,
        lastSeenAt: presence.lastSeen(principal.id),
        rights: Object.keys(DEVICE_RIGHTS).sort(),
      };
}

/** Newest tasks a device snapshot carries besides every active one; history beyond it stays on the Host. */
export const DEVICE_TASK_HISTORY = 100;
/** Newest finished Agents a device snapshot carries besides every unfinished one. */
export const DEVICE_AGENT_HISTORY = 50;
const FINISHED_AGENT = new Set(["COMPLETED", "FAILED", "STOPPED"]);
const TERMINAL_TASK = new Set(["completed", "failed", "stopped"]);
/**
 * Host-side device projection, applied before the gateway's public redaction: only this device's own
 * row, bounded task history, and no local process, folder or executable facts.
 */
export function deviceSnapshot(snapshot: HostSnapshot, principal: DevicePrincipal, presence: DevicePresence): HostSnapshot {
  // The runs of a research say what the owner looks up; that stays on the workstation, like the research itself.
  const tasks = snapshot.tasks.filter((task) => !task.tools);
  const hidden = new Set(snapshot.tasks.filter((task) => task.tools).map((task) => task.id));
  const shown = (row: { taskId?: string | null }) => !row.taskId || !hidden.has(row.taskId);
  const active = tasks.filter((task) => !TERMINAL_TASK.has(task.state));
  const recent = tasks
    .filter((task) => TERMINAL_TASK.has(task.state))
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
    .slice(0, DEVICE_TASK_HISTORY);
  const kept = new Set([...active, ...recent].map((task) => task.id));
  const ownMissions = ownMissionIds(snapshot.missions?.missions ?? [], principal.id);
  return {
    ...snapshot,
    projects: (snapshot.projects ?? []).map((project) => ({ ...project, path: "[Project folder on the Windows Host]" })),
    // UI Studio stays on the workstation in v1.
    uiStudio: undefined,
    // FreeMesh: a phone sees availability, quotas, health and zero-cost status, never loopback URLs or account settings.
    freeMesh: snapshot.freeMesh
      ? { ...snapshot.freeMesh, config: { cloudflareAccountId: null, vendorConcurrency: snapshot.freeMesh.config.vendorConcurrency }, localRuntimes: snapshot.freeMesh.localRuntimes.map((r) => ({ ...r, baseUrl: "[loopback runtime on the Windows Host]" })) }
      : undefined,
    noca: snapshot.noca ? nocaForDevice(snapshot.noca) : undefined,
    // Agent boxes run code on the workstation; devices neither see nor drive them.
    boxes: undefined,
    // Goals belong to the workstation: devices neither see nor steer them.
    goals: undefined,
    modelLab: undefined,
    modelStore: undefined,
    // Nor are they told where the owner's projects are weak.
    security: undefined,
    tokenUse: undefined,
    sharedMemory: undefined,
    // What the owner looks up stays on the workstation.
    research: undefined,
    events: snapshot.events.filter(shown),
    devices: (snapshot.devices ?? [])
      .filter((device) => device.id === principal.id)
      .map((device) => ({ ...device, expiresAt: principal.expiresAt, lastSeenAt: presence.lastSeen(principal.id) })),
    tasks: tasks
      .filter((task) => kept.has(task.id))
      .map((task) => taskFor(task, principal.id, ownMissions)),
    providers: snapshot.providers.map((provider) => ({
      ...provider,
      executable: null,
      evidence: [],
      ...(provider.activeSessions
        ? { activeSessions: provider.activeSessions.filter(shown).map((session) => ({ ...session, providerSessionId: null, pid: null })) }
        : {}),
    })),
    presentation: snapshot.presentation
      ? { ...snapshot.presentation, tasks: snapshot.presentation.tasks?.filter((task) => kept.has(task.id)), activities: snapshot.presentation.activities?.filter(shown) }
      : snapshot.presentation,
    // M-A-3 T11: a paired device sees team structure and Host verdicts; Reviewer model text, planner-echoed rejection
    // text, the user's revision note, fixture origins, folder paths and file locations stay on the workstation.
    missions: snapshot.missions
      ? { ...snapshot.missions, inbox: snapshot.missions.inbox?.filter(shown), missions: snapshot.missions.missions.map((mission) => missionFor(mission, principal.id)) }
      : snapshot.missions,
    agents: snapshot.agents
      ? {
          ...snapshot.agents,
          agents: [
            ...snapshot.agents.agents.filter((agent) => !FINISHED_AGENT.has(agent.state)),
            ...snapshot.agents.agents
              .filter((agent) => FINISHED_AGENT.has(agent.state))
              .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
              .slice(0, DEVICE_AGENT_HISTORY),
          ].map((agent) => ({ ...agent, objective: OTHER_MISSION_LABEL, authorization: agent.authorization ? consentFor(agent.authorization) : agent.authorization })),
        }
      : snapshot.agents,
    // MA4-S2-T1: codes and states reach the phone; free-text failure details (which may quote executor errors) stay on the PC.
    persistentTasks: snapshot.persistentTasks ? longTasksFor(snapshot.persistentTasks, snapshot.tasks, principal.id) : snapshot.persistentTasks,
    // M-A-3 T13.1: credential state, provider limits and usage are workstation-owner settings.
    intelligence: undefined,
    modelIntelligence: undefined,
    // M-E4R1: the router's decision ledger is a workstation surface; devices keep their supervised views.
    routingLedger: undefined,
    connections: undefined,
    deviceConnections: snapshot.connections?.accounts.map(connectionDeviceView),
    skydrive: snapshot.skydrive ? { ...snapshot.skydrive, root: "[Bunny SkyDrive Vault]" } : undefined,
  };
}

export const NOCA_DEVICE_LABEL = "Computer task from the workstation";
/** NOCA runs start on the workstation only, so a device follows and stops them without what was asked or what went wrong. */
export function nocaForDevice(noca: NocaSnapshot): NocaSnapshot {
  return {
    ...noca,
    runs: noca.runs.map((run) => ({ ...run, goal: NOCA_DEVICE_LABEL, lastError: run.lastError ? "Details are retained on the workstation." : null })),
  };
}

/** Live Skydive reads the owner's screen: a device sees that it runs and may stop it, not what it saw or which apps are protected. */
export function liveSkydiveForDevice(state: LiveSkydiveSessionState): LiveSkydiveSessionState {
  return { ...state, shieldedApps: [], lastNarration: "", lastStopReason: state.lastStopReason ? "Stopped." : null };
}

type LongTasks = NonNullable<HostSnapshot["persistentTasks"]>;
type LongTask = LongTasks["tasks"][number];
export const OTHER_LONG_TASK_LABEL = "Task from the workstation";
/** The long-running tasks that grew out of this device's own chats. */
const ownLongTasks = (tasks: readonly OrchTask[], deviceId: string) =>
  new Set(tasks.flatMap((task) => (task.persistentTaskId && task.submittedBy?.deviceId === deviceId ? [task.persistentTaskId] : [])));
/** A long-running task takes its title from what was asked, so a device reads the title of its own only. */
function longTaskFor(task: LongTask, own: ReadonlySet<string>): LongTask {
  if (task.corrupt) return { ...task, detail: "Review this task on the Windows Host." };
  const mine = own.has(task.id);
  return {
    ...task,
    ...(mine ? {} : { title: OTHER_LONG_TASK_LABEL, blocked: task.blocked ? { code: task.blocked.code, detail: "Details are retained on the Windows Host." } : null }),
    failure: task.failure ? { code: task.failure.code, detail: "Details are retained on the Windows Host." } : null,
    // MA4-S2-T2: the phone learns that an action waits and what kind it is; names, paths and subjects stay on the PC.
    pendingAction: task.pendingAction ? { ...task.pendingAction, target: task.pendingAction.connector, summary: `A ${task.pendingAction.connector} action is waiting for your permission on the PC.` } : null,
  };
}
function longTasksFor(view: LongTasks, tasks: readonly OrchTask[], deviceId: string): LongTasks {
  const own = ownLongTasks(tasks, deviceId);
  return {
    ...view,
    readOnly: view.readOnly ? "Task storage needs review on the Windows Host." : null,
    tasks: view.tasks.map((task) => longTaskFor(task, own)),
    notifications: view.notifications.map((note) => (own.has(note.taskId) ? note : { ...note, text: "News about a task from the workstation." })),
  };
}
/** The direct reply to a long-running task command, under the same rule as the snapshot. */
export function longTaskReplyFor(reply: unknown, tasks: readonly OrchTask[], deviceId: string): unknown {
  if (!reply || typeof reply !== "object") return reply;
  if ("tasks" in reply && "notifications" in reply) return longTasksFor(reply as LongTasks, tasks, deviceId);
  return "title" in reply || "corrupt" in reply ? longTaskFor(reply as LongTask, ownLongTasks(tasks, deviceId)) : reply;
}

type SnapshotMission = NonNullable<HostSnapshot["missions"]>["missions"][number];
/** The requirements of a team are the owner's words: a device gets their number. */
const numbered = <R extends { text: string }>(team: { requirements: R[]; outputDir: string }) => ({ requirements: team.requirements.map((one, at) => ({ ...one, text: `Requirement ${at + 1}` })), outputDir: "[Folder on the Windows Host]" });
function deviceTeamMission<T extends Pick<SnapshotMission, "root" | "requestedScope" | "team"> & Partial<Pick<SnapshotMission, "steps" | "artifacts" | "teamView" | "planning" | "recovery">>>(mission: T): T {
  const rejected = (list: { at: number; reasons: string[] }[]) => list.map((entry) => ({ at: entry.at, reasons: [REJECTION_DEVICE_LABEL] }));
  return {
    ...mission,
    root: "[Project folder on the Windows Host]",
    ...(mission.planning ? { planning: { ...mission.planning, rationale: ["Plan details are retained on the Windows Host."] } } : {}),
    ...(mission.recovery ? { recovery: { ...mission.recovery, detail: "Recovery details are retained on the Windows Host." } } : {}),
    ...(mission.requestedScope ? { requestedScope: { ...mission.requestedScope, projectRoots: mission.requestedScope.projectRoots.map(() => "[Project folder on the Windows Host]"), filesystem: { read: mission.requestedScope.filesystem.read.map(() => "[Project folder on the Windows Host]"), write: mission.requestedScope.filesystem.write.map(() => "[Project folder on the Windows Host]") } } } : {}),
    ...(mission.steps ? { steps: mission.steps.map((step) => ({ ...step, scope: { ...step.scope, root: step.scope.root === null ? null : "[Project folder on the Windows Host]" }, workspace: null })) } : {}),
    ...(mission.artifacts ? { artifacts: mission.artifacts.map((artifact) => ({ ...artifact, location: { kind: artifact.location.kind, mediaType: artifact.location.mediaType } as typeof artifact.location })) } : {}),
    ...(mission.team ? { team: { ...mission.team, revisionNote: null, browserFixture: null, offerFiles: [], ...numbered(mission.team), rejected: rejected(mission.team.rejected) } } : {}),
    ...(mission.teamView ? { teamView: { ...mission.teamView, ...numbered(mission.teamView), rejected: rejected(mission.teamView.rejected),
      requirementResults: mission.teamView.requirementResults.map((one, at) => ({ ...one, text: `Requirement ${at + 1}`, detail: null })),
      findings: mission.teamView.findings.map((review) => ({ ...review, findings: review.findings.map((finding) => ({ ...finding, summary: "Advisory Reviewer finding (full text on the Windows Host)." })) })) } } : {}),
  };
}

/** An Agent's permissions as a paired device may see them: what was asked, the commands and what a question touches stay here. */
const consentFor = (consent: AgenticProjection): AgenticProjection => ({
  ...consent, objective: OTHER_MISSION_LABEL, roots: consent.roots.map(() => "[Project folder on the Windows Host]"),
  commands: consent.commands.map((command) => ({ ...command, command: "[Command on the Windows Host]", args: [], cwd: "[Project folder on the Windows Host]" })),
  pending: consent.pending.map(({ resource: _resource, ...ask }) => ask),
});
/** Tells two Missions without a name apart. */
const startedAt = (at: number) => new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
export const UNNAMED_MISSION = "Mission from the computer";
export const OTHER_MISSION_LABEL = "What was asked stays on the workstation.";
const ON_WORKSTATION = "Details are on the workstation.";
export const isOwnMission = (mission: { origin: string }, deviceId: string) => mission.origin === `device:${deviceId}`;
const ownMissionIds = (missions: readonly { id: string; origin: string }[], deviceId: string) =>
  new Set(missions.filter((mission) => isOwnMission(mission, deviceId)).map((mission) => mission.id));
type DeviceMission = Parameters<typeof deviceTeamMission>[0] & Pick<SnapshotMission, "origin" | "title" | "createdAt" | "objective" | "request" | "planning" | "result" | "failure"> & Partial<Pick<SnapshotMission, "steps">>;
/**
 * A Mission as a paired device may see it. The request of a Mission built on the workstation can carry attached files
 * and the chat before it, and its results are answers, so a device reads the words of its own Missions only. Of any
 * other one it gets the name, the state, the roles of the steps and what its approval needs.
 */
export function missionFor<T extends DeviceMission>(mission: T, deviceId: string): T {
  const shown = deviceTeamMission(mission);
  if (isOwnMission(mission, deviceId)) return shown;
  return {
    ...shown,
    // Without a name of its own a Mission is called by the first words of what was asked, and those stay here too.
    title: (mission as { unnamed?: boolean }).unnamed || [mission.objective, mission.request].some((words) => mission.title === workTitle(words)) ? `${UNNAMED_MISSION}, ${startedAt(mission.createdAt)}` : mission.title,
    objective: OTHER_MISSION_LABEL,
    request: OTHER_MISSION_LABEL,
    planning: { ...shown.planning, rationale: [ON_WORKSTATION] },
    result: shown.result ? { ...shown.result, summary: ON_WORKSTATION } : null,
    failure: shown.failure ? { ...shown.failure, detail: ON_WORKSTATION } : null,
    ...(shown.steps ? { steps: shown.steps.map(stepOfOther) } : {}),
  };
}
type SnapshotStep = SnapshotMission["steps"][number];
/** The fields are named one by one, so a field added later stays on the workstation until it is listed here. */
function stepOfOther(step: SnapshotStep): SnapshotStep {
  return {
    id: step.id, missionId: step.missionId, index: step.index, role: step.role, objective: OTHER_MISSION_LABEL,
    ...(step.team ? { team: step.team } : {}),
    dependsOn: step.dependsOn, requiredCapabilities: step.requiredCapabilities, reasoning: step.reasoning, preferences: step.preferences,
    scope: step.scope, providerConstraints: step.providerConstraints, modelConstraint: step.modelConstraint,
    executor: step.executor.kind === "model" ? { kind: "model" } : { ...step.executor, params: {} },
    expectedArtifacts: step.expectedArtifacts, verification: [], maxRetries: step.maxRetries, timeoutMs: step.timeoutMs, weight: step.weight,
    state: step.state, taskId: step.taskId, capabilityRunId: step.capabilityRunId, workspace: null,
    attempts: step.attempts.map((attempt) => ({ ...attempt, detail: ON_WORKSTATION })),
    result: step.result ? { summary: ON_WORKSTATION, artifactIds: step.result.artifactIds, verified: step.result.verified, verification: [] } : null,
    evidence: [], failure: step.failure ? { category: step.failure.category, detail: ON_WORKSTATION } : null,
    ...(step.reconciliation ? { reconciliation: { ...step.reconciliation, reason: "Review this step on the workstation." } } : {}),
    accounting: step.accounting, pendingRequestId: step.pendingRequestId, pendingPhase: step.pendingPhase, approvedOnce: step.approvedOnce,
    startedAt: step.startedAt, finishedAt: step.finishedAt,
  };
}

/** Project read endpoints use the same privacy boundary as device snapshots, including retained team metadata. */
export function deviceProjectDetail(detail: ProjectDetail, deviceId: string): ProjectDetail {
  const folder = "[Project folder on the Windows Host]";
  const ownMissions = ownMissionIds(detail.missions, deviceId);
  return {
    ...detail,
    project: { ...detail.project, path: folder },
    missions: detail.missions.map((mission) => missionFor(mission, deviceId)),
    tasks: detail.tasks.map((task) => publicTask(taskFor(task, deviceId, ownMissions))),
    agents: detail.agents.map((agent) => ({ ...agent, objective: OTHER_MISSION_LABEL, authorization: agent.authorization ? consentFor(agent.authorization) : agent.authorization })),
    workspaces: detail.workspaces.map((workspace) => ({ ...workspace, root: { ...workspace.root, path: folder }, scratch: { ...workspace.scratch, path: folder }, workspaceRoot: { ...workspace.workspaceRoot, path: folder }, ownershipMarker: "[Ownership evidence on the Windows Host]" })),
    artifacts: detail.artifacts.map((artifact) => ({ ...artifact, location: { kind: artifact.location.kind, mediaType: artifact.location.mediaType } as typeof artifact.location })),
  };
}

/** A typed refusal with its own HTTP status (409 epoch/operation conflicts, 429 limits). Nothing executed. */
export class CodedRefusal extends CommandRefusedError {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "CodedRefusal";
    this.code = code;
    this.status = status;
  }
}
/** The earlier of the absolute lifetime and the idle bound, as authenticateDevice enforces it. */
export function deviceExpiresAt(createdAt: number, lastSeenAt: number | null, sessionMs = DEVICE_SESSION_MS, idleMs = DEVICE_IDLE_MS) {
  return Math.min(createdAt + sessionMs, Math.max(createdAt, lastSeenAt ?? 0) + idleMs);
}
/** Local folder paths never reach a paired device inside refusal text. */
export function hidePaths(text: string) {
  return text
    // Not the "s:/" of a web address.
    .replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s'"`,;)]*/g, "[Host path]")
    .replace(/\\\\[^\s'"`,;)]+/g, "[Host path]")
    .replace(/(^|[\s'"`([{<|=:*]|file:\/\/)(?:~(?=\/[A-Za-z.])|\/(?:Users|home|tmp|var|private|mnt|opt|root|Volumes)(?=\/))\/[^\s'"`,;)\]}>|*]*/g, "$1[Host path]");
}
/** A device artifact read keeps the verified body and identity, never the Host file location. */
export function deviceArtifactRead<T>(result: T, teamStep: (stepId: string) => boolean = () => false): T {
  if (!result || typeof result !== "object" || !("artifact" in result)) return result;
  const read = result as T & { artifact: { type?: string; stepId?: string | null; location?: { kind: string; mediaType: string; path?: string } }; body?: unknown };
  const location = read.artifact.location;
  // M-A-3 T11 (review SURF-01): a team Reviewer report is model text and a team observation is project file content;
  // both stay on the workstation, consistent with the device snapshot.
  const withheld = !!read.artifact.stepId && ["review", "structured_result"].includes(read.artifact.type ?? "") && teamStep(read.artifact.stepId);
  return {
    ...read,
    ...(withheld ? { body: TEAM_ARTIFACT_DEVICE_LABEL } : {}),
    artifact: {
      ...read.artifact,
      location: location ? { kind: location.kind, mediaType: location.mediaType } : location,
    },
  };
}
export const TEAM_ARTIFACT_DEVICE_LABEL = "Team Agent working material (full text on the Windows Host).";
const REJECTION_DEVICE_LABEL = "Bunny's plan validation rejected this proposal (reasons on the Windows Host).";
/**
 * A task returned to a device carries no local process, folder or provider session facts. A Mission child's
 * prompt is Bunny's assembled agent prompt (dependency results, artifact excerpts, folders), so the device sees
 * the step objective instead; a direct task keeps the user's own words.
 */
/** What a paired device sees instead of a spoken voice turn's prompt (privacy#0). */
export const VOICE_TURN_DEVICE_LABEL = "Voice question (workstation)";
export const WORKSTATION_REQUEST_LABEL = "Request from the workstation";
export const MISSION_STEP_DEVICE_LABEL = "Step of a Mission from the workstation";
export const OTHER_DEVICE_REQUEST_LABEL = "Request from another device";

/**
 * Owner decision of 2026-12-29: a device reads the words of its own requests only. Of any other request it gets what it
 * needs to follow and stop it. The fields are named one by one, so a field added later stays on the workstation until
 * it is listed here. The task of a Mission step follows its Mission: the words of a Mission of this device only.
 */
export function taskFor(task: OrchTask, deviceId: string, ownMissions: ReadonlySet<string> = new Set()): OrchTask {
  if (task.mission ? ownMissions.has(task.mission.missionId) : task.submittedBy?.deviceId === deviceId) return deviceTask(task);
  const label = task.mission ? MISSION_STEP_DEVICE_LABEL : task.submittedBy ? OTHER_DEVICE_REQUEST_LABEL : task.routingPrompt !== undefined ? VOICE_TURN_DEVICE_LABEL : WORKSTATION_REQUEST_LABEL;
  const route = "The reason for this route is on the workstation.";
  return {
    id: task.id, title: label, prompt: label,
    projectId: task.projectId, mode: task.mode, state: task.state, provider: task.provider, model: task.model, manual: task.manual,
    createdAt: task.createdAt, startedAt: task.startedAt, finishedAt: task.finishedAt,
    decision: {
      task_type: task.decision.task_type, complexity: task.decision.complexity, latency_priority: task.decision.latency_priority,
      privacy_priority: task.decision.privacy_priority, context_requirement: task.decision.context_requirement,
      recommended_provider: task.decision.recommended_provider, recommended_model: task.decision.recommended_model,
      confidence: task.decision.confidence, reason: route, alternatives: [], scores: [],
    },
    output: "", logs: [], error: task.error, stopReason: task.stopReason, stopCleanup: task.stopCleanup,
    pauseSupported: task.pauseSupported, exitCode: task.exitCode, retries: task.retries, maxRuntimeMs: task.maxRuntimeMs,
    verification: task.verification, latestEvent: task.latestEvent,
    // Counts only: a provider writes its own words next to them.
    progress: task.progress?.kind === "determinate" ? { kind: "determinate", completed: task.progress.completed, total: task.progress.total, source: "Provider plan", current: null } : task.progress ? { kind: "indeterminate" } : null,
    usage: task.usage ? { inputTokens: task.usage.inputTokens, outputTokens: task.usage.outputTokens, cachedInputTokens: task.usage.cachedInputTokens, source: "provider" } : null,
    pid: null, processTree: null, processTreeAt: null, sessionId: null,
    ...(task.reconciliation ? { reconciliation: { required: task.reconciliation.required, reason: "Review this task on the workstation.", at: task.reconciliation.at } } : {}),
    ...(task.truthState ? { truthState: task.truthState } : {}),
    ...(task.mission ? { mission: task.mission } : {}),
  };
}

export function deviceTask<T extends Pick<OrchTask, "prompt" | "routingPrompt" | "mission"> & { constraints?: OrchTask["constraints"]; cwd?: string; pid?: number | null; processTree?: unknown; processTreeAt?: number | null; sessionId?: string | null }>(task: T): T {
  // privacy#0: a voice turn's prompt carries spoken history and Bunny's earlier answers, and its routingPrompt is the spoken
  // transcript. Only the in-process voice path sets routingPrompt on a direct (non-mission) task, so such a task is a voice
  // turn: neither field reaches a device. Mission steps keep their objective, as before.
  const voiceTurn = !task.mission && task.routingPrompt !== undefined;
  return {
    ...task,
    connectionRoute: undefined,
    proposedRoute: undefined,
    ...(task.mission ? { prompt: task.routingPrompt ?? "Mission step (Bunny's full prompt stays on the Host)." } : {}),
    ...(voiceTurn ? { prompt: VOICE_TURN_DEVICE_LABEL, routingPrompt: VOICE_TURN_DEVICE_LABEL } : {}),
    cwd: undefined,
    ...(task.constraints ? { constraints: { ...task.constraints, workingDirectory: undefined } } : {}),
    pid: null,
    processTree: null,
    processTreeAt: null,
    sessionId: null,
  };
}
