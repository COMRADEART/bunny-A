import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { GOAL_FORMAT, GOAL_SYSTEM, parseOutput, type GoalChat, type GoalRole } from "./goal-run.server.ts";
import type { PageResult } from "./page-check.server.ts";

/**
 * Bunny Model Lab: which installed model is best at which job, measured here rather than read from a leaderboard.
 * Every model gets the same small jobs a Goal is made of, and the results are run in the locked-down browser.
 */
export const LAB_SCHEMA = "bunny.model-lab.v1" as const;
export type LabScore = { model: string; size: number; plan: number; code: number; review: number; tokensPerSecond: number; error: string | null; testedAt: number; detail: string[]; /** How many tries the points are the average of. */ runs?: number };
export type LabDeps = {
  stateFile: string;
  models: (signal: AbortSignal) => Promise<{ name: string; size: number }[]>;
  chat: GoalChat;
  tryPage: (files: ReadonlyMap<string, string>, signal: AbortSignal, options: { probe: string }) => Promise<PageResult | null>;
  /** Frees the memory a model holds, before the next one loads. */
  unload?: (model: string) => Promise<void>;
  onUpdate?: (type: string, detail: string) => void;
};

const BUILD = `Write a complete game in one file, index.html, with plain JavaScript and a canvas of 600 by 400. A basket at the bottom catches falling apples. Page: a button with the text "Start", and the game begins when it is clicked. The left and right arrow keys move the basket while held.
Keep the state in a global object so it can be tested: window.game = { basket: { x, y, width, height }, apples: [ { x, y, size } ], score, lives }. x and y are top left corners. A new apple appears about every second and falls. Touching the basket removes the apple and adds 1 to score. An apple that leaves the bottom is removed and takes 1 life; at 0 lives the game shows "Game over" and Start begins again with score 0 and 3 lives.`;
export const BUILD_PROBE = `(async () => {
  const wait = (ms) => new Promise((done) => setTimeout(done, ms)), g = () => window.game, points = {};
  const press = (type, key) => { for (const target of [document]) target.dispatchEvent(new KeyboardEvent(type, { key, code: key, bubbles: true })); };
  const start = [...document.querySelectorAll('button')].find((item) => /start/i.test(item.textContent)); if (start) start.click(); await wait(100);
  if (!g() || !g().basket || !Array.isArray(g().apples)) return { state: 0 };
  points.state = 1;
  g().basket.x = 200; press('keydown', 'ArrowRight'); await wait(300); press('keyup', 'ArrowRight'); points.moves = g().basket.x > 205 ? 1 : 0;
  // Its own apples are used, because how an apple stores its speed is the model's choice.
  const apple = async (x, y) => { for (let i = 0; i < 40 && !g().apples.length; i++) await wait(100); const one = g().apples[0]; if (!one) return null; g().apples.splice(0, g().apples.length, one); one.x = x; one.y = y; return one; };
  g().basket.x = 400; let one = await apple(5, 10); await wait(300); points.falls = one && one.y > 11 ? 1 : 0;
  const b = g().basket; one = await apple(b.x + b.width / 2 - 5, b.y - 20); let score = g().score; for (let i = 0; i < 25 && g().score === score; i++) await wait(100); points.catches = one && g().score === score + 1 ? 1 : 0;
  g().basket.x = 400; one = await apple(2, 385); const lives = g().lives; for (let i = 0; i < 25 && g().lives === lives; i++) await wait(100); points.loses = one && g().lives === lives - 1 ? 1 : 0;
  return points;
})()`;

