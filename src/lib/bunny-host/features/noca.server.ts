import { join } from "node:path";
import { CodedRefusal, NOCA_DEVICE_LABEL, nocaForDevice, WorkstationRequiredError } from "../device-authority.server.ts";
import { createLocalNocaControllers } from "../noca/controllers.server.ts";
import { NocaStaleStateError } from "../noca/observations.server.ts";
import { NocaError, NocaRuntime } from "../noca/runtime.server.ts";
import type { NocaProfile } from "../noca/types.ts";
import type { Commands, Host } from "./host.server.ts";

/** NOCA: control of an app, one approved call at a time. */
export function nocaFeature(host: Host) {
  // NVIDIA-Labs NOCA (Open Computer Agent): observation-bound, exact-call approval, evidence-gated runtime.
  const noca = new NocaRuntime({
    onTokens: (read, written) => host.tokenUse.add("task", read, written),
    stateFile: join(host.dataDirectory, "noca.json"),
    controllers: createLocalNocaControllers({ skyDriveRoot: host.skyDrive.root }),
    resolveProject: (projectId) => {
      if (!projectId) return null;
      const found = host.db.projects().find((p) => p.id === projectId || p.name === projectId);
      return found ? { id: found.id, name: found.name, path: found.path } : null;
    },
    onUpdate: (type, detail) => {
      host.manager.emit(host.db.event(type, null, detail));
    },
  });
  const runNoca = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof NocaStaleStateError) throw new CodedRefusal(err.code, err.message, err.status);
      if (err instanceof NocaError) throw new CodedRefusal(err.code, err.message, err.status);
      throw err;
    }
  };

  const commands: Commands = {
    "noca.list": (call) => {
      call.extra = { data: { noca: call.local ? noca.snapshot() : nocaForDevice(noca.snapshot()) } };
    },
    "noca.get": (call) => {
      const run = noca.get(String(call.data.id ?? ""));
      if (!run) throw new CodedRefusal("NOT_FOUND", "NOCA run not found.", 404);
      // A device gets the row it already knows, not the plan, the steps or the evidence.
      call.extra = { data: { run: call.local ? run : nocaForDevice(noca.snapshot()).runs.find((row) => row.id === run.id) ?? { id: run.id, goal: NOCA_DEVICE_LABEL, status: run.status } } };
    },
    "noca.observe": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("NOCA observation requires the workstation.");
      const rawProfile = typeof call.data.profile === "string" ? call.data.profile : "terminal_use";
      const profile: NocaProfile =
        rawProfile === "computer_use" || rawProfile === "browser_use" ? rawProfile : "terminal_use";
      const observation = await runNoca(() =>
        noca.observe(profile, {
          projectId: typeof call.data.projectId === "string" ? call.data.projectId : null,
          url: typeof call.data.url === "string" ? call.data.url : undefined,
        }),
      );
      call.extra = { data: { observation } };
    },
    "noca.plan": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("NOCA planning requires the workstation.");
      const goal = typeof call.data.goal === "string" ? call.data.goal.trim().slice(0, 2000) : "";
      if (!goal) throw new CodedRefusal("INVALID_INPUT", "Enter a goal to plan a NOCA run.", 400);
      const profiles = Array.isArray(call.data.profiles)
        ? call.data.profiles.filter(
            (p): p is NocaProfile =>
              p === "computer_use" || p === "browser_use" || p === "terminal_use",
          )
        : undefined;
      const requirements = Array.isArray(call.data.requirements)
        ? call.data.requirements
            .filter((r): r is string => typeof r === "string")
            .map((r) => r.trim().slice(0, 300))
            .filter(Boolean)
            .slice(0, 8)
        : undefined;
      const run = await runNoca(() =>
        noca.plan({
          goal,
          profiles,
          projectId: typeof call.data.projectId === "string" && call.data.projectId ? call.data.projectId : null,
          requirements,
          actor: call.actor,
          model: typeof call.data.model === "string" ? call.data.model : null,
        }),
      );
      call.extra = { data: { run, noca: noca.snapshot() } };
    },
    "noca.step": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("NOCA execution requires the workstation.");
      const run = await runNoca(() => noca.step(String(call.data.id ?? "")));
      call.extra = { data: { run, noca: noca.snapshot() } };
    },
    "noca.approve": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("NOCA exact-call approval requires the workstation.");
      const callDigest = typeof call.data.callDigest === "string" ? call.data.callDigest.trim() : "";
      if (!/^[a-f0-9]{64}$/i.test(callDigest)) {
        throw new CodedRefusal("APPROVAL_MISMATCH", "Approval callDigest must be a valid 64-character SHA-256 hex digest.", 409);
      }
      const run = await runNoca(() =>
        noca.approve({
          runId: String(call.data.id ?? call.data.runId ?? ""),
          callId: String(call.data.callId ?? ""),
          callDigest: callDigest.toLowerCase(),
          actor: call.actor,
        }),
      );
      call.extra = { data: { run, noca: noca.snapshot() } };
    },
    "noca.deny": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("NOCA denial requires the workstation.");
      const run = await runNoca(() =>
        noca.deny({
          runId: String(call.data.id ?? call.data.runId ?? ""),
          callId: String(call.data.callId ?? ""),
          reason: typeof call.data.reason === "string" ? call.data.reason : undefined,
        }),
      );
      call.extra = { data: { run, noca: noca.snapshot() } };
    },
    "noca.reconcile": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("NOCA reconciliation requires the workstation.");
      const run = await runNoca(() => noca.reconcile(String(call.data.id ?? "")));
      call.extra = { data: { run, noca: noca.snapshot() } };
    },
    "noca.assess": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("NOCA evidence assessment requires the workstation.");
      const run = await runNoca(() => noca.assess(String(call.data.id ?? "")));
      call.extra = { data: { run, noca: noca.snapshot() } };
    },
    "noca.stop": async (call) => {
      const reason = typeof call.data.reason === "string" && call.data.reason.trim() ? call.data.reason.trim().slice(0, 120) : "Stopped by operator.";
      const run = await runNoca(() => noca.stop(String(call.data.id ?? ""), reason));
      const shown = call.local ? noca.snapshot() : nocaForDevice(noca.snapshot());
      call.extra = { data: { run: call.local ? run : shown.runs.find((row) => row.id === run.id) ?? { id: run.id, goal: NOCA_DEVICE_LABEL, status: run.status }, noca: shown } };
    },
  };
  return { noca, commands };
}
