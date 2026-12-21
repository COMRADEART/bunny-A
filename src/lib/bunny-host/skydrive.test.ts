import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkyDriveError, SkyDriveVault, normalizeVirtualPath } from "./skydrive.server.ts";
import { CONNECTOR_REGISTRY, validateConnectorRegistration } from "./ma4/connector-registry.ts";

function makeTempVault() {
  const dir = mkdtempSync(join(tmpdir(), "bunny-skydrive-test-"));
  const vault = new SkyDriveVault(join(dir, "vault"));
  return { dir, vault, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("SkyDrive path normalization blocks traversal, reserved metadata, null bytes, and drive prefixes", () => {
  assert.equal(normalizeVirtualPath("", true), "");
  assert.equal(normalizeVirtualPath("/notes/hello.md"), "notes/hello.md");
  assert.equal(normalizeVirtualPath("docs\\plan.txt"), "docs/plan.txt");

  for (const bad of [
    "../secret.txt",
    "notes/../../etc/passwd",
    ".skydrive/versions.json",
    "a/.skydrive/x",
    "C:\\Windows\\win.ini",
    "bad\0name.txt",
    "bad:name.txt",
    "",
  ]) {
    assert.throws(() => normalizeVirtualPath(bad), SkyDriveError, `Expected rejection for: ${bad}`);
  }
});

test("SkyDrive CRUD, binary base64 round-trip, compare-and-swap, and SHA-256 versioning", () => {
  const { vault, cleanup } = makeTempVault();
  try {
    vault.mkdir("Projects/Bunny");
    const first = vault.write("Projects/Bunny/readme.md", { content: "# V1\nHello SkyDrive", actor: "workstation" });
    assert.equal(first.previousVersionId, null);
    assert.equal(first.entry.versionCount, 0);

    // Read marks output untrusted for AI safety
    const read1 = vault.read("Projects/Bunny/readme.md");
    assert.equal(read1.content, "# V1\nHello SkyDrive");
    assert.equal(read1.untrusted, true);

    // Overwrite creates automatic SHA-256 version snapshot
    const second = vault.write("Projects/Bunny/readme.md", {
      content: "# V2\nUpdated content",
      expectedSha256: read1.sha256,
      actor: "device:iphone-1",
    });
    assert.ok(second.previousVersionId, "overwrite must snapshot previous version");
    assert.equal(second.entry.versionCount, 1);

    // Stale compare-and-swap must refuse with VERSION_CONFLICT
    assert.throws(
      () => vault.write("Projects/Bunny/readme.md", { content: "# Stale", expectedSha256: read1.sha256 }),
      (err: unknown) => err instanceof SkyDriveError && err.code === "VERSION_CONFLICT",
    );

    // Restore version 1 (and automatically snapshot version 2 before restoring!)
    const vers = vault.versions("Projects/Bunny/readme.md");
    assert.equal(vers.length, 1);
    const restored = vault.restoreVersion("Projects/Bunny/readme.md", vers[0].id);
    assert.equal(restored.sha256, read1.sha256);
    assert.equal(vault.read("Projects/Bunny/readme.md").content, "# V1\nHello SkyDrive");
    assert.equal(vault.versions("Projects/Bunny/readme.md").length, 2);

    // Binary base64 round-trip
    const rawBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x42, 0x75]);
    vault.write("images/pixel.png", { content: rawBytes.toString("base64"), encoding: "base64" });
    const binRead = vault.read("images/pixel.png", { encoding: "base64" });
    assert.equal(Buffer.from(binRead.content, "base64").compare(rawBytes), 0);
  } finally {
    cleanup();
  }
});

