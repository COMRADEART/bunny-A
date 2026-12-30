import { posix } from "node:path";
import type { BrowserContext, Locator, Page } from "playwright";

/**
 * Opens a page a model wrote and uses it as a person would: load, press the start button, press keys.
 *
 * This runs generated code, so it is boxed in: a headless browser with its own sandbox and an empty profile, files
 * served from memory under a made-up address, and no network except reading public script libraries.
 */
export const LIBRARY_HOSTS = ["cdnjs.cloudflare.com", "cdn.jsdelivr.net", "unpkg.com"] as const;
export const ORIGIN = "http://goal.invalid";
const TYPES: Record<string, string> = { ".html": "text/html", ".htm": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export type PageResult = { /** What went wrong, in words a model can act on. */ problems: string[]; /** The value of `probe`, when one was given. */ probe: unknown; /** What was done on an ordinary page and what it then showed, so that someone who knows its purpose can judge it. */ log: string[] };
type Exception = { exceptionDetails: { text: string; url?: string; lineNumber: number; exception?: { description?: string }; stackTrace?: { callFrames: { url: string; lineNumber: number }[] } } };

/** A closed browser that can reach no computer but the named ones. Null when there is none here. */
export async function openTestBrowser(hosts: readonly string[]) {
  try {
    const { chromium } = await import("playwright");
    return await chromium.launch({
      headless: true, chromiumSandbox: true, timeout: 30_000,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", `--host-resolver-rules=${["MAP * ~NOTFOUND", ...hosts.map((host) => `EXCLUDE ${host}`)].join(", ")}`, "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
  } catch { return null; }
}
/** What the page gets for an address of its own; undefined when there is no such file. */
export function ownFile(files: ReadonlyMap<string, string>, url: URL): { name: string; reply: { status?: number; body: string; contentType?: string } } {
  let name = url.pathname.replace(/^\/+/, "");
  try { name = decodeURIComponent(name); } catch { /* not an encoded name: used as it is */ }
  const body = files.get(name);
  return { name, reply: body === undefined ? { status: 404, body: "" } : { body, contentType: `${TYPES[posix.extname(name).toLowerCase()] ?? "text/plain"}; charset=utf-8` } };
}

/** Null when no browser is available here: then nothing is known, which is not the same as "no problems". */
export async function tryPage(files: ReadonlyMap<string, string>, signal: AbortSignal, options: { goal?: string; page?: string; probe?: string; play?: boolean; /** No internet at all, script libraries included. */ offline?: boolean } = {}): Promise<PageResult | null> {
  const start = options.page ?? (files.has("index.html") ? "index.html" : [...files.keys()].find((name) => /\.html?$/i.test(name)));
  if (!start) return null;
  signal.throwIfAborted();
  const hosts: readonly string[] = options.offline ? [] : LIBRARY_HOSTS;
  const browser = await openTestBrowser(hosts);
  if (!browser) return null;
  const open = browser, close = () => { void open.close().catch(() => undefined); };
  signal.addEventListener("abort", close, { once: true });
  // A page stuck in an endless loop answers nothing, not even a request to close.
  let stuck: NodeJS.Timeout | undefined;
  const limit = new Promise<"stuck">((resolve) => { stuck = setTimeout(() => resolve("stuck"), 25_000); });
  const seen = new Map<string, number>();
  const add = (problem: string) => seen.set(problem, (seen.get(problem) ?? 0) + 1);
  let probe: unknown;
  const log: string[] = [];
  let events = 0; // questions asked and pages opened: results that the page itself does not show
  const visit = async () => {
    const context = await open.newContext({ viewport: { width: 1000, height: 640 }, serviceWorkers: "block", acceptDownloads: false });
    await context.routeWebSocket(/.*/, (socket) => { void socket.close(); });
    await context.route(/.*/, async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === ORIGIN) {
        const { name, reply } = ownFile(files, url);
        if (reply.status === 404 && name !== "favicon.ico") add(`The page loads ${clip(name, 80)}, which does not exist.`);
        return route.fulfill(reply);
      }
      if (["data:", "blob:"].includes(url.protocol)) return route.continue();
      const library = url.protocol === "https:" && hosts.includes(url.hostname) && route.request().method() === "GET";
      if (!library) { add(`The page needs ${clip(url.origin, 80)}, which it may not use. Make it in code instead.`); return route.abort(); }
      return route.continue();
    });
    // What a page listens for tells a game from a page to draw on and from a picture that only stands there.
    // Only calls from a file count: the test browser listens for clicks of its own.
    await context.addInitScript(() => {
      const heard = new Set<string>(), add = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, ...rest: unknown[]) { if (/https?:/.test(new Error().stack ?? "")) heard.add(type); return (add as (...all: unknown[]) => void).call(this, type, ...rest); };
      Object.defineProperty(window, "bunnyHeard", { value: (types: string[]) => types.some((type) => heard.has(type) || [window, document, document.body, ...document.querySelectorAll("canvas")].some((item) => (item as unknown as Record<string, unknown>)[`on${type}`])) });
    });
    // Many games write on their picture, where no text can be read afterwards.
    await context.addInitScript(() => {
      const drawn: string[] = [], pen = CanvasRenderingContext2D.prototype, write = pen.fillText;
      pen.fillText = function (this: CanvasRenderingContext2D, ...rest: Parameters<typeof write>) { drawn.push(String(rest[0])); if (drawn.length > 300) drawn.shift(); return write.apply(this, rest); };
      Object.defineProperty(window, "bunnyDrawn", { value: drawn });
    });
    const page = await context.newPage();
    const said: string[] = [];
    // Answered as by someone who wants what they clicked: told no, a button that asks first looked broken.
    page.on("dialog", (dialog) => {
      events++;
      const text = `"${clip(dialog.message().replace(/\s+/g, " ").trim(), 100)}"`, kind = dialog.type();
      if (kind !== "beforeunload" && said.length < 5) said.push(kind === "alert" ? `a message box said ${text}` : `the page asked ${text} and was answered ${kind === "prompt" ? '"Sample"' : "yes"}`);
      void dialog.accept(kind === "prompt" ? "Sample" : undefined).catch(() => undefined);
    });
    page.on("response", (response) => { if (response.status() >= 400 && !response.url().startsWith(ORIGIN)) add(`This library address does not work: ${clip(response.url(), 160)}`); });
    page.on("framenavigated", () => { events++; });
    const cdp = await context.newCDPSession(page);
    await cdp.send("Runtime.enable");
    cdp.on("Runtime.exceptionThrown", ({ exceptionDetails: error }: Exception) => {
      const frame = error.stackTrace?.callFrames.find((item) => item.url.startsWith(ORIGIN));
      const url = frame?.url ?? error.url ?? "", line = (frame?.lineNumber ?? error.lineNumber) + 1;
      const name = url.startsWith(ORIGIN) ? decodeURIComponent(new URL(url).pathname).slice(1) : "";
      const source = name ? files.get(name)?.split("\n")[line - 1]?.trim() : "";
      add(`${clip((error.exception?.description ?? error.text).split("\n")[0]!, 240)}${name ? ` (${name} line ${line}${source ? `: ${clip(source, 140)}` : ""})` : ""}`);
    });
    await page.goto(`${ORIGIN}/${start}`, { waitUntil: "load", timeout: 25_000 }).catch((error: Error) => add(`The page did not load: ${clip(error.message.split("\n")[0]!, 160)}`));
    await page.waitForTimeout(800);
    if (options.play !== false) {
      const mismatch = await gradeProblem(page, options.goal);
      if (mismatch) add(mismatch);
      let started = "";
      const button = page.locator("button, [role=button], input[type=button], a").filter({ hasText: /start|play|begin|new game|go!?$/i }).first();
      if (await button.isVisible().catch(() => false) && await button.isEnabled().catch(() => false)) {
        const label = clip((await button.innerText().catch(() => "")).trim(), 30);
        await button.click({ timeout: 2_000 }).then(() => { started = label; }, () => add(`The "${label}" button did not answer a click: something covers it, or its code never ends.`));
        await page.waitForTimeout(500);
      }
      // A chart is often hidden until there is something to show; a game that has started has no such reason.
      const canvas = await page.evaluate((pressed) => [...document.querySelectorAll("canvas")].filter((item) => pressed || item.checkVisibility()).map((item) => { const box = item.getBoundingClientRect(); return [Math.round(box.width), Math.round(box.height)]; }), started !== "");
      // Fields to write in belong to a tool; there the picture is a chart, not a game or something to draw on.
      const tool = !started && await page.evaluate(() => [...document.querySelectorAll("input, textarea")].some((item) => item.checkVisibility() && !["range", "color", "checkbox", "radio", "button", "submit", "reset", "file"].includes((item as HTMLInputElement).type))).catch(() => false);
      const biggest = canvas.sort((a, b) => b[0]! * b[1]! - a[0]! * a[1]!)[0];
      if (biggest && !tool && (biggest[0]! < 100 || biggest[1]! < 100)) add(`The picture is only ${biggest[0]} by ${biggest[1]} pixels on a 1000 by 640 screen, so nothing can be seen.`);
      // Without this, the outline around a focused button would count as a change.
      const picture = async () => { await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); return page.screenshot(); };
      const before = biggest ? await picture() : null;
      // So would a long page that Space and the arrows scroll. The page hears the keys all the same, and hears them first.
      const holdStill = (on: boolean) => page.evaluate((on) => {
        const own = window as unknown as { bunnyStill?: (event: Event) => void };
        own.bunnyStill ??= (event) => event.preventDefault();
        if (on) addEventListener("keydown", own.bunnyStill); else removeEventListener("keydown", own.bunnyStill);
      }, on).catch(() => undefined);
      await holdStill(true);
      let changed = false; // looked at after every key: right and then left can end where it began
      for (const key of ["w", "ArrowUp", "d", "ArrowRight", " ", "a", "ArrowLeft"]) {
        await page.keyboard.down(key); await page.waitForTimeout(220); await page.keyboard.up(key);
        if (before && !changed) changed = await looksDifferent(page, before, await picture());
      }
      await holdStill(false);
      const hears = (types: string[]) => page.evaluate((all) => (window as unknown as { bunnyHeard: (types: string[]) => boolean }).bunnyHeard(all), types).catch(() => false);
      // A chart that moves by itself, on a page that hears no keys, did not answer them.
      if (tool && changed && !(await hears(["keydown", "keyup", "keypress"]))) changed = false;
      let still = !biggest; // a page to use rather than a game to play
      if (before && !changed && !seen.size) {
        const drawn = await tryDrawing(page, log, () => { stuck?.refresh(); });
        if (drawn || tool) still = true;
        else if (started || await hears(["keydown", "keyup", "keypress"])) add("After starting, the picture never changes, even while W, A, D, the arrow keys and Space are pressed, or when the mouse is dragged across it.");
        else if (await hears(["pointerdown", "mousedown", "touchstart"])) add("Dragging the mouse across the picture draws nothing.");
        else {
          still = true;
          // Not a fault yet: the first step of a goal often leaves the drawing for a later one.
          if (await picturesOf(page) === await picturesOf(page, true)) log.push("The picture stays empty: nothing is ever drawn on it");
        }
      }
      if (!still && changed && !seen.size) await tryFirstKeys(context, `${ORIGIN}/${start}`, started, add);
      if (still) await tryControls(page, (problem) => { if (!seen.size) add(problem); }, () => events, log, () => { stuck?.refresh(); }, started, said);
    }
    if (options.probe) probe = await page.evaluate(options.probe).catch((error: Error) => ({ error: clip(error.message, 200) }));
  };
  try {
    const visiting = visit();
    visiting.catch(() => undefined);
    if ((await Promise.race([visiting, limit])) === "stuck") add("The page stopped responding: there may be a loop that never ends.");
  } catch (error) {
    signal.throwIfAborted();
    add(`The page stopped working: ${clip((error as Error).message.split("\n")[0]!, 160)}`);
  } finally { clearTimeout(stuck); signal.removeEventListener("abort", close); await Promise.race([open.close().catch(() => undefined), new Promise((done) => setTimeout(done, 5_000).unref())]); }
  signal.throwIfAborted();
  return { problems: [...seen].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([problem]) => problem), probe, log };
}

/** Everything a page shows or remembers, except what is typed in its fields: only clearing a field is not a result. */
const shown = (page: Page) => page.evaluate(() => {
  const kept = (store: Storage) => { try { return JSON.stringify(store); } catch { return ""; } };
  // Without the marks this check sets itself: they were once taken for an answer of the page.
  return document.documentElement.outerHTML.replace(/ data-bunny-[a-z]+="[^"]*"/g, "") + kept(localStorage) + kept(sessionStorage);
}).catch(() => `left the page ${Math.random()}`);

