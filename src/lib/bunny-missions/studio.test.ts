import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { explicitPlan } from "./planner.server.ts";
import { DEFAULT_CONFIG } from "./store.server.ts";
import { GOAL_CHARS, kindOf, readSkill, resetSkill, saveSkill, SKILL_CHARS, SKILL_IDS, studioSkill, studioSkills, studioSteps } from "./studio.server.ts";

const place = () => { const dir = mkdtempSync(join(tmpdir(), "bunny-studio-")); return { dir, clean: () => rmSync(dir, { recursive: true, force: true }) }; };

test("every plan is accepted, builders are checked by Bunny, and no agent judges its own work", () => {
  const at = place();
  try {
    for (const kind of ["game", "software"] as const) {
      const raw = studioSteps(at.dir, "g".repeat(GOAL_CHARS), kind), steps = explicitPlan(raw, { mode: "deep", limits: DEFAULT_CONFIG.limits });
      assert.equal(steps[0]!.role, "Lead"); assert.equal(steps.at(-1)!.role, "Quality");
      for (const [index, step] of steps.entries()) {
        const reads = step.role === "Quality"; assert.equal(step.access, reads ? "read" : "write", step.role);
        if (reads) { assert.ok(step.preferences.independentOf!.length > 0); assert.ok(step.preferences.independentOf!.every((key) => steps.find((one) => one.key === key)!.role !== "Quality")); }
        assert.ok(!index || step.dependsOn.length > 0);
      }
      const built = steps.filter((step) => step.verification.length); assert.equal(built.length, 2); assert.deepEqual(built[0]!.verification[0], { ...built[0]!.verification[0], kind: "command", command: "npm", args: ["test"], expectExit: 0 });
    }
    assert.throws(() => studioSteps(at.dir, " ", "game"), /Say what to make/); assert.throws(() => studioSteps(at.dir, "g".repeat(GOAL_CHARS + 1), "game"), /at most/);
  } finally { at.clean(); }
});

test("the owner changes the words of a skill, never who does it or what it may touch", () => {
  const at = place();
  try {
    assert.deepEqual(studioSkills(at.dir).map((skill) => [skill.id, skill.own, skill.problem]), SKILL_IDS.map((id) => [id, false, null]));
    const file = studioSkills(at.dir).find((skill) => skill.id === "test")!.file;
    saveSkill(at.dir, "test", `${file}\n- Always try it in German.\n`);
    assert.ok(studioSkill(at.dir, "test").own); assert.match(String(studioSteps(at.dir, "a game", "game")[3]!.objective), /in German/);
    assert.throws(() => saveSkill(at.dir, "test", file.replace("access: read", "access: write")), /may only read/);
    assert.throws(() => saveSkill(at.dir, "test", file.replace("agent: Quality", "agent: Lead")), /belongs to Quality/);
    assert.throws(() => saveSkill(at.dir, "../test", file), /no such skill/); assert.throws(() => saveSkill(at.dir, "test", "just words"), /begins with/); assert.throws(() => saveSkill(at.dir, "test", file + "x".repeat(SKILL_CHARS)), /at most/);
    // Changed by hand, outside Bunny.
    writeFileSync(join(at.dir, "studio-skills/test.md"), file.replace("access: read", "access: write")); assert.equal(studioSkill(at.dir, "test").access, "read");
    writeFileSync(join(at.dir, "studio-skills/test.md"), "broken"); assert.match(studioSkills(at.dir).find((skill) => skill.id === "test")!.problem!, /begins with/); assert.throws(() => studioSteps(at.dir, "a game", "game"), /begins with/, "never silently another text");
    resetSkill(at.dir, "test"); assert.equal(studioSkill(at.dir, "test").own, false);
    assert.equal(readSkill("x", file.replaceAll("\n", "\r\n")).name, "Test it");
  } finally { at.clean(); }
});

test("a goal is taken for a game only when it says so", () => {
  for (const goal of ["Make a small browser game about rabbits", "a puzzle for two", "an arcade shooter"]) assert.equal(kindOf(goal), "game", goal);
  for (const goal of ["A website for my bakery", "a command that renames photos"]) assert.equal(kindOf(goal), "software", goal);
});
