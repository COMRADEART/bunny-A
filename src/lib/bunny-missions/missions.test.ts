import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HostDatabase } from "../bunny-host/persistence.server.ts";
import { ModelCapabilityRegistry } from "../bunny-host/model-capability.server.ts";
import { TaskManager } from "../bunny-host/manager.server.ts";
import { providerBase, codexLaunchArgs, claudeLaunchArgs } from "../bunny-host/adapters.server.ts";
import { runsLocally } from "../bunny-host/router.ts";
import type { AdapterHooks, AdapterResult, ProviderAdapter } from "../bunny-host/contracts.ts";
import type { OrchTask, ProviderId, ProviderLive } from "../orch/types.ts";
import { MissionManager } from "./manager.server.ts";
import { MissionStore } from "./store.server.ts";
import { blockedBy, canMissionTransition, canStepTransition, assertMissionTransition, holdsPlace, missionProgress, readySteps, retryVerdict, validateGraph, classifyTaskFailure } from "./machine.ts";
import { decide, envelopeFrom, scopeFor, scopeViolation, taskViolation } from "./authorization.server.ts";
import { deterministicPlan, explicitPlan, ownerCheck, planMission, withOwnerCheck } from "./planner.server.ts";
import { DEFAULT_CONFIG, redact } from "./store.server.ts";
import { WorkspaceCoordinator } from "./workspace.server.ts";
import { agentPrompt } from "./context.ts";
import { missionCommand } from "./commands.server.ts";
import { BUILTIN_SKILLS } from "./skills.server.ts";
import type { CapabilityAdapter } from "./capabilities/bus.server.ts";
import { FilesystemCapability, NotificationsCapability, TerminalCapability } from "./capabilities/local.server.ts";
import { communicationConnectors } from "./capabilities/connectors.server.ts";
import type { ActionManifest, Mission, MissionStep, PermissionRequest } from "./types.ts";
import { simulatedCodexProfile } from "../bunny-host/testing/codex.test.ts";
import { emptyCodexCompatibility } from "../bunny-host/codex-compatibility.server.ts";

