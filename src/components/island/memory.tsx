import { useState } from "react";
import { useIsland } from "@/store/use-island";
import { LOTUS_LIMITS, type LotusLayer, type LotusMemory, type LotusScope, type LotusTrust } from "@/lib/bunny-host/lotus";

const LAYER: Record<LotusLayer, string> = { central: "Core fact", inner: "Project knowledge", outer: "Recent context", bud: "Raw evidence" };
const TRUST: Record<LotusTrust, string> = { user: "You said", host: "Host record", model: "Model note, unverified", untrusted: "Outside text, untrusted" };

/**
 * The shared memory, or M-A-3 T13.3 Gate C: one Personal Agent's own notes and its Projects', as the Host projects them.
 * Every change is a Host command; nothing here decides what an Agent may read.
 */
export function AgentMemory({ scope, name, memories, total = memories.length }: { scope: LotusScope; name: string; memories: LotusMemory[]; total?: number }) {
  const shared = scope === "shared", title = shared ? "Shared memory" : `${name}'s memory`, list = `memory-${scope.replace(":", "-")}`;
  const [localOnly, setLocalOnly] = useState(false);
  const store = useIsland();
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [origin, setOrigin] = useState<"user" | "web" | "repository">("user");
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = needle ? memories.filter((m) => `${m.key} ${m.value}`.toLowerCase().includes(needle)) : memories;
  const act = async (action: string, data: Record<string, unknown>) => {
    setBusy(true);
    setRefusal(null);
    const result = await store.personalAgentCommand(action, data, setRefusal);
    setBusy(false);
    return result;
  };
  const exportMemory = async () => {
    const result = await act("lotus.export", { scope });
    if (!result?.data) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(result.data, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(shared ? "shared" : name).replace(/[^\p{L}\p{N}]+/gu, "-")}-memory.json`;
    link.click();
    URL.revokeObjectURL(url);
  };
  const disabled = busy || !store.canAct();
  return (
    <div style={{ marginTop: 16 }}>
      <div className="section-heading">
        <h3 id={list}>{title}</h3>
        <button type="button" className="btn" onClick={() => void exportMemory()} disabled={busy}>
          Export
        </button>
      </div>
      {shared && <p className="caption">Read by the chat, by every task and by all four agents: a question gets up to six notes that fit, a Mission the eight closest. An entry that stays on this computer is never given to Claude, Codex or another cloud model.</p>}
      <p className="caption">Only you can make a model's note or pasted outside text a lasting fact. Credentials are never kept.</p>
      {memories.length > 0 && (
        <label style={{ display: "block", marginTop: 8 }}>
          <span className="cx-muted">Search {shared ? "the shared memory" : `${name}'s memory`}</span>
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} style={{ width: "100%" }} />
        </label>
      )}
      <ul aria-labelledby={list} style={{ listStyle: "none", padding: 0, margin: "8px 0", display: "grid", gap: 8 }}>
        {shown.map((memory) => (
          <li key={memory.id} className="ap-row" style={{ alignItems: "flex-start", flexWrap: "wrap", gap: 8 }}>
            <span style={{ flex: "1 1 240px", minWidth: 0 }}>
              <strong>{memory.key}</strong>
              <small className="cx-muted">
                {" "}
                · {LAYER[memory.layer]} · {TRUST[memory.trust]}
                {memory.scope.startsWith("project:") ? " · Project note" : ""}
                {memory.localOnly ? " · Stays on this computer" : ""}
                {memory.revision > 1 ? ` · revision ${memory.revision}` : ""}
              </small>
              {editing?.id === memory.id ? (
                <form
                  className="ap-actions"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    if (await act("lotus.correct", { id: memory.id, value: editing.value })) setEditing(null);
                  }}
                >
                  <label style={{ flex: 1 }}>
                    <span className="cx-muted">Correct {memory.key}</span>
                    <input value={editing.value} maxLength={LOTUS_LIMITS.value} onChange={(event) => setEditing({ id: memory.id, value: event.target.value })} style={{ width: "100%" }} />
                  </label>
                  <button type="submit" className="btn primary" disabled={disabled || !editing.value.trim()}>
                    Save
                  </button>
                  <button type="button" className="btn" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                <span style={{ display: "block", overflowWrap: "anywhere" }}>{memory.value}</span>
              )}
            </span>
            {editing?.id !== memory.id && memory.scope === scope && (
              <span className="ap-actions">
                <button type="button" className="btn" disabled={disabled} onClick={() => setEditing({ id: memory.id, value: memory.value })}>
                  Correct
                </button>
                {shared && (
                  <button type="button" className="btn" disabled={disabled} onClick={() => void act("lotus.private", { id: memory.id, localOnly: !memory.localOnly })}>
                    {memory.localOnly ? "Let cloud models read it" : "Keep on this computer"}
                  </button>
                )}
                {memory.layer !== "central" && (
                  <button type="button" className="btn" disabled={disabled} onClick={() => void act("lotus.promote", { id: memory.id, layer: "central" })}>
                    Keep as core fact
                  </button>
                )}
                <button type="button" className="btn" disabled={disabled} onClick={() => void act("lotus.forget", { id: memory.id })} aria-label={`Forget ${memory.key}`}>
                  Forget
                </button>
              </span>
            )}
          </li>
        ))}
        {!memories.length && <li className="cx-muted">Nothing remembered yet.</li>}
        {total > memories.length && <li className="cx-muted">The newest {memories.length} of {total} entries.</li>}
        {memories.length > 0 && !shown.length && <li className="cx-muted" role="status">No memory matches “{query.trim()}”.</li>}
      </ul>
      <form
        className="ap-actions"
        style={{ flexWrap: "wrap" }}
        onSubmit={async (event) => {
          event.preventDefault();
          if (await act("lotus.remember", { scope, key, value, origin, ...(shared && localOnly ? { localOnly } : {}) })) {
            setKey("");
            setValue("");
            setOrigin("user");
            setLocalOnly(false);
          }
        }}
      >
        <label style={{ flex: "1 1 140px" }}>
          <span className="cx-muted">Name</span>
          <input value={key} maxLength={LOTUS_LIMITS.key} onChange={(event) => setKey(event.target.value)} style={{ width: "100%" }} />
        </label>
        <label style={{ flex: "2 1 220px" }}>
          <span className="cx-muted">What {shared ? "every agent" : name} should remember</span>
          <input value={value} maxLength={LOTUS_LIMITS.value} onChange={(event) => setValue(event.target.value)} style={{ width: "100%" }} />
        </label>
        <label style={{ flex: "1 1 160px" }}>
          <span className="cx-muted">Source</span>
          <select value={origin} onChange={(event) => setOrigin(event.target.value as typeof origin)} style={{ width: "100%" }}>
            <option value="user">I'm telling it</option>
            <option value="web">Pasted from a web page</option>
            <option value="repository">Pasted from a repository</option>
          </select>
        </label>
        {shared && (
          <label>
            <input type="checkbox" checked={localOnly} onChange={(event) => setLocalOnly(event.target.checked)} /> Stays on this computer
          </label>
        )}
        <button type="submit" className="btn primary" disabled={disabled || !key.trim() || !value.trim()}>
          Remember
        </button>
      </form>
      {refusal && (
        <p className="st-error" role="alert">
          {refusal}
        </p>
      )}
    </div>
  );
}
