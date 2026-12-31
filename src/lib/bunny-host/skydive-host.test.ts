import { RunStore } from "./runs.server.ts";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { driveForDevice } from "./device-skydrive.ts";
import { Words, hostWithModels, type Body } from "./host-with-models.fixture.ts";
import { SkyDiveEngine } from "./skydive.server.ts";
import { SkyDriveVault } from "./skydrive.server.ts";

test("a dive's steps have room to finish, and one that ran out of room ends with a whole sentence", async () => {
  const room: number[] = [];
  const host = await hostWithModels((asked, body) => {
    if (!asked.startsWith("You are Bunny SkyDive")) return {};
    room.push(body.options.num_predict);
    return asked.includes("0 ft (Touchdown") ? new Words("Insulate first. Then ask an instal", "length") : new Words("Fine.");
  });
  try {
    const { dive } = (await host.ok("skydive.start", { topic: "Heat pump or gas boiler", saveToSkyDrive: false })).data as { dive: Body };
    const done = await host.until("the dive ends", async () => {
      const now = ((await host.ok("skydive.get", { id: dive.id })).data as { dive: Body }).dive;
      return now.status !== "running" && now;
    });
    assert.equal(done.status, "completed", done.error);
    assert.equal(done.touchdown.output, "Insulate first.");
    assert.ok(room.length === 6 && room.every((tokens) => tokens >= 900), `room per step: ${room}`);
  } finally {
    await host.close();
  }
});

test("a paired phone reads the SkyDives it started, not the others, and not their reports in SkyDrive either", async () => {
  const host = await hostWithModels((asked) => (asked.startsWith("You are Bunny SkyDive") ? new Words(asked.includes("OWNTOPIC") ? "OWNREPORT." : "HIDDENREPORT.") : {}));
  try {
    const mine = await host.pair(), other = await host.pair();
    const dive = async (topic: string, token?: string) => {
      const started = await host.command("skydive.start", { topic }, token);
      assert.equal(started.status, 200, JSON.stringify(started.body));
      const id = started.body.data.dive.id as string;
      return host.until(`${topic} ends`, async () => { const now = (await host.command("skydive.get", { id }, token)).body.data.dive; return now.savedSkyDrivePath && now; });
    };
    const own = await dive("OWNTOPIC boats", mine), owner = await dive("HIDDENTOPIC heat pumps"), others = await dive("HIDDENTOPIC party", other);
    const clean = (value: unknown, label: string) => assert.doesNotMatch(JSON.stringify(value).replaceAll("-", ""), /hidden(topic|report)/i, label);

    const view = await host.state(mine);
    assert.deepEqual([view.skydive.dives.map((row: Body) => row.id), view.skydive.totalCount], [[own.id], 1]);
    clean([view.skydive, view.skydrive], "state");
    clean((await host.command("skydive.list", {}, mine)).body, "skydive.list");
    for (const action of ["skydive.get", "skydive.cancel", "skydive.export"]) for (const { id } of [owner, others]) {
      const reply = await host.command(action, { id }, mine);
      assert.equal(reply.status, 404, action);
      clean(reply.body, action);
    }
    assert.match(JSON.stringify((await host.command("skydive.get", { id: own.id }, mine)).body), /OWNREPORT/);
    assert.equal((await host.command("skydive.export", { id: own.id }, mine)).status, 200);

    // The drive: its own report opens, the others cannot be found, read, shared, moved out or thrown away, in any spelling.
    assert.match((await host.command("skydrive.read", { path: own.savedSkyDrivePath }, mine)).body.data.content, /OWNREPORT/);
    const secret = owner.savedSkyDrivePath as string;
    await host.ok("skydrive.write", { path: secret, content: "HIDDENREPORT second version" });
    for (const [action, data] of [["skydrive.read", { path: secret }], ["skydrive.versions", { path: secret }], ["skydrive.restoreVersion", { path: secret, versionId: "x" }], ["skydrive.share.create", { path: secret }],
      ["skydrive.delete", { path: secret }], ["skydrive.move", { from: "SkyDive", to: "mine" }], ["skydrive.write", { path: secret, content: "x" }], ["skydrive.mkdir", { path: "SkyDive/x" }]] as const) {
      const reply = await host.command(action, data, mine);
      assert.equal(reply.status, 404, action);
      assert.doesNotMatch(JSON.stringify(reply.body), /HIDDENREPORT/, action);
    }
    await host.ok("skydrive.share.create", { path: secret });
    for (const [action, data] of [["skydrive.list", { path: "SkyDive" }], ["skydrive.list", { path: "skydive" }], ["skydrive.manifest", {}], ["skydrive.stats", {}], ["skydrive.share.list", {}], ["composer.catalog", {}], ["skydrive.search", { query: "report" }], ["skydrive.search", { query: "md" }],
      ["composer.prepare", { input: "Read this", attachments: [`@skydrive:${secret}`] }]] as const) {
      const seen = JSON.stringify((await host.command(action, data, mine)).body.data);
      // An attachment comes back under the name the phone gave; what counts is that nothing of the file does.
      if (action === "composer.prepare") assert.doesNotMatch(seen, /HIDDENREPORT/, action);
      else clean(seen, action);
    }
    assert.match(JSON.stringify((await host.command("skydrive.list", { path: "SkyDive" }, mine)).body.data), new RegExp(own.savedSkyDrivePath));
    assert.match(JSON.stringify((await host.command("skydrive.search", { query: "ownreport" }, mine)).body.data), /OWNREPORT/);
    const trashId = ((await host.ok("skydrive.delete", { path: secret })).data as Body).trashItem.id;
    clean((await host.command("skydrive.trash.list", {}, mine)).body.data, "trash");
    assert.equal((await host.command("skydrive.trash.restore", { trashId, overridePath: "mine.md" }, mine)).status, 404);
    // The rest of the drive is shared as before, and the workstation sees everything.
    await host.ok("skydrive.write", { path: "Shared/list.md", content: "milk" });
    assert.equal((await host.command("skydrive.read", { path: "Shared/list.md" }, mine)).body.data.content, "milk");
    assert.match(JSON.stringify((await host.command("composer.prepare", { input: "Read this", attachments: ["@skydrive:Shared/list.md"] }, mine)).body.data), /milk/);
    await host.ok("skydrive.trash.restore", { trashId });
    assert.match(JSON.stringify((await host.ok("composer.prepare", { input: "Read this", attachments: [`@skydrive:${secret}`] })).data), /HIDDENREPORT/, "the attachment works for the owner");
    assert.match(JSON.stringify(await host.ok("skydrive.read", { path: secret })), /HIDDENREPORT/);
    assert.equal((await host.state()).skydive.totalCount, 3);
  } finally {
    await host.close();
  }
});

