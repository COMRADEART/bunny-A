import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostDatabase } from "./persistence.server.ts";
import { CategoryStore, readCategory, MOST_CATEGORIES } from "./categories.server.ts";
import { chooseCategory } from "./request-need.server.ts";

/** Categories: what belongs together, which agent does it, and which notes go with it. */

const AGENTS = [{ slot: 1 as const, names: ["Gada"] }, { slot: 3 as const, names: ["Vishnu Chakra", "Chakra", "Studio Kim"] }];
function store() {
  const directory = mkdtempSync(join(tmpdir(), "bunny-categories-")), db = new HostDatabase(join(directory, "host.sqlite"));
  return { categories: new CategoryStore(db), db, cleanup: () => { db.db.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test("a category is read from one typed line", () => {
  assert.deepEqual(readCategory("3D for Gada: models and scenes in Blender", AGENTS), { name: "3D", about: "models and scenes in Blender", slot: 1 });
  assert.deepEqual(readCategory("Shop: prices, orders: all of it", AGENTS), { name: "Shop", about: "prices, orders: all of it" });
  assert.deepEqual(readCategory("  3D   for studio kim ", AGENTS), { name: "3D", slot: 3 });
  assert.deepEqual(readCategory("Toys for kids: wooden ones", AGENTS), { name: "Toys for kids", about: "wooden ones" }, "only an agent's name is taken for an agent");
  for (const bad of ["", ": models", "none", `${"x".repeat(41)}: y`, `Shop: ${"y".repeat(201)}`, "Shop: password=hunter2-hunter2-hunter2"]) assert.throws(() => readCategory(bad, AGENTS), Error, bad);
});

test("the same name again changes a category and keeps what was not said", () => {
  const env = store();
  try {
    const first = env.categories.save({ name: "3D", about: "models", slot: 1 }, 1);
    assert.deepEqual(env.categories.save({ name: "3d", slot: 3 }, 2), { ...first, slot: 3 });
    assert.equal(env.categories.save({ name: "3D", about: "scenes" }, 3).slot, 3);
    assert.equal(env.categories.save({ name: "3D", slot: null }, 4).slot, null);
    assert.equal(env.categories.list().length, 1);
    for (let i = 1; i < MOST_CATEGORIES; i++) env.categories.save({ name: `C${i}` }, i);
    assert.throws(() => env.categories.save({ name: "One more" }, 99), /12/);
    assert.throws(() => env.categories.forget("Unknown"), /Unknown/);
  } finally { env.cleanup(); }
});

test("notes are sorted once, and again when the categories change", () => {
  const env = store();
  try {
    const shop = env.categories.save({ name: "Shop" }, 1), ids = ["a", "b", "c"];
    assert.deepEqual(env.categories.unsorted(ids), ids);
    env.categories.file("a", shop.id); env.categories.file("b", null);
    assert.deepEqual(env.categories.unsorted(ids), ["c"]);
    assert.deepEqual([...env.categories.notes()], [["a", shop.id]]);
    const home = env.categories.save({ name: "Home" }, 2);
    assert.deepEqual(env.categories.unsorted(ids), ["b", "c"], "what fitted nowhere may fit the new one");
    env.categories.file("b", home.id);
    env.categories.file("c", null, true);
    env.categories.save({ name: "Garden" }, 3); env.categories.forget("Garden");
    assert.deepEqual(env.categories.unsorted(ids), [], "the owner's own \"no category\" stays");
    assert.equal(env.categories.notes().has("c"), false);
    env.categories.release("c");
    env.categories.setMission("m", home.id);
    assert.equal(env.categories.ofMission("m")?.name, "Home");
    env.categories.forget("home");
    assert.deepEqual(env.categories.unsorted(ids), ["b", "c"]);
    assert.equal(env.categories.ofMission("m"), null);
    assert.throws(() => env.categories.file("a", "nowhere"), /category/i);
  } finally { env.cleanup(); }
});

test("the local model may only answer with a category or none", async () => {
  const asked: Record<string, any>[] = [];
  let said = '{"field":"3D"}';
  const server = createServer((req, res) => { if (req.url === "/api/tags" || req.url === "/api/ps") return void res.end("{}"); let text = ""; req.on("data", (c) => (text += c)); req.on("end", () => { asked.push(JSON.parse(text)); res.end(JSON.stringify({ message: { content: said } })); }); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const categories = [{ id: "1", name: "3D", about: "models", slot: null }, { id: "2", name: "Shop", about: "", slot: null }];
  const ask = (more: object = {}) => chooseCategory({ text: "model a lighthouse", before: null, categories, base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, model: "m", context: 4096, signal: new AbortController().signal, ...more });
  try {
    assert.equal(await ask(), "1");
    assert.deepEqual(asked[0]!.format.properties.field.enum, ["3D", "Shop", "none"]);
    assert.match(asked[0]!.messages[0].content, /- 3D: models\n- Shop$/m);
    assert.match(asked[0]!.messages[1].content, /^<request>/);
    assert.equal(await ask({ text: "Polygons: under 20,000", note: true }), "1");
    assert.match(asked[1]!.messages[1].content, /^<note>\nPolygons: under 20,000\n<\/note>$/, "a note is asked for as what somebody has to know");
    assert.match(asked[1]!.messages[0].content, /note is needed/);
    said = '{"field":"none"}'; assert.equal(await ask(), null);
    said = '{"field":"Garden"}'; assert.equal(await ask(), undefined, "not a decision");
    assert.equal(await ask({ model: null }), undefined);
    const calls = asked.length;
    assert.equal(await ask({ categories: [] }), null);
    assert.equal(asked.length, calls, "nothing to choose from, nothing to ask");
  } finally { server.closeAllConnections(); server.close(); }
});
