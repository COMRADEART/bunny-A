import assert from "node:assert/strict";
import test from "node:test";
import { bestQuant, fitOf, manifestUrl, modelName, SUGGESTED } from "./model-store.ts";

const GiB = 2 ** 30, mac = { memory: 32 * GiB, diskFree: 600e9, graphics: null };

test("what fits: memory, a graphics card, and the disk", () => {
  assert.deepEqual([6.6e9, 18.6e9, 65e9].map((size) => fitOf(size, mac)), ["well", "tight", "big"]);
  assert.equal(fitOf(6.6e9, { ...mac, diskFree: 12e9 }), "disk");
  assert.equal(fitOf(6.6e9, { ...mac, diskFree: 1e9 }, true), "well", "an installed model needs no more disk");
  const card = { ...mac, graphics: 6 * GiB };
  assert.deepEqual([3.3e9, 6.6e9, 65e9].map((size) => fitOf(size, card)), ["well", "tight", "big"]);
});

test("a name in any spelling becomes one name, and anything else is refused", () => {
  assert.equal(modelName(" qwen3.5 "), "qwen3.5:latest");
  assert.equal(modelName("Qwen3.5:9B"), "qwen3.5:9b");
  assert.equal(modelName("https://ollama.com/library/gemma4:e4b"), "gemma4:e4b");
  assert.equal(modelName("robit/some-model:q4_k_m"), "robit/some-model:q4_k_m");
  assert.equal(modelName("https://huggingface.co/Qwen/Qwen3-8B-GGUF"), "hf.co/Qwen/Qwen3-8B-GGUF:latest");
  assert.equal(modelName("hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M"), "hf.co/Qwen/Qwen3-8B-GGUF:Q4_K_M");
  for (const bad of ["", "x:cloud", "x:120b-cloud", "../x", "a/../b", "http://evil.example/x", "https://evil.example/a/b", "a b", "-x", "a/b/c", "x:y?z", "x".repeat(201)]) assert.equal(modelName(bad), null, bad);
});

test("where the size is asked", () => {
  assert.equal(manifestUrl("qwen3.5:9b"), "https://registry.ollama.ai/v2/library/qwen3.5/manifests/9b");
  assert.equal(manifestUrl("robit/m:q4"), "https://registry.ollama.ai/v2/robit/m/manifests/q4");
  assert.equal(manifestUrl("hf.co/Qwen/Q-GGUF:Q4_K_M"), "https://huggingface.co/v2/Qwen/Q-GGUF/manifests/Q4_K_M");
});

test("a middle version is offered, never a part of a file or a helper file", () => {
  assert.equal(bestQuant(["M-BF16.gguf", "M-Q8_0.gguf", "M-Q4_K_M.gguf", "mmproj-F16.gguf"]), "Q4_K_M");
  assert.equal(bestQuant(["M-IQ3_M.gguf", "readme.md"]), "IQ3_M");
  assert.equal(bestQuant(["M-Q4_K_M-00001-of-00003.gguf", "mmproj-F16.gguf"]), null);
});

test("every suggestion has a proper name and stands there once", () => {
  for (const one of SUGGESTED) assert.equal(modelName(one.name), one.name);
  assert.equal(new Set(SUGGESTED.map((one) => one.name)).size, SUGGESTED.length);
});
