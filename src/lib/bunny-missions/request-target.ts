/** What the owner reads before allowing an action: the exact thing it touches, made by the Host from what will run. */

const MOST = 600;
/** Characters nobody can see, or that turn the reading direction around, are shown by their number. */
export const visible = (text: string) =>
  text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|\p{Variation_Selector}/gu, (char) => (char === "\n" ? "\u23ce" : char === "\t" ? "\u21e5" : `\\u{${char.codePointAt(0)!.toString(16)}}`));
/** The start and the end stay, and what is left out in between is said. */
const short = (text: string) => (text.length <= MOST ? text : `${text.slice(0, MOST - 200)} \u2026 [${text.length - MOST + 50} characters not shown] \u2026 ${text.slice(-150)}`);
const word = (value: unknown) => { const text = String(value); return /^[\w@%+=:,./-]+$/.test(text) ? text : JSON.stringify(text); };

export function requestTarget(action: string, params: Record<string, unknown>, site: string | null): string | undefined {
  const said = (key: string) => (typeof params[key] === "string" && params[key] ? (params[key] as string) : null);
  let target: string | null = null;
  if (action.startsWith("browser.")) {
    const what = said("url") ?? said("query") ?? ["label", "name", "placeholder", "text", "selector", "role"].filter((key) => key !== "text" || action !== "browser.type").map(said).find(Boolean) ?? null;
    const typed = action === "browser.type" && said("text") ? `${said("text")!.length} characters into ` : "";
    const element = what && !said("url") && !said("query") ? `\u201c${what}\u201d` : what;
    target = `${typed}${element ?? "the page"}${said("url") || said("query") ? "" : ` on ${site ?? "a page that is not open yet"}`}${params.submit === true ? ", then Enter" : ""}`;
  } else if (said("command")) target = [said("command")!, ...(Array.isArray(params.args) ? params.args : [])].map(word).join(" ");
  else {
    const places = ["path", "from", "source", "to", "destination", "target", "url", "app", "branch", "name", "title"].map((key) => said(key)).filter((one): one is string => !!one);
    if (places.length) target = [...new Set(places)].join(" \u2192 ");
  }
  return target ? short(visible(target)) : undefined;
}
