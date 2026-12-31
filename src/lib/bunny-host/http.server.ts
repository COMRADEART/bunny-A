import { revisionLimit } from "./revision-limit.ts";
import { stopTaskCommand } from "./task-stop.server.ts";
import { redactReviewListing } from "../bunny-missions/authorization.server.ts";
import { DATA_CATEGORIES, ROUTING_MODES } from "./ma4/hybrid.ts";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import { randomBytes, createHash, timingSafeEqual, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { HostDatabase, passingFault } from "./persistence.server.ts";
import { TaskManager, type ManagerOptions } from "./manager.server.ts";
import { API_KEY_SHAPE } from "./jev-secrets.server.ts";
import { sampleHost } from "../orch/telemetry.server.ts";
import { localInference } from "../orch/local-inference.ts";
import { validateVerifySpec, verifyTask } from "./verification.server.ts";
import type { Mode, OrchTask, Project, ProviderId, TaskConstraints } from "../orch/types.ts";
import { ModelApprovalRequired } from "./ma4/selection.ts";
import type { AgentSession, HostSnapshot } from "./contracts.ts";
import { MissionManager, type MissionManagerOptions } from "../bunny-missions/manager.server.ts";
import { approvalMode, MISSION_ACTIONS, missionCommand } from "../bunny-missions/commands.server.ts";
import { MISSION_ACTIVE } from "../bunny-missions/machine.ts";
import { hostStatePaths, refreshStateMarker } from "./state-paths.server.ts";
import { seedZeroCostFirstRun } from "./freemesh.server.ts";
import { CommandRefusedError, HostContainment, HostUnavailableError, registerDiagnosticSecret, safeError, supervisedLoop ,
} from "./failure.server.ts";
import type { ProviderAdapter, HostEvent } from "./contracts.ts";
import type { HostSample } from "../orch/types.ts";
import type { EventEmitter } from "node:events";
import { stopOwnedChildren } from "./owned-processes.server.ts";
import { workReader } from "./work-lifecycle.server.ts";
import { dashboardSnapshot, publicEventDetail, publicTask, projectHostActivity } from "./presentation.ts";
import { ErrorReports, isCommandName, wordsOf } from "./error-reports.server.ts";
import { releaseIdentity } from "./release-identity.server.ts";
import { AGENT_ACTIONS, AGENT_LIMITS, AgentRuntime, agentCommand } from "./agent-runtime.server.ts";
import { PersistentTaskRuntime, type RuntimeDeps } from "./ma4/task-runtime.server.ts";
import { TaskStore } from "./ma4/task-store.server.ts";
import { probeMacLocalEcosystem, runBunnyCliPlan } from "./macos-local-bridge.server.ts";
import { productionTaskDeps } from "./ma4/task-executors.server.ts";
import { UnsavedStops, type StopKind } from "./unsaved-stops.server.ts";
import { PTASK_ACTIONS, PTASK_SAFE_ACTIONS, ptaskCommand } from "./ma4/task-commands.server.ts";
import { connectedActions, type ConnectedOptions } from "./ma4/connected-actions.server.ts";
import { ProactiveStore } from "./ma4/proactive-store.server.ts";
import { ProactiveEngine, type ProactiveDeps } from "./ma4/proactive.server.ts";
import { PROACTIVE_ACTIONS, PROACTIVE_SAFE_ACTIONS, proactiveCommand } from "./ma4/proactive-commands.server.ts";
import { LocalBetaFeedbackStore, buildOperationalHealthSummary, type BetaFeedbackCategory } from "./ma4/diagnostics-feedback.ts";
import { decideStoredNotification, readOnboarding, saveNotificationPrefs, saveOnboarding } from "./ma4/owner-product.server.ts";
import { isRemoteEnvelope, isTrustedLocalActor } from "../bunny-missions/authorization.server.ts";
import { VOICE_ACTIONS, VOICE_SAFE_ACTIONS, type VoiceSnapshot } from "./voice/voice-protocol.ts";
import { SLOT_IDS, WEAPON_LABEL, clean, isUserFacingAgent, projectPersonalAgents, type SlotId } from "./personal-agents.ts";
import { WorkerStore } from "./workers.server.ts";
import { HarnessStore, probeHarness } from "./harnesses.server.ts";
import { HARNESS_SCHEMA, harnessViews, judgeHarness } from "./harnesses.ts";
import { CONNECTION_CATALOG } from "./connections.ts";
import { totalmem } from "node:os";
import { localContextTokens, localModelProblem, streamLocalChat } from "./ollama-local.server.ts";
import { TokenUse, type TokenKind } from "./token-use.server.ts";
import { availableMemoryBytes } from "./system-memory.server.ts";
import { FAIRNESS_SETTING, ROUTING_PRIORITIES, admitStep, readFairness, validateFairness, type FairnessSettings, type RoutingPriority } from "./fairness.ts";
import { sessionLedgerView } from "./session-ledger.ts";
import { routingLedgerView } from "./routing-store.server.ts";
import {
  BUILTIN_ABILITIES,
  OPEN_STATES,
  WORKER_LIMITS,
  composeAbility,
  eligibility,
  move,
  verdict,
  workerBudget,
  type AgentWorker,
  type WorkerAbility,
  type WorkerBudget,
} from "./workers.ts";
import type { JsonValue } from "../bunny-missions/types.ts";
import { PersonalAgentContextStore } from "./personal-agent-context.server.ts";
import { PERSONAL_AGENT_CONTEXT_SCHEMA, answerFromOwnFacts, cleanTurn, parseIdentity, parseSlot, personalAgentName, validateProfile, type ConversationTurn } from "./personal-agent-context.ts";
import { LotusStore } from "./lotus.server.ts";
import { KEPT_REPORT, noteFrom, parseLayer, parseScope, rank, render, withoutOverruled, type LotusMemory, type LotusScope } from "./lotus.ts";
import { localEmbed, memoryBlock, SharedMemory, withMemory } from "./shared-memory.server.ts";
import { driveForDevice, type DeviceDrive } from "./device-skydrive.ts";
import { SkyDriveError, SKYDRIVE_MAX_FILE_BYTES, SkyDriveVault, skyDriveRootFor } from "./skydrive.server.ts";
import { ollamaBaseUrl, onThisMachine, CHAT_IDLE_MS, idleAbort, selectOllamaModel, usableLocalModels, leastThinking, repeats, runsOnThisMachine } from "./ollama-local.server.ts";
import { remoteReadiness } from "./remote-readiness.server.ts";
import { parseSectionTags, stateDelta, STATE_SECTIONS_HEADER } from "./state-delta.ts";
import { MAX_RUNNING_DIVES, SkyDiveEngine } from "./skydive.server.ts";
import { fitHistory, GoalEngine, oneAtATime, type GoalChat } from "./goal-run.server.ts";
import { SecurityRoundEngine } from "./security-round.server.ts";
import { attackPages, proveAttack } from "./security-probe.server.ts";
import { ModelLab } from "./model-lab.server.ts";
import { tryPage } from "./page-check.server.ts";
import { LiveSkydiveEngine, type LiveSkydiveMode, type LiveSkydiveTempo } from "./live-skydive.server.ts";
import { createLocalNocaControllers } from "./noca/controllers.server.ts";
import { NocaStaleStateError } from "./noca/observations.server.ts";
import { NocaError, NocaRuntime } from "./noca/runtime.server.ts";
import type { NocaProfile } from "./noca/types.ts";
import { COMPOSER_COMMANDS, prepareComposerPrompt, type ComposerMode } from "./composer.server.ts";
import { chooseCategory, decideNeed, decisionFromWords, leansOnChat, readExchange, type LocalModel } from "./request-need.server.ts";
import { eligibility as providerProblem } from "./router.ts";
import { pageReader, type PageReader } from "./quote-check.server.ts";
import { ResearchDesk, researchText, splitQuestion, type ResearchRun } from "./research.server.ts";
import { SuggestionStore, findLesson, findStatement, type Suggestion } from "./suggestions.server.ts";
import { CategoryStore, readCategory, type CategoryInput } from "./categories.server.ts";
import { SPOKEN_CHAT_INSTRUCTION, VoiceSessionManager, type ListenSource, type InterruptSource } from "./voice/voice-session.server.ts";
import { VoicePersonalizationStore } from "./voice/voice-personalization.server.ts";
import { CharacterAppearanceStore } from "./character-style.server.ts";
import { CHARACTER_STYLE_LABEL, resolvedStyle } from "./character-style.ts";
import { UiThemeStore } from "./ui-theme.server.ts";
import { UI_THEMES } from "./ui-theme.ts";
import { WidgetStore } from "./widgets.server.ts";
import { UiStudioStore } from "./ui-studio.server.ts";
import { checkSaveTarget, cleanTitle, createPrompt, refinePrompt, settleVersion, UI_STUDIO_LIMITS, type SettledVersion, type UiDesign, type UiVersion } from "./ui-studio.ts";
import { cleanFocus, critiquePrompt, critiqueRoutingPrompt, polishInstruction, revisePrompt, reviseRoutingPrompt, settleCritique } from "./ui-studio-polish.ts";
import { canonical as canonicalPath, within as withinPath } from "../bunny-missions/paths.server.ts";
import {
  FEEDBACK_RATINGS, SPEAKER_IDS, STYLE_VERBOSITY, personalizedInstruction, speakerFor, speakerId, voiceAdvice,
  type FeedbackRating, type Speaker, type SpeakerId, type VoicePersonalizationView,
} from "./voice/voice-personalization.ts";
import { launchVoiceWorker } from "./voice/voice-worker.server.ts";
import { hostFactsFrom, pendingApprovalFacts, type ApprovalFact } from "./voice/voice-answers.server.ts";
import type { MissionState } from "../bunny-missions/types.ts";
import { ProjectService } from "./project-service.server.ts";
import { BOX_ACTIONS, BoxManager, type BoxAction, type BoxDeps } from "./ma4/box-manager.server.ts";
import {
  actorOf, APPROVAL_ON_HOST, assertDeviceAction, authenticateDevice, lockedOut, CodedRefusal, deviceArtifactRead, deviceExpiresAt, DEVICE_SESSION_MS,
  deviceMayLaunch, DevicePresence, deviceSnapshot, deviceStillValid, DeviceStreams, ensureDeviceSchema,
  hidePaths, hostId as stableHostId, mutating, OPERATION_ID, liveSkydiveForDevice, longTaskReplyFor, modelsStoredHere, NOCA_DEVICE_LABEL, nocaForDevice, OperationLedger, readStoredModels, taskFor, viewerOf, WindowLimiter, withOwnAnswers,
  WorkstationRequiredError, type DevicePrincipal, type OperationState, type Principal,
} from "./device-authority.server.ts";

/**
 * T12 RES-02: whether a Mission state is still open (not finished). Typed over the whole MissionState union, so a state added
 * later fails to compile until it is classified here, and it can never silently drop out of the voice stop pool.
 */
const MISSION_STATE_OPEN: Record<MissionState, boolean> = {
  draft: true,
  planning: true,
  waiting_for_approval: true,
  ready: true,
  running: true,
  waiting_for_user: true,
  verifying: true,
  completed: false,
  failed: false,
  stopped: false,
};
/** T12 RES-02: every Mission state that is not finished (completed, failed and stopped are finished). */
const VOICE_UNFINISHED_MISSION_STATES = (Object.keys(MISSION_STATE_OPEN) as MissionState[]).filter((state) => MISSION_STATE_OPEN[state]);
/** T12 RES-02: a canonical Mission as the voice port reads it. Steps are not needed for a stop pool or a state check. */
function voiceMissionFact(mission: { id: string; title: string; state: string; updatedAt: number; origin?: string }) {
  return { id: mission.id, title: mission.title, status: mission.state, updatedAt: mission.updatedAt, origin: mission.origin, steps: [] };
}

const PROVIDERS: ProviderId[]=["codex","claude","ollama","opencode","cline","cursor","openrouter","freemesh"];
// Input validators: bad input executed nothing, so each failure is a refusal ("REFUSED"), never a Host failure.
function record(value: unknown): Record<string,unknown> {if(!value || typeof value!=="object" || Array.isArray(value)) throw new CommandRefusedError("Expected an object.");return value as Record<string,unknown>;}
/** A phone says its own name, and the owner reads it next to an approval: one plain line, without hidden or turning characters. */
function deviceName(value: unknown): string {
  // Joiners stay: emoji and some scripts need them. Other letters that show nothing go.
  const name = text(value, 100).replace(/\p{Cc}|\p{Zl}|\p{Zp}|\u115f|\u1160|\u3164|\uffa0|\u2800|\u034f|\u17b4|\u17b5|(?!\u200c|\u200d)\p{Cf}/gu, " ").replace(/\s+/g, " ").trim();
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(name) ? name : "Phone";
}
/** An answer of a model server, up to a size that no real one reaches: a broken server cannot fill the memory. */
async function boundedJson(response: Response, most = 16_000_000): Promise<unknown> {
  const parts: Uint8Array[] = []; let size = 0;
  for await (const part of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) { size += part.length; if (size > most) throw new Error("The model's answer was far too long and was stopped."); parts.push(part); }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
/** Two Hosts on one folder would take each other's running work for left over. The system frees the lock when a Host ends in any way. */
function holdDataFolder(folder: string): () => void {
  const lock = new DatabaseSync(join(folder, "host.lock"));
  try { lock.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE"); }
  catch (error) { lock.close(); throw passingFault(error) && (error as { errcode?: number }).errcode !== 13 ? new Error(`Another Bunny Host is already using ${folder}.`) : error; }
  return () => lock.close();
}
function text(value: unknown,max=100000): string {if(typeof value!=="string" || !value.trim() || value.length>max) throw new CommandRefusedError("Invalid or oversized text.");return value;}
function provider(value: unknown): ProviderId {if(!PROVIDERS.includes(value as ProviderId)) throw new CommandRefusedError("Unknown provider.");return value as ProviderId;}
export function validateConstraints(value: unknown): TaskConstraints {
  if(value===undefined) return {};
  const input=record(value);const output:TaskConstraints={};
  for(const key of ["localOnly","offlineOnly","requiresFilesystem","requiresTerminal","requiresGit","requiresGPU","cloudOnly","privacyLocal","sensitive","requiresAudio",
  ] as const) if(input[key]!==undefined) {if(typeof input[key]!=="boolean") throw new CommandRefusedError("Invalid constraint.");output[key]=input[key];}
  if(input.workingDirectory!==undefined) output.workingDirectory=text(input.workingDirectory,2000);
  if(input.routingMode!==undefined) {if(!ROUTING_MODES.includes(input.routingMode as never)) throw new CommandRefusedError("Unknown routing mode.");output.routingMode=input.routingMode as TaskConstraints["routingMode"];}
  if(input.dataCategory!==undefined) {if(!DATA_CATEGORIES.includes(input.dataCategory as never)) throw new CommandRefusedError("Unknown data category.");output.dataCategory=input.dataCategory as TaskConstraints["dataCategory"];}
  if(input.language!==undefined) output.language=text(input.language,40);
  if (input.maxCostUsd !== undefined) { if (typeof input.maxCostUsd !== "number" || !Number.isFinite(input.maxCostUsd) || input.maxCostUsd < 0 || input.maxCostUsd > 10) throw new CommandRefusedError("Invalid task cost budget."); output.maxCostUsd = input.maxCostUsd; }
  for (const key of ["contextTokens", "outputTokens"] as const) if (input[key] !== undefined) { if (!Number.isSafeInteger(input[key]) || Number(input[key]) < 1 || Number(input[key]) > 1000000) throw new CommandRefusedError("Invalid token budget."); output[key] = Number(input[key]); }
  if (input.responseFormat !== undefined) { if (input.responseFormat !== "json") throw new CommandRefusedError("Only JSON response format is supported through this API."); output.responseFormat = { type: "object" }; }
  for(const key of ["providerAllowlist","providerDenylist"] as const) if(input[key]!==undefined) {if(!Array.isArray(input[key]) || input[key].length>6) throw new CommandRefusedError("Invalid provider constraint.");output[key]=input[key].map(provider);}
  // M-A-3 T3 §27 model-level user constraints; exact pins are honored only where a real model surface exists (§9).
  if(input.modelExact!==undefined) output.modelExact=text(input.modelExact,200);
  if(input.modelAllowlist!==undefined) {if(!Array.isArray(input.modelAllowlist) || input.modelAllowlist.length>6 || input.modelAllowlist.some((entry) =>typeof entry!=="string" || !entry.trim() || entry.length>200,
      )) throw new CommandRefusedError("Invalid model constraint.");output.modelAllowlist=input.modelAllowlist.map((entry) =>String(entry));}
  if(input.maxRuntimeMs!==undefined) {if(!Number.isInteger(input.maxRuntimeMs) || Number(input.maxRuntimeMs)<1000 || Number(input.maxRuntimeMs)>3600000) throw new CommandRefusedError("Runtime must be 1–3600 seconds.");output.maxRuntimeMs=Number(input.maxRuntimeMs);}
  for(const key of Object.keys(input)) if(!(key in output)) throw new CommandRefusedError(`Unsupported constraint: ${key}`);
  return output;
}
export function validateSubmit(value: unknown) {
  const input = record(value);
  const mode = input.mode;
  if (!["fast", "balanced", "deep"].includes(String(mode)))
    throw new CommandRefusedError("Unknown routing mode.");
  const projectId = input.projectId == null ? null : text(input.projectId, 200);
  const override =
    input.override === undefined || input.override === "auto"
      ? ("auto" as const)
      : provider(input.override);
  const modelOverride = input.modelOverride == null ? null : text(input.modelOverride, 200);
  return {
    prompt: text(input.prompt),
    mode: mode as Mode,
    projectId,
    override,
    modelOverride,
    constraints: validateConstraints(input.constraints),
    verify: validateVerifySpec(input.verify),
  };
}
/** Counts failures only, in a fixed window that blocked requests never extend, and clears on success. */
export class FailureLimiter {
  entries = new Map<string, { count: number; resetAt: number }>();
  limit: number;
  windowMs: number;
  maxKeys: number;
  constructor(limit: number, windowMs: number, maxKeys = 1000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }
  blocked(key: string, now = Date.now()) {
    const e = this.entries.get(key);
    if (!e) return false;
    if (e.resetAt <= now) {
      this.entries.delete(key);
      return false;
    }
    return e.count >= this.limit;
  }
  fail(key: string, now = Date.now()) {
    const e = this.entries.get(key);
    if (e && e.resetAt > now) {
      e.count++;
      return;
    }
    this.entries.delete(key);
    if (this.entries.size >= this.maxKeys) {
      for (const [k, v] of this.entries) if (v.resetAt <= now) this.entries.delete(k);
      if (this.entries.size >= this.maxKeys) this.entries.delete(this.entries.keys().next().value!);
    }
    this.entries.set(key, { count: 1, resetAt: now + this.windowMs });
  }
  succeed(key: string) {
    this.entries.delete(key);
  }
}
function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
function equal(a: string, b: string) {
  const aa = Buffer.from(a),
    bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}
/** Characters left for earlier chat turns: the window minus room for the answer, at a conservative 3 per token. */
function historyRoom(context: number | null, used: number): number {
  const tokens = context ?? 8_192;
  return Math.max(2_000, (tokens - Math.min(12_000, Math.floor(tokens * 0.4))) * 3 - used);
}
async function body(request: IncomingMessage, limit = 4_000_000) {
  // Decoded once, from all the bytes: decoding chunk by chunk turns a character split across two chunks into U+FFFD.
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) return void chunks.push(chunk);
      // Stop reading without destroying the socket, so the caller receives the 413 instead of a connection reset.
      request.pause();
      request.removeAllListeners("data");
      reject(new CodedRefusal("REQUEST_TOO_LARGE", "Request too large.", 413));
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
    // A caller that hangs up mid-body must not leave this waiting; after "end" this is a no-op.
    request.on("close", () => reject(new CommandRefusedError("The request ended before its body was complete.")));
  });
  let parsed: unknown;
  // Input that never parsed executed nothing: a refusal, not a Host failure.
  try { parsed = JSON.parse(bytes.toString("utf8")); } catch { throw new CommandRefusedError("The request body is not valid JSON."); }
  return record(parsed);
}
// charset is explicit: Windows PowerShell 5.1 (the native Island) otherwise decodes JSON as Latin-1.
/** Responses addressed to an authenticated paired device (M-A-3 T9R-F01 review-listing redaction). */
/** Every field of a phone's request is looked up in the tasks; no command of a phone has nearly as many. */
const MAX_DEVICE_FIELDS = 50;
const DEVICE_RESPONSES = new WeakSet<ServerResponse>();
function json(response: ServerResponse, value: unknown, status = 200, headers: Record<string, string> = {}) {
  // M-A-3 T9R-F01: a paired device never receives the workstation's review listings, whatever surface carries them.
  const encoded = JSON.stringify(DEVICE_RESPONSES.has(response) ? redactReviewListing(value) : value);
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  response.end(encoded);
}

/** One SSE client owns its reads, serializer and writes; failure removes every listener and timer.
 * Backpressure on a large replay waits for the socket to drain instead of treating a healthy,
 * slow client as failed — destroying on response.write()===false would RST the connection and a
 * reconnecting UI could never replay more than the socket buffer (~16KB) of history. */
export function streamSse(
  response: ServerResponse,
  bus: EventEmitter,
  read: (cursor: number) => HostEvent[],
  after: number,
  containment: HostContainment,
  authorized: () => boolean = () => true,
) {
  let cursor = after,
    closed = false,
    again = false,
    pumping = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    bus.off("event", pump);
    response.off("close", close);
    response.off("error", failed);
    try {
      response.destroy();
    } catch {
      /* Broken client already gone. */
    }
  };
  const failed = (error: unknown) => {
    close();
    containment.background({ subsystem: "sse" }, () => {
      throw error;
    });
  };
  const pump = async () => {
    if (closed) return;
    if (pumping) {
      // Arrived while this client was draining: read again before going idle, or it waits for the next event.
      again = true;
      return;
    }
    pumping = true;
    try {
      let batches = 0;
      for (;;) {
        if (!authorized()) {
          close();
          return;
        }
        again = false;
        const events = read(cursor);
        for (const event of events) {
          if (!authorized() || response.destroyed || response.writableEnded) {
            close();
            return;
          }
          cursor = event.sequence;
          if (!response.write(`id: ${event.sequence}\ndata: ${JSON.stringify(event)}\n\n`)) {
            await new Promise<void>((resolve) => {
              response.once("drain", resolve);
              response.once("close", resolve);
            });
            if (closed) return;
          }
        }
        if ((events.length < 500 && !again) || ++batches >= 40) break;
      }
    } catch (error) {
      failed(error);
    } finally {
      pumping = false;
    }
  };
  const heartbeat = setInterval(() => {
    if (!closed) {
      try {
        if (!authorized() || response.destroyed || response.writableEnded) {
          close();
          return;
        }
        response.write(": heartbeat\n\n");
      } catch (error) {
        failed(error);
      }
    }
  }, 15000);
  response.on("close", close);
  response.on("error", failed);
  bus.on("event", pump);
  pump();
  return close;
}

type HostOptions = {
    dataDirectory?: string;
    root?: string;
    workspaceRoot?: string;
    port?: number;
    missions?: Omit<MissionManagerOptions, "dataDirectory">;
    containment?: HostContainment;
    removeProcessHandlers?: () => void;
    adapters?: ProviderAdapter[];
    sample?: () => Promise<HostSample>;
    /** Test-only: how long a silent local model is waited for. */
    chatIdleMs?: number;
    /** M-A-3 T10 test-only voice worker flags (fixture input, null output). Never reachable from HTTP. */
    voice?: { workerExtraArgs?: string[]; recognitionOnly?: boolean };
    /**
     * MA5-S2 S3R1 test-only (attended acoustic harness): the Host database lives in memory and provider session logs are
     * not written, so no transcript or answer reaches the disposable data directory. Never reachable from HTTP.
     */
    ephemeral?: boolean;
    /** Real entry points only: a brand-new Host starts in AUTO_FREE (zero-cost) routing. Tests leave it off. */
    zeroCostFirstRun?: boolean;
    /** M-A-3 T13.1 test-only intelligence seams (fake transport/protector). Never reachable from HTTP. */
    intelligence?: ManagerOptions["intelligence"];
    connections?: ManagerOptions["connections"];
    /** MA4-S1R3-CI2 test-only model probes (fixture Ollama/Codex catalogs). Never reachable from HTTP. */
    modelProbes?: ManagerOptions["modelProbes"];
    ma4Fetch?: typeof fetch;
    /** M-A-3 T13.3 Gate E test-only harness `--version` probe. Never reachable from HTTP. */
    harnessProbe?: typeof probeHarness;
    /** MA4-S2-T1 test-only task executors and model seams (recorded fakes). Never reachable from HTTP. */
    ptasks?: Partial<Pick<RuntimeDeps, "executors" | "call" | "modelAvailable" | "resources" | "leaseMs" | "maintenanceMs" | "now">>;
    /** MA4-S2-T2 test-only connected-action seams (loopback synthetic sites, recorded synthetic services). Never reachable from HTTP. */
    connected?: ConnectedOptions;
    /** MA4-S2-T3 test-only proactive seams (recorded synthetic sources, a fake clock, a short idle sleep). Never reachable from HTTP. */
    proactive?: Partial<Pick<ProactiveDeps, "sources" | "now" | "maxSleepMs">>;
    /** Test-only: what a research reads instead of the web. Never reachable from HTTP. */
    pages?: () => PageReader;
    /** Sandbox phase 1 test-only agent box seams (a fake wsl.exe spawner and probe). Never reachable from HTTP. */
    boxes?: Partial<Pick<BoxDeps, "spawner" | "launcher" | "availability">>;
};

export async function startHost(options: HostOptions = {}) {
  const port = options.port ?? Number(process.env.BUNNY_HOST_PORT ?? 43119);
  // MA4-S2-T2 (F-CI1-1): the port is the single-Host guard, so it is held before any state is opened or recovered. A
  // refused Host never opens or changes a running Host's data; a start that fails later releases everything it opened.
  let serve: ((req: IncomingMessage, res: ServerResponse) => void) | null = null;
  const server = createServer((req, res) => {
    if (serve) return serve(req, res);
    res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "1", Connection: "close" });
    res.end(JSON.stringify({ error: "The Host is starting." }));
  });
  await new Promise<void>((resolveListen, reject) => {
    const refused = (error: Error) => {
      // A refused listen() still holds its socket handle until the server is closed.
      server.close(() => reject(error));
    };
    server.once("error", refused);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", refused);
      resolveListen();
    });
  });
  const undo: (() => unknown)[] = [];
  try {
    return await openHost(options, port, server, (handler) => { serve = handler; }, undo);
  } catch (error) {
    for (const release of undo.reverse()) {
      try {
        await release();
      } catch {
        // Keep releasing the rest; the original failure is the one reported.
      }
    }
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    throw error;
  }
}

