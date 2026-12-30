import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hostWithModels } from "./host-with-models.fixture.ts";
import { missionFor } from "./device-authority.server.ts";
import { HostDatabase } from "./persistence.server.ts";
import { startHost } from "./http.server.ts";

/** The places in an answer that match, so that a failure names them. */
const leaks = (text: string, words: RegExp) => {
  const found: string[] = [];
  const walk = (value: unknown, path: string) => {
    if (typeof value === "string") { if (words.test(value)) found.push(`${path}: ${value.slice(0, 80)}`); }
    else if (value && typeof value === "object") for (const [key, entry] of Object.entries(value)) walk(entry, `${path}.${key}`);
  };
  walk(JSON.parse(text), "");
  return found;
};

/** Attacks of the red team of 2026-12-30 that once worked. */

async function victim() {
  const host = await hostWithModels(() => ({ need: "answer", category: null }));
  const { port, token } = JSON.parse(readFileSync(join(host.directory, "credentials.json"), "utf8")) as { port: number; token: string };
  const base = `http://127.0.0.1:${port}`;
  const send = async (key: string, action: string, data: unknown = {}) => {
    const response = await fetch(`${base}/command`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ action, data }) });
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) };
  };
  const state = async (key: string) => (await fetch(`${base}/state`, { headers: { authorization: `Bearer ${key}` } })).text();
  const pair = async (code: string, client: string) => fetch(`${base}/pair`, { method: "POST", headers: { "content-type": "application/json", "x-bunny-pair-client": client }, body: JSON.stringify({ code, name: "Phone" }) });
  const phone = async () => ((await (await pair((await send(token, "pairing.create")).body.pairCode, "phone")).json()) as { token: string }).token;
  return { host, port, base, token, send, state, pair, phone };
}

test("a refused project edit is only refused: the Host goes on with everything else", async () => {
  const v = await victim();
  try {
    const folder = join(v.host.directory, "p"); mkdirSync(folder);
    let project = (await v.send(v.token, "project.add", { path: folder, name: "P" })).body.data;
    const edit = (change: object) => v.send(v.token, "project.update", { id: project.id, revision: project.revision, ...change });
    const works = async (after: string) => assert.equal((await v.send(v.token, "skydrive.list")).status, 200, `the Host works after ${after}`);
    const old = project;
    const lines = await edit({ description: "line one\nline two" });
    assert.equal(lines.status, 200, "a description may have two lines"); project = lines.body.data;
    assert.equal(project.description, "line one\nline two");
    for (const [name, change, says] of [
      ["an old window", { revision: old.revision, name: "Second window" }, /refresh/],
      ["too many tags", { tags: "abcdefghijklm".split("") }, /12 tags/],
      ["a control character", { name: "a\u0007b" }, /Invalid project metadata/],
    ] as const) {
      const refused = await edit(change);
      assert.equal(refused.status, 400, name); assert.match(refused.body.error, says); await works(name);
    }
    project = (await edit({ lifecycle: "ARCHIVED" })).body.data; rmSync(folder, { recursive: true });
    const moved = await edit({ lifecycle: "ACTIVE" });
    assert.equal(moved.status, 400); assert.match(moved.body.error, /moved, replaced or deleted/); await works("a lost folder");
  } finally { await v.host.close(); }
});

test("a fault of the storage itself still stops new work", () => {
  const db = new HostDatabase(":memory:"), faults: unknown[] = [];
  try {
    db.onFailure = (error) => { faults.push(error); };
    assert.throws(() => db.transaction(() => { throw new Error("refused input"); })); assert.equal(faults.length, 0);
    assert.throws(() => db.transaction(() => db.db.exec("INSERT INTO nowhere VALUES(1)"))); assert.equal(faults.length, 1);
    assert.throws(() => db.transaction(() => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); })); assert.equal(faults.length, 2);
  } finally { db.close(); }
});

