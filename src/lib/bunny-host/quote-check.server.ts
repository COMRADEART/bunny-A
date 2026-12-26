import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserCapability } from "../bunny-missions/capabilities/browser.server.ts";
import { safeUrl } from "../bunny-missions/capabilities/browser-network.server.ts";

/**
 * Whether a quote really stands on the page it is said to come from. No model decides this: an agent that invents a source,
 * or changes a number in it, is found out here. See docs/superpowers/specs/2026-12-26-research-with-sources-design.md.
 */

const RAISED = "\u00B9\u00B2\u00B3\u2070\u2074-\u2079\u207A\u207B", DASH = "-\u2010-\u2015\u2212", UNSEEN = "\u00AD\u200B-\u200D\u2060\uFEFF";
/** Numbers of footnotes in brackets; then what carries the meaning: words, numbers and the signs that change them. A minus belongs to its number; scripts without spaces are read sign by sign. */
const PIECES = new RegExp([
  String.raw`\[\s*(?:\d{1,3}|[a-z]|citation needed)\s*\]`,
  String.raw`(?=[\p{L}\p{M}])[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}]`,
  String.raw`(?:(?<![\p{L}\p{N}])[${DASH}](?=\p{Nd}))?[\p{L}\p{M}\p{N}\u2100-\u214F\u3300-\u33FF${RAISED}${UNSEEN}]+(?:[.,]\p{Nd}+)*(?:\^[${DASH}]?\p{Nd}+|[${RAISED}]+)?(?:[+#]{1,2}(?![\p{L}\p{N}]))?`,
  String.raw`[<>\u2264-\u2267\u2A7D\u2A7E]=?|[%\u2030$€£¥₹=±×~\u223C\u2248\u2243\u2245\u2260]`,
].join("|"), "giu");
const ALIKE: Record<string, string> = { "≤": "<=", "≦": "<=", "⩽": "<=", "≥": ">=", "≧": ">=", "⩾": ">=", "∼": "~", "≃": "≈", "≅": "≈" };
const RAISED_END = new RegExp(`[${RAISED}]+$`, "u"), DASHES = new RegExp(`[${DASH}]`, "gu"), HIDDEN = new RegExp(`[${UNSEEN}]`, "gu");

interface Piece { text: string; from: number; to: number }
function pieces(text: string): Piece[] {
  const found: Piece[] = [];
  for (const match of text.matchAll(PIECES)) {
    const from = match.index, to = from + match[0].length;
    if (match[0].startsWith("[")) continue;
    let word = match[0].replace(HIDDEN, "");
    const raised = RAISED_END.exec(word)?.[0] ?? "";
    if (raised) {
      word = word.slice(0, -raised.length);
      // Behind a number or a short word it is an exponent (10⁶, m²); behind a longer word or a sign it is a footnote.
      if (word ? /\p{Nd}$/u.test(word) || word.length <= 3 : !/\p{P}/u.test(text[from - 1] ?? " ")) word += `^${raised}`;
    }
    word = (ALIKE[word] ?? word).normalize("NFKC").replace(DASHES, "-").toLowerCase();
    if (word) found.push({ text: word, from, to });
  }
  return found;
}

