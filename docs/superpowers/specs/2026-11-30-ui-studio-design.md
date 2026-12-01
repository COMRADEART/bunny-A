# UI Studio (OpenUI-style UI generator) — Design

**Date:** 2026-11-30 · **Status:** draft for owner approval · **Project 1 of 3** (A: UI Studio → B: "Polish as team mission" → C: optional wandb/openui link)

## Intent

The owner wants Bunny's agents to have an OpenUI-style UI generator: describe a screen in plain words, an agent builds it, the owner sees it rendered live, refines it by chatting ("make the header darker", "add a login form"), and takes the code away. Assumed use (the owner did not object): both prototyping Bunny's own screens and building pages for other projects, so a plain self-contained HTML page is the first export. It lands in the web Island first and in the Windows app after.

## Goals

1. Describe → generate → **live preview** → refine by instruction → repeat, with every version kept and selectable.
2. Generation goes through **BunnyRouter as an ordinary Host task**: routing, privacy constraints (including local-only), launch approval, usage accounting and provenance behave exactly as for any other task.
3. A **locked-down preview** that cannot reach the network, the Host, the Island's cookies/storage or the parent page.
4. Export: **Download .html** (instant) and **Save to project** (workstation-only, inside a registered project folder, never a silent overwrite).
5. Windows app (phase 2 of this project): a UI Studio tab listing designs and versions, **Open preview** in the default browser, **Copy HTML**.

## Non-goals (this project)

React/Svelte export · multi-file apps · screenshot/image-to-UI · image generation · collaborative editing · B (team-mission polish) and C (wandb/openui link) · a WebView2 native preview (separate later decision: it would be the WPF app's first package dependency).

## Anti-goals (failure even if it "works")

- A preview that can make network requests, read Bunny's session, or script the parent page.
- A second router, model config or provider path beside BunnyRouter.
- Any file written without the owner pressing Save on the workstation, or an existing file overwritten without an explicit confirm.
- Generated pages or prompts leaving the machine other than through the provider BunnyRouter already chose under the owner's constraints (no telemetry).

## Constraints from the codebase

- Host actions follow the existing `command(action, data)` pattern in `src/lib/bunny-host/http.server.ts`; workstation-only actions throw `WorkstationRequiredError` for paired devices (see `widgets.layout`).
- Small Host stores follow `WidgetStore` (`widgets.server.ts`): tables created with `CREATE TABLE IF NOT EXISTS`, a row in `migrations`, and they must initialise before the boot schema marker is recorded (see the note above `refreshStateMarker` in `http.server.ts`).
- HTML extraction already exists: `extractOutput("html", raw)` in `src/lib/bunny-missions/team.ts`. The team engine's `htmlProblems` is **not** reused as-is (*my call*): it rejects any external `href`, so it would reject ordinary footer, social and `mailto:` links that pages for other projects need. UI Studio has its own `studioHtmlProblems` in `ui-studio.ts`. It requires a complete `<html>…<body>…</html>` document and rejects only constructs that **load** something: external `src`/`srcset`/`poster`/`data`, `<link href>` stylesheets/fonts/icons, CSS `url(http…)` and `@import`, `<iframe>/<object>/<embed>/<base>`, `<meta http-equiv=refresh>`, and `fetch(`/`XMLHttpRequest`/`WebSocket`/`EventSource`/`import(`/`navigator.sendBeacon`. Plain `<a href>` links are allowed; the preview neutralises them, and they work normally once exported. `team.ts` is unchanged.
- Path safety helpers: `canonical`, `within` in `src/lib/bunny-missions/paths.server.ts`.
- Tasks: `TaskManager.submit()` (`manager.server.ts`) is synchronous; a task's final text is `OrchTask.output`; a tool-free task has no `cwd` and `executionScope: { access: "read" }`.
- UI truthfulness rule (masterplan §3): Island views read Host state through `host-stream.ts` → `*-model.ts` → view; models carry the tests.

## Approaches considered

| | Approach | Trade-off | Decision |
|---|---|---|---|
| A | **UI Studio surface** on Host tasks + sandboxed preview + versions | New security-sensitive preview code; chat-speed iteration | **Chosen** (this project) |
| B | Agent-team "design mission" (planner → implementer → reviewer → write) | Reuses the team engine completely; minutes per round | Chosen as project 2, layered on A ("Polish as team mission") |
| C | Embed wandb/openui | Second Python/React app and model config: violates "BunnyRouter stays authoritative / no competing orchestration" | Chosen as project 3 **only** as an optional link to a user-run OpenUI (detect, open, import a page) |

## Design

### Data (new `UiStudioStore`, `src/lib/bunny-host/ui-studio.server.ts` + pure `ui-studio.ts`)

- `ui_designs(id TEXT PK, title TEXT, project_id TEXT NULL, created_at, updated_at)`
- `ui_versions(id TEXT PK, design_id TEXT, n INTEGER, instruction TEXT, html TEXT NULL, html_sha256 TEXT NULL, problems TEXT, task_id TEXT, state TEXT, provider TEXT NULL, model TEXT NULL, created_at, finished_at NULL)`
  - `state`: `generating` (task submitted) → `ready` (HTML extracted, `problems` empty) | `rejected` (task finished but no complete page, or the Studio check failed; `problems` lists why) | `failed` (task failed/stopped; error copied from the task).
  - `raw_reply TEXT NULL`: for `rejected` versions only, the last 64 KB of `task.output`, copied when the version settles (tasks can be pruned). It can be inspected and copied in the UI, but not exported or saved (*my call*).
  - `local_only` lives on the **design** (`ui_designs.local_only INTEGER`), not per call. It is set at create and inherited by every refine. Turning it off needs an explicit confirm in the UI ("Later versions of this design may be sent to cloud models") (*my call*).
- **Try again** (`ui.version.retry {versionId}`): a `rejected` or `failed` version can be re-run with the same base and instruction, creating a new version.
- Limits (my call, adjustable): title ≤ 120 chars, instruction ≤ 4,000 chars, HTML ≤ 512 KB, ≤ 50 versions per design (oldest non-first versions pruned), ≤ 200 designs.

### Host actions (all writes workstation-only)

| Action | Effect |
|---|---|
| `ui.design.create {title?, prompt, projectId?, localOnly?}` | Creates the design and version 1 in `generating`, submits a tool-free task (see prompt below) through `manager.submit` with `constraints.localOnly` from the design, and links `task_id`. **`projectId` is only the default save target. It is never passed to `submit`**, so the generation task has no `cwd`, no project context and no tools (*my call*). Title defaults to the first words of the prompt. |
| `ui.design.refine {designId, fromVersion, instruction}` | New version n+1 in `generating` from version `fromVersion`'s HTML + the instruction, using the design's `local_only`. Refused if `fromVersion` is not `ready`, or if its HTML exceeds **24 KB** ("This page is too large to refine reliably; start a new design or refine an earlier, smaller version"). No `contextTokens` constraint is passed, for the same reason as output size (*my call*). |
| `ui.design.set_local_only {designId, localOnly, confirmed}` | Changes the design's local-only flag. Turning it off requires `confirmed: true`. |
| `ui.design.rename`, `ui.design.delete` | Delete removes the design and all versions (no task is touched). |
| `ui.version.get {versionId}` | Returns one version **with** its HTML and, for `rejected`, its raw reply (the `/state` snapshot carries only metadata, never HTML). **Workstation-only in v1**: paired devices get no UI Studio actions (no `DEVICE_RIGHTS` entries), and `uiStudio` is omitted from device projections (*my call*; can be opened up later). |
| `ui.version.save {versionId, projectId, relativePath, overwrite}` | Writes the version's exact HTML to `<project root>/<relativePath>` of **any registered project** (defaulting to the design's). Refuses: non-`ready` versions; unknown or unavailable projects; paths escaping the project root (`canonical` + `within`); non-`.html/.htm` targets; an existing file unless `overwrite: true`. Emits a Host event with path + sha256. |

