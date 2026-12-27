# Quick wins: notices, repeats, typed automations, memory for Goals

**Why.** Compared with Hermes Agent and OpenClaw, four small things are missing that the owner would feel every day. Bunny finishes work or needs an answer
while its window is closed, and nobody notices. An automation runs at most daily and can only be made in a browser form; the Mac app does not show automations
at all. A Goal works for hours without reading what the owner told Bunny to remember.

**Not in this round.** Notices on the phone, monthly cron syntax, automations that start research or a Goal, a model that reads the typed sentence.

## 1. Repeats: every hour, every month

New triggers next to `once`, `daily` and `condition` in `ma4/proactive.ts`. Old records stay valid.

- `{ type: "interval", everyMinutes, start: "HH:MM", end: "HH:MM", timeZone, days? }`. `everyMinutes` is a whole number from 30 to 720. Slots are wall times
  `start + k * everyMinutes` up to and including `end`, on every day or the listed ones, and start again each day. Defaults: `00:00` and `23:59`.
  `start` must not be after `end`.
- `{ type: "monthly", day: 1-31, time, timeZone }`. In a shorter month it runs on the last day, and the preview says so.
- When clocks change, two wall times can be the same instant or change their order. Slots of a day are therefore turned into instants, sorted, and each is used once.
- A schedule whose trigger has more slots a day than `maxRunsPerDay` is refused with a sentence that says so. The limit of 48 a day stays; that is why 30 minutes is the shortest.
- After a long pause nothing piles up: missed slots are one notice, as before.
- The browser form gets "Every few hours or minutes" and "Every month".

## 2. Automations by typing

A fixed grammar in the Host, `ma4/schedule-text.ts`: pure, no model, never guesses. What it does not understand it says, with an example.

- `schedule.draft { text, timeZone, projectId?, model? }`, workstation only, changes nothing. Answers
  `{ ok: true, spec, say, preview }` (`preview` is what `schedule.preview` returns) or `{ ok: false, problem, example }`.
- `schedule.create { spec, approve: true }` creates and approves in one go, so no "please approve" notice appears for something the owner just started. Workstation only, as both parts are today.
- When: `every hour`, `hourly`, `every 2 hours`, `every 45 minutes`, each with `from 9 to 17` and `on weekdays`; `every day`, `daily`, `every weekday`, `weekends`,
  `every monday and thursday`; `every month on the 15th`, `on the 1st of every month`; `today`, `tomorrow`, `on 2027-01-05`, `on January 5` (the next one), `in 20 minutes`, `in 2 hours`, or only `at 18:00` (the next one).
  Times: `8:00`, `20:30`, `8am`, `8.30 pm`, `noon`, `midnight`. A bare 1 to 6 could be morning or afternoon, so Bunny asks. A missing time is asked for, not assumed. `next Friday` and `12/31` are asked back too.
  A date counts only where it is clearly the time: after `on`, beside a time, or at the end. Several days, a range, an unknown spelling, or a repeat that starts or ends on a date are asked back, never cut down to one day. So are days in words that name no date ("in 3 months", "on the weekend"), wherever they stand, and a repeat with an end ("for the next 2 weeks"), an exception or a second time.
  An example never repeats a time that was not understood: copied, it would set the wrong day.
- What: `remind me to ...`, or any other words, is a reminder with those words. `summarize <file> in <folder>` and `check <file> in <folder>` read files from a folder the owner registered; summaries use the local `model` given.
- The "when" may stand before or after the "what".
- A one-time automation ends a day after its run. A repeating one lasts a year, and Bunny asks again when the approval ends after 30 days, as today.
- Without a project the id is `personal`.
- Mac chat: `/every ...`, `/remind ...`, and a message that begins with "remind me". The chat shows a card with the sentence, the next three runs and what it reads, and **Start it** or **Cancel**. Nothing exists before Start.
  A message that begins with "remind me" but is not understood gets the problem and the example, not a cloud answer.
- Mac **Tasks > Automations**: every automation with its state and next run; approve, pause, resume, stop; the latest reminders and results, which can be dismissed. Without this the owner could start something here and only stop it in the browser.

## 3. Notices on the Mac

The Host already decides which events deserve a banner, words them, hides paths and addresses, keeps quiet hours, and gives each one out once (`notification.decide`). The Mac app uses that instead of its own rules.

- Off until the owner turns on **Settings > General > Mac notifications**. Only then does macOS ask for permission. If macOS refuses, the setting says so and stays off.
- For each live event whose type is on the list, the app asks the Host and shows the banner it returns. No banner for events older than 15 minutes. While Bunny is in front, only reminders show.
- A click opens the right place: approvals, Automations, or the chat.
- The list, the same in the Host (`NOTICE_EVENT_TYPES`) and in `MacNotices.swift`; a test compares them:

| Category | Event types |
|---|---|
| `approval_needed` | `approval.required`, `mission.approval_required`, `mission.permission_required`, `agent.waiting_for_approval` |
| `task_completed` | `task.completed`, `mission.completed`, `ptask.notification`, `goal.completed`, `securityround.completed`, `research.completed` |
| `task_failed` | `task.failed`, `mission.failed`, `research.failed` |
| `schedule_triggered` | `proactive.notification` |
| `recovery_needed` | `agent.waiting_for_input`, `mission.waiting_for_user`, `goal.needs_owner` |

- `goal.needs_owner` is new: a Goal stopped by itself. A pause or stop by the owner is not news.
- A step of a Mission gets no banner of its own; the Mission does.
- Reminders are on by default (`schedule_triggered`): the owner made them.
- Titles say what happened ("Reminder", "Goal finished", "Needs your approval") instead of always "Bunny-A". No banner shows an internal word such as `reminder_due`.
- The words of a private note never come from memory: banners only use event details, which hold none.

## 4. Goals read the shared memory

- `GoalDeps.memory?: (about, model, signal) => Promise<string>` returns the finished block or an empty text. The engine asks before planning, before each step and before the review, always about the goal itself and what the owner added.
- The block stands right after the goal in every brief, and takes at most 1,500 characters and at most 15 % of the room. Whole notes only.
- Notes marked "Stays on this Mac" are given only to a model that runs on this computer. If Bunny cannot tell, it counts as not here.
- Without fitting notes, a request stays exactly as it was. If the lookup fails or takes too long, the Goal goes on without.
- What was read is not saved in `goals.json` and not sent in events.

## Approaches

| Question | Chosen | Not chosen, and why |
|---|---|---|
| Understand a typed automation | Fixed grammar | A model: needs 5 to 20 seconds, and a wrong hour is worse than a question |
| Who decides about banners | The Host's existing rules | Comparing snapshots in the app: a second set of rules, and double banners beside the browser |
| Interval meaning | Wall times that restart daily | "N minutes after the last run": drifts, and is hard to show in advance |
| Memory in Goals | One lookup about the goal | One per step title: a title like "Add styles" finds the wrong notes |

## Work items

| ID | Files (nobody else touches them) |
|---|---|
| QW-A schedules | `ma4/proactive.ts`, `ma4/proactive.server.ts`, `ma4/proactive-commands.server.ts`, new `ma4/schedule-text.ts`, their tests, `components/island/proactive-create.tsx`, `proactive-forms.ts` and its test, `package.json` (test lists) |
| QW-B goals and notice rules | `goal-run.server.ts`, `http.server.ts`, `ma4/native-notifications.ts`, `ma4/owner-product.server.ts`, `contracts.ts`, existing tests beside them |
| QW-C Mac app | everything in `native/macos/` |
| QW-D documents | `docs/GUIDE.md`, `CHANGELOG.md`, `native/macos/README.md` |
