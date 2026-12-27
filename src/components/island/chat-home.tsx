import type { ReactNode } from "react";
import { Layers, Mic } from "lucide-react";
import { useIsland } from "@/store/use-island";
import { Composer, Routing } from "./task";
import { TaskRow } from "./desktop";
import { Empty } from "./ui";
import { WeaponCharacter, usePrefersReducedMotion } from "./characters";
import { appearanceFor } from "./character-style-model";
import { displayState, hostLive } from "./character-model";
import { CHAT_QUESTION, composerChips, QUICK_ACTIONS, recentMissionRows, RECENT_MISSIONS_EMPTY } from "./chat-model";
import { sheetForView } from "./nav-model";
import { ThinkingOrb } from "./thinking-orb";
import { orbStateForTaskPhase } from "./thinking-orb-model";

/** Composer chips prefill a sentence about existing context. They attach nothing and start nothing by themselves. */
const CHIP_PREFIX: Record<"web" | "files" | "code", string> = {
  web: "Using current web sources: ",
  files: "Using the files in my project: ",
  code: "In my code: ",
};

/**
 * The Chat landing: one question, the composer, prefill starters, the Host's real recent Missions, and ordinary Tasks.
 * Voice appears only where this viewer may use it. The question is asked once: the composer is embedded and drops its own.
 */
/** `setup` is the guided-setup card. It sits below the question and its starters, so "What should Bunny work on?" leads
    the page and setup reads as the secondary job it is. */
