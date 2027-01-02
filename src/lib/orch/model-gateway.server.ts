import { join, resolve } from "node:path";
import { developmentStateDirectory } from "../bunny-host/state-paths.server.ts";
import { engineBinary, engineFile, engineTakes } from "./engine-models.server.ts";
import { EngineProcess, freeMemory, PLACE_TOKENS } from "./engine-process.server.ts";
import { localInference, type InferenceClass, type Release } from "./local-inference.ts";

/**
 * The only door to Ollama. Every request for its address, its lists and its answers goes through here, so that there is one
 * setting (OLLAMA_HOST), one queue and one count of the tokens. `scripts/import-boundaries.test.mjs` fails when another file
 * talks to Ollama itself. Bunny's own engine stands behind the same door, for the models that engineTakes names. Hosted models have a door of their own, `ma4/transport.server.ts`, behind the cloud approvals.
 */

const DEFAULT = "http://127.0.0.1:11434";

/** OLLAMA_HOST as Ollama itself accepts it: the scheme is optional, and a listen-on-all address is dialed on loopback. */
export function ollamaBaseUrl(raw: string | undefined = process.env.OLLAMA_HOST): string {
  const value = raw?.trim() || DEFAULT;
  // Without a scheme the port of Ollama is meant, not the one of the web.
  const url = (/^https?:\/\//i.test(value) ? value : `http://${value.replace(/^(\[[^\]]*\]|[^:/]+)(?=\/|$)/, "$1:11434")}`).replace(/\/+$/, "");
  return url.replace(/^(https?:\/\/)(?:0\.0\.0\.0|\[::\])(?=[:/]|$)/i, "$1127.0.0.1");
}
export const onThisMachine = (base: string) => {
  try { return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname); } catch { return false; }
};
/**
 * The Ollama of this computer. Tasks that Bunny calls local use it: they keep running here, also when OLLAMA_HOST names
 * another machine.
 */
export const localOllamaUrl = (): string => { const base = ollamaBaseUrl(); return onThisMachine(base) ? base : DEFAULT; };

const post = (body: object, signal: AbortSignal): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });

/** What Ollama knows about itself and its models. Answers at once, so it never waits in the queue. */
export const ollamaInfo = (base: string, path: "/api/tags" | "/api/ps" | "/api/version", signal: AbortSignal): Promise<Response> => fetch(`${base}${path}`, { signal });
export const ollamaShow = (base: string, model: string, signal: AbortSignal): Promise<Response> => fetch(`${base}/api/show`, post({ model }, signal));
/** Vectors for a search. The model for it is tiny and stays beside the others, so this does not wait either. */
export const ollamaEmbed = (base: string, model: string, input: string[], signal: AbortSignal): Promise<Response> => fetch(`${base}/api/embed`, post({ model, input }, signal));
/** Takes a model out of the memory. */
export const ollamaUnload = (base: string, model: string): Promise<void> =>
  onThisMachine(base) && engineTakes(model, {}) ? engine?.unload(model) ?? Promise.resolve() : unloadAtOllama(base, model);
const unloadAtOllama = async (base: string, model: string): Promise<void> => { await fetch(`${base}/api/generate`, post({ model, keep_alive: 0 }, AbortSignal.timeout(10_000))); };

/** Downloads a model, or goes on with a download that broke off. Ollama reports each part, one line at a time, and stops when the request does. */
export const ollamaPull = (base: string, model: string, signal: AbortSignal): Promise<Response> => fetch(`${base}/api/pull`, post({ model, stream: true }, signal));
export const ollamaDelete = (base: string, model: string, signal: AbortSignal): Promise<Response> => fetch(`${base}/api/delete`, { ...post({ model }, signal), method: "DELETE" });

export type TokenCount = (read: number | undefined, written: number | undefined) => void;
export interface Generation {
  base: string;
  path: "/api/chat" | "/api/generate";
  body: object;
  /** "interactive" when the owner waits for it now. It never waits for "background" work. */
  cls: InferenceClass;
  signal: AbortSignal;
  /** Counted from the moment it is this request's turn, and once more when it shared the model: other work is not the model being slow. */
  timeoutMs?: number;
  /** Told what Ollama itself reported at the end of an answer. Null only where the caller keeps the whole receipt. */
  count: TokenCount | null;
  id?: string;
  /** It is this request's turn. `shared` says later whether other work ran beside it. */
  started?: (shared: () => boolean) => void;
}

let calls = 0;
const KEPT = 64 * 1024;

/** Calls `expire` after `ms`, or after twice that when the request shared the model with others. Returns what stops the clock. */
export function timeLimit(ms: number, shared: () => boolean, expire: () => void): () => void {
  let timer = setTimeout(() => { if (shared()) timer = setTimeout(expire, ms).unref(); else expire(); }, ms).unref();
  return () => clearTimeout(timer);
}

