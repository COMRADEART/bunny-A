import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hostWithModels, type Body } from "./host-with-models.fixture.ts";
import { LOTUS_LIMITS } from "./lotus.ts";

/** Learning at the real Host: a sentence worth keeping is suggested after the answer or the work, and only Keep makes it a note. */

const boot = () => hostWithModels((asked, body) => {
  const fields = Object.keys(body.format.properties);
  if (fields.includes("notes")) return { notes: /always/i.test(asked) ? [{ name: "rule", note: `the owner wants it ${/always[^.\n]*/i.exec(asked)![0]}` }] : [] };
  if (fields.includes("sentence")) return { sentence: /port 9100/.test(asked) ? 2 : 0 };
  return { field: /printer/i.test(asked) ? "Office" : "none" };
});
const open = (state: Body) => state.sharedMemory.suggestions as Body[];
const first = (h: Awaited<ReturnType<typeof boot>>) => h.until("a suggestion", async () => open(await h.state())[0]);

test("a rule said in the chat is suggested, and becomes a note only with Keep", async () => {
  const h = await boot();
  try {
    await h.chat("make the lamp a bit brighter");
    await h.chat("always export as GLB, never FBX");
    const one = await first(h);
    assert.deepEqual([one.text, one.about, one.localOnly], ["always export as GLB, never FBX", null, false]);
    assert.equal((await h.state()).sharedMemory.total, 0, "nothing is remembered by itself");
    const phone = await h.pair();
    assert.doesNotMatch(JSON.stringify(await h.state(phone)), /never FBX/);
    for (const action of ["suggestion.keep", "suggestion.drop"]) assert.notEqual((await h.command(action, { id: one.id }, phone)).status, 200, action);
    await h.ok("suggestion.keep", { id: one.id });
    const state = await h.state();
    assert.deepEqual(open(state), []);
    assert.deepEqual(state.sharedMemory.entries.map((row: Body) => [row.value, row.trust, !!row.localOnly]), [["always export as GLB, never FBX", "user", false]]);
    assert.notEqual((await h.command("suggestion.keep", { id: one.id })).status, 200);
  } finally { await h.close(); }
});

test("a suggestion that cannot be saved stays open", async () => {
  const h = await boot(), db = new DatabaseSync(join(h.directory, "host.sqlite"));
  try {
    await h.chat("always export as GLB, never FBX");
    const one = await first(h);
    const add = db.prepare("INSERT INTO lotus_memories(id,scope,layer,key,value,trust,provenance,sources,hash,revision,created_at,updated_at) VALUES(?,'shared','central',?,'x','user','user:test','[]',?,1,1,1)");
    db.exec("BEGIN");
    for (let i = 0; i < LOTUS_LIMITS.shared; i++) add.run(`full-${i}`, `note ${i}`, `hash-${i}`);
    db.exec("COMMIT");
    const refused = await h.command("suggestion.keep", { id: one.id });
    assert.notEqual(refused.status, 200);
    assert.match(JSON.stringify(refused.body), /full/);
    assert.deepEqual(open(await h.state()).map((row) => row.text), ["always export as GLB, never FBX"]);
    await h.ok("lotus.forget", { id: "full-0" });
    await h.ok("suggestion.keep", { id: one.id });
    assert.deepEqual(open(await h.state()), []);
  } finally { db.close(); await h.close(); }
});

test("what is dropped stays away, and Local only makes a note that stays here", async () => {
  const h = await boot();
  try {
    await h.chat("always answer in short sentences", { localOnly: true });
    const one = await first(h);
    await h.ok("suggestion.drop", { id: one.id });
    const calls = h.asked.length;
    await h.chat("always answer in short sentences", { localOnly: true });
    await h.chat("always ask before deleting", { localOnly: true });
    const two = await first(h);
    assert.equal(two.text, "always ask before deleting");
    assert.ok(h.asked.length > calls);
    await h.ok("suggestion.keep", { id: two.id });
    assert.equal((await h.state()).sharedMemory.entries[0].localOnly, true);
  } finally { await h.close(); }
});

test("a rule typed along with work is suggested too", async () => {
  const h = await boot();
  try {
    await h.ok("composer.prepare", { input: "Build a boat. Always save it as GLB.", mode: "build", localOnly: false });
    assert.equal((await first(h)).text, "Always save it as GLB.");
  } finally { await h.close(); }
});

test("a finished Mission suggests one sentence of its report, for its own category", async () => {
  const h = await boot();
  try {
    const { data: { category } } = await h.ok("category.save", { text: "Office for Spear: printers and paper" });
    const { mission } = await h.ok("mission.create", { categoryId: category.id, objective: "Repair the printer script", mode: "fast", localOnly: false });
    await h.ok("mission.approve", { id: mission.id, start: true });
    const run = await h.until("the work starts", () => h.launched[0]);
    assert.deepEqual(open(await h.state()), []);
    run.finish({ ok: true, output: "I read the script and repaired it.\n\n- The printer listens on port 9100, not 631.\n- The test page came out." });
    const one = await first(h);
    assert.deepEqual([one.text, one.about], ["The printer listens on port 9100, not 631.", "Repair the printer script"]);
    await h.ok("suggestion.keep", { id: one.id });
    const [entry] = (await h.state()).sharedMemory.entries;
    assert.deepEqual([entry.key, entry.value, entry.category], ["Repair the printer script", "The printer listens on port 9100, not 631.", category.id]);
    assert.equal(entry.provenance, `user:kept-report:${mission.id}`, "the owner kept it, but an agent said it");
  } finally { await h.close(); }
});
