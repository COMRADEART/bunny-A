# Bunny A

A local-first AI workstation for Mac and Windows, with companions for Android, iPhone and any phone browser.

- **Runs on your computer.** Local models run through Ollama. Hosted models can use an API key or a signed-in provider account. Choose **Local only** to keep model requests on your computer.
- **You approve what matters.** Review proposed Missions before they run. Mac web research waits for **Search the web** before sending questions to Claude and using your plan.
- **Works for hours on its own.** Give it a goal: it plans, writes, opens the result in a locked-down browser, and repairs what is wrong.
- **Your phone as a remote.** Pair with a one-time code to follow work and send prompts over HTTPS.

| To read | |
|---|---|
| How to use every feature | [docs/GUIDE.md](docs/GUIDE.md) |
| What is open, and what was decided against | [BUNNY_A_TODO.md](BUNNY_A_TODO.md) |
| Rules for contributors and agents | [AGENTS.md](AGENTS.md) |

## Architecture

One Host process holds the state and does the work. Every app is a window onto it.

```text
+----------------------+  +----------------------+     +---------------------------------------+
|  Mac app (SwiftUI)   |  |  Windows app (WPF)   |     |  Android app, iPhone app, phone page  |
|  with Glass Notch    |  |  with Glass Notch    |     |  paired devices, limited rights       |
+----------+-----------+  +-----------+----------+     +-------------------+-------------------+
           | 127.0.0.1, authenticated |                                    | HTTPS, private address
           v                          v                                    v
+----------------------------------------------------------------------------------------------+
|                               Bunny Host (Node.js / TypeScript)                              |
|  Goals - Missions - Security rounds - Approval Center - Model router - Memory - SkyDrive     |
|  Voice - Device pairing - Web UI (TanStack Start + React 19)                                 |
+----------------------------------------------------------------------------------------------+
```

- **Host** (`src/lib/bunny-host/`, `src/lib/bunny-missions/`): goals, missions, approvals, routing, SQLite state, voice worker, contained processes and device pairing.
- **Web UI** (`src/components/island/`, `src/routes/`): served by the Host for the browser and the phone page.
- **Mac app** ([native/macos/](native/macos/README.md)) and **Windows app** ([native/windows/](native/windows/README.md)): native apps that talk only to `127.0.0.1`.
- **Android** ([android/](android/README.md)) and **iPhone** ([ios/](ios/README.md)): native companions without a WebView.

### One look

The glass theme in `src/lib/bunny-host/ui-theme.ts` is the only source of colours. The native apps keep a copy, and
`native-palette.test.ts` fails when one drifts. Every web page uses `PageHeading` and is titled with its name in the
menu; `page-shape.test.ts` holds that.

## Repository Layout

| Path | Description |
|---|---|
| `src/lib/bunny-host/` | Host core: routing, agents, approvals, devices, voice, and co-located tests |
| `src/lib/bunny-missions/` | Mission engine, staging, and remote-authority rules |
| `src/components/island/`, `src/routes/` | Web UI (TanStack Start + React 19) |
| `tools/bench/` | Measuring code only; the product never imports it |
| `scripts/` | Development Host launcher, packaging, verification, and CI helpers |
| `native/macos/` | `BunnyA.app` SwiftUI client and glass notch |
| `native/windows/` | `BunnyA.exe` WPF client and glass notch |
| `native/voice/` | Native voice worker shim and pinned runtime metadata |
| `android/` | Native Android companion and JVM tests (`android/tests/`) |
| `ios/` | Native iPhone and iPad companion and its tests |
| `install/` | Release launcher and `release-pin.json` manifests |
| `docs/` | The guide, architecture docs, qualification records (`docs/ux/`, `docs/roadmap/`) and milestone reports (`docs/reports/`). Old screenshots are on an [archive branch](docs/ARCHIVE.md) |

## Local Development Setup

### Prerequisites

- **Node.js 24+** (with `npm`)
- **macOS 14+** on Apple Silicon with the command line tools, or **Windows 10/11**. The full tests run on both; each app builds on its own system
- On Windows: **.NET 8 SDK** (version pinned in [global.json](native/windows/BunnyA/global.json)) for building `native/windows/`
- On Windows: **MinGW-w64 GCC** (`gcc` on `PATH` or `BUNNY_NATIVE_CC`) for compiling the Windows owned-process helper (`npm run pretest`)
- **Ollama** (optional) for running local models

### Install & Run

```sh
npm ci
npm run host             # Start the local development Host
npm run dev              # Start the Vite / TanStack Start dev server (revert src/routeTree.gen.ts unless routes changed)
```

### Verification & Builds

```sh
npm run typecheck        # TypeScript check (tsc --noEmit)
npm run lint             # ESLint across the repository
npm run test:ui          # Fast island UI model tests
npm run test:ma4         # MA4 routing, approvals, tool-calling, and workflow tests
npm test                 # Full regression suite (runs pretest native builds first)
npm run build            # Production web build
```

Apps on a Mac:

```sh
npm run build:ownership && npm run build:voice   # process helper and voice worker
./native/macos/build.sh                          # BunnyA.app
./scripts/build-android.sh                       # Android APK, runs the JVM tests
./scripts/test-ios.sh                            # iPhone tests; building the app itself needs Xcode
npm run companion:build && npm run companion     # the phone page, on 127.0.0.1:8084
```

Apps on Windows (PowerShell):

```powershell
# Windows WPF client & MSIX package
.\native\windows\build.ps1
.\scripts\package-bunny-msix.ps1

# Android companion APK / AAB (runs JVM tests)
.\scripts\build-android.ps1
.\scripts\build-android-aab.ps1
```

> **Note:** When running device or rig tests, isolate state with `BUNNY_HOST_DATA_DIRECTORY` pointing to a scratch folder rather than touching an installed Host's state.

## Install (End Users)

- **Mac:** build it from this repository for now, as above.
- **Windows 10/11:** Microsoft Store (coming with the public beta).
- **Android 8+:** test version on the [releases page](https://github.com/COMRADEART/bunny-A/releases); Google Play is coming with the public beta.
- **iPhone, or any phone without installing:** the phone page. See [the guide](docs/GUIDE.md#your-phone).

## Help & Policies

- Questions and bugs: https://github.com/COMRADEART/bunny-A/issues
- Security reports: [SECURITY.md](SECURITY.md)
- Privacy: [PRIVACY.md](PRIVACY.md) · License: [LICENSE](LICENSE) · Open-source notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- Historical milestone & acceptance reports: [docs/reports/](docs/reports/)
