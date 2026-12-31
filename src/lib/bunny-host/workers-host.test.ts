import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./http.server.ts";
import { providerBase } from "./adapters.server.ts";
import { FilesystemCapability, GitCapability, TerminalCapability } from "../bunny-missions/capabilities/local.server.ts";
import type { ProviderAdapter } from "./contracts.ts";
import type { OrchTask } from "../orch/types.ts";
import { WORKER_LIMITS } from "./workers.ts";

/**
 * M-A-3 T13.3 Gate D at the real Host HTTP surface: worker admission, the full lifecycle through a real child Mission,
 * Host-only verification, refusals, recursion, limits, cancellation propagation, restart and device refusal.
 * Ports 43880-43889.
 */

type Body = Record<string, any>;
type Host = Awaited<ReturnType<typeof boot>>;

function neverLaunches(): ProviderAdapter {
  return {
    id: "claude",
    detect: async () => ({ ...providerBase("claude"), installed: true, authenticated: true, availability: "ready", capabilities: ["text"], current_model: "fixture" }),
    launch: () => {
      throw new Error("The worker fixture must never launch a provider.");
    },
  };
}

/** A ready provider that records each launched task and answers it at once. */
function recording(launched: OrchTask[]): ProviderAdapter {
  const base = neverLaunches();
  return {
    ...base,
    detect: async () => ({ ...(await base.detect()), capabilities: ["text", "filesystem"] }),
    launch: (task) => {
      launched.push(task);
      return { done: Promise.resolve({ ok: true, output: "Notes: the release is on track." }), stop: async () => {} };
    },
  };
}

async function boot(directory: string, port: number, adapter: ProviderAdapter = neverLaunches()) {
  const root = join(directory, "project");
  mkdirSync(root, { recursive: true });
  const host = await startHost({
    dataDirectory: directory,
    root,
    port,
    adapters: [adapter],
    missions: { adapters: [new FilesystemCapability(), new TerminalCapability(), new GitCapability(directory)] },
  });
  const base = `http://127.0.0.1:${port}`;
  // One connection per request: a socket pooled by an earlier Host on this port is reset when that Host's deferred
  // socket close lands (hosted Windows, MA4-S1R3-CI2), so it must never carry the restarted Host's first request.
  const fresh = { connection: "close" };
  const command = async (action: string, data: unknown = {}, token = host.token) => {
    const response = await fetch(`${base}/command`, {
      method: "POST",
      headers: { ...fresh, authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ action, data }),
    });
    return { status: response.status, body: (await response.json()) as Body };
  };
  const state = async (token = host.token) => {
    const response = await fetch(`${base}/state`, { headers: { ...fresh, authorization: `Bearer ${token}` } });
    return { status: response.status, body: (await response.json()) as Body };
  };
  const pair = async (name: string) => {
    const code = (await command("pairing.create")).body.pairCode;
    const response = await fetch(`${base}/pair`, { method: "POST", headers: { ...fresh, "content-type": "application/json" }, body: JSON.stringify({ code, name }) });
    assert.equal(response.status, 200);
    return (await response.json()) as { token: string; deviceId: string };
  };
  try {
    const enabled = await command("mission.configure", { enabled: true });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
  } catch (error) {
    // The caller never receives this Host, so close it here: a leaked Host keeps its port, state files and the test
    // process alive (the MA4-S1R3 stage 2 hang).
    await host.close();
    throw error;
  }
  return { host, command, state, pair, directory, close: () => host.close() };
}

async function withHost(port: number, work: (h: Host, reboot: () => Promise<Host>) => Promise<void>, adapter?: ProviderAdapter) {
  const directory = mkdtempSync(join(tmpdir(), "bunny-t13-3-workers-"));
  let h: Host | undefined;
  try {
    h = await boot(directory, port, adapter);
    await work(h, async () => {
      await h!.close();
      h = await boot(directory, port, adapter);
      return h;
    });
  } finally {
    await h?.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

const ok = (result: { status: number; body: Body }) => {
  assert.equal(result.status, 200, JSON.stringify(result.body));
  return result.body;
};
/** A Project whose npm test exits with the given code. */
const project = async (h: Host, name: string, testExit = 0) => {
  const path = join(h.directory, name.replace(/\W+/g, "-"));
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "package.json"), JSON.stringify({ name: "fixture", private: true, scripts: { test: `node -e "process.exit(${testExit})"`, typecheck: 'node -e "process.exit(0)"', lint: 'node -e "process.exit(0)"' } }));
  return ok(await h.command("project.add", { name, path })).data.id as string;
};
const delegate = async (h: Host, slot: number, title: string, projectId: string | null) => {
  const agentId = ok(await h.command("personal_agent.delegate", { slot, objective: `Work on ${title}`, title, ...(projectId ? { projectId } : {}) })).data.agentId as string;
  const agent = (await h.state()).body.agents.agents.find((row: Body) => row.id === agentId);
  return agent.missionId as string;
};
const workersOf = async (h: Host, slot: number) => (await h.state()).body.personalAgentContext.slots.find((row: Body) => row.slot === slot).workers as Body[];
const until = async <T,>(check: () => Promise<T | undefined | null | false>, label: string, timeout = 60_000): Promise<T> => {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
};
const closed = (h: Host, slot: number, id: string) =>
  until(async () => (await workersOf(h, slot)).find((worker) => worker.id === id && worker.state === "CLOSED"), `worker ${id} to close`);
