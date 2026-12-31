import { classifyRequirements } from "../orch/router-requirements.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MissionManager } from "./manager.server.ts";
import { ownerCheck } from "./planner.server.ts";
import { STUDIO_SKILLS } from "./studio-skills.ts";
import type { JsonValue, Mission, MissionStep } from "./types.ts";

/**
 * The studio: four agents and their skills. A skill is a text file with the steps of one kind of work, what must come out
 * and how to check it. A plan is an ordinary Mission: the owner approves it, agents work in a private copy, and another
 * agent than the one that built something looks at it. Nothing here can do more than the Mission is approved for.
 */
export const STUDIO_AGENTS = ["Lead", "Game", "Software", "Quality"] as const;
export type StudioAgent = (typeof STUDIO_AGENTS)[number];
export type StudioSkill = { id: string; name: string; agent: StudioAgent; access: "read" | "write"; does: string; text: string; /** The owner changed it. */ own: boolean };
export type StudioKind = "game" | "software";

type SkillId = keyof typeof STUDIO_SKILLS;
export const SKILL_IDS = Object.keys(STUDIO_SKILLS) as SkillId[];
/** Fits into a step together with the goal. */
export const SKILL_CHARS = 4000, GOAL_CHARS = 2000;

type Part = { skill: SkillId; minutes: number; after: number[]; /** Checked by Bunny itself, with the project's tests. */ tests?: boolean; /** Another AI than the one of these steps, when there is one. */ unlike?: number[] };
const RECIPES: Record<StudioKind, Part[]> = {
  game: [{ skill: "brief", minutes: 15, after: [] }, { skill: "game-design", minutes: 15, after: [0] }, { skill: "web-game", minutes: 60, after: [0, 1], tests: true }, { skill: "test", minutes: 20, after: [2], unlike: [2] }, { skill: "fix", minutes: 40, after: [2, 3], tests: true }, { skill: "final-check", minutes: 15, after: [3, 4], unlike: [2, 4] }],
  software: [{ skill: "brief", minutes: 15, after: [] }, { skill: "software-design", minutes: 15, after: [0] }, { skill: "build", minutes: 60, after: [0, 1], tests: true }, { skill: "test", minutes: 20, after: [2], unlike: [2] }, { skill: "fix", minutes: 40, after: [2, 3], tests: true }, { skill: "final-check", minutes: 15, after: [3, 4], unlike: [2, 4] }],
};

