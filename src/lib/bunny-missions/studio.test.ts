import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { classifyRequirements } from "../orch/router-requirements.ts";
import { explicitPlan } from "./planner.server.ts";
import { DEFAULT_CONFIG } from "./store.server.ts";
import { GOAL_CHARS, kindOf, readSkill, resetSkill, saveSkill, SKILL_CHARS, SKILL_IDS, studioCheck, studioSkill, studioSkills, studioSteps, verdictOf } from "./studio.server.ts";

const place = () => { const dir = mkdtempSync(join(tmpdir(), "bunny-studio-")); return { dir, clean: () => rmSync(dir, { recursive: true, force: true }) }; };

test("every plan is accepted, builders are checked by Bunny, and no agent judges its own work", () => {
  const at = place();
  try {
    for (const kind of ["game", "software"] as const) {
      const { steps: raw } = studioSteps(at.dir, "g".repeat(GOAL_CHARS), kind, at.dir, "npm test"), steps = explicitPlan(raw, { mode: "deep", limits: DEFAULT_CONFIG.limits });
      assert.equal(steps[0]!.role, "Lead"); assert.equal(steps.at(-1)!.role, "Quality");
      for (const [index, step] of steps.entries()) {
        const reads = step.role === "Quality"; assert.equal(step.access, reads ? "read" : "write", step.role);
        if (reads) { assert.ok(step.preferences.independentOf!.length > 0); assert.ok(step.preferences.independentOf!.every((key) => steps.find((one) => one.key === key)!.role !== "Quality")); }
        assert.ok(!index || step.dependsOn.length > 0);
      }
      const built = steps.filter((step) => step.verification.length); assert.equal(built.length, 2); assert.deepEqual(built[0]!.verification[0], { ...built[0]!.verification[0], kind: "command", command: "npm", args: ["test"], expectExit: 0 });
    }
    assert.throws(() => studioSteps(at.dir, " ", "game", at.dir, "npm test"), /Say what to make/); assert.throws(() => studioSteps(at.dir, "g".repeat(GOAL_CHARS + 1), "game", at.dir, "npm test"), /at most/);
  } finally { at.clean(); }
});

test("the owner changes the words of a skill, never who does it or what it may touch", () => {
  const at = place();
  try {
    assert.deepEqual(studioSkills(at.dir).map((skill) => [skill.id, skill.own, skill.problem]), SKILL_IDS.map((id) => [id, false, null]));
    const file = studioSkills(at.dir).find((skill) => skill.id === "test")!.file;
    saveSkill(at.dir, "test", `${file}\n- Always try it in German.\n`);
    assert.ok(studioSkill(at.dir, "test").own); assert.match(String(studioSteps(at.dir, "a game", "game", at.dir, "npm test").steps[3]!.objective), /in German/);
    assert.throws(() => saveSkill(at.dir, "test", file.replace("access: read", "access: write")), /may only read/);
    assert.throws(() => saveSkill(at.dir, "test", file.replace("agent: Quality", "agent: Lead")), /belongs to Quality/);
    assert.throws(() => saveSkill(at.dir, "../test", file), /no such skill/); assert.throws(() => saveSkill(at.dir, "test", "just words"), /begins with/); assert.throws(() => saveSkill(at.dir, "test", file + "x".repeat(SKILL_CHARS)), /at most/);
    // Changed by hand, outside Bunny.
    writeFileSync(join(at.dir, "studio-skills/test.md"), file.replace("access: read", "access: write")); assert.equal(studioSkill(at.dir, "test").access, "read");
    writeFileSync(join(at.dir, "studio-skills/test.md"), "broken"); assert.match(studioSkills(at.dir).find((skill) => skill.id === "test")!.problem!, /begins with/); assert.throws(() => studioSteps(at.dir, "a game", "game", at.dir, "npm test"), /begins with/, "never silently another text");
    writeFileSync(join(at.dir, "studio-skills/test.md"), "x".repeat(1e6)); assert.match(studioSkills(at.dir).find((skill) => skill.id === "test")!.problem!, /longer than/);
    resetSkill(at.dir, "test"); mkdirSync(join(at.dir, "studio-skills/test.md")); assert.deepEqual(studioSkills(at.dir).filter((skill) => skill.problem).map((skill) => skill.id), ["test"], "one broken skill does not hide the others");
    resetSkill(at.dir, "test"); assert.equal(studioSkill(at.dir, "test").own, false);
    assert.equal(readSkill("x", file.replaceAll("\n", "\r\n")).name, "Test it");
  } finally { at.clean(); }
});

