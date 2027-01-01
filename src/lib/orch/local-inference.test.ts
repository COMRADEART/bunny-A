import { test } from "node:test";
import assert from "node:assert/strict";
import { LocalInferenceQueue } from "./local-inference.ts";

const tick = () => new Promise((r) => setImmediate(r));

/** Enqueues `id` and records the order in which requests are admitted. */
function track(q: LocalInferenceQueue, order: string[]) {
  const releases = new Map<string, () => void>();
  const add = (id: string, cls: "interactive" | "background", signal?: AbortSignal) =>
    q.acquire(id, cls, signal).then((release) => { order.push(id); releases.set(id, release); });
  const done = async (id: string) => { releases.get(id)!(); await tick(); };
  return { add, done };
}

test("P4-2 a waiting voice turn is admitted before waiting agent work, and never pre-empts the running one", async () => {
  const q = new LocalInferenceQueue(1);
  const order: string[] = [];
  const { add, done } = track(q, order);
  void add("bg1", "background");
  void add("bg2", "background");
  void add("bg3", "background");
  void add("voice", "interactive");
  await tick();
  assert.deepEqual(order, ["bg1"], "one slot: only the first request runs; the voice turn waits, nothing is cancelled");
  assert.equal(q.isWaiting("voice"), true);
  assert.equal(q.stats().running, 1);
  await done("bg1");
  assert.deepEqual(order, ["bg1", "voice"], "the voice turn goes next, ahead of bg2 and bg3");
  assert.equal(q.isWaiting("voice"), false);
  await done("voice");
  await done("bg2");
  assert.deepEqual(order, ["bg1", "voice", "bg2", "bg3"], "background stays FIFO");
  const voice = q.recent().find((a) => a.id === "voice")!;
  assert.equal(voice.aheadAtEnqueue, 3);
  assert.equal(voice.cls, "interactive");
});

test("P4-2 background work is not starved: after 3 voice admissions in a row the oldest agent request goes next", async () => {
  const q = new LocalInferenceQueue(1, 3);
  const order: string[] = [];
  const { add, done } = track(q, order);
  void add("bg0", "background");
  await tick();
  void add("bg1", "background");
  for (let i = 1; i <= 5; i++) void add(`v${i}`, "interactive");
  await tick();
  for (const id of ["bg0", "v1", "v2", "v3", "bg1", "v4"]) await done(id);
  assert.deepEqual(order, ["bg0", "v1", "v2", "v3", "bg1", "v4", "v5"]);
  assert.equal(q.stats().admitted.starvationOverrides, 1);
  assert.equal(q.recent().find((a) => a.id === "bg1")!.overrode, true);
});

test("P4-2 a request stopped while queued leaves the queue and never runs; release is idempotent; slots bound concurrency", async () => {
  const q = new LocalInferenceQueue(2);
  const order: string[] = [];
  const { add, done } = track(q, order);
  void add("a", "background");
  void add("b", "background");
  const controller = new AbortController();
  const stopped = add("c", "interactive", controller.signal);
  void add("d", "background");
  await tick();
  assert.deepEqual(order, ["a", "b"], "two slots, two running");
  controller.abort();
  await assert.rejects(stopped, /Stopped before local inference/);
  assert.equal(q.isWaiting("c"), false);
  await done("a");
  await done("a"); // a second release must not free a second slot
  assert.deepEqual(order, ["a", "b", "d"]);
  assert.equal(q.stats().running, 2);
  await assert.rejects(q.acquire("e", "background", AbortSignal.abort()), /Stopped/);
  assert.equal(q.stats().waiting.background, 0);
});

test("the reserved place is never held back for background work, however many questions came before", async () => {
  const queue = new LocalInferenceQueue(1, 3, undefined, 1);
  const running = await queue.acquire("goal", "background"), waits = queue.acquire("suggestion", "background");
  for (let n = 0; n < 8; n++) {
    const got = await Promise.race([queue.acquire(`question ${n}`, "interactive"), new Promise<null>((done) => setTimeout(done, 200, null))]);
    assert.ok(got, `question ${n} waited behind background work`); got();
  }
  running(); (await waits)();
  assert.equal(queue.stats().running, 0);
});

/** Background requests of one model in the queue of the Host: one place, one for the owner, at most three at once. */
function sharing() {
  const queue = new LocalInferenceQueue(1, 3, undefined, 1, 3), order: string[] = [], places = new Map<string, Awaited<ReturnType<LocalInferenceQueue["acquire"]>>>();
  const add = (id: string, key = "m", cls: "interactive" | "background" = "background") => void queue.acquire(id, cls, undefined, key).then((place) => { order.push(id); places.set(id, place); });
  return { queue, order, places, add, done: async (id: string) => { places.get(id)!(); await tick(); } };
}

test("background work of one model runs side by side as far as Ollama showed room, and one place stays for the owner", async () => {
  const { queue, order, places, add, done } = sharing();
  for (const id of ["a", "b", "c", "d"]) add(id);
  await tick();
  assert.deepEqual(order, ["a"], "nothing is known yet");
  assert.equal(queue.wantsRoom("m"), true);
  assert.equal(places.get("a")!.shared(), false);
  queue.prove("m", 1); await tick();
  assert.deepEqual(order, ["a", "b"]);
  assert.equal(places.get("a")!.shared(), true, "its answer now takes longer");
  queue.prove("m", 2); await tick();
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.equal(queue.wantsRoom("m"), true, "is there still a place for the owner?");
  queue.prove("m", 3); await tick();
  assert.deepEqual(order, ["a", "b", "c"], "never more than three");
  assert.equal(queue.wantsRoom("m"), false);
  add("chat", "m", "interactive"); await tick();
  assert.equal(order.at(-1), "chat");
  await done("b");
  assert.equal(order.length, 4, "nothing new begins beside an answer the owner is reading");
  await done("chat");
  assert.equal(order.at(-1), "d");
  for (const id of ["a", "c", "d"]) await done(id);
  assert.equal(queue.stats().running, 0);
  add("e"); add("f"); await tick();
  assert.equal(order.at(-1), "e", "a model that was idle may have been opened again with less room");
});

test("without a place for the owner, background work steps back by one", async () => {
  const { queue, order, add, done } = sharing();
  for (const id of ["a", "b", "c"]) add(id);
  await tick();
  queue.prove("m", 1); await tick();
  queue.deny("m", 2);
  await done("a");
  assert.deepEqual(order, ["a", "b"], "the place of a stays free for the owner");
  assert.equal(queue.wantsRoom("m"), false, "and nobody asks again as long as this model works");
  await done("b");
  assert.deepEqual(order, ["a", "b", "c"]);
  await done("c");
  assert.equal(queue.stats().running, 0);
});

test("another model, or a request that names none, never shares, and is not overtaken for ever", async () => {
  const { queue, order, add, done } = sharing();
  add("a"); add("b"); add("other", "n"); add("c");
  await tick();
  queue.prove("m", 1); queue.prove("m", 2); await tick();
  assert.deepEqual(order, ["a", "b"], "c stands behind the other model");
  await done("a");
  assert.deepEqual(order, ["a", "b"], "the other model waits for b");
  await done("b");
  assert.deepEqual(order, ["a", "b", "other"]);
  await done("other"); await done("c");
  add("x", ""); add("y", ""); await tick();
  assert.equal(queue.wantsRoom(""), false);
  assert.equal(order.at(-1), "x");
});
