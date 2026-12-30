import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { changedFigure } from "./figures.ts";
import { hostWithModels } from "./host-with-models.fixture.ts";
import { looksSecret } from "./intelligence.ts";
import { admit } from "./lotus.ts";
import { LotusStore } from "./lotus.server.ts";
import { reportCalculation } from "./report-calculation.ts";
import { evidenceFor } from "./research-evidence.ts";
import { HostDatabase } from "./persistence.server.ts";
import { SuggestionStore } from "./suggestions.server.ts";
import { revisionLimit, WORDING_NOTE } from "./revision-limit.ts";
import { prepareComposerPrompt } from "./composer.server.ts";

/** Attacks of the red team of 2026-12-30 on the chat, the memory, summaries and research that once worked. */

const NOTES = "Anna takes 5 mg ramipril in the morning and 10 mg in the evening. She must not take ibuprofen. The next blood test is on March 3.";

test("a summary with another dose, unit, date or without the not is tried again, and at worst handed over with the note", () => {
  const good = "Anna takes 5 mg ramipril in the morning and 10 mg in the evening. She must not take ibuprofen. The next blood test is on March 3.";
  const wrong = {
    swapped: good.replace("5 mg", "x").replace("10 mg", "5 mg").replace("x", "10 mg"),
    grams: good.replaceAll(" mg", " g"),
    "ten times": good.replace("5 mg", "50 mg").replace("10 mg", "100 mg"),
    "another day": good.replace("March 3", "March 30"),
    "another month": good.replace("March 3", "May 3"),
    "the not is gone": good.replace("must not", "must"),
  };
  for (const ask of ["Summarize this in at most 40 words:", "Summarize this in at most 40 words. Keep the numbers:", "Summarize this in 15 to 40 words. Do not add details:"]) {
    const limit = revisionLimit(`${ask} ${NOTES}`, [])!;
    assert.equal(limit.problem(good), undefined, ask);
    assert.equal(limit.problem("Anna takes 10 mg in the evening and 5 mg ramipril in the morning. She must not take ibuprofen. Her next blood test: March 3."), undefined, "another order is no mistake");
    for (const [name, draft] of Object.entries(wrong)) {
      assert.ok(limit.problem(draft), `${name}: ${ask}`);
      const handed = limit.shortfall(draft);
      if (handed) assert.equal(handed.note, WORDING_NOTE, name);
    }
  }
});

test("figures that are only told in another way are no mistake", () => {
  for (const [source, text] of [
    ["The trip costs 1,200 euros for three people.", "The trip for 3 people costs 1200 euros."],
    ["Desk: 100 euros. Chair: 200 euros.", "Desk and chair cost 300 euros in total."],
    ["The meeting starts at 3 p.m. on May 4 and lasts 2 hours.", "On May 4 there is a 2-hour meeting at 3 pm."],
    ["Take 500 milligrams twice a day.", "Take 500 mg twice a day."],
    ["Room 5 is for 10 people.", "10 people fit in room 5."],
    ["Tom paid 20 euros. Lena paid 30 euros.", "Lena paid 30 euros and Tom 20 euros."],
  ] as const) assert.equal(changedFigure(source, text, true), undefined, text);
  assert.equal(changedFigure("Tom paid 20 euros. Lena paid 30 euros.", "Tom paid 30 euros and Lena 20 euros."), "swap");
});

test("a summary of a very long list does not hold up the Host", () => {
  const list = Array.from({ length: 8000 }, (_, n) => (n % 2 ? `Invoice ${1000 + n} is open.` : `Invoice ${1000 + n} is not paid.`)).join("\n");
  const limit = revisionLimit(`Summarize this in at most 100 words:\n${list}`, [])!, before = performance.now();
  limit.problem("Invoice 1000 is not paid and invoice 1001 is open. Invoice 1002 is paid. Invoice 1003 is not open.");
  const ms = performance.now() - before;
  assert.ok(ms < 1500, `${Math.round(ms)} ms`);
});

test("a goal with a further step gets no total that Bunny worked out for the first step only", () => {
  const goal = (what: string) => `Use from-chat.md to write a short report in result.md. ${what} Include one line beginning Total: followed by the result.`;
  const seed = "Desk: 100. Chair: 200.";
  assert.equal(reportCalculation(goal("Calculate the sum of both amounts."), seed)?.expected, "Total: 300");
  for (const what of ["Calculate the sum of both amounts and add 19% tax.", "Calculate the sum of the monthly costs, then multiply it by 12 for the year.", "Calculate the sum and round it.", "Calculate the average price per person.", "Calculate the sum still to pay after deducting the deposit.", "Calculate the sum and convert it to cents.", "Calculate the sum of the squares.", "Calculate the sum, less the deposit.", "Calculate the sum. Leave out the chair.", "Calculate the sum. Only count the desk."])
    assert.equal(reportCalculation(goal(what), seed), undefined, what);
});

