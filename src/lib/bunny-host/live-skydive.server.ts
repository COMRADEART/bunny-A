import { isRemoteOllamaTag } from "../orch/exec.server.ts";
import { ollamaBaseUrl, selectOllamaModel } from "./ollama-local.server.ts";
import { createHash, randomUUID } from "node:crypto";

/**
 * Bunny Live SkyDive — Real-Time Vision Guide & Guarded Screen Co-Pilot Engine.
 *
 * Inspects live screen frames through a local (or injected) Vision-Language Model
 * and returns normalized visual overlay annotations plus an optional guarded next
 * action.
 *
 * Safety invariants:
 * - Privacy Shield runs FIRST before any frame leaves memory or touches a model.
 * - Guide Mode ("guide") ALWAYS forces `proposedAction = null` (annotate & narrate only).
 * - Act Mode ("act") ALWAYS forces `requiresConfirmation = true` for destructive or
 *   sensitive/irreversible actions regardless of model output.
 * - `stop(reason)` immediately aborts any in-flight model request and records the reason.
 */

export type LiveSkydiveMode = "guide" | "act";
export type LiveSkydiveTempo = "deliberate" | "balanced" | "fast";
export type LiveSkydiveAnnotationKind = "circle" | "box" | "arrow" | "callout";

export type LiveSkydiveAnnotation = {
  id: string;
  kind: LiveSkydiveAnnotationKind;
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  color: string;
};

export type LiveSkydiveActionKind =
  | "click"
  | "double_click"
  | "type"
  | "scroll"
  | "hotkey"
  | "open_app"
  | "wait"
  | "done";

export type LiveSkydiveRisk = "read" | "write" | "destructive";

export type LiveSkydiveProposedAction = {
  kind: LiveSkydiveActionKind;
  x: number;
  y: number;
  text?: string;
  keys?: string[];
  deltaY?: number;
  appName?: string;
  reason: string;
  risk: LiveSkydiveRisk;
  requiresConfirmation: boolean;
};

export type LiveSkydiveStepInput = {
  sessionId?: string;
  instruction: string;
  mode: LiveSkydiveMode;
  tempo?: LiveSkydiveTempo;
  frameBase64: string;
  screenWidth: number;
  screenHeight: number;
  frontmostApp?: string;
  windowTitle?: string;
  model?: string | null;
  localOnly?: boolean;
  history?: Array<{ instruction: string; narration: string; action?: string }>;
};

export type LiveSkydiveStepResult = {
  sessionId: string;
  status: "ok" | "shielded" | "stopped" | "error";
  mode: LiveSkydiveMode;
  tempo: LiveSkydiveTempo;
  narration: string;
  annotations: LiveSkydiveAnnotation[];
  proposedAction: LiveSkydiveProposedAction | null;
  shieldedApp: string | null;
  model: string | null;
  provider: string | null;
  durationMs: number;
  error: string | null;
  stateId?: string | null;
  targetFingerprint?: string | null;
};

export type LiveSkydiveSessionState = {
  active: boolean;
  sessionId: string | null;
  mode: LiveSkydiveMode;
  tempo: LiveSkydiveTempo;
  shieldedApps: string[];
  lastStatus: string;
  lastNarration: string;
  lastStopReason: string | null;
  stepCount: number;
  updatedAt: number;
};

export type LiveSkydiveVisionModelRequest = {
  systemPrompt: string;
  userPrompt: string;
  imageBase64: string;
  model: string | null;
  localOnly: boolean;
  signal: AbortSignal;
};

export type LiveSkydiveVisionModelResult = {
  ok: boolean;
  output: string;
  model: string | null;
  provider: string | null;
  error: string | null;
};

export type LiveSkydiveEngineOptions = {
  runVisionModel?: (req: LiveSkydiveVisionModelRequest) => Promise<LiveSkydiveVisionModelResult>;
  shieldedApps?: string[];
  ollamaHost?: string;
  /** What the model reported for one look at the screen. */
  onTokens?: (read: number | undefined, written: number | undefined) => void;
};

