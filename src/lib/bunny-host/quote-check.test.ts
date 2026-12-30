import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { compareQuotes, pageReader } from "./quote-check.server.ts";
import { quoteOnPage, quotesOnPage } from "./quote-compare.ts";

const findQuote = (page: string, quote: string) => quoteOnPage(page, quote) !== null;

const PAGE = `SQLite is faster than the filesystem
SQLite reads and writes small blobs 35% faster¹ than the same blobs can be read from or written to individual files on disk.[12]
Furthermore, a single SQLite database holding 10-kilobyte blobs uses about 20% less disk space. It does “not” cost $5; it costs nothing.
Water froze at −5 °C.`;

test("a quote counts when the page has the same words in the same order", () => {
  for (const quote of [
    "SQLite reads and writes small blobs 35% faster",
    "sqlite reads  and writes\nsmall blobs 35% faster",
    "individual files on disk. Furthermore, a single SQLite database",
    '"a single SQLite database holding 10-kilobyte blobs"',
    "It does \"not\" cost $5",
    "… a single SQLite database holding 10-kilobyte blobs uses about 20% ...",
    "Water froze at -5 °C",
  ]) assert.equal(findQuote(PAGE, quote), true, quote);
});

test("a changed number, word, sign or order does not count, and neither does a scrap", () => {
  for (const quote of [
    "SQLite reads and writes small blobs 53% faster",
    "SQLite reads and writes small blobs 35 faster",
    "It does cost $5; it costs nothing",
    "It does not cost €5",
    "Water froze at 5 °C",
    "writes and reads small blobs 35% faster",
    "uses about 20% less disk space … a single SQLite database",
    "QLite reads and writes small blobs 35% faster",
    "SQLite reads … costs nothing",
    "A single SQLite database … uses about 20% less disk space",
    "35% faster", "SQLite", "", "…",
  ]) assert.equal(findQuote(PAGE, quote), false, quote);
  assert.equal(findQuote("", "SQLite reads and writes small blobs"), false);
  assert.equal(findQuote("The treatment does not reduce the risk of death.", "The treatment does … reduce the risk of death"), false, "what was left out can turn the meaning around");
});

test("signs and small raised numbers that change the meaning count, footnotes do not", () => {
  for (const [page, right, wrong] of [
    ["It is for people aged ≤ 65 with a high risk.", "people aged <= 65 with a high", "people aged ≥ 65 with a high"],
    ["The tank holds 500 m³ of clean water.", "holds 500 m^3 of clean water", "holds 500 m² of clean water"],
    ["We counted 10⁶ cells in every dish.", "We counted 10^6 cells in every", "We counted 106 cells in every"],
    ["A limit of 10⁻⁶ grams was measured.", "limit of 10^-6 grams was measured", "limit of 10⁶ grams was measured"],
    ["It costs ~5 dollars for each month.", "It costs ~5 dollars for each", "It costs 5 dollars for each"],
    ["C++ is faster than Python in this test.", "C++ is faster than Python in", "C# is faster than Python in"],
    ["The new one is 3× faster than before.", "new one is 3× faster than", "new one is 3 faster than"],
    ["Coffee is good for the heart¹ in most studies.²", "good for the heart in most studies", "good for the hearts in most studies"],
  ] as const) {
    assert.equal(findQuote(page, right), true, right);
    assert.equal(findQuote(page, wrong), false, wrong);
  }
});

