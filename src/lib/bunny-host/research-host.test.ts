import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { hostWithModels, type Body } from "./host-with-models.fixture.ts";

const PAGE = "https://sqlite.org/fast.html";
const FINDINGS = JSON.stringify({ findings: [{ statement: "SQLite is fast.", url: PAGE, quote: "writes small blobs 35% faster", title: "Fast" }] });
const parts = { parts: ["Which database is fast on one device?", "Which database syncs later?"] };
const reader = { read: async (url: string) => { if (url !== PAGE) throw new Error("The page answered 404."); return { title: "Faster than files", text: "SQLite reads and writes small blobs 35% faster than files." }; }, close: async () => undefined };
const boot = (more: object = {}) => hostWithModels((asked) => (/<question>/.test(asked) ? parts : {}), { pages: () => reader, ...more });

test("the owner sees the parts first; one tap starts all searches as limited runs of Claude, and the answer has checked links", async () => {
  const h = await boot();
  try {
    await h.ok("lotus.remember", { scope: "shared", key: "Database", value: "The database is called Moonbase" });
    const { data: { research: plan } } = await h.ok("research.plan", { question: "Which database works offline and syncs later?" });
    assert.deepEqual(plan.parts.map((part: Body) => part.question), parts.parts);
    assert.equal(h.launched.length, 0);
    assert.equal(((await h.state()).tasks as Body[]).length, 0, "no task waits for an approval of its own");
    await h.ok("research.start", { id: plan.id });
    await h.until("both searches run", () => h.launched.length === 2);
    for (const { task } of h.launched) {
      assert.equal(task.provider, "claude");
      assert.equal(task.tools, "web");
      assert.doesNotMatch(task.prompt, /Moonbase/, "the memory stays here");
      assert.ok(task.maxRuntimeMs! <= 6 * 60_000);
    }
    for (const run of h.launched) run.finish({ ok: true, output: FINDINGS });
    await h.until("the writer runs", () => h.launched.length === 3);
    assert.equal(h.launched[2]!.task.tools, "none");
    h.launched[2]!.finish({ ok: true, output: JSON.stringify({ answer: [{ text: "SQLite.", sources: [1] }] }) });
    await h.until("it is done", async () => ((await h.state()).research as Body[])[0]!.status === "completed");
    const { data } = await h.ok("research.get", { id: plan.id });
    assert.deepEqual(data.research.answer, [{ text: "SQLite.", sources: [1] }]);
    assert.match(data.text, /SQLite\. \[\\\[1\\\]\]\(https:\/\/sqlite\.org\/fast\.html\)/);
    assert.equal(((await h.state()).sharedMemory as Body).total, 1, "nothing enters the memory by itself");
    // One notice for the whole research, none for the runs behind it.
    await h.ok("notification.prefs", { prefs: { enabled: true } });
    const events = (await h.state()).events as Body[], news: string[][] = [];
    for (const event of events.filter((row) => /^(?:approval|task|research)\./.test(row.type))) {
      const { decision } = (await h.ok("notification.decide", { sequence: event.sequence })).data;
      if (decision?.deliver) news.push([event.type, decision.bannerTitle, decision.bannerBody]);
    }
    assert.deepEqual(news, [["research.completed", "Research finished", "Which database works offline and syncs later?"]]);
    const phone = await h.pair();
    assert.doesNotMatch(JSON.stringify(await h.state(phone)) + (await h.stream("after=0", phone)), /works offline/);
    assert.notEqual((await h.command("notification.decide", { sequence: events.find((row) => row.type === "research.completed")!.sequence }, phone)).status, 200);
  } finally { await h.close(); }
});

test("Stop ends the runs of Claude", async () => {
  const h = await boot();
  try {
    const { data: { research } } = await h.ok("research.plan", { question: "Compare databases" });
    await h.ok("research.start", { id: research.id });
    await h.until("both searches run", () => h.launched.length === 2);
    assert.equal((await h.ok("research.stop", { id: research.id })).data.research.status, "stopped");
    await h.until("no task runs", async () => ((await h.state()).tasks as Body[]).every((task) => task.state === "stopped"));
    assert.equal(h.launched.length, 2);
    assert.deepEqual([...new Set(((await h.state()).events as Body[]).map((event) => event.type).filter((type) => type.startsWith("research.")))], ["research.changed"], "the owner knows");
  } finally { await h.close(); }
});

