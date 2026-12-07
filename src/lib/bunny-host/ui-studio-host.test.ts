import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./http.server.ts";
import { providerBase } from "./adapters.server.ts";
import { FilesystemCapability, GitCapability, TerminalCapability } from "../bunny-missions/capabilities/local.server.ts";
import type { AdapterResult, ProviderAdapter } from "./contracts.ts";

type Body = Record<string, any>;
const PAGE = "<!doctype html><html><head><title>t</title></head><body><h1>Studio</h1></body></html>";

/** A cloud-default adapter whose reply the test controls; "hold" keeps the session open (restart scenarios). */
type Control = { reply: string; hold: boolean; held?: (() => void)[]; replies?: string[] };
function scripted(control: Control): ProviderAdapter {
  return {
    id: "claude",
    detect: async () => ({ ...providerBase("claude"), installed: true, authenticated: true, availability: "ready", capabilities: ["text"], current_model: "fixture" }),
    launch: (_task, hooks) => {
      let finish!: (result: AdapterResult) => void;
      const done = new Promise<AdapterResult>((resolve) => (finish = resolve));
      hooks.session("ui-studio-fixture", null);
      const reply = control.replies?.shift() ?? control.reply;
      const answer = () => { hooks.output(reply); finish({ ok: true, output: reply }); };
      if (!control.hold) setTimeout(answer, 5);
      else (control.held ??= []).push(answer);
      return { done, stop: async () => finish({ ok: false, output: "", stopped: true }) };
    },
  };
}

async function boot(directory: string, port: number, control: Control) {
  const root = join(directory, "project");
  mkdirSync(root, { recursive: true });
  const host = await startHost({ dataDirectory: directory, root, port, adapters: [scripted(control)], missions: { adapters: [new FilesystemCapability(), new TerminalCapability(), new GitCapability(directory)] } });
  const base = `http://127.0.0.1:${port}`;
  const fresh = { connection: "close" };
  const command = async (action: string, data: unknown = {}, token = host.token) => {
    const response = await fetch(`${base}/command`, { method: "POST", headers: { ...fresh, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ action, data }) });
    return { status: response.status, body: (await response.json()) as Body };
  };
  const state = async (token = host.token) => (await (await fetch(`${base}/state`, { headers: { ...fresh, authorization: `Bearer ${token}` } })).json()) as Body;
  const pair = async (name: string) => {
    const code = (await command("pairing.create")).body.pairCode;
    const response = await fetch(`${base}/pair`, { method: "POST", headers: { ...fresh, "content-type": "application/json" }, body: JSON.stringify({ code, name }) });
    return (await response.json()) as { token: string };
  };
  return { host, root, command, state, pair, close: () => host.close() };
}

