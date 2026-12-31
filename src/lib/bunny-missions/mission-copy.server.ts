import { lstatSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { isRemoteEnvelope } from "./authorization.server.ts";
import type { MissionManager } from "./manager.server.ts";
import { CommandRefusedError } from "../bunny-host/failure.server.ts";
import { canonical, within } from "./paths.server.ts";
import { arrivedBefore, bringBack, copyHome, copyProject, CopyHeld, dropCopy, makeCopy, sweepCopies, thaw, type Returned } from "./private-copy.server.ts";
import { STEP_DONE } from "./machine.ts";
import type { AuthorizationEnvelope, Mission, MissionStep } from "./types.ts";

/** How long the work of a Mission that did not end well, or that left something behind, can still be fetched. */
export const COPY_DAYS = 7;
const making = new Map<string, Promise<void>>();
/** No copy could be made, or its work is already back. */
const SPENT: (NonNullable<Mission["copy"]>["state"] | undefined)[] = ["none", "returned"];

/** Steps that need the owner's repository itself, or name a place in the owner's folder, cannot work in a copy. */
function needsOwnFolder(step: MissionStep, root: string): boolean {
  if (step.scope.isolation === "worktree") return true;
  const { executor } = step;
  if (JSON.stringify([executor.kind === "model" ? null : executor.params, step.verification]).includes(JSON.stringify(root).slice(1, -1))) return true;
  if (executor.kind === "skill") return executor.skillId === "git.worktree";
  if (executor.kind !== "capability") return false;
  return ["git.commit", "git.merge", "git.worktree_add", "git.worktree_remove"].includes(executor.action)
    || (executor.action === "terminal.exec" && /^(git|gh)$/.test(basename(String(executor.params.command ?? ""))));
}

/** The parent works in a private copy now, and this worker was approved for the owner's folder before that. */
export const besideTheCopy = (m: MissionManager, parentId: string, childId: string) => {
  if (m.store.mission(parentId).copy?.state === "none") return false; // none could be made, so both work in the owner's folder
  const roots = (id: string) => { const envelope = m.store.mission(id).authorizationId; return envelope ? m.store.authorization(envelope)?.projectRoots ?? null : null; };
  const copy = copyProject(m.dataDirectory, parentId), theirs = roots(childId);
  return !!theirs && !theirs.includes(copy) && !!roots(parentId)?.includes(copy) && m.store.mission(parentId).root === m.store.mission(childId).root;
};

/** The folders of the copies this Mission is approved for. None: then it works in the owner's folder, as before. */
export function copyRoots(m: MissionManager, mission: Mission, steps: MissionStep[], remote: boolean): string[] {
  const parent = m.missionParent?.(mission.id), above = parent ? m.store.mission(parent) : null;
  const theirs = above?.authorizationId ? m.store.authorization(above.authorizationId) : null, shared = parent ? copyProject(m.dataDirectory, parent) : "";
  // A worker shares the copy of the Mission it works for, so that both see the same files. It joins before that work is on its way back, or not at all.
  const same = above?.root === mission.root;
  if (above && same && theirs?.projectRoots.includes(shared) && above.copy?.state === "returned") throw new CommandRefusedError(`${LATE} Start a new Mission for more.`);
  if (above && same && theirs?.projectRoots.includes(shared) && !SPENT.includes(above.copy?.state)) return [shared];
  // Approved now, it would check the owner's old files, and call the work of its Mission verified.
  if (above && same && ["draft", "planning", "waiting_for_approval"].includes(above.state) && copyRoots(m, above, m.store.steps(above.id), remote).length) throw new CommandRefusedError("Start the Mission first. This worker shares its private copy, which is made then.");
  if (mission.copy) return SPENT.includes(mission.copy.state) ? [] : [copyProject(m.dataDirectory, mission.id)];
  if (process.platform !== "darwin" || remote || mission.team || m.agentic.forMission(mission.id)) return [];
  if (!steps.some((step) => step.executor.kind === "model" && step.scope.access === "write") || steps.some((step) => needsOwnFolder(step, mission.root))) return [];
  try { if (!statSync(mission.root).isDirectory() || within(mission.root, m.dataDirectory)) return []; } catch { return []; }
  return [copyProject(m.dataDirectory, mission.id)];
}

const ownerOf = (m: MissionManager, mission: Mission, envelope: AuthorizationEnvelope): Mission | null => {
  if (isRemoteEnvelope(envelope)) return null;
  const id = [mission.id, m.missionParent?.(mission.id)].find((one) => one && envelope.projectRoots.includes(copyProject(m.dataDirectory, one)));
  return id ? m.store.mission(id) : null;
};

export const LATE = "This work is already on its way into your folder.";
/** From the first file that arrives, the copy takes no more work. */
export const workOnItsWay = (m: MissionManager, mission: Mission) => m.arriving.has(mission.id) || mission.copy?.state === "returned";

/** Where the steps of this Mission work: made on first use. `wait` while other work holds the owner's folder. */
export async function workplace(m: MissionManager, mission: Mission, envelope: AuthorizationEnvelope): Promise<{ folder: string } | { wait: true } | { gone: string }> {
  let owner = ownerOf(m, mission, envelope);
  // Approved for the copy of the Mission it works for, so never for the owner's folder in its place.
  if (owner && owner.id !== mission.id && workOnItsWay(m, owner)) return { gone: `${LATE} Start a new Mission for more.` };
  if (!owner || SPENT.includes(owner.copy?.state)) return { folder: mission.root };
  const id = owner.id;
  if (!owner.copy) {
    if (!making.has(id)) {
      const lock = m.workspace.acquire(id, `copy:${id}`, mission.root, "shared");
      if (!lock.ok) return { wait: true };
      making.set(id, makeCopy(m.dataDirectory, id, mission.root).catch(() => makeCopy(m.dataDirectory, id, mission.root)).then(
        ({ base }) => { m.setMission(m.store.mission(id), { copy: { state: "working", base, note: null } }, "mission.copy_made", `Agents work in a private copy of ${mission.root}. Your folder changes when the work is finished and checked.`); },
        (error: Error) => { m.setMission(m.store.mission(id), { copy: { state: "none", base: "", note: "No private copy could be made, so agents worked in your folder itself." } }, "mission.copy_not_made", `No private copy could be made (${error.message.slice(0, 300)}), so agents work in ${mission.root} itself.`); },
      ).finally(() => { m.workspace.release(`copy:${id}`); making.delete(id); }));
    }
    await making.get(id);
    owner = m.store.mission(id);
    if (owner.copy?.state === "none") return { folder: mission.root };
  }
  // Out of reach while its files are on their way to the owner's folder.
  if (m.returning.has(id)) return { wait: true };
  const folder = copyProject(m.dataDirectory, id);
  thaw(m.dataDirectory, id);
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return { gone: "The private copy with the work so far is gone. Start the Mission again." };
  return { folder: join(canonical(copyHome(m.dataDirectory, id)), "project") };
}

const many = (count: number) => `${count} file${count === 1 ? "" : "s"}`;
const names = (paths: string[], most = 8) => paths.slice(0, most).join(", ") + (paths.length > most ? ` and ${paths.length - most} more` : "");
export function returnedWords(back: Returned, folder: string): string {
  const all = back.changed.length + back.removed.length;
  return [
    all ? `Brought ${many(all)} into your folder: ${names([...back.changed, ...back.removed.map((path) => `${path} (removed)`)])}. Nothing was committed.` : "No file in your folder needed a change.",
    back.merged.length ? `Merged with your own changes: ${names(back.merged)}.` : "",
    back.runsLater.length ? `Look at these first, because they run or steer programs later: ${names(back.runsLater, 20)}.` : "",
    back.left.length ? `Not brought back, because the project's .gitignore leaves them out: ${names(back.left)}. They stay in ${folder} for ${COPY_DAYS} days.` : "",
  ].filter(Boolean).join(" ");
}

/** True when nothing is left to bring back. Otherwise it is brought back now, and the Mission completes after that. */
export function returned(m: MissionManager, mission: Mission): boolean {
  if (mission.copy?.state !== "working" && mission.copy?.state !== "held") return true;
  if (m.returning.has(mission.id)) return false;
  m.returning.add(mission.id);
  m.tasks.containment.background({ subsystem: "missions", missionId: mission.id }, () => giveBack(m, mission.id).finally(() => {
    m.returning.delete(mission.id);
    for (const one of [...m.workspaceWaits]) if (one !== mission.id) m.schedule(one);
    if (m.closed || m.stopping.has(mission.id) || m.workspaceWaits.has(mission.id)) return;
    // It gave way to a worker: say so, or go on when that has ended already.
    const now = m.store.mission(mission.id);
    if (now.state === "running" && now.copy?.state !== "returned" && !m.holdForWorkers(now)) m.schedule(now.id);
  }), (error) => m.containMission(mission.id, error));
  return false;
}

async function giveBack(m: MissionManager, id: string) {
  const mission = m.store.mission(id), folder = copyProject(m.dataDirectory, id), lock = m.workspace.acquire(id, `copy:${id}`, mission.root, "exclusive");
  if (!lock.ok) { m.workspaceWaits.add(id); return; } // woken when that work ends
  const live = () => !m.closed && !m.stopping.has(id) && m.store.mission(id).state === "running" && !m.missionDelegated?.(id).open; // a worker that came meanwhile first finishes in the copy
  let gaveWay = false, over = () => {}; const arriving = new Promise<void>((done) => (over = done));
  try {
    let back: Returned;
    try {
      if (mission.projectId && m.tasks.projects.forExecution(mission.projectId).path !== mission.root) throw new CopyHeld("the project is now in another folder");
      // From the first file on, Stop and the end of Bunny wait until all have arrived.
      back = await bringBack(m.dataDirectory, id, mission.root, mission.copy!.base, () => { if (!live()) { gaveWay = true; throw new CopyHeld("the Mission was stopped or got a new worker"); } m.arriving.set(id, arriving); });
    } catch (error) {
      if (gaveWay || (!m.arriving.has(id) && !live())) return;
      const arrived = arrivedBefore(error), why = error instanceof Error ? error.message : String(error);
      const note = `The work is done but ${arrived ? "only a part of it is" : "not"} in your folder${arrived ? "" : " yet"}: ${why}. ${arrived ? `${many(arrived)} arrived; the others were left as they are.` : "Nothing in your folder was changed."} The work is in ${folder}. Make these files the same in both places, or remove them there, then choose Try again.`;
      m.setMission(m.store.mission(id), { state: "waiting_for_user", copy: { ...mission.copy!, state: "held", note } }, "mission.waiting_for_user", `Mission ${id}: ${note}`);
      return;
    }
    const all = [...back.changed, ...back.removed];
    if (all.length > 8) await m.artifacts.create({ missionId: id, stepId: null, type: "text", title: "Files brought back", mediaType: "text/plain", provenance: "bunny:private-copy", verification: "verified",
      inline: [["Run or steer programs later", back.runsLater], ["Changed or new", back.changed], ["Removed", back.removed], ["Merged with your changes", back.merged], ["Left in the copy", back.left]].map(([title, paths]) => `${title as string}: ${paths!.length}\n${(paths as string[]).join("\n")}`).join("\n\n") });
    const note = returnedWords(back, folder) + (all.length > 8 ? ' The result "Files brought back" has the whole list.' : "");
    for (const artifact of m.store.artifacts(id)) if (artifact.location.kind === "file" && within(folder, artifact.location.path)) {
      const row = m.store.artifact(artifact.id);
      m.store.saveArtifact({ ...row.artifact, location: { ...artifact.location, path: join(mission.root, relative(canonical(folder), canonical(artifact.location.path))) } }, row.body);
    }
    const current = m.setMission(m.store.mission(id), { copy: { ...mission.copy!, state: "returned", note } }, "mission.copy_returned", note);
    if (current.state === "running" && !m.holdForWorkers(current)) m.completeMission(current, m.store.steps(id));
    // The work is safe by now; what cannot be cleaned up stays for the next start.
    if (!back.left.length) void dropCopy(m.dataDirectory, id).catch(() => undefined);
  } finally { m.workspace.release(`copy:${id}`); m.arriving.delete(id); over(); }
}

/** The owner chose Retry, and only the way back is missing. */
export const onlyReturnIsLeft = (mission: Mission, steps: MissionStep[]) => (mission.copy?.state === "held" || mission.copy?.state === "working") && steps.length > 0 && steps.every((step) => STEP_DONE.includes(step.state));

/** Said when a Mission ends without its work: where it is. */
export const unfinishedWork = (m: MissionManager, mission: Mission) => mission.copy?.state === "working" || mission.copy?.state === "held" ? ` Your folder was not changed; the work so far stays in ${copyProject(m.dataDirectory, mission.id)} for ${COPY_DAYS} days.` : "";

export function sweepMissionCopies(m: MissionManager) {
  void sweepCopies(m.dataDirectory, (id) => {
    if (m.closed) return true;
    try { const { finishedAt } = m.store.mission(id); return finishedAt === null || Date.now() - finishedAt < COPY_DAYS * 86_400_000; }
    catch (error) { return !(error instanceof Error && error.message === "Unknown mission."); } // not to be read is not the same as gone
  });
}
/** The work of a studio Mission lies in its private copy, so repeating a step that was cut off can harm nothing of the owner's. */
export const inStudioCopy = (mission: Mission) => !!mission.studioPlan && (mission.copy?.state === "working" || mission.copy?.state === "held");
