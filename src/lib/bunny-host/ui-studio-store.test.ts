import test from "node:test";
import assert from "node:assert/strict";
import { HostDatabase } from "./persistence.server.ts";
import { UiStudioRefusal, UiStudioStore } from "./ui-studio.server.ts";
import { settleVersion, UI_STUDIO_LIMITS } from "./ui-studio.ts";
import type { UiFinding } from "./ui-studio-polish.ts";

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

const V1_SCHEMA = `CREATE TABLE IF NOT EXISTS ui_designs(id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT, local_only INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ui_versions(id TEXT PRIMARY KEY, design_id TEXT NOT NULL, n INTEGER NOT NULL, instruction TEXT NOT NULL, base_version_id TEXT, html TEXT, html_sha256 TEXT,
        problems TEXT NOT NULL, raw_reply TEXT, task_id TEXT, state TEXT NOT NULL, provider TEXT, model TEXT, created_at INTEGER NOT NULL, finished_at INTEGER);
      CREATE INDEX IF NOT EXISTS ui_versions_design ON ui_versions(design_id, n);`;
const finding: UiFinding = { area: "responsive", severity: "high", summary: "Cards overflow below 400px", fix: "Stack them in one column" };

test("v1 database migrates: old rows read as generate/refine and new columns are null", () => {
  const db = new HostDatabase(":memory:");
  db.db.exec(V1_SCHEMA);
  db.db.prepare("INSERT INTO ui_designs VALUES ('d','t',NULL,0,1,1)").run();
  db.db.prepare("INSERT INTO ui_versions(id,design_id,n,instruction,base_version_id,problems,state,created_at) VALUES ('a','d',1,'make',NULL,'[]','ready',1)").run();
  db.db.prepare("INSERT INTO ui_versions(id,design_id,n,instruction,base_version_id,problems,state,created_at) VALUES ('b','d',2,'darker','a','[]','ready',2)").run();
  const s = new UiStudioStore(db);
  const a = s.version("a")!, b = s.version("b")!;
  assert.equal(a.kind, "generate");
  assert.equal(b.kind, "refine");
  for (const v of [a, b]) {
    assert.equal(v.stage, null);
    assert.equal(v.findings, null);
    assert.equal(v.focus, null);
    assert.equal(v.critiqueTaskId, null);
  }
  assert.ok(db.db.prepare("SELECT 1 FROM migrations WHERE key='bunny-a.ui-studio.v2'").get());
  assert.doesNotThrow(() => new UiStudioStore(db));
});

test("polish versions round-trip stage, critique task, findings and focus", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  const v1 = s.addVersion(d.id, { instruction: "make", baseVersionId: null }, 1);
  assert.equal(v1.kind, "generate");
  const p = s.addVersion(d.id, { instruction: "Polish: phone", baseVersionId: v1.id, kind: "polish", focus: "phone" }, 2);
  assert.equal(p.kind, "polish");
  assert.equal(p.stage, "critique");
  assert.equal(p.focus, "phone");
  s.linkCritiqueTask(p.id, "task-c");
  assert.equal(s.version(p.id)!.critiqueTaskId, "task-c");
  const revising = s.beginRevise(p.id, [finding], 3)!;
  assert.equal(revising.stage, "revise");
  assert.deepEqual(revising.findings, [finding]);
  const done = s.settle(p.id, ready(), 4)!;
  assert.equal(done.state, "ready");
  assert.equal(done.stage, null);
  assert.deepEqual(done.findings, [finding]);
  const meta = s.view().designs[0].versions.find((v) => v.id === p.id)! as Record<string, unknown>;
  assert.deepEqual(meta.findings, [finding]);
  assert.equal(meta.critiqueTaskId, "task-c");
  assert.equal("html" in meta, false);
});

test("settle with findings [] stores an empty list", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  const v1 = s.addVersion(d.id, { instruction: "make", baseVersionId: null }, 1);
  const p = s.addVersion(d.id, { instruction: "Polish", baseVersionId: v1.id, kind: "polish" }, 2);
  const rejected = { state: "rejected" as const, html: null, htmlSha256: null, problems: ["The reviewer found nothing to fix."], rawReply: null, provider: null, model: null };
  assert.deepEqual(s.settle(p.id, rejected, 3, [])!.findings, []);
});

test("polishRunning is true only while a polish version is generating", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  const v1 = s.addVersion(d.id, { instruction: "make", baseVersionId: null }, 1);
  s.addVersion(d.id, { instruction: "darker", baseVersionId: v1.id }, 2);
  assert.equal(s.polishRunning(d.id), false);
  const p = s.addVersion(d.id, { instruction: "Polish", baseVersionId: v1.id, kind: "polish" }, 3);
  assert.equal(s.polishRunning(d.id), true);
  s.settle(p.id, ready(), 4);
  assert.equal(s.polishRunning(d.id), false);
});

test("pruning never removes the new version's base", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  const ids = [];
  for (let i = 1; i <= 50; i++) ids.push(s.addVersion(d.id, { instruction: `v${i}`, baseVersionId: null }, i).id);
  const p = s.addVersion(d.id, { instruction: "Polish", baseVersionId: ids[1], kind: "polish" }, 51);
  assert.ok(s.version(ids[0]), "v1 kept");
  assert.ok(s.version(ids[1]), "the base kept");
  assert.ok(s.version(p.id));
  assert.equal(s.view().designs[0].versions.length, 50);
});

test("beginRevise on a deleted design returns null", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  const v1 = s.addVersion(d.id, { instruction: "make", baseVersionId: null }, 1);
  const p = s.addVersion(d.id, { instruction: "Polish", baseVersionId: v1.id, kind: "polish" }, 2);
  s.deleteDesign(d.id);
  assert.equal(s.beginRevise(p.id, [finding], 3), null);
});

test("pruning keeps the base of a polish that is still running when another version is added", () => {
  const s = store();
  const d = s.createDesign({ title: "x", projectId: null, localOnly: false }, 1);
  const ids: string[] = [];
  for (let i = 1; i <= 50; i++) ids.push(s.addVersion(d.id, { instruction: `v${i}`, baseVersionId: null }, i).id);
  for (const id of ids) s.settle(id, ready(), 60);
  const running = s.addVersion(d.id, { instruction: "Polish", baseVersionId: ids[1], kind: "polish" }, 61);
  s.addVersion(d.id, { instruction: "darker", baseVersionId: ids[49] }, 62);
  assert.ok(s.version(ids[1]), "the running polish's base survives a later version");
  assert.ok(s.version(running.id), "the running polish itself survives");
  assert.equal(s.view().designs[0].versions.length, 50);
});
