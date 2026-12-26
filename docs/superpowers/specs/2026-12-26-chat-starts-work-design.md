# The chat finds out what a request needs

**Why.** The owner wants to type everything into one chat. Today they must first choose Ask, Plan, Build, SkyDive or Goal, and a request typed in the wrong mode
gets the wrong thing: "build me a game" in Ask gets a text about a game.

This is step 2 of `2026-12-25-shared-memory-design.md`. Categories and the choice between the four agents need step 3. Until then Bunny's router keeps choosing
the engine (Claude, Codex or a local model).

## What the owner sees

- A new first mode, **Auto**, is the default. The other modes stay for those who want to decide themselves.
- **A question** is answered in the chat, as in Ask.
- **Work** (something on the computer is made or changed) becomes a Mission with its card in the chat. Nothing runs before the owner taps Approve.
- **Research** starts a SkyDive at once. It only reads.
- Under the newest message stands a button for the other way: "Make it a Mission" under an answer, "Just answer" under research that runs or a Mission nobody
  approved yet (it is stopped first). A plain question gets no button.

## How it decides

1. A slash command or a chosen mode always wins.
2. A single sentence that starts like a question ("what", "why", "how", ...), thanks, and "continue" are answered. No model is asked, so it costs no time.
3. Everything else is read by the local chat model, which may only reply `answer`, `work` or `research`. It is the model that answers next, so it is loaded
   anyway. The text never goes to a cloud model for this, also when Claude is chosen for the chat.
4. No local model, no reply within 30 seconds (a model that has to be loaded first takes a while; the answer would have waited for it too), or a reply that
   makes no sense: it is answered. An answer too many does no harm.

The decision uses a short prompt of its own. Behind a long chat of about 6,000 tokens it took 5 seconds, because the model read the whole chat even for a request
that then became a Mission. With its own prompt it stays near half a second, and the model still remembers the chat for the answer after it (66 ms).

Goals run for hours, so Bunny never starts one by itself.

## Follow-ups

"Make it blue" only makes sense with what came before. When a request leans on the chat, the last question and its answer go along, for the decision and for the
Mission; the card says so. Words like "it", "that", "the second one" tell (21 of 22, as good as asking the model). A request that stands on its own takes nothing
along: the chat only confused the decision (18 of 22 with it), and nobody expects an unrelated chat to reach Claude.

**An answer written with an entry that "stays on this Mac" does not go along**, unless the whole Mission stays on this Mac. The same now holds for the chat history
a hosted model is given.

## Approaches

| Way | For | Against |
|---|---|---|
| **Question words, then the local chat model (chosen)** | 27 of 28 right on requests not used while choosing the rules, 11 of 12 on known ones | About 0.45 s for requests that are not plain questions |
| Compare with example requests by meaning | 8 ms | 33 of 40, and all 7 mistakes took a question for something bigger |
| Let Claude or Codex decide | Probably the most accurate | Costs tokens and seconds for every message, and sends every message away |

Measured with `qwen3.5:9b` on requests written for the test, some with typing mistakes. The two mistakes: "tell me about the roman empire" was taken for research
and "no, the other way around" for work. Comparing by meaning was measured on 40 other requests, where asking the model got 37.

## Not in this step

- The choice between the four agents and the categories (step 3). The router chooses the engine, as before.
- The web page and the phone: they have no modes yet, and a phone cannot create Missions.

## Added later: when the owner only tells something

"The client is called Okafor GmbH, not AG" and "When is our shop closed? Answer in one sentence." were taken for work (5 of 24 such messages wrong). The model may now also
answer "told", which Bunny answers in the chat. All 24 are right, 15 of 15 new ones too, and of 124 earlier requests one changed for the worse ("write an email to my
landlord"); naming emails, poems and translations under "answer" put that right too, with none of 176 requests worse than before. Putting the same words into the description of "answer" made 13 known requests worse, so it is a kind of its own.
