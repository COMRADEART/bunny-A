import { createHash } from "node:crypto";

/** What the owner reads before allowing an action: the exact thing it touches, made by the Host from what will run. */

const MOST = 4_000;
/** Characters nobody can see, or that turn the reading direction around, are shown by their number. */
export const visible = (text: string) =>
  text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\p{Variation_Selector}|[\u00a0\u115f\u1160\u2800\u3164\uffa0]/gu, (char) => (char === "\n" ? "\u23ce" : char === "\t" ? "\u21e5" : `\\u{${char.codePointAt(0)!.toString(16)}}`));
/** The start and the end stay, and what is left out in between is said. */
const short = (text: string) => (text.length <= MOST ? text : `${text.slice(0, MOST - 200)} \u2026 [${text.length - MOST + 50} characters not shown] \u2026 ${text.slice(-150)}`);
const word = (value: unknown) => { const text = String(value); return /^[\w@%+=:,./-]+$/.test(text) ? text : JSON.stringify(text); };

/** Which of the given parameters finds the element on a page. The browser and the question to the owner both ask here. */
export type Locator = { by: "role" | "label" | "placeholder" | "text" | "selector"; value: string; name?: string };
export function locatorOf(action: string, params: Record<string, unknown>): Locator | null {
  const said = (key: string) => (typeof params[key] === "string" && params[key] ? (params[key] as string) : null);
  const role = said("role"), name = said("name");
  if (role) return { by: "role", value: role, ...(name ? { name } : {}) };
  // In a type step "text" is what gets typed, not where.
  for (const by of ["label", "placeholder", "text", "selector"] as const) { const value = by === "text" && action === "browser.type" ? null : said(by); if (value) return { by, value }; }
  return null;
}
const element = (found: Locator | null) => {
  if (!found) return "the page";
  const { by, value, name } = found, quoted = (text: string) => `\u201c${text}\u201d`;
  if (by === "role") return name ? `the ${value} ${quoted(name)}` : `the first ${value} on the page`;
  return by === "label" ? `the field ${quoted(value)}` : by === "placeholder" ? `the field with the hint ${quoted(value)}` : by === "text" ? `the text ${quoted(value)}` : `the element ${quoted(value)}`;
};

export function requestTarget(action: string, params: Record<string, unknown>, site: string | null): string | undefined {
  const said = (key: string) => (typeof params[key] === "string" && params[key] ? (params[key] as string) : null);
  let target: string | null = null;
  if (action.startsWith("browser.")) {
    // The address counts only where the browser uses it: next to a click it would name the wrong thing.
    const address = ["browser.navigate", "browser.download"].includes(action) ? said("url") : action === "browser.search" ? said("query") : null;
    const typed = action === "browser.type" ? `${(said("text") ?? "").length} characters into ` : "";
    target = address ?? `${typed}${element(locatorOf(action, params))} on ${site ?? "a page that is not open yet"}${action === "browser.type" && params.submit === true ? ", then Enter" : ""}`;
  } else if (said("command")) target = [said("command")!, ...(Array.isArray(params.args) ? params.args : [])].map(word).join(" ");
  else {
    const places = ["path", "from", "source", "to", "destination", "target", "url", "app", "branch", "name", "title"].map((key) => said(key)).filter((one): one is string => !!one).map((one) => (one.includes("\u2192") ? JSON.stringify(one) : one));
    if (places.length) target = `${action === "computer.type" ? `${(said("text") ?? "").length} characters into ` : ""}${[...new Set(places)].join(" \u2192 ")}`;
  }
  // Nothing known to name: what the action was given, rather than no word about it.
  if (!target && !action.startsWith("browser.")) { const given = Object.entries(params).filter(([key, value]) => key !== "cwd" && value !== undefined && value !== null && value !== ""); if (given.length) target = given.map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join(", "); }
  const folder = !action.startsWith("browser.") && said("cwd") ? ` in the folder ${word(said("cwd"))}` : "";
  return target || folder ? short(visible(`${folder && !target ? action : target}${folder}`)) : undefined;
}

const sorted = (value: unknown): unknown => (Array.isArray(value) ? value.map(sorted) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, one]) => [key, sorted(one)])) : value);
/** The whole action, for comparing it with an answer. */
export const requestDigest = (action: string, params: Record<string, unknown>) => createHash("sha256").update(JSON.stringify([action, sorted(params)])).digest("hex");
