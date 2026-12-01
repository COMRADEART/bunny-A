import test from "node:test";
import assert from "node:assert/strict";
import { downloadName, selectedVersion, studioStatus } from "./ui-studio-model.ts";
import type { UiStudioView, UiVersionMeta } from "../../lib/bunny-host/ui-studio.ts";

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
