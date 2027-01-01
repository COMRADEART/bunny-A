import { isRemoteOllamaTag } from "../orch/exec.server.ts";
import { engineProblem } from "../orch/engine-process.server.ts";
import { engineContextTokens, ollamaGenerate, ollamaInfo, ollamaShow, onThisMachine, type TokenCount } from "../orch/model-gateway.server.ts";
import type { InferenceClass } from "../orch/local-inference.ts";
import { totalmem } from "node:os";
import { defaultLocalChatModel, isEmbeddingModel } from "./router.ts";

/**
 * Whether this model runs on this computer, asked now: the Host's own list can be half a minute old, or from before Ollama
 * started. A model Ollama does not list, and no answer, count as elsewhere.
 */
export async function runsOnThisMachine(base: string, model: string, signal: AbortSignal): Promise<boolean> {
  if (!onThisMachine(base)) return false;
  try {
    const response = await ollamaInfo(base, "/api/tags", AbortSignal.any([signal, AbortSignal.timeout(4_000)]));
    if (!response.ok) return false;
    const tags = ((await response.json()) as { models?: { name?: string; remote_host?: unknown; remote_model?: unknown }[] }).models ?? [];
    const tag = tags.find((entry) => entry.name === model || entry.name === `${model}:latest`);
    return !!tag && !isRemoteOllamaTag(tag);
  } catch { signal.throwIfAborted(); return false; }
}

