/**
 * Agent boxes, Host side: one box per agent, each tied to one approved project folder. Holds what the console card
 * shows (status, live output, the files that went in, the diff that came out). Workstation-only: paired devices never
 * see or drive a box. Nothing in here writes to the project folder.
 */
import { BoxBlocked, BoxLimitsSchema, BoxSession, type BoxAvailability, type BoxMessage, type BoxSpawner, type Launcher } from "./box-session.server.ts";
import { changeset, pullIn, type PulledFile } from "./box-files.server.ts";
import type { BoxDiff, BoxRecord, BoxesView, ConsoleLine } from "./box-types.ts";
export type { BoxDiff, BoxRecord, BoxesView, ConsoleLine } from "./box-types.ts";

export const BOX_ACTIONS = ["box.start", "box.pull", "box.exec", "box.cancel", "box.diff", "box.stop", "box.clear"] as const;
export type BoxAction = (typeof BOX_ACTIONS)[number];
const MAX_BOXES = 10;
const CONSOLE_LINES = 400;
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;

export type ProjectResolver = (projectId: string) => { id: string; name: string; path: string };
export type BoxDeps = {
  resolveProject: ProjectResolver;
  emit: (type: string, detail: string) => void;
  spawner?: BoxSpawner;
  launcher?: Launcher;
  availability?: () => Promise<BoxAvailability>;
  now?: () => number;
};

type Live = { record: BoxRecord; session: BoxSession; baseline: Map<string, PulledFile> };
const text = (value: unknown, max: number): string => {
  if (typeof value !== "string" || !value.trim() || value.length > max || [...value].some(c => c.charCodeAt(0) < 32)) throw new Error("Invalid value.");
  return value.trim();
};

export class BoxManager {
  private boxes = new Map<string, Live>();
  private readonly now: () => number;
  private readonly deps: BoxDeps;
  constructor(deps: BoxDeps) { this.deps = deps; this.now = deps.now ?? Date.now; }

  view(): BoxesView {
    return { boxes: [...this.boxes.values()].map(b => structuredClone(b.record)), maxBoxes: MAX_BOXES, distro: "BunnyA-Sandbox" };
  }

  private live(agentId: unknown): Live {
    const id = text(agentId, 100);
    const found = this.boxes.get(id);
    if (!found) throw new Error(`Agent ${id} has no box.`);
    return found;
  }

  private line(record: BoxRecord, kind: ConsoleLine["kind"], runId: number | null, value: string): void {
    record.console.push({ at: this.now(), kind, runId, text: value.slice(0, 2000) });
    if (record.console.length > CONSOLE_LINES) record.console.splice(0, record.console.length - CONSOLE_LINES);
  }

  private onMessage(record: BoxRecord, message: BoxMessage): void {
    if (message.op === "output") this.line(record, message.stream, message.id, message.data);
    if (message.op === "exit") {
      const run = record.runs.find(r => r.id === message.id);
      if (run) {
        run.state = message.cancelled ? "cancelled" : message.timedOut ? "timed-out" : message.exitCode === 0 ? "done" : "failed";
        run.exitCode = message.exitCode; run.durationMs = message.durationMs; run.outputTruncated = message.outputTruncated;
      }
      this.line(record, "system", message.id, `exit ${message.exitCode ?? `signal ${message.signal}`}${message.timedOut ? " (time limit)" : ""}${message.cancelled ? " (cancelled)" : ""}${message.outputTruncated ? " (output limit)" : ""}`);
      this.deps.emit("box.exec", `Agent ${record.agentId} box command ${message.id} ended: ${run?.state ?? "unknown"}.`);
    }
    if (message.op === "error" && message.id !== null) {
      const run = record.runs.find(r => r.id === message.id);
      if (run) run.state = "failed";
      this.line(record, "system", message.id, `refused: ${message.error}`);
    }
  }

  async command(action: BoxAction, data: Record<string, unknown>): Promise<unknown> {
    switch (action) {
      case "box.start": return this.start(data);
      case "box.pull": return this.pull(data);
      case "box.exec": return this.exec(data);
      case "box.cancel": { const b = this.live(data.agentId); const id = Number(data.runId); if (!Number.isSafeInteger(id)) throw new Error("runId must be an integer."); b.session.cancel(id); return { ok: true }; }
      case "box.diff": return this.diff(data);
      case "box.stop": { const b = this.live(data.agentId); b.session.stop(); b.record.state = "closed"; b.record.reason = "Stopped by the owner."; this.deps.emit("box.stopped", `Agent ${b.record.agentId} box stopped by the owner.`); return { ok: true }; }
      case "box.clear": { const b = this.live(data.agentId); if (b.record.state !== "closed" && b.record.state !== "blocked") throw new Error("Stop the box before removing it."); this.boxes.delete(b.record.agentId); return { ok: true }; }
    }
  }