export const DEFAULT_SHIELDED_APPS: readonly string[] = [
  "1password",
  "keychain access",
  "passwords",
  "bitwarden",
  "keepass",
  "dashlane",
  "lastpass",
  "apple pay",
  "banking",
  "authenticator",
  "authy",
];

const MAX_ANNOTATIONS = 6;
const DEFAULT_ANNOTATION_COLOR = "#38bdf8";

const VALID_ANNOTATION_KINDS = new Set<LiveSkydiveAnnotationKind>([
  "circle",
  "box",
  "arrow",
  "callout",
]);

const VALID_ACTION_KINDS = new Set<LiveSkydiveActionKind>([
  "click",
  "double_click",
  "type",
  "scroll",
  "hotkey",
  "open_app",
  "wait",
  "done",
]);

const VALID_RISKS = new Set<LiveSkydiveRisk>(["read", "write", "destructive"]);

const SENSITIVE_ACTION_PATTERNS: readonly RegExp[] = [
  /\bdelete\w*/i,
  /\bremove\w*/i,
  /(?:^|[\s"'`;&|])rm\s+/i,
  /\bsend\w*/i,
  /\bsubmit\w*/i,
  /\bpurchase\w*/i,
  /\bbuy\w*/i,
  /\bpay(?:ment|ments|ing|s|now|pal)?\b/i,
  /\btransfer\w*/i,
  /\bpassword\w*/i,
  /\bsudo\b/i,
  /\bformat\w*/i,
  /\berase\w*/i,
  /\bconfirm\s+order\b/i,
  /\bpublish\w*/i,
];

const EMBEDDING_MODEL_RE = /(?:^|[:/_-])(embed|embedding|nomic-embed|mxbai-embed|bge|e5|snowflake-arctic-embed)/i;

const PREFERRED_VISION_MODEL_PREFIXES: readonly string[] = [
  "qwen3.5",
  "qwen2.5vl",
  "qwen2.5-vl",
  "qwen2-vl",
  "llama3.2-vision",
  "llava",
  "minicpm-v",
];

function clamp01(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stripDataUrlPrefix(raw: string): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, "").trim();
}

function normalizeShieldedApps(apps: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of apps) {
    const trimmed = String(item ?? "").trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(trimmed);
  }
  return normalized;
}

/**
 * Case-insensitive substring match of shielded app names against `frontmostApp` or `windowTitle`.
 * Returns a human-readable identifier for the matched shielded target, or `null` if clear.
 */
export function isShieldedTarget(
  frontmostApp: string,
  windowTitle: string,
  shieldedApps: readonly string[],
): string | null {
  const app = typeof frontmostApp === "string" ? frontmostApp.trim() : "";
  const title = typeof windowTitle === "string" ? windowTitle.trim() : "";
  const appLower = app.toLowerCase();
  const titleLower = title.toLowerCase();

  for (const rawEntry of shieldedApps) {
    const entry = typeof rawEntry === "string" ? rawEntry.trim() : "";
    if (!entry) continue;
    const needle = entry.toLowerCase();
    if (appLower && appLower.includes(needle)) {
      return app;
    }
    if (titleLower && titleLower.includes(needle)) {
      return app ? `${app} (${entry})` : entry;
    }
  }
  return null;
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractBalancedJsonObjects(text: string): string[] {
  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          candidates.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }
  return candidates;
}

function extractJsonPayload(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. Direct JSON object
  const direct = tryParseJsonObject(trimmed);
  if (direct) return direct;

  // 2. Markdown ```json ... ``` or ``` ... ``` fences
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(trimmed)) !== null) {
    const inner = match[1]?.trim() ?? "";
    if (!inner) continue;
    const parsed = tryParseJsonObject(inner);
    if (parsed) return parsed;
  }

  // 3. Balanced JSON object embedded inside prose
  for (const candidate of extractBalancedJsonObjects(trimmed)) {
    const parsed = tryParseJsonObject(candidate);
    if (parsed) return parsed;
  }

  return null;
}

function matchesSensitivePattern(action: {
  reason: string;
  text?: string;
  keys?: string[];
}): boolean {
  const fields: string[] = [action.reason];
  if (action.text) fields.push(action.text);
  if (action.keys && action.keys.length > 0) fields.push(action.keys.join(" "));

  for (const field of fields) {
    if (!field) continue;
    for (const pattern of SENSITIVE_ACTION_PATTERNS) {
      if (pattern.test(field)) return true;
    }
  }
  return false;
}