test("when Bunny itself ends a run, the research says why", async () => {
  const h = await boot();
  try {
    const { data: { research } } = await h.ok("research.plan", { question: "Compare databases" });
    await h.ok("research.start", { id: research.id, leaveOut: [1] });
    const [run] = await h.until("the search runs", () => h.launched.length === 1 && h.launched);
    await h.manager.stop(run!.task.id, "billing_mode_mismatch: unexpected API billing source. Nothing else ran.");
    const ended = await h.until("it ended", async () => { const now = (await h.ok("research.get", { id: research.id })).data.research; return now.finishedAt && now; });
    assert.equal(ended.status, "failed");
    assert.match(ended.error, /unexpected API billing source/);
    assert.deepEqual(((await h.state()).events as Body[]).filter((event) => event.type === "research.failed").map((event) => event.detail), ["Compare databases"]);
  } finally { await h.close(); }
});

test("without Claude, or when everything has to stay here, there is no web research, and it says why", async () => {
  const h = await boot({ claude: "authentication_required" });
  try {
    const { data } = await h.ok("research.plan", { question: "Compare databases" });
    assert.equal(data.research, null);
    assert.match(data.unavailable, /Claude/);
  } finally { await h.close(); }
  const here = await boot();
  try {
    assert.match((await here.ok("research.plan", { question: "Compare databases", localOnly: true })).data.unavailable, /on this Mac/);
    assert.equal((await here.command("research.plan", { question: "" })).status, 400);
    assert.equal((await here.command("research.start", { id: "nobody" })).status, 404);
    const { data: { research } } = await here.ok("research.plan", { question: "Compare databases" });
    const kept = await here.command("research.start", { id: research.id, localOnly: true });
    assert.equal(kept.status, 409, "Local only was switched on after the question was split");
    assert.match(kept.body.error, /on this Mac/);
    await here.ok("scheduler.priority", { priority: "local_only" });
    assert.match((await here.ok("research.plan", { question: "Compare databases" })).data.unavailable, /on this Mac/);
    assert.equal((await here.command("research.start", { id: research.id })).status, 409, "the setting changed after the question was split");
    assert.equal(here.launched.length, 0);
    await here.ok("scheduler.priority", { priority: "balanced" });
    await here.ok("research.start", { id: research.id });
    assert.equal((await here.command("research.start", { id: research.id })).status, 409);
  } finally { await here.close(); }
});

test("a phone cannot plan, start, stop or read a research", async () => {
  const h = await boot();
  try {
    const phone = await h.pair();
    const { data: { research } } = await h.ok("research.plan", { question: "Compare databases" });
    for (const [action, data] of [["research.plan", { question: "x" }], ["research.start", { id: research.id }], ["research.stop", { id: research.id }], ["research.get", { id: research.id }]] as const) {
      const refused = await h.command(action, data, phone);
      assert.equal(refused.status, 400, action);
      assert.match(refused.body.code, /WORKSTATION_REQUIRED|DEVICE_ACTION_DENIED/, JSON.stringify(refused.body));
    }
    assert.equal((await h.state(phone)).research, undefined);
    assert.equal(h.launched.length, 0);
    // Nor does it see the runs behind it, whose prompts and results say what the owner looks up.
    await h.ok("research.start", { id: research.id });
    const run = await h.until("a search runs", () => h.launched[0]);
    assert.doesNotMatch(JSON.stringify(await h.state(phone)), /Which database|WebSearch/);
    assert.match(JSON.stringify((await h.state()).tasks), /Which database/);
    // It cannot learn their ids, neither from the state nor from the activity stream, and knowing one does not help either.
    assert.ok(!JSON.stringify(await h.state(phone)).includes(run.task.id));
    assert.ok(JSON.stringify((await h.state()).events).includes(run.task.id));
    assert.ok(!(await h.stream("after=0", phone)).includes(run.task.id));
    assert.equal(await h.stream(`after=0&task=${run.task.id}`, phone), "");
    assert.ok((await h.stream("after=0")).includes(run.task.id));
    for (const [action, data] of [["session.get", {}], ["task.feedback", { value: "positive" }], ["stop", {}], ["approve", {}], ["input", { input: "x" }]] as const) {
      const refused = await h.command(action, { id: run.task.id, ...data }, phone);
      assert.equal(refused.status, 400, `${action} ${JSON.stringify(refused.body).slice(0, 200)}`);
      assert.match(refused.body.code, /WORKSTATION_REQUIRED/, action);
      assert.doesNotMatch(JSON.stringify(refused.body), /Which database/, action);
    }
    assert.equal(h.manager.db.get(run.task.id).state, "running", "it goes on");
    assert.equal((await h.command("session.get", { id: run.task.id })).status, 200, "the owner still can");
  } finally { await h.close(); }
});

