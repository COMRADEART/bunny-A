# UI polish pass: the default glass theme

Goal: remove the generic "AI template" look from the screens people see most (shell, Home, Tasks, Approvals, Agents)
without changing what any control does. Other themes keep their own look; they only pick up shared fixes.

## Tokens (default glass theme)

| Role | Light | Dark | Was |
|---|---|---|---|
| Page | `#f3f5f9` | `#0b0d12` | `#eef2fb` / `#0a0d16` |
| Page washes | `#e3e8f1`, `#e8edf5` (near the page) | `#161b28`, `#131c2b` | lilac and periwinkle aurora `#c9c2ff`, `#bfd8ff` / `#2a2f7a`, `#1b3a6b` |
| Action (primary button) | `#2a56c6`, white label 6.5:1 | `#9ab6ff`, dark label | indigo `#4a5be0` / `#8ea2ff` |
| Focus, working | `#2448b0` | `#9ab6ff`, focus `#b8ccff` | `#3550d6` / `#a9bcff` |
| Hover, pressed | neutral ink at 5% and 10% | neutral light at 6% and 12% | indigo tint at 8% and 16% |
| Decor | `#7f9bd6` | `#7f9bd6` | lilac `#9c7bff` |

Unchanged: glass panels and blur, text and status colours, the type scale (12, 13, 15, 17 px and the page heading),
spacing (4, 8, 12, 16, 24, 32, 48, 64 px), radii (8, 12, 16, 24 px) and motion (150 ms, 220 ms).

## Rules applied

- Labels are sentence case in the default theme (`--eyebrow-case: none`). Themes that are built on capitals
  (cybercore, synthwave, cyberpunk, luxury) keep them through the same token.
- One question per screen. Home asks "What should Bunny work on?" once; its composer no longer repeats it.
- No filler: the sidebar caption, the footer line and eyebrows that only restated the page title are gone.
- Desktop sidebar rows are 36 px; touch screens and phone widths keep the 44 px target.
- Home starters are one quiet row of prefills. Projects and Files are not repeated there; they are in the sidebar.

## Captures

`node scripts/ui-polish-captures.mjs <base-url> <label>` writes Home, Tasks, Approvals, Agents and Settings in light and
dark at 1440, 768 and 390 px to `docs/ux/ui-polish/<label>/`. Run it once on `main` as `before` and once on the polish
branch as `after`, with the same Host state, to compare.

## Round 2 (after the first PC screenshots)

- Dark mode: glass sheen and rim run at a fraction of their light-mode strength, so panels no longer show a white top edge.
- Starters sit inside the compose card as its footer row on the single-column homes (stack, focus); other compositions keep their own cell.
- A notice toast gives the page extra bottom room, so the last row can scroll clear of it.
- A disabled primary (empty box, unpaired device) is a plain neutral control; solid blue only means "this will run".
- Guided setup moved below the question and its starters, as a compact card.

## Round 3

- Guided setup's Continue and Finish are secondary buttons, so the composer's Queue task is the only solid-blue action on Home.
- On desktop the notice toast sits in the bottom-right corner instead of bottom-centre over the main column's buttons; phone keeps its band.
- Context chips and starters share one row of same-size pills, split by a hairline.

## Round 4

- The desktop shell's notice is no longer a floating popup. It renders at the top of the workspace as an in-flow banner that sticks while scrolling, at every width, so it never covers a button, a link or the Context panel. The companion phone surface keeps its own toast above its dock.
