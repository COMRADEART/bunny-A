# Bunny A: the guide

For version 2.4.1 on Mac and Windows. What Bunny is and how to build it is in the [README](../README.md); what is still
open is in [BUNNY_A_TODO.md](../BUNNY_A_TODO.md).

The Bunny Host (`127.0.0.1:43119`) runs on your computer. **Local only** keeps model requests on your computer and blocks web research. Hosted models can use a key or a signed-in account, including a Claude subscription. On Mac, **Search the web** sends the question and selected parts to Claude. See [Privacy](../PRIVACY.md) for what is shared.

---

## Optional Mac project layout

Try **View → Preview project layout**. The same menu returns to the original layout. **Projects** contains Folders, Results, All files and History. **Results** lists Mission outputs. Open is available for verified results with an owning project. The Host rechecks the file before displaying its text. **All files** opens the local SkyDrive vault, including files outside a project.

From any section, open **Work** (⌘3) or **Approvals** (⌘5). If several jobs are active, choose the one you want from **Stop**. Press ⌘K and search for either the original or current tool name. Press Return on an exact match. **Quick assistant** opens Live Skydive. **Model briefing** uses SkyDive to summarize a topic without checking web sources. Use **Research** for answers checked against web sources.

**Draft a project update** fills in editable example notes in a blank chat and focuses the message. Press **⌘L** from any section to return to the message editor. Choose a project, check the notes and select **Draft Mission** to prepare a proposal. You can review it before running anything.

## Keyboard shortcuts (Mac)

