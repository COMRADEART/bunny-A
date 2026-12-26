/**
 * The name of a Mission or a task: the first line of what was asked. The composer puts project facts and attached files in a
 * `<context>` block in front, and a plan starts with a fixed sentence; neither says what the work is. The LAST closing mark
 * ends the block, so an attached file that contains one cannot name the work on an approval card.
 */
export function workTitle(text: string): string {
  const [, role = "", asked = ""] = /^(\[Bunny mission · [^\]\n]*\] )?([\s\S]*)$/.exec(text.trim())!;
  const end = /^<context>\n/.test(asked) ? asked.lastIndexOf("\n</context>") : -1;
  const request = (end < 0 ? asked : asked.slice(end + "\n</context>".length)).trim();
  const lines = request.split("\n").map((line) => line.trim()).filter(Boolean);
  let name = lines[0];
  if (name === "Execute this approved plan:") {
    const plan = lines.slice(1);
    name = (plan.find((line) => !/^(#|```|[-*_]{3,}$)/.test(line)) ?? plan[0] ?? name).replace(/^#+\s*/, "").replace(/\*\*|`/g, "");
  }
  return `${role}${name ?? asked.split("\n")[0]}`.slice(0, 80);
}
