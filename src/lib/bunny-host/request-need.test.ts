import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { decisionFromWords, decideNeed, leansOnChat, needsNoModel } from "./request-need.server.ts";

/** What a request typed into the one chat needs: a reply, work on this computer, or research. */

type Body = Record<string, any>;
async function ollama(reply: (body: Body) => string | null) {
  const asked: Body[] = [];
  const server = createServer((req, res) => { if (req.url === "/api/tags" || req.url === "/api/ps") return void res.end("{}");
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
  for (const text of ["make it shorter", "use the second one", "same format for another project", "build the second one", "yes do it", "make it blue instead", "ok build", "do the same for the other scripts", "fix that"]) assert.equal(leansOnChat(text), true, text);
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

test("explicit source and patch requests survive without a local sorter, without treating explanations as actions", async () => {
  const ask = (text: string) => decideNeed({ text, before: null, base: "http://127.0.0.1:9", model: null, context: null, signal });
  for (const [text, expected] of [
    ["What are the latest React releases with citations?", "research"],
    ["What is the latest price of gold according to three independent publications?", "research"],
    ["How do I fix this bug and apply the patch?", "work"],
    ["Explain what a citation is", "answer"],
    ["Explain the patch without changing files.", "answer"],
    ["What does apply the patch mean?", "answer"],
    ["How do I apply the patch?", "answer"],
    ["Explain how to fix it and apply the patch without changing any files.", "answer"],
    ["What are the differences between papers with citations and papers without them?", "answer"],
  ]) assert.equal((await ask(text!)).needs, expected, text);
});

test("ambiguous freshness and compound requests reach a local model, including follow-ups", async () => {
  const env = await ollama(() => '{"needs":"research"}');
  try {
    for (const text of ["How much does it cost today according to its official site?", "Why is it broken and can you repair it?", "What are today's headlines?", "What are the newest versions?", "What do three independent reviewers say about the camera?"]) {
      const result = await decideNeed({ text, before: shop, base: env.base, model: "m", context: null, signal });
      assert.equal(result.by, "model", text);
    }
    assert.match(JSON.stringify(env.asked[0]!.messages), /Shall I build it/);
  } finally { env.close(); }
});

test("even an instant decision respects Stop", async () => {
  await assert.rejects(decideNeed({ text: "What are the latest results with citations?", before: null, base: "", model: null, context: null, signal: AbortSignal.abort() }));
});

test("current weather questions require evidence, including with no model available", async () => {
  for (const text of ["What is the weather like in Lisbon right now?", "Is it raining in Tokyo right now?", "What's the forecast for tomorrow in Oslo?"]) {
    assert.equal((await decideNeed({text, before:null, model:null, context:null, base:"", signal})).needs, "research", text);
  }
  for (const text of ["How does a weather forecast work?", "What is the difference between climate and weather?", "How do I turn on the lights right now?"]) {
    assert.equal(needsNoModel(text), true, text);
  }
});

test("explicit version lookups and public departures need evidence before consulting the model", async () => {
  for (const text of [
    "What is the latest version of the Go programming language?",
    "What's the current stable release of Ruby?",
    "When does the next bus leave from central Tallinn to the airport today?",
    "What time is the next train from Leeds to York?",
    "When is the last ferry to Staten Island tonight?",
  ]) {
    const result = await decideNeed({text, before:null, base:"", model:null, context:null, signal});
    assert.deepEqual([result.needs, result.by], ["research","words"], text);
  }
  for (const text of [
    "What is the latest version of my local app?",
    "What is the latest version of this file?",
    "What does the latest version of a document mean?",
    "When does a bus usually arrive?",
    "When is the next training day?",
    "What is the latest version of Ruby and install it?",
    "What is the latest version of Ruby without searching?",
    "When does the next bus leave in my game?",
  ]) {
    assert.notEqual((await decideNeed({text, before:null, base:"", model:null, context:null, signal})).needs,"research",text);
  }
});

test("an outline explicitly confined to chat needs no research or file writes", async () => {
  const input = {before:null, base:"", model:null, context:null, signal};
  for (const text of ["Outline a report about indoor gardening without saving anything.", "Draft an outline for our workshop in chat only."]) {
    assert.deepEqual(await decideNeed({...input,text}), {needs:"answer",by:"words",leans:false});
  }
  for (const text of ["Outline a report with sources without saving anything.", "Outline the latest findings in chat only.", "Outline a report and create slides in chat only."]) {
    assert.notEqual((await decideNeed({...input,text})).by,"words");
  }
});

test("today's prices and opening hours of a public place are looked up, never recalled", async () => {
  const ask = (text: string) => decideNeed({ text, before: null, base: "", model: null, context: null, signal });
  for (const text of [
    "How much is a ticket to the Rijksmuseum today?",
    "Check today's hours for the Vancouver Art Gallery.",
    "Is the Boston Public Library open right now?",
    "What are the opening hours of the Prado Museum tomorrow?",
    "What does admission to the Egyptian Museum cost today?",
    "What is the price of gold today?",
    "when does the zoo close tonight?",
  ]) assert.deepEqual([(await ask(text)).needs, (await ask(text)).by], ["research", "words"], text);
  for (const text of [
    "Is the file open right now?",
    "Check today's hours in the timesheet.",
    "Check today's hours for my team.",
    "What is the price in the spreadsheet today?",
    "Is the Safari window open now?",
    "Is port 8080 open right now?",
    "How do museums set the price of a ticket today?",
    "Why is the shop closed today in my story?",
    "What is the price of a ticket?",
    "How much does it cost today?",
    "Check today's hours for the Tate Modern and save them to a file.",
    "Check today's prices for the Prado without searching the web.",
    "How much time is left today?",
    "Is the project ticket still open today?",
  ]) assert.notEqual((await ask(text)).needs, "research", text);
});

test("people, apps, fiction, second actions and a refused web search are never sent to Research by words alone", () => {
  for (const text of [
    "Check today's hours for Anna.", "What are the hours for Anna today?", "What is the cost of Anna's surgery today?",
    "What is the price of insulin for a diabetic patient named John Miller today?", "Is the bank account of John Miller closed now?",
    "What is the price of the house I am selling to Anna today?", "Tell me the price of gold I wrote down for Peter today",
    "What did we close at Acme today?", "What is the cost of the Hermes run today?", "What is the cost of running Bunny right now?",
    "Is the Finder open right now?", "Is the pull request for Bunny open now?", "Is the thread pool open now?", "Is the key store closed now?",
    "Is the React library open source now?", "What is the price of gold today, no web search please", "What is the price of gold today, from memory",
    "What is the price of gold today and email Anna Miller the total", "Check whether the Tate Modern is open tonight and book two seats",
    "What is the price of a potion in Zelda now?", "How much is a ticket in Monopoly today?", "Tell me how the shop closes tonight in the novel",
    "Tell me a joke about the price of eggs today", "What is the opportunity cost of studying today?",
    "Is the photo gallery open right now?", "Is Anna's gallery open today?", "How much is a ticket to Anna's wedding today?",
    "What are the hours for Anna at the pharmacy today?", "Check the hours for John Miller at the museum tomorrow", "What are the hours of Maria in the museum today?",
    "How much is a ticket to the wedding today?", "How much is entry to the party tonight?", "How much is the entry for the payroll today?", "How much is the entry for the rent today?",
    "Is the pull request for restaurant closed now?", "Is the bug in the museum closed now?", "Is the account with the pharmacy closed now?", "Is the position at the zoo open now?",
    "Is the plugin gallery closed now?", "Is the VS Code extension gallery open now?", "Is the gallery of wedding photos open now?", "Is the museum of wedding photos open now?",
  ]) assert.notEqual(decisionFromWords(text, null)?.needs, "research", text);
});

test("a long run of letters never holds up the Host", () => {
  const long = "a".repeat(100_000);
  const started = performance.now();
  for (const text of [`Is the museum of ${long} 1`, `Is the museum of ${"a".repeat(140)} 1`, `Is ${long}museum open`, `Is the ${"a ".repeat(70)}1`, `Is the museum of ${"博物館".repeat(45)}。`, `What are the hours for ${"museum ".repeat(18)}1`])
    assert.notEqual(decisionFromWords(text, null)?.needs, "research");
  const took = performance.now() - started;
  assert.ok(took < 500, `${took} ms`);
});

test("whether a place is open on one day is asked of the sorter, not answered at once", () => {
  for (const text of ["Is the Uffizi Gallery open tomorrow?", "Is the pharmacy closed tonight?", "What does the ferry cost tomorrow?"]) assert.equal(decisionFromWords(text, null), null, text);
  for (const text of ["Is it rude to leave a party early?", "How do museums decide how much a ticket costs?"]) assert.equal(decisionFromWords(text, null)?.needs, "answer", text);
});

test("a price or hours on one day: a second question tells public places from private matters", async () => {
  let first = "answer", about = "sight";
  const env = await ollama((body) => JSON.stringify(body.format.properties.about ? { about } : { needs: first }));
  const ask = async (text: string, before: typeof shop | null = null) => { env.asked.length = 0; return (await decideNeed({ text, before, base: env.base, model: "m", context: null, signal })).needs; };
  try {
    for (about of ["sight", "business", "transport", "market"]) assert.equal(await ask("Is the Uffizi Gallery open tomorrow?"), "research", about);
    about = "transport";
    for (const text of ["What is the fare for the airport bus in Lisbon today?", "How much is a day pass for the Berlin U-Bahn today?"])
      assert.equal(await ask(text), "research", text);
    first = "research";
    for (about of ["person", "software", "fiction", "own", "task"]) assert.equal(await ask("How much does the wedding of Lena cost now?"), "answer", about);
    // Not one plain question, or the owner's own: the model's "public" alone never sends it to Research.
    first = "answer"; about = "market";
    for (const text of ["Tell me the price of gold I wrote down for Peter today", "What is the price of gold today, from memory", "What is the price of gold today and email Anna", "Is our museum open tomorrow?", "What does Anna's surgery cost today?", "Is the clinic treating John Miller open tomorrow?", "Is the bank account of John Miller closed now?", "Is mine open now?"]) assert.equal(await ask(text), "answer", text);
    // Nothing else pays for a second question, and work stays work.
    await ask("Explain why the sky is dark at night"); assert.equal(env.asked.length, 1);
    first = "work"; assert.equal(await ask("Put today's opening hours on the page"), "work"); assert.equal(env.asked.length, 1);
    // An explicit search is never talked down to an answer.
    first = "research"; about = "own";
    for (const text of ["Find independent articles on ticket fees today", "What are analysts saying about closing prices on Wall Street today?", "What open models are the best now?"]) assert.equal(await ask(text), "research", text);
    // Without a usable second reply the first one counts.
    first = "research"; about = "nonsense"; assert.equal(await ask("Is the Uffizi Gallery open tomorrow?"), "research");
  } finally { env.close(); }
});

test("private and mixed price or hours questions stay local even if both model votes say public", async () => {
  let needs = "research";
  const env = await ollama(body => JSON.stringify(body.format.properties.about ? { about: "business" } : { needs }));
  const ask = async (text: string, before: typeof shop | null = null) =>
    (await decideNeed({ text, before, base: env.base, model: "m", context: null, signal })).needs;
  try {
    for (const text of [
      "Is the key store closed now?", "Is the password vault open today?",
      "Is my bank account closed now?", "What is the cost of Leila's surgery today?",
      "What is the price of gold today and email Anna Miller the total",
      "Check whether the Tate Modern is open tonight and book two seats",
      "Is the museum open today? Then send the hours to Chris.",
      "What is the price of gold today, no web search please",
      "Is the account with the pharmacy closed now?",
    ]) assert.equal(await ask(text), "answer", text);
    assert.equal(await ask("Is our museum open this afternoon?", shop), "answer");
    assert.equal(await ask("What are the opening hours of the Prado Museum tomorrow?"), "research");
    assert.equal(await ask("Is the furniture store open now?"), "research");
    needs = "work";
    assert.equal(await ask("Check today's prices and save the result to my file."), "work");
  } finally { env.close(); }
});

test("a search the owner asks for stays Research, whatever words it holds", async () => {
  const env = await ollama(body => JSON.stringify(body.format.properties.about ? { about: "business" } : { needs: "research" }));
  const ask = async (text: string) => (await decideNeed({ text, before: null, base: env.base, model: "m", context: null, signal })).needs;
  try {
    for (const text of [
      "Research the electric cars on sale today and compare their prices",
      "Compare the best budget phones available right now with their prices and cite sources",
      "Find sources on how hotel prices are changing now and what drives their costs",
      "Compare the prices of password managers available today",
      "Research which cloud servers are cheapest today and compare prices with sources",
      "Write a thorough report on open source game engines and the games built with them today, with sources",
      "What do analysts say about house prices and mortgage rates now? Cite sources.",
      "Research the open positions in the AI job market today, with sources",
      "Research the price of gold today and write a short report",
      "Compare hotel prices in Rome today and send me a summary",
      "What are the local bus fares in Lisbon today?",
      "How much are movie tickets at AMC in New York today?",
      "What are the prices of video games on Steam now?",
    ]) assert.equal(await ask(text), "research", text);
    for (const text of ["Find the price of gold today and email Anna Miller the total", "Compare gold prices today from memory"])
      assert.equal(await ask(text), "answer", text);
  } finally { env.close(); }
});
