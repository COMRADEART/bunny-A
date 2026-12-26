# One shared memory for every agent

**Why.** The owner wants to type everything into one chat, and every agent should know what the others know: facts, skills and knowledge. Today each of the
four agents has private notes, and the main chat and normal tasks never read them.

## Steps

1. **Shared memory, read by the main chat and every task** (this branch).
2. The main chat chooses the category and the agent and starts the work.
3. Categories made by typing. A category is a label in the shared memory, not a wall.
4. Learning: the record of a task that worked, and facts an agent suggests. The owner keeps or drops them.
5. Several agents at once for research. One agent writes.

## Step 1

- **One pool.** New scope `shared`, read by the chat, tasks, Missions and all four agents. Notes the owner wrote for one agent move there once. Conversation
  summaries stay with their agent, and Project notes stay inside their Project.
- **Search by meaning.** `nomic-embed-text` on this Mac turns entries and questions into vectors. They are kept next to the entry and deleted with it. Without
  the model, or if Ollama is on another machine, the word search answers.
- **Few entries.** At most four, each at least 0.56 similar and within 0.05 of the best. Messages without content words ("thanks") read nothing.
- **"Stays on this Mac".** A marked entry never goes to a cloud model. This is decided when a task starts, and again if it moves to another model. If Bunny
  cannot tell where a model runs, it counts as cloud. The steps of a Mission read each other's results, so a Mission gets marked entries only if all of it stays on
  this Mac.
- **Trust as before.** What the owner says hides guesses with the same name, outside text is quoted, and passwords and keys are refused.
- **Only the owner adds entries in this step**: in the Memory tab, or with `/remember` in chat. The chat shows which entries it used.
- **Not read by** team Missions and child workers (they have their own fixed input), Goals, single-tool requests, and paired phones.

## Approaches

| Way | For | Against |
|---|---|---|
| **Extend Lotus (chosen)** | Trust rules, revisions, forgetting and the Memory tab exist and are tested | Its four-agent names need a new shared scope |
| A memory product (Mem0, Zep, Letta) | Ready made | Another service, unclear benchmark numbers, notes leave SQLite |
| Plain text files | Simple | No trust, no "stays on this Mac", no search by meaning |

## Evidence

- Measured here on 24 notes and 24 questions in other words: the right note was among the first three 6 times with word search, 23 times by meaning.
  Mixing both put it first 12 times, meaning alone 19 times. One question takes about 6 ms, the first after a pause about 0.3 s.
- With the limits above: right note given 21 of 24 times. The limits were chosen on these same questions, so a second set checked them: 15 of 20, and none of
  12 unrelated questions got a note. Word search found none of those 20. Thirteen other rules were tried on both sets and none was clearly better.
- The search model needs 323 MB and stays loaded beside the largest chat model here (21 GB).
- Published: false shared facts were repeated 97-99 % of the time (arXiv 2609.30813, summary read), so agents may not add facts by themselves.
