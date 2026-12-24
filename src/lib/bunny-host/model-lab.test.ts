import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GoalEngine, sameWork, type GoalDeps } from "./goal-run.server.ts";
import { averageScore, bestModel, BROKEN, BUILD_PROBE, FIX_PROBE, ModelLab, type LabScore } from "./model-lab.server.ts";
import { tryPage } from "./page-check.server.ts";

const live = new AbortController().signal;
const page = (body: string) => new Map([["index.html", body]]);
const browser = await tryPage(page("<p>hi</p>"), live, { play: false });
const skip = browser ? false : "no test browser on this computer";
const score = (model: string, values: Partial<LabScore>): LabScore => ({ model, size: 1, plan: 0, code: 0, review: 0, tokensPerSecond: 1, error: null, testedAt: 1, detail: [], ...values });

const APPLES = `<!DOCTYPE html><html><body><canvas id="c" width="600" height="400"></canvas><button id="s">Start</button><script>
const g = window.game = { basket: { x: 260, y: 370, width: 80, height: 20 }, apples: [], score: 0, lives: 3 }, keys = {}, ctx = document.getElementById("c").getContext("2d");
let on = false, last = 0, next = 0;
addEventListener("keydown", (e) => keys[e.key] = true); addEventListener("keyup", (e) => keys[e.key] = false);
document.getElementById("s").onclick = () => { on = true; g.score = 0; g.lives = 3; g.apples.length = 0; };
function frame(t) { const dt = Math.min(0.05, (t - last) / 1000); last = t;
  if (on) { if (keys.ArrowRight) g.basket.x += 300 * dt; if (keys.ArrowLeft) g.basket.x -= 300 * dt;
    if (t > next) { next = t + 1000; g.apples.push({ x: Math.random() * 580, y: 0, size: 20, pace: 120 }); }
    for (let i = g.apples.length - 1; i >= 0; i--) { const a = g.apples[i], b = g.basket; a.y += a.pace * dt;
      if (a.x < b.x + b.width && a.x + a.size > b.x && a.y < b.y + b.height && a.y + a.size > b.y) { g.apples.splice(i, 1); g.score++; }
      else if (a.y > 400) { g.apples.splice(i, 1); if (--g.lives <= 0) on = false; } } }
  ctx.clearRect(0, 0, 600, 400); ctx.fillRect(g.basket.x, g.basket.y, g.basket.width, g.basket.height); for (const a of g.apples) ctx.fillRect(a.x, a.y, a.size, a.size); if (!on) ctx.fillText(g.lives ? "Press Start" : "Game over", 250, 200);
  requestAnimationFrame(frame); }
requestAnimationFrame(frame);</script></body></html>`;

