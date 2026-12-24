import test from "node:test";
import assert from "node:assert/strict";
import {
  ORB_DEFAULT_LABEL,
  orbStateForTaskPhase,
  resolveOrbPreset,
  STATE_TO_MODE,
  type OrbState,
} from "./thinking-orb-model.ts";

test("thinking-orb maps all six semantic states to distinct modes and labels", () => {
  const states: OrbState[] = ["working", "searching", "solving", "listening", "composing", "shaping"];
  assert.equal(STATE_TO_MODE.working, "orbits");
  assert.equal(STATE_TO_MODE.searching, "globe");
  assert.equal(STATE_TO_MODE.solving, "rubik");
  assert.equal(STATE_TO_MODE.listening, "wave");
  assert.equal(STATE_TO_MODE.composing, "ribbon");
  assert.equal(STATE_TO_MODE.shaping, "morph");
  for (const state of states) {
    assert.ok(ORB_DEFAULT_LABEL[state].length > 0);
    const p20 = resolveOrbPreset(state, 20);
    const p64 = resolveOrbPreset(state, 64);
    assert.equal(p20.mode, STATE_TO_MODE[state]);
    assert.equal(p64.mode, STATE_TO_MODE[state]);
    assert.ok(p64.dotCount > p20.dotCount, `64px ${state} preset has higher density than 20px`);
    assert.ok(p64.dotRadius > p20.dotRadius, `64px ${state} preset has larger dot radius than 20px`);
  }
});

test("orbStateForTaskPhase maps real phases truthfully and returns null for terminal or idle states", () => {
  assert.equal(orbStateForTaskPhase("routing"), "solving");
  assert.equal(orbStateForTaskPhase("PLANNING"), "solving");
  assert.equal(orbStateForTaskPhase("searching"), "searching");
  assert.equal(orbStateForTaskPhase("listening"), "listening");
  assert.equal(orbStateForTaskPhase("composing"), "composing");
  assert.equal(orbStateForTaskPhase("speaking"), "composing");
  assert.equal(orbStateForTaskPhase("coding"), "shaping");
  assert.equal(orbStateForTaskPhase("running"), "working");
  assert.equal(orbStateForTaskPhase("idle"), null);
  assert.equal(orbStateForTaskPhase("completed"), null);
  assert.equal(orbStateForTaskPhase("failed"), null);
  assert.equal(orbStateForTaskPhase("waiting_for_approval"), null);
  assert.equal(orbStateForTaskPhase(null), null);
});
