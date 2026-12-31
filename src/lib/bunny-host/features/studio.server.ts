import { kindOf, resetSkill, saveSkill, studioSkills, studioSteps, STUDIO_AGENTS } from "../../bunny-missions/studio.server.ts";
import { WorkstationRequiredError } from "../device-authority.server.ts";
import { CommandRefusedError } from "../failure.server.ts";
import type { Commands, Host } from "./host.server.ts";

/** The studio: a goal becomes a plan for Lead, Game, Software and Quality. The plan waits for the owner like every Mission. */
export function studioFeature(host: Host) {
  const local = (call: { local: boolean }) => { if (!call.local) throw new WorkstationRequiredError("The studio is led from the computer."); };
  const plainly = <T>(work: () => T): T => { try { return work(); } catch (error) { throw error instanceof CommandRefusedError ? error : new CommandRefusedError(error instanceof Error ? error.message : "The studio could not do that."); } };
  const listed = () => ({ data: { agents: STUDIO_AGENTS, skills: studioSkills(host.dataDirectory) } });
  const commands: Commands = {
    "studio.skills": (call) => { local(call); call.extra = listed(); },
    "studio.skill.save": (call) => { local(call); plainly(() => saveSkill(host.dataDirectory, String(call.data.id ?? ""), String(call.data.text ?? ""))); call.extra = listed(); },
    "studio.skill.reset": (call) => { local(call); plainly(() => resetSkill(host.dataDirectory, String(call.data.id ?? ""))); call.extra = listed(); },
    "studio.plan": (call) => {
      local(call);
      const goal = String(call.data.goal ?? "").trim(), projectId = typeof call.data.projectId === "string" ? call.data.projectId : "";
      if (!projectId) throw new CommandRefusedError("Choose the project folder the studio works in.");
      const kind = call.data.kind === "game" || call.data.kind === "software" ? call.data.kind : kindOf(goal);
      const steps = plainly(() => studioSteps(host.dataDirectory, goal, kind));
      call.extra = { mission: host.missions.create({ objective: goal, title: `Studio: ${goal}`.slice(0, 80), mode: "deep", projectId, origin: "workstation", steps }), data: { kind } };
    },
  };
  return { commands };
}
