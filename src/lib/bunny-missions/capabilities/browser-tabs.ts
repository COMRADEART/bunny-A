/** Which tab a step of a Mission works in. Steps that run beside each other never share one unless the plan leads them there. */
export type PlanStep = { id: string; dependsOn: string[]; done: boolean };

/** Every step this one waits for, the nearest first. */
export function before(plan: readonly PlanStep[], stepId: string): string[] {
  const byId = new Map(plan.map((step) => [step.id, step])), found = new Set<string>();
  let level = [stepId];
  while (level.length) {
    // The last named one first: a plan names its steps in order.
    level = level.flatMap((id) => [...(byId.get(id)?.dependsOn ?? [])].reverse()).filter((id) => id !== stepId && !found.has(id));
    level.forEach((id) => found.add(id));
  }
  return [...found];
}

/** Whether another step, not one after this, still counts on a page that these steps used. */
export function stillNeeded(plan: readonly PlanStep[], users: ReadonlySet<string>, stepId: string): boolean {
  return plan.some((step) => {
    if (step.done || step.id === stepId) return false;
    const earlier = before(plan, step.id);
    return !earlier.includes(stepId) && (users.has(step.id) || earlier.some((id) => users.has(id)));
  });
}
