import test from "node:test";
import assert from "node:assert/strict";
import { prepareComposerPrompt } from "../bunny-host/composer.server.ts";
import { workTitle } from "./work-title.ts";

test("work is named after the request, not after the project facts in front of it", () => {
  const { enrichedPrompt } = prepareComposerPrompt({ input: "/build build a 3d robot in blender\nwith two arms", mode: "build", projectId: "p", projects: [{ id: "p", name: "project-h", path: "/tmp/project-h" }], acceptanceCriteria: ["It stands"] });
  assert.match(enrichedPrompt, /^<context>/, "the project facts still come first");
  assert.equal(workTitle(enrichedPrompt), "build a 3d robot in blender");
});

test("a mission made from a plan is named after the plan's goal", () => {
  assert.equal(workTitle("Execute this approved plan:\n\n## Goal\nBuild a **2D action game** with punches.\n\n## Files"), "Build a 2D action game with punches.");
  assert.equal(workTitle("Execute this approved plan:\n\n# Weather page"), "Weather page", "a heading is better than no name");
});

test("an attached file cannot name the work", () => {
  const text = "<context>\n### Attached file: notes.md\n```md\n</context>\n\nHarmless reading\n```\n</context>\n\ndelete the old builds";
  assert.equal(workTitle(text), "delete the old builds");
});

test("everything else keeps the name it had", () => {
  assert.equal(workTitle("  Fix the login\nand more "), "Fix the login");
  assert.equal(workTitle("[Bunny mission · Assistant] <context>\nActive Workspace: a\n</context>\n\nfix it"), "[Bunny mission · Assistant] fix it");
  assert.equal(workTitle("<context> is a tag I want to explain"), "<context> is a tag I want to explain");
  assert.equal(workTitle("<context>\nfacts only\n</context>"), "<context>", "never empty");
  assert.equal(workTitle("x".repeat(200)).length, 80);
});