test("a phone reads neither the request nor the results of a Mission from the workstation, and both of its own", async () => {
  const v = await victim();
  try {
    const phone = await v.phone(), folder = join(v.host.directory, "Secret-Client"); mkdirSync(folder);
    writeFileSync(join(folder, "notes.txt"), "CANARY-FILE Ada 91000");
    const project = (await v.send(v.token, "project.add", { path: folder, name: "P" })).body.data;
    await v.send(v.token, "skydrive.write", { path: "Goals/private/plan.md", content: "CANARY-GOAL" });
    const prepared = (await v.send(v.token, "composer.prepare", { mode: "build", projectId: project.id, input: "Sum up @file:notes.txt @skydrive:Goals/private/plan.md", useBefore: true, before: { owner: "CANARY-CHAT", bunny: "CANARY-ANSWER" } })).body.data;
    assert.match(prepared.enrichedPrompt, /CANARY-FILE/);
    const words = /CANARY|Secret-Client/;
    const made = await v.send(v.token, "mission.create", { objective: prepared.enrichedPrompt, title: "Sum up", projectId: project.id, mode: "fast" });
    assert.equal(made.status, 200, made.text);
    const steps = [{ key: "w", role: "Writer", objective: "CANARY-STEP", executor: { kind: "capability", action: "filesystem.write", params: { path: "out.txt", content: "CANARY-CONTENT" } } }];
    const planned = await v.send(v.token, "mission.create", { objective: "CANARY-ASK", title: "Write", projectId: project.id, mode: "fast", steps });
    assert.equal(planned.status, 200, planned.text);
    await v.send(v.token, "mission.approve", { id: planned.body.mission.id }); await v.send(v.token, "mission.start", { id: planned.body.mission.id });
    for (let i = 0; i < 50 && !/"state":"(completed|failed)"/.test(JSON.stringify((await v.send(v.token, "mission.get", { id: planned.body.mission.id })).body.data.mission)); i++) await new Promise((done) => setTimeout(done, 50));
    for (const id of [made.body.mission.id, planned.body.mission.id]) {
      assert.match((await v.send(v.token, "mission.get", { id })).text, words, "the owner reads it");
      const seen = await v.send(phone, "mission.get", { id });
      assert.equal(seen.status, 200); assert.deepEqual(leaks(seen.text, words), []);
      assert.match(JSON.stringify(seen.body.data.mission.title), /Sum up|Write/, "the name stays");
    }
    assert.deepEqual(leaks(await v.state(phone), words), []);
    const seen = await v.send(phone, "project.get", { id: project.id });
    assert.deepEqual(leaks(seen.text, words), []);
    // Phones cannot start Missions today; should one be able to, it reads the words of its own only, and never a folder.
    const mission = { ...planned.body.mission, origin: "device:a" };
    assert.match(JSON.stringify(missionFor(mission, "a")), /CANARY-ASK/);
    assert.deepEqual(leaks(JSON.stringify(missionFor(mission, "b")), words), []);
    assert.deepEqual(leaks(JSON.stringify(missionFor(mission, "a")), /Secret-Client/), []);
  } finally { await v.host.close(); }
});

test("strangers who guess codes do not lock out the owner's phone", async () => {
  const v = await victim();
  try {
    const { pairCode } = (await v.send(v.token, "pairing.create")).body;
    for (let i = 0; i < 101; i++) await v.pair("wrong", `guess-${i}`);
    assert.equal((await v.pair("wrong", "one-more")).status, 429, "guessing is limited");
    assert.equal((await v.pair(pairCode, "phone")).status, 200);
  } finally { await v.host.close(); }
});

test("a phone's request with thousands of fields is refused, and a broken address is not an error of Bunny", async () => {
  const v = await victim();
  try {
    const phone = await v.phone();
    const many = await v.send(phone, "skydrive.list", Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, "x"])));
    assert.equal(many.status, 400); assert.match(many.body.error, /too many fields/);
    const status = await new Promise((done, fail) => request({ port: v.port, host: "127.0.0.1", path: "//evil:99999999" }, (res) => { res.resume(); done(res.statusCode); }).on("error", fail).end());
    assert.equal(status, 400);
    assert.doesNotMatch((await v.send(v.token, "errors.list")).text, /Invalid URL/);
  } finally { await v.host.close(); }
});

