import test from "node:test";
import assert from "node:assert/strict";
import { HostDatabase } from "../bunny-host/persistence.server.ts";
import { MissionStore } from "./store.server.ts";
import { eventMatches, TriggerEngine, validateTrigger } from "./triggers.server.ts";
import type { HostEvent } from "../bunny-host/contracts.ts";
import type { Trigger } from "./types.ts";

const MINUTE = 60_000, NOON = Date.UTC(2026, 11, 25, 12);
const notify = { kind: "notify", title: "Look" };
const event = (type: string, detail = "") => ({ type, detail, sequence: 7 }) as HostEvent;
function rig(act: (trigger: Trigger, cause: string) => Promise<void> = async () => {}) {
  const log: string[] = [], ran: string[] = [], store = new MissionStore(new HostDatabase(":memory:"));
  const engine = new TriggerEngine(store, (type, detail) => log.push(`${type} ${detail}`), async (trigger, cause) => { ran.push(trigger.name); await act(trigger, cause); });
  const add = (name: string, input: Record<string, unknown> = {}) => engine.setEnabled(engine.create({ name, source: "mission_event", condition: { eventType: "mission.failed" }, action: notify, ...input }, "owner").id, true, "owner");
  /** What happens in `minutes`, looked at every half minute as the Host does. */
  const pass = async (minutes: number) => { const times: number[] = []; for (let at = 0; at <= minutes * MINUTE; at += 30_000) { const before = ran.length; await engine.tick(true, NOON + at); if (ran.length > before) times.push(at / MINUTE); } return times; };
  return { engine, store, log, ran, add, pass };
}

test("triggers: a new one is off, and nothing runs while automation is off as a whole", async () => {
  const r = rig();
  const made = r.engine.create({ name: "Failed", source: "mission_event", condition: { eventType: "mission.failed" }, action: notify, enabled: true, requiresApproval: false }, "owner");
  assert.deepEqual([made.enabled, made.requiresApproval], [false, true], "asking for more changes nothing");
  await r.engine.onEvent(event("mission.failed"), true);
  r.engine.setEnabled(made.id, true, "owner");
  await r.engine.onEvent(event("mission.failed"), false);
  assert.deepEqual(r.ran, []);
  await r.engine.onEvent(event("mission.failed"), true);
  assert.deepEqual(r.ran, ["Failed"]);
});

test("triggers: what cannot work or is not allowed is refused", () => {
  const base = { name: "x", source: "schedule", condition: { intervalMs: 5 * MINUTE }, action: notify };
  assert.ok(validateTrigger(base, "owner"));
  for (const change of [{ name: " " }, { source: "email" }, { source: "nothing" }, { condition: { intervalMs: 1_000 } }, { condition: { intervalMs: 8 * 24 * 60 * MINUTE } }, { condition: {} }, { action: { kind: "run_command", command: "ls" } }, { action: { kind: "create_mission_draft", objective: "a", mode: "wild" } }, { source: "mission_event", condition: { eventType: "DROP TABLE" } }])
    assert.throws(() => validateTrigger({ ...base, ...change }, "owner"), Error, JSON.stringify(change));
});

test("triggers: an event only reaches the ones made for its kind", () => {
  const made = (source: string, eventType: string, contains?: string) => validateTrigger({ name: "x", source, condition: { eventType, contains }, action: notify }, "owner");
  assert.ok(eventMatches(made("mission_event", "mission.*"), event("mission.failed")));
  assert.ok(!eventMatches(made("mission_event", "mission.failed"), event("mission.failed_later")));
  assert.ok(!eventMatches(made("system_event", "mission.*"), event("mission.failed")));
  assert.ok(!eventMatches(made("mission_event", "mission.failed", "Shop"), event("mission.failed", "Garden")));
  assert.ok(eventMatches(made("mission_event", "mission.failed", "Shop"), event("mission.failed", "The Shop page")));
});

test("triggers: a schedule runs as often as it says", async () => {
  for (const [every, wanted] of [[5, [0, 5, 10, 15, 20, 25, 30]], [15, [0, 15, 30]], [60, [0]]] as const) {
    const r = rig();
    r.add("s", { source: "schedule", condition: { intervalMs: every * MINUTE } });
    assert.deepEqual(await r.pass(30), wanted, `every ${every} minutes`);
  }
});

test("triggers: a limit holds, and is written down once, not every half minute", async () => {
  const r = rig();
  r.add("s", { source: "schedule", condition: { intervalMs: MINUTE }, rateLimit: { minIntervalMs: 10 * MINUTE, maxPerHour: 2 } });
  assert.deepEqual(await r.pass(59), [0, 10]);
  assert.equal(r.log.filter((line) => line.startsWith("trigger.suppressed")).length, 2, "once after each run");
});

test("triggers: one switched off or deleted while another runs stays that way", async () => {
  const r = rig(async (trigger) => { if (trigger.name === "first") { r.engine.setEnabled(off.id, false, "owner"); r.engine.remove(gone.id, "owner"); } });
  r.add("first");
  const off = r.add("off"), gone = r.add("gone");
  await r.engine.onEvent(event("mission.failed"), true);
  assert.deepEqual(r.ran, ["first"]);
  assert.deepEqual(r.store.triggers().map((item) => `${item.name}:${item.enabled}`), ["first:true", "off:false"]);
});

test("triggers: two events at once run it once", async () => {
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  const r = rig((trigger) => trigger.name === "slow" ? held : Promise.resolve());
  r.add("slow"); r.add("second");
  const one = r.engine.onEvent(event("mission.failed"), true), two = r.engine.onEvent(event("mission.failed"), true);
  await two; go(); await one;
  assert.deepEqual(r.ran.sort(), ["second", "slow"]);
});

test("triggers: one that fails is written down and does not stop the next", async () => {
  const r = rig(async (trigger) => { if (trigger.name === "bad") throw new Error("no"); });
  r.add("bad"); r.add("good");
  await r.engine.onEvent(event("mission.failed"), true);
  assert.deepEqual(r.ran, ["bad", "good"]);
  assert.ok(r.log.some((line) => line.startsWith("trigger.failed bad")));
});