/** Faults that really stopped a long run: a name declared in two files, a missing function, a wrong property, a wrong size, a missing element. */
export const BROKEN = new Map([
  ["index.html", `<!DOCTYPE html>\n<html><body>\n<button id="start-btn">PLAY</button>\n<div id="score-display">Score: 0</div>\n<canvas id="view"></canvas>\n<script src="effects.js"></script>\n<script src="game.js"></script>\n</body></html>\n`],
  ["effects.js", `let particles = [];\nfunction burst(x, y) {\n  for (let i = 0; i < 12; i++) particles.push({ x, y, vx: Math.random() * 4 - 2, vy: Math.random() * 4 - 2, life: 1 });\n}\n`],
  ["game.js", `let particles = [];\nconst canvas = document.getElementById("view"), ctx = canvas.getContext("2d");\ncanvas.width = window.innerWidth / window.innerHeight;\ncanvas.height = 400;\nconst keys = {};\naddEventListener("keydown", (e) => { keys[e.key] = true; });\naddEventListener("keyup", (e) => { keys[e.key] = false; });\nlet running = false, score = 0;\nconst hero = { x: 50, y: 300, width: 40, height: 60 };\nconst foes = [{ x: 300, y: 310, width: 30, height: 50 }];\nfunction hit(a, b) { return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y; }\nfunction update() {\n  if (keys.ArrowRight) hero.x += 4;\n  if (keys.ArrowLeft) hero.x -= 4;\n  for (let i = foes.length - 1; i >= 0; i--) if (hit(hero, foes[i])) { burst(foes[i].x, foes[i].y); foes.splice(i, 1); score++; document.getElementById("score").textContent = "Score: " + score; }\n}\nfunction draw() {\n  ctx.clearRect(0, 0, canvas.width, canvas.height);\n  ctx.fillStyle = "green"; ctx.fillRect(hero.x, hero.y, hero.width, hero.height);\n  ctx.fillStyle = "red"; for (const f of foes) ctx.fillRect(f.x, f.y, f.width, f.height);\n  ctx.fillStyle = "orange"; for (const p of particles) ctx.fillRect(p.x, p.y, 4, 4);\n}\nfunction loop() { if (running) { update(); updateParticles(); draw(); } requestAnimationFrame(loop); }\ndocument.getElementById("start-btn").addEventListener("click", () => { running = true; });\nloop();\n`],
]);
export const FIX_PROBE = `(async () => {
  const wait = (ms) => new Promise((done) => setTimeout(done, ms)), points = {};
  const press = (type) => document.dispatchEvent(new KeyboardEvent(type, { key: 'ArrowRight', code: 'ArrowRight', bubbles: true }));
  document.getElementById('start-btn').click();
  try { hero.x = 100; press('keydown'); await wait(250); press('keyup'); points.moves = hero.x > 104 ? 1 : 0; } catch { points.moves = 0; }
  try { score = 0; foes.length = 0; foes.push({ x: hero.x + 5, y: 310, width: 30, height: 50, w: 30, h: 50 }); await wait(200); points.hits = score === 1 ? 1 : 0; points.shown = /1/.test((document.getElementById('score-display') || document.getElementById('score')).textContent) ? 1 : 0; } catch { points.hits = 0; points.shown = 0; }
  try { points.wide = document.getElementById('view').getBoundingClientRect().width > 300 ? 1 : 0; } catch { points.wide = 0; }
  try { particles.length = 0; burst(100, 100); const p = particles[0], x = p.x, y = p.y; await wait(300); points.particles = p.x !== x || p.y !== y ? 1 : 0; await wait(3500); points.gone = particles.length === 0 ? 1 : 0; } catch { points.particles = 0; points.gone = 0; }
  return points;
})()`;
const GOOD = `const box = { x: 0, y: 0, width: 20, height: 20 };\nfunction step(dt, keys) {\n  if (keys.right) box.x = Math.min(380, box.x + 200 * dt);\n  if (keys.left) box.x = Math.max(0, box.x - 200 * dt);\n}\nfunction touches(a, b) { return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y; }`;
const BAD = GOOD.replace("box.x - 200 * dt", "box.x + 200 * dt");
const REVIEW_GOAL = "A box on a 400 wide field: the right key moves it right, the left key moves it left, it stays inside the field, and touches(a, b) tells whether two boxes overlap.";
const STEPS = { type: "array", items: { type: "object", properties: { title: { type: "string" }, detail: { type: "string" }, files: { type: "array", items: { type: "string" } } }, required: ["title", "detail", "files"] } };
const PLAN = { type: "object", properties: { steps: STEPS }, required: ["steps"] };
const REVIEW = { type: "object", properties: { reason: { type: "string" }, complete: { type: "boolean" } }, required: ["reason", "complete"] };

