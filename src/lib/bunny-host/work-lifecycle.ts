/** Read-only Host projection. Buttons and permissions always use the original engine record. */
export type WorkLabel =
  | "Proposed"
  | "Waiting for approval"
  | "Running"
  | "Checking"
  | "Completed"
  | "Stopped"
  | "Failed"
  | "Needs review";

export type WorkRecord = {
  kind:
    | "mission"
    | "task"
    | "agent"
    | "ptask"
    | "goal"
    | "research"
    | "skydive"
    | "security"
    | "noca"
    | "schedule"
    | "occurrence"
    | "monitor"
    | "objective";
  review?: string;
  outcome?: string;
  id: string;
  label: WorkLabel;
  timeline: { sequence: number; at: number; label: WorkLabel }[];
};

/** The latest snapshot can precede or outlive a journal entry. Never infer a timestamp for it. */
export function workTrail(row: WorkRecord): string {
  const labels = row.timeline.map((entry) => entry.label);
  if (labels.at(-1) !== row.label) labels.push(row.label);
  return labels.join(" → ");
}
