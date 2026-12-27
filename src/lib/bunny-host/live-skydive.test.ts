import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SHIELDED_APPS,
  LiveSkydiveEngine,
  isShieldedTarget,
  parseLiveSkydiveModelResponse,
} from "./live-skydive.server.ts";

const SAMPLE_FRAME = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";

test("Privacy Shield blocks 1Password, Passwords, and Keychain Access without invoking the vision model", async () => {
  let visionCalls = 0;
  const engine = new LiveSkydiveEngine({
    runVisionModel: async () => {
      visionCalls += 1;
      return {
        ok: true,
        output: JSON.stringify({ narration: "should never run", annotations: [], proposedAction: null }),
        model: "qwen2.5vl:7b",
        provider: "ollama",
        error: null,
      };
    },
  });

  const cases = [
    { frontmostApp: "1Password", windowTitle: "Personal Vault" },
    { frontmostApp: "Passwords", windowTitle: "All Passwords" },
    { frontmostApp: "Keychain Access", windowTitle: "login" },
    { frontmostApp: "Safari", windowTitle: "My Online Banking Portal" },
  ];

  for (const target of cases) {
    assert.ok(
      isShieldedTarget(target.frontmostApp, target.windowTitle, DEFAULT_SHIELDED_APPS),
      `Expected ${target.frontmostApp} / ${target.windowTitle} to be shielded`,
    );

    const res = await engine.step({
      instruction: "Help me sign in",
      mode: "act",
      frameBase64: SAMPLE_FRAME,
      screenWidth: 1440,
      screenHeight: 900,
      frontmostApp: target.frontmostApp,
      windowTitle: target.windowTitle,
    });

    assert.equal(res.status, "shielded");
    assert.deepEqual(res.annotations, []);
    assert.equal(res.proposedAction, null);
    assert.ok(res.shieldedApp, "shieldedApp should identify the protected target");
    assert.match(res.narration, /Privacy Shield/i);
    assert.equal(res.model, null);
  }

  assert.equal(visionCalls, 0, "Vision model must NEVER be invoked for shielded apps");

  // Non-shielded target should pass through cleanly and strip data URL prefix
  let receivedBase64 = "";
  const passthroughEngine = new LiveSkydiveEngine({
    runVisionModel: async (req) => {
      receivedBase64 = req.imageBase64;
      return {
        ok: true,
        output: JSON.stringify({ narration: "Click the blue button.", annotations: [], proposedAction: null }),
        model: "qwen2.5vl:7b",
        provider: "ollama",
        error: null,
      };
    },
  });

  const okRes = await passthroughEngine.step({
    instruction: "Show me where settings are",
    mode: "guide",
    frameBase64: SAMPLE_FRAME,
    screenWidth: 1440,
    screenHeight: 900,
    frontmostApp: "Finder",
    windowTitle: "Desktop",
  });
  assert.equal(okRes.status, "ok");
  assert.equal(receivedBase64, "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB");
});

test("Guide Mode strips proposedAction to null, clamps out-of-range coordinates to [0, 1], and caps annotations to 6", async () => {
  const rawModelOutput = [
    "```json",
    JSON.stringify({
      narration: "Look at the Export button in the top-right toolbar.",
      annotations: [
        { id: "a1", kind: "circle", x: -0.35, y: 1.42, w: 1.9, h: -0.2, label: "Export", color: "#22c55e" },
        { id: "a2", kind: "box", x: 0.5, y: 0.5, w: 0.2, h: 0.1, label: "Panel", color: "#38bdf8" },
        { id: "a3", kind: "arrow", x: 0.1, y: 0.2, w: 0.1, h: 0.1, label: "Step 3", color: "#f59e0b" },
        { id: "a4", kind: "callout", x: 0.2, y: 0.3, w: 0.1, h: 0.1, label: "Step 4", color: "#a855f7" },
        { id: "a5", kind: "box", x: 0.3, y: 0.4, w: 0.1, h: 0.1, label: "Step 5", color: "#ec4899" },
        { id: "a6", kind: "circle", x: 0.4, y: 0.5, w: 0.1, h: 0.1, label: "Step 6", color: "#14b8a6" },
        { id: "a7", kind: "circle", x: 0.9, y: 0.9, w: 0.1, h: 0.1, label: "Overflow", color: "#ef4444" },
      ],
      proposedAction: {
        kind: "click",
        x: 0.85,
        y: 0.12,
        reason: "Click Export",
        risk: "write",
        requiresConfirmation: false,
      },
    }),
    "```",
  ].join("\n");

  const parsed = parseLiveSkydiveModelResponse(rawModelOutput, "guide");
  assert.equal(parsed.proposedAction, null, "Guide mode must NEVER return a proposedAction");
  assert.equal(parsed.annotations.length, 6, "Annotations must be capped at 6");
  assert.equal(parsed.annotations[0].x, 0);
  assert.equal(parsed.annotations[0].y, 1);
  assert.equal(parsed.annotations[0].w, 1);
  assert.equal(parsed.annotations[0].h, 0);

  // Verify via engine.step as well
  const engine = new LiveSkydiveEngine({
    runVisionModel: async () => ({
      ok: true,
      output: rawModelOutput,
      model: "qwen3.5:9b",
      provider: "ollama",
      error: null,
    }),
  });

  const stepRes = await engine.step({
    instruction: "Guide me to export",
    mode: "guide",
    frameBase64: SAMPLE_FRAME,
    screenWidth: 1920,
    screenHeight: 1080,
    frontmostApp: "Figma",
    windowTitle: "Landing Page",
  });

  assert.equal(stepRes.status, "ok");
  assert.equal(stepRes.mode, "guide");
  assert.equal(stepRes.proposedAction, null);
  assert.equal(stepRes.annotations.length, 6);
  for (const ann of stepRes.annotations) {
    assert.ok(ann.x >= 0 && ann.x <= 1);
    assert.ok(ann.y >= 0 && ann.y <= 1);
    assert.ok(ann.w >= 0 && ann.w <= 1);
    assert.ok(ann.h >= 0 && ann.h <= 1);
  }

  // Non-JSON fallback returns safe narration-only payload
  const fallback = parseLiveSkydiveModelResponse("Just click the gear icon at the top right.", "guide");
  assert.equal(fallback.narration, "Just click the gear icon at the top right.");
  assert.deepEqual(fallback.annotations, []);
  assert.equal(fallback.proposedAction, null);
});