test("SkyDrive move, search (name + content), soft-delete trash, restore, and purge", () => {
  const { vault, cleanup } = makeTempVault();
  try {
    vault.write("notes/alpha.md", { content: "Apple M6 neural engine benchmarks" });
    vault.write("notes/beta.txt", { content: "Local-first cloud sync" });

    // Search by filename and by content
    const byName = vault.search("alpha");
    assert.equal(byName.length, 1);
    assert.equal(byName[0].matchKind, "name");
    assert.equal(byName[0].untrusted, true);

    const byContent = vault.search("neural engine");
    assert.equal(byContent.length, 1);
    assert.equal(byContent[0].matchKind, "content");
    assert.ok(byContent[0].snippet?.includes("neural engine"));

    // Move preserves path and updates listings
    const moved = vault.move("notes/alpha.md", "archive/alpha-renamed.md");
    assert.equal(moved.path, "archive/alpha-renamed.md");
    assert.equal(vault.list("archive").entries.length, 1);

    // Soft-delete moves into trash; restore brings it back
    const trashed = vault.remove("archive/alpha-renamed.md", { actor: "device:android-1" });
    assert.equal(vault.list("archive").entries.length, 0);
    assert.equal(vault.listTrash().length, 1);
    assert.equal(trashed.originalPath, "archive/alpha-renamed.md");

    vault.restoreTrash(trashed.id);
    assert.equal(vault.list("archive").entries.length, 1);
    assert.equal(vault.listTrash().length, 0);

    // Trash again and permanently purge
    const t2 = vault.remove("archive/alpha-renamed.md");
    const purged = vault.purgeTrash(t2.id);
    assert.equal(purged.purged, 1);
    assert.equal(vault.listTrash().length, 0);

    const summary = vault.summary();
    assert.equal(summary.schema, "bunny.skydrive.v1");
    assert.equal(summary.fileCount, 1);
    assert.equal(summary.trashCount, 0);
  } finally {
    cleanup();
  }
});

test("SkyDrive rejects symbolic link escape attempts", () => {
  const { dir, vault, cleanup } = makeTempVault();
  try {
    const outside = join(dir, "outside.txt");
    writeFileSync(outside, "top-secret-outside", "utf8");
    symlinkSync(outside, join(vault.root, "escape.txt"));

    assert.throws(
      () => vault.read("escape.txt"),
      (err: unknown) => err instanceof SkyDriveError && err.code === "SYMLINK_REJECTED",
    );
    // Listing must also omit symlinks
    assert.equal(vault.list("").entries.some((e) => e.name === "escape.txt"), false);
  } finally {
    cleanup();
  }
});

test("SkyDrive AI connector registration passes all T6-A least-privilege checks", () => {
  const entry = CONNECTOR_REGISTRY.skydrive;
  assert.ok(entry, "skydrive connector must be registered");
  assert.equal(entry.enabledInProductionByDefault, true);
  assert.equal(entry.liveQualificationStatus, "QUALIFIED_LOCAL");
  const validation = validateConnectorRegistration(entry);
  assert.equal(validation.ok, true, `Validation errors: ${validation.errors.join("; ")}`);
});

test("SkyDrive sync manifest cursor changes on mutation and temporary share links enforce revocation", () => {
  const { vault, cleanup } = makeTempVault();
  try {
    vault.write("docs/plan.md", { content: "SkyDrive Sync v1" });
    const m1 = vault.manifest();
    assert.equal(m1.schema, "bunny.skydrive.sync.v1");
    assert.equal(m1.entries.some((e) => e.path === "docs/plan.md" && !!e.sha256), true);

    vault.write("docs/plan.md", { content: "SkyDrive Sync v2" });
    const m2 = vault.manifest();
    assert.notEqual(m1.cursor, m2.cursor, "sync cursor must change when file hash changes");

    // Share link create -> resolve -> revoke
    const share = vault.createShare("docs/plan.md", { ttlMinutes: 30, actor: "workstation" });
    assert.equal(vault.listShares().length, 1);
    const sharedRead = vault.resolveShareToken(share.token);
    assert.equal(sharedRead.content, "SkyDrive Sync v2");

    vault.revokeShare(share.id);
    assert.equal(vault.listShares().length, 0);
    assert.throws(
      () => vault.resolveShareToken(share.token),
      (err: unknown) => err instanceof SkyDriveError && err.code === "SHARE_INVALID",
    );
  } finally {
    cleanup();
  }
});