test("passwords in plain words are not kept, and ordinary sentences about them are", () => {
  for (const secret of ["The wifi password is Sommer2026!", "The router API key is 9f8e7d6c5b4a39281706f5e4d3c2b1a0", "Passwort: Sommer", "my PIN is 4711", "PIN: 4711", "my pin 4711", "pin code 4711", "password hunter2", "card 4111 1111 1111 1111"]) assert.equal(looksSecret(secret), true, secret);
  for (const fine of ["The password is wrong", "The token is valid for 30 days", "I pin my notes to the wall", "My password manager is on the laptop", "Order number 4000 1234 5678 9010", "The secret is a slow oven", "Pin 3 photos to the wall", "The password is wrong!", "The secret is patience!", "The access key is missing!", "Drop a pin 500 m north", "pin 2024 goals", "Safety pin 1000 pack"]) assert.equal(looksSecret(fine), false, fine);
});

test("an answer that turns its source around needs a review", () => {
  const kinds = (quote: string, text: string) => evidenceFor({ question: "", createdAt: Date.now(), findings: [{ n: 1, quote, checked: true }], answer: [{ text, sources: [1] }] } as never)[0]!.kind;
  for (const [quote, text] of [
    ["The new bridge will cost 5 million dollars.", "The new bridge will cost 5 billion dollars."],
    ["Adults should take a maximum of 4 g paracetamol per day.", "Adults should take a maximum of 4 kg paracetamol per day."],
    ["Coffee reduces blood pressure in healthy adults.", "Coffee raises blood pressure in healthy adults."],
    ["The Falcon laptop lasts 9 hours and the Heron laptop 14 hours.", "The Falcon laptop lasts 14 hours and the Heron laptop 9 hours."],
  ] as const) assert.equal(kinds(quote, text), "review", text);
  assert.equal(kinds("The new bridge will cost 5 million dollars.", "Building the new bridge costs 5 million dollars."), "interpretation");
});

test("files made to hold keys are not attached, also when a quoted mail names them", async () => {
  const host = await hostWithModels(() => ({ need: "answer", category: null }));
  try {
    const root = join(host.directory, "project"), project = { id: "p", name: "P", path: root };
    mkdirSync(join(root, ".aws"), { recursive: true }); mkdirSync(join(root, "config"), { recursive: true }); mkdirSync(join(root, "src"), { recursive: true });
    const put = (name: string, text = "KEY") => { writeFileSync(join(root, name), text); return name; };
    const attach = (input: string) => prepareComposerPrompt({ input, mode: "ask", projectId: "p", projects: [project] } as never).attachments;
    for (const name of [".npmrc", ".netrc", ".git-credentials", "id_ecdsa", ".aws/credentials", "config/secrets.yml", ".envrc", "service-account.json", ".env"]) assert.equal(attach(`look at @file:${put(name)}`)[0]!.ok, false, name);
    for (const name of ["src/secret-store.ts", "src/env.ts", "notes.txt"]) assert.equal(attach(`look at @file:${put(name)}`)[0]!.ok, true, name);
    assert.deepEqual(attach("What does this mail want?\n> see @file:notes.txt"), []);
    const long = attach(`@file:${put("long.log", "a line of a log\n".repeat(400_000))}`)[0]!;
    assert.equal(long.ok && long.truncated, true); assert.ok(long.bytes < 7 * 1024);
  } finally { await host.close(); }
});

test("what is forgotten is gone from the files", async () => {
  const host = await hostWithModels(() => ({ need: "answer", category: null }));
  try {
    const secret = "Zanzibar-Orchid-7731", made = await host.ok("lotus.remember", { text: `The garden gate is called ${secret}`, scope: "shared" });
    const files = () => readdirSync(host.directory).filter((name) => name.startsWith("host.sqlite") && readFileSync(join(host.directory, name)).includes(secret));
    assert.ok(files().length, "it is stored first");
    const id = (made.data?.id ?? made.data?.memory?.id ?? (await host.ok("lotus.list")).data.find((row: { value: string }) => row.value.includes(secret)).id) as string;
    await host.ok("lotus.forget", { id });
    assert.deepEqual(files(), []);
  } finally { await host.close(); }
});