test("closing Bunny during a research leaves no browser and no folder behind", async () => {
  let reading = false, closed = false;
  const h = await boot({ pages: () => ({
    read: (_url: string, signal: AbortSignal) => new Promise((_, fail) => { reading = true; signal.addEventListener("abort", () => fail(new Error("stopped"))); }),
    close: async () => { await new Promise((next) => setTimeout(next, 50)); closed = true; },
  }) });
  let folder = "";
  try {
    const { data: { research } } = await h.ok("research.plan", { question: "Compare databases" });
    await h.ok("research.start", { id: research.id });
    await h.until("both searches run", () => h.launched.length === 2);
    folder = h.launched[0]!.task.cwd!;
    assert.ok(existsSync(folder));
    for (const run of h.launched) run.finish({ ok: true, output: FINDINGS });
    await h.until("a page is read", () => reading);
  } finally { await h.close(); }
  assert.equal(closed, true);
  assert.equal(existsSync(folder), false);
});

test("an earlier answer written with a private entry is not used to split a question", async () => {
  const seen: string[] = [];
  const h = await hostWithModels((asked) => { seen.push(asked); return parts; }, { pages: () => reader });
  try {
    await h.ok("research.plan", { question: "compare those with sources", before: { owner: "gift ideas", bunny: "A telescope for Mira", private: true } });
    await h.ok("research.plan", { question: "compare those with sources", before: { owner: "gift ideas", bunny: "A telescope or a globe" } });
    const asked = seen.filter((text) => /<question>/.test(text));
    assert.doesNotMatch(asked[0]!, /telescope/);
    assert.match(asked[1]!, /telescope or a globe/);
    const saved = await h.ok("lotus.remember", { scope: "shared", key: "Gift", value: "A radio" });
    const { id, revision } = saved.data.memory;
    const before = { owner: "gift ideas", bunny: "A secret radio", notes: [{ id, revision }] };
    await h.ok("lotus.private", { id, localOnly: true });
    await h.ok("research.plan", { question: "compare those with sources", before });
    await h.ok("lotus.forget", { id });
    await h.ok("research.plan", { question: "compare those with sources", before });
    const later = seen.filter(text => /<question>/.test(text)).slice(2);
    assert.equal(later.length, 2);
    assert.doesNotMatch(later.join(" "), /secret radio/);
  } finally { await h.close(); }
});

test("one part that failed cannot be sent again as an ordinary task, and its tokens count as research", async () => {
  const h = await boot();
  try {
    const { data: { research } } = await h.ok("research.plan", { question: "Compare databases" });
    await h.ok("research.start", { id: research.id });
    const [first] = await h.until("both searches run", () => h.launched.length === 2 && h.launched);
    h.manager.db.write({ ...h.manager.db.get(first!.task.id), state: "failed", reconciliation: { required: true } } as never, "fixture", "An uncertain end.");
    assert.throws(() => h.manager.reconcile(first!.task.id, "retry", "workstation"), /Start the research again/);
    h.manager.onTokens({ inputTokens: 900, outputTokens: 100, cachedInputTokens: 0, source: "fixture" }, h.launched[1]!.task);
    const use = (await h.state()).tokenUse as Body;
    assert.deepEqual(use.today.by, { research: { read: 900, written: 100, answers: 1 } });
  } finally { await h.close(); }
});
