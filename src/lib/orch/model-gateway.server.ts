import { localInference, type InferenceClass } from "./local-inference.ts";

/**
 * The only door to Ollama. Every request for its address, its lists and its answers goes through here, so that there is one
 * setting (OLLAMA_HOST), one queue and one count of the tokens. `scripts/import-boundaries.test.mjs` fails when another file
 * talks to Ollama itself. Hosted models have a door of their own, `ma4/transport.server.ts`, behind the cloud approvals.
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
export const ollamaUnload = async (base: string, model: string): Promise<void> => { await fetch(`${base}/api/generate`, post({ model, keep_alive: 0 }, AbortSignal.timeout(10_000))); };

/** Downloads a model, or goes on with a download that broke off. Ollama reports each part, one line at a time, and stops when the request does. */
export const ollamaPull = (base: string, model: string, signal: AbortSignal): Promise<Response> => fetch(`${base}/api/pull`, post({ model, stream: true }, signal));
export const ollamaDelete = (base: string, model: string, signal: AbortSignal): Promise<Response> => fetch(`${base}/api/delete`, { ...post({ model }, signal), method: "DELETE" });

export type TokenCount = (read: number | undefined, written: number | undefined) => void;
export interface Generation {
  base: string;
  path: "/api/chat" | "/api/generate";
  body: object;
  /** "interactive" when the owner waits for it now. It never waits for "background" work, which goes one at a time. */
  cls: InferenceClass;
  signal: AbortSignal;
  /** Counted from the moment it is this request's turn: waiting for other work is not the model being slow. */
  timeoutMs?: number;
  /** Told what Ollama itself reported at the end of an answer. Null only where the caller keeps the whole receipt. */
  count: TokenCount | null;
  id?: string;
  /** It is this request's turn. */
  started?: () => void;
}

let calls = 0;
const KEPT = 64 * 1024;

/**
 * One answer of a local model, as Ollama sends it. The place in the queue is given back when the answer was read to its end,
 * was left, or failed.
 */
export async function ollamaGenerate(request: Generation): Promise<Response> {
  const release = await localInference.acquire(request.id ?? `model-${++calls}`, request.cls, request.signal);
  try {
    request.started?.();
    const signal = request.timeoutMs === undefined ? request.signal : AbortSignal.any([request.signal, AbortSignal.timeout(request.timeoutMs)]);
    const response = await fetch(`${request.base}${request.path}`, post(request.body, signal));
    if (!response.ok || !response.body) { release(); return response; }
    signal.addEventListener("abort", release, { once: true });
    return new Response(watched(response.body, request.count, () => { signal.removeEventListener("abort", release); release(); }), { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) { release(); throw error; }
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
