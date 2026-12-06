import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DISTRO, IMAGE, START_OVER, USERADD, WALL_CHECKS, automountCheck, configureScript, distroNames, installPlan, installWith, tidyScript, wslConf } from "./bunny-sandbox-distro.mjs";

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
  assert.ok(script.includes(USERADD.join(" ")));
  assert.doesNotMatch(script, /--uid/, "the pinned image already has ubuntu at UID 1000; a fixed UID aborts setup");
  assert.doesNotMatch(script, /\/mnt\//, "nothing is read from a Windows drive");
  assert.doesNotMatch(script, /sudo|usermod -aG|NOPASSWD/, "bunny gets no admin rights");
  if (spawnSync("sh", ["-c", "true"]).status === 0) assert.equal(spawnSync("sh", ["-n", "-c", script]).status, 0);
});

test("install imports a pinned image as its own distro and never touches the default one", () => {
  assert.match(IMAGE.url, /^https:\/\/cloud-images\.ubuntu\.com\/wsl\/releases\/24\.04\//);
  assert.match(IMAGE.sha256, /^[0-9a-f]{64}$/);
  const plan = installPlan("C:\\Users\\x\\AppData\\Local\\BunnyA");
  assert.deepEqual(plan.steps.map((s) => s.what), ["download", "wsl", "wsl", "wsl", "wsl", "verify", "delete"]);
  assert.deepEqual(plan.steps[1].args.slice(0, 2), ["--import", DISTRO]);
  assert.deepEqual(plan.steps[1].args.slice(-2), ["--version", "2"]);
  assert.deepEqual(plan.steps[2].args.slice(0, 4), ["-d", DISTRO, "-u", "root"]);
  assert.deepEqual(plan.steps[3].args, ["--terminate", DISTRO], "wsl.conf only applies after a restart");
  assert.deepEqual(plan.steps[4].args.slice(0, 4), ["-d", DISTRO, "-u", "root"], "the leftover empty drive folders are tidied after the restart");
  for (const step of plan.steps.filter((s) => s.what === "wsl")) {
    assert.ok(!step.args.includes("--set-default") && !step.args.includes("-s"), "the default distro is never changed");
    assert.ok(step.args.includes(DISTRO));
  }
});

test("distro names are read from wsl.exe's UTF-16 output", () => {
  assert.deepEqual(distroNames(Buffer.from("Ubuntu\r\nBunnyA-Sandbox\r\n", "utf16le")), ["Ubuntu", "BunnyA-Sandbox"]);
  assert.deepEqual(distroNames(Buffer.from("Ubuntu\nBunnyA-Sandbox\n")), ["Ubuntu", "BunnyA-Sandbox"]);
  assert.match(WALL_CHECKS.interop, /echo present \|\| echo absent$/);
  assert.equal(WALL_CHECKS.automount, automountCheck("/proc/self/mounts"));
});

const canUserns = process.platform === "linux" && spawnSync("unshare", ["--user", "--map-root-user", "true"]).status === 0;
const hasUseradd = spawnSync("sh", ["-c", "useradd --help 2>&1 | grep -q -- --prefix"]).status === 0;

test("the bunny user is created even though the image already has ubuntu at UID 1000", { skip: canUserns && hasUseradd ? false : "needs useradd --prefix and user namespaces" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-useradd-"));
  try {
    // The relevant part of Canonical's image: user ubuntu already holds UID 1000.
    mkdirSync(join(dir, "etc"));
    writeFileSync(join(dir, "etc/passwd"), "root:x:0:0:root:/root:/bin/bash\nubuntu:x:1000:1000::/home/ubuntu:/bin/bash\n");
    writeFileSync(join(dir, "etc/group"), "root:x:0:\nubuntu:x:1000:\n");
    writeFileSync(join(dir, "etc/shadow"), "root:*::0:99999:7:::\nubuntu:!::0:99999:7:::\n");
    writeFileSync(join(dir, "etc/gshadow"), "root:*::\nubuntu:!::\n");
    writeFileSync(join(dir, "etc/login.defs"), "UID_MIN 1000\nUID_MAX 60000\nGID_MIN 1000\nGID_MAX 60000\n");
    chmodSync(join(dir, "etc/shadow"), 0o600);
    chmodSync(join(dir, "etc/gshadow"), 0o600);
    // --create-home is left out here only because chown to the new UID needs more than one mapped id in the test namespace.
    const add = (args) => spawnSync("unshare", ["--user", "--map-root-user", args[0], "--prefix", dir, ...args.slice(1).filter((a) => a !== "--create-home")], { encoding: "utf8" });
    assert.notEqual(add(["useradd", "--shell", "/bin/bash", "--uid", "1000", "bunny"]).status, 0, "the old fixed-UID command fails here, so this test would have caught it");
    const r = add([...USERADD]);
    assert.equal(r.status, 0, r.stderr);
    const bunny = readFileSync(join(dir, "etc/passwd"), "utf8").split("\n").find((l) => l.startsWith("bunny:"));
    assert.ok(bunny && bunny.split(":")[2] !== "1000" && bunny.split(":")[2] !== "0", bunny);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the C: check looks at real mounts: an empty /mnt/c folder left from first boot passes", { skip: process.platform === "win32" ? "runs the check with awk" : false }, () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-automount-"));
  try {
    const check = (rows) => { const f = join(dir, `m${Math.random().toString(36).slice(2)}`); writeFileSync(f, rows.join("\n") + "\n"); return spawnSync("sh", ["-c", automountCheck(f)], { encoding: "utf8" }).stdout.trim(); };
    assert.equal(check(["none / ext4 rw 0 0", "none /mnt/wsl tmpfs rw 0 0", "drivers /usr/lib/wsl/drivers 9p ro 0 0"]), "absent");
    assert.equal(check(["none / ext4 rw 0 0", "C:\\134 /mnt/c 9p rw,aname=drvfs 0 0"]), "present");
    assert.equal(check(["none / ext4 rw 0 0", "D:\\134 /mnt/d/x 9p rw 0 0"]), "present");
    assert.equal(spawnSync("sh", ["-n", "-c", tidyScript()]).status, 0);
    assert.match(tidyScript(), /mountpoint -q "\$d"/, "tidy removes only folders that are not mounts");
    assert.match(tidyScript(), /rmdir/, "and only empty ones");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A fake wsl.exe: records calls; `fail` decides which step exits non-zero. */
function fakeWsl({ installed = [], fail = () => false } = {}) {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    if (args[0] === "-l") return { status: 0, stdout: Buffer.from(installed.join("\r\n"), "utf16le") };
    return fail(args) ? { status: 4, stdout: "", stderr: "useradd: UID 1000 is not unique" } : { status: 0, stdout: "configured", stderr: "" };
  };
  return { run, calls };
}

test("a failed setup removes the half-configured distro it created, so install can simply be run again", async () => {
  const base = mkdtempSync(join(tmpdir(), "bunny-install-"));
  try {
    const w = fakeWsl({ fail: (args) => args[2] === "-u" && args.at(-1).includes("useradd") });
    await assert.rejects(installWith({ platform: "win32", base, wsl: w.run, download: async () => {}, verify: async () => {}, log: () => {} }),
      (e) => /UID 1000 is not unique/.test(e.message) && /was removed again/.test(e.message));
    assert.deepEqual(w.calls.at(-1), ["--unregister", DISTRO]);

    const v = fakeWsl();
    await assert.rejects(installWith({ platform: "win32", base, wsl: v.run, download: async () => {}, verify: async () => { throw new Error("automount: STILL ON"); }, log: () => {} }), /was removed again/);
    assert.deepEqual(v.calls.at(-1), ["--unregister", DISTRO], "a distro that fails verify is not left registered");

    const d = fakeWsl();
    await assert.rejects(installWith({ platform: "win32", base, wsl: d.run, download: async () => { throw new Error("sha256 mismatch"); }, verify: async () => {}, log: () => {} }), /sha256 mismatch/);
    assert.ok(!d.calls.some((a) => a[0] === "--unregister"), "nothing was imported, so nothing is unregistered");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("an already-installed distro that fails its checks says exactly how to start over", async () => {
  const w = fakeWsl({ installed: ["Ubuntu", DISTRO] });
  await assert.rejects(installWith({ platform: "win32", base: "x", wsl: w.run, download: async () => {}, verify: async () => { throw new Error("box probe: BLOCKED"); }, log: () => {} }),
    (e) => e.message.includes(START_OVER));
  assert.ok(!w.calls.some((a) => a[0] === "--unregister" || a[0] === "--import"), "an existing distro is never removed or re-imported without the owner");
});

test("a successful first install notes that the distro became the WSL default", async () => {
  const base = mkdtempSync(join(tmpdir(), "bunny-install-"));
  const logs = [];
  try {
    await installWith({ platform: "win32", base, wsl: fakeWsl().run, download: async () => {}, verify: async () => {}, log: (m) => logs.push(m) });
    assert.ok(logs.some((m) => /default WSL distro/.test(m)));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
