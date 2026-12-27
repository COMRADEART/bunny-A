import assert from "node:assert/strict";
import test from "node:test";
import { looksSecret } from "./intelligence.ts";
import { safeError } from "./failure.server.ts";
import { addedTwice, checkFile, codeClues, copiedEntry, joinReply, lostEntries, missingReferences, parseOutput, readJson, withoutRepeats } from "./goal-run.server.ts";
import { redactDiagnosticString } from "./ma4/diagnostics-feedback.ts";
import { sanitizeNotificationText } from "./ma4/native-notifications.ts";
import { sanitize } from "./ma4/proactive.ts";
import { repeats } from "./ollama-local.server.ts";
import { scanFiles } from "./security-rules.ts";
import { deterministicPlan } from "../bunny-missions/planner.server.ts";

/**
 * Bunny works on one thing at a time: while a search pattern is stuck in a text, no chat, no Stop and no approval gets
 * through. Each text here took seconds or minutes before, and takes a few milliseconds now.
 */
const uneven = (lines: number) => { let seed = 1; return Array.from({ length: lines }, () => ((seed = (seed * 48_271) % 2_147_483_647) % 2 ? "\n\n" : "\n \n")).join(""); };
const quick = async (what: string, work: () => unknown) => {
  const from = performance.now();
  await work();
  const took = performance.now() - from;
  assert.ok(took < 1_000, `${what} took ${Math.round(took)} ms`);
};

test("a long stretch of blank space in the work of a model does not freeze Bunny", async () => {
  const blank = uneven(60_000), spaces = " ".repeat(100_000);
  await quick("checking a file", () => checkFile("a.md", `# Title${blank}end`));
  await quick("checking a script", () => checkFile("a.js", `a();${blank}b()`));
  await quick("checking a file with other line ends", () => checkFile("a.js", `a();${"\u2028".repeat(100_000)}b()`));
  await quick("looking for files that are missing", () => missingReferences(new Map([["a.js", `a();${blank}b()`]])));
  await quick("looking for entries that are there twice", () => copiedEntry("", `a${blank}b`));
  for (const end of ["\r", "\u2028"]) {
    await quick("looking for entries between other line ends", () => copiedEntry("", `a${end.repeat(100_000)}b`));
    await quick("looking for missing files between other line ends", () => missingReferences(new Map([["a.js", `a();${end.repeat(100_000)}b()`]])));
    await quick("reading a change with other line ends", () => parseOutput(`=== EDIT: a.js ===\n${end.repeat(100_000)}x\n=== END ===\n`));
  }
  await quick("looking for an entry with space behind it", () => copiedEntry("", `{${"x".repeat(60)}}${spaces}x`));
  await quick("reading a reply", () => parseOutput(`=== EDIT: a.js ===\n${blank}x\n=== END ===\n`));
  for (const start of ["=== FILE:", "=== FILE: a.js", "=== NOTES", "=== FILE: a.js ===\nx\n=== END"]) {
    await quick(`reading a reply with "${start}" and only space after it`, () => parseOutput(start + spaces));
    await quick(`joining a reply with "${start}" and only space after it`, () => joinReply(`=== FILE: a.js ===\nx\n${start}${spaces}`, `=== FILE: b.js ===\n${start}${spaces}`));
  }
  await quick("reading an answer in JSON", () => assert.throws(() => readJson(`{"a":${spaces}`)));
  await quick("reading the names in a script", () => codeClues(new Map([["a.js", `go();${spaces}+ stop()`]])));
  for (const start of ["a:", "const ", ";"]) await quick(`looking for weak places behind "${start}"`, () => scanFiles(new Map([["a.js", `${start}${" ".repeat(1_900)}x\n`.repeat(400)]])));
});