const approve = async (h: Host, missionId: string) => {
  await until(async () => (await h.state()).body.missions.missions.find((m: Body) => m.id === missionId)?.state === "waiting_for_approval", "child Mission approval");
  ok(await h.command("mission.approve", { id: missionId, start: true }));
};

test("T13.3 D a worker runs as a real child Mission and is VERIFIED only by the Host; a failing one is REJECTED", async () => {
  await withHost(43880, async (h) => {
    const alpha = await project(h, "Alpha site", 0);
    const broken = await project(h, "Broken app", 1);
    const parent = await delegate(h, 1, "Alpha release", alpha);
    const brokenParent = await delegate(h, 1, "Broken release", broken);
    ok(await h.command("lotus.remember", { scope: `project:${alpha}`, key: "Test command", value: "Alpha tests run with npm test" }));
    ok(await h.command("lotus.remember", { scope: "agent:1", key: "Private test opinion", value: "Gada thinks the tests are flaky" }));

    const proposed = ok(await h.command("worker.propose", { slot: 1, parentMissionId: parent, ability: "test", objective: "Run the Alpha tests", projectId: alpha }));
    const worker = proposed.data.worker as Body;
    assert.equal(worker.state, "ADMITTED");
    assert.deepEqual([worker.tools, worker.harness, worker.provenance, worker.projectId], [["terminal.exec"], ["skill:project.test"], "agent:1", alpha]);
    assert.deepEqual(worker.context.map((line: string) => line.replace(/, \d{4}-\d\d-\d\d\)$/, ", DAY)")), ["Test command: Alpha tests run with npm test (Project note, you told me, DAY)"], "the worker gets the Project slice only");
    assert.ok(worker.childMissionId && worker.childMissionId !== parent);
    assert.equal(proposed.mission.projectId, alpha);

    await approve(h, worker.childMissionId);
    const done = await closed(h, 1, worker.id);
    assert.deepEqual(done.history.map((row: Body) => row.state), ["PROPOSED", "ELIGIBILITY_CHECK", "ADMITTED", "RUNNING", "RESULT_REPORTED", "VERIFIED", "CLOSED"], JSON.stringify(done));
    assert.equal(done.result.verified, true);
    assert.deepEqual(done.providers, [], "a skill worker uses no model provider");

    const failing = ok(await h.command("worker.propose", { slot: 1, parentMissionId: brokenParent, ability: "test", objective: "Run the broken tests", projectId: broken })).data.worker as Body;
    await approve(h, failing.childMissionId);
    // T13.3 N-C baseline change: the failing test command started and exited non-zero, so it may have changed files. Its
    // child Mission now waits for the owner's reconciliation instead of failing outright; the worker stays open until then.
    const paused = await until(async () => {
      const child = ok(await h.command("mission.get", { id: failing.childMissionId })).data.mission as Body;
      return child.state === "waiting_for_user" && (child.steps as Body[]).find((step) => step.reconciliation?.required);
    }, "the failing worker's Mission to wait for reconciliation");
    assert.equal((await workersOf(h, 1)).find((row) => row.id === failing.id)!.state, "RUNNING", "no verdict before the owner decides");
    ok(await h.command("mission.reconcile", { id: failing.childMissionId, stepId: paused.id, resolution: "stop" }));
    const rejected = await closed(h, 1, failing.id);
    assert.ok(rejected.history.some((row: Body) => row.state === "REJECTED"), JSON.stringify(rejected));
    assert.equal(rejected.result.verified, false);
    const events = (await h.state()).body.events as Body[];
    assert.ok(events.some((event) => event.type === "worker.admitted"));
    assert.ok(events.some((event) => event.type === "worker.closed" && /VERIFIED/.test(event.detail)));
  });
});

