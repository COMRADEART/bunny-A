import { preferredNocaModel } from "./runtime.server.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildSanitizedEnv,
  createLocalNocaControllers,
  type NocaControllerAdapter,
} from "./controllers.server.ts";
import { NocaStaleStateError } from "./observations.server.ts";
import { NocaError, NocaRuntime } from "./runtime.server.ts";
import type { NocaProfile } from "./types.ts";

function makeFakeControllers(opts: {
  getFp: () => string;
  onExecute?: (action: string, args: Record<string, unknown>) => { ok: boolean; uncertain?: boolean; summary: string; payload: string };
}) {
  const executed: Array<{ action: string; args: Record<string, unknown> }> = [];
  const makeAdapter = (profile: NocaProfile): NocaControllerAdapter => ({
    async observe() {
      return {
        profile,
        targetFingerprint: opts.getFp(),
        summary: `obs:${profile}:${opts.getFp()}`,
        appOrUrl: profile === "terminal_use" ? "/workspace" : "TestApp",
        nodes: [{ nodeId: "n1", role: "item", name: "target", interactive: true }],
      };
    },
    async fingerprint() {
      return opts.getFp();
    },
    async execute(action, args) {
      executed.push({ action, args });
      if (opts.onExecute) return opts.onExecute(action, args);
      return { ok: true, summary: `Executed ${action}`, payload: `ok:${action}` };
    },
  });
  return {
    executed,
    controllers: {
      computer_use: makeAdapter("computer_use"),
      browser_use: makeAdapter("browser_use"),
      terminal_use: makeAdapter("terminal_use"),
    },
  };
}

