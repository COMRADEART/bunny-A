import { canTransition } from "../orch/machine.ts";
import type { OrchTask } from "../orch/types.ts";
import { CommandRefusedError } from "./failure.server.ts";

/** HTTP validates the envelope and owns the operation ledger. All callers share one stop per task. */
export class TaskStops {
  private readonly pending = new Map<string, Promise<unknown>>();

  async run<T>(task: OrchTask, stopping: boolean, terminate: () => Promise<T>) {
    if (!canTransition(task.state, "stopped"))
      throw new CommandRefusedError("Task has already ended.");
    if (stopping || this.pending.has(task.id))
      throw new CommandRefusedError("Stop already in progress.");
    const running = terminate();
    this.pending.set(task.id, running);
    try {
      return await running;
    } finally {
      this.pending.delete(task.id);
    }
  }

  async settle() {
    await Promise.allSettled([...this.pending.values()]);
  }
}

export function stopTaskCommand<T>(
  data: Record<string, unknown>,
  text: (value: unknown, limit: number) => string,
  manager: { stop(id: string): Promise<T> },
) {
  return manager.stop(text(data.id, 200));
}