test("the whole sentence is taken from the page, so that a quote that starts too late cannot hide a word", () => {
  const page = "An earlier study was small. In adults, vs. placebo, the treatment does not reduce the risk of death (Fig. 2).[12] It was safe.\nMore about it";
  assert.equal(quoteOnPage(page, "reduce the risk of death"), "In adults, vs. placebo, the treatment does not reduce the risk of death (Fig. 2).[12]");
  assert.equal(quoteOnPage(page, "AN EARLIER STUDY was small"), "An earlier study was small.", "in the words of the page");
  assert.equal(quoteOnPage("The treatment does not\nreduce the risk of death\nNext heading", "reduce the risk of death"), "The treatment does not reduce the risk of death", "a line that only wraps is no end");
  assert.equal(quoteOnPage("It does not, says Dr. Smith,  reduce the risk of death. More.", "reduce the risk of death"), "It does not, says Dr. Smith, reduce the risk of death.");
  const long = quoteOnPage(`${"many words without an end ".repeat(60)}and then the thing itself stands here ${"and it goes on ".repeat(60)}`, "the thing itself stands here")!;
  assert.ok(long.length < 600 && long.startsWith("…") && long.endsWith("…"), long);
});

test("the sentence is the page's own, with every word and sign it has; only what nobody can see is left out", () => {
  for (const [page, quote, said = page] of [
    ["[Update]: The treatment does not reduce the risk of death.", "reduce the risk of death"],
    ["The drug is <not proven> to reduce the risk of death.", "reduce the risk of death"],
    ["It is `not` true that **this** treatment, see https://a.example/x, reduces the risk of death.", "reduces the risk of death"],
    ["It does n\u200Bot re\u00ADduce \u202Ethe risk\u2066 of death at all.\u{E0041}", "reduce the risk of death", "It does not reduce the risk of death at all."],
  ] as [string, string, string?][]) assert.equal(quoteOnPage(page, quote), said);
});

test("a quote is one passage: what stands far apart on the page is none", () => {
  assert.equal(quoteOnPage(`The treatment does ${"* ".repeat(3_000)} reduce the risk of death.`, "The treatment does reduce the risk"), null);
  assert.equal(quoteOnPage(`The treatment does ${"* ".repeat(3_000)} reduce the risk.\n\nThe treatment does reduce the risk of death.`, "The treatment does reduce the risk"), "The treatment does reduce the risk of death.", "a later place can still be right");
  assert.ok(quoteOnPage(`${"so ".repeat(200)}the treatment *** does *** reduce the risk ${"so ".repeat(200)}`, "the treatment does reduce the risk")!.length < 2_600);
});

test("no page holds Bunny up, whatever it is made of", () => {
  const quotes = Array.from({ length: 32 }, (_, i) => `the treatment does reduce the risk number ${i}`), many = 1_000_000;
  for (const [what, page, asked = quotes] of [
    ["raised numbers", `${"\u00B9".repeat(many)}a`], ["raised numbers in one word after the other", `${"\u00B9".repeat(500)}a `.repeat(many / 500)],
    ["marks on one letter", `a${"\u0301\u0323".repeat(many / 2)}`], ["marks on many letters", `a${"\u0301\u0323".repeat(250)} `.repeat(many / 500)],
    ["one word", "a".repeat(many)], ["hidden signs", `a${"\u200B".repeat(many)}b`], ["brackets", "[".repeat(many)], ["brackets with gaps", `[1${" ".repeat(1_000)}`.repeat(many / 1_000)],
    ["blank lines", "\n ".repeat(many / 2)], ["points", ".".repeat(many)], ["numbers", "1.".repeat(many / 2)], ["dashes", "-1".repeat(many / 2)], ["plus signs", "a+".repeat(many / 2)],
    ["the start of the quote again and again", "so ".repeat(many / 3), Array.from({ length: 32 }, () => `${"so ".repeat(190)}no`)],
  ] as [string, string, string[]?][]) {
    const start = performance.now();
    assert.ok(quotesOnPage(page, asked).every((said) => said === null), what);
    const took = performance.now() - start;
    assert.ok(took < 3_000, `${what}: ${Math.round(took)} ms`);
  }
});