The `/state` snapshot gains `uiStudio: { designs: [{ id, title, projectId, updatedAt, versions: [{ id, n, instruction, state, problems, provider, model, taskId, createdAt }] }] }`.

**Completion.** The Host, not the client, records results: when a task linked to a `generating` version reaches a terminal state, the store extracts with `extractOutput("html", task.output)`, runs `htmlProblems`, and moves the version to `ready` / `rejected` / `failed`. This works even if no Island is open. The Host also checks on boot for `generating` versions whose task has already finished, or no longer exists (mark `failed`, reason "the Host restarted before this finished").

**Boot order.** `UiStudioStore` initialises with the other presentation stores before `refreshStateMarker`. The restart-recovery pass runs after the task manager has loaded tasks.

**Launch approval.** Unchanged: if the router or policy holds the task for approval, the Studio shows "Waiting for your approval" with a link to the existing decision view. The Studio never approves on the owner's behalf.

### Generation prompt (versioned constant `UI_STUDIO_PROMPT_V1`)

Create: "You are a UI designer. Produce ONE complete, self-contained HTML document … inline CSS and JS only; no external URLs, fonts, images, CDNs or network calls; accessible markup (labels, alt text, contrast); responsive; reply with the document in a single ```html block." followed by the user's description.
Refine: the same rules + "Here is the current page:" + the version's HTML + "Change it as follows:" + the instruction + "Return the whole updated document."
Output size: the prompt asks for a page that fits about 8,000 tokens, but **no `outputTokens` constraint is passed** (*my call*). Passing one would exclude every cloud provider whose output capacity is unrecorded (`routing.server.ts` hard exclusion), so UI Studio would silently route only to Ollama. A page cut off mid-document fails extraction and becomes `rejected` with the reason "the reply ended before the page was complete".

