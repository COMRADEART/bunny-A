import { join } from "node:path";
import { CodedRefusal } from "../device-authority.server.ts";
import { tryPage } from "../page-check.server.ts";
import { attackPages, proveAttack } from "../security-probe.server.ts";
import { SecurityRoundEngine } from "../security-round.server.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** Security rounds over a project. */
export function securityFeature(host: Host) {
  // Three attackers and a defender on a copy of one of the owner's own projects. It takes a project and nothing else.
  const securityRounds = new SecurityRoundEngine({
    runs: host.runs,
    stateFile: join(host.dataDirectory, "security-rounds.json"),
    folder: join(host.dataDirectory, "security"),
    project: (id) => { const project = host.projects.registry.forExecution(id); return { name: project.name, path: project.path }; },
    chat: host.localChat("security"), contextTokens: host.goalWindow, turn: host.turn, tryPage, attackPages, proveAttack, keepAwake: host.keepAwake,
    pickModel: (role, avoid) => host.modelLab.best(role, avoid),
    unload: host.unloadModel,
    onUpdate: (type, detail) => host.manager.emit(host.db.event(type, null, detail)),
  });
  const runSecurity = <T>(fn: () => T): T => {
    try { return fn(); } catch (error) { throw new CodedRefusal("SECURITY_ROUND_REFUSED", error instanceof Error ? error.message : String(error), 409); }
  };

  const commands: Commands = {
    "securityround.projects": (call) => {
      call.extra = { data: { projects: host.projects.registry.list({ filter: "active", limit: 100 }).projects.map((project) => ({ id: project.id, name: project.name, path: project.path })) } };
    },
    "securityround.start": async (call) => {
      const id = typeof call.data.projectId === "string" ? call.data.projectId.slice(0, 200) : "";
      runSecurity(() => host.projects.registry.forExecution(id)); // before anything else has to make room for it
      await host.modelLab.stop();
      runSecurity(() => securityRounds.start(id));
      call.extra = { data: { run: securityRounds.snapshot().runs[0] } };
    },
    ...same(["securityround.stop", "securityround.resume", "securityround.keep"], async (call) => {
      const id = String(call.data.id ?? "");
      runSecurity(() => securityRounds.get(id));
      if (call.action === "securityround.stop") await securityRounds.stop(id);
      else if (call.action === "securityround.keep") runSecurity(() => securityRounds.keep(id));
      else { await host.modelLab.stop(); runSecurity(() => securityRounds.resume(id)); }
      call.extra = { data: { run: securityRounds.snapshot().runs.find((run) => run.id === id) ?? null } };
    }),
    "securityround.report": (call) => {
      call.extra = { data: runSecurity(() => securityRounds.report(String(call.data.id ?? ""))) };
    },
    "securityround.apply": (call) => {
      call.extra = { data: runSecurity(() => securityRounds.apply(String(call.data.id ?? ""), call.data.leaveOut === true)) };
    },
    "securityround.undo": (call) => {
      call.extra = { data: runSecurity(() => securityRounds.undo(String(call.data.id ?? ""))) };
    },
  };
  return { securityRounds, commands };
}
