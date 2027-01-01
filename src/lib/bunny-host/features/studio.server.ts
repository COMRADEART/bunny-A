import { kindOf, resetSkill, saveSkill, studioCheck, studioResult, studioSkills, studioSteps, STUDIO_AGENTS, wholeAnswer } from "../../bunny-missions/studio.server.ts";
import { copyProject } from "../../bunny-missions/private-copy.server.ts";
import { WorkstationRequiredError } from "../device-authority.server.ts";
import { CommandRefusedError } from "../failure.server.ts";
import type { Commands, Host } from "./host.server.ts";

/** The end stays: there the result is. */
const shorter = (text: string, most = 200_000) => (text.length > most ? `${text.slice(0, most / 2)}\n[… ${text.length - most} characters left out here …]\n${text.slice(-most / 2)}` : text);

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
      const project = host.db.projects().find((one) => one.id === projectId);
      if (!project) throw new CommandRefusedError("Bunny does not know this project any more. Choose another one.");
      const kind = call.data.kind === "game" || call.data.kind === "software" ? call.data.kind : kindOf(goal);
      const check = plainly(() => studioCheck(project.path, String(call.data.check ?? "")));
      const taken = host.missions.store.missions(500).flatMap((one) => (one.studioPlan && one.root === project.path ? [one.studioPlan.folder] : []));
      const { folder, steps } = plainly(() => studioSteps(host.dataDirectory, goal, kind, project.path, check, taken));
      call.extra = { mission: host.missions.create({ objective: goal, title: `Studio: ${goal}`.slice(0, 80), mode: "deep", projectId, origin: "workstation", steps, check, studioPlan: { kind, steps, folder } }), data: { kind, check } };
    },
    "studio.report": (call) => {
      local(call);
      const id = String(call.data.id ?? ""), { mission, steps } = plainly(() => ({ mission: host.missions.mission(id), steps: host.missions.store.steps(id) }));
      if (!mission.studioPlan) throw new CommandRefusedError("This Mission is not from the studio.");
      const checks = steps.filter((step) => step.role === "Quality" && step.state === "completed"), reports = checks.map((step) => shorter(wholeAnswer(host.missions, step)));
      const titles = checks.map((step) => ((step.preferences.independentOf?.length ?? 0) > 1 ? "Final check" : "Test report")); // only the final one looks at two agents' work
      call.extra = { data: { reports, titles, result: studioResult(host.missions, mission, steps), work: ["working", "held"].includes(mission.copy?.state ?? "") ? copyProject(host.dataDirectory, id) : null } };
    },
  };
  return { commands };
}
