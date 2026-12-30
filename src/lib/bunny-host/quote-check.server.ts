import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { BrowserCapability } from "../bunny-missions/capabilities/browser.server.ts";
import { safeUrl } from "../bunny-missions/capabilities/browser-network.server.ts";
import type { Comparison } from "./quote-compare.ts";
import "./quote-compare.ts"; // started by its address below; named here, a release brings it along

/** Pages for a research, read in Bunny's isolated browser, and the comparison of quotes with them. */

/** The page is read beside the Host, not in it: whatever a page is made of, chat, Stop and every other request go on. */
export function compareQuotes(asked: Comparison, signal: AbortSignal, ms = 10_000): Promise<(string | null)[]> {
  return new Promise((done, fail) => {
    signal.throwIfAborted();
    const beside = new Worker(new URL("./quote-compare.ts", import.meta.url), { workerData: { comparison: asked }, env: {}, resourceLimits: { maxOldGenerationSizeMb: 768 } });
    const end = (finish: () => void) => { clearTimeout(late); signal.removeEventListener("abort", stop); void beside.terminate(); finish(); };
    const stop = () => end(() => fail(signal.reason as Error)), late = setTimeout(() => end(() => fail(new Error("The page took too long to compare."))), ms);
    signal.addEventListener("abort", stop, { once: true });
    beside.once("message", (said: (string | null)[]) => end(() => done(said)));
    beside.once("error", () => end(() => fail(new Error("The page could not be compared."))));
  });
}

export interface PageReader { read(url: string, signal: AbortSignal): Promise<{ title: string; text: string; published?: string }>; close(): Promise<void> }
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
      const page = await (await browser().ensure()).newPage();
      const stop = () => void page.close().catch(() => undefined);
      signal.addEventListener("abort", stop, { once: true });
      const saved = page.waitForEvent("download", { timeout: 25_000 }).catch(() => null);
      try {
        signal.throwIfAborted(); // Stop came while the browser was starting, before anything listened for it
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
        const published = await page.evaluate((most) => {
          const tag = document.querySelector('meta[property="article:published_time"],meta[itemprop="datePublished"],time[itemprop="datePublished"]');
          return (tag?.getAttribute("content") ?? tag?.getAttribute("datetime") ?? "").slice(0, most);
        }, 64);
        return { title: await page.evaluate((most) => document.title.slice(0, most), 300), text, published };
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
