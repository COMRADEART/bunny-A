import test from "node:test";
import assert from "node:assert/strict";
import { totalmem } from "node:os";
import { availableMemoryBytes, parseVmStat } from "./system-memory.server.ts";
import { memoryFloor } from "./ma4/task-executors.server.ts";

test("available memory: macOS inactive pages count as usable; wired and active pages do not", () => {
  const text = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                                    73637.\nPages active:                                 388207.\nPages inactive:                               387458.\nPages speculative:                               560.\nPages wired down:                            1049910.\n";
  assert.equal(parseVmStat(text), (73637 + 387458 + 560) * 16384);
  assert.equal(parseVmStat("something else"), null);
});

test("available memory: the live reading is a sane share of this machine's memory", () => {
  const bytes = availableMemoryBytes();
  assert.ok(bytes > 0 && bytes <= totalmem());
});

test("low memory does not stop a model that is already loaded", async () => {
  const loaded = async () => ["pin:7b", "plain:latest"], GB = 1024 ** 3;
  assert.equal((await memoryFloor("other:7b", 8 * GB, async () => assert.fail("not asked when there is room"))).ok, true);
  assert.equal((await memoryFloor("pin:7b", GB, loaded)).ok, true, "it needs no more memory than it has");
  assert.equal((await memoryFloor("plain", GB, loaded)).ok, true);
  const no = await memoryFloor("other:7b", GB, loaded);
  assert.equal(no.ok, false);
  assert.match(no.detail, /Only 1\.0 GiB .* goes on by itself/);
  assert.equal((await memoryFloor("pin:7b", GB, async () => { throw new Error("Ollama is off"); })).ok, false);
});