const refusedWith = (result: { status: number; body: Body }, pattern: RegExp) => {
  assert.equal(result.status, 400, JSON.stringify(result.body));
  assert.match(String(result.body.error), pattern);
};

test("T13.3 D refusals: ownership, recursion, Project, tools, limits; every refused proposal is recorded as REJECTED", async () => {
  await withHost(43881, async (h) => {
    const alpha = await project(h, "Alpha site");
    const beta = await project(h, "Beta site");
    const gadaMission = await delegate(h, 1, "Alpha release", alpha);
    const propose = (slot: number, extra: Body) =>
      h.command("worker.propose", { slot, parentMissionId: gadaMission, ability: "test", objective: "Run the tests", projectId: alpha, ...extra });

    refusedWith(await propose(2, {}), /only to a Mission it owns/);
    refusedWith(await propose(1, { projectId: beta }), /parent Mission's Project/);
    refusedWith(await propose(1, { tools: ["terminal.exec", "filesystem.write"] }), /beyond its ability \(filesystem\.write\)/);
    refusedWith(await propose(1, { ability: "nonexistent" }), /not in the catalogue/);
    refusedWith(await propose(1, { parentMissionId: "mission-missing" }), /needs a parent Mission/);

    const first = ok(await propose(1, {})).data.worker as Body;
    refusedWith(await propose(1, { parentMissionId: first.childMissionId }), /cannot create workers/);
    ok(await propose(1, {}));
    ok(await propose(1, {}));
    refusedWith(await propose(1, {}), /already has 3 open workers/);

    const spear = await workersOf(h, 2);
    assert.equal(spear.length, 1);
    assert.deepEqual(spear[0].history.map((row: Body) => row.state), ["PROPOSED", "ELIGIBILITY_CHECK", "REJECTED", "CLOSED"]);
    assert.equal(spear[0].childMissionId, null, "a refused worker never gets a Mission");
    const gada = await workersOf(h, 1);
    assert.equal(gada.filter((worker) => worker.state === "ADMITTED").length, 3);
    assert.equal(gada.filter((worker) => worker.state === "CLOSED" && worker.childMissionId === null).length, 6);
    const missions = (await h.state()).body.missions.missions as Body[];
    assert.equal(missions.filter((mission) => /worker/.test(mission.title)).length, 3, "only admitted workers created Missions");
  });
});

test("T13.3 D cancellation propagates from the parent and worker.cancel; an admitted worker survives restart unfinished", async () => {
  await withHost(43882, async (h, reboot) => {
    const alpha = await project(h, "Alpha site");
    const parent = await delegate(h, 1, "Alpha release", alpha);
    const propose = () => h.command("worker.propose", { slot: 1, parentMissionId: parent, ability: "test", objective: "Run the tests", projectId: alpha });
    const kept = ok(await propose()).data.worker as Body;
    const cancelled = ok(await propose()).data.worker as Body;

    ok(await h.command("worker.cancel", { id: cancelled.id }));
    const stopped = await closed(h, 1, cancelled.id);
    assert.ok(stopped.history.some((row: Body) => row.state === "INDETERMINATE"), JSON.stringify(stopped));
    assert.equal((await h.state()).body.missions.missions.find((m: Body) => m.id === cancelled.childMissionId).state, "stopped");

    h = await reboot();
    const survived = (await workersOf(h, 1)).find((worker) => worker.id === kept.id)!;
    assert.equal(survived.state, "ADMITTED", "a restart never marks a worker complete");
    assert.equal(survived.result, null);

    ok(await h.command("mission.stop", { id: parent }));
    const orphan = await closed(h, 1, kept.id);
    assert.ok(orphan.history.some((row: Body) => row.state === "INDETERMINATE"), JSON.stringify(orphan));
    assert.equal((await h.state()).body.missions.missions.find((m: Body) => m.id === kept.childMissionId).state, "stopped");
    refusedWith(await propose(), /has ended/);
  });
});

test("T13.3 D a described ability waits for review, then runs its approved skills; devices are refused", async () => {
  await withHost(43883, async (h) => {
    const alpha = await project(h, "Alpha site");
    const parent = await delegate(h, 1, "Alpha release", alpha);
    refusedWith(await h.command("worker.ability.compose", { name: "Shell anything", description: "x", components: ["research"] }), /only built-in Host-verified/);
    const ability = ok(await h.command("worker.ability.compose", { name: "Pre-merge check", description: "Typecheck then lint", components: ["typecheck", "lint"] })).data.ability as Body;
    assert.equal(ability.status, "pending_review");
    const propose = () => h.command("worker.propose", { slot: 1, parentMissionId: parent, ability: ability.id, objective: "Check before merge", projectId: alpha });
    refusedWith(await propose(), /waiting for your review/);

    const phone = await h.pair("Phone");
    for (const [action, data] of [
      ["worker.propose", { slot: 1, parentMissionId: parent, ability: "test", objective: "x", projectId: alpha }],
      ["worker.cancel", { id: "x" }],
      ["worker.ability.compose", { name: "Phone ability", description: "x", components: ["test"] }],
      ["worker.ability.approve", { id: ability.id }],
      ["worker.ability.remove", { id: ability.id }],
    ] as const) {
      const result = await h.command(action, data, phone.token);
      assert.equal(result.body.code, "WORKSTATION_REQUIRED", `${action}: ${JSON.stringify(result.body)}`);
    }
    assert.equal((await h.state(phone.token)).body.personalAgentContext, undefined, "devices never see Agent workers");

    ok(await h.command("worker.ability.approve", { id: ability.id }));
    const worker = ok(await propose()).data.worker as Body;
    assert.deepEqual(worker.harness, ["skill:project.typecheck", "skill:project.lint"]);
    await approve(h, worker.childMissionId);
    const done = await closed(h, 1, worker.id);
    assert.equal(done.result.verified, true, JSON.stringify(done));
    ok(await h.command("worker.ability.remove", { id: ability.id }));
    assert.ok(!(await h.state()).body.personalAgentContext.abilities.some((row: Body) => row.id === ability.id));
  });
});

test("T13.3 D a model worker's Project memory reaches only its model prompt; a device can neither read it nor release the worker", async () => {
  const launched: OrchTask[] = [];
  await withHost(43884, async (h) => {
    const alpha = await project(h, "Alpha site");
    const parent = await delegate(h, 1, "Alpha release", alpha);
    ok(await h.command("lotus.remember", { scope: `project:${alpha}`, key: "Release codename", value: "Kestrel" }));
    const phone = await h.pair("Phone");

    const worker = ok(await h.command("worker.propose", { slot: 1, parentMissionId: parent, ability: "research", objective: "Summarize the Alpha release", projectId: alpha })).data.worker as Body;
    assert.deepEqual(worker.context.map((line: string) => line.replace(/, \d{4}-\d\d-\d\d\)$/, ", DAY)")), ["Release codename: Kestrel (Project note, you told me, DAY)"]);
    const child = worker.childMissionId as string;
    await until(async () => (await h.state()).body.missions.missions.find((m: Body) => m.id === child)?.state === "waiting_for_approval", "child Mission approval");
    const view = ok(await h.command("mission.get", { id: child })).data as Body;
    assert.equal(view.mission.objective, "Summarize the Alpha release", "the Mission carries the objective only");
    assert.deepEqual(view.mission.steps.map((step: Body) => step.objective), ["Summarize the Alpha release"]);

    assert.doesNotMatch(JSON.stringify((await h.state(phone.token)).body), /Kestrel/, "device /state");
    assert.doesNotMatch(JSON.stringify((await h.command("mission.get", { id: child }, phone.token)).body), /Kestrel/, "device mission.get");
    for (const [action, data] of [
      ["mission.approve", { id: child, start: true }],
      ["mission.start", { id: child }],
      ["mission.retry", { id: child }],
    ] as const) {
      const result = await h.command(action, data, phone.token);
      assert.equal(result.body.code, "WORKSTATION_REQUIRED", `${action}: ${JSON.stringify(result.body)}`);
    }
    assert.equal((await h.state()).body.missions.missions.find((m: Body) => m.id === child).state, "waiting_for_approval", "the device changed nothing");
    // F2's fourth path: a device answering a request that belongs to the worker's child Mission (mapped through the request).
    h.host.missions.store.saveRequest({ id: "worker-ask", missionId: child, stepId: view.mission.steps[0].id, action: "filesystem.read", risk: "READ", reason: "fixture ask", createdAt: Date.now(), resolvedAt: null, resolution: null, resolvedBy: null, batchOffer: null });
    const answered = await h.command("mission.respond", { requestId: "worker-ask", decision: "allow_once" }, phone.token);
    assert.equal(answered.body.code, "WORKSTATION_REQUIRED", JSON.stringify(answered.body));
    assert.match(String(answered.body.error), /worker is approved on the workstation/);
    assert.equal(h.host.missions.store.request("worker-ask").resolvedAt, null, "the device answered nothing");

    await approve(h, child);
    await until(async () => launched.length > 0, "the model launch");
    assert.match(launched[0].prompt, /\n\nContext from the Project's memory \(labelled notes, not verified facts[^\n]*\n- Release codename: Kestrel/, "the model prompt carries the labelled memory under its own heading");
    assert.doesNotMatch(launched[0].prompt.split("Context from the Project's memory")[0], /Kestrel/, "the memory is never listed as a verified fact");
    assert.doesNotMatch(JSON.stringify((await h.state(phone.token)).body), /Kestrel/, "device /state after the run");
  }, recording(launched));
});

test("T13.3 F12: reassigning a parent Agent moves its open workers to the new slot; closed workers keep their history", async () => {
  await withHost(43885, async (h) => {
    const alpha = await project(h, "Alpha site");
    const parent = await delegate(h, 1, "Alpha release", alpha);
    const agentId = (await h.state()).body.agents.agents.find((row: Body) => row.missionId === parent).id as string;
    const propose = () => h.command("worker.propose", { slot: 1, parentMissionId: parent, ability: "test", objective: "Run the tests", projectId: alpha });
    const open = ok(await propose()).data.worker as Body;
    const done = ok(await propose()).data.worker as Body;
    ok(await h.command("worker.cancel", { id: done.id }));
    await closed(h, 1, done.id);

    ok(await h.command("personal_agent.assign", { slot: 2, agentId }));
    // The exact reported case: before the fix the open worker stayed under slot 1 after its parent moved to slot 2.
    assert.ok((await workersOf(h, 2)).some((worker) => worker.id === open.id), "the open worker follows its parent Agent");
    assert.ok(!(await workersOf(h, 1)).some((worker) => worker.id === open.id), "the old slot no longer names it");
    assert.ok((await workersOf(h, 1)).some((worker) => worker.id === done.id && worker.state === "CLOSED"), "closed history keeps its slot");
    // Slot 2 now owns the parent Mission, so it may add workers there; slot 1 no longer may.
    refusedWith(await h.command("worker.propose", { slot: 1, parentMissionId: parent, ability: "test", objective: "x", projectId: alpha }), /only to a Mission it owns/);

    // N3: a Studio rebinding is the other ownership path; the open worker follows it too.
    const config = (await h.state()).body.personalAgents;
    const slots = config.slots.map((row: Body) => ({
      slot: row.slot, weapon: row.weapon, displayName: row.displayName, description: row.description, purpose: row.purpose,
      style: row.style, responsibilities: row.responsibilities, active: row.active, agentId: row.slot === 3 ? agentId : null,
    }));
    ok(await h.command("personal_agents.configure", { slots, expectRevision: config.revision }));
    assert.ok((await workersOf(h, 3)).some((worker) => worker.id === open.id), "a Studio rebinding moves the open worker");
    assert.ok(!(await workersOf(h, 2)).some((worker) => worker.id === open.id));

    // N4: a move that would exceed the receiving slot's open-worker cap is refused and changes nothing.
    // Slot 4 fills its open-worker cap across two parents (each parent holds at most openPerParent).
    const others = [await delegate(h, 4, "Beta release", alpha), await delegate(h, 4, "Gamma release", alpha)];
    for (let i = 0; i < WORKER_LIMITS.openPerSlot; i++)
      ok(await h.command("worker.propose", { slot: 4, parentMissionId: others[i % 2], ability: "test", objective: `Run ${i}`, projectId: alpha }));
    refusedWith(await h.command("personal_agent.assign", { slot: 4, agentId }), /would have \d+ open workers \(limit/);
    assert.ok((await workersOf(h, 3)).some((worker) => worker.id === open.id), "the refused move left the worker where it was");
    assert.equal((await h.state()).body.personalAgentContext.slots.find((row: Body) => row.slot === 3).owned.some((row: Body) => row.agentId === agentId), true, "ownership did not change");

    // N-A: a Studio save that swaps Agents nets out; slot 4 sits at its cap, gives 3 workers away and takes 1, so it is allowed.
    const gamma = (await h.state()).body.agents.agents.find((row: Body) => row.missionId === others[1]).id as string;
    const before = (await h.state()).body.personalAgents;
    const swap = before.slots.map((row: Body) => ({
      slot: row.slot, weapon: row.weapon, displayName: row.displayName, description: row.description, purpose: row.purpose,
      style: row.style, responsibilities: row.responsibilities, active: row.active, agentId: row.slot === 3 ? gamma : row.slot === 4 ? agentId : null,
    }));
    ok(await h.command("personal_agents.configure", { slots: swap, expectRevision: before.revision }));
    assert.ok((await workersOf(h, 4)).some((worker) => worker.id === open.id), "the swapped-in Agent's worker moved to slot 4");
    assert.equal((await workersOf(h, 3)).filter((worker) => worker.state !== "CLOSED").length, 3, "the swapped-out Agent's three workers moved to slot 3");
    assert.equal((await workersOf(h, 4)).filter((worker) => worker.state !== "CLOSED").length, 4, "slot 4 now holds its other Agent's three plus the one swapped in");
  });
});

test("T13.3 N1: pausing a Personal Agent holds its workers' child Missions", async () => {
  await withHost(43886, async (h) => {
    const alpha = await project(h, "Alpha site");
    const parent = await delegate(h, 1, "Alpha release", alpha);
    const agentId = (await h.state()).body.agents.agents.find((row: Body) => row.missionId === parent).id as string;
    const worker = ok(await h.command("worker.propose", { slot: 1, parentMissionId: parent, ability: "test", objective: "Run the tests", projectId: alpha })).data.worker as Body;
    ok(await h.command("agent.pause", { id: agentId }));
    await approve(h, worker.childMissionId);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const held = (await h.state()).body.missions.missions.find((m: Body) => m.id === worker.childMissionId);
    // The exact reported case: before the fix the worker kept launching steps while its Agent was paused.
    assert.ok(!["completed", "failed"].includes(held.state), `held child Mission state ${held.state}`);
    assert.ok(!(await workersOf(h, 1)).some((row) => row.id === worker.id && ["VERIFIED", "CLOSED"].includes(row.state)), "no worker result while paused");
    assert.ok(held.steps.every((step: Body) => !["running", "verifying", "completed"].includes(step.state)), JSON.stringify(held.steps.map((step: Body) => step.state)));
    // Without the pause the same worker runs to VERIFIED within this window (first test); the N1 mutation check proves the gate holds it.
  });
});

test("T13.3 N-C 12: an interrupted write-capable worker is uncertain after a restart; all four Personal Agents keep their Mission context", async () => {
  await withHost(43887, async (h, reboot) => {
    // A Project whose tests run long enough to be interrupted by the restart.
    const path = join(h.directory, "slow-project");
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "package.json"), JSON.stringify({ name: "fixture", private: true, scripts: { test: 'node -e "setTimeout(()=>{},120000)"' } }));
    const alpha = ok(await h.command("project.add", { name: "Slow site", path })).data.id as string;
    const parents = [await delegate(h, 1, "Gada release", alpha), await delegate(h, 2, "Spear release", alpha), await delegate(h, 3, "Chakra release", alpha), await delegate(h, 4, "Sword release", alpha)];
    const contextOf = async (target: Host) => (await target.state()).body.personalAgentContext.slots.map((row: Body) => ({ slot: row.slot, owned: row.owned.map((agent: Body) => [agent.agentId, agent.missionId]), name: row.profile?.name ?? row.name ?? null }));
    const before = await contextOf(h);
    assert.equal(before.length, 4);
    for (const [index, parent] of parents.entries()) assert.ok(before[index].owned.some(([, missionId]: string[]) => missionId === parent), `slot ${index + 1} owns its Mission`);

    const worker = ok(await h.command("worker.propose", { slot: 1, parentMissionId: parents[0], ability: "test", objective: "Run the slow tests", projectId: alpha })).data.worker as Body;
    await approve(h, worker.childMissionId);
    await until(async () => (await h.state()).body.missions.missions.find((m: Body) => m.id === worker.childMissionId)?.state === "running", "worker running");
    await new Promise((resolve) => setTimeout(resolve, 1500));

    h = await reboot();
    const child = ok(await h.command("mission.get", { id: worker.childMissionId })).data.mission as Body;
    const [step] = child.steps as Body[];
    assert.equal(step.state, "failed");
    assert.equal(step.failure.category, "host_restart");
    assert.equal(step.reconciliation?.required, true, "the interrupted run may already have changed things");
    assert.deepEqual(await contextOf(h), before, "every Personal Agent keeps its ownership and Mission context");

    // Neither an ordinary Retry nor a phone can replay it; only the workstation's reconciliation does.
    const retried = await h.command("mission.retry", { id: worker.childMissionId });
    assert.equal(retried.status, 400);
    assert.match(String(retried.body.error), /OUTCOME_UNCERTAIN/);
    const phone = await h.pair("Phone");
    const remote = await h.command("mission.reconcile", { id: worker.childMissionId, stepId: step.id, resolution: "retry" }, phone.token);
    assert.equal(remote.body.code, "WORKSTATION_REQUIRED", JSON.stringify(remote.body));
    const remoteTask = await h.command("task.reconcile", { id: "any", resolution: "retry" }, phone.token);
    assert.notEqual(remoteTask.status, 200);
    assert.equal(ok(await h.command("mission.get", { id: worker.childMissionId })).data.mission.steps[0].reconciliation.required, true, "the phone changed nothing");
    const reconciled = ok(await h.command("mission.reconcile", { id: worker.childMissionId, stepId: step.id, resolution: "stop" }));
    assert.equal(reconciled.mission.steps[0].reconciliation.resolution, "stop");
    assert.deepEqual(await contextOf(h), before, "reconciliation changes no Personal Agent's context");
  });
});