function ready(id: ProviderId): ProviderLive {
  return { ...providerBase(id), installed: true, authenticated: true, availability: "ready", capabilities: id === "ollama" ? ["text"] : ["filesystem", "terminal", "text"], current_model: id === "ollama" ? "test-local" : null, ...(id === "codex" ? { securityCompatibility: simulatedCodexProfile() } : {}) };
}
type Launched = { task: OrchTask; finish: (result: AdapterResult) => void; hooks: AdapterHooks; stopped: boolean };
function fakeAdapter(id: ProviderId, launched: Launched[]): ProviderAdapter {
  return { id, detect: async () => ready(id), launch: (task, hooks) => {
    let finish!: (result: AdapterResult) => void; const done = new Promise<AdapterResult>((resolve) => (finish = resolve));
    const session: Launched = { task, finish, hooks, stopped: false }; launched.push(session);
    return { done, stop: async () => { session.stopped = true; finish({ ok: false, output: "", stopped: true }); } };
  } };
}
const until = async (check: () => boolean, label: string, timeout = 4000) => {
  const start = Date.now();
  while (!check()) { if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${label}`); await new Promise((r) => setTimeout(r, 10)); }
};
async function setup(options: { providers?: ProviderId[]; adapters?: (dir: string) => CapabilityAdapter[]; enabled?: boolean; dir?: string; root?: string } = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "bunny-missions-"));
  const root = options.root ?? join(dir, "project"); mkdirSync(root, { recursive: true });
  const db = new HostDatabase(join(dir, "host.sqlite"));
  const launched: Launched[] = [];
  // M-A-3 T3 legacy-parity: these mission fixtures predate model-routing facts; probing nothing
  // keeps the pre-T3 provider-level behavior byte-identical (T3 paths have their own fixtures).
  const factLess = new ModelCapabilityRegistry(db, { availableProviders: () => [] });
  const tasks = new TaskManager(db, root, (options.providers ?? ["claude"]).map((id) => fakeAdapter(id, launched)), { modelRegistry: factLess });
  await tasks.discover();
  const notifications: string[] = [];
  const adapters = options.adapters?.(dir) ?? [new FilesystemCapability(), new TerminalCapability(), new NotificationsCapability((title) => notifications.push(title)), ...communicationConnectors()];
  const missions = new MissionManager(tasks, { dataDirectory: dir, adapters });
  if (options.enabled !== false) missions.configure({ enabled: true }, "test");
  await missions.bus.refreshHealth();
  const cleanup = async () => { await missions.close(); try { db.close(); } catch { /* already closed */ } rmSync(dir, { recursive: true, force: true }); };
  return { dir, root, db, tasks, missions, launched, notifications, cleanup };
}
const model = (role: string, objective: string, dependsOn: number[] = [], extra: Record<string, unknown> = {}) => ({ role, objective, dependsOn, executor: { kind: "model" }, ...extra });

// ── state machine / DAG ──────────────────────────────────────────────────────
test("mission and step state machines reject impossible transitions", () => {
  assert.ok(canMissionTransition("draft", "planning"));
  assert.ok(canMissionTransition("waiting_for_approval", "ready"));
  assert.ok(!canMissionTransition("draft", "running"), "a draft cannot run without planning and approval");
  assert.ok(!canMissionTransition("waiting_for_approval", "running"), "approval must pass through ready");
  assert.ok(!canMissionTransition("completed", "running"));
  assert.ok(!canMissionTransition("stopped", "ready"));
  assert.throws(() => assertMissionTransition("planning", "completed"), /Invalid mission transition/);
  assert.ok(canStepTransition("pending", "ready"));
  assert.ok(!canStepTransition("pending", "running"), "a step cannot skip readiness");
  assert.ok(!canStepTransition("completed", "ready"));
  assert.ok(canStepTransition("failed", "ready"), "explicit retry re-arms a failed step");
});
test("graph validation rejects cycles, unknown dependencies and oversize plans", () => {
  const limits = { maxSteps: 3 };
  assert.equal(validateGraph([{ id: "a", dependsOn: [] }, { id: "b", dependsOn: ["a"] }], limits), null);
  assert.match(validateGraph([{ id: "a", dependsOn: ["b"] }, { id: "b", dependsOn: ["a"] }], limits)!, /cycle/);
  assert.match(validateGraph([{ id: "a", dependsOn: ["zz"] }], limits)!, /unknown/);
  assert.match(validateGraph([{ id: "a", dependsOn: ["a"] }], limits)!, /itself/);
  assert.match(validateGraph(["a", "b", "c", "d"].map((id) => ({ id, dependsOn: [] })), limits)!, /limit is 3/);
  assert.match(validateGraph([], limits)!, /at least one/);
});
const step = (id: string, state: MissionStep["state"], dependsOn: string[] = [], weight: number | null = null) => ({ id, state, dependsOn, weight }) as MissionStep;
test("dependency scheduling: only steps whose dependencies completed are ready; independent steps are ready together", () => {
  const steps = [step("a", "pending"), step("b", "pending"), step("c", "pending", ["a", "b"])];
  assert.deepEqual(readySteps(steps).map((s) => s.id), ["a", "b"], "independent steps are ready in parallel");
  assert.deepEqual(readySteps([step("a", "completed"), step("b", "running"), step("c", "pending", ["a", "b"])]).map((s) => s.id), []);
  assert.deepEqual(readySteps([step("a", "completed"), step("b", "skipped"), step("c", "pending", ["a", "b"])]).map((s) => s.id), ["c"]);
  assert.deepEqual(blockedBy([step("a", "failed"), step("b", "pending", ["a"]), step("c", "pending", ["b"]), step("d", "pending")], "a").sort(), ["b", "c"]);
});
test("progress is derived from graph state only, weighted only when every step has a weight", () => {
  const plain = missionProgress([step("a", "completed"), step("b", "running"), step("c", "pending"), step("d", "failed")]);
  assert.deepEqual(plain, { kind: "steps", completed: 1, total: 4, failed: 1, running: 1 });
  const again = missionProgress([step("a", "completed"), step("b", "running"), step("c", "pending"), step("d", "failed")]);
  assert.deepEqual(again, plain, "the same graph state yields the same progress regardless of elapsed time");
  assert.equal(missionProgress([step("a", "completed", [], 3), step("b", "pending", [], 1)]).kind, "weighted");
  assert.equal(missionProgress([step("a", "completed", [], 3), step("b", "pending", [], null)]).kind, "steps", "partial weights are not invented");
  const weighted = missionProgress([step("a", "completed", [], 3), step("b", "running", [], 1)]);
  assert.ok(weighted.kind === "weighted" && weighted.completedWeight === 3 && weighted.totalWeight === 4);
});
test("retry policy is category-specific and bounded", () => {
  assert.equal(retryVerdict("user_stopped", 1, 5, 0, 10).retry, false);
  assert.equal(retryVerdict("permission_required", 1, 5, 0, 10).waitForUser, true);
  assert.equal(retryVerdict("host_restart", 1, 5, 0, 10).retry, false, "a dead stream is never auto-resumed");
  assert.deepEqual([retryVerdict("provider_rate_limited", 1, 2, 0, 10).retry, retryVerdict("provider_rate_limited", 1, 2, 0, 10).reroute], [true, true]);
  assert.equal(retryVerdict("verification_failed", 2, 2, 0, 10).retry, true);
  assert.equal(retryVerdict("verification_failed", 3, 2, 0, 10).retry, false, "per-step limit");
  assert.equal(retryVerdict("provider_failed", 1, 2, 10, 10).retry, false, "mission-wide limit");
  assert.equal(retryVerdict("dependency_failed", 1, 5, 0, 10).retry, false);
  assert.equal(classifyTaskFailure("Host process restarted; this adapter cannot reattach", "failed"), "host_restart");
  assert.equal(classifyTaskFailure("Runtime limit reached.", "stopped"), "timeout");
  assert.equal(classifyTaskFailure("HTTP 429 rate limit", "failed"), "provider_rate_limited");
});

// ── authorization ────────────────────────────────────────────────────────────
const manifest = (id: string, risk: ActionManifest["risk"], extra: Partial<ActionManifest> = {}): ActionManifest => ({ id, description: "", risk, inputs: [], outputs: "", evidence: "", timeoutMs: 1000, implemented: true, ...extra });
test("permission decisions: envelope scope, always-ask classes, grants and hard approvals", () => {
  const root = mkdtempSync(join(tmpdir(), "bunny-auth-"));
  try {
    const request = scopeFor([{ executor: { kind: "capability", action: "terminal.exec", params: { command: "npm", args: ["test"] } }, requiredCapabilities: ["filesystem.write"], verification: [], scope: { root, access: "write", isolation: "shared" }, providerConstraints: {} }], root, "balanced");
    const envelope = envelopeFrom(request, "m1", "workstation", 3_600_000);
    const ctx = { envelope, missionId: "m1", grants: [] };
    assert.equal(decide(manifest("filesystem.write", "WRITE"), { path: join(root, "a.txt") }, ctx).decision, "allow");
    assert.equal(decide(manifest("filesystem.write", "WRITE"), { path: join(tmpdir(), "outside.txt") }, ctx).decision, "ask", "outside the approved root asks");
    assert.equal(decide(manifest("terminal.exec", "EXECUTE"), { command: "npm", args: ["test"], cwd: root }, ctx).decision, "allow");
    assert.equal(decide(manifest("terminal.exec", "EXECUTE"), { command: "python", args: [] }, ctx).decision, "ask", "command not in the approved list");
    assert.equal(decide(manifest("filesystem.delete", "DESTRUCTIVE"), { path: join(root, "a.txt") }, ctx).decision, "ask", "destructive always asks");
    assert.equal(decide(manifest("browser.navigate", "READ"), { url: "https://example.com" }, ctx).decision, "ask", "browser was not part of the approved scope");
    assert.equal(decide(manifest("phone.start_call", "EXTERNAL_SIDE_EFFECT", { hardApproval: true }), {}, { ...ctx, grants: [{ action: "phone.*", scope: "global", policy: "always_allow" }] }).decision, "ask", "hard approval survives an always-allow grant");
    assert.equal(decide(manifest("filesystem.write", "WRITE"), { path: join(root, "a.txt") }, { ...ctx, grants: [{ action: "filesystem.*", scope: "global", policy: "never_allow" }] }).decision, "deny");
    assert.equal(decide(manifest("filesystem.write", "WRITE"), { path: join(root, "a.txt") }, { ...ctx, grants: [{ action: "filesystem.write", scope: "mission:m1", policy: "read_only" }] }).decision, "deny");
    assert.equal(decide(manifest("filesystem.write", "WRITE"), { path: join(root, "a.txt") }, { ...ctx, grants: [{ action: "filesystem.write", scope: "global", policy: "ask_every_time" }] }).decision, "ask");
    assert.equal(decide(manifest("x.y", "READ", { implemented: false }), {}, ctx).decision, "deny", "contract-only actions never run");
    assert.equal(decide(manifest("filesystem.write", "WRITE"), { path: join(root, "a.txt") }, { ...ctx, envelope: { ...envelope, revokedAt: Date.now() } }).decision, "deny");
    assert.equal(decide(manifest("filesystem.write", "WRITE"), { path: join(root, "a.txt") }, { ...ctx, envelope: { ...envelope, expiresAt: Date.now() - 1 } }).decision, "ask");
    assert.equal(decide(manifest("filesystem.write", "WRITE"), { path: "x" }, { envelope: null, missionId: null, grants: [] }).decision, "ask", "no envelope, no silent execution");
    assert.equal(decide(manifest("computer.capture", "READ", { sensitive: true }), {}, { envelope: null, missionId: null, grants: [], direct: { confirmed: false } }).decision, "ask", "privacy-sensitive direct actions need confirmation");
    assert.match(scopeViolation("git.merge", {}, envelope)!, /merge was not approved/);
    assert.match(taskViolation({ provider: "claude", cwd: root, decision: { recommended_provider: "claude" } }, envelope, false, 0)!, /provider execution was not approved/, "a capability-only mission cannot launch agents");
    const agents = { ...envelope, providers: { ...envelope.providers, execution: true } };
    assert.equal(taskViolation({ provider: "claude", cwd: root, decision: { recommended_provider: "claude" } }, agents, false, 0), null);
    assert.match(taskViolation({ provider: "claude", cwd: root, decision: { recommended_provider: "claude" } }, { ...agents, providers: { ...agents.providers, localOnly: true } }, false, 0)!, /local-only/);
    assert.match(taskViolation({ provider: "claude", cwd: root, decision: { recommended_provider: "claude" } }, agents, false, envelope.budget.maxExternalModelCalls)!, /budget/);
    assert.match(taskViolation({ provider: "claude", cwd: tmpdir(), decision: { recommended_provider: "claude" } }, agents, false, 0)!, /outside the approved project roots/);
    assert.equal(decide(manifest("filesystem.write", "WRITE"), { path: "relative.txt" }, { ...ctx, base: root }).decision, "allow", "relative paths resolve in the step's folder");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test("records redact secrets and private typed text", () => {
  assert.deepEqual(redact({ apiKey: "sk-123", nested: { password: "p", ok: 1 }, list: [{ token: "t" }] }), { apiKey: "[redacted]", nested: { password: "[redacted]", ok: 1 }, list: [{ token: "[redacted]" }] });
});

// ── planner ──────────────────────────────────────────────────────────────────
test("planner chooses the smallest competent graph and stays bounded", () => {
  const root = mkdtempSync(join(tmpdir(), "bunny-plan-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
  const base = { root, localOnly: false, available: () => true, limits: DEFAULT_CONFIG.limits };
  try {
    const tests = planMission({ ...base, objective: "Run the tests", mode: "balanced" });
    assert.equal(tests.steps.length, 1); assert.equal(tests.steps[0].executor.kind, "skill", "a known command needs no model");
    assert.equal(deterministicPlan("run tests and then build the project")!.length, 2);
    assert.deepEqual(deterministicPlan("run tests and then build the project")![1].dependsOn, ["s1"]);
    assert.equal(planMission({ ...base, objective: "Rename a variable in utils.ts", mode: "fast" }).steps.length, 1, "simple request: one step");
    assert.equal(planMission({ ...base, objective: "Draft a CONTRIBUTING guide for this project", mode: "fast" }).steps[0].access, "write", "a named file is a write");
    assert.equal(planMission({ ...base, objective: "Explain how the router scores providers", mode: "fast" }).steps[0].access, "read");
    for (const objective of ["build it in this folder", "Build this for me", "create a game on ghost riders", "CAN BUILD IT", "Build me a game", "make a game about venom", "Why is it slow? Build it again.", "Don't ask me questions, just build it", "Here is what I want: build me a game", "When you are ready, build it", "Build me a game where players make a choice", "make a small game that does not make noise", "make a super cool 3d car racing game", "can u build it"]) assert.equal(planMission({ ...base, objective, mode: "fast" }).steps[0].access, "write", objective);
    for (const objective of ["Why did the build fail?", "Explain how to build it", "How would I build this?", "how should I build this", "How can we build it?", "What did it take to build this?", "How long does it take to build this?", "what tools are needed to build it", "explain how you build it", "don't build it yet, just plan", "Does it make a difference?", "make a summary of this file", "make a plan for the app", "make a note about the server", "make a list of my files", "is it hard to make a game?", "is it possible to build this?", "should we build this?", "Before you build it, tell me the risks"]) assert.equal(planMission({ ...base, objective, mode: "fast" }).steps[0].access, "read", objective);
    // Building something takes longer than answering: ten minutes ended real work in the middle.
    for (const mode of ["fast", "balanced", "deep"] as const) for (const one of planMission({ ...base, objective: "Implement a small browser game with three levels", mode }).steps) if (one.executor.kind === "model" && one.access === "write") assert.equal(one.timeoutMs, 60 * 60_000, mode);
    assert.equal(planMission({ ...base, objective: "Explain how the router scores providers", mode: "fast" }).steps[0].timeoutMs, 10 * 60_000);
    const medium = planMission({ ...base, objective: "Implement input validation for the signup API handler and update the related form code, error messages and request helpers", mode: "balanced" });
    assert.ok(medium.steps.length >= 2 && medium.steps.length <= 3);
    assert.equal(medium.steps.filter((s) => s.access === "write").length, 1, "one writer");
    const complex = planMission({ ...base, objective: "Refactor the repository architecture for the distributed test harness migration across the codebase", mode: "deep" });
    assert.equal(complex.complexity, "complex");
    assert.ok(complex.steps.length <= DEFAULT_CONFIG.limits.maxSteps);
    assert.ok(complex.steps.some((s) => s.role === "Reviewer" && s.preferences.independentOf?.length), "deep coding gets an independent reviewer");
    const parallel = complex.steps.filter((s) => !s.dependsOn.length);
    assert.ok(parallel.length >= 2 && parallel.every((s) => s.access === "read"), "parallel steps are read-only");
    assert.ok(planMission({ ...base, available: (a) => !a.startsWith("terminal"), objective: "Run the tests", mode: "fast" }).steps.every((s) => s.executor.kind === "model"), "unavailable capability falls back to an agent");
    assert.throws(() => explicitPlan([model("A", "x", [1]), model("B", "y", [0])], { mode: "fast", limits: DEFAULT_CONFIG.limits }), /cycle/);
    assert.throws(() => explicitPlan(Array.from({ length: 13 }, (_, i) => model(`R${i}`, "x")), { mode: "fast", limits: DEFAULT_CONFIG.limits }), /limit is 12/);
    assert.throws(() => explicitPlan([{ role: "A; rm -rf", objective: "x" }], { mode: "fast", limits: DEFAULT_CONFIG.limits }), /plain role/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test("agent context carries only dependency summaries and references, never another agent's transcript", () => {
  const prompt = agentPrompt({ mission: { objective: "Ship docs", mode: "balanced" }, step: { role: "Writer", objective: "Write README", scope: { root: "C:/p", access: "read", isolation: "shared" }, expectedArtifacts: [] }, cwd: "C:/p", dependencies: [{ role: "Research", objective: "r", summary: "x".repeat(5000), artifacts: ["[artifact abc · research_note · 10 bytes]"], verified: null }], facts: ["Tests: passed (verified by Bunny)"] });
  assert.ok(prompt.length < 4000, "bounded context");
  assert.match(prompt, /read-only/); assert.match(prompt, /not independently verified/); assert.match(prompt, /artifact abc/);
});

// ── workspace ────────────────────────────────────────────────────────────────
test("workspace locks: readers share, writers are exclusive, nested folders conflict", () => {
  const db = new HostDatabase(":memory:"); const store = new MissionStore(db); const locks = new WorkspaceCoordinator(store);
  const root = mkdtempSync(join(tmpdir(), "bunny-lock-")); mkdirSync(join(root, "sub"));
  try {
    assert.ok(locks.acquire("m", "r1", root, "shared").ok);
    assert.ok(locks.acquire("m", "r2", root, "shared").ok, "two readers");
    assert.equal(locks.acquire("m", "w1", join(root, "sub"), "exclusive").ok, false, "writer inside a read-locked folder waits");
    locks.release("r1"); locks.release("r2");
    assert.ok(locks.acquire("m", "w1", join(root, "sub"), "exclusive").ok);
    assert.equal(locks.acquire("m2", "w2", root, "exclusive").ok, false, "parent folder conflicts with a locked child");
    assert.ok(locks.acquire("m", "w1", join(root, "sub"), "exclusive").ok, "re-acquire by the owner is idempotent");
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

// ── integration through the real TaskManager ────────────────────────────────
test("model steps flow through TaskManager with delegated approval; direct user approval pins its connection", async () => {
  const env = await setup();
  try {
    const direct = env.tasks.submit({ prompt: "Direct task", mode: "balanced" });
    assert.equal(direct.state, "waiting_for_approval");
    const view = env.missions.create({ objective: "Explain the module", mode: "fast", origin: "workstation", steps: [model("Research", "Explain the module")] });
    assert.equal(view.state, "waiting_for_approval");
    assert.equal(env.launched.length, 0, "nothing launches before mission approval");
    env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 1, "child launch");
    const child = env.launched[0].task;
    assert.deepEqual(child.mission, { missionId: view.id, stepId: view.steps[0].id });
    const record = env.db.get(child.id);
    assert.equal(record.approval?.kind, "mission");
    assert.ok(env.db.taskEvents(child.id).some((e) => e.type === "approval.delegated" && /not this individual child task/.test(e.detail)));
    assert.ok(!env.db.taskEvents(child.id).some((e) => e.type === "approval.accepted"), "no fake user click");
    env.tasks.approve(direct.id);
    assert.ok(env.db.taskEvents(direct.id).some((e) => e.type === "approval.accepted"));
    assert.equal(env.db.get(direct.id).approval?.kind, "user", "direct approval stays a user approval");
    assert.equal(env.db.get(direct.id).connectionRoute?.provider, direct.provider, "direct approval pins the exact provider");
    assert.equal(env.db.get(direct.id).mission, undefined);
    env.launched[0].finish({ ok: true, output: "The module routes tasks.", exitCode: 0 });
    await until(() => env.missions.mission(view.id).state === "completed", "mission completion");
    const done = env.missions.get(view.id);
    assert.equal(done.mission.result?.verifiedSteps, 0);
    assert.match(done.mission.result!.summary, /without independent verification/, "provider prose is not verification");
    assert.equal(done.mission.artifacts.length, 1);
    assert.equal(done.mission.artifacts[0].location.kind, "inline");
    assert.ok(done.events.some((e) => e.type === "mission.completed"));
    assert.ok(done.events.some((e) => e.taskId === child.id), "mission timeline includes its child task events");
    env.launched[1].finish({ ok: true, output: "direct done" });
  } finally { await env.cleanup(); }
});

for (const provider of ["codex", "claude"] as const) test(`MA0R: custom read scope reaches ${provider} launch restrictions; role names grant nothing`, async () => {
  const env = await setup({ providers: [provider] });
  try {
    const view = env.missions.create({ objective: "Inspect", mode: "fast", origin: "workstation", steps: [model("Custom auditor", "Inspect files", [], { access: "read" })] });
    const approved = env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 1, "read child");
    const child = env.launched[0].task;
    assert.deepEqual(child.executionScope, { access: "read" });
    const envelope = env.missions.store.authorization(approved.authorizationId!)!;
    assert.deepEqual(envelope.providers.sessions?.steps, [{ stepId: view.steps[0].id, scope: { access: "read" } }]);
    assert.equal(envelope.filesystem.write.length, 0);
    if (provider === "codex") assert.equal(codexLaunchArgs(child)[codexLaunchArgs(child).indexOf("--sandbox") + 1], "read-only");
    else {
      const args = claudeLaunchArgs(child, "test-session");
      assert.equal(args[args.indexOf("--tools") + 1], "Read");
      assert.equal(args[args.indexOf("--allowedTools") + 1], "Read");
      assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
      assert.ok(args.includes("--restricted"));
      assert.ok(!args.includes("acceptEdits"));
    }
    assert.throws(() => { child.executionScope!.access = "write"; }, TypeError, "provider cannot mutate its scope snapshot");
    assert.throws(() => { child.executionScope = { access: "write" }; }, TypeError);
    assert.throws(() => env.tasks.update(env.db.get(child.id), { executionScope: { access: "write" } }, "agent.output", "upgrade"), /immutable/);
    assert.throws(() => env.tasks.update(env.db.get(child.id), { executionScope: undefined }, "agent.output", "remove"), /immutable/);
    assert.deepEqual(env.db.get(child.id).executionScope, { access: "read" });
    env.launched[0].finish({ ok: true, output: "Read evidence" });
    await until(() => env.missions.mission(view.id).state === "completed", "done");
  } finally { await env.cleanup(); }
});

test("MA0R: explicit Research write scope has write/shell authority; unscoped direct tasks retain launch defaults", async () => {
  const env = await setup({ providers: ["codex"] });
  try {
    const view = env.missions.create({ objective: "Edit", mode: "fast", origin: "workstation", steps: [model("Research", "Edit file", [], { access: "write" })] });
    env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 1, "writer");
    const child = env.launched[0].task;
    assert.deepEqual(child.executionScope, { access: "write" });
    assert.equal(codexLaunchArgs(child)[codexLaunchArgs(child).indexOf("--sandbox") + 1], "workspace-write");
    assert.ok(claudeLaunchArgs(child, "session").includes("acceptEdits"));
    const direct = env.tasks.submit({ prompt: "Direct", mode: "fast" });
    assert.equal(direct.executionScope, undefined);
    assert.equal(codexLaunchArgs(direct)[codexLaunchArgs(direct).indexOf("--sandbox") + 1], "workspace-write");
    const directArgs = claudeLaunchArgs(direct, "session", "win32");
    assert.equal(directArgs[directArgs.indexOf("--allowedTools") + 1], "Read,Write,Edit,Bash,PowerShell");
    assert.ok(!directArgs.includes("--restricted"));
    env.launched[0].finish({ ok: true, output: "Done" });
    await until(() => env.missions.mission(view.id).state === "completed", "done");
  } finally { await env.cleanup(); }
});

test("MA0R: Codex to Claude reroute and explicit retry retain read authority", async () => {
  const env = await setup({ providers: ["codex", "claude"] });
  try {
    // Route to Codex first; changing provider never changes the stored scope.
    const view = env.missions.create({ objective: "Inspect", mode: "balanced", origin: "workstation", steps: [model("Auditor", "Inspect TypeScript source", [], { access: "read", maxRetries: 1 })] });
    const approved = env.missions.approve(view.id, "workstation", false);
    const envelope = env.missions.store.authorization(approved.authorizationId!)!;
    env.missions.store.saveAuthorization({ ...envelope, expiresAt: Date.now() - 1 });
    env.missions.start(env.missions.mission(view.id));
    await until(() => env.missions.store.requests(view.id).length === 1, "pending provider approval");
    const pending = env.db.get(env.missions.store.steps(view.id)[0].taskId!);
    env.tasks.retarget(pending.id, "codex");
    env.tasks.retarget(pending.id, "claude");
    assert.deepEqual(env.db.get(pending.id).executionScope, { access: "read" });
    env.missions.store.saveAuthorization(envelope);
    await env.missions.respond(env.missions.store.requests(view.id)[0].id, "allow_once", "workstation");
    await until(() => env.launched.length === 1, "Claude reroute");
    assert.equal(env.launched[0].task.provider, "claude");
    assert.equal(claudeLaunchArgs(env.launched[0].task, "session")[claudeLaunchArgs(env.launched[0].task, "session").indexOf("--tools") + 1], "Read");
    env.launched[0].finish({ ok: false, output: "", error: "provider crashed" });
    await until(() => env.launched.length === 2, "automatic retry");
    assert.deepEqual(env.launched[1].task.executionScope, { access: "read" });
    env.launched[1].finish({ ok: false, output: "", error: "provider crashed again" });
    await until(() => env.missions.mission(view.id).state === "failed", "failure");
    env.missions.retry(view.id, "workstation");
    await until(() => env.launched.length === 3, "explicit retry");
    assert.deepEqual(env.launched[2].task.executionScope, { access: "read" });
    env.launched[2].finish({ ok: true, output: "Read" });
    await until(() => env.missions.mission(view.id).state === "completed", "done");
  } finally { await env.cleanup(); }
});

test("MA0R: replan with write authority revokes read approval and cannot run until new approval", async () => {
  const env = await setup();
  try {
    const view = env.missions.create({ objective: "Inspect", mode: "fast", origin: "workstation", steps: [model("A", "Inspect", [], { access: "read", maxRetries: 0 })] });
    const approved = env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 1, "reader");
    env.launched[0].finish({ ok: false, output: "", error: "failed" });
    await until(() => env.missions.mission(view.id).state === "failed", "failed");
    const next = await env.missions.replan(view.id, "workstation", [model("A", "Edit", [], { access: "write" })]);
    assert.equal(next.state, "waiting_for_approval");
    assert.equal(next.authorizationId, null);
    assert.ok(env.missions.store.authorization(approved.authorizationId!)?.revokedAt);
    await env.missions.tick(view.id);
    assert.equal(env.launched.length, 1, "new write step cannot use the old read approval");
    assert.throws(() => env.missions.retry(view.id, "workstation"));
    env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 2, "newly approved writer");
    assert.deepEqual(env.launched[1].task.executionScope, { access: "write" });
    env.launched[1].finish({ ok: true, output: "Done" });
    await until(() => env.missions.mission(view.id).state === "completed", "done");
  } finally { await env.cleanup(); }
});

function restrictCodex(tasks: TaskManager) {
  const previous = tasks.registry.get("codex")!;
  tasks.registry.providers.set("codex", { ...previous, securityCompatibility: emptyCodexCompatibility("unvalidated replacement binary") });
}
for (const access of ["read", "write"] as const) test(`T2: pending ${access} Mission retarget and direct child approval cannot bypass Codex compatibility`, async () => {
  const env = await setup({ providers: ["claude", "codex"] });
  try {
    const view = env.missions.create({ objective: "Inspect", mode: "fast", origin: "workstation", steps: [model("Agent", "Inspect files", [], { access })] });
    env.missions.approve(view.id, "workstation", false);
    const child = env.tasks.submit({ prompt: "Inspect files", mode: "fast", override: "claude", constraints: { missionAccess: access } }, { missionId: view.id, stepId: view.steps[0].id, executionScope: { access } });
    restrictCodex(env.tasks);
    assert.throws(() => env.missions.retargetTask(child.id, "codex"), /unvalidated replacement binary/);
    assert.throws(() => env.tasks.retarget(child.id, "codex"), /unvalidated replacement binary/);
    // Old child records did not have missionAccess. The public retarget entry and approval hook still guard them.
    env.db.write({ ...child, constraints: {}, provider: "codex" }, "fixture.legacy", "old child without compatibility constraint");
    assert.throws(() => env.missions.retargetTask(child.id, "codex"), /unvalidated replacement binary/);
    assert.throws(() => env.tasks.approve(child.id), /unvalidated replacement binary/);
    assert.equal(env.launched.length, 0);
    const direct = env.tasks.submit({ prompt: "Direct", mode: "fast", override: "claude" });
    assert.equal(env.missions.retargetTask(direct.id, "codex").provider, "codex", "legacy direct retarget stays intentional");
  } finally { await env.cleanup(); }
});
for (const action of ["automatic retry", "explicit retry", "replan"] as const) test(`T2: ${action} recalculates eligibility after a validated Codex runtime is replaced`, async () => {
  const env = await setup({ providers: ["codex"] });
  try {
    const view = env.missions.create({ objective: "Inspect", mode: "fast", origin: "workstation", steps: [model("Agent", "Inspect files", [], { access: "read", maxRetries: action === "automatic retry" ? 1 : 0 })] });
    const approved = env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 1, "initial validated child");
    if (action === "automatic retry") restrictCodex(env.tasks);
    env.launched[0].finish({ ok: false, output: "", error: "provider crashed" });
    await until(() => ["failed", "waiting_for_user"].includes(env.missions.mission(view.id).state), "failed or blocked Mission");
    if (action !== "automatic retry") {
      restrictCodex(env.tasks);
      if (action === "explicit retry") env.missions.retry(view.id, "workstation");
      else {
        const next = await env.missions.replan(view.id, "workstation", [model("New agent", "Inspect files", [], { access: "write", maxRetries: 0 })]);
        assert.equal(next.authorizationId, null);
        assert.ok(env.missions.store.authorization(approved.authorizationId!)?.revokedAt);
        env.missions.approve(view.id, "workstation");
      }
    }
    await until(() => env.missions.get(view.id).events.some(event => event.type === "mission.step.failed" && /unvalidated replacement binary/.test(event.detail)), "compatibility refusal on new routing");
    assert.equal(env.launched.length, 1, "no second provider model session starts");
    const allChildren = env.db.tasks().filter(task => task.mission?.missionId === view.id);
    assert.equal(allChildren.length, 1, "routing refuses before a new child task is created");
  } finally { await env.cleanup(); }
});

test("MA0R: child <= step <= envelope is enforced even on direct child approval", async () => {
  const env = await setup();
  try {
    const view = env.missions.create({ objective: "Inspect", mode: "fast", origin: "workstation", steps: [model("A", "Inspect", [], { access: "read" })] });
    const approved = env.missions.approve(view.id, "workstation", false);
    const delegation = { missionId: view.id, stepId: view.steps[0].id, cwd: env.root, executionScope: { access: "write" as const } };
    const excessive = env.tasks.submit({ prompt: "Forged write child", mode: "fast" }, delegation);
    assert.throws(() => env.tasks.approve(excessive.id), /child exceeds/);
    env.missions.setStep(view.steps[0], { scope: { ...view.steps[0].scope, access: "write" } });
    const read = env.tasks.submit({ prompt: "Read child", mode: "fast" }, { ...delegation, executionScope: { access: "read" } });
    assert.throws(() => env.tasks.approve(read.id), /step exceeds/);
    assert.equal(env.launched.length, 0);
    const persisted = env.missions.store.authorization(approved.authorizationId!)!;
    assert.equal(persisted.providers.sessions!.steps[0].scope.access, "read");
  } finally { await env.cleanup(); }
});

// M-A-3 T9R-F01 (owner-approved contract revision): this MA0R test asserted that a phone approval serializes exactly
// the desktop authority, including writeIncludesShell: true. A paired phone now grants the same Host-owned scope with a
// remote authority marker and without shell-capable provider sessions; everything else is unchanged.
test("MA0R/T9R-F01: phone approval keeps the Host-owned scope, ignores client scope overrides and never carries shell authority", async () => {
  const env = await setup();
  try {
    const plan = [model("A", "Inspect", [], { access: "read" }), model("B", "Edit", [0], { access: "write" })];
    const view = env.missions.create({ objective: "Inspect then edit", mode: "fast", origin: "device:paired-phone", steps: plan });
    const before = JSON.parse(JSON.stringify(view.requestedScope));
    assert.equal(before.providers.sessions.writeIncludesShell, true, "the displayed request states that write sessions use a shell");
    await missionCommand(env.missions, "mission.approve", { id: view.id, start: false, scope: { projectRoots: ["C:/"], providers: { execution: true } } }, { local: false, actor: "device:paired-phone" });
    const envelope = JSON.parse(JSON.stringify(env.missions.get(view.id).authorization)) as Record<string, unknown>;
    assert.deepEqual(envelope.authority, { kind: "remote", actor: "device:paired-phone", sessionCeiling: ["tool_free", "read_tools"], codeExecution: "desktop_only" });
    for (const key of ["id", "missionId", "grantedAt", "grantedBy", "expiresAt", "revokedAt", "authority"]) delete envelope[key];
    const expected = structuredClone(before); expected.providers.sessions.writeIncludesShell = false;
    assert.deepEqual(envelope, expected, "remote command uses Host-owned requested scope only, minus shell authority");
    assert.ok(env.missions.get(view.id).events.some((event) => event.type === "approval.mission_envelope"));
    assert.ok(env.missions.get(view.id).events.some((event) => event.type === "approval.remote_device" && /paired-phone/.test(event.detail) && /trusted-desktop/.test(event.detail)));
    const desk = env.missions.create({ objective: "Inspect then edit", mode: "fast", origin: "workstation", steps: plan });
    env.missions.approve(desk.id, "workstation", false);
    const desktop = env.missions.get(desk.id).authorization!;
    assert.deepEqual(desktop.authority, { kind: "workstation" }, "the workstation approval path is unchanged");
    assert.equal(desktop.providers.sessions!.writeIncludesShell, true);
  } finally { await env.cleanup(); }
});

test("MA0R: Allow this skill run covers matching actions in that run, within approved roots, and clears on completion", async () => {
  const env = await setup();
  try {
    const skill = { ...structuredClone(BUILTIN_SKILLS[0]), id: "test.two-writes", name: "Two writes", requirements: ["filesystem.write"], preconditions: [],
      steps: [{ action: "filesystem.write", label: "write a", params: { path: "a.txt", content: "A" } }, { action: "filesystem.write", label: "write b", params: { path: "b.txt", content: "B" } }],
      validations: [{ kind: "status_succeeded" as const, step: 0 }, { kind: "status_succeeded" as const, step: 1 }], cleanup: [] };
    env.missions.store.saveSkill(skill, true);
    const view = env.missions.create({ objective: "Skill", mode: "fast", origin: "workstation", steps: [{ role: "Skill", objective: "Run two writes", executor: { kind: "skill", skillId: skill.id, params: {} } }] });
    const approved = env.missions.approve(view.id, "workstation", false);
    const envelope = env.missions.store.authorization(approved.authorizationId!)!;
    env.missions.store.saveAuthorization({ ...envelope, capabilities: envelope.capabilities.filter((action) => action !== "filesystem.write") });
    env.missions.start(env.missions.mission(view.id));
    await until(() => env.missions.store.requests(view.id).length === 1, "skill permission");
    const request = env.missions.store.requests(view.id)[0];
    assert.equal(env.missions.store.runs({ missionId: view.id }).length, 0, "no write before consent");
    await env.missions.respond(request.id, "allow_once", "workstation");
    await until(() => env.missions.mission(view.id).state === "completed", "skill finished");
    assert.equal(readFileSync(join(env.root, "a.txt"), "utf8"), "A");
    assert.equal(readFileSync(join(env.root, "b.txt"), "utf8"), "B");
    assert.equal(env.missions.store.runs({ missionId: view.id }).filter((run) => run.action === "filesystem.write").length, 2);
    assert.equal(env.missions.store.steps(view.id)[0].approvedOnce, null);
    assert.ok(env.missions.get(view.id).events.some((event) => event.type === "approval.additional_capability" && /this skill run/.test(event.detail)));
    assert.equal(env.missions.bus.decision({ action: "filesystem.write", params: { path: "c.txt", content: "C" }, missionId: view.id, stepId: view.steps[0].id, envelope: env.missions.store.authorization(approved.authorizationId!)!, origin: "test", cwd: env.root, roots: [env.root] }).decision, "ask", "consent does not persist to later runs");
    const outside = await env.missions.skills.run(skill.id, {}, { missionId: view.id, stepId: view.steps[0].id, envelope, origin: "test", cwd: env.dir, roots: [env.root], oneTimeAction: "filesystem.write" });
    assert.equal(outside.ok, false, "a skill-run allowance never widens path roots");
    assert.ok(!existsSync(join(env.dir, "a.txt")));
  } finally { await env.cleanup(); }
});

test("MA0R: direct capability/skill cwd is validated before adapter execution; no directories are created", async () => {
  const env = await setup();
  try {
    writeFileSync(join(env.root, "file.txt"), "text");
    const missing = join(env.root, "does-not-exist");
    const invalid: unknown[] = ["", " ", "relative", missing, join(env.root, "file.txt"), env.dir, join(env.root, ".."), "https://example.com", `${env.root}\u0000bad`, null, 12];
    if (process.platform === "win32") invalid.push("\\\\localhost\\C$\\Windows", "C:relative", `${env.root}:stream`);
    for (const action of ["capability.run", "skill.run", "skill.verify"]) for (const cwd of invalid) await assert.rejects(missionCommand(env.missions, action, { cwd, action: "filesystem.list", id: "project.test", version: 1 }, { local: true, actor: "workstation" }));
    assert.equal(env.missions.store.runs().length, 0, "invalid cwd never reaches a capability");
    assert.ok(!existsSync(missing));
    const escaped = join(env.root, "escape");
    symlinkSync(env.dir, escaped, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(missionCommand(env.missions, "capability.run", { cwd: escaped, action: "filesystem.list" }, { local: true, actor: "workstation" }), /outside/);
    mkdirSync(join(env.root, "sub"));
    const accepted = await missionCommand(env.missions, "capability.run", { cwd: join(env.root, "sub"), action: "filesystem.list" }, { local: true, actor: "workstation" });
    assert.ok(accepted.data, "existing approved subfolders stay compatible");
  } finally { await env.cleanup(); }
});
test("parallel-ready steps run concurrently; a dependent waits; results pass by reference", async () => {
  const env = await setup();
  try {
    const view = env.missions.create({ objective: "Parallel", mode: "balanced", origin: "workstation", steps: [model("Research", "A"), model("Architect", "B"), model("Writer", "C", [0, 1])] });
    env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 2, "two parallel launches");
    assert.deepEqual(env.launched.map((l) => l.task.mission?.stepId).sort(), [view.steps[0].id, view.steps[1].id].sort());
    env.launched[0].finish({ ok: true, output: "Research finding: use SQLite." });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(env.launched.length, 2, "the dependent waits for both");
    env.launched[1].finish({ ok: true, output: "Architecture: one table." });
    await until(() => env.launched.length === 3, "dependent launch");
    assert.match(env.launched[2].task.prompt, /Research finding: use SQLite/);
    assert.match(env.launched[2].task.prompt, /\[artifact [0-9a-f-]{36} ·/);
    const consumed = env.missions.store.artifacts(view.id).filter((a) => a.consumers.includes(view.steps[2].id));
    assert.equal(consumed.length, 2, "consumers recorded on the referenced artifacts");
    env.launched[2].finish({ ok: true, output: "Done" });
    await until(() => env.missions.mission(view.id).state === "completed", "completion");
    assert.deepEqual(env.missions.view(env.missions.mission(view.id)).progress, { kind: "steps", completed: 3, total: 3, failed: 0, running: 0 });
  } finally { await env.cleanup(); }
});
test("concurrency limit holds parallel agents to the configured maximum", async () => {
  const env = await setup();
  try {
    env.missions.configure({ limits: { maxConcurrentAgents: 1 } }, "test");
    const view = env.missions.create({ objective: "Two", mode: "fast", origin: "workstation", steps: [model("A", "a"), model("B", "b")] });
    env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 1, "first");
    await new Promise((r) => setTimeout(r, 50)); assert.equal(env.launched.length, 1);
    env.launched[0].finish({ ok: true, output: "ok" });
    await until(() => env.launched.length === 2, "second after the first finishes");
    env.launched[1].finish({ ok: true, output: "ok" });
    await until(() => env.missions.mission(view.id).state === "completed", "done");
  } finally { await env.cleanup(); }
});
test("parallel writers on one workspace are serialized by the exclusive lock", async () => {
  const env = await setup();
  try {
    const view = env.missions.create({ objective: "Two writers", mode: "fast", origin: "workstation", steps: [model("A", "edit a", [], { access: "write" }), model("B", "edit b", [], { access: "write" })] });
    env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 1, "one writer");
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(env.launched.length, 1, "the second writer waits for the workspace");
    assert.ok(env.missions.get(view.id).events.some((e) => e.type === "mission.step.waiting_workspace"));
    env.launched[0].finish({ ok: true, output: "a" });
    await until(() => env.launched.length === 2, "second writer after release");
    env.launched[1].finish({ ok: true, output: "b" });
    await until(() => env.missions.mission(view.id).state === "completed", "done");
  } finally { await env.cleanup(); }
});
test("dependency failure blocks dependents and fails the mission after bounded retries", async () => {
  const env = await setup();
  try {
    env.missions.configure({ limits: { maxRetriesPerStep: 1 } }, "test");
    const view = env.missions.create({ objective: "Fail", mode: "balanced", origin: "workstation", steps: [model("A", "a"), model("B", "b", [0]), model("C", "c")] });
    env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 2, "A and C");
    const a = env.launched.find((l) => l.task.mission?.stepId === view.steps[0].id)!;
    const c = env.launched.find((l) => l.task.mission?.stepId === view.steps[2].id)!;
    a.finish({ ok: false, output: "", error: "provider crashed" });
    await until(() => env.launched.length === 3, "one bounded retry of A");
    assert.ok(env.launched[2].task.constraints?.providerDenylist === undefined || env.launched[2].task.provider === "claude");
    env.launched[2].finish({ ok: false, output: "", error: "provider crashed again" });
    c.finish({ ok: true, output: "independent branch fine" });
    await until(() => env.missions.mission(view.id).state === "failed", "mission failure");
    const steps = env.missions.store.steps(view.id);
    assert.equal(steps[0].state, "failed"); assert.equal(steps[0].attempts.length, 2, "retry history stored");
    assert.equal(steps[1].state, "blocked"); assert.equal(steps[1].failure?.category, "dependency_failed");
    assert.equal(steps[2].state, "completed", "the independent branch still completed");
    assert.equal(env.launched.length, 3, "no infinite retry loop");
    assert.ok(env.missions.inbox.recent().some((e) => e.kind === "failure" && e.missionId === view.id));
  } finally { await env.cleanup(); }
});
/** A mission of one step that failed; `approval` "over" is one whose approval ran out meanwhile. */
async function failedMission(env: Awaited<ReturnType<typeof setup>>, approval: "valid" | "over") {
  env.missions.configure({ limits: { maxRetriesPerStep: 0 } }, "test");
  const view = env.missions.create({ objective: "Tidy the notes", mode: "balanced", origin: "workstation", steps: [model("A", "a")] });
  env.missions.approve(view.id, "workstation");
  await until(() => env.launched.length === 1, "launch");
  env.launched[0].finish({ ok: false, output: "", error: "provider crashed" });
  await until(() => env.missions.mission(view.id).state === "failed", "failure");
  if (approval === "over") {
    const store = env.missions.store;
    store.saveAuthorization({ ...store.authorization(env.missions.mission(view.id).authorizationId!)!, expiresAt: Date.now() - 1 });
  }
  return view.id;
}
const openQuestion = (missionId: string, stepId: string): PermissionRequest => ({ id: crypto.randomUUID(), missionId, stepId, action: "filesystem.delete", risk: "DESTRUCTIVE", reason: "Delete old notes", createdAt: Date.now(), resolvedAt: null, resolution: null, resolvedBy: null, batchOffer: null });
const tryAgain = (env: Awaited<ReturnType<typeof setup>>, id: string, orPlan = true, local = true) => missionCommand(env.missions, "mission.retry", { id, ...(orPlan ? { orPlan } : {}) }, { local, actor: "workstation" });
test("try again: while the approval is valid the failed step runs once more, without a new plan", async () => {
  const env = await setup();
  try {
    const id = await failedMission(env, "valid");
    await tryAgain(env, id);
    await until(() => env.launched.length === 2, "the step again");
    assert.equal(env.missions.mission(id).planning.replans, 0);
  } finally { await env.cleanup(); }
});
test("try again: when the approval has run out a new plan waits for approval, and nothing runs before it", async () => {
  const env = await setup();
  try {
    const id = await failedMission(env, "over");
    const { mission } = await tryAgain(env, id) as { mission: { state: string } };
    assert.equal(mission.state, "waiting_for_approval");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(env.launched.length, 1, "nothing was launched");
    assert.equal(env.missions.mission(id).authorizationId, null);
    assert.equal(env.missions.mission(id).planning.replans, 1);
  } finally { await env.cleanup(); }
});
test("try again: a step that used up its attempts gets a new plan too", async () => {
  const env = await setup();
  try {
    const id = await failedMission(env, "valid"), step = env.missions.store.steps(id)[0];
    env.missions.store.saveStep({ ...step, attempts: [step.attempts[0], step.attempts[0]] });
    await assert.rejects(tryAgain(env, id, false), { name: "CommandRefusedError", message: /attempt ceiling/ });
    assert.equal((await tryAgain(env, id) as { mission: { state: string } }).mission.state, "waiting_for_approval");
  } finally { await env.cleanup(); }
});
for (const [who, claim, message] of [
  ["a Personal Agent's worker", (env, mission) => env.missions.store.saveMission({ ...mission, origin: "personal-agent:1:worker" }), /belongs to an agent/],
  ["an agent with consent of its own", (env, mission) => env.db.db.prepare("INSERT INTO agentic_authorizations VALUES('a1',?,'agent',1,'{}')").run(mission.id), /belongs to an agent/],
  ["a team", (env, mission) => env.missions.store.saveMission({ ...mission, team: { coordinatorAgentId: "a" } as never }), /Coordinator/],
  ["an open question", (env, mission) => env.missions.store.saveRequest(openQuestion(mission.id, env.missions.store.steps(mission.id)[0].id)), /under Approvals/],
] as [string, (env: Awaited<ReturnType<typeof setup>>, mission: Mission) => unknown, RegExp][]) test(`try again: work of ${who} never gets a new plan this way, and nothing about it changes`, async () => {
  const env = await setup();
  try {
    const id = await failedMission(env, "over");
    claim(env, env.missions.mission(id));
    const before = JSON.stringify([env.missions.mission(id), env.missions.store.steps(id), env.missions.store.requests(id)]);
    await assert.rejects(tryAgain(env, id), { name: "CommandRefusedError", message });
    assert.equal(JSON.stringify([env.missions.mission(id), env.missions.store.steps(id), env.missions.store.requests(id)]), before);
  } finally { await env.cleanup(); }
});
test("try again: with nothing failed, or a step still at work, the refusal says so", async () => {
  const env = await setup();
  try {
    const id = await failedMission(env, "valid"), step = env.missions.store.steps(id)[0];
    env.missions.store.saveStep({ ...step, state: "completed" });
    await assert.rejects(tryAgain(env, id), { name: "CommandRefusedError", message: /No failed step/ });
    env.missions.store.saveStep({ ...step, state: "running" });
    await assert.rejects(missionCommand(env.missions, "mission.replan", { id }, { local: true, actor: "workstation" }), { name: "CommandRefusedError", message: /still running/ });
    env.missions.store.saveStep(step);
    env.missions.store.saveMission({ ...env.missions.mission(id), state: "stopped" });
    await assert.rejects(missionCommand(env.missions, "mission.replan", { id }, { local: true, actor: "workstation" }), { name: "CommandRefusedError", message: /Replanning is possible/ });
  } finally { await env.cleanup(); }
});
test("try again: a refusal says why instead of 'Host command failed', and a phone cannot ask for it", async () => {
  const env = await setup();
  try {
    const id = await failedMission(env, "over");
    await assert.rejects(tryAgain(env, id, false), { name: "CommandRefusedError", message: /expired or was revoked/ });
    assert.equal(env.missions.mission(id).state, "failed", "a refused retry changes nothing");
    await assert.rejects(tryAgain(env, id, true, false), /workstation access/);
    env.missions.configure({ limits: { maxReplans: 0 } }, "test");
    await assert.rejects(tryAgain(env, id), { name: "CommandRefusedError", message: /as many new plans as allowed \(0\)\. Start it anew/ });
    await env.missions.stop(id, "workstation");
    await assert.rejects(tryAgain(env, id), { name: "CommandRefusedError", message: /Only failed or waiting/ });
  } finally { await env.cleanup(); }
});
// ── places (maxActiveMissions) ───────────────────────────────────────────────
type Env = Awaited<ReturnType<typeof setup>>;
const PLACES_FULL = { name: "CommandRefusedError", message: "4 missions are already running, which is the limit. Wait until one is finished, or stop one." };
const everything = (env: Env, id: string) => JSON.stringify([env.missions.mission(id), env.missions.store.steps(id), env.missions.store.requests(id), env.db.missionEvents(id, []).length]);
const planned = (env: Env, steps = [model("A", "a", [], { access: "read" })]) => env.missions.create({ objective: "Read the notes", mode: "balanced", origin: "workstation", steps }).id;
async function runningMission(env: Env, steps?: Parameters<typeof planned>[1]) {
  const id = planned(env, steps);
  env.missions.approve(id, "workstation");
  await until(() => env.launched.filter((run) => run.task.mission?.missionId === id).length === (steps?.length ?? 1), "the mission's work");
  return { id, runs: env.launched.filter((run) => run.task.mission?.missionId === id) };
}
/** The real case of 2026-12-27: the step failed days ago, nothing runs, and the mission waits for its owner. */
async function forgottenMission(env: Env, steps?: Parameters<typeof planned>[1]) {
  const { id, runs } = await runningMission(env, steps);
  runs[0].finish({ ok: false, output: "", error: "HTTP 429 rate limit" });
  await until(() => env.missions.mission(id).state === "waiting_for_user", "the mission waits for its owner");
  assert.equal(env.missions.store.steps(id)[0].state, "failed");
  return { id, runs };
}
const noRetries = (env: Env) => env.missions.configure({ limits: { maxRetriesPerStep: 0, maxConcurrentAgents: 6 } }, "test");
test("places: a mission holds one while it runs, and while it waits only beside a step that really runs", () => {
  for (const state of ["ready", "running", "verifying"] as const) assert.ok(holdsPlace(state, () => assert.fail("its steps do not matter")), state);
  for (const state of ["draft", "planning", "waiting_for_approval", "failed", "completed", "stopped"] as const) assert.ok(!holdsPlace(state, () => [step("a", "running")]), state);
  for (const state of ["running", "verifying"] as const) assert.ok(holdsPlace("waiting_for_user", () => [step("a", "failed"), step("b", state)]), `waiting beside a ${state} step`);
  assert.ok(!holdsPlace("waiting_for_user", () => [step("a", "failed"), step("b", "waiting_for_approval"), step("c", "pending"), step("d", "blocked"), step("e", "completed"), step("f", "ready")]), "a ready step does not start while its mission waits");
});
test("places: four missions that failed and wait for their owner do not keep a fifth from starting", async () => {
  const env = await setup();
  try {
    noRetries(env);
    for (let n = 0; n < 4; n++) await forgottenMission(env);
    const fifth = await runningMission(env);
    assert.equal(env.missions.mission(fifth.id).state, "running");
  } finally { await env.cleanup(); }
});
const reads = (...roles: string[]) => roles.map((role) => model(role, role, [], { access: "read" }));
const stepStates = (env: Env, id: string) => env.missions.store.steps(id).map((item) => item.state).join();
test("places: a step whose turn never came holds none, for nothing starts it while its mission waits", async () => {
  const env = await setup();
  try {
    env.missions.configure({ limits: { maxRetriesPerStep: 0 } }, "test");
    const left = async (steps: ReturnType<typeof reads>, started: number, error: string, states: string) => {
      const from = env.launched.length, id = planned(env, steps);
      env.missions.approve(id, "workstation");
      await until(() => env.launched.length === from + started, `${started} at work`);
      const [first, ...others] = env.launched.slice(from);
      first.finish({ ok: false, output: "", error });
      await until(() => env.missions.mission(id).state === "waiting_for_user", "the mission waits for its owner");
      for (const run of others) run.finish({ ok: true, output: "read" });
      await until(() => stepStates(env, id) === states, states);
      return id;
    };
    // Three steps at a time, so the fourth was still ready when the first one failed.
    const first = await left(reads("A", "B", "C", "D"), 3, "HTTP 429 rate limit", "failed,completed,completed,ready");
    await left(reads("A", "B", "C", "D"), 3, "HTTP 429 rate limit", "failed,completed,completed,ready");
    // One writer at a time in a folder, so the second was still ready.
    const writes = ["A", "B"].map((role) => model(role, role, [], { access: "write" }));
    for (let n = 0; n < 2; n++) await left(writes, 1, "provider crashed", "failed,ready");
    const before = env.launched.length;
    await runningMission(env);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(env.launched.length, before + 1, "the fifth runs, and none of the ready steps began");
    await tryAgain(env, first);
    await until(() => env.launched.length === before + 3, "the failed step and the one that was ready, once the owner tries again");
  } finally { await env.cleanup(); }
});
test("places: missions that a Host restart interrupted hold none, although some of their steps were ready", async () => {
  const first = await setup(), dir = mkdtempSync(join(tmpdir(), "bunny-places-"));
  const ids: string[] = [];
  try {
    for (let n = 0; n < 4; n++) ids.push(planned(first, reads("A", "B", "C", "D")));
    ids.push(planned(first));
    for (const id of ids.slice(0, 4)) first.missions.approve(id, "workstation");
    await until(() => ids.slice(0, 4).every((id) => stepStates(first, id) === "running,running,running,ready"), "three steps of each at work");
    first.db.db.exec(`VACUUM INTO '${join(dir, "host.sqlite").replaceAll("'", "''")}'`);
  } catch (error) { await first.cleanup(); rmSync(dir, { recursive: true, force: true }); throw error; }
  const second = await setup({ dir, root: first.root });
  try {
    for (const id of ids.slice(0, 4)) assert.deepEqual([second.missions.mission(id).state, stepStates(second, id)], ["waiting_for_user", "failed,failed,failed,ready"]);
    second.missions.approve(ids[4], "workstation");
    await until(() => second.launched.length === 1, "the fifth at work");
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(second.launched.map((run) => run.task.mission?.missionId), [ids[4]], "nothing else began");
  } finally { await second.cleanup(); await first.cleanup(); }
});
test("places: four missions that really run refuse a fifth in plain words, and nothing about it changes", async () => {
  const env = await setup();
  try {
    noRetries(env);
    const running: Awaited<ReturnType<typeof runningMission>>[] = [];
    for (let n = 0; n < 4; n++) running.push(await runningMission(env));
    const fifth = planned(env), before = everything(env, fifth);
    await assert.rejects(missionCommand(env.missions, "mission.approve", { id: fifth }, { local: true, actor: "workstation" }), PLACES_FULL);
    assert.equal(everything(env, fifth), before);
    running[0].runs[0].finish({ ok: true, output: "read" });
    await until(() => env.missions.mission(running[0].id).state === "completed", "a free place");
    assert.equal(env.missions.approve(fifth, "workstation").state, "running");
  } finally { await env.cleanup(); }
});
test("places: a mission that waits for its owner while another of its steps still runs holds its place", async () => {
  const env = await setup();
  try {
    noRetries(env);
    for (let n = 0; n < 3; n++) await runningMission(env);
    const half = await forgottenMission(env, [model("A", "a", [], { access: "read" }), model("B", "b", [], { access: "read" })]);
    const fifth = planned(env);
    assert.throws(() => env.missions.approve(fifth, "workstation"), PLACES_FULL);
    // It has its own place, so trying its failed step again needs no second one.
    env.missions.retry(half.id, "workstation");
    assert.equal(env.missions.mission(half.id).state, "running");
  } finally { await env.cleanup(); }
});
test("places: a limit of one reads as one", async () => {
  const env = await setup();
  try {
    env.missions.configure({ limits: { maxActiveMissions: 1 } }, "test");
    await runningMission(env);
    const second = planned(env);
    assert.throws(() => env.missions.approve(second, "workstation"), { name: "CommandRefusedError", message: "1 mission is already running, which is the limit. Wait until it is finished, or stop it." });
  } finally { await env.cleanup(); }
});
test("places: Try again needs a free one, and a refusal changes nothing", async () => {
  const env = await setup();
  try {
    noRetries(env);
    const { id } = await forgottenMission(env);
    const running = [];
    for (let n = 0; n < 4; n++) running.push(await runningMission(env));
    const before = everything(env, id), launched = env.launched.length;
    await assert.rejects(tryAgain(env, id), PLACES_FULL);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(everything(env, id), before);
    assert.equal(env.launched.length, launched, "nothing was started");
    await env.missions.stop(running[0].id, "workstation");
    await tryAgain(env, id);
    await until(() => env.launched.length === launched + 1, "the step again");
  } finally { await env.cleanup(); }
});
test("places: a Try again refused for want of one leaves the owner's desktop grant and the staged change as they were", async () => {
  const env = await setup();
  try {
    noRetries(env);
    // Approved from a phone, so the file change is staged for the desktop and the coding step asks the desktop first.
    const { id } = env.missions.create({ objective: "Write and edit", mode: "balanced", origin: "device:phone", steps: [
      { role: "Note", objective: "write a note", access: "write", executor: { kind: "capability", action: "filesystem.write", params: { path: "note.txt", content: "new", overwrite: true } } },
      model("Coding", "edit", [], { access: "write" }),
    ] });
    await missionCommand(env.missions, "mission.approve", { id }, { local: false, actor: "device:phone" });
    const asked = (action: string) => env.missions.store.requests(id).find((request) => request.action === action && !request.resolvedAt);
    await until(() => !!asked("filesystem.promote") && !!asked("provider.execute"), "both questions");
    const promotion = asked("filesystem.promote")!, ask = asked("provider.execute")!;
    // The launch is held, so the grant that the answer mints stays unused.
    const approve = env.tasks.approve.bind(env.tasks);
    env.tasks.approve = (() => env.tasks.db.get(env.missions.store.step(ask.stepId).taskId!)) as typeof env.tasks.approve;
    await env.missions.respond(ask.id, "allow_once", "workstation");
    env.tasks.approve = approve;
    env.missions.schedule(id);
    await until(() => env.missions.mission(id).state === "waiting_for_user", "the mission waits for its owner");
    const running = [];
    for (let n = 0; n < 4; n++) running.push(await runningMission(env));
    const grant = () => env.missions.store.request(ask.id).desktopGrant!, staged = () => env.missions.staging.forMission(id).map((record) => record.promotionState).join();
    assert.deepEqual([grant().uses, grant().revokedAt, staged()], [0, null, "STAGED"]);
    const before = everything(env, id);
    await assert.rejects(tryAgain(env, id), PLACES_FULL);
    assert.equal(grant().revokedAt, null, "the unused desktop grant still stands");
    assert.equal(staged(), "STAGED", "the staged change can still be reviewed");
    assert.equal(env.missions.store.request(promotion.id).resolvedAt, null, "and its question is still open");
    assert.equal(everything(env, id), before);
    // With a free place the same Try again does end both, so the refusal above is what kept them.
    await env.missions.stop(running[0].id, "workstation");
    await tryAgain(env, id);
    assert.notEqual(grant().revokedAt, null);
    assert.notEqual(env.missions.staging.get(promotion.promotion!.stagingId)!.promotionState, "STAGED");
  } finally { await env.cleanup(); }
});
test("places: a reviewed uncertain step is not retried without a free one, and stays as uncertain as it was", async () => {
  const env = await setup();
  try {
    noRetries(env);
    const { id, runs } = await runningMission(env, [model("Coding", "edit", [], { access: "write" })]);
    runs[0].finish({ ok: false, output: "", error: "provider crashed" });
    await until(() => env.missions.mission(id).state === "waiting_for_user", "paused for reconciliation");
    const running = [];
    for (let n = 0; n < 4; n++) running.push(await runningMission(env));
    const uncertain = env.missions.store.steps(id)[0];
    assert.equal(uncertain.reconciliation?.required, true);
    await assert.rejects(env.missions.reconcile(id, uncertain.id, "retry", "workstation"), PLACES_FULL);
    assert.deepEqual(env.missions.store.steps(id)[0].reconciliation, uncertain.reconciliation);
    assert.equal(env.missions.mission(id).state, "waiting_for_user");
  } finally { await env.cleanup(); }
});
test("places: an answer to a permission question is never refused because all are taken", async () => {
  const env = await setup();
  try {
    noRetries(env);
    const outside = (name: string) => ({ role: "Writer", objective: "write", executor: { kind: "capability", action: "filesystem.write", params: { path: join(env.dir, name), content: "x" } } });
    const asking: string[] = [];
    for (const name of ["allowed.txt", "denied.txt"]) {
      const id = env.missions.create({ objective: "Write", mode: "fast", origin: "workstation", steps: [outside(name)] }).id;
      env.missions.approve(id, "workstation");
      await until(() => env.missions.mission(id).state === "waiting_for_user", "a question");
      asking.push(id);
    }
    for (let n = 0; n < 4; n++) await runningMission(env);
    const question = (id: string) => env.missions.store.requests(id)[0].id;
    await env.missions.respond(question(asking[0]), "allow_once", "workstation");
    await until(() => env.missions.mission(asking[0]).state === "completed", "the allowed write");
    await env.missions.respond(question(asking[1]), "deny", "workstation");
    await until(() => env.missions.mission(asking[1]).state === "failed", "the denied write");
  } finally { await env.cleanup(); }
});
test("places: a worker is held back by missions that run, not by missions that only wait", async () => {
  const env = await setup();
  try {
    noRetries(env);
    const parent = await runningMission(env);
    for (let n = 0; n < 4; n++) await forgottenMission(env);
    const worker = () => env.missions.create({ objective: "Worker task", mode: "fast", origin: "personal-agent:1:worker", steps: [model("Worker", "Read the notes", [], { access: "read" })] }).id;
    assert.deepEqual(env.missions.deriveWorkerAuthorization(worker(), parent.id).reasons, []);
    for (let n = 0; n < 2; n++) await runningMission(env);
    assert.deepEqual(env.missions.deriveWorkerAuthorization(worker(), parent.id).reasons, ["4 missions are already running, which is the limit"]);
  } finally { await env.cleanup(); }
});