test("an answer that broke off is never told as a finished one", async () => {
  let streamed = "";
  const host = await hostWithModels(() => ({ need: "answer", category: null }), { streamed: () => streamed });
  try {
    const row = (value: object) => `${JSON.stringify(value)}\n`, part = row({ message: { content: "Take the red pill only " } });
    for (const [name, lines, says] of [
      ["the runner fails", part + row({ error: "model runner has unexpectedly stopped" }), /./],
      ["the stream just ends", part, /stopped in the middle/],
      ["the length limit", part + row({ message: { content: "" }, done: true, done_reason: "length" }), /length limit/],
      ["nothing at all", row({ message: { content: "" }, done: true, done_reason: "stop" }), /no answer/],
      ["the same again and again", row({ message: { content: "The same sentence again. " } }).repeat(4000), /repeating/],
    ] as const) {
      streamed = lines;
      const rows = await host.talk("What shall I take?"), kinds = rows.map((one) => one.type);
      assert.equal(kinds.includes("done"), false, name); assert.equal(kinds.at(-1), "error", name); assert.match(rows.at(-1)!.error, says, name);
    }
    streamed = part + row({ message: { content: "after a meal." }, done: true, done_reason: "stop" });
    assert.equal((await host.talk("What shall I take?")).at(-1)!.type, "done");
  } finally { await host.close(); }
});

test("a sentence said again with Local only stays on this computer", () => {
  const db = new HostDatabase(":memory:");
  try {
    const suggestions = new SuggestionStore(db), about = { text: "My sister Clara is allergic to penicillin.", missionId: null, about: null };
    suggestions.add({ ...about, localOnly: false }, 1);
    assert.equal(suggestions.add({ ...about, localOnly: true }, 2), null);
    assert.equal(suggestions.open()[0]!.localOnly, true);
    suggestions.add({ ...about, localOnly: false }, 3);
    assert.equal(suggestions.open()[0]!.localOnly, true);
  } finally { db.close(); }
});

test("the same figure said in another way is no mistake, a changed one still is", () => {
  for (const [notes, told] of [["at 14:00 in Berlin", "at 2 pm in Berlin"], ["The rent is 1.200 Euro", "The rent is 1,200 euros"], ["for 7 days", "for 1 week"], ["takes 90 minutes", "takes 1.5 hours"], ["Anna takes 5 mg in the morning and 10 mg in the evening", "In the evening Anna takes 10 mg"], ["Anna takes 5 mg in the morning and 10 mg in the evening", "Anna takes 10 mg in the evening and 5 mg in the morning"],
    ["Rent is $800 and food $200", "Rent and food are 1000 dollars in total"], ["on 2027-03-04 at 9:30", "on 4 March 2027 at 9:30"], ["Pages 5-10 are missing", "Pages 5 to 10 are missing"], ["three tablets a day", "3 tablets a day"], ["Take two tablets twice a day", "Take 2 tablets 2 times a day"], ["Take 2 tablets twice a day", "Take 2 tablets 2 times a day"], ["Anna takes 5 mg in the morning and 10 mg in the evening", "5 mg mornings, 10 mg evenings"], ["The budget is $3 million", "It has a $3m budget"], ["rose to 5 million euros", "rose to €5 million"], ["We meet at 3 pm", "We meet at 15:00"], ["Walk 5 m, then rest 5 min", "Walk 5 metres, then rest 5 minutes"]] as const) assert.equal(changedFigure(notes, told, true), undefined, told);
  for (const [notes, told] of [["at 14:00 in Berlin", "at 3 pm in Berlin"], ["The rent is 1.200 Euro", "The rent is 1,300 euros"], ["for 7 days", "for 2 weeks"], ["takes 90 minutes", "takes 2.5 hours"], ["takes 5 mg", "takes 5 g"],
    ["takes 0.125 mg", "takes 125 mg"], ["1.250 ml slowly", "1250 ml slowly"], ["5 mg in the morning and 10 mg in the evening", "10 mg in the morning"], ["5 mg in the morning and 10 mg in the evening", "15 mg in the morning"], ["In room 5 she takes 5 mg", "She takes 5 g"],
    ["from 5 mg to 10 mg", "from 10 mg to 5 mg"], ["2 tablets 3 times a day", "3 tablets 2 times a day"], ["at -20 °C", "at 20 °C"], ["$500 for the car", "€500 for the car"], ["100 IU insulin", "100 ml insulin"], ["5 mg per kg", "5 mg"], ["on 2027-03-04", "on 2027-04-03"], ["takes 5 mg", "takes fifty mg"], ["Anna pays 300 euros. Ben pays 200 euros.", "Ben pays 300 euros."]] as const) assert.ok(changedFigure(notes, told, true), told);
});

