import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