test("a file of numbers or a word without an end does not freeze Bunny", async () => {
  const word = "abc.def-".repeat(25_000);
  await quick("reading a script", () => codeClues(new Map([["a.js", `x = "a"; y = ${"1234567890".repeat(15_000)};`]])));
  await quick("hiding secrets in five errors", () => { for (let i = 0; i < 5; i++) safeError(new Error("token".repeat(2_000))); });
  await quick("hiding addresses in a report", () => redactDiagnosticString(word));
  await quick("hiding addresses in a notification", () => sanitizeNotificationText(word));
  await quick("looking for a secret", () => looksSecret(word));
  await quick("looking for a token", () => looksSecret("eyJ-".repeat(50_000)));
  await quick("hiding a token in a report", () => redactDiagnosticString(`${"eyJ-".repeat(50_000)}.${"a".repeat(12)}.${"-".repeat(12)}`));
  await quick("cleaning a notification", () => sanitize(`a${"\n".repeat(200_000)}b`));
  await quick("planning", () => deterministicPlan(`Table:${" ".repeat(100_000)}x`));
});

/** 100,000 signs of lines that differ, so that nothing stops the model that writes them. */
const many = (line: (i: number) => string, size = 100_000) => { let text = ""; for (let i = 0; text.length < size; i++) text += line(i); return text; };

test("changes and lists that never end do not freeze Bunny", async () => {
  const open = many((i) => `{ name: "n${i}", hp: ${i},\n`);
  for (const [what, text] of [["entries without an end", open], ["entries inside each other", open + "}".repeat(4_000)], ["brackets without an end", `{ name: "a", b: ${"[".repeat(100_000)}\n`], ["a string without an end", `"${'\\"'.repeat(50_000)}`], ["an entry with a string without an end", `{ name: "a", b: "${'\\"'.repeat(50_000)}`], ["comments without an end in an entry", `{ name: "a", ${"/* ".repeat(60_000)}\n`], ["entries that each open a comment", many(() => `{name:"a",/*\n`)], ["entries with a word in an open comment", many((i) => `{ name: "n${i}", hp: 1, /* a\n`)], ["space behind an entry", `{ name: "a", b: 1 }${" ".repeat(100_000)}x`]] as const) {
    await quick(`looking for repeated names in ${what}`, () => addedTwice(text, text));
    await quick(`taking out what repeats in ${what}`, () => withoutRepeats(text, `${text}\n${text}`));
    await quick(`looking for lost entries in ${what}`, () => lostEntries(text, text.slice(0, 50_000), "Add more"));
    await quick(`reading a script with ${what}`, () => codeClues(new Map([["a.js", text]])));
  }
  for (const [what, text] of [["without an end", many((i) => `<<<<<<< FIND\nx${i}\n=======\ny${i}\n`)], ["without a middle", `${many((i) => `<<<<<<< FIND\nx${i}\n`)}>>>>>>> REPLACE\n`], ["of the other kind", many((i) => `--- FIND ---\nx${i}\n`)]] as const)
    await quick(`reading changes ${what}`, () => parseOutput(`=== EDIT: a.js ===\n${text}=== END ===\n`));
});

test("a long script with many names is read quickly", () => {
  for (const line of [(i: number) => `key${i}: ${i},\n`, (i: number) => `a.r${i} + b;\n`, (i: number) => `function f${i}() {}\n`]) {
    const text = many(line, 300_000), from = performance.now();
    assert.match(codeClues(new Map([["a.js", text]])).join(), /never/);
    const took = performance.now() - from;
    assert.ok(took < 1_000, `${text.slice(0, 12)} took ${Math.round(took)} ms`);
  }
});

