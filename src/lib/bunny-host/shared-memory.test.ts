import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostDatabase } from "./persistence.server.ts";
import { LotusStore } from "./lotus.server.ts";
import { SharedMemory, type Embed } from "./shared-memory.server.ts";

/** Meaning as three plain directions, so a test says exactly what is alike: 3D work, money, everything else. */
const direction = (text: string) => {
  const t = text.toLowerCase();
  const v = [/glb|3d|model|mesh/.test(t) ? 1 : 0, /stripe|buyer|pay/.test(t) ? 1 : 0, 0.2];
  const size = Math.hypot(...v);
  return v.map((x) => x / size);
};
const meaning: Embed = async (texts) => texts.map(direction);

function store() {
  const directory = mkdtempSync(join(tmpdir(), "bunny-shared-"));
  const db = new HostDatabase(join(directory, "host.sqlite"));
  return { db, lotus: new LotusStore(db), cleanup: () => { db.db.close(); rmSync(directory, { recursive: true, force: true }); } };
}
const say = (lotus: LotusStore, key: string, value: string, more: object = {}) =>
  lotus.write({ scope: "shared", layer: "central", key, value, trust: "user", provenance: "user:studio", ...more }, Date.now()).memory;
const keys = (list: { key: string }[]) => list.map((m) => m.key);

test("an entry is found by what it means, and one that does not fit is left out", async () => {
  const env = store();
  try {
    say(env.lotus, "Export", "Always GLB"); say(env.lotus, "Checkout", "Stripe in test mode");
    const memory = new SharedMemory(env.lotus, meaning);
    assert.deepEqual(keys(await memory.find("which file type for a finished mesh", { here: true })), ["Export"]);
    assert.deepEqual(await memory.find("what should I cook for dinner tonight", { here: true }), []);
  } finally { env.cleanup(); }
});

test("small talk reads nothing, whatever it resembles", async () => {
  const env = store();
  try {
    say(env.lotus, "Export", "Always GLB");
    const memory = new SharedMemory(env.lotus, async (texts) => texts.map(() => [1, 0, 0]));
    for (const text of ["thanks", "hello", "ok do it", "continue"]) assert.deepEqual(await memory.find(text, { here: true }), [], text);
  } finally { env.cleanup(); }
});

test("an entry that stays on this Mac never leaves it, in either kind of search", async () => {
  const env = store();
  try {
    say(env.lotus, "Export model", "Always GLB", { localOnly: true }); say(env.lotus, "Render model", "Plain background");
    for (const embed of [meaning, async () => null] as Embed[]) {
      const memory = new SharedMemory(env.lotus, embed);
      assert.deepEqual(keys(await memory.find("export model and render model", { here: false })), ["Render model"]);
      assert.deepEqual(keys(await memory.find("export model and render model", { here: true })).sort(), ["Export model", "Render model"]);
    }
    const marked = env.lotus.list(["shared"]).find((m) => m.key === "Export model")!;
    env.lotus.correct(marked.id, "Always GLB, packed", Date.now());
    assert.equal(env.lotus.get(marked.id)!.localOnly, true, "a correction keeps the mark");
    assert.equal(env.lotus.setLocalOnly(marked.id, false).localOnly, undefined);
  } finally { env.cleanup(); }
});

test("without the search model the words decide, and one common word is not enough", async () => {
  const env = store();
  try {
    say(env.lotus, "Card payments", "Stripe in test mode"); say(env.lotus, "Newsletter", "Every first Monday, in test mode first");
    const memory = new SharedMemory(env.lotus, async () => null);
    assert.deepEqual(keys(await memory.find("how do card payments work here", { here: true })), ["Card payments"]);
    assert.deepEqual(await memory.find("run a test of the login page", { here: true }), []);
  } finally { env.cleanup(); }
});

