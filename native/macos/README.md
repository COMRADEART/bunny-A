# Bunny A — Native macOS Client & Runtime (Apple Silicon)

`BunnyA.app` is the native SwiftUI + AppKit workstation interface and floating **Glass Notch** for Bunny A on macOS 14+ (Apple Silicon).

## Architecture

- **Workstation Client (`native/macos/BunnyA/`)**:
  - Reads Host credentials on every request (`$BUNNY_HOST_CREDENTIALS_FILE` → `~/.local/state/Bunny-A/development/credentials.json` → `~/Library/Application Support/bunny-a/host-credentials.json` → `~/.bunny/host-credentials.json`).
  - Talks exclusively to `127.0.0.1` (`GET /state`, `GET /events` SSE stream, `POST /command` with `hostId`, `epoch`, and `operationId`).
  - Single-instance lock + Menu Bar status badge (`NSStatusItem`) + `⌘1`–`⌘0` / `⌘R` keyboard shortcuts.
  - All workstation screens, including Chat (with `/every`, `/remind`, and `remind me` typed automation drafting), Agent Dashboard with per-step Mission timeline, Projects & Team Requirements, Connected Tasks, Automations (`Tasks > Automations`), Approval Center with `action.inspect`, Voice Studio with macOS Mic/Speech permission request, Task History with receipt-chain verification, Lotus Memory, UI Studio, Models & Apple M6 Local Ecosystem, Device Pairing, and Settings (including **Settings > General > Mac notifications**).
- **Native Mac Notifications (`MacNotices.swift`)**:
  - Opt-in toggle under **Settings > General > Mac notifications** (`AppConfiguration.macNotices`, off by default). Enabling it requests `UNUserNotificationCenter` authorization and enables Host notification preferences (`notification.prefs`); if macOS refuses or revokes permission, `NoticeProblemRow` explains why and offers **Open System Settings**.
  - Evaluates live SSE events whose type matches `noticeTypes` (kept in sync with the Host's `NOTICE_EVENT_TYPES` and verified by unit test) via `POST /command` (`notification.decide`), inheriting Host quiet hours, privacy redaction, and deduplication.
  - Drops events older than 15 minutes, suppresses non-reminder banners while Bunny is frontmost, falls back to an in-app reminder toast when banners are off, and routes clicks to Approvals (`approval_needed`), `Tasks > Automations` (`schedule_triggered`), or Chat (all other categories).
  - **Non-bundled binary guard:** `SystemNoticeCenter.make` returns `nil` whenever the process is not running inside a `.app` bundle with a bundle identifier so calling `UNUserNotificationCenter.current()` never aborts standalone Swift binaries during `UITests/run-ui-tests.sh`.
- **Typed Automations & Automations Screen (`Automations.swift`)**:
  - **Chat drafting:** `/every ...`, `/remind ...`, and messages starting with `remind me ...` (in Auto or Ask mode) send `schedule.draft` to the Host and render `InlineAutomationCard` with the interpreted summary, next three run times, read scope, and **Start it** / **Cancel** buttons. **Start it** sends an idempotent `schedule.create` with `approve: true` (using a persisted `operationId` and pre-create snapshot check to prevent duplicates after uncertain responses).
  - **`Tasks > Automations` (`AutomationsScreen`):** Lists active, awaiting-approval, paused, and finished schedules with status and last-attempt details, supports **Approve**, **Pause**, **Resume**, and confirmed **Stop**, shows recent reminders/results with **Dismiss** (`proactive.notification.dismiss`), and notes any browser-managed monitors.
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