test("page check: a correct game passes every measurement", { skip }, async () => {
  const result = await tryPage(page(APPLES), live, { probe: BUILD_PROBE });
  assert.deepEqual(result, { problems: [], probe: { state: 1, moves: 1, falls: 1, catches: 1, loses: 1 } });
});
test("page check: the broken game fails, and its right repair passes", { skip }, async () => {
  const [bad, good] = await Promise.all([tryPage(BROKEN, live, { probe: FIX_PROBE }), tryPage(new Map([
    ["index.html", BROKEN.get("index.html")!],
    ["effects.js", `${BROKEN.get("effects.js")}function updateParticles() { for (let i = particles.length - 1; i >= 0; i--) { const p = particles[i]; p.x += p.vx; p.y += p.vy; p.life -= 0.02; if (p.life <= 0) particles.splice(i, 1); } }\n`],
    ["game.js", BROKEN.get("game.js")!.replace("let particles = [];\n", "").replace("window.innerWidth / window.innerHeight", "window.innerWidth - 40").replace(/\b([ab])\.w\b/g, "$1.width").replace(/\b([ab])\.h\b/g, "$1.height").replace('getElementById("score")', 'getElementById("score-display")')],
  ]), live, { probe: FIX_PROBE })]);
  assert.match(bad!.problems[0]!, /'particles' has already been declared \(game\.js line 1/);
  assert.deepEqual(good, { problems: [], probe: { moves: 1, hits: 1, shown: 1, wide: 1, particles: 1, gone: 1 } });
});
test("page check: a page cannot reach this computer or the internet, and an endless loop is ended", { skip, timeout: 60_000 }, async () => {
  const [nosy, stuck, frozen] = await Promise.all([
    tryPage(page(`<script>window.got = []; for (const u of ["http://127.0.0.1:43119/health", "http://localhost:11434/api/tags", "https://example.com/", "file:///etc/hosts"]) fetch(u).then(() => got.push(u), () => 0);
      try { const s = new WebSocket("ws://127.0.0.1:43119"); s.onmessage = () => got.push("socket"); } catch {}</script>`), live, { probe: "window.got" }),
    tryPage(page(`<button onclick="for(;;);">Start</button>`), live),
    tryPage(page(`<canvas width="300" height="200"></canvas><button>Play</button>`), live),
  ]);
  assert.deepEqual(nosy!.probe, []);
  assert.ok(nosy!.problems.some((item) => item.includes("127.0.0.1:43119")));
  assert.ok(stuck!.problems.some((item) => /never ends/.test(item)));
  assert.match(frozen!.problems[0]!, /picture never changes/);
});

test("model lab: the best score wins, a near tie goes to the faster one, and failures are never chosen", () => {
  const scores = [score("slow", { code: 92, tokensPerSecond: 10 }), score("fast", { code: 89, tokensPerSecond: 50 }), score("weak", { code: 40, plan: 90, tokensPerSecond: 99 }), score("dead", { code: 100, error: "x" })];
  assert.equal(bestModel(scores, "code"), "fast");
  assert.equal(bestModel(scores, "code", ["fast"]), "slow");
  assert.equal(bestModel(scores, "plan"), "weak");
  assert.equal(bestModel(scores, "review"), null);
});
test("model lab: a model that sometimes fails loses to one that is steady", () => {
  const wild = averageScore([100, 100, 0].map((code) => score("wild", { code }))), steady = averageScore([88, 88, 88].map((code) => score("steady", { code })));
  assert.deepEqual([wild.code, steady.code, wild.runs], [67, 88, 3]);
  assert.equal(bestModel([wild, steady], "code"), "steady");
});
test("model lab: measures each model, saves, survives one that fails, and stops", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-lab-"));
  let slow = false;
  const deps = {
    stateFile: join(dir, "lab.json"), models: async () => [{ name: "good", size: 1 }, { name: "bad", size: 2 }],
    tryPage: async (_files: ReadonlyMap<string, string>, _signal: AbortSignal, { probe }: { probe: string }) => ({ problems: [], probe: probe === BUILD_PROBE ? { state: 1, moves: 1, falls: 1, catches: 1, loses: 1 } : { moves: 1, hits: 1, shown: 1, wide: 1, particles: 1, gone: 1 } }),
    chat: async ({ model, messages, schema, signal }: Parameters<GoalDeps["chat"]>[0]) => {
      if (slow) await new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true }));
      if (model === "bad") throw new Error("does not load");
      const prompt = messages.at(-1)!.content;
      const text = !schema ? "=== FILE: index.html ===\n<p>x</p>\n=== END FILE ===" : "complete" in (schema as { properties: object }).properties ? JSON.stringify({ reason: "r", complete: !prompt.includes("box.x + 200 * dt);\n  if (keys.left) box.x = Math.max(0, box.x + 200") }) : JSON.stringify({ steps: [1, 2, 3].map(() => ({ title: "t", detail: "levels enemies coins sound high score, all of it here", files: ["index.html"] })) });
      return { text, truncated: false, outputTokens: 10, model: model! };
    },
  };
  try {
    const lab = new ModelLab(deps);
    lab.start(); await lab.wait();
    const [first, second] = lab.snapshot().scores;
    assert.deepEqual([first!.model, first!.plan, first!.code, first!.review], ["good", 100, 100, 100]);
    assert.equal(second!.error, "does not load");
    assert.deepEqual(new ModelLab(deps).snapshot().best, { plan: "good", code: "good", review: "good" });
    slow = true; lab.start("good"); await new Promise((done) => setTimeout(done, 20)); await lab.stop();
    assert.equal(lab.snapshot().running, false);
    assert.equal(lab.snapshot().scores[0]!.code, 100, "a stopped test keeps the old score");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** A goal with one page. `works` says what the browser would find in index.html. */
async function goal(replies: (prompt: string, model: string | null) => string, works: (html: string) => string[], until: string) {
  const dir = mkdtempSync(join(tmpdir(), "bunny-goal-page-")), files = new Map<string, string>(), models: string[] = [];
  const engine = new GoalEngine({
    stateFile: join(dir, "goals.json"), contextTokens: async () => 32_768, retryDelaysMs: [1],
    files: { list: (folder) => [...files].filter(([path]) => path.startsWith(`${folder}/`)).map(([path, text]) => ({ path, size: text.length, updatedAt: 0 })), read: (path) => files.get(path)!, write: (path, content) => void files.set(path, content) },
    tryPage: async (all) => works(all.get("index.html") ?? ""),
    pickModel: (role, avoid) => (role === "code" ? ["coder", "second"].find((name) => !avoid.includes(name)) ?? null : role),
    chat: async ({ model, messages, schema }) => {
      const prompt = messages.map((item) => item.content).join("\n"), kind = !schema ? "code" : "complete" in (schema as { properties: object }).properties ? "review" : "plan";
      models.push(`${kind}:${model}`);
      return { text: /THIS STEP: Check:/.test(prompt) ? "=== NOTES ===\nfine\n=== END NOTES ===" : replies(kind === "code" ? prompt : kind, model), truncated: false, outputTokens: 1, model: model! };
    },
  });
  try {
    const run = engine.start({ goal: "a page" });
    for (let i = 0; i < 500 && engine.get(run.id).status !== until; i++) await new Promise((done) => setTimeout(done, 10));
    assert.equal(run.status, until, run.reason ?? run.activity);
    return { run, models, html: files.get(`${run.folder}/index.html`)! };
  } finally { await engine.close(); rmSync(dir, { recursive: true, force: true }); }
}
const html = (body: string) => `=== FILE: index.html ===\n<html>${body}</html>\n=== END FILE ===`;
const steps = (...titles: string[]) => titles.map((title) => ({ title, detail: title, files: ["index.html"] }));

test("goal: browser errors go back to the model, and another model is tried after two failures", async () => {
  const { run, models, html: result } = await goal((prompt, model) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] }) : (assert.ok(model === "coder" || /boom \(index\.html line 1/.test(prompt)), html(model === "second" ? "good" : `bad${prompt.length}`)), (text) => (text.includes("good") ? [] : ["boom (index.html line 1: x)"]), "completed");
  assert.deepEqual(models.filter((item) => item.startsWith("code")).slice(0, 3), ["code:coder", "code:coder", "code:second"]);
  assert.ok(models.includes("plan:plan") && models.includes("review:review"));
  assert.equal(run.steps[0]!.state, "done");
  assert.match(result, /good/);
});
test("goal: a step that breaks a working page is undone", async () => {
  const { run, html: result } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it", "Improve it") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] }) : html(/THIS STEP: Improve/.test(prompt) ? "bad" : "good"), (text) => (text.includes("good") ? [] : ["boom"]), "completed");
  assert.equal(run.steps[1]!.state, "problem");
  assert.match(run.steps[1]!.note!, /Undone/);
  assert.match(result, /good/);
});
test("goal: a page that never works pauses with the real error instead of using up the time", async () => {
  const { run } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it") }) : prompt === "review" ? assert.fail("no opinion is needed about a broken page") : html("bad"), (text) => (text ? ["boom (index.html line 1: x)"] : []), "paused");
  assert.match(run.reason!, /still does not work.*boom/);
  assert.ok(run.modelCalls < 20);
});
test("goal: the same suggestions again and again end the run", async () => {
  let reviews = 0;
  const { run } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Add smooth animations") }) : prompt === "review" ? (reviews++, JSON.stringify({ complete: false, summary: "s", steps: steps("Add the smooth animations", "Final Verification & Cleanup") })) : html("good"), () => [], "completed");
  assert.ok(reviews <= 3);
  assert.ok(!run.steps.some((step) => /Verification/.test(step.title)));
  assert.ok(sameWork("Fix Game Loop & State Synchronization", "Fix game loop and state synchronization"));
  assert.ok(!sameWork("Add enemies", "Add sound"));
});
