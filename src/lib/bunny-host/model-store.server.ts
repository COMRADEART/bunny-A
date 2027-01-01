import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isRemoteOllamaTag } from "../orch/exec.server.ts";
import { ollamaDelete, ollamaInfo, ollamaPull } from "../orch/model-gateway.server.ts";
import { CodedRefusal } from "./device-authority.server.ts";
import { bestQuant, type Computer, type Fit, fitOf, manifestUrl, modelName, SUGGESTED } from "./model-store.ts";

const SCHEMA = "bunny.model-store.v1";
/** Ollama says something every moment while it loads; checking a very large file can take minutes without a word. */
const SILENT_MS = 10 * 60_000;
const ASK_MS = 15_000;
const HUB = "https://huggingface.co";

const OFFLINE = "The model service could not be reached. Check the internet connection and try again.";
const NO_OLLAMA = "Ollama does not answer. Start Ollama, then try again.";
const BROKE = "The download broke off. Press Continue to go on from there.";

export type DownloadStatus = "waiting" | "running" | "stopped" | "failed" | "done";
export interface Download { name: string; status: DownloadStatus; got: number; size: number; reason: string | null; at: number }
interface Offer { name: string; size: number | null; licence: string | null }
interface Found extends Offer { publisher: string; downloads: number; locked: boolean }

export interface ModelStoreDeps {
  stateFile: string;
  /** The Ollama of this computer. */
  base(): string;
  computer(): Promise<Computer>;
  /** Asks the registries. Only they are ever asked. */
  fetch(url: string, signal: AbortSignal): Promise<Response>;
  /** Why models must stay as they are now, or null. */
  busy(): string | null;
  /** The levels of thinking a model offers and the one the owner chose, in words. */
  thinking(model: string): Promise<{ levels: string[]; level: string | null }>;
  /** The installed models changed. */
  changed(): Promise<void>;
  onUpdate(type: string, detail: string): void;
}

const refuse = (message: string, status = 409, code = "MODEL_STORE_REFUSED") => new CodedRefusal(code, message, status);
const whole = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);

/** Finds, downloads and deletes the models of the Ollama on this computer. Nothing here starts without the owner. */
export class ModelStore {
  private computer: Computer | null = null;
  private installed: { name: string; size: number; levels: string[]; level: string | null }[] = [];
  private offers = new Map<string, Offer>();
  private found: { words: string; models: Found[]; problem: string | null } | null = null;
  private problem: string | null = null;
  private downloads: Download[] = [];
  private live: { name: string; stop: AbortController; over: Promise<void> } | null = null;
  private searches = 0;
  private closed = false;
  private readonly deps: ModelStoreDeps;

  constructor(deps: ModelStoreDeps) {
    this.deps = deps;
    try {
      const kept = JSON.parse(readFileSync(deps.stateFile, "utf8")) as { schema?: string; downloads?: Download[] };
      if (kept.schema === SCHEMA && Array.isArray(kept.downloads)) this.downloads = kept.downloads.filter((row) => typeof row?.name === "string" && modelName(row.name) === row.name && row.status !== "done")
        .map((row) => (row.status === "running" || row.status === "waiting" ? { ...row, status: "stopped", reason: "Bunny was restarted. Press Continue to go on." } : row));
    } catch { /* none yet */ }
  }

  snapshot() {
    const computer = this.computer, here = new Set(this.installed.map((row) => row.name));
    const fit = (size: number | null, installed: boolean): Fit | null => (computer && size !== null ? fitOf(size, computer, installed) : null);
    return {
      schema: SCHEMA,
      computer,
      problem: this.problem,
      installed: this.installed.map((row) => ({ ...row, fit: fit(row.size, true) })),
      suggested: SUGGESTED.map((one) => {
        const offer = this.offers.get(one.name), installed = here.has(one.name);
        return { ...one, size: offer?.size ?? null, licence: offer?.licence ?? null, installed, fit: fit(offer?.size ?? null, installed) };
      }),
      found: this.found && { ...this.found, models: this.found.models.map((row) => ({ ...row, installed: here.has(row.name), fit: fit(row.size, here.has(row.name)) })) },
      downloads: this.downloads.map((row) => ({ ...row })),
    };
  }

