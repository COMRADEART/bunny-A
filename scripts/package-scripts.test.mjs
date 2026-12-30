import test from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REAL_MODEL = "works for minutes with a model in Ollama, which test machines do not have";
const RUN_BY_HAND = {
  "src/lib/bunny-host/ma4-s3-t3r1-live-ollama.test.ts": REAL_MODEL,
  "src/lib/bunny-host/ma4-s3-t3r1-quality-eval.test.ts": REAL_MODEL,
  "src/lib/bunny-host/ma4-s3-t3r2-live-ollama.test.ts": REAL_MODEL,
};

// JSON.parse keeps the LAST of two equal keys, so a duplicated script silently drops the first one's test files.
test("package.json scripts have no duplicate keys", () => {
  const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
  const block = raw.slice(raw.indexOf('"scripts"'), raw.indexOf("}", raw.indexOf('"scripts"')));
  const keys = [...block.matchAll(/^\s*"([^"]+)"\s*:/gm)].map((match) => match[1]).filter((key) => key !== "scripts");
  const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index);
  assert.deepEqual(duplicates, []);
});

test("npm test runs every UI Studio suite", () => {
  const script = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts.test;
  for (const suite of ["ui-studio.test.ts", "ui-studio-polish.test.ts", "ui-studio-store.test.ts", "ui-studio-host.test.ts"]) assert.ok(script.includes(`src/lib/bunny-host/${suite}`), suite);
});

// New tests are added to these lists by hand. One that is forgotten would never run, and nobody would notice.
test("every test file is run by a script, or named here with the reason why not", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const scripts = Object.values(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts).join(" ");
  const listed = new Set((scripts.match(/[^\s"']+\.test\.(?:ts|mjs)\b/g) ?? []).flatMap((name) => (name.includes("*") ? globSync(name, { cwd: root }) : [name])).map((name) => name.replaceAll("\\", "/")));
  const files = globSync("{src,scripts,server,tests,native}/**/*.test.{ts,tsx,mjs,js}", { cwd: root }).map((name) => name.replaceAll("\\", "/")).filter((name) => !name.includes("node_modules/"));
  assert.ok(files.length > 200, `${files.length} test files found`);
  assert.deepEqual(files.filter((name) => !listed.has(name) && !(name in RUN_BY_HAND)).sort(), [], "add these to a test script in package.json");
  assert.deepEqual([...listed, ...Object.keys(RUN_BY_HAND)].filter((name) => !files.includes(name)), [], "these are named, but there is no such file");
});

test("offline Host suites isolate Model Lab and fixed-port probes but still allow fixture ports", () => {
  const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
  const preload = "./scripts/quality/offline-ollama.mjs";
  const [, host, agents] = scripts.test.split(" && ");
  for (const stage of [host, agents, scripts["test:host-extra"], scripts["test:ma4"]])
    assert.ok(stage.includes("--import " + preload + " "), stage);

  // Install a recording stand-in before the preload. This test never contacts a real service.
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    const calls = [];
    process.env.OLLAMA_HOST = "http://localhost:12345";
    globalThis.fetch = async input => calls.push(String(input));
    await import("${preload}");
    assert.equal(process.env.OLLAMA_HOST, "http://127.0.0.1:0");
    await assert.rejects(fetch("http://127.0.0.1:11434/api/tags"), /offline/i);
    await assert.rejects(fetch(new Request("http://localhost:11434/api/show")), /offline/i);
    await fetch(new URL("http://127.0.0.1:54321/api/chat"));
    assert.deepEqual(calls, ["http://127.0.0.1:54321/api/chat"]);
  `], { cwd: fileURLToPath(new URL("..", import.meta.url)) });
});
