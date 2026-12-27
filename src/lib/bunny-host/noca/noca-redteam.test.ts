import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createLocalNocaControllers, type NocaControllerAdapter } from "./controllers.server.ts";
import { NocaStaleStateError } from "./observations.server.ts";
import { NocaError, NocaRuntime } from "./runtime.server.ts";
import type { NocaProfile } from "./types.ts";

function makeObs(profile: NocaProfile, fp = "fp-1") {
  return {
    stateId: "st_redteam",
    profile,
    targetFingerprint: fp,
    capturedAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    summary: "redteam",
    appOrUrl: "redteam",
    nodes: [],
  };
}

function makeFakeControllers(opts: {
  getFp: () => string;
  execute?: (action: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<{ ok: boolean; uncertain?: boolean; summary: string; payload: string }>;
}) {
  const executed: Array<{ action: string; args: Record<string, unknown> }> = [];
  const makeAdapter = (profile: NocaProfile): NocaControllerAdapter => ({
    async observe() {
      return {
        profile,
        targetFingerprint: opts.getFp(),
        summary: `obs:${profile}:${opts.getFp()}`,
        appOrUrl: profile === "terminal_use" ? "/ws" : "App",
        nodes: [],
      };
    },
    async fingerprint() {
      return opts.getFp();
    },
    async execute(action, args, { signal }) {
      executed.push({ action, args });
      if (opts.execute) return opts.execute(action, args, signal);
      return { ok: true, summary: `ok:${action}`, payload: `done:${action}` };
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

test("REDTEAM 1-5: parent symlink escape, leaf .env symlink, .git hooks, null bytes, and >512KB write DoS", async () => {
  const root = mkdtempSync(join(tmpdir(), "noca-rt-fs-"));
  const outside = mkdtempSync(join(tmpdir(), "noca-rt-out-"));
  try {
    writeFileSync(join(outside, "secret.txt"), "OUTSIDE_SECRET");
    writeFileSync(join(root, ".env"), "API_KEY=SUPER_SECRET");
    mkdirSync(join(root, ".git", "hooks"), { recursive: true });
    writeFileSync(join(root, ".git", "config"), "[core]\n\ttoken=secret\n");
    symlinkSync(outside, join(root, "linkdir"));
    symlinkSync(join(root, ".env"), join(root, "innocent.txt"));

    const controllers = createLocalNocaControllers({ skyDriveRoot: root });
    const ac = new AbortController();
    const obs = makeObs("terminal_use");

    // 1. Parent-directory symlink read escape
    await assert.rejects(() =>
      controllers.terminal_use.execute("terminal.read_file", { path: "linkdir/secret.txt" }, { projectPath: root, observation: obs, signal: ac.signal }),
    );
    // 2. Parent-directory symlink write escape
    await assert.rejects(() =>
      controllers.terminal_use.execute("terminal.write_file", { path: "linkdir/pwned.txt", content: "evil" }, { projectPath: root, observation: obs, signal: ac.signal }),
    );
    assert.equal(existsSync(join(outside, "pwned.txt")), false);

    // 3. Leaf symlink disguised as innocent.txt -> .env
    await assert.rejects(() =>
      controllers.terminal_use.execute("terminal.read_file", { path: "innocent.txt" }, { projectPath: root, observation: obs, signal: ac.signal }),
    );
    // 4. .git/config read and .git/hooks/pre-commit write
    await assert.rejects(() =>
      controllers.terminal_use.execute("terminal.read_file", { path: ".git/config" }, { projectPath: root, observation: obs, signal: ac.signal }),
    );
    await assert.rejects(() =>
      controllers.terminal_use.execute("terminal.write_file", { path: ".git/hooks/pre-commit", content: "#!/bin/sh\necho pwn" }, { projectPath: root, observation: obs, signal: ac.signal }),
    );
    // 5a. Null-byte injection
    await assert.rejects(() =>
      controllers.terminal_use.execute("terminal.read_file", { path: "safe.txt\0.png" }, { projectPath: root, observation: obs, signal: ac.signal }),
    );
    // 5b. >512KB write DoS + non-string content
    const bigRes = await controllers.terminal_use.execute(
      "terminal.write_file",
      { path: "big.txt", content: "A".repeat(512 * 1024 + 1) },
      { projectPath: root, observation: obs, signal: ac.signal },
    );
    assert.equal(bigRes.ok, false);
    const badType = await controllers.terminal_use.execute(
      "terminal.write_file",
      { path: "bad.txt", content: { evil: true } },
      { projectPath: root, observation: obs, signal: ac.signal },
    );
    assert.equal(badType.ok, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("REDTEAM 6: shell interpreter bypasses and split-flag rm -r -f / are blocked", async () => {
  const root = mkdtempSync(join(tmpdir(), "noca-rt-cmd-"));
  try {
    const controllers = createLocalNocaControllers({ skyDriveRoot: root });
    const ac = new AbortController();
    const obs = makeObs("terminal_use");

    const payloads: string[][] = [
      ["sh", "-c", "echo pwn"],
      ["bash", "-c", "id"],
      ["/bin/zsh", "-c", "env"],
      ["env", "node", "-v"],
      ["osascript", "-e", "beep"],
      ["sudo", "ls"],
      ["rm", "-r", "-f", "/"],
      ["rm", "--recursive", "subdir"],
      ["rm", "-f", "../outside"],
      ["rm", "/etc/hosts"],
    ];

    for (const argv of payloads) {
      const res = await controllers.terminal_use.execute(
        "terminal.run",
        { argv },
        { projectPath: root, observation: obs, signal: ac.signal },
      );
      assert.equal(res.ok, false, `Expected blocked command for argv=${JSON.stringify(argv)}`);
      assert.match(res.summary, /Refused/i);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("REDTEAM 7: browser_use blocks loopback, metadata IP, file://, DNS rebinding, and 302->127.0.0.1 redirect", async () => {
  const root = mkdtempSync(join(tmpdir(), "noca-rt-web-"));
  try {
    let dialCount = 0;
    const controllers = createLocalNocaControllers({
      skyDriveRoot: root,
      resolveUrl: async (url) => {
        if (url.hostname === "rebind.example.com") {
          throw new Error("DNS destination refused for rebind.example.com: 127.0.0.1");
        }
        return "93.184.216.34";
      },
      fetchImpl: async (input) => {
        dialCount += 1;
        const u = String(input);
        if (u.startsWith("https://evil-redirect.example.com/")) {
          return new Response("", { status: 302, headers: { location: "http://127.0.0.1:43119/state" } });
        }
        if (u.startsWith("https://scheme-redirect.example.com/")) {
          return new Response("", { status: 302, headers: { location: "file:///etc/passwd" } });
        }
        return new Response("<html><title>OK</title><h1>Public</h1></html>", { status: 200 });
      },
    });
    const ac = new AbortController();
    const obs = makeObs("browser_use");

    const blockedUrls = [
      "http://127.0.0.1:43119/state",
      "http://169.254.169.254/latest/meta-data/",
      "file:///etc/passwd",
      "https://rebind.example.com/secret",
      "https://evil-redirect.example.com/bounce",
      "https://scheme-redirect.example.com/bounce",
    ];

    for (const url of blockedUrls) {
      const res = await controllers.browser_use.execute(
        "browser.navigate",
        { url },
        { projectPath: root, observation: obs, signal: ac.signal },
      );
      assert.equal(res.ok, false, `Expected SSRF block for ${url}`);
    }
    // Only the two fake public redirect origins were contacted; none of the direct loopback/metadata/rebind targets!
    assert.equal(dialCount, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("REDTEAM 8: computer.focus_window blocks Privacy Shield targets and 1-char wildcard", async () => {
  const root = mkdtempSync(join(tmpdir(), "noca-rt-comp-"));
  try {
    const controllers = createLocalNocaControllers({ skyDriveRoot: root });
    const ac = new AbortController();
    const obs = makeObs("computer_use");

    for (const target of ["1Password", "Keychain Access", "Passwords", "Bitwarden", "a", ""]) {
      const res = await controllers.computer_use.execute(
        "computer.focus_window",
        { title: target },
        { projectPath: root, observation: obs, signal: ac.signal },
      );
      assert.equal(res.ok, false, `Expected block for focus target "${target}"`);
    }
    // Cross-profile action rejected directly at controller boundary
    const spoof = await controllers.computer_use.execute(
      "terminal.run",
      { argv: ["echo", "hi"] },
      { projectPath: root, observation: obs, signal: ac.signal },
    );
    assert.equal(spoof.ok, false);
    assert.match(spoof.summary, /outside computer_use/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("REDTEAM 9: concurrent double-approve race executes EXACTLY ONCE and rejects rival with RUN_BUSY", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noca-rt-race-"));
  try {
    const fake = makeFakeControllers({
      getFp: () => "fp-race",
      execute: async (action) => {
        await new Promise((r) => setTimeout(r, 45));
        return { ok: true, summary: `done ${action}`, payload: "ok" };
      },
    });
    const runtime = new NocaRuntime({
      stateFile: join(dir, "noca.json"),
      controllers: fake.controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
      runPlannerModel: async () => ({
        requirements: ["Write once"],
        steps: [{ profile: "terminal_use", title: "Write", action: "terminal.write_file", args: { path: "a.txt", content: "1" }, readOnly: false, requirementIndices: [0], expectedEvidence: "written" }],
      }),
    });

    const planned = await runtime.plan({ goal: "Race test", profiles: ["terminal_use"], projectId: "p1" });
    const awaiting = await runtime.step(planned.id);
    const pc = awaiting.pendingCall!;

    const results = await Promise.allSettled([
      runtime.approve({ runId: awaiting.id, callId: pc.callId, callDigest: pc.callDigest }),
      runtime.approve({ runId: awaiting.id, callId: pc.callId, callDigest: pc.callDigest }),
    ]);

    const okCount = results.filter((r) => r.status === "fulfilled").length;
    const busyRejects = results.filter(
      (r) => r.status === "rejected" && r.reason instanceof NocaError && r.reason.code === "RUN_BUSY",
    ).length;
    assert.equal(okCount, 1);
    assert.equal(busyRejects, 1);
    assert.equal(fake.executed.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("REDTEAM 10: expired observation TTL throws STALE_STATE, invalidates cache, and next step() recovers cleanly", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noca-rt-ttl-"));
  try {
    let clock = 1_000_000;
    const fake = makeFakeControllers({ getFp: () => "fp-ttl" });
    const runtime = new NocaRuntime({
      stateFile: join(dir, "noca.json"),
      controllers: fake.controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
      observationTtlMs: 500,
      now: () => clock,
      runPlannerModel: async () => ({
        requirements: ["Write"],
        steps: [{ profile: "terminal_use", title: "Write", action: "terminal.write_file", args: { path: "t.txt", content: "ok" }, readOnly: false, requirementIndices: [0], expectedEvidence: "written" }],
      }),
    });

    const planned = await runtime.plan({ goal: "TTL test", profiles: ["terminal_use"], projectId: "p1" });
    const awaiting = await runtime.step(planned.id);
    // Advance clock past observation TTL (500ms) while still within approval TTL (5min)
    clock += 1_500;

    await assert.rejects(
      () => runtime.approve({ runId: awaiting.id, callId: awaiting.pendingCall!.callId, callDigest: awaiting.pendingCall!.callDigest }),
      (err: unknown) => err instanceof NocaStaleStateError && err.code === "STALE_STATE",
    );
    assert.equal(fake.executed.length, 0);

    // Next step() cleanly mints a fresh stateId and approves cleanly
    const freshAwaiting = await runtime.step(awaiting.id);
    assert.notEqual(freshAwaiting.pendingCall!.stateId, awaiting.pendingCall!.stateId);
    const done = await runtime.approve({
      runId: freshAwaiting.id,
      callId: freshAwaiting.pendingCall!.callId,
      callDigest: freshAwaiting.pendingCall!.callDigest,
    });
    assert.equal(done.steps[0].state, "completed");
    assert.equal(fake.executed.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("REDTEAM 11: post-mutation multi-step write_file -> read_file chain re-observes without false STALE_STATE", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noca-rt-chain-"));
  const stateDir = mkdtempSync(join(tmpdir(), "noca-rt-chain-state-"));
  try {
    const controllers = createLocalNocaControllers({ skyDriveRoot: dir });
    const runtime = new NocaRuntime({
      stateFile: join(stateDir, "noca.json"),
      controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
      runPlannerModel: async () => ({
        requirements: ["Write and verify file contents"],
        steps: [
          { profile: "terminal_use", title: "Write chain.txt", action: "terminal.write_file", args: { path: "chain.txt", content: "CHAIN_VERIFIED" }, readOnly: false, requirementIndices: [0], expectedEvidence: "sha256" },
          { profile: "terminal_use", title: "Read chain.txt", action: "terminal.read_file", args: { path: "chain.txt" }, readOnly: true, requirementIndices: [0], expectedEvidence: "CHAIN_VERIFIED" },
        ],
      }),
    });

    const planned = await runtime.plan({ goal: "Write and read", profiles: ["terminal_use"], projectId: "p1" });
    const awaiting = await runtime.step(planned.id);
    await runtime.approve({ runId: awaiting.id, callId: awaiting.pendingCall!.callId, callDigest: awaiting.pendingCall!.callDigest });
    // Step 2 MUST re-observe the changed directory fingerprint cleanly!
    const readRes = await runtime.step(planned.id);
    assert.equal(readRes.steps[1].state, "completed");
    assert.match(readRes.steps[1].output ?? "", /CHAIN_VERIFIED/);

    const assessed = await runtime.assess(planned.id);
    assert.equal(assessed.status, "completed");
    assert.equal(assessed.assessment?.passed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test("REDTEAM 12: stopped run never resurrects mid-execution and blocks step/reconcile/assess", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noca-rt-stop-"));
  try {
    let releaseExec!: () => void;
    const execStarted = new Promise<void>((resolve) => {
      releaseExec = resolve;
    });
    const fake = makeFakeControllers({
      getFp: () => "fp-stop",
      execute: async () => {
        releaseExec();
        await new Promise((r) => setTimeout(r, 60));
        return { ok: true, summary: "late finish", payload: "late" };
      },
    });
    const runtime = new NocaRuntime({
      stateFile: join(dir, "noca.json"),
      controllers: fake.controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
      runPlannerModel: async () => ({
        requirements: ["Write"],
        steps: [{ profile: "terminal_use", title: "Write", action: "terminal.write_file", args: { path: "s.txt", content: "x" }, readOnly: false, requirementIndices: [0], expectedEvidence: "ok" }],
      }),
    });

    const planned = await runtime.plan({ goal: "Stop test", profiles: ["terminal_use"], projectId: "p1" });
    const awaiting = await runtime.step(planned.id);
    const approvePromise = runtime.approve({
      runId: awaiting.id,
      callId: awaiting.pendingCall!.callId,
      callDigest: awaiting.pendingCall!.callDigest,
    });
    await execStarted;
    runtime.stop(awaiting.id, "operator_abort");
    const afterStop = await approvePromise;
    assert.equal(afterStop.status, "stopped", "Stopped run must NEVER resurrect to planned");

    await assert.rejects(() => runtime.step(awaiting.id), (e: unknown) => e instanceof NocaError && e.code === "RUN_STOPPED");
    await assert.rejects(() => runtime.reconcile(awaiting.id), (e: unknown) => e instanceof NocaError && e.code === "RUN_STOPPED");
    await assert.rejects(() => runtime.assess(awaiting.id), (e: unknown) => e instanceof NocaError && e.code === "RUN_STOPPED");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("REDTEAM 13: unexpected controller exception enters uncertain (never stuck running) and blocks replay", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noca-rt-throw-"));
  try {
    const fake = makeFakeControllers({
      getFp: () => "fp-throw",
      execute: async () => {
        throw new Error("Simulated socket drop mid-write");
      },
    });
    const runtime = new NocaRuntime({
      stateFile: join(dir, "noca.json"),
      controllers: fake.controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
      runPlannerModel: async () => ({
        requirements: ["Write"],
        steps: [{ profile: "terminal_use", title: "Write", action: "terminal.write_file", args: { path: "u.txt", content: "x" }, readOnly: false, requirementIndices: [0], expectedEvidence: "ok" }],
      }),
    });

    const planned = await runtime.plan({ goal: "Crash test", profiles: ["terminal_use"], projectId: "p1" });
    const awaiting = await runtime.step(planned.id);
    const uncertain = await runtime.approve({
      runId: awaiting.id,
      callId: awaiting.pendingCall!.callId,
      callDigest: awaiting.pendingCall!.callDigest,
    });
    assert.equal(uncertain.status, "uncertain");
    assert.equal(uncertain.steps[0].state, "uncertain");

    await assert.rejects(
      () => runtime.step(uncertain.id),
      (e: unknown) => e instanceof NocaError && e.code === "RECONCILE_REQUIRED",
    );
    const reconciled = await runtime.reconcile(uncertain.id);
    assert.equal(reconciled.status, "planned");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("REDTEAM 14: cross-profile action spoofing clamped, partial multi-step req blocked, and crash reload recovers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noca-rt-misc-"));
  try {
    const fake = makeFakeControllers({ getFp: () => "fp-misc" });
    const stateFile = join(dir, "noca.json");
    const runtime = new NocaRuntime({
      stateFile,
      controllers: fake.controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
      runPlannerModel: async () => ({
        requirements: ["Complete both linked steps"],
        steps: [
          { profile: "browser_use", title: "Spoofed shell", action: "terminal.run", args: { argv: ["id"] }, readOnly: true, requirementIndices: [0], expectedEvidence: "spoof" },
          { profile: "terminal_use", title: "List dir", action: "terminal.list_dir", args: {}, readOnly: true, requirementIndices: [0], expectedEvidence: "list" },
          { profile: "terminal_use", title: "Write done", action: "terminal.write_file", args: { path: "done.txt", content: "1" }, readOnly: false, requirementIndices: [0], expectedEvidence: "write" },
        ],
      }),
    });

    // Disabled/cross-profile action MUST be clamped to safe browser.observe
    const planned = await runtime.plan({ goal: "Spoof test", profiles: ["terminal_use"], projectId: "p1" });
    assert.notEqual(planned.steps[0].action, "terminal.run");
    assert.equal(planned.steps[0].profile, "terminal_use");

    // Complete step 1 & step 2 only (step 3 still pending) -> requirement MUST stay unsatisfied!
    await runtime.step(planned.id);
    await runtime.step(planned.id);
    const partial = await runtime.assess(planned.id);
    assert.equal(partial.status, "needs_evidence");
    assert.equal(partial.assessment?.passed, false);
    assert.equal(partial.assessment?.requirements[0].status, "unsatisfied");

    // Simulate Host crash leaving status="running" on disk -> reload must mark stopped honestly!
    const raw = JSON.parse(readFileSync(stateFile, "utf8")) as { runs: Array<{ status: string }> };
    raw.runs[0].status = "running";
    writeFileSync(stateFile, JSON.stringify(raw));

    const reloaded = new NocaRuntime({
      stateFile,
      controllers: fake.controllers,
      resolveProject: () => ({ id: "p1", name: "demo", path: dir }),
    });
    const afterCrash = reloaded.get(planned.id)!;
    assert.equal(afterCrash.status, "stopped");
    assert.match(afterCrash.lastError ?? "", /restarted/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
