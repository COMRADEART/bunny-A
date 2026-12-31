import { approvalMode, MISSION_ACTIONS, missionCommand } from "../../bunny-missions/commands.server.ts";
import { AGENT_ACTIONS, AGENT_LIMITS, agentCommand } from "../agent-runtime.server.ts";
import { deviceArtifactRead, hidePaths, longTaskReplyFor, WorkstationRequiredError } from "../device-authority.server.ts";
import { CommandRefusedError } from "../failure.server.ts";
import { PROACTIVE_ACTIONS, proactiveCommand } from "../ma4/proactive-commands.server.ts";
import { PTASK_ACTIONS, ptaskCommand } from "../ma4/task-commands.server.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** Commands of the parts that carry work of their own: Missions, Agents, long tasks, schedules, projects and AI accounts. */
export function workFeature(host: Host) {
  const commands: Commands = {
    ...same(AGENT_ACTIONS, async (call) => {
      if (!call.local && call.action === "agent.create" && call.data.steps !== undefined)
        throw new CommandRefusedError("Remote devices cannot supply executable Agent graphs.");
      if (
        !call.local &&
        Object.keys(call.data).some((k) => !["id", "revision"].includes(k)) &&
        call.action.startsWith("agent.authorization.")
      )
        throw new CommandRefusedError("Remote approval can only answer the exact Host offer.");
      call.extra = await agentCommand(host.agents, call.action, call.data, call.actor);
    }),
    ...same(PTASK_ACTIONS, async (call) => {
      const reply = await ptaskCommand(host.ptasks, call.action, call.data, call.actor, host.connected, host.proactive, host.saveStop(call.actor));
      call.extra = { data: call.device ? longTaskReplyFor(reply, host.manager.snapshot(0).tasks, call.device.id) : reply };
    }),
    ...same(PROACTIVE_ACTIONS, async (call) => {
      call.extra = { data: await proactiveCommand(host.proactive, call.action, call.data, call.actor) };
    }),
    ...same(MISSION_ACTIONS, async (call) => {
      // M-A-3 T13.3: a Personal Agent's worker runs with that Agent's Project memory, so it is released only on the
      // workstation. A device may still read and stop it.
      if (!call.local && ["mission.approve", "mission.start", "mission.respond", "mission.retry"].includes(call.action)) {
        const target = call.action === "mission.respond"
          ? (() => { try { return host.missions.store.request(String(call.data.requestId ?? "")).missionId; } catch { return ""; } })()
          : String(call.data.id ?? "");
        if (target && host.workerStore.isWorkerMission(target)) throw new WorkstationRequiredError("A Personal Agent's worker is approved on the workstation (Windows Host).");
      }
      // The Mission's first step starts inside this command, so its question is read ahead.
      if (call.local && ["mission.approve", "mission.start", "mission.retry"].includes(call.action)) {
        let goal = "";
        try { goal = host.missions.mission(String(call.data.id)).objective; } catch { /* the command itself says what is wrong with the id */ }
        await host.sharedMemory.prepare(goal);
      }
      const category = call.local && call.action === "mission.create" && typeof call.data.categoryId === "string" ? host.categories.find(call.data.categoryId) : null;
      // The category's agent does the work. With every place taken Bunny coordinates it itself, so a category never holds work up.
      if (category?.slot && host.agents.store.countActive() < AGENT_LIMITS.maxActiveAgents) {
        const { approvals: wanted, ...work } = call.data, approvals = approvalMode(wanted);
        const { created } = await host.giveWork(category.slot, work, call.actor);
        call.extra = { mission: approvals ? host.missions.startByMode(created.missionId!, approvals, call.actor) : host.missions.mission(created.missionId!) };
      } else {
        const work = () => missionCommand(host.missions, call.action, call.data, { local: call.local, actor: call.actor });
        call.extra = await (call.action === "mission.stop" ? host.unsaved.track({ kind: "mission.stop", id: String(call.data.id ?? "").slice(0, 200), actor: call.actor }, work) : work());
      }
      if (category) host.categories.setMission((call.extra as { mission: { id: string } }).mission.id, category.id);
    }),
    "connections.*": async (call) => {
      if(call.action==="connections.review_request") {
        host.manager.emit(host.db.event("connections.review_requested",null,"A paired viewer requested an account review on the Windows workstation."));
      } else {
        if(!call.local)throw new WorkstationRequiredError("AI accounts, credentials and provider permissions are managed on the Windows workstation.");
        await host.manager.connections.command(call.action,call.data,call.actor);
        // T13.3 F7: the owner's own pause, resume or disconnect of a route supersedes a harness.disable record of it.
        if(["connections.pause","connections.resume","connections.disconnect"].includes(call.action))host.harnessStore.forgetRoute(String(call.data.id ?? ""));
        if(["connections.check","connections.resume","connections.accept_account"].includes(call.action))await host.manager.discover();
      }
    },
    "project.*": async (call) => {
      try {
        const result = await host.projects.command(call.action, call.data, call.local, call.device?.id);
        call.extra = { data: call.device && call.action === "project.artifact" ? deviceArtifactRead(result, (stepId) => { try { return !!host.missions.store.step(stepId).team; } catch { return false; } }) : result };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Project command refused.";
        // A paired device never receives local folder paths inside refusal text.
        throw new CommandRefusedError(call.device ? hidePaths(message) : message);
      }
    },
  };
  return { commands };
}