test("what is found and what is hidden stays the same", async () => {
  for (const text of ["... rest of the file", "  // … (the remaining code)", "/*\n ... existing styles", "<!-- ... same as before", "a\n\n\n# ... other steps"])
    assert.match((await checkFile("a.md", text)).join(), /placeholder/, text);
  for (const text of ["And so on ... the rest is easy", "a.b.c", "The rest"]) assert.deepEqual(await checkFile("a.md", text), [], text);
  assert.deepEqual(missingReferences(new Map([["a.js", '\n\n  import { b } from "./b.js";']])), ["a.js loads ./b.js, which does not exist."]);
  assert.equal(await checkFile("a.js", '\n\n  import b from "./b.js";\nb();').then((found) => found.length), 0, "a module is read as one");
  assert.deepEqual(parseOutput("=== EDIT: a.js ===\n\n  ** FIND **\nx\n=== END ===\n").unread, ["a.js"]);
  assert.deepEqual(parseOutput("=== FILE:   my page.html   ===\nhello\n=== END FILE ===\n=== NOTES ===\nDone.\n=== END ===\n"), { files: [{ path: "my page.html", content: "hello\n" }], edits: [], notes: "Done.", open: false });
  assert.deepEqual(parseOutput("=== FILE:   ===\nx\n=== END ===\n=== FILE: \ta.js ===\ny\n=== END ===\n").files, [{ path: "", content: "x\n" }, { path: "a.js", content: "y\n" }]);
  assert.deepEqual(parseOutput("=== EDIT:   ===\n--- FIND ---\na\n--- REPLACE ---\nb\n--- END ---\n=== END ===\n").edits, [{ path: "", find: "a", replace: "b" }]);
  const git = "<<<<<<< FIND\none\n=======\n1\n>>>>>>> REPLACE\ntext\n<<<<<<< FIND  \ntwo\n<<<<<<< FIND\n=======\t\n>>>>>>> REPLACE\n<<<<<<< FIND\n=======\nthree\n=======\n3>>>>>>> REPLACE\n<<<<<<< FIND\nin\n=======\n<<<<<<< FIND\nit\n=======\n0\n>>>>>>> REPLACE\n<<<<<<< FIND\nfour\n=======\n4\n";
  assert.deepEqual(parseOutput(`=== EDIT: a.js ===\n${git}=== END ===\n`).edits.map((edit) => [edit.find, edit.replace]), [["one", "1"], ["two\n<<<<<<< FIND", ""], ["=======\nthree", "3"], ["in", "<<<<<<< FIND\nit\n=======\n0"]]);
  assert.deepEqual(parseOutput("=== EDIT: a.js ===\n--- FIND ---\none\n--- REPLACE ---\n1\n--- FIND ---\ntwo\n--- REPLACE ---\n--- END ---\n--- FIND ---\nthree\n--- REPLACE ---\n3\n\n=== END ===\n").edits.map((edit) => [edit.find, edit.replace]), [["one", "1"], ["two", ""], ["three", "3\n"]]);
  assert.deepEqual(missingReferences(new Map([["a.js", '\u2028import "./b.js";']])), ["a.js loads ./b.js, which does not exist."]);
  const list = (names: string[], more = "") => `const list = [\n${names.map((name) => `  { name: "${name}", hp: 1, tags: ["a", "b"]${more} },`).join("\n")}\n];\n`, names = ["Ash", "Birch", "Cedar", "Oak"];
  assert.deepEqual(addedTwice(list(names), list([...names, "Oak", "Elm", "Ash"])), ["Oak", "Ash"]);
  assert.deepEqual(addedTwice(list(names, ", x: 4"), list([...names, "Oak"], ", x: 4")), [], "a place may hold the same thing again");
  assert.equal(withoutRepeats(list(names), list([...names, "Oak", "Elm"])), list([...names, "Elm"]));
  assert.equal(withoutRepeats(list(names), list([...names, "Elm"]).replace("];", '  { name: "Oak", hp: 2, tags: [] } , \t\n];')), list([...names, "Elm"]));
  const world = (trees: string[]) => `const world = {\n  trees: [\n${trees.map((name) => `    { name: "${name}", hp: 1 },`).join("\n")}\n  ],\n  x: 4,\n};\n`;
  assert.deepEqual(addedTwice(world(names), world([...names, "Oak"])), ["Oak"], "what stands behind the list belongs to no entry");
  assert.deepEqual(lostEntries(list(names), list(["Ash", "Oak"]), "Add more"), ["Birch", "Cedar"]);
  assert.match(codeClues(new Map([["a.js", 'const say = "a \\"word\\" here"; let q = { speed: 1 };\nfunction lost() { return q.pace; }\nsay;']])).join("\n"), /: \.pace\.[\s\S]*return q\.pace[\s\S]*: speed\.[\s\S]*let q = \{ speed[\s\S]*never called: lost/);
  assert.deepEqual(codeClues(new Map([["a.js", "const q = { speed: 1 };\nconst { speed } = q;\nfunction used() { return speed; }\nused();"]])), []);
  assert.equal(joinReply("=== FILE:   ===\nx\n=== END ===\n=== FILE: b.js ===\ncut", "=== FILE: b.js ===\nnew"), "=== FILE:   ===\nx\n=== END ===\n=== FILE: b.js ===\nnew");
  assert.equal(joinReply("=== FILE: a.js ===\nold\n=== END ===\n=== FILE: b.js ===\nkept\n=== END ===\n=== FILE: c.js ===\ncut", "=== FILE:  a.js  ===\nnew\n=== END ===\n"), "=== FILE: b.js ===\nkept\n=== END ===\n=== FILE:  a.js  ===\nnew\n=== END ===\n");
  for (const text of ['{"a":[1]}', ' \n{"a":[1]}\n', '```json\n{"a":[1]}\n```', '\uFEFF```\n\u00A0{"a":[1]}\u00A0\n```\n']) assert.deepEqual(readJson(text), { a: [1] }, JSON.stringify(text));
  const entry = `{ name: "Tower of the north wind", height: 120, colour: "blue", stone: "granite" }`;
  assert.equal(copiedEntry(`  ${entry},\n`, `  ${entry},\n  ${entry} ,\n\n\t${entry},\r\n`), `${entry},`);
  assert.equal(copiedEntry(`${entry},\n${entry},`, `${entry},\n${entry},`), null);
  assert.match(codeClues(new Map([["a.js", "function go(p) { return items[0].wide + p.w; }\ngo({ w: 1 });"]])).join(), /\]\.wide/);
  for (const [text, kept] of [["my_api-key = abc123", "my_api-key = [redacted]"], ['{"access_token_2":"abc 123","n":1}', '{"access_token_2":[redacted],"n":1}'], ["x.password: 'a b' end", "x.password: [redacted] end"], ["token=secret=abc", "token=[redacted]"]] as const)
    assert.equal(safeError(new Error(text)).message, kept);
  assert.equal(redactDiagnosticString("from a.b+c@mail.example.org to d@e.fr1@g.de."), "from [REDACTED_EMAIL] to [REDACTED_EMAIL][REDACTED_EMAIL].");
  assert.equal(redactDiagnosticString(`to ${"a".repeat(400)}@x.org now`), "to [REDACTED_EMAIL] now");
  assert.equal(sanitizeNotificationText(`to ${"a".repeat(400)}@x.org or b@y.org9c@z.org`), "to [redacted] or [redacted][redacted]");
  for (const text of ["postgres://me:pass@host/db", "see x.mongodb+srv://me:pass@host", `${"password".repeat(20)}postgres://me:pass@host`]) assert.equal(looksSecret(text), true, text);
  assert.equal(looksSecret("https://example.org/a:b"), false);
  const signed = "eyJexample-header.example-payload.example-signature";
  for (const text of [signed, `id=x-${signed}`, `a.${signed} b`]) assert.deepEqual([looksSecret(text), redactDiagnosticString(text)], [true, text.replace(signed, "[REDACTED_JWT]")]);
  assert.equal(looksSecret("eyJexample-header.short.example-signature"), false);
  assert.equal(sanitize("It failed\n\n    at run (a.js:1:2)\n    at next\nTry again"), "It failed Try again");
  assert.equal(sanitize("It failed\r\n \n\nat run (a.js:1:2)\nTry again"), "It failed Try again", "a trace behind a blank line");
  assert.doesNotMatch(sanitize("Bearer \n at  \n abcdefghijkl0123456789"), /abcdefghijkl/);
  assert.equal(sanitize("We met\nat home  or  not"), "We met at home or not");
  assert.equal(deterministicPlan("run the tests ,  and then  run the build")?.length, deterministicPlan("run the tests and run the build")?.length);
});