/** Local chat models this computer can hold with room left to work, smallest first. */
export async function usableLocalModels(base: string, signal: AbortSignal, memory = totalmem()): Promise<{ name: string; size: number }[]> {
  if (!onThisMachine(base)) return [];
  const response = await ollamaInfo(base, "/api/tags", AbortSignal.any([signal, AbortSignal.timeout(4_000)]));
  if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}.`);
  const tags = ((await response.json()) as { models?: { name?: string; size?: number; remote_host?: unknown; remote_model?: unknown }[] }).models ?? [];
  return tags.filter((tag) => tag.name && !isRemoteOllamaTag(tag) && !isEmbeddingModel(tag.name) && (tag.size ?? 0) <= memory * 0.7)
    .map((tag) => ({ name: tag.name!, size: tag.size ?? 0 })).sort((a, b) => a.size - b.size);
}

export type OllamaChoice = { model: string | null; refusal: string | null };
/**
 * The one place that chooses an Ollama model for direct chat. Auto never picks a hosted (cloud) tag; local-only also
 * refuses a hosted model that was asked for by name, and an Ollama that runs on another machine. A refusal is final:
 * callers report it instead of trying another route.
 */
export async function selectOllamaModel(input: {
  base: string;
  requested: string | null;
  localOnly: boolean;
  signal: AbortSignal;
  prefer?: (names: readonly string[]) => string | null;
}): Promise<OllamaChoice> {
  const name = input.requested?.trim() ?? "";
  const requested = name && name.toLowerCase() !== "auto" && !isEmbeddingModel(name) ? name : null;
  if (input.localOnly && !onThisMachine(input.base)) return { model: null, refusal: "Local only is on, but OLLAMA_HOST points to another machine." };
  if (requested && !input.localOnly) return { model: requested, refusal: null };
  const hosted = `Local only is on, but ${requested} is hosted, not on this computer.`;
  if (requested && isRemoteOllamaTag({ name: requested })) return { model: null, refusal: hosted };
  const response = await ollamaInfo(input.base, "/api/tags", AbortSignal.any([input.signal, AbortSignal.timeout(4_000)]));
  if (!response.ok) return { model: null, refusal: null };
  const tags = ((await response.json()) as { models?: { name?: string; remote_host?: unknown; remote_model?: unknown }[] }).models ?? [];
  if (requested) {
    const tag = tags.find((entry) => entry.name === requested || entry.name === `${requested}:latest`);
    return tag && isRemoteOllamaTag(tag) ? { model: null, refusal: hosted } : { model: requested, refusal: null };
  }
  const local = tags.filter((entry) => entry.name && !isRemoteOllamaTag(entry)).map((entry) => entry.name!);
  return { model: (input.prefer ?? defaultLocalChatModel)(local), refusal: null };
}

/**
 * The context window to ask for, in tokens: the one a loaded model already has (another size would reload it), otherwise
 * what this computer can hold, never more than the model supports. Ollama's engine for Apple computers ("mlx") reads longer
 * conversations than it was opened for, without loading again. Bunny's own engine reads what fits in one of its places. Null when
 * Ollama cannot say.
 */
export async function localContextTokens(base: string, model: string, signal: AbortSignal): Promise<number | null> {
  const get = async (asked: (signal: AbortSignal) => Promise<Response>) => {
    const response = await asked(AbortSignal.any([signal, AbortSignal.timeout(4_000)]));
    return response.ok ? ((await response.json()) as Record<string, unknown>) : {};
  };
  const supported = async () => {
    const info = ((await get((limit) => ollamaShow(base, model, limit))).model_info ?? {}) as Record<string, unknown>;
    const most = Object.entries(info).find(([key]) => key.endsWith(".context_length"))?.[1];
    return typeof most === "number" && most > 0 ? most : null;
  };
  const place = engineContextTokens(base, model);
  if (place !== null) {
    const most = await supported().catch(() => null);
    signal.throwIfAborted();
    return Math.min(place, most ?? place);
  }
  try {
    const loaded = (((await get((limit) => ollamaInfo(base, "/api/ps", limit))).models ?? []) as { name?: string; context_length?: number; runner?: string }[]).find((entry) => entry.name === model || entry.name === `${model}:latest`);
    if (loaded?.context_length && loaded.runner !== "mlx") return loaded.context_length;
    const most = await supported();
    return most ? Math.min(most, Math.max(loaded?.context_length ?? 0, totalmem() < 24 * 2 ** 30 ? 8_192 : 32_768)) : loaded?.context_length ?? null;
  } catch { signal.throwIfAborted(); return null; }
}

const quietest = new Map<string, boolean | string>();
/**
 * The least thinking a model can really do. Asking for none is not always safe: Inkling then thinks in the middle of its
 * answer, Ollama drops that text without a word, and the answer stays empty until the limit is used up. "Minimal" keeps
 * it apart from the answer. Some models can only think, and put their thoughts in the answer when told not to.
 * `thinks` says that room for it is needed. Not for JSON answers (`format`): the format already keeps thoughts out, and
 * thinking first can use up the whole limit, so those ask for none.
 */
export async function leastThinking(base: string, model: string, signal: AbortSignal): Promise<{ think: boolean | string; thinks: boolean }> {
  const key = `${base} ${model}`;
  if (!quietest.has(key)) {
    try {
      const response = await ollamaShow(base, model, AbortSignal.any([signal, AbortSignal.timeout(4_000)]));
      if (!response.ok) return { think: false, thinks: false };
      const values = ((await response.json()) as { thinking?: { values?: unknown } }).thinking?.values;
      const known = Array.isArray(values) ? values : [];
      quietest.set(key, known.includes("minimal") ? "minimal" : known.length && !known.includes(false) ? (known.includes("low") ? "low" : true) : false);
    } catch { signal.throwIfAborted(); return { think: false, thinks: false }; }
  }
  const think = quietest.get(key)!;
  return { think, thinks: think !== false };
}

const STUCK = 2_000;
/** Asked to think as little as it can, a model needs at most about 6,000 characters. Past this it goes in circles and never answers. */
const CIRCLES = 10_000;
/** Whether a text ends in the same characters or the same block over and over: a small model that is stuck, and will go on to its limit. */
export function repeats(text: string): boolean {
  if (text.length < STUCK) return false;
  const end = text.slice(-STUCK);
  if (!end.trim()) return true; // blank lines, also uneven ones
  for (let period = 1; period <= 60; period++) if (end.startsWith(end.slice(period))) return true;
  // Whole blocks: longer, so that a few equal rows of a map or table are not taken for it.
  for (let period = 61; period <= 1_500; period++) {
    const size = Math.max(2 * STUCK, 4 * period);
    if (text.length < size) break;
    const long = text.slice(-size);
    if (long.startsWith(long.slice(period))) return true;
  }
  return false;
}

/** One streamed local answer. It may take as long as it needs, but not go silent. */
export async function streamLocalChat(input: { base: string; model: string; messages: object[]; options: Record<string, number>; format?: object; signal: AbortSignal; idleMs?: number; cls?: InferenceClass; count?: TokenCount }) {
  const think = input.format ? false : (await leastThinking(input.base, input.model, input.signal)).think;
  const idle = idleAbort(input.idleMs ?? CHAT_IDLE_MS);
  idle.clear(); // waiting for other work is not silence
  try {
    const response = await ollamaGenerate({
      base: input.base, path: "/api/chat", cls: input.cls ?? "background", count: input.count ?? null, started: idle.touch,
      body: { model: input.model, stream: true, think, options: input.options, messages: input.messages, ...(input.format ? { format: input.format } : {}) },
      signal: AbortSignal.any([input.signal, idle.signal]),
    });
    if (!response.ok || !response.body) {
      // Ollama says what is wrong, such as too little memory; the number alone helps nobody.
      const said = await response.json().then((value: { error?: unknown }) => value?.error, () => null);
      const own = typeof said === "string" ? engineProblem(said) : undefined;
      if (own) throw new Error(own);
      const reason = typeof said === "string" ? localModelProblem(said) ?? said.slice(0, 300) : "";
      throw new Error(`Ollama returned HTTP ${response.status}${reason ? `: ${reason}` : "."}`);
    }
    const decoder = new TextDecoder();
    let text = "", buffer = "", truncated = false, outputTokens = 0, promptTokens: number | undefined, finished = false, looked = 0, thought = 0;
    const take = (line: string) => {
      if (!line.trim()) return;
      const part = JSON.parse(line) as { message?: { content?: string; thinking?: string }; done?: boolean; done_reason?: string; eval_count?: number; prompt_eval_count?: number; error?: string };
      if (part.error) throw new Error(localModelProblem(part.error) ?? part.error);
      text += part.message?.content ?? "";
      thought += part.message?.thinking?.length ?? 0;
      if (part.done) { finished = true; truncated = part.done_reason === "length"; outputTokens = part.eval_count ?? 0; promptTokens = part.prompt_eval_count; }
    };
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      idle.touch();
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) take(line);
      if (buffer.length > 500_000 || text.length > 4_000_000) throw new Error("The model's answer was far too long and was stopped.");
      if (think === "minimal" && !text && thought > CIRCLES) return { text, truncated: false, outputTokens: Math.ceil(thought / 3), model: input.model, looped: true };
      if (text.length - looked < 400) continue;
      looked = text.length;
      if (repeats(text)) return { text, truncated: false, outputTokens: Math.ceil(text.length / 3), model: input.model, looped: true }; // leaving closes the connection, which stops the model
    }
    take(buffer);
    if (!finished) throw new Error("Ollama stopped in the middle of an answer.");
    return { text, truncated, outputTokens, promptTokens, model: input.model, looped: false };
  } finally { idle.clear(); }
}

/** How long a local model may send nothing at all (loading or stuck) before a chat gives up on it. */
export const CHAT_IDLE_MS = 240_000;

/** Aborts after `ms` without a `touch`. A slow model that keeps writing is never cut off for taking long overall. */
export function idleAbort(ms: number) {
  const controller = new AbortController();
  const expire = () => controller.abort(new Error(`The model sent nothing for ${Math.max(1, Math.round(ms / 60_000))} minute(s), so Bunny stopped waiting. Try again, or choose a smaller model.`));
  let timer = setTimeout(expire, ms);
  return {
    signal: controller.signal,
    touch() { clearTimeout(timer); if (!controller.signal.aborted) timer = setTimeout(expire, ms); },
    clear() { clearTimeout(timer); },
  };
}

const NOT_INSTALLED = /model ['"][^'"]+['"] not found/i;
const OUT_OF_MEMORY = /insufficient memory|out ?of ?memory|requires more system memory/i;
/** What the owner reads when the local model fails. The text of the runner can hold paths, so it is only compared. */
export function localModelProblem(said: string): string | undefined {
  if (OUT_OF_MEMORY.test(said)) return "The local model ran out of memory. Close other apps that use a lot of memory or another AI model, or choose a smaller model.";
  const own = engineProblem(said);
  if (own) return own;
  return NOT_INSTALLED.test(said) ? "This model is not installed in Ollama. Choose another model, or install it first." : undefined;
}
