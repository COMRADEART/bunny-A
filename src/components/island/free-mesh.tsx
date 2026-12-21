import { useState } from "react";
import { useIsland } from "@/store/use-island";
import { ZERO_COST_LABEL, confirmationNeeds, healthText, quotaText, summaryText } from "./free-mesh-model";

/** BunnyRouter FreeMesh: zero-cost status, quotas, health, attestations and loopback runtimes. Workstation edits only. */
export function FreeMesh() {
  const store = useIsland();
  const view = store.freeMesh;
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [acks, setAcks] = useState<Record<string, { training: boolean; nonCommercial: boolean }>>({});
  const [runtime, setRuntime] = useState({ id: "llama", kind: "llamacpp", baseUrl: "http://127.0.0.1:8080/v1" });
  const [account, setAccount] = useState("");
  if (!view) return <p className="caption">FreeMesh needs the updated Bunny Host.</p>;
  const device = store.viewer?.kind === "device";
  const disabled = busy || device || !store.canAct();
  const now = Date.now();
  const send = async (action: string, data: Record<string, unknown>, done: string) => {
    setBusy(true);
    setStatus("");
    const result = await store.freeMeshCommand(action, data, setStatus);
    setBusy(false);
    if (result) setStatus(done);
  };
  return (
    <>
      <section className="ai-card" aria-labelledby="freemesh-summary">
        <header>
          <div style={{ minWidth: 0 }}>
            <strong id="freemesh-summary">FreeMesh · zero-cost inference</strong>
            <p>{summaryText(view, store.scheduler?.priority === "auto_free")}</p>
            <p className="caption">
              Turn on AUTO_FREE in Usage &amp; limits → Routing priority. AUTO_FREE never sends work to a paid or plan-metered model; when nothing free is eligible the Task is refused. {view.totals.usdBasis}
            </p>
          </div>
        </header>
        <p role="status" aria-live="polite" className="caption">{status}</p>
      </section>

      <section className="ai-card" aria-labelledby="freemesh-endpoints">
        <header><strong id="freemesh-endpoints">Models</strong></header>
        {view.endpoints.length === 0 ? (
          <p className="caption">No FreeMesh model yet. Get your own free key from a provider below, save it in Connected Accounts, then confirm it here. Or add a local runtime below.</p>
        ) : (
          view.endpoints.map((e) => (
            <div key={e.model} className="setting-row" style={{ alignItems: "flex-start" }}>
              <div style={{ minWidth: 0 }}>
                <strong style={{ overflowWrap: "anywhere" }}>{e.upstream}</strong> <span className="caption">{e.name}</span>
                <p><strong>{ZERO_COST_LABEL[e.zeroCost]}</strong>{e.reason ? ` — ${e.reason}` : ""}</p>
                <p>{quotaText(e)}</p>
                <p className="caption">{healthText(e, now)}</p>
              </div>
            </div>
          ))
        )}
      </section>

      <section className="ai-card" aria-labelledby="freemesh-providers">
        <header>
          <div style={{ minWidth: 0 }}>
            <strong id="freemesh-providers">Free-tier accounts</strong>
            <p>Bunny cannot see your plan. Confirm each account only if it is true; a new key or reconnect clears the confirmation, and any billing signal stops the provider.</p>
          </div>
        </header>
        {view.vendors.map((v) => {
          const needs = confirmationNeeds(v);
          const ack = acks[v.vendor] ?? { training: false, nonCommercial: false };
          const ready = (!needs.training || ack.training) && (!needs.nonCommercial || ack.nonCommercial);
          return (
            <div key={v.vendor} className="setting-row" style={{ alignItems: "flex-start", flexDirection: "column", gap: 6 }}>
              <div style={{ minWidth: 0 }}>
                <strong>{v.name}</strong>{" "}
                {v.connected ? null : <a href={v.keyUrl} target="_blank" rel="noreferrer">Get your own free key</a>}{" "}
                <span className="caption">
                  {v.connected ? "key checked" : "no checked key"} · {v.attested ? "free eligibility confirmed" : "not confirmed"} · evidence {v.evidenceStale ? "STALE" : "fresh"} ({v.evidenceCheckedAt.slice(0, 10)}{v.reverifiedAt ? `, re-verified ${new Date(v.reverifiedAt).toISOString().slice(0, 10)}` : ""})
                </span>
                <p className="caption">{v.attestation}</p>
                <p className="caption">Billable when: {v.billableWhen} At the limit: {v.atLimit}</p>
                <p className="caption">Data: {v.retention} Commercial use: {v.commercialNote}</p>
                <p className="caption">
                  Sources:{" "}
                  {v.sources.map((s, i) => (
                    <a key={s} href={s} target="_blank" rel="noreferrer">{i ? ", " : ""}{new URL(s).pathname.split("/").filter(Boolean).slice(-1)[0] ?? s}</a>
                  ))}
                </p>
              </div>
              {device ? null : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  {needs.training ? (
                    <label className="caption"><input type="checkbox" checked={ack.training} disabled={disabled} onChange={(ev) => setAcks({ ...acks, [v.vendor]: { ...ack, training: ev.target.checked } })} /> I accept that free-tier prompts may be used for training or human review</label>
                  ) : null}
                  {needs.nonCommercial ? (
                    <label className="caption"><input type="checkbox" checked={ack.nonCommercial} disabled={disabled} onChange={(ev) => setAcks({ ...acks, [v.vendor]: { ...ack, nonCommercial: ev.target.checked } })} /> My use is non-commercial</label>
                  ) : null}
                  <button type="button" disabled={disabled || !v.connected || !ready} onClick={() => void send("freemesh.attest", { vendor: v.vendor, acknowledgeTraining: ack.training, nonCommercial: ack.nonCommercial, confirm: true }, `${v.name}: free eligibility confirmed.`)}>Confirm free eligibility</button>
                  {v.attested ? <button type="button" disabled={disabled} onClick={() => void send("freemesh.revoke", { vendor: v.vendor }, `${v.name}: confirmation removed.`)}>Remove confirmation</button> : null}
                  <button type="button" disabled={disabled} onClick={() => void send("freemesh.reverify", { vendor: v.vendor, confirm: true }, `${v.name}: pricing re-verified today.`)}>I re-read the pricing pages today</button>
                </div>
              )}
            </div>
          );
        })}
        {device ? null : (
          <div className="setting-row">
            <label className="caption" style={{ display: "flex", gap: 8, alignItems: "center" }}>
              Cloudflare account id
              <input value={account} placeholder={view.config.cloudflareAccountId ?? "32 hex characters"} disabled={disabled} onChange={(ev) => setAccount(ev.target.value.trim())} />
            </label>
            <button type="button" disabled={disabled || !account} onClick={() => void send("freemesh.configure", { configuration: { cloudflareAccountId: account } }, "Cloudflare account id saved.")}>Save</button>
          </div>
        )}
      </section>

      <section className="ai-card" aria-labelledby="freemesh-local">
        <header>
          <div style={{ minWidth: 0 }}>
            <strong id="freemesh-local">Local runtimes (llama.cpp, OpenVINO)</strong>
            <p>Loopback OpenAI-compatible servers you run yourself. Ollama models are used directly by BunnyRouter.</p>
          </div>
        </header>
        {view.localRuntimes.map((r) => (
          <p key={r.id}>{r.id} · {r.kind} · {r.baseUrl} · {r.reachable === null ? "not probed" : r.reachable ? `${r.models} model(s)` : "unreachable"}</p>
        ))}
        {device ? null : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <input aria-label="Runtime id" value={runtime.id} disabled={disabled} onChange={(ev) => setRuntime({ ...runtime, id: ev.target.value })} style={{ width: 90 }} />
            <select aria-label="Runtime kind" value={runtime.kind} disabled={disabled} onChange={(ev) => setRuntime({ ...runtime, kind: ev.target.value })}>
              <option value="llamacpp">llama.cpp</option><option value="openvino">OpenVINO</option><option value="other">Other</option>
            </select>
            <input aria-label="Runtime base URL" value={runtime.baseUrl} disabled={disabled} onChange={(ev) => setRuntime({ ...runtime, baseUrl: ev.target.value })} style={{ minWidth: 220 }} />
            <button type="button" disabled={disabled} onClick={() => void send("freemesh.configure", { configuration: { localRuntimes: [...view.localRuntimes.filter((r) => r.id !== runtime.id).map(({ id, kind, baseUrl }) => ({ id, kind, baseUrl })), runtime] } }, "Local runtime saved and probed.")}>Add / update</button>
            <button type="button" disabled={disabled} onClick={() => void send("freemesh.probe", {}, "FreeMesh probed providers and runtimes.")}>Probe now</button>
          </div>
        )}
      </section>

      <details className="ai-card">
        <summary>Providers investigated and excluded ({view.excluded.length})</summary>
        {view.excluded.map((x) => (
          <p key={x.name} className="caption"><strong>{x.name}</strong>: {x.reason}</p>
        ))}
        <p className="caption">Registry {view.registryVersion}.</p>
      </details>
    </>
  );
}