test("pages are compared beside Bunny: it goes on meanwhile, and a comparison that takes too long is ended", { timeout: 60_000 }, async () => {
  const signal = AbortSignal.timeout(50_000), page = `${"word after word stands here. ".repeat(120_000)}The treatment does not reduce the risk of death.`;
  const start = performance.now(); quotesOnPage(page, ["reduce the risk of death", "raise the risk of death"]);
  const inside = performance.now() - start;
  let longest = 0, last = performance.now();
  const beat = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); }, 5);
  try {
    assert.deepEqual(await compareQuotes({ page, url: "https://a.example/", quotes: ["reduce the risk of death", "raise the risk of death"] }, signal), ["The treatment does not reduce the risk of death.", null]);
    assert.ok(longest < inside / 2, `Bunny stood still for ${Math.round(longest)} ms; the comparison itself takes ${Math.round(inside)} ms`);
  } finally { clearInterval(beat); }
  await assert.rejects(compareQuotes({ page, url: "", quotes: ["reduce the risk of death"] }, signal, 1), /took too long/);
  await assert.rejects(compareQuotes({ page, url: "", quotes: ["reduce the risk of death"] }, AbortSignal.abort()), /abort/i);
});

test("a page that only repeats its own address proves nothing", () => {
  const quote = "aspirin cures every known kind of cancer", page = `No results for "${quote}". Try other words.`;
  for (const url of ["https://a.example/search?q=aspirin+cures+every%20known%20kind%20of%20cancer", "https://a.example/find/aspirin-cures-every-known-kind-of-cancer", "https://a.example/#q=aspirin%2520cures%2520every%2520known%2520kind%2520of%2520cancer"])
    assert.equal(quoteOnPage(page, quote, url), null, url);
  assert.notEqual(quoteOnPage(page, quote, "https://a.example/study?id=5"), null);
});

test("a language without spaces between words is checked as well", () => {
  const page = "データベースはオフラインでも動作します。同期は後で行われます。";
  assert.equal(findQuote(page, "オフラインでも動作します"), true);
  assert.equal(findQuote(page, "オフラインでは動作しません"), false);
});

