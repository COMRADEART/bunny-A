// A deterministic client/Host rehearsal. No model, account, installed app or participant.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

assert.equal(process.platform, "darwin");
const home = realpathSync(mkdtempSync(join(tmpdir(), "bunny-cedar-")));
const project = join(home, "Cedar");
const client = join(home, "cedar-client");
const root = join(home, "workspace");
const dataDirectory = join(home, "state");
const credentials = join(home, "credentials.json");
const content =
  "# Cedar update\n\nDecisions — SQLite, a navy header, PDF export, a pilot with 12 teachers and offline support.\n\nOpen questions — Who owns onboarding? When is the pilot?\n";

Object.assign(process.env, {
  HOME: home,
  CFFIXED_USER_HOME: home,
  BUNNY_CONFIG_DIRECTORY: join(home, "config"),
  BUNNY_HOST_CREDENTIALS_FILE: credentials,
  BUNNY_HOST_DATA_DIRECTORY: dataDirectory,
  BUNNY_SKYDRIVE_ROOT: join(home, "files"),
});
for (const key of [
  "BUNNY_STATE_LAYOUT",
  "BUNNY_RELEASE_ROOT",
  "BUNNY_HOST_WORKSPACE",
  "DATABASE_URL",
])
  delete process.env[key];

let host;
let writes = 0;
async function launch() {
  const { startHost } = await import("../../src/lib/bunny-host/http.server.ts");
  const { FilesystemCapability } =
    await import("../../src/lib/bunny-missions/capabilities/local.server.ts");
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise((done) => socket.close(done));
  class CountingFilesystem extends FilesystemCapability {
    async execute(...args) {
      if (args[0] === "filesystem.write") writes++;
      return super.execute(...args);
    }
  }
  host = await startHost({
    port,
    dataDirectory,
    root,
    workspaceRoot: root,
    adapters: [],
    missions: { adapters: [new CountingFilesystem()] },
  });
  await host.missions.bus.refreshHealth();
  writeFileSync(credentials, JSON.stringify({ port, token: host.token }), { mode: 0o600 });
  return async (action, data) => {
    const res = await fetch("http://127.0.0.1:" + port + "/command", {
      method: "POST",
      headers: { authorization: "Bearer " + host.token, "content-type": "application/json" },
      body: JSON.stringify({ action, data }),
    });
    assert.ok(res.ok, action + " failed with " + res.status);
    return res.json();
  };
}

async function run(action, id, projectId) {
  const child = spawn(client, [action, id, projectId, home], { stdio: "inherit", timeout: 35000 });
  const [code, signal] = await once(child, "exit");
  assert.equal(code, 0, action + " failed " + (signal || code));
}

try {
  for (const dir of [root, project, dataDirectory, process.env.BUNNY_CONFIG_DIRECTORY])
    mkdirSync(dir);
  writeFileSync(join(home, "expected.md"), content);
  const src = resolve(import.meta.dirname, "../../native/macos/BunnyA");
  const delegate = readFileSync(join(src, "BunnyAApp.swift"), "utf8").split("\n@main")[0];
  writeFileSync(join(home, "Delegate.swift"), delegate);
  execFileSync(
    "swiftc",
    [
      "-j",
      "6",
      "-parse-as-library",
      "-module-cache-path",
      join(home, "modules"),
      ...readdirSync(src)
        .filter((file) => file.endsWith(".swift") && file !== "BunnyAApp.swift")
        .map((file) => join(src, file)),
      join(home, "Delegate.swift"),
      join(src, "../UITests/Cedar.swift"),
      "-o",
      client,
    ],
    { stdio: "inherit" },
  );
  const call = await launch();
  const {
    data: { id: projectId },
  } = await call("project.add", { path: project, name: "Cedar" });
  await call("mission.configure", { enabled: true });
  const params = { path: "update.md", content };
  let id;
  for (const action of ["deny", "approve"]) {
    const { mission } = await call("mission.create", {
      projectId,
      mode: "fast",
      objective: "Save the approved Cedar update",
      localOnly: true,
      steps: [
        {
          role: "Save",
          objective: "Save project update",
          access: "write",
          dependsOn: [],
          crossApp: true,
          executor: { kind: "capability", action: "filesystem.write", params },
          verification: [
            {
              kind: "capability",
              action: "filesystem.compare",
              params,
              expect: { field: "matches", equals: true },
            },
          ],
        },
      ],
    });
    assert.equal(mission.state, "waiting_for_approval");
    assert.deepEqual(readdirSync(project), []);
    id = mission.id;
    await run(action, id, projectId);
    if (action === "deny") {
      assert.deepEqual(readdirSync(project), []);
      assert.equal(writes, 0);
      console.log("PASS rejection leaves Cedar empty");
    }
  }
  assert.deepEqual(readdirSync(project), ["update.md"]);
  assert.equal(readFileSync(join(project, "update.md"), "utf8"), content);
  console.log("PASS approval writes one exact update and opens verified text in Projects");
  await host.close();
  host = undefined;
  await launch();
  await run("reopen", id, projectId);
  assert.equal(writes, 1);
  console.log("PASS verified text reopens after client and Host restart");
} finally {
  try {
    await host?.close();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
