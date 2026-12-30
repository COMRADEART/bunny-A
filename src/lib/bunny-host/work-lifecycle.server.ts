import type { HostSnapshot } from "./contracts.ts";
import type { DatabaseSync } from "node:sqlite";
import type { MissionState, MissionView } from "../bunny-missions/types.ts";
import type { OrchTask, TaskState } from "../orch/types.ts";
import { taskInterrupted } from "./presentation.ts";
import type { WorkLabel, WorkRecord } from "./work-lifecycle.ts";

const states: Record<MissionState | TaskState, WorkLabel> = {
  draft: "Proposed",
  planning: "Proposed",
  ready: "Proposed",
  queued: "Proposed",
  routing: "Proposed",
  waiting_for_approval: "Waiting for approval",
  waiting_for_agent_approval: "Waiting for approval",
  launching: "Running",
  running: "Running",
  verifying: "Checking",
  waiting_for_input: "Needs review",
  waiting_for_user: "Needs review",
  paused: "Needs review",
  completed: "Completed",
  stopped: "Stopped",
  failed: "Failed",
};

function state(key: MissionState | TaskState): WorkLabel {
  return Object.hasOwn(states, key) ? states[key] : "Needs review";
}

export function missionLabel(mission: MissionView): WorkLabel {
  if (
    mission.steps.some(
      (step) =>
        step.reconciliation?.required ||
        step.stoppedWrite === "Write unconfirmed" ||
        step.stoppedWrite === "File differs",
    ) ||
    (mission.state === "stopped" && mission.failure?.detail.includes("Cleanup needs attention"))
  )
    return "Needs review";
  if (
    ["running", "waiting_for_user"].includes(mission.state) &&
    mission.requests.some((request) => request.resolvedAt == null)
  )
    return "Waiting for approval";
  return state(mission.state);
}

export function taskLabel(task: OrchTask): WorkLabel {
  if (
    task.reconciliation?.required ||
    (task.stopCleanup && task.stopCleanup.status !== "complete") ||
    taskInterrupted(task)
  )
    return "Needs review";
  return state(task.state);
}

// Only Host-level transitions count. A provider, child step or capability finishing
// cannot establish that the entire task or mission completed.
const transitions: Record<"mission" | "task", Record<string, WorkLabel>> = {
  mission: {
    "mission.created": "Proposed",
    "mission.planning": "Proposed",
    "mission.approval_required": "Waiting for approval",
    "mission.permission_required": "Waiting for approval",
    "mission.started": "Running",
    "mission.resumed": "Running",
    "mission.verifying": "Checking",
    "mission.completed": "Completed",
    "mission.failed": "Failed",
    "mission.stopped": "Stopped",
    "mission.waiting_for_user": "Needs review",
  },
  task: {
    "task.created": "Proposed",
    "approval.required": "Waiting for approval",
    "agent.waiting_for_approval": "Waiting for approval",
    "agent.waiting_for_input": "Needs review",
    "executor.starting": "Running",
    "task.agent_execution_started": "Running",
    "task.running": "Running",
    "agent.verifying": "Checking",
    "task.uncertain": "Needs review",
    "task.completed": "Completed",
    "task.failed": "Failed",
    "task.stopped": "Stopped",
  },
};

