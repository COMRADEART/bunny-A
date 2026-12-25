import { posix } from "node:path";
import type { Page } from "playwright";

/**
 * Opens a page a model wrote and uses it as a person would: load, press the start button, press keys.
 *
 * This runs generated code, so it is boxed in: a headless browser with its own sandbox and an empty profile, files
 * served from memory under a made-up address, and no network except reading public script libraries.
 */
export const LIBRARY_HOSTS = ["cdnjs.cloudflare.com", "cdn.jsdelivr.net", "unpkg.com"] as const;
const ORIGIN = "http://goal.invalid";
const TYPES: Record<string, string> = { ".html": "text/html", ".htm": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export type PageResult = { /** What went wrong, in words a model can act on. */ problems: string[]; /** The value of `probe`, when one was given. */ probe: unknown; /** What was done on an ordinary page and what it then showed, so that someone who knows its purpose can judge it. */ log: string[] };
type Exception = { exceptionDetails: { text: string; url?: string; lineNumber: number; exception?: { description?: string }; stackTrace?: { callFrames: { url: string; lineNumber: number }[] } } };

/** Null when no browser is available here: then nothing is known, which is not the same as "no problems". */
export async function tryPage(files: ReadonlyMap<string, string>, signal: AbortSignal, options: { page?: string; probe?: string; play?: boolean } = {}): Promise<PageResult | null> {
  const start = options.page ?? (files.has("index.html") ? "index.html" : [...files.keys()].find((name) => /\.html?$/i.test(name)));
  if (!start) return null;
  signal.throwIfAborted();
  let browser;
  try {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({
      headless: true, chromiumSandbox: true, timeout: 30_000,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", `--host-resolver-rules=MAP * ~NOTFOUND, ${LIBRARY_HOSTS.map((host) => `EXCLUDE ${host}`).join(", ")}`, "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
    });
  } catch { return null; }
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
        const name = decodeURIComponent(url.pathname).replace(/^\/+/, ""), body = files.get(name);
        if (body === undefined && name !== "favicon.ico") add(`The page loads ${clip(name, 80)}, which does not exist.`);
        return body === undefined ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ body, contentType: `${TYPES[posix.extname(name).toLowerCase()] ?? "text/plain"}; charset=utf-8` });
      }
      if (["data:", "blob:"].includes(url.protocol)) return route.continue();
      const library = url.protocol === "https:" && (LIBRARY_HOSTS as readonly string[]).includes(url.hostname) && route.request().method() === "GET";
      if (!library) { add(`The page needs ${clip(url.origin, 80)}, which it may not use. Make it in code instead.`); return route.abort(); }
      return route.continue();
    });
    const page = await context.newPage();
    page.on("dialog", (dialog) => { events++; void dialog.dismiss().catch(() => undefined); });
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
      const button = page.locator("button, [role=button], input[type=button], a").filter({ hasText: /start|play|begin|new game|go!?$/i }).first();
      if (await button.isVisible().catch(() => false) && await button.isEnabled().catch(() => false)) {
        const label = clip((await button.innerText().catch(() => "")).trim(), 30);
        await button.click({ timeout: 2_000 }).catch(() => add(`The "${label}" button did not answer a click: something covers it, or its code never ends.`));
        await page.waitForTimeout(500);
      }
      const canvas = await page.evaluate(() => [...document.querySelectorAll("canvas")].map((item) => { const box = item.getBoundingClientRect(); return [Math.round(box.width), Math.round(box.height)]; }));
      const biggest = canvas.sort((a, b) => b[0]! * b[1]! - a[0]! * a[1]!)[0];
      if (biggest && (biggest[0]! < 100 || biggest[1]! < 100)) add(`The picture is only ${biggest[0]} by ${biggest[1]} pixels on a 1000 by 640 screen, so nothing can be seen.`);
      // Without this, the outline around a focused button would count as a change.
      const picture = async () => { await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); return page.screenshot(); };
      const before = biggest ? await picture() : null;
      let changed = false; // looked at after every key: right and then left can end where it began
      for (const key of ["w", "ArrowUp", "d", "ArrowRight", " ", "a", "ArrowLeft"]) {
        await page.keyboard.down(key); await page.waitForTimeout(220); await page.keyboard.up(key);
        if (before && !changed) changed = !before.equals(await picture());
      }
      if (before && !changed && !seen.size) add("After starting, the picture never changes, even while W, A, D, the arrow keys and Space are pressed.");
      if (!biggest) await tryControls(page, (problem) => { if (!seen.size) add(problem); }, () => events, log, () => { stuck?.refresh(); });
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
  return document.documentElement.outerHTML + kept(localStorage) + kept(sessionStorage);
}).catch(() => `left the page ${Math.random()}`);

