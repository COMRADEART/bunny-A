import { ollamaGenerate, type TokenCount } from "../orch/model-gateway.server.ts";
import type { InferenceClass } from "../orch/local-inference.ts";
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
const MULTIPLE_SENTENCES = /[.!?:;]\s+\S|\n\s*\S/;
const ALSO_AN_ACTION = /(?:,|\band\b|\bthen\b)\s*(?:then\s+)?(?:(?:can|could|would) you\s+)?(?:apply|patch|fix|repair|build|make|create|change|add|write|save|delete|remove|install|update|rename)\b/i;
const MAY_NEED_EVIDENCE = /\b(?:research|sources?|studies|reports?|citations|references|publications?|independent (?:reviews?|reviewers?|outlets|experts|newspapers)|according to|latest|newest|current|today|recent|online|official|web search)\b/i;
/**
 * Today's price of a public ware, or the hours and tickets of a museum, zoo or the like. A model that recalls them states an
 * old value as a fact. The whole request has to have one of these forms, and the kind of place has to be said: a name alone,
 * a shop or an event may be private, and what is offered to Research can leave this computer. The sorter gets the rest.
 */
const DAY = "(?:today|tonight|tomorrow|now|right now|currently|this (?:morning|afternoon|evening|weekend))";
// Every word needs its own space. An optional one inside a repeat takes minutes on a long run of letters.
const NAME = "(?:(?!(?:a|an|the|at|in|on|of|for|to|with|by|from|near|about|and|or) )[\\p{L}\\d&.-]+ ){0,4}";
const VENUE = `(?:the )?${NAME}(?:\\p{L}{0,20}museum|art gallery|public library|zoo|aquarium)(?: of \\p{L}+(?: \\p{L}+){0,3})?`;
const ASK = "(?:please )?(?:check|look up|find out|tell me|show me|what(?:['’]s| is| are))";
const WARES = "(?:gold|silver|platinum|copper|crude oil|petrol|gasoline|diesel|natural gas|bitcoin|ethereum)";
const LIVE_FACTS = [
  `${ASK} (?:the )?(?:current )?price of ${WARES} ${DAY}`,
  `${ASK} (?:today['’]s|the current) (?:price of ${WARES}|${WARES} price)`,
  `how much (?:is|are) (?:a |the )?(?:day |adult |child )?(?:tickets?|admission) to ${VENUE} ${DAY}`,
  `what (?:does|do) (?:a |the )?(?:tickets?|admission) to ${VENUE} cost ${DAY}`,
  `${ASK} (?:the )?(?:opening )?hours (?:for|of|at) ${VENUE} ${DAY}`,
  `${ASK} (?:today|tonight|tomorrow)['’]s (?:opening )?hours (?:for|of|at) ${VENUE}`,
  `(?:is|${ASK} (?:whether|if)) ${VENUE} (?:is )?(?:open|closed) ${DAY}`,
  `(?:when|what time) (?:does|will) ${VENUE} (?:open|close) ${DAY}`,
].map((form) => new RegExp(`^${form}[?.!]{0,3}$`, "iu"));
const NOT_PUBLIC = /\b(?:my|our|your|his|her|their|this (?!morning|afternoon|evening|weekend)|that|photos?|images?|pictures?|apps?|plugins?|extensions?|files?|folders?|games?|novels?|story|stories|movies?|fictional|simulated|virtual|local)\b/i;
const PERSONAL = /\b(?:mine|surgery|operation|treat(?:ment|ing)|therapy|diagnos\w+|divorce|custody|salary|wages?|accounts?|debts?|loan|mortgage)\b/i;
const PRIVATE_CONTEXT = /\b(?:key[ -]?stores?|keychains?|password (?:vaults?|managers?)|pull requests?|merge requests?|repositories|repository|servers?|sockets?|databases?|timesheets?|payroll|invoices?|positions?|job applications?|vacancies|weddings?|babysitters?|named|owes?)\b/i;
const SECOND_REQUEST = /(?:[,;.!?]|\b(?:and|then|also)\b)\s*(?:then\s+)?(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:e-?mail|send|text|call|message|book|reserve|buy|order|pay|share|forward|post)\b(?!\s+(?:me|us|by|prices?)\b)/i;
const POSSESSIVE = /\b(?:my|our|your|his|her)\b/i;
const DECLINES_SEARCH = /\b(?:from memory|no (?:web|online|search|research)|without (?:searching|browsing|looking)|(?:do not|don['’]t|never) (?:search|browse|look up))\b/i;

// Applies to both model votes. A public price in a request to contact someone is not permission to offer
// their name as part of a research query. Someone who asks for a search gets one, whatever it is about.
// Everyday words like "games" or "local" (NOT_PUBLIC) never overrule a vote for Research, they only keep one from being added.
function keepLocal(text: string) {
  if (!FOR_ONE_DAY.test(text) || !OPEN_OR_PRICED.test(text)) return false;
  if (DECLINES_SEARCH.test(text) || SECOND_REQUEST.test(text)) return true;
  return !ASKS_TO_SEARCH.test(text) && (POSSESSIVE.test(text) || PERSONAL.test(text) || PRIVATE_CONTEXT.test(text) || ALSO_AN_ACTION.test(text));
}

const asksTodaysPriceOrHours = (text: string) => text.length <= 160 && !NOT_PUBLIC.test(text) && !keepLocal(text) && LIVE_FACTS.some((form) => form.test(text));

/** Whether something is open or what it costs on one day: too loose for Research, but the sorter has to see it. */
const FOR_ONE_DAY = new RegExp(`\\b${DAY}\\b`, "i");
const OPEN_OR_PRICED = /\b(?:open|opens|closed?|closes|hours|tickets?|admission|fees?|fares?|day pass(?:es)?|prices?|costs?)\b/i;

// Narrow, explicit requests can be offered even if the local model is unavailable.
// A mention in the middle of a sentence is not enough. Neither route grants permission.
function explicitNeed(text: string): Need | undefined {
  // An outline for the chat is a writing task. Leave requests for evidence or other actions to the sorter.
  if (/^(?:please )?(?:outline\b|(?:draft|write|give me) an outline\b).*\b(?:without saving (?:anything|a file)|in (?:the )?chat only)[.!?]?$/i.test(text)
      && !MULTIPLE_SENTENCES.test(text) && !ALSO_AN_ACTION.test(text)
      && !MAY_NEED_EVIDENCE.test(text.replace(/\breport\b/i, "")) && !/\b(?:find|look up|search|cite|verify|investigate|links?)\b/i.test(text)) return "answer";
  if (asksTodaysPriceOrHours(text)) return "research";
  if ((!OPENS_A_QUESTION.test(text) && !/^what time\b/i.test(text)) || MULTIPLE_SENTENCES.test(text) || /\b(?:not|never|without|only explain|don['’]t|avoid)\b/i.test(text)) return;
  // Public version and timetable questions go stale. Keep local artifacts and compound tasks out.
  if (!ALSO_AN_ACTION.test(text) && !/\b(my|our|your|this file|that file|local|installed|workspace|offline|fictional|simulated|game|simulation)\b/i.test(text)) {
    if (/^what(?:['’]s| is) (?:the )?(?:latest|newest|current) (?:stable )?(?:version|release) of (?!this\b|that\b|it\b).+/i.test(text)) return "research";
    if (/^(?:when|what time) (?:is|does|will) (?:the )?(?:next|last|first) (?:bus|train|tram|ferry|flight|subway|coach)\b/i.test(text)
        && /\b(?:from|to|at|leave|depart|arrive|today|tonight|tomorrow)\b/i.test(text)) return "research";
  }
  if (!ALSO_AN_ACTION.test(text) && /\b(weather|forecast|temperature|raining|snowing)\b/i.test(text)
      && /\b(now|today|tomorrow|tonight|current(?:ly)?|this (?:morning|afternoon|evening|weekend))\b/i.test(text)
      && !/^(?:how (?:do|does|can|to)|why)\b/i.test(text)) return "research";
  if (/\band (?:please )?apply (?:the |this |that )?(?:patch|fix|diff)[.!?]*$/i.test(text)) return "work";
  if (/\b(?:with (?:citations|references)|according to (?:\w+ )?independent (?:publications|reports|sources))[.!?]*$/i.test(text)) return "research";
}

const SMALL_TALK = /^(?:(?:ok(?:ay)?|thanks?|thank you|thx|that helped|great|nice|good|continue|go on|keep going|more|please|hello|hi|hey|bunny|morning|evening|night)[\s,.!]*)+$/i;
const SAYS_SO = /\b(?:thanks?|thx|continue|go on|keep going|more|hello|hi|hey|morning|evening|night)\b/i;

/** A plain question, thanks or "continue": no model has to be asked, so it costs no time. */
export function needsNoModel(text: string): boolean {
  const said = text.trim();
  if (SMALL_TALK.test(said) && SAYS_SO.test(said)) return true;
  return said.length <= 200 && OPENS_A_QUESTION.test(said) && !ONLY_SOUNDS_LIKE_ONE.test(said) && !MULTIPLE_SENTENCES.test(said) &&
    !ALSO_AN_ACTION.test(said) && !MAY_NEED_EVIDENCE.test(said) && !(FOR_ONE_DAY.test(said) && OPEN_OR_PRICED.test(said));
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
A question asking for current facts from the web is research. A question that also asks you to make a change is work. Explaining how to make a change without doing it is an answer.
If the owner agrees to work that was offered or described before ("yes, do it"), it is work.`;
// The sorter alone answered 16 of 24 such questions from memory and offered 5 of 41 private ones to Research.
// Asked "public or other?" it took nearly everything for "other"; asked for the kind it got 27 of 28.
const ONE_DAY_RULES = `Say what a question about opening, hours, tickets or a price is about. You never answer it.

- sight: a real museum, sight, park, zoo, library, castle, mountain road or bridge that anybody can visit.
- business: real shops, banks, offices, stock exchanges or a chain, asked as any customer would.
- transport: a fare, pass, ticket or toll of a real train, tram, bus, ferry, cable car, road or tunnel.
- market: today's price of a metal, a fuel, a currency or another public good.
- person: somebody named or known to the owner: their time, home, health, job, account, purchase, event or agreement.
- software: an app, a window, a file, a server, a port, a ticket or an issue in a tracker, a chat, a run or a computer.
- fiction: a game, a film or a story.
- own: the owner's home, bills, deals, meetings or work.
- task: it also asks for something to be done, like booking or sending.`;
const ONE_DAY_KINDS = ["sight", "business", "transport", "market", "person", "software", "fiction", "own", "task"] as const;
const PUBLIC_KINDS: readonly string[] = ["sight", "business", "transport", "market"];
/** The owner wants several places read, or means "open" as in open source: the first reply counts. */
const ASKS_TO_SEARCH = /\b(?:sources?|studies|reports?|citations|compare|find|search|look up|research|articles?|news|analysts?|experts|open[- ](?:models?|weights?|data|standards?))\b/i;
/** One plain question: no second wish, nothing the owner said, and no word against searching. */
const PLAIN_QUESTION = /^(?:what|when|how much|is|are|does|do|will)\b(?!.*(?:,|\b(?:and|i|me|we|no|not|without|memory)\b))/i;
const oneDayQuestion = (text: string) => text.length <= 200 && FOR_ONE_DAY.test(text) && OPEN_OR_PRICED.test(text) && !MULTIPLE_SENTENCES.test(text) && !ASKS_TO_SEARCH.test(text);

/** Resolve unambiguous wording before asking Ollama for its models and context size. */
export function decisionFromWords(text: string, before: Exchange | null): Decision | null {
  const needs = explicitNeed(text.trim()) ?? (needsNoModel(text) ? "answer" : null);
  return needs ? { needs, by: "words", leans: !!before && leansOnChat(text) } : null;
}

const cut = (text: string) => (text.length > 600 ? `${text.slice(0, 300)} … ${text.slice(-300)}` : text);

export interface LocalModel { base: string; model: string | null; context: number | null; signal: AbortSignal; patience?: number; cls?: InferenceClass; count?: TokenCount }
interface Question extends LocalModel { text: string; before: Exchange | null; /** An entry of the memory, not something the owner asks for. */ note?: boolean }

/** The local model's reply in a fixed form, or undefined without a usable one. Rejects only when `signal` stops it. */
export async function askLocal<T>(at: LocalModel, rules: string, content: string, format: object, most: number): Promise<T | undefined> {
  if (!at.model) return undefined;
  try {
    const response = await ollamaGenerate({
      base: at.base, path: "/api/chat", cls: at.cls ?? "background", count: at.count ?? null, signal: at.signal, timeoutMs: at.patience ?? PATIENCE,
      body: {
        model: at.model, stream: false, think: false, format,
        options: { temperature: 0, num_predict: most, ...(at.context ? { num_ctx: at.context } : {}) },
        messages: [{ role: "system", content: rules }, { role: "user", content }],
      },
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
  input.signal.throwIfAborted();
  const direct = decisionFromWords(input.text, input.before);
  if (direct) return direct;
  const leans = !!input.before && leansOnChat(input.text);
  const said = await choose(input, RULES, "needs", KINDS, leans);
  let needs = said === "told" ? "answer" : said;
  if ((needs === "answer" || needs === "research") && keepLocal(input.text)) needs = "answer";
  else if ((needs === "answer" || needs === "research") && !leans && oneDayQuestion(input.text.trim())) {
    const about = await choose(input, ONE_DAY_RULES, "about", ONE_DAY_KINDS, false);
    if (about && !PUBLIC_KINDS.includes(about)) needs = "answer";
    else if (about && PLAIN_QUESTION.test(input.text.trim()) && !NOT_PUBLIC.test(input.text)) needs = "research";
  }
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
