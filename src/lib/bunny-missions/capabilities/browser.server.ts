import { mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ActionManifest, CapabilityResult } from "../types.ts";
import type { CapabilityAdapter, ExecutionContext } from "./bus.server.ts";
import { approvedOrigin, blockedHost, checkingProxy, safeUrl, type NetworkOptions } from "./browser-network.server.ts";
import { operationContract } from "../cross-app.ts";
import { locatorOf } from "../request-target.ts";
import { before as stepsBefore, stillNeeded, type PlanStep } from "./browser-tabs.ts";
import { HostContainment, type SafeError } from "../../bunny-host/failure.server.ts";
import type { BrowserLive, LiveOwner, LivePage } from "./browser-live.server.ts";
export { blockedHost, safeUrl } from "./browser-network.server.ts";

type PwPage = {
  goto(url: string, options: { waitUntil: string; timeout: number }): Promise<{ status(): number; headerValue(name: string): Promise<string | null> } | null>;
  url(): string; title(): Promise<string>; close(): Promise<void>; isClosed(): boolean;
  evaluate<T>(fn: (arg: number) => T, arg: number): Promise<T>;
  locator(selector: string): PwLocator; getByRole(role: string, options?: { name?: string }): PwLocator; getByText(text: string): PwLocator; getByLabel(text: string): PwLocator; getByPlaceholder(text: string): PwLocator;
  screenshot(options: { path: string; fullPage: boolean }): Promise<unknown>;
  waitForLoadState(state: string, options: { timeout: number }): Promise<void>;
  waitForEvent(event: "download", options: { timeout: number }): Promise<PwDownload>;
  on(event: "download", handler: (download: PwDownload) => void): void;
  opener(): Promise<PwPage | null>;
};
type PwHandle = { evaluate<T>(fn: (node: Element) => T): Promise<T>; click(options: { timeout: number }): Promise<void>; fill(text: string, options: { timeout: number }): Promise<void>; press(key: string, options: { timeout: number }): Promise<void> };
type PwDownload = { suggestedFilename(): string; saveAs(path: string): Promise<void>; cancel(): Promise<void>; url(): string };
type PwLocator = { first(): PwLocator; elementHandle(options: { timeout: number }): Promise<PwHandle>; click(options: { timeout: number }): Promise<void>; fill(text: string, options: { timeout: number }): Promise<void>; press(key: string, options: { timeout: number }): Promise<void>; waitFor(options: { timeout: number; state?: string }): Promise<void>; allInnerTexts(): Promise<string[]>; evaluateAll<T>(fn: (nodes: Element[], arg: string | null) => T, arg: string | null): Promise<T>; count(): Promise<number> };
type PwContext = { on(event: "page", handler: (page: PwPage) => void): void; pages(): PwPage[]; newPage(): Promise<PwPage>; close(): Promise<void>; routeWebSocket(pattern: string, handler: (route: { close(): void }) => void): Promise<void>; route(pattern: string, handler: (route: { request(): { url(): string; method(): string }; abort(reason?: string): Promise<void>; continue(): Promise<void> }) => Promise<void>): Promise<void> };
export type BrowserSessionRecord = { version: 1; missionId: string; reference: string; url: string | null; updatedAt: number };

/** How long the browser itself may take to open a tab or to close one before Bunny goes on without it. */
const TAB_MS = 20_000, CLOSE_MS = 3_000;
const MOST_DOWNLOAD_BYTES = 500_000_000;
/** What a site gets something from: on a site that the page went to by itself, each needs an answer of its own. */
const GIVES = new Set(["browser.click", "browser.type", "browser.download"]);
const NEEDS_PAGE = new Set(["browser.read", "browser.extract", "browser.metadata", "browser.click", "browser.type", "browser.wait", "browser.screenshot"]);
/** `work`, or an error when it takes longer. What arrives too late goes to `late`. */
async function within<T>(work: Promise<T>, ms: number, problem: string, late?: (value: T) => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined, over = false;
  work.then((value) => { if (over) late?.(value); }, () => undefined);
  try { return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => { over = true; reject(new Error(problem)); }, ms); })]); }
  finally { clearTimeout(timer); }
}
const siteOf = (url: string) => { try { const { protocol, host } = new URL(url); return host ? `${protocol}//${host}` : ""; } catch { return ""; } };
/** The same site, also with and without "www." and when it moves on to https. */
const sameSite = (from: string, to: string) => {
  const [a, b] = [from, to].map((site) => /^(https?):\/\/(?:www\.)?(.*)$/.exec(site));
  return from === to || (!!a && !!b && a[2] === b[2] && !(a[1] === "https" && b[1] === "http"));
};
const folderBytes = (folder: string) => { try { return readdirSync(folder).reduce((sum, name) => sum + (statSync(join(folder, name), { throwIfNoEntry: false })?.size ?? 0), 0); } catch { return 0; } };

const input = (name: string, type: ActionManifest["inputs"][number]["type"], required: boolean, description: string) => ({ name, type, required, description });

/**
 * Bunny-owned browser. It drives a separate browser profile under the Host data folder (never the
 * user's own Chrome/Edge profile, cookies or saved credentials). DOM/accessibility locators first.
 */
