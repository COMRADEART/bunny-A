import { besideTheCopy, workOnItsWay } from "../../bunny-missions/mission-copy.server.ts";
import { totalmem } from "node:os";
import { isRemoteEnvelope } from "../../bunny-missions/authorization.server.ts";
import type { JsonValue } from "../../bunny-missions/types.ts";
import { CONNECTION_CATALOG } from "../connections.ts";
import { WorkstationRequiredError } from "../device-authority.server.ts";
import { CommandRefusedError } from "../failure.server.ts";
import { admitStep, FAIRNESS_SETTING, type FairnessSettings, readFairness, ROUTING_PRIORITIES, type RoutingPriority, validateFairness } from "../fairness.ts";
import { HarnessStore, probeHarness } from "../harnesses.server.ts";
import { judgeHarness } from "../harnesses.ts";
import { refused } from "../http-io.server.ts";
import { render } from "../lotus.ts";
import { parseSlot } from "../personal-agent-context.ts";
import { clean, type SlotId } from "../personal-agents.ts";
import { availableMemoryBytes } from "../system-memory.server.ts";
import { WorkerStore } from "../workers.server.ts";
import {
  type AgentWorker, BUILTIN_ABILITIES, composeAbility, eligibility, move, OPEN_STATES, verdict, WORKER_LIMITS, type WorkerAbility, workerBudget,
  type WorkerBudget,
} from "../workers.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** Workers of the Personal Agents, the programs they use, and who goes first when the Mac is busy. */
export function workersFeature(host: Host) {
  // M-A-3 T13.3 Gate D: bounded child workers. Each admitted worker is one child Mission; MissionManager plans, asks
  // for approval, runs and verifies it. The ledger only admits, follows and closes.
  const workerStore = new WorkerStore(host.db);
  const harnessStore = new HarnessStore(host.db);
  const skillTools = (skillId: string) => {
    try {
      return host.missions.skills.get(skillId).requirements;
    } catch {
      return null;
    }
  };
  const abilityTools = (ability: WorkerAbility): string[] | null => {
    if (ability.kind === "model") return [];
    const ids = ability.kind === "skill" ? [ability.skillId!] : (ability.components ?? []).map((id) => BUILTIN_ABILITIES.find((item) => item.id === id)?.skillId ?? "");
    const tools = ids.map(skillTools);
    return tools.some((list) => list === null) ? null : [...new Set(tools.flat() as string[])];
  };
  const workerSteps = (ability: WorkerAbility, objective: string, params: Record<string, JsonValue>, budget: WorkerBudget) => {
    const step = { role: "Worker", timeoutMs: budget.timeoutMs, maxRetries: budget.maxRetries };
    if (ability.kind === "model") return [{ ...step, objective, executor: { kind: "model" } }];
    const parts = ability.kind === "skill" ? [ability] : (ability.components ?? []).map((id) => BUILTIN_ABILITIES.find((item) => item.id === id)!);
    return parts.map((part, index) => ({
      ...step,
      objective,
      executor: { kind: "skill", skillId: part.skillId!, params: ability.kind === "skill" ? params : {} },
      dependsOn: index ? [index - 1] : [],
      verification: part.verify ? [{ kind: "command", command: part.verify.command, args: part.verify.args, expectExit: 0 }] : [],
    }));
  };
  /** Follows a worker's child Mission. Only the Host's step verification can make it VERIFIED. */
  const syncWorker = (worker: AgentWorker): AgentWorker => {
    if (!worker.childMissionId || !OPEN_STATES.includes(worker.state)) return worker;
    let view: ReturnType<typeof host.missions.view>;
    try {
      view = host.missions.view(host.missions.mission(worker.childMissionId));
    } catch {
      view = { state: "stopped", steps: [] } as unknown as ReturnType<typeof host.missions.view>;
    }
    const now = Date.now();
    let next = worker;
    if (next.state === "ADMITTED" && ["running", "verifying", "waiting_for_user"].includes(view.state)) next = move(next, "RUNNING", `Child Mission is ${view.state}.`, now);
    if (!["completed", "failed", "stopped"].includes(view.state)) return next === worker ? worker : workerStore.save(next);
    const steps = view.steps.map((step) => ({ state: step.state, verified: step.result?.verified ?? null, summary: step.result?.summary ?? null, failure: step.failure?.category ?? null }));
    const summary = steps.map((step) => step.summary).filter(Boolean).join(" · ").slice(0, 600) || `Child Mission ${view.state}.`;
    const judged = verdict({ state: view.state, steps });
    next = move(next, "RESULT_REPORTED", summary, now);
    next = move(next, judged.state, judged.reason, now);
    next = move(next, "CLOSED", "Worker closed; its Mission keeps the evidence.", now);
    next = {
      ...next,
      providers: [...new Set(view.steps.flatMap((step) => step.attempts.map((attempt) => attempt.provider).filter((id): id is NonNullable<typeof id> => !!id)))],
      result: { summary, verified: judged.state === "VERIFIED" ? true : judged.state === "REJECTED" ? false : null, reason: judged.reason },
    };
    host.manager.emit(host.db.event("worker.closed", null, `Personal Agent ${worker.slot}'s ${worker.abilityName} worker closed as ${judged.state}: ${judged.reason}`));
    const saved = workerStore.save(next);
    // M-A-3 T14: the result reaches the parent's later steps (and its Lotus recall) as a fact; only a Host-verified worker is a
    // verified fact, anything else stays an unverified conclusion. Then the parent may have been waiting for it to complete.
    try {
      // The verified fact carries Host-written text only; the steps' own summaries (model output) stay unverified.
      if (judged.state === "VERIFIED")
        host.missions.memory.record(worker.parentMissionId, "verified_fact", `Worker ${worker.abilityName} verified`, `${judged.reason} (${steps.length} step(s), child Mission ${worker.childMissionId}).`, `bunny:verification:worker:${worker.id}`, true);
      host.missions.memory.record(worker.parentMissionId, "agent_conclusion", `Worker ${worker.abilityName} ${judged.state.toLowerCase()} — reported`, `${judged.reason} ${summary}`.slice(0, 1000), `worker:${worker.id}`, false);
    } catch {
      // A pruned parent keeps no memory.
    }
    try {
      if (host.missions.mission(worker.parentMissionId).state === "running") host.missions.schedule(worker.parentMissionId);
    } catch {
      // A pruned parent has nothing left to complete.
    }
    return saved;
  };
  /**
   * Cancellation propagates down: a parent that ends takes its open workers with it. With `onlyStale`, only workers running
   * on authority derived from an envelope the parent no longer holds (M-A-3 T14: a replanned parent) are stopped.
   */
  const stopWorkersOf = async (parentMissionId: string, reason: string, onlyStale = false) => {
    const current = onlyStale ? host.missions.mission(parentMissionId).authorizationId : null;
    for (const worker of workerStore.forParent(parentMissionId)) {
      if (!worker.childMissionId || !OPEN_STATES.includes(worker.state)) continue;
      if (onlyStale) {
        const childAuth = host.missions.mission(worker.childMissionId).authorizationId;
        const derived = childAuth ? host.missions.store.authorization(childAuth)?.derivedFrom : undefined;
        if (!besideTheCopy(host.missions, parentMissionId, worker.childMissionId) && (!derived || derived.authorizationId === current)) continue;
      }
      try {
        const state = host.missions.mission(worker.childMissionId).state;
        if (!["completed", "failed", "stopped"].includes(state)) await host.missions.stop(worker.childMissionId, reason);
      } catch {
        // A child Mission that cannot be stopped is reconciled from its own state below.
      }
      syncWorker(workerStore.get(worker.id)!);
    }
  };
  host.missions.tasks.bus.on("event", (event: { missionId?: string | null }) => {
    const missionId = event.missionId;
    if (!missionId) return;
    try {
      const worker = workerStore.byChild(missionId);
      if (worker) syncWorker(worker);
      else if (workerStore.forParent(missionId).length) {
        if (["completed", "failed", "stopped"].includes(host.missions.mission(missionId).state)) void stopWorkersOf(missionId, "Its parent Mission ended.").catch(() => undefined);
        else {
          void stopWorkersOf(missionId, "Its parent Mission's authority ended (replanned).", true).catch(() => undefined);
          // A worker held while its parent reconciled moves again once the owner has decided.
          if (!parentReconciling(missionId))
            for (const worker of workerStore.forParent(missionId))
              if (worker.childMissionId && OPEN_STATES.includes(worker.state) && host.missions.mission(worker.childMissionId).state === "running") host.missions.schedule(worker.childMissionId);
        }
      }
    } catch {
      // Worker bookkeeping never interrupts Mission events; the next event or boot reconciles it.
    }
  });
  for (const worker of workerStore.open()) {
    if (!worker.childMissionId) {
      // A proposal interrupted before admission never ran; it closes as refused rather than resuming.
      let next = worker.state === "PROPOSED" ? move(worker, "ELIGIBILITY_CHECK", "Host restarted during admission.", Date.now()) : worker;
      next = move(next, "REJECTED", "Host restarted before admission; nothing ran.", Date.now());
      workerStore.save(move(next, "CLOSED", "Closed at restart.", Date.now()));
    } else syncWorker(worker);
  }
  // T13.3 N1: a worker's child Mission is held while its parent Agent is paused, like the Agent's own Missions.
  // M-A-3 T14: a worker also holds new admissions while its parent waits for the owner to reconcile an uncertain outcome.
  const parentReconciling = (parentMissionId: string) => {
    try {
      return host.missions.store.steps(parentMissionId).some((step) => step.reconciliation?.required);
    } catch {
      return false;
    }
  };
  host.missions.missionPauseGate = (missionId) => {
    const parent = workerStore.byChild(missionId)?.parentMissionId;
    return host.heldMissions.has(missionId) || host.agents.blockedForMission(parent ?? missionId) || (!!parent && parentReconciling(parent));
  };
  /** What a Mission asks the shared memory. Null for a phone's Mission, and for team steps and workers: they have their own fixed input. */
  const missionQuestion = (missionId: string): { text: string; allHere: boolean } | null => {
    const mission = host.missions.mission(missionId);
    const envelope = mission.authorizationId ? host.missions.store.authorization(mission.authorizationId) : null;
    return !envelope || isRemoteEnvelope(envelope) || !["workstation", "voice:workstation", "agent:workstation"].includes(mission.origin) || host.missions.agentic.forMission(missionId) || workerStore.byChild(missionId)
      ? null
      : { text: mission.objective, allHere: envelope.providers.localOnly };
  };
  host.missions.missionParent = (missionId) => workerStore.byChild(missionId)?.parentMissionId ?? null;
  host.missions.missionPromptFacts = (missionId) => workerStore.byChild(missionId)?.context ?? [];
  // M-A-3 T14: a parent completes only once its workers have reported; only Host-verified workers count as verified.
  host.missions.missionDelegated = (missionId) => {
    const ran = workerStore.forParent(missionId).filter((worker) => worker.childMissionId);
    const closed = ran.filter((worker) => worker.state === "CLOSED");
    // What was checked in the owner's folder says nothing about the private copy that a new plan works in.
    const elsewhere = (childId: string) => { try { return besideTheCopy(host.missions, missionId, childId); } catch { return false; } };
    const verified = closed.filter((worker) => worker.result?.verified === true && !elsewhere(worker.childMissionId!)).length;
    const open = ran.filter((worker) => OPEN_STATES.includes(worker.state));
    const awaitingOwner = open.filter((worker) => { try { return host.missions.mission(worker.childMissionId!).state === "waiting_for_approval"; } catch { return false; } }).length;
    return { open: open.length, awaitingOwner, verified, unverified: closed.length - verified };
  };
  // M-A-3 T13.3 Gate F: the Personal Agent that owns a Mission, directly or through one of its workers.
  const slotForMission = (missionId: string | null): SlotId | null => {
    if (!missionId) return null;
    const worker = workerStore.byChild(missionId);
    if (worker) return worker.slot;
    const agent = host.agents.coordinatorFor(missionId);
    return agent ? host.personalContext.ownerOf(agent.id) : null;
  };
  let fairness: FairnessSettings = readFairness((host.db.db.prepare("SELECT value FROM settings WHERE key=?").get(FAIRNESS_SETTING) as { value: string } | undefined)?.value);
  const heldSince = new Map<string, number>();
  const liveBySlot = (): Partial<Record<SlotId, number>> => {
    const live: Partial<Record<SlotId, number>> = {};
    for (const mission of host.missions.store.missionsIn(["running"])) {
      const slot = slotForMission(mission.id);
      if (slot === null) continue;
      const count = host.missions.store.steps(mission.id).filter((step) => step.state === "running" || step.state === "verifying").length;
      if (count) live[slot] = (live[slot] ?? 0) + count;
    }
    return live;
  };
  const memoryUsedPercent = () => (1 - availableMemoryBytes() / totalmem()) * 100;
  host.missions.missionAdmissionGate = (missionId) => {
    const slot = slotForMission(missionId);
    if (slot === null) return null;
    const now = Date.now();
    for (const id of heldSince.keys()) if (id !== missionId && !host.missions.admissionHolds.has(id)) heldSince.delete(id);
    const waiting = [...host.missions.admissionHolds.keys()].flatMap((id) => {
      const other = id === missionId ? null : slotForMission(id);
      return other === null ? [] : [{ slot: other, since: heldSince.get(id) ?? now }];
    });
    const verdict = admitStep({ slot, settings: fairness, live: liveBySlot(), waiting, since: heldSince.get(missionId) ?? now, now, memoryUsedPercent: memoryUsedPercent() });
    if (verdict.admit) { heldSince.delete(missionId); return null; }
    if (!heldSince.has(missionId)) heldSince.set(missionId, now);
    return `${verdict.code}: ${verdict.reason}`;
  };

  const commands: Commands = {
    "worker.propose": (call) => {
      // T13.3 Gate D. Every proposal is recorded; a refused one closes as REJECTED and the reason is returned.
      if (!call.local) throw new WorkstationRequiredError("Workers are created only on the workstation (Windows Host).");
      const slot = refused(() => parseSlot(call.data.slot));
      const parentMissionId = String(call.data.parentMissionId ?? "").slice(0, 100);
      const ability = workerStore.ability(String(call.data.ability ?? "").slice(0, 80));
      const objective = refused(() => clean(call.data.objective, WORKER_LIMITS.objective, "Worker objective"));
      if (!objective) throw new CommandRefusedError("Say what the worker should do.");
      const budget = refused(() => workerBudget({ timeoutMs: call.data.timeoutMs, maxRetries: call.data.maxRetries }));
      const projectId = typeof call.data.projectId === "string" && call.data.projectId ? call.data.projectId.slice(0, 120) : null;
      const requestedTools = Array.isArray(call.data.tools) ? call.data.tools.filter((tool): tool is string => typeof tool === "string").slice(0, 20) : null;
      const params = call.data.params && typeof call.data.params === "object" && !Array.isArray(call.data.params) ? (call.data.params as Record<string, JsonValue>) : {};
      let parentMission: ReturnType<typeof host.missions.mission> | null = null;
      try {
        parentMission = host.missions.mission(parentMissionId);
      } catch {
        parentMission = null;
      }
      const tools = ability ? abilityTools(ability) : [];
      const now = Date.now();
      let worker: AgentWorker = {
        id: crypto.randomUUID(),
        slot,
        parentMissionId,
        projectId,
        abilityId: ability?.id ?? String(call.data.ability ?? "").slice(0, 80),
        abilityName: ability?.name ?? "Unknown ability",
        objective,
        tools: tools ?? [],
        budget,
        context: [],
        harness: [],
        providers: [],
        childMissionId: null,
        state: "PROPOSED",
        problems: [],
        result: null,
        history: [{ state: "PROPOSED", at: now, note: `Proposed by Personal Agent ${slot} on the workstation.` }],
        provenance: `agent:${slot}`,
        createdAt: now,
        updatedAt: now,
      };
      worker = move(worker, "ELIGIBILITY_CHECK", "Checking ownership, scope, tools and limits.", now);
      const problems = eligibility({
        slot,
        ability,
        abilityTools: tools ?? [],
        requestedTools,
        parent: parentMission
          ? { missionId: parentMission.id, state: parentMission.state, projectId: parentMission.projectId, ownedBySlot: host.ownFacts(slot).missions.some((mission) => mission.id === parentMission!.id), isWorkerMission: workerStore.isWorkerMission(parentMission.id), workOnItsWay: workOnItsWay(host.missions, parentMission) }
          : null,
        projectId,
        ...workerStore.counts(slot, parentMissionId),
      });
      if (tools === null) problems.push("A skill this ability needs is not installed on this Host.");
      let child: ReturnType<typeof host.missions.create> | null = null;
      if (!problems.length) {
        const context = projectId ? host.recall(slot, objective, WORKER_LIMITS.contextLines, projectId).map(render) : [];
        worker = { ...worker, context, harness: ability!.kind === "model" ? ["model:routed"] : workerSteps(ability!, objective, params, budget).map((step) => `skill:${(step.executor as { skillId: string }).skillId}`) };
        try {
          // The Mission carries the objective only; the Project memory stays on the worker record and reaches the
          // model prompt through missionPromptFacts, never a Mission field a device projection could carry.
          child = host.missions.create({
            objective,
            title: `${host.ownFacts(slot).name} worker: ${ability!.name}`.slice(0, 80),
            mode: "fast",
            projectId,
            origin: `personal-agent:${slot}:worker`,
            steps: workerSteps(ability!, objective, params, budget),
          });
        } catch (error) {
          problems.push(error instanceof Error ? error.message : "The Host could not plan this worker.");
        }
      }
      if (problems.length || !child) {
        worker = move({ ...worker, problems }, "REJECTED", problems.join(" "), Date.now());
        workerStore.save(move(worker, "CLOSED", "Refused before anything ran.", Date.now()));
        host.manager.emit(host.db.event("worker.refused", null, `Personal Agent ${slot}'s worker was refused: ${problems.join(" ")}`));
        throw new CommandRefusedError(problems.join(" "));
      }
      // M-A-3 T14: a worker whose needs are a strict subset of its parent's live authority runs on it at once; otherwise it
      // waits for the owner's approval exactly as before.
      // The worker record exists before any grant, so a child can never run unlinked to its worker.
      worker = workerStore.save(move({ ...worker, childMissionId: child.id }, "ADMITTED", "Child Mission created; checking whether its parent's approval covers it.", Date.now()));
      let derived: { view: ReturnType<typeof host.missions.view> | null; reasons: string[] } = { view: null, reasons: ["the child Mission was not planned for approval"] };
      if (child.state === "waiting_for_approval")
        try {
          derived = host.missions.deriveWorkerAuthorization(child.id, parentMissionId);
        } catch (error) {
          derived = { view: null, reasons: [error instanceof Error ? error.message : "the Host is not accepting work"] };
        }
      // The record may already have moved on (a child that ended at once); only the ADMITTED note is completed here.
      const note = derived.view
        ? "Child Mission created and authorized from its parent's approval (a strict subset of it)."
        : `Child Mission created; it waits for your approval: ${derived.reasons.join("; ")}.`;
      const latest = workerStore.get(worker.id) ?? worker;
      worker = workerStore.save({ ...latest, history: latest.history.map((row) => (row.state === "ADMITTED" ? { ...row, note: note.slice(0, 300) } : row)) });
      host.manager.emit(host.db.event("worker.admitted", null, `Personal Agent ${slot} added a ${worker.abilityName} worker to Mission ${parentMissionId}${derived.view ? " under its parent's authority" : ""}.`));
      call.extra = { data: { worker: syncWorker(worker) }, mission: derived.view ?? child };
    },
    "worker.cancel": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Workers are stopped only on the workstation (Windows Host).");
      const worker = workerStore.get(String(call.data.id ?? "").slice(0, 100));
      if (!worker) throw new CommandRefusedError("That worker does not exist.");
      if (!OPEN_STATES.includes(worker.state) || !worker.childMissionId) throw new CommandRefusedError("That worker has already closed.");
      let state: string | null = null;
      try {
        state = host.missions.mission(worker.childMissionId).state;
      } catch {
        // A pruned child Mission: syncWorker settles the worker as stopped.
      }
      if (state && !["completed", "failed", "stopped"].includes(state)) await host.missions.stop(worker.childMissionId, "workstation");
      call.extra = { data: { worker: syncWorker(workerStore.get(worker.id)!) } };
    },
    "worker.ability.compose": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Abilities are described only on the workstation (Windows Host).");
      const ability = workerStore.saveAbility(refused(() => composeAbility({ name: call.data.name, description: call.data.description, components: call.data.components }, workerStore.abilities(), Date.now())));
      host.manager.emit(host.db.event("worker.ability_proposed", null, `Ability "${ability.name}" was described from ${ability.components!.join(", ")}; it waits for your review.`));
      call.extra = { data: { ability } };
    },
    "worker.ability.approve": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Abilities are approved only on the workstation (Windows Host).");
      const ability = workerStore.ability(String(call.data.id ?? "").slice(0, 80));
      if (!ability || ability.source !== "user") throw new CommandRefusedError("Only an ability you described can be approved.");
      if (ability.status === "active") throw new CommandRefusedError("That ability is already approved.");
      workerStore.saveAbility({ ...ability, status: "active" });
      host.manager.emit(host.db.event("worker.ability_approved", null, `Ability "${ability.name}" approved on the workstation.`));
    },
    "worker.ability.remove": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Abilities are removed only on the workstation (Windows Host).");
      const id = String(call.data.id ?? "").slice(0, 80);
      if (!workerStore.ability(id) || workerStore.ability(id)!.source !== "user") throw new CommandRefusedError("Only an ability you described can be removed.");
      workerStore.removeAbility(id);
      host.manager.emit(host.db.event("worker.ability_removed", null, `Ability ${id} removed on the workstation.`));
    },
    ...same(["harness.test", "harness.disable", "harness.enable", "harness.remove"], async (call) => {
      // T13.3 Gate E. A harness test runs only the harness's own --version; disable/remove reuse the T13.2
      // account lifecycle, so the dispatch gate refuses the harness. Bunny never runs an installer or uninstaller.
      if (!call.local) throw new WorkstationRequiredError("Harnesses are managed only on the workstation (Windows Host).");
      const entry = CONNECTION_CATALOG.find((row) => row.id === call.data.id && row.executables.length);
      if (!entry) throw new CommandRefusedError("That harness is not in the catalogue.");
      const routes = host.manager.connections.views().filter((row) => row.catalog === entry.id && row.support !== "unsupported");
      if (call.action === "harness.test") {
        const result = await (host.options.harnessProbe ?? probeHarness)(entry, host.manager.providerPaths());
        const sessions = routes.filter((row) => row.dispatch).map((row) => row.session);
        const signedIn = sessions.some((session) => session === "signed_in" || session === "not_required") ? true : sessions.includes("signed_out") ? false : null;
        const completed = harnessStore.completed();
        const completedTasks = routes.reduce((sum, row) => sum + (completed[row.id] ?? 0), 0);
        const judged = judgeHarness(result, signedIn, completedTasks);
        const test = harnessStore.save({ harness: entry.id, at: Date.now(), path: result.path, version: result.version, runs: result.runs, signedIn, completedTasks, ...judged });
        host.manager.emit(host.db.event("harness.tested", null, `${entry.name}: ${judged.detail}`));
        call.extra = { data: { test } };
      } else {
        if (call.action === "harness.disable") {
          for (const row of routes)
            if (row.lifecycle !== "disconnected" && row.lifecycle !== "paused") {
              await host.manager.connections.command("connections.pause", { id: row.id }, call.actor);
              harnessStore.markPaused(entry.id, row.id);
            }
        } else if (call.action === "harness.enable") {
          const paused = new Set(harnessStore.pausedRoutes(entry.id));
          for (const row of routes) if (paused.has(row.id) && row.lifecycle === "paused") await host.manager.connections.command("connections.resume", { id: row.id }, call.actor);
          harnessStore.clearPaused(entry.id);
        } else {
          for (const row of routes) if (row.lifecycle !== "disconnected") await host.manager.connections.command("connections.disconnect", { id: row.id }, call.actor);
          harnessStore.remove(entry.id);
          harnessStore.clearPaused(entry.id);
        }
        host.manager.emit(host.db.event(`harness.${call.action.slice(8)}d`, null, `${entry.name} ${call.action === "harness.remove" ? "removed from routing; uninstall it yourself if you no longer want it" : `${call.action.slice(8)}d`} on the workstation.`));
      }
    }),
    "scheduler.priority": (call) => {
      // T13.3 Gate F. Reorders eligible routes only; consent, budgets and privacy still gate every dispatch.
      if (!call.local) throw new WorkstationRequiredError("Routing priority is set only on the workstation (Windows Host).");
      if (!ROUTING_PRIORITIES.includes(call.data.priority as RoutingPriority)) throw new CommandRefusedError(`Priority must be one of ${ROUTING_PRIORITIES.join(", ")}.`);
      host.manager.setRoutingPriority(call.data.priority as RoutingPriority);
      host.manager.emit(host.db.event("scheduler.priority", null, `Routing priority set to ${call.data.priority}.`));
    },
    "scheduler.fairness": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Agent fairness is set only on the workstation (Windows Host).");
      try { fairness = validateFairness(call.data.fairness, fairness); }
      catch (error) { throw new CommandRefusedError(error instanceof Error ? error.message : String(error)); }
      host.db.db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(FAIRNESS_SETTING, JSON.stringify(fairness));
      host.manager.emit(host.db.event("scheduler.fairness", null, `Agent fairness updated: shared ceiling ${fairness.sharedCeiling}.`));
      for (const id of host.missions.admissionHolds.keys()) host.missions.schedule(id);
    },
  };
  return { workerStore, missionQuestion, slotForMission, harnessStore, fairness: () => fairness, liveBySlot, heldSince, memoryUsedPercent, commands };
}
