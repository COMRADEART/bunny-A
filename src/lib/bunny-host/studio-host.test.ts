import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FilesystemCapability, GitCapability, TerminalCapability } from "../bunny-missions/capabilities/local.server.ts";
import { providerBase } from "./adapters.server.ts";
import { startHost } from "./http.server.ts";
import type { OrchTask } from "../orch/types.ts";

type Body = Record<string, any>;
test("the studio plans a goal at the Host; the plan waits for the owner, and a phone cannot lead it", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bunny-studio-host-")), root = join(directory, "home"), path = join(directory, "game"); mkdirSync(root); mkdirSync(path);
  let launched = 0; const port = 43931, base = `http://127.0.0.1:${port}`;
  const host = await startHost({ dataDirectory: directory, root, port, missions: { adapters: [new FilesystemCapability(), new TerminalCapability(), new GitCapability(directory)] },
    adapters: [{ id: "claude", detect: async () => ({ ...providerBase("claude"), installed: true, authenticated: true, availability: "ready", capabilities: ["text", "filesystem", "terminal"], current_model: "fixture" }), launch: () => { launched++; throw new Error("Nothing may start before the owner approves."); } }] });
  const command = async (action: string, data: unknown = {}, token = host.token) => { const response = await fetch(`${base}/command`, { method: "POST", headers: { connection: "close", authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ action, data }) }); return { status: response.status, body: (await response.json()) as Body }; };
  try {
    await command("mission.configure", { enabled: true });
    const projectId = (await command("project.add", { name: "Game", path })).body.data.id;
    const skills = (await command("studio.skills")).body.data.skills as Body[]; assert.equal(skills.length, 8);
    const planned = await command("studio.plan", { goal: "Make a small browser game about rabbits", projectId }); assert.equal(planned.status, 200, JSON.stringify(planned.body)); assert.equal(planned.body.data.kind, "game");
    const mission = host.missions.mission(planned.body.mission.id); assert.equal(mission.state, "waiting_for_approval"); assert.equal(launched, 0);
    assert.deepEqual(host.missions.store.steps(mission.id).map((step) => step.role), ["Lead", "Game", "Game", "Quality", "Software", "Quality"]);
    for (const [data, words] of [[{ goal: "x" }, /Choose the project/], [{ goal: "", projectId }, /Say what to make/]] as const) { const refused = await command("studio.plan", data); assert.equal(refused.status, 400); assert.match(JSON.stringify(refused.body), words); }
    const saved = await command("studio.skill.save", { id: "test", text: skills.find((skill) => skill.id === "test")!.file.replace("access: read", "access: write") }); assert.equal(saved.status, 400); assert.match(JSON.stringify(saved.body), /only read/);
    const code = (await command("pairing.create")).body.pairCode, paired = await (await fetch(`${base}/pair`, { method: "POST", headers: { connection: "close", "content-type": "application/json" }, body: JSON.stringify({ code, name: "Phone" }) })).json() as Body;
    for (const action of ["studio.plan", "studio.skills", "studio.skill.save", "studio.skill.reset"]) assert.notEqual((await command(action, { goal: "a game", projectId, id: "test", text: "x" }, paired.token)).status, 200, action);
  } finally { await host.close(); rmSync(directory, { recursive: true, force: true }); }
});

