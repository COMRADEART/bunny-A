import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SkyDiveEngine, renderSkyDiveMarkdown } from "./skydive.server.ts";
import { SkyDriveVault } from "./skydrive.server.ts";

async function waitFor(pred: () => boolean, ms = 3000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error("Timed out waiting for SkyDive state");
    await new Promise((r) => setTimeout(r, 15));
  }
}

test("SkyDive runs 30,000 ft -> 15,000 ft -> 5,000 ft -> 0 ft Touchdown and archives briefing to SkyDrive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-skydive-test-"));
  try {
    const vault = new SkyDriveVault(join(dir, "vault"));
    const events: string[] = [];
    let callCount = 0;

    const engine = new SkyDiveEngine({
      stateFile: join(dir, "skydive.json"),
      runModel: async ({ prompt }) => {
        callCount++;
        return {
          ok: true,
          output: `Stage output #${callCount} for ${prompt.split("\n")[0]}`,
          model: "qwen3.5:9b",
          provider: "ollama",
        };
      },
      archiveToSkyDrive: (path, md, actor) => {
        vault.write(path, { content: md, encoding: "utf8", actor });
      },
      onUpdate: (type) => events.push(type),
    });

    const dive = engine.start({
      topic: "Design local-first multi-agent memory sync",
      preset: "codebase",
      customTracks: ["Storage Engine", "Conflict Resolution"],
      localOnly: true,
    });

    assert.equal(dive.tracks.length, 2);
    await waitFor(() => engine.get(dive.id)?.status === "completed");

    const done = engine.get(dive.id)!;
    assert.equal(done.altitude, 0);
    assert.equal(done.horizon.state, "completed");
    assert.equal(done.tracks.every((t) => t.state === "completed"), true);
    assert.equal(done.canopy.state, "completed");
    assert.equal(done.touchdown.state, "completed");
    assert.equal(callCount, 5); // 1 horizon + 2 tracks + 1 canopy + 1 touchdown
    assert.ok(done.savedSkyDrivePath?.startsWith("SkyDive/"), "briefing archived to SkyDrive");

    const archived = vault.read(done.savedSkyDrivePath!);
    assert.ok(archived.content.includes("Design local-first multi-agent memory sync"));
    assert.ok(renderSkyDiveMarkdown(done).includes("## 0 ft — Touchdown Briefing"));
    assert.ok(events.includes("skydive.started"));
    assert.ok(events.includes("skydive.completed"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SkyDive cancellation stops cleanly and Host restart recovers running dives as interrupted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-skydive-cancel-"));
  try {
    const stateFile = join(dir, "skydive.json");
    const engine = new SkyDiveEngine({
      stateFile,
      runModel: async ({ signal }) => {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 400);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve(null);
          });
        });
        return { ok: !signal.aborted, output: "partial", model: "qwen3.5:9b", provider: "ollama", error: signal.aborted ? "aborted" : null };
      },
    });

    const dive = engine.start({ topic: "Cancel test", preset: "research" });
    await new Promise((r) => setTimeout(r, 30));
    const cancelled = engine.cancel(dive.id);
    assert.equal(cancelled?.status, "cancelled");

    // Simulate an unclean Host crash with a persisted "running" dive
    writeFileSync(
      stateFile,
      JSON.stringify({
        schema: "bunny.skydive.v1",
        dives: [{ ...dive, id: "crashed-1", status: "running", altitude: 15000 }],
      }),
      "utf8",
    );
    const restarted = new SkyDiveEngine({
      stateFile,
      runModel: async () => ({ ok: true, output: "", model: null, provider: null }),
    });
    const recovered = restarted.get("crashed-1");
    assert.equal(recovered?.status, "interrupted");
    assert.match(recovered?.error ?? "", /Host restarted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
