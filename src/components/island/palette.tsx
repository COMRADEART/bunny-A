import { useEffect, useMemo } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Command } from "cmdk";
import { useIsland } from "@/store/use-island";
import { ThemedDialogContent } from "./theme";
import { isPaletteShortcut, paletteEntries, type PaletteAction, type PaletteEntry } from "./palette-model";

const GROUPS: PaletteEntry["group"][] = ["Go to", "Tasks", "Missions", "Projects"];

/** APEX UIX-07: universal command palette (Ctrl/Cmd+K) over navigation and the Host's tasks, missions and projects. */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const store = useIsland();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isPaletteShortcut(event)) return;
      event.preventDefault();
      onOpenChange(!open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);
  const entries = useMemo(
    () => (open ? paletteEntries({ tasks: store.tasks, missions: store.missions?.missions ?? [], projects: store.projects }) : []),
    [open, store.tasks, store.missions, store.projects],
  );
  const run = (action: PaletteAction) => {
    onOpenChange(false);
    if (action.kind === "sheet") store.setSheet(action.sheet);
    else if (action.kind === "task") { useIsland.setState({ decisionTaskId: action.id }); store.setSheet("task"); }
    else if (action.kind === "mission") { store.openMission(action.id); store.setSheet("missions"); }
    else { store.setProjectId(action.id); store.setSheet("project"); }
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="t8-overlay" />
        <ThemedDialogContent className="t8-dialog command-palette" aria-describedby={undefined}>
          <Dialog.Title className="sr-only">Search Bunny A</Dialog.Title>
          <Command label="Search Bunny A">
            <Command.Input autoFocus placeholder="Search pages, tasks, missions, projects…" aria-label="Search pages, tasks, missions, projects" />
            <Command.List>
              <Command.Empty>No matches.</Command.Empty>
              {GROUPS.map((group) => {
                const rows = entries.filter((entry) => entry.group === group);
                return rows.length === 0 ? null : (
                  <Command.Group key={group} heading={group}>
                    {rows.map((entry) => (
                      <Command.Item key={entry.id} value={entry.id} keywords={[entry.label, ...entry.keywords]} onSelect={() => run(entry.action)}>
                        <span>{entry.label}</span>
                        <span className="caption">{entry.hint}</span>
                      </Command.Item>
                    ))}
                  </Command.Group>
                );
              })}
            </Command.List>
          </Command>
        </ThemedDialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
