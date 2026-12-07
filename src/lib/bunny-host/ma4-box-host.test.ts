/** Sandbox phase 1: agent boxes through the Host's /command and /state (workstation only, registered folders only). */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./http.server.ts";
import { FilesystemCapability, GitCapability, TerminalCapability } from "../bunny-missions/capabilities/local.server.ts";

type Body = Record<string, any>;

async function boot(directory: string, port: number) {
  const root = join(directory, "project");
  mkdirSync(root, { recursive: true });
  const host = await startHost({
    dataDirectory: directory, root, port, adapters: [],
    missions: { adapters: [new FilesystemCapability(), new TerminalCapability(), new GitCapability(directory)] },
    // The distro is not installed here: every box must come up BLOCKED, never as a plain subprocess.
    boxes: { availability: async () => ({ available: false, reason: "The BunnyA-Sandbox distro is not installed (test)." }) },
  });
  const base = `http://127.0.0.1:${port}`;
  const fresh = { connection: "close" };
  const command = async (action: string, data: unknown = {}, token = host.token) => {
    const response = await fetch(`${base}/command`, { method: "POST", headers: { ...fresh, authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ action, data }) });
    return { status: response.status, body: (await response.json()) as Body };
  };
  const state = async (token = host.token) => (await (await fetch(`${base}/state`, { headers: { ...fresh, authorization: `Bearer ${token}` } })).json()) as Body;
  const pair = async (name: string) => {
    const code = (await command("pairing.create")).body.pairCode;
    const response = await fetch(`${base}/pair`, { method: "POST", headers: { ...fresh, "content-type": "application/json" }, body: JSON.stringify({ code, name }) });
    return (await response.json()) as { token: string };
  };
  return { command, state, pair, close: () => host.close() };
}

test("Agent boxes: unproven distro means BLOCKED; only registered folders; devices get nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-box-host-"));
  const h = await boot(dir, 44731);
  try {
    const projectDir = join(dir, "site");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(join(projectDir, "index.html"), "<h1>x</h1>");
    const project = await h.command("project.add", { name: "Site", path: projectDir });
    assert.equal(project.status, 200, JSON.stringify(project.body));
    const projectId = project.body.data?.id as string;

    const unknown = await h.command("box.start", { agentId: "agent-1", projectId: "no-such-project" });
    assert.notEqual(unknown.status, 200, "a box is never given a folder that is not a registered project");

    const started = await h.command("box.start", { agentId: "agent-1", projectId });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(started.body.data.state, "blocked");
    assert.match(started.body.data.reason, /not installed/);
    const exec = await h.command("box.exec", { agentId: "agent-1", argv: ["ls"] });
    assert.notEqual(exec.status, 200, "a blocked box runs nothing");

    const view = (await h.state()).boxes;
    assert.equal(view.boxes.length, 1);
    assert.equal(view.boxes[0].state, "blocked");
    assert.equal(view.distro, "BunnyA-Sandbox");

    const phone = await h.pair("Box phone");
    for (const [action, data] of [["box.start", { agentId: "agent-2", projectId }], ["box.exec", { agentId: "agent-1", argv: ["ls"] }], ["box.diff", { agentId: "agent-1" }]] as const) {
      const res = await h.command(action, data, phone.token);
      assert.equal(res.status, 400, action);
      assert.equal(res.body.code, "WORKSTATION_REQUIRED", `${action}: ${JSON.stringify(res.body)}`);
    }
    assert.equal((await h.state(phone.token)).boxes, undefined, "paired devices never see boxes");

    assert.equal((await h.command("box.clear", { agentId: "agent-1" })).status, 200);
    assert.equal((await h.state()).boxes.boxes.length, 0);
  } finally {
    await h.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