async function openHost(
  options: HostOptions,
  port: number,
  server: Server,
  attach: (handler: (req: IncomingMessage, res: ServerResponse) => void) => void,
  undo: (() => unknown)[],
) {
  const paths = hostStatePaths(options.dataDirectory);
  const dataDirectory = paths.data;
  if (!paths.installed) {
    mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    // The chats and files in it are the owner's: other accounts on this computer do not read them, also in an older folder.
    if (process.platform !== "win32" && statSync(dataDirectory).mode & 0o077) chmodSync(dataDirectory, 0o700);
  }
  const credentialPath = paths.credentials;
  let saved: { token: string } | null = null;
  if (existsSync(credentialPath)) {
    // A damaged credential must stop the start with the file named: started anyway, every request answers 500 (a
    // non-string token) or the Host silently mints a token no client holds (a missing one).
    try { saved = JSON.parse(readFileSync(credentialPath, "utf8")) as { token: string }; } catch { saved = null; }
    if (!saved || typeof saved.token !== "string" || !/^\S+$/.test(saved.token))
      throw new Error(`The Host credential file is damaged: ${credentialPath}. Restore it from a backup before starting the Host.`);
  }
  const token = saved?.token ?? randomBytes(32).toString("base64url");
  const containment =
    options.containment ??
    new HostContainment({
      diagnosticDirectory: paths.diagnostics,
      runtimeDirectory: paths.runtime,
    });
  containment.options.secrets = [...(containment.options.secrets ?? []), token];
  registerDiagnosticSecret(token);
  // The errors for the owner. A Host without a folder of its own keeps them only as long as it runs.
  const reports =
    containment.options.reports instanceof ErrorReports
      ? containment.options.reports
      : new ErrorReports(options.ephemeral ? { diagnostics: null } : { diagnostics: paths.diagnostics, runtime: paths.runtime });
  containment.options.reports = reports;
  undo.push(() => reports.close());
  if (options.ephemeral && paths.installed) throw new Error("An ephemeral Host cannot use installed Bunny state.");
  const releaseFolder = options.ephemeral ? () => undefined : holdDataFolder(dataDirectory);
  undo.push(releaseFolder);
  // The database is gone but other work of the owner is there: that is no first start, and is said.
  const lost = !options.ephemeral && (statSync(paths.database, { throwIfNoEntry: false })?.size ?? 0) === 0 && ["goals.json", "skydive.json"].some((name) => existsSync(join(dataDirectory, name)));
  const db = new HostDatabase(options.ephemeral ? ":memory:" : paths.database);
  undo.push(() => db.close());
  // Each try waits for a held database, and nobody is answered meanwhile: 5 s are for once, not for every try of a pause.
  let patience = 5_000;
  const wait = (ms: number) => db.db.exec(`PRAGMA busy_timeout=${ms}`);
  containment.options.waiting = (paused) => wait(patience = paused ? 100 : 5_000);
  containment.options.probe = () => {
    wait(100);
    try { db.db.exec("BEGIN IMMEDIATE"); } finally { wait(patience); }
    try { db.db.prepare("INSERT INTO migrations(key) VALUES(?)").run(`probe ${"x".repeat(8_192)}`); db.db.exec("DELETE FROM migrations WHERE key LIKE 'probe %'; COMMIT"); }
    catch (error) { try { db.db.exec("ROLLBACK"); } catch { /* the first error counts */ } throw error; }
  };
  // M-A-3 T9: additive device tables exist before the state marker is reconciled below; never on a request path.
  ensureDeviceSchema(db.db);
  if (options.zeroCostFirstRun && !options.ephemeral) seedZeroCostFirstRun(db);
  containment.options.persist = (type, detail, owner) => {
    db.event(type, owner.taskId ?? null, detail, owner.missionId ?? null);
  };
  db.onFailure = (error, rollbackFailed) => {
    if (rollbackFailed) containment.fatal(error, { subsystem: "persistence" });
    else if (passingFault(error)) containment.pause();
    else
      containment.degrade(
        "*",
        "A persistence boundary failed; new execution requires Host recovery.",
      );
  };
  containment.recoverMarker(false);
  if (lost) void containment.contain(new Error(`Bunny's database was missing or empty at the start, so its tasks and memory are not here. Restore ${paths.database} from a backup if you have one.`), "boundary", { owner: { subsystem: "persistence" } });
  const workspaceRoot =
    options.workspaceRoot ??
    (paths.installed ? process.env.BUNNY_HOST_WORKSPACE : join(dataDirectory, "workspace"));
  if (!workspaceRoot) throw new Error("Configured Bunny workspace root is required.");
  if (!paths.installed && !options.workspaceRoot) mkdirSync(workspaceRoot, { recursive: true });
  const manager = new TaskManager(db, options.root ?? process.cwd(), options.adapters, {
    sessionDirectory: options.ephemeral ? null : paths.sessions,
    dataDirectory,
    containment,
    workspaceRoot,
    ...(options.intelligence ? { intelligence: options.intelligence } : {}),
    ...(options.connections ? { connections:options.connections } : {}),
    ...(options.modelProbes ? { modelProbes: options.modelProbes } : {}),
    ...(options.ma4Fetch ? { ma4Fetch: options.ma4Fetch } : {}),
  });
  undo.push(() => manager.dispose());
  containment.options.persist = (type, detail, owner) =>
    manager.emit(db.event(type, owner.taskId ?? null, detail, owner.missionId ?? null));
  db.onFailure = (error, rollbackFailed) => {
    if (rollbackFailed) containment.fatal(error, { subsystem: "persistence" });
    else if (passingFault(error)) containment.pause();
    else
      containment.degrade(
        "*",
        "A persistence boundary failed; new execution requires Host recovery.",
      );
  };
  // M-A-0 mission layer: additive tables are created, but nothing runs unless missions are enabled.
  const missions = new MissionManager(manager, { dataDirectory, ...options.missions });
  undo.push(() => missions.close());
  // M-A-3 T4: the durable Agent runtime sits above Missions — it owns continuity only, and construction
  // runs the recovery walk after MissionManager.recover() has reconciled the mission rows.
  const agents = new AgentRuntime(db, missions);
  // What the owner stopped or paused before Bunny ended, and the database does not know: held back until it does.
  const unsaved = new UnsavedStops(join(paths.runtime, "unsaved-stops.json")), left = unsaved.left();
  agents.unsaved = unsaved;
  const heldMissions = new Set(left.filter((stop) => stop.kind === "mission.stop").map((stop) => stop.id));
  for (const stop of left) if (stop.kind.startsWith("agent.")) agents.holdBack(stop.id);
  undo.push(() => agents.close());
  // MA4-S2-T1: work continues with no window open only while this Host runs, and only under the owner's policy.
  // A workstation client (Island poll or dashboard stream) seen in the last 20 s counts as an attached window.
  const workstationClients = { seen: 0, streams: 0 };
  // MA4-S2-T2: connected actions — owner-registered folders, the controlled browser, and (tests only) synthetic services —
  // each wrapped by the permission broker. A folder may never contain or sit inside the Host's own state.
  const connected = connectedActions({ db, dataDirectory, protectedPaths: [dataDirectory, dirname(credentialPath), paths.diagnostics, paths.runtime], containment, live: missions.live, ...options.connected });
  undo.push(() => connected.close());
  // MA4-S3-T0: durable local-only beta feedback (opt-in, no remote upload). Survives Host restart via diagnostics dir.
  const betaFeedback = new LocalBetaFeedbackStore({ filePath: join(paths.diagnostics, "beta-feedback.json") });
  const FEEDBACK_ACTIONS = new Set(["feedback.opt_in", "feedback.opt_out", "feedback.status", "feedback.preview", "feedback.submit", "feedback.list", "feedback.export", "feedback.clear", "feedback.delete", "onboarding.get", "onboarding.save", "notification.decide", "notification.prefs", "diagnostics.health"]);
  const ERROR_ACTIONS = new Set(["errors.list", "errors.fixed", "errors.reopen", "errors.clear_fixed", "errors.report"]);
  const ptasks = new PersistentTaskRuntime({
    store: new TaskStore(db),
    roots: connected.roots,
    ...productionTaskDeps(),
    ...options.ptasks,
    executors: [...(options.ptasks?.executors ?? productionTaskDeps().executors), ...connected.executors],
    // A task's browser session (and its profile) ends with the task.
    onTerminal: (taskId) => connected.browser.close(taskId),
    instanceId: manager.instanceId,
    uiAttached: () => workstationClients.streams > 0 || Date.now() - workstationClients.seen < 20_000,
    // MA4-S2-T3: a task change wakes the proactive engine (settling scheduled runs, goal progress) without polling.
    // MA4-S3-T0: preserve taskId so /events?task= and UI projections can follow ptask.* evidence.
    emit: (type, detail, taskId) => { manager.emit(db.event(type, taskId ?? null, detail)); if (type === "ptask.changed") proactive?.wake(); },
    // Started only after this Host holds its port (below), so a lease left by any other instance is a dead Host's.
    exclusive: true,
    saveable: () => containment.saveable(),
  });
  const saveStop = (actor: string) => <T,>(write: () => T, kind: StopKind, id: string) => unsaved.track({ kind, id, actor }, () => containment.save(write));
  // MA4-S2-T3: owner-approved goals, schedules and monitors. It only creates S2-T1 tasks; it executes nothing itself.
  const proactive: ProactiveEngine = new ProactiveEngine({
    store: new ProactiveStore(db), runtime: ptasks, roots: connected.roots,
    sources: options.proactive?.sources ?? null,
    modelAvailable: options.ptasks?.modelAvailable ?? productionTaskDeps().modelAvailable,
    uiAttached: () => workstationClients.streams > 0 || Date.now() - workstationClients.seen < 20_000,
    emit: (type, detail) => manager.emit(db.event(type, null, detail)),
    now: options.proactive?.now, maxSleepMs: options.proactive?.maxSleepMs,
    runResearch: async (question) => {
      const unavailable = noResearch(false);
      if (unavailable) return { ok: false, reason: unavailable };
      if (research.snapshot().some((row) => row.status === "searching" || row.status === "checking" || row.status === "writing"))
        return { ok: false, reason: "Another research is already running. Wait for it or stop it.", transient: true };
      try {
        const parts = await splitQuestion({ question, before: null, ...(await sorter(null, AbortSignal.timeout(30_000))) });
        const planned = research.plan(question, parts);
        research.start(planned.id);
        return { ok: true, id: planned.id };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "The research could not be started.";
        return { ok: false, reason, transient: /already running/i.test(reason) };
      }
    },
    runGoal: async ({ goal, hours, model }) => {
      try {
        const run = goals.start({ goal, hours, model });
        return { ok: true, id: run.id };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "The goal could not be started.";
        return { ok: false, reason, transient: /already running/i.test(reason) };
      }
    },
  });
  manager.setExecutionRuntime({ ptasks, connected, proactive });
  const projects = new ProjectService(missions, agents);
  // Sandbox phase 1: one isolated box per agent in the BunnyA-Sandbox distro. Only a registered, verified project folder
  // can be pulled in, read-only; nothing a box produces is written back here (the diff is for the owner to review).
  const boxes = new BoxManager({
    resolveProject: (id) => { const p = projects.registry.forExecution(id); return { id: p.id, name: p.name, path: p.path }; },
    emit: (type, detail) => manager.emit(db.event(type, null, detail)),
    ...options.boxes,
  });
  undo.push(() => boxes.close());
  // M-A-3 T13.3: Personal Agent ownership, profiles and conversations. Context only; it owns no execution.
  const personalContext = new PersonalAgentContextStore(db);
  const refused = <T,>(work: () => T): T => {
    try {
      return work();
    } catch (error) {
      throw new CommandRefusedError(error instanceof Error ? error.message : "The Host refused this change.");
    }
  };
  /** One Personal Agent's owned Agents and their Missions, read from canonical state. Never another slot's. */
  const ownFacts = (slot: SlotId) => {
    const config = manager.personalAgents.slots.find((row) => row.slot === slot)!;
    const ids = personalContext.owned(slot);
    const owned = ids.length ? agents.snapshot(ids.slice(0, 100)).agents : [];
    const ownMissions = owned.flatMap((agent) => {
      if (!agent.missionId) return [];
      try {
        return [missions.view(missions.mission(agent.missionId))];
      } catch {
        return [];
      }
    });
    return { name: personalAgentName(config.weapon, config.displayName), owned, missions: ownMissions };
  };
  // T13.3 F12/N3/N4: an Agent's open workers follow its owner (closed workers keep their history), within the cap.
  const movingWorkers = (agentId: string, slot: SlotId) =>
    workerStore.open().filter((worker) => worker.slot !== slot && agents.coordinatorFor(worker.parentMissionId)?.id === agentId);
  /** Refuses, before anything changes, a set of ownership moves that would raise any slot above its open-worker cap. */
  const workerRoom = (moves: readonly { agentId: string; slot: SlotId }[]) => {
    const open = workerStore.open();
    const target = new Map(moves.map((move) => [move.agentId, move.slot]));
    const slotAfter = (worker: AgentWorker) => target.get(agents.coordinatorFor(worker.parentMissionId)?.id ?? "") ?? worker.slot;
    for (const slot of new Set(moves.map((move) => move.slot))) {
      const after = open.filter((worker) => slotAfter(worker) === slot).length;
      if (after > WORKER_LIMITS.openPerSlot && after > open.filter((worker) => worker.slot === slot).length)
        throw new CommandRefusedError(`Personal Agent ${slot} would have ${after} open workers (limit ${WORKER_LIMITS.openPerSlot}). Nothing was changed; let some finish or cancel them first.`);
    }
  };
  const recordOwner = (agentId: string, slot: SlotId, actor: string) => {
    const previous = personalContext.assign(agentId, slot, actor, Date.now());
    for (const worker of movingWorkers(agentId, slot)) workerStore.save({ ...worker, slot, updatedAt: Date.now() });
    if (previous === slot) return;
    manager.emit(db.event("personal_agent.owner", null, previous === null ? `Personal Agent ${slot} owns Agent ${agentId}.` : `Agent ${agentId} moved from Personal Agent ${previous} to ${slot} on the workstation.`));
  };
  // M-A-3 T13.3 Gate C: Lotus memory. Every read names its scopes, and the Host derives them from ownership; a request never does.
  const lotus = new LotusStore(db);
  lotus.prune(Date.now());
  lotus.shareOwnerNotes();
  const sharedMemory = new SharedMemory(lotus, localEmbed);
  sharedMemory.later();
  const categories = new CategoryStore(db);
  /** The local chat model that sorts requests and notes. Never a cloud model. */
  const sorter = async (chosen: string | null, signal: AbortSignal) => {
    const base = ollamaBaseUrl();
    const model = await selectOllamaModel({ base, requested: chosen, localOnly: true, signal }).then((choice) => choice.model, () => null);
    return { base, model, context: model ? await localContextTokens(base, model, signal) : null, signal };
  };
  const sortingStops = new AbortController();
  const suggestions = new SuggestionStore(db);
  let sorting: Promise<void> | null = null;
  /** Gives every note that nobody looked at a category, one after the other. What the owner chose is left alone. */
  const sortNotes = () => { sorting ??= (async () => {
    const tried = new Set<string>();
    for (;;) {
      const list = categories.list(), notes = lotus.list(["shared"]);
      const id = list.length ? categories.unsorted(notes.map((note) => note.id)).find((one) => !tried.has(one)) : undefined;
      const note = notes.find((one) => one.id === id);
      if (!note) return;
      tried.add(note.id);
      const found = await chooseCategory({ text: `${note.key}: ${note.value}`, note: true, before: null, categories: list, ...(await sorter(null, sortingStops.signal)) });
      if (found === undefined) return;
      // Meanwhile the owner may have chosen, or removed the category or the note.
      if (lotus.get(note.id) && categories.unsorted([note.id]).length && (found === null || categories.find(found))) { categories.file(note.id, found); manager.emit(db.event("category.sorted", null, "A note was given its category.")); }
    }
  })().catch(() => undefined).finally(() => { sorting = null; }); };
  // Bunny SkyDrive: local-first private cloud vault hosted on this workstation (synced across paired devices via HTTPS).
  const skyDrive = new SkyDriveVault(skyDriveRootFor({ data: dataDirectory, installed: paths.installed, explicit: !!(options.dataDirectory ?? process.env.BUNNY_HOST_DATA_DIRECTORY) }));
  /** The drive as one principal may use it: a device does not get the reports of SkyDives it did not start. */
  const driveFor = (principal: Principal): DeviceDrive => {
    if (principal.kind === "workstation") return skyDrive;
    return driveForDevice(skyDrive, skyDive.reportsOf(actorOf(principal)));
  };
  const runSkyDrive = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof SkyDriveError) throw new CodedRefusal(err.code, err.message, err.status);
      throw err;
    }
  };
  const liveSkydive = new LiveSkydiveEngine({ onTokens: (read, written) => tokenUse.add("live", read, written) });
  // NVIDIA-Labs NOCA (Open Computer Agent): observation-bound, exact-call approval, evidence-gated runtime.
  const noca = new NocaRuntime({
    stateFile: join(dataDirectory, "noca.json"),
    controllers: createLocalNocaControllers({ skyDriveRoot: skyDrive.root }),
    resolveProject: (projectId) => {
      if (!projectId) return null;
      const found = db.projects().find((p) => p.id === projectId || p.name === projectId);
      return found ? { id: found.id, name: found.name, path: found.path } : null;
    },
    onUpdate: (type, detail) => {
      manager.emit(db.event(type, null, detail));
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
  // Bunny Goal: long-running work on one goal. Local models only; it writes only into its own SkyDrive folder.
  const goalModel = async (requested: string | null, signal: AbortSignal) => {
    const base = ollamaBaseUrl();
    const { model, refusal } = await selectOllamaModel({ base, requested, localOnly: true, signal });
    if (!model) throw new Error(refusal ?? "No local Ollama model is available.");
    return { base, model, context: (await localContextTokens(base, model, signal)) ?? 8_192 };
  };
  const tokenUse = new TokenUse(join(dataDirectory, "token-use.json"));
  const researchTokens = new Map<string, number>();
  manager.onTokens = (usage, task) => {
    tokenUse.add(task.tools ? "research" : "task", usage.inputTokens, usage.outputTokens);
    if (task.tools) researchTokens.set(task.id, (researchTokens.get(task.id) ?? 0) + usage.inputTokens + usage.outputTokens);
  };
  /** One run of a research. The owner's tap on "Search the web" approved it: it can only search and read pages, or has no tools. */
  const researchRun = (tools: "web" | "none", prompt: string, ms: number): ResearchRun => {
    const { id } = manager.submit({ prompt, mode: "balanced", tools, constraints: { maxRuntimeMs: ms } });
    const done = new Promise<Awaited<ResearchRun["done"]>>((resolve) => {
      // "done" is announced before the manager saves the terminal record; read it on the next tick.
      const off = manager.onTaskOutput(id, (event) => { if ("done" in event) { off(); setImmediate(() => {
        let ended: OrchTask | null = null, why: string | null = null;
        try {
          ended = manager.db.get(id);
          // A run that Bunny ended itself, for example over its billing, has its reason only in its history.
          why = ended.error ?? (ended.state === "stopped" ? manager.db.taskEvents(id).filter((event) => event.type === "task.stopped").at(-1)?.detail.split(/(?<=\.)\s/)[0] ?? null : null);
        } catch { /* the Host is closing */ }
        const tokens = researchTokens.get(id) ?? 0;
        researchTokens.delete(id);
        resolve({ ok: ended?.state === "completed", output: ended?.output ?? "", error: why, tokens });
      }); } });
    });
    const stop = () => void manager.stop(id, "The research was stopped.").catch(() => undefined);
    try { manager.approve(id); } catch (error) { stop(); throw error; }
    return { done, stop };
  };
  const research = new ResearchDesk(db.db, {
    run: researchRun,
    reader: options.pages ?? (() => pageReader()),
    changed: (row) => {
      manager.emit(db.event("research.changed", null, `Research is ${row.status}.`));
      // It ended by itself, and is saved only once like that. One the owner stopped is no news.
      if (row.status === "completed" || row.status === "failed") manager.emit(db.event(`research.${row.status}`, null, row.question.length > 120 ? `${row.question.slice(0, 119)}…` : row.question));
    },
  });
  /** Why there can be no web research now, in words for the owner; null when it can start. */
  const noResearch = (localOnly: boolean): string | null => {
    if (localOnly || manager.routingPriority === "local_only") return "Everything has to stay on this Mac, so nothing is looked up on the web.";
    const claude = manager.live().find((provider) => provider.id === "claude");
    const reason = claude ? providerProblem(claude, {}) : "Claude is not installed.";
    if (reason) return `Searching the web needs Claude. ${reason}`;
    const allowed = manager.connections.evaluate({ kind: "advice", provider: "claude", model: null, projectId: null, origin: "workstation", route: null });
    return allowed.ok ? null : `Searching the web needs Claude. ${allowed.reason}`;
  };
  const localChat = (kind: TokenKind): GoalChat => async ({ model: requested, messages, schema, maxTokens, signal, temperature = 0.4 }) => {
    const { base, model, context } = await goalModel(requested, signal);
    const reply = await streamLocalChat({ base, model, messages, format: schema, signal, options: { num_ctx: context, num_predict: maxTokens, temperature, presence_penalty: 0 } });
    tokenUse.add(kind, reply.promptTokens, reply.outputTokens);
    return reply;
  };
  const unloadModel = async (model: string) => { await fetch(`${ollamaBaseUrl()}/api/generate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(10_000) }); };
  // Measures the installed models on the jobs a goal is made of; goals then use the best one for each job.
  const modelLab = new ModelLab({
    stateFile: join(dataDirectory, "model-lab.json"),
    models: (signal) => usableLocalModels(ollamaBaseUrl(), signal),
    chat: localChat("test"),
    tryPage,
    unload: unloadModel,
    onUpdate: (type, detail) => manager.emit(db.event(type, null, detail)),
  });
  manager.localScores = () => modelLab.snapshot().scores;
  const goalWindow = async (requested: string | null, signal: AbortSignal) => {
    // An outage here is retried by the model call that follows; a small window is always safe.
    try { return (await goalModel(requested, signal)).context; } catch { signal.throwIfAborted(); return 8_192; }
  };
  const keepAwake = process.platform !== "darwin" ? undefined : () => {
    const child = spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
    child.on("error", () => undefined); // the work still runs; the Mac may just sleep
    return () => { child.kill(); };
  };
  const turn = oneAtATime();
  const goals = new GoalEngine({
    stateFile: join(dataDirectory, "goals.json"),
    turn,
    contextTokens: goalWindow,
    chat: localChat("goal"),
    tryPage,
    pickModel: (role, avoid) => modelLab.best(role, avoid),
    memory: async (about, model, signal) => {
      const base = ollamaBaseUrl();
      // The model is chosen as the request itself chooses it a moment later. When Ollama cannot say where it runs, it counts as not here.
      const reader = await selectOllamaModel({ base, requested: model, localOnly: true, signal }).then((choice) => choice.model, () => null);
      const here = reader !== null && (await runsOnThisMachine(base, reader, signal));
      return memoryBlock(await sharedMemory.find(about, { here, work: true }));
    },
    unload: unloadModel,
    files: {
      list: (folder) => {
        const walk = (path: string): { path: string; size: number; updatedAt: number }[] =>
          skyDrive.list(path).entries.flatMap((entry) => (entry.kind === "folder" ? walk(entry.path) : [{ path: entry.path, size: entry.size, updatedAt: entry.updatedAt }]));
        try { return walk(folder); } catch (error) { if (error instanceof SkyDriveError && error.status === 404) return []; throw error; }
      },
      read: (path) => {
        const file = skyDrive.read(path);
        if (file.encoding !== "utf8") throw new Error("Not a text file.");
        return file.content;
      },
      write: (path, content) => { skyDrive.write(path, { content, encoding: "utf8", actor: "goal" }); },
    },
    onUpdate: (type, detail) => manager.emit(db.event(type, null, detail)),
    keepAwake,
  });
  // Three attackers and a defender on a copy of one of the owner's own projects. It takes a project and nothing else.
  const securityRounds = new SecurityRoundEngine({
    stateFile: join(dataDirectory, "security-rounds.json"),
    folder: join(dataDirectory, "security"),
    project: (id) => { const project = projects.registry.forExecution(id); return { name: project.name, path: project.path }; },
    chat: localChat("security"), contextTokens: goalWindow, turn, tryPage, attackPages, proveAttack, keepAwake,
    pickModel: (role, avoid) => modelLab.best(role, avoid),
    unload: unloadModel,
    onUpdate: (type, detail) => manager.emit(db.event(type, null, detail)),
  });
  // Listens from here on: what the recovery above found was ended by the restart, not by an error of its own.
  reports.attach((what) => manager.emit(db.event("error.reported", null, what)), {
    committed: (event) => !!db.db.prepare("SELECT 1 FROM events WHERE sequence=? AND at=? AND type=?").get(event.sequence, event.at, event.type),
    task: (id) => db.get(id),
    mission: (id) => missions.store.mission(id),
    steps: (missionId) => missions.store.steps(missionId),
    research: () => research.list().filter((row) => row.status === "failed").sort((a, b) => b.changedAt - a.changedAt)[0] ?? null,
    goal: () => { const [run] = goals.snapshot().runs.filter((row) => row.status === "paused").sort((a, b) => b.updatedAt - a.updatedAt); return run ? goals.get(run.id) : null; },
    named: (id) => {
      const agent = agents.store.agent(id);
      if (agent) return [agent.name];
      const looked = research.get(id);
      if (looked) return [looked.question, ...looked.parts.map((part) => part.question)];
      const goal = goals.snapshot().runs.some((row) => row.id === id) ? goals.get(id) : null;
      return goal ? [goal.goal, ...goal.guidance] : [];
    },
  });
  db.onEvent = (event) => reports.saw(event);
  const runSecurity = <T>(fn: () => T): T => {
    try { return fn(); } catch (error) { throw new CodedRefusal("SECURITY_ROUND_REFUSED", error instanceof Error ? error.message : String(error), 409); }
  };
  const runGoal = <T>(fn: () => T): T => {
    try { return fn(); } catch (error) { throw new CodedRefusal("GOAL_REFUSED", error instanceof Error ? error.message : String(error), 409); }
  };
  // Bunny SkyDive: multi-altitude deep-dive research & swarm mode.
  // Fast local-first Ollama path (think:false avoids 60s hidden-reasoning stalls on Qwen3/3.5), falling back to manager.submit.
  const skyDive = new SkyDiveEngine({
    stateFile: join(dataDirectory, "skydive.json"),
    runModel: async ({ prompt, localOnly, model, signal }) => {
      if (signal.aborted) return { ok: false, output: "", model: null, provider: null, error: "Cancelled" };
      if (localOnly) {
        try {
          const ollamaBase = ollamaBaseUrl();
          const { model: chosenModel, refusal } = await selectOllamaModel({ base: ollamaBase, requested: model, localOnly, signal });
          if (refusal) return { ok: false, output: "", model: null, provider: "ollama", error: refusal };
          if (chosenModel) {
            const { think, thinks } = await leastThinking(ollamaBase, chosenModel, signal);
            const chatRes = await fetch(`${ollamaBase}/api/chat`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                model: chosenModel,
                stream: false,
                think,
                options: { num_predict: thinks ? 2_400 : 900, temperature: 0.35 }, // the prompts ask for far less; this only stops a runaway
                messages: [{ role: "user", content: prompt }],
              }),
              signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
            });
            if (chatRes.ok) {
              const data = (await boundedJson(chatRes)) as { message?: { content?: string }; model?: string; done_reason?: string; prompt_eval_count?: number; eval_count?: number };
              tokenUse.add("skydive", data.prompt_eval_count, data.eval_count);
              const content = (data.message?.content ?? "").trim();
              if (content) {
                return { ok: true, output: content, cut: data.done_reason === "length", model: data.model ?? chosenModel, provider: "ollama", error: null };
              }
            }
          }
        } catch {
          if (signal.aborted) return { ok: false, output: "", model: null, provider: "ollama", error: "Cancelled" };
          // Fall through to canonical Host manager.submit below
        }
      }
      return await new Promise((resolveModel) => {
        if (signal.aborted) {
          resolveModel({ ok: false, output: "", model: null, provider: null, error: "Cancelled" });
          return;
        }
        let taskId = "";
        try {
          const submitted = manager.submit({
            prompt,
            mode: "fast",
            override: localOnly ? "ollama" : "auto",
            modelOverride: model,
            constraints: { localOnly },
            executionScope: { access: "read" },
          });
          taskId = submitted.id;
        } catch (err) {
          resolveModel({
            ok: false,
            output: "",
            model: null,
            provider: null,
            error: err instanceof Error ? err.message : String(err),
          });
          return;
        }
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          off();
          signal.removeEventListener("abort", onAbort);
          const rec = (() => {
            try { return manager.db.get(taskId); } catch { return null; }
          })();
          if (!rec) {
            resolveModel({ ok: false, output: "", model: null, provider: null, error: "Task record unavailable" });
            return;
          }
          resolveModel({
            ok: rec.state === "completed",
            output: rec.output || "",
            model: rec.model ?? null,
            provider: rec.provider ?? null,
            error: rec.error ?? (rec.state !== "completed" ? `Task ended in state ${rec.state}` : null),
          });
        };
        const onAbort = () => {
          void manager.stop(taskId).catch(() => undefined); // it may be stopping already
          finish();
        };
        const off = manager.onTaskOutput(taskId, (ev) => {
          if ("done" in ev) setImmediate(finish);
        });
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          const cur = manager.db.get(taskId);
          if (cur && ["completed", "failed", "stopped"].includes(cur.state)) setImmediate(finish);
        } catch { /* ignore */ }
      });
    },
    archiveToSkyDrive: (relPath, markdown, actor) => {
      skyDrive.write(relPath, { content: markdown, encoding: "utf8", actor });
    },
    onUpdate: (eventType, detail) => {
      try { manager.emit(db.event(eventType, null, detail)); } catch { /* ignore if closing */ }
    },
  });
  /** Verified Mission facts and user decisions, read in place as inner-petal sources. They are never copied into Lotus. */
  const missionFacts = (slot: SlotId, list: readonly { id: string; projectId: string | null }[]): LotusMemory[] =>
    list.flatMap((mission) =>
      missions.memory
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
  const memoryScopes = (slot: SlotId): LotusScope[] => [`agent:${slot}`, ...ownProjects(slot).map((id) => `project:${id}` as LotusScope)];
  /**
   * The stem. Without `projectId`: the Agent's own scope plus its Projects. With `projectId`: that Project only — the
   * minimum slice a child worker receives — and only when the Agent owns a Mission there.
   */
  const recall = (slot: SlotId, query: string, limit: number, projectId: string | null = null): LotusMemory[] => {
    // Every Agent also reads the shared memory; a child worker gets its Project's slice and nothing else.
    const common = projectId ? [] : sharedMemory.now(query, { here: true }, limit);
    const facts = ownFacts(slot);
    if (projectId && !facts.missions.some((mission) => mission.projectId === projectId))
      throw new CommandRefusedError("This Personal Agent has no Mission in that Project, so it cannot read its memory.");
    const scopes: LotusScope[] = projectId ? [`project:${projectId}`] : memoryScopes(slot);
    const inScope = projectId ? facts.missions.filter((mission) => mission.projectId === projectId) : facts.missions;
    const own = rank([...lotus.list(scopes), ...missionFacts(slot, inScope)], query, Date.now(), limit);
    return withoutOverruled([...common, ...own]).slice(0, limit);
  };
  /** Session compaction: turns that fall out of retention are folded into the Agent's versioned "Earlier conversation". */
  const compactTurns = (slot: SlotId, dropped: readonly ConversationTurn[], name: string) => {
    if (!dropped.length) return;
    lotus.compact(
      `agent:${slot}`,
      "Earlier conversation",
      dropped.map((turn) => ({
        id: `turn:${turn.id}`,
        scope: `agent:${slot}` as LotusScope,
        layer: "bud" as const,
        key: turn.role === "user" ? "You" : name,
        // The reply's "From memory" lines quote memories that keep their own trust in Lotus; folding them here at host
        // trust would launder model notes and outside text, so only the Host-facts answer is folded.
        value: turn.role === "user" ? turn.text : turn.text.split("\nFrom memory:\n")[0],
        trust: turn.role === "user" ? ("user" as const) : ("host" as const),
        provenance: "host:conversation",
        sources: [],
        revision: 1,
        createdAt: turn.at,
        updatedAt: turn.at,
      })),
      Date.now(),
    );
  };
  // M-A-3 T13.3 Gate D: bounded child workers. Each admitted worker is one child Mission; MissionManager plans, asks
  // for approval, runs and verifies it. The ledger only admits, follows and closes.
  const workerStore = new WorkerStore(db);
  const harnessStore = new HarnessStore(db);
  const skillTools = (skillId: string) => {
    try {
      return missions.skills.get(skillId).requirements;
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
    let view: ReturnType<typeof missions.view>;
    try {
      view = missions.view(missions.mission(worker.childMissionId));
    } catch {
      view = { state: "stopped", steps: [] } as unknown as ReturnType<typeof missions.view>;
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
    manager.emit(db.event("worker.closed", null, `Personal Agent ${worker.slot}'s ${worker.abilityName} worker closed as ${judged.state}: ${judged.reason}`));
    const saved = workerStore.save(next);
    // M-A-3 T14: the result reaches the parent's later steps (and its Lotus recall) as a fact; only a Host-verified worker is a
    // verified fact, anything else stays an unverified conclusion. Then the parent may have been waiting for it to complete.
    try {
      // The verified fact carries Host-written text only; the steps' own summaries (model output) stay unverified.
      if (judged.state === "VERIFIED")
        missions.memory.record(worker.parentMissionId, "verified_fact", `Worker ${worker.abilityName} verified`, `${judged.reason} (${steps.length} step(s), child Mission ${worker.childMissionId}).`, `bunny:verification:worker:${worker.id}`, true);
      missions.memory.record(worker.parentMissionId, "agent_conclusion", `Worker ${worker.abilityName} ${judged.state.toLowerCase()} — reported`, `${judged.reason} ${summary}`.slice(0, 1000), `worker:${worker.id}`, false);
    } catch {
      // A pruned parent keeps no memory.
    }
    try {
      if (missions.mission(worker.parentMissionId).state === "running") missions.schedule(worker.parentMissionId);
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
    const current = onlyStale ? missions.mission(parentMissionId).authorizationId : null;
    for (const worker of workerStore.forParent(parentMissionId)) {
      if (!worker.childMissionId || !OPEN_STATES.includes(worker.state)) continue;
      if (onlyStale) {
        const childAuth = missions.mission(worker.childMissionId).authorizationId;
        const derived = childAuth ? missions.store.authorization(childAuth)?.derivedFrom : undefined;
        if (!derived || derived.authorizationId === current) continue;
      }
      try {
        const state = missions.mission(worker.childMissionId).state;
        if (!["completed", "failed", "stopped"].includes(state)) await missions.stop(worker.childMissionId, reason);
      } catch {
        // A child Mission that cannot be stopped is reconciled from its own state below.
      }
      syncWorker(workerStore.get(worker.id)!);
    }
  };
  missions.tasks.bus.on("event", (event: { missionId?: string | null }) => {
    const missionId = event.missionId;
    if (!missionId) return;
    try {
      const worker = workerStore.byChild(missionId);
      if (worker) syncWorker(worker);
      else if (workerStore.forParent(missionId).length) {
        if (["completed", "failed", "stopped"].includes(missions.mission(missionId).state)) void stopWorkersOf(missionId, "Its parent Mission ended.").catch(() => undefined);
        else {
          void stopWorkersOf(missionId, "Its parent Mission's authority ended (replanned).", true).catch(() => undefined);
          // A worker held while its parent reconciled moves again once the owner has decided.
          if (!parentReconciling(missionId))
            for (const worker of workerStore.forParent(missionId))
              if (worker.childMissionId && OPEN_STATES.includes(worker.state) && missions.mission(worker.childMissionId).state === "running") missions.schedule(worker.childMissionId);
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
      return missions.store.steps(parentMissionId).some((step) => step.reconciliation?.required);
    } catch {
      return false;
    }
  };
  missions.missionPauseGate = (missionId) => {
    const parent = workerStore.byChild(missionId)?.parentMissionId;
    return heldMissions.has(missionId) || agents.blockedForMission(parent ?? missionId) || (!!parent && parentReconciling(parent));
  };
  /** What a Mission asks the shared memory. Null for a phone's Mission, and for team steps and workers: they have their own fixed input. */
  const missionQuestion = (missionId: string): { text: string; allHere: boolean } | null => {
    const mission = missions.mission(missionId);
    const envelope = mission.authorizationId ? missions.store.authorization(mission.authorizationId) : null;
    return !envelope || isRemoteEnvelope(envelope) || !["workstation", "voice:workstation", "agent:workstation"].includes(mission.origin) || missions.agentic.forMission(missionId) || workerStore.byChild(missionId)
      ? null
      : { text: mission.objective, allHere: envelope.providers.localOnly };
  };
  const exclusions = (ids: unknown) => new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  const noteRef = ({ id, key, scope, provenance, revision, localOnly }: LotusMemory) =>
    ({ id, key, scope, provenance, revision, ...(localOnly ? { localOnly } : {}) });

  // Recheck the original note versions right before inference, including dependencies inherited from earlier turns.
  function usableNotes(raw: unknown, here: boolean, exclude: Set<string>): LotusMemory[] | null {
    if (raw == null) return [];
    if (!Array.isArray(raw) || raw.length > 256) return null;
    const notes: LotusMemory[] = [];
    for (const ref of raw) {
      if (typeof ref?.id !== "string" || exclude.has(ref.id)) return null;
      const note = lotus.get(ref.id);
      if (!note || note.scope !== "shared" || note.revision !== ref.revision || (note.localOnly && !here)) return null;
      notes.push(note);
    }
    return notes;
  }

  function currentExchange(raw: unknown, here: boolean) {
    const exchange = readExchange(raw, here);
    if (!exchange || !raw || typeof raw !== "object") return null;
    return usableNotes("notes" in raw ? raw.notes : undefined, here, new Set()) ? exchange : null;
  }

  // Keep a length-constrained draft private until checked. Normal chat still streams
  // immediately. A retry uses the same selected model, permitted history and deadline.
  type ChatAnswer = {
    model?: string; message?: { content?: string; thinking?: string }; load_duration?: number;
    prompt_eval_count?: number; eval_count?: number;
  };
  async function completeChat(input: {
    base: string; model: string; think: boolean | string; context: number | null; signal: AbortSignal;
    system: string; history: {role: string; content: string}[]; question: string;
    mode: ComposerMode; here: boolean; revision: ReturnType<typeof revisionLimit>;
  }) {
    let draft = "", feedback = "", promptTokens = 0, outputTokens = 0;
    const attempts = input.revision && input.here ? 4 : 1;
    let nearest: { count: number; answer: ChatAnswer } | undefined;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const extra = input.revision ? "\n\n" + input.revision.instruction : "";
      const messages = [{ role: "system", content: input.system }, ...input.history,
        { role: "user", content: input.question + extra }];
      // A correction must see the actual draft, but never crowd the original out of context.
      if (draft && messages.reduce((n, m) => n + m.content.length, draft.length + feedback.length) < (input.context ?? 2048)) {
        messages.push({role: "assistant", content: draft}, {role:"user", content: feedback + " Return only the corrected text."});
      } else if (feedback) {
        messages.at(-1)!.content += " " + feedback;
      }
      const response = await fetch(`${input.base}/api/chat`, {
        method: "POST", headers: { "content-type": "application/json" }, signal: input.signal,
        body: JSON.stringify({
          model: input.model, stream: false, think: input.think,
          options: { temperature: input.revision ? (attempt ? 0.5 : 0) : input.mode === "plan" ? 0.25 : 0.35, ...(input.context ? { num_ctx: input.context } : {}) },
          messages,
        }),
      }).catch((error: unknown) => {
        if (nearest && !input.signal.aborted) return null; // Stop still stops; only a lost connection leaves the short answer
        throw error;
      });
      if (!response) break;
      if (!response.ok && nearest) break; // a later correction failed: the earlier short answer still stands
      if (!response.ok) throw new CodedRefusal("INFERENCE_FAILED", localModelProblem(await response.text().catch(() => "")) ?? `Local model returned HTTP ${response.status}.`, 502);
      const payload = await (boundedJson(response) as Promise<ChatAnswer & { done?: boolean; done_reason?: string; error?: string }>).catch((error: unknown) => {
        if (nearest && !input.signal.aborted) return null; // the connection broke while the correction was read
        throw error;
      });
      if (!payload || (payload.error && nearest)) break;
      if (payload.error) throw new CodedRefusal("INFERENCE_FAILED", localModelProblem(payload.error) ?? payload.error, 502);
      if (payload.done === false) payload.done_reason = "length"; // broken off in the middle
      tokenUse.add("chat", payload.prompt_eval_count, payload.eval_count);
      promptTokens += payload.prompt_eval_count ?? 0;
      outputTokens += payload.eval_count ?? 0;
      const problem = input.revision?.problem(payload.message?.content ?? "");
      if (!input.revision) {
        const said = (payload.message?.content ?? "").trim();
        if (!said) throw new CodedRefusal("INFERENCE_FAILED", "The model gave no answer. Try again, or choose another model.", 502);
        // In the text itself: every app that shows the answer then shows that it is not whole.
        if (payload.done_reason === "length") payload.message = { ...payload.message, content: `${said}\n\n(The answer was cut off here.)` };
      }
      if (!problem && (!input.revision || payload.done_reason !== "length")) {
        return { ...payload, prompt_eval_count: promptTokens, eval_count: outputTokens };
      }
      draft = payload.message?.content ?? "";
      const trimmed = payload.done_reason === "length" ? undefined : input.revision?.withoutFiller?.(draft);
      if (trimmed) return { ...payload, message: { ...payload.message, content: trimmed }, prompt_eval_count: promptTokens, eval_count: outputTokens };
      const short = payload.done_reason === "length" ? undefined : input.revision?.shortfall?.(draft);
      if (short && short.count > (nearest?.count ?? 0)) {
        nearest = { count: short.count, answer: { ...payload, message: { ...payload.message, content: `${short.text}\n\n${short.note}` } } };
      }
      feedback = problem ?? "Finish the revision without truncation.";
    }
    if (nearest) return { ...nearest.answer, prompt_eval_count: promptTokens, eval_count: outputTokens };
    throw new CodedRefusal("INFERENCE_FAILED", "Bunny could not produce a complete revision within the requested limits. Try a longer word limit.", 502);
  }

  function chatHistory(raw: unknown, here: boolean, exclude: Set<string>, room: number, owner: boolean) {
    const rows = (Array.isArray(raw) ? raw : []).slice(-12).flatMap(row => {
      if (typeof row?.content !== "string" || !row.content.trim() || (row.private && !here)) return [];
      if (!owner && row.notes != null) return [];
      const notes = usableNotes(row.notes, here, exclude);
      if (!notes) return [];
      return [{ role: row.role === "assistant" ? "assistant" : "user", content: String(row.content), private: row.private === true, notes }];
    });
    const kept = fitHistory(rows, room);
    const inherited = new Map(kept.flatMap(row => row.notes).map(note => [note.id, noteRef(note)]));
    return {
      messages: kept.map(({ role, content }) => ({ role, content })),
      historyMemory: [...inherited.values()],
      privateContext: kept.some(row => row.private || row.notes.some(note => note.localOnly)),
    };
  }
  /**
   * Looks for something worth remembering after the answer or the work is there. One at a time, behind every question that
   * waits for the local model; what cannot be looked at soon is left out.
   */
  let looking: Promise<void> = Promise.resolve(), toLookAt = 0;
  const suggestLater = (about: Omit<Suggestion, "id" | "text" | "createdAt">, find: (model: LocalModel) => Promise<string | null>) => {
    if (toLookAt >= 10) return;
    toLookAt++;
    looking = looking.then(async () => {
      sortingStops.signal.throwIfAborted();
      const release = await localInference.acquire(`suggest-${Date.now()}`, "background", sortingStops.signal);
      try {
        const text = await find(await sorter(null, sortingStops.signal));
        if (text && !lotus.list(["shared"]).some((note) => note.value.toLowerCase() === text.toLowerCase()) && suggestions.add({ ...about, text }, Date.now()))
          manager.emit(db.event("memory.suggested", null, "Bunny suggests something to remember."));
      } finally { release(); }
    }).catch(() => undefined).finally(() => { toLookAt--; });
  };
  const learnFromChat = (typed: string, localOnly: boolean) => suggestLater({ missionId: null, about: null, localOnly }, (model) => findStatement(typed, model));
  const learnFromWork = (event: { type: string; missionId?: string | null }) => {
    if (event.type !== "mission.completed" || !event.missionId) return;
    const id = event.missionId;
    suggestLater({ missionId: id, about: missions.mission(id).title, localOnly: missionQuestion(id)?.allHere ?? true }, async (model) => {
      const question = missionQuestion(id);
      if (!question) return null;
      const report = missions.store.steps(id).flatMap((step) => step.result?.artifactIds ?? []).map((artifact) => missions.artifacts.get(artifact)).filter(({ artifact }) => artifact.location.kind === "inline").map(({ body }) => String(body ?? "")).join("\n\n");
      return findLesson(question.text, report, model);
    });
  };
  manager.bus.on("event", learnFromWork);
  /** A new piece of work for one Personal Agent. Its character shows it, unless what it shows now is not finished yet. */
  const giveWork = async (slot: SlotId, work: Record<string, unknown>, actor: string) => {
    const before = new Set(agents.snapshot().agents.map((agent) => agent.id));
    // agent.create admits synchronously inside agentCommand; diffing before the await leaves no gap for another create.
    const admitted = agentCommand(agents, "agent.create", work, actor);
    const now = agents.snapshot().agents, created = now.find((agent) => !before.has(agent.id) && isUserFacingAgent(agent));
    const result = await admitted;
    if (!created) throw new Error("The Agent was admitted but could not be identified for ownership.");
    recordOwner(created.id, slot, actor);
    const config = manager.personalAgents, shown = now.find((agent) => agent.id === config.slots.find((row) => row.slot === slot)?.agentId);
    if (!shown || ["COMPLETED", "FAILED", "STOPPED"].includes(shown.state))
      manager.configurePersonalAgents(
        config.slots.map((row) => (row.slot === slot ? { ...row, agentId: created.id, active: true } : row)),
        config.revision,
        new Set(now.filter(isUserFacingAgent).map((agent) => agent.id)),
      );
    return { result, created };
  };
  /** What the owner told this agent alone. Its conversation and its own guesses never go along: the work may run in the cloud. */
  const ownNotes = (slot: SlotId | null, text: string): LotusMemory[] => {
    const notes = slot === null ? [] : lotus.list([`agent:${slot}`]).filter((note) => note.trust === "user" && note.provenance.startsWith("user:"));
    const fitting = rank(notes, text, Date.now(), 8);
    return [...fitting, ...notes.filter((note) => !fitting.includes(note))].slice(0, 8);
  };
  manager.taskMemory = (task, here) => {
    // A Mission's steps read each other's results, so a private entry needs a Mission that stays here as a whole.
    const question = task.mission ? missionQuestion(task.mission.missionId) : task.memory ? { text: task.routingPrompt ?? task.prompt, allHere: true } : null;
    if (!question || task.executionPlan?.complexity === "C1") return "";
    const category = task.mission ? categories.ofMission(task.mission.missionId) : null;
    const first = category ? new Set([...categories.notes()].filter(([, id]) => id === category.id).map(([note]) => note)) : undefined;
    const entries = [...ownNotes(task.mission ? slotForMission(task.mission.missionId) : null, question.text),
      ...sharedMemory.now(question.text, { here: here && question.allHere && onThisMachine(ollamaBaseUrl()), work: !!task.mission, first })];
    // The number only: phones see a task's events, never what is remembered.
    if (entries.length) manager.emit(db.event("memory.used", task.id, `${entries.length} ${entries.length === 1 ? "entry" : "entries"} from the memory went along.`));
    return memoryBlock(entries);
  };
  missions.missionPromptFacts = (missionId) => workerStore.byChild(missionId)?.context ?? [];
  // M-A-3 T14: a parent completes only once its workers have reported; only Host-verified workers count as verified.
  missions.missionDelegated = (missionId) => {
    const ran = workerStore.forParent(missionId).filter((worker) => worker.childMissionId);
    const closed = ran.filter((worker) => worker.state === "CLOSED");
    const verified = closed.filter((worker) => worker.result?.verified === true).length;
    const open = ran.filter((worker) => OPEN_STATES.includes(worker.state));
    const awaitingOwner = open.filter((worker) => { try { return missions.mission(worker.childMissionId!).state === "waiting_for_approval"; } catch { return false; } }).length;
    return { open: open.length, awaitingOwner, verified, unverified: closed.length - verified };
  };
  // M-A-3 T13.3 Gate F: the Personal Agent that owns a Mission, directly or through one of its workers.
  const slotForMission = (missionId: string | null): SlotId | null => {
    if (!missionId) return null;
    const worker = workerStore.byChild(missionId);
    if (worker) return worker.slot;
    const agent = agents.coordinatorFor(missionId);
    return agent ? personalContext.ownerOf(agent.id) : null;
  };
  let fairness: FairnessSettings = readFairness((db.db.prepare("SELECT value FROM settings WHERE key=?").get(FAIRNESS_SETTING) as { value: string } | undefined)?.value);
  const heldSince = new Map<string, number>();
  const liveBySlot = (): Partial<Record<SlotId, number>> => {
    const live: Partial<Record<SlotId, number>> = {};
    for (const mission of missions.store.missionsIn(["running"])) {
      const slot = slotForMission(mission.id);
      if (slot === null) continue;
      const count = missions.store.steps(mission.id).filter((step) => step.state === "running" || step.state === "verifying").length;
      if (count) live[slot] = (live[slot] ?? 0) + count;
    }
    return live;
  };
  const memoryUsedPercent = () => (1 - availableMemoryBytes() / totalmem()) * 100;
  missions.missionAdmissionGate = (missionId) => {
    const slot = slotForMission(missionId);
    if (slot === null) return null;
    const now = Date.now();
    for (const id of heldSince.keys()) if (id !== missionId && !missions.admissionHolds.has(id)) heldSince.delete(id);
    const waiting = [...missions.admissionHolds.keys()].flatMap((id) => {
      const other = id === missionId ? null : slotForMission(id);
      return other === null ? [] : [{ slot: other, since: heldSince.get(id) ?? now }];
    });
    const verdict = admitStep({ slot, settings: fairness, live: liveBySlot(), waiting, since: heldSince.get(missionId) ?? now, now, memoryUsedPercent: memoryUsedPercent() });
    if (verdict.admit) { heldSince.delete(missionId); return null; }
    if (!heldSince.has(missionId)) heldSince.set(missionId, now);
    return `${verdict.code}: ${verdict.reason}`;
  };
  // M-A-3 T9R-F02 (D3/D5): admission-time liveness of the device behind a one-time answer or a staged change. A
  // revoked, signed-out or expired device's earlier answers never authorize anything again.
  missions.deviceActive = (actor) => {
    if (!actor.startsWith("device:")) return true;
    const row = db.db.prepare("SELECT d.created_at AS createdAt, d.revoked_at AS revokedAt, p.last_seen_at AS lastSeenAt FROM devices d LEFT JOIN device_presence p ON p.device_id=d.id WHERE d.id=?").get(actor.slice("device:".length)) as { createdAt: number; revokedAt: number | null; lastSeenAt: number | null } | undefined;
    return !!row && row.revokedAt === null && !lockedOut(db.db).has(actor.slice("device:".length)) && row.createdAt + DEVICE_SESSION_MS > Date.now() && deviceExpiresAt(row.createdAt, row.lastSeenAt ?? null) > Date.now();
  };
  // M-A-3 T9: one stable installation identity (persisted) plus this boot's epoch; a phone pins the first and
  // refuses to act on a view from another Host or an earlier epoch.
  const hostIdentity = { hostId: stableHostId(db.db), epoch: manager.instanceId, startedAt: Date.now() };
  const presence = new DevicePresence(db.db);
  const ledger = new OperationLedger();
  const deviceStreams = new DeviceStreams();
  const deviceCommands = new WindowLimiter(60, 60_000);
  const deviceReads = new WindowLimiter(300, 60_000);
  const deviceStreamOpens = new WindowLimiter(30, 60_000);
  const readWork = workReader(db.db);
  let presentationRevision = 0;
  const installedIdentity = releaseIdentity();
  const snapshot = (after: number): HostSnapshot => {
    const canonical = {
      ...manager.snapshot(after),
      missions: missions.snapshot(),
      agents: agents.snapshot(),
      persistentTasks: ptasks.snapshot(),
      proactive: proactive.snapshot(),
    };
    const retainedFrom = Number(
      (db.db.prepare("SELECT COALESCE(MIN(sequence),0) n FROM events").get() as { n: number }).n,
    );
    // A bound Agent whose Mission slid out of the fifteen-newest dashboard window would lose its steps, progress,
    // result and permission asks in the Personal Agent projection below (a running step would even report
    // "No step is admitted right now"). The bound Agents' Missions are fetched by id and added to the projection
    // input; a pruned Mission leaves the slot on its agent-derived state.
    const missionWindow = canonical.missions?.missions ?? [];
    const windowIds = new Set(missionWindow.map((mission) => mission.id));
    const boundIds = new Set((manager.personalAgents?.slots ?? []).map((slot) => slot.agentId).filter(Boolean) as string[]);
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
        extraMissions.push(missions.view(missions.mission(id)));
      } catch {
        // The Mission row is gone (pruned or foreign id): the slot falls back to agent-derived state.
      }
    }
    return {
      ...canonical,
      release: installedIdentity,
      presentation: projectHostActivity(
        canonical,
        missions.store.runs({ limit: 100 }),
        retainedFrom,
        ++presentationRevision,
      ),
      // M-A-3 T13: projected here, before any device redaction (it reads executor params and task events).
      personalAgents: projectPersonalAgents({
        config: manager.personalAgents,
        agents: canonical.agents?.agents ?? [],
        missions: [...missionWindow, ...extraMissions],
        tasks: canonical.tasks,
        now: Date.now(),
      }),
      harnesses: {
        schema: HARNESS_SCHEMA,
        harnesses: harnessViews({
          accounts: manager.connections.views(),
          providers: canonical.providers ?? [],
          tests: harnessStore.tests(),
          completed: harnessStore.completed(),
          platform: process.platform,
        }),
      },
      sessionLedger: sessionLedgerView({
        sessionId: manager.instanceId,
        rows: manager.sessionLedger.rows(),
        connections: manager.connections.views(),
        usage: manager.connections.usage(),
        providerUsage: canonical.providerUsage?.providers ?? [],
        slotFor: slotForMission,
      }),
      scheduler: {
        priority: manager.routingPriority,
        fairness,
        live: liveBySlot(),
        held: [...missions.admissionHolds].map(([missionId, reason]) => ({ missionId, slot: slotForMission(missionId), reason, since: heldSince.get(missionId) ?? null })),
        memoryUsedPercent: Math.round(memoryUsedPercent()),
      },
      routingLearning: manager.policy.view(),
      routingLedger: routingLedgerView(manager.routingStore, 12),
      voicePersonalization: personalizationView(),
      characterAppearance: appearanceStore.view(),
      uiTheme: uiThemeStore.view(),
      widgets: widgetStore.view(),
      uiStudio: uiStudioStore.view(),
      boxes: boxes.view(),
      skydrive: skyDrive.summary(),
      skydive: skyDive.snapshot(),
      goals: goals.snapshot(),
      security: securityRounds.snapshot(),
      modelLab: modelLab.snapshot(),
      tokenUse: tokenUse.snapshot(),
      research: research.snapshot(),
      sharedMemory: { total: lotus.count("shared"), byMeaning: sharedMemory.byMeaning, entries: (() => { const of = categories.notes(); return lotus.list(["shared"]).slice(0, 200).map((note) => (of.has(note.id) ? { ...note, category: of.get(note.id) } : note)); })(), categories: categories.list(), suggestions: suggestions.open(), work: categories.missions((canonical.missions?.missions ?? []).map((mission) => mission.id)) },
      noca: noca.snapshot(),
      personalAgentContext: (() => {
        const byId = new Map((canonical.agents?.agents ?? []).map((agent) => [agent.id, agent]));
        return {
          schema: PERSONAL_AGENT_CONTEXT_SCHEMA,
          foreground: personalContext.foreground(),
          slots: SLOT_IDS.map((slot) => ({
            slot,
            owned: personalContext.owned(slot).flatMap((agentId) => {
              const agent = byId.get(agentId);
              return agent ? [{ agentId, missionId: agent.missionId, state: agent.state }] : [];
            }),
            profile: personalContext.profile(slot),
            turns: personalContext.turns(slot),
            memories: (() => {
              const projectScopes = new Set<LotusScope>();
              for (const agentId of personalContext.owned(slot)) {
                const missionId = byId.get(agentId)?.missionId;
                if (!missionId) continue;
                try {
                  const projectId = missions.mission(missionId).projectId;
                  if (projectId) projectScopes.add(`project:${projectId}`);
                } catch {
                  // A Mission whose row is no longer retained adds no Project boundary.
                }
              }
              return lotus.list([`agent:${slot}`, ...projectScopes]).slice(0, 60);
            })(),
            workers: workerStore.forSlot(slot),
          })),
          abilities: workerStore.abilities(),
        };
      })(),
    };
  };
  // M-A-3 T13.3 Gate G (§21): owner voice preferences. The foreground Personal Agent speaks as itself through Bunny.
  const voicePreferences = new VoicePersonalizationStore(db);
  // M-A-3 T13.3 Gate H (§25): presentation only. Paired devices draw it but cannot change it.
  const appearanceStore = new CharacterAppearanceStore(db);
  // Visual Experience 2.0: the shared UI theme. Presentation only; paired devices read it and keep their own local look.
  const uiThemeStore = new UiThemeStore(db);
  // Widget Design Studio: presentation only. Paired devices read the layout and cannot write it.
  const widgetStore = new WidgetStore(db);
  // UI Studio (OpenUI-style generator): presentation data plus ordinary tool-free Host tasks; workstation only.
  const uiStudioStore = new UiStudioStore(db);
  const UI_RESTARTED = "the Host restarted before this finished";
  const UI_TERMINAL = new Set(["completed", "failed", "stopped"]);
  const uiFailed = (problems: string[]): SettledVersion => ({ state: "failed", html: null, htmlSha256: null, problems, rawReply: null, provider: null, model: null });
  const settleUi = (versionId: string, taskId: string, prefix: string[] = []) => {
    let task: ReturnType<typeof manager.db.get> | null = null;
    try { task = manager.db.get(taskId); } catch { task = null; }
    const result = task ? settleVersion({ state: task.state, output: task.output, error: task.error, provider: task.provider, model: task.model }) : uiFailed([UI_RESTARTED]);
    const saved = uiStudioStore.settle(versionId, prefix.length && result.state === "failed" ? { ...result, problems: [...prefix, ...result.problems] } : result, Date.now());
    if (saved) manager.emit(db.event("ui_studio.version", taskId, `UI Studio version ${saved.n} is ${saved.state}.`));
  };
  /** Settling never stops the Host: an unreadable result fails the version instead (closed database: next boot settles it). */
  const settleUiSafely = (versionId: string, taskId: string, prefix: string[] = []) => {
    try {
      settleUi(versionId, taskId, prefix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_INVALID_STATE") return;
      console.warn(`UI Studio could not settle version ${versionId}: ${error instanceof Error ? error.message : String(error)}`);
      try { uiStudioStore.settle(versionId, uiFailed([...prefix, "Bunny could not read the result of this generation."]), Date.now()); } catch { /* the next boot pass retries */ }
    }
  };
  const watchUiTask = (versionId: string, taskId: string) => {
    // "done" is announced before the manager saves the terminal record; settle on the next tick.
    const off = manager.onTaskOutput(taskId, (event) => { if ("done" in event) { off(); setImmediate(() => settleUiSafely(versionId, taskId)); } });
  };
  /** One ordinary tool-free, read-scope task; the design's project is never the task's project. */
  const submitUiTask = (prompt: string, routingPrompt: string, localOnly: boolean): string =>
    manager.submit({ prompt, routingPrompt, mode: "balanced", override: "auto", constraints: { localOnly }, executionScope: { access: "read" } }).id;
  /** Submits one generation and settles the version when it ends. */
  const submitUi = (version: UiVersion, prompt: string, routingPrompt: string, localOnly: boolean): UiVersion => {
    try {
      const task = { id: submitUiTask(prompt, routingPrompt, localOnly) };
      uiStudioStore.linkTask(version.id, task.id);
      if (UI_TERMINAL.has(manager.db.get(task.id).state)) settleUiSafely(version.id, task.id);
      else watchUiTask(version.id, task.id);
    } catch (error) {
      uiStudioStore.settle(version.id, uiFailed([error instanceof Error ? error.message : "The Host could not start this generation."]), Date.now());
    }
    return uiStudioStore.version(version.id)!;
  };
  // Polish (spec 2026-12-01): critique task → findings → revise task → the normal generation settle.
  /** A finished critique: stop if the design went away, settle the version, or submit the revise step. */
  const settleCritiqueStep = (versionId: string, taskId: string, prefix: string[] = []) => {
    const version = uiStudioStore.version(versionId);
    const design = version ? uiStudioStore.design(version.designId) : null;
    if (!version || !design || version.state !== "generating" || version.stage !== "critique") return;
    let task: ReturnType<typeof manager.db.get> | null = null;
    try { task = manager.db.get(taskId); } catch { task = null; }
    const outcome = task ? settleCritique({ state: task.state, output: task.output, error: task.error, provider: task.provider, model: task.model }) : { kind: "settled" as const, result: uiFailed([UI_RESTARTED]), findings: null };
    if (outcome.kind === "settled") {
      const result = prefix.length && outcome.result.state === "failed" ? { ...outcome.result, problems: [...prefix, ...outcome.result.problems] } : outcome.result;
      const saved = uiStudioStore.settle(versionId, result, Date.now(), outcome.findings ?? undefined);
      if (saved) manager.emit(db.event("ui_studio.version", taskId, `UI Studio version ${saved.n} is ${saved.state}.`));
      return;
    }
    const base = version.baseVersionId ? uiStudioStore.version(version.baseVersionId) : null;
    if (!base?.html) { uiStudioStore.settle(versionId, uiFailed(["The version being polished is no longer available."]), Date.now(), outcome.findings); return; }
    if (!uiStudioStore.beginRevise(versionId, outcome.findings, Date.now())) return;
    try {
      // The design's local-only switch as it is now, not as it was when the polish started.
      const reviseId = submitUiTask(revisePrompt(base.html, outcome.findings), reviseRoutingPrompt(design.title), design.localOnly);
      uiStudioStore.linkTask(versionId, reviseId);
      if (UI_TERMINAL.has(manager.db.get(reviseId).state)) settleUiSafely(versionId, reviseId);
      else watchUiTask(versionId, reviseId);
    } catch (error) {
      uiStudioStore.settle(versionId, uiFailed([error instanceof Error ? error.message : "The Host could not start the revision."]), Date.now());
    }
  };
  /** Like settleUiSafely: a critique that cannot be read fails the version and never stops the Host. */
  const settleCritiqueSafely = (versionId: string, taskId: string, prefix: string[] = []) => {
    try {
      settleCritiqueStep(versionId, taskId, prefix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_INVALID_STATE") return;
      console.warn(`UI Studio could not settle the review for ${versionId}: ${error instanceof Error ? error.message : String(error)}`);
      try { uiStudioStore.settle(versionId, uiFailed([...prefix, "Bunny could not read the result of this review."]), Date.now()); } catch { /* the next boot pass retries */ }
    }
  };
  const watchCritique = (versionId: string, taskId: string) => {
    const off = manager.onTaskOutput(taskId, (event) => { if ("done" in event) { off(); setImmediate(() => settleCritiqueSafely(versionId, taskId)); } });
  };
  const startPolish = (design: UiDesign, base: UiVersion, focus: string | null): UiVersion => {
    const version = uiStudioStore.addVersion(design.id, { instruction: polishInstruction(focus), baseVersionId: base.id, kind: "polish", focus }, Date.now());
    try {
      const critiqueId = submitUiTask(critiquePrompt(base.html ?? "", focus), critiqueRoutingPrompt(design.title), design.localOnly);
      uiStudioStore.linkCritiqueTask(version.id, critiqueId);
      if (UI_TERMINAL.has(manager.db.get(critiqueId).state)) settleCritiqueSafely(version.id, critiqueId);
      else watchCritique(version.id, critiqueId);
    } catch (error) {
      uiStudioStore.settle(version.id, uiFailed([error instanceof Error ? error.message : "The Host could not start this review."]), Date.now());
    }
    return uiStudioStore.version(version.id)!;
  };
  const uiText = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const uiInstruction = (value: unknown, empty: string) => {
    const text = uiText(value);
    if (!text) throw new Error(empty);
    if (text.length > UI_STUDIO_LIMITS.instruction) throw new Error(`Keep it under ${UI_STUDIO_LIMITS.instruction} characters.`);
    return text;
  };
  const uiDesign = (id: unknown) => {
    const found = uiStudioStore.design(uiText(id).slice(0, 100));
    if (!found) throw new Error("That design no longer exists.");
    return found;
  };
  const uiVersion = (id: unknown) => {
    const found = uiStudioStore.version(uiText(id).slice(0, 100));
    if (!found) throw new Error("That version no longer exists.");
    return found;
  };
  function uiStudioCommand(action: string, data: Record<string, unknown>): unknown {
    switch (action) {
      case "ui.design.create": {
        const prompt = uiInstruction(data.prompt, "Describe the UI you want.");
        const projectId = uiText(data.projectId).slice(0, 200) || null;
        if (projectId) projects.registry.get(projectId);
        const design = uiStudioStore.createDesign({ title: cleanTitle(data.title, prompt), projectId, localOnly: data.localOnly === true }, Date.now());
        const version = submitUi(uiStudioStore.addVersion(design.id, { instruction: prompt, baseVersionId: null }, Date.now()), createPrompt(prompt), prompt, design.localOnly);
        return { design: uiStudioStore.design(design.id), version };
      }
      case "ui.design.refine": {
        const design = uiDesign(data.designId);
        const base = uiVersion(data.fromVersion);
        if (base.designId !== design.id || base.state !== "ready" || !base.html) throw new Error("Refine starts from a ready version of this design.");
        if (new TextEncoder().encode(base.html).length > UI_STUDIO_LIMITS.refineBaseBytes) throw new Error("This page is too large to refine reliably; start a new design or refine an earlier, smaller version");
        const instruction = uiInstruction(data.instruction, "Say what to change.");
        return { version: submitUi(uiStudioStore.addVersion(design.id, { instruction, baseVersionId: base.id }, Date.now()), refinePrompt(base.html, instruction), instruction, design.localOnly) };
      }
      case "ui.version.retry": {
        const previous = uiVersion(data.versionId);
        if (previous.state !== "rejected" && previous.state !== "failed") throw new Error("Only a rejected or failed version can be tried again.");
        const design = uiDesign(previous.designId);
        const base = previous.baseVersionId ? uiStudioStore.version(previous.baseVersionId) : null;
        if (previous.kind === "polish") {
          if (!base || base.state !== "ready" || !base.html) throw new Error("The version being polished is no longer available.");
          if (uiStudioStore.polishRunning(design.id)) throw new Error("A polish is already running for this design.");
          return { version: startPolish(design, base, previous.focus) };
        }
        if (previous.baseVersionId && (!base || base.state !== "ready" || !base.html)) throw new Error("The version this one refined is no longer available.");
        const prompt = base?.html ? refinePrompt(base.html, previous.instruction) : createPrompt(previous.instruction);
        return { version: submitUi(uiStudioStore.addVersion(design.id, { instruction: previous.instruction, baseVersionId: previous.baseVersionId }, Date.now()), prompt, previous.instruction, design.localOnly) };
      }
      case "ui.version.polish": {
        const base = uiVersion(data.versionId);
        const design = uiDesign(base.designId);
        if (base.state !== "ready" || !base.html) throw new Error("Polish starts from a ready version of this design.");
        if (new TextEncoder().encode(base.html).length > UI_STUDIO_LIMITS.refineBaseBytes) throw new Error("This page is too large to polish reliably; polish an earlier, smaller version.");
        if (uiStudioStore.polishRunning(design.id)) throw new Error("A polish is already running for this design.");
        return { version: startPolish(design, base, cleanFocus(data.focus)) };
      }
      case "ui.design.rename":
        return { design: uiStudioStore.rename(uiDesign(data.designId).id, uiText(data.title), Date.now()) };
      case "ui.design.delete":
        uiStudioStore.deleteDesign(uiDesign(data.designId).id);
        return { deleted: true };
      case "ui.design.set_local_only": {
        const design = uiDesign(data.designId);
        const localOnly = data.localOnly === true;
        if (design.localOnly && !localOnly && data.confirmed !== true) throw new Error("Later versions of this design may be sent to cloud models. Confirm to turn local-only off.");
        return { design: uiStudioStore.setLocalOnly(design.id, localOnly, Date.now()) };
      }
      case "ui.version.get":
        return { version: uiVersion(data.versionId) };
      case "ui.version.save": {
        const version = uiVersion(data.versionId);
        if (version.state !== "ready" || !version.html) throw new Error("Only a ready version can be saved.");
        const target = checkSaveTarget(typeof data.relativePath === "string" ? data.relativePath : "");
        if (!target.ok) throw new Error(target.reason);
        const project = projects.registry.forExecution(uiText(data.projectId).slice(0, 200));
        const root = canonicalPath(project.path);
        const full = resolve(root, target.path);
        if (!withinPath(root, full)) throw new Error("The path must stay inside the project folder.");
        mkdirSync(dirname(full), { recursive: true });
        if (!withinPath(root, canonicalPath(dirname(full)))) throw new Error("The path must stay inside the project folder.");
        try {
          writeFileSync(full, version.html, { flag: data.overwrite === true ? "w" : "wx" });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("A file already exists there; choose Overwrite to replace it.");
          throw error;
        }
        manager.emit(db.event("ui_studio.saved", null, `UI Studio saved version ${version.n} to ${target.path} in project ${project.name} (sha256 ${version.htmlSha256?.slice(0, 12)}).`));
        return { path: target.path, sha256: version.htmlSha256 };
      }
      default:
        throw new Error("Unknown UI Studio action.");
    }
  }
  function personalizationView(): VoicePersonalizationView {
    const preferences = voicePreferences.preferences();
    const speakers = SPEAKER_IDS.map((id) => {
      const config = id === "bunny" ? null : manager.personalAgents.slots.find((row) => `${row.slot}` === id);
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
      personalContext.foreground(),
      manager.personalAgents.slots.map((row) => ({ slot: row.slot, name: personalAgentName(row.weapon, row.displayName), style: row.style })),
      (slot) => personalContext.profile(slot).personality,
    );
  // M-A-3 T10: the voice session. Workstation-only; the worker runs contained in a Bunny-owned job and nothing starts until a workstation opens it.
  const voice = new VoiceSessionManager({
    hostEpoch: hostIdentity.epoch,
    dataDirectory,
    launch: launchVoiceWorker,
    workerExtraArgs: options.voice?.workerExtraArgs,
    recognitionOnly: options.voice?.recognitionOnly,
    persona: () => {
      const speaker = currentSpeaker();
      const preferences = voicePreferences.preferences();
      const id = speakerId(speaker);
      return { speaker: id, instruction: personalizedInstruction(SPOKEN_CHAT_INSTRUCTION, speaker, preferences), voice: preferences.voices[id] ?? null };
    },
    chat: {
      submit: (prompt, routingPrompt) => {
        // Local, tool-free routing only: a voice turn never reaches a hosted or tool-capable route on its own.
        const task = manager.submit({ prompt, routingPrompt, memory: true, mode: "fast", override: "auto", constraints: { localOnly: true, offlineOnly: true } });
        const remoteModels = manager.live().find((entry) => entry.id === task.provider)?.remoteModels;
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
        manager.approveVoiceTurn(taskId);
      },
      queued: (taskId) => localInference.isWaiting(taskId),
      onOutput: (taskId, listener) => manager.onTaskOutput(taskId, listener),
      // T12 RES-04: the canonical state of a refused spoken question, so a reviewed one leaves the waiting count.
      taskState: (taskId) => {
        try {
          return db.get(taskId).state;
        } catch {
          return null;
        }
      },
      // H8: the recorded output of a non-streaming task, spoken when no deltas arrived.
      output: (taskId) => {
        try {
          return db.get(taskId).output || null;
        } catch {
          return null;
        }
      },
      stop: async (taskId) => {
        await manager.stop(taskId, "Voice turn stopped by the user.");
      },
    },
    agents: {
      rows: () =>
        agents.snapshot().agents.map((row) => ({
          id: row.id,
          name: row.name,
          state: row.state,
          // The consent revision the Agent's authorization carries; pause and stop ignore it, resume checks it.
          revision: row.authorization?.revision ?? 0,
        })),
      personalStatus: () => {
        const speaker = personalContext.foreground();
        if (speaker === "bunny") return null;
        const facts = ownFacts(speaker);
        const live = facts.owned.filter((agent) => !["COMPLETED", "FAILED", "STOPPED"].includes(agent.state)).map((agent) => ({ id: agent.id, missionId: agent.missionId }));
        return { text: answerFromOwnFacts({ ...facts, question: "" }), live };
      },
      facts: () => {
        const tasks = manager.snapshot(0).tasks;
        const agentRows = agents.snapshot().agents;
        // H7: tasks waiting for approval, plus the canonical pending mission requests and agent authorizations.
        let missionViews: { id?: string; title: string; requests: { resolvedAt?: number | null }[] }[] = [];
        try {
          missionViews = missions.snapshot().missions;
        } catch {
          missionViews = [];
        }
        const approvals: ApprovalFact[] = pendingApprovalFacts({ tasks, missions: missionViews, agents: agentRows });
        return hostFactsFrom({
          agents: agentRows,
          mission: (id) => {
            try {
              return agents.missions.get(id).mission;
            } catch {
              return null;
            }
          },
          approvals: () => approvals,
          taskModel: (taskId) => tasks.find((task) => task.id === taskId)?.model ?? null,
          // T12 F5: every canonical Mission record, plain and team, so a Mission's completion is answerable without an Agent.
          allMissions: () => missions.store.missions(40).map((mission) => ({ ...mission, steps: missions.store.steps(mission.id) })),
        });
      },
      command: async (action, id, revision) => {
        await agentCommand(agents, action, { id, revision }, "workstation");
      },
      // T12: the canonical Mission stop with the workstation actor. Never folded into agent.stop.
      missionStop: async (missionId) => {
        await missionCommand(missions, "mission.stop", { id: missionId }, { local: true, actor: "workstation" });
      },
      // T12 RES-02: every Mission that has not finished, from the canonical store by state (the recency window never hides a running one).
      activeMissions: () => missions.store.missionsIn(VOICE_UNFINISHED_MISSION_STATES).map(voiceMissionFact),
      // T12 RES-02: one Mission by id from canonical state, for the confirm-time stop check.
      mission: (missionId) => {
        try {
          return voiceMissionFact(missions.store.mission(missionId));
        } catch {
          return null;
        }
      },
      // T12 RES-01: waiting voice drafts counted by state, never from the 40-newest window.
      pendingVoiceDrafts: () => missions.store.missionsIn(["draft", "planning", "waiting_for_approval"]).filter((mission) => mission.origin?.startsWith("voice:")).length,
      // T12 F3: a spoken Mission DRAFT through the canonical mission.create (fast, local-only). It is not approved or started here.
      draftMission: async ({ objective, projectId }) => {
        const result = await missionCommand(missions, "mission.create", { objective, mode: "fast", localOnly: true, projectId }, { local: true, actor: "voice:workstation" });
        const view = result.mission as { id: string; title: string; state: string };
        return { id: view.id, title: view.title, state: view.state };
      },
      // T12: registered Projects by id and name only, for resolving a spoken Project name.
      projects: () => missions.tasks.db.projects().map((project) => ({ id: project.id, name: project.name })),
    },
    accounts:()=>manager.connections.deviceView(),
    journal: (type, detail) => manager.emit(db.event(type, null, detail)),
  });
  /** Ollama's last list of the models stored here, kept so that an answer does not disappear when Ollama is closed. */
  const storedHereFile = join(dataDirectory, "stored-models.json");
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
      hostIdentity,
      viewer: viewerOf(principal, presence),
      missions: base.missions ? missions.remoteVerdicts(base.missions, principal.kind !== "device", actorOf(principal)) : base.missions,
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
                            const refusal = missions.safeRefusal(() => missions.deviceAgenticRefusal(agent.missionId!));
                            return { remoteOffer: { answerable: !refusal, reason: refusal } };
                          })()
                        : {}),
                      pending: agent.authorization.pending.map((item) => {
                        const refusal = missions.safeRefusal(() => missions.deviceRequestRefusal(missions.store.request(item.id)));
                        return { ...item, remote: { answerable: !refusal, reason: refusal } };
                      }),
                    },
                  }
                : agent,
            ),
          }
        : base.agents,
      devices: (base.devices ?? []).map((row) => {
        const lastSeenAt = presence.lastSeen(row.id);
        const revokedAt = "revokedAt" in row ? (row as { revokedAt?: number | null }).revokedAt : null;
        const { revokedAt: _hidden, ...rest } = row as typeof row & { revokedAt?: number | null };
        return { ...rest, revoked: revokedAt != null || lockedOut(db.db).has(row.id), lastSeenAt, expiresAt: deviceExpiresAt(row.createdAt, lastSeenAt) };
      }),
    };
    // Voice is workstation-only: a device projection never carries it.
    if (principal.kind === "device") {
      const { personalAgentContext: _private, harnesses: _harnesses, sessionLedger: _ledger, scheduler: _scheduler, routingLearning: _learning, routingLedger: _routingLedger, voicePersonalization: _voicePreferences, ...shared } = withVerdicts;
      // The errors of this Bunny are for the owner at the workstation, not even that there was one.
      const events = shared.events.filter((event) => event.type !== "error.reported");
      const device = withOwnAnswers(dashboardSnapshot(deviceSnapshot({ ...shared, events, skydive: skyDive.snapshot(actorOf(principal)), skydrive: driveFor(principal).summary() }, principal, presence)), base.tasks, principal, storedHere);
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
      withVerdicts.presentation.work = readWork(base.tasks, base.missions?.missions ?? [], withVerdicts);
    }
    return { ...withVerdicts, voice: voice.snapshot() };
  };
  manager.remoteConfigured = !!process.env.BUNNY_REMOTE_ORIGIN || existsSync(paths.remote);
  if (existsSync(paths.remote)) {
    // A damaged file leaves the address unknown; it must not stop the whole Host from starting.
    try {
      const { url } = JSON.parse(readFileSync(paths.remote, "utf8")) as { url?: unknown };
      if (typeof url === "string") manager.remoteUrl = url;
    } catch { console.error("remote.json could not be read; the phone address is unknown until it is written again."); }
  }
  else {
    // The address the owner saved here. A tunnel worker's remote.json, where there is one, stays the authority.
    const savedRemote = (db.db.prepare("SELECT value FROM settings WHERE key='remote_address'").get() as { value: string } | undefined)?.value;
    if (savedRemote) { manager.remoteUrl = savedRemote; manager.remoteConfigured = true; }
  }
  let pairing: { codeHash: string; expiresAt: number } | null = null;
  // Per-client limit stops guessing from one source; the global cap stops header rotation.
  // Pairing codes carry 96 bits of entropy, so both limits are defence in depth.
  const clientAttempts = new FailureLimiter(5, 600000);
  const globalAttempts = new FailureLimiter(100, 600000, 1);
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const host = req.headers.host ?? "";
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(host))
      return json(res, { error: "Host header rejected." }, 403);
    if (req.headers.origin || req.headers["sec-fetch-site"] === "cross-site")
      return json(res, { error: "Use the authenticated same-origin application bridge." }, 403);
    const address = req.url ?? "/";
    if (!URL.canParse(address, `http://${host}`)) return json(res, { error: "Invalid address." }, 400);
    const path = new URL(address, `http://${host}`);
    if(path.pathname === "/health" && req.method === "GET") return json(res,{app:"Bunny-A",instanceId:manager.instanceId,pid:process.pid,...containment.snapshot(),
      });
    // M-A-3 T9R-F02 (D4): only an exact "Bearer <credential>" header authenticates; a bare or other-scheme value is no credential.
    const bearer=/^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
    const local=equal(bearer,token);
    // M-A-3 T9: every request re-authenticates the device: present, unrevoked, within its lifetime and idle bound.
    const auth=local || !bearer ? null : authenticateDevice(db.db,hash(bearer));
    const device:DevicePrincipal | null=auth?.ok ? auth.device : null;
    if(device) { registerDiagnosticSecret(bearer); DEVICE_RESPONSES.add(res); }
    if(path.pathname === "/pair" && req.method === "POST") {
      if(!containment.allows("http")) return json(res,{error:new HostUnavailableError().message},503);
      const key=String(req.headers["x-bunny-pair-client"] ?? "bridge").slice(0,80);const now=Date.now();
      if(clientAttempts.blocked(key,now)) return json(res,{error:"Pairing attempts limited. Try again later."},429);
      const reject=(status:number,error:string)=>{clientAttempts.fail(key,now);globalAttempts.fail("*",now);return json(res,{error},status);};
      try {
        const input=await body(req);
        // The request body may finish after the code expires. Check at redemption.
        const redeemedAt = Date.now();
        if(!pairing || pairing.expiresAt <= redeemedAt || !equal(hash(text(input.code,100)),pairing.codeHash)) {
          // Only a wrong code meets the limit for everyone: strangers who guess do not lock out the owner's phone.
          if(globalAttempts.blocked("*",now)) return json(res,{error:"Pairing attempts limited. Try again later."},429);
          return reject(403,"Invalid or expired pairing code.");
        }
        const deviceToken=randomBytes(32).toString("base64url");const id=randomUUID();
        registerDiagnosticSecret(deviceToken);
        db.db.prepare("INSERT INTO devices VALUES(?,?,?,?,NULL)").run(id,deviceName(input.name),hash(deviceToken),redeemedAt);
        pairing=null;clientAttempts.succeed(key);manager.emit(db.event("device.paired",null,`Paired device ${id}`));
        return json(res, { token: deviceToken, deviceId: id, hostId: hostIdentity.hostId });
      } catch {
        return reject(400, "Pairing request failed.");
      }
    }
    if (!local && !device)
      return json(res, { error: "Authentication required.", code: auth && !auth.ok ? auth.code : "AUTH_REQUIRED" }, 401);
    const principal: Principal = device ?? { kind: "workstation" };
    const actor = actorOf(principal);
    const drive = driveFor(principal);
    if (device) {
      // Paired-device load is bounded per device; the workstation is unchanged.
      const limiter = path.pathname === "/command" ? deviceCommands : path.pathname === "/events" ? deviceStreamOpens : deviceReads;
      const wait = limiter.take(device.id);
      if (wait !== null)
        return json(res, { error: "Too many requests from this device. Try again shortly.", code: "RATE_LIMITED", retryAfterMs: wait }, 429, { "retry-after": String(Math.max(1, Math.ceil(wait / 1000))) });
      // Paused, the Host no longer waits for the database at every request.
      if (!presence.touch(device.id, path.pathname)) containment.pause();
    }
    let action = "";
    let operationId: string | null = null;
    let began = false;
    /** What the command was given, to keep the owner's words out of a report about it. */
    let given: Record<string, unknown> = {};
    try {
      const after = Number(path.searchParams.get("after") ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) throw new CommandRefusedError("Invalid event cursor.");
      if (local && (path.pathname === "/state" || path.pathname === "/events")) workstationClients.seen = Date.now();
      if (req.method === "GET" && path.pathname === "/state") {
        const view = viewFor(after, principal);
        // Workstation only: a paired device always gets its own redacted projection in full.
        const held = local ? parseSectionTags(req.headers[STATE_SECTIONS_HEADER]) : null;
        return json(res, held ? stateDelta(view as unknown as Record<string, unknown>, held) : view);
      }
      if (req.method === "GET" && path.pathname === "/browser") {
        // Pages, addresses and pictures of the owner's work: never for a paired device.
        if (!local) throw new WorkstationRequiredError("The browser view stays on the workstation.");
        return json(res, await missions.live.view(path.searchParams.get("id")?.slice(0, 200) || undefined));
      }
      if (req.method === "GET" && path.pathname === "/events") {
        if (local) { workstationClients.streams++; res.once("close", () => { workstationClients.streams--; workstationClients.seen = Date.now(); }); }
        if (device && !deviceStreams.admit(device.id))
          return json(res, { error: "Too many open activity streams for this device.", code: "RATE_LIMITED", retryAfterMs: 5000 }, 429, { "retry-after": "5" });
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        // Deliver the authenticated handshake even when the caller is already at the journal head.
        res.flushHeaders();
        const taskId = path.searchParams.get("task");
        // ?task=<id> streams one task's normalized events (the Host-side streamEvents for that session).
        const read = (from: number) => {
          if (device) return db.deviceEvents(taskId, from).map((event) => ({ ...event, detail: publicEventDetail(event.type) }));
          return taskId ? db.taskEvents(taskId, from) : db.events(from);
        };
        // Device identity, revocation and expiry are checked for every delivery, including an already-open
        // stream; revocation also closes the device's open streams at once (DeviceStreams).
        const tokenHash = hash(bearer);
        const stillAuthorized = () => local || deviceStillValid(db.db, device!.id, tokenHash);
        const closeStream = streamSse(res, manager.bus, read, after, containment, stillAuthorized);
        if (device) res.once("close", deviceStreams.add(device.id, closeStream));
        return;
      }
      if (req.method === "POST" && path.pathname === "/chat/stream") {
        if (!local) return json(res, { error: "Streaming chat requires workstation access." }, 403);
        const input = await body(req);
        const rawText = typeof input.input === "string" ? input.input : typeof input.prompt === "string" ? input.prompt : "";
        if (!rawText.trim()) return json(res, { error: "Message cannot be empty." }, 400);
        const rawMode = typeof input.mode === "string" ? input.mode.toLowerCase() : "ask";
        const mode: ComposerMode = rawMode === "plan" || rawMode === "build" || rawMode === "skydive" ? rawMode : "ask";
        const projects = db.projects().map((p) => ({ id: p.id, name: p.name, path: p.path }));
        const prepared = prepareComposerPrompt({
          input: rawText,
          mode,
          projectId: typeof input.projectId === "string" ? input.projectId : null,
          extraRefs: Array.isArray(input.attachments) ? input.attachments.filter((x): x is string => typeof x === "string") : [],
          acceptanceCriteria: Array.isArray(input.acceptanceCriteria) ? input.acceptanceCriteria.filter((x): x is string => typeof x === "string") : [],
          verifyCommand: typeof input.verifyCommand === "string" ? input.verifyCommand : null,
          projects,
          skyDrive,
        });

        res.writeHead(200, {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.flushHeaders();
        const emitLine = (obj: Record<string, unknown>) => {
          if (!res.destroyed && !res.writableEnded) res.write(`${JSON.stringify(obj)}\n`);
        };

        const ollamaBase = ollamaBaseUrl();
        const requestedModel = typeof input.model === "string" && input.model.trim() && input.model !== "auto" ? input.model.trim() : null;
        const thinkEnabled = input.think === true;
        const exclude = exclusions(input.excludedMemoryIds);

        const controller = new AbortController();
        const idle = idleAbort(options.chatIdleMs ?? CHAT_IDLE_MS);
        res.once("close", () => { idle.clear(); controller.abort(); });
        const startedAt = Date.now();
        try {
          const { model: chosenModel, refusal } = await selectOllamaModel({ base: ollamaBase, requested: requestedModel, localOnly: input.localOnly === true, signal: controller.signal });
          if (!chosenModel) {
            emitLine({ type: "fallback", reason: refusal ?? "No local Ollama model available." });
            res.end();
            return;
          }
          const speakerPersona = typeof input.speakerPersona === "string" ? input.speakerPersona.trim().slice(0, 1200) : "";
          const finalSystemPrompt = speakerPersona
            ? `${prepared.systemPrompt}\n\n${speakerPersona}`
            : prepared.systemPrompt;
          const selectedAt = Date.now();
          const [here, context, think, preparationMs] = await Promise.all([
            runsOnThisMachine(ollamaBase, chosenModel, controller.signal),
            localContextTokens(ollamaBase, chosenModel, controller.signal),
            thinkEnabled || leastThinking(ollamaBase, chosenModel, controller.signal).then(result => result.think),
            sharedMemory.prepare(rawText).then(() => Date.now() - selectedAt),
          ]);
          const rankingAt = Date.now();
          const remembered = sharedMemory.now(rawText, { here, exclude });
          const retrievalMs = preparationMs + Date.now() - rankingAt;
          const question = withMemory(remembered, prepared.enrichedPrompt);
          const history = chatHistory(input.history, here, exclude, historyRoom(context, finalSystemPrompt.length + question.length), true);
          emitLine({
            type: "meta",
            memory: remembered.map(noteRef),
            historyMemory: history.historyMemory,
            privateContext: history.privateContext,
            mode: prepared.mode,
            slashCommand: prepared.slashCommand,
            model: chosenModel,
            provider: "ollama",
            think: thinkEnabled,
            attachments: prepared.attachments.map((a) => ({
              ref: a.ref,
              kind: a.kind,
              label: a.label,
              lines: a.lines,
              bytes: a.bytes,
              truncated: a.truncated,
              ok: a.ok,
              error: a.error,
            })),
          });
          const providerAt = Date.now();
          let firstTokenAt: number | null = null;
          let loadMs: number | null = null;
          idle.touch();
          const revision = prepared.mode === "ask" && !prepared.attachments.length ? revisionLimit(rawText, history.messages) : undefined;
          if (revision) {
            const answer = await completeChat({
              base: ollamaBase, model: chosenModel, think, context, system: finalSystemPrompt,
              history: history.messages, question, mode: prepared.mode, here, revision,
              signal: AbortSignal.any([controller.signal, idle.signal]),
            });
            const visible = Date.now();
            if (thinkEnabled && answer.message?.thinking) emitLine({type:"thinking", delta:answer.message.thinking});
            emitLine({ type: "delta", delta: answer.message!.content!.trim() });
            emitLine({
              type: "done", model: answer.model ?? chosenModel, provider: "ollama",
              timing: { selectionMs: selectedAt - startedAt, retrievalMs,
                loadMs: answer.load_duration == null ? null : answer.load_duration / 1e6,
                providerWaitMs: visible - providerAt, firstTokenMs: visible - startedAt },
              durationMs: visible - startedAt, inputTokens: answer.prompt_eval_count, outputTokens: answer.eval_count,
            });
            res.end();
            learnFromChat(rawText, input.localOnly === true);
            return;
          }
          const chatRes = await fetch(`${ollamaBase}/api/chat`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              model: chosenModel,
              stream: true,
              think,
              options: { temperature: prepared.mode === "plan" ? 0.25 : 0.35, ...(context ? { num_ctx: context } : {}) },
              messages: [
                { role: "system", content: finalSystemPrompt },
                ...history.messages,
                { role: "user", content: question },
              ],
            }),
            signal: AbortSignal.any([controller.signal, idle.signal]),
          });
          if (!chatRes.ok || !chatRes.body) {
            emitLine({ type: "fallback", reason: localModelProblem(await chatRes.text().catch(() => "")) ?? `Ollama returned HTTP ${chatRes.status}` });
            res.end();
            return;
          }
          const reader = chatRes.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          let inputTokens = 0;
          let outputTokens = 0;
          let finalModel = chosenModel;
          // Only an answer with a real end is a finished one; a broken-off one says so instead of `done`.
          let finished = false, broken: string | null = null, said = "", looked = 0;
          const consume = (line: string) => {
            if (!line.trim()) return;
            try {
              const part = JSON.parse(line) as {
                model?: string;
                message?: { content?: string; thinking?: string };
                done?: boolean;
                done_reason?: string;
                load_duration?: number;
                prompt_eval_count?: number;
                eval_count?: number;
                error?: string;
              };
              if (part.error) {
                broken ??= localModelProblem(part.error) ?? part.error;
                return;
              }
              if (part.model) finalModel = part.model;
              if (part.message?.content) firstTokenAt ??= Date.now();
              if (typeof part.load_duration === "number") loadMs = part.load_duration / 1e6;
              if (part.message?.thinking && thinkEnabled) emitLine({ type: "thinking", delta: part.message.thinking });
              if (part.message?.content) {
                said += part.message.content;
                emitLine({ type: "delta", delta: part.message.content });
              }
              if (part.done) {
                finished = true;
                if (part.done_reason === "length") broken ??= "The answer reached the length limit of the model and breaks off here.";
                inputTokens = part.prompt_eval_count ?? 0;
                outputTokens = part.eval_count ?? 0;
                tokenUse.add("chat", inputTokens, outputTokens);
              }
            } catch {
              // Ignore malformed partial frame
            }
          };
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              idle.touch();
              buf += decoder.decode(value, { stream: true });
              let nl: number;
              while ((nl = buf.indexOf("\n")) >= 0) {
                consume(buf.slice(0, nl));
                buf = buf.slice(nl + 1);
              }
              if (said.length - looked >= 400) {
                looked = said.length;
                if (repeats(said)) broken ??= "The model kept repeating itself, so Bunny stopped it.";
              }
              if (buf.length > 500_000 || said.length > 4_000_000) broken ??= "The model's answer was far too long and was stopped.";
              if (broken) break; // leaving closes the connection, which stops the model
            }
            buf += decoder.decode();
            if (!broken) consume(buf);
          } finally {
            await reader.cancel().catch(() => {});
          }
          if (!finished) broken ??= "The model stopped in the middle of the answer.";
          if (!said.trim()) broken ??= "The model gave no answer. Try again, or choose another model.";
          if (broken) {
            emitLine({ type: "error", error: broken });
            res.end();
            learnFromChat(rawText, input.localOnly === true);
            return;
          }
          emitLine({
            type: "done",
            model: finalModel,
            provider: "ollama",
            timing: {
              selectionMs: selectedAt - startedAt, retrievalMs, loadMs,
              providerWaitMs: firstTokenAt === null ? null : firstTokenAt - providerAt,
              firstTokenMs: firstTokenAt === null ? null : firstTokenAt - startedAt,
            },
            durationMs: Date.now() - startedAt,
            inputTokens,
            outputTokens,
          });
          res.end();
          learnFromChat(rawText, input.localOnly === true);
        } catch (err) {
          if (!controller.signal.aborted) {
            emitLine({ type: "error", error: err instanceof Error ? err.message : "Streaming chat failed." });
          }
          if (!res.writableEnded) res.end();
        }
        return;
      }
      if (req.method !== "POST" || path.pathname !== "/command")
        return json(res, { error: "Not found" }, 404);
      // The workstation may upload a whole SkyDrive file (base64 adds a third); paired devices keep the small limit.
      const input = await body(req, local ? Math.ceil(SKYDRIVE_MAX_FILE_BYTES * 1.4) : undefined);
      if (input.action !== "skydrive.write" && Number(req.headers["content-length"] ?? 0) > 4_000_000) throw new CodedRefusal("REQUEST_TOO_LARGE", "Request too large.", 413);
      // Body delivery can be delayed while another request revokes the device. Revalidate at dispatch.
      if (device) {
        const currentAuth = authenticateDevice(db.db, hash(bearer));
        if (!currentAuth.ok) return json(res, { error: "Authentication required.", code: currentAuth.code }, 401);
      }
      action = typeof input.action === "string" ? input.action.slice(0, 100) : "";
      // M-A-3 T9: default-deny paired-device role, checked before anything is read or dispatched.
      if (device) assertDeviceAction(action);
      const data = record(input.data ?? {});
      given = data;
      if (device && Object.keys(data).length > MAX_DEVICE_FIELDS) throw new CommandRefusedError("The request has too many fields.");
      // Whatever a phone may do with a task, it never does it with a run of a research, also when it knows its id.
      if (device && Object.values(data).some((value) => typeof value === "string" && value.length <= 200 && db.ofResearch(value)))
        throw new WorkstationRequiredError("Research on the web stays on the workstation.");
      // A view from another Host or an earlier epoch never drives a command; nothing below executes.
      if (input.expect !== undefined) {
        const expect = record(input.expect);
        if (expect.hostId !== undefined && expect.hostId !== hostIdentity.hostId)
          throw new CodedRefusal("HOST_IDENTITY_CHANGED", "This is not the Bunny-A Host this view came from. Nothing was changed.", 409);
        if (expect.epoch !== undefined && expect.epoch !== hostIdentity.epoch)
          throw new CodedRefusal("HOST_EPOCH_CHANGED", "The Host restarted after this view was loaded. Nothing was changed; review the current state.", 409);
      }
      // Idempotency: a retried operation id returns its recorded outcome and never executes twice.
      if (input.operationId !== undefined) {
        if (typeof input.operationId !== "string" || !OPERATION_ID.test(input.operationId))
          throw new CommandRefusedError("Invalid operation id.");
        if (mutating(action)) {
          const prior = ledger.get(actor, input.operationId);
          if (prior && prior.action !== action)
            throw new CodedRefusal("OPERATION_CONFLICT", "This operation id was already used for a different action.", 409);
          if (prior?.state === "in_progress")
            throw new CodedRefusal("OPERATION_IN_PROGRESS", "The Host is still applying this operation.", 409);
          operationId = input.operationId;
          if (prior) {
            const operation = { id: operationId, state: prior.state, replayed: true };
            if (prior.state === "applied") return json(res, { snapshot: viewFor(after, principal), operation });
            return json(
              res,
              { requestId: containment.context.getStore()?.owner.requestId, error: prior.error, code: prior.code, operation },
              prior.status ?? 400,
            );
          }
          ledger.begin(actor, operationId, action);
          began = true;
        }
      }
      let task: OrchTask | undefined;
      let pairCode: string | undefined;
      let session: AgentSession | undefined;
      let extra: { timing?: { classificationMs: number }; mission?: unknown; data?: unknown; agents?: unknown; agent?: unknown; voice?: VoiceSnapshot } = {};
      const safeActions = new Set([
        "stop",
        "mission.stop",
        "device.revoke", // a lost phone is locked out in any state
        "session.get",
        "mission.get",
        "capability.list",
        "skill.list",
        "inbox.list",
        "trigger.list",
        "agent.list",
        "agent.get",
        // M-A-3 T9: holding or stopping an Agent must work exactly when the Host is degraded.
        "agent.stop",
        "agent.pause",
        "agent.authorization.deny",
        "agent.authorization.revoke",
        "skydive.cancel",
        "goalrun.stop",
        "goalrun.pause",
        "securityround.stop",
        "research.stop",
        "modellab.stop",
        "live_skydive.stop",
        "live_skydive.status",
        "noca.stop",
        "noca.list",
        "noca.get",
        "operation.status",
        // M-A-3 T10: stopping audio, releasing devices and cancelling a proposal never wait for a degraded Host.
        ...VOICE_SAFE_ACTIONS,
        ...PTASK_SAFE_ACTIONS,
        ...PROACTIVE_SAFE_ACTIONS,
        "feedback.status",
        "feedback.preview",
        "feedback.list",
        "feedback.export",
        "feedback.submit",
        "feedback.delete",
        "feedback.clear",
        "feedback.opt_in",
        "feedback.opt_out",
        "onboarding.get",
        "onboarding.save",
        "notification.decide",
        "notification.prefs",
        "diagnostics.health",
        // The list of errors is needed most when something is broken.
        ...ERROR_ACTIONS,
      ]);
      if (!safeActions.has(action)) containment.assertAccepting("http");
      if (typeof input.action === "string" && AGENT_ACTIONS.has(input.action)) {
        if (!local && input.action === "agent.create" && data.steps !== undefined)
          throw new CommandRefusedError("Remote devices cannot supply executable Agent graphs.");
        if (
          !local &&
          Object.keys(data).some((k) => !["id", "revision"].includes(k)) &&
          input.action.startsWith("agent.authorization.")
        )
          throw new CommandRefusedError("Remote approval can only answer the exact Host offer.");
        extra = await agentCommand(agents, input.action, data, actor);
      } else if (typeof input.action === "string" && PTASK_ACTIONS.has(input.action)) {
        const reply = await ptaskCommand(ptasks, input.action, data, actor, connected, proactive, saveStop(actor));
        extra = { data: device ? longTaskReplyFor(reply, manager.snapshot(0).tasks, device.id) : reply };
      } else if (typeof input.action === "string" && ERROR_ACTIONS.has(input.action)) {
        if (!isTrustedLocalActor(actor)) throw new WorkstationRequiredError("The list of errors stays on the workstation.");
        const id = typeof data.id === "string" ? data.id.slice(0, 80) : "";
        if (input.action === "errors.list") {
          // Answered on its own: the app takes a failure here for an older Host without this command, and the list is
          // needed most when the rest of the answer cannot be made.
          let view: HostSnapshot | undefined;
          try { view = viewFor(after, principal); } catch { /* the list alone is worth more */ }
          if (began && operationId) ledger.finish(actor, operationId, { state: "applied", status: 200 });
          return json(res, { ...(view ? { snapshot: view } : {}), data: reports.list() });
        }
        if (input.action === "errors.fixed") extra = { data: { report: reports.fixed(id) } };
        else if (input.action === "errors.reopen") extra = { data: { report: reports.reopen(id) } };
        else if (input.action === "errors.clear_fixed") extra = { data: { cleared: reports.clearFixed() } };
        else extra = { data: { report: reports.appCrash(data) } };
      } else if (typeof input.action === "string" && FEEDBACK_ACTIONS.has(input.action)) {
        if (input.action !== "notification.decide" && !isTrustedLocalActor(actor)) throw new WorkstationRequiredError("Beta feedback, onboarding and diagnostics stay on the Windows workstation.");
        const cat = data.category as BetaFeedbackCategory;
        if (input.action === "feedback.opt_in") { betaFeedback.setOptIn(true); extra = { data: { optedIn: true } }; }
        else if (input.action === "feedback.opt_out") { betaFeedback.setOptIn(false); extra = { data: { optedIn: false } }; }
        else if (input.action === "feedback.status") extra = { data: { optedIn: betaFeedback.isOptedIn(), count: betaFeedback.list().length } };
        else if (input.action === "feedback.preview") extra = { data: betaFeedback.previewEntry({ now: Date.now(), category: cat, summary: String(data.summary ?? ""), details: String(data.details ?? "") }) };
        else if (input.action === "feedback.submit") extra = { data: betaFeedback.submit({ now: Date.now(), category: cat, summary: String(data.summary ?? ""), details: String(data.details ?? "") }) };
        else if (input.action === "feedback.list") extra = { data: { entries: betaFeedback.list() } };
        else if (input.action === "feedback.export") extra = { data: betaFeedback.exportLocal() };
        else if (input.action === "feedback.delete") extra = { data: { deleted: betaFeedback.deleteEntry(String(data.id ?? "").slice(0, 80)) } };
        else if (input.action === "feedback.clear") { betaFeedback.clearHistory(); extra = { data: { cleared: true } }; }
        else if (input.action === "onboarding.get") extra = { data: readOnboarding(db.db) };
        else if (input.action === "onboarding.save") {
          const ollama = manager.live().find((provider) => provider.id === "ollama");
          extra = { data: saveOnboarding(db.db, data.state ?? data, { available: ollama?.availability === "ready" || ollama?.availability === "busy", models: ollama?.models ?? [], remoteModels: ollama?.remoteModels ?? [] }) };
        }
        else if (input.action === "notification.prefs") extra = { data: saveNotificationPrefs(db.db, data.prefs ?? data) };
        else if (input.action === "notification.decide") {
          const sequence = Number(data.sequence);
          const audience = local ? "workstation" : `device:${device?.id ?? "unknown"}`;
          extra = { data: decideStoredNotification(db.db, { sequence, audience, localHour: new Date().getHours(), deviceContext: local ? undefined : { isPairedDevice: true, revoked: false, connected: true } }) };
        }
        else if (input.action === "diagnostics.health") {
          const tasks = manager.db.tasks();
          const terminal = new Set(["completed", "failed", "stopped"]);
          const snap = proactive.snapshot();
          const ollama = manager.live().find((provider) => provider.id === "ollama");
          const deviceRows = db.db.prepare("SELECT id, revoked_at AS revokedAt FROM devices").all() as { id: string; revokedAt: number | null }[];
          const activeDevices = deviceRows.filter((item) => item.revokedAt == null);
          const connectedDevices = activeDevices.filter((item) => {
            const seen = presence.lastSeen(item.id);
            return seen !== null && Date.now() - seen <= 120_000;
          }).length;
          const mem = process.memoryUsage();
          extra = { data: buildOperationalHealthSummary({
            now: Date.now(),
            ollamaReachable: ollama?.availability === "ready" || ollama?.availability === "busy",
            localModels: (ollama?.models ?? []).filter((model) => !(ollama?.remoteModels ?? []).includes(model)),
            activeTaskCount: tasks.filter((task) => !terminal.has(task.state)).length,
            taskFailureCount: tasks.filter((task) => task.state === "failed").length,
            activeSchedules: snap.status.scheduled,
            missedSchedules: 0,
            activeMonitors: snap.status.monitoring,
            unreadableMonitors: snap.corrupt.filter((row) => row.kind === "monitor").length,
            localFoldersCount: connected.roots.list().length,
            pairedDevices: activeDevices.length,
            connectedDevices,
            rssMB: mem.rss / 1_000_000,
            heapUsedMB: mem.heapUsed / 1_000_000,
            cpuMedianPct: 0,
            backgroundEnabled: readOnboarding(db.db)?.preferences.backgroundExecutionOptIn === true,
            resumeOnStartEnabled: false,
            lastRecoveryAt: null,
            recoveredTasks: 0,
            reconciliationWaiting: tasks.filter((task) => task.reconciliation?.required).length,
            corruptRecordCount: snap.corrupt.length,
          }) };
        }
      } else if (typeof input.action === "string" && PROACTIVE_ACTIONS.has(input.action)) {
        extra = { data: await proactiveCommand(proactive, input.action, data, actor) };
      } else if (typeof input.action === "string" && VOICE_ACTIONS.has(input.action)) {
        // Device principals never reach here: assertDeviceAction refuses every voice action (default-deny).
        if (device) throw new WorkstationRequiredError("Voice requires the workstation on the Windows Host.");
        extra = { voice: await voiceCommand(voice, input.action, data) };
      } else if (typeof input.action === "string" && input.action.startsWith("connections.")) {
        if(input.action==="connections.review_request") {
          manager.emit(db.event("connections.review_requested",null,"A paired viewer requested an account review on the Windows workstation."));
        } else {
          if(!local)throw new WorkstationRequiredError("AI accounts, credentials and provider permissions are managed on the Windows workstation.");
          await manager.connections.command(input.action,data,actor);
          // T13.3 F7: the owner's own pause, resume or disconnect of a route supersedes a harness.disable record of it.
          if(["connections.pause","connections.resume","connections.disconnect"].includes(input.action))harnessStore.forgetRoute(String(data.id ?? ""));
          if(["connections.check","connections.resume","connections.accept_account"].includes(input.action))await manager.discover();
        }
      } else if (typeof input.action === "string" && MISSION_ACTIONS.has(input.action)) {
        // M-A-3 T13.3: a Personal Agent's worker runs with that Agent's Project memory, so it is released only on the
        // workstation. A device may still read and stop it.
        if (!local && ["mission.approve", "mission.start", "mission.respond", "mission.retry"].includes(input.action)) {
          const target = input.action === "mission.respond"
            ? (() => { try { return missions.store.request(String(data.requestId ?? "")).missionId; } catch { return ""; } })()
            : String(data.id ?? "");
          if (target && workerStore.isWorkerMission(target)) throw new WorkstationRequiredError("A Personal Agent's worker is approved on the workstation (Windows Host).");
        }
        // The Mission's first step starts inside this command, so its question is read ahead.
        if (local && ["mission.approve", "mission.start", "mission.retry"].includes(input.action)) {
          let goal = "";
          try { goal = missions.mission(String(data.id)).objective; } catch { /* the command itself says what is wrong with the id */ }
          await sharedMemory.prepare(goal);
        }
        const category = local && input.action === "mission.create" && typeof data.categoryId === "string" ? categories.find(data.categoryId) : null;
        // The category's agent does the work. With every place taken Bunny coordinates it itself, so a category never holds work up.
        if (category?.slot && agents.store.countActive() < AGENT_LIMITS.maxActiveAgents) {
          const { approvals: wanted, ...work } = data, approvals = approvalMode(wanted);
          const { created } = await giveWork(category.slot, work, actor);
          extra = { mission: approvals ? missions.startByMode(created.missionId!, approvals, actor) : missions.mission(created.missionId!) };
        } else {
          const work = () => missionCommand(missions, input.action as string, data, { local, actor });
          extra = await (input.action === "mission.stop" ? unsaved.track({ kind: "mission.stop", id: String(data.id ?? "").slice(0, 200), actor }, work) : work());
        }
        if (category) categories.setMission((extra as { mission: { id: string } }).mission.id, category.id);
      }
      else if (typeof input.action === "string" && input.action.startsWith("project.")) {
        try {
          const result = await projects.command(input.action, data, local, device?.id);
          extra = { data: device && action === "project.artifact" ? deviceArtifactRead(result, (stepId) => { try { return !!missions.store.step(stepId).team; } catch { return false; } }) : result };
        } catch (error) {
          const message = error instanceof Error ? error.message : "Project command refused.";
          // A paired device never receives local folder paths inside refusal text.
          throw new CommandRefusedError(device ? hidePaths(message) : message);
        }
      } else
        switch (input.action) {
          case "submit": {
            const submitted = validateSubmit(data);
            // A paired device queues chat for review; folders and verification checks are workstation settings.
            if (device && (submitted.verify || submitted.constraints.workingDirectory))
              throw new WorkstationRequiredError("Task folders and verification checks are set on the workstation (Windows Host).");
            // M-A-3 T13.1: optional, owner-enabled hosted advice. Null (the common case) leaves routing unchanged;
            // the Host fetches it itself, so no client field can supply or shape it. A paired device never spends the
            // owner's hosted allowance or sends its text to TypeSafe. A dropped connection cancels the wait.
            let decisionAssistance = null;
            if (local) {
              const dropped = new AbortController();
              const onClose = () => { if (!res.writableEnded) dropped.abort(); };
              res.once("close", onClose);
              try { decisionAssistance = await manager.assistDecision(submitted, dropped.signal); }
              finally { res.off("close", onClose); }
            }
            // The owner must see, at approval time, that a phone queued this and not they themselves.
            if (local && data.withoutMemory !== true) await sharedMemory.prepare(submitted.prompt);
            task = manager.submit({ ...submitted, decisionAssistance, ...(device ? { submittedBy: { deviceId: device.id, name: device.name } } : data.withoutMemory === true ? {} : { memory: true }) });
            break;
          }
          case "freemesh.configure":
          case "freemesh.attest":
          case "freemesh.revoke":
          case "freemesh.reverify":
          case "freemesh.probe":
            // Account attestations, re-verification and runtime endpoints are owner authority: never a paired device.
            if (!local) throw new WorkstationRequiredError("FreeMesh changes require the Windows owner.");
            await manager.freeMeshCommand(action, data);
            break;
          case "ma4.configure":
            if (!local) throw new WorkstationRequiredError("Model activation requires the Windows owner.");
            manager.configureMA4(data.configuration);
            break;
          case "ma4.discover":
            if (!local) throw new WorkstationRequiredError("Provider discovery requires the workstation owner.");
            await manager.discoverMA4();
            break;
          case "macos.bridge.status":
            if (!local) throw new WorkstationRequiredError("Local AI ecosystem probe requires the workstation owner.");
            extra = { data: await probeMacLocalEcosystem() };
            break;
          case "bunny.cli.plan": {
            if (!local) throw new WorkstationRequiredError("Bunny CLI execution requires the workstation owner.");
            const prompt = text(data.prompt, 4000);
            const cwd = typeof data.cwd === "string" && data.cwd.trim() ? resolve(data.cwd.trim()) : process.cwd();
            extra = { data: await runBunnyCliPlan(prompt, cwd) };
            break;
          }
          case "ma4.evaluate": {
            if (!local) throw new WorkstationRequiredError("Model evaluation requires the Windows owner.");
            if (data.confirm !== true) throw new Error("Confirm bounded synthetic model evaluation explicitly.");
            const controller = new AbortController();
            const close = () => controller.abort(); res.on("close", close);
            try { extra = { data: await manager.evaluateMA4(text(data.model, 180), controller.signal) }; }
            finally { res.off("close", close); }
            break;
          }
          case "intelligence.configure":
            if (!local) throw new WorkstationRequiredError("AI & Models settings can only be changed on the workstation (Windows Host).");
            manager.configureIntelligence(data.policy);
            break;
          case "intelligence.credential.save":
            if (local && typeof data.apiKey === "string" && API_KEY_SHAPE.test(data.apiKey.trim())) registerDiagnosticSecret(data.apiKey.trim());
            if (!local) throw new WorkstationRequiredError("API keys can only be managed on the workstation (Windows Host).");
            await manager.saveIntelligenceKey(data.apiKey);
            break;
          case "intelligence.credential.remove":
            if (!local) throw new WorkstationRequiredError("API keys can only be managed on the workstation (Windows Host).");
            manager.removeIntelligenceKey();
            break;
          case "intelligence.test":
            if (!local) throw new WorkstationRequiredError("Connection tests run on the workstation (Windows Host).");
            if (data.decisionTest !== undefined && typeof data.decisionTest !== "boolean") throw new CommandRefusedError("Invalid connection test option.");
            if (data.decisionTest && data.confirmBillable !== true) throw new CommandRefusedError("A decision test is billable; confirm it explicitly.");
            await manager.testIntelligenceConnection(data.decisionTest === true);
            break;
          case "intelligence.laya.configure":
            if (!local) throw new WorkstationRequiredError("AI & Models settings can only be changed on the workstation (Windows Host).");
            manager.configureLaya(data.enabled);
            break;
          case "intelligence.laya.benchmark":
            if (!local) throw new WorkstationRequiredError("Laya benchmarks run on the workstation (Windows Host).");
            // Refusals throw synchronously; the run continues on the Host and reports through the snapshot and journal.
            void manager.benchmarkLaya(data.model);
            break;
          case "approve": {
            const id = text(data.id, 200);
            if (device) {
              // M-A-3 T9 (DEV-01): a direct task runs an unscoped provider session; a paired device may only
              // launch local tool-free inference. Mission work is answered through its exact Mission request.
              let pending: OrchTask;
              try {
                pending = db.get(id);
              } catch {
                throw new CommandRefusedError("Unknown task.");
              }
              if (pending.mission)
                throw new WorkstationRequiredError("Mission work is approved through its Mission request.");
              // Owner decision of 2026-12-29: nobody approves what they cannot read, and a device reads its own requests only.
              if (pending.submittedBy?.deviceId !== device.id)
                throw new WorkstationRequiredError(`${APPROVAL_ON_HOST} This request was not made on this device.`);
              if (!deviceMayLaunch(pending, manager.live().find((provider) => provider.id === pending.provider)?.remoteModels))
                throw new WorkstationRequiredError(
                  `${APPROVAL_ON_HOST} This route can use workspace tools or a hosted model on the workstation.`,
                );
            }
            task = manager.approve(id, actor);
            break;
          }
          case "operation.status": {
            const id = text(data.operationId, 64);
            if (!OPERATION_ID.test(id)) throw new CommandRefusedError("Invalid operation id.");
            const found = ledger.get(actor, id);
            extra = {
              data: found
                ? { operationId: id, state: found.state, action: found.action, at: found.at, code: found.code ?? null, error: found.error ?? null, taskId: found.taskId ?? null, epoch: hostIdentity.epoch }
                : { operationId: id, state: "unknown", epoch: hostIdentity.epoch },
            };
            break;
          }
          case "stop":
            task = await stopTaskCommand(data, text, manager);
            break;
          case "retarget":
            task = missions.retargetTask(
              text(data.id, 200),
              provider(data.provider),
              data.modelOverride == null ? null : text(data.modelOverride, 200),
            );
            break;
          case "discover":
            await manager.discover();
            break;
          case "session.get":
            session = manager.getSession(text(data.id, 200));
            break;
          case "input":
          case "session.input":
            await manager.sendInput(text(data.id, 200), text(data.input, 100000));
            break;
          case "terminal":
            manager.terminal(text(data.id, 200));
            break;
          case "task.feedback": {
            if (data.value !== "positive" && data.value !== "negative")
              throw new Error("Feedback must be positive or negative.");
            task = manager.feedback(text(data.id, 200), data.value);
            break;
          }
          case "task.reconcile": {
            // M-A-3 T13.3 N-C: only the owner at the workstation decides what happens after an uncertain outcome.
            if (!local) throw new WorkstationRequiredError("An uncertain outcome is reconciled on the workstation (Windows Host).");
            const reconciled = manager.reconcile(text(data.id, 200), data.resolution, actor);
            task = reconciled.task;
            extra = { data: { task: reconciled.task, retry: reconciled.retry } };
            break;
          }
          case "provider.configure_path":
            if (!local)
              throw new Error("Executable paths can only be configured on the workstation.");
            await manager.configureProviderPath(
              provider(data.provider),
              data.path == null ? null : text(data.path, 2000),
            );
            break;
          case "remote.readiness":
            if (!local) throw new WorkstationRequiredError("Phone setup is checked only on the workstation.");
            extra = { data: await remoteReadiness() };
            break;
          case "remote.configure":
            if (!local)
              throw new Error("Remote connection configuration requires workstation access.");
            if (typeof data.enabled !== "boolean")
              throw new Error("Invalid remote connection setting.");
            if (data.enabled) {
              const url = new URL(text(data.url, 2000));
              if (
                url.protocol !== "https:" ||
                url.username ||
                url.password ||
                url.pathname !== "/" ||
                url.search ||
                url.hash
              )
                throw new Error("Expected an HTTPS origin.");
              manager.remoteUrl = url.origin;
            }
            manager.remoteConfigured = data.enabled;
            if (data.enabled) db.db.prepare("INSERT INTO settings(key,value) VALUES('remote_address',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(manager.remoteUrl);
            else db.db.prepare("DELETE FROM settings WHERE key='remote_address'").run();
            break;
          case "thermal.configure":
            if (!local)
              throw new Error("Thermal policy configuration requires workstation access.");
            if (typeof data.autoStop !== "boolean")
              throw new Error("Explicit automatic-stop preference required.");
            manager.configureThermal(Number(data.cpuWarn), Number(data.gpuWarn), data.autoStop);
            break;
          case "personal_agents.configure": {
            // M-A-3 T13: presentation only. Devices are refused by default-deny; this guard keeps it workstation-only.
            if (!local) throw new WorkstationRequiredError("Personal Agent slots can only be set on the workstation (Windows Host).");
            // Refusals (validation, stale revision) arrive as CommandRefusedError from the manager; a write fault is not refused.
            const boundBefore = new Map(manager.personalAgents.slots.map((row) => [row.slot, row.agentId]));
            if (Array.isArray(data.slots))
              workerRoom((data.slots as { slot?: unknown; agentId?: unknown }[]).flatMap((row) =>
                typeof row?.agentId === "string" && row.agentId !== boundBefore.get(row.slot as SlotId) ? [{ agentId: row.agentId, slot: row.slot as SlotId }] : []));
            const configured = manager.configurePersonalAgents(
              data.slots,
              data.expectRevision,
              new Set(agents.snapshot().agents.filter(isUserFacingAgent).map((agent) => agent.id)),
            );
            // M-A-3 T13.3: newly focusing an Agent on the workstation is an explicit transfer to that slot. An unchanged
            // binding is not, so saving other Studio settings never undoes a personal_agent.assign.
            for (const slot of configured.slots) if (slot.agentId && slot.agentId !== boundBefore.get(slot.slot)) recordOwner(slot.agentId, slot.slot, actor);
            break;
          }
          case "personal_agent.delegate": {
            // "Bunny, give Gada my website project": the existing agent.create admission, then ownership by the slot.
            if (!local) throw new WorkstationRequiredError("Giving work to a Personal Agent requires the workstation (Windows Host).");
            const slot = refused(() => parseSlot(data.slot));
            const { slot: _slot, ...createData } = data;
            const { result, created } = await giveWork(slot, createData, actor);
            extra = { ...result, data: { agentId: created.id, slot, missionId: created.missionId } };
            break;
          }
          case "personal_agent.assign": {
            if (!local) throw new WorkstationRequiredError("Assigning work to a Personal Agent requires the workstation (Windows Host).");
            const slot = refused(() => parseSlot(data.slot));
            const agentId = typeof data.agentId === "string" ? data.agentId.slice(0, 200) : "";
            if (!agents.snapshot().agents.some((agent) => agent.id === agentId && isUserFacingAgent(agent)))
              throw new CommandRefusedError("A Personal Agent can only own one of your own Agents.");
            workerRoom([{ agentId, slot }]);
            recordOwner(agentId, slot, actor);
            // A slot keeps focus only on an Agent it owns.
            const config = manager.personalAgents;
            if (config.slots.some((row) => row.slot !== slot && row.agentId === agentId))
              manager.configurePersonalAgents(
                config.slots.map((row) => (row.slot !== slot && row.agentId === agentId ? { ...row, agentId: null } : row)),
                config.revision,
                new Set(agents.snapshot().agents.filter(isUserFacingAgent).map((agent) => agent.id)),
              );
            break;
          }
          case "personal_agent.profile": {
            if (!local) throw new WorkstationRequiredError("Personal Agent profiles can only be edited on the workstation (Windows Host).");
            const slot = refused(() => parseSlot(data.slot));
            const previous = personalContext.profile(slot);
            if (data.expectRevision !== undefined && data.expectRevision !== null && data.expectRevision !== previous.revision)
              throw new CommandRefusedError(`This profile changed since it was loaded (current revision ${previous.revision}). Nothing was changed.`);
            const { slot: _slot, expectRevision: _revision, ...edit } = data;
            const next = refused(() => validateProfile(slot, edit, Date.now(), previous));
            personalContext.saveProfile(next);
            manager.emit(db.event("personal_agent.profile_saved", null, `Personal Agent ${slot} profile revision ${next.revision} saved.`));
            break;
          }
          case "personal_agent.foreground": {
            // Chooses who answers. It never pauses, stops, transfers or cancels any Agent or Mission.
            if (!local) throw new WorkstationRequiredError("The conversation identity is chosen on the workstation (Windows Host).");
            const identity = refused(() => parseIdentity(data.identity));
            personalContext.setForeground(identity);
            manager.emit(db.event("personal_agent.foreground", null, identity === "bunny" ? "Bunny is answering." : `Personal Agent ${identity} is answering.`));
            break;
          }
          case "personal_agent.appearance":
          case "personal_agent.appearance_reset": {
            // Presentation only: never touches a Mission, an owner, a profile, the configuration revision or who answers.
            if (!local) throw new WorkstationRequiredError("Character appearance is changed on the workstation (Windows Host).");
            const slot = refused(() => parseSlot(data.slot));
            const next = input.action === "personal_agent.appearance_reset"
              ? appearanceStore.reset(slot)
              : refused(() => appearanceStore.set(slot, data.appearance, Date.now()));
            const weapon = manager.personalAgents.slots.find((row) => row.slot === slot)?.weapon;
            const shown = weapon ? CHARACTER_STYLE_LABEL[resolvedStyle(weapon, next)] : "signature";
            manager.emit(db.event("personal_agent.appearance", null, `Personal Agent ${slot} appearance: ${shown}${next.style === null ? " (signature)" : ""}.`));
            extra = { data: { slot, appearance: next } };
            break;
          }
          case "appearance.theme":
          case "appearance.theme_reset": {
            // Presentation only: it never touches a Mission, Task, Agent, profile, memory, routing, consent or approval,
            // and the running Host keeps every Mission going while every window and the Notch restyle.
            if (!local) throw new WorkstationRequiredError("The workstation theme is changed on the workstation (Windows Host). This device can choose its own look in its settings.");
            const { expectRevision, ...preference } = data;
            // Present means checked: a malformed revision is refused, never treated as "no check".
            if (expectRevision !== undefined && !Number.isSafeInteger(expectRevision)) refused(() => { throw new Error("expectRevision must be an integer."); });
            const expected = typeof expectRevision === "number" ? expectRevision : null;
            const saved = input.action === "appearance.theme_reset"
              ? refused(() => uiThemeStore.reset(Date.now(), expected))
              : refused(() => uiThemeStore.set(preference, Date.now(), expected));
            manager.emit(db.event("appearance.theme", null, `Workstation theme: ${UI_THEMES[saved.preference.theme].name} (revision ${saved.revision}).`));
            extra = { data: uiThemeStore.view() };
            break;
          }
          case "ui.design.create":
          case "ui.design.refine":
          case "ui.version.retry":
          case "ui.version.polish":
          case "ui.design.rename":
          case "ui.design.delete":
          case "ui.design.set_local_only":
          case "ui.version.get":
          case "ui.version.save": {
            if (!local) throw new WorkstationRequiredError("UI Studio is used on the workstation (Windows Host).");
            const action = input.action;
            extra = { data: refused(() => uiStudioCommand(action, data)) as never };
            break;
          }
          case "box.start":
          case "box.pull":
          case "box.exec":
          case "box.cancel":
          case "box.diff":
          case "box.stop":
          case "box.clear": {
            // Agent boxes run code; they are started, driven and reviewed only on the workstation.
            if (!local) throw new WorkstationRequiredError("Agent boxes are used on the workstation (Windows Host).");
            const action = input.action as BoxAction;
            if (!(BOX_ACTIONS as readonly string[]).includes(action)) throw new Error("Unknown box action.");
            try { extra = { data: (await boxes.command(action, data)) as never }; }
            catch (error) { refused(() => { throw error; }); }
            break;
          }
          case "widgets.layout":
          case "widgets.reset": {
            // Presentation only. A layout never authorizes a Mission, a voice session, a memory read or a reconciliation.
            if (!local) throw new WorkstationRequiredError("The widget layout is changed on the workstation (Windows Host). This device shows the workstation layout.");
            const { expectRevision, ...preference } = data;
            if (expectRevision !== undefined && !Number.isSafeInteger(expectRevision)) refused(() => { throw new Error("expectRevision must be an integer."); });
            const expected = typeof expectRevision === "number" ? expectRevision : null;
            const saved = input.action === "widgets.reset"
              ? refused(() => widgetStore.reset(Date.now(), expected))
              : refused(() => widgetStore.set(preference, Date.now(), expected));
            manager.emit(db.event("widgets.layout", null, `Widget layout: ${saved.preference.layout} (revision ${saved.revision}).`));
            break;
          }
          case "personal_agent.converse": {
            if (!local) throw new WorkstationRequiredError("Personal Agent conversations stay on the workstation (Windows Host).");
            const slot = refused(() => parseSlot(data.slot));
            const question = refused(() => cleanTurn(data.text));
            await sharedMemory.prepare(question);
            const now = Date.now();
            const facts = ownFacts(slot);
            const asked = personalContext.appendTurn(slot, "user", question, "user", now);
            // Recall is labelled by trust ("you told me", "a model's unverified note", quoted outside text); it never restates as fact what was only inferred.
            const remembered = recall(slot, question, 3);
            const answer = answerFromOwnFacts({ ...facts, question });
            const reply = remembered.length ? `${answer}\nFrom memory:\n${remembered.map((memory) => `- ${render(memory)}`).join("\n")}` : answer;
            const answered = personalContext.appendTurn(slot, "agent", reply.slice(0, 4000), "host-facts", now);
            compactTurns(slot, [...asked.dropped, ...answered.dropped], facts.name);
            extra = { data: { slot, reply: answered.turn } };
            break;
          }
          case "lotus.remember": {
            if (!local) throw new WorkstationRequiredError("Lotus memory is kept on the workstation (Windows Host).");
            const scope = refused(() => parseScope(data.scope));
            if (scope.startsWith("project:")) refused(() => projects.detail(scope.slice("project:".length), 0, 1));
            // Text the user pastes from a web page or a repository is evidence about that source, never an authority.
            const origin = data.origin === "web" || data.origin === "repository" ? data.origin : "user";
            const note = typeof data.text === "string" ? noteFrom(data.text) : { key: data.key as string, value: data.value as string };
            const { memory, duplicate } = refused(() =>
              lotus.write(
                {
                  scope,
                  layer: data.layer === undefined ? "central" : parseLayer(data.layer),
                  ...note,
                  ...(data.localOnly === true ? { localOnly: true } : {}),
                  trust: origin === "user" ? "user" : "untrusted",
                  provenance: origin === "user" ? "user:studio" : `user:pasted-${origin}`,
                },
                Date.now(),
              ),
            );
            if (scope === "shared") { sharedMemory.later(); sortNotes(); }
            manager.emit(db.event("lotus.remembered", null, `${duplicate ? "Refreshed" : "Saved"} a ${memory.layer} memory in ${scope}.`));
            extra = { data: { memory, duplicate } };
            break;
          }
          case "lotus.correct": {
            if (!local) throw new WorkstationRequiredError("Lotus memory is kept on the workstation (Windows Host).");
            const memory = refused(() => lotus.correct(String(data.id ?? "").slice(0, 100), data.value, Date.now()));
            if (memory.scope === "shared") sharedMemory.later();
            manager.emit(db.event("lotus.corrected", null, `Corrected a memory in ${memory.scope} (revision ${memory.revision}).`));
            extra = { data: { memory } };
            break;
          }
          case "lotus.private": {
            // "Stays on this Mac": the entry is given only to models that run here.
            if (!local) throw new WorkstationRequiredError("Lotus memory is kept on the workstation (Windows Host).");
            const memory = refused(() => lotus.setLocalOnly(String(data.id ?? "").slice(0, 100), data.localOnly === true));
            manager.emit(db.event("lotus.private", null, memory.localOnly ? "An entry of the shared memory now stays on this Mac." : "Cloud models may read an entry of the shared memory again."));
            extra = { data: { memory } };
            break;
          }
          case "lotus.promote": {
            if (!local) throw new WorkstationRequiredError("Lotus memory is kept on the workstation (Windows Host).");
            const memory = refused(() => lotus.promote(String(data.id ?? "").slice(0, 100), parseLayer(data.layer), "user", Date.now()));
            manager.emit(db.event("lotus.promoted", null, `Moved a memory in ${memory.scope} to the ${memory.layer} layer.`));
            extra = { data: { memory } };
            break;
          }
          case "lotus.forget": {
            if (!local) throw new WorkstationRequiredError("Lotus memory is kept on the workstation (Windows Host).");
            const id = String(data.id ?? "").slice(0, 100);
            const scope = lotus.get(id)?.scope;
            if (!lotus.forget(id)) throw new CommandRefusedError("That memory no longer exists.");
            categories.release(id);
            db.forgetTraces();
            manager.emit(db.event("lotus.forgotten", null, `Forgot a memory in ${scope}, with every earlier revision.`));
            break;
          }
          case "lotus.export": {
            if (!local) throw new WorkstationRequiredError("Lotus memory is exported only on the workstation (Windows Host).");
            extra = { data: lotus.export(refused(() => parseScope(data.scope)), Date.now()) };
            break;
          }
          case "lotus.share": {
            // Explicit, scoped handoff: copies of chosen Agent memories become notes of one Project the Agent works in.
            // Other Agents in that Project then read them; nobody reads the Agent's private scope.
            if (!local) throw new WorkstationRequiredError("Sharing memory between Agents requires the workstation (Windows Host).");
            const slot = refused(() => parseSlot(data.slot));
            const projectId = typeof data.projectId === "string" ? data.projectId.slice(0, 120) : "";
            if (!ownProjects(slot).includes(projectId)) throw new CommandRefusedError("A Personal Agent can share memory only into a Project it has a Mission in.");
            const ids = Array.isArray(data.ids) ? data.ids.filter((id): id is string => typeof id === "string").slice(0, 20) : [];
            if (!ids.length) throw new CommandRefusedError("Choose at least one memory to share.");
            const chosen = ids.map((id) => {
              const memory = lotus.get(id);
              if (!memory || memory.scope !== `agent:${slot}`) throw new CommandRefusedError("A Personal Agent can share only its own memories.");
              return memory;
            });
            const now = Date.now();
            const shared = refused(() =>
              lotus.writeAll(
                chosen.map((memory) => ({ scope: `project:${projectId}`, layer: memory.layer, key: memory.key, value: memory.value, trust: memory.trust, provenance: `handoff:agent:${slot}`, saidAt: memory.saidAt ?? memory.updatedAt, sources: [memory.id] })),
                now,
              ),
            ).map((row) => row.memory);
            manager.emit(db.event("lotus.shared", null, `Personal Agent ${slot} shared ${shared.length} ${shared.length === 1 ? "memory" : "memories"} into Project ${projectId}.`));
            extra = { data: { shared } };
            break;
          }
          case "lotus.recall": {
            // Authorized retrieval: rendered, labelled lines only. With projectId it is the minimal slice a child worker receives.
            if (!local) throw new WorkstationRequiredError("Lotus memory is read only on the workstation (Windows Host).");
            const query = typeof data.query === "string" ? data.query.slice(0, 500) : "";
            const projectId = typeof data.projectId === "string" && data.projectId ? data.projectId.slice(0, 120) : null;
            const limit = Number.isInteger(data.limit) && (data.limit as number) > 0 ? Math.min(data.limit as number, 12) : 6;
            await sharedMemory.prepare(query);
            if (data.scope === "shared") {
              const memories = sharedMemory.now(query, { here: true }, limit);
              extra = { data: { memories, lines: memories.map(render) } };
              break;
            }
            const slot = refused(() => parseSlot(data.slot));
            extra = { data: { lines: recall(slot, query, limit, projectId).map(render) } };
            break;
          }
          case "skydrive.stats": {
            const s = runSkyDrive(() => drive.summary());
            extra = { data: local ? s : { ...s, root: "[Bunny SkyDrive Vault]" } };
            break;
          }
          case "skydrive.list": {
            extra = { data: runSkyDrive(() => drive.list(data.path ?? "")) };
            break;
          }
          case "skydrive.mkdir": {
            const entry = runSkyDrive(() => drive.mkdir(data.path));
            manager.emit(db.event("skydrive.mkdir", null, `Created SkyDrive folder /${entry.path}.`));
            extra = { data: { entry } };
            break;
          }
          case "skydrive.read": {
            const encoding = data.encoding === "base64" ? "base64" : data.encoding === "utf8" ? "utf8" : undefined;
            extra = { data: runSkyDrive(() => drive.read(data.path, { encoding })) };
            break;
          }
          case "skydrive.write": {
            const result = runSkyDrive(() =>
              drive.write(data.path, {
                // Passed through as it came: the vault refuses anything but text, instead of saving an empty file over a real one.
                content: data.content as string,
                encoding: data.encoding === "base64" ? "base64" : "utf8",
                expectedSha256: typeof data.expectedSha256 === "string" ? data.expectedSha256 : null,
                actor,
              }),
            );
            manager.emit(db.event("skydrive.write", null, `Saved SkyDrive file /${result.entry.path} (${result.entry.size} B).`));
            extra = { data: result };
            break;
          }
          case "skydrive.move": {
            const entry = runSkyDrive(() => drive.move(data.from, data.to));
            manager.emit(db.event("skydrive.move", null, `Moved SkyDrive item to /${entry.path}.`));
            extra = { data: { entry } };
            break;
          }
          case "skydrive.delete": {
            const item = runSkyDrive(() => drive.remove(data.path, { actor }));
            manager.emit(db.event("skydrive.delete", null, `Moved /${item.originalPath} to SkyDrive Trash.`));
            extra = { data: { trashItem: item } };
            break;
          }
          case "skydrive.search": {
            const hits = runSkyDrive(() =>
              drive.search(data.query ?? "", {
                maxResults: typeof data.maxResults === "number" ? data.maxResults : 40,
                includeContent: data.includeContent !== false,
              }),
            );
            extra = { data: { hits } };
            break;
          }
          case "skydrive.versions": {
            extra = { data: { versions: runSkyDrive(() => drive.versions(data.path)) } };
            break;
          }
          case "skydrive.restoreVersion": {
            const entry = runSkyDrive(() => drive.restoreVersion(data.path, String(data.versionId ?? ""), { actor }));
            manager.emit(db.event("skydrive.restore_version", null, `Restored prior version of /${entry.path}.`));
            extra = { data: { entry } };
            break;
          }
          case "skydrive.trash.list": {
            extra = { data: { items: runSkyDrive(() => drive.listTrash()) } };
            break;
          }
          case "skydrive.trash.restore": {
            const entry = runSkyDrive(() => drive.restoreTrash(String(data.trashId ?? ""), data.overridePath));
            manager.emit(db.event("skydrive.trash_restore", null, `Restored /${entry.path} from SkyDrive Trash.`));
            extra = { data: { entry } };
            break;
          }
          case "skydrive.trash.purge": {
            if (!local) throw new WorkstationRequiredError("Permanent SkyDrive Trash purge is workstation-only.");
            const res = runSkyDrive(() => skyDrive.purgeTrash(typeof data.trashId === "string" && data.trashId ? data.trashId : null));
            manager.emit(db.event("skydrive.trash_purge", null, `Permanently purged ${res.purged} SkyDrive Trash item(s).`));
            extra = { data: res };
            break;
          }
          case "skydrive.manifest": {
            extra = { data: runSkyDrive(() => drive.manifest()) };
            break;
          }
          case "skydrive.share.create": {
            const ttl = typeof data.ttlMinutes === "number" ? data.ttlMinutes : 60;
            const share = runSkyDrive(() => drive.createShare(data.path, { ttlMinutes: ttl, actor }));
            manager.emit(db.event("skydrive.share_created", null, `Created temporary SkyDrive share link for /${share.path}.`));
            extra = { data: { share } };
            break;
          }
          case "skydrive.share.list": {
            extra = { data: { shares: runSkyDrive(() => drive.listShares()) } };
            break;
          }
          case "skydrive.share.revoke": {
            const res = runSkyDrive(() => drive.revokeShare(String(data.shareId ?? data.token ?? "")));
            manager.emit(db.event("skydrive.share_revoked", null, `Revoked a SkyDrive share link.`));
            extra = { data: res };
            break;
          }
          case "modellab.start": {
            if (goals.snapshot().runs.some((run) => run.status === "running" || run.status === "queued")) throw new CodedRefusal("MODEL_LAB_REFUSED", "A goal is running. Pause it first, so the test does not slow it down.", 409);
            if (securityRounds.snapshot().runs.some((run) => run.status === "running" || run.status === "queued")) throw new CodedRefusal("MODEL_LAB_REFUSED", "A security round is running. Wait for it or stop it first.", 409);
            modelLab.start(typeof data.model === "string" && data.model ? data.model : null);
            extra = { data: { modelLab: modelLab.snapshot() } };
            break;
          }
          case "modellab.stop": {
            await modelLab.stop();
            extra = { data: { modelLab: modelLab.snapshot() } };
            break;
          }
          case "goalrun.start": {
            await modelLab.stop(); // the owner's work comes before measuring; finished models keep their scores
            const run = runGoal(() => goals.start({
              goal: typeof data.goal === "string" ? data.goal : "",
              model: typeof data.model === "string" && data.model !== "auto" ? data.model : null,
              hours: data.hours === undefined ? undefined : Number(data.hours),
              seed: typeof data.seed === "string" ? data.seed.slice(0, 200_000) : undefined,
            }));
            extra = { data: { run } };
            break;
          }
          case "goalrun.pause":
          case "goalrun.stop": {
            const id = String(data.id ?? "");
            runGoal(() => goals.get(id));
            extra = { data: { run: await goals.stop(id, action === "goalrun.pause" ? "paused" : "stopped") } };
            break;
          }
          case "goalrun.resume": {
            await modelLab.stop();
            extra = { data: { run: runGoal(() => goals.resume(String(data.id ?? ""))) } };
            break;
          }
          case "goalrun.steer": {
            extra = { data: { run: runGoal(() => goals.steer(String(data.id ?? ""), typeof data.text === "string" ? data.text : "")) } };
            break;
          }
          case "securityround.projects": {
            extra = { data: { projects: projects.registry.list({ filter: "active", limit: 100 }).projects.map((project) => ({ id: project.id, name: project.name, path: project.path })) } };
            break;
          }
          case "securityround.start": {
            const id = typeof data.projectId === "string" ? data.projectId.slice(0, 200) : "";
            runSecurity(() => projects.registry.forExecution(id)); // before anything else has to make room for it
            await modelLab.stop();
            runSecurity(() => securityRounds.start(id));
            extra = { data: { run: securityRounds.snapshot().runs[0] } };
            break;
          }
          case "securityround.stop":
          case "securityround.resume":
          case "securityround.keep": {
            const id = String(data.id ?? "");
            runSecurity(() => securityRounds.get(id));
            if (action === "securityround.stop") await securityRounds.stop(id);
            else if (action === "securityround.keep") runSecurity(() => securityRounds.keep(id));
            else { await modelLab.stop(); runSecurity(() => securityRounds.resume(id)); }
            extra = { data: { run: securityRounds.snapshot().runs.find((run) => run.id === id) ?? null } };
            break;
          }
          case "securityround.report": {
            extra = { data: runSecurity(() => securityRounds.report(String(data.id ?? ""))) };
            break;
          }
          case "securityround.apply": {
            extra = { data: runSecurity(() => securityRounds.apply(String(data.id ?? ""), data.leaveOut === true)) };
            break;
          }
          case "securityround.undo": {
            extra = { data: runSecurity(() => securityRounds.undo(String(data.id ?? ""))) };
            break;
          }
          case "skydive.list": {
            extra = { data: skyDive.snapshot(device ? actor : undefined) };
            break;
          }
          case "skydive.get": {
            const dive = skyDive.get(String(data.id ?? ""));
            if (!dive || (device && dive.actor !== actor)) throw new CodedRefusal("NOT_FOUND", "SkyDive not found.", 404);
            extra = { data: { dive } };
            break;
          }
          case "skydive.start": {
            const topic = typeof data.topic === "string" ? data.topic.trim() : "";
            if (!topic) throw new CodedRefusal("INVALID_INPUT", "Enter a topic or objective to launch a SkyDive.", 400);
            if (skyDive.list().filter((item) => item.status === "running").length >= MAX_RUNNING_DIVES)
              throw new CodedRefusal("SKYDIVE_BUSY", `${MAX_RUNNING_DIVES} SkyDives are already running. Wait for one to finish or cancel it.`, 409);
            const dive = skyDive.start({
              topic,
              preset: data.preset,
              customTracks: data.customTracks,
              localOnly: local ? data.localOnly !== false : true,
              model: typeof data.model === "string" ? data.model : null,
              saveToSkyDrive: data.saveToSkyDrive !== false,
              actor,
            });
            extra = { data: { dive } };
            break;
          }
          case "skydive.cancel": {
            if (device && skyDive.get(String(data.id ?? ""))?.actor !== actor) throw new CodedRefusal("NOT_FOUND", "SkyDive not found.", 404);
            const dive = skyDive.cancel(String(data.id ?? ""));
            if (!dive) throw new CodedRefusal("NOT_FOUND", "SkyDive not found.", 404);
            extra = { data: { dive } };
            break;
          }
          case "skydive.export": {
            if (device && skyDive.get(String(data.id ?? ""))?.actor !== actor) throw new CodedRefusal("NOT_FOUND", "SkyDive not found.", 404);
            const path = runSkyDrive(() => skyDive.exportToSkyDrive(String(data.id ?? ""), actor));
            extra = { data: { path } };
            break;
          }
          case "live_skydive.status": {
            extra = { data: { liveSkydive: local ? liveSkydive.snapshot() : liveSkydiveForDevice(liveSkydive.snapshot()) } };
            break;
          }
          case "live_skydive.stop": {
            const reason = typeof data.reason === "string" && data.reason.trim() ? data.reason.trim().slice(0, 80) : "user_stop";
            const state = liveSkydive.stop(reason);
            manager.emit(db.event("live_skydive.stopped", null, `Live Skydive stopped (${reason}).`));
            extra = { data: { liveSkydive: local ? state : liveSkydiveForDevice(state) } };
            break;
          }
          case "live_skydive.shield": {
            if (!local) throw new WorkstationRequiredError("Live Skydive privacy shield configuration requires the workstation.");
            const apps = Array.isArray(data.shieldedApps) ? data.shieldedApps.filter((a): a is string => typeof a === "string") : [];
            const state = liveSkydive.setShieldedApps(apps);
            extra = { data: { liveSkydive: state } };
            break;
          }
          case "live_skydive.step": {
            if (!local) throw new WorkstationRequiredError("Live Skydive screen vision runs only on the local workstation.");
            const instruction = typeof data.instruction === "string" ? data.instruction.trim() : "";
            const frameBase64 = typeof data.frameBase64 === "string" ? data.frameBase64 : "";
            if (!instruction) throw new CodedRefusal("INVALID_INPUT", "Enter an instruction for Live Skydive.", 400);
            if (!frameBase64) throw new CodedRefusal("INVALID_INPUT", "A desktop frame is required for Live Skydive.", 400);
            const rawMode = typeof data.mode === "string" ? data.mode.toLowerCase() : "guide";
            const mode: LiveSkydiveMode = rawMode === "act" ? "act" : "guide";
            const rawTempo = typeof data.tempo === "string" ? data.tempo.toLowerCase() : "balanced";
            const tempo: LiveSkydiveTempo = rawTempo === "deliberate" || rawTempo === "fast" ? rawTempo : "balanced";
            const history = Array.isArray(data.history)
              ? data.history
                  .filter((h): h is { instruction?: unknown; narration?: unknown; action?: unknown } => !!h && typeof h === "object")
                  .slice(-8)
                  .map((h) => ({
                    instruction: typeof h.instruction === "string" ? h.instruction : "",
                    narration: typeof h.narration === "string" ? h.narration : "",
                    ...(typeof h.action === "string" ? { action: h.action } : {}),
                  }))
              : [];
            const stepResult = await liveSkydive.step({
              sessionId: typeof data.sessionId === "string" ? data.sessionId : undefined,
              instruction,
              mode,
              tempo,
              frameBase64,
              screenWidth: typeof data.screenWidth === "number" && data.screenWidth > 0 ? data.screenWidth : 1920,
              screenHeight: typeof data.screenHeight === "number" && data.screenHeight > 0 ? data.screenHeight : 1080,
              frontmostApp: typeof data.frontmostApp === "string" ? data.frontmostApp : "",
              windowTitle: typeof data.windowTitle === "string" ? data.windowTitle : "",
              model: typeof data.model === "string" ? data.model : null,
              localOnly: data.localOnly !== false,
              history,
            });
            extra = { data: { result: stepResult, liveSkydive: liveSkydive.snapshot() } };
            break;
          }
          case "noca.list": {
            extra = { data: { noca: local ? noca.snapshot() : nocaForDevice(noca.snapshot()) } };
            break;
          }
          case "noca.get": {
            const run = noca.get(String(data.id ?? ""));
            if (!run) throw new CodedRefusal("NOT_FOUND", "NOCA run not found.", 404);
            // A device gets the row it already knows, not the plan, the steps or the evidence.
            extra = { data: { run: local ? run : nocaForDevice(noca.snapshot()).runs.find((row) => row.id === run.id) ?? { id: run.id, goal: NOCA_DEVICE_LABEL, status: run.status } } };
            break;
          }
          case "noca.observe": {
            if (!local) throw new WorkstationRequiredError("NOCA observation requires the workstation.");
            const rawProfile = typeof data.profile === "string" ? data.profile : "terminal_use";
            const profile: NocaProfile =
              rawProfile === "computer_use" || rawProfile === "browser_use" ? rawProfile : "terminal_use";
            const observation = await runNoca(() =>
              noca.observe(profile, {
                projectId: typeof data.projectId === "string" ? data.projectId : null,
                url: typeof data.url === "string" ? data.url : undefined,
              }),
            );
            extra = { data: { observation } };
            break;
          }
          case "noca.plan": {
            if (!local) throw new WorkstationRequiredError("NOCA planning requires the workstation.");
            const goal = typeof data.goal === "string" ? data.goal.trim().slice(0, 2000) : "";
            if (!goal) throw new CodedRefusal("INVALID_INPUT", "Enter a goal to plan a NOCA run.", 400);
            const profiles = Array.isArray(data.profiles)
              ? data.profiles.filter(
                  (p): p is NocaProfile =>
                    p === "computer_use" || p === "browser_use" || p === "terminal_use",
                )
              : undefined;
            const requirements = Array.isArray(data.requirements)
              ? data.requirements
                  .filter((r): r is string => typeof r === "string")
                  .map((r) => r.trim().slice(0, 300))
                  .filter(Boolean)
                  .slice(0, 8)
              : undefined;
            const run = await runNoca(() =>
              noca.plan({
                goal,
                profiles,
                projectId: typeof data.projectId === "string" && data.projectId ? data.projectId : null,
                requirements,
                actor,
                model: typeof data.model === "string" ? data.model : null,
              }),
            );
            extra = { data: { run, noca: noca.snapshot() } };
            break;
          }
          case "noca.step": {
            if (!local) throw new WorkstationRequiredError("NOCA execution requires the workstation.");
            const run = await runNoca(() => noca.step(String(data.id ?? "")));
            extra = { data: { run, noca: noca.snapshot() } };
            break;
          }
          case "noca.approve": {
            if (!local) throw new WorkstationRequiredError("NOCA exact-call approval requires the workstation.");
            const callDigest = typeof data.callDigest === "string" ? data.callDigest.trim() : "";
            if (!/^[a-f0-9]{64}$/i.test(callDigest)) {
              throw new CodedRefusal("APPROVAL_MISMATCH", "Approval callDigest must be a valid 64-character SHA-256 hex digest.", 409);
            }
            const run = await runNoca(() =>
              noca.approve({
                runId: String(data.id ?? data.runId ?? ""),
                callId: String(data.callId ?? ""),
                callDigest: callDigest.toLowerCase(),
                actor,
              }),
            );
            extra = { data: { run, noca: noca.snapshot() } };
            break;
          }
          case "noca.deny": {
            if (!local) throw new WorkstationRequiredError("NOCA denial requires the workstation.");
            const run = await runNoca(() =>
              noca.deny({
                runId: String(data.id ?? data.runId ?? ""),
                callId: String(data.callId ?? ""),
                reason: typeof data.reason === "string" ? data.reason : undefined,
              }),
            );
            extra = { data: { run, noca: noca.snapshot() } };
            break;
          }
          case "noca.reconcile": {
            if (!local) throw new WorkstationRequiredError("NOCA reconciliation requires the workstation.");
            const run = await runNoca(() => noca.reconcile(String(data.id ?? "")));
            extra = { data: { run, noca: noca.snapshot() } };
            break;
          }
          case "noca.assess": {
            if (!local) throw new WorkstationRequiredError("NOCA evidence assessment requires the workstation.");
            const run = await runNoca(() => noca.assess(String(data.id ?? "")));
            extra = { data: { run, noca: noca.snapshot() } };
            break;
          }
          case "noca.stop": {
            const reason = typeof data.reason === "string" && data.reason.trim() ? data.reason.trim().slice(0, 120) : "Stopped by operator.";
            const run = await runNoca(() => noca.stop(String(data.id ?? ""), reason));
            const shown = local ? noca.snapshot() : nocaForDevice(noca.snapshot());
            extra = { data: { run: local ? run : shown.runs.find((row) => row.id === run.id) ?? { id: run.id, goal: NOCA_DEVICE_LABEL, status: run.status }, noca: shown } };
            break;
          }
          case "composer.catalog": {
            const projects = db.projects().map((p) => ({ id: p.id, name: p.name, path: local ? p.path : "" }));
            let skyDriveFiles: string[] = [];
            try {
              const rootList = drive.list("");
              skyDriveFiles = rootList.entries
                .filter((e) => e.kind === "file")
                .map((e) => e.path);
              for (const dir of rootList.entries.filter((e) => e.kind === "folder").slice(0, 6)) {
                try {
                  const sub = drive.list(dir.path);
                  for (const item of sub.entries.filter((e) => e.kind === "file").slice(0, 8)) {
                    skyDriveFiles.push(item.path);
                  }
                } catch {
                  // Ignore unreadable subfolder
                }
              }
            } catch {
              skyDriveFiles = [];
            }
            extra = {
              data: {
                commands: COMPOSER_COMMANDS,
                projects,
                skyDriveFiles: skyDriveFiles.slice(0, 40),
              },
            };
            break;
          }
          case "suggestion.keep":
          case "suggestion.drop": {
            if (!local) throw new WorkstationRequiredError("The memory is kept on the workstation.");
            const one = refused(() => suggestions.require(String(data.id ?? "").slice(0, 100)));
            if (input.action === "suggestion.keep") {
              const { key, value } = one.about ? { key: one.about, value: one.text } : noteFrom(one.text);
              const { memory } = refused(() => lotus.write({ scope: "shared", layer: "central", key: key.slice(0, 120), value, trust: "user", provenance: one.missionId ? `${KEPT_REPORT}${one.missionId}` : "user:kept-suggestion", ...(one.localOnly ? { localOnly: true } : {}) }, Date.now()));
              const category = one.missionId ? categories.ofMission(one.missionId) : null;
              if (category) categories.file(memory.id, category.id, true);
              sharedMemory.later(); sortNotes();
              extra = { data: { memory } };
            }
            // Only now: a note that could not be saved, for example in a full memory, leaves the suggestion open.
            suggestions.close(one.id);
            manager.emit(db.event(input.action === "suggestion.keep" ? "lotus.remembered" : "suggestion.dropped", null, input.action === "suggestion.keep" ? "Kept a suggestion in the shared memory." : "Dropped a suggestion."));
            break;
          }
          case "category.save":
          case "category.forget":
          case "category.note": {
            if (!local) throw new WorkstationRequiredError("Categories are kept on the workstation.");
            const saved = refused(() => {
              if (input.action === "category.forget") return categories.forget(String(data.name ?? data.id ?? "").slice(0, 100));
              if (input.action === "category.note") {
                const id = String(data.id ?? "").slice(0, 100);
                if (lotus.get(id)?.scope !== "shared") throw new Error("That note no longer exists.");
                categories.file(id, typeof data.category === "string" ? data.category.slice(0, 100) : null, true);
                return null;
              }
              const agentNames = manager.personalAgents.slots.map((row) => ({ slot: row.slot, names: [WEAPON_LABEL[row.weapon], row.weapon, row.displayName].filter(Boolean) }));
              return categories.save(typeof data.text === "string" ? readCategory(data.text, agentNames)
                : { name: String(data.name ?? ""), ...(typeof data.about === "string" ? { about: data.about } : {}), ...(data.slot === undefined ? {} : { slot: data.slot === null ? null : parseSlot(data.slot) }) } satisfies CategoryInput, Date.now());
            });
            if (input.action !== "category.note") sortNotes();
            manager.emit(db.event("category.changed", null, "The categories changed."));
            extra = { data: { category: saved, categories: categories.list() } };
            break;
          }
          case "chat.decide": {
            if (!local) throw new WorkstationRequiredError("Deciding what a request needs requires workstation access.");
            const input = typeof data.input === "string" ? data.input.trim() : "";
            if (!input) throw new CodedRefusal("INVALID_INPUT", "Message cannot be empty.", 400);
            // The model that would answer decides, when it runs here: it is loaded anyway. Otherwise the usual local one. Never a cloud model.
            const wanted = typeof data.model === "string" ? data.model.trim() : "";
            const stopped = new AbortController();
            res.once("close", () => stopped.abort());
            const classificationAt = Date.now();
            const before = currentExchange(data.before, true);
            let decision = decisionFromWords(input, before);
            if (!decision) {
              const chosen = wanted && (await runsOnThisMachine(ollamaBaseUrl(), wanted, stopped.signal)) ? wanted : null;
              decision = await decideNeed({ text: input, before, ...(await sorter(chosen, stopped.signal)) });
            }
            extra = { data: decision, timing: { classificationMs: Date.now() - classificationAt } };
            break;
          }
          case "research.plan": {
            if (!local) throw new WorkstationRequiredError("Research on the web can only be started on the workstation.");
            const question = typeof data.question === "string" ? data.question.trim().slice(0, 2_000) : "";
            if (!question) throw new CodedRefusal("INVALID_INPUT", "Enter a question.", 400);
            const unavailable = noResearch(data.localOnly === true);
            if (unavailable) { extra = { data: { research: null, unavailable } }; break; }
            const stopped = new AbortController();
            res.once("close", () => stopped.abort());
            // Split on this computer. An exchange written with a private entry is left out, because the parts go to the web.
            const parts = await splitQuestion({ question, before: leansOnChat(question) ? currentExchange(data.before, false) : null, ...(await sorter(null, stopped.signal)) });
            extra = { data: { research: research.plan(question, parts), unavailable: null } };
            break;
          }
          case "research.start":
          case "research.stop":
          case "research.get": {
            if (!local) throw new WorkstationRequiredError("Research on the web stays on the workstation.");
            const id = String(data.id ?? "").slice(0, 100), known = research.get(id);
            if (!known) throw new CodedRefusal("NOT_FOUND", "This research no longer exists.", 404);
            if (action === "research.start") {
              const unavailable = noResearch(data.localOnly === true);
              if (unavailable) throw new CodedRefusal("RESEARCH_UNAVAILABLE", unavailable, 409);
              try { research.start(id, Array.isArray(data.leaveOut) ? data.leaveOut.map(Number) : []); } catch (error) { throw new CodedRefusal("RESEARCH_REFUSED", error instanceof Error ? error.message : "The research could not be started.", 409); }
            } else if (action === "research.stop") research.stop(id);
            const now = research.get(id)!;
            extra = { data: { research: now, text: researchText(now) } };
            break;
          }
          case "composer.prepare": {
            const rawText = typeof data.input === "string" ? data.input : "";
            const rawMode = typeof data.mode === "string" ? data.mode.toLowerCase() : "ask";
            const mode: ComposerMode = rawMode === "plan" || rawMode === "build" || rawMode === "skydive" ? rawMode : "ask";
            const projects = local ? db.projects().map((p) => ({ id: p.id, name: p.name, path: p.path })) : [];
            const prepared = prepareComposerPrompt({
              input: rawText,
              mode,
              projectId: typeof data.projectId === "string" ? data.projectId : null,
              extraRefs: Array.isArray(data.attachments) ? data.attachments.filter((x): x is string => typeof x === "string") : [],
              acceptanceCriteria: Array.isArray(data.acceptanceCriteria) ? data.acceptanceCriteria.filter((x): x is string => typeof x === "string") : [],
              verifyCommand: typeof data.verifyCommand === "string" ? data.verifyCommand : null,
              before: data.useBefore === true || leansOnChat(rawText) ? currentExchange(data.before, data.localOnly === true) : null,
              projects,
              skyDrive: drive,
            });
            // The category is found on this computer, so it may read the chat that only sometimes goes along with the work.
            const list = local && prepared.mode === "build" ? categories.list() : [];
            const chosen = list.length ? await chooseCategory({ text: prepared.cleanPrompt, before: currentExchange(data.before, true), categories: list, ...(await sorter(null, AbortSignal.timeout(30_000))) }).catch(() => null) : null;
            const found = list.find((row) => row.id === chosen), owner = found?.slot ? manager.personalAgents.slots.find((row) => row.slot === found.slot) : undefined;
            const category = found ? { id: found.id, name: found.name, slot: found.slot, agent: owner ? personalAgentName(owner.weapon, owner.displayName) : null } : null;
            extra = {
              data: {
                ...prepared,
                category,
                attachments: prepared.attachments.map(({ content: _omit, ...meta }) => meta),
              },
            };
            if (local && prepared.mode === "build") learnFromChat(rawText, data.localOnly === true);
            break;
          }
          case "chat.respond": {
            const rawText = typeof data.input === "string" ? data.input : typeof data.prompt === "string" ? data.prompt : "";
            if (!rawText.trim()) throw new CodedRefusal("INVALID_INPUT", "Enter a message to send.", 400);
            const rawMode = typeof data.mode === "string" ? data.mode.toLowerCase() : "ask";
            const mode: ComposerMode = rawMode === "plan" || rawMode === "build" || rawMode === "skydive" ? rawMode : "ask";
            const projects = local ? db.projects().map((p) => ({ id: p.id, name: p.name, path: p.path })) : [];
            const prepared = prepareComposerPrompt({
              input: rawText,
              mode,
              projectId: typeof data.projectId === "string" ? data.projectId : null,
              extraRefs: Array.isArray(data.attachments) ? data.attachments.filter((x): x is string => typeof x === "string") : [],
              acceptanceCriteria: Array.isArray(data.acceptanceCriteria) ? data.acceptanceCriteria.filter((x): x is string => typeof x === "string") : [],
              verifyCommand: typeof data.verifyCommand === "string" ? data.verifyCommand : null,
              projects,
              skyDrive: drive,
            });
            const ollamaBase = ollamaBaseUrl();
            const requestedModel = typeof data.model === "string" && data.model.trim() && data.model !== "auto" ? data.model.trim() : null;
            const thinkEnabled = data.think === true;
            const exclude = exclusions(data.excludedMemoryIds);
            const startedAt = Date.now();
            // A paired phone only ever reaches models on this computer (deviceMayLaunch), whatever it asks for.
            const { model: chosenModel, refusal } = await selectOllamaModel({ base: ollamaBase, requested: requestedModel, localOnly: !local || data.localOnly === true, signal: AbortSignal.timeout(180_000) });
            if (refusal) throw new CodedRefusal("LOCAL_ONLY", refusal, 409);
            if (!chosenModel) throw new CodedRefusal("MODEL_UNAVAILABLE", "No local Ollama model is available.", 503);
            const context = await localContextTokens(ollamaBase, chosenModel, AbortSignal.timeout(10_000));
            const here = await runsOnThisMachine(ollamaBase, chosenModel, AbortSignal.timeout(10_000));
            const remembered = local ? await sharedMemory.find(rawText, { here, exclude }) : [];
            const question = withMemory(remembered, prepared.enrichedPrompt);
            const history = chatHistory(data.history, here, exclude, historyRoom(context, prepared.systemPrompt.length + question.length), local);
            const payload = await completeChat({
              base: ollamaBase, model: chosenModel, context, mode: prepared.mode,
              think: thinkEnabled || (await leastThinking(ollamaBase, chosenModel, AbortSignal.timeout(10_000))).think,
              system: prepared.systemPrompt, history: history.messages, question, here, signal: AbortSignal.timeout(180_000),
              revision: prepared.mode === "ask" && !prepared.attachments.length ? revisionLimit(rawText, history.messages) : undefined,
            });
            extra = {
              data: {
                content: (payload.message?.content ?? "").trim(),
                thinking: thinkEnabled ? (payload.message?.thinking ?? "").trim() : "",
                model: payload.model ?? chosenModel,
                provider: "ollama",
                mode: prepared.mode,
                slashCommand: prepared.slashCommand,
                durationMs: Date.now() - startedAt,
                inputTokens: payload.prompt_eval_count ?? 0,
                outputTokens: payload.eval_count ?? 0,
                attachments: prepared.attachments.map(({ content: _omit, ...meta }) => meta),
                taskBrief: prepared.taskBrief,
              },
            };
            if (local) learnFromChat(rawText, data.localOnly === true);
            break;
          }
          case "worker.propose": {
            // T13.3 Gate D. Every proposal is recorded; a refused one closes as REJECTED and the reason is returned.
            if (!local) throw new WorkstationRequiredError("Workers are created only on the workstation (Windows Host).");
            const slot = refused(() => parseSlot(data.slot));
            const parentMissionId = String(data.parentMissionId ?? "").slice(0, 100);
            const ability = workerStore.ability(String(data.ability ?? "").slice(0, 80));
            const objective = refused(() => clean(data.objective, WORKER_LIMITS.objective, "Worker objective"));
            if (!objective) throw new CommandRefusedError("Say what the worker should do.");
            const budget = refused(() => workerBudget({ timeoutMs: data.timeoutMs, maxRetries: data.maxRetries }));
            const projectId = typeof data.projectId === "string" && data.projectId ? data.projectId.slice(0, 120) : null;
            const requestedTools = Array.isArray(data.tools) ? data.tools.filter((tool): tool is string => typeof tool === "string").slice(0, 20) : null;
            const params = data.params && typeof data.params === "object" && !Array.isArray(data.params) ? (data.params as Record<string, JsonValue>) : {};
            let parentMission: ReturnType<typeof missions.mission> | null = null;
            try {
              parentMission = missions.mission(parentMissionId);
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
              abilityId: ability?.id ?? String(data.ability ?? "").slice(0, 80),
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
                ? { missionId: parentMission.id, state: parentMission.state, projectId: parentMission.projectId, ownedBySlot: ownFacts(slot).missions.some((mission) => mission.id === parentMission!.id), isWorkerMission: workerStore.isWorkerMission(parentMission.id) }
                : null,
              projectId,
              ...workerStore.counts(slot, parentMissionId),
            });
            if (tools === null) problems.push("A skill this ability needs is not installed on this Host.");
            let child: ReturnType<typeof missions.create> | null = null;
            if (!problems.length) {
              const context = projectId ? recall(slot, objective, WORKER_LIMITS.contextLines, projectId).map(render) : [];
              worker = { ...worker, context, harness: ability!.kind === "model" ? ["model:routed"] : workerSteps(ability!, objective, params, budget).map((step) => `skill:${(step.executor as { skillId: string }).skillId}`) };
              try {
                // The Mission carries the objective only; the Project memory stays on the worker record and reaches the
                // model prompt through missionPromptFacts, never a Mission field a device projection could carry.
                child = missions.create({
                  objective,
                  title: `${ownFacts(slot).name} worker: ${ability!.name}`.slice(0, 80),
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
              manager.emit(db.event("worker.refused", null, `Personal Agent ${slot}'s worker was refused: ${problems.join(" ")}`));
              throw new CommandRefusedError(problems.join(" "));
            }
            // M-A-3 T14: a worker whose needs are a strict subset of its parent's live authority runs on it at once; otherwise it
            // waits for the owner's approval exactly as before.
            // The worker record exists before any grant, so a child can never run unlinked to its worker.
            worker = workerStore.save(move({ ...worker, childMissionId: child.id }, "ADMITTED", "Child Mission created; checking whether its parent's approval covers it.", Date.now()));
            let derived: { view: ReturnType<typeof missions.view> | null; reasons: string[] } = { view: null, reasons: ["the child Mission was not planned for approval"] };
            if (child.state === "waiting_for_approval")
              try {
                derived = missions.deriveWorkerAuthorization(child.id, parentMissionId);
              } catch (error) {
                derived = { view: null, reasons: [error instanceof Error ? error.message : "the Host is not accepting work"] };
              }
            // The record may already have moved on (a child that ended at once); only the ADMITTED note is completed here.
            const note = derived.view
              ? "Child Mission created and authorized from its parent's approval (a strict subset of it)."
              : `Child Mission created; it waits for your approval: ${derived.reasons.join("; ")}.`;
            const latest = workerStore.get(worker.id) ?? worker;
            worker = workerStore.save({ ...latest, history: latest.history.map((row) => (row.state === "ADMITTED" ? { ...row, note: note.slice(0, 300) } : row)) });
            manager.emit(db.event("worker.admitted", null, `Personal Agent ${slot} added a ${worker.abilityName} worker to Mission ${parentMissionId}${derived.view ? " under its parent's authority" : ""}.`));
            extra = { data: { worker: syncWorker(worker) }, mission: derived.view ?? child };
            break;
          }
          case "worker.cancel": {
            if (!local) throw new WorkstationRequiredError("Workers are stopped only on the workstation (Windows Host).");
            const worker = workerStore.get(String(data.id ?? "").slice(0, 100));
            if (!worker) throw new CommandRefusedError("That worker does not exist.");
            if (!OPEN_STATES.includes(worker.state) || !worker.childMissionId) throw new CommandRefusedError("That worker has already closed.");
            let state: string | null = null;
            try {
              state = missions.mission(worker.childMissionId).state;
            } catch {
              // A pruned child Mission: syncWorker settles the worker as stopped.
            }
            if (state && !["completed", "failed", "stopped"].includes(state)) await missions.stop(worker.childMissionId, "workstation");
            extra = { data: { worker: syncWorker(workerStore.get(worker.id)!) } };
            break;
          }
          case "worker.ability.compose": {
            if (!local) throw new WorkstationRequiredError("Abilities are described only on the workstation (Windows Host).");
            const ability = workerStore.saveAbility(refused(() => composeAbility({ name: data.name, description: data.description, components: data.components }, workerStore.abilities(), Date.now())));
            manager.emit(db.event("worker.ability_proposed", null, `Ability "${ability.name}" was described from ${ability.components!.join(", ")}; it waits for your review.`));
            extra = { data: { ability } };
            break;
          }
          case "worker.ability.approve": {
            if (!local) throw new WorkstationRequiredError("Abilities are approved only on the workstation (Windows Host).");
            const ability = workerStore.ability(String(data.id ?? "").slice(0, 80));
            if (!ability || ability.source !== "user") throw new CommandRefusedError("Only an ability you described can be approved.");
            if (ability.status === "active") throw new CommandRefusedError("That ability is already approved.");
            workerStore.saveAbility({ ...ability, status: "active" });
            manager.emit(db.event("worker.ability_approved", null, `Ability "${ability.name}" approved on the workstation.`));
            break;
          }
          case "worker.ability.remove": {
            if (!local) throw new WorkstationRequiredError("Abilities are removed only on the workstation (Windows Host).");
            const id = String(data.id ?? "").slice(0, 80);
            if (!workerStore.ability(id) || workerStore.ability(id)!.source !== "user") throw new CommandRefusedError("Only an ability you described can be removed.");
            workerStore.removeAbility(id);
            manager.emit(db.event("worker.ability_removed", null, `Ability ${id} removed on the workstation.`));
            break;
          }
          case "harness.test":
          case "harness.disable":
          case "harness.enable":
          case "harness.remove": {
            // T13.3 Gate E. A harness test runs only the harness's own --version; disable/remove reuse the T13.2
            // account lifecycle, so the dispatch gate refuses the harness. Bunny never runs an installer or uninstaller.
            if (!local) throw new WorkstationRequiredError("Harnesses are managed only on the workstation (Windows Host).");
            const entry = CONNECTION_CATALOG.find((row) => row.id === data.id && row.executables.length);
            if (!entry) throw new CommandRefusedError("That harness is not in the catalogue.");
            const routes = manager.connections.views().filter((row) => row.catalog === entry.id && row.support !== "unsupported");
            if (input.action === "harness.test") {
              const result = await (options.harnessProbe ?? probeHarness)(entry, manager.providerPaths());
              const sessions = routes.filter((row) => row.dispatch).map((row) => row.session);
              const signedIn = sessions.some((session) => session === "signed_in" || session === "not_required") ? true : sessions.includes("signed_out") ? false : null;
              const completed = harnessStore.completed();
              const completedTasks = routes.reduce((sum, row) => sum + (completed[row.id] ?? 0), 0);
              const judged = judgeHarness(result, signedIn, completedTasks);
              const test = harnessStore.save({ harness: entry.id, at: Date.now(), path: result.path, version: result.version, runs: result.runs, signedIn, completedTasks, ...judged });
              manager.emit(db.event("harness.tested", null, `${entry.name}: ${judged.detail}`));
              extra = { data: { test } };
            } else {
              if (input.action === "harness.disable") {
                for (const row of routes)
                  if (row.lifecycle !== "disconnected" && row.lifecycle !== "paused") {
                    await manager.connections.command("connections.pause", { id: row.id }, actor);
                    harnessStore.markPaused(entry.id, row.id);
                  }
              } else if (input.action === "harness.enable") {
                const paused = new Set(harnessStore.pausedRoutes(entry.id));
                for (const row of routes) if (paused.has(row.id) && row.lifecycle === "paused") await manager.connections.command("connections.resume", { id: row.id }, actor);
                harnessStore.clearPaused(entry.id);
              } else {
                for (const row of routes) if (row.lifecycle !== "disconnected") await manager.connections.command("connections.disconnect", { id: row.id }, actor);
                harnessStore.remove(entry.id);
                harnessStore.clearPaused(entry.id);
              }
              manager.emit(db.event(`harness.${input.action.slice(8)}d`, null, `${entry.name} ${input.action === "harness.remove" ? "removed from routing; uninstall it yourself if you no longer want it" : `${input.action.slice(8)}d`} on the workstation.`));
            }
            break;
          }
          case "scheduler.priority": {
            // T13.3 Gate F. Reorders eligible routes only; consent, budgets and privacy still gate every dispatch.
            if (!local) throw new WorkstationRequiredError("Routing priority is set only on the workstation (Windows Host).");
            if (!ROUTING_PRIORITIES.includes(data.priority as RoutingPriority)) throw new CommandRefusedError(`Priority must be one of ${ROUTING_PRIORITIES.join(", ")}.`);
            manager.setRoutingPriority(data.priority as RoutingPriority);
            manager.emit(db.event("scheduler.priority", null, `Routing priority set to ${data.priority}.`));
            break;
          }
          case "scheduler.fairness": {
            if (!local) throw new WorkstationRequiredError("Agent fairness is set only on the workstation (Windows Host).");
            try { fairness = validateFairness(data.fairness, fairness); }
            catch (error) { throw new CommandRefusedError(error instanceof Error ? error.message : String(error)); }
            db.db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(FAIRNESS_SETTING, JSON.stringify(fairness));
            manager.emit(db.event("scheduler.fairness", null, `Agent fairness updated: shared ceiling ${fairness.sharedCeiling}.`));
            for (const id of missions.admissionHolds.keys()) missions.schedule(id);
            break;
          }
          case "verification.record": {
            if (!local) throw new Error("Independent verification requires workstation access.");
            const original = db.get(text(data.id, 200));
            const verification = await verifyTask(original, text(data.kind, 100));
            task = manager.update(
              original,
              { verification },
              "verification.completed",
              verification.detail,
            );
            db.outcome(task);
            manager.learn();
            break;
          }
          case "policy.candidate": {
            if (!local) throw new Error("Policy evaluation requires workstation access.");
            const result = manager.policy.candidate(
              Number(data.historyWeight),
              Number(data.workloadWeight),
              manager.live(),
              data.latencyWeight === undefined ? 0 : Number(data.latencyWeight),
            );
            manager.emit(db.event("policy.evaluated", null, JSON.stringify(result)));
            break;
          }
          case "policy.promote":
            if (!local) throw new Error("Policy promotion requires workstation access.");
            manager.policy.promote(text(data.id, 200), manager.live());
            break;
          case "routing.learning.propose":
          case "routing.learning.candidate":
          case "routing.learning.shadow":
          case "routing.learning.accept":
          case "routing.learning.reject":
          case "routing.learning.autopilot":
          case "routing.learning.rollback": {
            // T13.3 Gate G: OBSERVE → EVALUATE → PROPOSE → SHADOW → ACCEPT/REJECT → VERSION/ROLLBACK, owner-decided on the workstation.
            if (!local) throw new WorkstationRequiredError("Routing improvement is decided only on the workstation (Windows Host).");
            const id = () => text(data.id, 200);
            let detail: string;
            try {
              if (input.action === "routing.learning.propose") {
                const result = manager.policy.proposeFromEvidence(manager.live());
                detail = `Bunny proposed routing policy ${result.policy.id} from recorded evidence (${result.replay.decisions.improvements} measured improvement(s)).`;
              } else if (input.action === "routing.learning.candidate") {
                const result = manager.policy.candidate(Number(data.historyWeight), 0, manager.live(), data.latencyWeight === undefined ? 0 : Number(data.latencyWeight), data.perTaskType === true);
                detail = `Routing policy ${result.policy.id} evaluated: ${result.replay.gate.ok ? "ready for a shadow test" : result.replay.gate.reason}`;
              } else if (input.action === "routing.learning.shadow") {
                detail = `Routing policy ${manager.policy.startShadow(id()).id} is being shadow tested; it never changes which model runs.`;
              } else if (input.action === "routing.learning.accept") {
                detail = `Routing policy ${manager.policy.accept(id(), manager.live()).id} accepted.`;
              } else if (input.action === "routing.learning.autopilot") {
                if (typeof data.enabled !== "boolean") throw new Error("enabled must be true or false.");
                manager.policy.setAutopilot(data.enabled);
                detail = data.enabled ? "Routing autopilot on: Bunny proposes, shadow tests and accepts policies through the same gates." : "Routing autopilot off: every step waits for the owner.";
              } else if (input.action === "routing.learning.reject") {
                manager.policy.reject(id());
                detail = `Routing policy ${id()} rejected.`;
              } else {
                detail = `Routing policy rolled back to ${manager.policy.rollback().id}.`;
              }
            } catch (error) {
              throw new CommandRefusedError(error instanceof Error ? error.message : String(error));
            }
            manager.emit(db.event(input.action === "routing.learning.accept" || input.action === "routing.learning.rollback" ? "policy.changed" : "policy.evaluated", null, detail));
            break;
          }
          case "personalization.preferences":
          case "personalization.feedback":
          case "personalization.feedback.forget": {
            // T13.3 Gate G (§21): voice preferences and answer ratings belong to the workstation owner.
            if (!local) throw new WorkstationRequiredError("Voice personalization is set only on the workstation (Windows Host).");
            let detail: string;
            if (input.action === "personalization.preferences") {
              const requested = (data.preferences ?? {}) as { voices?: Record<string, unknown> };
              const installed = voice.installedVoices();
              for (const name of Object.values(requested.voices ?? {}))
                if (typeof name === "string" && !installed.includes(name))
                  throw new CommandRefusedError(installed.length ? "That voice is not installed on this PC." : "Open voice once so Bunny can list the voices installed on this PC.");
              try {
                voicePreferences.setPreferences(data.preferences);
              } catch (error) {
                throw new CommandRefusedError(error instanceof Error ? error.message : String(error));
              }
              detail = "Voice preferences changed.";
            } else if (input.action === "personalization.feedback") {
              const turnId = text(data.turnId, 120);
              const rating = data.rating as FeedbackRating;
              const answer = voice.recentAnswers().find((row) => row.turnId === turnId);
              if (!answer) throw new CommandRefusedError("That answer is no longer available to rate.");
              if (!FEEDBACK_RATINGS.includes(rating)) throw new CommandRefusedError("Unsupported feedback.");
              voicePreferences.record(answer.speaker as SpeakerId, rating, Date.now());
              detail = "Voice answer rated.";
            } else {
              voicePreferences.forget();
              detail = "Voice feedback forgotten.";
            }
            manager.emit(db.event("voice.personalization", null, detail));
            break;
          }
          case "policy.rollback":
            if (!local) throw new Error("Policy rollback requires workstation access.");
            manager.policy.rollback();
            break;
          case "legacy.import": {
            if (!local) throw new Error("Legacy import requires workstation access.");
            if (
              !Array.isArray(data.tasks) ||
              !Array.isArray(data.projects) ||
              data.tasks.length > 100 ||
              data.projects.length > 100
            )
              throw new Error("Invalid migration.");
            for (const value of data.tasks) {
              const t = record(value);
              text(t.id, 200);
              text(t.prompt);
              provider(t.provider);
              record(t.decision);
              if (!Array.isArray(t.logs) || !Number.isFinite(t.createdAt))
                throw new Error("Invalid legacy task.");
            }
            for (const value of data.projects) {
              const p = record(value);
              text(p.id, 200);
              text(p.path, 2000);
              text(p.name, 100);
            }
            manager.importLegacy(data.tasks as OrchTask[], data.projects as Project[]);
            break;
          }
          case "pairing.create": {
            if (!local) throw new Error("Pairing can only be initiated on the workstation.");
            pairCode = randomBytes(12).toString("base64url");
            pairing = { codeHash: hash(pairCode), expiresAt: Date.now() + 600000 };
            // Earlier failures were guesses at a code that no longer exists; they must not lock the fresh code out.
            clientAttempts.entries.clear();
            globalAttempts.entries.clear();
            manager.emit(
              db.event(
                "pairing.created",
                null,
                "One-time pairing code created; expires in 10 minutes.",
              ),
            );
            break;
          }
          case "device.revoke": {
            // The workstation revokes any device; a paired device may only sign itself out.
            const id = data.id === undefined && device ? device.id : text(data.id, 200);
            if (device && id !== device.id)
              throw new WorkstationRequiredError("Revoking another device requires workstation access on the Windows Host.");
            if (!db.db.prepare("SELECT 1 FROM devices WHERE id=? AND revoked_at IS NULL").get(id)) throw new CommandRefusedError("Unknown or already revoked device.");
            // Out first, saved second: a lost phone must not stay in because the disk is full.
            lockedOut(db.db).add(id);
            const closed = deviceStreams.closeDevice(id);
            const write = () => { db.db.prepare("UPDATE devices SET revoked_at=? WHERE id=? AND revoked_at IS NULL").run(Date.now(), id); };
            const finish = async () => {
            // M-A-3 T9R-F02 (D5): sign-out and revocation both end the device's FUTURE authority at once: unused one-time
            // answers, staged changes awaiting promotion, batches it created, Agentic consent and Mission envelopes it
            // granted. History, completed work and independent workstation approvals are kept. Only a workstation
            // revocation of a lost device also stops workstation-approved Missions the device drove (F01).
            const cause = local ? "revocation" : "signout";
            const ended = await endDeviceGrants(`device:${id}`, cause);
            manager.emit(
              db.event(
                "device.revoked",
                null,
                `Device credential revoked: ${id} by ${local ? "the workstation" : "the device itself (sign out)"}; ${closed} open stream(s) closed; ${ended.answers} unused one-time answer(s), ${ended.staged} staged change(s), ${ended.batches} batch(es), ${ended.delegations} Agentic consent(s) and ${ended.approvals} Mission approval(s) it granted ended${ended.unstopped ? `; ${ended.unstopped} Mission(s) could not be stopped and need Stop on the workstation` : ""}.`,
              ),
            );
            };
            try { write(); await finish(); } catch (error) {
              if (!passingFault(error)) throw error;
              containment.background({ subsystem: "persistence" }, async () => {
                for (;;) {
                  await containment.saveable();
                  try { write(); await finish(); return; } catch (again) { if (!passingFault(again)) throw again; }
                  await new Promise<void>((done) => setTimeout(done, 1_000).unref());
                }
              });
              throw new CodedRefusal("NOT_SAVED_YET", "This phone is locked out now, but that could not be saved yet. Bunny saves it as soon as it can. If Bunny restarts before that, revoke the phone again.", 503);
            }
            break;
          }
          case "resume":
          case "pause":
            throw new Error(
              "Pause and resume are not supported: the current provider sessions expose no reliable pause or resume mechanism.",
            );
          default:
            throw new Error("Unknown Host action.");
        }
      manager.emit(
        db.event(
          "audit.command",
          task?.id ?? null,
          `${local ? "workstation" : `device ${device!.id}`}: ${String(input.action)}`,
        ),
      );
      if (began && operationId) ledger.finish(actor, operationId, { state: "applied", status: 200, ...(task ? { taskId: task.id } : {}) });
      if (device && action === "device.revoke")
        return json(res, { signedOut: true, ...(operationId ? { operation: { id: operationId, state: "applied", replayed: false } } : {}) });
      // Already-admitted effects may finish, but a revoked device receives no new protected projection.
      if (device) {
        const currentAuth = authenticateDevice(db.db, hash(bearer));
        if (!currentAuth.ok) return json(res, { error: "Authentication required.", code: currentAuth.code }, 401);
      }
      // Voice responses are cheap: the VoiceSnapshot only, never the full dashboard.
      if (VOICE_ACTIONS.has(action)) return json(res, { data: extra.voice });
      const projected = viewFor(after, principal);
      if (device) {
        if (extra.agents) extra.agents = projected.agents;
        if (extra.agent) extra.agent = projected.agents?.agents.find((row) => row.id === data.id);
        if (extra.mission && typeof extra.mission === "object" && "id" in extra.mission)
          extra.mission = projected.missions?.missions.find((row) => row.id === (extra.mission as { id: string }).id);
      }
      json(res, {
        snapshot: projected,
        task: device && task ? projected.tasks.find((row) => row.id === task!.id) ?? publicTask(taskFor(task, device.id)) : task,
        pairCode,
        session,
        ...extra,
        ...(began && operationId ? { operation: { id: operationId, state: "applied", replayed: false } } : {}),
      });
    } catch (error) {
      const requestId = containment.context.getStore()?.owner.requestId;
      if (!(error instanceof CommandRefusedError) && !(error instanceof HostUnavailableError))
        await containment.contain(error, "boundary", {
          owner: { subsystem: "http-command", requestId, ...(isCommandName(action) ? { action } : {}) },
          words: () => [...wordsOf(given), ...reports.wordsAbout(given)],
        });
      const status = error instanceof HostUnavailableError ? 503 : error instanceof CodedRefusal ? error.status : 400;
      const code =
        error instanceof HostUnavailableError
          ? "HOST_UNAVAILABLE"
          : error instanceof WorkstationRequiredError
            ? "WORKSTATION_REQUIRED"
            : error instanceof ModelApprovalRequired
              ? "MODEL_APPROVAL_REQUIRED"
            : error instanceof CodedRefusal
              ? error.code
              : error instanceof CommandRefusedError
                ? "REFUSED"
                : "FAILED";
      const message =
        error instanceof HostUnavailableError
          ? error.message
          : error instanceof CommandRefusedError
            ? safeError(error, [token]).message
            : "Host command failed. Inspect operation state before retrying.";
      // A refusal executed nothing; a failure (or an unavailable Host mid-command) may have partly applied,
      // so its operation is "failed" and the client reconciles from canonical state.
      const state: OperationState = code === "FAILED" || code === "HOST_UNAVAILABLE" ? "failed" : "refused";
      if (began && operationId) ledger.finish(actor, operationId, { state, status, code, error: message });
      if (device && action && code !== "RATE_LIMITED") {
        const note = () => manager.emit(db.event("audit.device_refused", null, `device ${device.id}: ${action} (${code})`));
        // The phone gets its answer also while nothing can be saved; the note follows.
        try { note(); } catch (fault) { if (!passingFault(fault)) throw fault; containment.pause(note); }
      }
      json(
        res,
        {
          requestId,
          error: message,
          code,
          ...(began && operationId ? { operation: { id: operationId, state, replayed: false } } : {}),
        },
        status,
      );
    }
  };
  /**
   * Ends the authority a device granted. M-A-3 T9R-F02: runs for workstation revocation AND self sign-out. Everything
   * that can admit new work is invalidated synchronously, in the same turn as the revocation commit, so no answer,
   * batch, consent or staged change of this device is admitted afterwards; Mission and Agent stops follow.
   */
  const endDeviceGrants = async (deviceActor: string, cause: "signout" | "revocation") => {
    const answers = missions.endDeviceAnswers(deviceActor, cause);
    const staged = missions.invalidateDeviceStaging(deviceActor, cause);
    let batches = 0,
      delegations = 0;
    for (const row of db.db
      .prepare("SELECT id, mission_id AS missionId FROM approval_batches WHERE status='active' AND created_by=?")
      .all(deviceActor) as { id: string; missionId: string }[])
      try {
        missions.revokeBatch(row.missionId, row.id, `workstation (revoked ${deviceActor})`);
        batches++;
      } catch {
        /* Already ended by its own lifecycle. */
      }
    const agentsToStop: string[] = [];
    for (const row of db.db.prepare("SELECT id, agent_id AS agentId FROM agentic_authorizations").all() as { id: string; agentId: string }[])
      try {
        const e = missions.agentic.get(row.id);
        if (!e || e.authorization_provenance?.actor !== deviceActor || !["ACTIVE", "PAUSED", "WAITING_FOR_USER"].includes(e.current_state)) continue;
        missions.syncAgentic(missions.agentic.state(e.id, "REVOKED"));
        delegations++;
        agentsToStop.push(row.agentId);
      } catch {
        /* A corrupt or already-ended record fails closed; Stop remains available on the workstation. */
      }
    // Envelopes this device granted are revoked before anything is awaited (no admission can use them after this line).
    const revokedMissions: string[] = [];
    for (const mission of missions.store.missionsIn([...MISSION_ACTIVE, "failed"]))
      try {
        if (!mission.authorizationId) continue;
        const envelope = missions.store.authorization(mission.authorizationId);
        if (!envelope || envelope.revokedAt || envelope.grantedBy !== deviceActor) continue;
        missions.store.saveAuthorization({ ...envelope, revokedAt: Date.now() });
        revokedMissions.push(mission.id);
      } catch {
        /* Unreadable: the Mission is listed for Stop below and fails closed at admission. */
      }
    const stopReason = `workstation (${cause === "signout" ? "signed out" : "revoked"} ${deviceActor})`;
    for (const agentId of agentsToStop)
      try {
        const profile = agents.store.agent(agentId);
        if (profile && !profile.stoppedAt && !profile.completedAt) await agents.stop(agentId, stopReason);
      } catch {
        /* Stop remains available on the workstation. */
      }
    // M-A-3 T9R: a Mission whose envelope this device approved stops (a failed one stays failed and its revoked envelope
    // refuses any Retry). Already-admitted effects finish and are recorded as they happened.
    const approvals = revokedMissions.length;
    let unstopped = 0;
    for (const missionId of revokedMissions)
      try {
        // Re-read: an earlier awaited stop may have let a concurrent Retry re-arm this Mission.
        if (MISSION_ACTIVE.includes(missions.store.mission(missionId).state)) await missions.stop(missionId, stopReason);
      } catch {
        // The revoked envelope still refuses every further admission; Stop remains available on the workstation.
        unstopped++;
      }
    // M-A-3 T9R-F01: a LOST device (workstation revocation) also stops workstation-approved Missions it started, resumed or
    // answered. A self sign-out leaves them to the owner's independent authority; its unused answers already ended above.
    if (cause === "revocation") await missions.endDeviceDriven(deviceActor);
    return { answers, staged, batches, delegations, approvals, unstopped };
  };
  // Record the final boot schema only after every store has initialized. Presentation
  // stores (voice preferences, appearance, theme and widgets) also add tables; recording
  // before them makes the next installed launch reject this healthy database.
  // Boot validation still runs before any store opens, so unknown/corrupt state is refused.
  refreshStateMarker({ installed: paths.installed, data: paths.data, database: paths.database });
  attach((req, res) => {
    const requestId = randomUUID();
    res.on("error", () => {
      try {
        res.destroy();
      } catch {
        /* Disconnected client. */
      }
    });
    containment.background(
      { subsystem: "http", requestId },
      () => handler(req, res),
      () => {
        try {
          if (!res.headersSent)
            json(
              res,
              { error: "Host request failed. Inspect operation state before retrying.", requestId },
              500,
            );
          else res.destroy();
        } catch {
          res.destroy();
        }
      },
    );
  });
  writeFileSync(
    credentialPath,
    JSON.stringify({ token, port, pid: process.pid, instanceId: manager.instanceId }),
    { mode: 0o600 },
  );
  undo.push(() => ptasks.close());
  for (const stop of left) if (stop.kind.startsWith("ptask.")) ptasks.holdBack(stop.id, stop.kind === "ptask.pause" ? "pause" : "end");
  await ptasks.start();
  for (const stop of left)
    containment.background({ subsystem: "unsaved-stops" }, async () => {
      try {
        if (stop.kind === "mission.stop") await unsaved.track({ ...stop }, () => missions.stop(stop.id, stop.actor));
        else if (stop.kind.startsWith("agent.")) await agentCommand(agents, stop.kind, { id: stop.id }, stop.actor);
        else await ptaskCommand(ptasks, stop.kind, { id: stop.id }, stop.actor, connected, proactive, saveStop(stop.actor));
      } catch (error) { if (!(error instanceof CommandRefusedError)) throw error; } // it has ended by itself
      unsaved.done(stop); agents.letGo(stop.id); heldMissions.delete(stop.id);
      if (stop.kind.startsWith("ptask.")) await ptasks.takeUp(stop.id);
    });
  undo.push(() => proactive.close());
  await proactive.start();
  let closing = false;
  let closed: Promise<void> | null = null;
  const loops: { stop: () => void }[] = [];
  const close = () => {
    if (closed) return closed;
    closing = true;
    containment.leave();
    // Said first: whoever waits for this Host may lose patience and kill it, and it still was a clean stop.
    reports.goodbye();
    sortingStops.abort();
    for (const loop of loops) loop.stop();
    missions.deactivate();
    closed = (async () => {
      const ownedCleanup = stopOwnedChildren();
      const taskCleanupErrors: unknown[] = [];
      try {
        // M-A-3 T10: release the microphone and speaker before anything else stops.
        await voice.close().catch(() => undefined);
        // MA4-S2-T1: running task steps stop and are handed to recovery with their durable state intact.
        await modelLab.stop().catch(() => undefined);
        await research.close().catch(() => undefined);
        manager.bus.off("event", learnFromWork);
        await Promise.all([sorting, looking]);
        await Promise.all([goals.close(), securityRounds.close()]).catch(() => undefined); // the step in progress runs again after the restart
        await proactive.close().catch(() => undefined);
        await ptasks.close().catch(error => { taskCleanupErrors.push(error); });
        await connected.close().catch(error => { taskCleanupErrors.push(error); });
        await Promise.allSettled(
          [...manager.sessions.keys()].map((id) =>
            containment.health.operationalState === "draining"
              ? manager.failOperation(id, {
                  name: "HostFatal",
                  message:
                    "Host fatal shutdown interrupted this owned task; no session was resumed.",
                })
              : manager.stop(id, "Host shutdown stopped this owned task."),
          ),
        );
        agents.close();
        await missions.close();
      } finally {
        await ownedCleanup;
        await stopOwnedChildren();
        // M-A-3 T9R-F04: a Stop already in flight (user, Mission, runtime limit) finishes its job accounting first.
        await manager.settleStops();
        manager.dispose();
      }
      await new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      });
      await containment.lastWords();
      reports.close();
      db.close();
      releaseFolder();
      process.off("SIGTERM", signalClose);
      process.off("SIGINT", signalClose);
      if (containment.health.operationalState !== "draining") options.removeProcessHandlers?.();
      if (taskCleanupErrors.length) throw new AggregateError(taskCleanupErrors, "Task resource cleanup failed during Host shutdown.");
    })();
    return closed;
  };
  containment.options.shutdown = close;
  // From here a failed start releases everything through the Host's own shutdown.
  undo.splice(0, undo.length, close);
  const signalClose = () =>
    containment.background(
      { subsystem: "shutdown" },
      async () => {
        await close();
        process.exit(0);
      },
      undefined,
      "HOST_FATAL",
    );
  process.once("SIGTERM", signalClose);
  process.once("SIGINT", signalClose);
  // Not before the lines above: until then a normal request to stop would look like an end without a goodbye.
  if (!closing) reports.started();
  server.on("error", (error) =>
    containment.background(
      { subsystem: "http" },
      () => {
        throw error;
      },
      undefined,
      "SUBSYSTEM_FAILURE",
    ),
  );
  containment.finishRecovery();
  await manager.discover();
  // UI Studio: settle generations that ended while the Host was down; re-watch the ones still pending.
  for (const version of uiStudioStore.generating()) {
    if (version.stage === "critique") {
      let critiqueTask: ReturnType<typeof manager.db.get> | null = null;
      try { critiqueTask = version.critiqueTaskId ? manager.db.get(version.critiqueTaskId) : null; } catch { critiqueTask = null; }
      if (!critiqueTask) uiStudioStore.settle(version.id, uiFailed([UI_RESTARTED]), Date.now());
      else if (UI_TERMINAL.has(critiqueTask.state)) settleCritiqueSafely(version.id, critiqueTask.id, [UI_RESTARTED]);
      else watchCritique(version.id, critiqueTask.id);
      continue;
    }
    let task: ReturnType<typeof manager.db.get> | null = null;
    try { task = version.taskId ? manager.db.get(version.taskId) : null; } catch { task = null; }
    if (!task) uiStudioStore.settle(version.id, uiFailed([UI_RESTARTED]), Date.now());
    else if (UI_TERMINAL.has(task.state)) settleUiSafely(version.id, task.id, [UI_RESTARTED]);
    else watchUiTask(version.id, task.id);
  }
  const poll = async () => {
    if (closing) return;
    manager.sample(await (options.sample ?? sampleHost)());
  };
  const unavailable = () => {
    manager.samples = manager.samples.map((sample) => ({
      ...sample,
      cpu: { ...sample.cpu, utilization: null, temperatureC: null, clockMhz: null },
      gpus: sample.gpus.map((gpu) => ({
        ...gpu,
        utilization: null,
        temperatureC: null,
        note: "Sensor unavailable.",
      })),
    }));
  };
  // Every 30 s: cheap health checks; full CLI probes only when their interval is due (the registry decides).
  try {
    await poll();
  } catch (error) {
    unavailable();
    await containment.contain(error, "boundary", { owner: { subsystem: "telemetry" } });
  }
  loops.push(supervisedLoop(containment, { subsystem: "telemetry" }, poll, 3000, unavailable));
  loops.push(
    supervisedLoop(
      containment,
      { subsystem: "provider-discovery" },
      () => manager.refreshProviders(),
      30000,
      undefined,
      "SUBSYSTEM_FAILURE",
    ),
  );
  // A model removed since the last test must not be chosen. Without Ollama the goal waits for it anyway.
  void modelLab.refresh(AbortSignal.timeout(5_000)).catch(() => undefined).finally(() => { goals.resumeAll(); securityRounds.resumeAll(); });
  console.log(`Bunny-A Host ready on loopback (${manager.instanceId}).`);
  return { server, manager, missions, agents, projects, ptasks, proactive, connected, close, token, port, containment };
}

/** M-A-3 T10: maps one voice action to the session. Every branch is a workstation-only session operation. */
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
