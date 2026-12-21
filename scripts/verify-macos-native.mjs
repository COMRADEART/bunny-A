import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OwnedProcessGroup, outputPipe } from "../src/lib/bunny-host/owned-process-group.server.ts";
import { launchVoiceWorker } from "../src/lib/bunny-host/voice/voice-worker.server.ts";
import { ComputerCapability } from "../src/lib/bunny-missions/capabilities/computer.server.ts";
import { probeMacLocalEcosystem } from "../src/lib/bunny-host/macos-local-bridge.server.ts";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

async function main() {
  assert.equal(process.platform, "darwin", "verify-macos-native must run on macOS");

  console.log("1. Verifying native macOS OwnedProcessGroup (process-group isolation + killpg)...");
  {
    let outBuf = "";
    const out = await outputPipe((c) => { outBuf += c.toString("utf8"); });
    const err = await outputPipe(() => {});
    const grp = new OwnedProcessGroup("/bin/sh", root, { action: "verify.macos.ownership" });
    grp.spawn("/bin/sh", ["-c", "/bin/sleep 30 & /bin/sleep 30 & echo READY"], root, process.env, out.name, err.name);
    await new Promise((r) => setTimeout(r, 150));
    const before = grp.inspect();
    assert.ok(before.activeProcesses >= 2, `expected >=2 active processes in group, got ${before.activeProcesses}`);
    assert.equal(before.limitFlags, 0x2000, "expected kill-on-close limitFlags 0x2000");
    assert.ok(outBuf.includes("READY"), "expected stdout via Unix socket pipe");
    const afterTerm = grp.terminate();
    await new Promise((r) => setTimeout(r, 80));
    const afterInspect = grp.inspect();
    grp.close("stopped");
    await Promise.all([out.close(), err.close()]);
    assert.ok(afterTerm >= 0, "terminate() returns non-blocking kernel activeProcesses count");
    assert.equal(afterInspect.activeProcesses, 0, "inspect() after terminate should report 0 active processes");
    console.log(`   PASS: tracked ${before.activeProcesses} members -> terminated to 0`);
  }

  console.log("2. Verifying native Swift macOS Voice Worker (bunny-voice/1 protocol + barge-in)...");
  {
    const events = [];
    const worker = await launchVoiceWorker({
      root,
      extraArgs: ["--input-synth", "Verify macOS voice", "--output", "null", "--fixture-pace", "4"],
      onProtocolError: (msg) => { throw new Error(`Voice protocol error: ${msg}`); },
    });
    worker.onEvent((ev) => events.push(ev));
    const waitFor = (pred, ms = 4000) => new Promise((res, rej) => {
      const start = Date.now();
      const iv = setInterval(() => {
        const hit = events.find(pred);
        if (hit) { clearInterval(iv); res(hit); }
        else if (Date.now() - start > ms) { clearInterval(iv); rej(new Error(`Timeout; seen: ${events.map((e) => e.ev).join(",")}`)); }
      }, 20);
    });
    const ready = await waitFor((e) => e.ev === "ready");
    assert.equal(ready.protocol, "bunny-voice/1");
    assert.equal(ready.stt.local, true);
    assert.equal(ready.tts.local, true);

    worker.send({ op: "devices" });
    const devs = await waitFor((e) => e.ev === "devices");
    assert.ok(Array.isArray(devs.outputs), "expected CoreAudio outputs array");

    worker.send({ op: "capture.start", turn: "v1", gen: 1, device: -1, endpointing: "vad", maxMs: 5000 });
    const final = await waitFor((e) => e.ev === "stt.final");
    assert.equal(final.text, "Verify macOS voice");

    worker.send({ op: "speak", turn: "v1", gen: 1, seq: 0, text: "Testing barge in cancellation on macOS.", device: -1, voice: null });
    await waitFor((e) => e.ev === "playback.started");
    worker.send({ op: "speak.cancel", gen: 1 });
    const cancelled = await waitFor((e) => e.ev === "speak.cancelled");
    assert.equal(cancelled.wasPlaying, true);

    await worker.close();
    console.log(`   PASS: protocol=bunny-voice/1, outputs=${devs.outputs.length}, stt="${final.text}", bargeIn=OK`);
  }

  console.log("3. Verifying macOS ComputerCapability health & manifest...");
  {
    const comp = new ComputerCapability(join(root, ".tmp-macos-verify"));
    const health = await comp.health();
    assert.equal(health.availability, "available");
    assert.ok(comp.manifest.platforms.includes("darwin"));
    console.log(`   PASS: ${health.detail}`);
  }

  console.log("4. Verifying Apple M6 Local AI Ecosystem Bridge...");
  {
    const eco = await probeMacLocalEcosystem();
    assert.equal(eco.platform, "darwin");
    console.log(`   PASS: bunnyCli=${eco.bunnyCli.version ?? "not found"}, ollama=${eco.services.ollama.reachable}, openWebUi=${eco.services.openWebUi.reachable}`);
  }

  console.log("5. Verifying BunnyA.app macOS bundle artifacts...");
  {
    const bundle = join(root, "native/macos/build/BunnyA.app");
    for (const rel of [
      "Contents/MacOS/BunnyA",
      "Contents/Info.plist",
      "Contents/Resources/AppIcon.icns",
      "Contents/Resources/characters/bunny.hero.png",
    ]) {
      assert.ok(existsSync(join(bundle, rel)), `Missing bundle artifact: ${rel}`);
    }
    console.log("   PASS: BunnyA.app binary, Info.plist, AppIcon.icns, and character assets verified");
  }

  console.log("\nALL 5 NATIVE MACOS VERIFICATION GATES PASSED!");
}

main().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
