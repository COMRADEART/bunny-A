# Research with real sources, by several agents at once

**Status: approved by the owner on 2026-12-26, to be built on this Mac only.** Nothing is pushed or made live before the owner says so.

**Why.** Step 5 of `2026-12-25-shared-memory-design.md` was "several agents at once for research". Looking at what research is today changed the plan: a SkyDive
reads no sources. It is one small local model asked six times from memory. On 12 questions one direct answer of the same model was better 6 times, about equal
4 times and worse twice, in 6 to 10 seconds instead of 35 to 49. (Judged by reading both; the layout shows which is which, so the judging was not blind.) Asked
for a database that works offline, the direct answer said SQLite; the dive never named it. For a booking website the dive advised two databases at once. More
agents without sources would only make more of the same.

## What the owner would see

1. A question that needs sources, typed in Auto: Bunny splits it into two to four parts and shows them on a card.
2. Claude and Codex look for the parts at the same time and read web pages.
3. One agent writes the answer. Every statement has a link, and the sentence from the page it rests on.
4. What could not be checked is listed separately, not left out quietly.

"Just answer" on the card stops it, as today.

## How it would work

- **Parts:** the local chat model splits the question, as it already sorts requests. A simple question stays one part, with one agent.
- **Several at once, one writer.** The agents only read. Each gets its own part, returns findings as statement, link and exact quote, and sees no other agent's work.
- **Bunny checks every quote itself.** It opens the page in its own isolated browser (no private addresses, no owner cookies) and looks for the quote. Not found
  means "not checked". This does not depend on a model.
  A quote is one passage with nothing left out, and signs and raised numbers count (≤ or ≥, 10⁶, m³). What the owner and the writer read is the whole sentence from the page, so a quote that starts too late cannot hide a "not".
- **The writer gets only the findings**, never the raw pages, and has no web access.
- **Nothing enters the shared memory.** At most a suggestion to keep or drop, as in step 4.

## Rules

- A new kind of access, "web", only for these agents: search and read pages, no files, no commands, no project folder. All other work keeps web access switched off.
- A web page can contain orders to agents. These agents can change nothing and know nothing private, so there is nothing to win.
- **The question goes to Claude or Codex and into web searches.** Notes that "stay on this Mac" never go along. With **Local only** there is no web research: the local
  model answers from memory and says so.
- At most four agents, ten minutes and one round. The card shows the tokens used.

## Approaches

| Way | For | Against |
|---|---|---|
| **Claude and Codex search, Bunny checks the quotes (recommended)** | Good search, no new account, quotes checked without a model | Uses the owner's Claude and Codex allowance |
| Bunny searches, the local model reads | Stays on this Mac except for the search | Needs a search service with a key; a small model reads long pages poorly |
| Leave the SkyDive as it is, tracks at the same time | Quick to build | Still no sources |

## Until then

Recommended: Auto answers such questions directly and says that it wrote from memory. A SkyDive starts only when the owner chooses it. That is about five times
faster and was at least as good in 10 of 12 comparisons.

## Found out before building (2026-12-26, against a stand-in for the services, so without using the owner's allowance)

- **Claude Code 2.1.358** can be given exactly `WebSearch` and `WebFetch`: nothing else is offered to the model. Its page reader refuses `localhost`, and got no
  page from `127.0.0.1` or an address in the home network.
- **Its start text** names the working folder, but no account name or email address. These agents get an empty folder with a neutral name.
- **Codex 0.180.0-alpha.5.1** could be limited to web search as well (`shell_tool`, `unified_exec`, `goals` and `view_image` switched off). Bunny refuses this version,
  because only exactly checked versions may run restricted work. That rule stays. Claude looks for all parts until a checked Codex is installed.

## Decided while planning

- **One tap starts it.** The card shows the parts first. The question leaves this Mac and uses the owner's allowance, and Bunny starts no cloud work without approval.
- **The writer returns statements with the numbers of their sources**, and Bunny builds the text and the links. A link the writer invents cannot appear.
- **Nothing found that could be checked:** no writer is started; the card lists what was found and why it was not checked.

## Not known yet

- What one research costs in tokens and time. The first real run, together with the owner, measures it.

## Built, and what was tried

- All six tasks of the plan are done. Added while building: the owner can leave out parts before the start, because each one uses up allowance; a paired phone learns nothing about the runs of a research, and every command that names one is refused.
- An independent review before the merge found that a phone could still reach a run through its id, and that a quote counted with a left-out "not", another sign or another exponent. Both are closed. The 24 quotes of the real research below still count with the stricter check.
- Splitting with the local 9B model takes 1 to 2 seconds. Comparisons become one part for each thing. A question about one thing is sometimes still split in two. Cutting parts off by a count lost a real topic, so that was not kept.
- Bunny's browser read five public pages at once in 2.6 seconds and reported a missing one as missing.
- One whole research ran with the installed Claude Code 2.1.358, a stand-in for the model and a real web page: the real quote was accepted, the invented one was listed as not checked, and the request contained neither the owner's name nor a tool besides the two.
- One real research with a real model ("Compare SQLite, PouchDB and RxDB for an app that works offline and syncs later"): three searches at once and one writer, 47 seconds from the start. All 24 quotes stood on their pages, from 7 websites. 44,300 tokens. The searches opened public pages only, and nothing about the owner was in the logs.
- 24 typical source pages opened with the quote check: 11 of them gave text, 9 refused programs or were not available to them, 1 showed only a notice, 2 were PDFs (they could not be read then, and can be now), 1 address was wrong. Findings from websites that refuse end up under "could not be checked".
- A run that was started again after an error got its whole time again, so a research could take longer than ten minutes. It cannot any more.
- One question says little about others: questions with few or poor sources have not been tried.
