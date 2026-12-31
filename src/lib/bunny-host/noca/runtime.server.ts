import { defaultLocalChatModel, isEmbeddingModel } from "../router.ts";
import { selectOllamaModel } from "../ollama-local.server.ts";
import { ollamaBaseUrl, ollamaGenerate, type TokenCount } from "../../orch/model-gateway.server.ts";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { NOCA_READ_ONLY_ACTIONS, PROFILE_ACTIONS, type NocaControllerAdapter } from "./controllers.server.ts";
import {
  DEFAULT_OBSERVATION_TTL_MS,
  NocaStaleStateError,
  ObservationLedger,
  computeCallDigest,
  sha256Hex,
} from "./observations.server.ts";
import {
  NOCA_PROFILES,
  type NocaAssessment,
  type NocaEvidenceKind,
  type NocaEvidenceRecord,
  type NocaObservation,
  type NocaPendingCall,
  type NocaPlanStep,
  type NocaProfile,
  type NocaRequirement,
  type NocaRun,
  type NocaSnapshot,
} from "./types.ts";

const MAX_RUNS = 40;
const APPROVAL_TTL_MS = 5 * 60_000;

export class NocaError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "NocaError";
    this.code = code;
    this.status = status;
  }
}

export type NocaPlannerOutput = {
  requirements: string[];
  steps: Array<{
    profile: NocaProfile;
    title: string;
    action: string;
    args: Record<string, unknown>;
    readOnly: boolean;
    requirementIndices?: number[];
    expectedEvidence: string;
  }>;
};

export type NocaAssessorOutput = {
  summary: string;
  requirements: Array<{
    id: string;
    status: "satisfied" | "unsatisfied";
    evidenceIds: string[];
    rationale: string;
  }>;
};

