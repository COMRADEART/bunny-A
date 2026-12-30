# Changelog

## Unreleased

- **Summaries of very short notes no longer end in an error:** when the notes hold too little for the word count you asked for, Bunny corrects in small steps, removes an empty closing line, and at worst gives the shorter summary and says why.
- **Today's prices and opening hours are looked up:** "How much is a ticket to the museum today?" goes to Research instead of being answered from the memory of the model. For other places, fares and prices on one day, the local model is asked what the question is about; questions about people, apps, games and your own matters are meant to stay in the chat.
- **iPhone app, unpairing without a connection:** when the workstation cannot confirm it, the app says so and keeps the pairing. You can try again or erase it on the phone only. Before, it erased its side silently and the workstation went on trusting the phone. The app also says why it uses the local network.
- **iPhone app, small corrections:** iOS no longer offers to save the one-time pairing code as a password. A finished message says that the answer is on the workstation, as on Android, instead of only "Completed".
- **Answers on your phone:** a chat started on a paired phone now shows its answer there (iPhone, Android and the phone page), if a local model wrote it. The answers to other chats and to research still stay on your computer.
- **Other requests are private:** a paired phone no longer shows what you or another phone asked in a chat, a long-running task or `/noca`. It still shows that a task runs, and can stop it. Missions, goals, schedules and monitors keep their names. What Live Skydive sees on your screen no longer reaches a phone.
- **Phones approve and read only their own:** a phone can no longer approve a request that was made elsewhere, because it cannot read it. It shows only the SkyDives it started itself, and hides the reports of others and the Goals folder in SkyDrive.
- **Phone details:** SkyDrive totals on a phone no longer count hidden files, a phone keeps its own SkyDive reports after 50 newer SkyDives, and its answers stay when Bunny restarts while Ollama is closed.
- **Short summaries:** the short draft is kept when the connection to the model breaks in the middle of a correction.
- **A full memory is named:** when a local model runs out of memory, the chat and Goals say so and what helps, instead of "HTTP 500", and a goal waits until there is memory again.
- **Error reports that stay on your computer:** Bunny notes failed actions and work, work that ran out of time, and crashes of its service or the Mac app by itself, counts repeats, and shows them in **Settings > Errors** (`errors.list`, `errors.fixed`, `errors.reopen`, `errors.clear_fixed`, `errors.report`, workstation only). Keys, requests and file contents are left out, and nothing is sent anywhere. `npm run errors` prints the open ones for a coding agent.
- **Failed Missions no longer block new ones:** The limit of four active Missions counts only those with something running. Most refusals of the Mission engine now say why instead of "Host command failed".
- **Long answers of local models:** A local model is stopped after 2 minutes without a sign of life or 15 minutes in all, no longer after 2 minutes while it is still writing, and the Mac chat follows the answer to its end.
- **Collapsible Mac sidebar and centered Chat shell:** Replaced the top tab bar in `BunnyA.app` with a collapsible left sidebar (`⌘\`) featuring **New chat** (`⌘N`), live **Search chats**, top-level **Automations** (`⌘2`), **Projects** quick-jump, **Today / Yesterday / Earlier** grouped chats, a collapsible **Activity** inspector (`⌥⌘I`), and backward-compatible `sidebarCollapsed` and `inspectorOpen` keys in `config.json`.
- **Visual Automations Studio:** Added a visual studio in the top-level **Automations** (`⌘2`) tab with 5 one-click presets (`Morning brief`, `Research digest`, `Hourly stand-up`, `Weekly goal sprint`, `Monthly check-in`), a Create/Edit builder with live next-3-runs preview (`schedule.preview`, `schedule.create` and `schedule.update` with `approve: true`), **Run now** (`schedule.run_now` on active schedules without shifting the next scheduled slot), expandable per-automation **Run history** (`recentRuns`), and reminder banners routing directly to **Automations**.
- **Scheduled Research briefings and Goal runs:** Expanded Host schedules (`proactive.ts`, `proactive.server.ts`, `schedule-text.ts`) to run scheduled web **Research briefings** (`research <question>`) and autonomous **Goal runs** (`run goal <text>` / `goal <text>`) from both the Visual Automations Studio and `/every` chat commands, using the same approval, secret-refusal, and unattended-run gates as file tasks.
- **Hourly/interval and monthly automations:** Added `interval` (every 30 minutes to 12 hours, optional daily `from HH:MM to HH:MM` window and days, restarting daily on wall time within the 48 runs/day limit) and `monthly` (day 1-31, clamping to the last day of shorter months) schedule triggers with DST-safe slot handling and matching options in the browser schedule form.
- **Typed automations and Mac `Tasks > Automations`:** Added a deterministic Host schedule grammar (`schedule.draft`) and one-step `schedule.create` approval. In Mac Chat, `/every ...`, `/remind ...`, or starting a message with `remind me ...` (Auto/Ask mode) previews the next three runs and read scope before starting on **Start it**; **Tasks > Automations** lists schedules with approve/pause/resume/stop controls and dismissible reminders/results.
- **Native macOS notifications:** Added opt-in **Settings > General > Mac notifications** backed by the Host's `notification.decide` rules (quiet hours, redaction, deduplication, 15-minute freshness window, foreground suppression except reminders, plain-English titles, and `goal.needs_owner` when a Goal stops by itself). Clicking a banner opens Approvals, Tasks > Automations, or Chat.
- **Shared memory in Goals:** Goals now query shared memory before planning, steps, and review (capped at 1,500 characters and 15% of prompt budget, whole notes only). Notes marked "Stays on this Mac" are only passed to models confirmed running locally and are never persisted to `goals.json` or emitted in events.

## 28.0.0-beta.1 (Windows) / 2.3 (Android) — unreleased

First public beta.

- Windows: native workstation with a glass notch that docks to any screen edge, Approval Center for consequential
  actions, multi-agent missions, local models through Ollama, on-device voice.
- Android: native companion that pairs with your PC by a one-time code over HTTPS, with one permission and no tracking.
- Connection status uses plain language ("your PC", "Offline"); a pairing that is about to end is called out.
- Android notices a restored network within 5 seconds while the app is open.
- Android targets API 36 (Android 16), as Google Play requires; back navigation uses the Android 13+ back callback.
