#!/usr/bin/env node
/**
 * Sets up the dedicated WSL2 distro that agent boxes run in (sandbox phase 1). Run it yourself on the Windows PC:
 *
 *   npm run sandbox:distro -- install     download the pinned Ubuntu 24.04 WSL image, check its sha256, import it as
 *                                         "BunnyA-Sandbox", add the unprivileged "bunny" user and write a wsl.conf that
 *                                         turns automount and Windows interop OFF; then prove both are off
 *   npm run sandbox:distro -- verify      re-run the checks and the box probe
 *   npm run sandbox:distro -- remove --yes   unregister the distro (deletes everything inside it)
 *
 * Bunny never runs this on its own. Nothing here changes the default distro or any Windows setting.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DISTRO = "BunnyA-Sandbox";
/** Canonical's WSL image for Ubuntu 24.04 (noble), release 20240423. Changing it is a reviewed code change. */
export const IMAGE = Object.freeze({
  url: "https://cloud-images.ubuntu.com/wsl/releases/24.04/20240423/ubuntu-noble-wsl-amd64-wsl.rootfs.tar.gz",
  sha256: "8251e27ffff381a4af5f41dcb94d867de3e0d9774a9241908ab34555d99315ea",
  bytes: 356739129,
});

/** The distro's own wall: no Windows drives, no Windows programs, no Windows PATH. */
export function wslConf() {
  return [
    "# Written by Bunny A (scripts/bunny-sandbox-distro.mjs). Agent boxes rely on every line below.",
    "[automount]",
    "enabled = false",
    "mountFsTab = false",
    "",
    "[interop]",
    "enabled = false",
    "appendWindowsPath = false",
    "",
    "[boot]",
    "systemd = true",
    "",
    "[user]",
    "default = bunny",
    "",
  ].join("\n");
}

/** Runs as root inside the freshly imported distro, before wsl.conf takes effect. Passed inline: no file from C:. */
export function configureScript() {
  const conf = Buffer.from(wslConf()).toString("base64");
  return [
    "set -eu",
    "id bunny >/dev/null 2>&1 || useradd --create-home --shell /bin/bash --uid 1000 bunny",
    // Lingering keeps the user's systemd manager up, so boxes get their own cgroup scope with memory and process limits.
    "mkdir -p /var/lib/systemd/linger && touch /var/lib/systemd/linger/bunny",
    `echo '${conf}' | base64 -d > /etc/wsl.conf`,
    "chmod 0644 /etc/wsl.conf",
    "for t in python3 unshare setpriv prlimit timeout systemd-run mount; do command -v $t >/dev/null || { echo missing:$t; exit 9; }; done",
    "echo configured",
  ].join("\n");
}

/** The exact steps install takes, for review and for tests. */
export function installPlan(baseDir) {
  const dir = join(baseDir, "sandbox-distro");
  const image = join(baseDir, "sandbox-image.tar.gz");
  return {
    dir,
    image,
    steps: [
      { what: "download", url: IMAGE.url, to: image, sha256: IMAGE.sha256, bytes: IMAGE.bytes },
      { what: "wsl", args: ["--import", DISTRO, dir, image, "--version", "2"] },
      { what: "wsl", args: ["-d", DISTRO, "-u", "root", "--exec", "/bin/sh", "-c", configureScript()] },
      { what: "wsl", args: ["--terminate", DISTRO] },
      { what: "verify" },
      { what: "delete", path: image },
    ],
  };
}

/** `wsl.exe -l -q` prints UTF-16LE with NULs; read it either way. */
export function distroNames(raw) {
  const text = raw.includes(0) ? raw.toString("utf16le") : raw.toString("utf8");
  return text.split(/\r?\n/).map((s) => s.replace(/\0/g, "").trim()).filter(Boolean);
}

/** Checks run inside the distro itself (not a box): both must print "absent". */
export const WALL_CHECKS = {
  automount: "test -e /mnt/c && echo present || echo absent",
  interop: "test -e /proc/sys/fs/binfmt_misc/WSLInterop -o -e /proc/sys/fs/binfmt_misc/WSLInterop-late && echo present || echo absent",
};

