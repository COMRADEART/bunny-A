---
name: Final check
agent: Quality
access: read
does: Decides whether the work is ready for the owner. Changes nothing.
---

## Steps
1. Check each point of the first report again.
2. Check that the repairs broke nothing nearby.
3. Go through the requirements of `docs/BRIEF.md` once more.

## Result
- What is ready, what is still open, and what nobody checked, in plain words for the owner.
- The last line is `RESULT: PASS` or `RESULT: FAIL`.

## Check before you finish
- With an open point that blocks, the result is FAIL.
