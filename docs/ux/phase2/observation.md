# Mac first-session study

Status — prepared, no attended sessions yet. Use the classic layout for the baseline before showing the optional preview. Use five volunteers for each layout, and reserve a separate group for final acceptance. Keep each session on a fresh disposable profile with a working local model, the same window size, no private files and no external credentials. Do not record participant names, screen contents or personal prompts.

## Setup for the moderator

Create a scratch project named Cedar and a meeting note with the text below. Run one rehearsal on disposable data. Reset between participants. If setup or the Host fails, record the blocker and do not score a pass. Check the saved file yourself before counting completion.

> We chose SQLite, a navy header, PDF export, a pilot with 12 teachers and offline support. We still need an onboarding owner and a pilot date. Neither has been agreed.

## Read aloud

“Please use Bunny to turn these notes into a one-page project update and save it in Cedar. When Bunny asks for permission, show me where you can review what is waiting. Once you are comfortable with the proposal, finish the task and open the saved result. Please tell me what you expect as you go. You can stop at any time.”

Avoid giving directions or naming controls. Record the first click, pauses, wrong turns, words the participant uses, time to the first correct file, and any hints. After the task, ask where they would stop ongoing work, what they expect to leave the Mac and which labels they would change. The owner selected Files, Model briefing, Quick assistant and Work for the preview. Hold these names back during the task. Afterwards, check what participants expect from a Model briefing and whether they expect web sources.

## Scoring

Record one row per session in [sessions.csv](sessions.csv). Mark each outcome yes, no or blocked. Count a success only when the participant finds the pending approval, saves the correct update and opens it without hints. Verify all five decisions and two unresolved questions and check for invented dates or owners. Record a missing Stop or approval control separately as a blocker. Keep the classic layout available. The preview needs at least four of five unassisted successes and no loss of access to Stop or approvals.

### Recording the study

Use a fresh copy of the header for each study, with five classic sessions first and five preview sessions. Give every session a unique anonymous code. Use `classic` or `preview` for layout. Include window size, model, first click, hesitation, wrong turns and vocabulary. Use “none” for an observed absence. Quote fields containing commas. Mark hints yes or no. Use whole seconds to the first correct update and leave seconds empty if there was none. Leave blocker empty unless a problem occurred. Describe every blocked outcome. Never silently replace an unsuccessful session.

From the repository root, run `python3 -B scripts/quality/phase2.py`. It reads the log locally and prints group totals without displaying the observations. Exit 2 indicates pending or blocked, 1 indicates malformed input and 0 indicates the study threshold was met. Independently confirm the participant groups and file contents. A study pass still requires the [attended interaction check](accessibility.md). Keep automated rehearsals out of the log.
