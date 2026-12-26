# Bunny A: what is open, and what was decided

The one list for `bunny-A`. How to use Bunny is in [docs/GUIDE.md](docs/GUIDE.md); what was changed is in the pull requests.
Last checked on 2026-12-25.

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
- [ ] **Goals:** a grades page ran out of time in its last review and has not been repeated on the current code.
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
