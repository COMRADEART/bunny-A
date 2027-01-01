import type { RunStore } from "../runs.server.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { MissionManager } from "../../bunny-missions/manager.server.ts";
import type { MissionView } from "../../bunny-missions/types.ts";
import type { InferenceClass } from "../../orch/local-inference.ts";
import type { OrchTask } from "../../orch/types.ts";
import { AgentRuntime } from "../agent-runtime.server.ts";
import { CategoryStore } from "../categories.server.ts";
import { CharacterAppearanceStore } from "../character-style.server.ts";
import type { AgentSession, HostSnapshot } from "../contracts.ts";
import { DevicePresence, type DevicePrincipal, DeviceStreams, OperationLedger, type Principal, WindowLimiter } from "../device-authority.server.ts";
import type { DeviceDrive } from "../device-skydrive.ts";
import { ErrorReports } from "../error-reports.server.ts";
import { HostContainment } from "../failure.server.ts";
import type { FairnessSettings } from "../fairness.ts";
import { type GoalChat, GoalEngine } from "../goal-run.server.ts";
import { HarnessStore } from "../harnesses.server.ts";
import type { HostOptions } from "../http-io.server.ts";
import { LotusStore } from "../lotus.server.ts";
import type { LotusMemory, LotusScope } from "../lotus.ts";
import { BoxManager } from "../ma4/box-manager.server.ts";
import { connectedActions } from "../ma4/connected-actions.server.ts";
import { LocalBetaFeedbackStore } from "../ma4/diagnostics-feedback.ts";
import { ProactiveEngine } from "../ma4/proactive.server.ts";
import { PersistentTaskRuntime } from "../ma4/task-runtime.server.ts";
import { TaskManager } from "../manager.server.ts";
import { ModelLab } from "../model-lab.server.ts";
import { ModelStore } from "../model-store.server.ts";
import { ModelThinking } from "../model-thinking.server.ts";
import { NocaRuntime } from "../noca/runtime.server.ts";
import { HostDatabase } from "../persistence.server.ts";
import { PersonalAgentContextStore } from "../personal-agent-context.server.ts";
import type { ConversationTurn } from "../personal-agent-context.ts";
import type { SlotId } from "../personal-agents.ts";
import { ProjectService } from "../project-service.server.ts";
import type { Exchange, LocalModel } from "../request-need.server.ts";
import { ResearchDesk } from "../research.server.ts";
import { SecurityRoundEngine } from "../security-round.server.ts";
import { SharedMemory } from "../shared-memory.server.ts";
import { SkyDiveEngine } from "../skydive.server.ts";
import { SkyDriveVault } from "../skydrive.server.ts";
import { hostStatePaths } from "../state-paths.server.ts";
import { SuggestionStore } from "../suggestions.server.ts";
import { type TokenKind, TokenUse } from "../token-use.server.ts";
import { UiStudioStore } from "../ui-studio.server.ts";
import { UiThemeStore } from "../ui-theme.server.ts";
import { type StopKind, UnsavedStops } from "../unsaved-stops.server.ts";
import type { VoicePersonalizationView } from "../voice/voice-personalization.ts";
import type { VoiceSnapshot } from "../voice/voice-protocol.ts";
import { VoiceSessionManager } from "../voice/voice-session.server.ts";
import { WidgetStore } from "../widgets.server.ts";
import type { WorkRecord } from "../work-lifecycle.ts";
import { WorkerStore } from "../workers.server.ts";

/** What the Host is made of: its core, the parts its features add, and the commands they answer. */
export interface HostCore {
  db: HostDatabase;
  manager: TaskManager;
  agents: AgentRuntime;
  missions: MissionManager;
  projects: ProjectService;
  dataDirectory: string;
  paths: ReturnType<typeof hostStatePaths>;
  options: HostOptions;
  heldMissions: Set<string>;
  undo: (() => unknown)[];
  containment: HostContainment;
  ptasks: PersistentTaskRuntime;
  proactive: ProactiveEngine;
  connected: ConnectedActions;
  reports: ErrorReports;
  unsaved: UnsavedStops;
  betaFeedback: LocalBetaFeedbackStore;
  /** Where all long work is kept. */
  runs: RunStore;
  saveStop: (actor: string) => <T>(write: () => T, kind: StopKind, id: string) => Promise<T>;
}

