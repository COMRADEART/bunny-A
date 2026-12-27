import { isTrustedLocalActor } from "../../bunny-missions/authorization.server.ts";
import { CommandRefusedError } from "../failure.server.ts";
import { WorkstationRequiredError } from "../device-authority.server.ts";
import type { ProactiveEngine } from "./proactive.server.ts";

/**
 * MA4-S2-T3 Host commands. A paired phone may read, pause, resume, cancel, disable a monitor and dismiss or snooze
 * notifications — each only reduces or re-checks authority. Creating, approving, changing and linking goals, schedules
 * and monitors, and the notification and resource settings, stay on the workstation.
 */
export const PROACTIVE_ACTIONS = new Set([
  "proactive.list", "proactive.notification.dismiss", "proactive.notification.snooze", "proactive.prefs", "proactive.policy", "proactive.away.ack",
  "goal.create", "goal.approve", "goal.pause", "goal.resume", "goal.cancel", "goal.link",
  "schedule.create", "schedule.approve", "schedule.update", "schedule.run_now", "schedule.pause", "schedule.resume", "schedule.cancel",
  "monitor.create", "monitor.approve", "monitor.pause", "monitor.resume", "monitor.disable",
  "goal.preview", "schedule.preview", "monitor.preview", "schedule.draft",
]);
const WORKSTATION_ONLY = new Set(["goal.preview", "schedule.preview", "monitor.preview", "schedule.draft", "goal.create", "goal.approve", "goal.link", "schedule.create", "schedule.approve", "schedule.update", "schedule.run_now", "monitor.create", "monitor.approve", "proactive.prefs", "proactive.policy"]);
/** Reading and stopping never wait on a healthy Host. */
export const PROACTIVE_SAFE_ACTIONS = ["proactive.list", "proactive.notification.dismiss", "proactive.notification.snooze", "proactive.away.ack", "goal.pause", "goal.cancel", "schedule.pause", "schedule.cancel", "monitor.pause", "monitor.disable"];

const id = (value: unknown) => { if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(value)) throw new CommandRefusedError("Invalid id."); return value; };
const text = (value: unknown) => typeof value === "string" ? value : "";
const version = (value: unknown) => typeof value === "number" ? value : undefined;

export async function proactiveCommand(engine: ProactiveEngine, action: string, data: Record<string, unknown>, actor: string): Promise<unknown> {
  if (WORKSTATION_ONLY.has(action) && !isTrustedLocalActor(actor)) throw new WorkstationRequiredError("Goals, schedules and monitors are created and approved on the Windows workstation.");
  // A device clears its own news, never the workstation's pending-approval prompts (the inbox.ack rule, M-A-3 T9R-F01).
  const notice = (value: unknown) => {
    const key = String(value ?? "").slice(0, 200);
    if (!isTrustedLocalActor(actor) && engine.store.notification(key)?.category === "approval_required") throw new WorkstationRequiredError("Pending approvals are cleared by answering them on the Windows workstation.");
    return key;
  };
  try {
    switch (action) {
      case "proactive.list": return engine.snapshot();
      case "proactive.notification.dismiss": return engine.dismiss(notice(data.key));
      case "proactive.notification.snooze": return engine.snooze(notice(data.key), typeof data.minutes === "number" ? data.minutes : 60);
      case "proactive.prefs": return engine.setPrefs(data.prefs, actor);
      case "proactive.policy": return engine.setPolicy(data.policy, actor);
      case "proactive.away.ack": return engine.awayAck();
      case "goal.preview": return engine.previewGoal(data.spec, actor);
      case "schedule.preview": return engine.previewSchedule(data.spec, actor);
      case "schedule.draft": return engine.draftSchedule({ text: text(data.text), timeZone: text(data.timeZone), projectId: data.projectId === undefined || data.projectId === null || data.projectId === "" ? undefined : id(data.projectId), model: text(data.model) || undefined }, actor);
      case "monitor.preview": return engine.previewMonitor(data.spec, actor);
      case "goal.create": return engine.goalCreate({ spec: data.spec, suggested: data.suggested === true }, actor);
      case "goal.approve": return engine.goalApprove(id(data.id), actor, { expectVersion: version(data.version) });
      case "goal.pause": case "goal.resume": case "goal.cancel": return engine.goalControl(id(data.id), action.slice(5) as "pause" | "resume" | "cancel", actor);
      case "goal.link": return engine.goalLink(id(data.id), id(data.criterionId), id(data.taskId), actor);
      case "schedule.create": return engine.scheduleCreate({ spec: data.spec, approve: data.approve === true }, actor);
      case "schedule.approve": return engine.scheduleApprove(id(data.id), actor, { expectVersion: version(data.version), ttlMs: typeof data.ttlMs === "number" ? data.ttlMs : undefined });
      case "schedule.update": return engine.scheduleUpdate(id(data.id), data.spec, actor, { expectVersion: version(data.version), approve: data.approve === true });
      case "schedule.run_now": return engine.scheduleRunNow(id(data.id), actor);
      case "schedule.pause": case "schedule.resume": case "schedule.cancel": return engine.scheduleControl(id(data.id), action.slice(9) as "pause" | "resume" | "cancel", actor);
      case "monitor.create": return engine.monitorCreate({ spec: data.spec }, actor);
      case "monitor.approve": return engine.monitorApprove(id(data.id), actor, { expectVersion: version(data.version), ttlMs: typeof data.ttlMs === "number" ? data.ttlMs : undefined });
      case "monitor.pause": case "monitor.resume": case "monitor.disable": return engine.monitorControl(id(data.id), action.slice(8) as "pause" | "resume" | "disable", actor);
      default: throw new CommandRefusedError("Unknown proactive action.");
    }
  } catch (error) {
    if (error instanceof CommandRefusedError) throw error;
    // Validation, conflicts and authority refusals executed nothing: refusals, not Host failures.
    throw new CommandRefusedError(error instanceof Error ? error.message.slice(0, 600) : "The Host refused this change.");
  } finally { engine.wake(); }
}
