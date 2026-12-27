import { useIsland } from "@/store/use-island";

/** Workstation controls for the mission feature flag. */
export function MissionSettings() {
  const store = useIsland();
  const snapshot = store.missions;
  if (!snapshot) return <p className="caption">This Host does not report mission support yet.</p>;
  return (
    <>
      <div className="setting-row">
        <div>
          <strong>Missions</strong>
          <p>Multi-step plans with one scoped approval. Direct tasks are unaffected either way.</p>
        </div>
        <button className="switch" role="switch" aria-checked={snapshot.enabled} aria-label="Enable missions" onClick={() => store.configureMissions({ enabled: !snapshot.enabled })}>
          <span />
        </button>
      </div>
      <div className="setting-row">
        <div>
          <strong>Automation triggers</strong>
          <p>Off by default. Triggers can only notify or draft a mission that still needs approval.</p>
        </div>
        <button className="switch" role="switch" aria-checked={snapshot.config.triggersEnabled} aria-label="Enable triggers" disabled={!snapshot.enabled} onClick={() => store.configureMissions({ triggersEnabled: !snapshot.config.triggersEnabled })}>
          <span />
        </button>
      </div>
      <p className="caption">
        Limits: {snapshot.config.limits.maxConcurrentAgents} agents at once · {snapshot.config.limits.maxSteps} steps · {snapshot.config.limits.maxRetriesPerStep} retries per step ·{" "}
        {Math.round(snapshot.config.limits.maxMissionRuntimeMs / 60_000)} min per mission.
      </p>
      <ul className="capability-list">
        {snapshot.capabilities.map((capability) => (
          <li key={capability.id} data-availability={capability.availability}>
            <strong>{capability.id}</strong>
            <span>{capability.availability}</span>
            <small>{capability.detail}</small>
          </li>
        ))}
      </ul>
    </>
  );
}
