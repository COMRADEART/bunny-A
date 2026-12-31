// A replacement for the historical grades task. No installed Host, project files or cloud access.
import { RunStore } from "../../src/lib/bunny-host/runs.server.ts";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, platform, release, tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { GoalEngine } from "../../src/lib/bunny-host/goal-run.server.ts";
import {
  openTestBrowser,
  ORIGIN,
  ownFile,
  tryPage,
} from "../../src/lib/bunny-host/page-check.server.ts";
import {
  runsOnThisMachine,
  streamLocalChat,
} from "../../src/lib/bunny-host/ollama-local.server.ts";

const model = process.argv[2],
  base = "http://127.0.0.1:11434";
const scenario = process.argv[3];
assert.ok(["grades", "update"].includes(scenario), "Choose grades or update");
const seed =
  scenario === "update"
    ? `Project Cedar. Decisions made: Use SQLite. Use navy for the header. Support PDF export. Pilot with 12 teachers. Keep the app offline.
Still open: Who owns onboarding? When will the pilot start? No dates have been agreed.`
    : undefined;
const goal = seed
  ? "Use the supplied meeting notes from from-chat.md to save a one-page project update in update.md. Keep all five decisions and list both open questions under Open questions. Do not invent dates or owners."
  : "Build an offline page starting at index.html with a grades table, two rows Ada and Ben. Each score is an editable number input, id ada and ben respectively, initially 8 and 6 out of 10. Show the mean of these two scores as percentage text inside #average, initially 70%, and 80% if Ada becomes 10. Recalculate on input and persist edits across reloads with localStorage. No other features.";
function inspectUpdate(files) {
  const text = files.get("update.md");
  assert.ok(text, "Missing update.md");
  console.log("Inspect the saved update for accuracy", JSON.stringify(text));
  assert.doesNotMatch(text, /^\s*(?:<!doctype\s+html\b|<html\b)/i, "Expected Markdown, found a web page");
  assert.ok(text.length < 3000);
  for (const fact of [/SQLite/i, /navy/i, /PDF/i, /12|twelve/i, /offline/i])
    assert.match(text, fact);
  const questions = text.split(/open questions/i)[1] ?? "";
  assert.match(questions, /onboard/i);
  assert.match(questions, /pilot/i);
  assert.doesNotMatch(text, /\b20\d\d\b/);
}
async function verify(files) {
  const browser = await openTestBrowser([]);
  assert.ok(browser, "Playwright Chromium required");
  try {
    const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
    await context.routeWebSocket(/.*/, (socket) => void socket.close());
    await context.route(/.*/, (route) => {
      const url = new URL(route.request().url());
      return url.origin === ORIGIN ? route.fulfill(ownFile(files, url).reply) : route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(ORIGIN + "/index.html");
    for (const [score, percent, action] of [
      ["8", 70, "edit"],
      ["10", 80, "reload"],
      ["10", 80, "done"],
    ]) {
      for (const [name, value] of [
        ["ada", score],
        ["ben", "6"],
      ]) {
        const row = page.locator("tr").filter({ hasText: new RegExp(name, "i") });
        const field = row.locator("#" + name);
        await field.waitFor({ state: "visible" });
        assert.equal(await field.inputValue(), value);
      }
      const average = page.locator("#average");
      await average.waitFor({ state: "visible" });
      assert.equal(Number((await average.innerText()).match(/([\d.]+)\s*%/)?.[1]), percent);
      if (action === "edit") await page.locator("#ada").fill("10");
      else if (action === "reload") await page.reload();
      assert.deepEqual(errors, [], "JavaScript errors during grades check");
    }
  } finally {
    await browser.close();
  }
}
async function trial(n) {
  const ps = await fetch(base + "/api/ps", { signal: AbortSignal.timeout(5000) });
  const warm = (await ps.json()).models.some((entry) => entry.name === model);
  console.log(
    JSON.stringify({
      scenario,
      trial: n,
      model,
      warm,
      context: 8192,
      hardware: cpus()[0]?.model,
      platform: platform(),
      release: release(),
      revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      modified: Boolean(execFileSync("git", ["status", "--porcelain"]).length),
      expected: seed
        ? "Five decisions, two questions remain open"
        : "70%, edit to 80%, still 80% after reload",
      intervention: false,
    }),
  );
  const dir = mkdtempSync(join(tmpdir(), "bunny-quality-"));
  const files = new Map(),
    started = Date.now();
  const log = (...args) => console.log(n, Date.now() - started, ...args);
  const engine = new GoalEngine({
    runs: new RunStore(new DatabaseSync(":memory:")),
    stateFile: join(dir, "goals.json"),
    contextTokens: async () => 8192,
    files: {
      write: (path, content) => files.set(path, content),
      read: (path) => files.get(path),
      list: (folder) =>
        [...files]
          .filter(([p]) => p.startsWith(folder + "/"))
          .map(([path, s]) => ({ path, size: s.length, updatedAt: 0 })),
    },
    tryPage: (pages, signal, options) => tryPage(pages, signal, { ...options, offline: true }),
    onUpdate: (type) => log(type),
    chat: async ({ messages, schema, maxTokens, signal, temperature = 0.4 }) => {
      assert.ok(await runsOnThisMachine(base, model, signal), "Specify an installed local model");
      const t = Date.now();
      const reply = await streamLocalChat({
        base,
        model,
        messages,
        format: schema,
        signal,
        options: { num_ctx: 8192, num_predict: maxTokens, temperature, presence_penalty: 0 },
      });
      log("model ms", Date.now() - t, "tokens", reply.outputTokens);
      return reply;
    },
  });
  try {
    const { id, folder } = engine.start({ goal, model, seed });
    while (["running", "queued"].includes(engine.get(id).status)) {
      if (Date.now() - started > 300000)
        throw Error("5 minute limit during " + engine.get(id).activity);
      await delay(200);
    }
    assert.equal(engine.get(id).status, "completed", engine.get(id).reason ?? "Incomplete");
    const site = new Map([...files].map(([path, text]) => [path.slice(folder.length + 1), text]));
    if (seed) inspectUpdate(site);
    else await verify(site);
    log(seed ? "File checks passed, review content manually" : "PASS");
  } catch (error) {
    log("FAIL", error.message);
    throw error;
  } finally {
    await engine.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
assert.ok(model && (await runsOnThisMachine(base, model, AbortSignal.timeout(5000))));
for (let i = 1; i <= (seed ? 1 : 3); i++) await trial(i);
