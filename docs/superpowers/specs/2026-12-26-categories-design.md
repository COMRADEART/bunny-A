# Categories: what belongs together, and which agent does it

**Why.** The owner wants to "create categories for agents and their knowledge" and to start everything from the main chat. The four agents exist, but nothing says
which of them does what, and work an agent owns was not even given the shared memory. This is step 3 of `2026-12-25-shared-memory-design.md`.

## What the owner sees

- **Create by typing:** `/category 3D for Gada: models and scenes in Blender`. The agent and the description are optional. The same name again changes it,
  `/category forget 3D` removes it, `/category` alone lists them. The Memory page shows them too.
- **Work finds its category.** Before Bunny prepares a Mission it picks the category, and the card says so: "3D · Gada". With an agent, the Mission belongs to that
  agent: it shows up at its character and the agent can tell about it. Without one, Bunny coordinates it as before. **Nothing runs before Approve, as before.**
- **Knowledge has a category too.** Notes are sorted by themselves; the Memory page shows where a note went and lets the owner change it.
- **What goes along with work:** the owner's notes for that agent only, all notes of the category (at most eight), and the eight closest others.

## How it decides

The local chat model gets the names and descriptions and may only reply with one of them or "none". Nothing goes to a cloud model for this.

| Way | Result on 26 requests | Time |
|---|---|---|
| **A second short question, only for work (chosen)** | 23 right (9 of the 10 that were not used before) | 0.39 s |
| One question for both "what does it need" and "which category" | 17 of 20, and the first decision fell to 17 of 20 | 0.68 s |
| Compare meanings | 11 of 20 | 0.02 s |

No local model, no answer within 10 seconds, or no category: the Mission is prepared as before.

Notes are asked for in their own words ("in which field is this note needed?"): 43 of 47 right, against 40 when asked like a request. The gain came from one of the
two sets only; on the other both had 20 of 23. A note in the wrong place is still found when it is close to the work.

With an agent, `mission.create` hands the Mission to it with the plan the chat asked for ("fast"); an agent's Missions used to get two or three steps instead of one.
When all ten agent places are taken, Bunny coordinates the Mission itself: a category never holds work up.

## Rules

- At most 12 categories: they are part of every question to the model.
- A note that "stays on this Mac" keeps that promise in a category as well.
- An agent's own notes go along only if the owner wrote them. Its conversation and guesses never do.
- Team Missions, child workers and Missions with a standing permission (agentic) are given no memory, as before.
- Removing a category deletes no note: its notes are sorted again.
- Phones neither see nor change categories.
- An agent's Missions can be approved on the Mac only, as before. So a Mission with an agent cannot be approved from a phone; one without can.

## Not in this step

Learning from work that went well (step 4), several agents at once (step 5), and the personality and goals in an agent's profile: the Mac app cannot edit them yet.
