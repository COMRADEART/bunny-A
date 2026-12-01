import test from "node:test";
import assert from "node:assert/strict";
import { HostDatabase } from "./persistence.server.ts";
import { UiStudioRefusal, UiStudioStore } from "./ui-studio.server.ts";
import { settleVersion, UI_STUDIO_LIMITS } from "./ui-studio.ts";

const store = () => new UiStudioStore(new HostDatabase(":memory:"));
const html = "<!doctype html><html><head></head><body>ok</body></html>";
const ready = () => settleVersion({ state: "completed", output: html, error: null, provider: "ollama", model: "m" });

test("createDesign shows up in the view with its title and local-only flag", () => {
  const s = store();
  const d = s.createDesign({ title: "Landing", projectId: null, localOnly: true }, 1);
  const view = s.view();
  assert.equal(view.designs[0].id, d.id);
  assert.equal(view.designs[0].title, "Landing");
  assert.equal(view.designs[0].localOnly, true);
});

test("addVersion numbers 1, 2, 3 and starts generating", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  const ns = [1, 2, 3].map((i) => s.addVersion(d.id, { instruction: `i${i}`, baseVersionId: null }, i));
  assert.deepEqual(ns.map((v) => v.n), [1, 2, 3]);
  assert.ok(ns.every((v) => v.state === "generating"));
});

test("the 201st design is refused", () => {
  const s = store();
  for (let i = 0; i < UI_STUDIO_LIMITS.designs; i++) s.createDesign({ title: `d${i}`, projectId: null, localOnly: false }, i);
  assert.throws(() => s.createDesign({ title: "one too many", projectId: null, localOnly: false }, 999), UiStudioRefusal);
});

test("the 51st version prunes the oldest non-first version", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  for (let i = 1; i <= 51; i++) s.addVersion(d.id, { instruction: `v${i}`, baseVersionId: null }, i);
  const ns = s.view().designs[0].versions.map((v) => v.n);
  assert.equal(ns.length, 50);
  assert.deepEqual(ns.slice(0, 2), [1, 3]);
  assert.equal(ns.at(-1), 51);
});

test("settle stores the outcome; the view omits html and raw reply; version() includes them", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  const v = s.addVersion(d.id, { instruction: "build", baseVersionId: null }, 2);
  s.linkTask(v.id, "task-1");
  const settled = s.settle(v.id, ready(), 3)!;
  assert.equal(settled.state, "ready");
  assert.equal(settled.taskId, "task-1");
  assert.equal(settled.finishedAt, 3);
  const meta = s.view().designs[0].versions[0] as Record<string, unknown>;
  assert.equal("html" in meta, false);
  assert.equal("rawReply" in meta, false);
  assert.equal(s.version(v.id)!.html, ready().html);
  const rejected = s.settle(s.addVersion(d.id, { instruction: "again", baseVersionId: v.id }, 4).id, settleVersion({ state: "completed", output: "<html><body>cut", error: null, provider: "p", model: "m" }), 5)!;
  assert.equal(rejected.rawReply, "<html><body>cut");
  assert.equal(rejected.baseVersionId, v.id);
});

test("deleting a design removes its versions and a late settle returns null", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  const v = s.addVersion(d.id, { instruction: "build", baseVersionId: null }, 2);
  assert.equal(s.deleteDesign(d.id), true);
  assert.equal(s.version(v.id), null);
  assert.equal(s.settle(v.id, ready(), 3), null);
  assert.equal(s.view().designs.length, 0);
  assert.equal(s.deleteDesign(d.id), false);
});

test("generating() lists only generating versions", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  const a = s.addVersion(d.id, { instruction: "a", baseVersionId: null }, 2);
  const b = s.addVersion(d.id, { instruction: "b", baseVersionId: null }, 3);
  s.settle(a.id, ready(), 4);
  assert.deepEqual(s.generating().map((v) => v.id), [b.id]);
});

test("rename and setLocalOnly update the design; unknown ids are refused", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: "p1", localOnly: true }, 1);
  assert.equal(s.rename(d.id, "y".repeat(200), 2).title.length, UI_STUDIO_LIMITS.title);
  assert.equal(s.setLocalOnly(d.id, false, 3).localOnly, false);
  assert.equal(s.design(d.id)!.projectId, "p1");
  assert.throws(() => s.rename("nope", "z", 4), UiStudioRefusal);
  assert.throws(() => s.addVersion("nope", { instruction: "z", baseVersionId: null }, 4), UiStudioRefusal);
});

test("designs are listed newest-updated first", () => {
  const s = store();
  const a = s.createDesign({ title: "a", projectId: null, localOnly: false }, 1);
  const b = s.createDesign({ title: "b", projectId: null, localOnly: false }, 2);
  s.addVersion(a.id, { instruction: "touch", baseVersionId: null }, 3);
  assert.deepEqual(s.view().designs.map((d) => d.id), [a.id, b.id]);
});
