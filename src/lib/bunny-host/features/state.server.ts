import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HostSnapshot } from "../contracts.ts";
import { actorOf, deviceExpiresAt, deviceSnapshot, lockedOut, modelsStoredHere, type Principal, readStoredModels, viewerOf, withOwnAnswers } from "../device-authority.server.ts";
import { HARNESS_SCHEMA, harnessViews } from "../harnesses.ts";
import type { LotusScope } from "../lotus.ts";
import { PERSONAL_AGENT_CONTEXT_SCHEMA } from "../personal-agent-context.ts";
import { projectPersonalAgents, SLOT_IDS } from "../personal-agents.ts";
import { dashboardSnapshot, projectHostActivity } from "../presentation.ts";
import { releaseIdentity } from "../release-identity.server.ts";
import { routingLedgerView } from "../routing-store.server.ts";
import { sessionLedgerView } from "../session-ledger.ts";
import type { Host } from "./host.server.ts";

/** The state of everything, as one viewer may see it. */
export function stateFeature(host: Host) {
  let presentationRevision = 0;
  const installedIdentity = releaseIdentity();
  const snapshot = (after: number): HostSnapshot => {
    const canonical = {
      ...host.manager.snapshot(after),
      missions: host.missions.snapshot(),
      agents: host.agents.snapshot(),
      persistentTasks: host.ptasks.snapshot(),
      proactive: host.proactive.snapshot(),
    };
    const retainedFrom = Number(
      (host.db.db.prepare("SELECT COALESCE(MIN(sequence),0) n FROM events").get() as { n: number }).n,
    );
    // A bound Agent whose Mission slid out of the fifteen-newest dashboard window would lose its steps, progress,
    // result and permission asks in the Personal Agent projection below (a running step would even report
    // "No step is admitted right now"). The bound Agents' Missions are fetched by id and added to the projection
    // input; a pruned Mission leaves the slot on its agent-derived state.
    const missionWindow = canonical.missions?.missions ?? [];
    const windowIds = new Set(missionWindow.map((mission) => mission.id));
    const boundIds = new Set((host.manager.personalAgents?.slots ?? []).map((slot) => slot.agentId).filter(Boolean) as string[]);
    const boundMissionIds = [
      ...new Set(
        (canonical.agents?.agents ?? [])
          .filter((agent) => boundIds.has(agent.id) && agent.missionId)
          .map((agent) => String(agent.missionId)),
      ),
    ];
    const extraMissions = [] as NonNullable<HostSnapshot["missions"]>["missions"];
    for (const id of boundMissionIds) {
      if (windowIds.has(id)) continue;
      try {
        extraMissions.push(host.missions.view(host.missions.mission(id)));
      } catch {
        // The Mission row is gone (pruned or foreign id): the slot falls back to agent-derived state.
      }
    }
    return {
      ...canonical,
      release: installedIdentity,
      presentation: projectHostActivity(
        canonical,
        host.missions.store.runs({ limit: 100 }),
        retainedFrom,
        ++presentationRevision,
      ),
      // M-A-3 T13: projected here, before any device redaction (it reads executor params and task events).
      personalAgents: projectPersonalAgents({
        config: host.manager.personalAgents,
        agents: canonical.agents?.agents ?? [],
        missions: [...missionWindow, ...extraMissions],
        tasks: canonical.tasks,
        now: Date.now(),
      }),
      harnesses: {
        schema: HARNESS_SCHEMA,
        harnesses: harnessViews({
          accounts: host.manager.connections.views(),
          providers: canonical.providers ?? [],
          tests: host.harnessStore.tests(),
          completed: host.harnessStore.completed(),
          platform: process.platform,
        }),
      },
      sessionLedger: sessionLedgerView({
        sessionId: host.manager.instanceId,
        rows: host.manager.sessionLedger.rows(),
        connections: host.manager.connections.views(),
        usage: host.manager.connections.usage(),
        providerUsage: canonical.providerUsage?.providers ?? [],
        slotFor: host.slotForMission,
      }),
      scheduler: {
        priority: host.manager.routingPriority,
        fairness: host.fairness(),
        live: host.liveBySlot(),
        held: [...host.missions.admissionHolds].map(([missionId, reason]) => ({ missionId, slot: host.slotForMission(missionId), reason, since: host.heldSince.get(missionId) ?? null })),
        memoryUsedPercent: Math.round(host.memoryUsedPercent()),
      },
      routingLearning: host.manager.policy.view(),
      routingLedger: routingLedgerView(host.manager.routingStore, 12),
      voicePersonalization: host.personalizationView(),
      characterAppearance: host.appearanceStore.view(),
      uiTheme: host.uiThemeStore.view(),
      widgets: host.widgetStore.view(),
      uiStudio: host.uiStudioStore.view(),
      boxes: host.boxes.view(),
      skydrive: host.skyDrive.summary(),
      skydive: host.skyDive.snapshot(),
      goals: host.goals.snapshot(),
      security: host.securityRounds.snapshot(),
      modelLab: host.modelLab.snapshot(),
      modelStore: host.modelStore.snapshot(),
      tokenUse: host.tokenUse.snapshot(),
      research: host.research.snapshot(),
      sharedMemory: { total: host.lotus.count("shared"), byMeaning: host.sharedMemory.byMeaning, entries: (() => { const of = host.categories.notes(); return host.lotus.list(["shared"]).slice(0, 200).map((note) => (of.has(note.id) ? { ...note, category: of.get(note.id) } : note)); })(), categories: host.categories.list(), suggestions: host.suggestions.open(), work: host.categories.missions((canonical.missions?.missions ?? []).map((mission) => mission.id)) },
      noca: host.noca.snapshot(),
      personalAgentContext: (() => {
        const byId = new Map((canonical.agents?.agents ?? []).map((agent) => [agent.id, agent]));
        return {
          schema: PERSONAL_AGENT_CONTEXT_SCHEMA,
          foreground: host.personalContext.foreground(),
          slots: SLOT_IDS.map((slot) => ({
            slot,
            owned: host.personalContext.owned(slot).flatMap((agentId) => {
              const agent = byId.get(agentId);
              return agent ? [{ agentId, missionId: agent.missionId, state: agent.state }] : [];
            }),
            profile: host.personalContext.profile(slot),
            turns: host.personalContext.turns(slot),
            memories: (() => {
              const projectScopes = new Set<LotusScope>();
              for (const agentId of host.personalContext.owned(slot)) {
                const missionId = byId.get(agentId)?.missionId;
                if (!missionId) continue;
                try {
                  const projectId = host.missions.mission(missionId).projectId;
                  if (projectId) projectScopes.add(`project:${projectId}`);
                } catch {
                  // A Mission whose row is no longer retained adds no Project boundary.
                }
              }
              return host.lotus.list([`agent:${slot}`, ...projectScopes]).slice(0, 60);
            })(),
            workers: host.workerStore.forSlot(slot),
          })),
          abilities: host.workerStore.abilities(),
        };
      })(),
    };
  };
  /** Ollama's last list of the models stored here, kept so that an answer does not disappear when Ollama is closed. */
  const storedHereFile = join(host.dataDirectory, "stored-models.json");
  let storedHere: string[] = readStoredModels(storedHereFile);
  /** The snapshot as one principal may see it: Host identity and viewer for all, the device projection for devices. */
  const viewFor = (after: number, principal: Principal): HostSnapshot => {
    const base = snapshot(after);
    const listed = modelsStoredHere(base.providers);
    if (listed && listed.join("\n") !== storedHere.join("\n")) {
      storedHere = listed;
      try { writeFileSync(storedHereFile, JSON.stringify(listed), { mode: 0o600 }); } catch { /* only the memory over a restart is lost */ }
    }
    const withVerdicts: HostSnapshot = {
      ...base,
      hostIdentity: host.hostIdentity,
      viewer: viewerOf(principal, host.presence),
      missions: base.missions ? host.missions.remoteVerdicts(base.missions, principal.kind !== "device", actorOf(principal)) : base.missions,
      agents: base.agents
        ? {
            ...base.agents,
            agents: base.agents.agents.map((agent) =>
              agent.authorization && agent.missionId
                ? {
                    ...agent,
                    authorization: {
                      ...agent.authorization,
                      ...(agent.authorization.state === "WAITING_FOR_USER"
                        ? (() => {
                            const refusal = host.missions.safeRefusal(() => host.missions.deviceAgenticRefusal(agent.missionId!));
                            return { remoteOffer: { answerable: !refusal, reason: refusal } };
                          })()
                        : {}),
                      pending: agent.authorization.pending.map((item) => {
                        const refusal = host.missions.safeRefusal(() => host.missions.deviceRequestRefusal(host.missions.store.request(item.id)));
                        return { ...item, remote: { answerable: !refusal, reason: refusal } };
                      }),
                    },
                  }
                : agent,
            ),
          }
        : base.agents,
      devices: (base.devices ?? []).map((row) => {
        const lastSeenAt = host.presence.lastSeen(row.id);
        const revokedAt = "revokedAt" in row ? (row as { revokedAt?: number | null }).revokedAt : null;
        const { revokedAt: _hidden, ...rest } = row as typeof row & { revokedAt?: number | null };
        return { ...rest, revoked: revokedAt != null || lockedOut(host.db.db).has(row.id), lastSeenAt, expiresAt: deviceExpiresAt(row.createdAt, lastSeenAt) };
      }),
    };
    // Voice is workstation-only: a device projection never carries it.
    if (principal.kind === "device") {
      const { personalAgentContext: _private, harnesses: _harnesses, sessionLedger: _ledger, scheduler: _scheduler, routingLearning: _learning, routingLedger: _routingLedger, voicePersonalization: _voicePreferences, ...shared } = withVerdicts;
      // The errors of this Bunny are for the owner at the workstation, not even that there was one.
      const events = shared.events.filter((event) => event.type !== "error.reported");
      const device = withOwnAnswers(dashboardSnapshot(deviceSnapshot({ ...shared, events, skydive: host.skyDive.snapshot(actorOf(principal)), skydrive: host.driveFor(principal).summary() }, principal, host.presence)), base.tasks, principal, storedHere);
      // M-A-3 T13: a device reads its slots only. The bindable list is a workstation Studio concern and reaches
      // beyond the Agents a device is shown (finished Agents are trimmed for devices), so it never leaves the workstation.
      if (!device.personalAgents) return device;
      // A slot bound to a finished Agent that the device's trimmed history no longer lists gets no Agent detail either.
      const listed = new Set((device.agents?.agents ?? []).map((agent) => agent.id));
      const slots = device.personalAgents.slots.map((slot) => (slot.agent && !listed.has(slot.agent.id) ? { ...slot, agent: null } : slot));
      return { ...device, personalAgents: { ...device.personalAgents, slots, bindable: [] } };
    }
    // Work history is for the workstation only. Never add task IDs to a paired device's view.
    if (withVerdicts.presentation) {
      withVerdicts.presentation.work = host.readWork(base.tasks, base.missions?.missions ?? [], withVerdicts);
    }
    return { ...withVerdicts, voice: host.voice.snapshot() };
  };
  host.manager.remoteConfigured = !!process.env.BUNNY_REMOTE_ORIGIN || existsSync(host.paths.remote);
  if (existsSync(host.paths.remote)) {
    // A damaged file leaves the address unknown; it must not stop the whole Host from starting.
    try {
      const { url } = JSON.parse(readFileSync(host.paths.remote, "utf8")) as { url?: unknown };
      if (typeof url === "string") host.manager.remoteUrl = url;
    } catch { console.error("remote.json could not be read; the phone address is unknown until it is written again."); }
  }
  else {
    // The address the owner saved here. A tunnel worker's remote.json, where there is one, stays the authority.
    const savedRemote = (host.db.db.prepare("SELECT value FROM settings WHERE key='remote_address'").get() as { value: string } | undefined)?.value;
    if (savedRemote) { host.manager.remoteUrl = savedRemote; host.manager.remoteConfigured = true; }
  }

  return { viewFor };
}
