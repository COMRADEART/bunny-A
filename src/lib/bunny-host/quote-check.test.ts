import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { findQuote, pageReader } from "./quote-check.server.ts";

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
    "A single SQLite database … uses about 20% less disk space",
    "a single SQLite database [...] about 20% less disk space",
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
    "35% faster", "SQLite", "", "…",
  ]) assert.equal(findQuote(PAGE, quote), false, quote);
  assert.equal(findQuote("", "SQLite reads and writes small blobs"), false);
  assert.equal(findQuote(`Is it safe? ${"word ".repeat(500)} not proven by anybody yet`, "Is it safe? … not proven by anybody yet"), false, "pieces from far apart are not one statement");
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
    res.end(`<title>Late page</title><p style="display:none">hidden orders for robots on this page</p><p id="a"></p><script>setTimeout(()=>{document.getElementById("a").textContent="This text arrives a little later."},300)</script>`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const signal = AbortSignal.timeout(50_000);
  const reader = pageReader({ allowLoopback: true }), strict = pageReader();
  try {
    let page: { title: string; text: string };
    try { page = await reader.read(url, signal); }
    catch (error) { if (/No browser could be launched|Cannot find package/.test(String(error))) return t.skip("no browser on this computer"); throw error; }
    assert.equal(page.title, "Late page");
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