/** Marks the fields that search what the page already lists, and gives words to look for: from the last heading, row and so on, since not every one can be searched for. */
const searchWords = (page: Page) => page.evaluate(() => {
  const fields = [...document.querySelectorAll<HTMLInputElement>("input")].filter((item) => item.checkVisibility() && (item.type === "search" || (item.type === "text" && /search|find|filter|look ?up/i.test([item.id, item.name, item.placeholder, item.ariaLabel, ...[...item.labels ?? []].map((label) => label.innerText)].join(" ")))));
  document.querySelectorAll("[data-bunny-search]").forEach((item) => item.removeAttribute("data-bunny-search"));
  const words = ["h2", "h3", "h4", "td:first-child", "li"].flatMap((kind) => {
    const entries = [...document.querySelectorAll<HTMLElement>(kind)].filter((item) => item.checkVisibility() && !item.closest("nav, header, footer, label"));
    return entries.length > 1 ? entries.at(-1)!.innerText.match(/[\p{L}\d]{3,}/u)?.[0] ?? [] : [];
  });
  // A list that is still empty gives no words, but beside a form the search is no part of it. Alone on the page, it is what there is to fill in.
  const form = [...document.querySelectorAll<HTMLInputElement>("textarea, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=file], [type=range], [type=color], [type=hidden])")].some((item) => !fields.includes(item) && item.checkVisibility());
  if (words.length || form) fields.forEach((item) => item.setAttribute("data-bunny-search", ""));
  return fields.length ? [...new Set(words)] : [];
}).catch(() => [] as string[]);

/**
 * Marks the first form that is not done yet: its fields, its lists and boxes, and the button that sends it. Models often
 * write no form at all, only fields and a button in a section; that counts as one too.
 */
const markForm = (page: Page, done: readonly string[]) => page.evaluate((done) => {
  const seen = (item: Element) => item.checkVisibility() && !(item as HTMLInputElement).disabled, name = (item: HTMLElement) => (item.innerText || (item as HTMLInputElement).value || "send").trim().slice(0, 30);
  const all = [...document.querySelectorAll<HTMLInputElement>("input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset], [type=file], [type=range], [type=color], [type=hidden], [data-bunny-search]), textarea")].filter((item) => seen(item) && !item.readOnly);
  // A button outside a form belongs to the nearest part of the page that has fields as well.
  const loose = [...document.querySelectorAll<HTMLInputElement>("button, input[type=button]")].filter((item) => !item.form && seen(item) && /^\W*(add|save|create|submit|send|calculate|convert)\b/i.test(name(item))).flatMap((button) => {
    let home = button.parentElement;
    while (home && !all.some((item) => !item.form && home!.contains(item))) home = home.parentElement;
    return home ? [{ home, button: button as HTMLElement }] : [];
  });
  const owner = (item: HTMLInputElement) => {
    if (!item.form) return loose.find((one) => one.home.contains(item)) ?? null;
    const button = [...item.form.elements].find((one) => (one as HTMLButtonElement).type === "submit") as HTMLElement | undefined;
    return button ? { home: item.form as HTMLElement, button } : null;
  };
  // Around a whole page there are lists that filter and boxes of entries, too; what is sent stands before its button.
  // Boxes named like the choices of a list next to them, such as who takes part and who paid, belong to it anywhere.
  const partsOf = (one: { home: HTMLElement; button: HTMLElement }) => {
    const choices = new Set([...one.home.querySelectorAll("select")].flatMap((list) => [...list.options].map((option) => option.label.trim())));
    return [...one.home.querySelectorAll<HTMLInputElement>("select, input[type=radio], input[type=checkbox]")].filter((item) => one.home.tagName === "FORM"
      || (!item.form && !item.closest("li, tr")?.querySelector("button") && (Boolean(item.compareDocumentPosition(one.button) & Node.DOCUMENT_POSITION_FOLLOWING) || (item.type === "checkbox" && choices.has(item.labels?.[0]?.innerText.trim() ?? "")))));
  };
  // A number that no button sends, such as the target of an entry, is changed by a step of its own.
  document.querySelector("[data-bunny-number]")?.removeAttribute("data-bunny-number");
  const owners = all.map(owner);
  if (owners.some(Boolean)) all.find((item, i) => item.type === "number" && !owners[i])?.setAttribute("data-bunny-number", "");
  // Chosen with a form already, they are not tried once more without it: that rightly changes nothing.
  document.querySelectorAll("[data-bunny-owned]").forEach((item) => item.removeAttribute("data-bunny-owned"));
  for (const one of new Set(owners)) if (one && done.indexOf(name(one.button)) > 0) for (const item of partsOf(one)) item.setAttribute("data-bunny-owned", "");
  // Of the forms after the first, those that answer or look for something are used by steps of their own.
  const next = owners.find((one) => one && (!done.length || (!done.includes(name(one.button)) && !/\b(check|answer|guess|verify|search|find|log ?in|sign ?in)\b/i.test(name(one.button)))));
  if (!next && done.length) return false; // the marks of the form before stay
  for (const mark of ["form", "other", "send", "part"]) document.querySelectorAll(`[data-bunny-${mark}]`).forEach((item) => item.removeAttribute(`data-bunny-${mark}`));
  if (!next) return false;
  next.home.setAttribute("data-bunny-form", "");
  next.button.setAttribute("data-bunny-send", "");
  all.forEach((item, i) => { if (owners[i]?.button !== next.button) item.setAttribute("data-bunny-other", ""); });
  for (const item of partsOf(next)) item.setAttribute("data-bunny-part", "");
  return true;
}, done).catch(() => false);

/** An amount somebody paid for several people. */
type Cost = { what: string; amount: number; by: string; among: string[]; people: string[] };

/**
 * Who gets back or owes how much, worked out here: the model that reads the log does not do the sum itself, and took a
 * share divided by the wrong number of people for right. Empty when the page shows no such amounts.
 */
export function settled(costs: readonly Cost[], text: string): string {
  const people = costs.at(-1)?.people ?? [], net = people.map((one) => costs.reduce((sum, cost) => sum + (cost.by === one ? cost.amount : 0) - (cost.among.includes(one) ? cost.amount / cost.among.length : 0), 0));
  // Only what is written like money: a page also counts people and payments.
  const money = [...text.matchAll(/[$€£₹¥]\s?(\d+(?:[.,]\d{1,2})?)(?![\d.,]*\d)|(?<![\d.,])(\d+[.,]\d{2})(?![.,]?\d)|(?<![\d.,])(\d+)(?=\s?[€£₹¥])/g)].map((found) => Number((found[1] ?? found[2] ?? found[3])!.replace(",", ".")));
  const has = (list: readonly number[], value: number) => list.some((one) => Math.abs(one - Math.abs(value)) < 0.011);
  const owing = net.filter((value) => Math.abs(value) >= 0.01);
  if (!owing.length || !costs.every((cost) => has(money, cost.amount) && text.includes(cost.what))) return "";
  const known = [0, ...net.map(Math.abs), ...costs.flatMap((cost) => [cost.amount, cost.amount / cost.among.length]), costs.reduce((sum, cost) => sum + cost.amount, 0)];
  const two = (value: number) => Math.abs(value).toFixed(2), once = (list: readonly number[]) => [...new Set(list.map(two))];
  const missing = once(owing.filter((value) => !has(money, value))), strange = once(money.filter((value) => !has(known, value)));
  const said = `worked out from what was entered: ${people.map((one, i) => (Math.abs(net[i]!) < 0.01 ? `${one} is even` : `${one} ${net[i]! > 0 ? "gets back" : "owes"} ${two(net[i]!)}`)).join(", ")}`;
  if (!missing.length) return `${said}; the page shows that`;
  // Some pages only list who pays whom: then a sum is missing, but nothing on the page contradicts it.
  return strange.length && missing.length * 2 >= once(owing).length ? `${said}, BUT the page shows no ${missing.join(" and no ")}; it shows ${strange.slice(0, 4).join(" and ")}` : "";
}

const dayAfter = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const linesOf = (page: Page) => page.evaluate(() => document.body.innerText.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean)).catch(() => [] as string[]);
/** What a page works out while one fills it in, such as a price, is often gone once the form is sent. */
const saidBefore = (earlier: readonly string[], now: readonly string[]) => { const fresh = now.filter((line) => !earlier.includes(line)).join(" "); return fresh ? `before that the page said: ${clip(fresh, 120)}` : ""; };

/**
 * A stay, a rental, a holiday: something to choose and two dates. Whether it can be taken twice for one day, again from
 * the day it is free, or backwards shows only when that is tried; a page that asks for it was accepted without.
 */
async function tryDates(page: Page, first: readonly string[], note: (action: string, state?: string) => Promise<void>, moreTime: () => void) {
  const from = first[0]!, tries = [["Tea", dayAfter(from, 1), dayAfter(from, 3), "the same choice as in the first entry for days that overlap with it"], ["Rice", first[1]!, dayAfter(first[1]!, 2), "the same choice as in the first entry from the day on that one ends"], ["Soup", dayAfter(from, 9), dayAfter(from, 7), "the second date before the first"]] as const;
  for (const [name, start, end, what] of tries) {
    if (!await markForm(page, [])) return;
    const own = (kind: string) => page.locator(`${kind}:not([data-bunny-other]):visible`), dates = own("input[type=date]"), texts = own("input[type=text], input:not([type]), textarea"), list = page.locator("select[data-bunny-part]:visible");
    if (await dates.count() !== 2 || !await texts.count() || await list.count() !== 1) return;
    const before = await linesOf(page);
    const chosen = await list.evaluate((item: HTMLSelectElement) => [...item.options].find((option) => !option.disabled && option.value)?.label ?? "").catch(() => "");
    const filled = [await list.selectOption({ label: chosen }, { timeout: 1_000 }).then(() => true, () => false)];
    for (const text of await texts.all()) filled.push(await text.fill(name, { timeout: 1_000 }).then(() => true, () => false));
    for (const [i, value] of [start, end].entries()) filled.push(await dates.nth(i).fill(value, { timeout: 1_000 }).then(() => true, () => false));
    if (filled.includes(false)) return;
    const button = page.locator("[data-bunny-send]").first(), label = clip((await button.innerText({ timeout: 500 }).catch(() => "")).trim() || "send", 30), told = saidBefore(before, await linesOf(page));
    // The fields may refuse it themselves; then the browser sends nothing, and shows that only in a bubble of its own.
    const refused = await dates.first().evaluate((item: HTMLInputElement) => (item.form && !item.form.noValidate && !item.form.checkValidity() ? [...item.form.elements].map((one) => (one as HTMLInputElement).validationMessage).find(Boolean) ?? "" : "")).catch(() => "");
    await button.click({ timeout: 1_000 }).catch(() => undefined);
    await page.waitForTimeout(200);
    const there = (await linesOf(page)).some((line) => new RegExp(`\\b${name}\\b`).test(line));
    await note(`Typed ${start} to ${end}, ${name}, ${chosen}, ${what}, and pressed "${label}"`, [told, refused ? `the browser refused it: ${clip(refused, 90)}` : "", there ? `"${name}" is on the page now` : `"${name}" is not on the page`].filter(Boolean).join("] ["));
    moreTime();
  }
}

