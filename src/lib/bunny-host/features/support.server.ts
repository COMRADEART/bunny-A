import { isTrustedLocalActor } from "../../bunny-missions/authorization.server.ts";
import type { HostSnapshot } from "../contracts.ts";
import { WorkstationRequiredError } from "../device-authority.server.ts";
import { type BetaFeedbackCategory, buildOperationalHealthSummary } from "../ma4/diagnostics-feedback.ts";
import { decideStoredNotification, readOnboarding, saveNotificationPrefs, saveOnboarding } from "../ma4/owner-product.server.ts";
import { type Call, type Commands, type Host, same } from "./host.server.ts";

/** The owner reads and marks these also while the Host is in trouble. */
export const ERROR_ACTIONS = ["errors.list", "errors.fixed", "errors.reopen", "errors.clear_fixed", "errors.report"];

/** Errors, feedback, first steps, notifications and the state of health: what the owner needs when something is wrong. */
export function supportFeature(host: Host) {
  const { betaFeedback } = host;
  const only = (call: Call) => { if (!isTrustedLocalActor(call.actor)) throw new WorkstationRequiredError("Beta feedback, onboarding and diagnostics stay on the Windows workstation."); };
  const written = (call: Call) => ({ now: Date.now(), category: call.data.category as BetaFeedbackCategory, summary: String(call.data.summary ?? ""), details: String(call.data.details ?? "") });

  const commands: Commands = {
    ...same(ERROR_ACTIONS, (call) => {
      if (!isTrustedLocalActor(call.actor)) throw new WorkstationRequiredError("The list of errors stays on the workstation.");
      const id = typeof call.data.id === "string" ? call.data.id.slice(0, 80) : "";
      if (call.action === "errors.list") {
        // Answered on its own: the app takes a failure here for an older Host without this command, and the list is
        // needed most when the rest of the answer cannot be made.
        let view: HostSnapshot | undefined;
        try { view = host.viewFor(call.after, call.principal); } catch { /* the list alone is worth more */ }
        call.answer = { ...(view ? { snapshot: view } : {}), data: host.reports.list() };
        return;
      }
      if (call.action === "errors.fixed") call.extra = { data: { report: host.reports.fixed(id) } };
      else if (call.action === "errors.reopen") call.extra = { data: { report: host.reports.reopen(id) } };
      else if (call.action === "errors.clear_fixed") call.extra = { data: { cleared: host.reports.clearFixed() } };
      else call.extra = { data: { report: host.reports.appCrash(call.data) } };
    }),
    "feedback.opt_in": (call) => {
      only(call);
      betaFeedback.setOptIn(true); call.extra = { data: { optedIn: true } };
    },
    "feedback.opt_out": (call) => {
      only(call);
      betaFeedback.setOptIn(false); call.extra = { data: { optedIn: false } };
    },
    "feedback.status": (call) => {
      only(call);
      call.extra = { data: { optedIn: betaFeedback.isOptedIn(), count: betaFeedback.list().length } };
    },
    "feedback.preview": (call) => {
      only(call);
      call.extra = { data: betaFeedback.previewEntry(written(call)) };
    },
    "feedback.submit": (call) => {
      only(call);
      call.extra = { data: betaFeedback.submit(written(call)) };
    },
    "feedback.list": (call) => {
      only(call);
      call.extra = { data: { entries: betaFeedback.list() } };
    },
    "feedback.export": (call) => {
      only(call);
      call.extra = { data: betaFeedback.exportLocal() };
    },
    "feedback.delete": (call) => {
      only(call);
      call.extra = { data: { deleted: betaFeedback.deleteEntry(String(call.data.id ?? "").slice(0, 80)) } };
    },
    "feedback.clear": (call) => {
      only(call);
      betaFeedback.clearHistory(); call.extra = { data: { cleared: true } };
    },
    "onboarding.get": (call) => {
      only(call);
      call.extra = { data: readOnboarding(host.db.db) };
    },
    "onboarding.save": (call) => {
      only(call);
      const ollama = host.manager.live().find((provider) => provider.id === "ollama");
      call.extra = { data: saveOnboarding(host.db.db, call.data.state ?? call.data, { available: ollama?.availability === "ready" || ollama?.availability === "busy", models: ollama?.models ?? [], remoteModels: ollama?.remoteModels ?? [] }) };
      
    },
    "notification.prefs": (call) => {
      only(call);
      call.extra = { data: saveNotificationPrefs(host.db.db, call.data.prefs ?? call.data) };
    },
    "notification.decide": (call) => {
      const sequence = Number(call.data.sequence);
      const audience = call.local ? "workstation" : `device:${call.device?.id ?? "unknown"}`;
      call.extra = { data: decideStoredNotification(host.db.db, { sequence, audience, localHour: new Date().getHours(), deviceContext: call.local ? undefined : { isPairedDevice: true, revoked: false, connected: true } }) };
      
    },
    "diagnostics.health": (call) => {
      only(call);
      const tasks = host.manager.db.tasks();
      const terminal = new Set(["completed", "failed", "stopped"]);
      const snap = host.proactive.snapshot();
      const ollama = host.manager.live().find((provider) => provider.id === "ollama");
      const deviceRows = host.db.db.prepare("SELECT id, revoked_at AS revokedAt FROM devices").all() as { id: string; revokedAt: number | null }[];
      const activeDevices = deviceRows.filter((item) => item.revokedAt == null);
      const connectedDevices = activeDevices.filter((item) => {
        const seen = host.presence.lastSeen(item.id);
        return seen !== null && Date.now() - seen <= 120_000;
      }).length;
      const mem = process.memoryUsage();
      call.extra = { data: buildOperationalHealthSummary({
        now: Date.now(),
        ollamaReachable: ollama?.availability === "ready" || ollama?.availability === "busy",
        localModels: (ollama?.models ?? []).filter((model) => !(ollama?.remoteModels ?? []).includes(model)),
        activeTaskCount: tasks.filter((task) => !terminal.has(task.state)).length,
        taskFailureCount: tasks.filter((task) => task.state === "failed").length,
        activeSchedules: snap.status.scheduled,
        missedSchedules: 0,
        activeMonitors: snap.status.monitoring,
        unreadableMonitors: snap.corrupt.filter((row) => row.kind === "monitor").length,
        localFoldersCount: host.connected.roots.list().length,
        pairedDevices: activeDevices.length,
        connectedDevices,
        rssMB: mem.rss / 1_000_000,
        heapUsedMB: mem.heapUsed / 1_000_000,
        cpuMedianPct: 0,
        backgroundEnabled: readOnboarding(host.db.db)?.preferences.backgroundExecutionOptIn === true,
        resumeOnStartEnabled: false,
        lastRecoveryAt: null,
        recoveredTasks: 0,
        reconciliationWaiting: tasks.filter((task) => task.reconciliation?.required).length,
        corruptRecordCount: snap.corrupt.length,
      }) };
      
    },
  };
  return { commands };
}
