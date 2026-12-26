import assert from "node:assert/strict";
import test from "node:test";
import { looksSecret } from "./intelligence.ts";
import { safeError } from "./failure.server.ts";
import { checkFile, codeClues, copiedEntry, joinReply, missingReferences, parseOutput, readJson } from "./goal-run.server.ts";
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

test("what is found and what is hidden stays the same", async () => {
  for (const text of ["... rest of the file", "  // … (the remaining code)", "/*\n ... existing styles", "<!-- ... same as before", "a\n\n\n# ... other steps"])
    assert.match((await checkFile("a.md", text)).join(), /placeholder/, text);
  for (const text of ["And so on ... the rest is easy", "a.b.c", "The rest"]) assert.deepEqual(await checkFile("a.md", text), [], text);
  assert.deepEqual(missingReferences(new Map([["a.js", '\n\n  import { b } from "./b.js";']])), ["a.js loads ./b.js, which does not exist."]);
  assert.equal(await checkFile("a.js", '\n\n  import b from "./b.js";\nb();').then((found) => found.length), 0, "a module is read as one");
  assert.deepEqual(parseOutput("=== EDIT: a.js ===\n\n  ** FIND **\nx\n=== END ===\n").unread, ["a.js"]);
  assert.deepEqual(parseOutput("=== FILE:   my page.html   ===\nhello\n=== END FILE ===\n=== NOTES ===\nDone.\n=== END ===\n"), { files: [{ path: "my page.html", content: "hello\n" }], edits: [], notes: "Done.", open: false });
  assert.deepEqual(parseOutput("=== FILE:   ===\nx\n=== END ===\n=== FILE: \ta.js ===\ny\n=== END ===\n").files, [{ path: "", content: "x\n" }, { path: "a.js", content: "y\n" }]);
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
