import { Check, Circle, ShieldCheck, Square, X } from "lucide-react";
import { useIsland } from "@/store/use-island";
import { workTrail } from "@/lib/bunny-host/work-lifecycle";
import type { PublicActivity } from "@/lib/bunny-host/presentation";

export function WorkEvidence({ missionId }: { missionId: string }) {
  const row = useIsland().workHistory.find(
    (item) => item.kind === "mission" && item.id === missionId,
  );
  const text = row?.outcome ?? row?.review;
  return text ? (
    <span
      className="caption"
      style={{ display: "block", whiteSpace: "pre-line", overflowWrap: "anywhere" }}
    >
      {text}
    </span>
  ) : null;
}

export function EngineHistory() {
  const rows = useIsland().workHistory.filter(
    (row) => row.kind !== "task" && row.kind !== "mission",
  );
  if (!rows.length) return null;
  const names = {
    ptask: "Connected task",
    skydive: "Model briefing",
    occurrence: "Scheduled run",
    noca: "NOCA",
  };
  return (
    <details className="work-history">
      <summary>Other work · {rows.length}</summary>
      {rows.map((row) => (
        <p className="caption" key={row.kind + ":" + row.id}>
          <strong>
            {Object.hasOwn(names, row.kind) ? names[row.kind as keyof typeof names] : row.kind}
          </strong>
          {" · "}
          <span title={row.id}>{row.id.slice(0, 12)}</span>
          {" · "}
          {workTrail(row)}
        </p>
      ))}
    </details>
  );
}

export function ActivityTimeline({
  taskId,
  missionId,
  limit = 12,
}: {
  taskId?: string;
  missionId?: string;
  limit?: number;
}) {
  const store = useIsland();
  const work = store.workHistory.find((row) =>
    taskId
      ? row.kind === "task" && row.id === taskId
      : row.kind === "mission" && row.id === missionId,
  );
  const activities = store.activities
    .filter(
      (item) => (!taskId || item.taskId === taskId) && (!missionId || item.missionId === missionId),
    )
    .slice(-limit)
    .reverse();
  return (
    <section className="safe-activity" aria-label="Host activity">
      <div className="section-heading">
        <h3 className="eyebrow">Activity</h3>
        <span className="caption">From the Host</span>
      </div>
      {missionId && <WorkEvidence missionId={missionId} />}
      {work && (
        <details className="work-history">
          <summary>
            <strong>{work.label}</strong> · Recent history
          </summary>
          <p className="caption">{workTrail(work)}</p>
          {work.timeline.map((entry) => (
            <p className="caption" key={entry.sequence}>
              {new Date(entry.at).toLocaleString()} · {entry.label}
            </p>
          ))}
        </details>
      )}
      {store.syncStatus ? (
        <p className="activity-resync caption" role="status">
          {store.syncStatus}
        </p>
      ) : null}
      {activities.length ? (
        <ol className="activity-timeline">
          {activities.map((item) => (
            <ActivityRow key={item.id} item={item} />
          ))}
        </ol>
      ) : (
        <p className="caption">No recent activity retained.</p>
      )}
    </section>
  );
}
export function ActivityRow({ item }: { item: PublicActivity }) {
  const Icon =
    item.state === "Verified"
      ? ShieldCheck
      : ["Succeeded", "Completed"].includes(item.state)
        ? Check
        : ["Failed", "Denied", "Unknown effect"].includes(item.state)
          ? X
          : ["Stopped", "Interrupted"].includes(item.state)
            ? Square
            : Circle;
  return (
    <li data-activity-id={item.id} data-activity-state={item.state}>
      <time>
        {new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
      </time>
      <Icon size={13} className="activity-state-icon" aria-hidden="true" />
      <div>
        <strong>{item.title}</strong>
        <span className="activity-outcome">{item.state}</span>
        <p>{item.detail}</p>
      </div>
    </li>
  );
}
