import { isMainThread, parentPort, workerData } from "node:worker_threads";

/**
 * Whether a quote really stands on the page it is said to come from. No model decides this: an agent that invents a source,
 * or changes a number in it, is found out here. A page can be made to waste time, so everything here takes time in
 * proportion to its text. See docs/superpowers/specs/2026-12-26-research-with-sources-design.md.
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
const IS_RAISED = new RegExp(`[${RAISED}]`, "u"), DASHES = new RegExp(`[${DASH}]`, "gu"), HIDDEN = new RegExp(`[${UNSEEN}]`, "gu");

/** No quote has a longer word. On a page it stands for nothing, and is not read sign by sign. */
const LONGEST = 600, TOO_LONG = "\n";
interface Piece { text: string; from: number; to: number }
function pieces(text: string): Piece[] {
  const found: Piece[] = [];
  for (const match of text.matchAll(PIECES)) {
    const from = match.index, to = from + match[0].length;
    if (match[0].startsWith("[")) continue;
    if (match[0].length > LONGEST) { found.push({ text: TOO_LONG, from, to }); continue; }
    let word = match[0].replace(HIDDEN, ""), letters = word.length;
    while (letters && IS_RAISED.test(word[letters - 1]!)) letters--;
    const raised = word.slice(letters);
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
/** Signs that nobody sees, or that turn the order of others around, have no part in what a page says. */
const UNSEEN_ON_PAGE = /(?![\t\n\v\f\r])[\p{Cc}\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB\u{E0000}-\u{E01EF}]/gu;
/** One line of what a reader sees, with every word and sign. */
export const visible = (text: string) => text.replace(UNSEEN_ON_PAGE, "").replace(/\s+/g, " ").trim();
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
  return `${open}${visible(page.slice(start, end))}${more}`;
}

const letters = (text: string) => ` ${text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
/** A page for "no results for …" repeats what its address asks for. */
function inAddress(url: string, quote: string): boolean {
  let now = url;
  for (let i = 0; i < 3; i++) { try { now = decodeURIComponent(now); } catch { break; } }
  return letters(now).includes(letters(quote));
}

/** Where `asked` stands in `text`, in one pass: a page that begins the quote a million times costs no more than another. */
function* places(text: readonly Piece[], asked: readonly string[]): Generator<number> {
  const back = [0];
  for (let i = 1, same = 0; i < asked.length; i++) {
    while (same && asked[i] !== asked[same]) same = back[same - 1]!;
    back.push(asked[i] === asked[same] ? ++same : 0);
  }
  for (let i = 0, same = 0; i < text.length; i++) {
    while (same && text[i]!.text !== asked[same]) same = back[same - 1]!;
    if (text[i]!.text === asked[same]) same++;
    if (same === asked.length) { yield i - same + 1; same = back[same - 1]!; }
  }
}

export interface Comparison { page: string; /** The address of the page. */ url: string; quotes: readonly string[] }
/**
 * For each quote the sentence of the page in which it stands, or null. A quote is one unbroken passage: "does … reduce"
 * would hide the "not" between them.
 */
export function quotesOnPage(page: string, quotes: readonly string[], url = ""): (string | null)[] {
  const text = pieces(page);
  return quotes.map((quote) => {
    const asked = pieces(quote).map((piece) => piece.text);
    if (asked.length < FEWEST || asked.join(" ").length < 15 || asked.includes(TOO_LONG) || inAddress(url, quote)) return null;
    for (const at of places(text, asked)) {
      const from = text[at]!.from, to = text[at + asked.length - 1]!.to;
      // Words with a long row of other signs between them are no passage.
      if (to - from <= 3 * quote.length + 200) return sentence(page, from, to);
    }
    return null;
  });
}
export const quoteOnPage = (page: string, quote: string, url = "") => quotesOnPage(page, [quote], url)[0]!;

// Beside the Host: see `compareQuotes`.
const given = isMainThread ? undefined : (workerData as { comparison?: Comparison } | null)?.comparison;
if (given) parentPort!.postMessage(quotesOnPage(given.page, given.quotes, given.url));