test("no spelling of the report folder opens it for a device", () => {
  const root = mkdtempSync(join(tmpdir(), "bunny-device-drive-"));
  try {
    const vault = new SkyDriveVault(root), drive = driveForDevice(vault, new Set(["SkyDive/own.md"]));
    vault.write("SkyDive/own.md", { content: "own" }); vault.write("SkyDive/secret.md", { content: "secret" }); vault.write("SkyDive/deep/secret.md", { content: "secret" }); vault.write("SkyDiver/note.md", { content: "shared" });
    const gone = (what: () => unknown, label: string) => assert.throws(what, (error: { code?: string }) => error.code === "NOT_FOUND" || error.code === "INVALID_PATH" || error.code === "PATH_TRAVERSAL", label);
    for (const folder of ["SkyDive", "skydive", "SKYDIVE", "/SkyDive", "\\SkyDive", " SkyDive", "\u017FkyDive", "S\u212AyDive", "Sky\u200BDive", "SkyDive.", "SkyDive "])
      for (const path of [folder, `${folder}/secret.md`, `${folder}/SECRET.md`, `${folder}/deep/secret.md`, `${folder}/OWN.md`, `Other/../${folder}/secret.md`]) {
        gone(() => drive.read(path), `read ${path}`); gone(() => drive.move(path, "mine.md"), `move ${path}`); gone(() => drive.remove(path), `remove ${path}`);
        gone(() => drive.createShare(path), `share ${path}`); gone(() => drive.versions(path), `versions ${path}`); gone(() => drive.write(path, { content: "x" }), `write ${path}`);
        gone(() => drive.move("SkyDiver/note.md", path), `into ${path}`);
      }
    assert.equal(drive.read("SkyDive/own.md").content, "own");
    assert.equal(drive.read("SkyDiver/note.md").content, "shared");
    // Goals carry the owner's chat with them; a device sees nothing of them, not even the folder.
    vault.write("Goals/secret-party-1/from-chat.md", { content: "secret words" });
    for (const path of ["Goals", "goals", "GOALS/secret-party-1", "Goals/secret-party-1/from-chat.md", "Goal\u017F/secret-party-1/from-chat.md"]) { gone(() => drive.read(path), path); gone(() => drive.list(path), path); gone(() => drive.move(path, "x"), path); }
    gone(() => drive.list("SkyDive/secret.md"), "a list does not tell that a report exists");
    // Hidden files take no place among the results.
    for (let n = 0; n < 120; n++) vault.write(`SkyDive/r${n}.md`, { content: "budget" });
    vault.write("Zoo/budget.md", { content: "shared" });
    assert.deepEqual(drive.search("budget").map((row) => row.path), ["Zoo/budget.md"]);
    assert.deepEqual(drive.search("secret"), []);
    assert.deepEqual(drive.summary().recentFiles.map((row) => row.path).sort(), ["SkyDive/own.md", "SkyDiver/note.md", "Zoo/budget.md"]);
    // The totals speak of the files a device may see, or they would tell of the others.
    vault.createShare("SkyDive/secret.md"); vault.createShare("Zoo/budget.md");
    vault.write("SkyDive/gone.md", { content: "x" }); vault.remove("SkyDive/gone.md");
    const { fileCount, folderCount, totalBytes, trashCount, shareCount } = drive.summary();
    assert.deepEqual([fileCount, folderCount, totalBytes, trashCount, shareCount], [3, 3, "own".length + "shared".length * 2, 0, 1]);
    assert.ok(vault.summary().fileCount > 120 && vault.summary().trashCount === 1 && vault.summary().shareCount === 2);
    vault.remove("Zoo");
    assert.deepEqual(drive.list("").entries.map((row) => row.path).sort(), ["SkyDive", "SkyDiver"]);
    assert.deepEqual(drive.list("skydive").entries.map((row) => row.path).filter((path) => /secret|deep/i.test(path)), []);
    assert.deepEqual(drive.manifest().entries.map((row) => row.path), ["SkyDive", "SkyDive/own.md", "SkyDiver", "SkyDiver/note.md"]);
    assert.equal(vault.read("SkyDive/secret.md").content, "secret");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a report stays its phone's own after the SkyDive itself has made room for newer ones", () => {
  const directory = mkdtempSync(join(tmpdir(), "bunny-dive-reports-")), stateFile = join(directory, "skydive.json");
  try {
    // As an older Bunny wrote it: dives only, no list of reports.
    const row = (n: number, actor: string) => ({ id: `d${n}`, topic: `t${n}`, status: "completed", actor, createdAt: 1, savedSkyDrivePath: `SkyDive/${n}.md`, altitude: 0, updatedAt: 1, horizon: { altitude: 0, output: "" }, tracks: [], canopy: { altitude: 0, output: "" }, touchdown: { altitude: 0, output: "" } });
    writeFileSync(stateFile, JSON.stringify({ schema: "x", dives: Array.from({ length: 50 }, (_, n) => row(n, n % 2 ? "device:a" : "workstation")) }));
    const db = new DatabaseSync(join(directory, "runs.sqlite")), deps = { runs: new RunStore(db), stateFile, archiveToSkyDrive: () => undefined } as unknown as ConstructorParameters<typeof SkyDiveEngine>[0];
    const engine = new SkyDiveEngine(deps);
    engine.exportToSkyDrive("d0");
    assert.equal(engine.list().length, 50);
    db.exec("DELETE FROM runs");
    const later = new SkyDiveEngine(deps);
    assert.deepEqual([later.list().length, later.reportsOf("device:a").size, later.reportsOf("device:b").size], [0, 25, 0]);
    assert.ok(later.reportsOf("device:a").has("SkyDive/1.md") && !later.reportsOf("device:a").has("SkyDive/2.md"));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
