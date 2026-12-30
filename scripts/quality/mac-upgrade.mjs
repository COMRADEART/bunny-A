// Use a separately archived copy of the tagged release. Never accept a path to user state.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
const [old, legacy, candidate] = process.argv.slice(2).map((p) => resolve(p));
assert.ok(
  old && legacy && candidate,
  "Supply a 2.4.1 source archive and two isolated client probes",
);
const home = mkdtempSync(join(tmpdir(), "bunny-upgrade-"));
const active = join(home, "profile"),
  backup = join(home, "backup"),
  root = join(home, "workspace");
mkdirSync(root);
mkdirSync(active);
const dataDirectory = join(active, "host");
Object.assign(process.env, {
  HOME: home,
  CFFIXED_USER_HOME: home,
  BUNNY_CONFIG_DIRECTORY: join(active, "config"),
  BUNNY_HOST_DATA_DIRECTORY: dataDirectory,
  BUNNY_HOST_CREDENTIALS_FILE: join(active, "credentials.json"),
  BUNNY_SKYDRIVE_ROOT: join(active, "files"),
  OLLAMA_HOST: "http://127.0.0.1:1",
});
for (const key of [
  "BUNNY_STATE_LAYOUT",
  "BUNNY_RELEASE_ROOT",
  "BUNNY_HOST_WORKSPACE",
  "DATABASE_URL",
])
  delete process.env[key];
let launches = 0;
const client = (binary, mode) => execFileSync(binary, [mode], { stdio: "inherit", timeout: 30000 });
async function boot(source, id, stage) {
  const load = (file) => import(pathToFileURL(join(source, "src/lib/bunny-host", file)).href);
  const { startHost } = await load("http.server.ts");
  const { providerBase } = await load("adapters.server.ts");
  const probe = createServer();
  await new Promise((done) => probe.listen(0, "127.0.0.1", done));
  const port = probe.address().port;
  await new Promise((done) => probe.close(done));
  const host = await startHost({
    root,
    workspaceRoot: root,
    dataDirectory,
    port,
    adapters: [
      {
        id: "claude",
        detect: async () => ({
          ...providerBase("claude"),
          installed: true,
          authenticated: true,
          availability: "ready",
          capabilities: ["filesystem", "terminal", "text"],
          current_model: "fixture",
        }),
        launch() {
          launches++;
          throw Error("Unexpected dispatch");
        },
      },
    ],
    modelProbes: {
      ollamaProbe: async () => ({ up: false, models: [], remote: [] }),
      codexLaunch: () => null,
      codexCatalog: async () => ({ model: "none", models: [], limited: false, usageRead: false }),
    },
  });
  try {
    const call = async (body) => {
      const response = await fetch("http://127.0.0.1:" + port + (body ? "/command" : "/state"), {
        method: body ? "POST" : "GET",
        headers: { authorization: "Bearer " + host.token, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      const data = await response.json();
      assert.ok(response.ok, stage + " " + (data.error ?? response.status));
      return data;
    };
    if (!id) {
      for (
        let i = 0;
        i < 60 &&
        !(await call()).providers.some((p) => p.id === "claude" && p.availability === "ready");
        i++
      )
        await delay(50);
      const { task } = await call({
        action: "submit",
        data: { prompt: "Edit the synthetic Cedar file", mode: "fast", override: "claude" },
      });
      id = task.id;
    }
    const matching = (await call()).tasks.filter((task) => task.id === id);
    assert.equal(matching.length, 1);
    assert.equal(matching[0].state, "waiting_for_approval");
    assert.equal(matching[0].prompt, "Edit the synthetic Cedar file");
    assert.equal(launches, 0);
    console.log("PASS", stage, "one pending approval, unchanged request, zero launches");
    return id;
  } finally {
    await host.close();
  }
}
try {
  const current = resolve(import.meta.dirname, "../..");
  client(legacy, "seed");
  const task = await boot(old, null, "2.4.1 baseline");
  cpSync(active, backup, { recursive: true });
  client(candidate, "rewrite");
  await boot(current, task, "upgrade");
  client(candidate, "check");
  await boot(current, task, "candidate restart");
  rmSync(active, { recursive: true });
  cpSync(backup, active, { recursive: true });
  client(legacy, "check");
  await boot(old, task, "rollback from closed backup");
} finally {
  rmSync(home, { recursive: true, force: true });
}
