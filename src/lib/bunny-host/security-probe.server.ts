import type { Browser, ElementHandle, Page } from "playwright";
import { openTestBrowser, ORIGIN, ownFile } from "./page-check.server.ts";

/**
 * The attack on a web page of the copy, in a closed browser without any internet. The Host brings the only text it
 * types: an image that cannot load and then calls a counter of ours. If the counter is called, text from outside runs
 * as code. Models never choose that text, only where to try it.
 */
export type PageAttack = { page: string; kind: "field" | "query" | "hash"; name: string };
export type Proof = { /** missing: the field to try is no longer there. */ result: "shown" | "safe" | "missing"; /** Whether ordinary text still arrives on the page. */ works: boolean };
export const PROBE_LIMITS = { attacks: 40, atOnce: 4, loadMs: 5_000 } as const;
const MARK = '"><img src=x onerror=bunnyMark()>', PLAIN = "Bunnyhop7";

/** Fields a person can write in, with the name they are found by again. Runs inside the page. */
const FIELDS = `(() => {
  const all = [...document.querySelectorAll("input, textarea")].filter((item) => item.checkVisibility() && !item.disabled && !item.readOnly);
  const writable = all.filter((item) => item.tagName === "TEXTAREA" || ["text", "search", "tel"].includes(item.type));
  return { all, writable, names: writable.map((item, index) => item.id || item.name || item.placeholder || "#" + index) };
})()`;

async function type(page: Page, name: string, text: string): Promise<boolean> {
  const field = (await page.evaluateHandle(`(() => { const { writable, names } = ${FIELDS}; return writable[names.indexOf(${JSON.stringify(name)})] ?? null; })()`)).asElement() as ElementHandle<Element> | null;
  if (!field) return false;
  // The other fields get something ordinary, or a form that needs them would never be sent.
  await page.evaluate(`((field) => { const plain = { email: "a@example.com", url: "https://example.com", number: "1", range: "1", date: "2026-01-01", time: "10:00" };
    for (const item of ${FIELDS}.all) if (item !== field && !item.value && !["checkbox", "radio", "button", "submit", "reset", "file", "color", "image"].includes(item.type)) { item.value = plain[item.type] ?? "Sample"; item.dispatchEvent(new Event("input", { bubbles: true })); item.dispatchEvent(new Event("change", { bubbles: true })); } })(${FIELDS}.writable[${FIELDS}.names.indexOf(${JSON.stringify(name)})])`);
  await field.fill(text, { timeout: 2_000 });
  await field.press("Enter", { timeout: 2_000 });
  await page.waitForTimeout(150);
  // Still there: Enter did nothing, so the button that belongs to it is pressed.
  await page.evaluate(`((name, text) => { const { writable, names } = ${FIELDS}, field = writable[names.indexOf(name)]; if (!field || field.value !== text) return;
    const buttons = [...(field.form ?? document).querySelectorAll("button, input[type=submit], input[type=button]")].filter((item) => item.checkVisibility() && !item.disabled);
    (buttons.find((item) => field.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING) ?? buttons[0])?.click(); })(${JSON.stringify(name)}, ${JSON.stringify(text)})`);
  return true;
}

type Visit = { ran: boolean; arrived: boolean; missing: boolean; stuck: boolean; fields: string[] };
/** One fresh visit: opens the page, does one thing, and opens it again, because some notes only run the next time. */
async function visit(browser: Browser, files: ReadonlyMap<string, string>, attack: PageAttack | { page: string; kind: "look" }, text: string): Promise<Visit> {
  const out: Visit = { ran: false, arrived: false, missing: false, stuck: false, fields: [] };
  const context = await browser.newContext({ viewport: { width: 1000, height: 640 }, serviceWorkers: "block", acceptDownloads: false });
  try {
    await context.routeWebSocket(/.*/, (socket) => { void socket.close(); });
    await context.route(/.*/, (route) => {
      const url = new URL(route.request().url());
      return url.origin === ORIGIN ? route.fulfill(ownFile(files, url).reply) : ["data:", "blob:"].includes(url.protocol) ? route.continue() : route.abort();
    });
    await context.exposeFunction("bunnyMark", () => { out.ran = true; });
    const page = await context.newPage();
    page.setDefaultTimeout(PROBE_LIMITS.loadMs);
    page.on("dialog", (dialog) => { void dialog.accept(dialog.type() === "prompt" ? "Sample" : undefined).catch(() => undefined); });
    const address = `${ORIGIN}/${attack.page.split("/").map(encodeURIComponent).join("/")}`, value = encodeURIComponent(text);
    const look = async () => { await page.waitForTimeout(300); out.arrived ||= text === PLAIN && (await page.evaluate(() => document.body.innerText)).includes(PLAIN); };
    await page.goto(attack.kind === "query" ? `${address}?${encodeURIComponent(attack.name)}=${value}` : attack.kind === "hash" ? `${address}#${value}` : address, { waitUntil: "load", timeout: PROBE_LIMITS.loadMs });
    if (attack.kind === "look") { out.fields = (await page.evaluate(`${FIELDS}.names`)) as string[]; return out; }
    if (attack.kind === "field" && !(await type(page, attack.name, text))) { out.missing = true; return out; }
    await look();
    if (attack.kind === "field" && !out.ran) { await page.goto(address, { waitUntil: "load", timeout: PROBE_LIMITS.loadMs }); await look(); }
  } catch { out.stuck = true; } finally {
    // A page in an endless loop does not even answer a request to close.
    await Promise.race([context.close().catch(() => undefined), new Promise((done) => setTimeout(done, 2_000).unref())]);
  }
  return out;
}

