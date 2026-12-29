// Exercise a packaged Mac client without sharing an identity, credentials or data with the installed app.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

assert.equal(process.platform, "darwin");
assert.ok(process.argv[2]?.endsWith(".app"), "Pass the path to a built BunnyA.app");
const source = resolve(process.argv[2]);
execFileSync("codesign", ["--verify", "--deep", "--strict", source]);
const home = mkdtempSync(join(tmpdir(), "bunny-mac-smoke-"));
const app = join(home, "BunnyA.app");
const root = join(home, "workspace");
const dataDirectory = join(home, "state");
const credentials = join(home, "credentials.json");
const env = {
  HOME: home,
  CFFIXED_USER_HOME: home,
  BUNNY_CONFIG_DIRECTORY: join(home, "config"),
  BUNNY_HOST_DATA_DIRECTORY: dataDirectory,
  BUNNY_HOST_CREDENTIALS_FILE: credentials,
  BUNNY_SKYDRIVE_ROOT: join(home, "files"),
};
Object.assign(process.env, env);
for (const name of [
  "BUNNY_STATE_LAYOUT",
  "BUNNY_RELEASE_ROOT",
  "BUNNY_HOST_WORKSPACE",
  "DATABASE_URL",
])
  delete process.env[name];

let client, host;
async function stopClient() {
  if (!client || client.exitCode !== null || client.signalCode !== null) return;
  const stopped = once(client, "exit");
  client.kill("SIGTERM");
  const timer = setTimeout(() => client.kill("SIGKILL"), 5000);
  await stopped;
  clearTimeout(timer);
}
async function launchClient() {
  client = spawn(join(app, "Contents/MacOS/BunnyA"), [], { env: process.env, stdio: "ignore" });
  await once(client, "spawn");
}

async function check(label, launch) {
  const started = Date.now();
  let state = false,
    events;
  const traffic = (req, res) => {
    if (req.headers.authorization !== "Bearer " + host.token) return;
    const path = req.url.split("?")[0];
    if (path === "/state")
      res.once("finish", () => {
        state = res.statusCode === 200;
      });
    if (path === "/events") events = res;
  };
  host.server.on("request", traffic);
  try {
    if (launch) await launchClient();
    while (Date.now() - started < 35000) {
      await delay(200);
      assert.ok(client.exitCode === null && client.signalCode === null, "Test client exited");
      if (state && events?.headersSent && !events.destroyed && events.statusCode === 200) {
        console.log(
          "PASS",
          label,
          "authenticated state and live event stream",
          Date.now() - started,
          "ms",
        );
        return;
      }
    }
    assert.fail(`${label} timed out. State ${state}, events ${events?.statusCode}`);
  } finally {
    host.server.off("request", traffic);
  }
}

try {
  mkdirSync(root);
  if (process.argv.includes("--preview")) {
    mkdirSync(env.BUNNY_CONFIG_DIRECTORY);
    writeFileSync(
      join(env.BUNNY_CONFIG_DIRECTORY, "config.json"),
      JSON.stringify({ workspacePreview: true }),
      { mode: 0o600 },
    );
    console.log("Using disposable project layout preferences");
  }
  execFileSync("ditto", [source, app]);
  // Single-instance enforcement would otherwise activate another running copy.
  execFileSync("/usr/libexec/PlistBuddy", [
    "-c",
    "Set :CFBundleIdentifier com.bunny.phaseone." + randomUUID(),
    join(app, "Contents/Info.plist"),
  ]);
  execFileSync("codesign", ["--force", "--sign", "-", app]);
  execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
  const { startHost } = await import("../../src/lib/bunny-host/http.server.ts");
  async function start() {
    // The Host checks the exact port in incoming Host headers. Reserve a specific loopback port first.
    const allocator = createServer();
    allocator.listen(0, "127.0.0.1");
    await once(allocator, "listening");
    const port = allocator.address().port;
    await new Promise((done) => allocator.close(done));
    const instance = await startHost({
      dataDirectory,
      root,
      workspaceRoot: root,
      port,
      adapters: [],
    });
    writeFileSync(credentials, JSON.stringify({ port, token: instance.token }), { mode: 0o600 });
    return instance;
  }
  if (process.argv.includes("--offline")) {
    // Prevent discovery of other profiles while no Host is listening.
    writeFileSync(credentials, JSON.stringify({ port: 1, token: randomUUID() }), { mode: 0o600 });
    await launchClient();
    await delay(3500);
    assert.ok(
      client.exitCode === null && client.signalCode === null,
      "Client exited during offline startup",
    );
    console.log("PASS offline startup stayed open");
    host = await start();
    await check("first connection after offline startup", false);
  } else {
    host = await start();
    await check("launch", true);
  }
  const generation = host.manager.instanceId;
  await host.close();
  host = undefined;
  host = await start();
  assert.notEqual(host.manager.instanceId, generation);
  await check("Host restart on a new port", false);
  await stopClient();
  await check("client relaunch", true);
} finally {
  await stopClient();
  await host?.close();
  rmSync(home, { recursive: true, force: true });
}