test("a task that starts at once gets the prepared answer, and what was forgotten since is gone", async () => {
  const env = store();
  try {
    const kept = say(env.lotus, "Export", "Always GLB");
    const memory = new SharedMemory(env.lotus, meaning);
    const text = "save the finished mesh for the game";
    await memory.prepare(text);
    assert.deepEqual(keys(memory.now(text, { here: true })), ["Export"]);
    env.lotus.forget(kept.id);
    assert.deepEqual(memory.now(text, { here: true }), []);
    assert.equal((env.db.db.prepare("SELECT count(*) n FROM lotus_vectors").get() as { n: number }).n, 0, "its vector is forgotten too");
  } finally { env.cleanup(); }
});

test("a corrected entry is found by its new words, not its old ones", async () => {
  const env = store();
  try {
    const entry = say(env.lotus, "Rule", "Always GLB");
    const memory = new SharedMemory(env.lotus, meaning);
    await memory.find("a finished mesh for the game", { here: true });
    env.lotus.correct(entry.id, "Buyers pay by card", Date.now());
    assert.deepEqual(await memory.find("a finished mesh for the game", { here: true }), []);
    assert.deepEqual(keys(await memory.find("how do buyers pay us", { here: true })), ["Rule"]);
  } finally { env.cleanup(); }
});

test("what the owner said hides a guess with the same name", async () => {
  const env = store();
  try {
    say(env.lotus, "Export", "Always GLB");
    env.lotus.write({ scope: "shared", layer: "outer", key: "export", value: "Probably a 3d OBJ model", trust: "model", provenance: "model:claude" }, Date.now());
    const found = await new SharedMemory(env.lotus, meaning).find("which 3d model file type", { here: true });
    assert.deepEqual(found.map((m) => m.value), ["Always GLB"]);
  } finally { env.cleanup(); }
});

test("the owner's notes for one agent move into the shared memory once; the agent's conversation stays", () => {
  const env = store();
  try {
    const now = Date.now();
    for (const scope of ["agent:1", "agent:2"] as const) env.lotus.write({ scope, layer: "central", key: "Export", value: "Always GLB", trust: "user", provenance: "user:studio" }, now);
    env.lotus.write({ scope: "agent:1", layer: "outer", key: "Guess", value: "Likes blue", trust: "model", provenance: "model:x" }, now);
    env.lotus.compact("agent:1", "Earlier conversation", [{ id: "t", scope: "agent:1", layer: "bud", key: "You", value: "hi there", trust: "user", provenance: "host:conversation", sources: [], revision: 1, createdAt: now, updatedAt: now }], now);
    assert.equal(env.lotus.shareOwnerNotes(), 1, "the same note twice becomes one");
    assert.deepEqual(keys(env.lotus.list(["shared"])), ["Export"]);
    assert.deepEqual(keys(env.lotus.list(["agent:1"])).sort(), ["Earlier conversation", "Guess"]);
    env.lotus.write({ scope: "agent:3", layer: "central", key: "Later", value: "Just for Chakra", trust: "user", provenance: "user:studio" }, now);
    assert.equal(env.lotus.shareOwnerNotes(), 0, "a note given to one agent afterwards stays there");
  } finally { env.cleanup(); }
});

test("a full shared memory says so instead of dropping the oldest fact", () => {
  const env = store();
  try {
    env.db.db.exec("BEGIN");
    for (let i = 0; i < 1000; i++) say(env.lotus, `Fact ${i}`, "x");
    env.db.db.exec("COMMIT");
    assert.throws(() => say(env.lotus, "One more", "x"), /full/);
    env.lotus.prune(Date.now());
    assert.equal(env.lotus.list(["shared"]).length, 1000);
    assert.throws(() => say(env.lotus, "Key", "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"), /credential/);
  } finally { env.cleanup(); }
});

test("a search model that hangs on new entries does not hold up the question", async () => {
  const env = store();
  try {
    say(env.lotus, "Card payments", "Stripe in test mode");
    const stuck: Embed = (texts) => texts[0]!.startsWith("search_document") ? new Promise(() => undefined) : meaning(texts, 0);
    const memory = new SharedMemory(env.lotus, stuck, 50);
    const started = Date.now();
    assert.deepEqual(keys(await memory.find("how do card payments work here", { here: true })), ["Card payments"]);
    assert.ok(Date.now() - started < 1_000);
  } finally { env.cleanup(); }
});

