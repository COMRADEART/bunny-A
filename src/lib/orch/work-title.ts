/**
 * What the owner wrote, without the `<context>` block of project facts and attached files the composer puts in front. The
 * LAST closing mark ends the block, so an attached file that contains one cannot pass as the owner's words.
 */
export function ownerWords(text: string): string {
  const end = /^\s*<context>\n/.test(text) ? text.lastIndexOf("\n</context>") : -1;
  return (end < 0 ? text : text.slice(end + "\n</context>".length)).trim();
}

/** The name of a Mission or a task: the first line of what was asked. A plan starts with a fixed sentence that says nothing about the work. */
export function workTitle(text: string): string {
  const [, role = "", asked = ""] = /^(\[Bunny mission · [^\]\n]*\] )?([\s\S]*)$/.exec(text.trim())!;
  const lines = ownerWords(asked).split("\n").map((line) => line.trim()).filter(Boolean);
  let name = lines[0];
  if (name === "Execute this approved plan:") {
    const plan = lines.slice(1);
    name = (plan.find((line) => !/^(#|```|[-*_]{3,}$)/.test(line)) ?? plan[0] ?? name).replace(/^#+\s*/, "").replace(/\*\*|`/g, "");
  }
  return `${role}${name ?? asked.split("\n")[0]}`.slice(0, 80);
}
