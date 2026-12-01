import type { UiStudioView, UiVersionMeta } from "../../lib/bunny-host/ui-studio.ts";

export type StudioTone = "busy" | "ok" | "warn" | "error";

/** How one version reads in the list. A generation whose task waits for the owner says so. */
export function studioStatus(version: UiVersionMeta, tasks: readonly { id: string; state: string }[]): { label: string; tone: StudioTone } {
  if (version.state === "generating")
    return tasks.find((task) => task.id === version.taskId)?.state === "waiting_for_approval" ? { label: "Waiting for your approval", tone: "warn" } : { label: "Generating…", tone: "busy" };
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
