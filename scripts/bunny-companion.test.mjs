import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./bunny-companion.mjs", import.meta.url));

test("the phone page names a build command that exists and builds what it serves", () => {
  const command = /Run: npm run ([\w:-]+)/.exec(readFileSync(script, "utf8"))?.[1];
  const line = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts[command];
  assert.match(line ?? "", /bunny-companion\.mjs --build$/, `npm run ${command} builds for somewhere else`);
  // For a server of its own, not for the web host: the plain build writes to a folder this page is not served from.
  assert.match(readFileSync(script, "utf8"), /process\.argv\.includes\("--build"\)[\s\S]*"build", "--mode", "development"[\s\S]*JEV_DESKTOP_BUILD: "1"/);
});
