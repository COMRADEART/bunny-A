/** Compares the figures of a text with those of its source, each with its unit and with what it belongs to. */

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const UNITS = new Map<string, string>([
  ["mcg", "µg"], ["ug", "µg"], ["µg", "µg"], ["μg", "µg"], ["microgram", "µg"], ["mg", "mg"], ["milligram", "mg"], ["g", "g"], ["gram", "g"], ["kg", "kg"], ["kilogram", "kg"], ["kilo", "kg"],
  ["ton", "t"], ["tonne", "t"], ["ml", "ml"], ["milliliter", "ml"], ["millilitre", "ml"], ["cl", "cl"], ["l", "l"], ["liter", "l"], ["litre", "l"],
  ["mm", "mm"], ["millimeter", "mm"], ["cm", "cm"], ["centimeter", "cm"], ["km", "km"], ["kilometer", "km"], ["kilometre", "km"], ["mile", "mile"], ["m", "m"], ["meter", "m"], ["metre", "m"],
  ["second", "second"], ["sec", "second"], ["minute", "minute"], ["min", "minute"], ["hour", "hour"], ["h", "hour"], ["hr", "hour"], ["day", "day"], ["week", "week"], ["month", "month"], ["year", "year"],
  ["%", "%"], ["percent", "%"], ["thousand", "thousand"], ["million", "million"], ["billion", "billion"], ["trillion", "trillion"],
  ["euro", "euro"], ["€", "euro"], ["eur", "euro"], ["dollar", "dollar"], ["$", "dollar"], ["usd", "dollar"], ["pound", "pound"], ["lb", "pound"], ["£", "pound"], ["am", "am"], ["pm", "pm"],
  ["°c", "°C"], ["celsius", "°C"], ["°f", "°F"], ["fahrenheit", "°F"], ["iu", "IU"], ["unit", "IU"], ["tablet", "tablet"], ["pill", "tablet"], ["capsule", "capsule"], ["drop", "drop"], ["time", "time"],
  ...MONTHS.map((month): [string, string] => [month, month]),
]);
const unitOf = (word: string | undefined) => {
  const plain = (word ?? "").toLowerCase();
  return UNITS.get(plain) ?? UNITS.get(plain.replace(/s$/, "")) ?? null;
};
const SPELLED = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
const COUNTED = new Map([...SPELLED.slice(3).map((word, at): [string, number] => [word, at + 3]), ...["thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred"].map((word, at): [string, number] => [word, 30 + at * 10])]);
const SMALL_WORDS = new Set("a an and any are as at be been by for from has have had he her his in is it its of on or our she so that the their them there they this to was we were will with you per each about only".split(" "));

/** Units of one kind in its smallest one: 90 minutes are 1.5 hours. */
const SIZES: Record<string, [kind: string, size: number]> = {
  second: ["time", 1], minute: ["time", 60], hour: ["time", 3_600], day: ["time", 86_400], week: ["time", 604_800],
  "µg": ["mass", 1], mg: ["mass", 1e3], g: ["mass", 1e6], kg: ["mass", 1e9], t: ["mass", 1e12],
  ml: ["volume", 1], cl: ["volume", 10], l: ["volume", 1e3], mm: ["length", 1], cm: ["length", 10], m: ["length", 1e3], km: ["length", 1e6],
};
/** Where "1.200" is 1200 to a German reader; a dose or a length of 1.250 stays what it is. */
const grouped = (raw: string, unit: string | null) => (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(raw) && !["mass", "volume", "length"].includes(SIZES[unit?.split("/")[0] ?? ""]?.[0] ?? "") ? Number(raw.replaceAll(".", "")) : null);
/** The same figure said in another way. */
function sameFigure(one: Figure, two: Figure): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
  if (one.unit === two.unit && (one.thousands === two.value || two.thousands === one.value || (one.thousands !== null && one.thousands === two.thousands))) return true;
  if (one.unit === "pm" && two.unit !== "pm" && two.unit !== "am") return two.unit === null && one.value < 12 && two.value === one.value + 12;
  if (two.unit === "pm" && one.unit !== "pm" && one.unit !== "am") return one.unit === null && two.value < 12 && one.value === two.value + 12;
  const a = SIZES[one.unit ?? ""], b = SIZES[two.unit ?? ""];
  return !!a && !!b && a[0] === b[0] && near(one.value * a[1], two.value * b[1]);
}

type Figure = { thousands: number | null; value: number; unit: string | null; words: Set<string>; side: "from" | "to" | null; total: boolean };

const valueOf = (raw: string) => Number(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw) ? raw.replaceAll(",", "") : raw.replace(",", "."));
const content = (text: string) => (text.toLowerCase().match(/\p{L}{2,}/gu) ?? []).filter((word) => !SMALL_WORDS.has(word) && !unitOf(word) && !COUNTED.has(word)).map((word) => word.replace(/(?<=\p{L}{4})s$/u, ""));