### Preview (Island, `src/components/island/ui-studio.tsx` + `ui-studio-model.ts`)

"No network" includes **navigation**: a script setting `location.href`, a `<meta http-equiv=refresh>`, or a clicked link must not load an outside URL. A `<meta>` CSP alone does not stop an iframe from navigating itself, so the preview uses two nested frames:

1. **Shell frame.** The Island embeds `<iframe sandbox="allow-scripts" src="/ui-studio/frame">`. The Host serves this tiny static page with the HTTP header `Content-Security-Policy: default-src 'none'; script-src 'sha256-<shell script hash>'; style-src 'unsafe-inline'; frame-src 'none'; child-src 'none'; form-action 'none'; base-uri 'none'`. It is sandboxed without `allow-same-origin`, so it cannot call the Host or read the Island's cookies. It receives the page HTML from the Island by `postMessage` (accepting messages only from `window.parent`).
2. **Page frame.** The shell inserts `<iframe sandbox="allow-scripts" srcdoc="…">` holding `previewDoc(html)`. Because the shell's CSP is `frame-src 'none'`, any attempt by the page frame to navigate itself to a URL is blocked by the browser. `srcdoc` content itself is allowed (it is not a fetched URL). The builder must verify this in the target browser (Edge/Chromium) with the navigation test below. If it does not hold, the fallback is to strip `<a href>` targets to `#` in `previewDoc` and intercept `location` assignments. Either way the acceptance test must pass.

- Neither frame has `allow-same-origin`, `allow-forms`, `allow-popups`, `allow-top-navigation` or `allow-modals`.
- `previewDoc()` (pure, tested) also injects `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'">` as the first element of `<head>` (or creates a `<head>`). Stored and exported HTML is **not** modified.
- Viewport toggles (desktop / tablet / phone width) and a "View code" panel (read-only, copy button).

### Studio layout (sketch)

```
┌ UI Studio ───────────────────────────────────────────────────────────────┐
│ Designs ▾  [ New design ]                        Local only ☐            │
├───────────────┬──────────────────────────────────────────────────────────┤
│ v3 ✓ darker   │  [Desktop] [Tablet] [Phone]      [View code] [Download]  │
│ v2 ✓ add form │ ┌──────────────────────────────────────────────────────┐ │
│ v1 ✓ landing  │ │              live sandboxed preview                  │ │
│               │ └──────────────────────────────────────────────────────┘ │
│               │  Change it: [ make the hero image a gradient… ] [Apply]  │
│               │  Routed to ollama · qwen2.5-coder:7b · 41 s   [Save to…] │
└───────────────┴──────────────────────────────────────────────────────────┘
```
Reachable from navigation (Advanced → "UI Studio"), the command palette, and deep link `?view=ui-studio`. Keyboard and screen-reader operable like the other sheets. States shown: generating (with the task's live activity), waiting for approval, ready, rejected (with reasons and a "show raw reply" link), failed (task error).

### Windows app (phase 2 of this project)

A "UI Studio" tab in `MainWindow`: design list, version list, **Open preview**, **Copy HTML**, and **Download** via a Save dialog.
- **Open preview opens the Island's UI Studio deep link** (`<host Island URL>?view=ui-studio&design=<id>&version=<id>`) in the default browser, so it gets the same two-frame protection as the web. The app never writes the page to a `file://` path and opens it raw: that would run model-written scripts in the owner's real browser with no sandbox and free navigation (*my call*).
- Creating and refining from the native app is in scope for phase 2 if the web flow is accepted; until then the tab is read-and-export.

## Testing and acceptance

- **Pure:**
  - prompt builders;
  - `previewDoc` CSP injection, whatever the head layout, and when no `<head>` exists;
  - version state transitions;
  - limits and pruning;
  - save-path validation (escape attempts, wrong extensions, overwrite).
- **Host tests (disposable Host):**
  - create → a tool-free task is submitted with read scope and localOnly passed through;
  - fake provider completion → version `ready`;
  - bad output → `rejected` with reasons;
  - failure → `failed`;
  - restart recovery;
  - devices refused on writes but allowed `ui.version.get`;
  - save refusals.
- **Live:**
  - Playwright against the dev server: generate (provider stubbed via the existing test fixtures), preview renders;
  - in-frame `fetch`, `location.href = "https://example.com"`, `<meta refresh>` and a clicked external link all fail to load anything (assert no request left the page via Playwright's request log), and `parent.document` access throws;
  - refine creates v2; download works; keyboard path works.
- **Native (phase 2):** build green; open-preview writes the CSP-injected temp file.
- Existing gates: `npm run typecheck`, `lint`, `test:ui`, `npm test`.

## Left to the builder

Exact table/column types and indexes; component structure and styling within the existing island design language; where the completion hook attaches (manager event vs. task-state listener); the fake-provider mechanism for tests (reuse existing fixtures); copy text.
