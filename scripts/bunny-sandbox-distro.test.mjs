import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { DISTRO, IMAGE, WALL_CHECKS, configureScript, distroNames, installPlan, wslConf } from "./bunny-sandbox-distro.mjs";

test("wsl.conf turns automount, fstab mounts, Windows interop and the Windows PATH off", () => {
  const conf = wslConf();
  const section = (name) => new RegExp(`\\[${name}\\]([^[]*)`).exec(conf)[1];
  assert.match(section("automount"), /^enabled = false$/m);
  assert.match(section("automount"), /^mountFsTab = false$/m);
  assert.match(section("interop"), /^enabled = false$/m);
  assert.match(section("interop"), /^appendWindowsPath = false$/m);
  assert.match(section("user"), /^default = bunny$/m);
  assert.match(section("boot"), /^systemd = true$/m);
});

test("the configure script writes exactly that wsl.conf, adds an unprivileged user, and is valid sh", () => {
  const script = configureScript();
  const b64 = /echo '([A-Za-z0-9+/=]+)' \| base64 -d > \/etc\/wsl\.conf/.exec(script)[1];
  assert.equal(Buffer.from(b64, "base64").toString(), wslConf());
  assert.match(script, /useradd --create-home --shell \/bin\/bash --uid 1000 bunny/);
  assert.doesNotMatch(script, /\/mnt\//, "nothing is read from a Windows drive");
  assert.doesNotMatch(script, /sudo|usermod -aG|NOPASSWD/, "bunny gets no admin rights");
  if (spawnSync("sh", ["-c", "true"]).status === 0) assert.equal(spawnSync("sh", ["-n", "-c", script]).status, 0);
});

test("install imports a pinned image as its own distro and never touches the default one", () => {
  assert.match(IMAGE.url, /^https:\/\/cloud-images\.ubuntu\.com\/wsl\/releases\/24\.04\//);
  assert.match(IMAGE.sha256, /^[0-9a-f]{64}$/);
  const plan = installPlan("C:\\Users\\x\\AppData\\Local\\BunnyA");
  assert.deepEqual(plan.steps.map((s) => s.what), ["download", "wsl", "wsl", "wsl", "verify", "delete"]);
  assert.deepEqual(plan.steps[1].args.slice(0, 2), ["--import", DISTRO]);
  assert.deepEqual(plan.steps[1].args.slice(-2), ["--version", "2"]);
  assert.deepEqual(plan.steps[2].args.slice(0, 4), ["-d", DISTRO, "-u", "root"]);
  assert.deepEqual(plan.steps[3].args, ["--terminate", DISTRO], "wsl.conf only applies after a restart");
  for (const step of plan.steps.filter((s) => s.what === "wsl")) {
    assert.ok(!step.args.includes("--set-default") && !step.args.includes("-s"), "the default distro is never changed");
    assert.ok(step.args.includes(DISTRO));
  }
});

test("distro names are read from wsl.exe's UTF-16 output", () => {
  assert.deepEqual(distroNames(Buffer.from("Ubuntu\r\nBunnyA-Sandbox\r\n", "utf16le")), ["Ubuntu", "BunnyA-Sandbox"]);
  assert.deepEqual(distroNames(Buffer.from("Ubuntu\nBunnyA-Sandbox\n")), ["Ubuntu", "BunnyA-Sandbox"]);
  for (const cmd of Object.values(WALL_CHECKS)) assert.match(cmd, /echo present \|\| echo absent$/);
});