export type NocaRuntimeOptions = {
  stateFile: string;
  controllers: Record<NocaProfile, NocaControllerAdapter>;
  resolveProject: (projectId: string | null) => { id: string; name: string; path: string } | null;
  runPlannerModel?: (req: {
    goal: string;
    profiles: NocaProfile[];
    initialObservation: NocaObservation;
    requirements: string[];
    model: string | null;
    signal: AbortSignal;
  }) => Promise<NocaPlannerOutput | null>;
  runAssessorModel?: (req: {
    goal: string;
    requirements: NocaRequirement[];
    evidence: NocaEvidenceRecord[];
    signal: AbortSignal;
  }) => Promise<NocaAssessorOutput | null>;
  onUpdate?: (eventType: string, detail: string) => void;
  /** Hears of the tokens that planning used. */
  onTokens?: TokenCount;
  observationTtlMs?: number;
  now?: () => number;
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function classifyRisk(action: string): "write" | "execute" | "destructive" {
  if (action === "terminal.run") return "execute";
  if (action === "terminal.write_file") return "write";
  if (action === "computer.focus_window" || action === "computer.open_app") return "write";
  return "destructive";
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const p: unknown = JSON.parse(trimmed);
    return isPlainObject(p) ? p : null;
  } catch {
    const m = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (m?.[1]) {
      try {
        const p: unknown = JSON.parse(m[1].trim());
        return isPlainObject(p) ? p : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** NOCA's own default: a local NVIDIA Nemotron when one is installed, otherwise the model Chat prefers. A requested model always wins. */
export function preferredNocaModel(names: readonly string[]): string | null {
  return names.find((name) => /nemotron/i.test(name) && !isEmbeddingModel(name) && !/(:|-)cloud$/i.test(name)) ?? defaultLocalChatModel(names);
}

async function pickOllamaChatModel(ollamaBase: string, requested: string | null, signal: AbortSignal): Promise<string | null> {
  if (requested && requested !== "auto" && !isEmbeddingModel(requested)) return requested;
  return (await selectOllamaModel({ base: ollamaBase, requested: null, localOnly: false, signal, prefer: preferredNocaModel })).model;
}

async function defaultOllamaPlanner(req: {
  goal: string;
  profiles: NocaProfile[];
  initialObservation: NocaObservation;
  requirements: string[];
  model: string | null;
  signal: AbortSignal;
}, count: TokenCount | null): Promise<NocaPlannerOutput | null> {
  try {
    const ollamaBase = ollamaBaseUrl();
    const model = await pickOllamaChatModel(ollamaBase, req.model, req.signal);
    if (!model) return null;

    const system = [
      "You are the NOCA Planner inside Bunny-A. Emit ONLY valid JSON.",
      `Allowed profiles: ${req.profiles.join(", ")}.`,
      "Allowed actions:",
      '- computer_use: "computer.observe" (readOnly), "computer.list_windows" (readOnly), "computer.focus_window" (write), "computer.open_app" (write)',
      '- browser_use: "browser.observe" (readOnly), "browser.navigate" (readOnly, args:{url}), "browser.extract" (readOnly, args:{query})',
      '- terminal_use: "terminal.observe" (readOnly), "terminal.list_dir" (readOnly, args:{path}), "terminal.read_file" (readOnly, args:{path}), "terminal.run" (execute, args:{argv:[...]}), "terminal.write_file" (write, args:{path,content})',
      'Always use relative paths inside the workspace root (e.g. "." or "notes/file.txt").',
      'Return JSON: {"requirements":["..."],"steps":[{"profile":"...","title":"...","action":"...","args":{},"readOnly":true,"requirementIndices":[0],"expectedEvidence":"..."}]}',
      "Keep plans concise (2 to 5 concrete steps).",
    ].join("\n");

    const user = [
      `Goal: ${req.goal}`,
      req.requirements.length ? `Operator requirements:\n${req.requirements.map((r, i) => `${i}. ${r}`).join("\n")}` : "",
      `Initial observation (${req.initialObservation.profile}, ${req.initialObservation.stateId}): ${req.initialObservation.summary}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const res = await ollamaGenerate({
      base: ollamaBase, path: "/api/chat", cls: "interactive", signal: req.signal, timeoutMs: 45_000, count,
      body: {
        model,
        stream: false,
        think: false,
        format: "json",
        options: { temperature: 0.2, num_predict: 650 },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { message?: { content?: string } };
    const parsed = extractJsonObject(body.message?.content ?? "");
    if (!parsed || !Array.isArray(parsed.steps) || parsed.steps.length === 0) return null;

    const reqs = req.requirements.length
      ? req.requirements
      : Array.isArray(parsed.requirements)
        ? parsed.requirements.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 6)
        : [`Observe target state and gather evidence for: ${req.goal.slice(0, 120)}`];

    const steps: NocaPlannerOutput["steps"] = [];
    for (const raw of parsed.steps.slice(0, 6)) {
      if (!isPlainObject(raw)) continue;
      const profile = req.profiles.includes(raw.profile as NocaProfile)
        ? (raw.profile as NocaProfile)
        : req.profiles[0];
      const action = typeof raw.action === "string" && raw.action.trim() ? raw.action.trim() : `${profile.split("_")[0]}.observe`;
      const isRead = NOCA_READ_ONLY_ACTIONS.has(action);
      steps.push({
        profile,
        title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim().slice(0, 120) : action,
        action,
        args: isPlainObject(raw.args) ? raw.args : {},
        readOnly: isRead,
        requirementIndices: Array.isArray(raw.requirementIndices)
          ? raw.requirementIndices.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < reqs.length)
          : [0],
        expectedEvidence:
          typeof raw.expectedEvidence === "string" && raw.expectedEvidence.trim()
            ? raw.expectedEvidence.trim().slice(0, 200)
            : `Recorded output from ${action}`,
      });
    }
    return steps.length > 0 ? { requirements: reqs, steps } : null;
  } catch {
    return null;
  }
}

function deterministicFallbackPlan(
  goal: string,
  profiles: NocaProfile[],
  explicitRequirements: string[],
): NocaPlannerOutput {
  const requirements = explicitRequirements.length
    ? explicitRequirements
    : [`Gather verified live evidence for: ${goal.slice(0, 120)}`];
  const steps: NocaPlannerOutput["steps"] = [];
  if (profiles.includes("terminal_use")) {
    steps.push({
      profile: "terminal_use",
      title: "Inspect workspace directory",
      action: "terminal.observe",
      args: {},
      readOnly: true,
      requirementIndices: [0],
      expectedEvidence: "Directory listing and git fingerprint",
    });
  }
  if (profiles.includes("computer_use")) {
    steps.push({
      profile: "computer_use",
      title: "Inspect active desktop windows",
      action: "computer.list_windows",
      args: {},
      readOnly: true,
      requirementIndices: [0],
      expectedEvidence: "Visible window list with Privacy Shield check",
    });
  }
  if (profiles.includes("browser_use")) {
    const urlMatch = /https?:\/\/[^\s"'<>]+/i.exec(goal);
    if (urlMatch) {
      steps.push({
        profile: "browser_use",
        title: `Fetch public page metadata`,
        action: "browser.navigate",
        args: { url: urlMatch[0] },
        readOnly: true,
        requirementIndices: [0],
        expectedEvidence: "HTTP status and DOM headings/links snapshot",
      });
    }
  }
  if (steps.length === 0) {
    const p = profiles[0] ?? "terminal_use";
    const action = p === "computer_use" ? "computer.observe" : p === "browser_use" ? "browser.observe" : "terminal.observe";
    steps.push({
      profile: p,
      title: `Observe ${p} state`,
      action,
      args: {},
      readOnly: true,
      requirementIndices: [0],
      expectedEvidence: `Fresh ${p} observation`,
    });
  }
  return { requirements, steps };
}

export class NocaRuntime {
  private readonly stateFile: string;
  private readonly controllers: Record<NocaProfile, NocaControllerAdapter>;
  private readonly resolveProject: NocaRuntimeOptions["resolveProject"];
  private readonly runPlannerModel: NonNullable<NocaRuntimeOptions["runPlannerModel"]>;
  private readonly runAssessorModel: NocaRuntimeOptions["runAssessorModel"];
  private readonly onUpdate?: (eventType: string, detail: string) => void;
  private readonly now: () => number;
  private readonly ledger: ObservationLedger;
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly inFlightRuns = new Set<string>();
  private runs: NocaRun[] = [];
  private activeRunId: string | null = null;

  private isStopped(run: NocaRun, ac: AbortController): boolean {
    return ac.signal.aborted || run.status === "stopped";
  }

  private async withRunLock<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    if (this.inFlightRuns.has(runId)) {
      throw new NocaError(
        "RUN_BUSY",
        `NOCA run "${runId}" already has an active operation in flight. Wait for it to finish before retrying.`,
        409,
      );
    }
    this.inFlightRuns.add(runId);
    try {
      return await fn();
    } finally {
      this.inFlightRuns.delete(runId);
    }
  }

  constructor(options: NocaRuntimeOptions) {
    this.stateFile = options.stateFile;
    this.controllers = options.controllers;
    this.resolveProject = options.resolveProject;
    this.runPlannerModel = options.runPlannerModel ?? ((req) => defaultOllamaPlanner(req, options.onTokens ?? null));
    this.runAssessorModel = options.runAssessorModel;
    this.onUpdate = options.onUpdate;
    this.now = options.now ?? Date.now;
    this.ledger = new ObservationLedger({
      now: this.now,
      defaultTtlMs: options.observationTtlMs ?? DEFAULT_OBSERVATION_TTL_MS,
    });
    this.load();
  }

  private load(): void {
    if (!existsSync(this.stateFile)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.stateFile, "utf8")) as { runs?: NocaRun[] };
      if (!Array.isArray(parsed?.runs)) throw new Error("no runs");
      this.runs = parsed.runs.filter((run) => run && typeof run.id === "string" && Array.isArray(run.steps)).slice(0, MAX_RUNS).map((run) => {
        if (run.status === "running") {
          return {
            ...run,
            status: "stopped" as const,
            // A step that was mid-action has no known outcome; it is never left looking active.
            steps: run.steps.map((step) => step.state === "running"
              ? { ...step, state: "uncertain" as const, error: "Host restarted during this step; its outcome is unknown.", finishedAt: this.now() }
              : step),
            lastError: "Host restarted while NOCA run was active.",
            updatedAt: this.now(),
          };
        }
        return run;
      });
    } catch {
      this.runs = [];
      renameSync(this.stateFile, `${this.stateFile}.damaged-${this.now()}`); // kept for recovery, never overwritten
    }
  }

  private save(): void {
    mkdirSync(dirname(this.stateFile), { recursive: true });
    const tmp = `${this.stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify({ schema: "bunny.noca.v1", runs: this.runs.slice(0, MAX_RUNS) }, null, 2), "utf8");
    renameSync(tmp, this.stateFile);
  }

  private emit(type: string, detail: string): void {
    try {
      this.onUpdate?.(type, detail);
    } catch {
      // Never let telemetry crash runtime execution
    }
  }

  private requireRun(runId: string): NocaRun {
    const found = this.runs.find((r) => r.id === runId);
    if (!found) throw new NocaError("NOT_FOUND", `NOCA run "${runId}" not found.`, 404);
    return found;
  }

  private addEvidence(
    run: NocaRun,
    input: {
      stepId: string | null;
      profile: NocaProfile;
      kind: NocaEvidenceKind;
      stateId: string | null;
      summary: string;
      payload: string;
    },
  ): NocaEvidenceRecord {
    const record: NocaEvidenceRecord = {
      id: `ev_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
      at: this.now(),
      stepId: input.stepId,
      profile: input.profile,
      kind: input.kind,
      stateId: input.stateId,
      summary: input.summary.slice(0, 240),
      sha256: sha256Hex(input.payload),
      payloadPreview: input.payload.slice(0, 1200),
    };
    run.evidence.push(record);
    return record;
  }

  private projectPathFor(run: Pick<NocaRun, "projectId">): string | null {
    return this.resolveProject(run.projectId)?.path ?? null;
  }

  snapshot(): NocaSnapshot {
    return {
      schema: "bunny.noca.v1",
      activeRunId: this.activeRunId,
      runs: this.runs.slice(0, 25).map((r) => ({
        id: r.id,
        goal: r.goal,
        projectId: r.projectId,
        profiles: r.profiles,
        status: r.status,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        lastError: r.lastError,
        stepCount: r.steps.length,
        completedSteps: r.steps.filter((s) => s.state === "completed").length,
        evidenceCount: r.evidence.length,
        hasPendingApproval: r.pendingCall !== null,
        assessmentVerdict: r.assessment?.verdict ?? null,
      })),
    };
  }

  get(runId: string): NocaRun | null {
    const found = this.runs.find((r) => r.id === runId);
    return found ? structuredClone(found) : null;
  }

  async observe(
    profile: NocaProfile,
    opts: { projectId?: string | null; url?: string; signal?: AbortSignal } = {},
  ): Promise<NocaObservation> {
    if (!NOCA_PROFILES.includes(profile)) {
      throw new NocaError("INVALID_PROFILE", `Unknown NOCA profile "${profile}".`, 400);
    }
    const project = this.resolveProject(opts.projectId ?? null);
    const ac = new AbortController();
    const signal = opts.signal ? AbortSignal.any([opts.signal, ac.signal]) : ac.signal;
    const raw = await this.controllers[profile].observe({
      projectPath: project?.path ?? null,
      url: opts.url,
      signal,
    });
    return this.ledger.record(raw);
  }

  async plan(input: {
    goal: string;
    profiles?: NocaProfile[];
    projectId?: string | null;
    requirements?: string[];
    actor?: string;
    model?: string | null;
  }): Promise<NocaRun> {
    const goal = String(input.goal ?? "").trim();
    if (!goal) throw new NocaError("INVALID_INPUT", "Enter a goal to plan a NOCA run.", 400);

    const requestedProfiles = (input.profiles ?? []).filter((p): p is NocaProfile =>
      NOCA_PROFILES.includes(p),
    );
    const profiles: NocaProfile[] = requestedProfiles.length
      ? [...new Set(requestedProfiles)]
      : ["terminal_use", "computer_use", "browser_use"];

    const explicitReqs = (input.requirements ?? [])
      .map((r) => String(r ?? "").trim())
      .filter(Boolean)
      .slice(0, 8);

    const project = this.resolveProject(input.projectId ?? null);
    const runId = `noca_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const ac = new AbortController();
    this.activeControllers.set(runId, ac);

    try {
      const primaryProfile = profiles[0];
      const initialObs = await this.observe(primaryProfile, {
        projectId: project?.id ?? null,
        signal: ac.signal,
      });

      const planned =
        (await this.runPlannerModel({
          goal,
          profiles,
          initialObservation: initialObs,
          requirements: explicitReqs,
          model: input.model ?? null,
          signal: ac.signal,
        })) ?? deterministicFallbackPlan(goal, profiles, explicitReqs);

      const requirements: NocaRequirement[] = planned.requirements.map((text, idx) => ({
        id: `req_${idx + 1}`,
        text,
        status: "pending",
        evidenceIds: [],
      }));

      const steps: NocaPlanStep[] = planned.steps.map((s, idx) => {
        const profileAllowed = profiles.includes(s.profile);
        const safeProfile: NocaProfile = profileAllowed ? s.profile : profiles[0];
        const allowedForProfile = PROFILE_ACTIONS[safeProfile];
        const fallbackObserve =
          safeProfile === "computer_use"
            ? "computer.observe"
            : safeProfile === "browser_use"
              ? "browser.observe"
              : "terminal.observe";
        // Never carry a spoofed action or args across profiles or from a disabled profile!
        const actionAllowed = profileAllowed && allowedForProfile.has(s.action);
        const safeAction = actionAllowed ? s.action : fallbackObserve;
        const readOnly = actionAllowed ? Boolean(s.readOnly) && NOCA_READ_ONLY_ACTIONS.has(safeAction) : true;
        const safeArgs = actionAllowed ? s.args : {};
        const reqIds = (s.requirementIndices ?? [])
          .filter((i) => i >= 0 && i < requirements.length)
          .map((i) => requirements[i].id);
        return {
          id: `step_${idx + 1}`,
          index: idx,
          profile: safeProfile,
          title: actionAllowed ? s.title : `Observe ${safeProfile} (clamped invalid action "${s.action}")`,
          action: safeAction,
          args: safeArgs,
          readOnly,
          requirementIds: reqIds.length ? reqIds : requirements.length ? [requirements[0].id] : [],
          expectedEvidence: s.expectedEvidence,
          state: "pending",
          stateId: null,
          output: null,
          error: null,
          startedAt: null,
          finishedAt: null,
        };
      });

      const now = this.now();
      const run: NocaRun = {
        id: runId,
        schema: "bunny.noca.v1",
        goal,
        projectId: project?.id ?? null,
        profiles,
        status: "planned",
        actor: input.actor ?? "workstation",
        createdAt: now,
        updatedAt: now,
        latestObservationByProfile: { [primaryProfile]: initialObs },
        requirements,
        steps,
        pendingCall: null,
        evidence: [],
        assessment: null,
        lastError: null,
      };
      this.addEvidence(run, {
        stepId: null,
        profile: primaryProfile,
        kind: "observation",
        stateId: initialObs.stateId,
        summary: `Initial observation: ${initialObs.summary}`,
        payload: JSON.stringify(initialObs),
      });

      this.runs.unshift(run);
      if (this.runs.length > MAX_RUNS) this.runs.length = MAX_RUNS;
      this.save();
      this.emit("noca.planned", `Planned NOCA run ${run.id} with ${steps.length} steps.`);
      return structuredClone(run);
    } finally {
      this.activeControllers.delete(runId);
    }
  }

  async step(runId: string): Promise<NocaRun> {
    return this.withRunLock(runId, async () => {
    const run = this.requireRun(runId);
    if (run.pendingCall) {
      throw new NocaError(
        "APPROVAL_REQUIRED",
        `Run "${runId}" has pending call "${run.pendingCall.callId}" awaiting exact approval or denial.`,
        409,
      );
    }
    if (run.status === "uncertain") {
      throw new NocaError(
        "RECONCILE_REQUIRED",
        `Run "${runId}" is in uncertain state. Reconcile live target state before running another step.`,
        409,
      );
    }
    if (run.status === "stopped") {
      throw new NocaError("RUN_STOPPED", `Run "${runId}" has been stopped.`, 409);
    }

    const next = run.steps.find((s) => s.state === "pending");
    if (!next) {
      return this.assessUnlocked(runId);
    }

    const ac = new AbortController();
    this.activeControllers.set(runId, ac);
    this.activeRunId = runId;
    const projectPath = this.projectPathFor(run);

    try {
      next.state = "observing";
      run.status = "running";
      run.updatedAt = this.now();
      this.save();

      // Always mint a fresh observation if none exists, expired, or evicted from the in-memory ledger
      let obs = run.latestObservationByProfile[next.profile] ?? null;
      const controller = this.controllers[next.profile];
      if (!obs || this.now() > obs.expiresAt || !this.ledger.get(obs.stateId)) {
        const rawObs = await controller.observe({
          projectPath,
          url: typeof next.args.url === "string" ? next.args.url : undefined,
          signal: ac.signal,
        });
        if (this.isStopped(run, ac)) {
          run.status = "stopped";
          this.save();
          return structuredClone(run);
        }
        obs = this.ledger.record(rawObs);
        run.latestObservationByProfile[next.profile] = obs;
        this.addEvidence(run, {
          stepId: next.id,
          profile: next.profile,
          kind: "observation",
          stateId: obs.stateId,
          summary: obs.summary,
          payload: JSON.stringify(obs),
        });
      }

      next.stateId = obs.stateId;
      const isReadAction = next.readOnly && NOCA_READ_ONLY_ACTIONS.has(next.action);

      if (!isReadAction) {
        const callId = `call_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
        const callDigest = computeCallDigest({
          runId: run.id,
          stepId: next.id,
          profile: next.profile,
          action: next.action,
          stateId: obs.stateId,
          args: next.args,
        });
        const pendingCall: NocaPendingCall = {
          callId,
          runId: run.id,
          stepId: next.id,
          profile: next.profile,
          action: next.action,
          stateId: obs.stateId,
          args: next.args,
          callDigest,
          risk: classifyRisk(next.action),
          summary: `${next.profile} · ${next.action}: ${next.title}`,
          createdAt: this.now(),
          expiresAt: this.now() + APPROVAL_TTL_MS,
        };
        next.state = "awaiting_approval";
        run.pendingCall = pendingCall;
        run.status = "awaiting_approval";
        run.updatedAt = this.now();
        this.save();
        this.emit("noca.awaiting_approval", `NOCA call ${callId} requires exact approval (${callDigest.slice(0, 12)}).`);
        return structuredClone(run);
      }

      // Read-only action: verify live fingerprint freshness immediately before execution
      const currentFp = await controller.fingerprint({ projectPath, signal: ac.signal });
      if (this.isStopped(run, ac)) {
        run.status = "stopped";
        this.save();
        return structuredClone(run);
      }
      const freshObs = this.ledger.assertFresh(obs.stateId, next.profile, currentFp);

      next.state = "running";
      next.startedAt = this.now();
      const res = await controller.execute(next.action, next.args, {
        projectPath,
        observation: freshObs,
        signal: ac.signal,
      });
      next.finishedAt = this.now();

      if (this.isStopped(run, ac)) {
        run.status = "stopped";
        this.addEvidence(run, {
          stepId: next.id,
          profile: next.profile,
          kind: "error",
          stateId: freshObs.stateId,
          summary: "Step finished after run was stopped.",
          payload: res.payload || res.summary,
        });
        run.updatedAt = this.now();
        this.save();
        return structuredClone(run);
      }

      if (res.uncertain) {
        next.state = "uncertain";
        next.error = res.summary;
        run.status = "uncertain";
        run.lastError = res.summary;
        this.addEvidence(run, {
          stepId: next.id,
          profile: next.profile,
          kind: "error",
          stateId: freshObs.stateId,
          summary: `Uncertain outcome: ${res.summary}`,
          payload: res.payload || res.summary,
        });
      } else if (res.ok) {
        next.state = "completed";
        next.output = res.payload || res.summary;
        run.status = "planned";
        run.lastError = null;
        this.addEvidence(run, {
          stepId: next.id,
          profile: next.profile,
          kind: "tool_output",
          stateId: freshObs.stateId,
          summary: res.summary,
          payload: res.payload || res.summary,
        });
      } else {
        next.state = "failed";
        next.error = res.summary;
        run.status = "planned";
        run.lastError = res.summary;
        this.addEvidence(run, {
          stepId: next.id,
          profile: next.profile,
          kind: "error",
          stateId: freshObs.stateId,
          summary: res.summary,
          payload: res.payload || res.summary,
        });
      }
      run.updatedAt = this.now();
      this.save();
      return structuredClone(run);
    } catch (err) {
      if (this.isStopped(run, ac)) {
        run.status = "stopped";
        run.updatedAt = this.now();
        this.save();
        return structuredClone(run);
      }
      if (err instanceof NocaStaleStateError) {
        // Invalidate cached stale observation so the next step() re-observes cleanly!
        delete run.latestObservationByProfile[next.profile];
        next.state = "pending";
        run.status = "planned";
        run.lastError = err.message;
        run.updatedAt = this.now();
        this.save();
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      next.state = "failed";
      next.error = msg;
      run.status = "failed";
      run.lastError = msg;
      run.updatedAt = this.now();
      this.save();
      throw err;
    } finally {
      this.activeControllers.delete(runId);
      if (this.activeRunId === runId) this.activeRunId = null;
    }
    });
  }

  async approve(input: {
    runId: string;
    callId: string;
    callDigest: string;
    actor?: string;
  }): Promise<NocaRun> {
    return this.withRunLock(input.runId, async () => {
    const run = this.requireRun(input.runId);
    if (run.status === "stopped") {
      throw new NocaError("RUN_STOPPED", `Run "${input.runId}" has been stopped.`, 409);
    }
    const pending = run.pendingCall;
    if (!pending) {
      throw new NocaError("NO_PENDING_CALL", `Run "${input.runId}" has no pending call to approve.`, 409);
    }
    if (pending.callId !== input.callId || pending.callDigest !== input.callDigest) {
      throw new NocaError(
        "APPROVAL_MISMATCH",
        "Approval callId or SHA-256 callDigest does not match the exact pending call. Nothing executed.",
        409,
      );
    }
    if (this.now() > pending.expiresAt) {
      const step = run.steps.find((s) => s.id === pending.stepId);
      if (step) step.state = "pending";
      delete run.latestObservationByProfile[pending.profile];
      run.pendingCall = null;
      run.status = "planned";
      run.lastError = "Pending approval expired before execution.";
      run.updatedAt = this.now();
      this.save();
      throw new NocaError("APPROVAL_EXPIRED", "Pending approval expired. Re-step to mint a fresh call.", 409);
    }

    const step = run.steps.find((s) => s.id === pending.stepId);
    if (!step) {
      run.pendingCall = null;
      run.status = "failed";
      this.save();
      throw new NocaError("NOT_FOUND", "Step for pending call not found.", 404);
    }

    const ac = new AbortController();
    this.activeControllers.set(run.id, ac);
    const controller = this.controllers[pending.profile];
    const projectPath = this.projectPathFor(run);

    try {
      // NOCA Observation-Bound Enforcement: check live target fingerprint BEFORE executing!
      const liveFp = await controller.fingerprint({ projectPath, signal: ac.signal });
      if (this.isStopped(run, ac)) {
        run.pendingCall = null;
        run.status = "stopped";
        run.updatedAt = this.now();
        this.save();
        return structuredClone(run);
      }
      const freshObs = this.ledger.assertFresh(pending.stateId, pending.profile, liveFp);

      run.pendingCall = null;
      step.state = "running";
      step.startedAt = this.now();
      run.status = "running";
      run.updatedAt = this.now();
      this.save();

      let res;
      try {
        res = await controller.execute(pending.action, pending.args, {
          projectPath,
          observation: freshObs,
          signal: ac.signal,
        });
      } catch (execErr) {
        // Any unexpected exception after dispatch leaves outcome unknown -> uncertain (never stuck "running"!).
        const msg = execErr instanceof Error ? execErr.message : String(execErr);
        res = { ok: false, uncertain: true, summary: `Execution threw error: ${msg}`, payload: msg };
      }
      step.finishedAt = this.now();
      // Always invalidate cached observation after any mutating call executes!
      delete run.latestObservationByProfile[pending.profile];

      if (this.isStopped(run, ac)) {
        step.state = "uncertain";
        run.status = "stopped";
        this.addEvidence(run, {
          stepId: step.id,
          profile: pending.profile,
          kind: "error",
          stateId: freshObs.stateId,
          summary: "Mutating call finished after run was stopped.",
          payload: res.payload || res.summary,
        });
        run.updatedAt = this.now();
        this.save();
        return structuredClone(run);
      }

      if (res.uncertain) {
        step.state = "uncertain";
        step.error = res.summary;
        run.status = "uncertain";
        run.lastError = res.summary;
        this.addEvidence(run, {
          stepId: step.id,
          profile: pending.profile,
          kind: "error",
          stateId: freshObs.stateId,
          summary: `Uncertain outcome: ${res.summary}`,
          payload: res.payload || res.summary,
        });
      } else if (res.ok) {
        step.state = "completed";
        step.output = res.payload || res.summary;
        run.status = "planned";
        run.lastError = null;
        this.addEvidence(run, {
          stepId: step.id,
          profile: pending.profile,
          kind: pending.profile === "terminal_use" && pending.action === "terminal.run" ? "command_exit" : "tool_output",
          stateId: freshObs.stateId,
          summary: res.summary,
          payload: res.payload || res.summary,
        });
        this.emit("noca.executed", `Executed approved NOCA call ${pending.callId} (${pending.action}).`);
      } else {
        step.state = "failed";
        step.error = res.summary;
        run.status = "planned";
        run.lastError = res.summary;
        this.addEvidence(run, {
          stepId: step.id,
          profile: pending.profile,
          kind: "error",
          stateId: freshObs.stateId,
          summary: res.summary,
          payload: res.payload || res.summary,
        });
      }
      run.updatedAt = this.now();
      this.save();
      return structuredClone(run);
    } catch (err) {
      if (err instanceof NocaStaleStateError) {
        // Clear stale approval AND stale observation cache so operator cleanly re-observes & re-approves
        delete run.latestObservationByProfile[pending.profile];
        run.pendingCall = null;
        step.state = "pending";
        run.status = "planned";
        run.lastError = err.message;
        run.updatedAt = this.now();
        this.save();
        throw err;
      }
      throw err;
    } finally {
      this.activeControllers.delete(run.id);
    }
    });
  }

  deny(input: { runId: string; callId: string; reason?: string }): NocaRun {
    if (this.inFlightRuns.has(input.runId)) {
      throw new NocaError("RUN_BUSY", `NOCA run "${input.runId}" is busy.`, 409);
    }
    const run = this.requireRun(input.runId);
    const pending = run.pendingCall;
    if (!pending || pending.callId !== input.callId) {
      throw new NocaError("NO_PENDING_CALL", `Pending call "${input.callId}" not found.`, 409);
    }
    const step = run.steps.find((s) => s.id === pending.stepId);
    if (step) {
      step.state = "denied";
      step.error = input.reason?.trim() || "Denied by operator.";
      step.finishedAt = this.now();
    }
    run.pendingCall = null;
    run.status = "planned";
    this.addEvidence(run, {
      stepId: pending.stepId,
      profile: pending.profile,
      kind: "error",
      stateId: pending.stateId,
      summary: `Call denied by operator: ${input.reason?.trim() || pending.action}`,
      payload: pending.callDigest,
    });
    run.updatedAt = this.now();
    this.save();
    return structuredClone(run);
  }

  async reconcile(runId: string): Promise<NocaRun> {
    return this.withRunLock(runId, async () => {
    const run = this.requireRun(runId);
    if (run.status === "stopped") {
      throw new NocaError("RUN_STOPPED", `Run "${runId}" has been stopped and cannot be reconciled.`, 409);
    }
    const uncertainStep = run.steps.find((s) => s.state === "uncertain");
    const profile: NocaProfile = uncertainStep?.profile ?? run.profiles[0] ?? "terminal_use";
    const ac = new AbortController();
    const obs = await this.observe(profile, { projectId: run.projectId, signal: ac.signal });
    run.latestObservationByProfile[profile] = obs;

    this.addEvidence(run, {
      stepId: uncertainStep?.id ?? null,
      profile,
      kind: "reconciliation",
      stateId: obs.stateId,
      summary: `Reconciled live ${profile} state after uncertainty: ${obs.summary}`,
      payload: JSON.stringify(obs),
    });

    if (uncertainStep) {
      uncertainStep.state = "pending";
      uncertainStep.stateId = obs.stateId;
      uncertainStep.error = "Reconciled — ready to re-evaluate with fresh stateId.";
    }
    run.status = "planned";
    run.lastError = null;
    run.updatedAt = this.now();
    this.save();
    this.emit("noca.reconciled", `Reconciled NOCA run ${run.id} on ${profile} (${obs.stateId}).`);
    return structuredClone(run);
    });
  }

  async assess(runId: string): Promise<NocaRun> {
    return this.withRunLock(runId, async () => this.assessUnlocked(runId));
  }

  private async assessUnlocked(runId: string): Promise<NocaRun> {
    const run = this.requireRun(runId);
    if (run.status === "stopped") {
      throw new NocaError("RUN_STOPPED", `Run "${runId}" has been stopped and cannot be assessed as completed.`, 409);
    }
    const validEvidence = run.evidence.filter((e) => e.kind !== "error");
    const validIds = new Set(validEvidence.map((e) => e.id));

    let assessedReqs: NocaRequirement[];
    let summaryText = "";

    if (this.runAssessorModel) {
      const ac = new AbortController();
      const modelOut = await this.runAssessorModel({
        goal: run.goal,
        requirements: run.requirements,
        evidence: run.evidence,
        signal: ac.signal,
      });
      if (modelOut) {
        summaryText = modelOut.summary;
        assessedReqs = run.requirements.map((req) => {
          const match = modelOut.requirements.find((r) => r.id === req.id);
          const realCitations = (match?.evidenceIds ?? []).filter((id) => validIds.has(id));
          const satisfied = match?.status === "satisfied" && realCitations.length > 0;
          return {
            ...req,
            status: satisfied ? "satisfied" : "unsatisfied",
            evidenceIds: realCitations,
            rationale:
              satisfied
                ? match?.rationale
                : realCitations.length === 0
                  ? "Blocked: no valid recorded non-error evidence cited."
                  : match?.rationale || "Unsatisfied.",
          };
        });
      } else {
        assessedReqs = this.evaluateRequirementsDeterministically(run, validEvidence);
      }
    } else {
      assessedReqs = this.evaluateRequirementsDeterministically(run, validEvidence);
    }

    const allSatisfied =
      assessedReqs.length > 0 &&
      assessedReqs.every((r) => r.status === "satisfied" && r.evidenceIds.length > 0);
    const anyFatalFail = run.steps.some((s) => s.state === "failed" || s.state === "denied") && !allSatisfied;

    const verdict: NocaAssessment["verdict"] = allSatisfied
      ? "completed"
      : anyFatalFail
        ? "failed"
        : "needs_evidence";

    const assessment: NocaAssessment = {
      assessedAt: this.now(),
      passed: allSatisfied,
      verdict,
      summary:
        summaryText ||
        (allSatisfied
          ? `All ${assessedReqs.length} requirement(s) verified with recorded evidence.`
          : `${assessedReqs.filter((r) => r.status === "satisfied").length}/${assessedReqs.length} requirement(s) backed by valid evidence.`),
      requirements: assessedReqs,
    };

    run.requirements = assessedReqs;
    run.assessment = assessment;
    run.status = verdict === "completed" ? "completed" : verdict === "failed" ? "failed" : "needs_evidence";
    run.updatedAt = this.now();
    this.save();
    this.emit("noca.assessed", `Assessed NOCA run ${run.id}: ${verdict}.`);
    return structuredClone(run);
  }

  private evaluateRequirementsDeterministically(
    run: NocaRun,
    validEvidence: NocaEvidenceRecord[],
  ): NocaRequirement[] {
    return run.requirements.map((req) => {
      const linkedSteps = run.steps.filter((s) => s.requirementIds.includes(req.id) && s.state !== "skipped");
      const allLinkedComplete = linkedSteps.length > 0 && linkedSteps.every((s) => s.state === "completed");
      const stepIds = new Set(linkedSteps.filter((s) => s.state === "completed").map((s) => s.id));
      const cited = validEvidence
        .filter((e) => e.stepId !== null && stepIds.has(e.stepId) && e.kind !== "observation")
        .map((e) => e.id);
      const satisfied = allLinkedComplete && cited.length > 0;
      const incompleteCount = linkedSteps.filter((s) => s.state !== "completed").length;
      return {
        ...req,
        status: satisfied ? "satisfied" : "unsatisfied",
        evidenceIds: cited,
        rationale: satisfied
          ? `Verified by ${cited.length} recorded execution evidence item(s) across all ${linkedSteps.length} linked step(s).`
          : incompleteCount > 0
            ? `${incompleteCount} linked step(s) are not completed yet.`
            : "No completed non-observation execution evidence satisfies this requirement yet.",
      };
    });
  }

  stop(runId: string, reason = "Stopped by operator."): NocaRun {
    const run = this.requireRun(runId);
    // A finished run keeps its recorded result.
    if (["completed", "failed", "stopped"].includes(run.status)) return structuredClone(run);
    const ac = this.activeControllers.get(runId);
    if (ac) {
      ac.abort(reason);
      this.activeControllers.delete(runId);
    }
    run.pendingCall = null;
    run.status = "stopped";
    run.lastError = reason;
    run.updatedAt = this.now();
    this.save();
    this.emit("noca.stopped", `NOCA run ${run.id} stopped (${reason}).`);
    return structuredClone(run);
  }
}
