/**
 * The errors of this Bunny, collected so that somebody can repair them: what did not work, why, and how often.
 * Everything stays in one file on this computer. A report holds no words of the owner, no answer of a model and
 * no file content, and no error in here may ever reach the work that is being reported.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { uptime } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Mission, MissionStep } from "../bunny-missions/types.ts";
import type { OrchTask } from "../orch/types.ts";
import type { HostEvent } from "./contracts.ts";
import { abilityWords, goalWords, isAbility, planWords, stepWords, taskWords } from "./error-own-words.ts";
import { CommandRefusedError, safeError, type FailureIncident, type SafeError } from "./failure.server.ts";
import { redactDiagnosticString } from "./ma4/diagnostics-feedback.ts";
import { releaseIdentity } from "./release-identity.server.ts";

export type ErrorKind = "command_failed" | "work_failed" | "work_cut_off" | "service_crash" | "app_crash";
export type ErrorReport = {
  /** "er-" and the first 12 characters of the fingerprint. */
  id: string;
  kind: ErrorKind;
  status: "open" | "fixed";
  /** Fixed words of ours. They stand in "<what> did not work." */
  what: string;
  /** The reason, cleaned. */
  why: string;
  /** The command or the part of Bunny. */
  where: string;
  stack: string | null;
  count: number;
  firstAt: number;
  lastAt: number;
  /** The release, or the short commit of a copy under development: at the first and at the last time. */
  version: string;
  lastVersion: string;
  fixedAt: number | null;
  /** How often it came back after it was marked as fixed. */
  reopened: number;
};
/** One happening, before it is cleaned. `hide` are the owner's own words in it, `answer` is what a model wrote. */
export type Found = {
  kind: ErrorKind; what: string; where: string; why: string; stack?: string | null;
  hide?: readonly string[]; answer?: string; /** Only when it did not happen just now. */ at?: number; version?: string;
};
/** Where the reason and the owner's words of a piece of work are read. */
export type WorkSources = {
  /** Whether the event is really in the journal, and not taken back with its transaction. */
  committed(event: HostEvent): boolean;
  task(id: string): OrchTask | null;
  mission(id: string): Mission | null;
  steps(missionId: string): MissionStep[];
  /** The research, and the goal, that ended last without success. Of a goal only our own words are used. */
  research(): { question: string; parts: { question: string }[]; error: string | null } | null;
  goal(): { reason: string | null } | null;
  /** What the owner called or asked any other record with this id. */
  named?(id: string): readonly string[];
};

const SCHEMA = "bunny-error-reports/1", FILE = "error-reports.json", MARK = "host-running.json";
const KEPT = 200, WHY = 300, STACK = 2_000;
/** A file this large was not written by us. */
const FILE_LIMIT = 4_000_000;
const KINDS = new Set<string>(["command_failed", "work_failed", "work_cut_off", "service_crash", "app_crash"]);
const NAME = /^[A-Za-z0-9._-]{1,64}$/;
export const isCommandName = (text: string) => NAME.test(text);
const SERVICE = "Bunny's service", APP = "The Mac app", TASK = "A task", MISSION = "A mission", RESEARCH = "Research on the web", GOAL = "A goal";

// ---------------------------------------------------------------- names

/** What a command does, by its last word. */
const DOING = new Map(Object.entries({
  accept: "Accepting", ack: "Closing", add: "Adding", apply: "Applying", approve: "Approving", archive: "Archiving", assign: "Assigning", cancel: "Cancelling", check: "Checking", clear: "Clearing",
  configure: "Setting up", correct: "Correcting", create: "Creating", delete: "Deleting", deny: "Refusing", disable: "Switching off", disconnect: "Disconnecting", discover: "Looking for", edit: "Changing",
  download: "Downloading", enable: "Switching on", export: "Exporting", forget: "Forgetting", get: "Opening", import: "Importing", install: "Installing", list: "Listing", move: "Moving", open: "Opening", pause: "Pausing", plan: "Planning", polish: "Improving",
  promote: "Promoting", propose: "Proposing", purge: "Emptying", read: "Reading", refine: "Changing", reject: "Refusing", remove: "Removing", rename: "Renaming", report: "Opening", reset: "Resetting", respond: "Answering",
  restore: "Restoring", resume: "Continuing", retry: "Repeating", revoke: "Taking back", rollback: "Going back in", run: "Running", save: "Saving", search: "Searching", start: "Starting", status: "Checking", steer: "Guiding",
  step: "Continuing", stop: "Stopping", submit: "Sending", test: "Testing", undo: "Undoing", update: "Changing", verify: "Checking", write: "Writing",
}));
/** What it does it to, by the words before that. */
const THING = new Map(Object.entries({
  agent: "an agent", "agent.authorization": "the permission of an agent", box: "the box", category: "a category", connections: "a connection", device: "a device", freemesh: "the FreeMesh", goal: "a goal", goalrun: "a goal",
  harness: "a harness", inbox: "a message", intelligence: "the models", "intelligence.credential": "a key", live_skydive: "a live Skydive", lotus: "the shared memory", mission: "a mission", modellab: "the model test", models: "a model", monitor: "a monitor",
  noca: "the computer control", onboarding: "the first steps", pairing: "a pairing", personal_agent: "a personal agent", personal_agents: "the personal agents", policy: "a rule", project: "a project", provider: "a provider", ptask: "a lasting task",
  remote: "the remote access", research: "a research on the web", "routing.learning": "the choice of models", schedule: "a schedule", scheduler: "the order of work", securityround: "a security check", session: "a session", skill: "a skill", skydive: "a Skydive",
  skydrive: "a file in SkyDrive", "skydrive.share": "a shared file", "skydrive.trash": "the trash of SkyDrive", suggestion: "a suggestion", thermal: "the heat protection", trigger: "a trigger", "ui.design": "a design", "ui.version": "a version of a page",
  "voice.session": "the voice", "voice.listen": "the voice", voice: "the voice", widgets: "the widgets", worker: "a helper", "worker.ability": "an ability of a helper", feedback: "the feedback", notification: "a notification", errors: "the list of errors",
}));
const COMMANDS = new Map(Object.entries({
  submit: "Starting a task", approve: "Approving a task", stop: "Stopping a task", pause: "Pausing a task", resume: "Continuing a task", retarget: "Giving a task to another model", input: "Answering a task", discover: "Looking for models",
  "composer.prepare": "Preparing a request", "composer.file": "Adding a file to the chat", "composer.catalog": "Listing the models", "verification.record": "Saving a check", "task.feedback": "Saving your opinion", "task.reconcile": "Checking a task", "chat.respond": "Answering a question", "chat.decide": "Answering a question",
  "pairing.create": "Pairing a phone", "box.exec": "Running a command in the box", "box.diff": "Comparing the files of the box", "box.pull": "Taking files from the box", "skydrive.mkdir": "Creating a folder in SkyDrive", "legacy.import": "Taking over old data",
}));
/** The parts that work by themselves, by the name they have in failure.server.ts. */
const PARTS = new Map(Object.entries({
  tasks: TASK, missions: MISSION, research: RESEARCH, goals: GOAL, "agent-runtime": "An agent", triggers: "A trigger", inbox: "The inbox", browser: "The browser of Bunny", "provider-discovery": "Looking for models", "provider-usage": "Reading the use of a provider",
  telemetry: "Reading the load of the computer", "process-observation": "Watching the programs of a task", "capability-health": "Checking the abilities", recovery: "Starting again after an error",
}));
/** Never a word of the command itself: a name nobody knows may be anything. */
export function whatFor(action: string): string {
  const known = COMMANDS.get(action);
  if (known) return known;
  const words = action.split(".").slice(0, 6), last = words.length > 1 ? words.pop()! : "";
  for (; words.length; words.pop()) {
    const thing = THING.get(words.join("."));
    if (thing) return DOING.has(last) ? `${DOING.get(last)} ${thing}` : `A command for ${thing}`;
  }
  return "A command";
}

