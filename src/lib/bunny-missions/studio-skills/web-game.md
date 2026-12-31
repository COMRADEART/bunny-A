---
name: Build a browser game
agent: Game
access: write
does: Builds the designed game for the browser, with tests of its rules.
---

## Steps
1. Read `docs/BRIEF.md` and `docs/DESIGN.md`.
2. Keep the rules apart from drawing and input, in a module without the browser, so they can be tested.
3. Put the numbers of the design in one place.
4. Build start, play, pause and end. Support keyboard, and mouse or touch where it fits.
5. Write tests for the rules, the score, and how a round ends. They run with `npm test`, using only what Node brings along.
6. Use shapes and generated sounds. Add no package, no outside address and no tracking.

## Result
- `index.html` that starts the game, the source files, the tests, and `package.json` with a `test` script.
- `README.md`: how to start it, the controls, and how to run the tests.

## Check before you finish
- Run `npm test`; it passes.
- The game never needs the internet.
- Losing, restarting and pausing work more than once in a row.
