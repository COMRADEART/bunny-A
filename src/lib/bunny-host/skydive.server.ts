import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { passingFault } from "./persistence.server.ts";
import { dirname } from "node:path";

/**
 * Bunny SkyDive — Multi-Altitude Deep-Dive Research & Swarm Mode.
 *
 * Drops systematically from high-level framing to ground-level evidence:
 *   30,000 ft (HORIZON)   -> Frame scope, unknowns, and specialist dive tracks
 *   15,000 ft (FREEFALL)  -> Run focused specialist tracks (customizable)
 *    5,000 ft (CANOPY)    -> Cross-check findings, flag contradictions & confidence
 *        0 ft (TOUCHDOWN) -> Write the briefing (+ optional SkyDrive archive)
 *
 * Honesty invariants:
 * - Never invents progress or synthetic answers: every altitude layer records exact Host model output & timing.
 * - Interrupted runs after a Host restart recover explicitly as "interrupted", never "completed".
 * - Cancellation stops the dive cleanly between or during active model runs.
 * - A dive reads no sources. Every step is told so, and the briefing says it was written from memory.
 */

export const SKYDIVE_SCHEMA = "bunny.skydive.v1" as const;

export type SkyDivePreset = "research" | "codebase" | "strategy" | "audit";
export type SkyDiveStatus = "running" | "completed" | "failed" | "cancelled" | "interrupted";
export type SkyDiveAltitude = 30000 | 15000 | 5000 | 0;
export type SkyDiveLayerState = "pending" | "running" | "completed" | "failed" | "cancelled";

export type SkyDiveTrack = {
  id: string;
  name: string;
  focus: string;
  state: SkyDiveLayerState;
  model: string | null;
  provider: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
  output: string;
  error: string | null;
};

export type SkyDiveStageRecord = {
  altitude: SkyDiveAltitude;
  label: string;
  state: SkyDiveLayerState;
  model: string | null;
  provider: string | null;
  startedAt: number | null;
  finishedAt: number | null;
  durationMs: number | null;
  output: string;
  error: string | null;
};

export type SkyDiveRecord = {
  id: string;
  topic: string;
  preset: SkyDivePreset;
  localOnly: boolean;
  requestedModel: string | null;
  status: SkyDiveStatus;
  altitude: SkyDiveAltitude;
  actor: string;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  savedSkyDrivePath: string | null;
  error: string | null;
  horizon: SkyDiveStageRecord;
  tracks: SkyDiveTrack[];
  canopy: SkyDiveStageRecord;
  touchdown: SkyDiveStageRecord;
};

export type SkyDiveSummaryItem = {
  id: string;
  topic: string;
  preset: SkyDivePreset;
  status: SkyDiveStatus;
  altitude: SkyDiveAltitude;
  trackCount: number;
  completedTracks: number;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
  savedSkyDrivePath: string | null;
  error: string | null;
  briefingPreview: string;
};

export type SkyDiveSnapshot = {
  schema: typeof SKYDIVE_SCHEMA;
  activeCount: number;
  totalCount: number;
  dives: SkyDiveSummaryItem[];
};

export type SkyDiveModelRequest = {
  prompt: string;
  localOnly: boolean;
  model: string | null;
  signal: AbortSignal;
};

export type SkyDiveModelResult = {
  ok: boolean;
  output: string;
  /** The model ran into its length limit, so the output may end in the middle of a sentence. */
  cut?: boolean;
  model: string | null;
  provider: string | null;
  error?: string | null;
};

export type SkyDiveEngineDeps = {
  stateFile: string;
  runModel: (req: SkyDiveModelRequest) => Promise<SkyDiveModelResult>;
  archiveToSkyDrive?: (path: string, markdown: string, actor: string) => void;
  onUpdate?: (eventType: string, detail: string, dive: SkyDiveRecord) => void;
};

