import type { UiStudioView, UiVersionMeta } from "../../lib/bunny-host/ui-studio.ts";
import type { UiFinding } from "../../lib/bunny-host/ui-studio-polish.ts";

export type StudioTone = "busy" | "ok" | "warn" | "error";

/** How one version reads in the list. A generation (or the running polish step) whose task waits for the owner says so. */
export function studioStatus(version: UiVersionMeta, tasks: readonly { id: string; state: string }[]): { label: string; tone: StudioTone } {
  if (version.state === "generating") {
    const current = version.stage === "critique" ? version.critiqueTaskId : version.taskId;
    if (tasks.find((task) => task.id === current)?.state === "waiting_for_approval") return { label: "Waiting for your approval", tone: "warn" };
    if (version.stage === "critique") return { label: "Reviewing the page…", tone: "busy" };
    if (version.stage === "revise") {
      const count = version.findings?.length ?? 0;
      return { label: `Applying ${count} ${count === 1 ? "fix" : "fixes"}…`, tone: "busy" };
    }
    return { label: "Generating…", tone: "busy" };
  }
  if (version.state === "ready") return { label: "Ready", tone: "ok" };
  if (version.state === "rejected") return { label: "Rejected", tone: "warn" };
  return { label: "Failed", tone: "error" };
}

export function downloadName(title: string, n: number): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${slug || "design"}-v${n}.html`;
}

/** The chosen version when it still exists; otherwise the newest ready one, else the newest. */
export function selectedVersion(view: UiStudioView | null, designId: string | null, versionId: string | null): UiVersionMeta | null {
  const design = view?.designs.find((row) => row.id === designId);
  if (!design) return null;
  return design.versions.find((row) => row.id === versionId)
    ?? [...design.versions].reverse().find((row) => row.state === "ready")
    ?? design.versions.at(-1)
    ?? null;
}

/** The reviewer's findings as list rows, in the stored (severity) order. */
export function findingRows(findings: readonly UiFinding[] | null): { key: string; severity: string; area: string; text: string }[] {
  return (findings ?? []).map((finding, index) => ({ key: `${index}-${finding.area}`, severity: finding.severity, area: finding.area, text: `${finding.summary} → ${finding.fix}` }));
}

/** The version picker line; long create/refine instructions are shortened (the caption shows the whole text). */
export function versionLabel(version: UiVersionMeta): string {
  const text = version.instruction.replace(/\s+/g, " ").trim();
  return `v${version.n} · ${text.length > 60 ? `${text.slice(0, 59)}…` : text}`;
}
