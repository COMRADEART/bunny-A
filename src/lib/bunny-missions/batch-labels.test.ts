import test from "node:test";
import assert from "node:assert/strict";
import { batchButtonLabel, batchOfferLines, batchStatusLabel, targetLabelOf } from "./batch-labels.ts";

const offer = {
  actions: ["computer.type", "computer.invoke_control", "computer.focus_window"], counts: { "computer.type": 1, "computer.invoke_control": 3 },
  readOnly: ["computer.read_calculator"], maxActions: 4, targetLabel: "Calculator", ttlMs: 120_000,
};

test("the batch button and its card say what is allowed, where, how often and for how long", () => {
  assert.equal(batchButtonLabel(offer), "Allow this small batch · 4 actions · Calculator only · 2 min");
  assert.equal(batchButtonLabel({ ...offer, maxActions: 1, ttlMs: 90_000 }), "Allow this small batch · 1 action · Calculator only · 90 s");
  const [covers, limit, never] = batchOfferLines(offer);
  assert.equal(covers, "What it covers inside Calculator: Enter text into a field, Press one of its buttons ×3, Read the calculation result (read-only, never counted)");
  assert.equal(limit, "At most 4 desktop actions within 2 min");
  assert.match(never!, /never covers shell commands, files, installs, payments, secrets/);
});

test("a batch names its window in plain words", () => {
  assert.equal(targetLabelOf({ app: "calculator", processId: 7, title: "x" }), "Calculator");
  assert.equal(targetLabelOf({ app: "other", processId: 7, title: "My notes" }), "My notes");
  assert.equal(targetLabelOf({ app: null, processId: 7, title: null }), "pid 7");
  assert.equal(targetLabelOf({ app: null, processId: null, title: null }), "this desktop");
});

test("a batch says how much is left, and why it ended", () => {
  const batch = { status: "active" as const, endReason: null, usedCount: 2, maxActions: 4, expiresAt: 65_000, targetLabel: "Calculator" };
  assert.equal(batchStatusLabel(batch, 0), "Small approval batch for Calculator: 2 of 4 actions used · 1:05 left.");
  assert.match(batchStatusLabel(batch, 99_000), /0:00 left/);
  assert.match(batchStatusLabel({ ...batch, status: "ended", endReason: "revoked" }, 0), /it was revoked after 2 of 4 actions\.$/);
  assert.match(batchStatusLabel({ ...batch, status: "ended", endReason: "scope_mismatch" }, 0), /a window outside its approval/);
});
