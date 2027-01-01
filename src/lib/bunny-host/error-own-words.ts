/**
 * What an error report may say about work whose reason can hold the output of a program, the text of a page or the answer
 * of a model. Such a reason is never copied, not even in part. It is compared with the texts that Bunny itself writes, and
 * what goes into the report is our text from this file, with nothing of the reason in it but a number or one of a few words.
 * A reason that is not known here gives a general sentence. So an ability that somebody adds later and forgets here tells
 * too little, and never too much. The whole reason stays where the owner reads it: in the mission or in the goal.
 */
import { getSystemErrorMap } from "node:util";
import type { FailureCategory, MissionStep } from "../bunny-missions/types.ts";
import type { SafeError } from "./failure.server.ts";

/**
 * A text of ours that a reason begins with, or a pattern and what is said for it. In a pattern a group may only hold digits
 * or words that the pattern itself lists: "$1" is the one way from a reason into a report.
 */
type Rule = string | readonly [RegExp, string];
/** What a program can end with: up to three digits, or one of the long numbers that Windows uses for a crash. */
const EXIT = "(-?\\d{1,3}|3221\\d{6}|null)";

/** What each ability of a mission says itself, by the first word of its actions. */
const ABILITIES = new Map<string, readonly Rule[]>(Object.entries({
  terminal: [
    [new RegExp(` exited with ${EXIT}\\.(?=\\s|$)`), "The command exited with $1."], [/ timed out after (\d{1,8}) ms\.$/, "The command timed out after $1 ms."],
    [/^Command "[^]*" is not an executable Bunny-A can launch without a shell\.$/, "The command is not an executable that Bunny-A can launch without a shell."],
    [/ is not a folder\.$/, "The path is not a folder."], "args must be an array of at most 64 strings.", "Delegated tests support pure assertions and literal file reads only", "Approved test changed before execution.", "No current approved script identity.",
  ],
  git: [
    [/^(Git inspection|Git read|git (?:status|diff|log|add|commit|worktree add|worktree remove)) failed\b/, "$1 failed."], [/^Merge (cancelled|timed out|conflicted|failed): /, "Merge $1."],
    "An interrupted Bunny merge transaction", "A Bunny merge lock is present", "Merge requires a clean tracked working tree and index; user changes were preserved.", "Merge cancelled before start; no files changed.",
    "Repository changed before merge; no Bunny merge started.", "Git is unavailable.", "git executable not found on PATH.", [/ is not inside a git repository\.$/, "The folder is not inside a git repository."], [/ is not a folder\.$/, "The path is not a folder."],
    [/ already exists\.$/, "The folder of the worktree already exists."], "Worktree name must be short and plain.", "Only Bunny-owned worktrees under the Host data folder can be removed.", "Only bunny/* branches can be merged by a mission.",
    "Invalid commit reference.", "Invalid ref.", "Delegated Git mutations are unsupported.", "Repository metadata could not be verified.",
  ],
  github: ["gh failed", "gh returned unreadable JSON.", "GitHub CLI (gh) is not installed.", "gh could not be run.", "gh is installed but not signed in."],
  filesystem: [
    [/ is not a (file|folder)\.$/, "The path is not a $1."], [/ is \d+ bytes; the read limit is (\d{1,12})\.$/, "The file is larger than the read limit of $1 bytes."], [/^Read-back of [^]* did not match what was written\.$/, "The read-back did not match what was written."],
    [/ still exists after deletion\.$/, "The file still exists after deletion."], "Hash/compare requires a bounded regular file.", "Expected content must be text.", "Expected SHA-256 is invalid.", "Search query exceeds its bound.", "Search requires an approved folder.",
    "The staging folder path contains a link or junction.", "The staging folder resolves through an alias.", "The staging folder overlaps a project root", "The staged file is no longer a regular file.", "The staged file gained another hard link.",
    "The staged file was replaced after it was staged.", "The staged content no longer matches its recorded SHA-256.", "The staged change record is missing.", "The destination is not a regular file.", "The destination has other hard links.", "The destination exceeds the bounded text size.",
  ],
  browser: [
    [/^((?:page|locator|frame|browserType|browserContext|keyboard)\.(?:goto|click|fill|press|waitFor|waitForSelector|waitForLoadState|waitForEvent|screenshot|evaluate|launchPersistentContext|newPage|title|content)): Timeout (\d{1,7})ms exceeded/, "$1: Timeout $2ms exceeded."],
    [/^page\.goto: net::(ERR_(?:NAME_NOT_RESOLVED|CONNECTION_(?:REFUSED|RESET|CLOSED|TIMED_OUT)|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|TIMED_OUT|ABORTED|FAILED|TOO_MANY_REDIRECTS|BLOCKED_BY_CLIENT|TUNNEL_CONNECTION_FAILED|PROXY_CONNECTION_FAILED|SSL_PROTOCOL_ERROR|CERT_[A-Z_]{4,30}))\b/, "The page could not be opened: $1."],
    "Playwright is not installed in this Host's runtime.", "No browser could be launched", "Browser is closing.", "Mission tab limit reached.", "Active Mission browser limit reached.", "No bounded Mission browser scope.", "Unknown or closed tab", "Unknown tab",
    "Browser scope changed; a fresh isolated session is required.", "Browser origin is outside delegated scope.", "Bunny Browser blocked a private DNS destination or redirect before connection.", "Private or loopback host refused", "DNS destination refused", "No DNS addresses",
    "Only http(s) URLs are allowed", "URLs with embedded credentials are refused.", "Provide role(+name), label, placeholder, text or selector.", "Browser capability cleanup failed.",
  ],
  computer: [
    "The Computer Runtime is implemented for Windows and macOS only.", "No matching macOS window found.", "Calculator is not running.", "macOS automation failed.", "UI Automation failed.", "Unreadable automation result", "Window identity unavailable.",
    "Calculator target is busy in another Mission; no competing mutation admitted.", "Previously approved native Calculator target is stale; fresh approval required.", "Admitted Calculator target changed; fresh approval required before reacquisition.",
    "Acquired Calculator identity could not be validated; no automatic relaunch.", "Acquired target differs from the admitted batch identity.", "Previous Calculator launch outcome is uncertain", "Current Mission desktop authority is unavailable.",
    "Executable and script files are never opened by the Computer Runtime.", "Operation outside the Calculator batch policy.", "Identify the window by title or pid.", "pid must be a positive integer.", [/ does not exist\.$/, "The file to open does not exist."],
  ],
} satisfies Record<string, Rule[]>));

