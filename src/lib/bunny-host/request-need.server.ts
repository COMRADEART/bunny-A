import type { Category } from "./categories.server.ts";

/**
 * What a request typed into the one chat needs: a reply, work on this computer, or research. The owner should not have to
 * choose a mode first. An answer too many does no harm, so every doubt ends in an answer; work never runs before the owner
 * approves it. See docs/superpowers/specs/2026-12-26-chat-starts-work-design.md.
 */
export type Need = "answer" | "work" | "research";
export interface Decision { needs: Need; /** Who decided: the words alone, the local model, or nobody. */ by: "words" | "model" | "unsure"; /** It leans on the message before it. */ leans: boolean }
/** The last question and its answer. */
export interface Exchange { owner: string; bunny: string; /** Written with an entry that stays on this computer. */ private?: boolean }

/** A model that has to be loaded first takes this long; the answer would have had to wait for it as well. */
const PATIENCE = 30_000;

const OPENS_A_QUESTION = /^(?:(?:what|why|how|who|which|where|when)(?:['’]?s| is| are| was| were| do| does| did| can| could| should| would| will| to| much| many| long| often| old| far| if)\b|(?:is|are|was|were|does|did|should)\b)/i;
const ONLY_SOUNDS_LIKE_ONE = /^(?:why don['’]?t|are you able)\b/i;
const MORE_THAN_A_QUESTION = /[.!?:;]\s+\S|\n\s*\S|(?:,|\band\b|\bthen\b)\s*(?:then\s+)?(?:fix|repair|build|make|create|change|add|write|save|delete|remove|install|update|rename)\b|\b(?:research|sources|studies|report)\b/i;
const SMALL_TALK = /^(?:(?:ok(?:ay)?|thanks?|thank you|thx|that helped|great|nice|good|continue|go on|keep going|more|please|hello|hi|hey|bunny|morning|evening|night)[\s,.!]*)+$/i;
const SAYS_SO = /\b(?:thanks?|thx|continue|go on|keep going|more|hello|hi|hey|morning|evening|night)\b/i;

/** A plain question, thanks or "continue": no model has to be asked, so it costs no time. */
export function needsNoModel(text: string): boolean {
  const said = text.trim();
  if (SMALL_TALK.test(said) && SAYS_SO.test(said)) return true;
  return said.length <= 200 && OPENS_A_QUESTION.test(said) && !ONLY_SOUNDS_LIKE_ONE.test(said) && !MORE_THAN_A_QUESTION.test(said);
}

/** "Make it blue", "the second one", "yes": words that point at the message before. As good as asking the model (21 of 22) and free. */
export function leansOnChat(text: string): boolean {
  const said = text.trim();
  return said.split(/\s+/).length <= 2 || /\b(?:it|its|that|this|these|those|them|they|one|ones|same|again|instead|above|previous|earlier|before|yes|also|too|continue|shorter|longer|more|other)\b/i.test(said);
}

// "told" is a kind of its own: described under "answer" it turned 13 of 148 known requests into work, on its own only one.
const KINDS = ["answer", "told", "work", "research"] as const;
const RULES = `You sort requests to an assistant on the owner's computer. You never answer them.

- answer: a reply in the chat is enough: questions, explanations, advice, ideas, small talk, and texts written for the owner to read or send, like an email, a poem or a translation.
- told: the owner only tells something and asks for nothing: a fact, a rule, a preference, a correction.
- work: something on the owner's computer must be made or changed: files, code, apps, games, websites, 3D models, settings, folders; also something broken that should be repaired.
- research: many sources must be read and compared, or the owner asks for sources, studies or a thorough report.
If the owner agrees to work that was offered or described before ("yes, do it"), it is work.`;
const cut = (text: string) => (text.length > 600 ? `${text.slice(0, 300)} … ${text.slice(-300)}` : text);

export interface LocalModel { base: string; model: string | null; context: number | null; signal: AbortSignal; patience?: number }
interface Question extends LocalModel { text: string; before: Exchange | null; /** An entry of the memory, not something the owner asks for. */ note?: boolean }

/** The local model's reply in a fixed form, or undefined without a usable one. Rejects only when `signal` stops it. */
export async function askLocal<T>(at: LocalModel, rules: string, content: string, format: object, most: number): Promise<T | undefined> {
  if (!at.model) return undefined;
  try {
    const response = await fetch(`${at.base}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: at.model, stream: false, think: false, format,
        options: { temperature: 0, num_predict: most, ...(at.context ? { num_ctx: at.context } : {}) },
        messages: [{ role: "system", content: rules }, { role: "user", content }],
      }),
      signal: AbortSignal.any([at.signal, AbortSignal.timeout(at.patience ?? PATIENCE)]),
    });
    return (JSON.parse(((await response.json()) as { message?: { content?: string } }).message?.content ?? "") as T | null) ?? undefined;
  } catch { at.signal.throwIfAborted(); return undefined; }
}
/** One of `choices`, or undefined without a usable reply. */
async function choose<T extends string>(input: Question, rules: string, field: string, choices: readonly T[], leans: boolean): Promise<T | undefined> {
  const text = input.text.trim(), tag = input.note ? "note" : "request";
  const chat = leans ? `<chat_before>\nOwner: ${cut(input.before!.owner)}\nAssistant: ${cut(input.before!.bunny)}\n</chat_before>\n\n` : "";
  const content = `${chat}<${tag}>\n${text.length > 2_000 ? `${text.slice(0, 1_000)} … ${text.slice(-1_000)}` : text}\n</${tag}>`;
  const said = (await askLocal<Record<string, T>>(input, rules, content, { type: "object", properties: { [field]: { type: "string", enum: choices } }, required: [field] }, 40))?.[field];
  return said !== undefined && choices.includes(said) ? said : undefined;
}

/**
 * Asks the local chat model, with a short prompt of its own: behind a long chat the same question took 5 s instead of 0.6,
 * and the chat stays in the model's memory either way. A request that stands on its own is judged without the chat, which
 * only confused the model. Rejects only when `signal` stops it.
 */
export async function decideNeed(input: Question): Promise<Decision> {
  const leans = !!input.before && leansOnChat(input.text);
  if (needsNoModel(input.text)) return { needs: "answer", by: "words", leans };
  const said = await choose(input, RULES, "needs", KINDS, leans), needs = said === "told" ? "answer" : said;
  return needs ? { needs, by: "model", leans } : { needs: "answer", by: "unsure", leans };
}

/**
 * The category a request or a note belongs to: its id, null when none fits, undefined when nobody could say. A question of
 * its own: asked together with `decideNeed` both answers got worse (17 of 20 instead of 26 of 26 and 23 of 26).
 */
export async function chooseCategory(input: Question & { categories: readonly Category[] }): Promise<string | null | undefined> {
  if (!input.categories.length) return null;
  // Notes asked like requests: 40 of 47 sorted right; asked for the field that needs them: 43.
  const rules = `${input.note ? `You file the owner's notes under their fields of work. A note is a rule or a fact that somebody working in a field has to know.

Choose the field in which this note is needed, also when it uses other words than the description. Choose "none" when it is needed in every field or in none of them.`
    : `You file requests under the owner's fields of work. You never answer them.

Choose the field whose subject the request is about, also when it uses other words than the description. Choose "none" when no field is about its subject.`}
${input.categories.map((row) => `- ${row.name}${row.about ? `: ${row.about}` : ""}`).join("\n")}`;
  const name = await choose({ patience: 10_000, ...input }, rules, "field", [...input.categories.map((row) => row.name), "none"], !!input.before && leansOnChat(input.text));
  return name === undefined ? undefined : input.categories.find((row) => row.name === name)?.id ?? null;
}

/** The last exchange as the app sends it. An answer written with a private entry counts only where everything stays on this computer. */
export function readExchange(value: unknown, allHere: boolean): Exchange | null {
  const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (typeof row.owner !== "string" || typeof row.bunny !== "string" || !row.bunny.trim() || (row.private === true && !allHere)) return null;
  return { owner: row.owner.slice(0, 4_000), bunny: row.bunny.slice(0, 12_000) };
}
