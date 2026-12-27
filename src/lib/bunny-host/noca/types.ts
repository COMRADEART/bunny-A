/**
 * NVIDIA-Labs Open Computer Agent (NOCA) types for Bunny-A.
 *
 * Enforces five controls outside the LLM:
 * 1. Separation of Authority (credentials remain on Host; sanitized target env)
 * 2. Observation-Bound Actions (`stateId` + freshness TTL + live fingerprint drift check)
 * 3. Three Decoupled Profiles (`computer_use`, `browser_use`, `terminal_use`)
 * 4. Exact-Call Human Approvals (`callDigest` SHA-256) + Reconciliation over Blind Replay
 * 5. Evidence-Gated Completion (Assessor requires real recorded `EvidenceRecord` IDs)
 */

export type NocaProfile = "computer_use" | "browser_use" | "terminal_use";

export const NOCA_PROFILES: readonly NocaProfile[] = [
  "computer_use",
  "browser_use",
  "terminal_use",
];

export type NocaObservedNode = {
  nodeId: string;
  role: string;
  name: string;
  value?: string;
  bounds?: { x: number; y: number; w: number; h: number };
  interactive: boolean;
};

export type NocaObservation = {
  stateId: string;
  profile: NocaProfile;
  targetFingerprint: string;
  capturedAt: number;
  expiresAt: number;
  summary: string;
  appOrUrl: string;
  cwd?: string;
  nodes: NocaObservedNode[];
  frameSha256?: string | null;
};

export type NocaRequirement = {
  id: string;
  text: string;
  status: "pending" | "satisfied" | "unsatisfied";
  evidenceIds: string[];
  rationale?: string;
};

export type NocaStepState =
  | "pending"
  | "observing"
  | "awaiting_approval"
  | "running"
  | "uncertain"
  | "completed"
  | "failed"
  | "denied"
  | "skipped";

export type NocaPlanStep = {
  id: string;
  index: number;
  profile: NocaProfile;
  title: string;
  action: string;
  args: Record<string, unknown>;
  readOnly: boolean;
  requirementIds: string[];
  expectedEvidence: string;
  state: NocaStepState;
  stateId?: string | null;
  output?: string | null;
  error?: string | null;
  startedAt?: number | null;
  finishedAt?: number | null;
};

export type NocaPendingCall = {
  callId: string;
  runId: string;
  stepId: string;
  profile: NocaProfile;
  action: string;
  stateId: string;
  args: Record<string, unknown>;
  callDigest: string;
  risk: "write" | "execute" | "destructive";
  summary: string;
  createdAt: number;
  expiresAt: number;
};

export type NocaEvidenceKind =
  | "observation"
  | "tool_output"
  | "command_exit"
  | "reconciliation"
  | "error";

export type NocaEvidenceRecord = {
  id: string;
  at: number;
  stepId: string | null;
  profile: NocaProfile;
  kind: NocaEvidenceKind;
  stateId: string | null;
  summary: string;
  sha256: string;
  payloadPreview: string;
};

export type NocaAssessment = {
  assessedAt: number;
  passed: boolean;
  verdict: "completed" | "needs_evidence" | "failed";
  summary: string;
  requirements: NocaRequirement[];
};

export type NocaRunStatus =
  | "planned"
  | "running"
  | "awaiting_approval"
  | "uncertain"
  | "needs_evidence"
  | "completed"
  | "failed"
  | "stopped";

export type NocaRun = {
  id: string;
  schema: "bunny.noca.v1";
  goal: string;
  projectId: string | null;
  profiles: NocaProfile[];
  status: NocaRunStatus;
  actor: string;
  createdAt: number;
  updatedAt: number;
  latestObservationByProfile: Partial<Record<NocaProfile, NocaObservation>>;
  requirements: NocaRequirement[];
  steps: NocaPlanStep[];
  pendingCall: NocaPendingCall | null;
  evidence: NocaEvidenceRecord[];
  assessment: NocaAssessment | null;
  lastError: string | null;
};

export type NocaRunSummary = Pick<
  NocaRun,
  | "id"
  | "goal"
  | "projectId"
  | "profiles"
  | "status"
  | "createdAt"
  | "updatedAt"
  | "lastError"
> & {
  stepCount: number;
  completedSteps: number;
  evidenceCount: number;
  hasPendingApproval: boolean;
  assessmentVerdict: string | null;
};

export type NocaSnapshot = {
  schema: "bunny.noca.v1";
  activeRunId: string | null;
  runs: NocaRunSummary[];
};
