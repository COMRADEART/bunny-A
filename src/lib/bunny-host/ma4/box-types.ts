/** Agent box view types, shared by the Host and the Island UI (no server code). */
export type Skipped = { path: string; reason: "link" | "secret" | "ignored-folder" | "too-large" | "limit" | "unreadable" | "name" | "outside" };
export type DiffLine = { kind: "same" | "add" | "del"; text: string };
export type BoxFileChange = { path: string; change: "added" | "modified" | "deleted"; binary: boolean; tooLarge: boolean; afterSha256?: string; hunks: DiffLine[][]; added: number; removed: number };
export type BoxDiff = { changes: BoxFileChange[]; unchanged: number; ignoredLinks: string[]; truncated: boolean; at: number };
export type ConsoleLine = { at: number; kind: "stdout" | "stderr" | "command" | "system"; runId: number | null; text: string };
export type BoxRun = { id: number; argv: string[]; state: "queued" | "running" | "done" | "failed" | "cancelled" | "timed-out"; exitCode: number | null; durationMs: number | null; outputTruncated: boolean; startedAt: number };
export type BoxRecord = {
  agentId: string;
  projectId: string;
  projectName: string;
  state: "starting" | "ready" | "blocked" | "closed";
  reason: string;
  limits: { memoryMb: number; pids: number; diskMb: number };
  startedAt: number;
  pulled: { files: number; bytes: number; skipped: Skipped[]; truncated: boolean; at: number } | null;
  runs: BoxRun[];
  console: ConsoleLine[];
  diff: BoxDiff | null;
};
export type BoxesView = { boxes: BoxRecord[]; maxBoxes: number; distro: string };

