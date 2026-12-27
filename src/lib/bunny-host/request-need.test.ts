import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { decideNeed, leansOnChat, needsNoModel } from "./request-need.server.ts";

/** What a request typed into the one chat needs: a reply, work on this computer, or research. */

type Body = Record<string, any>;
async function ollama(reply: (body: Body) => string | null) {
  const asked: Body[] = [];
  const server = createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => { const body = JSON.parse(text) as Body; asked.push(body); const said = reply(body); if (said !== null) res.end(JSON.stringify({ message: { content: said } })); });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { asked, base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => { server.closeAllConnections(); server.close(); } };
}
const signal = new AbortController().signal;
const shop = { owner: "give me ideas for a start page", bunny: "1. A photo. 2. A menu. Shall I build it?" };

test("a plain question, thanks and continue need no model", () => {
  for (const text of ["why is my mac so slow", "whats the difference between http and https", "How do I center a div?", "what would the menu cost to print", "is TypeScript worth learning", "thanks that helped", "continue", "ok go on please", "hi bunny"]) assert.equal(needsNoModel(text), true, text);
});

test("a request that only starts like a question is read by the model", () => {
  for (const text of ["what I want is a game with cars", "why don't you build it", "how about a dark theme", "why is it grey? Make it blue.", "what is wrong here, fix it", "when the app starts show a welcome window", "is the build broken\nrepair it", "what are the newest findings about sleep, with studies", "can you fix the login page", "do a deep research on cars", "hi build me a site", "ok", "yes do it", `what ${"is this ".repeat(60)}`]) assert.equal(needsNoModel(text), false, text);
});

test("a follow-up is told from a request that stands on its own", () => {
  for (const text of ["build the second one", "yes do it", "make it blue instead", "ok build", "do the same for the other scripts", "fix that"]) assert.equal(leansOnChat(text), true, text);
  for (const text of ["build a snake game for the browser", "write an email to my landlord about the heating", "create a landing page for a dentist"]) assert.equal(leansOnChat(text), false, text);
});

test("the model decides; it sees the last exchange only for a follow-up", async () => {
  const env = await ollama(() => '{"needs":"work"}');
  try {
    const ask = (text: string) => decideNeed({ text, before: shop, base: env.base, model: "small:7b", context: 8192, signal });
    assert.deepEqual(await ask("build a snake game for the browser"), { needs: "work", by: "model", leans: false });
    assert.doesNotMatch(JSON.stringify(env.asked[0]!.messages), /Shall I build it/);
    assert.deepEqual(await ask("yes do it"), { needs: "work", by: "model", leans: true });
    assert.match(JSON.stringify(env.asked[1]!.messages), /Shall I build it/);
    assert.equal(env.asked[0]!.options.num_ctx, 8192, "another size would load the model again");
    assert.deepEqual(await ask("why is the sky blue"), { needs: "answer", by: "words", leans: false });
    assert.equal(env.asked.length, 2);
  } finally { env.close(); }
});

test("without a usable decision the request is answered in the chat", async () => {
  for (const said of ["", "I would say work", '{"needs":"delete"}']) {
    const env = await ollama(() => said);
    try { assert.deepEqual(await decideNeed({ text: "build a snake game", before: null, base: env.base, model: "m", context: null, signal }), { needs: "answer", by: "unsure", leans: false }, said); } finally { env.close(); }
  }
  const silent = await ollama(() => null);
  try { assert.equal((await decideNeed({ text: "build a snake game", before: null, base: silent.base, model: "m", context: null, signal, patience: 60 })).by, "unsure"); } finally { silent.close(); }
  assert.equal((await decideNeed({ text: "build a snake game", before: null, base: "http://127.0.0.1:9", model: null, context: null, signal })).by, "unsure");
});

test("what the owner only tells is answered in the chat, not turned into work", async () => {
  const env = await ollama((body) => (body.format.properties.needs.enum.includes("told") ? '{"needs":"told"}' : '{"needs":"work"}'));
  try {
    assert.deepEqual(await decideNeed({ text: "The client is called Okafor GmbH, not AG.", before: null, base: env.base, model: "m", context: null, signal }), { needs: "answer", by: "model", leans: false });
  } finally { env.close(); }
});

test("a stopped request does not turn into an answer", async () => {
  const env = await ollama(() => null), stop = new AbortController();
  try {
    const pending = decideNeed({ text: "build a snake game", before: null, base: env.base, model: "m", context: null, signal: stop.signal });
    setTimeout(() => stop.abort(), 30);
    await assert.rejects(pending);
  } finally { env.close(); }
});
