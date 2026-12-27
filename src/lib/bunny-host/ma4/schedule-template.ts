/**
 * The parts of a schedule that the browser form and the Host's typed automations both build: the times of an interval and
 * the read-only file tasks. One copy, so both make the same task with the same limits. Pure and without Node imports,
 * because the browser loads it too.
 */
export const minutesOf = (hm: string) => { const [h, m] = hm.split(":").map(Number); return h * 60 + m; };
export const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** The wall times of one interval day, in minutes: start, start + every, ... up to and including the end. */
export function intervalTimes(t: { everyMinutes: number; start: string; end: string }): number[] {
  const out: number[] = [];
  // A form may ask before its fields are valid: a step of 0 must not loop.
  if (t.everyMinutes >= 1) for (let m = minutesOf(t.start); m <= minutesOf(t.end); m += t.everyMinutes) out.push(m);
  return out;
}

export type FileWork = { task: "check" | "summarize"; root: string; files: string[]; model: string; review: boolean };
/** The smallest team for the work: reads, then a Worker and an optional Reviewer. The Host validates every step again. */
export function fileSteps(d: FileWork) {
  const reads = d.files.map((path, i) => ({ id: `read${i + 1}`, kind: d.task === "check" ? "file.stat" : "file.read", input: { root: d.root, path }, model: null }));
  if (d.task !== "summarize") return reads;
  const from = reads.map(r => r.id).join(",");
  return [...reads, { id: "summary", kind: "local.generate", input: { prompt: "Summarize these files for the owner: what changed, what is open, what needs attention. Use only the sources.", contextFrom: from }, model: d.model },
    ...(d.review ? [{ id: "review", kind: "local.review", input: { criteria: "Every statement in the summary is supported by the sources.", subjectFrom: "summary", contextFrom: from }, model: d.model }] : [])];
}
/** A task that only reads that one folder, with local models only. */
export function fileAction(d: FileWork & { title: string; projectId: string; background: boolean; maxModelCalls: number; maxMinutes: number; expiresAt: number }) {
  const steps = fileSteps(d);
  return {
    type: "task" as const,
    spec: { title: d.title, projectId: d.projectId, steps, acceptance: { requiredSteps: steps.map(s => s.id), description: "Every step completed with a receipt." } },
    envelope: { capabilities: [...new Set(steps.map(s => s.kind))], providers: ["ollama"], localOnly: true, models: d.task === "summarize" ? [d.model] : [], projectScopes: [d.projectId],
      sideEffects: false, background: d.background, budgets: { maxModelCalls: d.maxModelCalls, maxWallMs: d.maxMinutes * 60_000 }, expiresAt: d.expiresAt, grants: { files: [{ root: d.root, access: "read" }] } },
  };
}