/** What the part around the abilities says, and what the engine and the system say about any program. */
const COMMON: readonly Rule[] = [
  [/^Execution timed out after (\d{1,8}) ms\./, "Execution timed out after $1 ms."], "Execution was cancelled; late success was discarded.", "Aborted before start.", "No trusted target validation.", "Authority changed during target validation.", "Window identity changed.", "No window identity.",
  "Path is outside the approved scope", "Network or device path.", "Private Host state is outside project scope.", "Private Host authority state is outside project scope.", "Staged paired-device changes are private Host state.",
  [/^[a-z]+(?:\.[a-z_]+)* is (unavailable|unconfigured|unsupported)\.$/, "The ability is $1."], [/^[a-z]+\.[a-z_.]+ is not (?:supported|implemented)\b/, "The action is not supported here."], [/^Parameter "[^"]*" is required\.$/, "A parameter is missing."],
  [/ is not valid JSON\b|^Unexpected (?:token|end of JSON input|non-whitespace character)|^(?:Expected|Bad|Unterminated) [^]* in JSON at position /, "The text is not valid JSON."],
  [/^Cannot (read|set) properties of (undefined|null)\b/, "Cannot $1 properties of $2."], [/ is not (a function|iterable|defined|a constructor)$/, "Something in the code is not $1."], "Maximum call stack size exceeded", "Invalid string length", "Invalid array length",
  "fetch failed", "terminated", "This operation was aborted", "The operation was aborted due to timeout", "The operation was aborted", "Invalid URL", [/^HTTP ([1-5]\d\d)\b/, "HTTP $1."],
];
/** Bunny's own check of a step. Each line says one check, and all of them stand behind each other. */
const CHECKS: readonly Rule[] = [
  "Owned terminal exit/output: failed", "git diff: no changes", "team output: no canonical artifact", "STALE_VERIFICATION", "HANDOFF_REFUSED", "HASH_MISMATCH",
  [/: exit (-?\d{1,3}|3221\d{6}|none|failed|timeout|denied|stopped|unavailable|unconfigured|unsupported) \(expected (\d{1,3})\)$/, "a command ended with exit $1 (expected $2)"],
  [/^task_spec \S+: failed\b/, "the result of the task is not the expected one"], [/ missing or without the expected text$/, "a file is missing or without the expected text"], [/: failed \(independent capability observation\)$/, "what Bunny read itself is not the expected text"],
  [/^artifact [a-z_]+: missing$/, "a result is missing"], [/^team (plan|json|markdown|html|review) output failed: /, "the $1 output is not as agreed"], [/^R(\d{1,2}) failed\b/, "requirement R$1 is not met"], [/ DIFFERS FROM the verified source /, "a file differs from its verified source"], [/: unreadable \(/, "a file could not be read"],
];
/** Why a mission as a whole ends or waits. */
const MISSION: readonly Rule[] = [
  "Mission has no authorization.", "Authorization missing.", "No step can run.", [/^Mission runtime limit \((\d{1,6}) min\) reached\.$/, "Mission runtime limit ($1 min) reached."], "The verified plan no longer validates", "No Agent runtime is available to hold the team's identities.",
  "HANDOFF_REFUSED", "FILE_CONFLICT", "CONTEXT_BOUND", "CONTEXT_CHANGED", "TEAM_OWNER", "TEAM_SCOPE", "TEAM_TOOL_FREE", "STALE_CHILD",
];
/** Everything that ends a goal: its own rules, the call of the local model, and the folder it writes to. */
const GOAL: readonly Rule[] = [
  "Paused: the report is unchanged after a correction. Check the saved files or add a note to continue.",
  [/^Paused after (\d{1,4}) rounds of improvement\./, "Paused after $1 rounds of improvement."], "Paused: the page still does not work after several repairs.", "Planned work is not done yet.", [/^The time limit of (\d{1,4}) (minutes|hours) was reached\./, "The time limit of $1 $2 was reached."],
  "The model thought in circles and gave no answer.", "The model used up its whole answer thinking and wrote nothing.", "The model gave an empty answer twice.", "The model gave an empty answer.", "The model gave no usable answer.",
  [/^The model did not produce a readable plan after (\d{1,2}) tries\./, "The model did not produce a readable plan after $1 tries."], [/^The model sent nothing for (\d{1,4}) minute\(s\), so Bunny stopped waiting\./, "The model sent nothing for $1 minute(s), so Bunny stopped waiting."],
  "Ollama stopped in the middle of an answer.", "No local Ollama model is available.", "Local only is on, but OLLAMA_HOST points to another machine.", [/^Local only is on, but [^]* is hosted, not on this computer\.$/, "Local only is on, but the model is hosted, not on this computer."],
  // What Ollama says itself is the output of a program too. The two reasons that an owner can do something about are known.
  [/^Ollama returned HTTP ([1-5]\d\d): (?:model requires more system memory|The local model ran out of memory)\b/, "Ollama returned HTTP $1: the model requires more memory than is available."], [/^Ollama returned HTTP ([1-5]\d\d): model ["'][^"']*["'] not found/, "Ollama returned HTTP $1: the model was not found."],
  [/^Ollama returned HTTP ([1-5]\d\d)\b/, "Ollama returned HTTP $1."], "model requires more system memory", "The local model ran out of memory.",
  "Not enough free memory for this model.", "The model stopped unexpectedly.", "Bunny's engine cannot open this model.", [/^The text has (?:at least )?\d+ tokens, and there is room for (\d{1,8})\./, "The text is longer than the $1 tokens the model has room for."],
  "Symbolic links are not permitted inside SkyDrive", "The internal .skydrive metadata folder cannot be accessed directly.", "Resolved path escaped SkyDrive root.", "Path traversal segments", [/^Upload exceeds (\d{1,12}) byte SkyDrive limit\.$/, "A file is larger than the SkyDrive limit of $1 bytes."],
  [/^Cannot overwrite folder [^]* with a file\.$/, "A folder stands where a file has to be written."], [/^Filename segment "[^]*" contains unsupported characters\.$/, "A file name contains unsupported characters."],
];
/** Bunny's own check of one task. It quotes the file, or what the script wrote, behind these words. */
const CHECKED = "Bunny-A verification failed: ";
const TASK_CHECKS: readonly Rule[] = [
  "No execution root recorded.", [/^Bunny-A read /, "the file does not hold exactly the expected text"], [/^Refused to execute /, "the source of the script is not the expected one"],
  [/^Bunny-A ran python [^]*?: exit_code=(\d{1,3}|3221\d{6}|unknown|ENOENT|ETIMEDOUT), stderr=/, "python ended with exit code $1"], [/^Bunny-A ran python /, "the script did not write the expected text"], [/^[\w.-]{1,80} not found in /, "the file was not found"],
];
/** A task that several agents work on. Behind the result of its tests stands what these wrote. */
const AGENTS: readonly Rule[] = [
  [new RegExp(`^Test execution failed: Test process exited with non-zero code ${EXIT}\\.`), "The test process exited with $1."], [/^Test execution failed: Test execution timed out after (\d{1,8})ms\./, "The test timed out after $1 ms."], "Test execution failed: Test process crashed before normal completion.", "Test execution failed", "Test launch refused",
  "The task used its model-call budget.", "The task used its working-time budget.", "The deadline passed before the task finished.", "The task's authorization window ended.", "The owner revoked this task's authority.", "A task this one depends on did not complete.", "Coordinator handoff refused", "No receipt for", "Persistent task failed.",
];
/** A text of ours in front of the reason of something else. */
const BEFORE: readonly (readonly [RegExp, string])[] = [
  [/^Could not create an isolated worktree: /, "Could not create an isolated worktree"], [/^The team plan could not be installed: /, "The team plan could not be installed"], [/^Skill \S+ v\S+ failed at /, "A skill failed"],
  [/^No eligible local tool-free model right now: /, "No eligible local tool-free model right now"], [/^Step \S+ failed \d+ time\(s\): /, "A step failed"],
];

const ended = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
const SYSTEM = new Map([...getSystemErrorMap().values()]);
/** "ENOENT: no such file or directory, open '…'" and "connect ECONNREFUSED 127.0.0.1:1": the code and the words of the system for it. */
function system(text: string): string | null {
  const code = /^(E[A-Z0-9_]{2,20}): /.exec(text)?.[1] ?? /^(?:connect|read|write|bind|listen|getaddrinfo|spawn|kill)\b[^\n]{0,300}? (E[A-Z0-9_]{2,20})\b/.exec(text)?.[1];
  if (!code) return null;
  if (code === "ENOTFOUND") return "ENOTFOUND: the address is not known.";
  return SYSTEM.has(code) ? `${code}: ${SYSTEM.get(code)}.` : null;
}
function known(text: string, rules: readonly Rule[]): string | null {
  for (const rule of rules) {
    if (typeof rule === "string") { if (text.startsWith(rule)) return ended(rule); continue; }
    const found = rule[0].exec(text);
    if (found) return ended(rule[1].replace(/\$(\d)/g, (_, n: string) => found[Number(n)] ?? ""));
  }
  return null;
}
/** Our words for a reason, or null when nobody has entered them here. */
function ownWords(reason: string, rules: readonly Rule[]): string | null {
  const text = reason.slice(0, 4_000).trim(), all = [...rules, ...COMMON];
  const before = BEFORE.find(([start]) => start.test(text));
  if (!before) return known(text, all) ?? system(text);
  // The name of a step stands between them and may have a colon of its own.
  for (let at = text.indexOf(": "), n = 0; at >= 0 && n < 10; at = text.indexOf(": ", at + 2), n++) {
    const rest = text.slice(at + 2), inner = known(rest, all) ?? system(rest);
    if (inner) return `${before[1]}: ${inner}`;
  }
  return `${before[1]}.`;
}

const LEFT_OUT = "What it said may be private and is left out.";
/** For a skill, which can use any ability. A text of ours at the beginning counts before one that a program could also have written further on. */
const anywhere = (rule: Rule) => typeof rule !== "string" && !rule[0].source.startsWith("^");
const EVERY = [...ABILITIES.values()].flat().sort((a, b) => Number(anywhere(a)) - Number(anywhere(b)));
/** Programs and the first words of their commands that say nothing about the owner. Any other name could. */
const PROGRAMS = new Set("node npm npx pnpm yarn bun deno git gh python python3 pip pip3 uv pytest make cmake cargo rustc go java javac mvn gradle swift swiftc xcodebuild tsc eslint prettier vite docker ruby php perl dotnet curl".split(" "));
const FIRST = new Set("run test start build install ci exec add commit status diff log show merge pull push fetch checkout clone rebase stash check lint fmt compile".split(" "));
/** "git diff …" for a command with more words, which belong to the owner. */
function program(params: unknown): string {
  const { command, args } = (params ?? {}) as { command?: unknown; args?: unknown };
  const name = typeof command === "string" ? command.split(/[/\\]/).at(-1)!.toLowerCase().replace(/\.(?:exe|cmd)$/, "") : "";
  if (!PROGRAMS.has(name)) return "The command";
  const words = Array.isArray(args) ? args : [], first = FIRST.has(words[0] as string) ? ` ${words[0]}` : "";
  return `${name}${first}${words.length > (first ? 1 : 0) ? " …" : ""}`;
}

/** What a task says about a check of Bunny or about several agents, or null when its reason comes from its provider and is cleaned. */
export function taskWords(task: { error?: string | null; persistentTaskId?: string | null }): string | null {
  const error = task.error ?? "";
  if (error.startsWith(CHECKED)) return `Bunny's own check of the task failed: ${known(error.slice(CHECKED.length, 4_000), TASK_CHECKS) ?? "what it said may be private and is left out."}`;
  return task.persistentTaskId ? ownWords(error, [...AGENTS, ...GOAL]) ?? `A task with several agents failed. ${LEFT_OUT}` : null;
}
/** What the step of a mission says when it fails, or null when its reason comes from a provider and is cleaned like the one of a task. */
export function stepWords(step: Pick<MissionStep, "executor">, failure: { category: FailureCategory; detail: string }): string | null {
  const { category, detail } = failure, executor = step.executor ?? { kind: "model" };
  if (executor.kind === "model" && (category.startsWith("provider_") || ["timeout", "budget_exceeded", "host_failure"].includes(category))) return taskWords({ error: detail });
  if (category === "verification_failed") {
    const said = new Set(detail.slice(0, 4_000).split("; ").map((line) => known(line.trim(), CHECKS)?.replace(/\.$/, "")).filter(Boolean));
    return said.size ? `Bunny's own check of the step failed: ${[...said].slice(0, 5).join("; ")}.` : "Bunny's own check of the step failed.";
  }
  const ability = executor.kind === "capability" ? executor.action.split(".")[0]! : "";
  const own = ownWords(detail, [...(executor.kind === "capability" ? ABILITIES.get(ability) ?? [] : EVERY), ...MISSION]);
  if (own) return executor.kind === "capability" && executor.action === "terminal.exec" ? own.replace(/^The command (?=exited|timed)/, () => `${program(executor.params)} `) : own;
  // The action of a step is checked against the list of abilities when the mission is made, so it is a name of ours.
  const name = executor.kind === "capability" && /^[a-z]+(?:\.[a-z_]+){1,3}$/.test(executor.action) ? `A step with ${executor.action}` : executor.kind === "skill" ? "A step with a skill" : executor.kind === "model" ? "A step of an agent" : "A step";
  return `${name} failed (${category}). ${LEFT_OUT}`;
}
/** Why a team waits for its owner. The checks of a plan quote what a model has written in it. */
export const planWords = (reason: string): string => ownWords(reason, MISSION) ?? "The team plan could not be installed.";
/** Why a goal is paused. Its reason can quote a page, a file or the answer of a model. */
export const goalWords = (reason: string): string => ownWords(reason, GOAL) ?? `The goal was paused. ${LEFT_OUT}`;

export const isAbility = (subsystem: string) => ABILITIES.has(subsystem);
/** An error that an ability has thrown, with what caused it: often it is the first line that a program wrote. */
export function abilityWords(ability: string, error: SafeError): string {
  const rules = ABILITIES.get(ability) ?? [], said: string[] = [];
  for (let one: SafeError | undefined = error, depth = 0; one && depth < 3; one = one.cause ?? one.errors?.[0], depth++) {
    const own = ownWords(one.message, rules);
    if (own && !said.includes(own)) said.push(own);
  }
  return said.length ? said.join(" ") : `An ability of Bunny failed. ${LEFT_OUT}`;
}
