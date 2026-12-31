import type { OrchTask, Project } from "../../orch/types.ts";
import { APPROVAL_ON_HOST, deviceMayLaunch, OPERATION_ID, WorkstationRequiredError } from "../device-authority.server.ts";
import { CommandRefusedError } from "../failure.server.ts";
import { provider, record, text, validateSubmit } from "../http-io.server.ts";
import { stopTaskCommand } from "../task-stop.server.ts";
import { verifyTask } from "../verification.server.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** Single tasks: submit, approve, stop, follow, check. */
export function tasksFeature(host: Host) {

  const commands: Commands = {
    "submit": async (call) => {
      const submitted = validateSubmit(call.data);
      // A paired device queues chat for review; folders and verification checks are workstation settings.
      if (call.device && (submitted.verify || submitted.constraints.workingDirectory))
        throw new WorkstationRequiredError("Task folders and verification checks are set on the workstation (Windows Host).");
      // M-A-3 T13.1: optional, owner-enabled hosted advice. Null (the common case) leaves routing unchanged;
      // the Host fetches it itself, so no client field can supply or shape it. A paired device never spends the
      // owner's hosted allowance or sends its text to TypeSafe. A dropped connection cancels the wait.
      let decisionAssistance = null;
      if (call.local) {
        const dropped = new AbortController();
        const onClose = () => { if (!call.res.writableEnded) dropped.abort(); };
        call.res.once("close", onClose);
        try { decisionAssistance = await host.manager.assistDecision(submitted, dropped.signal); }
        finally { call.res.off("close", onClose); }
      }
      // The owner must see, at approval time, that a phone queued this and not they themselves.
      if (call.local && call.data.withoutMemory !== true) await host.sharedMemory.prepare(submitted.prompt);
      call.task = host.manager.submit({ ...submitted, decisionAssistance, ...(call.device ? { submittedBy: { deviceId: call.device.id, name: call.device.name } } : call.data.withoutMemory === true ? {} : { memory: true }) });
    },
    "approve": (call) => {
      const id = text(call.data.id, 200);
      if (call.device) {
        // M-A-3 T9 (DEV-01): a direct task runs an unscoped provider session; a paired device may only
        // launch local tool-free inference. Mission work is answered through its exact Mission request.
        let pending: OrchTask;
        try {
          pending = host.db.get(id);
        } catch {
          throw new CommandRefusedError("Unknown task.");
        }
        if (pending.mission)
          throw new WorkstationRequiredError("Mission work is approved through its Mission request.");
        // Owner decision of 2026-12-29: nobody approves what they cannot read, and a device reads its own requests only.
        if (pending.submittedBy?.deviceId !== call.device.id)
          throw new WorkstationRequiredError(`${APPROVAL_ON_HOST} This request was not made on this device.`);
        if (!deviceMayLaunch(pending, host.manager.live().find((provider) => provider.id === pending.provider)?.remoteModels))
          throw new WorkstationRequiredError(
            `${APPROVAL_ON_HOST} This route can use workspace tools or a hosted model on the workstation.`,
          );
      }
      call.task = host.manager.approve(id, call.actor);
    },
    "operation.status": (call) => {
      const id = text(call.data.operationId, 64);
      if (!OPERATION_ID.test(id)) throw new CommandRefusedError("Invalid operation id.");
      const found = host.ledger.get(call.actor, id);
      call.extra = {
        data: found
          ? { operationId: id, state: found.state, action: found.action, at: found.at, code: found.code ?? null, error: found.error ?? null, taskId: found.taskId ?? null, epoch: host.hostIdentity.epoch }
          : { operationId: id, state: "unknown", epoch: host.hostIdentity.epoch },
      };
    },
    "stop": async (call) => {
      call.task = await stopTaskCommand(call.data, text, host.manager);
    },
    "retarget": (call) => {
      call.task = host.missions.retargetTask(
        text(call.data.id, 200),
        provider(call.data.provider),
        call.data.modelOverride == null ? null : text(call.data.modelOverride, 200),
      );
    },
    "session.get": (call) => {
      call.session = host.manager.getSession(text(call.data.id, 200));
    },
    ...same(["input", "session.input"], async (call) => {
      await host.manager.sendInput(text(call.data.id, 200), text(call.data.input, 100000));
    }),
    "terminal": (call) => {
      host.manager.terminal(text(call.data.id, 200));
    },
    "task.feedback": (call) => {
      if (call.data.value !== "positive" && call.data.value !== "negative")
        throw new Error("Feedback must be positive or negative.");
      call.task = host.manager.feedback(text(call.data.id, 200), call.data.value);
    },
    "task.reconcile": (call) => {
      // M-A-3 T13.3 N-C: only the owner at the workstation decides what happens after an uncertain outcome.
      if (!call.local) throw new WorkstationRequiredError("An uncertain outcome is reconciled on the workstation (Windows Host).");
      const reconciled = host.manager.reconcile(text(call.data.id, 200), call.data.resolution, call.actor);
      call.task = reconciled.task;
      call.extra = { data: { task: reconciled.task, retry: reconciled.retry } };
    },
    "verification.record": async (call) => {
      if (!call.local) throw new Error("Independent verification requires workstation access.");
      const original = host.db.get(text(call.data.id, 200));
      const verification = await verifyTask(original, text(call.data.kind, 100));
      call.task = host.manager.update(
        original,
        { verification },
        "verification.completed",
        verification.detail,
      );
      host.db.outcome(call.task);
      host.manager.learn();
    },
    "legacy.import": (call) => {
      if (!call.local) throw new Error("Legacy import requires workstation access.");
      if (
        !Array.isArray(call.data.tasks) ||
        !Array.isArray(call.data.projects) ||
        call.data.tasks.length > 100 ||
        call.data.projects.length > 100
      )
        throw new Error("Invalid migration.");
      for (const value of call.data.tasks) {
        const t = record(value);
        text(t.id, 200);
        text(t.prompt);
        provider(t.provider);
        record(t.decision);
        if (!Array.isArray(t.logs) || !Number.isFinite(t.createdAt))
          throw new Error("Invalid legacy task.");
      }
      for (const value of call.data.projects) {
        const p = record(value);
        text(p.id, 200);
        text(p.path, 2000);
        text(p.name, 100);
      }
      host.manager.importLegacy(call.data.tasks as OrchTask[], call.data.projects as Project[]);
    },
    ...same(["resume", "pause"], () => {
      throw new Error(
        "Pause and resume are not supported: the current provider sessions expose no reliable pause or resume mechanism.",
      );
    }),
  };
  return { commands };
}