  /** The owner opened the page: what is installed, what fits, and how large the suggestions are. */
  async open(): Promise<void> {
    await this.look();
    const missing = SUGGESTED.filter((one) => !this.offers.has(one.name));
    const results = await Promise.allSettled(missing.map((one) => this.offer(one.name)));
    results.forEach((result, at) => { if (result.status === "fulfilled" && result.value) this.offers.set(missing[at]!.name, result.value); });
    if (results.some((result) => result.status === "rejected")) this.problem ??= OFFLINE;
  }

  private async look(): Promise<void> {
    this.problem = null;
    [this.computer] = await Promise.all([this.deps.computer(), this.readInstalled().catch(() => { this.problem = NO_OLLAMA; })]);
  }

  private async readInstalled(): Promise<void> {
    const response = await ollamaInfo(this.deps.base(), "/api/tags", AbortSignal.timeout(4_000));
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const tags = ((await response.json()) as { models?: { name?: string; size?: number; remote_host?: unknown; remote_model?: unknown }[] }).models ?? [];
    this.installed = await Promise.all(tags.filter((tag) => tag.name && !isRemoteOllamaTag(tag)).map((tag) => ({ name: tag.name!, size: whole(tag.size) })).sort((a, b) => a.name.localeCompare(b.name)).map(async (row) => ({ ...row, ...(await this.deps.thinking(row.name).catch(() => ({ levels: [], level: null }))) })));
  }

  /** The owner chose how much a model thinks: the list says so. */
  async thinkingChanged(): Promise<void> { await this.readInstalled().catch(() => { this.problem = NO_OLLAMA; }); }

  /** The exact size of a model, before anything of it is downloaded. Null when there is no such model. */
  private async offer(name: string): Promise<Offer | null> {
    const response = await this.deps.fetch(manifestUrl(name), AbortSignal.timeout(ASK_MS));
    if ([400, 401, 403, 404].includes(response.status)) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const layers = ((await response.json()) as { layers?: { size?: number; mediaType?: string; digest?: string }[] }).layers;
    if (!Array.isArray(layers) || !layers.some((layer) => layer.mediaType?.endsWith(".model"))) return null;
    return { name, size: layers.reduce((sum, layer) => sum + whole(layer.size), 0), licence: await this.licence(name, layers.find((layer) => layer.mediaType?.endsWith(".license"))?.digest) };
  }