const PRESET_TRACKS: Record<SkyDivePreset, { name: string; focus: string }[]> = {
  research: [
    { name: "First Principles", focus: "Core mechanisms, definitions, and established facts." },
    { name: "Trade-offs & Risks", focus: "Edge cases, failure modes, costs, and hidden assumptions." },
    { name: "Practical Action Plan", focus: "Concrete next steps, tools, and measurable verification." },
  ],
  codebase: [
    { name: "Architecture Map", focus: "Component boundaries, data flow, and state invariants." },
    { name: "Reliability & Security", focus: "Failure modes, race conditions, trust boundaries, and leaks." },
    { name: "Refactor & Test Plan", focus: "Minimal high-leverage improvements and verification checks." },
  ],
  strategy: [
    { name: "Opportunity & Leverage", focus: "Highest-impact bets, differentiation, and quick wins." },
    { name: "Pre-Mortem Risks", focus: "What could derail execution and how to mitigate early." },
    { name: "90-Day Execution Roadmap", focus: "Phased milestones, owners, and kill criteria." },
  ],
  audit: [
    { name: "Attack Surface & Controls", focus: "Entry points, privilege boundaries, and input validation." },
    { name: "Operational Resilience", focus: "Recovery, idempotency, observability, and rollback paths." },
    { name: "Remediation Priorities", focus: "Ranked P0/P1/P2 fixes with concrete acceptance tests." },
  ],
};

export function parseSkyDivePreset(raw: unknown): SkyDivePreset {
  if (raw === "codebase" || raw === "strategy" || raw === "audit" || raw === "research") return raw;
  return "research";
}

/** The text up to its last finished sentence; all of it when there is none. */
export function wholeSentences(text: string): string {
  let end = 0;
  for (const stop of text.matchAll(/[.!?][)\]"'”*_`]*(?=\s|$)/g)) {
    const line = text.slice(text.lastIndexOf("\n", stop.index) + 1, stop.index);
    if (!/^\s*\d+$/.test(line)) end = stop.index + stop[0].length;
  }
  return (end ? text.slice(0, end) : text).trim();
}

export function slugifyTopic(topic: string): string {
  const s = topic
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || "skydive";
}

function emptyStage(altitude: SkyDiveAltitude, label: string): SkyDiveStageRecord {
  return {
    altitude,
    label,
    state: "pending",
    model: null,
    provider: null,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    output: "",
    error: null,
  };
}

export function renderSkyDiveMarkdown(dive: SkyDiveRecord): string {
  const lines: string[] = [
    `# Bunny SkyDive Dossier: ${dive.topic}`,
    "",
    `- **Dive ID:** \`${dive.id}\``,
    `- **Preset:** \`${dive.preset}\``,
    `- **Status:** \`${dive.status}\` (Altitude: ${dive.altitude.toLocaleString()} ft)`,
    `- **Local Only:** ${dive.localOnly ? "Yes" : "No"}`,
    "- **Sources:** None. Written from the model's memory; check what you act on.",
    `- **Created:** ${new Date(dive.createdAt).toISOString()}`,
    dive.finishedAt ? `- **Completed:** ${new Date(dive.finishedAt).toISOString()}` : "",
    "",
    "---",
    "",
    "## 30,000 ft — Horizon Scan",
    dive.horizon.output || "_Not completed._",
    "",
    "## 15,000 ft — Freefall Specialist Tracks",
    "",
  ];
  for (const t of dive.tracks) {
    lines.push(`### Track: ${t.name} (${t.state}${t.model ? ` · ${t.model}` : ""})`);
    lines.push(`> Focus: ${t.focus}`);
    lines.push("");
    lines.push(t.output || (t.error ? `Error: ${t.error}` : "_Pending_"));
    lines.push("");
  }
  lines.push("## 5,000 ft — Canopy Cross-Check & Risks");
  lines.push(dive.canopy.output || "_Not completed._");
  lines.push("");
  lines.push("## 0 ft — Touchdown Briefing");
  lines.push(dive.touchdown.output || "_Not completed._");
  lines.push("");
  return lines.filter((l) => l !== undefined).join("\n");
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, filePath);
}

