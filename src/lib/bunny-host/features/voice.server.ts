import { missionCommand } from "../../bunny-missions/commands.server.ts";
import { localInference } from "../../orch/local-inference.ts";
import { agentCommand } from "../agent-runtime.server.ts";
import { deviceMayLaunch, WorkstationRequiredError } from "../device-authority.server.ts";
import { CommandRefusedError } from "../failure.server.ts";
import { text } from "../http-io.server.ts";
import { answerFromOwnFacts, personalAgentName } from "../personal-agent-context.ts";
import { VOICE_UNFINISHED_MISSION_STATES, voiceMissionFact } from "../voice-facts.server.ts";
import { type ApprovalFact, hostFactsFrom, pendingApprovalFacts } from "../voice/voice-answers.server.ts";
import { VoicePersonalizationStore } from "../voice/voice-personalization.server.ts";
import {
  FEEDBACK_RATINGS, type FeedbackRating, personalizedInstruction, type Speaker, SPEAKER_IDS, speakerFor, speakerId, type SpeakerId, STYLE_VERBOSITY,
  voiceAdvice, type VoicePersonalizationView,
} from "../voice/voice-personalization.ts";
import { VOICE_ACTIONS, type VoiceSnapshot } from "../voice/voice-protocol.ts";
import { type InterruptSource, type ListenSource, SPOKEN_CHAT_INSTRUCTION, VoiceSessionManager } from "../voice/voice-session.server.ts";
import { launchVoiceWorker } from "../voice/voice-worker.server.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** Voice, and how it speaks to each person. */
export function voiceFeature(host: Host) {
  // M-A-3 T13.3 Gate G (§21): owner voice preferences. The foreground Personal Agent speaks as itself through Bunny.
  const voicePreferences = new VoicePersonalizationStore(host.db);
  function personalizationView(): VoicePersonalizationView {
    const preferences = voicePreferences.preferences();
    const speakers = SPEAKER_IDS.map((id) => {
      const config = id === "bunny" ? null : host.manager.personalAgents.slots.find((row) => `${row.slot}` === id);
      return config
        ? { id, name: personalAgentName(config.weapon, config.displayName), verbosity: STYLE_VERBOSITY[config.style], source: "agent style" as const, voice: preferences.voices[id] ?? null }
        : { id, name: "Bunny", verbosity: preferences.verbosity, source: "preference" as const, voice: preferences.voices[id] ?? null };
    });
    const answers = voice.recentAnswers();
    const ratings = voicePreferences.rows();
    const last = answers.at(-1);
    return {
      preferences,
      speakers,
      installedVoices: voice.installedVoices(),
      lastAnswer: last ? { turnId: last.turnId, speaker: last.speaker, chars: last.chars, interrupted: last.interrupted } : null,
      feedback: SPEAKER_IDS.map((id) => {
        const own = ratings.filter((row) => row.speaker === id);
        return { speaker: id, tooLong: own.filter((row) => row.rating === "too_long").length, tooShort: own.filter((row) => row.rating === "too_short").length, good: own.filter((row) => row.rating === "good").length };
      }).filter((row) => row.tooLong + row.tooShort + row.good > 0),
      storedFeedback: voicePreferences.stored().length,
      interruptions: SPEAKER_IDS.map((id) => ({ speaker: id, answers: answers.filter((row) => row.speaker === id).length, interrupted: answers.filter((row) => row.speaker === id && row.interrupted).length })).filter((row) => row.answers > 0),
      advice: voiceAdvice(ratings, answers, (id) => speakers.find((row) => row.id === id)!.verbosity),
    };
  }
  const currentSpeaker = (): Speaker =>
    speakerFor(
      host.personalContext.foreground(),
      host.manager.personalAgents.slots.map((row) => ({ slot: row.slot, name: personalAgentName(row.weapon, row.displayName), style: row.style })),
      (slot) => host.personalContext.profile(slot).personality,
    );
  // M-A-3 T10: the voice session. Workstation-only; the worker runs contained in a Bunny-owned job and nothing starts until a workstation opens it.
  const voice = new VoiceSessionManager({
    hostEpoch: host.hostIdentity.epoch,
    dataDirectory: host.dataDirectory,
    launch: launchVoiceWorker,
    workerExtraArgs: host.options.voice?.workerExtraArgs,
    recognitionOnly: host.options.voice?.recognitionOnly,
    persona: () => {
      const speaker = currentSpeaker();
      const preferences = voicePreferences.preferences();
      const id = speakerId(speaker);
      return { speaker: id, instruction: personalizedInstruction(SPOKEN_CHAT_INSTRUCTION, speaker, preferences), voice: preferences.voices[id] ?? null };
    },
    chat: {
      submit: (prompt, routingPrompt) => {
        // Local, tool-free routing only: a voice turn never reaches a hosted or tool-capable route on its own.
        const task = host.manager.submit({ prompt, routingPrompt, memory: true, mode: "fast", override: "auto", constraints: { localOnly: true, offlineOnly: true } });
        const remoteModels = host.manager.live().find((entry) => entry.id === task.provider)?.remoteModels;
        return {
          taskId: task.id,
          provider: task.provider,
          model: task.model ?? null,
          state: task.state,
          hasMission: !!task.mission,
          mayLaunch: !!task.model && !/^auto$/i.test(task.model) && deviceMayLaunch(task, remoteModels),
        };
      },
      admit: (taskId) => {
        host.manager.approveVoiceTurn(taskId);
      },
      queued: (taskId) => localInference.isWaiting(taskId),
      onOutput: (taskId, listener) => host.manager.onTaskOutput(taskId, listener),
      // T12 RES-04: the canonical state of a refused spoken question, so a reviewed one leaves the waiting count.
      taskState: (taskId) => {
        try {
          return host.db.get(taskId).state;
        } catch {
          return null;
        }
      },
      // H8: the recorded output of a non-streaming task, spoken when no deltas arrived.
      output: (taskId) => {
        try {
          return host.db.get(taskId).output || null;
        } catch {
          return null;
        }
      },
      stop: async (taskId) => {
        await host.manager.stop(taskId, "Voice turn stopped by the user.");
      },
    },
    agents: {
      rows: () =>
        host.agents.snapshot().agents.map((row) => ({
          id: row.id,
          name: row.name,
          state: row.state,
          // The consent revision the Agent's authorization carries; pause and stop ignore it, resume checks it.
          revision: row.authorization?.revision ?? 0,
        })),
      personalStatus: () => {
        const speaker = host.personalContext.foreground();
        if (speaker === "bunny") return null;
        const facts = host.ownFacts(speaker);
        const live = facts.owned.filter((agent) => !["COMPLETED", "FAILED", "STOPPED"].includes(agent.state)).map((agent) => ({ id: agent.id, missionId: agent.missionId }));
        return { text: answerFromOwnFacts({ ...facts, question: "" }), live };
      },
      facts: () => {
        const tasks = host.manager.snapshot(0).tasks;
        const agentRows = host.agents.snapshot().agents;
        // H7: tasks waiting for approval, plus the canonical pending mission requests and agent authorizations.
        let missionViews: { id?: string; title: string; requests: { resolvedAt?: number | null }[] }[] = [];
        try {
          missionViews = host.missions.snapshot().missions;
        } catch {
          missionViews = [];
        }
        const approvals: ApprovalFact[] = pendingApprovalFacts({ tasks, missions: missionViews, agents: agentRows });
        return hostFactsFrom({
          agents: agentRows,
          mission: (id) => {
            try {
              return host.agents.missions.get(id).mission;
            } catch {
              return null;
            }
          },
          approvals: () => approvals,
          taskModel: (taskId) => tasks.find((task) => task.id === taskId)?.model ?? null,
          // T12 F5: every canonical Mission record, plain and team, so a Mission's completion is answerable without an Agent.
          allMissions: () => host.missions.store.missions(40).map((mission) => ({ ...mission, steps: host.missions.store.steps(mission.id) })),
        });
      },
      command: async (action, id, revision) => {
        await agentCommand(host.agents, action, { id, revision }, "workstation");
      },
      // T12: the canonical Mission stop with the workstation actor. Never folded into agent.stop.
      missionStop: async (missionId) => {
        await missionCommand(host.missions, "mission.stop", { id: missionId }, { local: true, actor: "workstation" });
      },
      // T12 RES-02: every Mission that has not finished, from the canonical store by state (the recency window never hides a running one).
      activeMissions: () => host.missions.store.missionsIn(VOICE_UNFINISHED_MISSION_STATES).map(voiceMissionFact),
      // T12 RES-02: one Mission by id from canonical state, for the confirm-time stop check.
      mission: (missionId) => {
        try {
          return voiceMissionFact(host.missions.store.mission(missionId));
        } catch {
          return null;
        }
      },
      // T12 RES-01: waiting voice drafts counted by state, never from the 40-newest window.
      pendingVoiceDrafts: () => host.missions.store.missionsIn(["draft", "planning", "waiting_for_approval"]).filter((mission) => mission.origin?.startsWith("voice:")).length,
      // T12 F3: a spoken Mission DRAFT through the canonical mission.create (fast, local-only). It is not approved or started here.
      draftMission: async ({ objective, projectId }) => {
        const result = await missionCommand(host.missions, "mission.create", { objective, mode: "fast", localOnly: true, projectId }, { local: true, actor: "voice:workstation" });
        const view = result.mission as { id: string; title: string; state: string };
        return { id: view.id, title: view.title, state: view.state };
      },
      // T12: registered Projects by id and name only, for resolving a spoken Project name.
      projects: () => host.missions.tasks.db.projects().map((project) => ({ id: project.id, name: project.name })),
    },
    accounts:()=>host.manager.connections.deviceView(),
    journal: (type, detail) => host.manager.emit(host.db.event(type, null, detail)),
  });

  const commands: Commands = {
    ...same(VOICE_ACTIONS, async (call) => {
      // Device principals never reach here: assertDeviceAction refuses every voice action (default-deny).
      if (call.device) throw new WorkstationRequiredError("Voice requires the workstation on the Windows Host.");
      call.extra = { voice: await voiceCommand(voice, call.action, call.data) };
    }),
    ...same(["personalization.preferences", "personalization.feedback", "personalization.feedback.forget"], (call) => {
      // T13.3 Gate G (§21): voice preferences and answer ratings belong to the workstation owner.
      if (!call.local) throw new WorkstationRequiredError("Voice personalization is set only on the workstation (Windows Host).");
      let detail: string;
      if (call.input.action === "personalization.preferences") {
        const requested = (call.data.preferences ?? {}) as { voices?: Record<string, unknown> };
        const installed = voice.installedVoices();
        for (const name of Object.values(requested.voices ?? {}))
          if (typeof name === "string" && !installed.includes(name))
            throw new CommandRefusedError(installed.length ? "That voice is not installed on this PC." : "Open voice once so Bunny can list the voices installed on this PC.");
        try {
          voicePreferences.setPreferences(call.data.preferences);
        } catch (error) {
          throw new CommandRefusedError(error instanceof Error ? error.message : String(error));
        }
        detail = "Voice preferences changed.";
      } else if (call.input.action === "personalization.feedback") {
        const turnId = text(call.data.turnId, 120);
        const rating = call.data.rating as FeedbackRating;
        const answer = voice.recentAnswers().find((row) => row.turnId === turnId);
        if (!answer) throw new CommandRefusedError("That answer is no longer available to rate.");
        if (!FEEDBACK_RATINGS.includes(rating)) throw new CommandRefusedError("Unsupported feedback.");
        voicePreferences.record(answer.speaker as SpeakerId, rating, Date.now());
        detail = "Voice answer rated.";
      } else {
        voicePreferences.forget();
        detail = "Voice feedback forgotten.";
      }
      host.manager.emit(host.db.event("voice.personalization", null, detail));
    }),
  };
  return { personalizationView, voice, commands };
}