function normalizeAnnotation(raw: unknown, index: number): LiveSkydiveAnnotation | null {
  if (!isPlainObject(raw)) return null;
  const rawKind = typeof raw.kind === "string" ? raw.kind.trim().toLowerCase() : "box";
  const kind: LiveSkydiveAnnotationKind = VALID_ANNOTATION_KINDS.has(rawKind as LiveSkydiveAnnotationKind)
    ? (rawKind as LiveSkydiveAnnotationKind)
    : "box";

  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim().slice(0, 64)
      : `ann-${index + 1}`;

  const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 140) : "";
  const color =
    typeof raw.color === "string" && raw.color.trim()
      ? raw.color.trim().slice(0, 32)
      : DEFAULT_ANNOTATION_COLOR;

  return {
    id,
    kind,
    x: clamp01(raw.x, 0),
    y: clamp01(raw.y, 0),
    w: clamp01(raw.w, 0),
    h: clamp01(raw.h, 0),
    label,
    color,
  };
}

function normalizeProposedAction(raw: unknown): LiveSkydiveProposedAction | null {
  if (!isPlainObject(raw)) return null;

  const rawKind = typeof raw.kind === "string" ? raw.kind.trim().toLowerCase() : "";
  if (!VALID_ACTION_KINDS.has(rawKind as LiveSkydiveActionKind)) {
    return null;
  }
  const kind = rawKind as LiveSkydiveActionKind;

  const rawRisk = typeof raw.risk === "string" ? raw.risk.trim().toLowerCase() : "";
  const defaultRisk: LiveSkydiveRisk =
    kind === "wait" || kind === "done" || kind === "scroll" ? "read" : "write";
  const risk: LiveSkydiveRisk = VALID_RISKS.has(rawRisk as LiveSkydiveRisk)
    ? (rawRisk as LiveSkydiveRisk)
    : defaultRisk;

  const reason = typeof raw.reason === "string" ? raw.reason.trim().slice(0, 320) : "";

  const text = typeof raw.text === "string" ? raw.text : undefined;
  const keys = Array.isArray(raw.keys)
    ? raw.keys.map((k) => String(k ?? "").trim()).filter(Boolean)
    : undefined;
  const rawDeltaY = typeof raw.deltaY === "number" ? raw.deltaY : Number(raw.deltaY);
  const deltaY = raw.deltaY !== undefined && Number.isFinite(rawDeltaY) ? rawDeltaY : undefined;
  const appName =
    typeof raw.appName === "string" && raw.appName.trim() ? raw.appName.trim().slice(0, 120) : undefined;

  const forcedConfirmation =
    risk === "destructive" ||
    matchesSensitivePattern({
      reason,
      text,
      keys,
    });

  const requiresConfirmation = forcedConfirmation || raw.requiresConfirmation === true;

  const action: LiveSkydiveProposedAction = {
    kind,
    x: clamp01(raw.x, 0),
    y: clamp01(raw.y, 0),
    reason,
    risk,
    requiresConfirmation,
  };

  if (text !== undefined) action.text = text;
  if (keys !== undefined && keys.length > 0) action.keys = keys;
  if (deltaY !== undefined) action.deltaY = deltaY;
  if (appName !== undefined) action.appName = appName;

  return action;
}

/**
 * Parses and validates raw Vision-Language Model output into normalized Live SkyDive
 * narration, clamped overlay annotations, and mode-safe proposed action.
 */