// ---------------------------------------------------------------- the owner's words

const YOURS = "[your text]", ANSWER = "[model output]";
/** The same number of characters, so that a place in the one is the same place in the other. */
const lower = (text: string) => text.replaceAll("\u0130", "i").toLowerCase().replaceAll("ς", "σ");
/** Lower case with single spaces, and where each character stood. */
function fold(text: string): { text: string; at: number[] } {
  const low = lower(text), at: number[] = [];
  let out = "";
  for (let i = 0; i < low.length; i++) {
    const space = /\s/.test(low[i]!);
    if (space && (!out || out.endsWith(" "))) continue;
    out += space ? " " : low[i]; at.push(i);
  }
  return { text: out, at };
}
/** A part of a word that is written with spaces around it. Chinese or Japanese has none, there every place is an edge. */
const LETTER = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}_]/u;
const letter = (character: string | undefined) => character !== undefined && LETTER.test(character);
const QUOTES = new Set("\"'“”„‟«»‹›‘’`");
/** How much of the owner's text is compared, for one text and for all of them. */
const ONE_TEXT = 64_000, ALL_TEXT = 200_000;

/**
 * Puts a mark in place of everything that is the owner's: the whole text, its shortened beginning, and any longer part of it.
 * A single short word stays unless it stands for itself, in quotes or before a colon: a task called "a" must not empty the reason.
 */
function hideWords(text: string, hide: readonly string[], answer = ""): string {
  const folded = fold(text), t = folded.text, marks = new Uint8Array(t.length);
  if (!t) return text;
  const mark = (from: number, to: number, as: number) => {
    // Half a word is no use to a reader and may still say who is meant.
    while (from > 0 && letter(t[from]) && letter(t[from - 1])) from--;
    while (to < t.length && letter(t[to - 1]) && letter(t[to])) to++;
    for (let i = from; i < to; i++) if (!marks[i]) marks[i] = as;
  };
  const dots = [...t.matchAll(/…|\.{3}/g)].slice(0, 20).map((found) => found.index);
  // A message that was cut ends like a shortened one, only without the dots.
  if (text.length >= 1_000) dots.push(t.length);
  /** Every place where a run of this length begins. */
  const runs = new Map<number, Map<string, number[]>>();
  const places = (size: number) => {
    let found = runs.get(size);
    if (!found) {
      runs.set(size, (found = new Map()));
      for (let i = 0; i + size <= t.length; i++) { const run = t.slice(i, i + size), list = found.get(run); if (list) list.push(i); else found.set(run, [i]); }
    }
    return found;
  };
  let left = ALL_TEXT;
  const search = (raw: string, as: number) => {
    const words = lower(raw.slice(0, Math.min(ONE_TEXT, left))).replace(/\s+/g, " ").trim();
    left -= words.length;
    if (!words) return;
    const spaced = LETTER.test(words[0]!) || /^[\x20-\x7e]*$/.test(words.slice(0, 200));
    const distinct = spaced ? words.includes(" ") || words.length >= 10 || (words.length >= 5 && /[^.]\.[a-z][a-z0-9]{0,7}$/.test(words)) : words.length >= 4;
    const minimum = spaced ? 12 : 4, size = spaced ? 20 : 8;
    if (as === 1 || words.length >= size)
      for (let from = t.indexOf(words), n = 0; from >= 0 && n < 200; from = t.indexOf(words, from + words.length), n++) {
        const to = from + words.length;
        if ((letter(t[from]) && letter(t[from - 1])) || (letter(t[to - 1]) && letter(t[to]))) continue;
        const quoted = QUOTES.has(t[from - 1] ?? "") && QUOTES.has(t[to] ?? "");
        const label = (from === 0 || t.slice(from - 2, from) === ": ") && (to === t.length || t[to] === ":" || t[to] === "…" || t.startsWith("...", to));
        if (distinct || quoted || label) mark(from, to, as);
      }
    for (const end of dots)
      for (let length = Math.min(words.length, end); length >= minimum; length--)
        if (t.endsWith(words.slice(0, length), end) && !(letter(t[end - length]) && letter(t[end - length - 1]))) { mark(end - length, end, as); break; }
    if (words.length < size) return;
    const known = places(size);
    for (let i = 0; i + size <= words.length && known.size; i++) {
      const run = words.slice(i, i + size), found = known.get(run);
      if (!found) continue;
      for (const from of found) mark(from, from + size, as);
      known.delete(run); // marked once is enough, and "aaaa" stands everywhere
    }
    runs.delete(size);
  };
  // The short ones first: a title must not go unnoticed because a whole book was sent with it.
  for (const words of [...hide].sort((a, b) => a.length - b.length)) if (left > 0) search(words, 1);
  // A provider that reports its error in place of an answer has said why it failed, and that is kept.
  if (answer && !(t.length <= 200 && /error|fail|limit|denied|not found|unavailable|overload|refused|invalid|expired|timed? ?out|quota|credit|log ?in/.test(t) && lower(answer.slice(0, ONE_TEXT)).replace(/\s+/g, " ").includes(t.trim()))) {
    left = Math.max(left, ONE_TEXT); search(answer, 2);
  }
  let out = "", from = 0;
  for (let i = 0; i < t.length; i++) {
    if (!marks[i]) continue;
    const as = marks[i];
    let first = i, last = i;
    while (last + 1 < t.length && marks[last + 1]) last++;
    i = last;
    while (first < last && t[first] === " ") first++;
    while (last > first && t[last] === " ") last--;
    // The dots of a shortened text belong to it.
    if (t[last + 1] === "…") last++; else if (t.startsWith("...", last + 1)) last += 3;
    out += text.slice(from, folded.at[first]) + (as === 1 ? YOURS : ANSWER);
    from = folded.at[last]! + 1; i = Math.max(i, last);
  }
  return out + text.slice(from);
}