/** Reads a skill, or says what is wrong with it. Who does it and whether it may change files is not the text's to decide. */
export function readSkill(id: string, text: string, own = false): StudioSkill {
  if (text.length > SKILL_CHARS) throw new Error(`A skill has at most ${SKILL_CHARS.toLocaleString("en-US")} characters.`);
  const head = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!head || !head[2]!.trim()) throw new Error("A skill begins with its name between two lines of ---, and then says the steps.");
  const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.+)$`, "m").exec(head[1]!)?.[1]?.trim() ?? "";
  const agent = field("agent") as StudioAgent, access = field("access"), name = field("name"), does = field("does");
  if (!name || name.length > 60 || !does || does.length > 200) throw new Error("A skill needs a name of at most 60 characters and a line that says what it does.");
  if (!STUDIO_AGENTS.includes(agent) || (access !== "read" && access !== "write")) throw new Error(`A skill needs an agent (${STUDIO_AGENTS.join(", ")}) and access: read or write.`);
  return { id, name, agent, access, does, text: head[2]!.trim(), own };
}

const known = (id: string) => { if (!Object.hasOwn(STUDIO_SKILLS, id)) throw new Error("There is no such skill."); return id as SkillId; };
const shipped = (id: string) => STUDIO_SKILLS[known(id)] as string;
const place = (data: string, id: string) => join(data, "studio-skills", `${known(id)}.md`);
/** The owner's own text, or null. */
function mine(data: string, id: string): string | null {
  const at = place(data, id);
  if (!existsSync(at)) return null;
  try {
    if (statSync(at).size > 4 * SKILL_CHARS) throw new Error("too long");
    return readFileSync(at, "utf8");
  } catch (error) { throw new Error(error instanceof Error && error.message === "too long" ? `Your text of this skill is longer than ${SKILL_CHARS.toLocaleString("en-US")} characters.` : "Your text of this skill cannot be read."); }
}

export function studioSkill(data: string, id: string): StudioSkill {
  const first = readSkill(id, shipped(id)), text = mine(data, id);
  return text === null ? first : { ...readSkill(id, text, true), agent: first.agent, access: first.access };
}
/** All skills with their whole file, for the owner to read and change. One that is broken says so and does not hide the others. */
export const studioSkills = (data: string) => SKILL_IDS.map((id) => {
  let file = shipped(id);
  try { file = mine(data, id) ?? file; return { ...studioSkill(data, id), file, problem: null }; }
  catch (error) { return { ...readSkill(id, shipped(id)), own: true, file, problem: error instanceof Error ? error.message : "It cannot be read." }; }
});
export function saveSkill(data: string, id: string, text: string) {
  const next = readSkill(id, text, true), first = readSkill(id, shipped(id));
  if (next.agent !== first.agent || next.access !== first.access) throw new Error(`This skill belongs to ${first.agent} and may ${first.access === "read" ? "only read" : "change files"}. That stays as it is.`);
  const at = place(data, id); mkdirSync(join(data, "studio-skills"), { recursive: true, mode: 0o700 });
  writeFileSync(`${at}.new`, text, { mode: 0o600 }); renameSync(`${at}.new`, at);
}
export const resetSkill = (data: string, id: string) => rmSync(place(data, id), { force: true, recursive: true });

export const kindOf = (goal: string): StudioKind => (/\b(video ?)?games?\b|\b(platformer|puzzle|arcade|shooter|roguelike)\b/i.test(goal) ? "game" : "software");

/** How the tests of the project are started. Agents add `npm test` where nothing is there yet; a project of another kind has to say it. */
export function studioCheck(root: string, said: string): string {
  if (said.trim()) { ownerCheck(said); return said.trim(); }
  let names: string[];
  try { names = readdirSync(root); } catch { throw new Error("The folder of this project cannot be opened. Look whether it is still there."); }
  const there = names.filter((name) => !name.startsWith(".") && !/^(docs|assets|readme.*|licen[cs]e.*|.*\.(md|txt))$/i.test(name));
  if (there.length && !there.includes("package.json")) throw new Error("Bunny does not know how the tests of this project are started. Write it into the field for the check: npm test when the agents shall add tests with Node, or for example python3 -m unittest");
  return "npm test";
}

/** Each plan has its own folder for the brief and the design, so no paper of the owner or of an earlier plan is replaced. */
function papers(root: string, goal: string, taken: string[]): string {
  const name = goal.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "plan";
  for (let n = 1; ; n++) { const path = `docs/studio/${name}${n > 1 ? `-${n}` : ""}`; if (!taken.includes(path) && !existsSync(join(root, path))) return path; }
}

/** Bunny keeps work on this computer when its words ask for that. The AIs on this computer only answer; they cannot build. So the owner hears it before a plan is made. */
const staysHere = (text: string) => classifyRequirements({ prompt: text }).privacy_requirement === "local_only";

/** The steps of a Mission for this goal, as `mission.create` takes them. */
export function studioSteps(data: string, goal: string, kind: StudioKind, root: string, check: string, taken: string[] = []): { folder: string; steps: { [key: string]: JsonValue }[] } {
  if (!goal.trim() || goal.length > GOAL_CHARS) throw new Error(`Say what to make, in at most ${GOAL_CHARS.toLocaleString("en-US")} characters.`);
  if (staysHere(goal)) throw new Error("Bunny reads this goal as: nothing may leave this computer. The studio works with Claude or Codex, which do send it out. When you only describe what you want made, say it in other words, for example \"works offline\" for \"without internet\", and leave out words such as password.");
  const folder = papers(root, goal, taken), commands = ownerCheck(check);
  return { folder, steps: RECIPES[kind].map((part) => {
    const skill = studioSkill(data, part.skill);
    if (staysHere(`${skill.name}\n${skill.text}`)) throw new Error(`Bunny reads the skill "${skill.name}" as: nothing may leave this computer. Then no agent of the studio could work by it. Say it in other words, without for example "password" or "no internet".`);
    return {
      role: skill.agent, access: skill.access, dependsOn: part.after, timeoutMs: part.minutes * 60_000, ...(part.unlike ? { independentOf: part.unlike } : {}),
      objective: `${skill.name} for: ${goal.trim()}\n\nBRIEF.md and DESIGN.md of this work are in the folder ${folder}. The check that Bunny runs after building and repairing: ${check}\n\nWork by this skill:\n${skill.text}`,
      ...(part.tests ? { verification: commands.map((one) => ({ kind: "command", command: one.command, args: one.args, expectExit: 0, timeoutMs: 15 * 60_000 })) } : {}),
    };
  }) };
}

export type Verdict = "PASS" | "FAIL" | "NONE";
/** The last line of a report decides, and only when it is nothing else and no line of the report says the opposite. */
export function verdictOf(report: string): Verdict {
  const lines = report.split(/\r?\n/).map((line) => line.replace(/[*_`#]/g, "").trim()).filter(Boolean);
  const said = lines.map((line) => /^RESULT:\s*(PASS|FAIL)\.?$/i.exec(line)?.[1]?.toUpperCase() as Verdict | undefined), last = said.at(-1);
  return last && said.every((one) => !one || one === last) ? last : "NONE";
}
/** For one plan: six steps with their repairs. A new plan, which the owner approves again, brings as many again. */
export const STUDIO_CALLS = 40, STUDIO_RETRIES = 12;
/** All that an agent answered in a step. */
export function wholeAnswer(m: MissionManager, step: MissionStep): string {
  for (const id of step.result?.artifactIds ?? []) try { const { artifact, body } = m.store.artifact(id); if (artifact.provenance.startsWith("provider:")) return body ?? readFileSync((artifact.location as { path: string }).path, "utf8"); } catch { /* pruned */ }
  return step.result?.summary ?? "";
}
const NOT_PASSED = { FAIL: "Quality's result is FAIL", NONE: "Quality gave no clear result" };