/** Marks the fields that search what the page already lists, and gives words to look for: from the last heading, row and so on, since not every one can be searched for. */
const searchWords = (page: Page) => page.evaluate(() => {
  const fields = [...document.querySelectorAll<HTMLInputElement>("input")].filter((item) => item.checkVisibility() && (item.type === "search" || (item.type === "text" && /search|find|filter|look ?up/i.test([item.id, item.name, item.placeholder, item.ariaLabel, ...[...item.labels ?? []].map((label) => label.innerText)].join(" ")))));
  document.querySelectorAll("[data-bunny-search]").forEach((item) => item.removeAttribute("data-bunny-search"));
  const words = ["h2", "h3", "h4", "td:first-child", "li"].flatMap((kind) => {
    const entries = [...document.querySelectorAll<HTMLElement>(kind)].filter((item) => item.checkVisibility() && !item.closest("nav, header, footer, label"));
    return entries.length > 1 ? entries.at(-1)!.innerText.match(/[\p{L}\d]{3,}/u)?.[0] ?? [] : [];
  });
  if (words.length) fields.forEach((item) => item.setAttribute("data-bunny-search", ""));
  return fields.length ? [...new Set(words)] : [];
}).catch(() => [] as string[]);

/** Types something sensible in every visible field and sends the form. Says so when that has no effect at all. */
async function fillIn(page: Page, turn: number): Promise<{ label: string; typed: string; send: () => Promise<void> } | null> {
  const fields = page.locator("input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=file]):not([type=range]):not([type=color]):not([type=hidden]):not([data-bunny-search]), textarea");
  let last = null;
  await searchWords(page); // anything typed there would hide what the page lists from all that follows
  const typed: string[] = [], numbers = [40, 15, 3], word = ["Milk", "Bread", "Eggs"][turn % 3]!;
  for (const field of (await fields.all()).slice(0, 8)) {
    if (!(await field.isVisible().catch(() => false)) || !(await field.isEditable().catch(() => false))) continue;
    const [type, min, max] = await field.evaluate((item: HTMLInputElement) => [item.type, item.min, item.max] as const);
    // Different numbers, so that a sum of them can be seen to be right or wrong.
    const number = Math.min(Math.max(numbers[typed.length % 3]! + turn, Number(min || -Infinity)), Number(max || Infinity));
    const value = ({ number: String(number), email: "ann@example.com", url: "https://example.com", date: min || "2030-01-15", time: "10:30", month: "2030-01", week: "2030-W03", "datetime-local": "2030-01-15T10:30", tel: "5550100" } as Record<string, string>)[type] ?? word;
    if (await field.fill(value, { timeout: 1_000 }).then(() => true, () => false)) { last = field; typed.push(value); }
  }
  if (!last) return null;
  for (const list of (await page.locator("form select:visible").all()).slice(0, 4)) {
    const options = await list.evaluate((item: HTMLSelectElement) => [...item.options].filter((option) => !option.disabled && option.value).map((option) => option.label));
    const label = options[turn % options.length];
    if (label && await list.selectOption({ label }, { timeout: 1_000 }).then(() => true, () => false)) typed.push(label);
  }
  // A field the browser itself refuses says nothing about the page's own code.
  const valid = await last.evaluate((item: HTMLInputElement) => item.form ? item.form.checkValidity() : true).catch(() => false);
  const inForm = await last.evaluate((item: HTMLInputElement) => Boolean(item.form)).catch(() => false);
  const button = inForm ? page.locator("form button:not([type=button]):not([type=reset]), form input[type=submit]").first()
    : page.locator("button, input[type=button]").filter({ hasText: /^\W*(add|save|create|submit|send|calculate|convert)\b/i }).first();
  if (!valid || !(await button.isVisible().catch(() => false))) return null;
  const label = clip(((await button.innerText().catch(() => "")) || (await button.getAttribute("value").catch(() => "")) || "send").trim(), 30);
  return { label, typed: typed.join(", "), send: async () => { await button.click({ timeout: 1_000 }).catch(() => undefined); await page.waitForTimeout(200); } };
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
  const press = async (name: RegExp) => {
    const button = page.locator("button:visible:enabled, [role=button]:visible, input[type=button]:visible:enabled").filter({ hasText: name }).first();
    const label = clip((await button.innerText({ timeout: 300 }).catch(() => "")).trim(), 30);
    if (!label || !await button.click({ timeout: 1_000 }).then(() => true, () => false)) return null;
    return { label, mark: () => button.evaluate((item) => item.setAttribute("data-bunny-watched", ""), null, { timeout: 300 }).catch(() => undefined) };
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
  const told = (from?: string, to?: string) => (from === to ? `the time stayed at ${from ?? "nothing"}` : `the time went from ${from ?? "nothing"} to ${to ?? "nothing"}`);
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
  const from = await clock();
  if (from === undefined || seconds(from) > 3) return note(`Set the time to 3 seconds and pressed "${last.label}"`);
  let to: string | undefined = from;
  for (let i = 0; i < 25 && to !== undefined && seconds(to) > 0; i++) { await page.waitForTimeout(200); to = await clock(); }
  await page.waitForTimeout(300);
  await note(`Set the time to 3 seconds, pressed "${last.label}" and waited ${to === undefined || seconds(to) === 0 ? "until it ran out" : "5 seconds"}: ${told(from, to)}`);
}

/** An ordinary page: fill in its form, open it again with what it saved, then press one of each kind of button. */
async function tryControls(page: Page, add: (problem: string) => void, events: () => number, log: string[], moreTime: () => void) {
  const note = async (action: string, state = "") => {
    const [text, ticked, boxes, turning] = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].filter((box) => box.checkVisibility());
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), words: string[] = [];
      let turning = false;
      // Both sides of a turning card are in the page; which one faces the reader cannot be told from its text.
      const onCard = (item: Element | null): boolean => item !== null && (getComputedStyle(item).backfaceVisibility === "hidden" || onCard(item.parentElement));
      while (walk.nextNode()) {
        const node = walk.currentNode, parent = node.parentElement;
        if (!node.nodeValue?.trim() || !parent || ["SCRIPT", "STYLE"].includes(parent.tagName) || !parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        if (onCard(parent)) turning = true; else words.push(node.nodeValue);
      }
      return [words.join(" "), boxes.filter((box) => box.checked).length, boxes.length, turning] as const;
    }).catch(() => ["", 0, 0, false] as const);
    log.push(`${action} -> ${clip(text.replace(/\s+/g, " ").trim(), 260) || "(no text)"}${turning ? " (what is on the turning cards cannot be read here, only their state)" : ""}${boxes ? ` [${ticked} of ${boxes} boxes ticked]` : ""}${state ? ` [${state}]` : ""}`);
  };
  await note("Opened");
  let sender = "";
  const send = async (turn: number, judge = false) => {
    const before = await shown(page), earlier = events(), form = await fillIn(page, turn);
    if (!form) return;
    sender = form.label;
    // Filling in may itself have changed the page, as in a search that answers while typing.
    const reacted = await shown(page) !== before;
    await form.send();
    await note(`Typed ${form.typed} and pressed "${form.label}"`);
    if (judge && !reacted && events() === earlier && await shown(page) === before) add(`Filling in the fields and pressing "${form.label}" changes nothing on the page.`);
  };
  await send(0, true); // judged once: saving the same thing again rightly changes nothing
  await page.reload({ waitUntil: "load", timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(300);
  await note("Opened the page again");
  await send(1); await send(2); // two entries, so that one is left after another is deleted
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
  // Lists outside a form, such as a filter. Back to the first choice after the others: it usually shows everything.
  for (const list of (await page.locator("select:visible").all()).slice(0, 4)) {
    const options = await list.evaluate((item: HTMLSelectElement) => item.form ? [] : [...item.options].filter((option) => !option.disabled).map((option) => option.label), null, { timeout: 1_000 }).catch(() => []);
    for (const label of options.length > 1 ? [...options.slice(1, 4), options[0]!] : []) {
      const chosen = await list.selectOption({ label }, { timeout: 1_000 }).then(() => true, () => false);
      await page.waitForTimeout(80);
      if (chosen) await note(`Chose "${clip(label, 40)}" from a list`);
    }
  }
  const press = async (index: number) => { const done = await page.locator(`[data-bunny-tile="${index}"]`).click({ timeout: 1_000 }).then(() => true, () => false); await page.waitForTimeout(80); return done; };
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
    const told = clicked.filter((index) => !same || later?.each[index] !== untouched).map((index) => `${later?.name ?? "part"} ${index + 1} is now ${as(later?.each[index])}`).join(", ");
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
  const used = new Set<string>();
  for (let i = 0; i < 16; i++) {
    // From the end: buttons inside a list come after the ones that filter it away.
    const next = await page.evaluate(([done, board]) => {
      for (const item of [...document.querySelectorAll<HTMLElement>("button, [role=button], input[type=button], input[type=submit], input[type=checkbox], input[type=radio]")].reverse()) {
        const kind = [item.tagName, item.getAttribute("type"), (item.innerText || item.getAttribute("value") || item.getAttribute("aria-label") || item.title || "").trim().slice(0, 40)].join("|");
        if (done.includes(kind) || `${item.tagName}.${item.classList[0]}` === board || item.hasAttribute("data-bunny-watched") || !item.checkVisibility() || (item as HTMLButtonElement).disabled) continue;
        document.querySelector("[data-bunny-next]")?.removeAttribute("data-bunny-next");
        item.setAttribute("data-bunny-next", "");
        // Which of several: the rest of the text in its row.
        const own = item.innerText ?? "", twins = [...document.querySelectorAll<HTMLElement>(item.tagName)].filter((other) => other.innerText === own && other.getAttribute("type") === item.getAttribute("type")).length;
        const row = item.closest("li, tr") ?? (twins > 1 && item.parentElement !== document.body ? item.parentElement : null);
        const beside = ((row as HTMLElement | null)?.innerText ?? "").replace(own, "").replace(/\s+/g, " ").trim();
        return [kind, beside.length <= 80 ? beside : ""] as const;
      }
      return null;
    }, [[...used], board] as const).catch(() => null);
    if (next === null) break;
    const [kind, beside] = next;
    used.add(kind);
    const pressed = await page.locator("[data-bunny-next]").first().click({ timeout: 1_000 }).then(() => true, () => false);
    await page.waitForTimeout(80);
    const [tag, type, label] = kind.split("|");
    // Sending the form empty rightly does nothing, which reads like a fault; it is pressed only to see errors.
    if (pressed && label !== sender) await note(`Pressed ${label ? `"${label}"` : `the ${type || tag!.toLowerCase()}`}${beside ? ` next to "${beside}"` : ""}`);
  }
  if (board) { // what a game remembers, such as the best result
    await page.reload({ waitUntil: "load", timeout: 10_000 }).catch(() => undefined);
    await page.waitForTimeout(300);
    await note("Opened the page again");
  }
}