  /** The title of the licence, which stands in its first line. Null when it cannot be read: the size matters more. */
  private async licence(name: string, digest: string | undefined): Promise<string | null> {
    if (!digest || !/^sha256:[0-9a-f]{64}$/.test(digest)) return null;
    try {
      const response = await this.deps.fetch(manifestUrl(name).replace(/\/manifests\/[^/]+$/, `/blobs/${digest}`), AbortSignal.timeout(ASK_MS));
      const title = response.ok ? (await response.text()).split("\n").map((line) => line.replace(/^[#\s]+/, "").trim()).find(Boolean) : null;
      return title && title.length <= 80 ? title : null;
    } catch { return null; }
  }

  async search(raw: string): Promise<void> {
    const words = raw.trim().slice(0, 100), turn = ++this.searches;
    if (!words) { this.found = null; return; }
    const query = new URLSearchParams({ search: words, filter: "gguf", sort: "downloads", limit: "15" });
    for (const field of ["siblings", "gated", "downloads", "cardData", "pipeline_tag"]) query.append("expand[]", field);
    let found: typeof this.found;
    try {
      const response = await this.deps.fetch(`${HUB}/api/models?${query}`, AbortSignal.timeout(ASK_MS));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const rows = (await response.json()) as { id?: string; gated?: unknown; downloads?: number; pipeline_tag?: string; cardData?: { license?: unknown }; siblings?: { rfilename?: string }[] }[];
      const usable = rows.flatMap((row) => {
        // Only models that write or that search; Ollama cannot run the ones that make pictures or sound.
        if (row.pipeline_tag && !/^(?:text-generation|image-text-to-text|any-to-any|feature-extraction|sentence-similarity)$/.test(row.pipeline_tag)) return [];
        const quant = bestQuant((row.siblings ?? []).flatMap((file) => file.rfilename ?? [])), name = quant && row.id ? modelName(`hf.co/${row.id}:${quant}`) : null;
        return name ? [{ name, publisher: row.id!.split("/")[0]!, downloads: whole(row.downloads), locked: !!row.gated, licence: typeof row.cardData?.license === "string" ? row.cardData.license.slice(0, 60) : null, size: null as number | null }] : [];
      });
      await Promise.all(usable.map(async (row) => { if (!row.locked) row.size = (await this.offer(row.name).catch(() => null))?.size ?? null; }));
      found = { words, models: usable.filter((row) => row.locked || row.size !== null), problem: null };
    } catch { found = { words, models: [], problem: OFFLINE }; }
    if (turn !== this.searches) return; // the owner searched for something else meanwhile
    this.computer ??= await this.deps.computer();
    this.found = found;
  }

  async download(raw: string, anyway = false): Promise<void> {
    const name = modelName(raw);
    if (!name) throw refuse("That is not the name of a model that can run on this computer. Example: qwen3.5:9b", 400);
    const active = () => this.downloads.some((row) => row.name === name && (row.status === "running" || row.status === "waiting"));
    if (active()) throw refuse("This model is already being downloaded.");
    const offer = await this.offer(name).catch(() => { throw refuse(OFFLINE, 502); });
    if (!offer?.size) throw refuse("There is no such model, or it needs an account at Hugging Face.", 404);
    this.computer = await this.deps.computer();
    // What an earlier try already loaded is on the disk.
    const before = this.downloads.find((row) => row.name === name), fit = fitOf(offer.size, { ...this.computer, diskFree: this.computer.diskFree + (before?.got ?? 0) });
    if (fit === "disk") throw refuse("There is not enough free space on the disk for this model.", 409, "MODEL_NO_DISK");
    if (fit === "big" && !anyway) throw refuse("This model is too big for the memory of this computer. It would be very slow or not start.", 409, "MODEL_TOO_BIG");
    if (active()) throw refuse("This model is already being downloaded.");
    this.downloads = [...this.downloads.filter((row) => row.name !== name && row.status !== "done"), { name, status: "waiting", got: Math.min(before?.got ?? 0, offer.size), size: offer.size, reason: null, at: Date.now() }];
    this.save();
    this.next();
  }

  /** Ends a download. What is loaded so far stays, so it can go on later. One that is not running leaves the list. */
  stop(raw: string): void {
    const name = modelName(raw), row = this.downloads.find((one) => one.name === name);
    if (!row) throw refuse("This model is not being downloaded.", 404);
    if (row.status === "running") { this.set(row, "stopped", null); this.live?.stop.abort("stopped"); }
    else if (row.status === "waiting") this.set(row, "stopped", null);
    else { this.downloads = this.downloads.filter((one) => one !== row); this.save(); }
  }

  async remove(raw: string): Promise<void> {
    const name = raw.trim(), busy = this.deps.busy();
    if (busy) throw refuse(busy);
    await this.readInstalled().catch(() => { throw refuse(NO_OLLAMA, 502); });
    if (!this.installed.some((row) => row.name === name)) throw refuse("This model is not installed.", 404);
    const response = await ollamaDelete(this.deps.base(), name, AbortSignal.timeout(60_000)).catch(() => { throw refuse(NO_OLLAMA, 502); });
    if (!response.ok && response.status !== 404) throw refuse("Ollama could not delete this model.", 502);
    this.deps.onUpdate("models.deleted", name);
    await this.refresh();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.live?.stop.abort("closed");
    await this.live?.over;
  }

  private async refresh(): Promise<void> {
    await this.look();
    await this.deps.changed().catch(() => undefined); // the next regular look finds it too
  }

  private set(row: Download, status: DownloadStatus, reason: string | null): void {
    row.status = status; row.reason = reason; row.at = Date.now();
    this.save();
    if (status !== "running") this.deps.onUpdate(`models.${status}`, row.name);
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.deps.stateFile), { recursive: true });
      writeFileSync(`${this.deps.stateFile}.tmp`, JSON.stringify({ schema: SCHEMA, downloads: this.downloads }), { mode: 0o600 });
      renameSync(`${this.deps.stateFile}.tmp`, this.deps.stateFile);
    } catch { /* the download itself goes on */ }
  }

