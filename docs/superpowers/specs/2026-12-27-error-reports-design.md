# Error reports, and three faults they would have shown

**Why.** On 2026-12-27 a mission was refused because four missions that had failed days before still counted as active. The app
said "Host command failed. Inspect operation state before retrying." The reason was in `host-failures.jsonl`, which nobody reads.
A minute earlier a local model was cut off after two minutes while it was still writing. The owner wants errors collected without
doing anything, so that a coding agent can be told "fix the errors" and find what it needs.

**Approved by the owner on 2026-12-27:** the three fixes, a private list on this Mac, repairs started by the owner, a separate
branch, and a question before merging.

**Approaches.** (1) *A local list, repairs started by the owner* - chosen. (2) *GitHub issues* - no: the repository is public.
(3) *Bunny starts a coding agent for each new error* - later, if at all: it uses the owner's allowance and changes code while
nobody looks. An outside crash service is ruled out by `PRIVACY.md`.

**Not in this round.** Repairs that start by themselves; errors of the Windows, Android and web clients; sending anything anywhere.

## 1. Three faults (EA)

**Missions hold a place only while something runs.** `maxActiveMissions` (4) counts missions that are `ready`, `running` or
`verifying`, and `waiting_for_user` ones that still have a step in `running` or `verifying`. A `ready` step does not count there: the
scheduler starts steps only for a mission that is `running` (found in review; the first version counted it). `MISSION_ACTIVE` itself stays
as it is: revoking a phone and the budgets of workers use it. Both places that count (approve, `deriveWorkerAuthorization`) use
one new function. **Try again** needs a free place as well, checked before anything changes; answering a question never does, and neither does work that goes on
after a restart (Agent recovery, a renewed authorization), so the number can be above the limit for a while.

**A refusal says why.** Refusals in `bunny-missions/manager.server.ts` that the owner can meet and that come before anything has
changed become `CommandRefusedError`. A throw that can follow a change, or that means an internal fault, stays an `Error`. The
text for the limit: `4 missions are already running, which is the limit. Wait until one is finished, or stop one.`

**Local models may take their time.** Without a limit in the request, a task on a local Ollama model (not a hosted tag) stops after
2 minutes without a sign of life, or after 15 minutes in all. Every part the model sends counts, its thinking too, which is neither
stored nor shown. Waiting for the one local model slot counts as quiet. A limit in the request, missions, goals and every other provider work as before. Stop reasons keep
their beginning, which `presentation.ts` reads: `Runtime limit reached. No new text for 2 minutes.` and
`Runtime limit reached. One answer may take 15 minutes.` The Mac chat follows an answer until its task has ended (it gave up after 3 minutes).

## 2. Error reports in the Host (EB)

New `src/lib/bunny-host/error-reports.server.ts`, stored in `<diagnostics>/error-reports.json` (0600, written whole and then renamed).

```ts
type ErrorReport = {
  id: string;                       // "er-" + 12 hex characters of the fingerprint
  kind: "command_failed" | "work_failed" | "work_cut_off" | "service_crash" | "app_crash";
  status: "open" | "fixed";
  what: string;                     // fixed words of ours: "Approving a mission", "A task", "Bunny's service"
  why: string;                      // the reason, cleaned, at most 300 characters
  where: string;                    // command or part: "mission.approve", "tasks", "app"
  stack: string | null;             // cleaned, at most 2,000 characters
  count: number; firstAt: number; lastAt: number;
  version: string; lastVersion: string;   // release version, or the short commit of a development copy
  fixedAt: number | null; reopened: number;
};
```

- **Collects:** every contained failure and fatal error of the Host (`HostContainment`, before its one-per-minute filter); failed
  tasks, missions, research and goals; work stopped by a time limit; an end of the service without a goodbye, unless the Mac was restarted
  in between; and what the Mac app reports about its own crashes. Intended refusals and stops by the owner are not errors.
- **Same error:** same kind, place and reason, with numbers, ids and paths taken out of the comparison, except exit codes and HTTP states written as `HTTP 404` or `status 404`. It raises `count` and `lastAt`.
  For `app_crash` the first three lines of the stack count as well: most crashes of a Swift app have the same reason.
- **Fixed** is set by the owner. The same error afterwards opens the report again (`reopened` + 1), with the reason and the stack of the new one.
- **Only our own words:** the reasons of mission steps, goals, team plans and Bunny's own checks can hold the output of a program, the text of a page or the
  answer of a model, so they are never copied. They are compared with the list in `error-own-words.ts`, and our text from there goes into
  the report. A reason that is not in the list gives a general sentence (`What it said may be private and is left out.`). Found in review: the
  first version cleaned these reasons, and file contents got through. Reasons that come from a provider are still cleaned as described next, so text that the provider quotes and that Bunny does not hold itself
  (a file that an agent read) can remain.
- **Private:** `safeError`, then `redactDiagnosticString`; the owner's own words (title, prompt, objective, question of the work) are replaced by
  `[your text]`. No file contents, no model output.
- **Bounded:** 200 reports, the oldest fixed ones go first. A failing disk or a damaged file never stops the Host and never makes a report about itself.
- **Commands**, workstation only, also while the Host is degraded: `errors.list {}` -> `{ data: { open, reports } }` (open first, newest first);
  `errors.fixed { id }`, `errors.reopen { id }` -> `{ data: { report } }`; `errors.clear_fixed {}` -> `{ data: { cleared } }`;
  `errors.report { kind: "app_crash", why, stack, at, version }` -> `{ data: { report } }`, where the same `at` again changes nothing.
  Text that is too long is cut, not refused: the app tells crashes in order, and one that is always refused would hold back the next ones.
- **Event** `error.reported` for a new or reopened report only. Its detail is `what` and nothing else.
- **For coding agents:** `npm run errors` prints the open reports of this computer (reads the file, changes nothing). `AGENTS.md` says how to work on them.

## 3. Mac app (EC)

New `ErrorReports.swift`; **Settings > Errors** (`SettingsSubTab.errors`).

- Each report: what did not work, why, when (first, last, how often), version, and a badge Open, Came back or Fixed. Actions: **Mark as fixed**,
  **Open again**, **Copy**; **Clear fixed** for the list. Empty: "No errors. Bunny notes them here by itself."
  One line under the title: "This list stays on this Mac. To have the errors repaired, tell Claude Code: fix the errors."
- On `error.reported`: a short message, `<what> did not work. See Settings > Errors.`, at most one a minute, and the list is read again.
- **Crashes of the app:** at the start, once the Host is connected, the app reads new `BunnyA-*.ips` files in `~/Library/Logs/DiagnosticReports` (its own only):
  kind of the exception and the names of the first functions, never the rest. The first start only remembers the time. A crash is remembered as told after the Host has taken it.

## Checks

Tests first for each fault. EA: `missions.test.ts`, `host.test.ts`. EB: `error-reports.test.ts` (in `test:host-extra`) and one run on a disposable Host.
EC: `build.sh` without warnings, `UITests/run-ui-tests.sh`, pictures looked at. An independent reviewer reads the whole diff and runs everything again.
