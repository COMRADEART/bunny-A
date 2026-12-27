import test from "node:test";
import assert from "node:assert/strict";
import { encodeQrMatrix } from "./qr-matrix.ts";

function checkFinder(modules: boolean[][], top: number, left: number) {
  for (let r = 0; r < 7; r += 1) {
    for (let c = 0; c < 7; c += 1) {
      const outer = r === 0 || r === 6 || c === 0 || c === 6;
      const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
      assert.equal(modules[top + r]![left + c], outer || core, `finder mismatch at (${top + r},${left + c})`);
    }
  }
}

test("encodeQrMatrix produces valid QR structure for short codes, HTTPS links, and bunnya:// deep links", () => {
  const payloads = [
    "AbCdEfGh12345678",
    "https://bunny-mac.tail1234.ts.net/?companion=1#pair=AbCdEfGh12345678_xyz",
    "bunnya://pair#origin=https%3A%2F%2Fbunny-mac.tail1234.ts.net%3A8443&code=AbCdEfGh12345678_xyz",
  ];
  for (const text of payloads) {
    const first = encodeQrMatrix(text);
    const second = encodeQrMatrix(text);
    assert.deepEqual(first, second, "deterministic output");
    assert.equal((first.size - 21) % 4, 0, "valid QR version dimension");
    assert.ok(first.size >= 21 && first.size <= 57, `size ${first.size} within V1..V10`);
    assert.equal(first.modules.length, first.size);
    for (const row of first.modules) assert.equal(row.length, first.size);

    checkFinder(first.modules, 0, 0);
    checkFinder(first.modules, 0, first.size - 7);
    checkFinder(first.modules, first.size - 7, 0);

    // Timing patterns alternate dark/light on row 6 and col 6
    for (let i = 8; i < first.size - 8; i += 1) {
      assert.equal(first.modules[6]![i], i % 2 === 0, `horizontal timing at ${i}`);
      assert.equal(first.modules[i]![6], i % 2 === 0, `vertical timing at ${i}`);
    }
    // Fixed dark module
    assert.equal(first.modules[first.size - 8]![8], true);

    // Format info copies must agree bit-for-bit (ISO/IEC 18004 Fig. 25)
    for (let i = 0; i <= 5; i += 1) {
      assert.equal(first.modules[i]![8], first.modules[8]![first.size - 1 - i], `format bit ${i}`);
    }
    assert.equal(first.modules[7]![8], first.modules[8]![first.size - 7], "format bit 6");
    assert.equal(first.modules[8]![8], first.modules[8]![first.size - 8], "format bit 7");
    assert.equal(first.modules[8]![7], first.modules[first.size - 7]![8], "format bit 8");
    for (let i = 9; i <= 14; i += 1) {
      assert.equal(first.modules[8]![14 - i], first.modules[first.size - 15 + i]![8], `format bit ${i}`);
    }
  }
});

test("encodeQrMatrix rejects empty and oversized payloads", () => {
  assert.throws(() => encodeQrMatrix(""), /empty/);
  assert.throws(() => encodeQrMatrix("x".repeat(250)), /capacity/);
});
