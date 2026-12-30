import { changedFigure } from "./figures.ts";

/** Told below a summary that stayed too short. It holds no figures: a follow-up checks the figures of the text. */
export const SHORTFALL_NOTE =
  "(Shorter than the length you asked for. Please check it against your notes.)";

/** Told below a summary of the right length that says what is missing in other words than the notes. */
export const WORDING_NOTE =
  "(Please check this against your notes, above all what is missing or was not done.)";

/** Only enforce explicit word bounds on summaries and rewrites. Count the original text, never the
 * instructions, retrieved notes, or messages removed by the chat privacy filter. */
export function revisionLimit(
  request: string,
  history: readonly { role: string; content: string }[],
) {
  const raw = request.trim();
  if (
    !/^(?:please\s+)?(?:summari[sz]e|recap|shorten|condense|compress|cut|reduce|rewrite|make (?:this|that|it|my|your|the))\b/i.test(
      raw,
    )
  )
    return;
  const command = raw.split(/[.!?](?:\s|$)|[:\n]/, 1)[0]!;
  const range = /\b(\d{1,4})\s*(?:to|[-–])\s*(\d{1,4})\s+words?\b/i.exec(command);
  const absolute = /\b(?:at most|no more than|up to|limit of)\s+(\d{1,4})\s+words?\b/i.exec(
    command,
  );
  const half =
    /\bhalf\s+(?:as (?:long|many words)|(?:(?:its|the|this|my|your) )?(?:original )?(?:word count|length|size))\b|\b(?:in|by) half$/i.test(
      command,
    );
  if (!absolute && !half && !range) return;
  const tail = raw.slice(command.length).replace(/^[.!?:\s]+/, "");
  const directives =
    /^(?:(?:keep|preserve|retain|return|include|do not|don't|use|maintain)\b[^.?!:\n]*[.?!:](?:\s+|$))+/i.exec(
      tail,
    )?.[0] ?? "";
  const prior = history.at(-1);
  const source = (
    tail.slice(directives.length).trim() ||
    (prior?.role === "assistant" ? prior.content.trim() : "")
  )
    .replace(SHORTFALL_NOTE, "")
    .replace(WORDING_NOTE, "")
    .trim();
  const keepNumbers = /\b(?:quantity|quantities|numbers?|figures?|amounts?)\b/i.test(
    command + " " + directives,
  );
  if (range) {
    const min = Number(range[1]),
      max = Number(range[2]);
    if (min < 1 || max < min) return;
    const values = numbers(source);
    const preserve =
      keepNumbers ||
      (values.length === 1 &&
        /\b(?:keep|preserve|retain) (?:the )?(?:facts?|decisions?|details?)\b/i.test(directives));
    const digits =
      preserve && values.length
        ? " Copy the original figures exactly as digits: " + values.join(", ") + "."
        : "";
    const target = Math.round((min + max) / 2);
    // A sentence budget is a generation hint, never a substitute for counting the answer.
    const prose =
      target >= 20 &&
      target <= 120 &&
      /^(?:please\s+)?(?:summari[sz]e|recap)\b/i.test(command) &&
      !/\b(?:bullets?|list|table|format|sentences?|paragraphs?|json|verse)\b/i.test(
        command + " " + directives,
      );
    const strict =
      source &&
      /^(?:please\s+)?(?:summari[sz]e|recap)\b/i.test(command) &&
      /\b(?:(?:do not|don't|never) add (?:any |new |extra )*(?:details|facts|information)|no (?:new|extra) details)\b/i.test(
        command + " " + directives,
      );
    const grounding = strict
      ? " Keep the wording of the source for concrete facts. Do not invent a purpose or explain why a decision was made."
      : "";
    const sentences = Math.round(target / 12);
    // The notes are shorter than the answer they must fill. Changing the number of sentences on each
    // retry then swings between too short and too long, so ask for exact small changes instead.
    const sourceWords = source ? wordCount(source) : 0;
    const sparse = Boolean(strict && prose && sourceWords < min);
    const plan = sparse
      ? `Write ${min} to ${max} words, about ${target}. Give each fact its own full, separate sentence, including each thing that is missing. Name the subject in the first sentence. State the decision and the unresolved issue directly. Keep negations with their original facts. Do not comment on the summary or its structure.`
      : prose
        ? `Write about ${sentences} full sentences of ${Math.round(target / sentences)} words each.`
        : `Write just the requested text. Target ${target} words, minimum ${min}, maximum ${max}.`;
    const negative = sparse ? negativeFacts(source) : "";
    // "There are no dates" may be restated as "The project has no dates".
    // If the notes do name a possessor, preserve it instead.
    const implicit =
      sparse &&
      /\bthere (?:are|is|were|was) no\b/i.test(source) &&
      !/\b(?:has|have|had) no\b/i.test(source)
        ? contentWords(source)
        : undefined;
    // A model may finish a complete draft with a stock remark just to reach the
    // minimum. Only consider the prefix if every original content word survives.
    const beforeClosing = (text: string) => {
      if (!sparse) return;
      const lines = text.trim().split(/(?<=[.!?])\s+/);
      const original = lines.length;
      while (lines.length > 1 && isRecap(lines.at(-1)!)) lines.pop();
      if (lines.length === original) return;
      const rest = lines.join(" ");
      const kept = contentWords(rest);
      if ([...contentWords(source)].every((word) => kept.has(word))) return rest;
    };
    // Other wording is a reason to try again, but not proof of a mistake: see `shortfall`.
    const reworded = (text: string) => sparse && negativeFacts(text, implicit) !== negative;
    const sparseProblem = (text: string) => {
      if (!sparse) return;
      const urgency = /\b(?:urgent(?:ly)?|immediate(?:ly)?|asap|requires? attention|right away)\b/i;
      if (urgency.test(text) && !urgency.test(source))
        return "Remove any suggestion of urgency. Keep only what the notes say.";
      const commentary =
        /\b(?:this summary|the word count|word limit|requested length|removing filler|original negations)\b/i;
      if ((commentary.test(text) && !commentary.test(source)) || beforeClosing(text))
        return "Remove commentary about the summary and its length. Give only the facts.";
      const clauses = text
        .toLowerCase()
        .split(/[.!?;]+|,\s+(?=with\b)/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (new Set(clauses).size < clauses.length)
        return "Do not repeat sentences. State each fact once.";
    };
    const problem = (text: string, swaps = true) => {
      const count = wordCount(text);
      const issues: string[] = [];
      if (sparse && (count < min || count > max)) {
        const [verb, least, most] =
          count < min ? ["Add", min - count, max - count] : ["Remove", count - max, count - min];
        issues.push(
          `The last draft had ${count} words. ${verb} ${least} to ${most} words by wording the same facts more ${count < min ? "fully" : "tightly"}, without a closing remark. Return only ${min} to ${max} words.`,
        );
      } else if (count < min || count > max) {
        const change = count < min ? "Expand the wording by" : "Remove";
        const adjustment = prose
          ? ` Use ${count < min ? sentences + 1 : sentences - 1} complete sentences.`
          : "";
        issues.push(
          `The last draft had ${count} words. ${change} about ${Math.abs(target - count)} words.${adjustment} Keep the original facts. Return only ${min} to ${max} words.`,
        );
      }
      if (digits && numbers(text).join("|") !== values.join("|")) issues.push(digits);
      if (reworded(text))
        issues.push(
          "Keep each negation on the original subject and fact. Copy the negative wording from the notes.",
        );
      const mismatch = sparseProblem(text);
      if (mismatch) issues.push(mismatch);
      const doubt = swaps && count <= max && doubtful(source, text);
      if (doubt) issues.push(doubt.fix);
      if (strict) {
        const extra = unsupportedPurpose(text, source);
        if (extra)
          issues.push(
            'Remove the unsupported purpose "' +
              extra +
              '". Rephrase using only the original facts.',
          );
      }
      return issues.join(" ") || undefined;
    };
    return {
      max,
      instruction: `${plan} Use only the supplied facts. No repetition, filler, recommendations or speculation.${digits}${grounding}`,
      problem: (text: string) => problem(text),
      /** Drops one sentence with no word of the source, no figure and no negation, when the rest holds every word of the source and fits. */
      withoutFiller(text: string) {
        const prefix = beforeClosing(text);
        if (prefix && !problem(prefix)) return prefix;
        if (!sparse || wordCount(text) <= max) return;
        const said = text.trim().split(/(?<=[.!?])\s+/);
        const facts = contentWords(source);
        for (let i = said.length - 1; i > 0; i--) {
          const line = said[i]!;
          if (/\d/.test(line) || NEGATION.test(line)) continue;
          if ([...contentWords(line)].some((word) => facts.has(word))) continue;
          const rest = said.filter((_, at) => at !== i).join(" ");
          // What a draft says in other words cannot be recognised, so all that the notes say has to be in the rest.
          const kept = contentWords(rest);
          if ([...facts].every((word) => kept.has(word)) && !problem(rest)) return rest;
        }
      },
      /** When no draft fits, one that is only too short, or only words a negation differently, is still worth more than an error. */
      shortfall(draft: string) {
        const text = beforeClosing(draft) ?? draft;
        const count = wordCount(text);
        const swapped = count <= max ? doubtful(source, text)?.how : undefined;
        if (swapped === "clear") return;
        if (swapped && !problem(text, false)) return { count, text: text.trim(), note: WORDING_NOTE };
        if (!sparse || count > max) return;
        // Most of what the notes say has to be there. This compares words and does not prove the text right.
        const facts = contentWords(source);
        const said = contentWords(text);
        if ([...facts].filter((word) => said.has(word)).length < facts.size * 0.7) return;
        if (sparseProblem(text) || (reworded(text) && negationMoved(source, text))) return;
        if (digits && numbers(text).join("|") !== values.join("|")) return;
        if (unsupportedPurpose(text, source)) return;
        return { count, text: text.trim(), note: count < min ? SHORTFALL_NOTE : WORDING_NOTE };
      },
    };
  }
  if (half && !source) return;
  const max = absolute ? Number(absolute[1]) : Math.ceil(wordCount(source) / 2);
  if (!max) return;
  const expected = keepNumbers ? numbers(source) : [];
  const details = command + " " + directives;
  // Only infer a material and item from an unambiguous short noun phrase
  // after the sole quantity. Do not impose it on ordinary shortening.
  const item =
    expected.length === 1 && /\bmaterials?\b/i.test(details) && /\bitems?\b/i.test(details)
      ? /\b\d+\s+([\p{L}-]+)\s+([\p{L}-]+)(?=[.,;:]|\s*$)/u.exec(source)
      : null;
  const required = item ? contentWords(item[0].replace(/^\d+\s+/, "")) : undefined;
  const retain = item && required?.size === 2 ? " Keep the phrase " + item[0] + "." : "";
  const issue = /\b(?:open|unresolved|pending) (?:issues?|questions?|items?)\b/i.test(details);
  const guidance =
    issue &&
    !/\b(?:dates?|owners?|deadlines?|timeline|responsibilit\w*|assignees?)\b/i.test(details)
      ? " Use two compact clauses for the decision and what is still open. Omit background, project names and scheduling or ownership details unless essential to the question."
      : "";
  return {
    max,
    /** A draft that may have a "not" on the wrong fact is delivered with a note, one that surely has it is not. */
    shortfall(draft: string) {
      if (problem(draft) || doubtful(source, draft)?.how !== "perhaps") return;
      return { count: wordCount(draft), text: draft.trim(), note: WORDING_NOTE };
    },
    withoutFiller: undefined,
    instruction: `Return only the revision, at most ${max} words. Aim for ${Math.max(1, Math.floor(max * 0.7))} words. Use the original key terms for the facts and open issues the user asked to retain. Remove filler and secondary details. Do not add assumptions, numbers or a preamble.${guidance}${retain}`,
    problem: (text: string) => problem(text) ?? doubtful(source, text)?.fix,
  };
  function problem(text: string): string | undefined {
      const count = wordCount(text);
      if (!count || count > max)
        return `The last revision had ${count} words. Use telegram style, without filler. Keep only requested details. Target ${Math.max(1, Math.floor(max * 0.55))} words.`;
      if (expected.length && numbers(text).join("|") !== expected.join("|"))
        return "Preserve the original numbers exactly, with no additional numbers.";
      if (retain && required) {
        const said = contentWords(text);
        if (![...required].every((word) => said.has(word))) return retain.trim();
      }
  }
}

const NEGATION = /\b(?:not|no|none|nobody|nothing|never|neither|nor|without|cannot)\b|n['’]t\b/i;
const FUNCTION_WORDS = new Set(
  "a an and any are as at be been by for from has have had he her his in is it its of on or our she so still that the their them there these they this those to was we were which will with you".split(
    " ",
  ),
);
function contentWords(text: string) {
  const words = text.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];
  return new Set(words.filter((word) => word.length > 1 && !FUNCTION_WORDS.has(word)));
}

// Whole closing remarks only. A line mentioning a figure, a person or
// anything beyond these generic descriptions must stay for validation.
function isRecap(line: string) {
  const text = line.replace(/[.!]$/, "");
  return (
    /^(?:these|those) (?:missing )?(?:details|items|facts) (?:persist|remain(?: open| unresolved)?)(?: issues| without (?:further (?:specification|information)|resolution))?$/i.test(text) ||
    /^the decision stands (?:as stated without further elaboration|(?:but|while) (?:financial |scheduling |and |execution |specific |the )*details (?:are|remain) missing)$/i.test(text) ||
    /^the (?:issue|matter|agreement|decision) lacks specific (?:completion )?timelines(?: (?:or|and) responsible (?:individuals|parties))?$/i.test(text) ||
    /^all facts are presented exactly as supplied$/i.test(text)
  );
}

// A single "not" in both texts says nothing about which fact was denied.
// For short English notes compare local wording, allowing reordered clauses,
// contractions and "no A or B" split into "no A" and "no B". This is a
// conservative retry signal, not a general entailment check.
function negativeFacts(text: string, implicit?: ReadonlySet<string>) {
  if (!NEGATION.test(text)) return "";
  const facts = new Set<string>();
  const normalized = text.toLowerCase().replace(/\b(?:\w+n['’]t|cannot)\b/g, "not");
  for (const clause of normalized.split(/[.!?;,:]|\b(?:but|while|whereas)\b/)) {
    const tokens = clause.match(/[\p{L}\d]+/gu) ?? [];
    for (const [index, token] of tokens.entries()) {
      // Possession changes the meaning even if the missing object stays the same.
      if (
        token === "no" &&
        /^(?:has|have|had)$/.test(tokens[index - 1] ?? "") &&
        !implicit?.has(tokens[index - 2] ?? "")
      )
        facts.add([tokens[index - 2], "has no", tokens[index + 1]].join(" "));
    }
    const words = tokens.filter(
      (word) =>
        (word === "or" || !FUNCTION_WORDS.has(word)) &&
        !/^(?:do|does|did|can|could|would|should|yet|also)$/.test(word),
    );
    for (const [i, word] of words.entries()) {
      if (!NEGATION.test(word)) continue;
      const next = words[i + 1] ?? "";
      if (word === "no" || word === "without" || word === "neither") {
        let j = i;
        do {
          j++;
          if (
            /^(?:assigned|designated|specific|confirmed|named)$/.test(words[j] ?? "") &&
            words[j + 1]
          )
            j++;
          facts.add("no " + (words[j] ?? ""));
          j++;
        } while (words[j] === "or" || words[j] === "nor");
      } else if (word !== "nor") {
        facts.add([words[i - 1] ?? "", word, next].join(" "));
      }
    }
  }
  return [...facts].sort().join("|");
}

/** "sign" and "signed", "agree" and "agreed", "nut" and "nuts" */
function has(set: ReadonlySet<string>, word: string) {
  if (set.has(word) || set.has(word + "s") || (word.endsWith("s") && set.has(word.slice(0, -1)))) return true;
  return [...set].some((other) => Math.min(other.length, word.length) > 3 && (other.startsWith(word) || word.startsWith(other) || (word.length > 5 && other.startsWith(word.slice(0, -1)))));
}

/** Every word of the notes, by whether it stands in a clause with a negation, and behind the negation. */
function negationScope(text: string) {
  const plain = new Set<string>(), denied = new Set<string>(), behind = new Set<string>();
  const denials: string[][] = [];
  const joined = text
    .replace(/\b(\p{L}{2,}) ([A-HJ-Z])\b/gu, "$1$2") // "Room A" is one name
    .toLowerCase()
    .replace(/\b(?:\w+n['’]t|cannot)\b/g, "not");
  for (const clause of joined.split(/[.!?;,:]|\b(?:but|while|whereas|with|because|since|although|though)\b/)) {
    const words = clause.match(/[\p{L}\d]+/gu) ?? [];
    const at = words.findIndex((word) => NEGATION.test(word));
    if (at >= 0) denials.push(words);
    for (const [i, word] of words.entries()) {
      if (word.length < 2 || FUNCTION_WORDS.has(word) || NEGATION.test(word)) continue;
      (at < 0 ? plain : denied).add(word);
      if (at >= 0 && i > at) behind.add(word);
    }
  }
  return { plain, denied, behind, denials };
}

/** A clear change: what the notes deny is now stated, what they state is now denied, or somebody new is said to have nothing. */
function negationMoved(source: string, text: string) {
  if (NEGATION.test(source) !== NEGATION.test(text)) return true;
  const was = negationScope(source), is = negationScope(text);
  if ([...was.denied].some((word) => !has(was.plain, word) && has(is.plain, word) && !has(is.denied, word))) return true;
  if ([...was.plain].some((word) => !has(was.denied, word) && has(is.behind, word) && !has(is.plain, word))) return true;
  // A denial about nothing the notes deny was made up.
  if (is.denials.some((words) => !words.some((word) => has(was.denied, word)))) return true;
  if (/\b(?:we|i|our|my)\b/i.test(source)) return false;
  const known = contentWords(source);
  return [...text.toLowerCase().matchAll(/(?<![\p{L}\d])([\p{L}\d]+) (?:has|have|had) no\b/gu)].some(([, who]) => !known.has(who!) && !FUNCTION_WORDS.has(who!));
}

const HELPER = /^(?:is|are|was|were|has|have|had|do|does|did|will|would|can|could|should|may|might|must)$/;
/** "Not until May", "not without a leash", "no doubt", "do not forget": such words do not simply deny the fact. */
const NOT_PLAINLY_DENIED = /\b(?:until|till|before|unless|doubt|forget|just|merely|so|no (?:later|more|less|fewer|earlier|longer) than)\b/;
/** "Needs to be signed" does not say that it is signed. */
const STILL_TO_COME = /\b(?:needs?|must|should|to be|remains?|if)\b/;
const OUGHT = /\b(?:must|should)\b/;
const isContent = (word: string) => (word.length > 1 || /\d/.test(word)) && !FUNCTION_WORDS.has(word) && !HELPER.test(word) && !NEGATION.test(word);

const PLANNED = /\b(?:will|going to)\b/;
const PRONOUN = /^(?:he|she|it|they)$/;

/** What a text states and what it denies, clause by clause. Words that could belong to either are in both sets and in no fact. `known` holds the words of the notes, for a draft. */
function factsOf(text: string, known?: ReadonlySet<string>) {
  const facts: { denies: boolean; all: string[]; at: number; words: Set<string>; clause: string; who: string[] }[] = [];
  // Whom "she" can mean: the last one named. After "Tom does not eat meat. Lena eats meat." it can be either, both say
  // the same kind of thing; after "Leni may not go home. Karl feels better." it is Karl.
  let named: { subject: string[]; rest: Set<string> }[] = [];
  const stated = new Set<string>(), denied = new Set<string>();
  const unclear = (words: readonly string[]) => { for (const word of words.filter(isContent)) { stated.add(word); denied.add(word); } };
  const parts = text
    .replace(/\b(\p{L}{2,}) ([A-HJ-Z])\b/gu, "$1$2") // "Room A" is one name
    .toLowerCase()
    .replace(/, however,/g, "")
    .replace(/\bcan(?:not|['’]t)\b/g, "can not")
    .replace(/\bwon['’]t\b/g, "will not")
    .replace(/(?<!\p{L})(\p{L}+)n['’]t\b/gu, "$1 not")
    .split(/([.!?;,:\n()[\]–—]|\s[-/]+\s|\b(?:but|while|whereas|with|because|since|although|though|only|unlike|except)\b)/);
  // "Invoice paid: no" is one fact, "Summary: the invoice is paid" is not.
  for (let n = 0; n + 2 < parts.length; n += 2) {
    const label = parts[n + 1] === ":" ? (parts[n]!.match(/[\p{L}\d]+/gu) ?? []) : [];
    const words = label.filter(isContent);
    if (!words.length || words.length > 4 || label.some((word) => HELPER.test(word)) || (known && !words.every((word) => has(known, word)))) continue;
    parts[n + 2] = parts[n]! + " " + parts[n + 2]!;
    parts[n] = "";
  }
  let inDenial = false;
  for (let n = 0; n < parts.length; n += 2) {
    // "The wall is not safe and the roof is safe" holds two facts; "Tom and Lena did not pay" holds one.
    const clauses: string[] = [];
    for (const piece of parts[n]!.split(/\band\b/)) {
      const helps = (clause: string) => (clause.match(/[\p{L}\d]+/gu) ?? []).some((word) => HELPER.test(word));
      // "Approved the plan and did not approve the budget": the second one shares the subject.
      const goesOn = HELPER.test(/[\p{L}\d]+/u.exec(piece)?.[0] ?? "") && (clauses.at(-1)?.match(/[\p{L}\d]+/gu) ?? []).filter(isContent).length > 1;
      if (clauses.length && !goesOn && !(helps(clauses.at(-1)!) && helps(piece))) clauses[clauses.length - 1] += " and " + piece;
      else clauses.push(piece);
    }
    for (const [k, clause] of clauses.entries()) {
      let all: string[] = clause.match(/[\p{L}\d]+/gu) ?? [];
      if (!all.length) continue;
      if (k === clauses.length - 1 && parts[n + 1] === "?") { unclear(all); continue; } // a question states nothing
      const who = PRONOUN.test(all[0]!)
        ? named.filter((one) => one === named.at(-1) || [...one.rest].some((word) => has(named.at(-1)!.rest, word))).flatMap((one) => one.subject)
        : [];
      if (!k && !who.length && (n === 0 || /[.!?\n]/.test(parts[n - 1]!)) && !PRONOUN.test(all[0]!)) {
        const helper = all.findIndex((word) => HELPER.test(word));
        const subject = helper < 0 ? all.filter(isContent).slice(0, 2) : all.slice(0, helper).filter(isContent);
        if (subject.length) named = [...named.slice(-1), { subject, rest: new Set(all.filter((word) => isContent(word) && !subject.includes(word))) }];
      }
      let at = all.findIndex((word) => NEGATION.test(word));
      // "May not eat nuts, eggs or milk": the rest of a list belongs to the denial, or not.
      if (at < 0 && !k && inDenial && parts[n - 1] === "," && !all.some((word) => HELPER.test(word)) && all.filter(isContent).length <= 3) { unclear(all); continue; }
      inDenial = at >= 0;
      if (at >= 0) {
        if (NOT_PLAINLY_DENIED.test(clause) || all.filter((word) => NEGATION.test(word)).length > 1) { unclear(all); continue; }
        const after = all.indexOf("and", at);
        if (after > 0) { unclear(all.slice(after)); all = all.slice(0, after); }
        const before = all.lastIndexOf("and", at);
        if (before > 0 && all.slice(0, before).filter(isContent).length > 1) { unclear(all.slice(0, before)); all = all.slice(before + 1); at -= before + 1; }
      }
      const words = new Set(all.filter(isContent));
      for (const word of words) (at < 0 ? stated : denied).add(word);
      facts.push({ denies: at >= 0, all, at, words, clause, who });
    }
  }
  return { facts, stated, denied };
}

const SWAPPED = 'A "not" may be on the wrong fact. Check which facts the notes state and which they deny, and keep each one that way.';
const FIGURES = "A figure differs from the notes. Keep each figure with its own unit, date and fact, and add no other figures.";
/** A mistake that words can show: a "not" on the wrong fact, or a figure with another unit, at another place or from nowhere. */
function doubtful(source: string, text: string): { how: "clear" | "perhaps"; fix: string } | undefined {
  const how = swappedFact(source, text);
  if (how) return { how, fix: SWAPPED };
  return source && changedFigure(source, text, true) ? { how: "perhaps", fix: FIGURES } : undefined;
}

/** Comparing every fact of a long list with every other one would hold up the whole Host. Past this it stays undecided. */
const MOST_COMPARISONS = 100_000;
/**
 * Two facts of the same kind with the "not" on the wrong one: "allergic to nuts, not to milk" told as "allergic to milk".
 * Speaks up only for a clause made of the words of two such facts, so a fact told in other words ("may drink milk") or left
 * out is never called a mistake. "clear" only when both facts changed places, "allergic to milk but not nuts". With only one
 * of them turned around it is "perhaps": an exception, a plan or a new detail can make it true in more ways than words can show.
 */
function swappedFact(source: string, text: string): "clear" | "perhaps" | undefined {
  if (!NEGATION.test(source)) return;
  const notes = factsOf(source), draft = factsOf(text, new Set([...notes.stated, ...notes.denied]));
  let found: "perhaps" | undefined;
  let left = MOST_COMPARISONS;
  // "Must take" against "must not take" is a change, not something still to come.
  const ordered = notes.facts.some((fact) => fact.denies && OUGHT.test(fact.clause));
  for (const { denies, all, at, words, clause } of draft.facts) {
    if (!denies && STILL_TO_COME.test(ordered ? clause.replace(OUGHT, "") : clause)) continue;
    // "The patient can eat fish", when the notes say "She can eat fish twice a week" about the patient.
    // "He can take aspirin" about Ben never excuses "Anna can take aspirin", when the notes deny exactly that by name.
    // A detail does not help: "Mia did not have surgery" against "Mia had surgery on the knee". Only a plan can still come true.
    const saysOpposite = notes.facts.some((fact) => fact.denies !== denies && ([...words].every((word) => has(fact.words, word)) ||
      (!fact.who.length && fact.words.size > 1 && !PLANNED.test(clause) && [...fact.words].every((word) => has(words, word)))));
    if (!saysOpposite && notes.facts.some((fact) => fact.who.length && fact.denies === denies && (!PLANNED.test(fact.clause) || PLANNED.test(clause)) &&
      [...words].some((word) => has(fact.words, word)) && [...words].every((word) => has(fact.words, word) || fact.who.includes(word)))) continue;
    // What the clause says now, and what the notes say about the same words.
    const [same, other, now] = denies ? [notes.stated, notes.denied, draft.stated] : [notes.denied, notes.stated, draft.denied];
    for (const word of words) {
      if (!has(same, word) || has(other, word) || has(now, word)) continue;
      const i = all.indexOf(word);
      for (const own of notes.facts) {
        if (own.denies === denies || !has(own.words, word)) continue;
        for (const twin of notes.facts) {
          if (!left--) return "perhaps";
          if (twin.denies !== denies) continue;
          const both = new Set([...own.words].filter((one) => has(twin.words, one)));
          if (![...words].some((one) => one !== word && has(both, one))) continue;
          if (![...words].every((one) => has(own.words, one) || has(twin.words, one))) continue;
          // Before the negation only a subject counts: "Maya and Jo have no tickets", not "Jo has tickets, Maya none".
          if (denies && i < at && (!HELPER.test(all[at - 1] ?? "") || all.slice(i + 1, at).some((between) => has(both, between)))) continue;
          // The other fact, turned around as well: "... but not nuts". A limit in other words, "not more than twice a week", is none.
          const still = denies ? draft.denied : draft.stated;
          const item = [...twin.words].filter((one) => !has(own.words, one) && !has(still, one));
          if (draft.facts.some((fact) => fact.denies !== denies && item.some((one) => has(fact.words, one)) && [...fact.words].every((one) => has(own.words, one) || has(twin.words, one)))) return "clear";
          found = "perhaps";
        }
      }
    }
  }
  return found;
}

function wordCount(text: string) {
  return text.match(/\S+/g)?.length ?? 0;
}

function numbers(text: string) {
  return (text.match(/[+-]?\d+(?:[.,]\d+)*%?/g) ?? []).sort();
}

// A short factual summary often grows a purpose clause to meet a minimum length.
// Check explicit purpose phrases conservatively. This is not a general factuality check.
function unsupportedPurpose(draft: string, source: string) {
  const words = new Set(source.toLowerCase().match(/[a-z]+/g));
  for (const match of draft.matchAll(
    /\b(?:for (?:the|an?|their|its)|for(?= (?:purchase|sale|resale|[a-z]+ purposes?)\b)|in order to|to(?= [a-z]+ (?:the|an?|their|its) )) ([a-z]+)(?: ([a-z]+))?/gi,
  )) {
    const head = match[1]!.toLowerCase();
    if (
      !words.has(head) &&
      !/^(?:group|team|project|decision|issue|time|purpose|be|have|keep|make|use)$/.test(head)
    )
      return match[0];
  }
}
