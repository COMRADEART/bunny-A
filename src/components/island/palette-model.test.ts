import test from "node:test";
import assert from "node:assert/strict";
import { isPaletteShortcut, paletteEntries, PALETTE_TASK_LIMIT } from "./palette-model.ts";
import { NAV_ADVANCED, NAV_PRIMARY } from "./nav-model.ts";

const empty = { tasks: [], missions: [], projects: [] };

test("UIX-07 palette: every navigation destination is offered, nothing else without Host data", () => {
  const entries = paletteEntries(empty);
  assert.equal(entries.length, NAV_PRIMARY.length + NAV_ADVANCED.length);
  assert.ok(entries.every((e) => e.group === "Go to" && e.action.kind === "sheet"));
  assert.deepEqual(entries.find((e) => e.label === "Home")?.action, { kind: "sheet", sheet: "chat" });
});

test("UIX-07 palette: tasks, missions and projects come only from the snapshot, newest tasks first and capped", () => {
  const tasks = Array.from({ length: PALETTE_TASK_LIMIT + 5 }, (_, i) => ({ id: `t${i}`, title: `Task ${i}`, state: "waiting_for_approval", updatedAt: i }));
  const entries = paletteEntries({ tasks, missions: [{ id: "m1", title: "", state: "running" }], projects: [{ id: "p1", name: "Bunny", path: "C:/work/bunny" }] });
  const taskEntries = entries.filter((e) => e.group === "Tasks");
  assert.equal(taskEntries.length, PALETTE_TASK_LIMIT);
  assert.equal(taskEntries[0].label, `Task ${PALETTE_TASK_LIMIT + 4}`);
  assert.equal(taskEntries[0].hint, "waiting for approval");
  assert.deepEqual(entries.find((e) => e.group === "Missions"), { id: "mission:m1", group: "Missions", label: "Untitled mission", hint: "running", keywords: ["m1"], action: { kind: "mission", id: "m1" } });
  assert.deepEqual(entries.find((e) => e.group === "Projects")?.action, { kind: "project", id: "p1" });
  assert.equal(new Set(entries.map((e) => e.id)).size, entries.length, "entry ids are unique (cmdk values)");
});

test("UIX-07 palette: Ctrl/Cmd+K opens; other chords do not", () => {
  const k = (over = {}) => ({ key: "k", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...over });
  assert.ok(isPaletteShortcut(k({ ctrlKey: true })));
  assert.ok(isPaletteShortcut(k({ metaKey: true, key: "K" })));
  assert.ok(!isPaletteShortcut(k()));
  assert.ok(!isPaletteShortcut(k({ ctrlKey: true, shiftKey: true })));
  assert.ok(!isPaletteShortcut(k({ ctrlKey: true, altKey: true })));
});