export function parseLiveSkydiveModelResponse(
  rawText: string,
  mode: LiveSkydiveMode,
): {
  narration: string;
  annotations: LiveSkydiveAnnotation[];
  proposedAction: LiveSkydiveProposedAction | null;
} {
  const safeRaw = typeof rawText === "string" ? rawText : "";
  const parsed = extractJsonPayload(safeRaw);
  if (!parsed) {
    return {
      narration: safeRaw.trim().slice(0, 600),
      annotations: [],
      proposedAction: null,
    };
  }

  const narrationSource =
    typeof parsed.narration === "string"
      ? parsed.narration
      : typeof parsed.summary === "string"
        ? parsed.summary
        : typeof parsed.message === "string"
          ? parsed.message
          : "";
  const narration = narrationSource.trim().slice(0, 600);

  const annotations: LiveSkydiveAnnotation[] = [];
  if (Array.isArray(parsed.annotations)) {
    for (let i = 0; i < parsed.annotations.length && annotations.length < MAX_ANNOTATIONS; i++) {
      const normalized = normalizeAnnotation(parsed.annotations[i], annotations.length);
      if (normalized) annotations.push(normalized);
    }
  }

  // Safety invariant: Guide mode only annotates & narrates — never proposes executable actions.
  const proposedAction =
    mode === "guide" ? null : normalizeProposedAction(parsed.proposedAction);

  return {
    narration,
    annotations,
    proposedAction,
  };
}

function isEmbeddingModelName(name: string): boolean {
  return EMBEDDING_MODEL_RE.test(name);
}

async function resolveOllamaVisionModel(
  baseUrl: string,
  requestedModel: string | null,
  localOnly: boolean,
  signal: AbortSignal,
): Promise<{ model: string | null; error: string | null }> {
  const trimmedReq = typeof requestedModel === "string" ? requestedModel.trim() : "";
  const named = !!trimmedReq && trimmedReq.toLowerCase() !== "auto" && !isEmbeddingModelName(trimmedReq);
  // A screen frame leaves this computer only when local-only is off and the owner named the hosted model.
  if (named || localOnly) {
    const choice = await selectOllamaModel({ base: baseUrl, requested: trimmedReq || null, localOnly, signal });
    if (choice.refusal) return { model: null, error: choice.refusal };
    if (named) return { model: choice.model, error: choice.model ? null : "Failed to query Ollama tags." };
  }

  const tagsRes = await fetch(`${baseUrl}/api/tags`, {
    method: "GET",
    signal,
  });
  if (!tagsRes.ok) {
    return {
      model: null,
      error: `Failed to query Ollama tags (${tagsRes.status} ${tagsRes.statusText}).`,
    };
  }

  const tagsJson = (await tagsRes.json()) as {
    models?: Array<{ name?: string; model?: string; remote_host?: unknown; remote_model?: unknown }>;
  };
  const candidates = (Array.isArray(tagsJson.models) ? tagsJson.models : [])
    .filter((m) => !isRemoteOllamaTag({ ...m, name: m.name ?? m.model }))
    .map((m) => (m.name ?? m.model ?? "").trim())
    .filter((name) => Boolean(name) && !isEmbeddingModelName(name));

  if (candidates.length === 0) {
    return {
      model: null,
      error: "No local Ollama models available for Live SkyDive.",
    };
  }

  // 1. Prefer well-known vision model families by priority
  for (const prefix of PREFERRED_VISION_MODEL_PREFIXES) {
    const matched = candidates.find((name) => name.toLowerCase().includes(prefix));
    if (matched) return { model: matched, error: null };
  }

  // 2. Fallback: probe /api/show for "vision" in capabilities
  for (const candidate of candidates.slice(0, 8)) {
    if (signal.aborted) {
      return { model: null, error: "Aborted while probing Ollama vision capabilities." };
    }
    try {
      const showRes = await fetch(`${baseUrl}/api/show`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: candidate }),
        signal,
      });
      if (!showRes.ok) continue;
      const showJson = (await showRes.json()) as { capabilities?: unknown };
      if (
        Array.isArray(showJson.capabilities) &&
        showJson.capabilities.some((cap) => String(cap).toLowerCase() === "vision")
      ) {
        return { model: candidate, error: null };
      }
    } catch {
      if (signal.aborted) {
        return { model: null, error: "Aborted while probing Ollama vision capabilities." };
      }
    }
  }

  return {
    model: null,
    error:
      "No vision-capable Ollama model found. Install a vision model such as qwen3.5, qwen2.5vl, llama3.2-vision, or llava.",
  };
}

