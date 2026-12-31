import { agentCommand } from "../agent-runtime.server.ts";
import { CHARACTER_STYLE_LABEL, resolvedStyle } from "../character-style.ts";
import { WorkstationRequiredError } from "../device-authority.server.ts";
import { CommandRefusedError } from "../failure.server.ts";
import { refused } from "../http-io.server.ts";
import { type LotusMemory, type LotusScope, render } from "../lotus.ts";
import { PersonalAgentContextStore } from "../personal-agent-context.server.ts";
import { answerFromOwnFacts, cleanTurn, parseIdentity, parseSlot, personalAgentName, validateProfile } from "../personal-agent-context.ts";
import { isUserFacingAgent, type SlotId } from "../personal-agents.ts";
import { type AgentWorker, WORKER_LIMITS } from "../workers.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** The four Personal Agents: their conversation, their work and what they know of it. */
export function personalAgentsFeature(host: Host) {
  // M-A-3 T13.3: Personal Agent ownership, profiles and conversations. Context only; it owns no execution.
  const personalContext = new PersonalAgentContextStore(host.db);
  /** One Personal Agent's owned Agents and their Missions, read from canonical state. Never another slot's. */
  const ownFacts = (slot: SlotId) => {
    const config = host.manager.personalAgents.slots.find((row) => row.slot === slot)!;
    const ids = personalContext.owned(slot);
    const owned = ids.length ? host.agents.snapshot(ids.slice(0, 100)).agents : [];
    const ownMissions = owned.flatMap((agent) => {
      if (!agent.missionId) return [];
      try {
        return [host.missions.view(host.missions.mission(agent.missionId))];
      } catch {
        return [];
      }
    });
    return { name: personalAgentName(config.weapon, config.displayName), owned, missions: ownMissions };
  };
  // T13.3 F12/N3/N4: an Agent's open workers follow its owner (closed workers keep their history), within the cap.
  const movingWorkers = (agentId: string, slot: SlotId) =>
    host.workerStore.open().filter((worker) => worker.slot !== slot && host.agents.coordinatorFor(worker.parentMissionId)?.id === agentId);
  /** Refuses, before anything changes, a set of ownership moves that would raise any slot above its open-worker cap. */
  const workerRoom = (moves: readonly { agentId: string; slot: SlotId }[]) => {
    const open = host.workerStore.open();
    const target = new Map(moves.map((move) => [move.agentId, move.slot]));
    const slotAfter = (worker: AgentWorker) => target.get(host.agents.coordinatorFor(worker.parentMissionId)?.id ?? "") ?? worker.slot;
    for (const slot of new Set(moves.map((move) => move.slot))) {
      const after = open.filter((worker) => slotAfter(worker) === slot).length;
      if (after > WORKER_LIMITS.openPerSlot && after > open.filter((worker) => worker.slot === slot).length)
        throw new CommandRefusedError(`Personal Agent ${slot} would have ${after} open workers (limit ${WORKER_LIMITS.openPerSlot}). Nothing was changed; let some finish or cancel them first.`);
    }
  };
  const recordOwner = (agentId: string, slot: SlotId, actor: string) => {
    const previous = personalContext.assign(agentId, slot, actor, Date.now());
    for (const worker of movingWorkers(agentId, slot)) host.workerStore.save({ ...worker, slot, updatedAt: Date.now() });
    if (previous === slot) return;
    host.manager.emit(host.db.event("personal_agent.owner", null, previous === null ? `Personal Agent ${slot} owns Agent ${agentId}.` : `Agent ${agentId} moved from Personal Agent ${previous} to ${slot} on the workstation.`));
  };
  /** Verified Mission facts and user decisions, read in place as inner-petal sources. They are never copied into Lotus. */
  const missionFacts = (slot: SlotId, list: readonly { id: string; projectId: string | null }[]): LotusMemory[] =>
    list.flatMap((mission) =>
      host.missions.memory
        .entries(mission.id, { verified: true })
        .filter((entry) => entry.kind === "verified_fact" || entry.kind === "user_decision")
        .slice(-20)
        .map((entry) => ({
          id: `mission-memory:${entry.id}`,
          scope: (mission.projectId ? `project:${mission.projectId}` : `agent:${slot}`) as LotusScope,
          layer: "inner" as const,
          key: entry.key,
          value: entry.value,
          trust: entry.kind === "user_decision" ? ("user" as const) : ("host" as const),
          provenance: `host:mission:${mission.id}`,
          sources: [],
          revision: 1,
          createdAt: entry.createdAt,
          updatedAt: entry.createdAt,
        })),
    );
  /** Projects in which a Personal Agent owns a Mission: the only shared boundaries it may read. */
  const ownProjects = (slot: SlotId) => [...new Set(ownFacts(slot).missions.flatMap((mission) => (mission.projectId ? [mission.projectId] : [])))];
  /** A new piece of work for one Personal Agent. Its character shows it, unless what it shows now is not finished yet. */
  const giveWork = async (slot: SlotId, work: Record<string, unknown>, actor: string) => {
    const before = new Set(host.agents.snapshot().agents.map((agent) => agent.id));
    // agent.create admits synchronously inside agentCommand; diffing before the await leaves no gap for another create.
    const admitted = agentCommand(host.agents, "agent.create", work, actor);
    const now = host.agents.snapshot().agents, created = now.find((agent) => !before.has(agent.id) && isUserFacingAgent(agent));
    const result = await admitted;
    if (!created) throw new Error("The Agent was admitted but could not be identified for ownership.");
    recordOwner(created.id, slot, actor);
    const config = host.manager.personalAgents, shown = now.find((agent) => agent.id === config.slots.find((row) => row.slot === slot)?.agentId);
    if (!shown || ["COMPLETED", "FAILED", "STOPPED"].includes(shown.state))
      host.manager.configurePersonalAgents(
        config.slots.map((row) => (row.slot === slot ? { ...row, agentId: created.id, active: true } : row)),
        config.revision,
        new Set(now.filter(isUserFacingAgent).map((agent) => agent.id)),
      );
    return { result, created };
  };

  const commands: Commands = {
    "personal_agents.configure": (call) => {
      // M-A-3 T13: presentation only. Devices are refused by default-deny; this guard keeps it workstation-only.
      if (!call.local) throw new WorkstationRequiredError("Personal Agent slots can only be set on the workstation (Windows Host).");
      // Refusals (validation, stale revision) arrive as CommandRefusedError from the manager; a write fault is not refused.
      const boundBefore = new Map(host.manager.personalAgents.slots.map((row) => [row.slot, row.agentId]));
      if (Array.isArray(call.data.slots))
        workerRoom((call.data.slots as { slot?: unknown; agentId?: unknown }[]).flatMap((row) =>
          typeof row?.agentId === "string" && row.agentId !== boundBefore.get(row.slot as SlotId) ? [{ agentId: row.agentId, slot: row.slot as SlotId }] : []));
      const configured = host.manager.configurePersonalAgents(
        call.data.slots,
        call.data.expectRevision,
        new Set(host.agents.snapshot().agents.filter(isUserFacingAgent).map((agent) => agent.id)),
      );
      // M-A-3 T13.3: newly focusing an Agent on the workstation is an explicit transfer to that slot. An unchanged
      // binding is not, so saving other Studio settings never undoes a personal_agent.assign.
      for (const slot of configured.slots) if (slot.agentId && slot.agentId !== boundBefore.get(slot.slot)) recordOwner(slot.agentId, slot.slot, call.actor);
    },
    "personal_agent.delegate": async (call) => {
      // "Bunny, give Gada my website project": the existing agent.create admission, then ownership by the slot.
      if (!call.local) throw new WorkstationRequiredError("Giving work to a Personal Agent requires the workstation (Windows Host).");
      const slot = refused(() => parseSlot(call.data.slot));
      const { slot: _slot, ...createData } = call.data;
      const { result, created } = await giveWork(slot, createData, call.actor);
      call.extra = { ...result, data: { agentId: created.id, slot, missionId: created.missionId } };
    },
    "personal_agent.assign": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Assigning work to a Personal Agent requires the workstation (Windows Host).");
      const slot = refused(() => parseSlot(call.data.slot));
      const agentId = typeof call.data.agentId === "string" ? call.data.agentId.slice(0, 200) : "";
      if (!host.agents.snapshot().agents.some((agent) => agent.id === agentId && isUserFacingAgent(agent)))
        throw new CommandRefusedError("A Personal Agent can only own one of your own Agents.");
      workerRoom([{ agentId, slot }]);
      recordOwner(agentId, slot, call.actor);
      // A slot keeps focus only on an Agent it owns.
      const config = host.manager.personalAgents;
      if (config.slots.some((row) => row.slot !== slot && row.agentId === agentId))
        host.manager.configurePersonalAgents(
          config.slots.map((row) => (row.slot !== slot && row.agentId === agentId ? { ...row, agentId: null } : row)),
          config.revision,
          new Set(host.agents.snapshot().agents.filter(isUserFacingAgent).map((agent) => agent.id)),
        );
    },
    "personal_agent.profile": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Personal Agent profiles can only be edited on the workstation (Windows Host).");
      const slot = refused(() => parseSlot(call.data.slot));
      const previous = personalContext.profile(slot);
      if (call.data.expectRevision !== undefined && call.data.expectRevision !== null && call.data.expectRevision !== previous.revision)
        throw new CommandRefusedError(`This profile changed since it was loaded (current revision ${previous.revision}). Nothing was changed.`);
      const { slot: _slot, expectRevision: _revision, ...edit } = call.data;
      const next = refused(() => validateProfile(slot, edit, Date.now(), previous));
      personalContext.saveProfile(next);
      host.manager.emit(host.db.event("personal_agent.profile_saved", null, `Personal Agent ${slot} profile revision ${next.revision} saved.`));
    },
    "personal_agent.foreground": (call) => {
      // Chooses who answers. It never pauses, stops, transfers or cancels any Agent or Mission.
      if (!call.local) throw new WorkstationRequiredError("The conversation identity is chosen on the workstation (Windows Host).");
      const identity = refused(() => parseIdentity(call.data.identity));
      personalContext.setForeground(identity);
      host.manager.emit(host.db.event("personal_agent.foreground", null, identity === "bunny" ? "Bunny is answering." : `Personal Agent ${identity} is answering.`));
    },
    ...same(["personal_agent.appearance", "personal_agent.appearance_reset"], (call) => {
      // Presentation only: never touches a Mission, an owner, a profile, the configuration revision or who answers.
      if (!call.local) throw new WorkstationRequiredError("Character appearance is changed on the workstation (Windows Host).");
      const slot = refused(() => parseSlot(call.data.slot));
      const next = call.input.action === "personal_agent.appearance_reset"
        ? host.appearanceStore.reset(slot)
        : refused(() => host.appearanceStore.set(slot, call.data.appearance, Date.now()));
      const weapon = host.manager.personalAgents.slots.find((row) => row.slot === slot)?.weapon;
      const shown = weapon ? CHARACTER_STYLE_LABEL[resolvedStyle(weapon, next)] : "signature";
      host.manager.emit(host.db.event("personal_agent.appearance", null, `Personal Agent ${slot} appearance: ${shown}${next.style === null ? " (signature)" : ""}.`));
      call.extra = { data: { slot, appearance: next } };
    }),
    "personal_agent.converse": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Personal Agent conversations stay on the workstation (Windows Host).");
      const slot = refused(() => parseSlot(call.data.slot));
      const question = refused(() => cleanTurn(call.data.text));
      await host.sharedMemory.prepare(question);
      const now = Date.now();
      const facts = ownFacts(slot);
      const asked = personalContext.appendTurn(slot, "user", question, "user", now);
      // Recall is labelled by trust ("you told me", "a model's unverified note", quoted outside text); it never restates as fact what was only inferred.
      const remembered = host.recall(slot, question, 3);
      const answer = answerFromOwnFacts({ ...facts, question });
      const reply = remembered.length ? `${answer}\nFrom memory:\n${remembered.map((memory) => `- ${render(memory)}`).join("\n")}` : answer;
      const answered = personalContext.appendTurn(slot, "agent", reply.slice(0, 4000), "host-facts", now);
      host.compactTurns(slot, [...asked.dropped, ...answered.dropped], facts.name);
      call.extra = { data: { slot, reply: answered.turn } };
    },
  };
  return { ownProjects, ownFacts, missionFacts, personalContext, giveWork, commands };
}
