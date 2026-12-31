import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { atomically, cutOff, Receipts, Wakes, Workers, type ReceiptState } from "./run-parts.server.ts";

const soon = () => new Promise((done) => setImmediate(() => setImmediate(done)));

test("a step that started, succeeded or is uncertain never starts again; one that surely did nothing may", () => {
  const receipts = new Receipts(new DatabaseSync(":memory:")), step = (key: string, category: "read_only" | "idempotent" | "irreversible") => ({ key, owner: "run", stepId: key, category });
  const again = (state: ReceiptState | null, category: "read_only" | "idempotent" | "irreversible" = "irreversible") => {
    const key = `${state}-${category}`; receipts.start(step(key, category), 1); if (state) receipts.end(key, state, 2);
    try { receipts.start(step(key, category), 3); return true; } catch { return false; }
  };
  assert.deepEqual([null, "succeeded", "uncertain", "interrupted"].map((state) => again(state as ReceiptState)), [false, false, false, false]);
  assert.deepEqual([again("failed"), again("interrupted", "read_only"), again("needs_verify", "idempotent")], [true, true, true]);
  assert.deepEqual([receipts.get("failed-irreversible")!.attempts, receipts.of("run").length], [2, 7]);
  assert.throws(() => receipts.end("never", "succeeded", 1), /never started/);
  assert.deepEqual([cutOff("read_only"), cutOff("idempotent"), cutOff("irreversible")], ["interrupted", "needs_verify", "uncertain"]);
});

test("a change is saved as a whole or not at all, also as a part of a larger one", () => {
  const db = new DatabaseSync(":memory:"), count = () => (db.prepare("SELECT COUNT(*) AS n FROM t").get() as { n: number }).n; db.exec("CREATE TABLE t(a)");
  assert.throws(() => atomically(db, () => { db.exec("INSERT INTO t VALUES(1)"); atomically(db, () => db.exec("INSERT INTO t VALUES(2)")); throw new Error("no"); }), /no/);
  assert.deepEqual([count(), db.isTransaction], [0, false]);
  atomically(db, () => atomically(db, () => db.exec("INSERT INTO t VALUES(1)"))); assert.equal(count(), 1);
});

test("to halt a worker is to wait until it has ended, and only then is its place free", async () => {
  const workers = new Workers<{ name: string }>(), seen: string[] = [];
  workers.begin("a", { name: "A" }, ({ name, abort }) => new Promise((done) => abort.signal.addEventListener("abort", () => setTimeout(() => { seen.push(`${name} ended: ${abort.signal.reason}, still listed: ${workers.has("a")}`); done(); }, 10))), () => seen.push(`left: ${workers.size}`));
  await workers.halt("a", "stop"); await workers.halt("nobody");
  assert.deepEqual(seen, ["A ended: stop, still listed: true", "left: 0"]);
  workers.begin("quick", { name: "Q" }, async () => undefined, () => undefined); await workers.ended(); assert.equal(workers.size, 0);
});

test("many calls are one look; a call during a look makes one more; after close there is none", async () => {
  let looks = 0, open = () => {}; const wakes = new Wakes((key) => void wakes.alone(key, async () => { looks++; if (looks === 1) await new Promise<void>((done) => { open = done; }); }));
  wakes.call("m"); wakes.call("m"); await soon(); assert.equal(looks, 1);
  wakes.call("m"); await soon(); wakes.call("m"); await soon(); assert.equal(looks, 1, "never two at once");
  open(); await soon(); await soon(); assert.equal(looks, 2);
  wakes.call("m"); wakes.drop("m"); await soon(); wakes.call("m"); wakes.close(); wakes.call("m"); await soon(); assert.deepEqual([looks, wakes.waiting], [2, false]);
});