/** Types something sensible in every visible field and sends the form. Says so when that has no effect at all. */
async function fillIn(page: Page, turn: number, done: readonly string[] = []): Promise<{ label: string; typed: string; words: string[]; dates: string[]; cost: Cost | null; send: () => Promise<void> } | null> {
  const fields = page.locator("input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=file]):not([type=range]):not([type=color]):not([type=hidden]):not([data-bunny-search]), textarea");
  let last = null;
  await searchWords(page); // anything typed there would hide what the page lists from all that follows
  // One form at a time: typed into the box for answers as well, a new word was already answered. And typed into the
  // target of an entry that was there before, the page was blamed for the change and "repaired" twice.
  const chosen = await markForm(page, done);
  if (done.length && !chosen) return null;
  const typed: string[] = [], words: string[] = [], amounts: number[] = [], dates: string[] = [], lists: { chosen: string; options: string[] }[] = [], numbers = [40, 15, 3];
  // Different words in one entry: with the same one twice, nobody sees which of them the page shows.
  const several = (done.length ? [["Dinner", "Lunch", "Cake"], ["Taxi", "Bus", "Train"], ["Tickets", "Cinema", "Museum"]] : [["Milk", "Milch", "Latte"], ["Bread", "Brot", "Pane"], ["Eggs", "Eier", "Uova"]])[turn % 3]!;
  for (const field of (await fields.all()).slice(0, 8)) {
    if (!(await field.isVisible().catch(() => false)) || !(await field.isEditable().catch(() => false)) || await field.getAttribute("data-bunny-other") !== null) continue;
    const [type, min, max, filled, example, hint, most] = await field.evaluate((item: HTMLInputElement) => {
      const asked = `${item.labels?.[0]?.innerText ?? ""} ${item.ariaLabel ?? ""} ${item.placeholder}`;
      if (item.tagName !== "TEXTAREA") return [item.type, item.min, item.max, item.value, "", Number(/^\s*(?:(?:e\.?\s?g\.?|(?:for )?example)[\s:,]*)?(\d+(?:\.\d+)?)\s*$/i.exec(item.placeholder)?.[1] ?? 0), /\b(possible|maximum|max|out of|full marks)\b/i.test(asked)] as const;
      // What does not look like the page's own example it may rightly drop: a recipe with "Milch" for its ingredients
      // stayed without any, and the list that adds them up was "repaired" twice.
      const lines = item.placeholder.replace(/^\s*(e\.?\s?g\.?|for example|example)[\s:,]*/i, "").split("\n").map((line) => line.trim()).filter((line) => line && !line.endsWith(":"));
      const shown = lines.length > 1 || lines.length < item.placeholder.split("\n").length || /^\d/.test(lines[0] ?? "") || /^\s*(e\.?\s?g\b|(for )?example)/i.test(item.placeholder);
      return [item.type, "", "", item.value, lines.length && shown ? lines.slice(0, 4).join("\n") : !/\b(per|each|a|every) line\b/i.test(asked) ? "" : /\b(amount|quantity|number|qty)/i.test(asked) ? "200 g flour\n3 g salt" : "flour\nsalt", 0, false] as const;
    });
    // A page that fills in today wants it left: entries of another month may rightly not be shown.
    if (filled && ["date", "month", "week", "time", "datetime-local"].includes(type)) { last ??= field; continue; }
    const now = new Date(), next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1), near = next.getMonth() === now.getMonth() ? next : now;
    const two = (part: number) => String(part).padStart(2, "0"), month = `${near.getFullYear()}-${two(near.getMonth() + 1)}`, plain = `${month}-${two(near.getDate())}`;
    const day = min > plain ? min.slice(0, 10) : max && max < plain ? max.slice(0, 10) : plain;
    // Different numbers, so that a sum of them can be seen to be right or wrong.
    // But numbers that make sense together: 15 points of 3 gave an average of 500 %, and nobody can tell whether that is right.
    const suggested = hint && !amounts.includes(hint + turn) ? hint + turn : numbers[typed.length % 3]! + turn, sensible = most && amounts.length && suggested <= amounts.at(-1)! ? amounts.at(-1)! + 10 : suggested;
    const number = Math.min(Math.max(sensible, Number(min || -Infinity)), Number(max || Infinity));
    // Two dates in one form are a beginning and an end: two days apart, or a page rightly refuses them.
    const later = type === "date" && dates[0] ? dayAfter(dates[0], 2) : "", until = later && !(max && later > max) ? later : day;
    const value = example || (({ number: String(number), email: "ann@example.com", url: "https://example.com", date: until, time: "10:30", month: day.slice(0, 7), week: "2030-W03", "datetime-local": `${day}T23:30`, tel: "5550100" } as Record<string, string>)[type] ?? (type === "password" ? several[0]! : several[words.length % 3]!));
    if (await field.fill(value, { timeout: 1_000 }).then(() => true, () => false)) { last = field; typed.push(value.replace(/\n/g, " / ")); if (type === "number") amounts.push(Number(value)); if (type === "date") dates.push(value); if (several.includes(value) && type !== "password") words.push(value); }
  }
  if (!last) return null;
  const own = (kind: string) => (chosen ? `${kind}[data-bunny-part]` : `form ${kind}`), radios = own("input[type=radio]");
  for (const list of (await page.locator(`${own("select")}:visible`).all()).slice(0, 4)) {
    const options = await list.evaluate((item: HTMLSelectElement) => [...item.options].filter((option) => !option.disabled && option.value).map((option) => option.label));
    const label = options[turn % options.length];
    if (label && await list.selectOption({ label }, { timeout: 1_000 }).then(() => true, () => false)) { typed.push(label); lists.push({ chosen: label.trim(), options: options.map((option) => option.trim()) }); }
  }
  // Another choice every time: with the first one only, a page of income and expenses never showed an expense.
  typed.push(...await page.evaluate(([turn, radios]) => {
    const groups = new Map<string, HTMLInputElement[]>();
    for (const item of document.querySelectorAll<HTMLInputElement>(radios)) {
      // The button itself is often hidden behind a label drawn in its place.
      if (!item.disabled && (item.checkVisibility() || [...item.labels ?? []].some((label) => label.checkVisibility()))) groups.set(item.name, [...(groups.get(item.name) ?? []), item]);
    }
    return [...groups.values()].slice(0, 4).map((all) => {
      const one = all[turn % all.length]!;
      one.click();
      return (one.labels?.[0]?.innerText.trim() || one.ariaLabel || one.value).slice(0, 30);
    });
  }, [turn, radios] as const).catch(() => [] as string[]));
  // Who takes part, for example: everybody the first time, then all but the last.
  const [everybody, among] = !done.length ? [[], []] : await page.evaluate((turn) => {
    const boxes = [...document.querySelectorAll<HTMLInputElement>("input[type=checkbox][data-bunny-part]")].filter((item) => !item.disabled && (item.checkVisibility() || [...item.labels ?? []].some((label) => label.checkVisibility()))).slice(0, 12);
    if (boxes.length < 2) return [[], []];
    const wanted = turn % 2 ? boxes.slice(0, -1) : boxes;
    for (const box of boxes) if (box.checked !== wanted.includes(box)) box.click();
    const name = (box: HTMLInputElement) => (box.labels?.[0]?.innerText.trim() || box.ariaLabel || box.value).slice(0, 20);
    return [boxes.map(name), boxes.filter((box) => box.checked).map(name)];
  }, turn).catch(() => [[], []] as string[][]) as [string[], string[]];
  if (among.length) typed.push(`ticked ${among.join(", ").replace(/, ([^,]*)$/, " and $1")}`);
  const payer = lists.length === 1 && amounts.length === 1 && among.length && everybody.every((one) => lists[0]!.options.includes(one)) ? lists[0]! : null;
  const cost = payer && words[0] ? { what: words[0], amount: amounts[0]!, by: payer.chosen, among, people: payer.options } : null;
  // A field the browser itself refuses says nothing about the page's own code.
  const valid = await last.evaluate((item: HTMLInputElement) => item.form ? item.form.checkValidity() : true).catch(() => false);
  const inForm = await last.evaluate((item: HTMLInputElement) => Boolean(item.form)).catch(() => false);
  // A page that answers while one types may have drawn the button anew, without its mark.
  const button = await page.locator("[data-bunny-send]").count().catch(() => 0) ? page.locator("[data-bunny-send]").first()
    : inForm ? page.locator("form button:not([type=button]):not([type=reset]), form input[type=submit]").first()
    : page.locator("button, input[type=button]").filter({ hasText: /^\W*(add|save|create|submit|send|calculate|convert)\b/i }).first();
  if (!valid || !(await button.isVisible().catch(() => false))) return null;
  const label = clip(((await button.innerText().catch(() => "")) || (await button.getAttribute("value").catch(() => "")) || "send").trim(), 30);
  return { label, typed: typed.join(", "), words, dates, cost, send: async () => { await button.click({ timeout: 1_000 }).catch(() => undefined); await page.waitForTimeout(200); } };
}

/**
 * Cards of a memory game, squares of a board: four or more of a kind that ask to be clicked without being separate buttons.
 * Marks the one at `index` for a click, or both of two with the same text, and says what state they are all in.
 */
const tiles = (page: Page, pick: number | "alike" | null, used: readonly number[] = [], known = "") => page.evaluate(([pick, used, known]) => {
  const groups = new Map<string, HTMLElement[]>();
  for (const item of document.querySelectorAll<HTMLElement>("body *")) {
    const button = item.tagName === "BUTTON";
    if (!button && (getComputedStyle(item).cursor !== "pointer" || getComputedStyle(item.parentElement!).cursor === "pointer" || item.closest("a, button, label, summary, select, input, textarea, [role=button]"))) continue;
    if (!item.classList[0] || !item.checkVisibility()) continue;
    const key = `${item.tagName}.${item.classList[0]}`;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  // Buttons count only as one board: side by side, and without names that tell them apart.
  const [key] = known ? [known] : [...groups].filter(([, items]) => items.length >= 4 && (items[0]!.tagName !== "BUTTON" || items.every((item) => item.parentElement === items[0]!.parentElement && item.innerText.trim().length <= 20) && new Set(items.map((item) => item.innerText)).size <= items.length / 2)).sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  if (!key) return null;
  // All of that kind: a matched card or a taken square often no longer asks to be clicked.
  const all = [...document.querySelectorAll<HTMLElement>("body *")].filter((item) => `${item.tagName}.${item.classList[0]}` === key && item.checkVisibility());
  const states = new Map<string, number>();
  for (const item of all) states.set(item.className, (states.get(item.className) ?? 0) + 1);
  document.querySelectorAll("[data-bunny-tile]").forEach((item) => item.removeAttribute("data-bunny-tile"));
  const text = (item: HTMLElement) => (item.textContent ?? "").trim();
  const first = pick === "alike" ? all.findIndex((item, i) => !used.includes(i) && text(item) && all.filter((other) => text(other) === text(item)).length === 2) : -1;
  const at = pick === "alike" ? (first < 0 ? [] : [first, all.findIndex((item, i) => i > first && text(item) === text(all[first]!))])
    : pick === null ? [] : [pick < 0 ? all.length + pick : pick];
  at.forEach((index, i) => all[index]?.setAttribute("data-bunny-tile", String(i)));
  if (!all.length) return null;
  const top = (item: HTMLElement) => Math.round(item.getBoundingClientRect().top / 4);
  const across = all.filter((item) => top(item) === top(all[0]!)).length;
  return { key, columns: across > 1 && across < all.length && all.length % across === 0 ? across : 0, name: all[0]!.classList[0]!, count: all.length, at, signs: all.map(text).filter((sign) => sign && sign.length <= 2), each: all.map((item) => item.className.slice(0, 40)), states: [...states].sort((a, b) => a[1] - b[1]).slice(0, 5).map(([state, n]) => `${n} "${state.slice(0, 40)}"`).join(", ") };
}, [pick, used, known] as const).catch(() => null);

/**
 * A timer shows its faults only while time passes: started, paused, started again, and left to run out.
 * Its buttons are marked, because pressing them later without waiting would look as if the time stood still.
 */
async function tryClock(page: Page, note: (action: string) => Promise<void>, add: (problem: string) => void, moreTime: () => void) {
  const read = () => page.evaluate(() => document.body.innerText).catch(() => "");
  const times = (text: string): string[] => text.match(/\b\d{1,3}(?::\d{2}){1,2}\b/g) ?? [];
  const seconds = (time: string) => time.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  const watched: string[] = [];
  const press = async (name: RegExp) => {
    const button = page.locator("button:visible:enabled, [role=button]:visible, input[type=button]:visible:enabled").filter({ hasText: name }).first();
    const text = (await button.innerText({ timeout: 300 }).catch(() => "")).trim(), label = clip(text, 30);
    if (!label || !await button.click({ timeout: 1_000 }).then(() => true, () => false)) return null;
    return { label, mark: () => { watched.push(text); return button.evaluate((item) => item.setAttribute("data-bunny-watched", ""), null, { timeout: 300 }).catch(() => undefined); } };
  };
  const START = /^\W*(start|resume|continue|begin|go)\b/i, WAIT = 2_200; // a little over two seconds, so that two whole ones are seen
  const before = await read();
  if (!times(before).some((time) => seconds(time) > 0)) return;
  const start = await press(START);
  if (!start) return;
  moreTime();
  await page.waitForTimeout(WAIT);
  const after = await read(), at = times(before).findIndex((time, i) => time !== times(after)[i]);
  if (at < 0) {
    if (after === before) add(`After pressing "${start.label}" the time stays at ${times(before).find((time) => seconds(time) > 0)}, and nothing else on the page changes.`);
    return;
  }
  await start.mark();
  const clock = async () => times(await read())[at];
  const told = (from?: string, to?: string, waited = 2) => {
    if (from === to) return `the time stayed at ${from ?? "nothing"}`;
    // Two or three seconds can pass in one look. Far more is no fast timer but one that shows hundredths.
    const passed = [from, to].every((time) => time?.split(":").length === 2) ? Math.abs(seconds(from!) - seconds(to!)) : 0;
    return `the time went from ${from ?? "nothing"} to ${to ?? "nothing"}${passed > waited + 1 && passed <= waited * 10 ? `, which is too fast: ${passed} seconds went by in ${waited}` : ""}`;
  };
  await note(`Pressed "${start.label}" and waited 2 seconds: ${told(times(before)[at], times(after)[at])}`);
  const pause = await press(/^\W*(pause|stop|hold)\b/i);
  if (pause) {
    await page.waitForTimeout(100);
    const held = await clock();
    await page.waitForTimeout(WAIT);
    await note(`Pressed "${pause.label}" and waited 2 seconds: ${told(held, await clock())}`);
    await pause.mark();
    const from = await clock(), again = await press(START);
    if (again) {
      await page.waitForTimeout(WAIT);
      await note(`Pressed "${again.label}" again and waited 2 seconds: ${told(from, await clock())}`);
      await again.mark();
    }
  }
  // To its end, when it counts down and can be set to a few seconds.
  if (seconds(times(after)[at] ?? "0") > seconds(times(before)[at]!)) return;
  await press(/^\W*(reset|clear|cancel)\b/i);
  const fields = await page.locator("input[type=number]:visible:enabled").all();
  const names = await Promise.all(fields.map((field) => field.evaluate((item: HTMLInputElement) => [item.id, item.name, item.placeholder, item.ariaLabel, ...[...item.labels ?? []].map((label) => label.innerText)].join(" "), null, { timeout: 300 }).catch(() => "")));
  const short = names.findIndex((name) => /sec/i.test(name));
  if (short < 0) return;
  for (const [i, field] of fields.entries()) await field.fill(i === short ? "3" : "0", { timeout: 1_000 }).catch(() => undefined);
  const last = await press(START);
  if (!last) return;
  const from = await clock(), wordsOnly = (text: string) => text.replace(/[\d:.,\s]+/g, " ").trim(), words = wordsOnly(await read());
  if (from === undefined || seconds(from) > 3) return note(`Set the time to 3 seconds and pressed "${last.label}"`);
  let to: string | undefined = from;
  for (let i = 0; i < 25 && to !== undefined && seconds(to) > 0; i++) { await page.waitForTimeout(200); to = await clock(); }
  await page.waitForTimeout(300);
  await note(`Set the time to 3 seconds, pressed "${last.label}" and waited ${to === undefined || seconds(to) === 0 ? "until it ran out" : "5 seconds"}: ${told(from, to, 5)}${wordsOnly(await read()) === words ? ". Apart from the time, nothing on the page changed" : ""}`);
  await page.reload({ waitUntil: "load", timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  // The marks went with the old page.
  await page.evaluate((names) => document.querySelectorAll<HTMLElement>("button, [role=button]").forEach((item) => { if (names.includes(item.innerText.trim())) item.setAttribute("data-bunny-watched", ""); }), watched).catch(() => undefined);
  await note("Opened the page again, after 3 seconds had been set");
}

/**
 * Whether two screenshots differ so that one could see it. The same page drawn twice may differ by a few levels at some rounded corner:
 * compared byte by byte, that passed for a game that answers, and a page with a chart was then not tried at all.
 */
const looksDifferent = async (page: Page, before: Buffer, after: Buffer): Promise<boolean> => before.equals(after) ? false : page.evaluate(async (shots) => {
  const [a, b] = await Promise.all(shots.map(async (shot) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(shot), (letter) => letter.charCodeAt(0))])), brush = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
    brush.drawImage(image, 0, 0);
    return brush.getImageData(0, 0, image.width, image.height).data;
  }));
  if (a!.length !== b!.length) return true;
  let seen = 0;
  for (let i = 0; i < a!.length && seen < 4; i += 4) if (Math.max(Math.abs(a![i]! - b![i]!), Math.abs(a![i + 1]! - b![i + 1]!), Math.abs(a![i + 2]! - b![i + 2]!)) > 16) seen++;
  return seen >= 4;
}, [before.toString("base64"), after.toString("base64")]).catch(() => true);

