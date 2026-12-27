# Learning: Bunny suggests what is worth remembering

**Why.** The shared memory only knows what the owner typed with `/remember`. Rules said in passing ("always GLB, never FBX") and things found while working ("the
printer listens on port 9100, not 631") are lost. This is step 4 of `2026-12-25-shared-memory-design.md`.

## What the owner sees

Under the newest chat message: **Remember this for every agent?** "no, always export as GLB, never FBX" **[Keep] [Drop]**. The Memory page lists all open suggestions.

- **Nothing enters the memory without Keep.** No model and no agent reads a suggestion before that. What was dropped is not suggested again.
- It comes from two places: a sentence the owner wrote in the chat, or a sentence from the report of a finished Mission.
- **The words are never the model's.** A suggestion is always a sentence that is already there. A Mission's sentence gets the Mission's title as its name.
- Kept notes go to the category of their Mission; others are sorted as usual.
- Said while **Local only** was on, or found by a Mission that ran only here: the kept note stays on this Mac.

## How it finds them

The local chat model does it after the answer or the work is finished, in the background queue: nobody waits for it, and questions go first. Never a cloud model.

| Way | Chat messages | Reports |
|---|---|---|
| The model writes the note | right 17 of 17, but one note said the opposite of the owner's words | 17 of 21 |
| It points to a sentence by number | 26 of 32, 6 wrong suggestions | **20 of 21 (chosen)** |
| It names the kind of sentence first | 29 of 32, 0 wrong | 16 of 21, 5 wrong |
| It answers yes or no | 51 of 56, 4 wrong | |
| **It writes a note, but only whether it wrote one counts (chosen)** | 51 of 56, **0 wrong**, 5 missed | |

Each sentence of a message is asked about alone: of 12 messages with several sentences 11 were right that way, against 7 when asked about the whole message.
The chosen way for reports had 10 of 12 right on fresh examples; the two mistakes were suggestions nobody needs.

A wrong suggestion costs a tap each time; a missed one costs little, because `/remember` exists. So the way without wrong ones was chosen for the chat.

## Rules

- Questions, thanks, "continue" and pasted text (over 600 characters) are not looked at.
- Sentences that look like credentials or like orders to agents are never suggested. A report can quote a hostile file, so this check does not depend on the model.
- At most 20 open suggestions; the oldest goes first. One per message and one per Mission.
- Only the owner's own Missions: no team Missions, workers, or Missions that a remote device released.
- Phones neither see nor answer suggestions.

## Not built

- A separate record of tasks that worked. The Mission history already has it, and giving old results to new work without a look from the owner is how wrong or
  planted text would spread. What matters from it is suggested as a sentence.
- Changing the words of a suggestion: `/remember` does that.