// ── refusals the owner can read ──────────────────────────────────────────────
const refused = (message: string) => ({ name: "CommandRefusedError", message });
const asOwner = (env: Env, action: string, data: Record<string, unknown>) => missionCommand(env.missions, action, data, { local: true, actor: "workstation" });
test("refusals: settings that cannot be right say so, and none of them is saved", async () => {
  const env = await setup();
  try {
    const before = JSON.stringify(env.missions.config());
    for (const [patch, message] of [
      [{ browserHeadless: false, enabled: "yes" }, "enabled must be true or false."],
      [{ browserHeadless: false, triggersEnabled: 1 }, "triggersEnabled must be true or false."],
      [{ browserHeadless: 0 }, "browserHeadless must be true or false."],
      [{ browserHeadless: false, limits: { places: 4 } }, "Unknown mission limit places."],
      [{ browserHeadless: false, limits: { maxActiveMissions: 11 } }, "maxActiveMissions must be an integer from 1 to 10."],
    ] as [Record<string, unknown>, string][]) await assert.rejects(asOwner(env, "mission.configure", patch), refused(message));
    assert.equal(JSON.stringify(env.missions.config()), before);
    assert.throws(() => env.missions.create({ objective: "x".repeat(8001), mode: "fast", origin: "workstation" }), refused("Mission objective must be 1–8,000 characters."));
    assert.equal(env.missions.store.missions().length, 0);
  } finally { await env.cleanup(); }
});
test("refusals: a mission that has ended, or whose Stop still runs, says so", async () => {
  const env = await setup();
  try {
    const { id } = await runningMission(env);
    const first = env.missions.stop(id, "workstation");
    await assert.rejects(asOwner(env, "mission.stop", { id }), refused("Bunny is already stopping this Mission, and notes it as soon as it can save."));
    await first;
    const before = everything(env, id);
    await assert.rejects(asOwner(env, "mission.stop", { id }), refused("Mission has already ended."));
    await assert.rejects(asOwner(env, "mission.revoke_batch", { missionId: id, batchId: "none" }), refused("Unknown approval batch for this mission."));
    assert.equal(everything(env, id), before);
  } finally { await env.cleanup(); }
});
test("refusals: a Stop that is refused after the owner's decision was recorded is no refusal", async () => {
  const env = await setup();
  try {
    const { id, runs } = await runningMission(env, [model("Coding", "edit", [], { access: "write" })]);
    runs[0].finish({ ok: false, output: "", error: "provider crashed" });
    await until(() => env.missions.mission(id).state === "waiting_for_user", "paused for reconciliation");
    await env.missions.stop(id, "workstation");
    const uncertain = env.missions.store.steps(id)[0];
    // "Refused" would tell the app that nothing was executed, but the decision is saved.
    await assert.rejects(env.missions.reconcile(id, uncertain.id, "stop", "workstation"), { name: "Error", message: "Mission has already ended." });
    assert.equal(env.missions.store.steps(id)[0].reconciliation?.required, false);
  } finally { await env.cleanup(); }
});
test("refusals: a plan whose provider scope no longer fits asks for a new plan", async () => {
  const env = await setup();
  try {
    const id = planned(env), mission = env.missions.mission(id), scope = mission.requestedScope!;
    env.missions.store.saveMission({ ...mission, requestedScope: { ...scope, providers: { ...scope.providers, sessions: undefined } } });
    const before = everything(env, id);
    await assert.rejects(asOwner(env, "mission.approve", { id }), refused("Provider execution scope changed or is missing; replan and review the new scope before approval."));
    assert.equal(everything(env, id), before);
  } finally { await env.cleanup(); }
});
test("refusals: a small batch that can no longer be granted says why and leaves the question open", async () => {
  const env = await setup();
  try {
    const id = env.missions.create({ objective: "Write", mode: "fast", origin: "workstation", steps: [{ role: "Writer", objective: "write", executor: { kind: "capability", action: "filesystem.write", params: { path: join(env.dir, "outside.txt"), content: "x" } } }] }).id;
    env.missions.approve(id, "workstation");
    await until(() => env.missions.mission(id).state === "waiting_for_user", "a question");
    const store = env.missions.store, question = store.requests(id)[0], authorizationId = env.missions.mission(id).authorizationId!, live = store.authorization(authorizationId)!;
    store.saveRequest({ ...question, batchOffer: { actions: ["filesystem.write"], maxActions: 2, ttlMs: 1000 } as never });
    const answer = () => asOwner(env, "mission.respond", { requestId: question.id, decision: "allow_batch" });
    store.saveAuthorization({ ...live, expiresAt: Date.now() - 1 });
    await assert.rejects(answer(), refused("The mission authorization expired; approve the mission again to grant a fresh batch."));
    store.saveAuthorization({ ...live, revokedAt: Date.now() });
    await assert.rejects(answer(), refused("The mission authorization was revoked."));
    store.saveAuthorization(live);
    await assert.rejects(answer(), refused("The planned batch changed; a new approval is required."));
    assert.equal(store.request(question.id).resolvedAt, null);
  } finally { await env.cleanup(); }
});
test("refusals: a task of a mission cannot move to a Codex that is not allowed there, and an agent's missing scope is named", async () => {
  const env = await setup({ providers: ["codex", "claude"] });
  try {
    const id = planned(env);
    assert.throws(() => env.missions.adjustAgentAuthorization(id, 1, {}), refused("No Agentic scope to adjust."));
    assert.throws(() => env.missions.reauthorizeAgent(id, 1, "workstation"), refused("No historical Agentic authorization."));
    const task = env.tasks.submit({ prompt: "Read", mode: "fast", override: "claude" });
    const child = { ...env.db.get(task.id), mission: { missionId: id, stepId: env.missions.store.steps(id)[0].id } };
    env.db.write(child, "task.created", "a child from before scopes existed");
    assert.throws(() => env.missions.retargetTask(task.id, "codex"), refused("Mission retarget has no approved execution scope."));
    assert.equal(env.db.get(task.id).provider, "claude");
  } finally { await env.cleanup(); }
});

