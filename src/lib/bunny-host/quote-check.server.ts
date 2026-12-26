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

/** Words, numbers and the signs that change what they say. A minus belongs to its number; scripts without spaces are read sign by sign. */
const PIECES = /(?=[\p{L}\p{M}])[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Thai}]|(?<![\p{L}\p{N}])-\p{N}+(?:[.,]\p{N}+)*|[\p{L}\p{M}\p{N}]+(?:[.,]\p{N}+)*|[%$€£¥₹<>=±]/gu;
const pieces = (text: string): string[] => text
  .replace(/(?<=[\p{L}\p{P}])[¹²³⁰⁴-⁹]+/gu, "") // the small number of a footnote
  .replace(/\[\s*(?:\d{1,3}|[a-z]|citation needed)\s*\]/giu, " ")
  .normalize("NFKC").replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, "").replace(/[‐‑‒–—−]/g, "-").toLowerCase()
  .match(PIECES) ?? [];

/** Shorter than this stands on any page. */
const FEWEST = 4;
/** Pieces of a quote joined by "…" have to stand this close together, or they are not one statement. */
const APART = 120;

export function findQuote(page: string, quote: string): boolean {
  const parts = quote.split(/\[\s*(?:…|\.{3})\s*\]|…|\.{3}/).map(pieces).filter((part) => part.length);
  if (!parts.length || parts.some((part) => part.length < Math.min(FEWEST, 3)) || parts.flat().length < FEWEST || parts.flat().join(" ").length < 15) return false;
  const text = pieces(page);
  const next = (part: readonly string[], from: number, until: number) => {
    for (let at = from; at <= Math.min(until, text.length - part.length); at++) if (part.every((piece, i) => text[at + i] === piece)) return at;
    return -1;
  };
  for (let start = next(parts[0]!, 0, Infinity); start >= 0; start = next(parts[0]!, start + 1, Infinity)) {
    let end = start + parts[0]!.length;
    if (parts.slice(1).every((part) => { const at = next(part, end, end + APART); end = at + part.length; return at >= 0; })) return true;
  }
  return false;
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
    done(`${text}\n\n${text.replace(/(?<=\p{L})[-\u00AD\u2010]\n(?=\p{Ll})/gu, "")}`);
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
      const page = await (await browser().ensure()).newPage();
      const stop = () => void page.close().catch(() => undefined);
      signal.addEventListener("abort", stop, { once: true });
      const saved = page.waitForEvent("download", { timeout: 25_000 }).catch(() => null);
      try {
        const answer = await page.goto(address, { waitUntil: "domcontentloaded", timeout: 20_000 }).catch((error: unknown) => { if (/Download is starting/.test(String(error))) return "file" as const; throw error; });
        if (answer === "file") return { title: "", text: await fileText(await saved, signal) };
        if (answer && REFUSED.includes(answer.status())) throw new Error("The website does not let programs read it.");
        if (answer && answer.status() >= 400) throw new Error(`The page answered ${answer.status()}.`);
        await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
        const text = await page.evaluate((most) => (document.body?.innerText ?? "").slice(0, most), MOST);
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