export const MAX_RUNNING_DIVES = 3;
const KEPT_DIVES = 50, KEPT_REPORTS = 1000;
/** Whose report a file is. It outlives the dive, of which only the newest are kept. */
type SkyDiveReport = { path: string; actor: string };

/** A dive cannot look anything up. Told so, the local model stops inventing exact figures and names what to check instead. */
const FROM_MEMORY = `You have no sources and cannot look anything up: this is written from memory. Write only what you are sure of. Give no measurements, percentages, prices, dates or version numbers from memory. Where one matters, write "Look up:" and what to look up.`;

export class SkyDiveEngine {
  private readonly deps: SkyDiveEngineDeps;
  private dives: SkyDiveRecord[] = [];
  private reports: SkyDiveReport[] = [];
  private readonly controllers = new Map<string, AbortController>();

  constructor(deps: SkyDiveEngineDeps) {
    this.deps = deps;
    this.load();
  }

  private load(): void {
    if (!existsSync(this.deps.stateFile)) {
      this.dives = [];
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.deps.stateFile, "utf8")) as { dives?: SkyDiveRecord[]; reports?: SkyDiveReport[] };
      if (!Array.isArray(parsed?.dives)) throw new Error("no dives");
      this.dives = parsed.dives.filter((dive) => dive && typeof dive.id === "string" && Array.isArray(dive.tracks) && dive.horizon && dive.canopy && dive.touchdown);
      if (this.dives.length < parsed.dives.length) copyFileSync(this.deps.stateFile, `${this.deps.stateFile}.damaged-${Date.now()}`);
      this.reports = (Array.isArray(parsed.reports) ? parsed.reports : []).filter((row) => typeof row?.path === "string" && typeof row.actor === "string");
      for (const dive of this.dives) this.remember(dive); // a file written before reports were listed
      // Any dive that was mid-air when the Host stopped must recover honestly as "interrupted".
      let changed = false;
      const now = Date.now();
      for (const dive of this.dives) {
        if (dive.status === "running") {
          dive.status = "interrupted";
          dive.error = "Host restarted while SkyDive was in progress.";
          dive.updatedAt = now;
          dive.finishedAt = now;
          if (dive.horizon.state === "running") dive.horizon.state = "cancelled";
          for (const t of dive.tracks) if (t.state === "running") t.state = "cancelled";
          if (dive.canopy.state === "running") dive.canopy.state = "cancelled";
          if (dive.touchdown.state === "running") dive.touchdown.state = "cancelled";
          changed = true;
        }
      }
      if (changed) this.save();
    } catch (error) {
      if (passingFault(error)) return; // read well, only not written
      this.dives = [];
      renameSync(this.deps.stateFile, `${this.deps.stateFile}.damaged-${Date.now()}`); // kept for recovery, never overwritten
    }
  }

  private save(): void {
    writeJsonAtomic(this.deps.stateFile, {
      schema: SKYDIVE_SCHEMA,
      dives: this.dives.slice(0, KEPT_DIVES),
      reports: this.reports,
    });
  }

  private remember({ savedSkyDrivePath: path, actor }: SkyDiveRecord): void {
    if (path && !this.reports.some((row) => row.path === path)) this.reports = [...this.reports, { path, actor }].slice(-KEPT_REPORTS);
  }

  /** The files Bunny saved for the dives of one actor. */
  reportsOf(actor: string): Set<string> {
    return new Set(this.reports.flatMap((row) => (row.actor === actor ? [row.path] : [])));
  }

  list(): SkyDiveRecord[] {
    return this.dives;
  }

  get(id: string): SkyDiveRecord | null {
    return this.dives.find((d) => d.id === id) ?? null;
  }

  /** With an `actor`, only what that actor started: a paired device does not learn of other dives. */
  snapshot(actor?: string): SkyDiveSnapshot {
    const dives = actor === undefined ? this.dives : this.dives.filter((d) => d.actor === actor);
    const activeCount = dives.filter((d) => d.status === "running").length;
    return {
      schema: SKYDIVE_SCHEMA,
      activeCount,
      totalCount: dives.length,
      dives: dives.slice(0, 25).map((d) => ({
        id: d.id,
        topic: d.topic,
        preset: d.preset,
        status: d.status,
        altitude: d.altitude,
        trackCount: d.tracks.length,
        completedTracks: d.tracks.filter((t) => t.state === "completed").length,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        finishedAt: d.finishedAt,
        savedSkyDrivePath: d.savedSkyDrivePath,
        error: d.error,
        briefingPreview: (d.touchdown.output || d.horizon.output || "").slice(0, 220),
      })),
    };
  }

  start(input: {
    topic: string;
    preset?: unknown;
    customTracks?: unknown;
    localOnly?: boolean;
    model?: string | null;
    saveToSkyDrive?: boolean;
    actor?: string;
  }): SkyDiveRecord {
    const topic = typeof input.topic === "string" ? input.topic.trim().slice(0, 600) : "";
    if (!topic) {
      throw new Error("SkyDive requires a topic or objective.");
    }
    // Each dive makes many model calls; without a bound, repeated starts would swamp this computer.
    if (this.dives.filter((dive) => dive.status === "running").length >= MAX_RUNNING_DIVES)
      throw new Error(`${MAX_RUNNING_DIVES} SkyDives are already running. Wait for one to finish or cancel it.`);
    const preset = parseSkyDivePreset(input.preset);
    const localOnly = input.localOnly !== false;
    const requestedModel = typeof input.model === "string" && input.model.trim() && input.model !== "auto" ? input.model.trim().slice(0, 120) : null;

    let rawTracks = PRESET_TRACKS[preset];
    if (Array.isArray(input.customTracks)) {
      const cleaned = input.customTracks
        .map((t) => String(t ?? "").trim())
        .filter(Boolean)
        .slice(0, 5)
        .map((name, idx) => ({
          name: name.slice(0, 80),
          focus: `Deep-dive track #${idx + 1} focusing specifically on: ${name.slice(0, 200)}`,
        }));
      if (cleaned.length > 0) rawTracks = cleaned;
    }

    const now = Date.now();
    const dive: SkyDiveRecord = {
      id: randomUUID(),
      topic,
      preset,
      localOnly,
      requestedModel,
      status: "running",
      altitude: 30000,
      actor: input.actor ?? "workstation",
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
      savedSkyDrivePath: null,
      error: null,
      horizon: emptyStage(30000, "Horizon Scan (30,000 ft)"),
      tracks: rawTracks.map((t, idx) => ({
        id: `track-${idx + 1}`,
        name: t.name,
        focus: t.focus,
        state: "pending",
        model: null,
        provider: null,
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        output: "",
        error: null,
      })),
      canopy: emptyStage(5000, "Canopy Cross-Check (5,000 ft)"),
      touchdown: emptyStage(0, "Touchdown Briefing (0 ft)"),
    };

    this.dives.unshift(dive);
    // Memory keeps what the file keeps.
    this.dives = this.dives.filter((kept, index) => index < 50 || kept.status === "running");
    this.save();

    const controller = new AbortController();
    this.controllers.set(dive.id, controller);
    this.deps.onUpdate?.("skydive.started", `SkyDive launched at 30,000 ft: ${topic.slice(0, 80)}`, dive);

    void this.executeDive(dive, controller.signal, input.saveToSkyDrive !== false);
    return dive;
  }

  cancel(id: string): SkyDiveRecord | null {
    const dive = this.get(id);
    if (!dive) return null;
    const ctrl = this.controllers.get(id);
    if (ctrl) {
      ctrl.abort();
      this.controllers.delete(id);
    }
    if (dive.status === "running") {
      const now = Date.now();
      dive.status = "cancelled";
      dive.updatedAt = now;
      dive.finishedAt = now;
      if (dive.horizon.state === "running") dive.horizon.state = "cancelled";
      for (const t of dive.tracks) if (t.state === "running") t.state = "cancelled";
      if (dive.canopy.state === "running") dive.canopy.state = "cancelled";
      if (dive.touchdown.state === "running") dive.touchdown.state = "cancelled";
      this.save();
      this.deps.onUpdate?.("skydive.cancelled", `SkyDive cancelled at ${dive.altitude.toLocaleString()} ft.`, dive);
    }
    return dive;
  }

  exportToSkyDrive(id: string, actor = "workstation"): string {
    const dive = this.get(id);
    if (!dive) throw new Error(`SkyDive not found: ${id}`);
    if (!this.deps.archiveToSkyDrive) throw new Error("SkyDrive archive bridge is not configured.");
    const stamp = new Date(dive.createdAt).toISOString().slice(0, 10);
    const relPath = `SkyDive/${stamp}-${slugifyTopic(dive.topic)}-${dive.id.slice(0, 6)}.md`;
    this.deps.archiveToSkyDrive(relPath, renderSkyDiveMarkdown(dive), actor);
    dive.savedSkyDrivePath = relPath;
    this.remember(dive);
    dive.updatedAt = Date.now();
    this.save();
    return relPath;
  }

  private async runStage(
    dive: SkyDiveRecord,
    stage: SkyDiveStageRecord | SkyDiveTrack,
    prompt: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (signal.aborted || dive.status !== "running") return false;
    stage.state = "running";
    stage.startedAt = Date.now();
    dive.updatedAt = stage.startedAt;
    this.save();

    const res = await this.deps.runModel({
      prompt,
      localOnly: dive.localOnly,
      model: dive.requestedModel,
      signal,
    });
    const end = Date.now();
    stage.finishedAt = end;
    stage.durationMs = end - (stage.startedAt ?? end);
    stage.model = res.model;
    stage.provider = res.provider;

    if (signal.aborted || dive.status !== "running") {
      stage.state = "cancelled";
      this.save();
      return false;
    }

    if (!res.ok) {
      stage.state = "failed";
      stage.error = res.error ?? "Model execution failed.";
      dive.updatedAt = end;
      this.save();
      return false;
    }

    stage.state = "completed";
    stage.output = res.cut ? wholeSentences(res.output) : res.output.trim();
    dive.updatedAt = end;
    this.save();
    return true;
  }

  private async executeDive(dive: SkyDiveRecord, signal: AbortSignal, saveToSkyDrive: boolean): Promise<void> {
    try {
      // 1. 30,000 ft — Horizon Scan
      dive.altitude = 30000;
      const trackNames = dive.tracks.map((t) => `${t.name} (${t.focus})`).join("; ");
      const horizonPrompt = [
        `You are Bunny SkyDive at 30,000 ft (Horizon Scan).`,
        `Topic: ${dive.topic}`,
        `Preset: ${dive.preset}`,
        `Upcoming specialist tracks: ${trackNames}`,
        FROM_MEMORY,
        `Produce a crisp 5-bullet high-altitude framing: core objective, key constraints, primary unknowns, and what each track should verify. At most 120 words.`,
      ].join("\n");

      const okHorizon = await this.runStage(dive, dive.horizon, horizonPrompt, signal);
      if (!okHorizon) {
        if (dive.status === "running") this.failDive(dive, dive.horizon.error ?? "Horizon scan failed.");
        return;
      }
      this.deps.onUpdate?.("skydive.altitude", `SkyDive descended to 15,000 ft (running ${dive.tracks.length} tracks).`, dive);

      // 2. 15,000 ft — Freefall Specialist Tracks (sequential to respect local GPU/VRAM fairness)
      dive.altitude = 15000;
      for (const track of dive.tracks) {
        if (signal.aborted || dive.status !== "running") return;
        const trackPrompt = [
          `You are Bunny SkyDive at 15,000 ft (Freefall Track: ${track.name}).`,
          `Topic: ${dive.topic}`,
          `Track Focus: ${track.focus}`,
          `Horizon Framing:\n${dive.horizon.output.slice(0, 1200)}`,
          FROM_MEMORY,
          `Explain ONLY this track in 4-6 concrete bullets. At most 170 words.`,
        ].join("\n\n");
        const okTrack = await this.runStage(dive, track, trackPrompt, signal);
        if (!okTrack && (signal.aborted || dive.status !== "running")) return;
      }
      if (!dive.tracks.some((t) => t.state === "completed")) {
        this.failDive(dive, "All Freefall specialist tracks failed.");
        return;
      }

      // 3. 5,000 ft — Canopy Cross-Check
      dive.altitude = 5000;
      this.deps.onUpdate?.("skydive.altitude", `SkyDive opened canopy at 5,000 ft (cross-checking tracks).`, dive);
      const trackDigest = dive.tracks
        .map((t) => `### ${t.name}\n${t.output || `[Failed: ${t.error}]`}`)
        .join("\n\n")
        .slice(0, 4500);
      const canopyPrompt = [
        `You are Bunny SkyDive at 5,000 ft (Canopy Cross-Check).`,
        `Topic: ${dive.topic}`,
        `Specialist Track Reports:\n${trackDigest}`,
        FROM_MEMORY,
        `Identify: (1) highest-confidence agreements, (2) contradictions or blind spots across tracks, and (3) top 2 risks to verify before acting. At most 150 words.`,
      ].join("\n\n");
      const okCanopy = await this.runStage(dive, dive.canopy, canopyPrompt, signal);
      if (!okCanopy) {
        if (dive.status === "running") this.failDive(dive, dive.canopy.error ?? "Canopy cross-check failed.");
        return;
      }

      // 4. 0 ft — Touchdown Briefing
      dive.altitude = 0;
      this.deps.onUpdate?.("skydive.altitude", `SkyDive approaching 0 ft Touchdown Briefing.`, dive);
      const touchdownPrompt = [
        `You are Bunny SkyDive at 0 ft (Touchdown Briefing).`,
        `Topic: ${dive.topic}`,
        `Cross-Check Findings:\n${dive.canopy.output.slice(0, 1800)}`,
        `Track Highlights:\n${trackDigest.slice(0, 2600)}`,
        FROM_MEMORY,
        `Write the final briefing with: 1) Executive Answer (2-3 sentences), 2) Key Findings (3-5 bullets), 3) Concrete Next Steps (3 numbered steps). At most 220 words.`,
      ].join("\n\n");
      const okTouchdown = await this.runStage(dive, dive.touchdown, touchdownPrompt, signal);
      if (!okTouchdown) {
        if (dive.status === "running") this.failDive(dive, dive.touchdown.error ?? "Touchdown briefing failed.");
        return;
      }

      const now = Date.now();
      dive.status = "completed";
      dive.updatedAt = now;
      dive.finishedAt = now;

      if (saveToSkyDrive && this.deps.archiveToSkyDrive) {
        try {
          this.exportToSkyDrive(dive.id, dive.actor);
        } catch {
          // Archiving is best-effort; the dive itself succeeded.
        }
      }

      this.save();
      this.deps.onUpdate?.("skydive.completed", `SkyDive touched down at 0 ft: ${dive.topic.slice(0, 80)}`, dive);
    } catch (err) {
      if (dive.status === "running") {
        this.failDive(dive, err instanceof Error ? err.message : String(err));
      }
    } finally {
      this.controllers.delete(dive.id);
    }
  }

  private failDive(dive: SkyDiveRecord, message: string): void {
    const now = Date.now();
    dive.status = "failed";
    dive.error = message;
    dive.updatedAt = now;
    dive.finishedAt = now;
    const tell = () => { this.save(); this.deps.onUpdate?.("skydive.failed", `SkyDive failed at ${dive.altitude.toLocaleString()} ft: ${message}`, dive); };
    // A full disk is often why it failed, and must not end the Host as well.
    const again = () => { try { tell(); } catch { setTimeout(again, 5_000).unref(); } };
    again();
  }
}
