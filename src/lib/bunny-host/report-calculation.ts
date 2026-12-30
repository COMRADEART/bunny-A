/** Check only simple reports whose operation, inputs, target and result line are unambiguous. */
export function reportCalculation(goal: string, seed: string | undefined) {
  if (!seed || !/\breport\b/i.test(goal)) return;
  const targets = goal
    .match(/(?:^|(?<=[\s"`'()]))[\w.-]{1,128}\.md\b/gi)
    ?.filter((name) => name.toLowerCase() !== "from-chat.md");
  if (targets?.length !== 1) return;
  const label =
    /\b(?:line (?:beginning|starting)(?: with)?|label(?:ed)?)\s+["'`]?([a-z][a-z ]{0,30}):/i
      .exec(goal)?.[1]
      ?.trim();
  if (!label) return;
  const ops = [
    ...goal.matchAll(
      /\b(?:operation:\s*|calculate (?:the )?|compute (?:the )?)(add|sum|multiply|product|subtract|average|mean)\b/gi,
    ),
  ];
  if (ops.length !== 1) return;
  const op = ops[0]![1]!.toLowerCase();
  // Don't mistake dates, units, ranges, percentages or extra numbers for operands.
  const inputs = [...seed.matchAll(/:\s*([+-]?\d+(?:\.\d+)?)(?=\s*(?:[.,;](?:\s|$)|\n|$))/g)];
  if (inputs.length !== 2 || seed.match(/\d+(?:\.\d+)?/g)?.length !== 2) return;
  const [left, right] = inputs.map((m) => Number(m[1]));
  if (left === undefined || right === undefined || ![left, right].every(Number.isSafeInteger))
    return;
  if (op === "subtract" && !/subtract the second (?:number )?from the first\b/i.test(goal)) return;
  const value =
    op === "multiply" || op === "product"
      ? left * right
      : op === "subtract"
        ? left - right
        : op === "average" || op === "mean"
          ? (left + right) / 2
          : left + right;
  if (!Number.isSafeInteger(value * 2)) return;
  const target = targets[0]!;
  const expected = label + ": " + value;
  const line = new RegExp("^" + label + "\\s*:", "i");
  return {
    target,
    expected,
    problem(text: string | undefined) {
      const rows = text
        ?.split(/\r?\n/)
        .map((row) =>
          row
            .replace(/[*_`]/g, "")
            .trim()
            .replace(/^[-+]\s+/, ""),
        )
        .filter((row) => line.test(row));
      const number = rows?.[0]?.replace(line, "").trim().replace(/\.$/, "");
      if (
        rows?.length === 1 &&
        number &&
        /^[+-]?\d+(?:\.\d+)?$/.test(number) &&
        Number(number) === value
      )
        return;
      return `Check the ${op} in ${target}. Include exactly one result line reading "${expected}".`;
    },
  };
}