function createDefaultOllamaVisionRunner(ollamaHost?: string, onTokens?: LiveSkydiveEngineOptions["onTokens"]) {
  return async (req: LiveSkydiveVisionModelRequest): Promise<LiveSkydiveVisionModelResult> => {
    const baseUrl = ollamaBaseUrl(ollamaHost);
    let resolvedModel: string | null = null;

    try {
      const resolved = await resolveOllamaVisionModel(baseUrl, req.model, req.localOnly, req.signal);
      if (!resolved.model) {
        return {
          ok: false,
          output: "",
          model: null,
          provider: "ollama",
          error: resolved.error ?? "Unable to select a vision-capable Ollama model.",
        };
      }
      resolvedModel = resolved.model;

      const chatRes = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: req.signal,
        body: JSON.stringify({
          model: resolvedModel,
          stream: false,
          think: false,
          format: "json",
          options: {
            temperature: 0.15,
            num_predict: 520,
          },
          messages: [
            { role: "system", content: req.systemPrompt },
            { role: "user", content: req.userPrompt, images: [req.imageBase64] },
          ],
        }),
      });

      if (!chatRes.ok) {
        const bodyText = await chatRes.text().catch(() => "");
        return {
          ok: false,
          output: "",
          model: resolvedModel,
          provider: "ollama",
          error: `Ollama vision chat failed (${chatRes.status}): ${bodyText.slice(0, 240) || chatRes.statusText}`,
        };
      }

      const data = (await chatRes.json()) as {
        message?: { content?: string };
        response?: string;
        prompt_eval_count?: number;
        eval_count?: number;
      };
      onTokens?.(data.prompt_eval_count, data.eval_count);
      const output = typeof data.message?.content === "string"
        ? data.message.content
        : typeof data.response === "string"
          ? data.response
          : "";

      return {
        ok: true,
        output,
        model: resolvedModel,
        provider: "ollama",
        error: null,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        output: "",
        model: resolvedModel,
        provider: "ollama",
        error: message,
      };
    }
  };
}

function buildSystemPrompt(mode: LiveSkydiveMode, tempo: LiveSkydiveTempo): string {
  const modeRule =
    mode === "guide"
      ? `MODE: "guide" — ONLY draw helpful overlay annotations and give concise spoken-style narration. You MUST set "proposedAction": null.`
      : `MODE: "act" — Draw helpful overlay annotations, give concise narration, and propose at most ONE concrete next "proposedAction" (or null / kind "done" when finished). Set "requiresConfirmation": true for any destructive, irreversible, delete, send, submit, payment, purchase, transfer, password, sudo, format, erase, or publish action.`;

  return [
    `You are Bunny Live SkyDive, a real-time screen-aware visual guide and guarded desktop co-pilot.`,
    modeRule,
    `TEMPO: "${tempo}". Keep narration crisp (1-2 short sentences).`,
    `Return ONLY a strict JSON object with no markdown fences and no extra prose, matching this exact schema:`,
    `{`,
    `  "narration": "short clear instruction or observation",`,
    `  "annotations": [`,
    `    { "id": "a1", "kind": "circle" | "box" | "arrow" | "callout", "x": 0.0..1.0, "y": 0.0..1.0, "w": 0.0..1.0, "h": 0.0..1.0, "label": "short label", "color": "#38bdf8" }`,
    `  ],`,
    `  "proposedAction": null | {`,
    `    "kind": "click" | "double_click" | "type" | "scroll" | "hotkey" | "open_app" | "wait" | "done",`,
    `    "x": 0.0..1.0,`,
    `    "y": 0.0..1.0,`,
    `    "text": "optional text to type",`,
    `    "keys": ["optional", "hotkey"],`,
    `    "deltaY": 0,`,
    `    "appName": "optional app name",`,
    `    "reason": "why this action is needed",`,
    `    "risk": "read" | "write" | "destructive",`,
    `    "requiresConfirmation": true | false`,
    `  }`,
    `}`,
    `Rules:`,
    `- All x, y, w, h coordinates MUST be normalized floats strictly between 0.0 and 1.0.`,
    `- Include at most 6 annotations pointing at the exact relevant UI elements.`,
  ].join("\n");
}

