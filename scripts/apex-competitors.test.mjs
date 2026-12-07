import test from "node:test";
import assert from "node:assert/strict";
import { diffSnapshots, mergeWatch, renderRegistry } from "./apex-competitors.mjs";

const repo = (over = {}) => ({ repo: "a/x", category: "c", exists: true, resolved: "a/x", archived: false, release: { tag: "v1", publishedAt: "2026-01-01T00:00:00Z" }, ...over });

test("diffSnapshots reports release, rename, archive, missing and added", () => {
  const prev = { repos: [repo(), repo({ repo: "b/y", resolved: "b/y" }), repo({ repo: "c/z", resolved: "c/z" })] };
  const next = { repos: [repo({ release: { tag: "v2" } }), repo({ repo: "b/y", resolved: "b2/y", archived: true }), repo({ repo: "c/z", exists: false, resolved: undefined, release: null }), repo({ repo: "d/w" })] };
  const types = diffSnapshots(prev, next).map((e) => `${e.repo}:${e.type}`).sort();
  assert.deepEqual(types, ["a/x:release", "b/y:archived", "b/y:renamed", "c/z:missing", "d/w:added"]);
});

test("unchanged snapshot yields no events", () => {
  const s = { repos: [repo()] };
  assert.deepEqual(diffSnapshots(s, s), []);
});

test("mergeWatch deduplicates repeated findings by key", () => {
  const events = diffSnapshots({ repos: [repo()] }, { repos: [repo({ release: { tag: "v2" } })] });
  const once = mergeWatch([], events, "2026-11-30T00:00:00Z");
  const twice = mergeWatch(once, events, "2026-12-01T00:00:00Z");
  assert.equal(twice.length, 1);
  assert.equal(twice[0].status, "needs-review");
});

test("renderRegistry flags missing repos and escapes table cells", () => {
  const md = renderRegistry({ generatedAt: "t", repos: [repo({ description: "a | b" }), repo({ repo: "gone/r", exists: false, resolved: undefined, release: null })], watch: [] });
  assert.match(md, /a \\| b/);
  assert.match(md, /\| gone\/r \| NOT FOUND \|/);
  assert.match(md, /Nothing new since the last pin/);
});