| Shortcut | Action |
| :--- | :--- |
| **`Control + Space`** | Toggle **Live Skydive HUD** from any app |
| **`Esc + Esc`** (within 0.9 s) | Emergency kill switch for **Live Skydive** |
| **`Command + D`** (HUD open) | Toggle **Voice** listening inside Live Skydive |
| **`Enter`** (in Chat) | Send message / run command |
| **`Shift + Enter`** (in Chat) | Insert new line in composer |
| **`↑` / `↓`** (empty composer) | Recall previous / next prompt |
| **`⌘1` to `⌘7`** | Switch sections: Chat (`⌘1`), Automations (`⌘2`), Tasks & Agents (`⌘3`), SkyDrive (`⌘4`), Approvals (`⌘5`), Memory (`⌘6`), Settings (`⌘7`) |
| **`⌘,`** | Open **Settings** |
| **`⌘K`** | Show and focus sidebar search |
| **`⌘L`** | Focus the message editor in Chat |
| **`⌥⌘.`** | Choose work to stop in the preview. Escape cancels |
| **`⌘N`** | Start a **New chat** |
| **`⌘\`** | Show or hide the left sidebar |
| **`⌥⌘I`** | Show or hide the **Activity** inspector in Chat |
| **`⌘G`** | Toggle the floating **Glass Notch** |
| **`⌘R`** | Refresh live Host state |

When a newer Mac app was installed while Bunny is open, a line at the top says so. **Reopen** starts the new one; your chats and unsent text are kept.

---

## Chat and Workspace Sidebar

Open **Chat (`⌘1`)** to talk with **Bunny (Main)** or any of the 4 Personal Agents (**Gada**, **Spear**, **Vishnu Chakra**, **Sword**).

### Collapsible Left Sidebar (Mac)
Toggle the left sidebar anytime with the sidebar button or **`⌘\`**.
- **New chat (`⌘N`):** Starts a fresh conversation while keeping previous chats saved.
- **Search chats:** Filters saved chats live by title and message text.
- **Top-level navigation:** Jump directly to **Chat (`⌘1`)**, **Automations (`⌘2`)** (with an active count badge), **Tasks & Agents (`⌘3`)**, **SkyDrive (`⌘4`)**, **Approvals (`⌘5`)** (with a pending count badge), **Memory (`⌘6`)**, and **Settings (`⌘,` or `⌘7`)**.
- **Projects:** Selecting another project saves the current conversation and opens a separate chat. Wait for an active reply to finish or press Stop before switching.
- **Recent chats:** Reopen a saved chat to return to its project, draft, attachments and task settings. Reopening a chat never turns off Local only. On a normal quit, Bunny saves the active draft and restores it on launch. Older chats without a saved project open unassigned.
- **Activity inspector (`⌥⌘I`):** Chat stays centered and uncluttered by default. Toggle **Activity** in the top bar (or press **`⌥⌘I`**) whenever you want the right-hand activity panel open.

### How work is approved (menu next to Local only)
This is for work you start in the chat on the Mac. It does not change schedules, phones or work that already waits.
- **`Bypass`** (default) — Work starts at once, and Bunny answers its own questions with yes. That includes deleting files, writing files outside the project folder, running commands and sending text to websites, so a mistake or a hostile website can do more harm than in the other modes. Web research starts without a click too, and so do requests to a cloud model when **Local only** is off.
- **`Auto-approve`** — Work and web research start at once, and so do requests to a cloud model when **Local only** is off, but Bunny still asks before risky steps, such as deleting, and before anything outside the plan.
- **`Ask me`** — Nothing runs before you approve it.

In every mode Bunny still asks when a website moved on to another one by itself, before it runs code over files that a phone changed, and where you set a rule to ask every time. Changing to a stricter mode also counts for work under way; changing to a looser one counts for new work only.

### The sandbox (Mac)
Programs that work for Bunny, and everything they start, run inside a sandbox of macOS. It asks you nothing and works in every mode, **Bypass** too. It covers Claude Code, Cline, the commands of Missions and approved `/noca` commands. Codex uses the sandbox it brings itself.
- **Writing:** only in the project, in temporary folders, in the caches of build tools and in what the agent itself keeps while it works (not its settings, commands, skills or notes). The hooks and settings of an existing Git repository stay as they are, so commits, branches and new worktrees work, but a hook cannot be added, and `git push -u` or `git worktree remove` cannot change its settings.
- **Reading:** everything except keys (`~/.ssh`, `~/.aws` and similar), other tools' sign-ins, browser profiles, Mail, Messages and Bunny's own records. `git push` over SSH therefore does not work from inside.
- **Internet:** this Mac (but not Bunny itself), the agents' own services and the usual sites for code and packages, such as GitHub, npm and PyPI. When a program asks for another site, the task names it.
- **Approve more sites:** create `sandbox.json` in Bunny's data folder (`~/.local/state/Bunny-A/development`) with `{ "sites": ["example.com"] }`. A name includes everything below it, and `"*"` allows every site. `{ "off": true }` turns the sandbox off. It counts from the next program that starts; no program inside the sandbox can change the file.

#### The private copy

When agents of a Mission change files, they do so in a private copy of the project, not in your folder. So you see no changes while they work. When all steps are done and have passed their checks, Bunny brings the changed files into your folder in one go, without a commit, and the result lists them. Files that run or steer programs later, such as `package.json`, scripts and CI files, are named separately: look at those first. After larger work, the result "Files brought back" has the whole list.

- **You changed a file too:** changes in different places of a text are merged. If both changed the same place, nothing is brought in and the Mission waits for you. It names the files and the folder of the copy. Make the files the same in both places, then try the Mission again; no agent works a second time. What you save in the very moment the files arrive is not written over either; then the others have arrived, and the Mission says so.
- **What stays behind:** files that `.gitignore` leaves out, such as build results, and installed packages. The result names them (not `node_modules`), and they stay in the copy for seven days. Commits and branches an agent made in the copy are not carried over, only the files.
- **Held back too:** links that lead out of the project, folders that Git would take for a repository, and more than 2 GB or 200,000 files at once.
- **Stopped or failed:** your folder is unchanged, and the work so far stays in the copy for seven days.
- **Without a copy, as before:** direct tasks outside a Mission, teams, plans approved on a phone, and plans that commit, use worktrees or name a full path in your folder. Also when the copy cannot be made, for example because a folder in the project cannot be read; the result then says so.
- **Workers:** they share the copy of their Mission, so start the Mission before you approve its worker. Once its files are on their way into your folder, it takes no new workers; start a new Mission for more.
- **A project inside a larger repository:** the agents see its files, but not the history of the repository.

What it does not stop: a program can still send text to an approved site such as GitHub, and it can change anything in the project, also files that you start later yourself, such as build scripts or the settings of a Git repository it has just made. It can look up names on the internet, and it can use Ollama on this Mac. While you develop Bunny with `npm run dev`, that web app takes any program on this Mac for you. Tools that bring a macOS sandbox of their own, such as `swift build`, may need `{ "off": true }`. File, browser and app steps of a Mission are done by Bunny itself, not by a program in the sandbox; the approval menu decides about those.

### Execution Modes (Pills above the input box)
- **`Auto`** (default) — Just type. Bunny answers a question, offers to look it up on the web when it needs sources (see [Research](#research-answers-with-checked-sources)), or prepares work as a **Mission**, which starts as [How work is approved](#how-work-is-approved-menu-next-to-local-only) says. Simple requests use local rules. A model on this Mac handles ambiguous requests when available. Use **Research**, **Make it a Mission** or **Just answer** under the latest reply or pending proposal. A correction keeps your original project and attachments. Research uses the question without attaching your files. If Local only was on for the original request or is on now, the correction stays local. To allow web research for a previously local question, start a fresh request with Local only off. A follow-up such as "make it blue" takes your last question and its answer along, and the card says so.
- **`Ask`** — Fast multi-turn local streaming answers with rich Markdown, headings, lists, and syntax code blocks (each code block has **Copy** and **Save to SkyDrive** buttons).
- **`Plan`** — Generates a structured architecture & step-by-step plan (`Goal`, `Architecture & Files`, `Step-by-Step Plan`, `Verification & Risks`) without touching files. When finished, click **Turn Plan into Mission** or **Save Plan to SkyDrive**.
- **`Build`** — Drafts a structured autonomous **Mission** targeting a registered project. Expand **Task Spec** to add **Acceptance Criteria** and a **Verify Command** (e.g., `npm test`). On the Mac, Bunny runs that command itself after the last change to the files, and the Mission is not completed before it passes. It takes one to four plain commands joined with `&&` and stops at the first that fails. It runs in the project's folder and without a shell, so `cd` does not work: write `npm --prefix app test`, or name a script. In the Windows app the command is only a line in the text for the agent so far. An inline live Mission card appears directly in Chat.
- **`SkyDive`** — Launches a 4-altitude research swarm directly from Chat and embeds a live altitude card.

### Commands

Type `/` in the input box to see them.

| Command | What it does |
|---|---|
| `/ask` | Answers a question directly |
| `/goal` | Works for hours until the result is done (see [Goals](#goals)) |
| `/secure` | Three agents attack a copy of your project and one defends it (see [Security rounds](#security-rounds)) |
| `/studio <what to make>` | Four agents plan, build and test it together (see [The studio](#the-studio)) |
| `/models` | Shows and tests which local model is best at what |
| `/plan` | Writes a step-by-step plan and touches nothing |
| `/build` | Drafts a Mission for a project; also `/task`, `/do`, `/mission` |
| `/research <question>` | Looks a question up on the web and checks every quote (see [Research](#research-answers-with-checked-sources)) |
| `/skydive` | Starts a research dive; also `/dive` |
| `/every <when> <what>` | Drafts a repeating automation (see [Automations](#automations)) |
| `/remind <when> <what>` | Drafts a one-time or repeating reminder (see [Automations](#automations)) |
| `/noca` | Plans a computer-agent run |
| `/review` | Looks for bugs and security problems in a file or code |
| `/fix` | Finds the cause of an error, with a small change and a check |
| `/explain` | Explains a file or an idea |
| `/remember <note>` | Tells the chat and every agent something for good |
| `/category <name> for <agent>: <what belongs to it>` | Work and notes that belong together, and the agent that does it |
| `/clear` | Starts a new chat; the old one stays in Chats |

### `@` Context Attachments (Type `@` or click **Attach**)
- `@skydrive:<path>` — Inline a text/Markdown file from your Bunny SkyDrive vault (e.g., `@skydrive:Research/chatgpt-skydive-2026-dossier.md`).
- `@project:<name>` — Attach a registered project's directory structure and `package.json` scripts.
- `@file:<relpath>` — Attach a specific file inside the selected registered project (strictly confined to the project root; `..`, symlinks escaping root, binaries, and files made to hold keys, such as `.env`, `.npmrc` or anything in `.ssh`, and files in which Bunny sees a key, or settings with a password in them, are blocked).

### Model & Reasoning Controls
- **Model Picker:** Leave on **`Auto (Host Router)`** (picks `qwen3.5:9b` automatically) or choose any installed chat model. Embedding-only models (`nomic-embed-text`) are automatically filtered out.
- **`Deep Think` checkbox:** Unchecked = instant streaming (~0.5–3 s). Checked = the model thinks as much as it can first and shows a collapsible **Reasoning Trace** card above the final answer.
- **Long chats:** The local model sees the whole chat of the project, and Ollama reads only what is new, so the next answer starts quickly. When the chat gets too long for the model, it shortens the older part once by itself (“Shortening the earlier conversation…”). That one answer takes longer. The newest messages stay word for word, and your chat on the screen does not change. A summary can lose a detail: repeat what matters most.
- **`Local only` checkbox:** Keeps model requests on your computer and blocks web research. Other features, such as paired devices and connected services, have separate controls.

### Tokens used
The total for today is next to the **Send** button; hold the pointer over it to see what used them. Each answer, goal and security round shows its own
count, and **Settings → Models** lists today and the last seven days. Answers you stop halfway are not included, because the model reports nothing for them.

---

## Goals

Type `/goal` and the result you want, for example `/goal a page that plans my week`. Bunny plans the work, writes the files, opens the
page in a locked-down browser and uses it: it fills in forms, clicks buttons and reads what the page says. What is wrong it repairs.

- A goal runs for up to 8 hours and continues after a restart.
- When Ollama is down or the memory is full, it waits and tries again by itself.
- Pause, stop, or add a remark at any time. The finished files are in SkyDrive; **Open result** shows the page.
- Different models do different parts: one plans, another writes and reviews. `/models` shows which ones, and why.
- **Shared memory:** Goals read saved notes that fit the goal and your remarks before planning, before each step, and before reviewing. Notes take at most 1,500 characters and 15% of the prompt budget, and only whole notes are included. Notes marked **Stays on this Mac** are only passed to models confirmed to run locally on this machine (if Bunny cannot tell, they are held back). Retrieved notes are never saved to `goals.json` or sent in events, and if lookup fails or takes too long, the goal continues without them.

## Automations

Schedule reminders, research briefings, autonomous goal runs, or file checks and summaries in the Visual Automations Studio on Mac, in the browser form, or by typing in Mac Chat.

### Visual Automations Studio (`Automations`, `⌘2`)
Open **Automations (`⌘2`)** from the left sidebar (also available under **Tasks & Agents → Automations**) to build and manage schedules visually:

- **One-click presets:** Start from 5 ready-made templates and adjust the title, prompt, or time before starting:
  - **Morning brief:** Daily at 08:00, Reminder.
  - **Research digest:** Weekdays at 08:30, Research briefing.
  - **Hourly stand-up:** Weekdays, every 2 hours from 09:00 to 17:00, Reminder.
  - **Weekly goal sprint:** Fridays at 17:00, 1 hr Goal run.
  - **Monthly check-in:** Monthly on day 1 at 09:00, Reminder.
- **Visual Create / Edit builder:** Click **New automation**, pick a preset, or click **Edit** on any reminder, research, or goal automation to set the action type (`Reminder`, `Research briefing`, or `Goal run`), schedule cadence (`Daily`, `Every few hours`, `Monthly`, or `Once`), days, and times. Click **Preview runs** to check the next 3 runs and what Bunny will read, then click **Start automation** (or **Save changes** when editing) to save and approve in one step. File-task schedules continue to be managed via Chat or the browser page.
- **Run now:** On any active automation, click **Run now** to run it immediately (`schedule.run_now`) without shifting its next scheduled slot.
- **Run history:** Click **History (N)** on an automation row to expand its recent run log (`recentRuns`, up to 8 entries) with timestamp, outcome badge, a `Manual` tag for Run now triggers, and a short status note.
- **Controls & alerts:** Use **Approve**, **Pause**, **Resume**, or **Stop** directly on any item, click **Type in chat** to draft a `/every` command in Chat, and click **Dismiss** on entries under **Latest reminders and results**. Monitors are still managed on the browser page.

### Repeating schedules
- **Every few hours or minutes (interval):** runs every 30 minutes up to every 12 hours, with an optional daily window (`from HH:MM to HH:MM`, defaulting to `00:00` to `23:59`) and optional days of the week. Slots restart each day on local wall time, and clock changes never run the same instant twice. The 30-minute minimum keeps schedules within the 48 runs per day limit.
- **Every month (monthly):** runs on a chosen day from 1 to 31 (or the last day of the month). In shorter months it runs on the last day of that month, and the preview notes when that happens.
- Both options are available in the Visual Automations Studio and under **When** in the browser's **New schedule** form (**Every few hours or minutes** and **Every month**).

### Scheduled Research briefings and Goal runs
In addition to reminders and local file tasks, schedules can run:
- **Research briefings (`research <question>`):** Runs a web research briefing with checked sources on your chosen schedule.
- **Goal runs (`run goal <text>` or `goal <text>`):** Starts a local autonomous Goal on your chosen schedule (defaulting to 1 hour in Chat, or selectable from 30 min to 8 hrs in the Visual Studio).

Both action types go through the same Host secret checks, approval hashes, daily run limits, and unattended-run rules as file tasks.

### Typing automations in Chat (Mac)
Type `/every ...`, `/remind ...`, or start a message with `remind me ...` in **Auto** or **Ask** mode:

- Examples: `/every weekday at 8:00 remind me to check the mail`, `/every weekday at 8:30 research local AI news`, `/every friday at 17:00 run goal polish the landing page`, `/every 2 hours from 9 to 17 drink water`, `/every month on the 15th at 9:00 pay rent`, `/remind tomorrow at 18:00 to call Anna`, `/remind on January 5 at 9:00 to renew the passport`, or `/every day at 18:00 summarize notes.md in MyFolder` (for registered folders, using a local model on this Mac).
- One day at a time: "January 5 and 6" or "every day starting January 5" is asked back, because a repeat cannot start or end on a date yet.
- "Tomorrow", "the day after tomorrow", "in 3 days" and dates are understood. "In a few days", "in 3 months" or "on the weekend" is asked back, so you can say the date.
- Bunny reads the sentence with a fixed grammar (no model) and never guesses. If a time is missing or unclear, it asks and gives an example instead of creating anything.
- Before anything runs, a card in Chat shows how Bunny understood it, the next three runs, and any folder or file it will read. Click **Start it** to create and approve it in one step, or **Cancel** to drop the draft.
- One-time automations end a day after their run. Repeating automations run for a year, and Bunny asks you to renew approval every 30 days.

## Security rounds

Type `/secure` and pick one of your projects. Bunny works on a copy without internet. **Spear** looks for ways in, **Sword** checks who may
do what, **Chakra** checks the parts the project is built from, and **Gada** fixes what they found.

Nothing in your project changes until you have seen every change and said yes. Afterwards you can take it all back, and files you have
edited in the meantime stay as they are. Only use it on projects that are yours.

---

## The studio

Open **Tasks & Agents (`⌘3`) → Studio**, or type `/studio` and what to make. Choose a project folder and press **Make a plan**. Four agents
share the work: **Lead** writes a brief with numbered requirements, **Game** or **Software** designs and builds it, **Quality** checks it,
Software repairs what was found, and Quality decides at the end: PASS or FAIL. **Reports and work** shows what Quality
wrote, and opens the private copy in Finder while the work lies there.

- **You decide first.** The whole plan waits under Approvals. Nothing runs before you approve it.
- **Without a PASS the work does not come in by itself (Mac).** It stays in the private copy. Read the report, then choose **Bring it in
  anyway** or **Stop**. Where no private copy can be made, the agents work in your folder; then the result only says FAIL.
- **Tests.** Bunny itself starts the tests after building and after repairing: with `npm test`, or with what you write into **Check**. A
  project of another kind needs that. When they fail, the agent gets their output and repairs its work, twice at most by itself; after that you choose **Try
  again** or **Stop**. When a step has used up its tries, Bunny makes a new plan for you to approve, at most two for one Mission.
  After that, stop it and start a new one; the work so far stays in the private copy for 7 days.
- **Who checks.** Quality cannot change files. It uses another AI than the builder when one is available; otherwise the page says that the
  same AI did both. With Claude, Quality only reads the files and does not start the game or program itself.
- **When it is cut off,** for example by a restart, **Try again** goes on from the files in the private copy. An approval lasts two hours at
  most; work that takes longer asks you before each further step.
- **Privacy.** The studio works with Claude or Codex. When a goal or a changed skill sounds as if nothing may leave this computer, for example
  "without internet" or "password", no plan is made, and Bunny says why. For a game that needs no connection, write "works offline".
- **Papers.** Brief and design go into a new folder below `docs/studio` for each plan, so your own documents stay as they are.
- **Skills** are the texts the agents work by. Read or change them on the same page; **Back to Bunny's text** undoes your change. Which
  agent uses a skill, and whether it may change files, stays fixed. A change counts from the next plan on.
- A phone cannot start the studio. Publishing, sending or paying for something is not a step of any plan.

## Live Skydive: help on your screen

Press **`Control + Space`** anywhere on your Mac (or click **Live Skydive (⌃Space)** in the bottom-left sidebar, the **Tasks** header, or the 🐰 Menu Bar). On Windows, open **Tasks → 🪂 SkyDive** and use the **👁️ Live Skydive** bar.

### First-Time macOS Permissions
- **Screen Recording** (required for Guide & Act): macOS prompts once on first Step; enable Bunny A in **System Settings → Privacy & Security → Screen & System Audio Recording**.
- **Accessibility** (only needed for **Act** mode clicking/typing): click the in-HUD **Open Accessibility** button to grant permission.

### How to Use It
1. Choose **Mode**:
   - **`Guide` (Show):** Captures your screen locally, analyzes it with **`qwen3.5:9b`** (~3.8 s), narrates the next step, and draws glowing **circles, highlight boxes, arrows, and callout labels** directly on a transparent click-through overlay over your apps. Never clicks or types.
   - **`Act` (Do):** Proposes and executes guarded mouse/keyboard actions (`click`, `double_click`, `type`, `scroll`, `open_app`).
2. Choose **Tempo**: `Deliberate` (2.4 s pause) · `Balanced` (1.0 s) · `Fast` (0.35 s).
3. Type what you want (or press **`⌘D`** to speak) and click **Step** (single step) or **Auto** (continuous loop until done).
4. Click **Clear** to dismiss on-screen drawings.

### Built-In Safety & Privacy Controls
- **🔒 Local Privacy Shield (ON by default):** Automatically pauses and refuses to capture whenever `1Password`, `Keychain Access`, `Passwords`, `Bitwarden`, `KeePass`, `Authy`, `Authenticator`, or banking windows are frontmost — zero pixels ever leave your Mac.
- **Destructive Action Confirmation:** In `Act` mode, any delete, send, submit, payment, or password action pauses automatically and shows an **Approve Once / Reject** banner before executing.
- **Driver's Seat Override:** Moving your physical mouse in `Act` mode immediately stops the agent.
- **Instant Kill Switch:** Press **`Esc + Esc`** within 0.9 s (or click **Stop**) at any time.

---

## Research: answers with checked sources

Ask in **Auto** for something that needs sources ("Compare SQLite and PouchDB for an offline app, with sources"), or type `/research <question>`. This is in the Mac app, and needs Claude Code with your Claude plan.

1. **A card shows the parts.** A model on this Mac splits the question, up to four parts. Untick a part you do not need: each one uses some of your Claude allowance. Nothing is looked up yet.
2. **Search the web** starts it. One Claude run for each part, all at the same time. These runs can search and read web pages and do nothing else: no files, no commands, no memory, none of your projects.
3. **Bunny checks every quote itself.** It opens each page in its own browser and looks for the quoted words. No model decides that. You see the whole sentence from the page, not only the part that was quoted. On a Mac it reads PDFs too. Some websites do not let programs read them (many newspapers, for example): Bunny does not get around that, and lists those quotes as not checked.
4. **The answer.** One more Claude run, without web access, writes it from the checked quotes only. Every statement has the number of its source, or says that it has none. What could not be checked is listed at the end with the reason, and so is every part of your question for which nothing was found.

**Just answer** skips the search: the answer then comes from the model's memory. **Stop** ends everything at once. One research runs at a time, for at most ten minutes.

After you choose **Search the web**, Claude receives your question and selected parts. Search terms go to the web. Bunny opens source pages to verify quotes and sends the checked passages to Claude to write the summary. File attachments stay here. Text pasted into the question is included. With **Local only**, or when everything has to stay on this Mac, nothing is looked up, and the answer says that it has no sources. An earlier answer that used a private note is never used to split a question.

A checked quote stands on its page. That does not mean that the page is right, so look at who wrote it.

---

## SkyDive: research in four stages

Open **Tasks & Agents (`⌘3`) → SkyDive** (or type `/skydive <topic>` in Chat).

1. Enter any topic, architecture question, or audit target.
2. Pick a preset:
   - **`Research`** (First Principles · Trade-offs & Risks · Practical Action Plan)
   - **`Codebase`** (Architecture Map · Reliability & Security · Refactor & Test Plan)
   - **`Strategy`** (Opportunity & Leverage · Pre-Mortem Risks · 90-Day Roadmap)
   - **`Technical Audit`** (Attack Surface · Operational Resilience · Remediation Priorities)
   - Or type up to 5 comma-separated **Custom Tracks**.
3. Click **🪂 Launch SkyDive**. Bunny descends through all 4 altitudes:
   - **30,000 ft** Horizon Scan → **15,000 ft** Specialist Tracks → **5,000 ft** Canopy Cross-Check → **0 ft** Touchdown Briefing.
4. Finished briefings auto-archive to **`~/BunnySkyDrive/SkyDive/`** — click **Open in SkyDrive** or **Copy Briefing**.

A SkyDive reads no sources: the model writes from memory, and the briefing says so. Exact figures are left out; where one matters, it says what to look up.

---

## Agents, Missions, teams and connected tasks

Open **Tasks & Agents (`⌘3`)** to supervise autonomous work:

- **Agents Sub-Tab:** View all 4 Personal Agents (**Gada**, **Spear**, **Vishnu Chakra**, **Sword**), inspect active Missions/steps, pause/resume/stop tasks, or jump to plan review. A Mission that needs you stands first and says why it stopped. **Try again** runs the failed step once more; when your approval has run out (it holds for half an hour up to two hours) Bunny makes a new plan for the whole Mission instead, which waits for your approval.
  You can start a Mission while fewer than four are running. One that failed or waits for you does not count while nothing of it runs. **Try again** needs a free place too, but a Mission whose question you answer always goes on, even when four are running.
- **Studio Sub-Tab:** A goal becomes a plan for Lead, Game, Software and Quality (see [The studio](#the-studio)).
- **Projects Sub-Tab:**
  - **Register Workspace Folder:** Add any local repository/folder so Bunny-A can inspect it and attach `@project:` / `@file:` context safely.
  - **Submit Multi-Agent Mission:** Draft a Planner → Worker → Tester execution plan for a project.
  - **New Agent Team:** Define an objective + testable requirements (`html_id`, `markdown_heading`, etc.) to build deliverables in a dedicated output folder.
- **Connected Sub-Tab:** Create a local-only **Persistent Task** with explicit read-only folder grants, pinned local model, and step-by-step review before creation.
- **Automations Sub-Tab:** Opens the same Visual Automations Studio as the top-level **Automations (`⌘2`)** tab, with presets, the Create/Edit builder, **Run now**, **Run history**, status controls, and dismissible reminders/results (see [Automations](#automations)).
- **History Sub-Tab:** Audit finished tasks, missions, and canonical Host receipt chains.

---

## Approvals (`⌘5`)

Review Mission plans and pending actions in **Approvals (`⌘5`)**. The Mac research card has its own approval button, **Search the web**. It authorizes the selected searches and the final Claude summary.
A question names exactly what would be touched: the file, the command, or the field and website. If nothing is selected, choose a request first.

1. Select a pending item to inspect its exact scope, target digest/SHA-256, and diff.
2. For persistent-task actions, click **Inspect** first to load the Host's exact grant details.
3. Click **Approve** or **Deny**. The sidebar badge and 🐰 Menu Bar (`🐰 !N`) show pending counts in real time.

---

## SkyDrive: your files (`⌘4`)

Your private local-first file vault stored at **`~/BunnySkyDrive/`** (synced across macOS, Windows, iOS, and Android companions through the Host):

- **Browse & Create:** Navigate folders, click **New Folder** or **New File**, edit text/Markdown directly, and save with compare-and-swap safety.
- **Search:** Instant filename + full-text content search across your vault.
- **SHA-256 Version History:** Every overwrite archives the previous version automatically; click **Restore** on any prior version.
- **Temporary Share Links:** Create time-limited share links (`ttlMinutes`) and revoke them anytime.
- **Soft-Delete Trash:** Deleted files move to Trash where you can **Restore** or permanently **Purge** (workstation-only).
- **Use in AI:** Reference any file in Chat with `@skydrive:<path>` or click **SkyDrive** on any Chat code block to save snippets into `~/BunnySkyDrive/Snippets/`.

---

## Memory (`⌘6`)

One shared memory for the chat, every task, every Mission, Goals, and all four agents. What you tell Bunny once, they all know.

- **Add something:** type `/remember Export: always GLB` in the chat, or fill in a name and a text under Memory. Passwords, PINs, card numbers and keys are refused when Bunny recognises them. A note that only speaks of a password or a code is marked "Stays on this Mac", so no cloud model gets it. Better do not write passwords here at all.
- **How it is used:** before a request starts, Bunny looks for entries that fit its meaning and adds at most six of them. It prefers one note too many to a missed one. A Mission gets the eight closest, because a rule can matter for work that hardly mentions it. The chat shows them as `Memory: …`. A request that needs none stays as you typed it.
- **Stays on this Mac:** an entry with this mark is only given to models that run on this computer, never to Claude, Codex or another cloud model. Bunny also does not pass on an answer that a local model wrote with it. Text that you copy yourself, or a plan that you turn into a Mission, does go along.
- **Only for one agent:** choose an agent instead of *Every agent*. Only that agent is given the note, also when Claude or Codex does its work.
- **Suggestions:** when you say something that holds for later too ("always export as GLB"), or a finished Mission found something out, Bunny asks under the newest message whether to remember that sentence. **Keep** makes it a note, **Drop** ends it for good. Nothing is remembered without Keep, and it is always the exact sentence. A model on this Mac looks for them after the answer, never a cloud model. Open ones wait on the Memory page.
- **Categories:** type `/category 3D for Gada: models and scenes in Blender`, or use the Memory page. The agent and the description may be left out.
  - Work from the chat finds its category by itself. Its card then says, for example, `3D · Gada`: Gada does the work and is given the notes of that category. It starts as [How work is approved](#how-work-is-approved-menu-next-to-local-only) says.
  - Notes are sorted by themselves too. Under Memory you can put a note somewhere else; your choice stays.
  - The same name again changes a category, `/category` lists them, `/category forget 3D` removes one. Its notes stay in the memory.
  - A model on this Mac sorts, never a cloud model. It is sometimes wrong (3 of 26 requests and 4 of 47 notes when we measured it); then a Mission only gets fewer fitting notes or another agent.
  - Work that an agent does can be approved on the Mac only, not on a phone.
- **Find, forget:** *Find* shows what an agent would be given for a question. *Forget* deletes an entry for good, also from the database file. Backups you made keep it.
- **Search by meaning** needs the small model `nomic-embed-text` (`ollama pull nomic-embed-text`). Without it Bunny only finds entries that share words with the request.

Phones cannot see or use the memory. Team Missions and workers do not read it yet.

---

## Voice

Available inline in **Chat** (bottom voice bar), inside **Live Skydive (`⌘D`)**, and in **Settings (`⌘,` / `⌘7`) → Voice**:

- **Local Pipeline:** Hardware echo-cancelled `AVAudioEngine` + on-device `SFSpeechRecognizer` + local `mlx_whisper` (`whisper-large-v3-turbo`) + local `Kokoro-82M (MLX)` TTS.
- **Controls:** Tap **Voice** / **Listen** to speak, **Stop Mic** to send, **Mute** to pause mic, or **Barge-In** (or simply say *"stop"* / *"wait"* in **Hands-Free** duplex mode) to immediately cut off playback and redirect Bunny.

---

## Glass Notch and Settings (`⌘,` / `⌘7`)

- **Glass Notch (`⌘G`):** Stays docked along any screen edge (drag to snap to Top / Right / Bottom / Left; auto-hides during fullscreen video/apps). Shows animated Personal Agent status chips, approval alerts, and live voice meter.
- **Settings → General & Notch:** Change Notch edge, theme (`System`, `Light`, `Dark`, `HighContrast`), reduced motion, turn on **Mac notifications**, and check local macOS AI ecosystem status (Ollama, MLX, ComfyUI, Blender, CLI).
- **Mac notifications (`Settings → General → Mac notifications`):** Off by default until you switch it on; macOS asks for permission only then. Banners use the Host's own notification rules, quiet hours, redaction (file paths, tokens, and email addresses are hidden), and deduplication, and skip events older than 15 minutes. While Bunny is in front, only reminders show as banners (and if Mac notifications are off, due reminders appear as an in-app notice inside Bunny). Clicking a banner opens **Approvals** (when approval is needed), **Automations** (for reminders and schedules), or **Chat** (for finished, failed, or needs-your-input work).
- **Settings → Models → Local models:** Find, download and delete the models that run on your computer. Every model shows its size and whether it **Runs well**, is **Tight** or **Too big** for your memory before you download it. Suggestions stand under Chat, Coding, Vision and Memory search; the last tab searches Hugging Face. You can stop a download and continue it later. Ollama must be running. **Thinking** beside an installed model sets how much it thinks before it answers, in the chat and in tasks: you see the levels this model offers. **Automatic** thinks as little as it can and is the quickest. Goals decide this themselves.
- **Settings → Models:** Inspect discovered local/cloud providers, configure routing policy, or refresh Ollama discovery.
- **Settings → Connections:** Add keys and accounts for cloud models. Bunny can check a Google key but does not run work on Gemini.
- **Settings → Pairing:** Generate a one-time pairing code to connect the **iOS** or **Android** companion app (paired devices can chat locally, browse SkyDrive, monitor/cancel SkyDives, and supervise/emergency-stop Live Skydive while workstation-only controls stay locked to your Mac/PC).
- **Settings → Errors:** What did not work, noted by Bunny itself: failed actions and work, work that ran out of time, and crashes of Bunny's service or the Mac app. Each entry says what, why, when, how often and in which version. A short message tells you about a new one. **Mark as fixed** closes an entry; when the same error happens again, it comes back. The list stays on this computer, without keys, your requests, the contents of files or what your programs, pages and models wrote. When a reason may be private, the entry says so instead. A paused goal shows its whole reason in the goal itself; for a step of a Mission the app shows only the kind of failure. An error message of an AI provider is kept after cleaning, so part of its text, even a whole sentence, can remain when the provider quotes what it was given. Claude Code reads the list when you ask it to repair the errors, so look at the entries first. To have the errors repaired, open Claude Code in Bunny's folder and say **fix the errors**; `npm run errors` prints the same list.

---

## Which model for what

Measured on an Apple M6 with 32 GB. Test your own with `/models`.

| For | Model | Measured |
|---|---|---|
| Chat and looking at the screen | `qwen3.5:9b` | about 0.5–2 s for an answer, 3.8 s for a picture |
| Writing code and reviewing, in Goals | `inkling-2-mini` | 88 of 100 for code, 100 for review |
| Planning, in Goals | `nemotron-3.5-bolt:e4b` | best at planning in the same test |
| Long texts | `qwen3:30b-a3b` | about 46 tokens a second |
| Search in your memory | `nomic-embed-text` | never offered for chat |

A local model may take its time: an answer stops only after 2 minutes in which the model sends nothing, or after 15 minutes in all. Bunny runs background work on a local model one answer at a time, or up to three at once when Ollama has room for them, and keeps a place free for your chat. Two questions of your own may still wait for each other, and that counts as well: a second question may stop after 2 minutes and has to be sent again.

--- | :--- | :--- |
| **Daily Chat, Code & Live Skydive Vision** | **`qwen3.5:9b`** (default) | ~0.5–2 s chat · ~3.8 s vision |
| **Deeper Visual Analysis & Reasoning** | **`inkling-2-mini:latest`** | ~8.5 s vision · ~6.9 tok/s |
| **Heavy Text / Code MoE** | **`qwen3:30b-a3b`** | ~7.6 s cold · ~46 tok/s |
| **Local Embeddings** | **`nomic-embed-text:latest`** | 768d in ~326 ms (auto-guarded from Chat) |

---

## NOCA: an agent that uses the computer

Open **Tasks & Agents (`⌘3`) → NOCA** (or type **`/noca <goal>`** in Chat) to run structured multi-profile computer tasks with all five NOCA security controls enforced *outside* the LLM:

1. **Three Decoupled Target Profiles:**
   - **`computer_use`:** Window/app observation (`System Events` / UIA, Privacy Shield enforced) + allowlisted focus/open actions.
   - **`browser_use`:** Safe public HTTP metadata/DOM heading/link observation and extraction (blocks private/loopback/metadata IPs).
   - **`terminal_use`:** Root-confined directory/file reads and guarded `argv` execution (no shell injection, blocks `.env`/secrets/`../`, strips API keys & host tokens from child process env).
2. **Observation-Bound Actions (`state_id`):** Every step binds to a fresh `stateId` with TTL and live target fingerprint drift detection (`STALE_STATE` rejects execution if the window, URL, or directory changed since capture).
3. **Exact-Call Human Approvals (`callDigest`):** Read-only steps execute automatically; any mutating/write/exec step pauses with a SHA-256 `callDigest` alert card where you click **Approve Exact Call** or **Deny**.
4. **Reconciliation over Blind Replay:** If an execution times out or ends uncertain, stepping is blocked until you click **Reconcile** to re-observe live target state.
5. **Evidence-Gated Assessor:** Click **Assess Evidence** — a run reaches `COMPLETED` only when every requirement cites real recorded non-error `EvidenceRecord` IDs (fabricated IDs are stripped automatically).

---

## Your phone

A paired phone can follow work, chat, browse SkyDrive and stop things. Starting Missions, changing settings and security rounds
stay on your computer.

The answer to a chat you started on a phone also appears on that phone, when a model stored on your computer wrote it. The answers to your
chats on the computer, to chats of other phones and to research stay on the computer. A paired phone can follow and stop those too, but it does not see
what was asked in them. It does see the names of your Missions with
the roles of their steps, their agents and their checked results, and of goals, schedules and monitors. What you asked in a Mission, the
files you added to it and what the models answered stay on the computer. A phone can
approve its own requests only; you can approve all of them on the computer. Each phone sees the SkyDives it started itself, also in the
SkyDive folder of SkyDrive. It does not see the Goals folder. The rest of SkyDrive is shared with every paired phone. After you pair a phone again it no longer shows its earlier answers.

- **Any phone, nothing to install:** build the phone page once with `npm run companion:build`, start it with `npm run companion`, and give it a
  private address, for example with Tailscale. Then open that address on the phone and enter the one-time code from **Settings → Pairing**.
- **Android:** the test version is on the [releases page](https://github.com/COMRADEART/bunny-A/releases).
- **iPhone app:** has to be built with Xcode. Until then the phone page does the same job.

---

## In the browser

The Host also serves its own pages. The menu has **Home**, **Tasks**, **Projects** and **Agents**; the rest is under **Advanced**. `⌘ K` (`Ctrl K` on Windows)
finds any page, Task, Mission or project. Only the browser has these:

- **UI Studio:** describe a screen, get a page, and see it in a sandbox without internet.
- **Agent boxes** (Windows): a Linux box for an agent, with a read-only copy of a project. Nothing is written back.
- **Widgets:** the cards on Home, and how they are arranged.
- **Settings → Appearance:** light or dark, glass strength, and the other themes.

---

## The `bunny` command

From any terminal window, you also have **`bunny`** (`~/.local/bin/bunny`, v0.2.0) installed globally alongside the desktop app:

```bash
bunny --version
bunny --help
```