  private async start(data: Record<string, unknown>): Promise<BoxRecord> {
    const agentId = text(data.agentId, 100);
    if (!AGENT_ID.test(agentId)) throw new Error("Invalid agent id.");
    const existing = this.boxes.get(agentId);
    if (existing && (existing.record.state === "ready" || existing.record.state === "starting")) throw new Error(`Agent ${agentId} already has a box.`);
    if ([...this.boxes.values()].filter(b => b.record.state === "ready" || b.record.state === "starting").length >= MAX_BOXES) throw new Error(`At most ${MAX_BOXES} boxes run at once.`);
    // The registered, verified project folder is the only folder a box can be given (refuses inactive or moved projects).
    const project = this.deps.resolveProject(text(data.projectId, 200));
    const limits = BoxLimitsSchema.parse(data.limits ?? {});
    const record: BoxRecord = { agentId, projectId: project.id, projectName: project.name, state: "starting", reason: "", limits, startedAt: this.now(), pulled: null, runs: [], console: [], diff: null };
    const session = new BoxSession(limits, m => this.onMessage(record, m), this.deps.spawner, this.deps.launcher);
    session.onClosed = reason => { if (record.state !== "blocked") { record.state = "closed"; record.reason = reason; } this.line(record, "system", null, reason); };
    this.boxes.set(agentId, { record, session, baseline: new Map() });
    try {
      await session.start(this.deps.availability);
      record.state = "ready";
      this.line(record, "system", null, `Box ready for ${project.name}. No network, no Windows drives.`);
      this.deps.emit("box.started", `Agent ${agentId} box started for project ${project.name}.`);
    } catch (error) {
      record.state = "blocked";
      record.reason = error instanceof Error ? error.message : String(error);
      this.line(record, "system", null, `Blocked: ${record.reason}`);
      this.deps.emit("box.blocked", `Agent ${agentId} box blocked: ${record.reason}`);
      if (!(error instanceof BoxBlocked)) throw error;
    }
    return structuredClone(record);
  }

  /** Copies the box's approved folder in, read-only. Re-resolves the project so a moved or relinked folder is refused. */
  private async pull(data: Record<string, unknown>): Promise<BoxRecord["pulled"]> {
    const b = this.live(data.agentId);
    const project = this.deps.resolveProject(b.record.projectId);
    const pulled = pullIn(project.path);
    const files = new Map([...pulled.files].map(([path, file]) => [path, file.content]));
    if (files.size) await b.session.put(files);
    b.baseline = pulled.files;
    b.record.pulled = { files: pulled.files.size, bytes: pulled.bytes, skipped: pulled.skipped.slice(0, 200), truncated: pulled.truncated, at: this.now() };
    b.record.diff = null;
    this.line(b.record, "system", null, `Pulled in ${pulled.files.size} files (${Math.round(pulled.bytes / 1024)} KB) from ${project.name}; ${pulled.skipped.length} left behind.`);
    this.deps.emit("box.pulled", `Agent ${b.record.agentId} box pulled ${pulled.files.size} files from project ${project.name} (read-only).`);
    return b.record.pulled;
  }

  private exec(data: Record<string, unknown>): { runId: number } {
    const b = this.live(data.agentId);
    if (!Array.isArray(data.argv) || !data.argv.length || data.argv.length > 64 || !data.argv.every(a => typeof a === "string" && a.length <= 4096)) throw new Error("argv must be a list of strings.");
    const argv = data.argv as string[];
    const options: Record<string, number | string> = {};
    for (const key of ["timeoutMs", "outputBytes"] as const) if (data[key] !== undefined) { if (!Number.isSafeInteger(data[key])) throw new Error(`${key} must be an integer.`); options[key] = data[key] as number; }
    if (data.cwd !== undefined) options.cwd = text(data.cwd, 1024);
    const { id, result } = b.session.exec(argv, options);
    b.record.runs.push({ id, argv, state: "running", exitCode: null, durationMs: null, outputTruncated: false, startedAt: this.now() });
    if (b.record.runs.length > 100) b.record.runs.splice(0, b.record.runs.length - 100);
    this.line(b.record, "command", id, `$ ${argv.join(" ")}`);
    result.catch(() => undefined);
    return { runId: id };
  }

  /** Takes a snapshot of the box's /work and compares it with what was pulled in. Writes nothing to the project. */
  private async diff(data: Record<string, unknown>): Promise<BoxDiff> {
    const b = this.live(data.agentId);
    const snapshot = await b.session.snapshot();
    const full = changeset(b.baseline, snapshot);
    // The card shows hunks; whole file bodies stay out of the shared state view.
    const result: BoxDiff = { ...full, changes: full.changes.map(({ before: _b, after: _a, ...change }) => change), at: this.now() };
    b.record.diff = result;
    this.deps.emit("box.diff", `Agent ${b.record.agentId} box diff: ${result.changes.length} changed files (not applied).`);
    return result;
  }

  close(): void { for (const b of this.boxes.values()) b.session.stop(); }
}
