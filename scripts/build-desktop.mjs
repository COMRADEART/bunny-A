#!/usr/bin/env node
/**
 * Unified cross-platform desktop build & packaging CLI for Bunny A (macOS & Windows).
 *
 * Usage:
 *   node scripts/build-desktop.mjs             # Build native addon + voice worker + 5-tab desktop app
 *   node scripts/build-desktop.mjs --package   # Also build distributable (.dmg on macOS / dev package on Windows)
 *   node scripts/build-desktop.mjs --verify    # Also run native desktop verification suite
 *   node scripts/build-desktop.mjs --install   # Also install into /Applications (macOS) or dev candidate (Windows)
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = new Set(process.argv.slice(2));
const shouldPackage = args.has("--package");
const shouldVerify = args.has("--verify");
const shouldInstall = args.has("--install");
const platform = process.platform;

function run(cmd, cmdArgs, label, extraEnv = {}) {
  console.log(`\n==> ${label}`);
  const res = spawnSync(cmd, cmdArgs, { cwd: root, stdio: "inherit", env: { ...process.env, ...extraEnv } });
  if (res.error) {
    console.error(`Failed to launch ${cmd}: ${res.error.message}`);
    process.exit(1);
  }
  if (res.status !== 0) {
    console.error(`Step failed (${label}) with exit code ${res.status}`);
    process.exit(res.status ?? 1);
  }
}

if (platform !== "darwin" && platform !== "win32") {
  console.error(`Unsupported desktop platform: ${platform}. Supported: darwin (macOS), win32 (Windows).`);
  process.exit(1);
}

console.log(`Bunny A Unified Desktop Build (${platform === "darwin" ? "macOS SwiftUI" : "Windows WPF"} · 5-Tab Minimal Shell)`);

// 1. Native process-ownership addon (macOS kqueue/killpg or Windows Job Object)
run(process.execPath, [join(root, "scripts/build-owned-process.mjs")], "1/3 Building native OwnedProcessGroup addon");

// 2. Native local voice worker (macOS AVAudioEngine/Kokoro or Windows WASAPI)
run(process.execPath, [join(root, "scripts/build-voice-worker.mjs")], "2/3 Building native local Voice Worker");

// 3. Native desktop application
if (platform === "darwin") {
  run("bash", [join(root, "native/macos/build.sh")], "3/3 Building macOS BunnyA.app");

  if (shouldInstall) {
    const src = join(root, "native/macos/build/BunnyA.app");
    const dst = "/Applications/BunnyA.app";
    console.log(`\n==> Installing ${src} -> ${dst}`);
    if (existsSync(dst)) rmSync(dst, { recursive: true, force: true });
    cpSync(src, dst, { recursive: true });
    console.log("   Installed /Applications/BunnyA.app");
  }

  if (shouldPackage) {
    run("bash", [join(root, "native/macos/package-dmg.sh")], "Packaging macOS DMG release", { SKIP_BUILD: "1" });
  }

  if (shouldVerify) {
    run(process.execPath, ["--experimental-strip-types", join(root, "scripts/verify-macos-native.mjs")], "Verifying macOS native runtime & bundle");
  }
} else {
  const pwsh = "powershell.exe";
  run(pwsh, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "native/windows/build.ps1")], "3/3 Building Windows BunnyA.exe");

  if (shouldPackage) {
    run(pwsh, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "native/windows/package-dev-candidate.ps1")], "Packaging Windows dev candidate");
  }

  if (shouldInstall) {
    run(pwsh, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "native/windows/install-dev-candidate.ps1")], "Installing Windows dev candidate");
  }

  if (shouldVerify) {
    run(process.execPath, [join(root, "scripts/test-windows-native.mjs")], "Verifying Windows native WPF acceptance checks");
  }
}

console.log("\nBunny A desktop build completed cleanly.");