test("a model that prints blank space without an end is stopped, also when the lines differ", () => {
  assert.equal(repeats(`# Title\n${uneven(3_000)}`), true);
  assert.equal(repeats(`# Title\n${uneven(3_000)}and then it went on`), false);
  assert.equal(repeats(`# Title\n${uneven(200)}`), false, "a little space is nothing");
});

test("in a JSON file too, entries with a place may repeat a name, and others may not", () => {
  const list = (names: string[], more = {}) => `[\n${names.map((name) => `  ${JSON.stringify({ name, text: 'a "tall" one: x', ...more, hp: 1 })}`).join(",\n")}\n]\n`, names = ["Ash", "Birch", "Cedar", "Oak"];
  assert.deepEqual(addedTwice(list(names), list([...names, "Oak", "Ash"])), ["Oak", "Ash"]);
  assert.deepEqual(lostEntries(list(names), list(["Ash", "Oak"]), "Add more"), ["Birch", "Cedar"]);
  for (const place of [{ x: 4, y: 2 }, { time: 3 }]) {
    assert.deepEqual(addedTwice(list(names, place), list([...names, "Oak", "Ash"], place)), []);
    assert.deepEqual(lostEntries(list(names, place), list(["Ash", "Oak"], place), "Add more"), []);
    assert.equal(withoutRepeats(list(names, place), list([...names, "Oak"], place)), list([...names, "Oak"], place));
  }
});