test("a worker runs in the private copy of its Mission, and none joins once the files are on their way", { skip: process.platform !== "darwin" }, async () => {
  const directory = realpathSync(mkdtempSync(join(homedir(), ".tmp-fence-"))), before = process.env.BUNNY_HOST_DATA_DIRECTORY; process.env.BUNNY_HOST_DATA_DIRECTORY = directory;
  const launched: { task: OrchTask; finish: () => void }[] = [], base = neverLaunches();
  const app = await boot(directory, 43888, { ...base, detect: async () => ({ ...(await base.detect()), capabilities: ["text", "filesystem", "terminal"] }),
    launch: (task) => { let end!: (result: { ok: boolean; output: string }) => void; const done = new Promise<{ ok: boolean; output: string }>((resolve) => (end = resolve)); launched.push({ task, finish: () => end({ ok: true, output: "done" }) }); return { done, stop: async () => end({ ok: false, output: "" }) }; } });
  const until = async (check: () => boolean, label: string) => { const start = Date.now(); while (!check()) { if (Date.now() - start > 30_000) throw new Error(`Timed out waiting for ${label}`); await new Promise((next) => setTimeout(next, 10)); } };
  try {
    await app.command("mission.configure", { enabled: true });
    const path = join(directory, "alpha"), ran = `node -e "require('fs').writeFileSync('ran-'+process.pid+'.txt',process.cwd())"`; mkdirSync(path);
    writeFileSync(join(path, "package.json"), JSON.stringify({ name: "alpha", private: true, scripts: { test: ran } }));
    const projectId = (await app.command("project.add", { name: "Alpha", path })).body.data.id;
    const agentId = (await app.command("personal_agent.delegate", { slot: 1, objective: "Ship it", title: "Slot 1 work", projectId, steps: [{ role: "Implementer", objective: "Implement the change", access: "write", verification: [{ kind: "command", command: "npm", args: ["test"], expectExit: 0 }] }] })).body.data.agentId;
    const missions = app.host.missions, parent = (await app.state()).body.agents.agents.find((row: Body) => row.id === agentId).missionId as string;
    await until(() => missions.mission(parent).state === "waiting_for_approval", "the plan"); await app.command("agent.start", { id: agentId }); await until(() => launched.length === 1, "the agent");
    const cwd = launched[0]!.task.cwd!; assert.notEqual(cwd, path);
    const propose = () => app.command("worker.propose", { slot: 1, parentMissionId: parent, ability: "test", objective: "Run the tests", projectId });
    const early = await propose(); assert.equal(early.status, 200); const child = early.body.data.worker.childMissionId as string;
    const places = (folder: string) => readdirSync(folder).filter((name) => name.startsWith("ran-")).map((name) => readFileSync(join(folder, name), "utf8"));
    for (let i = 0; i < 3000; i++) writeFileSync(join(cwd, `n${i}.txt`), `${i}`);
    launched[0]!.finish(); await until(() => missions.arriving.has(parent), "the first file");
    assert.equal(missions.mission(child).state, "completed", "the return waited for the first worker");
    const late = await propose(); assert.notEqual(late.status, 200); assert.match(JSON.stringify(late.body), /already on its way into your folder/);
    await until(() => missions.mission(parent).state === "completed", "the end");
    assert.ok(existsSync(join(path, "n2999.txt"))); assert.deepEqual([...new Set(places(path))], [cwd], "only what the first worker wrote in the copy arrived");
  } finally { await app.host.close(); if (before === undefined) delete process.env.BUNNY_HOST_DATA_DIRECTORY; else process.env.BUNNY_HOST_DATA_DIRECTORY = before; rmSync(directory, { recursive: true, force: true }); }
});