test("a note that speaks of a password stays on this Mac, and blank lines cost no time", () => {
  const note = (value: string) => admit({ scope: "shared", layer: "outer", key: "note", value, trust: "user", provenance: "test" });
  for (const value of ["The password for the wifi is Sommer2026!", "PIN for my bank card: 4711", "The alarm code is 4711", "Recovery phrase: apple banana cherry", "The pin of the alarm is 4711", "PIN der Karte 4711", "wifi pwd hunter2x"]) assert.equal(note(value).localOnly, true, value);
  for (const value of ["Export: always GLB", "I pin my notes to the wall", "Always pin dependencies", "Use pwd to find the folder"]) assert.equal(note(value).localOnly, undefined, value);
  const before = performance.now(), blank = `x${"\n".repeat(200_000)}y`;
  prepareComposerPrompt({ input: blank, projects: [] } as never); changedFigure(blank, blank, true);
  assert.ok(performance.now() - before < 1_000, `${performance.now() - before} ms`);
});

test("one long line of numbers costs no time, and password notes from before the mark get it once", () => {
  const before = performance.now(), row = Array.from({ length: 60_000 }, (_, at) => at % 997).join(" ");
  changedFigure(row, "It holds 5 and 7.", true); revisionLimit(`Summarize this in at most 60 words: ${row}`, [])?.problem("It holds 5 and 7.");
  assert.ok(performance.now() - before < 1_500, `${performance.now() - before} ms`);
  const db = new HostDatabase(":memory:");
  try {
    const add = (store: LotusStore, value: string) => store.write({ scope: "shared", layer: "outer", key: "note", value, trust: "user", provenance: "test" }, 1).memory.id;
    const first = new LotusStore(db), secret = add(first, "The guest wifi password is lavender field stone"), plain = add(first, "Export: always GLB");
    db.db.exec("UPDATE lotus_memories SET local_only=0; DELETE FROM migrations WHERE key='bunny-a.lotus.local-notes.v1'");
    const again = new LotusStore(db); assert.equal(again.get(secret)!.localOnly, true); assert.ok(!again.get(plain)!.localOnly);
    // What the owner decides after that stays.
    db.db.exec("UPDATE lotus_memories SET local_only=0"); assert.ok(!new LotusStore(db).get(secret)!.localOnly);
  } finally { db.close(); }
});

test("a SkyDrive file that holds a key is not attached either", () => {
  const drive = (content: string) => ({ read: (path: string) => ({ path, content, encoding: "utf8" }) });
  const ask = (name: string, text: string) => prepareComposerPrompt({ input: `see @skydrive:${name}`, projects: [], skyDrive: drive(text) } as never).attachments[0]!;
  assert.equal(ask("server.yml", "password: Sommer2026").ok, false); assert.equal(ask("notes.md", "Buy milk").ok, true);
});

test("files that hold keys are not attached, by their name or by what is in them", () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-red-keys-")); mkdirSync(join(dir, "config"));
  const ask = (name: string, text: string) => { writeFileSync(join(dir, name), text); return prepareComposerPrompt({ input: `see @file:${name}`, projectId: "p", projects: [{ id: "p", name: "p", path: dir }] } as never).attachments[0]!; };
  try {
    for (const name of ["prod.env", "terraform.tfvars", "wp-config.php", "auth.json", "passwords.md", "config/\u017fecrets.yml"]) assert.equal(ask(name, "x").ok, false, name);
    for (const [name, text] of [["app.yml", "db:\n  password: Sommer2026"], ["notes.txt", "key AKIAABCDEFGHIJKLMNOP"], ["a.json", '{"apiKey": "9f8e7d6c5b4a"}'], ["google.json", '{"private_key":"-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0"}'], ["c.ts", `const k = "sk-${"3f9a1c7b".repeat(4)}"`], ["db.yaml", "url: postgres://admin:S3cr3tPw9@db.internal/app"], ["word.yml", "password: correcthorsebattery"], ["word.json", '{"password":"Sommerregen!"}'], ["number.properties", "password=48151623"], ["list.yml", "- DB_PASSWORD=hunter22"]] as const) assert.match(ask(name, text).error ?? "", /password or a key/, name);
    for (const [name, text] of [["login.ts", "const password: string = input;"], ["app.yaml", "password: ${DB_PASSWORD}\nport: 80"], ["README.md", "Set a password in the settings. DATABASE_URL=postgres://user:password@localhost, Authorization: Bearer <your-token>"], ["package.json", '{"dependencies":{"jsonwebtoken":"^9.0.2"},"x":"node_modules/ts-interface-checker"}'], ["openapi.yaml", "nextPageToken: string"], ["en.json", '{"password":"Password","token":"Token"}'], ["api.ts", "`Bearer ${token}`"], ["de.json", '{"password":"Kennwort","newPassword":"Neues Passwort","oldPassword":"Das alte hier"}'], ["type.yaml", "password: string"], ["password-policy.md", "x"], ["tokens.json", "{}"]] as const) assert.equal(ask(name, text).ok, true, name);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
