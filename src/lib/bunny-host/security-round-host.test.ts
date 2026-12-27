import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./http.server.ts";

const KEY = "ghp_" + "a1B2".repeat(9);
const freePort = async () => { const probe = createServer(); await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done)); const { port } = probe.address() as { port: number }; await new Promise<void>((done) => probe.close(() => done())); return port; };

/** Ollama as a scripted stand-in: attackers find nothing more, the defender moves the key out. */
async function fakeOllama() {
  let hold = false;
  const server = createServer((req, res) => {
    let text = ""; req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "fake:1b", model: "fake:1b", size: 1, details: { family: "fake" }, capabilities: ["completion"] }] }));
      if (req.url === "/api/ps") return res.end('{"models":[]}');
      if (req.url === "/api/show") return res.end(JSON.stringify({ capabilities: ["completion"], model_info: { "fake.context_length": 32768 } }));
      if (hold) return; // answers never
      const fix = /"changes"/.test(text);
      res.end(`${JSON.stringify({ model: "fake:1b", message: { content: fix ? JSON.stringify({ changes: [{ file: "config.js", find: `"${KEY}"`, replace: "process.env.KEY" }], notes: "" }) : '{"findings":[]}' }, done: true, done_reason: "stop", eval_count: 5 })}\n`);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, hold: (value: boolean) => { hold = value; }, close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }) };
}

test("security round on the Host: only the owner's projects, only on the workstation, and nothing leaks", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "bunny-security-host-"))), ollama = await fakeOllama(), old = process.env.OLLAMA_HOST;
  process.env.OLLAMA_HOST = ollama.url;
  const root = join(directory, "workspace"), mine = join(directory, "mine");
  mkdirSync(root); mkdirSync(mine); writeFileSync(join(mine, "config.js"), `export const key = "${KEY}";\n`);
  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  const running = await startHost({ dataDirectory: join(directory, "data"), root, port, adapters: [], sample: async () => ({ at: Date.now(), cpu: { utilization: null, clockMhz: null, temperatureC: null }, memory: { usedBytes: 0, availableBytes: 1, totalBytes: 1 }, gpus: [], notes: [] }) });
  const command = async (action: string, data: unknown = {}, token = running.token) => {
    const response = await fetch(`${base}/command`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ action, data }) });
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const state = async (token = running.token) => (await (await fetch(`${base}/state`, { headers: { authorization: `Bearer ${token}` } })).json()) as Record<string, any>;
  const until = async (status: string) => { for (let i = 0; i < 1_500; i++) { const run = (await state()).security.runs[0]; if (run?.status === status) return run; await new Promise((done) => setTimeout(done, 20)); } return assert.fail(`never ${status}: ${JSON.stringify((await state()).security.runs[0])}`); };
  try {
    const added = await command("project.add", { path: mine, name: "Mine" });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const listed = (await command("securityround.projects")).body.data.projects as { id: string; name: string }[], id = listed.find((item) => item.name === "Mine")!.id;
    assert.ok(id);

    for (const projectId of ["https://example.com", "example.com", mine, "../mine", "", undefined, 7]) {
      const refused = await command("securityround.start", { projectId });
      assert.notEqual(refused.status, 200, String(projectId));
    }
    const pair = (await command("pairing.create")).body.pairCode as string;
    const phone = ((await (await fetch(`${base}/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pair, name: "Phone" }) })).json()) as { token: string }).token;
    for (const action of ["projects", "start", "stop", "resume", "report", "apply", "keep", "undo"]) assert.match(JSON.stringify((await command(`securityround.${action}`, { projectId: id, id: "x" }, phone)).body), /requires workstation access/, action);
    assert.equal((await state()).security.runs.length, 0);

    ollama.hold(true);
    const started = await command("securityround.start", { projectId: id });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal((await command("modellab.start")).status, 409, "a measurement would slow both down");
    assert.equal((await command("securityround.start", { projectId: id })).status, 409);
    assert.equal((await command("securityround.stop", { id: started.body.data.run.id })).body.data.run.status, "stopped");

    ollama.hold(false);
    const run = (await command("securityround.start", { projectId: id })).body.data.run;
    const done = await until("completed");
    assert.equal(done.summary, "Fixed: 1. Still open: 0.");
    const seen = await state(phone);
    assert.equal(seen.security, undefined, "a phone is not told about weak spots");
    assert.doesNotMatch(JSON.stringify(seen), /password or key|config\.js/, "not in the events either");
    assert.ok(seen.events.some((event: { type: string }) => event.type === "securityround.completed"));
    const report = await command("securityround.report", { id: run.id });
    assert.equal(report.body.data.changes[0].file, "config.js");
    const events = await state();
    assert.ok(!JSON.stringify([events, report.body, started.body, run]).includes(KEY));

    const applied = await command("securityround.apply", { id: run.id });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(readFileSync(join(mine, "config.js"), "utf8"), "export const key = process.env.KEY;\n");
    assert.equal((await command("securityround.keep", { id: run.id })).status, 409);
    assert.equal((await command("securityround.undo", { id: run.id })).status, 200);
    assert.match(readFileSync(join(mine, "config.js"), "utf8"), /ghp_/);

    renameSync(mine, `${mine}-moved`);
    assert.notEqual((await command("securityround.start", { projectId: id })).status, 200, "a project that moved has to be found again first");
    assert.equal(existsSync(mine), false);
  } finally {
    await running.close();
    await ollama.close();
    if (old === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = old;
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
