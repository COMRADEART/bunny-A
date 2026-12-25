import type { WeaponId } from "./personal-agents.ts";

/**
 * Fixed rules for weak spots that can be recognised by reading. They are the Host's own word in a security round: a
 * model may suspect anything, but only these rules or the test browser turn a suspicion into a finding. Each rule would
 * rather miss something than cry wolf, because every hit is repaired and shown to the owner.
 */
export type RuleId =
  | "secret" | "login-in-page" | "path-from-input" | "command-from-input" | "sql-from-input" | "eval-from-input"
  | "loose-version" | "no-lock-file" | "outside-script" | "tls-off" | "open-cors";
export type RuleHit = {
  rule: RuleId; by: Exclude<WeaponId, "gada">; file: string; line: number;
  /** The line itself, with secrets masked. */
  quote: string;
  what: string; harm: string;
  /** False when a repair needs the internet or a decision by the owner. */
  fixable: boolean;
};

type Rule = { by: RuleHit["by"]; what: string; harm: string; fixable: boolean };
export const RULES: Record<RuleId, Rule> = {
  "secret": { by: "sword", fixable: true, what: "A password or key is written in the code.", harm: "Everyone who sees the code can use it. Change it at its service too: taking it out of the code does not make it secret again." },
  "login-in-page": { by: "sword", fixable: true, what: "The page itself compares the password.", harm: "Anyone can read the password in the page's code and get in." },
  "path-from-input": { by: "spear", fixable: true, what: "A file name comes straight from the request.", harm: "A visitor can ask for files outside the folder, such as settings with passwords." },
  "command-from-input": { by: "spear", fixable: true, what: "A command line is built from the request.", harm: "A visitor can run their own commands on the computer." },
  "sql-from-input": { by: "spear", fixable: true, what: "A database question is glued together from the request.", harm: "A visitor can read or change data that is not theirs." },
  "eval-from-input": { by: "spear", fixable: true, what: "Text from outside is run as code.", harm: "Someone can make the page or server do whatever they want." },
  "loose-version": { by: "chakra", fixable: false, what: "A package may change by itself.", harm: "A bad new version would be installed without anyone noticing. Name an exact version." },
  "no-lock-file": { by: "chakra", fixable: false, what: "There is no lock file for the packages.", harm: "Every install may bring other versions. Run the install once and keep the lock file." },
  "outside-script": { by: "chakra", fixable: false, what: "The page runs a script from another website without a checksum.", harm: "If that website is broken into, its new script runs in your page. Keep a copy of the script or add its checksum." },
  "tls-off": { by: "chakra", fixable: true, what: "The check of secure connections is turned off.", harm: "Someone in between can read and change what is sent." },
  "open-cors": { by: "chakra", fixable: true, what: "Every website may use this server with the visitor's login.", harm: "A bad website could read a visitor's data through their browser." },
};

