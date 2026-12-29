# Bunny A — Native macOS Client & Runtime (Apple Silicon)

`BunnyA.app` is the native SwiftUI + AppKit workstation interface and floating **Glass Notch** for Bunny A on macOS 14+ (Apple Silicon).

## Project layout preview

Choose **View → Preview project layout** to try the new navigation. Turn it off in the same menu or choose **Use classic layout** from the top bar. Classic remains the default. The preview follows the Mac appearance. Your notch theme and commands stay in place.

- **Projects** groups registered folders, Mission results, all SkyDrive files and work history. Use **Chat** beside a folder to select it. Open a verified result to have the Host recheck that revision. Unverified or unassigned results have no Open action.
- **Work** (⌘3) and **Approvals** (⌘5) are accessible with the sidebar collapsed. Stop targets the named job. With several jobs the menu asks which to stop. Press ⌥⌘. to choose a job by name, or Escape to cancel.
- Expand a mission in **Work** for its timeline, saved outputs, checks and unfinished steps. **Other work** shows the states observed for connected tasks, research, schedules and other engines. **Stop unconfirmed** means the client has no final result yet. Check the same item when the Host reconnects. Changes may already be on disk.
- If a project file changes after a direct write preview, create a fresh plan and review the new proposal. An interrupted chat answer can be retried in the composer. If saving fails, keep the window open, free up space and choose **Retry save**.
- Press ⌘K to focus sidebar search, even when collapsed. Enter a current or original tool name and press Return. **Files** is SkyDrive (⌘4). **Model briefing** is SkyDive. It uses the model’s knowledge without checking web sources. For source checks, use web research and review the questions before authorizing Claude. **Quick assistant** opens the Live Skydive HUD.
- An empty chat reports the local model status. Press ⌘L to focus the message from any section. **Draft a project update** fills an editable example. Choose a project and review the draft before sending. Preparing the example does not approve work.
- The [observation guide](../../docs/ux/phase2/observation.md) describes the unassisted comparison. Human acceptance is pending.

Run the Mac UI suite with `bash native/macos/UITests/run-ui-tests.sh`. Use `node scripts/quality/mac-smoke.mjs native/macos/build/BunnyA.app --preview` to check a test build with an isolated Host and preview preferences.

## Architecture

