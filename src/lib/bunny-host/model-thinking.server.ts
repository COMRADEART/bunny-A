import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ollamaShow } from "../orch/model-gateway.server.ts";
import { leastThinking } from "./ollama-local.server.ts";

export type Thinking = boolean | string;
const ORDER: readonly Thinking[] = [false, "none", "minimal", "low", "medium", true, "high", "xhigh", "max"];
const valid = (value: unknown): value is Thinking => typeof value === "boolean" || (typeof value === "string" && /^[a-z]{1,12}$/.test(value));

/** How much each local model thinks before it answers, as the owner chose it. Without a choice: as little as it can. */
export class ModelThinking {
  private choices = new Map<string, Thinking>();
  private readonly levels = new Map<string, Thinking[]>();
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
    try {
      const kept = JSON.parse(readFileSync(file, "utf8")) as { choices?: unknown };
      if (Array.isArray(kept.choices)) this.choices = new Map(kept.choices.filter((row): row is [string, Thinking] => Array.isArray(row) && typeof row[0] === "string" && valid(row[1])));
    } catch { /* no choice yet */ }
  }

  choice(model: string): Thinking | null { return this.choices.get(model) ?? null; }

  /** The levels a model really has, least first. Empty when it cannot think. */
  async options(base: string, model: string, signal: AbortSignal): Promise<Thinking[]> {
    const key = `${base} ${model}`, known = this.levels.get(key);
    if (known) return known;
    const response = await ollamaShow(base, model, AbortSignal.any([signal, AbortSignal.timeout(4_000)]));
    if (!response.ok) return [];
    const said = (await response.json()) as { thinking?: { values?: unknown }; capabilities?: unknown };
    const values = Array.isArray(said.thinking?.values) ? said.thinking.values.filter(valid) : Array.isArray(said.capabilities) && said.capabilities.includes("thinking") ? [false, true] : [];
    const rank = (value: Thinking) => { const at = ORDER.indexOf(value); return at < 0 ? ORDER.length : at; };
    const levels = [...new Set(values)].sort((a, b) => rank(a) - rank(b));
    this.levels.set(key, levels);
    return levels;
  }

  choose(model: string, value: Thinking | null) {
    if (value === null) this.choices.delete(model); else this.choices.set(model, value);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ choices: [...this.choices] }), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }

  /** What to ask of a model now, and whether its thoughts are to be shown. `deep`: the owner asked for the most it can. */
  async forAnswer(base: string, model: string, deep: boolean, signal: AbortSignal): Promise<{ think: Thinking; show: boolean }> {
    if (deep) {
      const levels = await this.options(base, model, signal).catch((): Thinking[] => { signal.throwIfAborted(); return []; });
      return { think: levels.includes("high") ? "high" : true, show: true };
    }
    const chosen = this.choice(model);
    if (chosen !== null && chosen !== false && chosen !== "none") return { think: chosen, show: true };
    return { think: (await leastThinking(base, model, signal)).think, show: false };
  }
}

/** Whether a model can look at pictures. Unknown counts as no: a picture it cannot see would be passed over in silence. */
export async function seesPictures(base: string, model: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await ollamaShow(base, model, AbortSignal.any([signal, AbortSignal.timeout(4_000)]));
    const said = response.ok ? (await response.json()) as { capabilities?: unknown } : {};
    return Array.isArray(said.capabilities) && said.capabilities.includes("vision");
  } catch { signal.throwIfAborted(); return false; }
}