  /** One at a time: two would only share the same line. */
  private next(): void {
    if (this.live || this.closed) return;
    const row = this.downloads.find((one) => one.status === "waiting");
    if (!row) return;
    const stop = new AbortController();
    this.set(row, "running", null);
    const over = this.pull(row, stop).catch(() => { if (row.status === "running") this.set(row, "failed", BROKE); }).finally(() => { this.live = null; this.next(); });
    this.live = { name: row.name, stop, over };
  }

  private async pull(row: Download, stop: AbortController): Promise<void> {
    let quiet = setTimeout(() => stop.abort("silent"), SILENT_MS);
    const parts = new Map<string, number>();
    let ended = false, said: string | null = null;
    const line = (text: string) => {
      if (!text.trim()) return;
      const part = JSON.parse(text) as { status?: string; digest?: string; completed?: number; error?: string };
      if (part.error) said = part.error;
      if (part.status === "success") ended = true;
      if (part.digest && part.completed !== undefined) {
        parts.set(part.digest, whole(part.completed));
        // After "Continue" Ollama counts up again what is already here: the bar does not jump back for that.
        row.got = Math.min(row.size, Math.max(row.got, [...parts.values()].reduce((sum, bytes) => sum + bytes, 0)));
      }
    };
    try {
      const response = await ollamaPull(this.deps.base(), row.name, stop.signal).catch((error: unknown) => { if (stop.signal.aborted) throw error; said = NO_OLLAMA; return null; });
      if (response?.body) {
        const decoder = new TextDecoder(), reader = response.body.getReader(); let rest = "";
        for (let part = await reader.read(); !part.done; part = await reader.read()) {
          clearTimeout(quiet); quiet = setTimeout(() => stop.abort("silent"), SILENT_MS);
          const lines = (rest + decoder.decode(part.value, { stream: true })).split("\n");
          rest = lines.pop()!;
          lines.forEach(line);
        }
        line(rest);
      }
    } catch (error) {
      if (stop.signal.reason === "closed") { row.status = "waiting"; this.save(); return; } // the next start says so
      if (row.status !== "running") return; // the owner stopped it
      if (!said) throw error;
    } finally { clearTimeout(quiet); }
    if (row.status !== "running") return;
    if (!ended || said) return this.set(row, "failed", this.words(said));
    row.got = row.size;
    this.set(row, "done", null);
    await this.refresh();
  }

  /** Ollama's own words can hold paths and addresses, so they are only compared. */
  private words(said: string | null): string {
    if (said === NO_OLLAMA) return NO_OLLAMA;
    if (/newer version|requires? .*upgrade|412/i.test(said ?? "")) return "This model needs a newer Ollama. Update Ollama, then press Continue.";
    if (/no space|disk/i.test(said ?? "")) return "The disk is full. Make room, then press Continue.";
    if (/not exist|not found|unauthorized|access/i.test(said ?? "")) return "There is no such model, or it needs an account at Hugging Face.";
    return BROKE;
  }
}