type Step = { ok?: boolean; output: string };
/** A whole studio Mission on a throwaway Host. `act` plays the agents: the task, and how many of its role came before. */
async function studio(port: number, act: (task: OrchTask, role: string, nth: number) => Step, body: (at: { command: (action: string, data?: unknown) => Promise<Body>; path: string; tasks: OrchTask[]; mission: (id: string) => Body; ended: (id: string) => Promise<Body>; projectId: string; alive: (yes: boolean) => void }) => Promise<void>, prepare: (path: string) => void = () => undefined) {
  const directory = realpathSync(mkdtempSync(join(homedir(), ".tmp-fence-"))), before = process.env.BUNNY_HOST_DATA_DIRECTORY; process.env.BUNNY_HOST_DATA_DIRECTORY = directory;
  const root = join(directory, "home"), path = join(directory, "game"), tasks: OrchTask[] = [], counts: Record<string, number> = {}; mkdirSync(root); mkdirSync(path); prepare(path);
  const host = await startHost({ dataDirectory: directory, root, port, missions: { adapters: [new FilesystemCapability(), new TerminalCapability(), new GitCapability(directory)] },
    adapters: [{ id: "claude", detect: async () => ({ ...providerBase("claude"), installed: true, authenticated: true, availability: "ready", capabilities: ["text", "filesystem", "terminal"], current_model: "fixture" }),
      launch: (task) => { const role = /You are the (\w+) agent/.exec(task.prompt)![1]!; tasks.push(task); counts[role] = (counts[role] ?? 0) + 1; const { ok = true, output } = act(task, role, counts[role]); return { done: Promise.resolve({ ok, output }), stop: async () => undefined }; } }] });
  const command = async (action: string, data: unknown = {}) => { const response = await fetch(`http://127.0.0.1:${port}/command`, { method: "POST", headers: { connection: "close", authorization: `Bearer ${host.token}`, "content-type": "application/json" }, body: JSON.stringify({ action, data }) }), body = await response.json() as Body; assert.equal(response.status, 200, `${action}: ${JSON.stringify(body)}`); return body; };
  const mission = (id: string) => host.missions.view(host.missions.mission(id)) as unknown as Body;
  const ended = async (id: string) => { const start = Date.now(); while (!["completed", "failed", "waiting_for_user", "stopped"].includes(mission(id).state)) { if (Date.now() - start > 40_000) throw new Error(`Timed out: ${JSON.stringify(mission(id)).slice(0, 1500)}`); await new Promise((next) => setTimeout(next, 10)); } return mission(id); };
  try {
    await command("mission.configure", { enabled: true });
    await body({ command, path, tasks, mission, ended, alive: (yes) => { if (yes) host.manager.lingering.set("unreadable:test", "checking"); else host.manager.lingering.delete("unreadable:test"); }, projectId: (await command("project.add", { name: "Game", path })).data.id });
  } finally { await host.close(); if (before === undefined) delete process.env.BUNNY_HOST_DATA_DIRECTORY; else process.env.BUNNY_HOST_DATA_DIRECTORY = before; rmSync(directory, { recursive: true, force: true }); }
}
const mac = { skip: process.platform !== "darwin" };
const works = (cwd: string, exit = 0) => writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "game", private: true, scripts: { test: `node -e "console.log('rabbit is stuck');process.exit(${exit})"` } }));
const start = async (at: { command: (action: string, data?: unknown) => Promise<Body>; projectId: string }, more: Body = {}) => { const { mission } = await at.command("studio.plan", { goal: "a rabbit game", projectId: at.projectId, ...more }); await at.command("mission.approve", { id: mission.id, start: true }); return mission.id as string; };