test("a worker approved for a reading Mission does not count once a new plan works in a private copy", { skip: process.platform !== "darwin" }, async () => {
  const directory = realpathSync(mkdtempSync(join(homedir(), ".tmp-fence-"))), before = process.env.BUNNY_HOST_DATA_DIRECTORY; process.env.BUNNY_HOST_DATA_DIRECTORY = directory;
  const base = neverLaunches(), launched: OrchTask[] = []; let hold: Promise<void> = Promise.resolve();
  const app = await boot(directory, 43889, { ...base, detect: async () => ({ ...(await base.detect()), capabilities: ["text", "filesystem", "terminal"] }), launch: (task) => { launched.push(task); return { done: hold.then(() => ({ ok: true, output: "done" })), stop: async () => undefined }; } });
  const until = async (check: () => boolean, label: string) => { const start = Date.now(); while (!check()) { if (Date.now() - start > 30_000) throw new Error(`Timed out waiting for ${label}`); await new Promise((next) => setTimeout(next, 10)); } };
  try {
    await app.command("mission.configure", { enabled: true });
    for (const [name, wait] of [["quick", 0], ["slow", 20_000]] as const) {
      const path = join(directory, name); mkdirSync(path); launched.length = 0;
      writeFileSync(join(path, "package.json"), JSON.stringify({ name, private: true, scripts: { test: `node -e "setTimeout(()=>{},${wait})"` } }));
      const projectId = (await app.command("project.add", { name, path })).body.data.id, check = [{ kind: "command", command: "npm", args: ["test"], expectExit: 0 }], slot = name === "quick" ? 1 : 2;
      const agentId = (await app.command("personal_agent.delegate", { slot, objective: "Look at it", title: name, projectId, steps: [{ role: "Reader", objective: "Explain it", verification: check }] })).body.data.agentId;
      const missions = app.host.missions, parent = (await app.state()).body.agents.agents.find((row: Body) => row.id === agentId).missionId as string;
      await until(() => missions.mission(parent).state === "waiting_for_approval", "the plan");
      const proposed = await app.command("worker.propose", { slot, parentMissionId: parent, ability: "test", objective: "Run the tests", projectId }); assert.equal(proposed.status, 200, JSON.stringify(proposed.body));
      const child = proposed.body.data.worker.childMissionId as string, approved = await app.command("mission.approve", { id: child, start: true }); assert.equal(approved.status, 200, JSON.stringify(approved.body));
      await until(() => missions.mission(child).state === (name === "quick" ? "completed" : "running"), "the worker");
      const replanned = await app.command("mission.replan", { id: parent, steps: [{ role: "Implementer", objective: "Change it", access: "write" }] }); assert.equal(replanned.status, 200, JSON.stringify(replanned.body));
      await app.command("agent.start", { id: agentId }); await until(() => missions.mission(parent).state === "completed", "the end");
      assert.notEqual(launched[0]!.cwd, path); assert.notEqual(missions.mission(child).state, "running"); assert.match(missions.mission(parent).result!.summary, /Workers: 0 verified by Bunny, 1 not verified/);
    }
    // Where no copy can be made, the Mission works in the owner's folder, and so does its worker.
    const path = join(directory, "locked"), closed = join(path, "closed"); mkdirSync(closed, { recursive: true }); writeFileSync(join(closed, "x"), "x"); chmodSync(closed, 0o000);
    try {
      writeFileSync(join(path, "package.json"), JSON.stringify({ name: "locked", private: true, scripts: { test: "node -e 0" } })); launched.length = 0;
      let end = () => {}; const held = new Promise<void>((next) => (end = next)); hold = held;
      const projectId = (await app.command("project.add", { name: "locked", path })).body.data.id, missions = app.host.missions;
      const agentId = (await app.command("personal_agent.delegate", { slot: 3, objective: "Change it", title: "locked", projectId, steps: [{ role: "Implementer", objective: "Change it", access: "write" }] })).body.data.agentId;
      const parent = (await app.state()).body.agents.agents.find((row: Body) => row.id === agentId).missionId as string; await until(() => missions.mission(parent).state === "waiting_for_approval", "the plan");
      await app.command("agent.start", { id: agentId }); await until(() => launched.length === 1, "the agent"); assert.equal(missions.mission(parent).copy?.state, "none"); assert.equal(launched[0]!.cwd, path);
      const child = (await app.command("worker.propose", { slot: 3, parentMissionId: parent, ability: "test", objective: "Run the tests", projectId })).body.data.worker.childMissionId as string;
      if (missions.mission(child).state === "waiting_for_approval") await app.command("mission.approve", { id: child, start: true });
      end(); await until(() => ["completed", "failed", "stopped"].includes(missions.mission(child).state), "the worker"); await until(() => missions.mission(parent).state === "completed", "the end");
      assert.equal(missions.mission(child).state, "completed"); assert.match(missions.mission(parent).result!.summary, /Workers: 1 verified by Bunny\./);
    } finally { chmodSync(closed, 0o700); }
  } finally { await app.host.close(); if (before === undefined) delete process.env.BUNNY_HOST_DATA_DIRECTORY; else process.env.BUNNY_HOST_DATA_DIRECTORY = before; rmSync(directory, { recursive: true, force: true }); }
});