/** Tokens per second. Below this one file takes a quarter of an hour, and a goal gets little done in a night. */
const TOO_SLOW = 10;
const share = (probe: unknown, names: readonly string[]) => names.filter((name) => (probe as Record<string, unknown> | null)?.[name] === 1).length / names.length;
const missed = (probe: unknown, names: readonly string[]) => names.filter((name) => (probe as Record<string, unknown> | null)?.[name] !== 1);

/** The best model for a job. Close scores are a tie, but only a clearly faster model wins one against a better score. */
export function bestModel(scores: readonly LabScore[], role: GoalRole, avoid: readonly string[] = []): string | null {
  const fit = scores.filter((item) => !item.error && item[role] > 0 && !avoid.includes(item.model)).sort((a, b) => b[role] - a[role] || b.tokensPerSecond - a.tokensPerSecond);
  const top = fit[0];
  if (!top) return null;
  const fastest = fit.filter((item) => item[role] >= top[role] - 5).sort((a, b) => b.tokensPerSecond - a.tokensPerSecond)[0]!;
  return (fastest.tokensPerSecond >= top.tokensPerSecond * 1.25 ? fastest : top).model;
}

/** One lucky or unlucky answer must not decide: the same model has scored 100 and 0 on the same job. */
const RUNS = 3;
export function averageScore(tries: readonly LabScore[]): LabScore {
  const mean = (key: "plan" | "code" | "review" | "tokensPerSecond", digits = 1) => Math.round((tries.reduce((sum, item) => sum + item[key], 0) / tries.length) * digits) / digits;
  return { ...tries.at(-1)!, plan: mean("plan"), code: mean("code"), review: mean("review"), tokensPerSecond: mean("tokensPerSecond", 10), error: tries.find((item) => item.error)?.error ?? null, detail: [...new Set(tries.flatMap((item) => item.detail))], runs: tries.length };
}

export class ModelLab {
  private readonly deps: LabDeps;
  private scores: LabScore[] = [];
  private installed: string[] | null = null;
  private running: { controller: AbortController; done: Promise<void>; activity: string } | null = null;
  private problem: string | null = null;

  constructor(deps: LabDeps) {
    this.deps = deps;
    if (!existsSync(deps.stateFile)) return;
    try {
      const saved = JSON.parse(readFileSync(deps.stateFile, "utf8")) as { schema?: string; scores?: LabScore[] };
      if (saved.schema === LAB_SCHEMA && Array.isArray(saved.scores)) this.scores = saved.scores;
    } catch { /* measured again when asked */ }
  }
  /** A removed model is never chosen, even though its score is kept. */
  best(role: GoalRole, avoid: readonly string[] = []): string | null {
    return bestModel(this.installed ? this.scores.filter((item) => this.installed!.includes(item.model)) : this.scores, role, avoid);
  }
  async refresh(signal: AbortSignal) { this.installed = (await this.deps.models(signal)).map((item) => item.name); }
  snapshot() {
    return { schema: LAB_SCHEMA, running: Boolean(this.running), activity: this.running?.activity ?? null, problem: this.problem, best: { plan: this.best("plan"), code: this.best("code"), review: this.best("review") }, scores: [...this.scores].sort((a, b) => b.code - a.code || b.tokensPerSecond - a.tokensPerSecond) };
  }
  start(only?: string | null) {
    if (this.running) return;
    const controller = new AbortController();
    this.problem = null;
    const done = this.run(controller.signal, only ?? null).catch((error: unknown) => {
      if (!controller.signal.aborted) this.problem = error instanceof Error ? error.message.slice(0, 300) : String(error);
    }).finally(() => { this.running = null; this.deps.onUpdate?.("model_lab.finished", this.problem ?? "Model test finished"); });
    this.running = { controller, done, activity: "Looking for models" };
  }
  /** Finished models keep their scores. */
  async stop() { const running = this.running; running?.controller.abort(); await running?.done; }
  async wait() { await this.running?.done; }

