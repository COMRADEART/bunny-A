# ChatGPT / Gemini / Claude Workspace UI & Visual Automations Studio

**Why.** Bunny A's Mac workstation currently uses a horizontal top tab bar with an always-on right inspector rail and hides chats behind a small popup button and automations inside `Tasks > Automations`. Creating an automation requires memorizing `/every` syntax, and schedules can only run reminders or local file tasks. Bringing Bunny A closer to ChatGPT, Gemini, and Claude means:
1. A calm, collapsible left sidebar with **New chat**, live **Search chats**, first-class **Automations**, **Projects**, **Approvals**, **Memory**, **Tasks & Agents**, **SkyDrive**, and **Settings**, paired with a clean centered chat canvas and an optional collapsible Activity inspector drawer.
2. A **Visual Automations Studio** (ChatGPT Tasks / Gemini Scheduled Actions style) with one-click presets, a visual Create / Edit form, **Run now**, and per-automation **Run history**.
3. **Smarter scheduled actions** in the Host so schedules can run `/research` briefings and `/goal` runs in addition to reminders and local file tasks.

**Not in this round.** Browser Web UI sidebar redesign, LLM-based natural-language schedule parsing, side-by-side Claude Artifacts editor, or light-mode theme overhaul.

## 1. Host: Smarter Scheduled Actions, Run Now, Edit & Run History

Files: `ma4/proactive.ts`, `ma4/proactive.server.ts`, `ma4/proactive-commands.server.ts`, `ma4/schedule-text.ts`, `http.server.ts`.

### New schedule action types
`ScheduleSpecSchema.action` expands from `remind | task` to:
- `{ type: "remind", text: string (1..200) }` (unchanged)
- `{ type: "task", spec, envelope }` (unchanged)
- `{ type: "research", question: string (1..500) }` — runs a web research briefing via `ProactiveDeps.runResearch?: (question: string) => Promise<{ ok: true; id: string } | { ok: false; reason: string; transient?: boolean }>`. Wired in `http.server.ts` using `noResearch(false)` + `splitQuestion` + `research.plan` + `research.start`.
- `{ type: "goal", goal: string (1..1000), hours?: number (0.25..24, default 1), model?: string | null }` — runs an autonomous Goal via `ProactiveDeps.runGoal?: (input: { goal: string; hours: number; model: string | null }) => Promise<{ ok: true; id: string } | { ok: false; reason: string; transient?: boolean }>`. Wired in `http.server.ts` to `goals.start(...)`.

Security & authority invariants:
- `validateSchedule` runs `containsSecret` on `research.question` and `goal.goal`, refusing credentials.
- `decide()` evaluates `"research"` and `"goal"` through the exact same integrity, approval-hash, expiry, policy, `runsToday < maxRunsPerDay`, `overlapping`, `maxConcurrentTasks`, and `mayRunUnattended` gates as `"task"`.
- `previewSchedule` returns plain-English `willDo` and `reads` (e.g., `"Runs a web research briefing: ..."` / `"Runs a local Goal for 1 hour: ..."`) and notes if research or goal runner is unavailable.
- When `fire()` dispatches `research` or `goal`:
  - On `{ ok: true, id }`: records occurrence `outcome: "execute"`, `taskId: id` (prefixed `"research:"` or `"goal:"` so `activeTaskIds` and `settleOccurrences` distinguish them cleanly from S2-T1 `ptask-*` IDs!), marks dispatched and settled (since `ResearchDesk` and `GoalEngine` emit their own `research.completed`/`research.failed` and `goal.completed`/`goal.needs_owner` notices!), and emits `"proactive.dispatched"`.
  - On `{ ok: false, reason, transient }`: if transient and inside grace, defers; otherwise records `"fail_safe"` and emits a `task_failed` proactive notice with sanitized `reason`.

### `schedule.run_now` (workstation-only)
- Added to `PROACTIVE_ACTIONS` and `WORKSTATION_ONLY` in `proactive-commands.server.ts`. Paired phones are refused with `WorkstationRequiredError`.
- Payload: `{ id: string }`.
- Preconditions: schedule must exist, be `ACTIVE`, not expired, have a live approval whose `specSha256` matches the current spec, and `policy.enabled === true`. Never bypasses approval or integrity checks.
- Uses a unique manual occurrence key `${s.id}:manual:${now}:${shortUuid}` so it **never mutates `cursor` or `nextAt`**.
- Executes immediately (`remind` emits `reminder_due`; `task` creates & approves S2-T1 task; `research` calls `runResearch`; `goal` calls `runGoal`), records the occurrence in run history, and returns `{ schedule, outcome, reason, runId }`.

### `schedule.update` optional `approve: true`
- Workstation-only (unchanged).
- Without `approve: true`: behavior unchanged (resets state to `AWAITING_APPROVAL` and emits `approval_required` notice).
- With `approve: true`: validates and updates the spec, then immediately approves the new `specSha256` in the same operation with zero `approval_required` notice (matching `schedule.create { spec, approve: true }`).

### Structured `specSummary` & `recentRuns` in `scheduleView`
Added to each row in `proactive.schedules` (fully backward-compatible):
- `specSummary`: `{ trigger, action: sanitizedActionSummary, maxRunsPerDay, missedPolicy }` — path- and secret-sanitized so the Mac Visual Automations Studio can pre-fill the Edit form for any schedule without leaking raw envelopes or secrets.
- `recentRuns`: up to 8 most recent occurrences from `store.occurrences(s.id, 8)`:
  `{ key, at, slot, outcome, reason, taskId, manual: boolean }`.

