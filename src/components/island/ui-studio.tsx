import { useEffect, useRef, useState } from "react";
import { useIsland } from "@/store/use-island";
import { previewDoc } from "@/lib/bunny-host/ui-studio-preview";
import type { UiVersion } from "@/lib/bunny-host/ui-studio";
import { downloadName, findingRows, selectedVersion, studioStatus, versionLabel } from "./ui-studio-model";

const WIDTHS = [{ label: "Desktop", width: "100%" }, { label: "Tablet", width: "768px" }, { label: "Phone", width: "390px" }] as const;
const LOCAL_OFF_CONFIRM = "Later versions of this design may be sent to cloud models";

/** UI Studio: describe a screen, preview it in a two-frame sandbox, refine it, download or save it. Workstation only. */
export function UiStudio() {
  const store = useIsland();
  const view = store.uiStudio;
  const [designId, setDesignId] = useState<string | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [localOnly, setLocalOnly] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [focus, setFocus] = useState("");
  const [width, setWidth] = useState<string>("100%");
  const [full, setFull] = useState<UiVersion | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [save, setSave] = useState<{ projectId: string; path: string; overwrite: boolean } | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);

  const design = view?.designs.find((row) => row.id === designId) ?? view?.designs[0] ?? null;
  const version = selectedVersion(view, design?.id ?? null, versionId);
  const run = async (action: string, data: Record<string, unknown>) => {
    setMessage(null);
    const answer = await store.ownerCommand(action, data, (caption) => setMessage(caption));
    return (answer?.data ?? null) as Record<string, unknown> | null;
  };

  // HTML is fetched per version (the snapshot never carries it).
  useEffect(() => {
    let live = true;
    setFull(null);
    if (version?.state === "ready" || version?.state === "rejected")
      void store.ownerCommand("ui.version.get", { versionId: version.id }, (caption) => setMessage(caption)).then((answer) => {
        const got = (answer?.data as { version?: UiVersion } | undefined)?.version;
        if (live && got) setFull(got);
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version?.id, version?.state]);

  const post = () => { if (full?.html) frame.current?.contentWindow?.postMessage({ html: previewDoc(full.html) }, "*"); };
  // The shell's origin is opaque, so "*" is the only target that reaches it; it accepts messages from its parent only.
  useEffect(() => { if (full?.html) frame.current?.contentWindow?.postMessage({ html: previewDoc(full.html) }, "*"); }, [full]);

  const create = async () => {
    const data = await run("ui.design.create", { prompt, localOnly });
    const created = data as { design?: { id: string }; version?: { id: string } } | null;
    if (created?.design) { setDesignId(created.design.id); setVersionId(created.version?.id ?? null); setPrompt(""); }
  };
  const refine = async () => {
    if (!design || !version) return;
    const data = (await run("ui.design.refine", { designId: design.id, fromVersion: version.id, instruction })) as { version?: { id: string } } | null;
    if (data?.version) { setVersionId(data.version.id); setInstruction(""); }
  };
  const polish = async () => {
    if (!version) return;
    const data = (await run("ui.version.polish", { versionId: version.id, focus })) as { version?: { id: string } } | null;
    if (data?.version) { setVersionId(data.version.id); setFocus(""); }
  };
  const download = () => {
    if (!full?.html || !design) return;
    const url = URL.createObjectURL(new Blob([full.html], { type: "text/html" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = downloadName(design.title, full.n);
    link.click();
    URL.revokeObjectURL(url);
  };
  const toggleLocal = async () => {
    if (!design) return;
    if (design.localOnly && !window.confirm(`${LOCAL_OFF_CONFIRM}. Continue?`)) return;
    await run("ui.design.set_local_only", { designId: design.id, localOnly: !design.localOnly, confirmed: true });
  };
  const doSave = async () => {
    if (!save || !version) return;
    const data = (await run("ui.version.save", { versionId: version.id, projectId: save.projectId, relativePath: save.path, overwrite: save.overwrite })) as { path?: string } | null;
    if (data?.path) { setMessage(`Saved to ${data.path}.`); setSave(null); }
  };

  if (store.viewer?.kind === "device") return <p className="caption">UI Studio is used on the workstation.</p>;
  const ready = version?.state === "ready" && !!full?.html;
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">Generate</p>
          <h1>UI Studio</h1>
          <p>Describe a screen. Bunny writes one self-contained HTML page and previews it in a sandbox with no network access.</p>
        </div>
      </div>
      {message ? <p className="caption" role="status">{message}</p> : null}
      <div className="us-layout">
        <aside className="t8-surface us-list" aria-label="Designs">
          <label className="us-field">
            <span>Describe the UI</span>
            <textarea id="ui-studio-prompt" value={prompt} maxLength={4000} rows={4} onChange={(event) => setPrompt(event.target.value)} placeholder="A pricing page with three plans and a FAQ" />
          </label>
          <label className="us-check"><input type="checkbox" checked={localOnly} onChange={(event) => setLocalOnly(event.target.checked)} /> Local models only</label>
          <button type="button" className="btn primary" disabled={!prompt.trim()} onClick={() => void create()}>Generate</button>
          <ul>
            {(view?.designs ?? []).map((row) => (
              <li key={row.id}>
                <button type="button" className="quiet-button" aria-current={row.id === design?.id} onClick={() => { setDesignId(row.id); setVersionId(null); }}>
                  {row.title} <small className="cx-muted">{row.versions.length} version{row.versions.length === 1 ? "" : "s"}{row.localOnly ? " · local" : ""}</small>
                </button>
              </li>
            ))}
          </ul>
        </aside>
        {design ? (
          <section className="us-main" aria-label={design.title}>
            <div className="us-toolbar">
              <select aria-label="Version" value={version?.id ?? ""} onChange={(event) => setVersionId(event.target.value)}>
                {design.versions.map((row) => <option key={row.id} value={row.id}>{versionLabel(row)} · {studioStatus(row, store.tasks).label}</option>)}
              </select>
              {WIDTHS.map((item) => <button key={item.label} type="button" className="btn quiet" aria-pressed={width === item.width} onClick={() => setWidth(item.width)}>{item.label}</button>)}
              <button type="button" className="btn quiet" aria-pressed={showCode} onClick={() => setShowCode(!showCode)}>View code</button>
              <button type="button" className="btn secondary" disabled={!ready} onClick={download}>Download</button>
              <button type="button" className="btn secondary" disabled={!ready || !store.projects.length} onClick={() => setSave({ projectId: design.projectId ?? store.projects[0]?.id ?? "", path: downloadName(design.title, version?.n ?? 1), overwrite: false })}>Save to project…</button>
              <button type="button" className="btn quiet" onClick={() => void toggleLocal()}>{design.localOnly ? "Local only: on" : "Local only: off"}</button>
              <button type="button" className="btn quiet" onClick={() => { const title = window.prompt("Rename design", design.title); if (title) void run("ui.design.rename", { designId: design.id, title }); }}>Rename</button>
              <button type="button" className="btn quiet" onClick={() => { if (window.confirm(`Delete "${design.title}" and all its versions?`)) void run("ui.design.delete", { designId: design.id }); }}>Delete</button>
            </div>
            {version ? <p className="caption" aria-live="polite">v{version.n}: {studioStatus(version, store.tasks).label}. {version.instruction}</p> : null}
            {version?.findings?.length ? (
              <section className="t8-surface us-findings" aria-label="What the reviewer found">
                <h2>What the reviewer found</h2>
                <ol>{findingRows(version.findings).map((row) => <li key={row.key}><strong>{row.severity}</strong> · {row.area}: {row.text}</li>)}</ol>
              </section>
            ) : null}
            {version && (version.state === "rejected" || version.state === "failed") ? (
              <div className="t8-surface us-problems">
                <ul>{version.problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
                <button type="button" className="btn secondary" onClick={() => void run("ui.version.retry", { versionId: version.id }).then((data) => { const next = (data as { version?: { id: string } } | null)?.version; if (next) setVersionId(next.id); })}>Try again</button>
              </div>
            ) : null}
            {save ? (
              <div className="t8-surface us-save" role="dialog" aria-label="Save to project">
                <label className="us-field"><span>Project</span>
                  <select value={save.projectId} onChange={(event) => setSave({ ...save, projectId: event.target.value })}>{store.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select>
                </label>
                <label className="us-field"><span>File (.html, inside the project)</span><input value={save.path} onChange={(event) => setSave({ ...save, path: event.target.value })} /></label>
                <label className="us-check"><input type="checkbox" checked={save.overwrite} onChange={(event) => setSave({ ...save, overwrite: event.target.checked })} /> Overwrite an existing file</label>
                <button type="button" className="btn primary" onClick={() => void doSave()}>Save</button>
                <button type="button" className="btn quiet" onClick={() => setSave(null)}>Cancel</button>
              </div>
            ) : null}
            <div className="us-stage">
              {ready ? (
                <iframe ref={frame} className="us-frame" style={{ width }} sandbox="allow-scripts" src="/ui-studio-frame.html" title={`Preview of ${design.title}`} onLoad={post} />
              ) : <p className="caption">{version?.state === "generating" ? studioStatus(version, store.tasks).label : "Nothing to preview yet."}</p>}
            </div>
            {showCode && (full?.html || full?.rawReply) ? <pre className="us-code" tabIndex={0}>{full.html ?? full.rawReply}</pre> : null}
            <div className="us-refine">
              <label className="us-field"><span>Refine</span>
                <input value={instruction} maxLength={4000} onChange={(event) => setInstruction(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && instruction.trim() && ready) void refine(); }} placeholder="Make the header sticky and use a darker palette" />
              </label>
              <button type="button" className="btn primary" disabled={!ready || !instruction.trim()} onClick={() => void refine()}>Refine</button>
            </div>
            <div className="us-refine">
              <label className="us-field"><span>Polish: a reviewer critiques the page, then Bunny applies the fixes (focus optional)</span>
                <input value={focus} maxLength={300} onChange={(event) => setFocus(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && ready) void polish(); }} placeholder="Mostly the phone layout" />
              </label>
              <button type="button" className="btn primary" disabled={!ready} onClick={() => void polish()}>Polish</button>
            </div>
          </section>
        ) : <p className="caption">No designs yet. Describe one to start.</p>}
      </div>
    </>
  );
}
