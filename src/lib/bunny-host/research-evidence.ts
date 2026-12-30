import { changedFigure } from "./figures.ts";
import type { Finding, Research } from "./research.server.ts";

/** These checks can flag a mismatch. Lexical similarity cannot verify an inference. */
export type ClaimEvidence = {
  kind: "passage" | "interpretation" | "review" | "unsourced";
  warnings: string[];
  related: number[];
};

/** Only an explicit publisher field qualifies. Never infer publication from crawl or modification time. */
export function publicationDay(raw: string | undefined): string | undefined {
  const match = /^(\d{4}-\d{2}-\d{2})(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.exec(
    raw?.trim() ?? "",
  );
  if (!match || !Number.isFinite(Date.parse(match[0]))) return;
  const day = match[1]!;
  if (new Date(day).toISOString().slice(0, 10) === day) return day;
}

const ignore = new Set(
  "the an are was been with from what when which does did had have that this not never without and for but its".split(
    " ",
  ),
);
const terms = (text: string) =>
  new Set((text.toLowerCase().match(/[\p{L}]{3,}/gu) ?? []).filter((word) => !ignore.has(word)));
const numbers = (text: string) => new Set(text.match(/[-+−]?\d+(?:[.,]\d+)*%?/g) ?? []);
const negative = (text: string) =>
  /\b(?:not|no|neither|never|without|cannot|false|denied|failed)\b|n['’]t\b/i.test(text);
const shared = (a: Set<string>, b: Set<string>) => [...a].filter((t) => b.has(t)).length;
const signature = (text: string) => ({
  terms: terms(text),
  weekdays: new Set(
    text.toLowerCase().match(/\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g) ??
      [],
  ),
  negative: negative(text),
  numbers: numbers(text),
});
function mismatch(a: ReturnType<typeof signature>, b: ReturnType<typeof signature>) {
  const overlap = shared(a.terms, b.terms);
  if (overlap < 2 || overlap < Math.min(a.terms.size, b.terms.size) * 0.6) return false;
  return (
    a.negative !== b.negative ||
    (a.weekdays.size > 0 && b.weekdays.size > 0 && !shared(a.weekdays, b.weekdays)) ||
    (!!a.numbers.size &&
      !!b.numbers.size &&
      shared(a.numbers, b.numbers) < Math.max(a.numbers.size, b.numbers.size))
  );
}

/** Pairs that turn a finding around. Only the plain cases: one side in the passages, only the other one in the answer. */
const OPPOSITES: [RegExp, RegExp][] = [
  [/\b(?:rais(?:es?|ed|ing)|increas(?:es?|ed|ing)|gr[eo]ws?|rises?|rose)\b/i, /\b(?:reduc(?:es?|ed|ing)|decreas(?:es?|ed|ing)|lower(?:s|ed|ing)?|falls?|fell|shr[aiu]nks?)\b/i],
  [/\bmore than\b/i, /\b(?:less|fewer) than\b/i],
  [/\bat least\b/i, /\b(?:at most|no more than|up to|maximum)\b/i],
  [/\bsafe\b/i, /\b(?:unsafe|dangerous|harmful)\b/i],
  [/\bbefore\b/i, /\bafter\b/i],
];
const opposite = (source: string, text: string) =>
  OPPOSITES.some((pair) => [pair, [pair[1], pair[0]] as const].some(([one, other]) => one.test(source) && !other.test(source) && other.test(text) && !one.test(text)));

export function evidenceFor(
  research: Pick<Research, "answer" | "findings" | "question" | "createdAt">,
): ClaimEvidence[] {
  const checked = research.findings
    .filter((row) => row.checked)
    .map((row) => ({ row, ...signature(row.quote) }));
  const question = terms(research.question);
  const wantsCurrent = /\b(latest|recent|current|today|now|newest)\b/i.test(research.question);
  const date = new Date(research.createdAt).toISOString().slice(0, 10);
  return research.answer.map((claim) => {
    const cited = checked.filter((source) => claim.sources.includes(source.row.n));
    if (!cited.length) return { kind: "unsourced", warnings: [], related: [] };
    const warnings = new Set<string>();
    // Strip only references to the actual cited IDs and their known publisher dates.
    // Keep the original text for display and never drop an unexplained quantity.
    const prose = claim.text
      .replace(/\b(?:source\s+|n:\s*)(\d+)\b(?![.%]\d|%)/gi, (match, id) =>
        cited.some(({ row }) => row.n === Number(id)) ? "" : match,
      )
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, (day) =>
        cited.some(({ row }) => row.published === day) ? "" : day,
      )
      .replace(/\b(?:and |which )?cannot establish current status\b/gi, "");
    const said = signature(prose),
      related = new Set<number>();
    const exact = cited.some((source) => source.row.quote === claim.text);
    const combined = new Set(cited.flatMap((source) => [...source.terms]));
    if (said.terms.size >= 2 && !shared(said.terms, combined))
      warnings.add("No matching topic words in the cited passages.");
    if (question.size >= 2 && !shared(question, combined))
      warnings.add("Check relevance to the question.");
    if ([...said.numbers].some((n) => !cited.some((source) => source.numbers.has(n))))
      warnings.add("A number in the answer is missing from the cited passages.");
    const passages = cited.map((source) => source.row.quote).join("\n");
    if (!exact && (changedFigure(passages, prose) || opposite(passages, prose)))
      warnings.add("Check the wording or figures against the passage.");
    for (const source of cited) {
      const day = source.row.published;
      if (day && day > date) warnings.add("Publication date is in the future.");
      if (wantsCurrent && !day)
        warnings.add("Publication date unknown. Check whether the information is current.");
      if (wantsCurrent && day && day < date)
        warnings.add("A publication date alone cannot establish the latest status.");
      if (!exact && mismatch(said, source))
        warnings.add("Check the wording or figures against the passage.");
      for (const other of checked) {
        if (other === source || !mismatch(source, other)) continue;
        warnings.add("Possible conflict between passages.");
        if (!claim.sources.includes(other.row.n)) related.add(other.row.n);
      }
    }
    return {
      kind: warnings.size ? "review" : exact ? "passage" : "interpretation",
      warnings: [...warnings],
      related: [...related],
    };
  });
}

export const quotedAnswer = (checked: Finding[]) =>
  checked.map((row) => ({ text: row.quote, sources: [row.n] }));