/**
 * Ollama's engine for Apple computers divides the memory when it opens a model: the longer the conversations it is opened
 * for, the fewer it answers at once, and only one when nothing is said. This size leaves room for several and is no limit:
 * a longer conversation is still read whole.
 */
const OPEN_FOR = 16_384;
const same = (name: string | undefined, model: string) => name === model || name === `${model}:latest`;
type Listed = { models?: { name?: string; size?: number; expires_at?: string; details?: { format?: string }; remote_host?: string }[] };
async function openForSeveral(base: string, model: string, signal: AbortSignal): Promise<void> {
  try {
    const list = async (path: "/api/ps" | "/api/tags") => ((await (await ollamaInfo(base, path, AbortSignal.any([signal, AbortSignal.timeout(2_000)]))).json()) as Listed).models ?? [];
    if ((await list("/api/ps")).some((one) => same(one.name, model))) return;
    const found = (await list("/api/tags")).find((one) => same(one.name, model));
    if (found?.details?.format !== "safetensors" || found.remote_host) return;
    await (await fetch(`${base}/api/generate`, post({ model, options: { num_ctx: OPEN_FOR } }, signal))).body?.cancel();
  } catch { /* the request itself opens the model, and says what is wrong */ }
}

let engine: EngineProcess | null = null;
const engineProcess = () => engine ??= new EngineProcess({
  binary: engineBinary(), freeMemory, makeRoom: roomFromOllama,
  cacheDir: join(resolve(process.env.BUNNY_HOST_DATA_DIRECTORY ?? developmentStateDirectory()), "engine-cache"),
});
/** Ends Bunny's own engine, with the Host. */
export const closeEngine = async (): Promise<void> => { const old = engine; engine = null; await old?.close(); };
/** The longest conversation the engine reads for this model, in tokens, or would read when it opens it. Null when it is Ollama's. */
export const engineContextTokens = (base: string, model: string): number | null =>
  onThisMachine(base) && engineTakes(model, {}) ? engine?.context(model) ?? PLACE_TOKENS : null;
/** Which local engine answers this request: Bunny's own engine or Ollama. */
export const localModelRunner = (base: string, model: string, body: object = {}): "bunny-engine" | "ollama" =>
  onThisMachine(base) && engineTakes(model, body) ? "bunny-engine" : "ollama";

type Use = { base: string; model: string };
/** Bunny's own requests that Ollama is answering on this computer, and the one that ended last. */
const atOllama = new Map<Release, Use>();
let lastAtOllama: (Use & { ended: number }) | null = null;
/** How long Ollama keeps a model after its last use, and a little time for what Bunny sends beside its requests. */
const OLLAMA_KEEPS_MS = 5 * 60_000 + 5_000, UNLOAD_MS = 10_000;
/**
 * Takes Ollama's model out of the memory when the engine misses so many bytes, but only the one that Bunny used last, and when
 * nothing speaks for somebody else using it: another Bunny or another app on this computer may work with Ollama too.
 */
export async function roomFromOllama(missing: number): Promise<void> {
  const last = lastAtOllama;
  if (!last) return;
  const listed = async () => ((await (await ollamaInfo(last.base, "/api/ps", AbortSignal.timeout(2_000))).json()) as Listed).models?.find((one) => same(one.name, last.model));
  try {
    const loaded = await listed();
    if (atOllama.size || !loaded || (loaded.size ?? 0) < missing) return;
    // Kept longer than after Bunny's own use: somebody else used it since.
    if (!(Date.parse(loaded.expires_at ?? "") <= last.ended + OLLAMA_KEEPS_MS)) return;
    await unloadAtOllama(last.base, last.model);
    for (const end = Date.now() + UNLOAD_MS; Date.now() < end && await listed();) await new Promise((done) => setTimeout(done, 200));
  } catch { /* the memory is measured again, and that decides */ }
}

const PROBE_MS = 2_500, PROBE_AGAIN_MS = 60_000;
const looking = new Set<string>(), noRoom = new Map<string, number>();
/** When each running request was sent. Ollama answers in the order of arrival, so only what arrived before the question fills a place. */
const sent = new Map<Release, number>(), ARRIVED_MS = 150;
/**
 * Finds out whether Ollama has a free place beside the running work, by asking for a single word: Ollama does not tell the
 * number, and it changes with the memory. Without a free place that question only waits, and is taken back.
 */