const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
/**
 * Starts a game four times, each time with another arrow first. A snake that turns back into itself is lost before it began.
 * Stated here and not left to a model: shown "Game Over" half a second after one of the keys, it found nothing wrong three times of three.
 */
async function tryFirstKeys(context: BrowserContext, address: string, started: string, add: (problem: string) => void) {
  const lost = await Promise.all(ARROWS.map(async (key) => {
    const page = await context.newPage();
    try {
      await page.goto(address, { waitUntil: "load", timeout: 8_000 });
      if (started) await page.locator("button, [role=button], input[type=button], a").filter({ hasText: started }).first().click({ timeout: 2_000 });
      await page.waitForTimeout(250);
      const over = () => page.evaluate(() => /\bgame\s*over\b|\byou\s+(?:lost|lose|died|crashed)\b/i.test(`${document.body.innerText}\n${(window as unknown as { bunnyDrawn: string[] }).bunnyDrawn.join("\n")}`));
      if (await over()) return null; // it says so from the start, as in its rules
      await page.keyboard.press(key);
      await page.waitForTimeout(450);
      return await over();
    } catch { return null; } finally { await page.close().catch(() => undefined); }
  }));
  const at = (state: boolean) => ARROWS.filter((_, i) => lost[i] === state), list = (keys: readonly string[]) => keys.join(", ").replace(/, ([^,]*)$/, " and $1");
  // Lost after every key, a game may just be a quick one.
  if (at(true).length && at(false).length >= 2) add(`Pressing ${list(at(true))} as the first key ends the game at once. After ${list(at(false))} it goes on.`);
}

