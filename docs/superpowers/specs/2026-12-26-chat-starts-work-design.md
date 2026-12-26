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
- One line says what Bunny decided, with a button for the other way: "Make it a Mission" under an answer, "Just answer" under a Mission nobody approved yet.

## How it decides

1. A slash command or a chosen mode always wins.
2. A sentence that starts like a question ("what", "why", "how", ...) is a question. No model is asked, so it costs no time.
3. Everything else is read by the local chat model, which may only reply `answer`, `work` or `research`. It is the model that answers next, so it is loaded
   anyway. The text never goes to a cloud model for this.
4. No local model, no reply within 6 seconds, or a reply that makes no sense: it is a question. An answer too many does no harm.

Goals run for hours, so Bunny never starts one by itself.

## Follow-ups

"Make it blue" only makes sense with what came before. A Mission from Auto therefore gets the last messages of the chat as context, marked as such. **Answers
written with an entry that "stays on this Mac" are left out**, unless the whole Mission stays on this Mac.

## Approaches

| Way | For | Against |
|---|---|---|
| **Question words, then the local chat model (chosen)** | 37 of 40 right; the 3 mistakes were answers too many, never a question taken for work | About 0.5 s for requests that are not plain questions |
| Compare with example requests by meaning | 8 ms | 33 of 40, and all 7 mistakes took a question for something bigger |
| Let Claude or Codex decide | Probably the most accurate | Costs tokens and seconds for every message, and sends every message away |

Measured with `qwen3.5:9b` on 40 requests that I wrote myself, some with typing mistakes. Middle 0.49 s, slowest 1.8 s (first use).