async function voiceCommand(voice: VoiceSessionManager, action: string, data: Record<string, unknown>): Promise<VoiceSnapshot> {
  const source = (value: unknown): ListenSource =>
    value === "hotkey" || value === "push_to_talk" || value === "hands_free" ? value : "button";
  const interruptSource = (value: unknown): InterruptSource =>
    value === "hotkey" || value === "push_to_talk" || value === "mute" || value === "session_close" || value === "host_disconnect" || value === "new_turn" ? value : "button";
  switch (action) {
    case "voice.state":
      return voice.snapshot();
    case "voice.devices":
      return voice.refreshDevices();
    case "voice.session.open":
      return voice.open(data.mode === "hands_free" ? "hands_free" : "push_to_talk");
    case "voice.session.close":
      return voice.close(typeof data.source === "string" ? data.source : "client");
    case "voice.listen.start":
      return voice.listenStart(source(data.source));
    case "voice.listen.end":
      return voice.listenEnd(typeof data.turnId === "string" ? data.turnId.slice(0, 100) : undefined);
    case "voice.interrupt":
      return voice.interrupt(interruptSource(data.source));
    case "voice.mute":
      // The Island and desktop send {on}; {muted} (the snapshot's field name) is accepted too, so either spelling mutes.
      return voice.mute(data.muted === true || data.on === true);
    case "voice.text":
      return voice.text(typeof data.text === "string" ? data.text : "");
    case "voice.control.confirm":
      return voice.controlConfirm(typeof data.proposalId === "string" ? data.proposalId : "");
    case "voice.control.cancel":
      return voice.controlCancel();
    default:
      throw new CommandRefusedError("Unknown voice action.");
  }
}
