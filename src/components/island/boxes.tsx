import { useEffect, useRef, useState } from "react";
import { useIsland } from "@/store/use-island";
import type { BoxRecord } from "@/lib/bunny-host/ma4/box-types";
import { boxStatus, consoleText, diffSummary, parseCommand, skippedSummary } from "./boxes-model";

/**
 * Agent boxes (sandbox phase 1): one isolated Linux box per agent, in the BunnyA-Sandbox WSL2 distro. The owner starts a
 * box on a registered project, pulls the folder in (read-only copy), watches commands live, and reviews the diff.
 * Nothing here writes to the project; applying a diff comes in a later phase. Workstation only.
 */
export function AgentBoxes() {
  const store = useIsland();
  const view = store.boxes;
  const [selected, setSelected] = useState<string | null>(null);
  const [agentId, setAgentId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [line, setLine] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const consoleRef = useRef<HTMLPreElement>(null);

  const box: BoxRecord | null = view?.boxes.find((row) => row.agentId === selected) ?? view?.boxes[0] ?? null;
  const run = async (action: string, data: Record<string, unknown>) => {
    setMessage(null);
    const answer = await store.ownerCommand(action, data, (caption) => setMessage(caption));
    return (answer?.data ?? null) as Record<string, unknown> | null;
  };

  // Keep the live console scrolled to the newest output.
  useEffect(() => { const el = consoleRef.current; if (el) el.scrollTop = el.scrollHeight; }, [box?.console.length]);

  if (store.viewer?.kind === "device") return <p className="caption">Agent boxes are used on the workstation.</p>;

  const start = async () => {
    const data = await run("box.start", { agentId: agentId.trim(), projectId });
    if (data?.agentId) { setSelected(String(data.agentId)); setAgentId(""); }
  };
  const exec = async () => {
    if (!box) return;
    const argv = parseCommand(line);
    if (!argv) { setMessage("Type a command, with matching quotes."); return; }
    const data = await run("box.exec", { agentId: box.agentId, argv });
    if (data) setLine("");
  };
  const running = box?.runs.find((r) => r.state === "running") ?? null;
  const status = box ? boxStatus(box) : null;
  const projects = store.projects.filter((p) => (p as { lifecycle?: string }).lifecycle !== "ARCHIVED");

  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Sandbox</p>
          <h1>Agent boxes</h1>
          <p>Each agent gets its own Linux box with no network and no access to your Windows drives. Pull a project in as a read-only copy, watch commands run, then review what changed. Nothing is written back to your folder.</p>
        </div>
      </div>
      {message ? <p className="caption" role="status">{message}</p> : null}
      <div className="us-layout">
        <aside className="t8-surface us-list" aria-label="Boxes">
          <label className="us-field">
            <span>Agent</span>
            <input value={agentId} onChange={(event) => setAgentId(event.target.value)} placeholder="agent name" maxLength={100} />
          </label>
          <label className="us-field">
            <span>Project</span>
            <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">Choose a project</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <button type="button" className="btn primary" disabled={!agentId.trim() || !projectId} onClick={() => void start()}>Start box</button>
          <ul>
            {(view?.boxes ?? []).map((row) => (
              <li key={row.agentId}>
                <button type="button" className="quiet-button" aria-current={row.agentId === box?.agentId} onClick={() => setSelected(row.agentId)}>
                  {row.agentId} <small className="cx-muted">{row.projectName} · {boxStatus(row).label}</small>
                </button>
              </li>
            ))}
          </ul>
          <p className="caption">Runs in the {view?.distro ?? "BunnyA-Sandbox"} distro, up to {view?.maxBoxes ?? 10} boxes at once.</p>
        </aside>
        {box && status ? (
          <section className="us-main" aria-label={`Box for ${box.agentId}`}>
            <div className="us-toolbar">
              <strong>{box.agentId}</strong>
              <span className={`box-tone box-tone-${status.tone}`}>{status.label}</span>
              <small className="cx-muted">{box.projectName} · {box.limits.memoryMb} MB · {box.limits.pids} processes · {box.limits.diskMb} MB disk</small>
            </div>
            {box.reason ? <p className="caption">{box.reason}</p> : null}
            <div className="us-toolbar">
              <button type="button" className="btn" disabled={box.state !== "ready"} onClick={() => void run("box.pull", { agentId: box.agentId })}>Pull in project</button>
              <button type="button" className="btn" disabled={box.state !== "ready"} onClick={() => void run("box.diff", { agentId: box.agentId })}>Show diff</button>
              {box.state === "ready" || box.state === "starting"
                ? <button type="button" className="btn quiet" onClick={() => void run("box.stop", { agentId: box.agentId })}>Stop box</button>
                : <button type="button" className="btn quiet" onClick={() => void run("box.clear", { agentId: box.agentId })}>Remove</button>}
            </div>
            <p className="caption">{box.pulled ? `${box.pulled.files} files in (${Math.round(box.pulled.bytes / 1024)} KB). ${skippedSummary(box.pulled.skipped)}` : "Project not pulled in yet."}</p>

            <pre ref={consoleRef} className="box-console" aria-live="polite" aria-label="Box console">{consoleText(box.console) || "# Console is empty."}</pre>
            <form className="us-toolbar" onSubmit={(event) => { event.preventDefault(); void exec(); }}>
              <input className="box-command" value={line} onChange={(event) => setLine(event.target.value)} placeholder="python3 -m pytest" disabled={box.state !== "ready"} aria-label="Command" />
              <button type="submit" className="btn primary" disabled={box.state !== "ready" || !line.trim()}>Run</button>
              {running ? <button type="button" className="btn quiet" onClick={() => void run("box.cancel", { agentId: box.agentId, runId: running.id })}>Cancel</button> : null}
            </form>

            <h2 className="box-heading">Diff</h2>
            <p className="caption">{diffSummary(box.diff)} Review only: applying changes to the project comes later.</p>
            {box.diff?.changes.map((change) => (
              <details key={change.path} className="t8-surface box-file" open={box.diff!.changes.length <= 5}>
                <summary><strong>{change.path}</strong> <small className="cx-muted">{change.change}{change.binary ? " · binary" : ""}{change.tooLarge ? " · too large to show" : ""} +{change.added} −{change.removed}</small></summary>
                {change.hunks.map((hunk, h) => (
                  <pre key={h} className="box-hunk">{hunk.map((l, i) => <span key={i} className={`box-line box-line-${l.kind}`}>{l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}{l.text}{"\n"}</span>)}</pre>
                ))}
              </details>
            ))}
            {box.diff?.ignoredLinks.length ? <p className="caption">Links made in the box are never carried out: {box.diff.ignoredLinks.slice(0, 10).join(", ")}</p> : null}
          </section>
        ) : (
          <section className="us-main"><p className="caption">No boxes yet. Pick an agent name and a project to start one.</p></section>
        )}
      </div>
    </>
  );
}
