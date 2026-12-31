import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { FilesystemCapability, GitCapability, TerminalCapability } from "../bunny-missions/capabilities/local.server.ts";
import { providerBase } from "./adapters.server.ts";
import { startHost } from "./http.server.ts";

type Body = Record<string, any>;
test("the studio plans a goal at the Host; the plan waits for the owner, and a phone cannot lead it", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bunny-studio-host-")), root = join(directory, "home"), path = join(directory, "game"); mkdirSync(root); mkdirSync(path);
  let launched = 0; const port = 43931, base = `http://127.0.0.1:${port}`;
  const host = await startHost({ dataDirectory: directory, root, port, missions: { adapters: [new FilesystemCapability(), new TerminalCapability(), new GitCapability(directory)] },
    adapters: [{ id: "claude", detect: async () => ({ ...providerBase("claude"), installed: true, authenticated: true, availability: "ready", capabilities: ["text", "filesystem", "terminal"], current_model: "fixture" }), launch: () => { launched++; throw new Error("Nothing may start before the owner approves."); } }] });
  const command = async (action: string, data: unknown = {}, token = host.token) => { const response = await fetch(`${base}/command`, { method: "POST", headers: { connection: "close", authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ action, data }) }); return { status: response.status, body: (await response.json()) as Body }; };
  try {
    await command("mission.configure", { enabled: true });
    const projectId = (await command("project.add", { name: "Game", path })).body.data.id;
    const skills = (await command("studio.skills")).body.data.skills as Body[]; assert.equal(skills.length, 8);
    const planned = await command("studio.plan", { goal: "Make a small browser game about rabbits", projectId }); assert.equal(planned.status, 200, JSON.stringify(planned.body)); assert.equal(planned.body.data.kind, "game");
    const mission = host.missions.mission(planned.body.mission.id); assert.equal(mission.state, "waiting_for_approval"); assert.equal(launched, 0);
    assert.deepEqual(host.missions.store.steps(mission.id).map((step) => step.role), ["Lead", "Game", "Game", "Quality", "Software", "Quality"]);
    for (const [data, words] of [[{ goal: "x" }, /Choose the project/], [{ goal: "", projectId }, /Say what to make/]] as const) { const refused = await command("studio.plan", data); assert.equal(refused.status, 400); assert.match(JSON.stringify(refused.body), words); }
    const saved = await command("studio.skill.save", { id: "test", text: skills.find((skill) => skill.id === "test")!.file.replace("access: read", "access: write") }); assert.equal(saved.status, 400); assert.match(JSON.stringify(saved.body), /only read/);
    const code = (await command("pairing.create")).body.pairCode, paired = await (await fetch(`${base}/pair`, { method: "POST", headers: { connection: "close", "content-type": "application/json" }, body: JSON.stringify({ code, name: "Phone" }) })).json() as Body;
    for (const action of ["studio.plan", "studio.skills", "studio.skill.save", "studio.skill.reset"]) assert.notEqual((await command(action, { goal: "a game", projectId, id: "test", text: "x" }, paired.token)).status, 200, action);
  } finally { await host.close(); rmSync(directory, { recursive: true, force: true }); }
});
