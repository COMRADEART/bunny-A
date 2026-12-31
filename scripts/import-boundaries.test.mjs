// The product stays free of unused files, test code and circles of files that load each other.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { importGraph, isTest, loops, specifiers, unused } from "./import-boundaries.mjs";

const graph = importGraph(fileURLToPath(new URL("..", import.meta.url)));
const product = [...graph.keys()].filter((path) => path.startsWith("src/") && !isTest(path));
const offenders = (from, to) => product.filter(from).flatMap((path) => [...graph.get(path).keys()].filter(to).map((target) => `${path} -> ${target}`));

test("the graph itself: loads and type-only imports are told apart, and a circle is found", () => {
  const text = 'import a from "./a.ts"; import type { B } from "./b.ts"; export { c } from "./c.ts"; const d = import("./d.ts"); new Worker(new URL("./e.ts", import.meta.url)); type F = import("./f.ts").F;';
  assert.deepEqual(specifiers("x.ts", text), [["a", true], ["b", false], ["c", true], ["d", true], ["e", true], ["f", false]].map(([name, load]) => ({ name: `./${name}.ts`, load })));
  const circle = new Map([["a", new Map([["b", true]])], ["b", new Map([["c", true]])], ["c", new Map([["a", true], ["d", true]])], ["d", new Map([["c", false]])]]);
  assert.deepEqual(loops(circle), [["a", "b", "c"]]);
  assert.deepEqual(loops(circle, true), [["a", "b", "c", "d"]]);
  assert.ok(product.length > 250 && graph.get("scripts/bunny-host.mjs").size > 0, "the real files were read");
});

test("every source file is used by the Host, the pages or the installer", () => {
  assert.deepEqual(unused(graph), [], "delete these, or move them to tools/ when only a measurement needs them");
});

test("the product never uses test code or the measuring tools", () => {
  assert.deepEqual(offenders(() => true, (target) => isTest(target) || target.startsWith("tools/")), []);
});

test("the core never imports the pages", () => {
  assert.deepEqual(offenders((path) => path.startsWith("src/lib/"), (target) => /^src\/(components|routes|router)/.test(target)), []);
});

test("no files load each other in a circle", () => {
  assert.deepEqual(loops(graph), []);
});

// Circles of type-only imports do no harm while running, but they make a part hard to take out. This number may only go down.
const LARGEST_TYPE_LOOP = 75;
test("the largest circle of type imports does not grow", () => {
  assert.ok((loops(graph, true)[0]?.length ?? 0) <= LARGEST_TYPE_LOOP, `now ${loops(graph, true)[0]?.length}`);
});

test("only the model gateway talks to Ollama", () => {
  const door = "src/lib/orch/model-gateway.server.ts";
  // The words may stand in texts and comments; an address of Ollama, or a request to one of its paths, may not.
  const direct = product.filter((path) => path.startsWith("src/lib/") && path !== door)
    .filter((path) => /https?:\/\/[\w.[\]:]+:11434|fetch\w*\(\s*[^,)]*\/api\/(?:chat|generate|embed|embeddings|tags|show|ps|pull|create|delete|version)\b/.test(readFileSync(new URL(`../${path}`, import.meta.url), "utf8")));
  assert.deepEqual(direct, [], `use ${door}`);
});