### Typed parser additions (`schedule-text.ts`)
- `research <question>` (e.g., `every weekday at 8:00 research AI chip news`) -> `{ type: "research", question }`.
- `goal <description>` / `run goal <description>` (e.g., `every friday at 18:00 run goal polish the landing page`) -> `{ type: "goal", goal, hours: 1, model }`.
- Never guesses missing times; keeps all existing parser rules and tests passing.

## 2. Mac App: Collapsible Left Sidebar & Clean Centered Chat (`SU-B`)

Files: `WorkspaceSidebar.swift` (new), `Screens.swift`, `ChatComposer.swift`, `BunnyAApp.swift`, `MacNotices.swift`, `Models.swift` (shared stub), `HostClient.swift` (shared stub).

- **Collapsible left sidebar** (`248 pt` wide, toggle via button or `⌘\`):
  - Header: Bunny icon + `"Bunny A"` + sidebar toggle + prominent **New chat** button (`⌘N`).
  - Live **Search chats** field filtering `savedChats` by title and message text.
  - **Navigation** (`WorkstationTab`):
    - `Chat` (`⌘1`)
    - `Automations` (`⌘2` — first-class, badge showing active count)
    - `Tasks` (`⌘3` — Tasks & Agents hub; `TasksSubTab.automations` also kept working)
    - `SkyDrive` (`⌘4`)
    - `Approvals` (`⌘5`, warning count badge when pending)
    - `Memory` (`⌘6`)
    - `Settings` (`⌘,` in sidebar footer)
  - **Projects** section: lists registered projects from `store.projects`; clicking starts/focuses chat with that project selected (`composerProjectId`).
  - **Recent chats** section: grouped into `Today`, `Yesterday`, and `Earlier`; active chat highlighted; clicking opens that chat and switches to `.chat`; inline/context delete with confirmation.
  - **Footer**: Host live status dot (`Connected` / `Offline`), `HUD` quick toggle, `Settings`, and actions menu (`Glass Notch`, `Refresh Host State`, `Quit`).
- **Clean centered Chat canvas**:
  - Top bar is uncluttered: sidebar open button (when collapsed), Speaker + Model picker, `Local only` toggle, and an `Activity` toggle button for the collapsible right inspector (`OrbitActivity`) instead of permanently pinning a 310 pt right column.
  - Centered chat message stream (`maxWidth: 780`) with generous breathing room and full markdown/cards/composer support.
- `AppConfiguration` adds `sidebarCollapsed: Bool = false` and `inspectorOpen: Bool = false` with backward-compatible decoding so old `config.json` files keep all existing settings.
- `MacNotices.place(for:)` routes `schedule_triggered` clicks to `(.automations, nil)`.

## 3. Mac App: Visual Automations Studio (`SU-C`)

Files: `Automations.swift`, `AutomationsStudio.swift` (new).

- **Header**: Title `"Automations"` with subtitle count (active / waiting), quick buttons **New automation** (opens Visual Studio form) and **Type in chat** (opens Chat with `"/every "`).
- **One-click Preset Gallery** (horizontal/grid cards like ChatGPT Tasks / Gemini Scheduled Actions):
  1. **Morning brief** — Daily at 08:00 · Reminder
  2. **Research digest** — Weekdays at 08:30 · Research briefing
  3. **Hourly stand-up** — Every 2 hours from 09:00 to 17:00, weekdays · Reminder
  4. **Weekly project goal** — Fridays at 17:00 · Goal run (1 hr)
  5. **Monthly review** — Monthly on day 1 at 09:00 · Reminder
  Clicking any preset opens the Visual Builder pre-filled with that schedule so the owner can tweak title, prompt/question, time, and press **Preview & Start**.
- **Visual Create / Edit Builder**:
  - Action kind picker: `Reminder`, `Research briefing`, `Goal run`, `File summary` (when a registered folder is available).
  - Schedule kind picker: `Daily` (time + weekday chips Sun..Sat), `Every few hours` (30m..12h, start/end window, weekday chips), `Monthly` (day 1..31 + time), `Once` (date + time).
  - Live preview via `schedule.preview` showing the next 3 runs (with DST/short-month notes), what it reads, and any Host validation warnings.
  - One-click **Start automation** (`schedule.create { spec, approve: true }`) or **Save & approve** (`schedule.update { id, version, spec, approve: true }`) when editing an existing schedule.
- **Automation Rows**:
  - Action type pill (`Reminder`, `Research`, `Goal`, `File task`), plain-English state (`Runs next ...`, `Paused`, `Waits for your OK`), trigger description, and last run status.
  - Controls: **Run now** (on `ACTIVE` schedules, calls `schedule.run_now { id }`), **Edit** (opens Visual Builder pre-filled from `specSummary`), **Pause** / **Resume** / **Approve**, **Stop** (inline confirmation, no system dialog).
  - **Expandable Run History**: clicking `"History (N)"` reveals `recentRuns` timeline with time, `Manual` / `Scheduled` tag, outcome color pill, and sanitized reason.
- All copy plain English, sentence case, zero em dashes, VoiceOver labels on ambiguous controls.