// ---------------------------------------------------------------- places

const ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const ROOTS = (() => {
  let real = ROOT;
  try { real = realpathSync(ROOT); } catch { /* the name we have is good enough */ }
  return [...new Set([ROOT, real])].flatMap((root) => [`${pathToFileURL(root).href}/`, `${root}/`, `${root.replaceAll("\\", "/")}/`, `${root}\\`]);
})();
/** Our own folder is left away: "src/lib/x.ts:12:3" is where to look, and says nothing about the computer. */
const ownPlaces = (text: string) => ROOTS.reduce((all, root) => all.split(root).join(""), text);
/** Services that Bunny asks by itself. Any other address may be a page that the owner had read. */
const SERVICES = /^(?:[\w-]+\.)*(?:ollama\.com|ollama\.ai|huggingface\.co|github\.com|githubusercontent\.com|npmjs\.org|anthropic\.com|openai\.com|x\.ai|googleapis\.com|openrouter\.ai)$/;
function address(text: string): string {
  try {
    const url = new URL(text), here = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (here) return `${url.protocol}//${url.host}${/^\/(?:api|v1)(?:\/[a-z0-9_-]+)*$/.test(url.pathname) ? url.pathname : url.pathname === "/" ? "" : "/…"}`;
    if (SERVICES.test(url.hostname)) return `${url.protocol}//${url.host}${url.pathname === "/" ? "" : "/…"}`;
  } catch { /* not an address after all */ }
  return "[address]";
}
const SYSTEM = /^\/(?:Users|home|private|var|tmp|Volumes|opt|etc|usr|Library|Applications|System|root|mnt|media|srv|dev|proc)(?:\/|$)/;
/** A place on this computer that is not ours. "/state" and "/api/chat" are not places but parts of an address. */
function foreign(path: string): string {
  const [, place = path, tail = "", rest = ""] = /^(.*?)((?::\d+){0,2})([.,:;)\]]*)$/s.exec(path) ?? [];
  const inside = Math.max(place.lastIndexOf("/node_modules/"), place.lastIndexOf("\\node_modules\\"));
  if (inside >= 0) return place.slice(inside + 1) + tail + rest;
  if (!/^(?:file:|~|[A-Za-z]:|\\)/.test(place) && !SYSTEM.test(place) && (/^\/(?:api|v1)\//.test(place) || !/^\/[^/]+(?:\/|\.[A-Za-z])/.test(place))) return path;
  return `[path]${tail}${rest}`;
}
/** A path without a beginning is ours when there is such a file in our own folder. */
function relative(path: string): string {
  const [, place = path, tail = ""] = /^(.*?)((?::\d+){0,2})$/s.exec(path) ?? [];
  if (place.startsWith("node_modules/") || (!place.split("/").includes("..") && !isAbsolute(place) && existsSync(join(ROOT, place)))) return path;
  return `[path]${tail}`;
}
function hidePlaces(text: string): string {
  return ownPlaces(text)
    .replace(/\bhttps?:\/\/[^\s"'`<>)\]]+/gi, address)
    // In quotes a path ends with the quote that something other than a name follows: 'Bob's Diary/x.md'.
    .replace(/(["'`])((?:file:\/\/|~|[A-Za-z]:)?[/\\][^\n]*?)\1(?=[\s,.;:)\]]|$)/g, (_, quote: string, path: string) => quote + foreign(path) + quote)
    // Without quotes a space may still be part of it, when what follows it goes on as a path.
    .replace(/(?<![\p{L}\p{N}_.\]/\\…])(?:file:\/\/)?(?:~|[A-Za-z]:)?[/\\][^\s"'`]*(?: [^\s/\\"'`]+[/\\][^\s"'`]*)*/gu, foreign)
    .replace(/(?<![^\s"'`(=:,])(?:[^\s"'`/\\:]+\/)+[^\s"'`/\\:]+\.[A-Za-z][A-Za-z0-9]{0,7}(?::\d+){0,2}(?![\p{L}\p{N}])/gu, relative);
}

// ---------------------------------------------------------------- the reason and the stack

/** Not shown by a terminal or a list, but able to change what they show. */
const INVISIBLE = /(?![\t\n\r])\p{Cc}|[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;
/** Between a message and what caused it, until the lines of both are looked at. */
const CAUSE = "\u2029";
/** Also one whose end was cut off, even right behind a backslash. */
const STRING = /"(?:[^"\\]|\\.)*(?:"|\\?$)/gs;
/** A message that tells what stands in a file or in an answer, always in quotes. */
const TELLS_CONTENT = /verification failed|from disk|does not (?:exactly )?match|expected .{0,40}"/i;
/** A character that was cut in half would make the file unreadable for other programs. */
const whole = (text: string) => text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");
function cut(text: string, limit: number): string {
  return text.length <= limit ? text : whole(`${text.slice(0, limit - 1).trimEnd()}…`);
}
/** Cleaned, but not shortened yet: the fingerprint is taken from this. */
function reason(raw: string, hide: readonly string[] = [], answer = ""): string {
  let text = safeError(whole(raw.slice(0, 20_000))).message.replace(INVISIBLE, "");
  // The words are looked for as they are, as a program writes them in quotes, and as they look after a key in them was hidden.
  const hidden = hide.flatMap((words) => (words.length > 1_000 ? [words] : [...new Set([words, JSON.stringify(words).slice(1, -1), safeError(words).message])]));
  text = hideWords(text, hidden, answer);
  // "Unexpected token 'D', "Dear diary" is not valid JSON": the text between is from the file.
  const invalid = text.indexOf("is not valid JSON");
  if (invalid >= 0) {
    const from = text.lastIndexOf("Unexpected token", invalid), quote = text.indexOf('"');
    text = `${text.slice(0, from >= 0 ? from : quote >= 0 && quote < invalid ? quote : invalid)}The text ${text.slice(invalid)}`;
  }
  if (TELLS_CONTENT.test(text)) text = text.replace(STRING, '"[content]"');
  // The first line of each message says it. The ones after it are the output of a program or the text of a page.
  text = text.split(CAUSE).map((message) => {
    const lines = message.split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
    let first = lines.shift() ?? "";
    // Behind this one the system puts what the program has written.
    while (first.length < 40 && lines.length && !/^Command failed: /.test(first)) first += ` ${lines.shift()}`;
    return first;
  }).filter(Boolean).join(": ");
  return redactDiagnosticString(hidePlaces(text)).replace(/\s+/g, " ").trim() || "No reason was given.";
}
/** Numbers that say what went wrong: the state of an answer, and what a program ended with. */
const STATE = /(?:^|[^\p{L}\p{N}])(?:http(?:\/\d(?:\.\d)?)?|(?:http[ _-]?)?status(?:[ _-]?code)?)["']?[\s:=(#]*$/u, EXITED = /(?:^|[^\p{L}\p{N}])exit(?:ed)?(?:[ _-](?:with|code|status))*["']?[\s:=(]*$/u;
/** Without what differs from one time to the next, so that the same error is found again. */
const pattern = (text: string) => text.toLowerCase().replace(/[\p{L}\p{N}_-]+/gu, (word, at: number, all: string) => {
  if (!/\p{N}/u.test(word)) return word;
  const before = all.slice(Math.max(0, at - 24), at);
  return (/^[1-5]\d\d$/.test(word) && STATE.test(before)) || (/^-?\d{1,10}$/.test(word) && EXITED.test(before)) || /^http[_-]?[1-5]\d\d$/.test(word) ? word : "#";
}).slice(0, WHY);

/**
 * Most crashes of a Swift app have the same reason, so where it was counts as well: "<image> <symbol>", three times. Only
 * addresses are taken out, because the numbers in a Swift symbol are part of its name.
 */
const crashedAt = (stack: string) => stack.split("\n").slice(0, 3).map((line) => line.replace(/\b0x[0-9a-f]+\b/gi, "#").replace(/ \+ \d+$/, ""));

/** "async Host.start", "new Promise", "Object.run [as call]". Other words with spaces between them are no name of a function. */
const NAMED = /^(?=.{1,120}$)(?:(?:async|new|get|set) )*[\w$.<>#]+(?: \[as [\w$.<>#]+\])?$/;
/** The frames of a stack: names of our functions and places. The message above them is not repeated. */
function frames(stack: string): string {
  const out: string[] = [];
  let length = 0;
  for (const raw of stack.slice(0, 16_000).split(/[\r\n]+/)) {
    const line = raw.slice(0, 600).trim();
    let clean = "";
    if (line === "Caused by:") clean = line;
    else if (line.startsWith("at ")) {
      const named = line.endsWith(")") ? /^at (.*?) \(((?:file:|node:|native|index |<anonymous>|eval |[/\\]|[A-Za-z]:|src[/\\]|scripts[/\\]|node_modules[/\\]).*)\)$/.exec(ownPlaces(line)) : null;
      const place = sourcePlace(named ? named[2]! : ownPlaces(line).replace(/^at (?:async )?/, ""));
      if (!place) continue;
      const name = named ? (NAMED.test(named[1]!) ? named[1]! : "[name]") : /^at async /.test(line) ? "async" : "";
      clean = named ? `at ${name} (${place})` : `at ${name ? `${name} ` : ""}${place}`;
    }
    if (!clean) continue;
    if (length + clean.length + 1 > STACK) break;
    out.push(clean); length += clean.length + 1;
  }
  while (out.at(-1) === "Caused by:") out.pop();
  return out.join("\n");
}
function sourcePlace(text: string): string | null {
  if (/^(?:<anonymous>|native|index \d+)$/.test(text)) return text;
  const [, place, tail] = /^(.+?)((?::\d+){1,2})$/.exec(text) ?? [];
  if (!place || !tail) return null;
  if (/^node:[\w/.-]+$/.test(place)) return place + tail;
  const inside = place.replaceAll("\\", "/");
  if (/^(?:src|scripts|node_modules)\/[\w@./$-]+$/.test(inside) && !inside.split("/").includes("..")) return inside + tail;
  const modules = inside.lastIndexOf("/node_modules/");
  return `${modules >= 0 ? inside.slice(modules + 1) : "[path]"}${tail}`;
}
/** The stack of another program: its lines are kept and cleaned like a reason. */
function lines(stack: string): string {
  const out: string[] = [];
  let length = 0;
  for (const raw of safeStack(stack).split(/[\r\n]+/)) {
    const line = redactDiagnosticString(hidePlaces(raw.slice(0, 400).replace(INVISIBLE, ""))).replace(/\s+/g, " ").trim();
    if (!line) continue;
    const room = STACK - length;
    if (room < 2) break;
    out.push(cut(line, room)); length += out.at(-1)!.length + 1;
  }
  return out.join("\n").slice(0, STACK);
}
/** The stack of an error object may be 4,096 characters long, a plain text only 1,024. */
const safeStack = (stack: string) => safeError({ message: "", stack: whole(stack.slice(0, 8_000)) }).stack ?? "";
/** What an error says, with what caused it. */
function told(error: SafeError): string {
  const parts = [error.message];
  for (let cause = error.cause ?? error.errors?.[0]; cause; cause = cause.cause ?? cause.errors?.[0]) if (cause.message && !parts.some((part) => part.includes(cause!.message))) parts.push(cause.message);
  const text = parts.filter(Boolean).join(CAUSE);
  return ["Error", "Rejection", "AggregateError"].includes(error.name) || !NAME.test(error.name) ? text : `${error.name}: ${text}`;
}
/** Without the message: it can look like a frame, and the owner's words are only taken out of the reason. */
function stackOf(error: SafeError): string {
  let out = "";
  for (let one: SafeError | undefined = error, depth = 0; one && depth < 3; one = one.cause ?? one.errors?.[0], depth++) {
    if (!one.stack) continue;
    const at = one.message ? one.stack.indexOf(one.message) : -1;
    out += `${depth ? "\nCaused by:\n" : ""}${at >= 0 ? one.stack.slice(at + one.message.length) : one.stack}`;
  }
  return out;
}

// ---------------------------------------------------------------- the version

let current: string | null = null;
/** Reads the files of git instead of starting it: that takes no time and asks nobody to install the developer tools. */
export function runningVersion(root = ROOT): string {
  if (root === ROOT && current) return current;
  let version = "unknown";
  try { version = releaseIdentity(join(root, "release-manifest.json"))?.version || commit(root); } catch { /* unknown */ }
  version = /^[\w.+ ()-]{1,40}$/.test(version) ? version : "unknown";
  if (root === ROOT) current = version;
  return version;
}
function commit(root: string): string {
  const text = (file: string) => { if (lstatSync(file).size > 5_000_000) throw new Error("Not a file of git."); return readFileSync(file, "utf8"); };
  let git = join(root, ".git");
  if (lstatSync(git).isFile()) git = resolve(root, text(git).replace(/^gitdir:/, "").trim());
  const common = existsSync(join(git, "commondir")) ? resolve(git, text(join(git, "commondir")).trim()) : git;
  const head = text(join(git, "HEAD")).trim(), branch = /^ref: (refs\/[\w./-]+)$/.exec(head)?.[1];
  let hash = head;
  if (branch) {
    const file = [git, common].map((folder) => join(folder, branch)).find((path) => existsSync(path));
    hash = file ? text(file).trim() : (text(join(common, "packed-refs")).split("\n").find((line) => line.endsWith(` ${branch}`)) ?? "").slice(0, 40);
  }
  return /^[0-9a-f]{40,64}$/.test(hash) ? hash.slice(0, 8) : "unknown";
}

// ---------------------------------------------------------------- the file

const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const short = (value: unknown, limit: number): value is string => typeof value === "string" && value.length > 0 && value.length <= limit;
function valid(value: unknown): value is ErrorReport {
  const one = value as ErrorReport;
  return !!one && typeof one === "object" && /^er-[0-9a-f]{12}$/.test(String(one.id)) && KINDS.has(one.kind) && ["open", "fixed"].includes(one.status) && short(one.what, 100) && short(one.why, WHY) && short(one.where, 64) &&
    (one.stack === null || short(one.stack, STACK)) && [one.count, one.firstAt, one.lastAt, one.reopened].every(count) && short(one.version, 40) && short(one.lastVersion, 40) && (one.fixedAt === null || count(one.fixedAt));
}
const picked = (one: ErrorReport): ErrorReport => ({
  id: one.id, kind: one.kind, status: one.status, what: one.what, why: one.why, where: one.where, stack: one.stack, count: one.count, firstAt: one.firstAt, lastAt: one.lastAt,
  version: one.version, lastVersion: one.lastVersion, fixedAt: one.fixedAt, reopened: one.reopened,
});
/** Open ones first, the newest of each on top. */
const inOrder = (reports: Iterable<ErrorReport>) => [...reports].sort((a, b) => Number(a.status === "fixed") - Number(b.status === "fixed") || b.lastAt - a.lastAt || (a.id < b.id ? -1 : 1));
type Saved = { state: "missing" | "damaged" | "ok"; reports: ErrorReport[]; untold: string[]; crashes: { at: number; id: string }[] };
/** Reads and changes nothing. A link is not followed: what it leads to is not our list. */
export function readReports(file: string): Saved {
  const nothing = (state: Saved["state"]): Saved => ({ state, reports: [], untold: [], crashes: [] });
  let info;
  try { info = lstatSync(file); } catch (error) { return nothing((error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "damaged"); }
  if (!info.isFile() || info.nlink > 1 || info.size > FILE_LIMIT) return nothing("damaged");
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as { schema?: unknown; reports?: unknown; untold?: unknown; crashes?: unknown };
    if (saved?.schema !== SCHEMA || !Array.isArray(saved.reports)) return nothing("damaged");
    const reports = saved.reports.filter(valid).map(picked).slice(0, KEPT);
    return {
      state: reports.length || !saved.reports.length ? "ok" : "damaged", reports: inOrder(reports),
      untold: Array.isArray(saved.untold) ? saved.untold.filter((id) => reports.some((one) => one.id === id)) : [],
      crashes: Array.isArray(saved.crashes) ? saved.crashes.filter((one) => count(one?.at) && /^er-[0-9a-f]{12}$/.test(String(one.id))).slice(-KEPT).map(({ at, id }) => ({ at, id })) : [],
    };
  } catch { return nothing("damaged"); }
}
/** Written whole beside it and then renamed, which also puts a file in the place of a link and never writes through one. */
function put(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.${process.pid}.tmp`;
  rmSync(next, { force: true });
  try { writeFileSync(next, text, { mode: 0o600, flag: "wx" }); renameSync(next, file); } catch (error) { try { rmSync(next, { force: true }); } catch { /* the first error counts */ } throw error; }
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };

// ---------------------------------------------------------------- the list

/** The end of the work was asked for, or nothing went wrong in it. */
const ASKED_FOR = new Set(["user_stopped", "permission_denied", "permission_required", "host_restart"]);
const LIMIT = "Runtime limit reached", PLAN = "The team plan could not be installed";
const WATCHED = new Set(["task.failed", "task.stopped", "mission.failed", "mission.step.failed", "mission.waiting_for_user", "research.failed", "goal.needs_owner", "skydive.failed", "trigger.failed"]);
/** Texts anywhere in the parameters of a step. */
function texts(value: unknown, out: string[] = [], depth = 0): string[] {
  if (typeof value === "string") { if (out.length < 200) out.push(value); }
  else if (value && typeof value === "object" && depth < 6) for (const one of Object.values(value)) texts(one, out, depth + 1);
  return out;
}
/** The words of the owner in the data of a command. A plain id or the name of a model is none, and says what was wrong. */
export function wordsOf(data: unknown): string[] {
  const out: string[] = [];
  const walk = (value: unknown, key: string, depth: number) => {
    if (out.length >= 200) return;
    if (typeof value === "string") { if (/\s/.test(value.slice(0, 2_000).trim()) || /^(?:title|name|label|prompt|objective|goal|question|request|text|content|contents|message|note|value|input|query|answer|summary|details|guidance|path|from|to|folder|root)$|key$|secret|token|password|credential|code$/i.test(key)) out.push(value); }
    else if (Array.isArray(value)) { if (depth < 6) for (const one of value.slice(0, 200)) walk(one, key, depth + 1); }
    else if (value && typeof value === "object" && depth < 6) for (const [name, one] of Object.entries(value).slice(0, 200)) walk(one, name, depth + 1);
  };
  walk(data, "", 0);
  return out;
}

type Options = { diagnostics: string | null; runtime?: string | null; version?: () => string; now?: () => number; uptime?: () => number };
export class ErrorReports {
  private readonly file: string | null;
  private readonly mark: string | null;
  private readonly options: Options;
  private readonly instance = randomUUID();
  private known: Map<string, ErrorReport> | null = null;
  /** New ones that no event has told yet, because the Host ended or was not listening. */
  private untold = new Set<string>();
  private crashes: { at: number; id: string }[] = [];
  private news: ((what: string) => void) | null = null;
  private sources: WorkSources | null = null;
  private queue: HostEvent[] = [];
  /** What a contained failure already said about a task, a step or a mission. The events of the same happening follow at once. */
  private said = new Map<string, { message: string; at: number }>();
  private later: ReturnType<typeof setTimeout> | null = null;
  private savedAt = 0;
  private unsaved = false;
  private closed = false;
  /** After a fatal error, or when it is asked to stop, the rest falls too, and none of that is news. */
  private ending = false;
  constructor(options: Options) {
    this.options = options;
    this.file = options.diagnostics ? join(options.diagnostics, FILE) : null;
    this.mark = options.runtime ? join(options.runtime, MARK) : null;
  }
  private now() { return (this.options.now ?? Date.now)(); }
  private version() { return (this.options.version ?? runningVersion)(); }
  private get reports(): Map<string, ErrorReport> {
    if (this.known) return this.known;
    const saved = this.file ? readReports(this.file) : null;
    if (saved?.state === "damaged") try { if (lstatSync(this.file!).isFile() && lstatSync(this.file!).nlink === 1) renameSync(this.file!, `${this.file!}.damaged`); } catch { /* it is replaced by the next report */ }
    this.untold = new Set(saved?.untold); this.crashes = saved?.crashes ?? [];
    return (this.known = new Map((saved?.reports ?? []).map((one) => [one.id, one])));
  }

  /** Counts it, or makes a new report. Null when it could not even be cleaned; never throws. */
  record(found: Found): ErrorReport | null {
    if (this.closed && found.kind !== "service_crash") return null;
    try { return picked(this.add(found)); } catch { return null; }
  }
  private add(found: Found): ErrorReport {
    const clean = this.cleaned(found), reports = this.reports, at = found.at ?? this.now(), version = found.version ?? this.version();
    let report = reports.get(clean.id);
    // What happened before it was marked as fixed did not come back.
    const back = report?.status === "fixed" && (found.at === undefined || found.at > (report.fixedAt ?? 0)), news = !report || back;
    if (report) {
      report.count++; report.stack ??= clean.stack; report.firstAt = Math.min(report.firstAt, at);
      if (at >= report.lastAt) { report.lastAt = at; report.lastVersion = version; }
      // It is another happening than the one that was repaired, perhaps at another place: the old one would lead to the old place.
      if (back) { report.status = "open"; report.fixedAt = null; report.reopened++; report.why = clean.why; report.stack = clean.stack; }
    } else {
      report = { ...clean, status: "open", count: 1, firstAt: at, lastAt: at, version, lastVersion: version, fixedAt: null, reopened: 0 };
      if (reports.size >= KEPT) {
        const oldest = [...reports.values()].sort((a, b) => Number(a.status === "open") - Number(b.status === "open") || (a.fixedAt ?? a.lastAt) - (b.fixedAt ?? b.lastAt)).slice(0, reports.size - KEPT + 1);
        for (const one of oldest) { reports.delete(one.id); this.untold.delete(one.id); }
      }
      reports.set(report.id, report);
    }
    if (news) this.untold.add(report.id);
    // Told first and written after it: a Host that is killed in between must not tell it a second time.
    if (news && found.kind !== "service_crash") this.tell();
    this.save(news);
    return report;
  }
  private cleaned(found: Found): Pick<ErrorReport, "id" | "kind" | "what" | "why" | "where" | "stack"> {
    const full = reason(found.why, found.hide, found.answer), where = NAME.test(found.where) ? found.where : "unknown", app = found.kind === "app_crash";
    const stack = (found.stack ? (app ? lines : frames)(found.stack) : "") || null;
    return {
      id: `er-${createHash("sha256").update(JSON.stringify([found.kind, where, pattern(full), ...(app ? crashedAt(stack ?? "") : [])])).digest("hex").slice(0, 12)}`,
      kind: found.kind, what: found.what, why: cut(full, WHY), where, stack,
    };
  }
  /** One event for each new one. The phone that shows them must not learn more than what did not work. */
  private tell(): boolean {
    if (!this.news || this.closed || !this.untold.size) return false;
    for (const id of [...this.untold]) {
      this.untold.delete(id);
      const report = this.reports.get(id);
      if (report?.status === "open") try { this.news(report.what); } catch { /* it is in the list */ }
    }
    return true;
  }
  /** New ones at once. One that repeats a hundred times in a second is written once. */
  private save(now: boolean) {
    if (!this.file) return;
    this.unsaved = true;
    const wait = this.savedAt + 1_000 - Date.now();
    if (now || wait <= 0 || wait > 1_000) return this.flush();
    if (this.later || this.closed) return;
    this.later = setTimeout(() => { this.later = null; this.flush(); }, wait);
    this.later.unref?.();
  }
  private flush() {
    if (!this.file || !this.unsaved || !this.known) return;
    this.savedAt = Date.now();
    // When the disk refuses, the list stays in memory and the next report tries again.
    try { put(this.file, JSON.stringify({ schema: SCHEMA, untold: [...this.untold], crashes: this.crashes, reports: inOrder(this.known.values()) })); this.unsaved = false; } catch { /* see above */ }
  }

  // ---- what the Host tells

  /** An error that was contained. It is called for each one, also for those that the journal leaves out. */
  failure(incident: FailureIncident, words?: () => readonly string[]) {
    const { owner, error } = incident;
    if (this.ending) return;
    // Somebody closed a window or a phone lost its network.
    if (["http", "sse"].includes(owner.subsystem) && /EPIPE|ECONNRESET|ERR_STREAM|aborted|premature close/i.test(`${error.name} ${error.message}`)) return;
    let hide: readonly string[] = [];
    try { hide = words?.() ?? []; } catch { /* then without them */ }
    const command = owner.subsystem === "http-command", action = command && NAME.test(owner.action ?? "") ? owner.action! : null;
    hide = [...hide, ...this.wordsFor(owner)];
    const answer = owner.taskId ? this.read(() => this.sources?.task(owner.taskId!)?.output) : "";
    // An ability of a mission often throws the first line that a program has written.
    const ours = owner.capabilityRunId || isAbility(owner.subsystem) ? abilityWords(owner.subsystem, error) : null;
    this.record({ kind: command ? "command_failed" : "work_failed", what: action ? whatFor(action) : command ? "A command" : PARTS.get(owner.subsystem) ?? (owner.missionId ? MISSION : owner.taskId ? TASK : "A part of Bunny's service"), where: action ?? owner.subsystem, why: ours ?? told(error), stack: stackOf(error), ...(ours ? {} : { hide, answer: answer ?? "" }) });
    for (const [kind, id] of [["task", owner.taskId], ["step", owner.stepId], ["mission", owner.missionId]] as const) {
      if (!id) continue;
      if (this.said.size >= 500) this.said.delete(this.said.keys().next().value!);
      this.said.set(`${kind}:${id}`, { message: error.message, at: this.now() });
    }
  }
  /** The error that ends the Host. It is on the disk when this returns; the next start tells it. */
  crash(incident: FailureIncident) {
    const { owner, error } = incident;
    this.ending = true;
    // Started a second time by mistake: the one that runs is well, and its list is its own.
    if (/EADDRINUSE/.test(error.message)) { const mark = this.running(); if (mark && mark.instance !== this.instance && alive(mark.pid)) return; }
    this.record({ kind: "service_crash", what: SERVICE, where: owner.subsystem, why: told(error), stack: stackOf(error), hide: this.wordsFor(owner) });
    this.flush();
    this.goodbye();
  }
  private read<T>(work: () => T): T | null { try { return work(); } catch { return null; } }
  private wordsFor(owner: { taskId?: string; missionId?: string }): string[] {
    const task = owner.taskId ? this.read(() => this.sources?.task(owner.taskId!)) : null;
    return [...(task ? this.ofTask(task) : []), ...(owner.missionId ? this.ofMission(owner.missionId) : [])];
  }
  /** The words behind the ids in the data of a command: "approve" gets a number, and its error may quote the title. */
  wordsAbout(data: unknown): string[] {
    const ids = texts(data).filter((text) => text.length <= 200 && !/\s/.test(text)).slice(0, 20);
    return ids.flatMap((id) => [...this.wordsFor({ taskId: id, missionId: id }), ...(this.read(() => this.sources?.named?.(id)) ?? [])]);
  }
  private ofTask(task: OrchTask): string[] { return [task.title, task.prompt, task.routingPrompt].filter((text): text is string => !!text); }
  private ofMission(id: string): string[] {
    const mission = this.read(() => this.sources?.mission(id)), steps = this.read(() => this.sources?.steps(id)) ?? [];
    return [...(mission ? [mission.title, mission.objective, mission.request] : []), ...steps.flatMap((step) => [step.objective, ...texts(step.executor && "params" in step.executor ? step.executor.params : null), ...texts(step.verification)])].filter(Boolean);
  }

  /** From now on each new report is one event, and the ends of work are watched. */
  attach(news: (what: string) => void, sources?: WorkSources) {
    this.news = news; this.sources = sources ?? this.sources;
    try { void this.reports; if (this.tell()) this.save(true); } catch { /* there is nothing to tell */ }
  }
  /** Every event of the journal comes here, often in the middle of a transaction: only a note is made of it. */
  saw(event: HostEvent) {
    if (this.closed || this.ending || !this.sources || !WATCHED.has(event.type) || (event.type === "task.stopped" && !event.detail.startsWith(LIMIT))) return;
    if (this.queue.push(event) === 1) setImmediate(() => this.drain());
  }
  private drain() {
    for (const event of this.queue.splice(0)) try { if (this.sources!.committed(event)) this.look(event); } catch { /* an event that cannot be read is no news */ }
  }
  /**
   * One happening writes several events: the run of a step, the step, its mission, then the question to the owner.
   * The step knows the reason best, so a run that belongs to one, and a mission that ends with one, say nothing themselves.
   */
  private look(event: HostEvent) {
    const sources = this.sources!, mission = event.missionId ?? null;
    const told = (key: string, why: string) => {
      const said = this.said.get(key);
      return !!said && this.now() - said.at < 60_000 && (why.includes(said.message.slice(0, 200)) || said.message.includes(why));
    };
    const work = (what: string, where: string, why: string, cutOff: boolean, hide: readonly string[], answer?: string | null) => void this.record({ kind: cutOff ? "work_cut_off" : "work_failed", what, where, why, hide, answer: answer ?? "" });
    if (event.type === "task.failed" || event.type === "task.stopped") {
      const task = event.taskId ? sources.task(event.taskId) : null;
      if (!task || task.mission || task.tools) return;
      // The words of a limit are ours. What follows them in the event is about the process.
      if (event.type === "task.stopped") return work(TASK, "tasks", task.stopReason?.startsWith(LIMIT) ? task.stopReason : `${LIMIT}.`, true, []);
      const ours = taskWords(task);
      if (!told(`task:${task.id}`, task.error ?? "")) work(TASK, "tasks", ours ?? task.error ?? "", (task.error ?? "").startsWith(LIMIT), ours ? [] : this.ofTask(task), ours ? "" : task.output);
    } else if (event.type === "mission.step.failed") {
      const id = /\(step ([\w-]+)\)$/.exec(event.detail)?.[1], step = mission && id ? sources.steps(mission).find((one) => one.id === id) : undefined, failure = step?.failure;
      // Work that waits for a failed step is no error of its own, and a step that Bunny replaces is being repaired.
      if (!step || !failure || ASKED_FOR.has(failure.category) || failure.category === "dependency_failed" || step.team?.supersededBy) return;
      // The second try often fails only because the provider of the first one is left out. The first one then says what broke.
      const first = failure.category === "provider_unavailable" ? step.attempts?.find((one) => one.outcome === "failed" && one.category && one.category !== failure.category && !ASKED_FOR.has(one.category)) : undefined;
      const taskId = first?.taskId ?? step.taskId;
      if ([`step:${step.id}`, `mission:${mission}`, `task:${taskId}`].some((key) => told(key, (first ?? failure).detail))) return;
      // What a program, a page or a model wrote stands on the same line as our words. So only a text of ours is taken, and one from a provider is cleaned.
      const parts = (first ? [{ category: first.category!, detail: first.detail }, failure] : [failure]).map((one) => ({ ours: stepWords(step, one), detail: one.detail }));
      const why = parts.map((part) => part.ours ?? part.detail).join(CAUSE), ours = parts.every((part) => part.ours !== null);
      work(MISSION, "missions", why, (first ?? failure).category === "timeout", ours || (why.startsWith(LIMIT) && !first) ? [] : this.ofMission(mission!), taskId && !ours ? this.read(() => sources.task(taskId)?.output) : "");
    } else if (event.type === "mission.failed") {
      const failure = mission ? sources.mission(mission)?.failure : null;
      if (!failure || ASKED_FOR.has(failure.category) || told(`mission:${mission}`, failure.detail)) return;
      const step = failure.stepId ? sources.steps(mission!).find((one) => one.id === failure.stepId) : undefined, ours = step ? stepWords(step, failure) : null;
      if (step?.state === "failed") return;
      work(MISSION, "missions", ours ?? failure.detail, failure.category === "timeout" || /^Mission runtime limit/.test(failure.detail), ours ? [] : this.ofMission(mission!));
    } else if (event.type === "mission.waiting_for_user") {
      const at = event.detail.indexOf(PLAN);
      if (at >= 0) work(MISSION, "missions", planWords(event.detail.slice(at)), false, []);
    } else if (event.type === "research.failed") {
      const run = sources.research(), why = run?.error ?? "";
      const known = [...this.said.keys()].some((key) => key.startsWith("task:") && told(key, why) && !!this.read(() => sources.task(key.slice(5))?.tools));
      if (run && !known) work(RESEARCH, "research", why, /^(?:It took longer than|Runtime limit)/.test(why), [run.question, ...run.parts.map((part) => part.question)]);
    } else if (event.type === "skydive.failed") {
      work("A SkyDive", "skydive", "A SkyDive failed. What it said may be private and is left out.", false, []);
    } else if (event.type === "trigger.failed") {
      work("A trigger", "triggers", "A trigger failed. What it said may be private and is left out.", false, []);
    } else {
      const run = sources.goal();
      if (run) work(GOAL, "goals", run.reason ? goalWords(run.reason) : "", /^The time limit/.test(run.reason ?? ""), []);
    }
  }

  // ---- what the owner asks

  list(): { open: number; reports: ErrorReport[] } {
    const reports = inOrder(this.reports.values()).map(picked);
    return { open: reports.filter((one) => one.status === "open").length, reports };
  }
  private get(id: string): ErrorReport {
    const report = this.reports.get(id);
    if (!report) throw new CommandRefusedError("This error is no longer in the list.");
    return report;
  }
  fixed(id: string): ErrorReport {
    const report = this.get(id);
    if (report.status === "open") { report.status = "fixed"; report.fixedAt = this.now(); this.untold.delete(id); this.save(true); }
    return picked(report);
  }
  reopen(id: string): ErrorReport {
    const report = this.get(id);
    if (report.status === "fixed") { report.status = "open"; report.fixedAt = null; this.save(true); }
    return picked(report);
  }
  clearFixed(): number {
    const gone = [...this.reports.values()].filter((one) => one.status === "fixed");
    for (const one of gone) this.reports.delete(one.id);
    if (gone.length) this.save(true);
    return gone.length;
  }
  /**
   * The app tells its own crashes at the next start, the oldest first, and again when it did not hear the answer. It stops at
   * the first refusal, so only what cannot come from the app is refused: a text is cut and cleaned, whatever stands in it.
   */
  appCrash(data: Record<string, unknown>): ErrorReport {
    const { kind, why, stack, at, version } = data;
    if (kind !== "app_crash") throw new CommandRefusedError("Only a crash of the Mac app can be reported here.");
    const told = typeof at === "number" ? Math.floor(at) : 0;
    if (!count(told) || told === 0) throw new CommandRefusedError("The time of the crash is not a time.");
    // A clock that was wrong is no reason to lose the crash, only the future has not happened yet.
    const happened = Math.min(told, this.now());
    const found: Found = { kind: "app_crash", what: APP, where: "app", why: typeof why === "string" ? why : "", stack: typeof stack === "string" ? stack : null, at: happened, version: typeof version === "string" && /^[\w.+ ()-]{1,40}$/.test(version) ? version : "unknown" };
    const before = (void this.reports, this.crashes.find((one) => one.at === told));
    if (before) {
      const report = this.reports.get(before.id);
      // Cleared since: it is answered like the first time and not put back.
      return report ? picked(report) : { ...this.cleaned(found), id: before.id, status: "fixed", count: 1, firstAt: happened, lastAt: happened, version: found.version!, lastVersion: found.version!, fixedAt: null, reopened: 0 };
    }
    const id = this.cleaned(found).id;
    this.crashes = [...this.crashes, { at: told, id }].slice(-KEPT);
    const report = picked(this.add(found));
    this.save(true);
    return report;
  }

  // ---- the end without a goodbye

  private running(): { instance: string; pid: number; at: number; version: string } | null {
    if (!this.mark) return null;
    try {
      const info = lstatSync(this.mark);
      if (!info.isFile() || info.nlink > 1 || info.size > 4_000) return null;
      const mark = JSON.parse(readFileSync(this.mark, "utf8")) as Record<string, unknown>;
      if (!count(mark.pid) || mark.pid < 1 || !count(mark.at)) return null;
      return { pid: mark.pid, at: mark.at, instance: String(mark.instance), version: typeof mark.version === "string" && /^[\w.+ ()-]{1,40}$/.test(mark.version) ? mark.version : "unknown" };
    } catch { return null; }
  }
  /** Leaves a mark that a clean stop takes away. One that is still there, and whose process is gone, was left by a service that ended by itself. */
  started() {
    if (!this.mark) return;
    const left = this.running(), begun = this.now() - (this.options.uptime ?? uptime)() * 1_000;
    // When the computer was started after it, it went down with the computer. On Windows every stop is a hard one.
    if (left && process.platform !== "win32" && left.instance !== this.instance && !alive(left.pid) && begun <= left.at) {
      this.record({ kind: "service_crash", what: SERVICE, where: "service", why: "The service ended without a goodbye.", version: left.version });
      if (this.tell()) this.save(true);
    }
    try { put(this.mark, JSON.stringify({ schema: "bunny-host-running/1", pid: process.pid, instance: this.instance, at: this.now(), version: this.version() })); } catch { /* then an end without a goodbye is not noticed */ }
  }
  goodbye() {
    this.ending = true;
    if (this.mark && this.running()?.instance === this.instance) try { rmSync(this.mark, { force: true }); } catch { /* it is looked at again at the next start */ }
  }
  /** What is still waiting is looked at while the journal can be read. A late error of the same process is dropped. */
  close() {
    if (this.closed) return;
    this.drain();
    if (this.later) clearTimeout(this.later);
    this.later = null; this.flush(); this.closed = true;
  }
}