test("only the fields of an entry itself count, not those in the lists inside it", () => {
  const recipe = (name: string) => ({ name, serves: 2, steps: [{ use: ["flour", "milk"], time: 5 }, { use: [], time: 9 }], more: { at: [{ x: 1 }], tags: ["a"] } }), names = ["Bread", "Cake", "Pie", "Soup"];
  const script = (value: object) => JSON.stringify(value).replace(/"(\w+)":/g, "$1: ");
  const forms: [string, (names: string[]) => string][] = [
    ["JSON, one line each", (all) => `[\n${all.map((name) => `  ${JSON.stringify(recipe(name))}`).join(",\n")}\n]\n`],
    ["JSON, spread out", (all) => JSON.stringify(all.map(recipe), null, 2)],
    ["a script", (all) => `const list = [\n${all.map((name) => `  ${script(recipe(name))},`).join("\n")}\n];\n`],
  ];
  for (const [form, list] of forms) {
    assert.deepEqual(addedTwice(list(names), list([...names, "Soup", "Pie"])), ["Soup", "Pie"], form);
    assert.deepEqual(lostEntries(list(names), list(["Bread", "Soup"]), "Add more"), ["Cake", "Pie"], form);
  }
  assert.equal(withoutRepeats(forms[2]![1](names), forms[2]![1]([...names, "Soup", "Stew"])), forms[2]![1]([...names, "Stew"]));
  const braces = (all: string[]) => `const list = [\n${all.map((name) => `  { name: "${name}", text: "a { b", hp: 1 },`).join("\n")}\n  { name: "Last", text: "}", hp: 1 },\n];\nconst at = [1, x ? 2 : 3];\n`;
  assert.deepEqual(addedTwice(braces(names), braces([...names, "Pie"])), ["Pie"], "a bracket in a text is no bracket");
  const enemies = (all: string[]) => `const list = [\n${all.map((name) => `  { name: "${name}", text: "a } b", hp: 1, x: 4 },`).join("\n")}\n];\n`;
  assert.deepEqual(addedTwice(enemies(names), enemies([...names, "Pie"])), []);
  const flat = (all: string[]) => `const list = [\n${all.map((name) => `{ name: "${name}", foes: [\n{ name: "Wolf of ${name}", x: 1 },\n], x: 4 },`).join("\n")}\n];\n`;
  assert.deepEqual(addedTwice(flat(names), flat([...names, "Pie"])), [], "a place behind the inner list, without indentation");
  assert.deepEqual(lostEntries('[\n  { name: "Ash" },\n  { name: "Elm" },\n  { name: "Oak", x: 2', '[\n  { name: "Ash" },\n  { name: "Elm" }\n]', "Add more"), [], "an entry that was cut off");
  assert.deepEqual(lostEntries('[\n  { name: "Ash" },\n  { name: "Elm" },\n  { name: "Oak", foes: [1, x: 2', '[\n  { name: "Ash" },\n  { name: "Elm" }\n]', "Add more"), ["Oak"], "one that was cut off in its inner list");
  assert.deepEqual(lostEntries(many((i) => `{ name: "n${i}", x: ${i},\n`), '{ name: "a" }\n', "Add more"), [], "each has a place, also far down in a broken file");
});