export class BrowserCapability implements CapabilityAdapter {
  dataDirectory: string; headless: boolean; allowLoopback: boolean;
  context: PwContext | null = null; starting: Promise<PwContext> | null = null; channel: string | null = null;
  private closing: Promise<void> | null = null;
  private acquiring = new Set<Promise<unknown>>();
  tabs = new Map<string, PwPage>(); current: string | null = null; idle: ReturnType<typeof setTimeout> | null = null;
  containment:HostContainment;
  /** Missions share this browser: whose tab each one is, and the tab each of them works with. */
  private owners = new Map<string, string>(); private own = new Map<string, string>();
  /** The site each tab was on after Bunny's own last step there. A page can go elsewhere by itself afterwards. */
  private sites = new Map<string, string>();
  private wanted = new Set<PwPage>();
  /** Whether one of these Missions waits for an answer: its page then stays open. */
  asked: ((missionIds: string[]) => boolean) | null = null;
  /** The steps of a Mission, to tell which tab belongs to which branch of its plan. */
  plan: ((missionId: string) => PlanStep[]) | null = null;
  private users = new Map<string, Set<string>>();
  /** Clicks under way: the first page that a site opens because of one belongs to it. */
  /** Tabs whose site changed during a wait, with the site before it. */
  private moved = new Map<string, string>();
  private clicks = new Map<PwPage, { who: string; stepId: string | null; opened: (page: PwPage) => void; taken: boolean; closed: number }>();
  /** Pages that Bunny opened. Any other one was opened by a website. */
  private opened = new WeakSet<PwPage>();
  /** The owner's view of the work, and whose work it is when no Mission is named. */
  live: BrowserLive | null; owner: LiveOwner | null;
  asyncFailure:SafeError|null=null;
  network: NetworkOptions; proxy: Awaited<ReturnType<typeof checkingProxy>> | null = null;
  sessions = new Map<string, BrowserCapability>();
  sessionStorage: { load(id: string): BrowserSessionRecord | null; save(record: BrowserSessionRecord): void } | null = null;
  profile: string | null = null;
  reference: string | null = null;
  authority: (() => string | null) | null = null;
  tail: Promise<void> = Promise.resolve();
  constructor(dataDirectory: string, options: { headless?: boolean; allowLoopback?: boolean; network?: NetworkOptions; containment?:HostContainment; live?: BrowserLive; owner?: LiveOwner } = {}) {
    this.live = options.live ?? null; this.owner = options.owner ?? null;
    this.containment=options.containment ?? new HostContainment();
    this.dataDirectory = dataDirectory; this.headless = options.headless ?? true; this.allowLoopback = options.allowLoopback ?? false;
    this.network = { ...options.network, allowLoopback: this.allowLoopback };
  }
  manifest = {
    id: "browser", version: "1.0.0", description: "Isolated Bunny-owned browser profile for research and web tasks (Playwright over installed Chromium/Chrome/Edge).", locality: "local" as const, platforms: "any" as const,
    events: ["capability.completed", "capability.failed"], cost: { kind: "network" as const, note: "Local browser process; network traffic to visited sites; no model tokens." }, adapter: "playwright persistent context (Bunny profile)",
    actions: [
      { id: "browser.navigate", description: "Open a public http(s) URL in a Bunny tab.", risk: "READ", inputs: [input("url", "string", true, "Public URL."), input("tabId", "string", false, "Existing tab.")], outputs: "{ tabId, url, title, status }", evidence: "Final URL, title and HTTP status.", timeoutMs: 45_000, implemented: true },
      { id: "browser.search", description: "Search the web (DuckDuckGo HTML) and return result links.", risk: "READ", inputs: [input("query", "string", true, "Search query."), input("limit", "number", false, "Max results (10).")], outputs: "{ query, results: { title, url }[] }", evidence: "Search URL, retrieval time and result list (research note artifact).", timeoutMs: 45_000, implemented: true },
      { id: "browser.read", description: "Read the current page's visible text (bounded) with URL/title evidence.", risk: "READ", inputs: [input("tabId", "string", false, "Tab."), input("maxChars", "number", false, "Text limit (20,000).")], outputs: "{ url, title, retrievedAt, text, headings }", evidence: "browser_evidence artifact: URL, title, retrieval time, text excerpt.", timeoutMs: 20_000, implemented: true },
      { id: "browser.extract", description: "Extract text or an attribute from elements matching a CSS selector.", risk: "READ", inputs: [input("selector", "string", true, "CSS selector."), input("attribute", "string", false, "Attribute instead of text."), input("limit", "number", false, "Max items (100).")], outputs: "{ items: string[] }", evidence: "Selector, URL and item count.", timeoutMs: 20_000, implemented: true },
      { id: "browser.metadata", description: "Page title, canonical URL, description and Open Graph metadata.", risk: "READ", inputs: [input("tabId", "string", false, "Tab.")], outputs: "{ url, title, meta }", evidence: "URL and metadata.", timeoutMs: 15_000, implemented: true },
      { id: "browser.click", description: "Click an element found by role+name, label, text or CSS selector.", risk: "WRITE", inputs: [input("role", "string", false, "ARIA role."), input("name", "string", false, "Accessible name."), input("text", "string", false, "Visible text."), input("selector", "string", false, "CSS selector.")], outputs: "{ url, title }", evidence: "Locator used and URL after the click.", timeoutMs: 20_000, implemented: true },
      { id: "browser.type", description: "Fill a form field found by label, placeholder or selector; optional Enter.", risk: "WRITE", inputs: [input("label", "string", false, "Field label."), input("placeholder", "string", false, "Placeholder."), input("selector", "string", false, "CSS selector."), input("text", "string", true, "Text to enter."), input("submit", "boolean", false, "Press Enter afterwards.")], outputs: "{ url }", evidence: "Locator used (typed text is not logged).", timeoutMs: 20_000, implemented: true },
      { id: "browser.wait", description: "Wait for a selector, text or load state.", risk: "READ", inputs: [input("selector", "string", false, "CSS selector."), input("text", "string", false, "Visible text."), input("state", "string", false, "load | domcontentloaded | networkidle.")], outputs: "{ url }", evidence: "Condition met before the timeout.", timeoutMs: 30_000, implemented: true },
      { id: "browser.screenshot", description: "Screenshot the current tab into the mission's artifacts.", risk: "READ", inputs: [input("fullPage", "boolean", false, "Whole page.")], outputs: "{ path, url }", evidence: "PNG artifact with SHA-256.", timeoutMs: 30_000, implemented: true },
      { id: "browser.download", description: "Download a public URL (or the file a click starts) into the Host artifacts folder.", risk: "WRITE", inputs: [input("url", "string", false, "File URL."), input("selector", "string", false, "Element whose click starts the download.")], outputs: "{ path, filename, url }", evidence: "Downloaded file artifact with SHA-256.", timeoutMs: 120_000, implemented: true },
      { id: "browser.tabs", description: "List, open or close Bunny tabs.", risk: "READ", inputs: [input("op", "string", true, "list | new | close."), input("tabId", "string", false, "Tab to close.")], outputs: "{ tabs: { id, url, title }[] }", evidence: "Tab list.", timeoutMs: 15_000, implemented: true },
    ] satisfies ActionManifest[],
  };
  async health() {
    try { await import("playwright"); } catch { return { availability: "unavailable" as const, detail: "Playwright is not installed in this Host's runtime." }; }
    return { availability: "available" as const, detail: `Isolated Bunny profile at ${join(this.dataDirectory, "browser-profile")}; launches bundled Chromium, else installed Chrome, else Edge${this.channel ? ` (last used: ${this.channel})` : ""}.` };
  }
  async ensure(): Promise<PwContext> {
    if (this.closing) throw new Error("Browser is closing.");
    if (this.context) return this.context;
    this.starting ??= (async () => {
      const { chromium } = await import("playwright") as unknown as { chromium: { launchPersistentContext(dir: string, options: Record<string, unknown>): Promise<PwContext> } };
      const profile = this.profile ?? join(this.dataDirectory, "browser-profile"); mkdirSync(profile, { recursive: true });
      const errors: string[] = [];
      this.proxy = await checkingProxy(this.network);
      for (const channel of [undefined, "chrome", "msedge"]) {
        let launched: PwContext | null = null;
        try {
          const context = await chromium.launchPersistentContext(profile, { headless: this.headless, acceptDownloads: !this.network.allowedOrigins, downloadsPath: join(profile, "bunny-downloads"), serviceWorkers: "block", proxy: { server: this.proxy.url, bypass: "<-loopback>" },
            args: ["--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"], ...(channel ? { channel } : {}) });
          launched = context;
          this.channel = channel ?? "bundled chromium";
          if (this.network.allowedOrigins) await context.routeWebSocket("**/*", route => route.close());
          // Every request — subresources and redirects included — is checked, not just the first URL.
          await context.route("**/*", async (route) => {
            try {
            if (this.authority?.()) return await route.abort("blockedbyclient");
            if (this.network.allowedOrigins && !["GET", "HEAD"].includes(route.request().method())) return await route.abort("blockedbyclient");
            let host = ""; try { const url = new URL(route.request().url()); host = url.hostname; if (url.protocol === "data:" || url.protocol === "blob:") return await route.continue(); approvedOrigin(url, this.network.allowedOrigins); } catch { return await route.abort("blockedbyclient"); }
            await (blockedHost(host, this.allowLoopback) ? route.abort("blockedbyclient") : route.continue());
            } catch(error) {await this.containment.contain(error,"boundary",{owner:{subsystem:"browser"},failureClass:"SUBSYSTEM_FAILURE",fail:failure=>{this.asyncFailure=failure;}});}
          });
          for (const page of context.pages()) await page.close().catch(() => {});
          // Pages that a site opens by itself are in no step and no list, and would go on working unseen.
          context.on("page", (page) => { void Promise.allSettled([...this.acquiring]).then(() => this.unasked(page)).catch(() => undefined); });
          this.context = context; return context;
        } catch (error) {
          // A browser may have launched before route setup failed; do not lose ownership of it.
          if (launched) { this.context = launched; await launched.close(); this.context = null; }
          errors.push(`${channel ?? "bundled"}: ${(error instanceof Error ? error.message : String(error)).split("\n")[0]}`);
        }
      }
      await this.proxy.close(); this.proxy = null;
      throw new Error(`No browser could be launched (${errors.join("; ")}).`);
    })().finally(() => { this.starting = null; });
    return this.starting;
  }
  keepAlive() { if (this.idle) clearTimeout(this.idle); this.idle = setTimeout(() => this.asked?.([...new Set(this.owners.values())]) ? this.keepAlive() : this.containment.background({subsystem:"browser"},()=>this.close(),undefined,"SUBSYSTEM_FAILURE"), 5 * 60_000); this.idle.unref?.(); }
  /** A page that a site opened: the first one after a click of Bunny is where the site went on, any other is closed. */
  private async unasked(page: PwPage): Promise<void> {
    if (this.opened.has(page)) return;
    const from = await page.opener().catch(() => null); // unknown once the page that opened it is gone
    const click = from ? this.clicks.get(from) : undefined;
    // Whose page it is cannot be told, so it is nobody's: a page of another Mission could have opened it.
    if (!from && this.clicks.size === 1) for (const one of this.clicks.values()) one.closed++;
    if (!click || click.taken || this.network.allowedOrigins) { if (click) click.closed++; return page.close(); }
    click.taken = true; this.opened.add(page); click.opened(page);
  }
  private add(page: PwPage, who: string, stepId: string | null): string {
    const id = crypto.randomUUID().slice(0, 8);
    // A file that no step asked for is not taken.
    page.on("download", (download) => { if (!this.wanted.has(page)) void download.cancel().catch(() => undefined); });
    this.tabs.set(id, page); this.owners.set(id, who); this.use(id, who, stepId);
    return id;
  }
  private use(id: string, who: string, stepId: string | null) {
    this.current = id; this.own.set(who, id);
    // The newest last: a step that went on to another page works there.
    if (stepId) { const users = this.users.get(id) ?? new Set<string>(); users.delete(stepId); users.add(stepId); this.users.delete(id); this.users.set(id, users); }
  }
  /** The tab of this step: its own, else that of the nearest step before it. To open an address, only one nobody else counts on. */
  private tabOf(who: string, stepId: string | null, opening = false): string | null {
    const plan = stepId && !this.network.allowedOrigins ? this.plan?.(who) ?? [] : [];
    if (!stepId || !plan.some((step) => step.id === stepId)) return this.own.get(who) ?? null;
    const mine = [...this.tabs].filter(([id, page]) => this.owners.get(id) === who && !page.isClosed()).map(([id]) => id).reverse();
    const order = [...this.users.keys()].reverse();
    let found: string | null = null;
    for (const one of [stepId, ...stepsBefore(plan, stepId)]) { found = order.find((id) => mine.includes(id) && this.users.get(id)!.has(one)) ?? null; if (found) break; }
    if (!opening) return found ?? (mine.length === 1 ? mine[0]! : null);
    return [found, ...mine].find((id) => id && !stillNeeded(plan, this.users.get(id) ?? new Set(), stepId)) ?? null;
  }
  page(tabId?: unknown, who = "", fresh = false, stepId: string | null = null, opening = false): Promise<{ id: string; page: PwPage }> {
    const acquiring = (async () => {
      const context = await this.ensure();
      const id = fresh ? null : typeof tabId === "string" && tabId ? tabId : this.tabOf(who, stepId, opening);
      if (id && this.owners.get(id) === who && this.tabs.has(id) && !this.tabs.get(id)!.isClosed()) { this.use(id, who, stepId); return { id, page: this.tabs.get(id)! }; }
      if (typeof tabId === "string" && tabId) throw new Error(`Unknown or closed tab ${tabId}.`);
      if (this.network.allowedOrigins && this.tabs.size >= 3) throw new Error("Mission tab limit reached.");
      const page = await this.newPage(context);
      return { id: this.add(page, who, stepId), page };
    })();
    this.acquiring.add(acquiring);
    void acquiring.then(() => this.acquiring.delete(acquiring), () => this.acquiring.delete(acquiring));
    return acquiring;
  }
  private async newPage(context: PwContext): Promise<PwPage> {
    const page = await within(context.newPage(), TAB_MS, "The browser did not open a tab in time.", (late) => void late.close().catch(() => undefined));
    this.opened.add(page);
    return page;
  }
  /** A page in no list, for a caller that closes it itself. */
  ownPage(): Promise<PwPage> {
    const opening = (async () => this.newPage(await this.ensure()))();
    this.acquiring.add(opening);
    void opening.then(() => this.acquiring.delete(opening), () => this.acquiring.delete(opening));
    return opening;
  }
  private forget(id: string) {
    const who = this.owners.get(id);
    this.tabs.delete(id); this.owners.delete(id); this.sites.delete(id); this.moved.delete(id); this.users.delete(id);
    if (who !== undefined && this.own.get(who) === id) this.own.delete(who);
    if (this.current === id) this.current = null;
  }
  /** Closes the pages of one Mission: after Stop and at its end nothing of it goes on working. */
  async release(missionId: string): Promise<void> {
    const pages: PwPage[] = [];
    for (const [id, who] of [...this.owners]) if (who === missionId) { const page = this.tabs.get(id); if (page) pages.push(page); this.forget(id); }
    if (!pages.length) return;
    try { await within(Promise.allSettled(pages.map((page) => page.close())), CLOSE_MS, "The browser does not answer."); }
    catch { void this.close().catch(() => undefined); }
  }
  /** While Bunny waited, the site went on to another one: a yes to the plan did not mean that one. */
  askAgain(action: string, params: Record<string, unknown>, missionId: string, stepId: string | null): string | null {
    if (!GIVES.has(action) || (action === "browser.download" && params.url)) return null;
    const id = (typeof params.tabId === "string" && params.tabId) || (this.tabOf(missionId, stepId) ?? ""), was = this.moved.get(id);
    return was ? `The page went from ${was} to ${this.sites.get(id) ?? "another site"} by itself.` : null;
  }
  /** Where a click or text of this Mission would go, for the question to the owner. */
  siteFor(missionId: string, stepId: string | null = null, asking = false): string | null {
    const id = this.tabOf(missionId, stepId) ?? this.sessions.get(missionId)?.current ?? "";
    // The question names the site the page is on now, and from then on only that one counts.
    const now = asking ? siteOf(this.tabs.get(id)?.url() ?? "") : "";
    // For the other steps it stays a site that the page went to by itself: this question is not about them.
    const was = this.sites.get(id);
    if (now && was && !sameSite(was, now) && !this.moved.has(id)) this.moved.set(id, was);
    if (now) this.sites.set(id, now);
    return this.sites.get(id) ?? this.sessions.get(missionId)?.sites.get(id) ?? null;
  }
  /**
   * The element to act on, held fast: it belongs to the page it was found on, so a page that changes after this check
   * cannot receive the click or the text. A page that left by itself for another site gets neither.
   */
  private async on(id: string, locator: PwLocator, timeout: number, act: (element: PwHandle) => Promise<void>): Promise<void> {
    // Taken before the wait: a page that leaves while Bunny looks for the element does not count as the right one.
    const site = this.sites.get(id);
    for (let left = 3; ; left--) {
      try { return await act(await this.hold(id, locator, timeout, site)); }
      // The page drew the element anew before anything happened to it: look for it again.
      catch (error) { if (left <= 1 || !/not attached|detached from/i.test(error instanceof Error ? error.message : "")) throw error; }
    }
  }
  private async hold(id: string, locator: PwLocator, timeout: number, before = this.sites.get(id)): Promise<PwHandle> {
    const handle = await locator.elementHandle({ timeout });
    const now = siteOf(await handle.evaluate((node) => (node.ownerDocument.defaultView ?? window).location.href));
    if (!this.network.allowedOrigins && before && !sameSite(before, now)) throw new Error(`The page went from ${before} to ${now || "another place"} by itself, so nothing was clicked or typed. Open the right address in a step of its own.`);
    return handle;
  }
  locate(page: PwPage, action: string, params: Record<string, unknown>): { locator: PwLocator; how: string } {
    const found = locatorOf(action, params);
    if (!found) throw new Error("Provide role(+name), label, placeholder, text or selector.");
    const { by, value, name } = found;
    if (by === "role") return { locator: page.getByRole(value, name ? { name } : undefined).first(), how: `role=${value}${name ? ` name="${name}"` : ""}` };
    if (by === "label") return { locator: page.getByLabel(value).first(), how: `label="${value}"` };
    if (by === "placeholder") return { locator: page.getByPlaceholder(value).first(), how: `placeholder="${value}"` };
    if (by === "text") return { locator: page.getByText(value).first(), how: `text="${value}"` };
    return { locator: page.locator(value).first(), how: `css=${value}` };
  }
  async execute(action: string, params: Record<string, unknown>, context: ExecutionContext): Promise<CapabilityResult> {
    this.containment.assertAccepting("browser");
    if (context.crossApp) {
      if (!context.missionId || !/^[\w-]{1,80}$/.test(context.missionId) || !context.browserOrigins?.length || operationContract(action)?.authorizationCategory !== "browser") throw new Error("No bounded Mission browser scope.");
      let session = this.sessions.get(context.missionId);
      if (!session) {
        if (this.sessions.size >= 3) throw new Error("Active Mission browser limit reached.");
        session = new BrowserCapability(this.dataDirectory, { headless: this.headless, allowLoopback: this.allowLoopback, network: { ...this.network, allowedOrigins: [...context.browserOrigins] }, containment: this.containment, live: this.live ?? undefined });
        session.profile = join(this.dataDirectory, "browser-sessions", context.missionId);
        session.reference = this.sessionStorage?.load(context.missionId)?.reference ?? crypto.randomUUID();
        this.sessions.set(context.missionId, session);
      }
      const active = session;
      const previous = active.tail; let release!: () => void; active.tail = new Promise<void>(resolve => { release = resolve; });
      await previous;
      const aborted = () => { void active.close().catch(() => undefined); }; // a failed close is told at the next one, and never ends the Host
      try {
        context.signal.throwIfAborted(); const denied = context.revalidate?.(); if (denied) throw new Error(denied);
        if (JSON.stringify(active.network.allowedOrigins) !== JSON.stringify(context.browserOrigins)) throw new Error("Browser scope changed; a fresh isolated session is required.");
        active.authority = context.revalidate ?? null;
        context.signal.addEventListener("abort", aborted, { once: true });
        const saved = this.sessionStorage?.load(context.missionId);
        if (!active.current && action !== "browser.navigate" && saved?.url) {
          approvedOrigin(safeUrl(saved.url, this.allowLoopback), context.browserOrigins);
          const acquired = await active.perform("browser.navigate", { url: saved.url }, context);
          if (!acquired.ok) return acquired;
        }
        if (typeof params.url === "string") approvedOrigin(safeUrl(params.url, this.allowLoopback), context.browserOrigins);
        const result = await active.perform(action, params, context);
        const page = active.current ? active.tabs.get(active.current) : null;
        if (page) approvedOrigin(safeUrl(page.url(), this.allowLoopback), context.browserOrigins);
        if (result.ok && !active.asyncFailure) {
          this.sessionStorage?.save({ version: 1, missionId: context.missionId, reference: active.reference!, url: page?.url() ?? null, updatedAt: Date.now() });
          return { ...result, output: { ...(result.output as object), sessionRef: active.reference }, evidence: [...result.evidence, `Mission-owned browser session ${active.reference}`] };
        }
        return { ...result, ok: false, status: "failed", errorCategory: "capability_failed" };
      } finally { context.signal.removeEventListener("abort", aborted); release(); }
    }
    const result = await this.bounded(context, () => this.perform(action, params, context));
    if(this.asyncFailure) return {ok:false,status:"failed",summary:"Browser asynchronous handler failed; dependent execution is unavailable.",output:null,evidence:[],errorCategory:"capability_failed"};
    return result;
  }
  /** Stop and the time limit of the step end it at once, also when the page or the browser does not answer. */
  private async bounded<T>(context: ExecutionContext, work: () => Promise<T>): Promise<T> {
    context.signal.throwIfAborted();
    let stop!: () => void;
    const stopped = new Promise<never>((_, reject) => { stop = () => reject(context.signal.reason instanceof Error ? context.signal.reason : new Error("Stopped.")); });
    stopped.catch(() => undefined);
    context.signal.addEventListener("abort", stop, { once: true });
    const running = work(); running.catch(() => undefined);
    try { return await Promise.race([running, stopped]); }
    catch (error) {
      if (context.signal.aborted) {
        await this.release(context.missionId ?? "");
        // The step has lost its page; wait a moment for it to end, so that nothing of it happens after this.
        await within(running.then(() => undefined, () => undefined), CLOSE_MS, "").catch(() => undefined);
      }
      throw error;
    } finally { context.signal.removeEventListener("abort", stop); }
  }
  perform(action: string, params: Record<string, unknown>, context: ExecutionContext): Promise<CapabilityResult> {
    const owner: LiveOwner | null = context.missionId ? { kind: "mission", id: context.missionId } : this.owner;
    if (!this.live || !owner) return this.run(action, params, context);
    return this.live.step(owner, action, params, (shows) => this.run(action, params, context, shows));
  }
  private async run(action: string, params: Record<string, unknown>, context: ExecutionContext, shows?: (page: LivePage, browser: string) => void): Promise<CapabilityResult> {
    const who = context.missionId ?? "";
    const acquire = async (tabId?: unknown, fresh = false, opening = false) => { const got = await this.page(tabId, who, fresh, context.stepId, opening); context.signal.throwIfAborted(); shows?.(got.page as unknown as LivePage, this.channel ?? ""); return got; };
    context.signal.throwIfAborted();
    this.keepAlive();
    const timeout = Math.min(context.timeoutMs, 60_000);
    /** Bunny itself brought the tab here. */
    const arrived = (id: string, page: PwPage) => { const site = siteOf(page.url()); if (site) this.sites.set(id, site); };
    if (NEEDS_PAGE.has(action) && !params.tabId && !this.tabs.has(this.tabOf(who, context.stepId) ?? "")) throw new Error([...this.owners.values()].filter((one) => one === who).length > 1 ? "Several pages are open. Make this step depend on the step that opened its page." : "No page is open. Open an address first.");
    const evidenceOf = async (page: PwPage) => ({ url: page.url(), title: await page.title().catch(() => ""), retrievedAt: new Date().toISOString() });
    /** Clicks, and goes on in the page the site opened for it, if it opened one. */
    const clicking = async (id: string, page: PwPage, act: () => Promise<void>) => {
      let opened!: (page: PwPage) => void; const other = new Promise<PwPage>((done) => { opened = done; });
      const click = { who, stepId: context.stepId, opened, taken: false, closed: 0 };
      this.clicks.set(page, click);
      let next: PwPage | null = null;
      try { await act(); next = await Promise.race([other, new Promise<null>((done) => setTimeout(done, 400, null))]); }
      finally { this.clicks.delete(page); if (!next && click.taken) void other.then((late) => late.close()).catch(() => undefined); }
      context.signal.throwIfAborted();
      // From here on this step stands for the new page only, whatever another branch does with the old one.
      if (next && context.stepId) this.users.get(id)?.delete(context.stepId);
      const at = next ?? page, tab = next ? this.add(next, who, context.stepId) : id;
      if (next) shows?.(next as unknown as LivePage, this.channel ?? "");
      await at.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
      if (!next) safeUrl(at.url(), this.allowLoopback);
      arrived(tab, at);
      return { tab, at, note: `${next ? " The site opened a new page; the next steps work there." : ""}${click.closed ? ` Bunny closed ${click.closed} more page${click.closed > 1 ? "s" : ""} that the site opened.` : ""}` };
    };
    if (action === "browser.tabs") {
      const op = params.op;
      if (op === "new") { const { id, page } = await acquire(undefined, true); return { ok: true, status: "succeeded", summary: `Opened tab ${id}.`, output: { tabs: [{ id, url: page.url(), title: "" }] }, evidence: [`tab ${id}`] }; }
      if (op === "close") { const id = String(params.tabId ?? ""); const page = this.owners.get(id) === who ? this.tabs.get(id) : undefined; if (!page) throw new Error(`Unknown tab ${id}.`); await page.close(); this.forget(id); return { ok: true, status: "succeeded", summary: `Closed tab ${id}.`, output: { closed: id }, evidence: [`tab ${id} closed`] }; }
      if (op !== "list") throw new Error("op must be list, new or close.");
      const tabs = await Promise.all([...this.tabs].filter(([id, page]) => this.owners.get(id) === who && !page.isClosed()).map(async ([id, page]) => ({ id, url: page.url(), title: await page.title().catch(() => "") })));
      return { ok: true, status: "succeeded", summary: `${tabs.length} tab(s).`, output: { tabs }, evidence: [] };
    }
    if (action === "browser.navigate" || action === "browser.search") {
      const target = action === "browser.search"
        ? safeUrl(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(String(params.query ?? "").slice(0, 300))}`)
        : safeUrl(String(params.url ?? ""), this.allowLoopback);
      if (action === "browser.search" && !String(params.query ?? "").trim()) throw new Error("query is required.");
      const { id, page } = await acquire(params.tabId, false, true);
      context.signal.throwIfAborted();
      const response = await page.goto(target.toString(), { waitUntil: "domcontentloaded", timeout });
      if (await response?.headerValue("x-bunny-browser-blocked")) throw new Error("Bunny Browser blocked a private DNS destination or redirect before connection.");
      const finalUrl = safeUrl(page.url(), this.allowLoopback); // a redirect to a private host is refused too
      arrived(id, page); this.moved.delete(id);
      const facts = await evidenceOf(page);
      if (action === "browser.navigate") return { ok: true, status: "succeeded", summary: `Opened ${facts.title || finalUrl.toString()} (${response?.status() ?? "no status"}).`, output: { tabId: id, ...facts, status: response?.status() ?? null }, evidence: [`${facts.url} · "${facts.title}" · ${facts.retrievedAt}`] };
      const limit = Math.max(1, Math.min(25, Number(params.limit ?? 10) || 10));
      const results = (await page.locator("a.result__a").evaluateAll((nodes, max) => nodes.slice(0, Number(max)).map((node) => ({ title: (node as HTMLAnchorElement).innerText.trim(), url: (node as HTMLAnchorElement).href })), String(limit))) as { title: string; url: string }[];
      const decoded = results.map((row) => { try { const u = new URL(row.url); const real = u.searchParams.get("uddg"); return { title: row.title, url: real ?? row.url }; } catch { return row; } });
      const note = `# Search: ${String(params.query)}\nRetrieved ${facts.retrievedAt} from ${facts.url}\n\n${decoded.map((row, index) => `${index + 1}. ${row.title}\n   ${row.url}`).join("\n")}`;
      return { ok: decoded.length > 0, status: decoded.length ? "succeeded" : "failed", summary: decoded.length ? `${decoded.length} results for "${String(params.query)}".` : "The search page returned no parseable results.", output: { query: params.query, tabId: id, results: decoded, ...facts }, evidence: [`${facts.url} · ${facts.retrievedAt} · ${decoded.length} results`], artifacts: [{ type: "research_note", title: `Search: ${String(params.query).slice(0, 80)}`, inline: note, mediaType: "text/markdown" }], ...(decoded.length ? {} : { errorCategory: "capability_failed" as const }) };
    }
    const { id, page } = await acquire(params.tabId);
    context.signal.throwIfAborted();
    if (action === "browser.read") {
      const max = Math.max(500, Math.min(100_000, Number(params.maxChars ?? 20_000) || 20_000));
      const data = await page.evaluate((limit: number) => ({ text: (document.body?.innerText ?? "").slice(0, limit), headings: [...document.querySelectorAll("h1,h2,h3")].slice(0, 40).map((node) => (node as HTMLElement).innerText.trim()).filter(Boolean) }), max);
      const facts = await evidenceOf(page);
      const body = JSON.stringify({ ...facts, headings: data.headings, excerpt: data.text.slice(0, 4000) }, null, 2);
      return { ok: true, status: "succeeded", summary: `Read ${data.text.length} characters from ${facts.title || facts.url}.`, output: { tabId: id, ...facts, text: data.text, headings: data.headings }, evidence: [`${facts.url} · "${facts.title}" · ${facts.retrievedAt}`], artifacts: [{ type: "browser_evidence", title: `Page: ${facts.title || facts.url}`.slice(0, 120), inline: body, mediaType: "application/json" }] };
    }
    if (action === "browser.extract") {
      const selector = String(params.selector ?? ""); if (!selector) throw new Error("selector is required.");
      const attribute = typeof params.attribute === "string" && params.attribute ? params.attribute : null;
      const limit = Math.max(1, Math.min(500, Number(params.limit ?? 100) || 100));
      const items = (await page.locator(selector).evaluateAll((nodes, attr) => nodes.map((node) => attr ? node.getAttribute(attr) ?? "" : (node as HTMLElement).innerText.trim()), attribute)).slice(0, limit) as string[];
      return { ok: true, status: "succeeded", summary: `${items.length} item(s) for ${selector}.`, output: { tabId: id, url: page.url(), items }, evidence: [`${selector} on ${page.url()} → ${items.length}`] };
    }
    if (action === "browser.metadata") {
      const meta = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("meta[name],meta[property]")].slice(0, 60).map((node) => [node.getAttribute("name") ?? node.getAttribute("property") ?? "", node.getAttribute("content") ?? ""])), 0);
      const canonical = await page.evaluate(() => document.querySelector("link[rel=canonical]")?.getAttribute("href") ?? null, 0);
      const facts = await evidenceOf(page);
      return { ok: true, status: "succeeded", summary: `Metadata for ${facts.title || facts.url}.`, output: { tabId: id, ...facts, canonical, meta }, evidence: [`${facts.url} · ${facts.retrievedAt}`] };
    }
    // A step without an answer of its own can only get here when the move was noticed after it was let through.
    if (GIVES.has(action) && !(action === "browser.download" && params.url) && who && (context.skill || !context.answered) && this.moved.has(id))
      throw new Error(`The page went from ${this.moved.get(id)} to ${this.sites.get(id) ?? "another site"} by itself, so nothing was clicked or typed.${context.skill ? " A skill is not asked about in the middle: do this with steps of their own." : ""}`);
    if (action === "browser.click") {
      const { locator, how } = this.locate(page, action, params);
      const { tab, at, note } = await clicking(id, page, () => this.on(id, locator, Math.min(timeout, 15_000), (element) => element.click({ timeout: Math.min(timeout, 15_000) })));
      this.moved.delete(id);
      return { ok: true, status: "succeeded", summary: `Clicked ${how}.${note}`, output: { tabId: tab, url: at.url(), title: await at.title().catch(() => "") }, evidence: [`click ${how} → ${at.url()}`] };
    }
    if (action === "browser.type") {
      const text = typeof params.text === "string" ? params.text : null; if (text === null) throw new Error("text is required.");
      const { locator, how } = this.locate(page, action, params);
      const site = this.sites.get(id);
      await this.on(id, locator, Math.min(timeout, 15_000), (field) => field.fill(text, { timeout: Math.min(timeout, 15_000) }));
      let tab = id, at = page, note = "";
      if (params.submit === true) ({ tab, at, note } = await clicking(id, page, async () => (await this.hold(id, locator, 5_000, site)).press("Enter", { timeout: 5_000 })));
      this.moved.delete(id);
      return { ok: true, status: "succeeded", summary: `Filled ${how} (${text.length} characters)${params.submit === true ? " and pressed Enter" : ""}.${note}`, output: { tabId: tab, url: at.url() }, evidence: [`fill ${how}`] };
    }
    if (action === "browser.wait") {
      if (typeof params.selector === "string" && params.selector) await page.locator(params.selector).first().waitFor({ timeout, state: "visible" });
      else if (typeof params.text === "string" && params.text) await page.getByText(params.text).first().waitFor({ timeout, state: "visible" });
      else await page.waitForLoadState(["load", "domcontentloaded", "networkidle"].includes(String(params.state)) ? String(params.state) : "load", { timeout });
      // The plan waited for this page, also when the site itself went on to it. On another site the owner is asked before anything is typed.
      const was = this.moved.get(id) ?? this.sites.get(id), now = siteOf(page.url());
      // A page without an address of its own is not back yet.
      if (was && !sameSite(was, now)) this.moved.set(id, was); else this.moved.delete(id);
      arrived(id, page);
      return { ok: true, status: "succeeded", summary: "Condition met.", output: { tabId: id, url: page.url() }, evidence: [`wait satisfied on ${page.url()}`] };
    }
    if (action === "browser.screenshot") {
      const folder = join(this.dataDirectory, "artifacts", context.missionId ? context.missionId.slice(0, 36) : "direct"); mkdirSync(folder, { recursive: true });
      const path = join(folder, `screenshot-${Date.now()}.png`);
      await page.screenshot({ path, fullPage: params.fullPage === true });
      const facts = await evidenceOf(page);
      return { ok: true, status: "succeeded", summary: `Screenshot of ${facts.title || facts.url}.`, output: { tabId: id, path, ...facts }, evidence: [`${path} · ${facts.url}`], artifacts: [{ type: "screenshot", title: `Screenshot: ${facts.title || facts.url}`.slice(0, 120), path, mediaType: "image/png" }] };
    }
    if (action === "browser.download") {
      const folder = join(this.dataDirectory, "artifacts", context.missionId ? context.missionId.slice(0, 36) : "direct", "downloads"); mkdirSync(folder, { recursive: true });
      this.wanted.add(page);
      try {
      const waiting = page.waitForEvent("download", { timeout: Math.min(timeout, 60_000) });
      // A refused URL, a navigation error or a missing control abandons this wait. Unhandled, its later timeout
      // rejection ended the whole Host process (M-A-1); the success path still awaits it below.
      waiting.catch(() => {});
      if (typeof params.url === "string" && params.url) {
        const url = safeUrl(params.url, this.allowLoopback);
        // Navigating to a file URL raises "Download is starting"; the download event still fires.
        await page.goto(url.toString(), { waitUntil: "commit", timeout }).catch((error: Error) => { if (!/download/i.test(error.message)) throw error; });
      } else { const { locator } = this.locate(page, action, params); await this.on(id, locator, 15_000, (element) => element.click({ timeout: 15_000 })); }
      const download = await waiting;
      if (!params.url) this.moved.delete(id);
      const filename = download.suggestedFilename().replace(/[\\/:*?"<>|]+/g, "_").slice(0, 120) || "download";
      const path = join(folder, `${Date.now()}-${filename}`);
      const incoming = join(this.profile ?? join(this.dataDirectory, "browser-profile"), "bunny-downloads"), before = folderBytes(incoming);
      let tooLarge = false;
      const cancel = () => { void download.cancel().catch(() => undefined); };
      const watch = setInterval(() => { if (folderBytes(incoming) - before > MOST_DOWNLOAD_BYTES) { tooLarge = true; cancel(); } }, 500);
      context.signal.addEventListener("abort", cancel, { once: true });
      try { await download.saveAs(path); }
      catch (error) { if (tooLarge) throw new Error(`The file is larger than ${MOST_DOWNLOAD_BYTES / 1e6} MB, so Bunny stopped the download.`); throw error; }
      finally { clearInterval(watch); context.signal.removeEventListener("abort", cancel); }
      return { ok: true, status: "succeeded", summary: `Downloaded ${filename}.`, output: { path, filename, url: download.url() }, evidence: [`${download.url()} → ${path}`], artifacts: [{ type: "download", title: filename, path, mediaType: "application/octet-stream" }] };
      } finally { this.wanted.delete(page); }
    }
    return { ok: false, status: "unsupported", summary: `${action} is not supported.`, output: null, evidence: [] };
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    const done = (async () => {
      const failures: unknown[] = [];
      const children = [...this.sessions.entries()];
      const results = await Promise.allSettled(children.map(([, session]) => session.close()));
      results.forEach((result, index) => {
        if (result.status === "fulfilled") this.sessions.delete(children[index][0]);
        else failures.push(result.reason);
      });
      if (this.idle) clearTimeout(this.idle);
      // A cancellation can arrive while Chromium is starting. Wait until ownership is known.
      await within(Promise.allSettled([...this.acquiring]), CLOSE_MS, "").catch(() => undefined);
      if (this.starting) await this.starting.catch(() => undefined);
      if (this.context) {
        try { await this.context.close(); this.context = null; for (const id of [...this.tabs.keys()]) this.forget(id); }
        catch (error) { failures.push(error); }
      }
      if (this.proxy) {
        try { await this.proxy.close(); this.proxy = null; }
        catch (error) { failures.push(error); }
      }
      if (failures.length) throw new AggregateError(failures, "Browser capability cleanup failed.");
    })().finally(() => { this.closing = null; });
    this.closing = done;
    return done;
  }
}