const until = async <T>(fn: () => Promise<T | null | undefined>, label: string, ms = 8000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const versionOf = (s: Body, id: string) => s.uiStudio?.designs.flatMap((d: Body) => d.versions).find((v: Body) => v.id === id);
async function approveAndSettle(h: Awaited<ReturnType<typeof boot>>, versionId: string) {
  const taskId = (await until(async () => versionOf(await h.state(), versionId)?.taskId, "task link")) as string;
  const task = (await h.state()).tasks.find((t: Body) => t.id === taskId);
  if (task?.state === "waiting_for_approval") assert.equal((await h.command("approve", { id: taskId })).status, 200);
  return until(async () => { const v = versionOf(await h.state(), versionId); return v && v.state !== "generating" ? v : null; }, "settle");
}

test("UI Studio: create → read-scope task without the project → ready; /state never carries HTML; get returns it; save is exact and guarded", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control = { reply: "Here:\n```html\n" + PAGE + "\n```", hold: false };
  const h = await boot(dir, 43941, control);
  try {
    const projectDir = join(dir, "site");
    mkdirSync(projectDir, { recursive: true });
    const project = await h.command("project.add", { name: "Site", path: projectDir });
    assert.equal(project.status, 200, JSON.stringify(project.body));
    const projectId = project.body.data?.id as string;
    assert.ok(projectId);

    const created = await h.command("ui.design.create", { prompt: "a landing page for a bakery", projectId });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const { design, version } = created.body.data;
    assert.equal(design.projectId, projectId);
    const settled = await approveAndSettle(h, version.id);
    assert.equal(settled.state, "ready", JSON.stringify(settled));

    const s = await h.state();
    const task = s.tasks.find((t: Body) => t.id === settled.taskId);
    assert.equal(task.executionScope?.access, "read");
    assert.equal(task.projectId ?? null, null, "the design's project is a save target, never the task's project");
    assert.ok(!JSON.stringify(s.uiStudio).includes("<html"), "the snapshot never carries HTML");

    const got = await h.command("ui.version.get", { versionId: version.id });
    assert.equal(got.status, 200);
    assert.ok(got.body.data.version.html.includes("<h1>Studio</h1>"));

    {
      const saved = await h.command("ui.version.save", { versionId: version.id, projectId, relativePath: "out/index.html", overwrite: false });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      const written = readFileSync(join(projectDir, "out", "index.html"), "utf8");
      assert.equal(written, got.body.data.version.html);
      assert.ok(!written.includes("Content-Security-Policy"), "the preview CSP is never written to disk");
      assert.equal((await h.command("ui.version.save", { versionId: version.id, projectId, relativePath: "out/index.html", overwrite: false })).status, 400, "existing file without overwrite");
      assert.equal((await h.command("ui.version.save", { versionId: version.id, projectId, relativePath: "out/index.html", overwrite: true })).status, 200);
      for (const relativePath of ["../escape.html", "C:\\x.html", "x.txt", "a/../../b.html"])
        assert.equal((await h.command("ui.version.save", { versionId: version.id, projectId, relativePath, overwrite: true })).status, 400, relativePath);
      assert.equal(existsSync(join(dir, "escape.html")), false);
    }
    assert.equal((await h.command("ui.version.save", { versionId: version.id, projectId: "no-such-project", relativePath: "x.html", overwrite: false })).status, 400);
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("UI Studio: truncated reply → rejected with the reason and raw reply; retry makes a new version; refine guards size; local-only needs confirm", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control = { reply: "```html\n<!doctype html><html><head></head><body><div>cut", hold: false };
  const h = await boot(dir, 43942, control);
  try {
    const { design, version } = (await h.command("ui.design.create", { prompt: "a pricing table" })).body.data;
    const rejected = await approveAndSettle(h, version.id);
    assert.equal(rejected.state, "rejected");
    assert.ok(rejected.problems.includes("the reply ended before the page was complete"));
    assert.ok((await h.command("ui.version.get", { versionId: version.id })).body.data.version.rawReply.includes("cut"));

    assert.equal((await h.command("ui.design.refine", { designId: design.id, fromVersion: version.id, instruction: "darker" })).status, 400, "refine needs a ready base");
    control.reply = PAGE;
    const retried = await h.command("ui.version.retry", { versionId: version.id });
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal(retried.body.data.version.n, 2);
    assert.equal((await approveAndSettle(h, retried.body.data.version.id)).state, "ready");

    control.reply = `<!doctype html><html><head></head><body>${"x".repeat(25_000)}</body></html>`;
    const big = (await h.command("ui.design.refine", { designId: design.id, fromVersion: retried.body.data.version.id, instruction: "add a long section" })).body.data.version;
    assert.equal((await approveAndSettle(h, big.id)).state, "ready");
    const tooBig = await h.command("ui.design.refine", { designId: design.id, fromVersion: big.id, instruction: "smaller" });
    assert.equal(tooBig.status, 400);
    assert.match(tooBig.body.error, /This page is too large to refine reliably; start a new design or refine an earlier, smaller version/);

    const local = (await h.command("ui.design.create", { prompt: "private notes page", localOnly: true })).body.data.design;
    assert.equal(local.localOnly, true);
    assert.equal((await h.command("ui.design.set_local_only", { designId: local.id, localOnly: false })).status, 400, "turning local-only off needs confirmed");
    assert.equal((await h.command("ui.design.set_local_only", { designId: local.id, localOnly: false, confirmed: true })).status, 200);
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("UI Studio: local-only with only a cloud provider fails the version instead of leaking", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const h = await boot(dir, 43943, { reply: PAGE, hold: false });
  try {
    const res = await h.command("ui.design.create", { prompt: "my diary page", localOnly: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const v = await until(async () => { const x = versionOf(await h.state(), res.body.data.version.id); return x && x.state !== "generating" ? x : null; }, "fail");
    assert.equal(v.state, "failed");
    assert.ok(v.problems.length > 0);
    assert.equal((await h.state()).tasks.some((t: Body) => t.provider === "claude" && t.state === "running"), false);
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("UI Studio: paired devices get no UI Studio at all", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const h = await boot(dir, 43944, { reply: PAGE, hold: false });
  try {
    const { version } = (await h.command("ui.design.create", { prompt: "a form" })).body.data;
    const phone = await h.pair("UI phone");
    for (const [action, data] of [["ui.design.create", { prompt: "x" }], ["ui.version.get", { versionId: version.id }], ["ui.design.delete", { designId: "x" }]] as const) {
      const res = await h.command(action, data, phone.token);
      assert.equal(res.status, 400, action);
      assert.equal(res.body.code, "WORKSTATION_REQUIRED", `${action}: ${JSON.stringify(res.body)}`);
    }
    assert.equal((await h.state(phone.token)).uiStudio, undefined);
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("UI Studio: restart while generating → failed with the restart reason; deleting while generating does not resurrect", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control = { reply: PAGE, hold: true };
  let h = await boot(dir, 43945, control);
  let versionId = "";
  try {
    const first = (await h.command("ui.design.create", { prompt: "dashboard" })).body.data;
    versionId = first.version.id;
    const taskId = await until(async () => versionOf(await h.state(), versionId)?.taskId, "task link");
    if ((await h.state()).tasks.find((t: Body) => t.id === taskId)?.state === "waiting_for_approval") await h.command("approve", { id: taskId });

    const doomed = (await h.command("ui.design.create", { prompt: "to delete" })).body.data;
    assert.equal((await h.command("ui.design.delete", { designId: doomed.design.id })).status, 200);
    assert.equal((await h.state()).uiStudio.designs.some((d: Body) => d.id === doomed.design.id), false);

    await h.close();
    control.hold = false;
    h = await boot(dir, 43946, control);
    const after = await until(async () => { const v = versionOf(await h.state(), versionId); return v && v.state !== "generating" ? v : null; }, "restart settle");
    assert.equal(after.state, "failed");
    assert.ok(after.problems.some((p: string) => /restarted/.test(p)), JSON.stringify(after.problems));
    assert.equal((await h.state()).uiStudio.designs.some((d: Body) => d.id === doomed.design.id), false, "a deleted design is not resurrected");
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("UI Studio: a design deleted while its generation runs is not resurrected when the reply lands", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: true };
  const h = await boot(dir, 43947, control);
  try {
    const { design, version } = (await h.command("ui.design.create", { prompt: "doomed page" })).body.data;
    const taskId = await until(async () => versionOf(await h.state(), version.id)?.taskId, "task link");
    if ((await h.state()).tasks.find((t: Body) => t.id === taskId)?.state === "waiting_for_approval") await h.command("approve", { id: taskId });
    await until(async () => (control.held?.length ? true : null), "provider launch");
    assert.equal((await h.command("ui.design.delete", { designId: design.id })).status, 200);
    control.held!.forEach((release) => release());
    await until(async () => ((await h.state()).tasks.find((t: Body) => t.id === taskId)?.state === "completed" ? true : null), "task completes");
    await new Promise((r) => setTimeout(r, 200));
    const s = await h.state();
    assert.equal(s.uiStudio.designs.some((d: Body) => d.id === design.id), false, "no resurrected design");
    assert.equal(s.events.some((e: Body) => e.type === "ui_studio.version" && e.taskId === taskId), false, "no version event for a deleted design");
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test("UI Studio: an unreadable finished task does not stop the Host from booting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: true };
  let h = await boot(dir, 43948, control);
  let versionId = "";
  try {
    const { version } = (await h.command("ui.design.create", { prompt: "broken record" })).body.data;
    versionId = version.id;
    const taskId = await until(async () => versionOf(await h.state(), versionId)?.taskId, "task link");
    await h.close();
    const { DatabaseSync } = await import("node:sqlite");
    const sqlite = new DatabaseSync(join(dir, "host.sqlite"));
    const row = sqlite.prepare("SELECT record FROM tasks WHERE id=?").get(taskId) as { record: string };
    sqlite.prepare("UPDATE tasks SET record=? WHERE id=?").run(JSON.stringify({ ...JSON.parse(row.record), state: "completed", output: 5 }), taskId);
    sqlite.close();
    h = await boot(dir, 43949, control);
    const after = await until(async () => { const v = versionOf(await h.state(), versionId); return v && v.state !== "generating" ? v : null; }, "settle after bad record");
    assert.equal(after.state, "failed");
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

// ── Polish (spec 2026-12-01) ──────────────────────────────────────────────
const critique = (...findings: { severity: string; summary: string }[]) =>
  JSON.stringify({ findings: findings.map((f) => ({ area: "layout", severity: f.severity, summary: f.summary, fix: `fix ${f.summary}` })) });
const REVISED = "```html\n<!doctype html><html><head><title>t</title></head><body><h1>Polished</h1></body></html>\n```";
/** Approves whichever step of a polish waits, until the version settles. */
async function settlePolish(h: Awaited<ReturnType<typeof boot>>, versionId: string) {
  return until(async () => {
    const s = await h.state();
    const v = versionOf(s, versionId);
    if (!v) return null;
    for (const id of [v.critiqueTaskId, v.taskId]) {
      if (id && s.tasks.find((t: Body) => t.id === id)?.state === "waiting_for_approval") await h.command("approve", { id });
    }
    return v.state !== "generating" ? v : null;
  }, "polish settle", 15000);
}
async function readyDesign(h: Awaited<ReturnType<typeof boot>>, control: Control, prompt = "a bakery landing page") {
  control.reply = PAGE;
  const { design, version } = (await h.command("ui.design.create", { prompt })).body.data;
  assert.equal((await approveAndSettle(h, version.id)).state, "ready");
  return { design, v1: version };
}
const done = async (h: Awaited<ReturnType<typeof boot>>, dir: string) => { await h.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); };

test("UI Studio polish: critique then revise → new ready version with sorted findings; both tasks read-scope", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: false };
  const h = await boot(dir, 43951, control);
  try {
    const { v1 } = await readyDesign(h, control);
    control.replies = [critique({ severity: "low", summary: "tight spacing" }, { severity: "high", summary: "cards overflow" }), REVISED];
    const res = await h.command("ui.version.polish", { versionId: v1.id, focus: "  phone  " });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const started = res.body.data.version;
    assert.equal(started.kind, "polish");
    assert.equal(started.instruction, "Polish: phone");
    assert.equal(started.stage, "critique");
    assert.equal(started.baseVersionId, v1.id);
    const v = await settlePolish(h, started.id);
    assert.equal(v.state, "ready", JSON.stringify(v));
    assert.equal(v.stage, null);
    assert.deepEqual(v.findings.map((f: Body) => f.severity), ["high", "low"]);
    const s = await h.state();
    for (const id of [v.critiqueTaskId, v.taskId]) {
      const task = s.tasks.find((t: Body) => t.id === id);
      assert.equal(task.executionScope?.access, "read");
      assert.equal(task.projectId ?? null, null);
    }
    assert.notEqual(v.critiqueTaskId, v.taskId);
    assert.match((await h.command("ui.version.get", { versionId: v.id })).body.data.version.html, /Polished/);
  } finally { await done(h, dir); }
});

test("UI Studio polish: zero findings rejected; unreadable critique rejected with raw reply; critique task failure fails the version", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: false };
  const h = await boot(dir, 43952, control);
  try {
    const { v1 } = await readyDesign(h, control);
    const tasksBefore = (await h.state()).tasks.length;
    control.replies = ['{"findings": []}'];
    const none = await settlePolish(h, (await h.command("ui.version.polish", { versionId: v1.id })).body.data.version.id);
    assert.equal(none.state, "rejected");
    assert.equal(none.instruction, "Polish");
    assert.deepEqual(none.problems, ["The reviewer found nothing to fix."]);
    assert.deepEqual(none.findings, []);
    assert.equal(none.taskId, null, "no revise task");

    control.replies = ["Looks lovely to me!"];
    const unread = await settlePolish(h, (await h.command("ui.version.polish", { versionId: v1.id })).body.data.version.id);
    assert.equal(unread.state, "rejected");
    assert.ok(unread.problems[0].startsWith("The review could not be read: "), unread.problems[0]);
    assert.equal((await h.command("ui.version.get", { versionId: unread.id })).body.data.version.rawReply, "Looks lovely to me!");
    assert.equal((await h.state()).tasks.length, tasksBefore + 2, "one critique task each, no revise");

    const design = versionOf(await h.state(), v1.id).designId;
    assert.equal((await h.command("ui.design.set_local_only", { designId: design, localOnly: true })).status, 200);
    const failed = await settlePolish(h, (await h.command("ui.version.polish", { versionId: v1.id })).body.data.version.id);
    assert.equal(failed.state, "failed", "a local-only critique with only a cloud provider fails");
    assert.ok(failed.problems.length > 0);
    assert.equal(failed.findings, null);
  } finally { await done(h, dir); }
});

test("UI Studio polish: a revised page that loads something is rejected with Studio problems and keeps its findings", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: false };
  const h = await boot(dir, 43953, control);
  try {
    const { v1 } = await readyDesign(h, control);
    control.replies = [critique({ severity: "medium", summary: "plain header" }), '<!doctype html><html><head><script src="https://cdn.example/x.js"></script></head><body>x</body></html>'];
    const v = await settlePolish(h, (await h.command("ui.version.polish", { versionId: v1.id })).body.data.version.id);
    assert.equal(v.state, "rejected");
    assert.ok(v.problems.some((p: string) => /inline/.test(p)), JSON.stringify(v.problems));
    assert.equal(v.findings.length, 1);
  } finally { await done(h, dir); }
});

test("UI Studio polish: refusals", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: false };
  const h = await boot(dir, 43954, control);
  try {
    const { design, v1 } = await readyDesign(h, control);
    control.reply = "```html\n<!doctype html><html><body>cut";
    const broken = (await h.command("ui.design.refine", { designId: design.id, fromVersion: v1.id, instruction: "break" })).body.data.version;
    assert.equal((await approveAndSettle(h, broken.id)).state, "rejected");
    const notReady = await h.command("ui.version.polish", { versionId: broken.id });
    assert.equal(notReady.status, 400);
    assert.match(notReady.body.error, /Polish starts from a ready version of this design\./);

    control.reply = `<!doctype html><html><head></head><body>${"x".repeat(25_000)}</body></html>`;
    const big = (await h.command("ui.design.refine", { designId: design.id, fromVersion: v1.id, instruction: "longer" })).body.data.version;
    assert.equal((await approveAndSettle(h, big.id)).state, "ready");
    const tooBig = await h.command("ui.version.polish", { versionId: big.id });
    assert.equal(tooBig.status, 400);
    assert.match(tooBig.body.error, /This page is too large to polish reliably; polish an earlier, smaller version\./);

    const longFocus = await h.command("ui.version.polish", { versionId: v1.id, focus: "x".repeat(301) });
    assert.equal(longFocus.status, 400);
    assert.match(longFocus.body.error, /Keep the focus under 300 characters\./);

    control.hold = true;
    const [first, second] = await Promise.all([h.command("ui.version.polish", { versionId: v1.id }), h.command("ui.version.polish", { versionId: v1.id })]);
    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [200, 400]);
    assert.match([first, second].find((r) => r.status === 400)!.body.error, /A polish is already running for this design\./);

    const phone = await h.pair("Polish phone");
    const device = await h.command("ui.version.polish", { versionId: v1.id }, phone.token);
    assert.equal(device.status, 400);
    assert.equal(device.body.code, "WORKSTATION_REQUIRED");
  } finally {
    control.held?.forEach((release) => release());
    await done(h, dir);
  }
});

test("UI Studio polish: local-only is read at each step", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: false };
  const h = await boot(dir, 43955, control);
  try {
    const { design, v1 } = await readyDesign(h, control);
    control.hold = true;
    control.replies = [critique({ severity: "high", summary: "low contrast" }), REVISED];
    const started = (await h.command("ui.version.polish", { versionId: v1.id })).body.data.version;
    const critiqueId = await until(async () => versionOf(await h.state(), started.id)?.critiqueTaskId, "critique link");
    if ((await h.state()).tasks.find((t: Body) => t.id === critiqueId)?.state === "waiting_for_approval") await h.command("approve", { id: critiqueId });
    await until(async () => (control.held?.length ? true : null), "critique launch");
    assert.equal((await h.command("ui.design.set_local_only", { designId: design.id, localOnly: true })).status, 200);
    control.hold = false;
    control.held!.splice(0).forEach((release) => release());
    const v = await until(async () => { const x = versionOf(await h.state(), started.id); return x && x.state !== "generating" ? x : null; }, "settle", 15000);
    const s = await h.state();
    assert.equal(s.tasks.find((t: Body) => t.id === critiqueId).constraints?.localOnly ?? false, false);
    assert.equal(v.state, "failed", "the only provider is cloud, so a local-only revise cannot run");
    const revise = v.taskId ? s.tasks.find((t: Body) => t.id === v.taskId) : null;
    if (revise) assert.equal(revise.constraints?.localOnly, true);
    assert.equal(s.tasks.filter((t: Body) => t.provider === "claude" && t.state === "completed").length, 2, "v1 and the critique only");
  } finally { await done(h, dir); }
});

test("UI Studio polish: design deleted during the critique → no revise task, no crash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: false };
  const h = await boot(dir, 43956, control);
  try {
    const { design, v1 } = await readyDesign(h, control);
    control.hold = true;
    control.replies = [critique({ severity: "high", summary: "x" }), REVISED];
    const started = (await h.command("ui.version.polish", { versionId: v1.id })).body.data.version;
    const critiqueId = await until(async () => versionOf(await h.state(), started.id)?.critiqueTaskId, "critique link");
    if ((await h.state()).tasks.find((t: Body) => t.id === critiqueId)?.state === "waiting_for_approval") await h.command("approve", { id: critiqueId });
    await until(async () => (control.held?.length ? true : null), "critique launch");
    const before = (await h.state()).tasks.length;
    assert.equal((await h.command("ui.design.delete", { designId: design.id })).status, 200);
    control.held!.splice(0).forEach((release) => release());
    await until(async () => ((await h.state()).tasks.find((t: Body) => t.id === critiqueId)?.state === "completed" ? true : null), "critique completes");
    await new Promise((r) => setTimeout(r, 300));
    const s = await h.state();
    assert.equal(s.tasks.length, before, "no revise task");
    assert.equal(s.uiStudio.designs.some((d: Body) => d.id === design.id), false);
  } finally { await done(h, dir); }
});

test("UI Studio polish: restart recovery in the critique stage", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: false };
  let h = await boot(dir, 43957, control);
  try {
    const { v1 } = await readyDesign(h, control);
    // (a) the Host stops while the critique runs → failed with the restart reason
    control.hold = true;
    const lost = (await h.command("ui.version.polish", { versionId: v1.id })).body.data.version;
    const lostCritique = await until(async () => versionOf(await h.state(), lost.id)?.critiqueTaskId, "critique link");
    if ((await h.state()).tasks.find((t: Body) => t.id === lostCritique)?.state === "waiting_for_approval") await h.command("approve", { id: lostCritique });
    await h.close();
    control.hold = false;
    h = await boot(dir, 43958, control);
    const failed = await until(async () => { const v = versionOf(await h.state(), lost.id); return v && v.state !== "generating" ? v : null; }, "restart settle");
    assert.equal(failed.state, "failed");
    assert.ok(failed.problems.includes("the Host restarted before this finished"), JSON.stringify(failed.problems));

    // (b) the critique finished but the Host stopped before the revise was submitted → the revise runs at boot
    control.hold = true;
    const resumed = (await h.command("ui.version.polish", { versionId: v1.id })).body.data.version;
    const critiqueId = await until(async () => versionOf(await h.state(), resumed.id)?.critiqueTaskId, "critique link");
    await h.close();
    const { DatabaseSync } = await import("node:sqlite");
    const sqlite = new DatabaseSync(join(dir, "host.sqlite"));
    const row = sqlite.prepare("SELECT record FROM tasks WHERE id=?").get(critiqueId) as { record: string };
    sqlite.prepare("UPDATE tasks SET record=? WHERE id=?").run(JSON.stringify({ ...JSON.parse(row.record), state: "completed", output: critique({ severity: "high", summary: "cards overflow" }), error: null }), critiqueId);
    sqlite.close();
    control.hold = false;
    control.replies = [REVISED];
    h = await boot(dir, 43959, control);
    const v = await settlePolish(h, resumed.id);
    assert.equal(v.state, "ready", JSON.stringify(v));
    assert.equal(v.findings.length, 1);
  } finally { await done(h, dir); }
});

test("UI Studio polish: retry of a rejected polish starts a new polish of the same base and focus", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: false };
  const h = await boot(dir, 43950, control);
  try {
    const { v1 } = await readyDesign(h, control);
    control.replies = ['{"findings": []}'];
    const first = await settlePolish(h, (await h.command("ui.version.polish", { versionId: v1.id, focus: "forms" })).body.data.version.id);
    assert.equal(first.state, "rejected");
    control.replies = [critique({ severity: "high", summary: "no labels" }), REVISED];
    const retried = await h.command("ui.version.retry", { versionId: first.id });
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    const again = retried.body.data.version;
    assert.equal(again.kind, "polish");
    assert.equal(again.baseVersionId, v1.id);
    assert.equal(again.focus, "forms");
    assert.equal(again.instruction, "Polish: forms");
    assert.equal((await settlePolish(h, again.id)).state, "ready");
  } finally { await done(h, dir); }
});