function wsl(args, options = {}) {
  const r = spawnSync("wsl.exe", args, { windowsHide: true, ...options });
  if (r.error) throw new Error(`wsl.exe could not start: ${r.error.message}. Install WSL first (wsl --install --no-distribution).`);
  return r;
}

async function download(url, to, expected) {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Download failed: HTTP ${response.status}`);
  const hash = createHash("sha256");
  const out = createWriteStream(to);
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > expected.bytes) { out.destroy(); rmSync(to, { force: true }); throw new Error("The image is larger than the pinned size; refusing it."); }
    hash.update(chunk);
    if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
    if (bytes % (32 * 1024 * 1024) < chunk.length) process.stdout.write(`  ${Math.round((bytes / expected.bytes) * 100)}%\r`);
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  const digest = hash.digest("hex");
  if (bytes !== expected.bytes || digest !== expected.sha256) {
    rmSync(to, { force: true });
    throw new Error(`The image does not match the pinned sha256 (got ${digest}, ${bytes} bytes); nothing was imported.`);
  }
}

async function verify() {
  const names = distroNames(wsl(["-l", "-q"]).stdout);
  if (!names.includes(DISTRO)) throw new Error(`${DISTRO} is not installed. Run: npm run sandbox:distro -- install`);
  let ok = true;
  for (const [name, cmd] of Object.entries(WALL_CHECKS)) {
    const out = wsl(["-d", DISTRO, "--exec", "/bin/sh", "-c", cmd], { encoding: "utf8" }).stdout.trim();
    console.log(`${name}: ${out === "absent" ? "off" : "STILL ON"}`);
    ok &&= out === "absent";
  }
  const { boxAvailability } = await import("../src/lib/bunny-host/ma4/box-session.server.ts");
  const probe = await boxAvailability();
  console.log(probe.available ? `box probe: ok (kernel ${probe.kernel})` : `box probe: BLOCKED: ${probe.reason}${probe.checks ? " " + JSON.stringify(probe.checks) : ""}`);
  if (!ok || !probe.available) throw new Error("The sandbox distro is not ready. Fix the items above, then run verify again.");
  console.log(`${DISTRO} is ready. Agent boxes can start.`);
}

async function install() {
  if (process.platform !== "win32") throw new Error("The sandbox distro is installed on the Windows PC that runs the Host.");
  const base = join(process.env.LOCALAPPDATA ?? "", "BunnyA");
  if (!process.env.LOCALAPPDATA) throw new Error("LOCALAPPDATA is not set.");
  if (distroNames(wsl(["-l", "-q"]).stdout).includes(DISTRO)) { console.log(`${DISTRO} is already installed; checking it.`); return verify(); }
  const plan = installPlan(base);
  mkdirSync(plan.dir, { recursive: true });
  try {
    for (const step of plan.steps) {
      if (step.what === "download") { console.log(`Downloading ${step.url}`); rmSync(step.to, { force: true }); await download(step.url, step.to, IMAGE); }
      if (step.what === "wsl") {
        const r = wsl(step.args, { encoding: "utf8" });
        if (r.status !== 0) throw new Error(`wsl ${step.args.slice(0, 3).join(" ")} failed (exit ${r.status}): ${(r.stderr || r.stdout || "").replace(/\0/g, "").trim().slice(0, 400)}`);
      }
      if (step.what === "verify") await verify();
      if (step.what === "delete") rmSync(step.path, { force: true });
    }
  } finally {
    rmSync(plan.image, { force: true });
  }
}

function remove(confirmed) {
  if (!confirmed) throw new Error(`This deletes the ${DISTRO} distro and everything in it. Re-run with --yes to confirm.`);
  const r = wsl(["--unregister", DISTRO], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("wsl --unregister failed.");
  console.log(`${DISTRO} removed.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, ...rest] = process.argv.slice(2);
  const run = { install, verify, remove: () => remove(rest.includes("--yes")) }[command ?? ""];
  if (!run) { console.error("usage: npm run sandbox:distro -- install | verify | remove --yes"); process.exit(2); }
  Promise.resolve(run()).catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(1); });
}