const INPUT = String.raw`\b(?:req|request|ctx)\.(?:query|params|body)\b`;
/** Checked against a line and the two after it; the match has to begin on the line itself. */
const CODE: [RuleId, RegExp][] = [
  ["path-from-input", new RegExp(String.raw`\b(?:path\.(?:join|resolve)|sendFile|(?:readFile|writeFile|appendFile|unlink)(?:Sync)?|create(?:Read|Write)Stream)\s*\((?:(?!basename)[^;]){0,300}?${INPUT}`)],
  ["command-from-input", new RegExp(String.raw`(?<![.\w])(?:(?:child_process|cp)\.)?(?:exec(?:Sync)?\s*\([^;]{0,300}?${INPUT}|spawn(?:Sync)?\s*\([^;]{0,300}?${INPUT}[^;]{0,200}?shell:\s*true)`)],
  ["sql-from-input", new RegExp(String.raw`\(\s*["'\x60]\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE)\b[^;]{0,300}?(?:\+\s*|\$\{\s*)${INPUT}`, "i")],
  ["eval-from-input", new RegExp(String.raw`(?<![.\w])(?:eval|new\s+Function)\s*\([^;]{0,200}?(?:${INPUT}|\blocation\.|searchParams|\.value\b)`)],
  ["tls-off", /\brejectUnauthorized\s*:\s*false\b|\bNODE_TLS_REJECT_UNAUTHORIZED\b["'\]]{0,2}\s*[=:]\s*["']?0/],
  ["open-cors", /\bcors\(\s*\{(?=[^}]{0,300}\borigin\s*:\s*(?:["']\*["']|true\b))(?=[^}]{0,300}\bcredentials\s*:\s*true\b)/],
];
const LOGIN = /(?:password|passwd|passcode|pwd)(?:Input|Field|Box)?(?:\.value)?\s*={2,3}\s*(["'`])(?!(?:string|undefined|object|text|password)\1)([^"'`\n]{1,200})\1/i;
const OUTSIDE = /<script\b(?![^>]{0,600}\bintegrity\s*=)[^>]{0,600}\bsrc\s*=\s*["']https?:\/\//i;

const KEYS = /-----BEGIN [A-Z ]{0,20}PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{36,255}|\bAIza[\w-]{35}|\bxox[baprs]-[\w-]{10,200}|\b[sr]k_live_[A-Za-z0-9]{16,200}|\bsk-(?:ant|proj)-[\w-]{20,200}/g;
const NAMED = /(?<![\w-])([\w-]{0,40}(?:password|passwd|secret|api[_-]?key|token)["']?\s*[:=]\s*["'])([^"'\s]{8,200})(?=["'])/gi;
/** Names, samples and class names are no secrets; a real one mixes letters with digits. */
const realSecret = (value: string) =>
  /\d/.test(value) && /[a-z]/i.test(value) && !/your|example|change|placeholder|enter|xxx|[<{]|\*{3}|dummy|sample|test|secret|password|token|todo/i.test(value) && !/^[a-z]+(?:-[a-z0-9]+)+$/.test(value);
/** Keys that only look like one: alphabets, one letter repeated, the services' own samples. */
const madeUp = (key: string) => /ABCDEF|123456|EXAMPLE|([A-Za-z0-9])\1{5}/i.test(key);
const TEST_FILE = /(?:^|\/)(?:__tests__|tests?|fixtures?)\/|[.-](?:test|spec|fixtures?)\.\w+$/i;
const short = (value: string) => (value.length < 8 ? "…" : `${value.slice(0, 4)}…`);

/** The text with every recognised secret cut to its first four characters. */
export function maskSecrets(text: string): string {
  return text
    .replace(/(-----BEGIN [A-Z ]{0,20}PRIVATE KEY-----)[\s\S]*?(?:-----END [A-Z ]{0,20}PRIVATE KEY-----|$)/g, "$1…")
    .replace(KEYS, (key) => (key.startsWith("-----") ? key : short(key)))
    .replace(NAMED, (whole, before: string, value: string) => (realSecret(value) ? before + short(value) : whole))
    .replace(new RegExp(LOGIN, "gi"), (whole, mark: string, value: string) => whole.slice(0, whole.length - value.length - 1) + short(value) + mark);
}
/** The secrets themselves, so that they can be taken out of words a model wrote. Never saved or shown. */
export function secretsIn(text: string): string[] {
  return [...[...text.matchAll(KEYS)].map((match) => match[0]).filter((key) => !key.startsWith("-----")), ...[...text.matchAll(NAMED)].map((match) => match[2]!).filter(realSecret), ...[...text.matchAll(new RegExp(LOGIN, "gi"))].map((match) => match[2]!)].filter((value) => value.length >= 4);
}
function secretAt(line: string, inTest: boolean): number {
  for (const match of line.matchAll(KEYS)) {
    // The words alone are no key: it has to follow, on the next line or in the same text.
    const words = match[0].startsWith("-----"), rest = line.slice(match.index + match[0].length);
    if (words ? /^\s*$/.test(rest) && !line.slice(0, match.index).trim() || /^(?:\\r)?\\n[A-Za-z0-9+/=]{20}/.test(rest) : !madeUp(match[0])) return match.index;
  }
  if (inTest) return -1;
  for (const match of line.matchAll(NAMED)) if (realSecret(match[2]!)) return match.index;
  return -1;
}
const quoteOf = (line: string, at: number) => {
  const masked = maskSecrets(line.slice(Math.max(0, at - 60), at + 1_000)).trim();
  return masked.length > 200 ? `${masked.slice(0, 199)}…` : masked;
};

/** Whether a test can watch over this weakness: the pattern that must not appear, or for a secret the words before it. */
export function guardOf(rule: RuleId, line: string): { pattern: string; flags: string } | null {
  if (rule !== "secret") { const found = rule === "login-in-page" ? LOGIN : CODE.find(([id]) => id === rule)?.[1]; return found ? { pattern: found.source, flags: found.flags } : null; }
  const at = secretAt(line, false), named = [...line.matchAll(NAMED)].find((match) => match.index === at && realSecret(match[2]!));
  const before = line.slice(0, named ? at + named[1]!.length : at).trimStart().slice(-80);
  if (at < 0 || !/["'=:]\s*["']?$/.test(before) || maskSecrets(before) !== before) return null;
  return { pattern: `${before.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^"'\\s]{8}`, flags: "" };
}

/** Every weak spot the rules recognise, at most one per rule and line. `alsoThere` names files that exist but were not read. */
export function scanFiles(files: ReadonlyMap<string, string>, alsoThere: readonly string[] = []): RuleHit[] {
  const hits: RuleHit[] = [];
  const add = (rule: RuleId, file: string, index: number, line: string, at: number) => hits.push({ rule, file, line: index + 1, quote: quoteOf(line, at), ...RULES[rule] });
  for (const [file, text] of files) {
    const base = file.split("/").at(-1)!, lines = text.split(/\r?\n/), html = /\.html?$/i.test(base), code = html || /\.(?:[cm]?[jt]sx?|vue|svelte)$/i.test(base);
    if (base === "package.json") packages([...files.keys(), ...alsoThere], file, text, lines, add);
    const inTest = TEST_FILE.test(file);
    const inBrowser = code && !new RegExp(INPUT).test(text);
    lines.forEach((line, index) => {
      const secret = /(?:^|[-.])lock\b/i.test(base) ? -1 : secretAt(line, inTest);
      if (secret >= 0) add("secret", file, index, line, secret);
      if (!code || inTest || /^\s*(?:\/\/|\*|\/\*|<!--)/.test(line)) return;
      const near = lines.slice(index, index + 3).join("\n");
      const check = (rule: RuleId, pattern: RegExp) => { const at = near.search(pattern); if (at >= 0 && at <= line.length) add(rule, file, index, line, at); };
      for (const [rule, pattern] of CODE) check(rule, pattern);
      if (inBrowser) check("login-in-page", LOGIN);
      if (html) check("outside-script", OUTSIDE);
    });
  }
  return hits;
}
function packages(names: string[], file: string, text: string, lines: string[], add: (rule: RuleId, file: string, index: number, line: string, at: number) => void) {
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(text) as Record<string, unknown>; } catch { return; }
  const wanted = ["dependencies", "devDependencies", "optionalDependencies"].flatMap((key) => Object.entries((parsed?.[key] ?? {}) as Record<string, unknown>));
  const lineOf = (name: string) => Math.max(0, lines.findIndex((line) => line.includes(JSON.stringify(name))));
  for (const [name, version] of wanted) if (typeof version === "string" && /^(?:\*|latest|x|git\b.*|github:.*|https?:.*|)$/i.test(version.trim())) add("loose-version", file, lineOf(name), lines[lineOf(name)]!, 0);
  // A lock file above also counts: projects with several packages keep one at the top.
  const locked = names.some((name) => /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$/.test(name) && file.startsWith(name.slice(0, name.lastIndexOf("/") + 1)));
  if (wanted.length && !locked) { const at = Math.max(0, lines.findIndex((line) => /"(?:dev|optional)?dependencies"/i.test(line))); add("no-lock-file", file, at, lines[at]!, 0); }
}

/**
 * Whether a weakness is still in the files. A line that was only reworded still counts, unless it is one of the
 * `others` of the same kind that were known before.
 */
export function stillThere(files: ReadonlyMap<string, string>, hit: Pick<RuleHit, "rule" | "file" | "quote">, others: readonly string[] = []): boolean {
  return scanFiles(files).some((now) => now.rule === hit.rule && now.file === hit.file && (now.quote === hit.quote || !others.includes(now.quote)));
}
