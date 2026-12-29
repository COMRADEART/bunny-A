/** Told below a summary that stayed too short. It holds no figures: a follow-up checks the figures of the text. */
export const SHORTFALL_NOTE =
  "(Shorter than the length you asked for. Please check it against your notes.)";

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
      ? `Write ${min} to ${max} words, about ${target}. Give each fact its own full, separate sentence, including each thing that is missing. Name the subject in the first sentence. Keep what was decided apart from what is still open.`
      : prose
        ? `Write about ${sentences} full sentences of ${Math.round(target / sentences)} words each.`
        : `Write just the requested text. Target ${target} words, minimum ${min}, maximum ${max}.`;
    const problem = (text: string) => {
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
      problem,
      /** Drops one sentence with no word of the source, no figure and no negation, when the rest holds every word of the source and fits. */
      withoutFiller(text: string) {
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
      /** When no draft fits, a correct answer that is only too short is still worth more than an error. */
      shortfall(text: string) {
        const count = wordCount(text);
        if (!sparse || count >= min) return;
        // Most of what the notes say has to be there. This compares words and does not prove the text right.
        const facts = contentWords(source);
        const said = contentWords(text);
        if ([...facts].filter((word) => said.has(word)).length < facts.size * 0.7) return;
        if (NEGATION.test(source) !== NEGATION.test(text)) return;
        if (digits && numbers(text).join("|") !== values.join("|")) return;
        if (unsupportedPurpose(text, source)) return;
        return { count, note: SHORTFALL_NOTE };
      },
    };
  }
  if (half && !source) return;
  const max = absolute ? Number(absolute[1]) : Math.ceil(wordCount(source) / 2);
  if (!max) return;
  const expected = keepNumbers ? numbers(source) : [];
  const details = command + " " + directives;
  const issue = /\b(?:open|unresolved|pending) (?:issues?|questions?|items?)\b/i.test(details);
  const guidance =
    issue &&
    !/\b(?:dates?|owners?|deadlines?|timeline|responsibilit\w*|assignees?)\b/i.test(details)
      ? " Use two compact clauses for the decision and what is still open. Omit background, project names and scheduling or ownership details unless essential to the question."
      : "";
  return {
    max,
    shortfall: undefined,
    withoutFiller: undefined,
    instruction: `Return only the revision, at most ${max} words. Aim for ${Math.max(1, Math.floor(max * 0.7))} words. Use the original key terms for the facts and open issues the user asked to retain. Remove filler and secondary details. Do not add assumptions, numbers or a preamble.${guidance}`,
    problem(text: string): string | undefined {
      const count = wordCount(text);
      if (!count || count > max)
        return `The last revision had ${count} words. Use telegram style, without filler. Keep only requested details. Target ${Math.max(1, Math.floor(max * 0.55))} words.`;
      if (expected.length && numbers(text).join("|") !== expected.join("|"))
        return "Preserve the original numbers exactly, with no additional numbers.";
    },
  };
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
    /\b(?:for (?:the|an?|their|its)|in order to|to(?= [a-z]+ (?:the|an?|their|its) )) ([a-z]+)(?: ([a-z]+))?/gi,
  )) {
    const head = match[1]!.toLowerCase();
    if (
      !words.has(head) &&
      !/^(?:group|team|project|decision|issue|time|purpose|be|have|keep|make|use)$/.test(head)
    )
      return match[0];
  }
}
