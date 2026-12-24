import test from "node:test";
import assert from "node:assert/strict";
import { computePressGeometry } from "./glass-press-model.ts";

test("computePressGeometry clamps contact inside button bounds and computes farthest corner reach", () => {
  const rect = { left: 100, top: 50, width: 200, height: 40 };
  const leftEdge = computePressGeometry(100, 70, rect);
  assert.equal(leftEdge.x, 0);
  assert.equal(leftEdge.y, 20);
  // Reach from left edge (0, 20) to right corners (200, 0) or (200, 40) is hypot(200, 20)
  assert.ok(Math.abs(leftEdge.reach - Math.hypot(200, 20)) < 0.001);

  const center = computePressGeometry(200, 70, rect);
  assert.equal(center.x, 100);
  assert.equal(center.y, 20);
  assert.ok(center.reach < leftEdge.reach, "center press travels shorter distance than edge press");

  const outOfBounds = computePressGeometry(999, -20, rect);
  assert.equal(outOfBounds.x, 200);
  assert.equal(outOfBounds.y, 0);
});
