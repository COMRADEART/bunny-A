import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostDatabase } from "./persistence.server.ts";
import { engineWork, missionLabel, taskLabel, workReader } from "./work-lifecycle.server.ts";
import { workTrail } from "./work-lifecycle.ts";
import type { MissionView } from "../bunny-missions/types.ts";
import type { OrchTask } from "../orch/types.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./work-lifecycle.fixture.json", import.meta.url), "utf8"),
);
const cases = fixture.cases as {
  kind: "task" | "mission";
  id: string;
  state: string;
  uncertain?: boolean;
  pending?: boolean;
  events: string[];
  label: string;
  trail: string;
}[];

test("work labels and journal order survive restart, pagination, noise and overlapping IDs", () => {
  const home = mkdtempSync(join(tmpdir(), "bunny-work-"));
  const path = join(home, "test.db");
  let db = new HostDatabase(path);
  try {
    const tasks: OrchTask[] = [],
      missions: MissionView[] = [];
    for (const c of cases) {
      const reconciliation = c.uncertain ? { required: true, reason: "private", at: 1 } : undefined;
      if (c.kind === "task") tasks.push({ id: c.id, state: c.state, reconciliation } as OrchTask);
      else
        missions.push({
          id: c.id,
          state: c.state,
          requests: c.pending ? [{ resolvedAt: null }] : [],
          steps: [{ reconciliation }],
        } as unknown as MissionView);
      for (const event of c.events)
        db.event(
          event,
          c.kind === "task" ? c.id : null,
          "private",
          c.kind === "mission" ? c.id : null,
        );
    }
    for (let i = 0; i < 505; i++) db.event("agent.output", "cedar", "private", "cedar");
    db.db.exec("UPDATE events SET at=1700000000000+sequence");
    const read = () => workReader(db.db)(tasks, missions);
    const rows = read();
    assert.equal(rows.length, cases.length);
    assert.deepEqual(rows, fixture.presentation.work);
    for (const c of cases) {
      const row = rows.find((r) => r.id === c.id && r.kind === c.kind)!;
      assert.equal(row.label, c.label);
      assert.equal(workTrail(row), c.trail);
      assert.ok(
        row.timeline.every(
          (entry, i) => entry.at > 0 && (!i || entry.sequence > row.timeline[i - 1]!.sequence),
        ),
      );
    }
    assert.ok(!JSON.stringify(rows).includes("private"));
    db.db.close();
    db = new HostDatabase(path);
    assert.deepEqual(read(), rows);
  } finally {
    db.db.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("current evidence outranks engine terminal state and a stale permission request", () => {
  const task = { state: "stopped", stopCleanup: { status: "cleanup_incomplete" } } as OrchTask;
  assert.equal(taskLabel(task), "Needs review");
  assert.equal(taskLabel({ state: "failed", error: "Host restarted" } as OrchTask), "Needs review");
  assert.equal(taskLabel({ state: "unexpected" } as unknown as OrchTask), "Needs review");
  assert.equal(taskLabel({ state: "paused" } as OrchTask), "Needs review");
  const mission = {
    state: "waiting_for_user",
    steps: [{ reconciliation: { required: true } }],
    requests: [{ resolvedAt: null }],
  } as unknown as MissionView;
  assert.equal(missionLabel(mission), "Needs review");
  mission.steps[0]!.reconciliation!.required = false;
  assert.equal(missionLabel(mission), "Waiting for approval");
  mission.requests[0]!.resolvedAt = 1;
  assert.equal(missionLabel(mission), "Needs review");
  mission.state = "completed";
  assert.equal(missionLabel(mission), "Completed");
});

test("history is bounded without dropping older unresolved work or publishing private tool tasks", () => {
  const db = new HostDatabase(":memory:");
  try {
    const tasks = Array.from(
      { length: 55 },
      (_, i) => ({ id: String(i), state: "completed" }) as OrchTask,
    );
    tasks.push({ id: "private", state: "running", tools: ["private"] } as unknown as OrchTask);
    tasks.push({ id: "lost", state: "stopped", reconciliation: { required: true } } as OrchTask);
    for (let i = 0; i < 36; i++)
      db.event(i % 2 ? "task.running" : "agent.verifying", "lost", "secret");
    const rows = workReader(db.db)(tasks, []);
    assert.equal(rows.length, 41);
    assert.equal(rows.at(-1)?.id, "lost");
    assert.equal(rows.at(-1)?.timeline.length, 16);
    assert.equal(rows.at(-1)?.label, "Needs review");
  } finally {
    db.close();
  }
});

test("work recovery: engine records use durable IDs, evidence and conservative labels", () => {
  const same = { id: "shared", createdAt: 2, updatedAt: 4, prompt: "private" };
  const snapshot = {
    agents: { agents: [{ ...same, state: "VERIFYING" }] },
    persistentTasks: { tasks: [{ ...same, state: "COMPLETED", uncertainOperation: "private" }] },
    goals: { runs: [{ ...same, status: "paused" }] },
    research: [{ ...same, status: "checking" }],
    skydive: { dives: [{ ...same, status: "interrupted" }] },
    security: { runs: [{ ...same, status: "completed" }] },
    noca: { runs: [{ ...same, status: "awaiting_approval" }] },
    proactive: {
      goals: [{ ...same, state: "FAILED" }],
      monitors: [{ ...same, state: "ACTIVE" }],
      schedules: [
        { ...same, state: "CANCELLED", recentRuns: [{ key: "slot", at: 2, outcome: "missed" }] },
      ],
    },
  } as unknown as import("./contracts.ts").HostSnapshot;
  const rows = engineWork(snapshot);
  assert.deepEqual(Object.fromEntries(rows.map((row) => [row.kind, row.label])), {
    agent: "Checking",
    ptask: "Needs review",
    goal: "Needs review",
    research: "Checking",
    skydive: "Needs review",
    security: "Completed",
    noca: "Waiting for approval",
    objective: "Failed",
    monitor: "Running",
    schedule: "Stopped",
    occurrence: "Needs review",
  });
  assert.deepEqual(engineWork(JSON.parse(JSON.stringify(snapshot))), rows);
  assert.ok(!JSON.stringify(rows).includes("private"));
  assert.equal(rows.at(-1)?.id, "slot");
  assert.equal(rows[0]?.timeline.at(-1)?.at, 4);
});

test("work recovery: observed transitions persist across Host restart, expire and stay bounded", () => {
  const home = mkdtempSync(join(tmpdir(), "bunny-observed-"));
  const path = join(home, "test.db");
  let db = new HostDatabase(path);
  let project = workReader(db.db);
  const read = (status: string, changedAt: number) =>
    project([], [], {
      research: [{ id: "a", status, changedAt, question: "private" }],
    } as unknown as import("./contracts.ts").HostSnapshot)[0]!;
  try {
    const first = read("searching", 10);
    assert.deepEqual(read("searching", 15), first);
    const before = read("checking", 20);
    assert.equal(workTrail(before), "Running → Checking");
    assert.equal(workTrail(first), "Running");
    db.close();
    db = new HostDatabase(path);
    project = workReader(db.db);
    assert.deepEqual(read("checking", 20), before);
    assert.equal(workTrail(read("interrupted", 21)), "Running → Checking → Needs review");
    for (let i = 0; i < 20; i++) read(i % 2 ? "checking" : "searching", 22 + i);
    const list = () => db.db.prepare("SELECT * FROM work_observations").all();
    assert.equal(list().length, 16);
    assert.ok(!JSON.stringify(list()).includes("private"));
    db.db.exec("PRAGMA query_only = ON");
    assert.equal(read("interrupted", 60).label, "Needs review");
    db.db.exec("PRAGMA query_only = OFF");
    project([], [], { research: [] } as unknown as import("./contracts.ts").HostSnapshot);
    assert.deepEqual(list(), []);
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
});
