# Bunny A: what is open, and what was decided

The one list for `bunny-A`. How to use Bunny is in [docs/GUIDE.md](docs/GUIDE.md); what was changed is in the pull requests.
Phase 1 checks updated on 2026-12-27. See the [baseline, failures and rerun instructions](scripts/quality/README.md).

## Phase 5 platform checks · 2026-12-28

See the [verification instructions](scripts/quality/README.md#phase-5-platform-verification). The Apple Silicon development build passed local installation, upgrade, recovery and rollback. Chromium, an Android emulator and a physical Samsung on Android 17 over USB passed pairing and revocation with isolated test Hosts. The iOS core passed its checks. Windows testing was excluded from this round.

- [ ] E2 · Verify the Android app over private Wi-Fi, the iPhone app and mobile browsers. Require the Xcode app build before claiming iOS readiness.
- [ ] E3 · Verify microphone capture, interruption, stop and playback with a consenting tester.
- [x] E4 · The eight-hour run exited 0 with 24 completed tasks, 48 model calls and zero unfinished. After cycle four the heap grew 2.17 MiB and resident memory grew 2.25 MiB.

## Phase 6 · Mac pilot and decision

- [ ] F1 · Recruit ten consenting first-time users and observe their first project update without coaching. Collect voluntary feedback for 14 days.
- [ ] F2 · Keep the Mac candidate frozen, record test evidence and retest after any allowed fix.
- [ ] F3 · Decide from measured use, failed tasks, hardware coverage and rollback evidence. Keep pilot data local.
- [ ] Phase 7 · After the pilot decision, prioritize the biggest observed issues and verify fixes with the affected users.

## Open

Only you can do these:

- [ ] **Try the Windows app on a real Windows PC**, above all its security page. GitHub's Windows machine builds it and its tests pass.
- [ ] **Pair a real phone** through the private address of the phone page.
- [ ] **Decide on fewer pages, names and themes.** The browser menu has 26 pages and there are 22 themes. A draft comes first; nothing is
  merged or renamed before you have seen it.

Bunny's code:

- [ ] **Remove the rest of the old platform**: its sign-in (`src/lib/auth`), its connectors (`src/lib/app-data`) and the `.grok` folder. Its part in
  the web pages is gone. The build still reads `.grok/app-env.json`, so one at a time.
- [ ] **Split the largest files**, one at a time.
- [ ] **One engine for running work** instead of several. Last, because everything depends on it.
- [ ] **Goals:** the original grades-page review timed out. Its prompt and trace are missing. A [replacement grades workload](scripts/quality/README.md) passed three consecutive browser checks, including edit and reload. The original timeout remains unexplained.
- [ ] **iPhone app:** its tests pass, but the app itself has to be built with Xcode, which is not on this Mac.

## Decided

| What | Decision |
|---|---|
| One shared memory | Steps 1 to 4 built: the chat, tasks and Missions read it, found by meaning; the Mac chat finds out whether a request needs an answer, work or research (Auto); categories made by typing (`/category`) choose the agent and the notes for work; Bunny suggests sentences worth remembering, which the owner keeps or drops. Next: several agents for research. Design: `docs/superpowers/specs/2026-12-25-shared-memory-design.md`. |
| Background jobs | Not built (2026-12-25). Automations and Goals already cover scheduled and long work. |
| `llama-server` instead of Ollama | Not used. Same model and text: 44.0 tokens a second against Ollama's 48.8, and it cannot load `inkling-2-mini`. |
| Gemini as a fallback | Not possible for now. Bunny can check a Google key but cannot run work on Gemini. |
| Sharing work across several API keys | Not built, so that no provider's limits are worked around. |
| Security data on phones | Not sent to phones unless you ask for it. |
| Old screenshots and logs | On an archive branch, see [docs/ARCHIVE.md](docs/ARCHIVE.md). |

## Done since 2.4.0

- **Only Bunny's own code in Bunny's pages.** Every web page loaded a script from the platform the project was first made on. It is gone, and the browser
  now refuses code from other sites. An installed phone page is called Bunny-A and has Bunny's icon.
- **Approving a Codex request works on a Mac.** A check meant for Missions also stopped normal requests, and no Codex on a Mac passes it. Missions are as
  strict as before. An approval that does not go through now says why, on the request itself.
- **Missions and tasks are named after what was asked**, not "<context>" or "Execute this approved plan:".
- **Tokens used** are shown for today, for each goal and for each security round.
- **Goals** open the pages they write, use them, and repair what is wrong. They survive a restart and wait out trouble with Ollama.
- **Security rounds** in the Mac app, the browser and the Windows app: look, apply, undo.
- **Automations:** switched-off ones stay off, one event starts one run, and five minutes means five minutes.
- **Models:** small jobs go to the quick local model, long texts are measured properly, and `/models` shows which model is best at what.
- **Phone page** that starts when you log in, reachable at a private address.
- **One look:** the Mac, iPhone, Windows and Android apps have the colours of the web page; all web pages have the same shape.
- **Smaller repository:** 230 MB of old screenshots and 32 unused packages are out.
