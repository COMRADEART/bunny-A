// Bunny's pages are Bunny's own: nothing from outside runs in them, and an installed one carries Bunny's name and icon.
// Until 2.4.1 every page loaded a script from the platform the project was first made on.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopManifest, PAGE_HEADERS } from "../install/manifest.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const shipped = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "src/components", "src/routes", "src/router.tsx", "public", "server", "install", "vite.config.ts", "scripts"], { cwd: root, encoding: "utf8" })
  .split("\n").filter((path) => /\.(m?[jt]sx?|html|css|svg|webmanifest)$/.test(path) && !/\.test\./.test(path) && existsSync(join(root, path)));

test("no page part loads code from another site", () => {
  const found = shipped.flatMap((path) => [...read(path).matchAll(/<script\b[^>]*\bsrc\s*=\s*\\?["'`](?:https?:)?\/\/[^>]*|["'`]https?:\/\/[^"'`\s]+\.m?js["'`]|@import\s+(?:url\()?["']?https?:[^;]*/g)].map(([hit]) => `${path}: ${hit.slice(0, 90)}`));
  assert.deepEqual(found, []);
});

test("the browser refuses code from another site, on the installed page and on the phone page", () => {
  const rules = Object.fromEntries(PAGE_HEADERS["content-security-policy"].split(";").map((rule) => rule.trim().split(/\s+(.*)/)).map(([name, value]) => [name, value]));
  assert.equal(rules["script-src"], "'self' 'unsafe-inline'");
  assert.equal(rules["connect-src"], "'self'");
  assert.equal(rules["object-src"], "'none'");
  assert.equal(rules["base-uri"], "'self'");
  assert.equal(rules["frame-ancestors"], "'none'");
  for (const server of ["install/Bunny-Server.mjs", "scripts/bunny-companion.mjs"]) {
    assert.match(read(server), /Object\.entries\(PAGE_HEADERS\)/, server);
    assert.doesNotMatch(read(server), /content-security-policy/, `${server} has rules of its own`);
  }
});

test("an installed page is called Bunny and has Bunny's icon", () => {
  const manifest = JSON.parse(read("public/manifest.webmanifest"));
  assert.deepEqual(manifest, desktopManifest, "the same facts everywhere");
  for (const icon of manifest.icons) assert.ok(existsSync(join(root, "public", icon.src)), icon.src);
  const page = read("src/routes/__root.tsx");
  assert.match(page, /rel: "manifest", href: "\/manifest\.webmanifest"/);
  assert.match(page, /rel: "apple-touch-icon", href: "\/bunny-icon-192\.png"/);
  assert.match(page, /apple-mobile-web-app-title/);
});
