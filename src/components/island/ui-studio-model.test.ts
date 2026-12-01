import test from "node:test";
import assert from "node:assert/strict";
import { downloadName, findingRows, selectedVersion, studioStatus, versionLabel } from "./ui-studio-model.ts";
import type { UiStudioView, UiVersionMeta } from "../../lib/bunny-host/ui-studio.ts";
import type { UiFinding } from "../../lib/bunny-host/ui-studio-polish.ts";

const v = (n: number, state: UiVersionMeta["state"], taskId: string | null = null): UiVersionMeta => ({
  id: `v${n}`, designId: "d1", n, instruction: `i${n}`, baseVersionId: null, htmlSha256: null, problems: [], taskId, state, provider: null, model: null, createdAt: n, finishedAt: null,
  kind: "generate", stage: null, critiqueTaskId: null, findings: null, focus: null,
});
const view = (versions: UiVersionMeta[]): UiStudioView => ({ designs: [{ id: "d1", title: "T", projectId: null, localOnly: false, createdAt: 1, updatedAt: 1, versions }] });

test("studioStatus labels each version state", () => {
  assert.deepEqual(studioStatus(v(1, "generating"), []), { label: "Generating…", tone: "busy" });
  assert.deepEqual(studioStatus(v(1, "ready"), []), { label: "Ready", tone: "ok" });
  assert.deepEqual(studioStatus(v(1, "rejected"), []), { label: "Rejected", tone: "warn" });
  assert.deepEqual(studioStatus(v(1, "failed"), []), { label: "Failed", tone: "error" });
});

test("studioStatus says when the generation waits for the owner's approval", () => {
  assert.deepEqual(studioStatus(v(1, "generating", "t1"), [{ id: "t1", state: "waiting_for_approval" }]), { label: "Waiting for your approval", tone: "warn" });
  assert.equal(studioStatus(v(1, "generating", "t1"), [{ id: "t1", state: "running" }]).label, "Generating…");
});

test("downloadName slugs the title and numbers the version", () => {
  assert.equal(downloadName("My Landing Page!", 3), "my-landing-page-v3.html");
  assert.equal(downloadName("   ", 1), "design-v1.html");
});

test("selectedVersion keeps an explicit choice and otherwise picks the newest ready version", () => {
  const s = view([v(1, "ready"), v(2, "ready"), v(3, "rejected")]);
  assert.equal(selectedVersion(s, "d1", null)?.id, "v2");
  assert.equal(selectedVersion(s, "d1", "v3")?.id, "v3");
  assert.equal(selectedVersion(s, "d1", "gone")?.id, "v2");
  assert.equal(selectedVersion(view([v(1, "generating")]), "d1", null)?.id, "v1", "with nothing ready, the newest version");
  assert.equal(selectedVersion(s, "nope", null), null);
});

const polish = (stage: "critique" | "revise", findings: UiFinding[] | null, ids: { critique?: string; task?: string } = {}): UiVersionMeta => ({
  ...v(7, "generating", ids.task ?? null), kind: "polish", stage, critiqueTaskId: ids.critique ?? null, findings, instruction: "Polish: phone",
});
const fnd = (severity: UiFinding["severity"], summary: string): UiFinding => ({ area: "responsive", severity, summary, fix: `fix ${summary}` });

test("studioStatus polish stages", () => {
  assert.deepEqual(studioStatus(polish("critique", null, { critique: "c1" }), [{ id: "c1", state: "running" }]), { label: "Reviewing the page…", tone: "busy" });
  assert.deepEqual(studioStatus(polish("critique", null, { critique: "c1" }), [{ id: "c1", state: "waiting_for_approval" }]), { label: "Waiting for your approval", tone: "warn" });
  assert.deepEqual(studioStatus(polish("revise", [fnd("high", "a")], { critique: "c1", task: "r1" }), []), { label: "Applying 1 fix…", tone: "busy" });
  const six = Array.from({ length: 6 }, (_, i) => fnd("low", `s${i}`));
  assert.deepEqual(studioStatus(polish("revise", six, { critique: "c1", task: "r1" }), [{ id: "c1", state: "waiting_for_approval" }]), { label: "Applying 6 fixes…", tone: "busy" });
  assert.deepEqual(studioStatus(polish("revise", six, { critique: "c1", task: "r1" }), [{ id: "r1", state: "waiting_for_approval" }]), { label: "Waiting for your approval", tone: "warn" });
});

test("studioStatus non-polish unchanged", () => {
  assert.deepEqual(studioStatus(v(1, "generating", "t1"), [{ id: "t1", state: "running" }]), { label: "Generating…", tone: "busy" });
  assert.deepEqual(studioStatus(v(1, "generating", "t1"), [{ id: "t1", state: "waiting_for_approval" }]), { label: "Waiting for your approval", tone: "warn" });
  assert.deepEqual(studioStatus({ ...v(2, "ready"), kind: "polish", findings: [fnd("high", "a")] }, []), { label: "Ready", tone: "ok" });
});

test("findingRows keeps order and formats text", () => {
  const rows = findingRows([fnd("high", "Cards overflow"), fnd("low", "Tight")]);
  assert.deepEqual(rows.map((row) => [row.severity, row.area, row.text]), [
    ["high", "responsive", "Cards overflow → fix Cards overflow"],
    ["low", "responsive", "Tight → fix Tight"],
  ]);
  assert.equal(new Set(rows.map((row) => row.key)).size, 2);
});

test("findingRows null is empty", () => {
  assert.deepEqual(findingRows(null), []);
});

test("versionLabel", () => {
  assert.equal(versionLabel({ ...v(5, "ready"), instruction: "Polish: phone" }), "v5 · Polish: phone");
});

test("versionLabel shortens long instructions to 60 characters", () => {
  const label = versionLabel({ ...v(2, "ready"), instruction: `  ${"word ".repeat(800)}` });
  assert.ok(label.startsWith("v2 · word word"));
  assert.ok(label.endsWith("…"));
  assert.equal(label.length, "v2 · ".length + 60);
  assert.equal(versionLabel({ ...v(3, "ready"), instruction: "x".repeat(60) }), `v3 · ${"x".repeat(60)}`);
});
