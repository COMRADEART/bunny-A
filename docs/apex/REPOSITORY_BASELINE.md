# APEX-0 — Repository Baseline

**Pinned:** `main` @ `8f2a3488a2741ca42704456d59e074365861a976` (2026-11-30). This is the E6R-R4 freeze cut for candidate `28.0.0-beta.1` (see `docs/ux/e6r-r4/RELEASE_CUT_RECORD.md` in the owner's working tree; untracked at the time of writing).
**Active release pin:** `install/release-pin.json` unchanged (v26). APEX did not touch either pin.

## Repository state

| Item | Value |
|---|---|
| Open PRs | #134 Android on-device voice (draft, post beta.1); #120, #135–#138 Dependabot |
| Recently merged | #133, #132, #131, #130, #129 (dependency freeze), #109 notch mixed-DPI, #108 Android hardening, #107 E6R-R3 attended |
| GitHub milestones | none defined. Existing plan uses masterplan M1–M6 and E6R-R* rounds |
| CI workflows | `ci.yml`, `native-windows-preview.yml`, `native-android-preview.yml` |
| Host source | `src/lib/bunny-host/`, 182 entries (code + co-located tests), `ma4/` subsystem, `voice/` |
| Missions | `src/lib/bunny-missions/` (authorization, staging, scheduler, team coordination) |
| Native Windows | `native/windows/BunnyA/` WPF: MainWindow, NotchWindow, FrameMeter, Services (NotchModel, NotchPlacement, NotchVoice, CharacterArt, HostClient, ConfigService) |
| Android | `android/app`, package `com.routeragent.jev`, 10 Java sources, 8 JVM tests, `INTERNET` permission only |
| Architecture of record | `docs/roadmap/BUNNY_A_PRODUCT_MASTERPLAN.md` §3 (dependency map, Tracks A–J); `docs/MA0_*.md` |

## Software gates measured on this baseline (local, Windows 11, this machine)

| Gate | Result | Wall time |
|---|---|---|
| `npm run typecheck` | PASS | 0.2 min |
| `npm run lint` | PASS (0 errors, 21 warnings: `react-refresh/only-export-components`) | 0.2 min |
| `npm run test:ui` | PASS: 480 / 480 | 0.0 min |
| `npm test` (full regression incl. pretest builds) | PASS, exit 0; final segment `test:ma4` 319 tests, 296 pass, 23 skipped (live-only), 0 fail | 19.9 min |

The run included the two new APEX test files on the working tree (`scripts/apex-*.test.mjs`). Native Windows build, Android build and JVM tests were **NOT_RUN** in APEX-0; the E6R-R4 cut record reports them green on the same SHA.

## Performance baseline

**NOT_RUN.** No §22 metric (Host startup, idle CPU/memory, routing p95, retrieval p95, voice latency, frame time) has a reproducible measurement script in the repository. Capability `PRF-01` tracks this, and it is the first APEX-1 task. The only voice latency on record is ≈6.5 s P50 under load (MA5-S2 4R1, owner session note). That is far from the 500 ms target, and it was measured outside APEX.

## Known open items carried in from E6R-R4

1. Attended: TalkBack, Narrator, W-ATT-4 voice interruption.
2. Store / elevated-trust install for W-ATT-5 and `bunny-a://`.
3. Production Authenticode, Partner Center CN, Play upload key (owner-held).
4. Candidate pin re-cut after attended; pin promotion only with owner approval.
5. PR #134 waiting on the owner's RECORD_AUDIO permission decision.

## Findings from reconnaissance

- `cmdk` is declared in `package.json` but nothing under `src/` imports it (no command palette, `UIX-07`).
- No JEPA code or model artifact exists anywhere in the repository (`RTR-08`). §7's JEPA evaluation needs the artifact from wherever it lives today.
- No circuit-breaker, OCR, vector-retrieval, fullscreen-detection or NPU-runtime code was found by search. See `FEATURE_SUPERSET.json` entries with `basis: search-only`.