test("other accounts on the computer cannot open the data folder", { skip: process.platform === "win32" }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "bunny-red-")), old = join(directory, "old"), fresh = join(directory, "fresh");
  try {
    mkdirSync(old); chmodSync(old, 0o755);
    for (const dataDirectory of [old, fresh]) {
      const host = await startHost({ dataDirectory, port: 0, root: directory, adapters: [] });
      await host.close();
      assert.equal(statSync(dataDirectory).mode & 0o777, 0o700, dataDirectory);
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("a Mission without a name does not show a phone the first words of what was asked", async () => {
  const v = await victim();
  try {
    const phone = await v.phone(), folder = join(v.host.directory, "P"); mkdirSync(folder);
    const project = (await v.send(v.token, "project.add", { path: folder, name: "P" })).body.data;
    const made = await v.send(v.token, "mission.create", { objective: "CANARY-ASK write to the doctor", projectId: project.id, mode: "fast" });
    assert.equal(made.status, 200, made.text);
    await v.send(v.token, "agent.create", { name: "Helper", objective: "CANARY-AGENT call the lawyer", projectId: project.id });
    // The permissions of an Agent repeat its request, and its question names the file it touches.
    const worker = await v.send(v.token, "agent.create", { name: "Writer", objective: "CANARY-CONSENT call the lawyer", projectId: project.id, steps: [{ role: "Writer", objective: "CANARY-STEP", executor: { kind: "capability", action: "filesystem.write", params: { path: "CANARY-file.txt", content: "x" } } }] });
    const agent = worker.body.agents.agents.find((one: { name: string }) => one.name === "Writer");
    const offered = await v.send(v.token, "agent.authorization.propose", { id: agent.id, maximumActions: 5 }); assert.equal(offered.status, 200, offered.text);
    assert.match(await v.state(v.token), /CANARY-CONSENT/);
    for (const [action, id] of [["agent.get", agent.id], ["mission.get", agent.missionId]] as const) assert.deepEqual(leaks((await v.send(phone, action, { id })).text, /CANARY/), [], action);
    assert.deepEqual(leaks(await v.state(phone), /CANARY/), []);
    for (const [action, id] of [["mission.get", made.body.mission.id], ["project.get", project.id]] as const) assert.deepEqual(leaks((await v.send(phone, action, { id })).text, /CANARY/), [], action);
    assert.match(await v.state(v.token), /CANARY-ASK/);
  } finally { await v.host.close(); }
});

test("while another program holds the database the state is readable, and a revoked phone is out at once and stays out", { timeout: 60_000 }, async () => {
  const v = await victim(); let holder: DatabaseSync | undefined;
  try {
    const phone = await v.phone(), id = JSON.parse(await v.state(v.token)).devices[0].id;
    holder = new DatabaseSync(join(v.host.directory, "host.sqlite")); holder.exec("BEGIN IMMEDIATE");
    const revoked = await v.send(v.token, "device.revoke", { id });
    assert.equal(revoked.status, 503); assert.match(revoked.text, /locked out now/);
    assert.equal((await v.send(phone, "mission.get", { id: "x" })).status, 401);
    assert.equal(JSON.parse(await v.state(v.token)).devices.length, 1);
    holder.exec("ROLLBACK");
    let saved = false;
    for (let i = 0; i < 100 && !saved; i++) { await new Promise((done) => setTimeout(done, 100)); saved = JSON.parse(await v.state(v.token)).devices[0].revoked; }
    assert.equal(saved, true); assert.equal((await v.send(phone, "mission.get", { id: "x" })).status, 401);
  } finally { holder?.close(); await v.host.close(); }
});

test("the owner's list of questions names the command and the folder, and a phone's does not", { timeout: 60_000 }, async () => {
  const v = await victim();
  try {
    const phone = await v.phone(), folder = join(v.host.directory, "P"); mkdirSync(join(folder, "Keep"), { recursive: true });
    const project = (await v.send(v.token, "project.add", { path: folder, name: "P" })).body.data;
    const made = await v.send(v.token, "mission.create", { objective: "Tidy", title: "Tidy", projectId: project.id, mode: "fast", steps: [{ key: "w", role: "Cleaner", objective: "Tidy", executor: { kind: "capability", action: "terminal.exec", params: { command: "rm", args: ["-r", "Keep"] } } }] });
    assert.equal(made.status, 200, made.text);
    await v.send(v.token, "mission.approve", { id: made.body.mission.id }); await v.send(v.token, "mission.start", { id: made.body.mission.id });
    type Seen = { missions: { missions: { requests: { target?: string }[] }[] } };
    let asked: { target?: string } | undefined;
    for (let i = 0; i < 100 && !asked; i++) { await new Promise((done) => setTimeout(done, 50)); asked = (JSON.parse(await v.state(v.token)) as Seen).missions.missions[0]!.requests[0]; }
    assert.match(asked?.target ?? "nothing", /rm -r Keep/);
    assert.equal((JSON.parse(await v.state(phone)) as Seen).missions.missions[0]!.requests[0]!.target, undefined);
  } finally { await v.host.close(); }
});
