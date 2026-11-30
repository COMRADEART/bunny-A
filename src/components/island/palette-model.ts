/**
 * APEX UIX-07: the command palette's entries. Pure: built only from Host data the shell already holds and from the
 * navigation table, so the palette can never offer a destination or an entity the Host did not report.
 */
import { NAV_ADVANCED, NAV_PRIMARY } from "./nav-model.ts";
import type { ShellSheet } from "./nav-model.ts";

export type PaletteAction =
  | { kind: "sheet"; sheet: ShellSheet }
  | { kind: "task"; id: string }
  | { kind: "mission"; id: string }
  | { kind: "project"; id: string };

export type PaletteEntry = { id: string; group: "Go to" | "Tasks" | "Missions" | "Projects"; label: string; hint: string; keywords: string[]; action: PaletteAction };

export type PaletteInput = {
  tasks: readonly { id: string; title: string; state: string; updatedAt?: number; createdAt?: number }[];
  missions: readonly { id: string; title: string; state: string }[];
  projects: readonly { id: string; name: string; path: string }[];
};

/** Most recent tasks first; cap keeps the list fast to scan and render. */
export const PALETTE_TASK_LIMIT = 50;

export function paletteEntries(input: PaletteInput): PaletteEntry[] {
  const nav: PaletteEntry[] = [...NAV_PRIMARY, ...NAV_ADVANCED].map((item) => ({
    id: `nav:${item.view}`, group: "Go to", label: item.label, hint: "Open", keywords: [item.view], action: { kind: "sheet", sheet: item.sheet },
  }));
  const tasks: PaletteEntry[] = [...input.tasks]
    .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
    .slice(0, PALETTE_TASK_LIMIT)
    .map((task) => ({ id: `task:${task.id}`, group: "Tasks", label: task.title || "Untitled task", hint: task.state.replaceAll("_", " "), keywords: [task.id], action: { kind: "task", id: task.id } }));
  const missions: PaletteEntry[] = input.missions.map((mission) => ({
    id: `mission:${mission.id}`, group: "Missions", label: mission.title || "Untitled mission", hint: mission.state.replaceAll("_", " "), keywords: [mission.id], action: { kind: "mission", id: mission.id },
  }));
  const projects: PaletteEntry[] = input.projects.map((project) => ({
    id: `project:${project.id}`, group: "Projects", label: project.name, hint: project.path, keywords: [project.path], action: { kind: "project", id: project.id },
  }));
  return [...nav, ...tasks, ...missions, ...projects];
}

/** Ctrl+K on Windows/Linux, Cmd+K on macOS; never while another modifier changes its meaning. */
export const isPaletteShortcut = (event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }) =>
  event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