test("UI Studio polish: restart recovery in the revise stage", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ui-studio-"));
  const control: Control = { reply: PAGE, hold: false };
  let h = await boot(dir, 43937, control);
  try {
    const { v1 } = await readyDesign(h, control);
    control.replies = [critique({ severity: "high", summary: "cards overflow" })];
    const started = (await h.command("ui.version.polish", { versionId: v1.id })).body.data.version;
    const critiqueId = await until(async () => versionOf(await h.state(), started.id)?.critiqueTaskId, "critique link");
    if ((await h.state()).tasks.find((t: Body) => t.id === critiqueId)?.state === "waiting_for_approval") await h.command("approve", { id: critiqueId });
    await until(async () => ((await h.state()).tasks.find((t: Body) => t.id === critiqueId)?.state === "completed" ? true : null), "critique completes");
    control.hold = true;
    const reviseId = await until(async () => { const v = versionOf(await h.state(), started.id); return v?.stage === "revise" ? v.taskId : null; }, "revise submitted");
    if ((await h.state()).tasks.find((t: Body) => t.id === reviseId)?.state === "waiting_for_approval") await h.command("approve", { id: reviseId });
    await until(async () => (control.held?.length ? true : null), "revise launch");
    await h.close();
    control.hold = false;
    h = await boot(dir, 43938, control);
    const after = await until(async () => { const v = versionOf(await h.state(), started.id); return v && v.state !== "generating" ? v : null; }, "restart settle");
    assert.equal(after.state, "failed");
    assert.ok(after.problems.includes("the Host restarted before this finished"), JSON.stringify(after.problems));
    assert.equal(after.stage, null);
    assert.equal(after.findings.length, 1, "the findings survive the restart");
  } finally { await done(h, dir); }
});