test("an entry added while others are being read is found by its meaning right away", async () => {
  const env = store();
  try {
    say(env.lotus, "Checkout", "Stripe in test mode");
    let added = false;
    const memory = new SharedMemory(env.lotus, async (texts) => { if (!added) { added = true; say(env.lotus, "Export", "Always GLB"); } return texts.map(direction); });
    await memory.index();
    assert.equal(env.lotus.vectors("shared").size, 2);
  } finally { env.cleanup(); }
});

test("an allergy is handed over although another entry fits the question better", async () => {
  const env = store();
  try {
    say(env.lotus, "Surprise", "birthday: a telescope"); say(env.lotus, "Allergies", "birthday person cannot eat hazelnuts"); say(env.lotus, "Export", "Always GLB");
    // The similarities nomic-embed-text really gave for "Suggest one cake for Mira's birthday": 0.73, 0.63 and 0.40.
    const at = (similar: number) => [similar, Math.sqrt(1 - similar * similar)];
    const memory = new SharedMemory(env.lotus, async (texts) => texts.map((x) => x.startsWith("search_query") ? [1, 0] : /telescope/.test(x) ? at(0.73) : /hazelnuts/.test(x) ? at(0.63) : at(0.4)));
    assert.deepEqual(keys(await memory.find("Suggest one cake for the birthday", { here: true })), ["Surprise", "Allergies"]);
  } finally { env.cleanup(); }
});

test("work is given the eight closest entries, also those a question would not get", async () => {
  const env = store();
  try {
    for (let i = 0; i < 10; i++) say(env.lotus, `Rule ${i}`, `closeness ${i}`);
    say(env.lotus, "Private rule", "closeness 9", { localOnly: true });
    const memory = new SharedMemory(env.lotus, async (texts) => texts.map((x) => { const c = Number(/closeness (\d)/.exec(x)?.[1] ?? 10) / 20; return x.startsWith("search_query") ? [1, 0] : [c, Math.sqrt(1 - c * c)]; }));
    const request = "Model a lighthouse in Blender and save it";
    assert.deepEqual(await memory.find(request, { here: false }), []);
    assert.deepEqual(keys(await memory.find(request, { here: false, work: true })), [9, 8, 7, 6, 5, 4, 3, 2].map((i) => `Rule ${i}`));
  } finally { env.cleanup(); }
});

test("the owner's words are searched, not the files that go along", async () => {
  const env = store();
  try {
    say(env.lotus, "Export", "Always GLB");
    const asked: string[] = [];
    const memory = new SharedMemory(env.lotus, async (texts) => { asked.push(...texts); return texts.map(direction); });
    await memory.find(`<context>\n### Attached file: shop.md\n${"Buyers pay with stripe. ".repeat(90)}\n</context>\n\nSave the finished mesh for the game`, { here: true });
    assert.ok(asked.includes("search_query: Save the finished mesh for the game"), asked.join("\n").slice(0, 200));
  } finally { env.cleanup(); }
});

test("forgotten notes stay gone after restart and agent notes stay outside shared chat", async () => {
  const directory = mkdtempSync(join(tmpdir(), "bunny-restart-"));
  const file = join(directory, "host.sqlite");
  let db = new HostDatabase(file);
  try {
    const lotus = new LotusStore(db);
    const note = say(lotus, "Mesh", "Export GLB");
    say(lotus, "Cedar mesh", "Private project mesh", { scope: "project:cedar" });
    say(lotus, "Other mesh", "Confidential mesh", { scope: "agent:2" });
    const memory = new SharedMemory(lotus, meaning);
    assert.deepEqual(keys(await memory.find("which mesh file for a 3d model?", { here: true })), ["Mesh"]);
    assert.ok(lotus.forget(note.id));
    db.db.close();
    db = new HostDatabase(file);
    const reopened = new LotusStore(db);
    assert.equal(reopened.list(["agent:2"]).length, 1);
    assert.deepEqual(await new SharedMemory(reopened, meaning).find("which mesh file for a 3d model?", { here: true }), []);
  } finally { db.db.close(); rmSync(directory, { recursive: true, force: true }); }
});
