// The production scheduler, task runtime, file adapter and SQLite store in a disposable test rig.
// An isolated loopback process serves deterministic model replies. No owner tasks or models.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  prig,
  schedule,
  T0,
  DAY,
  HOUR,
  MIN,
  WS,
} from "../../src/lib/bunny-host/ma4-s2t3-fixtures.ts";
import { fakeModel } from "../../src/lib/bunny-host/ma4-s2t2-fixtures.ts";

if (process.argv[2] === "--provider" && process.send) {
  const engine = fakeModel();
  const server = createServer(async (req, res) => {
    if (req.url === "/Worker" || req.url === "/Reviewer") {
      const role = req.url.slice(1);
      res.end(JSON.stringify(await engine.call({ role, model: "test", prompt: "Fixture" })));
      return;
    }
    if (req.url === "/drop") return req.socket.destroy();
    res.end(JSON.stringify({ ready: true }));
  });
  server.listen(0, "127.0.0.1", () => process.send(server.address().port));
  process.on("disconnect", () => process.exit(0));
} else {
  const overnight = process.argv.includes("--overnight");
  const cycles = 24;
  const start = performance.now();
  const wall = Date.now();
  async function pace(index) {
    if (!overnight) return;
    await wait(Math.max(0, wall + index * interval - Date.now()));
    assert.ok(
      Math.abs(Date.now() - wall - index * interval) < 5 * MIN,
      "missed wall-clock slot, possibly asleep",
    );
  }
  const interval = overnight ? 20 * MIN : 0;
  const record = (data) =>
    console.log(
      JSON.stringify({
        at: new Date().toISOString(),
        elapsedMs: Math.round(performance.now() - start),
        ...data,
      }),
    );
  let provider, url;
  async function stop() {
    if (!provider || provider.exitCode !== null || provider.signalCode !== null) return;
    const ended = once(provider, "exit");
    provider.kill("SIGTERM");
    await ended;
  }
  async function restart() {
    await stop();
    provider = fork(fileURLToPath(import.meta.url), ["--provider"], { execArgv: [] });
    const [port] = await once(provider, "message", { signal: AbortSignal.timeout(20000) });
    url = "http://127.0.0.1:" + port;
  }
  async function reachable(path) {
    try {
      const response = await fetch(url + path, { signal: AbortSignal.timeout(3000) });
      return (await response.json()).ready === true;
    } catch {
      return false;
    }
  }
  const model = {
    prompts: [],
    call: async ({ role, model: requested }) => {
      assert.ok(["Worker", "Reviewer"].includes(role));
      model.prompts.push({ role });
      const result = await fetch(url + "/" + role, { signal: AbortSignal.timeout(5000) });
      return { ...(await result.json()), servedModel: requested };
    },
  };
  const p = await prig({ model });
  const sample = (phase, cycle) => {
    global.gc?.();
    const tasks = p.tasks();
    const memory = process.memoryUsage();
    const snapshot = {
      phase,
      cycle,
      tasks: tasks.length,
      unfinished: tasks.filter((t) => t.state !== "COMPLETED").length,
      prompts: model.prompts.length,
      heap: memory.heapUsed,
      rss: memory.rss,
    };
    record(snapshot);
    return snapshot;
  };
  try {
    p.root("atlas", { "STATUS.md": "Cedar pilot ready. Offline mode available." });
    const created = p.engine.scheduleCreate({ spec: schedule() }, WS);
    p.engine.scheduleApprove(created.id, WS);
    await p.tick();
    sample("start", 0);
    const steady = [];
    for (let i = 0; i < cycles; i++) {
      await pace(i);
      const slot = T0 + 6 * HOUR + i * DAY;
      await restart();
      assert.ok(await reachable("/ready"));
      assert.equal(await reachable("/drop"), false);
      await stop();
      p.models.up = await reachable("/ready");
      assert.equal(p.models.up, false);
      await p.at(slot + 1000);
      assert.equal(p.tasks().length, i, "offline slot must wait");
      await restart();
      p.models.up = await reachable("/ready");
      assert.ok(p.models.up);
      await p.at(slot + 2 * MIN);
      await p.restart();
      await p.at(slot + 3 * MIN);
      const tasks = p.tasks();
      assert.equal(tasks.length, i + 1, "one task per slot even after restart");
      assert.ok(
        tasks.every((t) => t.state === "COMPLETED" && t.evidence.length === 3),
        "every task has three receipts",
      );
      const occurrences = p.engine.store.occurrences(created.id, 500);
      assert.equal(occurrences.length, i + 1);
      assert.equal(new Set(occurrences.map((o) => o.slot)).size, i + 1);
      assert.deepEqual(
        model.prompts.slice(i * 2).map((x) => x.role),
        ["Worker", "Reviewer"],
      );
      await stop();
      steady.push(sample("cycle", i + 1));
    }
    await pace(cycles);
    await p.tick();
    const end = sample("end", cycles);
    assert.equal(end.tasks, cycles);
    assert.equal(end.unfinished, 0);
    assert.equal(end.prompts, cycles * 2);
    const growth = end.heap - steady[3].heap;
    record({
      phase: "summary",
      mode: overnight ? "overnight" : "accelerated",
      cycles,
      heapGrowthAfterWarmup: growth,
      rssGrowthAfterWarmup: end.rss - steady[3].rss,
    });
    assert.ok(
      growth < 32 * 1024 * 1024,
      "investigate more than 32 MiB of retained heap after warmup",
    );
  } finally {
    await stop();
    await p.close();
  }
}
