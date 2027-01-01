import assert from "node:assert/strict";
import test from "node:test";
import { hostWithModels, type Body } from "./host-with-models.fixture.ts";
import { type ChatRow, LongChat, SUMMARIZE } from "./long-chat.server.ts";

const rows = (count: number, chars = 100): ChatRow<string>[] => Array.from({ length: count }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `${i}:`.padEnd(chars, "x"), private: false, notes: [`n${i}`] }));
const texts = (messages: { content: string }[]) => messages.map((one) => one.content.replace(/x+$/, ""));

test("a chat that fits is passed on whole, so its beginning never changes", async () => {
  const chat = new LongChat<string>(), never = async () => { throw new Error("nothing to shorten"); };
  for (const count of [2, 20, 39, 40]) assert.deepEqual((await chat.view(rows(count), 4_000, never)).messages.map((one) => one.content), rows(count).map((one) => one.content));
});

test("a chat that is too long gets one summary, which stays the beginning until the room is full again", async () => {
  const chat = new LongChat<string>(), asked: string[][] = [];
  const shorten = async (messages: { content: string }[]) => { asked.push(texts(messages)); return `summary ${asked.length}`; };
  const first = await chat.view(rows(42), 4_000, shorten);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]![0], "0:", "the model reads what it has read before");
  assert.match(first.messages[0]!.content, /shortened:\nsummary 1$/);
  assert.equal(first.messages[2]!.role, "user", "no answer without its question");
  assert.equal(texts(first.messages).at(-1), "41:");
  assert.equal(first.rows.length, 42, "the notes of the shortened part still count");
  const begin = first.messages.slice(0, 3).map((one) => one.content);
  for (let count = 44; count <= 60; count += 2) assert.deepEqual((await chat.view(rows(count), 4_000, shorten)).messages.slice(0, 3).map((one) => one.content), begin);
  assert.equal(asked.length, 1, "nothing is shortened again meanwhile");
  const later = await chat.view(rows(80), 4_000, shorten);
  assert.ok(asked.length >= 2); assert.match(asked[1]![0]!, /summary 1$/, "the new summary includes the old one");
  assert.equal(texts(later.messages).at(-1), "79:");
  assert.ok(later.messages.reduce((sum, one) => sum + one.content.length, 0) <= 4_000);
});

test("an edited message leaves nothing of itself behind in a summary", async () => {
  const chat = new LongChat<string>(); let calls = 0;
  const shorten = async () => `summary ${++calls}`;
  await chat.view(rows(42), 4_000, shorten);
  const edited = rows(42); edited[3]!.content = "3: something else".padEnd(100, "x");
  assert.match((await chat.view(edited, 4_000, shorten)).messages[0]!.content, /summary 2$/);
  assert.match((await chat.view(rows(42), 4_000, shorten)).messages[0]!.content, /summary 1$/);
});

test("without a summary the oldest messages are left out, as before; a stop is passed on", async () => {
  const view = await new LongChat<string>().view(rows(42), 4_000, async () => null);
  assert.equal(view.summarized, 0); assert.equal(texts(view.messages).at(-1), "41:"); assert.equal(view.messages.length, 38);
  assert.deepEqual(view.rows[0]!.notes, ["n4"]);
  await assert.rejects(new LongChat<string>().view(rows(42), 4_000, async () => { throw new Error("stopped"); }), /stopped/);
});

test("a huge chat after a restart, and one huge message, end in a few steps", async () => {
  let calls = 0;
  const shorten = async (messages: { content: string }[]) => { calls++; assert.ok(messages.reduce((sum, one) => sum + one.content.length, 0) <= 4_300); return "s"; };
  const view = await new LongChat<string>().view(rows(2_000), 4_000, shorten);
  assert.ok(calls <= 6, `${calls}`); assert.equal(texts(view.messages).at(-1), "1999:");
  const big = await new LongChat<string>().view([...rows(4), { role: "user", content: "y".repeat(50_000), private: false, notes: [] }, ...rows(1)], 4_000, shorten);
  assert.ok(big.messages.reduce((sum, one) => sum + one.content.length, 0) <= 4_100);
});

test("the Mac chat: shortened once with the same beginning, and each model thinks as the owner chose", async () => {
  const chats: Body[] = [];
  const h = await hostWithModels(() => ({}), { ollama: (path, text, res) => {
    if (path === "/api/show") { res.end(JSON.stringify({ thinking: { values: ["high", "low", "medium", false] }, model_info: { "a.context_length": 8_192 } })); return true; }
    if (path !== "/api/chat") return false;
    const body = JSON.parse(text) as Body, short = body.messages.at(-1).content === SUMMARIZE;
    if (body.stream || short) chats.push(body); // not what Bunny learns from a chat afterwards
    res.end(`${JSON.stringify({ message: { content: short ? "They plan a trip." : "Fine.", thinking: "hm" }, done: true, prompt_eval_count: 50, prompt_eval_cached_count: 40 })}\n`);
    return true;
  } });
  try {
    const history = Array.from({ length: 28 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `${i}:`.padEnd(600, "x") }));
    const first = await h.talk("and now?", { history });
    assert.deepEqual(first.map((row) => row.type), ["shortening", "meta", "delta", "done"]);
    assert.equal(first.at(-1)!.cachedTokens, 40);
    assert.equal(chats.length, 2); assert.equal(chats[0]!.messages[0].content, chats[1]!.messages[0].content, "the same beginning for both");
    assert.match(chats[1]!.messages[1].content, /They plan a trip\./);
    const second = await h.talk("go on", { history: [...history, { role: "user", content: "and now?" }, { role: "assistant", content: "Fine." }] });
    assert.deepEqual([second[0]!.type, chats.length], ["meta", 3]);
    assert.deepEqual(chats[2]!.messages.slice(0, -3), chats[1]!.messages.slice(0, -1), "the beginning is the one Ollama has read");

    const model = "small:7b", row = async () => ((await h.ok("models.open")).data.modelStore.installed as Body[])[0]!;
    assert.deepEqual([(await row()).levels, (await row()).level], [["off", "low", "medium", "high"], null]);
    assert.equal(chats[2]!.think, false);
    await h.ok("models.think", { name: model, level: "medium" }); assert.equal((await row()).level, "medium");
    assert.ok((await h.talk("hello")).some((line) => line.type === "thinking")); assert.equal(chats.at(-1)!.think, "medium");
    await h.talk("hello", { think: true }); assert.equal(chats.at(-1)!.think, "high", "Deep Think is the most it offers");
    assert.equal(h.manager.localThinking(model), "medium");
    await h.ok("models.think", { name: model, level: "" }); assert.equal((await row()).level, null);
    const wrong = await h.command("models.think", { name: model, level: "extreme" }); assert.equal(wrong.status, 400);
    const phone = await h.command("models.think", { name: model, level: "high" }, await h.pair()); assert.notEqual(phone.status, 200); assert.equal((await row()).level, null);
  } finally { await h.close(); }
});
