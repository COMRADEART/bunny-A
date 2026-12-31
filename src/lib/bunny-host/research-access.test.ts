import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import { type ClaudeAdapter, claudeLaunchArgs, defaultAdapters } from "./adapters.server.ts";
import { validateSubmit } from "./http-io.server.ts";
import { hostWithModels } from "./host-with-models.fixture.ts";
import type { OrchTask } from "../orch/types.ts";

const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

test("a web run of Claude is offered searching and reading pages, and nothing else", () => {
  const args = claudeLaunchArgs({ executionScope: { access: "read" }, tools: "web" } as OrchTask, "s");
  assert.equal(after(args, "--tools"), "WebSearch,WebFetch");
  assert.equal(after(args, "--allowedTools"), "WebSearch,WebFetch");
  assert.equal(after(args, "--permission-mode"), "dontAsk");
  for (const flag of ["--restricted", "--safe-mode", "--strict-mcp-config", "--system-prompt"]) assert.ok(args.includes(flag), flag);
  assert.doesNotMatch(args.filter((_, i) => args[i - 1] !== "--disallowedTools").join(" "), /\b(?:Read|Write|Edit|Bash|PowerShell)\b/);
});

test("the run that writes the answer has no tools at all", () => {
  const args = claudeLaunchArgs({ executionScope: { access: "read" }, tools: "none" } as OrchTask, "s");
  assert.equal(after(args, "--tools"), "");
  assert.ok(!args.includes("--allowedTools"));
  assert.ok(args.includes("--restricted"));
});

test("every other run of Claude stays without web access", () => {
  for (const access of ["read", "write"] as const) assert.doesNotMatch(claudeLaunchArgs({ executionScope: { access } } as OrchTask, "s").join(" "), /Web(?:Search|Fetch)/);
  assert.doesNotMatch(claudeLaunchArgs({} as OrchTask, "s").join(" "), /Web(?:Search|Fetch)/);
});

test("other agents refuse such a run instead of starting it with their own tools", () => {
  for (const adapter of defaultAdapters().filter((one) => ["codex", "cline", "ollama"].includes(one.id)))
    for (const tools of ["web", "none"] as const)
      assert.throws(() => adapter.launch({ tools, executionScope: { access: "read" }, prompt: "x" } as OrchTask, {} as Parameters<ClaudeAdapter["launch"]>[1]), /only Claude/i, adapter.id);
});

test("nobody can ask for web access from outside", async () => {
  assert.ok(!("tools" in validateSubmit({ prompt: "x", mode: "fast", tools: "web" })));
  const h = await hostWithModels(() => ({}));
  try {
    const { task } = await h.ok("submit", { prompt: "Look this up", mode: "fast", override: "claude", tools: "web", executionScope: { access: "read" } });
    assert.equal(task.tools, undefined);
  } finally { await h.close(); }
});

test("a web task goes to Claude, reads only, in an empty folder that says nothing about the owner", async () => {
  const h = await hostWithModels(() => ({}));
  try {
    const task = h.manager.submit({ prompt: "Use codex for this: which database works offline?", mode: "balanced", tools: "web" });
    assert.equal(task.tools, "web");
    assert.equal(task.provider, "claude");
    assert.deepEqual(task.executionScope, { access: "read" });
    assert.equal(task.projectId, null);
    assert.equal(task.memory, undefined);
    assert.deepEqual(readdirSync(task.cwd!), []);
    assert.doesNotMatch(task.cwd!, new RegExp(`${process.env.USER || "nobody-at-all"}|project`, "i"));
    assert.throws(() => h.manager.submit({ prompt: "x", mode: "fast", tools: "web", override: "codex" }), /only Claude/i);
    assert.throws(() => h.manager.submit({ prompt: "x", mode: "fast", tools: "web", projectId: "p" }), /no project/i);
    h.manager.approve(task.id);
    const run = await h.until("Claude starts", () => h.launched.find((one) => one.task.id === task.id));
    assert.equal(run.task.tools, "web");
    assert.equal(run.task.prompt, task.prompt, "nothing is added from the memory");
  } finally { await h.close(); }
});