test("a bracket in a comment or a condition hides nothing in an entry", () => {
  const names = ["Bread", "Cake", "Pie", "Soup"], list = (all: string[], rest: string) => `const list = [\n${all.map((name) => `  { name: "${name}", ${rest} },`).join("\n")}\n];\n`;
  for (const odd of ["// see [1\n    hp: 1", "// it's {\n    hp: 1", "/* a } or ] */ hp: 1", "/* one\n [ two */\n    hp: 1", 'hp: big ? "{" : "}"', 'hp: 1, "a, x": 3', 'link: "https://a.example/[1", hp: 1', "/* x: */ hp: 1", "link: /^https?:\\/\\//, hp: 1", "all: /\\/*[a-z]/, hp: 1", "hp: 1 /* open"]) {
    assert.deepEqual(addedTwice(list(names, odd), list([...names, "Pie"], odd)), ["Pie"], odd);
    assert.deepEqual(lostEntries(list(names, odd), list(["Bread", "Pie"], odd), "Add more"), ["Cake", "Soup"], odd);
    for (const place of [`${odd}, x: 4`, `${odd}, // here\n    "time": 4`]) {
      assert.deepEqual(addedTwice(list(names, place), list([...names, "Pie"], place)), [], place);
      assert.deepEqual(lostEntries(list(names, place), list(["Bread", "Pie"], place), "Add more"), [], place);
    }
  }
  const wolves = (name: string) => Array.from({ length: 60 }, (_, i) => `{ name: "Wolf ${i} of ${name}", x: ${i} },`).join("\n");
  const areas = (all: string[]) => `const list = [\n${all.map((name) => `{ name: "${name}", foes: [\n${wolves(name)}\n], x: 4 },`).join("\n")}\n];\n`;
  assert.deepEqual(addedTwice(areas(names), areas([...names, "Pie"])), [], "a place behind a long inner list, without indentation");
  const config = (more: string) => `{ "a": 1, /* "a": 2, */ "b": "src/**", /*/ "a": 3 */ "c": 1${more} } /* open "c": 1`;
  assert.deepEqual([addedTwice("{}", config("")), addedTwice("{}", config(', "c": 2'))], [[], ["c"]], "names in comments do not count");
  assert.deepEqual(addedTwice("{}", '{ "a": /\\/*x/, "b": 1, "b": 2 } /* end */'), ["b"], "a pattern begins no comment");
  const draw = ["red", "white", "blue"].map((ink) => `  fill(hit ? "${ink}" : "black");\n  line(big ?\n    "${ink}" : "gray");`).join("\n");
  assert.deepEqual(addedTwice("", `function draw() {\n${draw}\n}\n`), [], "a text chosen by a condition is no name");
});
