import { useState } from "react";
import { useIsland } from "@/store/use-island";
import { changeOpen, decisionView, findingGroups, findingLine, roundLine, SECURITY_TEAM, shownRound, type RoundView, type SecurityChange } from "./security-model";

type Refusal = { file: string; why: string };

/**
 * A security round: three agents attack a copy of one of the owner's projects, one repairs the copy. The copy has no
 * internet. Nothing reaches the project before the owner saw the changes and said yes. Workstation only.
 */
export function SecurityRounds() {
  const store = useIsland();
  const [projectId, setProjectId] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [changes, setChanges] = useState<Record<string, SecurityChange[]>>({});
  const [conflicts, setConflicts] = useState<Record<string, Refusal[]>>({});

  if (store.viewer?.kind === "device") return <p className="caption">Security rounds are used on the workstation.</p>;

  const send = async (action: string, data: Record<string, unknown>) => {
    setMessage(null);
    const answer = await store.ownerCommand(action, data, (caption) => setMessage(caption));
    return (answer?.data ?? null) as Record<string, unknown> | null;
  };
  const start = async () => {
    const data = await send("securityround.start", { projectId });
    if (data?.run) setSelected((data.run as RoundView).id);
  };
  const show = async (id: string) => {
    const data = await send("securityround.report", { id });
    if (data) setChanges((all) => ({ ...all, [id]: data.changes as SecurityChange[] }));
  };
  const apply = async (id: string, leaveOut: boolean) => {
    const data = await send("securityround.apply", { id, leaveOut });
    if (!data) return;
    const stopped = (data.written as string[]).length ? [] : (data.refused as Refusal[]);
    setConflicts((all) => ({ ...all, [id]: stopped }));
  };

  const runs = store.security?.runs ?? [];
  const run = shownRound(runs, selected);
  const projects = store.projects.filter((project) => (project as { lifecycle?: string }).lifecycle !== "ARCHIVED");

  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Security</p>
          <h1>Security round</h1>
          <p>Three agents look for weak spots in a copy of your project, and one fixes them there. The copy has no internet. Your project only changes when you say so.</p>
        </div>
      </div>
      {message ? <p className="caption" role="status">{message}</p> : null}
      <div className="us-layout">
        <aside className="t8-surface us-list" aria-label="Security rounds">
          <label className="us-field">
            <span>Project</span>
            <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">Choose a project</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </label>
          <button type="button" className="btn primary" disabled={!projectId} onClick={() => void start()}>Start security round</button>
          {projects.length ? null : <p className="caption">There is no project yet. Add one under Projects first.</p>}
          <ul>
            {runs.map((row) => (
              <li key={row.id}>
                <button type="button" className="quiet-button" aria-current={row.id === run?.id} onClick={() => setSelected(row.id)}>
                  {row.projectName} <small className="cx-muted">{row.status} · {new Date(row.createdAt).toLocaleString()}</small>
                </button>
              </li>
            ))}
          </ul>
        </aside>
        {run ? (
          <Round key={run.id} run={run} changes={changes[run.id] ?? null} conflicts={conflicts[run.id] ?? []} send={(action) => void send(action, { id: run.id })} show={() => void show(run.id)} apply={(leaveOut) => void apply(run.id, leaveOut)} />
        ) : (
          <section className="us-main"><p className="caption">No rounds yet. Pick a project to start one.</p></section>
        )}
      </div>
    </>
  );
}

function Round({ run, changes, conflicts, send, show, apply }: { run: RoundView; changes: SecurityChange[] | null; conflicts: Refusal[]; send: (action: string) => void; show: () => void; apply: (leaveOut: boolean) => void }) {
  const decision = decisionView(run, changes, conflicts);
  return (
    <section className="us-main" aria-label={`Security round for ${run.projectName}`}>
      <div className="us-toolbar">
        <strong role="status">{run.activity}</strong>
        <small className="cx-muted">{roundLine(run)}</small>
        {run.status === "paused" ? <button type="button" className="btn" onClick={() => send("securityround.resume")}>Continue</button> : null}
        {["running", "queued", "paused"].includes(run.status) ? <button type="button" className="btn quiet" onClick={() => send("securityround.stop")}>Stop</button> : null}
      </div>
      <ul className="sec-team" aria-label="Agents">
        {SECURITY_TEAM.map((member) => {
          const working = run.status === "running" && run.by === member.id;
          return (
            <li key={member.id} className="t8-surface" data-working={working}>
              <strong>{member.name}</strong> <small className="cx-muted">{member.role}{working ? " · At work" : ""}</small>
            </li>
          );
        })}
      </ul>
      {run.reason ? <p className="caption">{run.reason}</p> : null}
      {findingGroups(run.findings).map((group) => (
        <div key={group.state}>
          <h2 className="box-heading">{group.title} ({group.findings.length})</h2>
          <ul className="sec-findings">
            {group.findings.map((finding) => (
              <li key={finding.id} title={finding.quote}>
                <strong>{finding.what}</strong>
                <span>{finding.harm}</span>
                <small className="cx-muted">{findingLine(finding)}</small>
                {finding.note && finding.note !== finding.harm ? <span>{finding.note}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {run.notes.map((note) => <p key={note} className="caption">{note}</p>)}
      {decision.text ? <p className="caption" role="status">{decision.text}</p> : null}
      {(run.decision ? run.refused : decision.leaveOut ? conflicts : []).map((item) => <p key={item.file} className="caption">{item.file}: {item.why}</p>)}
      <div className="us-toolbar">
        {decision.offer ? <button type="button" className="btn" onClick={show}>Show changes</button> : null}
        {decision.offer && !decision.leaveOut ? <button type="button" className="btn primary" disabled={!decision.apply} title={decision.apply ? "Writes these changes into your project" : "Look at the changes first"} onClick={() => apply(false)}>Apply fixes</button> : null}
        {decision.leaveOut ? <button type="button" className="btn primary" onClick={() => apply(true)}>Apply the other fixes</button> : null}
        {decision.offer ? <button type="button" className="btn quiet" onClick={() => send("securityround.keep")}>Keep as it is</button> : null}
        {decision.undo ? <button type="button" className="btn" onClick={() => send("securityround.undo")}>Undo</button> : null}
      </div>
      {decision.offer ? changes?.map((change) => (
        <details key={change.file} className="t8-surface box-file" open={changeOpen(change.file)}>
          <summary><strong>{change.file}</strong></summary>
          <pre className="box-hunk">{change.lines.map((line, index) => <span key={index} className={`box-line${line.kind === "+" ? " box-line-add" : line.kind === "-" ? " box-line-del" : ""}`}>{line.kind} {line.text}{"\n"}</span>)}</pre>
        </details>
      )) : null}
    </section>
  );
}
