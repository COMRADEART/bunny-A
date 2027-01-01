import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildEngine } from "./build-engine.mjs";

const commit = "0".repeat(40);
const mac = { platform: "darwin", arch: "arm64" };

/** A checkout that holds only what buildEngine reads before it compiles. The pin expects the bytes "good". */
function checkout(t) {
  const root = mkdtempSync(join(tmpdir(), "bunny-engine-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "native/engine"), { recursive: true });
  const source = { url: "https://example.invalid/llama.tar.gz", sha256: createHash("sha256").update("good").digest("hex") };
  writeFileSync(join(root, "native/engine/llama-pin.json"), JSON.stringify({ commit, source }));
  return root;
}
const inVendor = (root) => (existsSync(join(root, "native/engine/vendor")) ? readdirSync(join(root, "native/engine/vendor")) : []);

test("a downloaded archive that differs from the pin is refused and not kept", (t) => {
  const root = checkout(t);
  const fetched = [];
  const download = (url, file) => { fetched.push(url); writeFileSync(file, "changed"); };
  assert.throws(() => buildEngine(root, { ...mac, download }), /does not match the pin/);
  assert.deepEqual(fetched, ["https://example.invalid/llama.tar.gz"]);
  assert.deepEqual(inVendor(root), []);
});

test("an archive that was changed after the download is refused before it is unpacked", (t) => {
  const root = checkout(t);
  mkdirSync(join(root, "native/engine/vendor"));
  writeFileSync(join(root, `native/engine/vendor/llama.cpp-${commit}.tar.gz`), "changed");
  const download = () => assert.fail("the archive is already there");
  assert.throws(() => buildEngine(root, { ...mac, download }), /does not match the pin/);
  assert.deepEqual(inVendor(root), [`llama.cpp-${commit}.tar.gz`]);
});

test("anything but a Mac with an Apple chip is refused before a download", (t) => {
  const root = checkout(t);
  const download = () => assert.fail("nothing may be downloaded");
  for (const other of [{ platform: "win32", arch: "x64" }, { platform: "darwin", arch: "x64" }, { platform: "linux", arch: "arm64" }])
    assert.throws(() => buildEngine(root, { ...other, download }), /only for Macs with Apple chips/);
  assert.deepEqual(inVendor(root), []);
});
