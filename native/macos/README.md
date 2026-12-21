# Bunny A — Native macOS Client & Runtime (Apple Silicon)

`BunnyA.app` is the native SwiftUI + AppKit workstation interface and floating **Glass Notch** for Bunny A on macOS 14+ (Apple Silicon).

## Architecture

- **Workstation Client (`native/macos/BunnyA/`)**:
  - Reads Host credentials on every request (`$BUNNY_HOST_CREDENTIALS_FILE` → `~/.local/state/Bunny-A/development/credentials.json` → `~/Library/Application Support/bunny-a/host-credentials.json` → `~/.bunny/host-credentials.json`).
  - Talks exclusively to `127.0.0.1` (`GET /state`, `GET /events` SSE stream, `POST /command` with `hostId`, `epoch`, and `operationId`).
  - Single-instance lock + Menu Bar status badge (`NSStatusItem`) + `⌘1`–`⌘0` / `⌘R` keyboard shortcuts.
  - All 12 workstation screens (Chat, Agent Dashboard with per-step Mission timeline, Projects & Team Requirements, Connected Tasks, Approval Center with `action.inspect`, Voice Studio with macOS Mic/Speech permission request, Task History with receipt-chain verification, Lotus Memory, UI Studio, Models & Apple M6 Local Ecosystem, Device Pairing, Settings).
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

# Build BunnyA.app (with AppIcon.icns and character art)
./native/macos/build.sh

# Package distributable DMG with SHA-256 manifest
./native/macos/package-dmg.sh

# Run full native macOS verification suite
node --experimental-strip-types scripts/verify-macos-native.mjs
```