test("Bunny reads the text a visitor sees, in its own browser, without cookies, and never a private address", { timeout: 60_000 }, async (t) => {
  const cookies: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    if (req.url !== "/") { res.writeHead(404); return res.end("gone, and that is the whole page"); }
    cookies.push(req.headers.cookie);
    res.writeHead(200, { "content-type": "text/html", "set-cookie": "seen=1; Max-Age=9999" });
    res.end(`<title>Late page</title><meta property="article:modified_time" content="2026-11-01"><meta property="article:published_time" content="2025-02-03"><p style="display:none">hidden orders for robots on this page</p><p id="a"></p><script>setTimeout(()=>{document.getElementById("a").textContent="This text arrives a little later."},300)</script>`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const signal = AbortSignal.timeout(50_000);
  const reader = pageReader({ allowLoopback: true }), strict = pageReader();
  try {
    let page: { title: string; text: string; published?: string };
    try { page = await reader.read(url, signal); }
    catch (error) { if (/No browser could be launched|Cannot find package/.test(String(error))) return t.skip("no browser on this computer"); throw error; }
    assert.equal(page.title, "Late page");
    assert.equal(page.published, "2025-02-03");
    assert.match(page.text, /This text arrives a little later\./);
    assert.doesNotMatch(page.text, /hidden orders/);
    await reader.close();
    await reader.read(url, signal);
    assert.deepEqual(cookies.filter(Boolean), [], "a cookie of an earlier research was sent");
    await assert.rejects(reader.read(`${url}gone`, signal), /404/);
    await assert.rejects(strict.read(url, signal), /Private or loopback host refused/);
    await assert.rejects(strict.read("file:///etc/hosts", signal), /Only http/);
    await assert.rejects(reader.read(url, AbortSignal.abort()), /abort/i);
  } finally { await reader.close(); await strict.close(); server.closeAllConnections(); server.close(); }
});

test("Stop while the browser is still starting: no page is opened any more", { timeout: 60_000 }, async (t) => {
  let asked = 0;
  const server = createServer((_req, res) => { asked++; res.end("<p>hello</p>"); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const reader = pageReader({ allowLoopback: true }), stop = new AbortController();
  try {
    setTimeout(() => stop.abort(), 5);
    try { await assert.rejects(reader.read(url, stop.signal), /abort/i); }
    catch (error) { if (/No browser could be launched|Cannot find package/.test(String(error))) return t.skip("no browser on this computer"); throw error; }
    assert.equal(asked, 0);
  } finally { await reader.close(); server.closeAllConnections(); server.close(); }
});

test("a small raised number on a page is told apart from an ordinary one", { timeout: 60_000 }, async (t) => {
  const server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end("<p>We counted 10<sup>6</sup> cells in every dish<sup><a href='#1'>1</a></sup> of the first group.</p>"); });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const reader = pageReader({ allowLoopback: true });
  try {
    let text: string;
    try { ({ text } = await reader.read(`http://127.0.0.1:${(server.address() as { port: number }).port}/`, AbortSignal.timeout(50_000))); }
    catch (error) { if (/No browser could be launched|Cannot find package/.test(String(error))) return t.skip("no browser on this computer"); throw error; }
    assert.equal(findQuote(text, "10⁶ cells in every dish of the first group"), true, text);
    assert.equal(findQuote(text, "counted 106 cells in every dish"), false, text);
  } finally { await reader.close(); server.closeAllConnections(); server.close(); }
});

/** The smallest file that is a real PDF, one line of text under the other. */
const pdf = (lines: readonly string[]) => {
  const drawn = `BT /F1 12 Tf 72 720 Td ${lines.map((line) => `(${line}) Tj 0 -14 Td`).join(" ")} ET`;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>", "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>", `<</Length ${drawn.length}>>stream\n${drawn}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let file = "%PDF-1.4\n";
  const at = objects.map((object, i) => { const start = file.length; file += `${i + 1} 0 obj${object}endobj\n`; return start; });
  return `${file}xref\n0 6\n0000000000 65535 f \n${at.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${file.length}\n%%EOF`;
};

test("a PDF is read as well, other files are not, and a website that refuses programs is said to", { timeout: 60_000 }, async (t) => {
  const files: Record<string, [string, string]> = {
    "/study.pdf": ["application/pdf", pdf(["Water boils at 100 degrees at sea level, and this repre-", "sentation is a state-of-", "the-art example."])],
    "/tool.zip": ["application/zip", "PK not a page"],
    "/broken.pdf": ["application/pdf", "%PDF-1.4 and nothing else"],
  };
  const server = createServer((req, res) => {
    const file = files[req.url!];
    res.writeHead(file ? 200 : 403, { "content-type": file?.[0] ?? "text/html" });
    res.end(file?.[1] ?? "no robots");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const site = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const signal = AbortSignal.timeout(50_000), reader = pageReader({ allowLoopback: true });
  try {
    try { await assert.rejects(reader.read(`${site}/refused`, signal), /does not let programs read it/); }
    catch (error) { if (/No browser could be launched|Cannot find package/.test(String(error))) return t.skip("no browser on this computer"); throw error; }
    await assert.rejects(reader.read(`${site}/tool.zip`, signal), /neither a web page nor a PDF/);
    if (process.platform !== "darwin") return void await assert.rejects(reader.read(`${site}/study.pdf`, signal), /only on a Mac/);
    const { text } = await reader.read(`${site}/study.pdf`, signal);
    assert.equal(findQuote(text, "Water boils at 100 degrees at sea level"), true, text);
    assert.equal(findQuote(text, "and this representation is a"), true, "a word that is broken at the end of a line");
    assert.equal(findQuote(text, "is a state-of-the-art example"), true, "a hyphen of its own at the end of a line");
    assert.equal(findQuote(text, "Water boils at 90 degrees at sea level"), false);
    await assert.rejects(reader.read(`${site}/broken.pdf`, signal), /PDF has no text/);
  } finally { await reader.close(); server.closeAllConnections(); server.close(); }
});