test("the whole report reaches the repair, a PASS brings the work in, and one AI alone is named", mac, async () => {
  const report = [...Array.from({ length: 60 }, (_, i) => `Finding ${i + 1}: the rabbit is stuck in a hole, seen in game.js line ${i}`), "RESULT: FAIL"].join("\n");
  await studio(43932, (task, role, nth) => { if (role === "Game" && nth === 2) works(task.cwd!); return { output: role === "Quality" ? (nth === 1 ? report : "All repaired.\n**RESULT: PASS**") : "done" }; }, async (at) => {
    const id = await start(at), mission = await at.ended(id); assert.equal(mission.state, "completed", JSON.stringify(mission.steps.map((step: Body) => [step.role, step.state, step.failure])));
    const [, , , , fix, last] = at.tasks; for (const task of [fix!, last!]) for (let i = 1; i <= 60; i++) assert.ok(task.prompt.includes(`Finding ${i}:`), `finding ${i}`);
    assert.match(mission.result.summary, /^Quality's result is PASS\. The same AI built and checked it/); assert.deepEqual(mission.studio, { kind: "game", verdict: "PASS", sameAi: true, decided: false }); assert.ok(existsSync(join(at.path, "package.json")));
    const shown = await at.command("studio.report", { id }); assert.deepEqual(shown.data.reports.map((text: string) => text.split("\n").length), [61, 2]); assert.deepEqual(shown.data.titles, ["Test report", "Final check"]);
  });
});

test("without a PASS the work stays out of the owner's folder until the owner brings it in", mac, async () => {
  for (const [port, end, words] of [[43933, "RESULT: FAIL", /result is FAIL/], [43934, "I am not sure.", /no clear result/]] as const)
    await studio(port, (task, role, nth) => { if (role === "Game" && nth === 2) works(task.cwd!); return { output: role === "Quality" ? end : "done" }; }, async (at) => {
      const id = await start(at), held = await at.ended(id); assert.equal(held.state, "waiting_for_user"); assert.match(held.copy.note, words); assert.equal(existsSync(join(at.path, "package.json")), false);
      await at.command("mission.retry", { id }); const mission = await at.ended(id); assert.equal(mission.state, "completed"); assert.match(mission.result.summary, words); assert.match(mission.result.summary, /You brought the work in anyway/); assert.ok(existsSync(join(at.path, "package.json"))); assert.equal(at.tasks.length, 6, "nothing ran again");
    });
});

test("failing tests go back to the builder with what they said, a bounded number of times, and then the owner can try again", mac, async () => {
  await studio(43935, (task, role, nth) => { if (role === "Game" && nth >= 2) works(task.cwd!, nth === 2 ? 1 : 0); return { output: role === "Quality" ? "RESULT: PASS" : "done" }; }, async (at) => {
    const mission = await at.ended(await start(at)); assert.equal(mission.state, "completed", JSON.stringify(mission.failure)); assert.match(at.tasks[3]!.prompt, /did not pass Bunny's checks: npm test: exit 1[^]*rabbit is stuck/);
  });
  await studio(43936, (task, role) => { if (role === "Game") works(task.cwd!, 1); return { output: "done" }; }, async (at) => {
    const id = await start(at), mission = await at.ended(id); assert.notEqual(mission.state, "completed"); const built = mission.steps[2]; assert.equal(built.state, "failed"); assert.equal(built.failure.category, "verification_failed"); assert.ok(!built.reconciliation?.required); assert.ok(built.attempts.length <= 3); assert.equal(existsSync(join(at.path, "package.json")), false);
    const again = (await at.command("mission.retry", { id, orPlan: true })).mission as Body; assert.ok(["running", "ready", "waiting_for_approval"].includes(again.state), again.state);
    if (again.state === "waiting_for_approval") assert.deepEqual(again.steps.slice(-6).map((step: Body) => step.role), ["Lead", "Game", "Game", "Quality", "Software", "Quality"], "the new plan is the studio's again");
  });
});

test("a project without npm uses its own check, and is asked for it", mac, async () => {
  await studio(43937, (_task, role) => ({ output: role === "Quality" ? "RESULT: PASS" : "done" }), async (at) => {
    await assert.rejects(start(at, { kind: "software" }), /does not know how the tests/);
    const mission = await at.ended(await start(at, { kind: "software", check: "/usr/bin/python3 -m unittest check" })); assert.equal(mission.state, "completed", JSON.stringify(mission.steps.map((step: Body) => step.failure))); assert.equal(mission.result.verifiedSteps, 2);
    assert.equal(readFileSync(join(at.path, "check.py"), "utf8").includes("unittest"), true);
  }, (path) => writeFileSync(join(path, "check.py"), "import unittest\nclass T(unittest.TestCase):\n  def test_a(self): self.assertTrue(True)\n"));
});

test("what the owner decided about one check says nothing about the next plan", mac, async () => {
  for (const [port, first] of [[43938, "RESULT: PASS"], [43939, "RESULT: FAIL"]] as const) {
    let folder = "";
    await studio(port, (task, role, nth) => { if (role === "Quality" && nth === 1) writeFileSync(join(folder, "a.txt"), "owner\n"); if (role === "Game" && nth === 2) { works(task.cwd!); writeFileSync(join(task.cwd!, "a.txt"), "agent\n"); } return { output: role === "Quality" ? (nth <= 2 ? first : "RESULT: FAIL") : "done" }; }, async (at) => {
      folder = at.path; const id = await start(at); let mission = await at.ended(id); assert.equal(mission.state, "waiting_for_user");
      await at.command("mission.retry", { id }); mission = await at.ended(id); assert.match(mission.copy.note, /a\.txt/, "the owner's own edit is in the way"); assert.equal(mission.studio.decided, first !== "RESULT: PASS");
      await at.command("mission.replan", { id }); assert.deepEqual([at.mission(id).copy.state, at.mission(id).copy.note], ["working", null]); await at.command("mission.approve", { id, start: true });
      mission = await at.ended(id); assert.equal(mission.state, "waiting_for_user"); assert.match(mission.copy.note, /result is FAIL/); assert.equal(mission.studio.decided, false); assert.equal(existsSync(join(at.path, "package.json")), false);
    }, (path) => writeFileSync(join(path, "a.txt"), "old\n"));
  }
});

test("a new plan brings new calls, and a builder that was cut off can be tried again", mac, async () => {
  let good = false;
  await studio(43940, (task, role, nth) => { if (role === "Game" && nth % 2 === 0) works(task.cwd!); if (role === "Software") works(task.cwd!, good ? 0 : 1); return { output: role === "Quality" ? "RESULT: PASS" : "done" }; }, async (at) => {
    const id = await start(at); let mission = await at.ended(id), plans = 0;
    for (let i = 0; i < 20 && plans < 2; i++) {
      assert.notEqual(mission.failure?.category, "budget_exceeded"); const next = (await at.command("mission.retry", { id, orPlan: true })).mission as Body;
      if (next.state === "waiting_for_approval") { plans++; if (plans === 2) good = true; await at.command("mission.approve", { id, start: true }); }
      mission = await at.ended(id);
    }
    assert.equal(plans, 2); assert.ok(at.tasks.length > 12, `${at.tasks.length} calls`); assert.equal(mission.state, "completed", JSON.stringify([mission.failure, mission.steps.map((step: Body) => step.failure)]));
  });
  await studio(43941, (task, role, nth) => { if (role === "Game" && nth === 2) { writeFileSync(join(task.cwd!, "half.txt"), "half"); return { ok: false, output: "the program ended" }; } if (role === "Game" && nth > 2) works(task.cwd!); return { output: role === "Quality" ? "RESULT: PASS" : "done" }; }, async (at) => {
    const id = await start(at); let mission = await at.ended(id);
    assert.equal(mission.state, "waiting_for_user"); assert.ok(mission.steps.some((step: Body) => step.reconciliation?.required)); assert.equal((await at.command("studio.report", { id })).data.work.endsWith("/project"), true);
    const before = at.tasks.length; at.alive(true);
    for (const action of ["mission.retry", "mission.replan"]) await assert.rejects(at.command(action, { id, orPlan: true }), /may still be running/, `${action} starts nothing beside a process that may be alive`);
    assert.equal(at.tasks.length, before); at.alive(false);
    await at.command("mission.retry", { id, orPlan: true }); mission = await at.ended(id);
    assert.equal(mission.state, "completed", JSON.stringify(mission.failure)); assert.ok(existsSync(join(at.path, "half.txt")), "it went on from the files that were there");
  });
});
