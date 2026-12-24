import { posix } from "node:path";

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

export type PageResult = { /** What went wrong, in words a model can act on. */ problems: string[]; /** The value of `probe`, when one was given. */ probe: unknown };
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
    page.on("dialog", (dialog) => void dialog.dismiss().catch(() => undefined));
    page.on("response", (response) => { if (response.status() >= 400 && !response.url().startsWith(ORIGIN)) add(`This library address does not work: ${clip(response.url(), 160)}`); });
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
      if (await button.isVisible().catch(() => false)) {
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
  return { problems: [...seen].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([problem]) => problem), probe };
}