/** The parts a feature offers to the others. What only one feature uses stays inside it. */
export interface Host extends HostCore {
  workerStore: WorkerStore;
  appearanceStore: CharacterAppearanceStore;
  sharedMemory: SharedMemory;
  recall: (slot: SlotId, query: string, limit: number, projectId?: string | null) => LotusMemory[];
  compactTurns: (slot: SlotId, dropped: readonly ConversationTurn[], name: string) => void;
  tokenUse: TokenUse;
  ownProjects: (slot: SlotId) => string[];
  missionFacts: (slot: SlotId, list: readonly { id: string; projectId: string | null; }[]) => LotusMemory[];
  missionQuestion: (missionId: string) => { text: string; allHere: boolean; } | null;
  slotForMission: (missionId: string | null) => SlotId | null;
  skyDive: SkyDiveEngine;
  skyDrive: SkyDriveVault;
  goals: GoalEngine;
  securityRounds: SecurityRoundEngine;
  researchTokens: Map<string, number>;
  sorter: (chosen: string | null, signal: AbortSignal, cls?: InferenceClass) => Promise<LocalModel>;
  turn: (signal: AbortSignal) => Promise<() => void>;
  goalWindow: (requested: string | null, signal: AbortSignal) => Promise<number>;
  localChat: (kind: TokenKind) => GoalChat;
  modelLab: ModelLab;
  modelStore: ModelStore;
  thinking: ModelThinking;
  unloadModel: (model: string) => Promise<void>;
  keepAwake: (() => () => void) | undefined;
  runSkyDrive: <T>(fn: () => T) => T;
  personalContext: PersonalAgentContextStore;
  noteRef: ({ id, key, scope, provenance, revision, localOnly }: LotusMemory) => { localOnly?: true | undefined; id: string; key: string; scope: LotusScope; provenance: string; revision: number; };
  exclusions: (ids: unknown) => Set<string>;
  learnFromChat: (typed: string, localOnly: boolean) => void;
  categories: CategoryStore;
  harnessStore: HarnessStore;
  liveBySlot: () => Partial<Record<SlotId, number>>;
  heldSince: Map<string, number>;
  memoryUsedPercent: () => number;
  uiThemeStore: UiThemeStore;
  widgetStore: WidgetStore;
  uiStudioStore: UiStudioStore;
  boxes: BoxManager;
  research: ResearchDesk;
  lotus: LotusStore;
  suggestions: SuggestionStore;
  noca: NocaRuntime;
  hostIdentity: { hostId: string; epoch: string; startedAt: number; };
  presence: DevicePresence;
  driveFor: (principal: Principal) => DeviceDrive;
  readWork: (tasks: OrchTask[], missions: MissionView[], snapshot?: HostSnapshot | undefined) => WorkRecord[];
  voice: VoiceSessionManager;
  ledger: OperationLedger;
  noResearch: (localOnly: boolean) => string | null;
  sortingStops: AbortController;
  learnFromWork: (event: { type: string; missionId?: string | null | undefined; }) => void;
  deviceCommands: WindowLimiter;
  deviceStreamOpens: WindowLimiter;
  deviceReads: WindowLimiter;
  viewFor: (after: number, principal: Principal) => HostSnapshot;
  deviceStreams: DeviceStreams;
  ownFacts: (slot: SlotId) => { name: string; owned: AgentView[]; missions: MissionView[] };
  giveWork: (slot: SlotId, work: Record<string, unknown>, actor: string) => Promise<{ result: Record<string, unknown>; created: AgentView }>;
  usableNotes: (raw: unknown, here: boolean, exclude: Set<string>) => LotusMemory[] | null;
  currentExchange: (raw: unknown, here: boolean) => Exchange | null;
  personalizationView: () => VoicePersonalizationView;
  fairness: () => FairnessSettings;
  sorting: () => Promise<void> | null;
  looking: () => Promise<void>;
  resumeUiStudio: () => void;
  pair: (call: { req: IncomingMessage; res: ServerResponse }) => Promise<void>;
  stream: (call: { req: IncomingMessage; res: ServerResponse; local: boolean }) => Promise<void>;
}
type AgentView = ReturnType<AgentRuntime["snapshot"]>["agents"][number];
type ConnectedActions = ReturnType<typeof connectedActions>;

/** One command on its way: who asked for what, and what the answer will hold. */
export interface Call {
  action: string;
  input: Record<string, unknown>;
  data: Record<string, unknown>;
  local: boolean;
  device: DevicePrincipal | null;
  principal: Principal;
  actor: string;
  drive: DeviceDrive;
  after: number;
  res: ServerResponse;
  extra: { timing?: { classificationMs: number }; mission?: unknown; data?: unknown; agents?: unknown; agent?: unknown; voice?: VoiceSnapshot };
  task?: OrchTask;
  session?: AgentSession;
  pairCode?: string;
  /** Replaces the usual answer, which carries the whole state. */
  answer?: Record<string, unknown>;
}
export type Command = (call: Call) => unknown;
/** By the name of the action. A name that ends with ".*" takes every action of its kind that nobody else answers. */
export type Commands = Record<string, Command>;
export const same = (actions: Iterable<string>, command: Command): Commands => Object.fromEntries([...actions].map((action) => [action, command]));

export function hostParts(core: HostCore) {
  const parts: Record<string | symbol, unknown> = { ...core }, commands = new Map<string, Command>();
  // A feature that asks for a part before it exists fails at once and by name, not later with an `undefined`.
  const host = new Proxy(parts, { get: (all, name) => { if (!(name in all)) throw new Error(`The Host's "${String(name)}" is not ready yet.`); return all[name]; } }) as unknown as Host;
  const add = ({ commands: own = {}, ...more }: Partial<Host> & { commands?: Commands }) => {
    for (const [name, part] of Object.entries(more)) { if (name in parts) throw new Error(`Two features offer "${name}".`); parts[name] = part; }
    for (const [action, command] of Object.entries(own)) { if (commands.has(action)) throw new Error(`Two features answer "${action}".`); commands.set(action, command); }
  };
  return { host, add, commands };
}

export async function run(commands: ReadonlyMap<string, Command>, call: Call): Promise<void> {
  const command = commands.get(call.action) ?? commands.get(`${call.action.split(".")[0]}.*`);
  if (!command) throw new Error("Unknown Host action.");
  await command(call);
}