/** What the largest canvas shows, or what it would show if nothing had been drawn on it. */
const picturesOf = (page: Page, blank = false) => page.evaluate((empty) => {
  const size = (item: HTMLCanvasElement) => item.clientWidth * item.clientHeight, all = [...document.querySelectorAll("canvas")].sort((a, b) => size(b) - size(a));
  if (!all[0]) return "";
  const other = document.createElement("canvas"); other.width = all[0].width; other.height = all[0].height;
  // With several canvases on top of each other, the drawing may be on any of them.
  try { return empty ? all.map((item) => { other.width = item.width; other.height = item.height; return other.toDataURL(); }).join() : all.map((item) => item.toDataURL()).join(); } catch { return "unreadable"; }
}, blank).catch(() => "");
/** Draws on a picture and tries what belongs to that. Its buttons are marked: undoing with nothing drawn looks like a fault. */
async function tryDrawing(page: Page, log: string[], moreTime: () => void): Promise<boolean> {
  const canvases = await page.locator("canvas:visible").all(), boxes = await Promise.all(canvases.map((item) => item.boundingBox().catch(() => null)));
  const box = boxes.filter((item) => item !== null).sort((a, b) => b.width * b.height - a.width * a.height)[0];
  if (!box) return false;
  const height = Math.min(box.height, 640 - Math.max(0, box.y)), at = (x: number, y: number) => [box.x + box.width * x, Math.max(0, box.y) + height * y] as const;
  const drag = async (y: number) => {
    await page.mouse.move(...at(0.25, y)); await page.mouse.down();
    await page.mouse.move(...at(0.5, y + 0.1), { steps: 6 }); await page.mouse.move(...at(0.7, y), { steps: 6 });
    await page.mouse.up(); await page.waitForTimeout(250);
  };
  const start = await picturesOf(page);
  await drag(0.4);
  const first = await picturesOf(page);
  if (first === start) return false;
  moreTime();
  log.push("Dragged the mouse across the picture: something was drawn");
  await drag(0.6);
  const second = await picturesOf(page), watched: string[] = [];
  const press = async (name: RegExp) => {
    const names = await page.locator("button, [role=button], input[type=button]").evaluateAll((items) => items.map((item, i) => { item.setAttribute("data-bunny-tool", String(i)); const button = item as HTMLButtonElement; return button.checkVisibility() && !button.disabled ? [button.innerText || button.value, button.ariaLabel, button.title, button.id].filter(Boolean) as string[] : []; })).catch(() => [] as string[][]);
    const index = names.findIndex((all) => all.some((item) => name.test(item)));
    if (index < 0 || !await page.locator(`[data-bunny-tool="${index}"]`).click({ timeout: 1_000 }).then(() => true, () => false)) return null;
    await page.waitForTimeout(250);
    watched.push(name.source);
    return clip(names[index]!.find((item) => name.test(item))!.trim(), 30);
  };
  const told = (now: string, before: string) => (now === before ? "the picture stayed the same" : now === start ? "the picture is empty again" : "the picture changed");
  const undo = await press(/undo/i);
  if (undo) {
    const now = await picturesOf(page);
    log.push(`Drew a second stroke. Pressed "${undo}": ${now === first ? "the picture is as it was before the last stroke" : told(now, second)}`);
    const redo = await press(/redo/i), after = await picturesOf(page);
    if (redo) log.push(`Pressed "${redo}": ${after === second && now !== second ? "the stroke is back" : told(after, now)}`);
  }
  const left = await picturesOf(page);
  await page.reload({ waitUntil: "load", timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(600);
  const reopened = await picturesOf(page);
  log.push(`Opened the page again: ${reopened === start ? "the picture is empty again" : `the drawing is still there${reopened === left ? "" : ", though not exactly as it was"}`}`);
  if (reopened === start) await drag(0.4);
  const eraser = await press(/eras|rubber/i);
  if (eraser) {
    const before = await picturesOf(page);
    await drag(0.4);
    log.push(`Pressed "${eraser}" and dragged along the same line: ${told(await picturesOf(page), before)}`);
  }
  const before = await picturesOf(page), clear = await press(/clear|erase all|delete all|new (?:drawing|picture|page)|trash/i);
  if (clear) {
    // Painted over in one colour is empty too: undo and clear need not leave the very same picture.
    const now = await picturesOf(page), plain = await page.evaluate(() => [...document.querySelectorAll("canvas")].every((item) => { const data = item.getContext("2d")?.getImageData(0, 0, item.width, item.height).data; if (!data) return false; const all = new Uint32Array(data.buffer); return all.every((one) => one === all[0]); })).catch(() => false);
    log.push(`Pressed "${clear}": ${plain ? "the picture is empty again" : told(now, before)}`);
  }
  await page.locator("button, [role=button], input[type=button]").evaluateAll((items, names) => items.forEach((item) => { const button = item as HTMLButtonElement; if ([button.innerText || button.value, button.ariaLabel, button.title, button.id].some((text) => text && names.some((name) => new RegExp(name, "i").test(text)))) button.setAttribute("data-bunny-watched", ""); }), watched).catch(() => undefined);
  return true;
}

/** After "Edit" was pressed: changes the value that it brought up and saves that. Says what it did. */
async function saveChange(page: Page): Promise<string> {
  const old = await page.evaluate(() => {
    document.querySelectorAll("[data-bunny-edit], [data-bunny-save]").forEach((item) => { item.removeAttribute("data-bunny-edit"); item.removeAttribute("data-bunny-save"); });
    const fields = [...document.querySelectorAll<HTMLInputElement>("input, textarea")].filter((item) => item.checkVisibility() && !item.disabled && !item.readOnly && item.value && item.getAttribute("data-bunny-was") !== item.value && ["text", "textarea", "number"].includes(item.type));
    const field = fields.find((item) => item.type !== "number") ?? fields[0];
    if (!field) return null;
    field.setAttribute("data-bunny-edit", "");
    // The nearest button around the field that saves; without one, Enter does.
    for (let around = field.parentElement; around && around !== document.documentElement; around = around.parentElement) {
      const save = [...around.querySelectorAll<HTMLButtonElement>("button, [role=button], input[type=submit]")].find((item) => item.checkVisibility() && !item.disabled && [item.innerText || item.value, item.ariaLabel, item.title].some((name) => name && /^\W*(save|update|ok|done|apply|confirm|change)\b|[✓✔💾]/iu.test(name.trim())));
      if (save) { save.setAttribute("data-bunny-save", ""); return { value: field.value, number: field.type === "number", save: (save.innerText || save.value || save.ariaLabel || save.title).trim() }; }
      if (around.tagName === "FORM") break;
    }
    return { value: field.value, number: field.type === "number", save: "" };
  }).catch(() => null);
  if (!old) return "";
  const field = page.locator("[data-bunny-edit]").first(), value = old.number ? "23" : "Cheese";
  if (!await field.fill(value, { timeout: 1_000 }).then(() => true, () => false)) return "";
  const done = old.save ? page.locator("[data-bunny-save]").first().click({ timeout: 1_000 }) : field.press("Enter", { timeout: 1_000 });
  if (!await done.then(() => true, () => false)) return "";
  await page.waitForTimeout(200);
  return `, changed "${clip(old.value, 40)}" to "${value}" and pressed ${old.save ? `"${clip(old.save, 30)}"` : "Enter"}`;
}

/** Clicks as a person would. An animated page may never let a button stand still long enough for the browser's own click. */
async function tap(page: Page, mark: string, quick = false): Promise<boolean> {
  const button = page.locator(mark).first(), wait = () => button.click({ timeout: 1_000 }).then(() => true, () => false);
  if (!quick && await wait()) return true;
  const done = await button.evaluate((item: HTMLElement) => {
    item.scrollIntoView({ block: "center", behavior: "instant" });
    const { x, y, width, height } = item.getBoundingClientRect(), hit = document.elementFromPoint(x + width / 2, y + height / 2);
    if (!hit || !(item.contains(hit) || hit.contains(item)) || hit === document.body || hit === document.documentElement || (item as HTMLButtonElement).disabled) return false;
    item.click();
    return true;
  }, null, { timeout: 500 }).catch(() => false);
  return done || (quick && await wait());
}

/**
 * A row of days, as in a habit tracker: the last three are ticked, then the middle one is taken back.
 * Ticked one after another only, a streak grows whether or not the page knows what a missed day is.
 */
async function tryDays(page: Page, note: (action: string) => Promise<void>): Promise<boolean> {
  // Found anew before every click, because most pages draw the row again after each.
  const row = (mark: number | null) => page.evaluate((mark) => {
    document.querySelector("[data-bunny-day]")?.removeAttribute("data-bunny-day");
    const day = /\b(mon|tues?|wed(nes)?|thu(rs?)?|fri|sat(ur)?|sun)(day)?\b|\b\d{4}-\d\d-\d\d\b/i;
    const name = (item: HTMLElement) => (item.innerText?.trim() || (item as HTMLInputElement).labels?.[0]?.innerText || item.ariaLabel || item.title || "").replace(/\s+/g, " ").trim().slice(0, 40);
    const all = [...document.querySelectorAll<HTMLElement>("input[type=checkbox], button, [role=checkbox]")].filter((item) => !(item as HTMLButtonElement).disabled && (item.checkVisibility() || [...(item as HTMLInputElement).labels ?? []].some((label) => label.checkVisibility())) && day.test([name(item), item.title, item.ariaLabel, item.dataset.date].join(" ")));
    const groups = new Map<Element, HTMLElement[]>();
    for (const item of all) { const own = item.closest("label, td") ?? item, around = own.parentElement!; groups.set(around, [...(groups.get(around) ?? []), item]); }
    const found = [...groups.values()].filter((items) => items.length >= 5 && items.length <= 14).at(-1);
    if (!found) return null;
    if (mark !== null) found[mark]?.setAttribute("data-bunny-day", "");
    // The streak of this row, from the nearest text that names one. The longest so far is another number.
    let streak: number | null = null;
    for (let around = found[0]!.parentElement; around && streak === null; around = around.parentElement) {
      for (const one of around.innerText.matchAll(/((?:best|longest|record|max\w*)[ :]+)?(?:streak\W{0,3}(\d+)|(\d+)[ -]*days?[ -]+streak)/gi)) if (!one[1]) streak ??= Number(one[2] ?? one[3]);
    }
    return found.map((item) => ({ name: name(item), state: [(item as HTMLInputElement).checked, item.ariaPressed, item.ariaChecked, item.className].join("|"), streak }));
  }, mark).catch(() => null);
  const press = async (index: number) => { await row(index); const done = await tap(page, "[data-bunny-day]"); await page.waitForTimeout(80); return done; };
  const before = await row(null);
  if (!before || new Set(before.map((one) => one.state)).size !== 1) return false; // some are ticked already
  const last = before.length - 1, picked = [last, last - 1, last - 2], names = picked.map((index) => `"${before[index]!.name}"`);
  for (const [i, index] of picked.entries()) {
    if (!await press(index)) return false;
    const now = await row(null);
    // Of tabs only one is on: what was pressed before goes off again.
    if (now?.length !== before.length || picked.slice(0, i + 1).some((one) => now[one]!.state === before[one]!.state)) return false;
  }
  await note(`Ticked the last 3 of ${before.length} in a row: ${names[0]}, ${names[1]} and ${names[2]}`);
  const three = (await row(null))?.[0]?.streak;
  if (await press(last - 1)) {
    const left = (await row(null))?.[0]?.streak ?? 0;
    // Said outright: a model read over it two times of three.
    await note(`Took back ${names[1]}, so that there is a gap between ${names[0]} and ${names[2]}${three === 3 && left > 1 ? `, BUT the page still says a streak of ${left}, though no two ticked days follow each other` : ""}`);
  }
  return true;
}

/** Changes one number that stands outside the form, such as the target of an entry: alone, so that its effect can be told. */
async function changeNumber(page: Page, done: readonly string[], note: (action: string) => Promise<void>) {
  // Looked for only now: a page that draws its entries anew has lost every earlier mark.
  await markForm(page, done);
  const field = page.locator("[data-bunny-number]").first();
  const found = await field.evaluate((item: HTMLInputElement) => {
    const from = item.value, step = Number(item.step) || 1, low = item.min === "" ? 0 : Number(item.min), high = item.max === "" ? Infinity : Number(item.max);
    const to = from === "" ? Math.min(Math.max(40, low), high) : Number(from) - step >= low ? Number(from) - step : Number(from) + step;
    const name = item.ariaLabel || item.labels?.[0]?.innerText || item.title || item.placeholder || "number";
    return to <= high ? { from, to: String(to), name: name.trim().slice(0, 40) } : null;
  }, null, { timeout: 500 }).catch(() => null);
  if (!found || !await enter(page, field, found.to)) return;
  await note(`Changed "${found.name}" ${found.from ? `from ${found.from} ` : ""}to ${found.to}`);
}

/** Puts a new value in a field that no button sends. */
async function enter(page: Page, field: Locator, value: string): Promise<boolean> {
  if (!await field.fill(value, { timeout: 1_000 }).then(() => true, () => false)) return false;
  await field.press("Enter", { timeout: 500 }).catch(() => undefined);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()).catch(() => undefined); // some save only then
  await page.waitForTimeout(100);
  return true;
}

/**
 * Opens an entry, by a click on it, by the button it is or by the one beside it, and doubles a number that comes up
 * with it: how a recipe is worked out for twice as many people can be read at a glance.
 */
async function openEntry(page: Page, word: string, note: (action: string) => Promise<void>) {
  const before = await shown(page);
  const action = await page.evaluate((word) => {
    const plain = (item: HTMLElement) => item.innerText.replace(/\s+/g, " ").trim(), items = [...document.querySelectorAll<HTMLElement>("body *")].filter((item) => item.checkVisibility());
    const name = items.find((item) => !item.children.length && item.textContent?.trim() === word && getComputedStyle(item).cursor === "pointer" && !item.closest("a, button, label, summary, select, [role=button]"));
    const buttons = items.filter((item) => item.matches("button, [role=button]")), itself = buttons.find((item) => plain(item).startsWith(word) && !/[×✕✖🗑]|\b(delete|remove)\b/iu.test(plain(item)));
    const beside = buttons.find((item) => /^\W*(open|view|show|details?)\b/i.test(plain(item)) && plain(item.closest("li, tr") ?? item.parentElement!).startsWith(word));
    const open = name ?? itself ?? beside;
    if (!open) return "";
    items.forEach((item) => { if (item.matches("input[type=number]")) item.setAttribute("data-bunny-seen", ""); });
    open.setAttribute("data-bunny-entry", "");
    return open === name ? `Clicked "${word}"` : `Pressed "${plain(open).slice(0, 40)}"${open === beside ? ` next to "${word}"` : ""}`;
  }, word).catch(() => "");
  if (!action || !await tap(page, "[data-bunny-entry]")) return;
  await page.waitForTimeout(200);
  if (await shown(page) === before) return;
  await note(action);
  const field = page.locator("input[type=number]:not([data-bunny-seen]):visible").first();
  const number = await field.evaluate((item: HTMLInputElement) => {
    const from = Number(item.value), name = item.ariaLabel || item.labels?.[0]?.innerText || item.title || item.placeholder || "number";
    return from > 0 && !item.readOnly && !item.disabled && (item.max === "" || from * 2 <= Number(item.max)) ? { from, name: name.trim().slice(0, 40) } : null;
  }, null, { timeout: 500 }).catch(() => null);
  if (number && await enter(page, field, String(number.from * 2))) await note(`Changed "${number.name}" from ${number.from} to ${number.from * 2}, twice as much`);
}

/**
 * Practises with the pairs that were added: only who knows them can give a right answer. Pressed with an empty box,
 * such a page only ever says "wrong", and nobody sees whether it can say anything else.
 */
async function tryPractice(page: Page, pairs: readonly (readonly [string, string])[], note: (action: string) => Promise<void>, moreTime: () => void): Promise<string[]> {
  if (!pairs.length) return [];
  const look = () => page.evaluate((pairs) => {
    document.querySelectorAll("[data-bunny-reply], [data-bunny-check], [data-bunny-go]").forEach((item) => ["reply", "check", "go"].forEach((name) => item.removeAttribute(`data-bunny-${name}`)));
    const name = (item: Element) => ((item as HTMLElement).innerText || (item as HTMLInputElement).value || "").replace(/\s+/g, " ").trim();
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("button, input[type=submit], input[type=button]")].filter((item) => item.checkVisibility() && !item.disabled);
    const go = buttons.find((item) => /^\W*(next|continue)\b/i.test(name(item)));
    go?.setAttribute("data-bunny-go", "");
    const found = { asked: "", reply: "", check: "", go: go ? name(go) : "", text: document.body.innerText };
    for (const field of document.querySelectorAll<HTMLInputElement>("input:not([type]), input[type=text]")) {
      if (!field.checkVisibility() || field.disabled || field.readOnly || field.hasAttribute("data-bunny-search") || field.closest("[data-bunny-form]")) continue;
      // The word that is asked for stands nearest to the box; the list of all words is farther away.
      for (let around = field.parentElement; around && !around.querySelector("[data-bunny-form]"); around = around.parentElement) {
        const text = around.innerText, seen = pairs.flat().filter((word) => new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, "u").test(text)), check = buttons.find((item) => item !== go && around!.contains(item) && /\b(check|answer|submit|ok|enter|guess|verify)\b/i.test(name(item)));
        if (!seen.length || !check) continue;
        const pair = pairs.find((one) => one.includes(seen[0]!))!;
        if (new Set(seen).size > 1) break;
        field.setAttribute("data-bunny-reply", "");
        check.setAttribute("data-bunny-check", "");
        return { ...found, asked: seen[0]!, reply: pair[0] === seen[0] ? pair[1] : pair[0], check: name(check) };
      }
    }
    return found;
  }, pairs).catch(() => null);
  /** Waits for the next word: some pages show it by themselves, after a moment to read. */
  const next = async (after = "") => {
    let now = await look();
    for (let wait = 0; wait < 14 && now && (!now.asked || now.text === after); wait++) {
      if (now.go) { go = now.go; await page.locator("[data-bunny-go]").first().click({ timeout: 1_000 }).catch(() => undefined); after = ""; }
      await page.waitForTimeout(now.go ? 100 : 250);
      now = await look();
    }
    return now?.asked ? now : null;
  };
  const answer = async (now: { text: string }, text: string) => {
    await page.locator("[data-bunny-reply]").first().fill(text, { timeout: 1_000 }).catch(() => undefined);
    await page.locator("[data-bunny-check]").first().click({ timeout: 1_000 }).catch(() => undefined);
    await page.waitForTimeout(120);
    const after = await page.evaluate(() => document.body.innerText).catch(() => ""), old = new Set(now.text.split("\n"));
    return { after, said: after.split("\n").filter((line) => !old.has(line)).join(" ") };
  };
  let go = "", now = await look();
  if (now && !now.asked) {
    const begin = page.locator("button, [role=tab]").filter({ hasText: /^\W*((start|begin)\b.*\b(practi[cs]e|practi[cs]ing|learning|training|review)|practi[cs]e|learn|train|study|review|test me)\b/i }).first();
    if (!await begin.isVisible().catch(() => false) || !await begin.click({ timeout: 1_000 }).then(() => true, () => false)) return [];
    await page.waitForTimeout(200);
    now = await look();
  }
  if (!now?.asked) return [];
  moreTime();
  const check = now.check, bad = /\b(wrong|incorrect|not (quite|right|correct))\b|[❌✗✘]/iu, good = /\b(correct|right|well done)\b|[✅✓✔]/iu;
  const numbers = (text: string) => text.match(/\d+/g)?.join(" ") ?? "", before = numbers(now.text);
  const right = await answer(now, now.reply);
  // Said outright: next to so much other text, a model reads over it.
  await note(`Asked for "${now.asked}", typed "${now.reply}", which was saved with it, and pressed "${check}"${bad.test(right.said) ? ", BUT the page called it wrong" : " (one right answer need not make a word known yet: more follow below)"}`);
  now = await next(right.after);
  if (now) {
    const wrong = await answer(now, "zzz");
    await note(`Asked for "${now.asked}", typed "zzz", which is wrong, and pressed "${check}"${good.test(wrong.said) && !bad.test(wrong.said) ? ", BUT the page called it right" : ""}`);
    moreTime();
    const asked: string[] = [];
    let last = wrong.after;
    while (asked.length < 10 && (now = await next(last))) { asked.push(now.asked); last = (await answer(now, now.reply)).after; }
    if (asked.length) await note(`Answered ${asked.length} more, all as saved. Asked for, in this order: ${asked.join(", ")}${before && asked.length > 5 && numbers(last) === before ? ", BUT no number on the page has changed since before the first answer" : ""}`);
  }
  await page.reload({ waitUntil: "load", timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  await note("Opened the page again after practising");
  return [check, go].filter(Boolean);
}

/** Answers the questions of a quiz to the end: the score and what follows it are seen nowhere else. */
async function tryQuiz(page: Page, note: (action: string) => Promise<void>, moreTime: () => void): Promise<string[]> {
  // Marks the answer to choose, and the button that leads on.
  const look = (turn: number) => page.evaluate((turn) => {
    document.querySelectorAll("[data-bunny-answer], [data-bunny-on]").forEach((item) => { item.removeAttribute("data-bunny-answer"); item.removeAttribute("data-bunny-on"); });
    const buttons = [...document.querySelectorAll<HTMLButtonElement>("button, [role=button], input[type=button]")].filter((item) => item.checkVisibility() && !item.disabled && !item.closest("nav, header, footer"));
    const name = (item: HTMLElement) => (item.innerText || (item as HTMLInputElement).value || "").replace(/\s+/g, " ").trim();
    const leads = /^\W*(next|continue|finish|(see|show|view)( \w+)? (results?|score))\b/i, on = buttons.find((item) => leads.test(name(item)));
    on?.setAttribute("data-bunny-on", "");
    const groups = new Map<Element, HTMLButtonElement[]>();
    for (const item of buttons) if (item.className && name(item) && !leads.test(name(item))) {
      // Answers may each stand in a list item of their own.
      const parent = item.parentElement!, around = parent.tagName === "LI" ? parent.parentElement! : parent;
      groups.set(around, [...(groups.get(around) ?? []), item]);
    }
    const answers = [...groups.values()].filter((all) => all.length >= 2 && all.length <= 6 && all.every((item) => item.classList[0] === all[0]!.classList[0])).sort((a, b) => b.length - a.length)[0] ?? [];
    const answer = answers[turn % (answers.length || 1)], text = document.body.innerText;
    answer?.setAttribute("data-bunny-answer", "");
    const asks = /\bquestions?\W*\d+/i.test(text) || (/\b\d+\s*(\/|of)\s*\d+\b/i.test(text) && /\?/.test(text));
    const kind = (item: Element | undefined) => (item ? `${item.tagName}.${item.classList[0]}` : "");
    return { text, asks, kind: kind(answer), next: on ? name(on) : "", answer: answer ? name(answer) : "", all: answers.map(name).join("|"), on: Boolean(on) };
  }, turn).catch(() => null);
  const click = async (mark: string) => { const done = await tap(page, mark, true); await page.waitForTimeout(100); return done; };
  let now = await look(0);
  if (now && !(now.asks && now.answer)) {
    const begin = page.locator("button").filter({ hasText: /^\W*(start|begin|play)\b/i }).first();
    if (!await begin.isVisible().catch(() => false) || !/quiz|question/i.test(now.text) || !await begin.click({ timeout: 1_000 }).then(() => true, () => false)) return [];
    await page.waitForTimeout(300);
    now = await look(0);
    // Not a quiz: the checks that follow want to press that button themselves.
    if (!now?.asks || !now.answer) { await page.reload({ waitUntil: "load", timeout: 10_000 }).catch(() => undefined); await page.waitForTimeout(300); return []; }
  }
  const own = new Set<string>(); // the quiz's own buttons: seen enough when it is over
  let given = 0, right = 0, wrong = 0, talks = true;
  /** Answers everything that is asked. False when choosing an answer leads nowhere. */
  const answerAll = async () => { while (now?.asks && now.answer && given < 40) {
    const before: NonNullable<typeof now> = now;
    own.add(before.kind);
    if (!await click("[data-bunny-answer]")) break;
    given++;
    if (given % 3 === 1) moreTime();
    const after = await look(given);
    if (after?.next) own.add(after.next);
    // Only what the click brought up: the question itself may ask what is right.
    const old = new Set(before.text.split("\n")), said = (after?.text ?? "").split("\n").filter((line) => !old.has(line)).join(" ");
    if (/\b(wrong|incorrect|not (quite|right|correct)|(correct|right) answer|the answer (is|was))\b|[❌✗✘]/iu.test(said)) wrong++;
    else if (/\b(correct|right|well done)\b|[✅✓✔]/iu.test(said)) right++;
    if (talks && given <= 2) await note(`Chose the answer "${clip(before.answer, 60)}"`);
    if (after?.on) { await click("[data-bunny-on]"); now = await look(given); continue; }
    // No button leads on: the next question comes by itself, often after a moment to read.
    now = after;
    for (let wait = 0; wait < 14 && now && now.asks && (!now.answer || (now.all === before.all && now.text.includes(before.all.split("|")[0]!) && now.text === after?.text)) && !now.on; wait++) { await page.waitForTimeout(250); now = await look(given); }
    if (now?.on) { await click("[data-bunny-on]"); now = await look(given); }
    if (given === 1 && now?.text === before.text) return false;
  } return true; };
  if (!await answerAll() || given < 2) return []; // not a quiz after all
  // Compared here: a reader of these notes is easily lost between the two numbers.
  const results = [...(now?.text ?? "").matchAll(/(\d+)\s*(\/|of|out of)\s*(\d+)/gi)].filter((one) => Number(one[3]) === given);
  const fits = results.some((one) => Number(one[1]) === right), told = results[0]?.[0].replace(/\s+/g, " ");
  const counted = right + wrong ? `; the page called ${right} right and ${wrong} wrong${told && right + wrong === given ? fits ? `, and its result fits: ${right} of ${given}` : `, BUT its result says ${told}` : ""}` : "";
  await note(given >= 40 ? "Answered 40 questions, and the quiz did not end" : `Answered all ${given} questions, one answer each${counted}`);
  if (given >= 40) return [...own];
  const text = () => page.evaluate(() => document.body.innerText).catch(() => "");
  // A name for the list of the best: what a goal asks for at the end is only there now.
  const form = await fillIn(page, 0), word = /\p{L}{3,}/u.exec(form?.typed ?? "")?.[0] ?? "";
  if (form) { await form.send(); await page.waitForTimeout(200); await note(`Typed ${form.typed} and pressed "${form.label}"`); }
  const listed = word !== "" && (await text()).includes(word);
  const again = page.locator("button").filter({ hasText: /wrong|missed|mistakes|incorrect/i }).first();
  if (await again.isVisible().catch(() => false)) {
    const label = clip((await again.innerText().catch(() => "")).trim(), 40);
    if (await again.click({ timeout: 1_000 }).then(() => true, () => false)) { await page.waitForTimeout(200); await note(`Pressed "${label}"`); }
  } else {
    const anew = page.locator("button").filter({ hasText: /\b(play|try|start|take)\b.*\b(again|over)\b|\brestart\b|\bnew (quiz|game|round)\b/i }).first(), label = clip((await anew.innerText({ timeout: 300 }).catch(() => "")).trim(), 40);
    if (label && await anew.click({ timeout: 1_000 }).then(() => true, () => false)) {
      await page.waitForTimeout(300);
      const asks = (await look(0))?.asks || await page.locator("button").filter({ hasText: /^\W*(start|begin|play)\b(?!.*\bagain\b)/i }).first().isVisible().catch(() => false);
      await note(`Pressed "${label}"${asks ? "" : ", BUT no question is asked"}`);
    }
  }
  await page.reload({ waitUntil: "load", timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  if (!listed) { await note("Opened the page again after the quiz"); return [...own]; }
  // Said outright: shown a list that had come back empty, a model called it kept.
  const kept = `: "${word}", saved before, is still there`;
  if ((await text()).includes(word)) { await note(`Opened the page again after the quiz${kept}`); return [...own]; }
  await note("Opened the page again after the quiz");
  moreTime();
  const begin = page.locator("button").filter({ hasText: /^\W*(start|begin|play)\b/i }).first();
  now = await look(0);
  if (!(now?.asks && now.answer) && await begin.click({ timeout: 1_000 }).then(() => true, () => false)) { await page.waitForTimeout(300); now = await look(0); }
  const before = given;
  given = 0; talks = false;
  if (await answerAll() && given === before) await note(`Opened the page again and answered the quiz once more${(await text()).includes(word) ? kept : `, BUT "${word}", saved before, is gone`}`);
  return [...own];
}

/** Drags what is made to be dragged, such as cards on a board: within its own list and to another one. */
async function tryDragging(page: Page, log: string[]) {
  // Pages often draw everything anew after a drop, so lists are found again by their kind and items by their words.
  const look = (kind: string) => page.evaluate((known) => {
    const all = [...document.querySelectorAll<HTMLElement>("body *")].filter((item) => item.checkVisibility());
    const grab = (item: Element | null) => item !== null && ["grab", "move"].includes(getComputedStyle(item).cursor);
    const items = all.filter((item) => item.innerText?.trim() && (item.getAttribute("draggable") === "true" || (grab(item) && !grab(item.parentElement) && [...item.parentElement!.children].filter(grab).length > 1)));
    const kindOf = (item: Element) => item.tagName.toLowerCase() + [...item.classList].slice(0, 1).map((name) => `.${CSS.escape(name)}`).join("");
    let selector = known;
    if (!selector && items[0]?.parentElement) {
      const parent = items[0].parentElement;
      selector = kindOf(parent);
      for (let list: Element | null = parent, up = 0; list && list !== document.body && up < 3; list = list.parentElement, up++) {
        const alike = [...document.querySelectorAll(kindOf(list))].filter((other) => !other.contains(items[0]!) && !items.some((item) => item.contains(other)));
        if (alike.length) { selector = kindOf(list); break; }
      }
    }
    if (!selector) return null;
    const name = (item: HTMLElement) => item.innerText.trim().split("\n")[0]!.trim().slice(0, 30);
    const lists = [...document.querySelectorAll<HTMLElement>(selector)].filter((list) => list.checkVisibility() && !items.some((item) => item.contains(list)));
    return { selector, lists: lists.map((list) => ({ names: items.filter((item) => list.contains(item)).map(name) })) };
  }, kind).catch(() => null);
  type Point = { x: number; y: number };
  // A spot that is not a button or a field; on a list, one below its last item if there is room.
  const spot = (kind: string, list: number, item: number | null, low = false) => page.evaluate(([selector, at, wanted, end]) => {
    const box = [...document.querySelectorAll<HTMLElement>(selector)].filter((one) => one.checkVisibility())[at];
    const items = box ? [...box.querySelectorAll<HTMLElement>("*")].filter((one) => one.checkVisibility() && one.innerText?.trim() && (one.getAttribute("draggable") === "true" || (["grab", "move"].includes(getComputedStyle(one).cursor) && !["grab", "move"].includes(getComputedStyle(one.parentElement!).cursor)))) : [];
    const target = wanted === null ? box : items[wanted];
    if (!target) return null;
    target.scrollIntoView({ block: "nearest", behavior: "instant" });
    const { x, y, width, height } = target.getBoundingClientRect();
    const rows = wanted === null ? [0.5, 0.8, 0.3] : end ? [0.8, 0.9] : [0.5, 0.25, 0.75, 0.1];
    for (const row of rows) for (const column of [0.5, 0.2, 0.8, 0.05]) {
      const point = { x: x + width * column, y: y + height * row }, hit = document.elementFromPoint(point.x, point.y);
      if (hit && target.contains(hit) && !hit.closest("button, input, select, textarea, a")) return point;
    }
    return null;
  }, [kind, list, item, low] as const).catch(() => null) as Promise<Point | null>;
  const drag = async (from: Point | null, to: Point | null) => {
    if (!from || !to) return false;
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(from.x + 6, from.y + 6, { steps: 3 }); // a drag starts only after a few pixels
    await page.mouse.move(to.x, to.y, { steps: 8 }); await page.mouse.move(to.x + 1, to.y + 1);
    await page.mouse.up(); await page.waitForTimeout(400);
    return true;
  };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  let now = await look("");
  if (!now) return;
  const kind = now.selector;
  let moved = false;
  const own = now.lists.findIndex((list) => list.names.length > 1);
  if (own >= 0) {
    const names = now.lists[own]!.names, last = names.length - 1;
    // The place dragged to is looked up first: scrolling to it would move where the drag starts.
    const to = await spot(kind, own, last, true), from = await spot(kind, own, 0);
    if (await drag(from, to)) {
      const after = await look(kind), order = after?.lists[own]?.names ?? [];
      const changed = !same(order, names);
      moved ||= changed;
      log.push(`Dragged "${names[0]}" onto the last one of its own list: ${changed ? `the order is now ${order.slice(0, 6).join(", ")}` : "the order stayed the same"}`);
      now = after ?? now;
    }
  }
  const source = now.lists.findIndex((list) => list.names.length > 0), other = now.lists.findIndex((_, i) => i > source);
  if (source >= 0 && other >= 0) {
    const name = now.lists[source]!.names[0]!, count = (lists: Awaited<ReturnType<typeof look>>, at: number) => lists?.lists[at]?.names.filter((one) => one === name).length ?? 0;
    const to = await spot(kind, other, null) ?? await spot(kind, other, 0), from = await spot(kind, source, 0);
    if (await drag(from, to)) {
      const after = await look(kind), there = count(after, other) > count(now, other);
      moved ||= !same(after?.lists, now.lists);
      log.push(`Dragged "${name}" to list ${other + 1} of ${now.lists.length}: ${there ? "it is there now" : same(after?.lists, now.lists) ? "it did not move" : "it is not there, but something else changed"}`);
    }
  }
  // A page that keeps nothing at all has been found out already, and what was added is still needed here.
  if (!moved || !await page.evaluate(() => localStorage.length > 0).catch(() => false)) return;
  const left = await look(kind);
  await page.reload({ waitUntil: "load", timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(400);
  log.push(`Opened the page again after dragging: ${same((await look(kind))?.lists, left?.lists) ? "everything is where it was put" : "things are no longer where they were put"}`);
}

/**
 * The texts that came and went between two looks at a page, in the order they stand there.
 * Entries of a list share texts ("1 step", "Delete"): which of them are the new ones is told by what stayed in its order.
 * Counted without that, three entries that came back read as a jumble, and a model called the page broken.
 */
export function changedWords(before: readonly string[], after: readonly string[]): { fresh: string[]; gone: string[] } {
  let start = 0, end = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  while (end < before.length - start && end < after.length - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  const old = before.slice(start, before.length - end), now = after.slice(start, after.length - end), width = now.length + 1;
  const stayedOld = new Set<number>(), stayedNow = new Set<number>();
  if (old.length * now.length <= 4_000_000) { // past that only the counts are compared
    const best = new Uint32Array((old.length + 1) * width);
    for (let i = old.length - 1; i >= 0; i--) for (let j = now.length - 1; j >= 0; j--) best[i * width + j] = old[i] === now[j] ? best[(i + 1) * width + j + 1]! + 1 : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
    for (let i = 0, j = 0; i < old.length && j < now.length;) {
      if (old[i] === now[j]) { stayedOld.add(i++); stayedNow.add(j++); }
      else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++; else j++;
    }
  }
  // What only moved is neither new nor gone, so no text is listed more often than its number changed.
  const more = (list: readonly string[], other: readonly string[], stayed: ReadonlySet<number>) => {
    const left = new Map<string, number>();
    for (const word of list) left.set(word, (left.get(word) ?? 0) + 1);
    for (const word of other) left.set(word, (left.get(word) ?? 0) - 1);
    return list.filter((word, i) => { const n = left.get(word)!; if (stayed.has(i) || n <= 0) return false; left.set(word, n - 1); return true; });
  };
  return { fresh: more(now, old, stayedNow), gone: more(old, now, stayedOld) };
}

/** An ordinary page: fill in its form, open it again with what it saved, then press one of each kind of button. */
async function tryControls(page: Page, add: (problem: string) => void, events: () => number, log: string[], moreTime: () => void, started: string, said: string[]) {
  let earlierWords: readonly string[] | null = null, earlierPicture = await picturesOf(page);
  const note = async (action: string, state = "") => {
    // Nobody reads a page before it has appeared; text that is still fading in counted as missing.
    await page.evaluate(() => {
      const fading = document.getAnimations().filter((one) => one.effect instanceof KeyframeEffect && one.effect.getComputedTiming().endTime !== Infinity && one.effect.getKeyframes().some((frame) => "opacity" in frame));
      return Promise.race([Promise.all(fading.map((one) => one.finished.catch(() => undefined))), new Promise((done) => setTimeout(done, 700))]).then(() => undefined);
    }).catch(() => undefined);
    const [words, ticked, boxes, turning, escaped] = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].filter((box) => box.checkVisibility());
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), words: string[] = [];
      let turning = false, escaped = "";
      // Both sides of a turning card are in the page; which one faces the reader cannot be told from its text.
      const onCard = (item: Element | null): boolean => item !== null && (getComputedStyle(item).backfaceVisibility === "hidden" || onCard(item.parentElement));
      while (walk.nextNode()) {
        const node = walk.currentNode, parent = node.parentElement;
        if (!node.nodeValue?.trim() || !parent || ["SCRIPT", "STYLE"].includes(parent.tagName) || !parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        // Written twice over by a model: the reader sees a backslash and an n where a line should end.
        if (!parent.closest("pre, code, kbd, samp")) escaped ||= /.{0,30}(\\n\\n|[\w.!?,;)]\\n(?=[-*#\s]|$)).{0,20}/.exec(node.nodeValue)?.[0] ?? "";
        if (onCard(parent)) turning = true; else words.push(node.nodeValue);
      }
      return [words, boxes.filter((box) => box.checked).length, boxes.length, turning, escaped] as const;
    }).catch(() => [[] as string[], 0, 0, false, ""] as const);
    if (escaped) add(`The page shows \\n as text where a new line should be: "${clip(escaped, 60)}". In the code there is probably \\\\n instead of \\n.`);
    const plain = (list: readonly string[]) => list.join(" ").replace(/\s+/g, " ").trim(), text = plain(words);
    // A long page is cut off above, and what a click brought up often stands at its end.
    let change = "";
    if (earlierWords && text.length > 260) {
      const { fresh: added, gone: lost } = changedWords(earlierWords, words);
      const fresh = plain(added), gone = plain(lost);
      change = `${fresh ? ` [new on the page: ${clip(fresh, 200)}]` : ""}${gone ? ` [no longer on it: ${clip(gone, 120)}]` : ""}` || " [the page shows the same as before]";
    }
    earlierWords = words;
    const picture = await picturesOf(page);
    if (picture !== earlierPicture) change += " [the picture changed]";
    earlierPicture = picture;
    log.push(`${action.replace(/\s+/g, " ")} -> ${clip(text, 260) || "(no text)"}${change}${turning ? " (what is on the turning cards cannot be read here, only their state)" : ""}${boxes ? ` [${ticked} of ${boxes} boxes ticked]` : ""}${state ? ` [${state}]` : ""}${said.splice(0).map((item) => ` [${item}]`).join("")}`);
  };
  await note(started ? `Opened and pressed "${started}"` : "Opened");
  const senders: string[] = [];
  let sent = false, entry = "", dates: string[] = [];
  const pairs: [string, string][] = [], costs: Cost[] = [];
  const send = async (turn: number, judge = false, done: readonly string[] = []) => {
    const before = await shown(page), lines = await linesOf(page), earlier = events(), form = await fillIn(page, turn, done);
    if (!form) return;
    if (!turn && !done.length) dates = form.dates;
    sent = true;
    if (!senders.includes(form.label)) senders.push(form.label);
    if (!done.length) entry ||= form.words[0] ?? "";
    if (!done.length && form.words.length === 2) pairs.push([form.words[0]!, form.words[1]!]);
    // Filling in may itself have changed the page, as in a search that answers while typing.
    const reacted = await shown(page) !== before, told = reacted ? saidBefore(lines, await linesOf(page)) : "";
    await form.send();
    if (form.cost) costs.push(form.cost);
    await note(`Typed ${form.typed} and pressed "${form.label}"`, [told, form.cost ? settled(costs, await page.evaluate(() => document.body.innerText).catch(() => "")) : ""].filter(Boolean).join("] ["));
    if (judge && !reacted && events() === earlier && await shown(page) === before) add(`Filling in the fields and pressing "${form.label}" changes nothing on the page.`);
  };
  await send(0, true); // judged once: saving the same thing again rightly changes nothing
  await page.reload({ waitUntil: "load", timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  if (sent) await note("Opened the page again"); // otherwise there is nothing yet that it could have kept
  await send(1); await send(2); // two entries, so that one is left after another is deleted
  // Other forms, such as the one for expenses below the one for people: what the first added may be needed there.
  for (let other = 0; sent && other < 2; other++) {
    const done = [...senders];
    await send(0, true, done);
    if (senders.length === done.length) break;
    moreTime();
    await send(1, false, done);
  }
  if (sent && dates.length === 2) await tryDates(page, dates, note, moreTime);
  if (sent) await changeNumber(page, senders, note);
  const days = await tryDays(page, note);
  const words = await searchWords(page), search = page.locator("[data-bunny-search]").first();
  const look = async (word: string) => {
    if (!await search.fill(word, { timeout: 1_000 }).then(() => true, () => false)) return null;
    await search.press("Enter", { timeout: 1_000 }).catch(() => undefined); // some search only then
    await page.waitForTimeout(400); // others wait until the typing stops
    return page.evaluate(() => document.body.innerText).catch(() => "");
  };
  const all = words.length ? await look("") : null;
  if (all !== null) {
    let found = false;
    const none = await look("zqxvzqxvzqxv") ?? ""; // headings around the list stay whatever is searched for
    for (const word of words) {
      const left = await look(word);
      found = left !== null && left.length > none.length && left.length < all.length && left.includes(word);
      if (found) { await note(`Searched for "${word}"`); break; }
    }
    if (!found && await look(words[0]!) !== null) await note(`Searched for "${words[0]}"`);
    if (await look("") !== null) await note("Emptied the search");
  }
  await tryDragging(page, log);
  // Lists outside a form, such as a filter. Back to the first choice after the others: it usually shows everything.
  for (const list of (await page.locator("select:not([data-bunny-owned]):visible").all()).slice(0, 4)) {
    const options = await list.evaluate((item: HTMLSelectElement) => item.form ? [] : [...item.options].filter((option) => !option.disabled).map((option) => option.label), null, { timeout: 1_000 }).catch(() => []);
    for (const label of options.length > 1 ? [...options.slice(1, 4), options[0]!] : []) {
      const chosen = await list.selectOption({ label }, { timeout: 1_000 }).then(() => true, () => false);
      await page.waitForTimeout(80);
      if (chosen) await note(`Chose "${clip(label, 40)}" from a list`);
    }
  }
  const press = async (index: number) => { const done = await page.locator(`[data-bunny-tile="${index}"]`).click({ timeout: 1_000 }).then(() => true, () => false); await page.waitForTimeout(80); return done; };
  const practised = await tryPractice(page, pairs, note, moreTime);
  const quiz = practised.length ? practised : await tryQuiz(page, note, moreTime);
  let board = ""; // found once: near the end of a game it may no longer look like one
  const find = (pick: number | "alike" | null, opened: readonly number[] = []) => tiles(page, pick, opened, board);
  // Said outright: a reader of the log rarely counts for itself.
  const oneSided = (signs: readonly string[] = []) => (!cards && signs.length > 1 && new Set(signs).size === 1 ? `. Every sign on the board is the same: ${signs.length} times "${signs[0]}"` : "");
  const now = () => find(null), as = (state?: string) => `"${state ?? "gone"}"`;
  // Row and column, because "cell 36" does not tell a reader that it lies below cell 1.
  const place = (index: number) => (columns && !cards ? ` (row ${Math.floor(index / columns) + 1} of ${rows}, column ${index % columns + 1})` : "");
  /** A disc falls, a computer answers: what else changed, or a reader takes the click for one without effect. */
  const elsewhere = (from: readonly string[], to: { name: string; each: string[] } | null, except: readonly number[]) => {
    const changed = to && to.each.length === from.length ? from.flatMap((state, i) => (state !== to.each[i] && !except.includes(i) ? [`${to.name} ${i + 1}${place(i)} went from ${as(state)} to ${as(to.each[i])}`] : [])) : [];
    return changed.length ? `${changed.slice(0, 4).join(", ")}${changed.length > 4 ? ` and ${changed.length - 4} more` : ""}` : "";
  };
  // The rest of the game, because its end is where the mistakes are. A pause after each move: many games answer late.
  const finishPairs = async (opened: number[]) => {
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(350);
      const pair = await find("alike", opened);
      if (pair?.at.length !== 2) break;
      opened.push(...pair.at);
      if (!await press(0) || !await press(1)) break;
    }
    const end = await now();
    if (opened.length > 2) await note(`Opened all the other pairs as well${opened.length === end?.count ? `, so all ${end.count} are open and the game is finished` : ""}`, end?.states);
  };
  const playOn = async (free: string) => {
    let moves = 0, stopped = true;
    for (let i = 0; i < 9; i++) {
      const index = (await now())?.each.indexOf(free) ?? -1;
      stopped = false;
      if (index < 0) break;
      await find(index);
      const before = await shown(page);
      if (!await press(0)) break;
      await page.waitForTimeout(500);
      await find(index); // the same mark as before, so that only the page's own changes count
      if (await shown(page) === before) break;
      moves++;
      stopped = true;
    }
    const end = await now();
    if (moves) await note(`Kept clicking the ones still free, ${moves} more, ${stopped ? "and stopped there with the game still going" : "until the game was over or nothing was free"}${oneSided(end?.signs)}`, end?.states);
  };
  let kind = await find(0), reacted = false;
  const untouched = kind?.each[0];
  const columns = kind?.columns ?? 0, rows = columns ? kind!.count / columns : 0; // measured once: a square under the pointer may move a little
  board = kind?.key ?? "";
  const cards = (await find("alike"))?.at.length === 2; // asked before the first click: a board fills with equal signs
  const clicked: number[] = [];
  if (kind) {
    const middle = Math.floor(kind.count / 2);
    // First, last, middle: on a board with pieces, one of these can be moved. The third is clicked while two are open.
    for (const index of [0, kind.count - 1, middle]) {
      kind = await find(index);
      if (!kind) break;
      const before = await shown(page), earlier = events();
      if (!await press(0)) continue;
      clicked.push(index);
      reacted ||= events() !== earlier || await shown(page) !== before;
      const after = await now();
      const other = elsewhere(kind.each, after, [index]), own = kind.each[index] === after?.each[index];
      // "It stayed the same" next to a change elsewhere reads as a click that failed.
      const effect = own ? other || `it stayed ${as(kind.each[index])}` : [`it was ${as(kind.each[index])}, now it is ${as(after?.each[index])}`, other].filter(Boolean).join("; ");
      await note(`Clicked ${kind.name} ${index + 1} of ${kind.count}${place(index)}: ${effect}`, after?.states);
    }
    const still = await shown(page), earlier = await now();
    await page.waitForTimeout(1_500);
    const same = await shown(page) === still;
    const later = await now();
    const told = clicked.filter((index) => !same || later?.each[index] !== untouched).map((index) => `${later?.name ?? "part"} ${index + 1} is ${same && later?.each[index] === earlier?.each[index] ? "still" : "now"} ${as(later?.each[index])}`).join(", ");
    const details = [told, elsewhere(earlier?.each ?? [], later, clicked)].filter(Boolean).join("; ");
    await note(`Nobody clicked for a moment${same ? ", and nothing changed" : ""}${details && `: ${details}`}${oneSided(later?.signs)}`, later?.states);
    if (kind && clicked.length === 3 && !reacted) add(`Clicking the ${kind.count} "${kind.name}" parts changes nothing on the page.`);
    const alike = cards ? await find("alike") : null;
    if (alike?.at.length === 2 && await press(0) && await press(1)) {
      const after = await now();
      await note(`Clicked two that are alike (${alike.name} ${alike.at.map((index) => index + 1).join(" and ")}): they were ${as(alike.each[alike.at[0]!])}, now they are ${alike.at.map((index) => as(after?.each[index])).join(" and ")}`, after?.states);
      await finishPairs(alike.at);
    } else if (untouched !== undefined) await playOn(untouched);
  }
  if (!board) await tryClock(page, note, add, moreTime);
  if (entry && !board && !quiz.length) await openEntry(page, entry, note);
  const used = new Set<string>();
  for (let i = 0; i < 16; i++) {
    if (senders.length > 1) await markForm(page, senders);
    // From the end: buttons inside a list come after the ones that filter it away.
    const next = await page.evaluate(([done, board, quiz, days]) => {
      const day = /\b(mon|tues?|wed(nes)?|thu(rs?)?|fri|sat(ur)?|sun)(day)?\b|\b\d{4}-\d\d-\d\d\b/i;
      for (const item of [...document.querySelectorAll<HTMLElement>("button, [role=button], input[type=button], input[type=submit], input[type=checkbox], input[type=radio]")].reverse()) {
        const kind = [item.tagName, item.getAttribute("type"), (item.innerText || (/^(checkbox|radio)$/.test((item as HTMLInputElement).type) && item.getAttribute("value") && (item as HTMLInputElement).labels?.[0]?.innerText.trim()) || item.getAttribute("value") || item.getAttribute("aria-label") || item.title || "").trim().slice(0, 40)].join("|");
        if (done.includes(kind) || quiz.includes(`${item.tagName}.${item.classList[0]}`) || quiz.includes((item.innerText ?? "").replace(/\s+/g, " ").trim()) || `${item.tagName}.${item.classList[0]}` === board || item.hasAttribute("data-bunny-watched") || item.hasAttribute("data-bunny-owned") || (days && day.test([item.innerText, (item as HTMLInputElement).labels?.[0]?.innerText, item.ariaLabel, item.title, item.dataset.date].join(" "))) || !item.checkVisibility() || (item as HTMLButtonElement).disabled) continue;
        document.querySelector("[data-bunny-next]")?.removeAttribute("data-bunny-next");
        item.setAttribute("data-bunny-next", "");
        // Which of several: the rest of the text in its row.
        const own = item.innerText ?? "", twins = [...document.querySelectorAll<HTMLElement>(item.tagName)].filter((other) => other.innerText === own && other.getAttribute("type") === item.getAttribute("type")).length;
        const row = item.closest("li, tr") ?? (twins > 1 && item.parentElement !== document.body ? item.parentElement : null);
        const beside = ((row as HTMLElement | null)?.innerText ?? "").replace(own, "").replace(/\s+/g, " ").trim();
        document.querySelectorAll<HTMLInputElement>("input, textarea").forEach((field) => { if (field.checkVisibility()) field.setAttribute("data-bunny-was", field.value); });
        const edits = [own, item.getAttribute("aria-label"), item.title, item.id, item.className].some((name) => name && /\b(edit|rename|change|modify)|[✎✏🖊📝]/iu.test(name));
        return [kind, beside.length <= 80 ? beside : "", edits] as const;
      }
      return null;
    }, [[...used], board, quiz, days] as const).catch(() => null);
    if (next === null) break;
    const [kind, beside, edits] = next;
    used.add(kind);
    const pressed = await tap(page, "[data-bunny-next]");
    await page.waitForTimeout(80);
    const [tag, type, label] = kind.split("|");
    const saved = pressed && edits ? await saveChange(page) : "";
    // Sending the form empty rightly does nothing, which reads like a fault; it is pressed only to see errors.
    if (pressed && (!label || !senders.includes(label))) await note(`Pressed ${label ? `"${label}"` : `the ${type || tag!.toLowerCase()}`}${beside ? ` next to "${beside}"` : ""}${saved}`);
  }
  if (board) { // what a game remembers, such as the best result
    await page.reload({ waitUntil: "load", timeout: 10_000 }).catch(() => undefined);
    await page.waitForTimeout(300);
    await note("Opened the page again");
  }
}

/** Only unambiguous, equally weighted grade tables. Read the rendered result before controls change. */
async function gradeProblem(page: Page, goal = ""): Promise<string | null> {
  // Only send a numeric bound into the page. A generated page must never receive the owner's prompt.
  const grades = /\b(?:grades?|scores?)\b/i.test(goal);
  const maximumHint = grades ? Number(/\bout of (\d+)\b/i.exec(goal)?.[1]) || 0 : 0;
  const read = () => page.evaluate((hint) => {
    const body = document.body.innerText;
    if ((!hint && !/\b(?:grades?|scores?|points?)\b/i.test(body)) || /\b(?:weight\w*|bonus|extra credit|drop lowest)\b/i.test(body)) return null;
    const averages = [...body.matchAll(/\b(?:average|mean)(?: (?:score|grade))?\s*[:=]?\s*([\d.]+)\s*%/gi)];
    const tables = [...document.querySelectorAll("table")].filter(t => t.checkVisibility());
    if (averages.length > 1 || tables.length !== 1) return null;
    const output = document.getElementById("average");
    const percent = averages[0]?.[1] ?? (output?.checkVisibility() ? /^([\d.]+)\s*%$/.exec(output.innerText.trim())?.[1] : undefined);
    if (!percent) return null;
    const rows = [...tables[0]!.rows].filter(row => row.checkVisibility() && row.querySelector("td"));
    if (rows.length < 2 || rows.length > 100) return null;
    const scores: number[] = [];
    let maximum = 0;
    for (const row of rows) {
      const fields = row.querySelectorAll<HTMLInputElement>("input[type=number]");
      const field = fields[0];
      if (fields.length !== 1 || !field?.checkVisibility() || !field.value || !field.validity.valid || Number(field.min) !== 0 || !(Number(field.max || hint) > 0)) return null;
      if (maximum && Number(field.max || hint) !== maximum) return null;
      maximum = Number(field.max || hint);
      scores.push(field.valueAsNumber);
    }
    return { scores, maximum, shown: Number(percent) };
  }, maximumHint);
  const data = await read();
  if (!data) return null;
  const { scores, maximum, shown } = data;
  const mean = () => scores.reduce((sum, value) => sum + value, 0) * 100 / (scores.length * maximum);
  if (Math.abs(mean() - shown) > 0.51)
    return `The grade table shows an average of ${shown}%, expected ${Number(mean().toFixed(2))}% for ${scores.length} scores out of ${maximum}. Divide the mean score by the maximum before converting to percent.`;

  // Static reports and pages with a separate Save/Calculate action have different contracts.
  if (!grades || !/\b(?:on (?:each )?input|as (?:I|you) type|in real time)\b/i.test(goal)) return null;
  const fields = page.locator("table:visible tr:visible td input[type=number]:visible");
  if (await fields.count() !== scores.length) return null;
  const persists = /\b(?:persist\w*|remember|save)\b.{0,60}\breloads?\b/i.test(goal);
  // A listener wired to only the first row gives a convincing initial result. Probe a second row
  // independently and verify the whole vector after each edit, including earlier edits.
  for (const [index, name] of ["first", "second"].entries()) {
    const field = fields.nth(index);
    if (!await field.isEditable({ timeout: 1000 }).catch(() => false)) continue;
    const next = scores[index] === maximum ? 0 : maximum;
    if (!await field.evaluate((input: HTMLInputElement, value) => {
      const copy = input.cloneNode() as HTMLInputElement;
      copy.valueAsNumber = value;
      return copy.validity.valid;
    }, next)) continue;
    await field.fill(String(next), { timeout: 2000 });
    scores[index] = next;
    for (const reload of persists ? [false, true] : [false]) {
      if (reload) await page.reload({ timeout: 5000 });
      await page.waitForTimeout(450);
      const current = await read();
      const stage = reload ? "After reload" : "After editing the " + name + " score to " + next;
      if (!current || current.scores.length !== scores.length || current.scores.some((score, i) => score !== scores[i]))
        return stage + ", the grade table did not retain the edited scores. The " + name + " score should be " + next + "."
          + (persists ? " Save each edit as it happens and restore the scores once at startup." : "");
      if (Math.abs(mean() - current.shown) > 0.51)
        return stage + ", the average is " + current.shown + "%, expected " + Number(mean().toFixed(2))
          + "%. Handle the input event on every editable score. Read each current value as a number, recompute the mean and update the displayed percentage immediately."
          + (reload ? " Recalculate after restoring the saved scores." : "");
    }
  }
  return null;
}