/**
 * What Quality found decides whether the work comes into the owner's folder by itself. Without a PASS it stays in the
 * private copy, and the owner decides. False: the Mission waits.
 */
export function judged(m: MissionManager, mission: Mission, steps: MissionStep[]): boolean {
  const studio = mission.studioPlan, last = steps.at(-1);
  if (!studio || !last || studio.decided === last.id || (mission.copy?.state !== "working" && mission.copy?.state !== "held")) return true;
  const verdict = verdictOf(wholeAnswer(m, last));
  if (verdict === "PASS") return true;
  const note = `${NOT_PASSED[verdict]}, so the work is not in your folder yet. Nothing in your folder was changed. Read the report, then bring the work in anyway, or stop this Mission and make a new plan.`;
  m.setMission(mission, { state: "waiting_for_user", copy: { ...mission.copy!, state: "held", note } }, "mission.waiting_for_user", `Mission ${mission.id}: ${note}`);
  return false;
}
/** The owner's Try again brings the work in: noted for exactly this check, and only when it was no PASS. */
export function decidedNow(m: MissionManager, mission: Mission, steps: MissionStep[]): Pick<Mission, "studioPlan"> {
  const last = steps.at(-1);
  return mission.studioPlan && last && verdictOf(wholeAnswer(m, last)) !== "PASS" ? { studioPlan: { ...mission.studioPlan, decided: last.id } } : {};
}
/** For the result line and the page: what Quality said, and whether another AI than the builder said it. */
export function studioResult(m: MissionManager, mission: Mission, steps: MissionStep[]) {
  if (!mission.studioPlan) return null;
  const last = steps.at(-1), verdict = last?.role === "Quality" && last.state === "completed" ? verdictOf(wholeAnswer(m, last)) : null;
  const by = (step: MissionStep | undefined) => step?.accounting.provider ?? null, sameAi = !!by(last) && (last!.preferences.independentOf ?? []).some((id) => by(steps.find((step) => step.id === id)) === by(last));
  return { kind: mission.studioPlan.kind, verdict, sameAi, decided: !!last && mission.studioPlan.decided === last.id };
}
export function studioWords(m: MissionManager, mission: Mission, steps: MissionStep[]): string {
  const result = studioResult(m, mission, steps);
  if (!result) return "";
  const said = result.verdict === "PASS" ? "Quality's result is PASS." : `${NOT_PASSED[result.verdict ?? "NONE"]}. ${result.decided ? "You brought the work in anyway." : "The work is in your folder, because no private copy could be made."}`;
  return `${said}${result.sameAi ? " The same AI built and checked it, because no other one was free." : ""} `;
}
