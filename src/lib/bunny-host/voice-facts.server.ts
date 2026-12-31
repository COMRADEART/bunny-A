import type { MissionState } from "../bunny-missions/types.ts";

/**
 * T12 RES-02: whether a Mission state is still open (not finished). Typed over the whole MissionState union, so a state added
 * later fails to compile until it is classified here, and it can never silently drop out of the voice stop pool.
 */
const MISSION_STATE_OPEN: Record<MissionState, boolean> = {
  draft: true,
  planning: true,
  waiting_for_approval: true,
  ready: true,
  running: true,
  waiting_for_user: true,
  verifying: true,
  completed: false,
  failed: false,
  stopped: false,
};
/** T12 RES-02: every Mission state that is not finished (completed, failed and stopped are finished). */
export const VOICE_UNFINISHED_MISSION_STATES = (Object.keys(MISSION_STATE_OPEN) as MissionState[]).filter((state) => MISSION_STATE_OPEN[state]);
/** T12 RES-02: a canonical Mission as the voice port reads it. Steps are not needed for a stop pool or a state check. */
export function voiceMissionFact(mission: { id: string; title: string; state: string; updatedAt: number; origin?: string }) {
  return { id: mission.id, title: mission.title, status: mission.state, updatedAt: mission.updatedAt, origin: mission.origin, steps: [] };
}