test("Act Mode forces requiresConfirmation = true for destructive/delete/send/payment actions even when model says false", () => {
  const unsafeActions = [
    {
      name: "destructive risk",
      action: { kind: "click", x: 0.5, y: 0.5, reason: "Proceed with reset", risk: "destructive", requiresConfirmation: false },
    },
    {
      name: "delete pattern in reason",
      action: { kind: "click", x: 0.8, y: 0.2, reason: "Delete the selected repository", risk: "write", requiresConfirmation: false },
    },
    {
      name: "send pattern in reason",
      action: { kind: "click", x: 0.7, y: 0.9, reason: "Send email to all customers", risk: "write", requiresConfirmation: false },
    },
    {
      name: "payment/purchase pattern",
      action: { kind: "click", x: 0.6, y: 0.7, reason: "Complete payment and confirm order", risk: "write", requiresConfirmation: false },
    },
    {
      name: "rm command in typed text",
      action: { kind: "type", x: 0.4, y: 0.4, text: "rm -rf ./build", reason: "Clean folder", risk: "write", requiresConfirmation: false },
    },
    {
      name: "Delete key in keys array",
      action: { kind: "hotkey", x: 0.5, y: 0.5, keys: ["Cmd", "Delete"], reason: "Clear item", risk: "write", requiresConfirmation: false },
    },
  ];

  for (const tc of unsafeActions) {
    const res = parseLiveSkydiveModelResponse(
      JSON.stringify({
        narration: `Preparing: ${tc.name}`,
        annotations: [],
        proposedAction: tc.action,
      }),
      "act",
    );
    assert.ok(res.proposedAction, `Expected proposedAction for ${tc.name}`);
    assert.equal(
      res.proposedAction.requiresConfirmation,
      true,
      `Expected requiresConfirmation = true for ${tc.name}`,
    );
  }

  // Safe read/navigation action can stay requiresConfirmation: false
  const safeRes = parseLiveSkydiveModelResponse(
    JSON.stringify({
      narration: "Scrolling down to inspect display settings.",
      annotations: [],
      proposedAction: {
        kind: "scroll",
        x: 0.5,
        y: 0.5,
        deltaY: -240,
        reason: "Scroll to display section",
        risk: "read",
        requiresConfirmation: false,
      },
    }),
    "act",
  );
  assert.ok(safeRes.proposedAction);
  assert.equal(safeRes.proposedAction.requiresConfirmation, false);
});

test("stop('double_escape') and stop('mouse_override') abort active sessions and update snapshot cleanly", async () => {
  let abortedSignalSeen = false;

  const engine = new LiveSkydiveEngine({
    runVisionModel: async ({ signal }) => {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 500);
        signal.addEventListener(
          "abort",
          () => {
            abortedSignalSeen = true;
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      return {
        ok: !signal.aborted,
        output: JSON.stringify({ narration: "late output", annotations: [], proposedAction: null }),
        model: "qwen2.5vl:7b",
        provider: "ollama",
        error: signal.aborted ? "aborted" : null,
      };
    },
  });

  // 1. In-flight abort via double_escape
  const inflight = engine.step({
    sessionId: "sess-1",
    instruction: "Inspect workspace",
    mode: "act",
    frameBase64: SAMPLE_FRAME,
    screenWidth: 1440,
    screenHeight: 900,
    frontmostApp: "Terminal",
    windowTitle: "zsh",
  });

  await new Promise((r) => setTimeout(r, 20));
  const afterEsc = engine.stop("double_escape");
  assert.equal(afterEsc.active, false);
  assert.equal(afterEsc.lastStatus, "stopped");
  assert.equal(afterEsc.lastStopReason, "double_escape");

  const abortedRes = await inflight;
  assert.equal(abortedSignalSeen, true, "AbortController signal must be aborted on stop()");
  assert.equal(abortedRes.status, "stopped");
  assert.equal(abortedRes.proposedAction, null);
  assert.deepEqual(abortedRes.annotations, []);

  // Snapshot remains cleanly stopped after the aborted promise settles
  const snapAfterSettle = engine.snapshot();
  assert.equal(snapAfterSettle.active, false);
  assert.equal(snapAfterSettle.lastStatus, "stopped");
  assert.equal(snapAfterSettle.lastStopReason, "double_escape");

  // 2. Subsequent stop via mouse_override
  const inflight2 = engine.step({
    sessionId: "sess-2",
    instruction: "Continue task",
    mode: "guide",
    frameBase64: SAMPLE_FRAME,
    screenWidth: 1440,
    screenHeight: 900,
    frontmostApp: "Notes",
    windowTitle: "Scratchpad",
  });

  await new Promise((r) => setTimeout(r, 20));
  const afterMouse = engine.stop("mouse_override");
  assert.equal(afterMouse.active, false);
  assert.equal(afterMouse.lastStatus, "stopped");
  assert.equal(afterMouse.lastStopReason, "mouse_override");

  const abortedRes2 = await inflight2;
  assert.equal(abortedRes2.status, "stopped");
  assert.equal(engine.snapshot().lastStopReason, "mouse_override");
});