test("NOCA rejects STALE_STATE when target fingerprint drifts between step() and approve()", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-noca-stale-"));
  try {
    let fp = "fp-initial";
    const fake = makeFakeControllers({ getFp: () => fp });
    const runtime = new NocaRuntime({
      stateFile: join(dir, "noca.json"),
      controllers: fake.controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
      runPlannerModel: async () => ({
        requirements: ["Write marker file"],
        steps: [
          {
            profile: "terminal_use",
            title: "Write hello.txt",
            action: "terminal.write_file",
            args: { path: "hello.txt", content: "hi" },
            readOnly: false,
            requirementIndices: [0],
            expectedEvidence: "hello.txt written",
          },
        ],
      }),
    });

    const planned = await runtime.plan({ goal: "Create hello.txt", profiles: ["terminal_use"], projectId: "p1" });
    const awaiting = await runtime.step(planned.id);
    assert.equal(awaiting.status, "awaiting_approval");
    assert.ok(awaiting.pendingCall);

    // Mutate live target fingerprint before approval!
    fp = "fp-drifted";

    await assert.rejects(
      () =>
        runtime.approve({
          runId: awaiting.id,
          callId: awaiting.pendingCall!.callId,
          callDigest: awaiting.pendingCall!.callDigest,
        }),
      (err: unknown) => err instanceof NocaStaleStateError && err.code === "STALE_STATE",
    );

    assert.equal(fake.executed.length, 0, "Drifted STALE_STATE must never execute controller action");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("NOCA enforces exact SHA-256 callDigest binding before executing mutating call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-noca-digest-"));
  try {
    const fake = makeFakeControllers({ getFp: () => "fp-stable" });
    const runtime = new NocaRuntime({
      stateFile: join(dir, "noca.json"),
      controllers: fake.controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
      runPlannerModel: async () => ({
        requirements: ["Run check command"],
        steps: [
          {
            profile: "terminal_use",
            title: "Run node version",
            action: "terminal.run",
            args: { argv: ["node", "-v"] },
            readOnly: false,
            requirementIndices: [0],
            expectedEvidence: "node exit 0",
          },
        ],
      }),
    });

    const planned = await runtime.plan({ goal: "Check node version", profiles: ["terminal_use"], projectId: "p1" });
    const awaiting = await runtime.step(planned.id);
    const pending = awaiting.pendingCall!;

    // Tampered digest must be rejected with zero execution
    await assert.rejects(
      () => runtime.approve({ runId: awaiting.id, callId: pending.callId, callDigest: "0".repeat(64) }),
      (err: unknown) => err instanceof NocaError && err.code === "APPROVAL_MISMATCH",
    );
    assert.equal(fake.executed.length, 0);

    // Wrong callId must be rejected with zero execution
    await assert.rejects(
      () => runtime.approve({ runId: awaiting.id, callId: "call_wrong", callDigest: pending.callDigest }),
      (err: unknown) => err instanceof NocaError && err.code === "APPROVAL_MISMATCH",
    );
    assert.equal(fake.executed.length, 0);

    // Exact match succeeds and records command_exit evidence
    const approved = await runtime.approve({ runId: awaiting.id, callId: pending.callId, callDigest: pending.callDigest });
    assert.equal(fake.executed.length, 1);
    assert.equal(approved.steps[0].state, "completed");
    assert.ok(approved.evidence.some((e) => e.kind === "command_exit"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("NOCA enforces reconciliation over blind replay when execution outcome is uncertain", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-noca-uncertain-"));
  try {
    let attempts = 0;
    const fake = makeFakeControllers({
      getFp: () => "fp-1",
      onExecute: () => {
        attempts += 1;
        return attempts === 1
          ? { ok: false, uncertain: true, summary: "Command timed out", payload: "" }
          : { ok: true, summary: "Succeeded after reconcile", payload: "ok" };
      },
    });
    const runtime = new NocaRuntime({
      stateFile: join(dir, "noca.json"),
      controllers: fake.controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
      runPlannerModel: async () => ({
        requirements: ["Run flaky task"],
        steps: [
          {
            profile: "terminal_use",
            title: "Run command",
            action: "terminal.run",
            args: { argv: ["echo", "hi"] },
            readOnly: false,
            requirementIndices: [0],
            expectedEvidence: "echo output",
          },
        ],
      }),
    });

    const planned = await runtime.plan({ goal: "Run command", profiles: ["terminal_use"], projectId: "p1" });
    const awaiting = await runtime.step(planned.id);
    const uncertain = await runtime.approve({
      runId: awaiting.id,
      callId: awaiting.pendingCall!.callId,
      callDigest: awaiting.pendingCall!.callDigest,
    });
    assert.equal(uncertain.status, "uncertain");

    // Blind replay MUST be blocked until reconcile() runs!
    await assert.rejects(
      () => runtime.step(uncertain.id),
      (err: unknown) => err instanceof NocaError && err.code === "RECONCILE_REQUIRED",
    );

    const reconciled = await runtime.reconcile(uncertain.id);
    assert.equal(reconciled.status, "planned");
    assert.ok(reconciled.evidence.some((e) => e.kind === "reconciliation"));

    // Now stepping is allowed again with fresh stateId
    const reAwaiting = await runtime.step(reconciled.id);
    assert.equal(reAwaiting.status, "awaiting_approval");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("NOCA Assessor blocks completion without real recorded evidence and strips fabricated IDs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-noca-assess-"));
  try {
    const fake = makeFakeControllers({ getFp: () => "fp-ok" });
    let fabricateEvidence = true;
    const runtime = new NocaRuntime({
      stateFile: join(dir, "noca.json"),
      controllers: fake.controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
      runPlannerModel: async () => ({
        requirements: ["Verify directory contents"],
        steps: [
          {
            profile: "terminal_use",
            title: "List dir",
            action: "terminal.list_dir",
            args: {},
            readOnly: true,
            requirementIndices: [0],
            expectedEvidence: "Directory listing",
          },
        ],
      }),
      runAssessorModel: async ({ evidence }) => ({
        summary: "Assessor check",
        requirements: [
          {
            id: "req_1",
            status: "satisfied",
            evidenceIds: fabricateEvidence ? ["ev_fabricated_fake"] : evidence.filter((e) => e.kind === "tool_output").map((e) => e.id),
            rationale: "test",
          },
        ],
      }),
    });

    const planned = await runtime.plan({ goal: "Inspect workspace", profiles: ["terminal_use"], projectId: "p1" });
    // Even if LLM assessor claims satisfied using a fabricated evidence ID -> blocked!
    const blocked = await runtime.assess(planned.id);
    assert.equal(blocked.status, "needs_evidence");
    assert.equal(blocked.assessment?.passed, false);
    assert.deepEqual(blocked.assessment?.requirements[0].evidenceIds, []);

    // Execute the real read-only step and assess with real evidence ID -> completed!
    await runtime.step(planned.id);
    fabricateEvidence = false;
    const passed = await runtime.assess(planned.id);
    assert.equal(passed.status, "completed");
    assert.equal(passed.assessment?.passed, true);
    assert.ok(passed.assessment!.requirements[0].evidenceIds.length >= 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("NOCA terminal_use enforces root confinement, secret blocking, and strips API keys from env", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-noca-sec-"));
  try {
    writeFileSync(join(dir, ".env"), "OPENAI_API_KEY=sk-secret\n");
    writeFileSync(join(dir, "safe.txt"), "hello-safe\n");

    const sanitized = buildSanitizedEnv({
      PATH: "/usr/bin:/bin",
      OPENAI_API_KEY: "sk-123",
      ANTHROPIC_API_KEY: "ant-456",
      BUNNY_HOST_TOKEN: "tok-789",
      GH_TOKEN: "ghp-000",
      CUSTOM_API_KEY: "custom-secret",
    });
    assert.equal(sanitized.PATH, "/usr/bin:/bin");
    assert.equal(sanitized.OPENAI_API_KEY, undefined);
    assert.equal(sanitized.ANTHROPIC_API_KEY, undefined);
    assert.equal(sanitized.BUNNY_HOST_TOKEN, undefined);
    assert.equal(sanitized.GH_TOKEN, undefined);
    assert.equal(sanitized.CUSTOM_API_KEY, undefined);

    const controllers = createLocalNocaControllers({ skyDriveRoot: dir });
    const ac = new AbortController();
    const obsRaw = await controllers.terminal_use.observe({ projectPath: dir, signal: ac.signal });
    const obs = { ...obsRaw, stateId: "st_test", capturedAt: Date.now(), expiresAt: Date.now() + 60_000 };

    // Traversal blocked
    await assert.rejects(() =>
      controllers.terminal_use.execute("terminal.read_file", { path: "../etc/passwd" }, { projectPath: dir, observation: obs, signal: ac.signal }),
    );
    // Absolute path outside root blocked
    await assert.rejects(() =>
      controllers.terminal_use.execute("terminal.read_file", { path: "/etc/passwd" }, { projectPath: dir, observation: obs, signal: ac.signal }),
    );
    // .env blocked
    await assert.rejects(() =>
      controllers.terminal_use.execute("terminal.read_file", { path: ".env" }, { projectPath: dir, observation: obs, signal: ac.signal }),
    );
    // Listing "." and confined root itself succeeds
    const listDot = await controllers.terminal_use.execute("terminal.list_dir", { path: "." }, { projectPath: dir, observation: obs, signal: ac.signal });
    assert.equal(listDot.ok, true);
    const listAbsRoot = await controllers.terminal_use.execute("terminal.list_dir", { path: dir }, { projectPath: dir, observation: obs, signal: ac.signal });
    assert.equal(listAbsRoot.ok, true);
    // Safe file allowed (relative and confined absolute)
    const ok = await controllers.terminal_use.execute("terminal.read_file", { path: "safe.txt" }, { projectPath: dir, observation: obs, signal: ac.signal });
    assert.equal(ok.ok, true);
    assert.match(ok.payload, /hello-safe/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("NOCA prefers an installed local Nemotron, never a hosted or embedding one, and otherwise Chat's default", () => {
  assert.equal(preferredNocaModel(["qwen3.5:9b", "nemotron-3.5-bolt:e4b"]), "nemotron-3.5-bolt:e4b");
  assert.equal(preferredNocaModel(["nemotron-3-super:cloud", "nemotron-embed:1b", "qwen3.5:9b"]), "qwen3.5:9b");
  assert.equal(preferredNocaModel(["nomic-embed-text:latest"]), null);
});
