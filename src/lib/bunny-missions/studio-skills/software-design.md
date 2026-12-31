---
name: Design the software
agent: Software
access: write
does: Writes a short technical plan that fits the project.
---

## Steps
1. Read `docs/BRIEF.md` and the existing code. Follow its style.
2. Name the parts, what each is responsible for, and how data moves between them.
3. Choose the simplest way that meets the brief. Name one alternative and why it is not used.
4. Say what can go wrong: wrong input, no network, an interrupted run.

## Result
- The file `docs/DESIGN.md`, at most two pages, with the list of files to add or change.

## Check before you finish
- Every requirement of the brief is covered, by number.
- No new package without a reason.
