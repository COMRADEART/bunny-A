/** What Bunny brings along for the studio. A part of the program, so that no package can leave them out. The owner's own texts go before them. */
export const STUDIO_SKILLS = {
  "brief": `---
name: Write the brief
agent: Lead
access: write
does: Turns the goal into a short brief that the other agents work from.
---

## Steps
1. Read the goal and what is already in the folder.
2. Decide the smallest version that is worth using. Leave the rest out and say so.
3. Write 5 to 10 requirements that somebody else can test, each with a number: R1, R2 and so on.
4. Name what is unclear and which answer you assumed.

## Result
- The file \`BRIEF.md\`: the goal in one sentence, who it is for, the numbered requirements, what is left out, and the assumptions.

## Check before you finish
- Each requirement can be answered with yes or no.
- Nothing in it was invented as a fact about the owner, users or the market.
`,
  "game-design": `---
name: Design the game
agent: Game
access: write
does: Writes a one-page design for a small game.
---

## Steps
1. Read \`BRIEF.md\`.
2. Describe the core loop: what the player does every few seconds, and why once more.
3. Set the rules, the controls, how it gets harder, and how a round ends.
4. List the screens and states: start, play, pause, end.
5. Write the starting numbers, such as speed, time and points, in one table.

## Result
- The file \`DESIGN.md\`, at most two pages.

## Check before you finish
- Every requirement of the brief is covered, by number.
- A player understands the goal within 10 seconds without a text.
- It can be built without paid pictures, sounds or services.
`,
  "web-game": `---
name: Build a browser game
agent: Game
access: write
does: Builds the designed game for the browser, with tests of its rules.
---

## Steps
1. Read \`BRIEF.md\` and \`DESIGN.md\`.
2. Keep the rules apart from drawing and input, in a module without the browser, so they can be tested.
3. Put the numbers of the design in one place.
4. Build start, play, pause and end. Support keyboard, and mouse or touch where it fits.
5. Write tests for the rules, the score, and how a round ends. The check that Bunny runs starts them. They need only what Node brings along.
6. Use shapes and generated sounds. Add no package, no outside address and no tracking.

## Result
- \`index.html\` that starts the game, the source files, the tests, and \`package.json\` with a \`test\` script.
- \`README.md\`: how to start it, the controls, and how to run the tests.

## Check before you finish
- Run the check; it passes.
- The game never needs the internet.
- Losing, restarting and pausing work more than once in a row.
`,
  "software-design": `---
name: Design the software
agent: Software
access: write
does: Writes a short technical plan that fits the project.
---

## Steps
1. Read \`BRIEF.md\` and the existing code. Follow its style.
2. Name the parts, what each is responsible for, and how data moves between them.
3. Choose the simplest way that meets the brief. Name one alternative and why it is not used.
4. Say what can go wrong: wrong input, no network, an interrupted run.

## Result
- The file \`DESIGN.md\`, at most two pages, with the list of files to add or change.

## Check before you finish
- Every requirement of the brief is covered, by number.
- No new package without a reason.
`,
  "build": `---
name: Build it
agent: Software
access: write
does: Builds the design, with tests.
---

## Steps
1. Read \`BRIEF.md\` and \`DESIGN.md\`.
2. Build one requirement after the other. Keep the changes small.
3. Write a test for each requirement that a program can check. The check that Bunny runs starts them.
4. Handle wrong input with a message that says what to do.
5. Update the README where the use changes.

## Result
- The working change with its tests.

## Check before you finish
- Run all tests; they pass.
- No login data and no personal address is in a file.
`,
  "test": `---
name: Test it
agent: Quality
access: read
does: Looks for what is broken. Changes nothing.
---

## Steps
1. Read \`BRIEF.md\`. Check each requirement by its number. Run what you can run. If you cannot run programs, follow the code step by step and say that you only read it.
2. Try what a user does wrong: empty, very long and odd input, many fast clicks, stopping halfway, starting again.
3. For a game: is it clear, fair, and does each round end? Read the numbers of the design against the code.
4. Look at security: outside text used as code, open addresses, secrets in files.
5. Write only what you saw. Say what you could not check.

## Result
- A list, most serious first. Each point: what happens, how to repeat it, the file and line, and how serious it is: blocks, should fix, or small.
- A table of the requirements: met, not met, or not checked.
- The last line is \`RESULT: PASS\` or \`RESULT: FAIL\`.

## Check before you finish
- No point without a way to repeat it.
- A requirement you did not check is never called met.
`,
  "fix": `---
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
`,
  "final-check": `---
name: Final check
agent: Quality
access: read
does: Decides whether the work is ready for the owner. Changes nothing.
---

## Steps
1. Check each point of the first report again.
2. Check that the repairs broke nothing nearby.
3. Go through the requirements of \`BRIEF.md\` once more.

## Result
- What is ready, what is still open, and what nobody checked, in plain words for the owner.
- The last line is \`RESULT: PASS\` or \`RESULT: FAIL\`.

## Check before you finish
- With an open point that blocks, the result is FAIL.
`,
} as const;
