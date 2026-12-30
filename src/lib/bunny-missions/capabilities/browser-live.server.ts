/**
 * What the owner sees of Bunny's own browser while it works: the page as a picture, its address and the steps. It is held
 * in memory for this Host's lifetime only, never written to disk or to the journal, and only the workstation may read it.
 */
export type LivePage = { url(): string; title(): Promise<string>; isClosed(): boolean; screenshot(options: Record<string, unknown>): Promise<unknown> };
export type LiveOwner = { kind: "mission" | "ptask"; id: string };
type Step = { at: number; text: string; state: "running" | "done" | "failed" };
type Picture = { at: number; type: "image/jpeg"; data: string };
type Entry = { owner: LiveOwner; page: LivePage | null; browser: string; title: string; url: string; startedAt: number; updatedAt: number; steps: Step[]; picture: Picture | null; taking: Promise<void> | null };
export type LiveSession = { id: string; kind: LiveOwner["kind"]; workId: string; open: boolean; browser: string; title: string; url: string; startedAt: number; updatedAt: number; steps: Step[] };

const MAX_SESSIONS = 8, MAX_STEPS = 60, FRESH_MS = 700, WATCHED_MS = 5_000, ANSWER_MS = 2_500;
const text = (value: unknown, max = 80) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
/** Host and path only: a query can carry what was searched for or a token. */
const place = (raw: unknown) => { try { const url = new URL(String(raw)); return `${url.host}${url.pathname === "/" ? "" : url.pathname}`.slice(0, 120); } catch { return "a page"; } };
/** The address as shown: without sign-in names, query and fragment, and never longer than a line can use. */
const address = (raw: string) => { try { const url = new URL(raw); return (url.host ? `${url.protocol}//${url.host}${url.pathname}` : url.protocol === "about:" ? "" : url.protocol).slice(0, 500); } catch { return ""; } };
/** Plain words for one step. What is typed into a page is never repeated. */
export function stepText(action: string, params: Record<string, unknown>): string {
  const target = text(params.name) || text(params.label) || text(params.placeholder) || text(params.text);
  switch (action) {
    case "browser.navigate": return `Opening ${place(params.url)}`;
    case "browser.search": return `Searching the web for “${text(params.query)}”`;
    case "browser.read": return "Reading the page";
    case "browser.extract": return "Picking out details";
    case "browser.metadata": return "Reading the page details";
    case "browser.click": return target ? `Clicking “${target}”` : "Clicking on the page";
    case "browser.type": { const field = text(params.label) || text(params.placeholder) || text(params.name); return field ? `Filling in “${field}”` : "Filling in a field"; }
    case "browser.wait": return "Waiting for the page";
    case "browser.screenshot": return "Taking a screenshot";
    case "browser.download": return "Downloading a file";
    default: return "Working with tabs";
  }
}

export class BrowserLive {
  private entries = new Map<string, Entry>();
  private watchedAt = -Infinity;
  readonly now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }
  private open(entry: Entry) { return !!entry.page && !entry.page.isClosed(); }
  /**
   * Runs one browser action and notes it. The view never changes the action's result and never makes it wait. The action
   * names the page it is about to use: Missions can share a browser, and a page belongs to the work that used it last.
   */
  async step<T extends { ok: boolean }>(owner: LiveOwner, action: string, params: Record<string, unknown>, run: (use: (page: LivePage, browser: string) => void) => Promise<T>): Promise<T> {
    const id = `${owner.kind}:${owner.id}`, at = this.now();
    const entry: Entry = this.entries.get(id) ?? { owner, page: null, browser: "", title: "", url: "", startedAt: at, updatedAt: at, steps: [], picture: null, taking: null };
    this.entries.delete(id); this.entries.set(id, entry); // newest last
    for (const [key, old] of this.entries) { if (this.entries.size <= MAX_SESSIONS) break; if (key !== id && !this.open(old)) this.entries.delete(key); }
    const step: Step = { at, text: stepText(action, params), state: "running" };
    entry.steps.push(step); if (entry.steps.length > MAX_STEPS) entry.steps.shift();
    entry.updatedAt = at;
    const use = (page: LivePage, browser: string) => {
      // The earlier work keeps its last picture, but no longer sees this page.
      for (const other of this.entries.values()) if (other !== entry && other.page === page) other.page = null;
      if (entry.page !== page) entry.taking = null; // a page that hangs does not hold up the next one
      entry.page = page; entry.browser = browser;
    };
    try {
      const result = await run(use);
      step.state = result.ok ? "done" : "failed";
      return result;
    } catch (error) { step.state = "failed"; throw error; }
    finally {
      entry.updatedAt = this.now();
      try { if (entry.page) entry.url = address(entry.page.url()); } catch { /* the view is extra */ }
      // While somebody looks, the page after this step is caught early: a short task may close it soon.
      if (this.now() - this.watchedAt < WATCHED_MS) void this.take(entry);
    }
  }
  /** At most one picture at a time for each work, also when a busy page does not answer. Never rejects. */
  private take(entry: Entry): Promise<void> {
    if (entry.taking) return entry.taking;
    const page = entry.page;
    if (!page || page.isClosed()) return Promise.resolve();
    const mine = () => entry.page === page;
    const title = async () => { const said = await page.title(); if (mine()) entry.title = text(said, 200); };
    const picture = async () => {
      const bytes = await page.screenshot({ type: "jpeg", quality: 60, fullPage: false, timeout: 2_000 }) as Buffer;
      if (mine()) entry.picture = { at: this.now(), type: "image/jpeg", data: Buffer.from(bytes).toString("base64") };
    };
    // Closed or busy: the last picture stays.
    const taking: Promise<void> = Promise.allSettled([title(), picture()]).then(() => { if (entry.taking === taking) entry.taking = null; });
    return (entry.taking = taking);
  }
  /** Everything to show, newest first, and the picture of one session. */
  async view(id?: string): Promise<{ sessions: LiveSession[]; picture: (Picture & { id: string }) | null }> {
    this.watchedAt = this.now();
    const chosen = id ? this.entries.get(id) : undefined;
    if (chosen && this.open(chosen) && this.now() - (chosen.picture?.at ?? 0) >= FRESH_MS) {
      try { chosen.url = address(chosen.page!.url()); } catch { /* the last address stays */ }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([this.take(chosen), new Promise<void>((done) => { timer = setTimeout(done, ANSWER_MS); })]);
      clearTimeout(timer);
    }
    const sessions = [...this.entries].reverse().map(([key, e]) => ({ id: key, kind: e.owner.kind, workId: e.owner.id, open: this.open(e), browser: e.browser, title: e.title, url: e.url, startedAt: e.startedAt, updatedAt: e.updatedAt, steps: e.steps.map((s) => ({ ...s })) }));
    return { sessions, picture: chosen?.picture ? { ...chosen.picture, id: id! } : null };
  }
}
