/** Compares the figures of a text with those of its source, each with its unit and with what it belongs to. */

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const UNITS = new Map<string, string>([
  ["mcg", "µg"], ["ug", "µg"], ["µg", "µg"], ["μg", "µg"], ["microgram", "µg"], ["mg", "mg"], ["milligram", "mg"], ["g", "g"], ["gram", "g"], ["kg", "kg"], ["kilogram", "kg"], ["kilo", "kg"],
  ["ton", "t"], ["tonne", "t"], ["ml", "ml"], ["milliliter", "ml"], ["millilitre", "ml"], ["cl", "cl"], ["l", "l"], ["liter", "l"], ["litre", "l"],
  ["mm", "mm"], ["millimeter", "mm"], ["cm", "cm"], ["centimeter", "cm"], ["km", "km"], ["kilometer", "km"], ["kilometre", "km"], ["mile", "mile"], ["meter", "m"], ["metre", "m"],
  ["second", "second"], ["sec", "second"], ["minute", "minute"], ["min", "minute"], ["hour", "hour"], ["day", "day"], ["week", "week"], ["month", "month"], ["year", "year"],
  ["%", "%"], ["percent", "%"], ["thousand", "thousand"], ["million", "million"], ["billion", "billion"], ["trillion", "trillion"],
  ["euro", "euro"], ["dollar", "dollar"], ["pound", "pound"], ["am", "am"], ["pm", "pm"],
  ...MONTHS.map((month): [string, string] => [month, month]),
]);
const unitOf = (word: string | undefined) => {
  const plain = (word ?? "").toLowerCase();
  return UNITS.get(plain) ?? UNITS.get(plain.replace(/s$/, "")) ?? null;
};
const SPELLED = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
const SMALL_WORDS = new Set("a an and any are as at be been by for from has have had he her his in is it its of on or our she so that the their them there they this to was we were will with you per each about only".split(" "));

/** Units of one kind in its smallest one: 90 minutes are 1.5 hours. */
const SIZES: Record<string, [kind: string, size: number]> = {
  second: ["time", 1], minute: ["time", 60], hour: ["time", 3_600], day: ["time", 86_400], week: ["time", 604_800],
  "µg": ["mass", 1], mg: ["mass", 1e3], g: ["mass", 1e6], kg: ["mass", 1e9], t: ["mass", 1e12],
  ml: ["volume", 1], cl: ["volume", 10], l: ["volume", 1e3], mm: ["length", 1], cm: ["length", 10], m: ["length", 1e3], km: ["length", 1e6],
};
/** The same figure said in another way. */
function sameFigure(one: Figure, two: Figure): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
  if (one.unit === two.unit && (one.thousands === two.value || two.thousands === one.value || (one.thousands !== null && one.thousands === two.thousands))) return true;
  if (one.unit === "pm" && two.unit !== "pm" && two.unit !== "am") return two.unit === null && one.value < 12 && two.value === one.value + 12;
  if (two.unit === "pm" && one.unit !== "pm" && one.unit !== "am") return one.unit === null && two.value < 12 && one.value === two.value + 12;
  const a = SIZES[one.unit ?? ""], b = SIZES[two.unit ?? ""];
  return !!a && !!b && a[0] === b[0] && near(one.value * a[1], two.value * b[1]);
}

type Figure = { /** "1.200" can also be the German way to write 1200. */ thousands: number | null; value: number; unit: string | null; words: Set<string> };

const valueOf = (raw: string) => Number(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(raw) ? raw.replaceAll(",", "") : raw.replace(",", "."));

function figuresOf(text: string): Figure[] {
  const found: Figure[] = [];
  const clean = text.replace(/\b([ap])\.\s?m\b\.?/gi, "$1m").replace(/^\s*\d{1,2}[.)]\s+/gm, "");
  for (const part of clean.split(/[.!?;,](?=\s|$)|\n|\b(?:and|but|while|whereas|then)\b/i)) {
    const here = [...part.matchAll(/(?<![\p{L}\d])(?:(\p{L}+)\s+)?(\d+(?:[.,]\d+)*)\s*-?(%|[\p{L}]+)?/gu)];
    for (const [, before, raw, after] of here) {
      const value = valueOf(raw!);
      if (!Number.isFinite(value)) continue;
      const month = before && MONTHS.includes(before.toLowerCase()) ? before.toLowerCase() : null;
      // Two figures in one part: which words belong to which of them is not certain.
      const words = here.length > 1 ? [] : (part.toLowerCase().match(/\p{L}{2,}/gu) ?? []).filter((word) => !SMALL_WORDS.has(word) && !unitOf(word));
      found.push({ thousands: /^\d{1,3}(?:\.\d{3})+$/.test(raw!) ? Number(raw!.replaceAll(".", "")) : null, value, unit: month ?? unitOf(after), words: new Set(words) });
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
  const known = figuresOf(source), told = figuresOf(text);
  const byValue = new Map<number, Figure[]>();
  for (const figure of known) byValue.set(figure.value, [...(byValue.get(figure.value) ?? []), figure]);
  const spelled = new Set((source.toLowerCase().match(/\p{L}+/gu) ?? []).map((word) => SPELLED.indexOf(word)).filter((value) => value >= 0));
  for (const figure of told) {
    const { value, unit } = figure;
    if (known.length <= 200 && known.some((one) => sameFigure(one, figure))) continue;
    const same = byValue.get(value);
    if (same) { if (unit && same.every((one) => one.unit && one.unit !== unit)) return "unit"; continue; }
    if (!added || spelled.has(value)) continue;
    // A total of like figures is worked out, not made up.
    if (known.filter((one) => one.unit === unit).reduce((sum, one) => sum + one.value, 0) !== value) return "added";
  }
  if (known.length > 200 || told.length > 200) return;
  for (const one of told) for (const two of told) {
    if (one.value >= two.value || one.unit !== two.unit) continue;
    const first = byValue.get(one.value), second = byValue.get(two.value);
    if (first?.length !== 1 || second?.length !== 1 || first[0]!.unit !== second[0]!.unit) continue;
    const a = first[0]!.words, b = second[0]!.words;
    if (meets(one.words, b, a) && !meets(one.words, a, b) && meets(two.words, a, b) && !meets(two.words, b, a)) return "swap";
  }
}
