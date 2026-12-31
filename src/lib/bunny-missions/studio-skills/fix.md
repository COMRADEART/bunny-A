---
name: Fix what was found
agent: Software
access: write
does: Repairs the points of the test report.
---

## Steps
1. Read the report of the Quality agent. Repair what blocks first, then what should be fixed.
2. Repeat each point before you repair it. If you cannot repeat it, say so and change nothing for it.
3. Add a test that fails without the repair.
4. Change nothing that the report does not ask for.

## Result
- The repairs with their tests, and a list: point, repaired or not, and why.

## Check before you finish
- Run all tests; they pass.
- No test was removed or weakened.
