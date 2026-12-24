import test from "node:test";
import assert from "node:assert/strict";
import { computeFlashlight, FLASHLIGHT_RADIUS_PX, shouldEnableFlashlight } from "./flashlight-model.ts";

test("flashlight computes local coordinates inside a card", () => {
  const sample = computeFlashlight({ x: 150, y: 120 }, { left: 100, top: 80, width: 200, height: 100 });
  assert.deepEqual(sample, { x: 50, y: 40, lit: true });
});

test("flashlight illuminates both adjacent cards across a 16px gutter using unclamped coords", () => {
  const leftCard = { left: 0, top: 0, width: 200, height: 120 };
  const rightCard = { left: 216, top: 0, width: 200, height: 120 };
  const gutterPointer = { x: 208, y: 60 };

  const leftSample = computeFlashlight(gutterPointer, leftCard);
  const rightSample = computeFlashlight(gutterPointer, rightCard);

  assert.equal(leftSample.lit, true, "left facing border catches light");
  assert.equal(leftSample.x, 208, "left card keeps unclamped beyond-edge x");
  assert.equal(rightSample.lit, true, "right facing border catches light");
  assert.equal(rightSample.x, -8, "right card keeps unclamped negative x");
});

test("flashlight turns off far outside the radius or for zero-sized rects", () => {
  const rect = { left: 0, top: 0, width: 100, height: 100 };
  const far = computeFlashlight({ x: 100 + FLASHLIGHT_RADIUS_PX + 1, y: 50 }, rect);
  assert.equal(far.lit, false);

  const zero = computeFlashlight({ x: 10, y: 10 }, { left: 0, top: 0, width: 0, height: 0 });
  assert.equal(zero.lit, false);
});

test("shouldEnableFlashlight respects pointer, accessibility, and material gates", () => {
  const base = {
    coarsePointer: false,
    forcedColors: false,
    reducedTransparency: false,
    material: "glass",
    highContrast: false,
  };
  assert.equal(shouldEnableFlashlight(base), true);
  assert.equal(shouldEnableFlashlight({ ...base, coarsePointer: true }), false);
  assert.equal(shouldEnableFlashlight({ ...base, forcedColors: true }), false);
  assert.equal(shouldEnableFlashlight({ ...base, reducedTransparency: true }), false);
  assert.equal(shouldEnableFlashlight({ ...base, highContrast: true }), false);
  assert.equal(shouldEnableFlashlight({ ...base, material: "solid" }), false);
  assert.equal(shouldEnableFlashlight({ ...base, material: "paper" }), false);
});
