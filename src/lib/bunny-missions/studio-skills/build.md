---
name: Build it
agent: Software
access: write
does: Builds the design, with tests.
---

## Steps
1. Read `docs/BRIEF.md` and `docs/DESIGN.md`.
2. Build one requirement after the other. Keep the changes small.
3. Write a test for each requirement that a program can check. They run with `npm test`, or with the test command the project already has.
4. Handle wrong input with a message that says what to do.
5. Update the README where the use changes.

## Result
- The working change with its tests.

## Check before you finish
- Run all tests; they pass.
- No password, key or private address is in a file.