/** Shorter than this stands on any page. */
const FEWEST = 4;
/** So far around a quote its sentence is looked for. */
const REACH = 240;
/** Not behind a short word: "Dr.", "vs." and "Fig." end nothing, and a sentence too many does no harm. */
const SENTENCE_END = /(?:(?<!(?<!\p{L})\p{L}{1,3})\.|[!?])["')\]”’»]*(?:\[[^\]\n]{1,20}\])*[\u00B9\u00B2\u00B3\u2070\u2074-\u2079]*(?:\s+(?![\s\p{Ll}\p{N}])|$)|[。！？][」』）]*|\n\s*\n|\n(?!\s*\p{Ll})/gu;

/** The whole sentence in the words of the page. A quote that starts too late can leave out a "not"; its sentence cannot. */
function sentence(page: string, from: number, to: number): string {
  const first = Math.max(0, from - REACH), last = Math.min(page.length, to + REACH);
  const before = [...page.slice(first, from + 1).matchAll(SENTENCE_END)].map((end) => first + end.index + end[0].length).filter((end) => end <= from).at(-1);
  const after = page.slice(to, last + 1).matchAll(SENTENCE_END).next().value;
  let start = before ?? first, end = after ? to + after.index + after[0].length : last, open = "", more = "";
  if (before === undefined && first > 0) { open = "…"; start = Math.min(from, first + Math.max(0, page.slice(first, from).search(/\s/))); }
  if (!after && last < page.length) { more = "…"; const space = page.slice(to, last).search(/\s\S*$/); end = space < 0 ? last : to + space; }
  return `${open}${page.slice(start, end).replace(/\s+/g, " ").trim()}${more}`;
}

const letters = (text: string) => ` ${text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** A page for "no results for …" repeats what its address asks for. */
function inAddress(url: string, quote: string): boolean {
  let now = url;
  for (let i = 0; i < 3; i++) { try { now = decodeURIComponent(now); } catch { break; } }
  return letters(now).includes(letters(quote));
}

/**
 * The sentence of the page in which the quote stands, or null. The quote is one unbroken passage: "does … reduce" would hide
 * the "not" between them. `url` is the address of the page.
 */
export function quoteOnPage(page: string, quote: string, url = ""): string | null {
  const whole = quote.replace(/^[\s\p{Pi}\p{Pf}"'[]*(?:…|\.{3})\]?|\[?(?:…|\.{3})[\s\p{Pi}\p{Pf}"'\]]*$/gu, ""), asked = pieces(whole);
  if (/…|\.{3}/.test(whole) || asked.length < FEWEST || asked.map((piece) => piece.text).join(" ").length < 15 || inAddress(url, quote)) return null;
  const text = pieces(page);
  for (let at = 0; at <= text.length - asked.length; at++)
    if (asked.every((piece, i) => text[at + i]!.text === piece.text)) return sentence(page, text[at]!.from, text[at + asked.length - 1]!.to);
  return null;
}

export interface PageReader { read(url: string, signal: AbortSignal): Promise<{ title: string; text: string }>; close(): Promise<void> }
const MOST = 2_000_000;
const REFUSED = [401, 403, 429, 451];
const LARGEST_PDF = 40_000_000;

const PDF_TEXT = 'ObjC.import("PDFKit"); function run(a) { const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a[0])); return d.isNil() ? "" : ObjC.unwrap(d.string) || ""; }';
/** The text of a PDF, read by the Mac's own PDF reader. The file comes from anywhere, so that process has no network, writes nothing and cannot open the owner's files. */
function pdfText(file: string, signal: AbortSignal): Promise<string> {
  if (process.platform !== "darwin") throw new Error("This is a PDF, and Bunny can read those only on a Mac.");
  const locked = `(version 1)(allow default)(deny network*)(deny file-write*)(deny file-read-data (subpath ${JSON.stringify(realpathSync(homedir()))}))`;
  return new Promise((done, fail) => execFile("/usr/bin/sandbox-exec", ["-p", locked, "/usr/bin/osascript", "-l", "JavaScript", "-e", PDF_TEXT, file], { timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 32_000_000, signal, env: { PATH: "/usr/bin:/bin" } }, (error, out) => {
    const text = String(out ?? "").replace(/\r\n?|[\u2028\u2029]/g, "\n").trim().slice(0, MOST);
    if (error || !text) return fail(new Error(error ? "The PDF could not be opened." : "The PDF has no text, only pictures, or it is damaged."));
    // A hyphen at the end of a line belongs to the word ("state-of-the-art") or only to the line break ("repre-sentation"): both readings count.
    // Its lines only wrap; they are no ends of sentences.
    const flat = (read: string) => read.replace(/(?<!\n)\n(?!\n)/g, " ");
    done(`${flat(text)}\n\n${flat(text.replace(/(?<=\p{L})[-\u00AD\u2010]\n(?=\p{Ll})/gu, ""))}`);
  }));
}

/** Public pages as a visitor sees them, in Bunny's isolated browser with a profile of its own that is gone after `close`. */
export function pageReader(options: { allowLoopback?: boolean } = {}): PageReader {
  let open: { browser: BrowserCapability; folder: string } | null = null;
  const browser = () => {
    if (!open) {
      const folder = mkdtempSync(join(tmpdir(), "bunny-pages-")), profile = join(folder, "browser-profile", "Default");
      // An installed Chrome or Edge shows a PDF in a viewer of its own, where its text cannot be read. Here it is a file, as in the bundled browser.
      mkdirSync(profile, { recursive: true });
      writeFileSync(join(profile, "Preferences"), JSON.stringify({ plugins: { always_open_pdf_externally: true } }));
      open = { folder, browser: new BrowserCapability(folder, { allowLoopback: options.allowLoopback }) };
    }
    return open.browser;
  };
  const fileText = async (download: Awaited<ReturnType<Awaited<ReturnType<BrowserCapability["page"]>>["page"]["waitForEvent"]>> | null, signal: AbortSignal) => {
    if (!download || !open) throw new Error("The file could not be loaded.");
    const file = join(open.folder, `${crypto.randomUUID()}.pdf`), cancel = () => void download.cancel().catch(() => undefined);
    const late = setTimeout(cancel, 20_000);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await download.saveAs(file).catch(() => { throw new Error("The file could not be loaded in time."); });
      if (statSync(file).size > LARGEST_PDF) throw new Error("The file is too large.");
      if (!readFileSync(file).subarray(0, 1_024).includes("%PDF-")) throw new Error("This is neither a web page nor a PDF.");
      return await pdfText(file, signal);
    } finally { clearTimeout(late); signal.removeEventListener("abort", cancel); rmSync(file, { force: true }); }
  };
  return {
    async read(url, signal) {
      signal.throwIfAborted();
      const address = safeUrl(url, options.allowLoopback).toString();
      const started = await browser().ensure();
      signal.throwIfAborted();
      const page = await started.newPage();
      const stop = () => void page.close().catch(() => undefined);
      signal.addEventListener("abort", stop, { once: true });
      const saved = page.waitForEvent("download", { timeout: 25_000 }).catch(() => null);
      try {
        signal.throwIfAborted();
        const answer = await page.goto(address, { waitUntil: "domcontentloaded", timeout: 20_000 }).catch((error: unknown) => { if (/Download is starting/.test(String(error))) return "file" as const; throw error; });
        if (answer === "file") return { title: "", text: await fileText(await saved, signal) };
        if (answer && REFUSED.includes(answer.status())) throw new Error("The website does not let programs read it.");
        if (answer && answer.status() >= 400) throw new Error(`The page answered ${answer.status()}.`);
        await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
        const text = await page.evaluate((most) => {
          // As plain text, 10<sup>6</sup> would read 106.
          for (const small of document.querySelectorAll("sup")) if (/^[-+\u2212]?[\d,\s]{1,12}$/.test(small.textContent ?? "")) small.textContent = small.textContent!.replace(/[-+\u2212\d]/g, (sign) => ({ "-": "\u207B", "\u2212": "\u207B", "+": "\u207A" })[sign] ?? "\u2070\u00B9\u00B2\u00B3\u2074\u2075\u2076\u2077\u2078\u2079"[Number(sign)]!);
          return (document.body?.innerText ?? "").slice(0, most);
        }, MOST);
        return { title: (await page.title()).slice(0, 300), text };
      } catch (error) { signal.throwIfAborted(); throw error; }
      finally { signal.removeEventListener("abort", stop); await page.close().catch(() => undefined); }
    },
    async close() {
      const was = open;
      open = null;
      if (!was) return;
      await was.browser.close().catch(() => undefined);
      rmSync(was.folder, { recursive: true, force: true });
    },
  };
}