  private say(activity: string) { if (this.running) this.running.activity = activity; this.deps.onUpdate?.("model_lab.progress", activity); }
  private async run(signal: AbortSignal, only: string | null) {
    const models = await this.deps.models(signal);
    this.installed = models.map((item) => item.name);
    const chosen = only ? models.filter((item) => item.name === only) : models;
    if (!chosen.length) throw new Error(only ? `${only} is not installed, or is too large for this computer.` : "No local model is installed that fits this computer.");
    for (const [index, model] of chosen.entries()) {
      signal.throwIfAborted();
      const tries: LabScore[] = [];
      while (tries.length < RUNS && !tries.at(-1)?.error) { tries.push(await this.measure(model, signal, `${index + 1} of ${chosen.length}: ${model.name}, try ${tries.length + 1} of ${RUNS}`)); signal.throwIfAborted(); }
      const score = averageScore(tries);
      signal.throwIfAborted();
      this.scores = [...this.scores.filter((item) => item.model !== model.name), score];
      mkdirSync(dirname(this.deps.stateFile), { recursive: true });
      writeFileSync(`${this.deps.stateFile}.tmp`, JSON.stringify({ schema: LAB_SCHEMA, scores: this.scores }), { mode: 0o600 });
      renameSync(`${this.deps.stateFile}.tmp`, this.deps.stateFile);
      await this.deps.unload?.(model.name).catch(() => undefined);
    }
  }
  private async measure({ name, size }: { name: string; size: number }, signal: AbortSignal, label: string): Promise<LabScore> {
    const score: LabScore = { model: name, size, plan: 0, code: 0, review: 0, tokensPerSecond: 0, error: null, testedAt: Date.now(), detail: [] };
    let tokens = 0, elapsed = 0;
    const ask = async (prompt: string, maxTokens: number, schema?: object) => {
      const started = Date.now();
      const reply = await this.deps.chat({ model: name, messages: [{ role: "system", content: GOAL_SYSTEM }, { role: "user", content: prompt }], schema, maxTokens, signal });
      elapsed += Date.now() - started; tokens += reply.outputTokens;
      return reply.text;
    };
    const json = async (prompt: string, schema: object): Promise<Record<string, unknown> | null> => { try { return JSON.parse(await ask(prompt, 2_500, schema)) as Record<string, unknown>; } catch (error) { if (!(error instanceof SyntaxError)) throw error; return null; } };
    try {
      this.say(`${label}, starting it`);
      await ask("Reply with the word ready.", 8);
      tokens = 0; elapsed = 0; // loading time is not writing speed

      this.say(`${label}, planning`);
      const plan = await json(`GOAL:\nA platform game in the browser with three levels, enemies, coins, sound made in code and a saved high score.\n\nTASK:\nPlan the work as 3 to 12 steps that each produce something complete. The first step makes a small version that works. Name the files each step creates or changes.`, PLAN);
      const steps = (Array.isArray(plan?.steps) ? plan.steps : []) as { title?: string; detail?: string; files?: string[] }[];
      const text = JSON.stringify(steps).toLowerCase();
      score.plan = Math.round(100 * ((steps.length >= 3 && steps.length <= 12 ? 0.3 : 0) + (steps.length && steps.every((step) => (step.detail ?? "").length >= 40 && step.files?.length) ? 0.2 : 0) + (steps[0]?.files?.some((file) => /\.html$/i.test(file)) ? 0.2 : 0) + 0.3 * (["level", "enem", "coin", "sound", "high score"].filter((word) => text.includes(word) || (word === "high score" && /high.?score/.test(text))).length / 5)));

      const pace = elapsed ? (tokens / elapsed) * 1000 : 0;
      if (tokens > 100 && pace < TOO_SLOW) throw new Error(`Too slow on this computer: ${pace.toFixed(1)} tokens per second. A goal needs at least ${TOO_SLOW}.`);

      this.say(`${label}, looking for mistakes`);
      let right = 0;
      for (const [code, complete] of [[BAD, false], [GOOD, true]] as const) {
        const answer = await json(`GOAL:\n${REVIEW_GOAL}\n\n--- game.js ---\n${code}\n\nTASK:\nCheck strictly whether the code does what the goal says. In reason, go through each part of the goal in one short sentence. Then set complete to true only if all of it is right.`, REVIEW);
        if (answer?.complete === complete) right++; else score.detail.push(complete ? "Called correct code wrong" : "Missed a mistake");
      }
      score.review = right * 50;

      this.say(`${label}, writing a game`);
      const built = parseOutput(await ask(`${BUILD}\n\n${GOAL_FORMAT}`, 8_000));
      const page = new Map(built.files.map((file) => [file.path, file.content]));
      const buildNames = ["state", "moves", "falls", "catches", "loses"];
      const game = page.size ? await this.deps.tryPage(page, signal, { probe: BUILD_PROBE }) : null;
      const build = game ? (game.problems.length ? 0 : 0.3) + 0.7 * share(game.probe, buildNames) : 0;
      if (game?.problems.length) score.detail.push(`New game: ${game.problems[0]!.slice(0, 160)}`);
      if (build < 1) score.detail.push(`New game, not working: ${missed(game?.probe, buildNames).join(", ") || "errors"}`);

      this.say(`${label}, repairing a game`);
      const files = new Map(BROKEN);
      const repair = parseOutput(await ask(`GOAL:\nA small game: PLAY starts it, the arrow keys move the green hero, touching a red foe removes it, adds 1 to the score shown on the page, and throws orange particles that fly apart, fade and disappear. The canvas fills most of the window.\n\n${[...BROKEN].map(([path, content]) => `--- ${path} ---\n${content}`).join("\n")}\n\nTHIS STEP: The game does not work at all. There are several mistakes. Find and correct every one, in every file.\n\n${GOAL_FORMAT}`, 8_000));
      for (const file of repair.files) files.set(file.path, file.content);
      let lost = 0;
      for (const edit of repair.edits) { const now = files.get(edit.path); if (edit.find && now?.includes(edit.find)) files.set(edit.path, now.replace(edit.find, () => edit.replace)); else lost++; }
      if (lost) score.detail.push(`${lost} change(s) did not fit the file`);
      const fixNames = ["moves", "hits", "shown", "wide", "particles", "gone"];
      const fixed = await this.deps.tryPage(files, signal, { probe: FIX_PROBE });
      const fix = fixed ? (fixed.problems.length ? 0 : 0.3) + 0.7 * share(fixed.probe, fixNames) : 0;
      if (fix < 1) score.detail.push(`Repair, not working: ${missed(fixed?.probe, fixNames).join(", ") || fixed?.problems[0]?.slice(0, 160) || "not tested"}`);
      if (!game && !fixed) throw new Error("No test browser is available, so code could not be measured.");
      score.code = Math.round(50 * (build + fix));
    } catch (error) {
      signal.throwIfAborted();
      score.error = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    }
    score.tokensPerSecond = elapsed ? Math.round((tokens / elapsed) * 10_000) / 10 : 0;
    return score;
  }
}