test("mission stop cancels only its own children and never auto-retries", async () => {
  const env = await setup();
  try {
    const unrelated = env.tasks.submit({ prompt: "Unrelated direct work", mode: "fast" }); env.tasks.approve(unrelated.id);
    const view = env.missions.create({ objective: "Long", mode: "fast", origin: "workstation", steps: [model("A", "a"), model("B", "b")] });
    env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 3, "children");
    const stopped = await env.missions.stop(view.id, "workstation");
    assert.equal(stopped.state, "stopped");
    assert.deepEqual(env.launched.filter((l) => l.task.mission).map((l) => l.stopped), [true, true]);
    assert.equal(env.launched[0].stopped, false, "unrelated task untouched");
    assert.equal(env.db.get(unrelated.id).state, "running");
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(env.launched.length, 3, "user stop is not retried");
    assert.ok(env.missions.store.steps(view.id).every((s) => s.state === "stopped"));
    await assert.rejects(env.missions.stop(view.id, "workstation"), /already ended/);
    env.launched[0].finish({ ok: true, output: "unrelated done" });
  } finally { await env.cleanup(); }
});
test("out-of-envelope capability asks; deny fails the step; allow-once runs only that action", async () => {
  const env = await setup();
  try {
    const outside = join(tmpdir(), `bunny-outside-${Date.now()}.txt`);
    const view = env.missions.create({ objective: "Write", mode: "fast", origin: "workstation", steps: [{ role: "Writer", objective: "write", executor: { kind: "capability", action: "filesystem.write", params: { path: outside, content: "x" } } }, { role: "Notifier", objective: "notify", executor: { kind: "capability", action: "notifications.send", params: { title: "after" } } }] });
    env.missions.approve(view.id, "workstation");
    await until(() => env.missions.mission(view.id).state === "waiting_for_user", "permission wait");
    const request = env.missions.store.requests(view.id)[0];
    assert.equal(request.action, "filesystem.write"); assert.match(request.reason, /outside the approved write scope/);
    assert.ok(env.missions.inbox.recent().some((e) => e.kind === "requires_approval" && e.requestId === request.id));
    await env.missions.respond(request.id, "deny", "workstation");
    assert.ok(env.missions.inbox.recent().filter((e) => e.requestId === request.id).every((e) => e.acknowledgedAt), "answered requests leave the inbox");
    await until(() => ["failed"].includes(env.missions.mission(view.id).state), "failure after deny");
    assert.equal(env.missions.store.steps(view.id)[0].failure?.category, "permission_denied");
    assert.equal(env.missions.store.runs({ missionId: view.id }).filter((r) => r.action === "filesystem.write").length, 0, "nothing was written");
    // A fresh mission: allow once.
    const second = env.missions.create({ objective: "Write2", mode: "fast", origin: "workstation", steps: [{ role: "Writer", objective: "write", executor: { kind: "capability", action: "filesystem.write", params: { path: outside, content: "allowed once" } } }] });
    env.missions.approve(second.id, "workstation");
    await until(() => env.missions.store.requests(second.id).length === 1, "request");
    // T9R-F01: a paired device never authorizes a write outside the reviewed envelope; the workstation's allow-once does.
    const secondRequest = env.missions.store.requests(second.id)[0];
    await assert.rejects(env.missions.respond(secondRequest.id, "allow_once", "device:phone"), /Approval required on Windows Host/);
    assert.equal(env.missions.store.request(secondRequest.id).resolvedAt, null, "the device refusal leaves the ask open");
    assert.ok(!existsSync(outside), "nothing written on the device's answer");
    await env.missions.respond(secondRequest.id, "allow_once", "workstation");
    await until(() => env.missions.mission(second.id).state === "completed", "completion after allow once");
    assert.ok(env.missions.memory.entries(second.id).some((m) => m.kind === "user_decision" && m.verified && /allowed once/.test(m.key)));
    rmSync(outside, { force: true });
  } finally { await env.cleanup(); }
});
test("a child outside the envelope waits for the user; approving it launches it as a user approval", async () => {
  const env = await setup();
  try {
    const view = env.missions.create({ objective: "Child", mode: "fast", origin: "workstation", steps: [model("A", "a")] });
    const approved = env.missions.approve(view.id, "workstation", false);
    const envelope = env.missions.store.authorization(approved.authorizationId!)!;
    // An authorization that expired before launch: the child is routed but must not launch on the old approval.
    env.missions.store.saveAuthorization({ ...envelope, expiresAt: Date.now() - 1 });
    env.missions.start(env.missions.mission(view.id));
    await until(() => env.missions.store.requests(view.id).length === 1, "provider request");
    const request = env.missions.store.requests(view.id)[0];
    assert.equal(request.action, "provider.execute"); assert.match(request.reason, /authorization expired/);
    assert.equal(env.launched.length, 0, "nothing launched outside the envelope");
    await env.missions.respond(request.id, "allow_once", "workstation");
    await until(() => env.launched.length === 1, "launch after explicit approval");
    const child = env.db.get(env.launched[0].task.id);
    assert.equal(child.approval?.kind, "user", "recorded as the user's own approval, not a delegated one");
    assert.ok(env.db.taskEvents(child.id).some((e) => e.type === "approval.accepted"));
    env.launched[0].finish({ ok: true, output: "done" });
    await until(() => env.missions.mission(view.id).state === "completed", "completion");
  } finally { await env.cleanup(); }
});
test("deterministic steps use zero model calls and verification is Bunny's own", async () => {
  const env = await setup();
  try {
    writeFileSync(join(env.root, "package.json"), JSON.stringify({ scripts: { test: "node -e \"process.exit(0)\"" } }));
    const view = env.missions.create({ objective: "Write and check", mode: "fast", origin: "workstation", steps: [
      { role: "Writer", objective: "write file", executor: { kind: "capability", action: "filesystem.write", params: { path: "out.txt", content: "BUNNY" } }, verification: [{ kind: "file_exists", path: "out.txt", contains: "BUNNY" }] },
      { role: "Checker", objective: "run node", dependsOn: [0], executor: { kind: "capability", action: "terminal.exec", params: { command: "node", args: ["-e", "console.log('ok')"] } }, verification: [{ kind: "command", command: "node", args: ["-e", "process.exit(3)"], expectExit: 3 }] },
    ] });
    env.missions.approve(view.id, "workstation");
    await until(() => ["completed", "failed", "waiting_for_user"].includes(env.missions.mission(view.id).state), "deterministic mission", 20_000);
    const done = env.missions.get(view.id);
    assert.equal(done.mission.state, "completed", JSON.stringify(done.mission.steps.map((s) => s.failure)));
    assert.equal(env.launched.length, 0, "no provider was used");
    assert.equal(done.mission.result?.verifiedSteps, 2);
    assert.equal(done.mission.accounting.externalModelCalls, 0);
    assert.ok(done.memory.some((m) => m.kind === "verified_fact" && m.verified));
    assert.ok(done.mission.steps.every((s) => s.accounting.deterministic));
  } finally { await env.cleanup(); }
});
test("self-evolving: the same routine completed in three Missions becomes a candidate skill, never an active one", async () => {
  const env = await setup();
  try {
    const node = (code: string) => ({ kind: "capability" as const, action: "terminal.exec", params: { command: "node", args: ["-e", code] } });
    for (let n = 0; n < 3; n++) {
      assert.equal(env.missions.skills.list().filter((skill) => skill.id.startsWith("learned.")).length, 0, "nothing is learned before the third Mission");
      const view = env.missions.create({ objective: `Routine ${n}`, mode: "fast", origin: "workstation", steps: [
        { role: "Lint", objective: "lint", executor: node("console.log('lint')") },
        { role: "Test", objective: "test", dependsOn: [0], executor: node("console.log('test')") },
      ] });
      env.missions.approve(view.id, "workstation");
      await until(() => ["completed", "failed", "waiting_for_user"].includes(env.missions.mission(view.id).state), `routine mission ${n}`, 20_000);
      assert.equal(env.missions.mission(view.id).state, "completed");
    }
    const learned = env.missions.skills.list().filter((skill) => skill.id.startsWith("learned."));
    assert.equal(learned.length, 1);
    assert.equal(learned[0].status, "candidate");
    assert.deepEqual(learned[0].steps.map((step) => step.params.args), [["-e", "console.log('lint')"], ["-e", "console.log('test')"]]);
    assert.ok(env.db.events().some((event) => event.type === "skill.learned"));
  } finally { await env.cleanup(); }
});
test("a deterministic skill mission carries its own commands in the envelope and runs without extra prompts", async () => {
  const env = await setup();
  try {
    writeFileSync(join(env.root, "package.json"), JSON.stringify({ scripts: { test: "node -e \"console.log('demo ok')\"" } }));
    const view = env.missions.create({ objective: "Run the tests", mode: "fast", origin: "workstation" });
    assert.equal(view.requestedScope?.terminal.enabled, true);
    assert.deepEqual(view.requestedScope?.terminal.commands, ["npm"]);
    assert.ok(view.requestedScope?.terminal.executables?.length, "approval pins npm's real executable and CLI prefix");
    env.missions.approve(view.id, "workstation");
    await until(() => ["completed", "failed", "waiting_for_user"].includes(env.missions.mission(view.id).state), "skill mission", 30_000);
    assert.equal(env.missions.mission(view.id).state, "completed", JSON.stringify(env.missions.store.steps(view.id)[0].failure));
    assert.equal(env.missions.store.requests(view.id).length, 0, "no permission prompt for what was approved");
    assert.equal(env.launched.length, 0);
    assert.throws(() => env.missions.create({ objective: "x", mode: "fast", origin: "workstation", steps: [{ role: "A", objective: "a", executor: { kind: "skill", skillId: "no.such.skill" } }] }).state === "failed" ? (() => { throw new Error("planning failed"); })() : null, /planning failed/);
  } finally { await env.cleanup(); }
});
// T13.3 N-C baseline change: a write step that failed verification may already have changed the workspace, so the
// automatic repair became pause → owner reconciliation → repair (the repair still carries the failure in context).
test("verification failure triggers a bounded repair attempt with the failure in context", async () => {
  const env = await setup();
  try {
    env.missions.configure({ limits: { maxRetriesPerStep: 1 } }, "test");
    const view = env.missions.create({ objective: "Make file", mode: "fast", origin: "workstation", steps: [model("Coding", "create done.txt", [], { access: "write", verification: [{ kind: "file_exists", path: "done.txt" }] })] });
    env.missions.approve(view.id, "workstation");
    await until(() => env.launched.length === 1, "first attempt");
    env.launched[0].finish({ ok: true, output: "I created done.txt and it works." });
    await until(() => env.missions.mission(view.id).state === "waiting_for_user", "paused for reconciliation");
    const paused = env.missions.store.steps(view.id)[0];
    assert.deepEqual([paused.state, paused.reconciliation?.required, env.launched.length], ["failed", true, 1], "no automatic write replay");
    await env.missions.reconcile(view.id, paused.id, "retry", "workstation");
    await until(() => env.launched.length === 2, "repair attempt");
    assert.match(env.launched[1].task.prompt, /did not pass Bunny's checks/);
    writeFileSync(join(env.launched[1].task.cwd!, "done.txt"), "ok");
    env.launched[1].finish({ ok: true, output: "fixed" });
    await until(() => env.missions.mission(view.id).state === "completed", "completion");
    const s = env.missions.store.steps(view.id)[0];
    assert.equal(s.attempts[0].category, "verification_failed"); assert.equal(s.result?.verified, true);
  } finally { await env.cleanup(); }
});
test("unconfigured connectors report unconfigured, never success", async () => {
  const env = await setup();
  try {
    const sms = env.missions.bus.list().find((c) => c.id === "sms")!;
    assert.equal(sms.availability, "unconfigured");
    assert.ok(sms.actions.every((a) => !a.implemented));
    const outcome = await env.missions.bus.request({ action: "phone.start_call", params: { to: "+10000000000" }, missionId: null, stepId: null, envelope: null, origin: "workstation", cwd: env.root, roots: [env.root], direct: { confirmed: true } });
    assert.notEqual(outcome.run?.status, "succeeded");
    assert.equal(outcome.decision.decision, "deny");
    const view = env.missions.create({ objective: "Text", mode: "fast", origin: "workstation", steps: [{ role: "Messenger", objective: "sms", executor: { kind: "capability", action: "sms.receive_message", params: {} } }] });
    env.missions.approve(view.id, "workstation");
    await until(() => ["failed", "waiting_for_user"].includes(env.missions.mission(view.id).state), "unconfigured outcome");
    const s = env.missions.store.steps(view.id)[0];
    assert.notEqual(s.state, "completed");
  } finally { await env.cleanup(); }
});
test("capability registry enforces namespacing and unique ids", async () => {
  const env = await setup();
  try {
    assert.throws(() => env.missions.bus.register(new FilesystemCapability()), /already registered/);
    const bad: CapabilityAdapter = { manifest: { id: "zzz", version: "1", description: "", locality: "local", platforms: "any", events: [], cost: { kind: "unknown", note: "" }, adapter: "", actions: [manifest("other.act", "READ")] }, health: async () => ({ availability: "available", detail: "" }), execute: async () => ({ ok: true, status: "succeeded", summary: "", output: null, evidence: [] }) };
    assert.throws(() => env.missions.bus.register(bad), /namespaced/);
    assert.equal(env.missions.bus.availability("nothing.here"), "unsupported");
  } finally { await env.cleanup(); }
});
test("feature flag off: mission commands refused, snapshot reports disabled, direct tasks unchanged", async () => {
  const env = await setup({ enabled: false });
  try {
    assert.throws(() => env.missions.create({ objective: "x", mode: "fast", origin: "workstation" }), /Missions are disabled/);
    assert.deepEqual(env.missions.snapshot().missions, []);
    assert.equal(env.missions.snapshot().enabled, false);
    const before = env.db.events().length;
    const task = env.tasks.submit({ prompt: "Direct", mode: "fast" }); env.tasks.approve(task.id);
    env.launched[0].finish({ ok: true, output: "done" });
    await until(() => env.db.get(task.id).state === "completed", "direct completion");
    // M-A-3 T3 adds routing.classified/selected (submit-time) and routing.revalidated (launch
    // gate) to the direct-task flow. MA4-S3-T1R3 records execution.classified beside task.created.
    // The approval → executor → completion shape is unchanged.
    assert.deepEqual(env.db.events().slice(before).map((e) => e.type).filter((t) => !t.startsWith("agent.") && t !== "session.recorded"), ["task.created", "execution.classified", "routing.classified", "routing.selected", "routing.started", "approval.required", "routing.revalidated", "approval.accepted", "executor.starting", "task.completed"]);
    assert.equal(env.missions.inbox.recent().length, 0, "no inbox writes while disabled");
  } finally { await env.cleanup(); }
});
test("budget: external model calls beyond the envelope fall back to local or fail as budget_exceeded", async () => {
  const env = await setup({ providers: ["claude"] });
  try {
    const view = env.missions.create({ objective: "Budget", mode: "fast", origin: "workstation", steps: [model("A", "a"), model("B", "b"), model("C", "c")] });
    const authorized = env.missions.approve(view.id, "workstation", false);
    const envelope = env.missions.store.authorization(authorized.authorizationId!)!;
    env.missions.store.saveAuthorization({ ...envelope, budget: { ...envelope.budget, maxExternalModelCalls: 2 } });
    env.missions.start(env.missions.mission(view.id));
    await until(() => env.missions.store.steps(view.id).some((s) => s.failure?.category === "budget_exceeded"), "budget failure");
    assert.equal(env.launched.length, 2, "only two cloud calls launched");
    for (const l of env.launched) l.finish({ ok: true, output: "ok" });
    await until(() => env.missions.store.steps(view.id).filter((s) => s.state === "completed").length === 2, "both launched steps recorded");
    assert.equal(env.missions.mission(view.id).state, "waiting_for_user", "budget exhaustion waits for the user instead of spending more");
    assert.equal(env.missions.mission(view.id).accounting.externalModelCalls, 2);
  } finally { await env.cleanup(); }
});
test("MA1: mission children are routed on the step objective, not on Bunny's agent-prompt boilerplate", async () => {
  // Before: "read-only: do not modify any files … approved working folder" inferred requiresFilesystem for every
  // mission model step, so text-only (local) providers were never eligible and local-only missions could not run.
  const env = await setup({ providers: ["claude", "ollama"] });
  try {
    // Non-local mission: an agent step works in the approved folder, so text-only providers stay ineligible
    // (live M-A-1: a "Read README.md" step was otherwise routed to text-only Ollama).
    const open = env.missions.create({ objective: "Open", mode: "fast", origin: "workstation", steps: [model("Reader", "Read README.md and report the secret word")] });
    env.missions.approve(open.id, "workstation");
    await until(() => env.launched.length === 1, "open launch");
    assert.equal(env.launched[0].task.routingPrompt, "Read README.md and report the secret word");
    assert.match(env.launched[0].task.prompt, /do not modify any files/, "the provider still receives the full agent prompt");
    assert.equal(env.launched[0].task.constraints?.requiresFilesystem, true);
    assert.equal(env.launched[0].task.provider, "claude");
    env.launched[0].finish({ ok: true, output: "done" });
    await until(() => env.missions.mission(open.id).state === "completed", "open completion");
    // Local-only mission: the step objective decides, not Bunny's boilerplate.
    const local = env.missions.create({ objective: "Local", mode: "fast", origin: "workstation", localOnly: true, steps: [model("Writer", "Write two sentences about unit tests"), model("Reader", "Read the README file and list its headings")] });
    env.missions.approve(local.id, "workstation");
    await until(() => env.launched.length === 2 && env.missions.store.steps(local.id).some((s) => s.state === "failed"), "local text launch and file step refusal");
    assert.equal(env.launched[1].task.provider, "ollama", "a local-only text step can use the local text-only model");
    assert.equal(env.launched[1].task.constraints?.requiresFilesystem, false);
    const reader = env.missions.store.steps(local.id).find((s) => s.role === "Reader")!;
    assert.equal(reader.failure?.category, "provider_unavailable", "file work stays impossible without a local filesystem-capable agent (fails closed)");
    const asks = env.db.missionEvents(local.id, []).filter((event) => event.type === "mission.waiting_for_user").at(-1)?.detail ?? "";
    assert.match(asks, /No ready executor can satisfy/, "the person asked for help is told what is missing");
    env.launched[1].finish({ ok: true, output: "two sentences" });
    const direct = env.tasks.submit({ prompt: "Write two sentences about unit tests", mode: "fast" });
    assert.equal(direct.routingPrompt, undefined, "direct tasks are unchanged");
  } finally { await env.cleanup(); }
});
test("MA1: Ollama locality is per model: local-only missions get a local model; a cloud-hosted tag is never launched as local", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-ma1-ollama-"));
  const root = join(dir, "project"); mkdirSync(root);
  const db = new HostDatabase(join(dir, "host.sqlite"));
  const launched: Launched[] = [];
  const base = fakeAdapter("ollama", launched);
  // As observed on the M-A-1 workstation: the first installed tag proxies to ollama.com.
  const ollama: ProviderAdapter = { ...base, detect: async () => ({ ...ready("ollama"), current_model: "deepseek-v4.1-flash:cloud", models: ["deepseek-v4.1-flash:cloud", "qwen2.5-coder:7b"], remoteModels: ["deepseek-v4.1-flash:cloud"] }) };
  const tasks = new TaskManager(db, root, [ollama], { modelRegistry: new ModelCapabilityRegistry(db, { availableProviders: () => [] }) });
  await tasks.discover();
  const missions = new MissionManager(tasks, { dataDirectory: dir, adapters: [] });
  missions.configure({ enabled: true }, "test");
  try {
    const local = missions.create({ objective: "Summarize", mode: "fast", origin: "workstation", localOnly: true, steps: [model("Writer", "Summarize hello")] });
    missions.approve(local.id, "workstation");
    await until(() => launched.length === 1, "local launch");
    assert.equal(launched[0].task.model, "qwen2.5-coder:7b", "a local-only envelope never launches a cloud-hosted tag");
    launched[0].finish({ ok: true, output: "hello" });
    await until(() => missions.mission(local.id).state === "completed", "local completion");
    assert.equal(missions.mission(local.id).accounting.localModelCalls, 1);
    assert.equal(missions.mission(local.id).accounting.externalModelCalls, 0);

    // A non-local agent step needs a filesystem-capable provider, so text-only Ollama (and its cloud tag) is never launched.
    const open = missions.create({ objective: "Summarize", mode: "fast", origin: "workstation", providers: ["ollama"], steps: [model("Writer", "Summarize hello")] });
    missions.approve(open.id, "workstation");
    await until(() => missions.store.steps(open.id)[0].state === "failed", "open step refused");
    assert.equal(missions.store.steps(open.id)[0].failure?.category, "provider_unavailable");
    assert.equal(launched.length, 1, "the cloud-hosted tag was never launched");
    // Per-model accounting itself: the same provider counts as external for its cloud tag.
    const live = tasks.live().find((p) => p.id === "ollama")!;
    assert.equal(runsLocally(live, "deepseek-v4.1-flash:cloud"), false);
    assert.equal(runsLocally(live, "qwen2.5-coder:7b"), true);
  } finally { await missions.close(); db.close(); rmSync(dir, { recursive: true, force: true }); }
});
test("recovery after a Host restart: interrupted steps are reported, never resumed; retry starts a fresh child", async () => {
  const first = await setup();
  const dir = mkdtempSync(join(tmpdir(), "bunny-recover-"));
  let missionId = "";
  try {
    const view = first.missions.create({ objective: "Interrupted", mode: "fast", origin: "workstation", steps: [model("A", "a")] });
    missionId = view.id;
    first.missions.approve(view.id, "workstation");
    await until(() => first.launched.length === 1, "launch");
    // A crash leaves exactly the durable state at this instant: snapshot it and open it as a new Host.
    first.db.db.exec(`VACUUM INTO '${join(dir, "host.sqlite").replaceAll("'", "''")}'`);
  } catch (error) { await first.cleanup(); rmSync(dir, { recursive: true, force: true }); throw error; }
  const second = await setup({ dir, root: first.root });
  try {
    const mission = second.missions.mission(missionId);
    assert.equal(mission.state, "waiting_for_user");
    assert.ok(mission.recovery && /not resumed/.test(mission.recovery.detail));
    const s = second.missions.store.steps(missionId)[0];
    assert.equal(s.failure?.category, "host_restart"); assert.equal(s.attempts[0].outcome, "interrupted");
    const oldChild = second.db.get(s.attempts[0].taskId!);
    assert.equal(oldChild.state, "failed"); assert.match(oldChild.error!, /cannot reattach/);
    assert.ok(second.missions.get(missionId).events.some((e) => e.type === "mission.recovered"));
    assert.equal(second.launched.length, 0, "nothing was relaunched automatically");
    second.missions.retry(missionId, "workstation");
    await until(() => second.launched.length === 1, "fresh retry");
    assert.notEqual(second.launched[0].task.id, oldChild.id, "a new child task, not a resumed one");
    second.launched[0].finish({ ok: true, output: "fresh" });
    await until(() => second.missions.mission(missionId).state === "completed", "completion");
  } finally {
    await second.cleanup();
    // The old Host's mission layer is gone too, so ending its orphaned session schedules nothing.
    await first.missions.close();
    first.launched[0].finish({ ok: false, output: "", error: "old process gone" });
    await new Promise((r) => setTimeout(r, 30)); await first.cleanup();
  }
});
test("migration: a pre-M-A-0 database keeps every row and gains the additive schema idempotently", () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-migrate-"));
  const path = join(dir, "host.sqlite");
  try {
    // The v2 schema exactly as the previous Host created it, with data.
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE tasks(id TEXT PRIMARY KEY, record TEXT NOT NULL); CREATE TABLE projects(id TEXT PRIMARY KEY, record TEXT NOT NULL);
      CREATE TABLE events(sequence INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL, task_id TEXT, detail TEXT NOT NULL);
      CREATE TABLE outcomes(task_id TEXT PRIMARY KEY, provider TEXT NOT NULL, task_type TEXT NOT NULL, completed INTEGER NOT NULL, verified INTEGER NOT NULL, duration_ms INTEGER NOT NULL);
      CREATE TABLE devices(id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER);
      CREATE TABLE migrations(key TEXT PRIMARY KEY); PRAGMA user_version=2;`);
    const oldTask = JSON.stringify({ id: "old-1", title: "Old", prompt: "Old", projectId: null, mode: "fast", state: "completed", provider: "codex", model: "m", decision: { task_type: "general" }, manual: false, createdAt: 1, startedAt: 1, finishedAt: 2, output: "x", error: null, logs: [], pauseSupported: false });
    old.prepare("INSERT INTO tasks VALUES(?,?)").run("old-1", oldTask);
    old.prepare("INSERT INTO events(at,type,task_id,detail) VALUES(?,?,?,?)").run(5, "task.completed", "old-1", "done");
    old.prepare("INSERT INTO devices VALUES(?,?,?,?,NULL)").run("d1", "Phone", "hash", 3);
    old.close();
    for (let open = 0; open < 2; open++) {
      const db = new HostDatabase(path); const store = new MissionStore(db);
      assert.equal(db.db.prepare("SELECT record FROM tasks WHERE id='old-1'").get()!.record, oldTask, "task record byte-identical");
      assert.deepEqual(db.events().map((e) => [e.type, e.taskId, e.detail, e.missionId]), [["task.completed", "old-1", "done", null]]);
      assert.equal((db.db.prepare("SELECT COUNT(*) n FROM devices").get() as { n: number }).n, 1);
      assert.equal((db.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 3);
      assert.equal(db.db.prepare("SELECT key FROM migrations WHERE key='ma0.missions.v1'").get()!.key, "ma0.missions.v1");
      assert.deepEqual(store.missions(), []);
      assert.equal(db.get("old-1").state, "completed");
      db.close();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("MA0R migration: old mission JSON stays byte-identical and missing provider authority fails closed", async () => {
  const env = await setup();
  try {
    const view = env.missions.create({ objective: "Old approval", mode: "fast", origin: "workstation", steps: [model("Research", "inspect", [], { access: "read" })] });
    const mission = env.missions.mission(view.id);
    delete mission.requestedScope!.providers.sessions;
    env.missions.store.saveMission(mission);
    const envelope = envelopeFrom(mission.requestedScope!, view.id, "workstation", 60_000);
    env.missions.store.saveAuthorization(envelope);
    const direct = env.tasks.submit({ prompt: "Legacy direct", mode: "fast" });
    const tables = ["tasks", "missions", "mission_steps", "mission_authorizations"];
    const records = (db: HostDatabase) => tables.map((table) => db.db.prepare(`SELECT record FROM ${table} ORDER BY id`).all());
    const before = records(env.db);
    await env.missions.close(); env.db.close();
    for (let reopen = 0; reopen < 2; reopen++) {
      const db = new HostDatabase(join(env.dir, "host.sqlite")); const store = new MissionStore(db);
      try {
        assert.deepEqual(records(db), before, "no JSON records rewritten or upgraded");
        assert.equal(db.get(direct.id).executionScope, undefined, "legacy direct tasks remain unscoped");
        assert.equal(store.mission(view.id).requestedScope!.providers.sessions, undefined);
        assert.match(taskViolation({ ...direct, cwd: env.root, mission: { missionId: view.id, stepId: view.steps[0].id }, executionScope: { access: "read" } }, store.authorization(envelope.id)!, false, 0, Date.now(), view.steps[0])!, /authority is missing/);
      } finally { db.close(); }
    }
    assert.equal(env.launched.length, 0, "migration starts no provider");
  } finally { await env.cleanup(); }
});
test("MA1: a direct task's approval item leaves the inbox once the task is approved or stopped", async () => {
  const env = await setup();
  try {
    const open = (taskId: string) => env.missions.inbox.recent().filter((e) => e.taskId === taskId && e.kind === "requires_approval" && !e.acknowledgedAt);
    const approved = env.tasks.submit({ prompt: "Direct task to approve", mode: "fast" });
    assert.equal(open(approved.id).length, 1, "a waiting direct task asks the user");
    env.tasks.approve(approved.id, "workstation");
    assert.equal(open(approved.id).length, 0, "approval answers the item");
    const stopped = env.tasks.submit({ prompt: "Direct task to stop", mode: "fast" });
    assert.equal(open(stopped.id).length, 1);
    await env.tasks.stop(stopped.id);
    assert.equal(open(stopped.id).length, 0, "a task that ended no longer needs approval");
    env.launched.forEach((run) => run.finish({ ok: true, output: "done" }));
  } finally { await env.cleanup(); }
});

test("local-only work that must open files is refused before a mission is saved, naming an agent that can do it", async () => {
  const env = await setup({ providers: ["ollama", "claude"] });
  try {
    const build = { objective: "Execute this approved plan:\n\nBuild a small game in index.html", mode: "fast" as const, origin: "workstation" };
    assert.throws(() => env.missions.create({ ...build, localOnly: true }), (error: Error) => error.name === "CommandRefusedError" && /Local only is on/.test(error.message) && /Claude/.test(error.message));
    assert.equal(env.missions.store.missions().length, 0, "nothing was saved");
    assert.equal(env.launched.length, 0, "nothing was sent anywhere");
    assert.equal(env.missions.create({ ...build, localOnly: false }).state, "waiting_for_approval");
    assert.equal(env.missions.create({ objective: "Summarize", mode: "fast", origin: "workstation", localOnly: true, steps: [model("Writer", "Summarize hello")] }).state, "waiting_for_approval", "text-only local work is still fine");
  } finally { await env.cleanup(); }
});

test("the owner's check is read as plain commands; what needs a shell is refused, not guessed", () => {
  assert.deepEqual(ownerCheck(`npm run lint && node -e "a b" 'c d'`), [{ command: "npm", args: ["run", "lint"] }, { command: "node", args: ["-e", "a b", "c d"] }]);
  for (const line of ["", "npm test | tail", "npm test; rm x", "echo $HOME", "npm test &", "a && ", "FOO=1 npm test", "ls *.ts", "echo `id`", 'echo "$(id)"', "a\nb", "a && b && c && d && e", "cd app && npm test", "/usr/bin/cd app", "ulimit -n 9 && npm test"]) assert.throws(() => ownerCheck(line), Error, line);
  assert.throws(() => ownerCheck('echo "open'), /not closed/);
  assert.equal(ownerCheck("scripts/hash && ./tools/wait").length, 2, "a script of the project may have such a name");
});

test("Bunny runs the owner's check itself, and work that fails it is not completed", async () => {
  for (const passes of [true, false]) {
    const env = await setup({ providers: ["claude"] });
    try {
      const check = `node -e "process.exit(${passes ? 0 : 3})"`, made = env.missions.create({ objective: "Fix the spelling in hello.txt", mode: "fast", origin: "workstation", check });
      const step = env.missions.store.steps(made.id).filter((one) => one.verification.some((check) => check.kind === "command")).at(-1)!;
      assert.deepEqual(step.verification.filter((one) => one.kind === "command"), [{ kind: "command", command: "node", args: ["-e", `process.exit(${passes ? 0 : 3})`], expectExit: 0, timeoutMs: 900_000 }]);
      assert.match(env.missions.mission(made.id).planning.rationale.join(" "), /runs your check itself: node -e/);
      env.missions.approve(made.id, "workstation");
      for (let i = 0; i < 400 && !["completed", "failed", "waiting_for_user"].includes(env.missions.mission(made.id).state); i++) { env.launched.splice(0).forEach((run) => run.finish({ ok: true, output: "All done, the check passes." })); await new Promise((done) => setTimeout(done, 25)); }
      const end = env.missions.mission(made.id), last = env.missions.store.step(step.id);
      if (passes) assert.deepEqual([end.state, last.result?.verified], ["completed", true]);
      else { assert.notEqual(end.state, "completed"); assert.match(JSON.stringify([end.failure, last]), /exit 3/); }
    } finally { await env.cleanup(); }
  }
});

test("a check that cannot run stops the Mission before it is made; a phone cannot set one; a new plan keeps it", async () => {
  const env = await setup({ providers: ["claude"] });
  try {
    const work = { objective: "Fix the spelling in hello.txt", mode: "fast" };
    assert.throws(() => env.missions.create({ ...work, mode: "fast", origin: "workstation", check: "no-such-program-here" }), /finds no program called "no-such-program-here"/);
    await assert.rejects(missionCommand(env.missions, "mission.create", { ...work, check: "node -v" }, { local: false, actor: "device:x" }), /requires workstation access/);
    const { mission } = await missionCommand(env.missions, "mission.create", { ...work, check: "node -v" }, { local: true, actor: "workstation" }) as { mission: { id: string } };
    await env.missions.replan(mission.id, "workstation");
    assert.ok(env.missions.store.steps(mission.id).some((step) => step.verification.some((one) => one.kind === "command" && one.args[0] === "-v")));
  } finally { await env.cleanup(); }
});

test("the owner's && stops at the first failure, and a check that can never run is refused before the work", async () => {
  const env = await setup({ providers: ["claude"] });
  try {
    const mark = join(env.root, "mark.txt"), work = { objective: "Fix the spelling in hello.txt", mode: "fast" as const, origin: "workstation" };
    writeFileSync(join(env.root, "check.mjs"), "");
    writeFileSync(join(env.root, "present.sh"), "exit 4\n");
    for (const check of ["./check.mjs", "tools/check.cmd", "./present.sh"]) assert.throws(() => env.missions.create({ ...work, check }), process.platform === "win32" && check.endsWith(".sh") ? /finds no program/ : /cannot start/);
    assert.throws(() => env.missions.create({ ...work, check: 5 as never }), /must be text/);
    const made = env.missions.create({ ...work, check: `sh present.sh && node -e "require('fs').writeFileSync('mark.txt','x')"` });
    env.missions.approve(made.id, "workstation");
    for (let i = 0; i < 400 && !["completed", "failed", "waiting_for_user"].includes(env.missions.mission(made.id).state); i++) { env.launched.splice(0).forEach((run) => run.finish({ ok: true, output: "Done." })); await new Promise((done) => setTimeout(done, 25)); }
    assert.notEqual(env.missions.mission(made.id).state, "completed");
    assert.equal(existsSync(mark), false, "the second command did not run");
    assert.match(JSON.stringify(env.missions.store.steps(made.id)), /not run, because the check before it failed/);
    assert.match(env.missions.store.steps(made.id).map((step) => step.attempts.map((one) => JSON.stringify(one)).join()).join() + JSON.stringify(env.missions.mission(made.id).failure), /sh present\.sh: exit 4/, "the failure names the command that failed");
  } finally { await env.cleanup(); }
});

test("in a plan of the owner's own the check comes after every change, whatever the order of the list", () => {
  const step = (key: string, access: "read" | "write", dependsOn: string[] = []) => ({ key, access, dependsOn, verification: [], executor: { kind: "model" } });
  const file = { ...step("file", "read"), executor: { kind: "capability", action: "filesystem.write", params: {} } };
  const plan = { complexity: "medium", rationale: [], steps: [step("late", "write", ["early"]), step("early", "write"), file, step("look", "read", ["late"])] } as unknown as Parameters<typeof withOwnerCheck>[0];
  const checked = withOwnerCheck(plan, [{ command: "npm", args: ["test"] }]).steps.filter((one) => one.verification.length);
  assert.deepEqual(checked.map((one) => [one.key, one.dependsOn]), [["file", ["late", "early"]]]);
});