- **Workstation Client (`native/macos/BunnyA/`)**:
  - Reads Host credentials on every request. If set, `$BUNNY_HOST_CREDENTIALS_FILE` is the only location used. Otherwise it tries (`~/.local/state/Bunny-A/development/credentials.json` → `~/Library/Application Support/bunny-a/host-credentials.json` → `~/.bunny/host-credentials.json`).
  - Talks exclusively to `127.0.0.1` (`GET /state`, `GET /events` SSE stream, `POST /command` with `hostId`, `epoch`, and `operationId`).
  - Single-instance lock + Menu Bar status badge (`NSStatusItem`) + keyboard shortcuts (`⌘\`, `⌘N`, `⌥⌘I`, `⌘1`–`⌘7`, `⌘,`, `⌘G`, `⌘R`).
  - All workstation screens, including Chat (centered layout with `/every`, `/remind`, and `remind me` typed automation drafting and collapsible Activity inspector), top-level Visual Automations Studio (`Automations`, `⌘2`, also available under `Tasks > Automations`), Agent Dashboard with per-step Mission timeline, Projects & Team Requirements, Connected Tasks, Approval Center with `action.inspect`, Voice Studio with macOS Mic/Speech permission request, Task History with receipt-chain verification, Lotus Memory, UI Studio, Models & Apple M6 Local Ecosystem, Device Pairing, and Settings (including **Settings > General > Mac notifications**).
- **Collapsible Workspace Sidebar (`WorkspaceSidebar.swift`)**:
  - Collapsible 248 pt left sidebar toggled via the header button or `⌘\`, paired with a clean centered Chat canvas (`ChatComposer.swift`) and an optional collapsible Activity inspector (`⌥⌘I`).
  - Includes a prominent **New chat** button (`⌘N`), live **Search chats** filtering saved chats by title and message text (`SidebarHelper.filterChats`), primary navigation (`⌘1` Chat, `⌘2` Automations with active count badge, `⌘3` Tasks & Agents, `⌘4` SkyDrive, `⌘5` Approvals with pending count badge, `⌘6` Memory, and `⌘,` / `⌘7` Settings), a **Projects** quick-jump list (sets `composerProjectId` and opens Chat), **Recent chats** grouped into `Today`, `Yesterday`, and `Earlier` (`SidebarHelper.groupChats`) with inline delete confirmation, and a footer with Host connection status, Live Skydive HUD toggle, and workstation actions menu.
  - Persists `sidebarCollapsed` and `inspectorOpen` in `config.json` (`AppConfiguration`), using backward-compatible per-field decoding so older `config.json` files retain all existing settings.
- **Native Mac Notifications (`MacNotices.swift`)**:
  - Opt-in toggle under **Settings > General > Mac notifications** (`AppConfiguration.macNotices`, off by default). Enabling it requests `UNUserNotificationCenter` authorization and enables Host notification preferences (`notification.prefs`); if macOS refuses or revokes permission, `NoticeProblemRow` explains why and offers **Open System Settings**.
  - Evaluates live SSE events whose type matches `noticeTypes` (kept in sync with the Host's `NOTICE_EVENT_TYPES` and verified by unit test) via `POST /command` (`notification.decide`), inheriting Host quiet hours, privacy redaction, and deduplication.
  - Drops events older than 15 minutes, suppresses non-reminder banners while Bunny is frontmost, falls back to an in-app reminder toast when banners are off, and routes clicks to **Approvals** (`approval_needed`), the top-level **Automations** tab (`schedule_triggered`), or **Chat** (all other categories).
  - **Non-bundled binary guard:** `SystemNoticeCenter.make` returns `nil` whenever the process is not running inside a `.app` bundle with a bundle identifier so calling `UNUserNotificationCenter.current()` never aborts standalone Swift binaries during `UITests/run-ui-tests.sh`.
- **Errors (`ErrorReports.swift`)**:
  - **Settings > Errors** shows the list the Host keeps of everything that did not work (`errors.list`), with **Mark as fixed** (`errors.fixed`), **Open again** (`errors.reopen`), **Copy** for whoever repairs it, and **Clear fixed** (`errors.clear_fixed`). It says so when the Host does not answer or is too old to know the list; "No errors" appears only when the Host said so.
  - A live `error.reported` event reads the list again and shows a short message inside the app, at most one a minute and never for events older than 15 minutes. It is not a macOS notification, so it is not in `noticeTypes`.
  - Crashes of the app itself: once the Host is connected, new `BunnyA-*.ips` files in `~/Library/Logs/DiagnosticReports` (and its `Retired` folder, where macOS moves them within a day) are told to the Host (`errors.report`): the kind of the exception, the first twelve function names, the time and the version, nothing else. The time of the newest one the Host has taken is `crashesToldAt` in `config.json`; the first start only remembers the current time.
- **Answers in the chat (`HostClient.swift`, `followAnswer`)**: an answer that runs as a Host task is followed until the task has ended, also through an approval. Leaving the chat, or a Host that is away for two minutes, ends the wait. After Stop the chat waits until the Host says how the task ended, and only then shows "stopped". An answer that was cut off keeps its text, and a line under it says why it ends there.
- **Visual Automations Studio & Typed Automations (`AutomationsStudio.swift`, `Automations.swift`)**:
  - **Visual Automations Studio (`AutomationsStudio.swift`, rendered inside `AutomationsScreen`):** First-class **Automations** (`⌘2`) sidebar tab (also accessible via `Tasks > Automations`). Provides 5 one-click presets (`Morning brief`, `Research digest`, `Hourly stand-up`, `Weekly goal sprint`, `Monthly check-in`) and an inline Create/Edit builder (`AutomationStudioPanel`, `AutomationSpecBuilder`) supporting `Reminder`, `Research briefing`, and `Goal run` actions across `Daily`, `Every few hours`, `Monthly`, and `Once` triggers.
  - **Host command integration:** Calls `schedule.preview` for live next-3-runs preview, read scope, and validation warnings; `schedule.create` with `{ spec, approve: true }` on **Start automation**; `schedule.update` with `{ id, version, spec, approve: true }` on **Save changes** (pre-filled from `specSummary`); and `schedule.run_now` on **Run now** for `ACTIVE` schedules without mutating `cursor` or `nextAt`.
  - **Run history & controls:** Each row shows an action type pill, plain-English state, **Run now**, **Edit**, **Approve** / **Pause** / **Resume** / confirmed **Stop**, and an expandable **History (N)** timeline (`AutomationRunHistoryView`) rendering `recentRuns` (up to 8 entries with timestamp, outcome badge, `Manual` tag, and sanitized reason), alongside dismissible reminders/results (`proactive.notification.dismiss`) and browser-managed monitor notes.
  - **Chat drafting (`Automations.swift`):** `/every ...`, `/remind ...`, and messages starting with `remind me ...` (in Auto or Ask mode, including `research <question>` and `run goal <text>` / `goal <text>`) send `schedule.draft` to the Host and render `InlineAutomationCard` with the interpreted summary, next three run times, read scope, and **Start it** / **Cancel** buttons. **Start it** sends an idempotent `schedule.create` with `approve: true` (using a persisted `operationId` and pre-create snapshot check to prevent duplicates after uncertain responses).
- **Floating Glass Notch (`NotchPanel.swift`)**:
  - Non-activating top-most `NSPanel` with `NSVisualEffectView` dark glass, live Host `uiTheme.notch` tokens, per-slot character skins (`glossy`/`cel`/`arcade`/`comic`/`pixel`) + 30 fps weapon animations (honoring macOS Reduced Motion), edge-snapping (`Top`/`Bottom`/`Left`/`Right`), collapse/expand, and fullscreen auto-yield.
- **Native macOS Owned-Process Helper (`native/bunny-owned-process-macos.c`)**:
  - Pure C11 Node-API v8 module using POSIX `setpgid`/`killpg` + Apple `<libproc.h>` kernel process-group accounting and Unix domain stdio sockets, with SHA-256 build proofs.
- **Native macOS Voice Worker (`native/voice/BunnyVoiceWorkerMac.swift`)**:
  - Implements `bunny-voice/1` inside `OwnedProcessGroup` with CoreAudio enumeration, `AVAudioEngine` hardware VoiceProcessingIO AEC, on-device `SFSpeechRecognizer` + MLX Whisper fallback, and `AVSpeechSynthesizer` + local Kokoro-82M (`mlx-audio`) neural TTS.

## Build, Package & Verify

```bash
# Build native macOS Node-API helper & Swift voice worker
npm run build:ownership
npm run build:voice

# Build BunnyA.app (links -framework UserNotifications along with AppIcon.icns and character art)
./native/macos/build.sh

# Package distributable DMG with SHA-256 manifest
./native/macos/package-dmg.sh

# Run full native macOS verification suite
node --experimental-strip-types scripts/verify-macos-native.mjs
```