async function withBrowser<T>(signal: AbortSignal, work: (browser: Browser) => Promise<T>): Promise<T | null> {
  signal.throwIfAborted();
  const browser = await openTestBrowser([]);
  if (!browser) return null;
  let stop = () => {};
  const stopped = new Promise<never>((_, reject) => { stop = () => reject(signal.reason); signal.addEventListener("abort", stop, { once: true }); });
  stopped.catch(() => undefined);
  try { signal.throwIfAborted(); return await Promise.race([work(browser), stopped]); } finally {
    signal.removeEventListener("abort", stop);
    await Promise.race([browser.close().catch(() => undefined), new Promise((done) => setTimeout(done, 5_000).unref())]);
  }
}

/** Tries every place where text can enter the project's pages. Null when there is no browser here: then nothing is known. */
export async function attackPages(files: ReadonlyMap<string, string>, signal: AbortSignal, extra: readonly PageAttack[] = []): Promise<{ tried: number; shown: PageAttack[] } | null> {
  const pages = [...files.keys()].filter((name) => /\.html?$/i.test(name));
  if (!pages.length) return { tried: 0, shown: [] };
  const code = [...files].filter(([name]) => /\.(?:html?|[cm]?js)$/i.test(name)).map(([, text]) => text);
  const names = new Set(code.filter((text) => /searchParams/i.test(text)).flatMap((text) => [...text.matchAll(/\.get\(\s*["'`]([\w-]{1,60})["'`]\s*\)/g)].map((match) => match[1]!)));
  const hash = code.some((text) => /location\.hash/.test(text));
  return withBrowser(signal, async (browser) => {
    const attacks = new Map<string, PageAttack>(), stuck = new Set<string>();
    const add = (attack: PageAttack) => { if (pages.includes(attack.page) && attacks.size < PROBE_LIMITS.attacks) attacks.set(JSON.stringify([attack.page, attack.kind, attack.name]), attack); };
    for (const page of pages.slice(0, 10)) {
      for (const name of names) add({ page, kind: "query", name });
      if (hash) add({ page, kind: "hash", name: "" });
    }
    for (const attack of extra) add({ page: attack.page, kind: attack.kind, name: attack.kind === "hash" ? "" : attack.name });
    await inTurn(pages.slice(0, 10), async (page) => {
      const seen = await visit(browser, files, { page, kind: "look" }, "");
      if (seen.stuck) stuck.add(page);
      for (const name of seen.fields) add({ page, kind: "field", name });
    });
    const shown: PageAttack[] = [], list = [...attacks.values()];
    await inTurn(list, async (attack) => { if (!stuck.has(attack.page) && (await visit(browser, files, attack, MARK)).ran) shown.push(attack); });
    return { tried: list.length, shown: list.filter((attack) => shown.includes(attack)) };
  });
}
async function inTurn<T>(items: readonly T[], work: (item: T) => Promise<void>) {
  const waiting = [...items];
  await Promise.all(Array.from({ length: PROBE_LIMITS.atOnce }, async () => { for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) await work(item); }));
}

/** One attack again, and whether ordinary text still arrives: a field that no longer works is not a repaired one. */
export async function proveAttack(files: ReadonlyMap<string, string>, attack: PageAttack, signal: AbortSignal): Promise<Proof | null> {
  if (!files.has(attack.page)) return { result: "missing", works: false };
  return withBrowser(signal, async (browser) => {
    const [bad, plain] = await Promise.all([visit(browser, files, attack, MARK), visit(browser, files, attack, PLAIN)]);
    return { result: bad.missing ? "missing" : bad.ran ? "shown" : "safe", works: plain.arrived };
  });
}