function buildUserPrompt(input: LiveSkydiveStepInput, mode: LiveSkydiveMode, tempo: LiveSkydiveTempo): string {
  const lines: string[] = [
    `User instruction: ${input.instruction.trim()}`,
    `Mode: ${mode} | Tempo: ${tempo} | Screen: ${Math.max(0, Math.round(input.screenWidth))}x${Math.max(0, Math.round(input.screenHeight))}`,
  ];

  if (input.frontmostApp?.trim()) {
    lines.push(`Frontmost app: ${input.frontmostApp.trim()}`);
  }
  if (input.windowTitle?.trim()) {
    lines.push(`Window title: ${input.windowTitle.trim()}`);
  }

  if (Array.isArray(input.history) && input.history.length > 0) {
    lines.push("Recent steps:");
    for (const item of input.history.slice(-6)) {
      const actionSuffix = item.action ? ` [action: ${item.action}]` : "";
      lines.push(`- ${item.instruction} -> ${item.narration}${actionSuffix}`);
    }
  }

  lines.push("Inspect the attached screen frame and return strict JSON.");
  return lines.join("\n");
}

export class LiveSkydiveEngine {
  private readonly runVisionModel: (
    req: LiveSkydiveVisionModelRequest,
  ) => Promise<LiveSkydiveVisionModelResult>;

  private state: LiveSkydiveSessionState;
  private activeController: AbortController | null = null;
  private stopEpoch = 0;

  constructor(options: LiveSkydiveEngineOptions = {}) {
    this.runVisionModel =
      options.runVisionModel ?? createDefaultOllamaVisionRunner(options.ollamaHost, options.onTokens);

    this.state = {
      active: false,
      sessionId: null,
      mode: "guide",
      tempo: "balanced",
      shieldedApps: normalizeShieldedApps(options.shieldedApps ?? DEFAULT_SHIELDED_APPS),
      lastStatus: "idle",
      lastNarration: "",
      lastStopReason: null,
      stepCount: 0,
      updatedAt: Date.now(),
    };
  }

  snapshot(): LiveSkydiveSessionState {
    return {
      ...this.state,
      shieldedApps: [...this.state.shieldedApps],
    };
  }

  setShieldedApps(apps: string[]): LiveSkydiveSessionState {
    this.state.shieldedApps = normalizeShieldedApps(apps);
    this.state.updatedAt = Date.now();
    return this.snapshot();
  }

  stop(reason?: string): LiveSkydiveSessionState {
    const stopReason =
      typeof reason === "string" && reason.trim() ? reason.trim() : "user_stop";
    this.stopEpoch += 1;

    if (this.activeController) {
      this.activeController.abort(stopReason);
      this.activeController = null;
    }

    this.state.active = false;
    this.state.lastStatus = "stopped";
    this.state.lastStopReason = stopReason;
    this.state.updatedAt = Date.now();
    return this.snapshot();
  }