// Some engines persist their current state but do not publish individual journal entries.
// Remember only observed changes, never prompts, paths or outputs. Keep history bounded by
// both the engine's own snapshot window and the same 16-transition limit as the journal.
function observedHistory(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS work_observations (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL,
    at INTEGER NOT NULL, label TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS work_observations_item ON work_observations(kind, id, sequence)`);
  const insert = db.prepare("INSERT INTO work_observations(kind,id,at,label) VALUES(?,?,?,?)");
  const trim = db.prepare("DELETE FROM work_observations WHERE kind=? AND id=? AND sequence<=?");
  const history = new Map<string, WorkRecord["timeline"]>();
  for (const entry of db.prepare("SELECT * FROM work_observations ORDER BY sequence").iterate()) {
    const key = JSON.stringify([entry.kind, entry.id]);
    const items = history.get(key) ?? [];
    items.push({
      sequence: Number(entry.sequence),
      at: Number(entry.at),
      label: entry.label as WorkLabel,
    });
    history.set(key, items);
  }
  return (rows: WorkRecord[]) => {
    const retired = new Set(history.keys());
    for (const row of rows) {
      const key = JSON.stringify([row.kind, row.id]);
      retired.delete(key);
      const items = history.get(key) ?? [];
      const current = row.timeline.at(-1);
      if (current && current.label !== items.at(-1)?.label) {
        const { lastInsertRowid } = insert.run(row.kind, row.id, current.at, current.label);
        items.push({ ...current, sequence: Number(lastInsertRowid) });
        history.set(key, items);
        if (items.length > 16) {
          trim.run(row.kind, row.id, items[items.length - 17]!.sequence);
          items.splice(0, items.length - 16);
        }
      }
      row.timeline = items.slice();
    }
    for (const key of retired) {
      const [kind, id] = JSON.parse(key);
      trim.run(kind, id, Number.MAX_SAFE_INTEGER);
      history.delete(key);
    }
  };
}

export function workReader(db: DatabaseSync) {
  // The installed Host records the schema after startup. Never create tables on the first read.
  const observe = observedHistory(db);
  // Indexed by (work ID, sequence). The normal incremental event feed may be empty on reconnect.
  function query(kind: "mission" | "task") {
    const keys = Object.keys(transitions[kind]);
    const column = kind === "mission" ? "mission_id" : "task_id";
    const sql =
      "SELECT sequence, at, type FROM events WHERE " +
      column +
      "=? AND type IN (" +
      keys.map(() => "?").join(",") +
      ") ORDER BY sequence DESC LIMIT 16";
    const statement = db.prepare(sql);
    return (id: string, label: WorkLabel): WorkRecord => {
      const rows = statement.all(id, ...keys).reverse();
      const timeline: WorkRecord["timeline"] = [];
      for (const row of rows) {
        const next = transitions[kind][String(row.type)]!;
        if (label === "Needs review" && ["Completed", "Stopped", "Failed"].includes(next)) continue;
        if (next === timeline.at(-1)?.label) continue;
        // A permission request also pauses its parent. It is still the same pending decision.
        if (
          row.type === "mission.waiting_for_user" &&
          timeline.at(-1)?.label === "Waiting for approval"
        )
          continue;
        timeline.push({ sequence: Number(row.sequence), at: Number(row.at), label: next });
      }
      return { kind, id, label, timeline };
    };
  }
  const mission = query("mission"),
    task = query("task");
  return (tasks: OrchTask[], missions: MissionView[], snapshot?: HostSnapshot) => {
    const rows = missions.map((m) => {
      const row = mission(m.id, missionLabel(m));
      if (m.root) describeMission(row, m);
      return row;
    });
    // Task rows come newest first. Keep active work and unresolved outcomes even outside history.
    let history = 0;
    for (const t of tasks) {
      if (t.tools) continue;
      const label = taskLabel(t);
      if (
        ["completed", "failed", "stopped"].includes(t.state) &&
        label !== "Needs review" &&
        ++history > 40
      )
        continue;
      rows.push(task(t.id, label));
    }
    if (snapshot) {
      const other = engineWork(snapshot);
      // A failed history write (for example ENOSPC) must never block a fresh state read or Stop.
      try {
        observe(other);
      } catch {
        /* The engines still own the current state. */
      }
      rows.push(...other);
    }
    return rows;
  };
}

const engineStates: Record<string, WorkLabel> = {
  ...states,
  created: "Proposed",
  validated: "Proposed",
  planned: "Proposed",
  proposed: "Proposed",
  awaiting_approval: "Waiting for approval",
  request_approval: "Waiting for approval",
  active: "Running",
  searching: "Running",
  writing: "Running",
  resuming: "Running",
  checking: "Checking",
  cancelled: "Stopped",
  disabled: "Stopped",
  expired: "Stopped",
  notify: "Completed",
  record_no_change: "Completed",
  stop_expired: "Stopped",
  queue: "Proposed",
  fail_safe: "Failed",
};

// Derive milestones only from durable engine records, never from polling time or a reconstructed run.
export function engineWork(snapshot: HostSnapshot): WorkRecord[] {
  const rows: WorkRecord[] = [];
  const add = (
    kind: WorkRecord["kind"],
    item: {
      id: string;
      state?: string;
      status?: string;
      createdAt?: number;
      updatedAt?: number;
      changedAt?: number;
      finishedAt?: number | null;
    },
    override?: WorkLabel,
  ) => {
    const code = (item.state ?? item.status ?? "").toLowerCase();
    const label =
      override ?? (Object.hasOwn(engineStates, code) ? engineStates[code]! : "Needs review");
    const timeline: WorkRecord["timeline"] = [];
    const at = item.finishedAt ?? item.updatedAt ?? item.changedAt;
    if (at) timeline.push({ sequence: 1, at, label });
    rows.push({ kind, id: item.id, label, timeline });
    return rows.at(-1)!;
  };
  const linked = new Map<string, WorkRecord>();
  const missions = new Map(snapshot.missions?.missions.map((m) => [m.id, missionLabel(m)]));
  for (const a of snapshot.agents?.agents ?? []) {
    const parent = a.missionId ? missions.get(a.missionId) : undefined;
    add(
      "agent",
      a,
      a.state === "WAITING_FOR_USER" && parent === "Waiting for approval" ? parent : undefined,
    );
  }
  for (const t of snapshot.persistentTasks?.tasks ?? [])
    linked.set(
      "task:" + t.id,
      add("ptask", t, t.corrupt || t.uncertainOperation ? "Needs review" : undefined),
    );
  for (const g of snapshot.goals?.runs ?? []) linked.set("goal:" + g.id, add("goal", g));
  for (const r of snapshot.research ?? []) linked.set("research:" + r.id, add("research", r));
  for (const d of snapshot.skydive?.dives ?? []) add("skydive", d);
  for (const r of snapshot.security?.runs ?? []) add("security", r);
  for (const r of snapshot.noca?.runs ?? []) add("noca", r);
  for (const g of snapshot.proactive?.goals ?? []) add("objective", g);
  for (const m of snapshot.proactive?.monitors ?? []) add("monitor", m);
  for (const s of snapshot.proactive?.schedules ?? []) {
    add("schedule", s);
    for (const run of s.recentRuns) {
      // Dispatch alone is not evidence of completion. A missed or untraceable run needs review.
      const target =
        run.taskId && (run.outcome === "execute" || run.outcome === "queue")
          ? linked.get(s.action + ":" + run.taskId)
          : undefined;
      add(
        "occurrence",
        {
          id: run.key,
          state: run.outcome,
          updatedAt: target ? target.timeline.at(-1)?.at : run.at,
        },
        target?.label,
      );
    }
  }
  return rows;
}

function describeMission(row: WorkRecord, m: MissionView) {
  const actions = new Set<string>();
  const providers = new Set<string>();
  for (const step of m.steps) {
    const ex = step.executor;
    if (ex.kind === "capability") {
      const path = typeof ex.params.path === "string" ? " · " + ex.params.path : "";
      const action =
        ex.action === "filesystem.write"
          ? ex.params.overwrite
            ? "Write or replace file"
            : "Create file"
          : ex.action;
      actions.add(action + path);
      providers.add(
        ex.action.startsWith("filesystem.") ? "Local filesystem" : ex.action.split(".")[0]!,
      );
    } else if (ex.kind === "model") {
      actions.add(
        step.scope.access === "write" ? "Model with write access" : "Model with read access",
      );
      providers.add(
        step.accounting?.provider ??
          (m.providerConstraints?.allow?.join(", ") ||
            (m.providerConstraints?.localOnly ? "Local model" : "Automatic model selection")),
      );
    } else {
      actions.add("Skill · " + ex.skillId);
      providers.add("Skill runtime");
    }
  }
  if (actions.size)
    row.review = [
      "Scope · " + m.root,
      "Provider · " + [...providers].join(", "),
      ...actions,
      "Changes can persist after Stop. No automatic undo.",
    ].join("\n");
  if (!["completed", "stopped", "failed"].includes(m.state) && row.label !== "Needs review") return;
  const done = m.steps.filter((s) => s.state === "completed");
  const checked = done.filter((s) => s.result?.verified).length;
  const unfinished = m.steps.filter((s) => !["completed", "skipped"].includes(s.state));
  const outputs = m.artifacts?.map((a) => a.title + " (" + a.verification + ")") ?? [];
  const checks = done
    .filter((s) => s.result?.verified)
    .map((s) => {
      const kinds = s.verification.map((v) => (v.kind === "capability" ? v.action : v.kind));
      return "Checked · " + s.role + (kinds.length ? " · " + kinds.join(", ") : "");
    });
  row.outcome = [
    outputs.length ? "Output · " + outputs.join(", ") : "No recorded output files",
    checked +
      " verified · " +
      (done.length - checked) +
      " unchecked · " +
      unfinished.length +
      " unfinished",
    ...checks,
    ...unfinished.map((s) => s.role + (s.stoppedWrite ? " · " + s.stoppedWrite : " · " + s.state)),
    row.label === "Needs review"
      ? "Check the actual result before retrying. No automatic undo."
      : unfinished.length
        ? "Inspect existing changes before starting unfinished work."
        : "Review the output before using it.",
  ].join("\n");
}
