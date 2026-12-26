/** Rows shared by the pages of the shell in premium.tsx: one Task, and the Notifications page. */
import { ArrowRight, Bell, ChevronRight } from "lucide-react";
import { liveProviders, useIsland } from "@/store/use-island";
import type { OrchTask } from "@/lib/orch/types";
import { Empty, NAMES, ProviderMark, TaskBadge, PageHeading } from "./ui";
import { elapsed, isActive } from "./ui-model";
import { openTask } from "./task";
import { isPrivateEvent } from "./motion-model";

export function TaskRow({ task, now }: { task: OrchTask; now: number }) {
  return (
    <button className="task-row" onClick={() => openTask(task.id)}>
      <ProviderMark
        provider={liveProviders(useIsland.getState()).find((p) => p.id === task.provider)!}
      />
      <span className="task-row-text">
        <strong>{task.title}</strong>
        <small>
          {NAMES[task.provider]} ·{" "}
          {isActive(task)
            ? ((task.latestEvent && isPrivateEvent(task.latestEvent.type)
                ? "Working…"
                : task.latestEvent?.label) ??
              (task.state === "waiting_for_approval" ? "Awaiting your approval" : "Working…"))
            : task.verification?.passed
              ? "Independently verified"
              : task.state === "completed"
                ? "Result ready"
                : task.state === "failed"
                  ? "View error details"
                  : "Stopped by Host"}
        </small>
      </span>
      <TaskBadge state={task.state} />
      <time>{elapsed(task, now)}</time>
      <ChevronRight size={16} />
    </button>
  );
}
export function Notifications({ now }: { now: number }) {
  const store = useIsland();
  const events = store.events
    .filter((e) =>
      [
        "thermal.warning",
        "task.completed",
        "task.failed",
        "approval.required",
        "agent.waiting_for_input",
        "agent.waiting_for_approval",
      ].includes(e.type),
    )
    .slice(-30)
    .reverse();
  return (
    <>
      <PageHeading title="Notifications" detail="Approvals, finished work and warnings from your Host." />
      <div className="notification-list">
        {events.length ? (
          events.map((e) => {
            const task = store.tasks.find((t) => t.id === e.taskId);
            return (
              <article className="notification-card glass" key={e.sequence}>
                <header>
                  <Bell size={16} />
                  <strong>
                    {e.type === "approval.required"
                      ? `${task ? NAMES[task.provider] : "Agent"} needs approval`
                      : e.type === "task.completed"
                        ? "Task completed"
                        : e.type === "thermal.warning"
                          ? "Thermal warning"
                          : e.type === "task.failed"
                            ? "Task failed"
                            : "Your attention is needed"}
                  </strong>
                  <time>
                    {new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                  </time>
                </header>
                <p>{task?.title ?? e.detail}</p>
                {task ? (
                  <>
                    <p className="caption">{elapsed(task, now)}</p>
                    <button
                      className="btn secondary"
                      onClick={() =>
                        task.state === "waiting_for_approval"
                          ? store.openDecision(task.id)
                          : openTask(task.id)
                      }
                    >
                      {task.state === "waiting_for_approval" ? "Review & approve" : "Open task"}
                      <ArrowRight size={14} />
                    </button>
                  </>
                ) : (
                  <button className="btn secondary" onClick={() => store.setSheet("system")}>
                    View system
                  </button>
                )}
              </article>
            );
          })
        ) : (
          <Empty
            title="Nothing needs your attention."
            detail="Live approval, completion, and thermal events appear here."
          />
        )}
      </div>
    </>
  );
}