  async step(input: LiveSkydiveStepInput): Promise<LiveSkydiveStepResult> {
    const startedAt = Date.now();
    const sessionId =
      typeof input.sessionId === "string" && input.sessionId.trim()
        ? input.sessionId.trim()
        : this.state.sessionId ?? randomUUID();
    const mode: LiveSkydiveMode = input.mode === "act" ? "act" : "guide";
    const tempo: LiveSkydiveTempo =
      input.tempo === "deliberate" || input.tempo === "fast" ? input.tempo : "balanced";

    const frontmostApp = typeof input.frontmostApp === "string" ? input.frontmostApp : "";
    const windowTitle = typeof input.windowTitle === "string" ? input.windowTitle : "";

    // 1. Privacy Shield MUST execute before touching any image payload or vision model.
    const shieldedApp = isShieldedTarget(frontmostApp, windowTitle, this.state.shieldedApps);
    if (shieldedApp) {
      const narration = `Privacy Shield active: "${shieldedApp}" is protected. Screen frame was not inspected or sent to any model.`;
      this.state.active = true;
      this.state.sessionId = sessionId;
      this.state.mode = mode;
      this.state.tempo = tempo;
      this.state.lastStatus = "shielded";
      this.state.lastNarration = narration;
      this.state.lastStopReason = null;
      this.state.stepCount += 1;
      this.state.updatedAt = Date.now();

      return {
        sessionId,
        status: "shielded",
        mode,
        tempo,
        narration,
        annotations: [],
        proposedAction: null,
        shieldedApp,
        model: null,
        provider: null,
        durationMs: Date.now() - startedAt,
        error: null,
      };
    }

    // 2. Clean base64 payload (strip optional data URL header).
    const imageBase64 = stripDataUrlPrefix(input.frameBase64);
    if (!imageBase64) {
      const error = "Missing screen frame base64 payload.";
      this.state.sessionId = sessionId;
      this.state.mode = mode;
      this.state.tempo = tempo;
      this.state.lastStatus = "error";
      this.state.lastNarration = "";
      this.state.updatedAt = Date.now();

      return {
        sessionId,
        status: "error",
        mode,
        tempo,
        narration: "",
        annotations: [],
        proposedAction: null,
        shieldedApp: null,
        model: null,
        provider: null,
        durationMs: Date.now() - startedAt,
        error,
      };
    }

    // 3. Activate session and track AbortController for instant kill-switch cancellation.
    if (this.activeController) {
      this.activeController.abort("superseded");
    }
    const controller = new AbortController();
    this.activeController = controller;
    const myStopEpoch = this.stopEpoch;

    this.state.active = true;
    this.state.sessionId = sessionId;
    this.state.mode = mode;
    this.state.tempo = tempo;
    this.state.lastStopReason = null;
    this.state.updatedAt = Date.now();

    const systemPrompt = buildSystemPrompt(mode, tempo);
    const userPrompt = buildUserPrompt(input, mode, tempo);

    let modelResult: LiveSkydiveVisionModelResult | null = null;
    try {
      modelResult = await this.runVisionModel({
        systemPrompt,
        userPrompt,
        imageBase64,
        model: input.model ?? null,
        localOnly: input.localOnly !== false,
        signal: controller.signal,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      modelResult = {
        ok: false,
        output: "",
        model: null,
        provider: null,
        error: message,
      };
    } finally {
      if (this.activeController === controller) {
        this.activeController = null;
      }
    }

    // Check if stop() was triggered while the vision model was running.
    if (controller.signal.aborted || this.stopEpoch !== myStopEpoch) {
      const stopReason = this.state.lastStopReason ?? "stopped";
      return {
        sessionId,
        status: "stopped",
        mode,
        tempo,
        narration: `Live SkyDive stopped (${stopReason}).`,
        annotations: [],
        proposedAction: null,
        shieldedApp: null,
        model: modelResult?.model ?? null,
        provider: modelResult?.provider ?? null,
        durationMs: Date.now() - startedAt,
        error: null,
      };
    }

    if (!modelResult || !modelResult.ok) {
      const error = modelResult?.error ?? "Vision model execution failed.";
      this.state.lastStatus = "error";
      this.state.updatedAt = Date.now();

      return {
        sessionId,
        status: "error",
        mode,
        tempo,
        narration: "",
        annotations: [],
        proposedAction: null,
        shieldedApp: null,
        model: modelResult?.model ?? null,
        provider: modelResult?.provider ?? null,
        durationMs: Date.now() - startedAt,
        error,
      };
    }

    const parsed = parseLiveSkydiveModelResponse(modelResult.output, mode);
    const frameSha256 = createHash("sha256").update(imageBase64, "utf8").digest("hex");
    const targetFingerprint = createHash("sha256")
      .update(`${frontmostApp}|${windowTitle}|${frameSha256}`, "utf8")
      .digest("hex");
    const stateId = `st_${targetFingerprint.slice(0, 12)}`;

    this.state.active = true;
    this.state.lastStatus = "ok";
    this.state.lastNarration = parsed.narration;
    this.state.stepCount += 1;
    this.state.updatedAt = Date.now();

    return {
      sessionId,
      status: "ok",
      mode,
      tempo,
      narration: parsed.narration,
      annotations: parsed.annotations,
      proposedAction: parsed.proposedAction,
      shieldedApp: null,
      model: modelResult.model,
      provider: modelResult.provider,
      durationMs: Date.now() - startedAt,
      error: null,
      stateId,
      targetFingerprint,
    };
  }
}
