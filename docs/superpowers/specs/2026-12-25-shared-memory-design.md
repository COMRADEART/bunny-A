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
- **Few entries.** At most six, each at least 0.50 similar. A missed note costs more than an extra one of about 30 tokens. Messages without content words ("thanks") read nothing.
  A Mission gets the eight closest, however close: a rule like "always export GLB" hardly resembles "model a lighthouse", and eight notes are little for work.
- **The owner's words are searched**, not the project facts and attached files the composer puts in front of them.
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
- The first limits (at least 0.56, close to the best, at most four) looked good on those 24 questions, but found 15 of 20 in a second set and 4 of 9 in a third.
  In a try with a real model they dropped a nut allergy from a question about a birthday cake, because another note fitted better.
- With the limits above: 50 of 53 right notes over all three sets, about 3.6 notes per question that it did not need, and 19 of 35 unrelated questions got some.
  The limit was chosen on these same questions, so real use may do a little worse. Word search found none of the 20 in the second set.
- On 14 work requests with 32 needed notes, the rule for questions found 15 and the eight closest 26.
- The search model needs 323 MB and stays loaded beside the largest chat model here (21 GB).
- Published: false shared facts were repeated 97-99 % of the time (arXiv 2609.30813, summary read), so agents may not add facts by themselves.
