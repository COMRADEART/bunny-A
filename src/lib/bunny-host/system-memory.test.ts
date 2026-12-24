import test from "node:test";
import assert from "node:assert/strict";
import { totalmem } from "node:os";
import { availableMemoryBytes, parseVmStat } from "./system-memory.server.ts";

test("available memory: macOS inactive pages count as usable; wired and active pages do not", () => {
  const text = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                                    73637.\nPages active:                                 388207.\nPages inactive:                               387458.\nPages speculative:                               560.\nPages wired down:                            1049910.\n";
  assert.equal(parseVmStat(text), (73637 + 387458 + 560) * 16384);
  assert.equal(parseVmStat("something else"), null);
});

test("available memory: the live reading is a sane share of this machine's memory", () => {
  const bytes = availableMemoryBytes();
  assert.ok(bytes > 0 && bytes <= totalmem());
});