test("a goal is taken for a game only when it says so", () => {
  for (const goal of ["Make a small browser game about rabbits", "a puzzle for two", "an arcade shooter"]) assert.equal(kindOf(goal), "game", goal);
  for (const goal of ["A website for my bakery", "a command that renames photos"]) assert.equal(kindOf(goal), "software", goal);
});

test("the check is npm test only where that can be, and each plan has papers of its own", () => {
  const at = place();
  try {
    assert.equal(studioCheck(at.dir, ""), "npm test"); writeFileSync(join(at.dir, "README.md"), ""); assert.equal(studioCheck(at.dir, ""), "npm test");
    writeFileSync(join(at.dir, "main.py"), ""); assert.throws(() => studioCheck(at.dir, ""), /does not know how the tests/); assert.equal(studioCheck(at.dir, " python3 -m unittest "), "python3 -m unittest"); assert.throws(() => studioCheck(at.dir, "a | b"), /without a shell/);
    writeFileSync(join(at.dir, "package.json"), "{}"); assert.equal(studioCheck(at.dir, ""), "npm test");
    const folder = (taken?: string[]) => studioSteps(at.dir, "A Röbbit: game!", "game", at.dir, "npm test", taken).folder;
    assert.equal(folder(), "docs/studio/a-ro-bbit-game"); mkdirSync(join(at.dir, folder()), { recursive: true }); assert.equal(folder(), "docs/studio/a-ro-bbit-game-2"); assert.equal(folder([folder()]), "docs/studio/a-ro-bbit-game-3", "a plan that waits has its folder too");
    assert.ok(String(studioSteps(at.dir, "A Röbbit: game!", "game", at.dir, "npm test").steps[0]!.objective).includes(folder())); assert.throws(() => studioCheck(join(at.dir, "gone"), ""), /cannot be opened/);
  } finally { at.clean(); }
});

test("only a last line that is nothing but the result decides", () => {
  for (const [report, verdict] of [["fine\nRESULT: PASS", "PASS"], ["**RESULT: FAIL**\n\n", "FAIL"], ["`result: pass`.", "PASS"], ["RESULT: PASS\nbut one thing blocks", "NONE"], ["RESULT: PASS or RESULT: FAIL", "NONE"], ["", "NONE"], ["RESULT: FAIL\nRESULT: PASS", "NONE"], ["RESULT: FAIL\nThe line must be:\n**RESULT: PASS**", "NONE"], ["> RESULT: PASS", "NONE"], ["RESULT: PASS\nRESULT: PASS", "PASS"]] as const) assert.equal(verdictOf(report), verdict, report);
});

test("no step of a plan sounds private by Bunny's own words, and a goal that does is said at once", () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-studio-private-"));
  try {
    for (const [kind, goal] of [["game", "A small browser game that works offline"], ["software", "A page that lists my books"]] as const)
      for (const step of studioSteps(dir, goal, kind, dir, "npm test").steps) assert.notEqual(classifyRequirements({ prompt: String(step.objective) }).privacy_requirement, "local_only", `${kind}: ${String(step.objective).slice(0, 60)}`);
    for (const goal of ["A game, playable without internet", "A tool for my notes. Do not upload them"]) assert.throws(() => studioSteps(dir, goal, "game", dir, "npm test"), /nothing may leave this computer/);
    const own = studioSkills(dir).find((one) => one.id === "test")!; saveSkill(dir, "test", `${own.file}\n- No password is in a file.\n`); assert.throws(() => studioSteps(dir, "A game", "game", dir, "npm test"), /the skill .* nothing may leave/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