async function lookForRoom(key: string, base: string, model: string, options: object): Promise<void> {
  if (looking.has(key)) return;
  looking.add(key);
  try {
    while (localInference.wantsRoom(key) && (noRoom.get(key) ?? 0) <= Date.now()) {
      const running = localInference.stats().running, admitted = localInference.admitted();
      let free = false;
      try {
        if ([...sent.values()].filter((at) => at <= Date.now() - ARRIVED_MS).length < running) { await new Promise((done) => setTimeout(done, 50).unref()); continue; }
        // Only a loaded model is asked: the first request may still be opening it.
        const loaded = ((await (await ollamaInfo(base, "/api/ps", AbortSignal.timeout(PROBE_MS))).json()) as Listed).models?.some((one) => same(one.name, model));
        if (!loaded) { await new Promise((done) => setTimeout(done, 500).unref()); continue; }
        const answer = await fetch(`${base}/api/generate`, post({ model, prompt: "Hi", stream: false, think: false, options: { ...options, num_predict: 1 } }, AbortSignal.timeout(PROBE_MS)));
        free = answer.ok; await answer.arrayBuffer();
      } catch { free = false; }
      // It proves something only when the same work ran from its beginning to its end.
      if (localInference.stats().running !== running || localInference.admitted() !== admitted) continue;
      if (free) localInference.prove(key, running); else { localInference.deny(key, running); noRoom.set(key, Date.now() + PROBE_AGAIN_MS); }
    }
  } finally { looking.delete(key); }
}

/**
 * One answer of a local model, as Ollama sends it. The place in the queue is given back when the answer was read to its end,
 * was left, or failed.
 */
export async function ollamaGenerate(request: Generation): Promise<Response> {
  const { model, options } = request.body as { model?: string; options?: { num_ctx?: number } };
  // Another size could make Ollama load the model again, so only equal ones share it.
  const size = options?.num_ctx ? { num_ctx: options.num_ctx } : {}, here = !!model && onThisMachine(request.base);
  // The engine does not open a model again for another size.
  const own = here && engineTakes(model, request.body) ? engineFile(model) : null;
  const key = own ? `engine ${own.digest}` : here ? `${request.base} ${model} ${options?.num_ctx ?? ""}` : "";
  const turn = localInference.acquire(request.id ?? `model-${++calls}`, request.cls, request.signal, key);
  if (!own && localInference.wantsRoom(key)) void lookForRoom(key, request.base, model!, size);
  const place: Release = await turn;
  if (!own && localInference.wantsRoom(key)) void lookForRoom(key, request.base, model!, size);
  const limit = new AbortController();
  const stop = request.timeoutMs === undefined ? () => undefined : timeLimit(request.timeoutMs, place.shared, () => limit.abort(new DOMException("The model took too long.", "TimeoutError")));
  const release = () => {
    stop(); sent.delete(place);
    const use = atOllama.get(place);
    if (use) { atOllama.delete(place); lastAtOllama = { ...use, ended: Date.now() }; }
    place();
  };
  try {
    request.started?.(place.shared);
    const signal = AbortSignal.any([request.signal, limit.signal]);
    const response = own ? await fromEngine(request, model!, key, signal) : await fromOllama(request, here ? model! : null, place, signal);
    if (!response.ok || !response.body) { release(); return response; }
    signal.addEventListener("abort", release, { once: true });
    return new Response(watched(response.body, request.count, () => { signal.removeEventListener("abort", release); release(); }), { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) { release(); throw error; }
}

async function fromOllama(request: Generation, modelHere: string | null, place: Release, signal: AbortSignal): Promise<Response> {
  if (modelHere) {
    atOllama.set(place, { base: request.base, model: modelHere });
    await openForSeveral(request.base, modelHere, signal);
  }
  sent.set(place, Date.now());
  return fetch(`${request.base}${request.path}`, post(request.body, signal));
}

function fromEngine(request: Generation, model: string, key: string, signal: AbortSignal): Promise<Response> {
  return engineProcess().generate({
    id: request.id ?? "", model, cls: request.cls, kind: request.path === "/api/chat" ? "chat" : "generate", body: request.body, signal,
    // The number of places is known. The last one is denied before the others are proven, which at once lets background work in.
    loaded: (slots) => { localInference.deny(key, slots); localInference.prove(key, slots - 1); },
  });
}

/** Passes an answer on unchanged, reads the counts in its last line, and says when it is over. */
function watched(body: ReadableStream<Uint8Array>, count: TokenCount | null, over: () => void): ReadableStream<Uint8Array> {
  const reader = body.getReader(), decoder = new TextDecoder();
  let last = "";
  const report = () => {
    if (!count) return;
    // The counts stand in the last line of a stream, or in the only one. A long single answer is cut in front, never behind.
    const line = last.trimEnd().split("\n").at(-1) ?? "";
    if (!/"done"\s*:\s*true/.test(line)) return;
    const number = (name: string) => { const found = new RegExp(`"${name}"\\s*:\\s*(\\d+)(?=\\s*[,}])(?!.*"${name}"\\s*:)`).exec(line); return found ? Number(found[1]) : undefined; };
    count(number("prompt_eval_count"), number("eval_count"));
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) { over(); try { report(); } finally { controller.close(); } return; }
        if (count) last = (last + decoder.decode(value, { stream: true })).slice(-KEPT);
        controller.enqueue(value);
      } catch (error) { over(); controller.error(error); }
    },
    async cancel(reason) { over(); await reader.cancel(reason).catch(() => undefined); },
  });
}
