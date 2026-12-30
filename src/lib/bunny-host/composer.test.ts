import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseSlashAndMentions, prepareComposerPrompt } from "./composer.server.ts";
import { SkyDriveVault } from "./skydrive.server.ts";

test("parseSlashAndMentions routes slash commands and deduplicates @mentions", () => {
  const plan = parseSlashAndMentions("/plan Build auth using @file:src/auth.ts and @skydrive:notes.md @file:src/auth.ts");
  assert.equal(plan.mode, "plan");
  assert.equal(plan.slashCommand, "/plan");
  assert.equal(plan.clearRequested, false);
  assert.deepEqual(plan.mentions, ["@file:src/auth.ts", "@skydrive:notes.md"]);

  const build = parseSlashAndMentions("/task Add caching layer");
  assert.equal(build.mode, "build");
  assert.equal(build.slashCommand, "/build");
  assert.equal(build.body, "Add caching layer");

  const dive = parseSlashAndMentions("/skydive Compare local MLX vs llama.cpp");
  assert.equal(dive.mode, "skydive");
  assert.equal(dive.slashCommand, "/skydive");

  const clear = parseSlashAndMentions("/clear");
  assert.equal(clear.clearRequested, true);
  assert.equal(clear.slashCommand, "/clear");
});

test("prepareComposerPrompt resolves @project, @file, and @skydrive while enforcing strict root confinement", () => {
  const root = mkdtempSync(join(tmpdir(), "bunny-composer-"));
  const outside = mkdtempSync(join(tmpdir(), "bunny-composer-outside-"));
  try {
    const projectDir = join(root, "demo-app");
    const vaultDir = join(root, "skydrive");
    mkdirSync(join(projectDir, "src"), { recursive: true });
    writeFileSync(join(projectDir, "package.json"), JSON.stringify({ name: "demo-app", scripts: { test: "node --test" } }));
    writeFileSync(join(projectDir, "src", "index.ts"), "export const answer = 42;\n");
    writeFileSync(join(projectDir, ".env"), "SECRET=do-not-leak\n");
    writeFileSync(join(outside, "secret.txt"), "OUTSIDE_SECRET\n");
    symlinkSync(join(outside, "secret.txt"), join(projectDir, "escape.txt"));

    const skyDrive = new SkyDriveVault(vaultDir);
    skyDrive.write("brief.md", { content: "# Release Spec\nShip cleanly.\n", encoding: "utf8", actor: "test" });

    const projects = [{ id: "proj-1", name: "demo-app", path: projectDir }];

    // Valid attachments + structured build brief
    const prepared = prepareComposerPrompt({
      input: "/build Add /health endpoint using @file:src/index.ts and @skydrive:brief.md",
      projectId: "proj-1",
      extraRefs: ["@project:demo-app"],
      acceptanceCriteria: ["Returns HTTP 200 JSON", "Covered by unit test"],
      verifyCommand: "npm test",
      projects,
      skyDrive,
    });

    assert.equal(prepared.mode, "build");
    assert.equal(prepared.suggestedAction, "mission.create");
    assert.equal(prepared.attachments.length, 3);
    assert.ok(prepared.attachments.every((a) => a.ok));
    assert.match(prepared.enrichedPrompt, /export const answer = 42;/);
    assert.match(prepared.enrichedPrompt, /Release Spec/);
    assert.match(prepared.enrichedPrompt, /package\.json scripts: test/);
    assert.match(prepared.enrichedPrompt, /Acceptance Criteria:/);
    assert.match(prepared.enrichedPrompt, /`npm test`/);
    assert.equal(prepared.taskBrief?.projectId, "proj-1");
    assert.equal(prepared.taskBrief?.verifyCommand, "npm test");

    // Security confinement checks: traversal, .env, symlink escape must all be refused
    const blocked = prepareComposerPrompt({
      input: "/review @file:../outside.txt @file:.env @file:escape.txt",
      projectId: "proj-1",
      projects,
      skyDrive,
    });
    assert.equal(blocked.slashCommand, "/review");
    assert.equal(blocked.attachments.length, 3);
    assert.ok(blocked.attachments.every((a) => !a.ok));
    assert.doesNotMatch(blocked.enrichedPrompt, /SECRET|OUTSIDE_SECRET/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("a summary keeps uncertainty and does not invent urgency", () => {
  const system = (input: string) => prepareComposerPrompt({ input, projects: [] }).systemPrompt;
  assert.match(system("Summarize the meeting notes."), /Preserve uncertainty/);
  assert.doesNotMatch(system("Draft an invitation."), /Preserve uncertainty/);
});