export function ChatHome({ now, setup }: { now: number; setup?: ReactNode }) {
  const systemReduced = usePrefersReducedMotion();

  const store = useIsland();
  const live = hostLive(store.connection, now || Date.now());
  const isWorkstation = store.viewer?.kind !== "device";
  const voiceAvailable = isWorkstation && store.voiceSupported !== false;
  const missions = recentMissionRows(store.missions?.missions ?? [], store.personalAgents, 4, store.personalAgentContext);
  const chips = composerChips(voiceAvailable);

  const onChip = (id: string) => {
    if (id === "voice") {
      void store.openVoice("push_to_talk");
      return;
    }
    const key = id as keyof typeof CHIP_PREFIX;
    if (!store.prompt.trim()) store.setPrompt(CHIP_PREFIX[key]);
  };

  const slots = store.personalAgents?.slots ?? [];
  return (
    <div className="ch-home">
      <section className="ch-hero" aria-labelledby="chat-greeting">
        <h1 id="chat-greeting">{CHAT_QUESTION}</h1>
      </section>
      <section className="t8-surface chat-compose" data-fl-card="" aria-label="Ask Bunny">
        {store.submitting ? <Routing /> : <Composer embedded />}
        {/* One row under the box: context chips, then the starters (on the single-column homes). */}
        <div className="ch-tools">
          <div className="ch-chips" role="group" aria-label="Add context">
            {chips.map((chip) => (
              <button key={chip.id} className="ch-chip" type="button" onClick={() => onChip(chip.id)} aria-label={chip.id === "voice" ? "Start voice" : `Add ${chip.label} context`}>
                {chip.id === "voice" ? <Mic size={14} /> : null}
                {chip.label}
              </button>
            ))}
          </div>
          <Starters placement="in" />
        </div>
      </section>
      <Starters placement="out" />
      {setup ? <div className="ch-setup">{setup}</div> : null}
      {slots.length > 0 && (
        // The four Personal Agents as a dashboard module. Every state shown is the Host's presentation fact for that slot.
        <section className="t8-section ch-agents" aria-labelledby="home-agents">
          <div className="section-heading">
            <h2 id="home-agents">Personal Agents</h2>
            <button className="quiet-button" type="button" onClick={() => store.setSheet("studio")}>
              Agent Studio
            </button>
          </div>
          <div className="ch-agent-grid">
            {slots.map((slot) => {
              const slotOrb = live ? orbStateForTaskPhase(slot.presentation.state) : null;
              return (
                <button key={slot.slot} type="button" className="t8-surface ch-agent" data-fl-card="" data-active={slotOrb ? "true" : undefined} onClick={() => store.setSheet("agents")} aria-label={`${slot.displayName}: ${slot.presentation.label}`}>
                  <WeaponCharacter
                    weapon={slot.weapon}
                    state={displayState(slot.presentation.state, live)}
                    size="compact"
                    reduced={systemReduced || store.appearance.motion !== "full"}
                    displayName={slot.displayName}
                    appearance={appearanceFor(store.characterAppearance, slot.slot)}
                  />
                  <span className="ch-copy">
                    <strong>
                      {slot.displayName}
                      {slotOrb ? <ThinkingOrb state={slotOrb} size={20} theme="auto" aria-hidden="true" /> : null}
                    </strong>
                    <small>{live ? slot.presentation.label : `Last known: ${slot.presentation.label}`}</small>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
      <section className="t8-section ch-missions" aria-labelledby="recent-missions">
        <div className="section-heading">
          <h2 id="recent-missions">Recent Missions</h2>
          <button className="quiet-button" type="button" onClick={() => store.setSheet("missions")}>
            All Missions
          </button>
        </div>
        <div className="t8-surface" data-fl-card="">
          {missions.map((row) => (
            <button
              key={row.id}
              className="ch-mission-row"
              type="button"
              onClick={() => {
                store.openMission(row.id);
                store.setSheet("missions");
              }}
            >
              {row.weapon ? (
                <WeaponCharacter
                  weapon={row.weapon}
                  state={displayState(row.presentation ?? "UNKNOWN", live)}
                  size="compact"
                  reduced={systemReduced || store.appearance.motion !== "full"}
                  displayName={row.weaponName}
                  appearance={appearanceFor(store.characterAppearance, row.slot)}
                />
              ) : (
                <span className="ch-neutral-icon" aria-hidden="true">
                  <Layers size={22} />
                </span>
              )}
              <span className="ch-copy">
                <strong>{row.title}</strong>
                <small>
                  {row.weaponName ? `${row.weaponName} · ` : ""}
                  {row.stepLabel}
                </small>
              </span>
              <span className="cx-badge">{live ? row.stateLabel : `Last known: ${row.stateLabel}`}</span>
            </button>
          ))}
          {!missions.length && <Empty title={RECENT_MISSIONS_EMPTY.title} detail={RECENT_MISSIONS_EMPTY.detail} />}
        </div>
      </section>
      <section className="t8-section ch-tasks">
        <div className="section-heading">
          <h2>Recent tasks</h2>
        </div>
        <div className="task-list t8-surface" data-fl-card="">
          {store.tasks
            .filter((row) => !row.mission)
            .slice(0, 8)
            .map((task) => (
              <TaskRow task={task} now={now} key={task.id} />
            ))}
          {!store.tasks.some((row) => !row.mission) && (
            <Empty title="No tasks yet." detail="Tasks you send from the box above show up here with their result." />
          )}
        </div>
      </section>
    </div>
  );
}

/* The starters render twice and the composition CSS shows exactly one: inside the compose card for the single-column
   homes (stack, focus), and in their own grid cell for the compositions that place them separately (bento, grid…).
   The hidden copy is display:none, so it is out of the tab order and the accessibility tree. */
function Starters({ placement }: { placement: "in" | "out" }) {
  const store = useIsland();
  const Tag = placement === "in" ? "div" : "section";
  return (
    <Tag className="ch-quick" data-placement={placement} role={placement === "in" ? "group" : undefined} aria-label="Starters">
      {QUICK_ACTIONS.map((action) => (
        <button
          key={action.id}
          type="button"
          onClick={() => {
            if (action.kind === "prefill") store.setPrompt(action.prompt);
            else store.setSheet(sheetForView(action.view));
          }}
        >
          {action.label}
        </button>
      ))}
    </Tag>
  );
}