function figuresOf(text: string, source = false): Figure[] {
  const found: Figure[] = [];
  const clean = text.replace(/\b([ap])\.\s?m\b\.?/gi, "$1m").replace(/^[^\S\n]*\d{1,2}[.)][^\S\n]+/gm, "").replace(/\b(\d{1,2}):00\b/g, "$1")
    .replace(/([$€£]\d+(?:[.,]\d+)*)(m|bn|k)\b/g, (_whole, sum: string, size: string) => `${sum} ${size === "m" ? "million" : size === "bn" ? "billion" : "thousand"}`)
    .replace(source ? /\btwice\b/gi : /(?!)/, "2 times").replace(source ? /\btwo(?= (?:tablet|pill|capsule|drop|time)s\b)/gi : /(?!)/, "2")
    .replace(/([$€£])(\d+(?:[.,]\d+)*)(\s+(?:thousand|million|billion|trillion)\b)?/gi, (_whole, money: string, raw: string, size = "") => `${raw}${size} ${unitOf(money)}`)
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (whole, year: string, month: string, day: string) => (MONTHS[Number(month) - 1] ? `${MONTHS[Number(month) - 1]} ${day}, ${year}` : whole))
    .replace(/\b(\p{L}+)(?=[ -](\p{L}+))/gu, (word, _same: string, next: string) => (COUNTED.has(word.toLowerCase()) && unitOf(next) ? String(COUNTED.get(word.toLowerCase())) : word));
  let lead: string[] = [];
  for (const part of clean.split(/[.!?;,](?=\s|$)|\n|\b(?:and|but|while|whereas|then)\b/i)) {
    const here = [...part.matchAll(/(?<![\p{L}\d])(?:(\p{L}+)\s+)?([-\u2212](?=\d))?([$€£])?(\d+(?:[.,]\d+)*)\s*-?(%|[$€£]|°\s?[CF]\b|[\p{L}]+)?((?:\s+per\s+|\s*\/\s*)(?:kg|ml|l|day|hour|week|month|year|person)\b)?/giu)];
    const first = here[0], start = first ? content(part.slice(0, first.index! + (first[1]?.length ?? 0))) : [];
    const total = here.length > 0 && /\b(?:totals?|together|altogether|combined|overall|sum|in all|insgesamt|zusammen|gesamt)\b/i.test(part);
    // "5 mg in the morning and 10 mg in the evening": who takes it stands only before the first.
    if (start.length) lead = start;
    for (const [, before, minus, money, raw, after, per] of here) {
      const value = valueOf(raw!) * (minus ? -1 : 1);
      if (!Number.isFinite(value)) continue;
      const month = before && MONTHS.includes(before.toLowerCase()) ? before.toLowerCase() : null;
      const plain = month ?? unitOf(money ?? after?.replace(/\s/g, "")), rate = plain && per && SIZES[plain]?.[0] !== "time" ? /(\w+)$/.exec(per)![1]!.toLowerCase() : null;
      const unit = rate && ["kg", "ml", "l"].includes(rate) ? `${plain}/${rate}` : plain;
      // Two figures in one part: which words belong to which of them is not certain.
      const words = here.length > 1 ? [] : [...(start.length ? [] : lead), ...content(part)];
      const side = /^(?:from)$/i.test(before ?? "") ? "from" : /^(?:to|until|till)$/i.test(before ?? "") ? "to" : null;
      found.push({ value, unit, thousands: grouped(raw!, unit), words: new Set(words), side, total });
    }
  }
  return found;
}

const meets = (words: ReadonlySet<string>, own: ReadonlySet<string>, other: ReadonlySet<string>) => [...words].some((word) => own.has(word) && !other.has(word));

/**
 * What changed between the source and the text: another unit ("5 mg" told as "5 g", "March 3" as "May 3"), two figures that
 * changed places, or, with `added`, a figure the source does not have. It compares words, so it can miss a mistake.
 */
export function changedFigure(source: string, text: string, added = false): "unit" | "swap" | "added" | undefined {
  const known = figuresOf(source, true), told = figuresOf(text);
  const byValue = new Map<number, Figure[]>();
  for (const figure of known) { const same = byValue.get(figure.value); if (same) same.push(figure); else byValue.set(figure.value, [figure]); }
  const spelled = new Set((source.toLowerCase().match(/\p{L}+/gu) ?? []).map((word) => SPELLED.indexOf(word)).filter((value) => value >= 0));
  // Comparing every figure of a very long list with every other would hold up the Host. Then it stays undecided.
  if (known.length * told.length > 200_000) return added ? "added" : undefined;
  for (const figure of told) {
    const { value, unit, words, side } = figure, same = byValue.get(value);
    if (same) {
      if (unit && !same.some((one) => one.unit === unit) && same.some((one) => one.unit) && !known.some((one) => sameFigure(one, figure))) return "unit";
      if (side && same.every((one) => one.side && one.side !== side)) return "swap";
      // The figure of one fact told of another: "10 mg in the morning" when that is the evening's.
      const own = same.length === 1 ? same[0]! : null;
      if (own?.words.size && words.size) {
        const others = known.filter((one) => one !== own && one.unit === own.unit && one.value !== value && one.words.size);
        if (others.length && others.length < 50 && ![...words].some((word) => own.words.has(word) && !others.every((one) => one.words.has(word))) && others.some((one) => meets(words, one.words, own.words))) return "swap";
      }
      continue;
    }
    if (known.some((one) => sameFigure(one, figure)) || !added || (spelled.has(value) && !unit)) continue;
    // A total of like figures is worked out, not made up, when it is called one.
    if (!figure.total || known.filter((one) => one.unit === unit).reduce((sum, one) => sum + one.value, 0) !== value) return "added";
  }
  if (told.length > 200) return;
  for (const one of told) for (const two of told) {
    if (one.value >= two.value || one.unit !== two.unit) continue;
    const first = byValue.get(one.value), second = byValue.get(two.value);
    if (first?.length !== 1 || second?.length !== 1 || first[0]!.unit !== second[0]!.unit) continue;
    const a = first[0]!.words, b = second[0]!.words;
    if (meets(one.words, b, a) && !meets(one.words, a, b) && meets(two.words, a, b) && !meets(two.words, b, a)) return "swap";
  }
}
