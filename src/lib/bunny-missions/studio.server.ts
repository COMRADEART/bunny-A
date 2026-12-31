import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The studio: four agents and their skills. A skill is a text file with the steps of one kind of work, what must come out
 * and how to check it. A plan is an ordinary Mission: the owner approves it, agents work in a private copy, and another
 * agent than the one that built something looks at it. Nothing here can do more than the Mission is approved for.
 */
export const STUDIO_AGENTS = ["Lead", "Game", "Software", "Quality"] as const;
export type StudioAgent = (typeof STUDIO_AGENTS)[number];
export type StudioSkill = { id: string; name: string; agent: StudioAgent; access: "read" | "write"; does: string; text: string; /** The owner changed it. */ own: boolean };
export type StudioKind = "game" | "software";

const SHIPPED = fileURLToPath(new URL("./studio-skills/", import.meta.url));
export const SKILL_IDS = ["brief", "game-design", "web-game", "software-design", "build", "test", "fix", "final-check"] as const;
/** Fits into a step together with the goal. */
export const SKILL_CHARS = 4000, GOAL_CHARS = 2000;

type Part = { skill: (typeof SKILL_IDS)[number]; after: number[]; /** Checked by Bunny itself, with the project's tests. */ tests?: boolean; /** Another AI than the one of these steps, when there is one. */ unlike?: number[] };
const RECIPES: Record<StudioKind, Part[]> = {
  game: [{ skill: "brief", after: [] }, { skill: "game-design", after: [0] }, { skill: "web-game", after: [0, 1], tests: true }, { skill: "test", after: [2], unlike: [2] }, { skill: "fix", after: [2, 3], tests: true }, { skill: "final-check", after: [3, 4], unlike: [2, 4] }],
  software: [{ skill: "brief", after: [] }, { skill: "software-design", after: [0] }, { skill: "build", after: [0, 1], tests: true }, { skill: "test", after: [2], unlike: [2] }, { skill: "fix", after: [2, 3], tests: true }, { skill: "final-check", after: [3, 4], unlike: [2, 4] }],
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

const known = (id: string) => { if (!(SKILL_IDS as readonly string[]).includes(id)) throw new Error("There is no such skill."); return id; };
const shipped = (id: string) => readFileSync(join(SHIPPED, `${known(id)}.md`), "utf8");
const place = (data: string, id: string) => join(data, "studio-skills", `${known(id)}.md`);

export function studioSkill(data: string, id: string): StudioSkill {
  const own = place(data, id), first = readSkill(id, shipped(id));
  if (!existsSync(own)) return first;
  const mine = readSkill(id, readFileSync(own, "utf8"), true);
  return { ...mine, agent: first.agent, access: first.access };
}
/** All skills with their whole file, for the owner to read and change. */
export const studioSkills = (data: string) => SKILL_IDS.map((id) => {
  const file = existsSync(place(data, id)) ? readFileSync(place(data, id), "utf8") : shipped(id);
  try { return { ...studioSkill(data, id), file, problem: null }; } catch (error) { return { ...readSkill(id, shipped(id)), own: true, file, problem: error instanceof Error ? error.message : "It cannot be read." }; }
});
export function saveSkill(data: string, id: string, text: string) {
  const mine = readSkill(id, text, true), first = readSkill(known(id), shipped(id));
  if (mine.agent !== first.agent || mine.access !== first.access) throw new Error(`This skill belongs to ${first.agent} and may ${first.access === "read" ? "only read" : "change files"}. That stays as it is.`);
  const at = place(data, id); mkdirSync(join(data, "studio-skills"), { recursive: true, mode: 0o700 });
  writeFileSync(`${at}.new`, text, { mode: 0o600 }); renameSync(`${at}.new`, at);
}
export const resetSkill = (data: string, id: string) => rmSync(place(data, id), { force: true });

export const kindOf = (goal: string): StudioKind => (/\b(video ?)?games?\b|\b(platformer|puzzle|arcade|shooter|roguelike)\b/i.test(goal) ? "game" : "software");

/** The steps of a Mission for this goal, as `mission.create` takes them. */
export function studioSteps(data: string, goal: string, kind: StudioKind): Record<string, unknown>[] {
  if (!goal.trim() || goal.length > GOAL_CHARS) throw new Error(`Say what to make, in at most ${GOAL_CHARS.toLocaleString("en-US")} characters.`);
  return RECIPES[kind].map((part) => {
    const skill = studioSkill(data, part.skill);
    return {
      role: skill.agent, access: skill.access, dependsOn: part.after, ...(part.unlike ? { independentOf: part.unlike } : {}),
      objective: `${skill.name} for: ${goal.trim()}\n\nWork by this skill:\n${skill.text}`,
      ...(part.tests ? { verification: [{ kind: "command", command: "npm", args: ["test"], expectExit: 0 }] } : {}),
    };
  });
}
