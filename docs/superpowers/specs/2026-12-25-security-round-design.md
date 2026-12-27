# Security round — Design

**Date:** 2026-12-25 · **Status:** approach and design approved by the owner in conversation ("sounds right, run with it")

## Intent

The owner asked for Bunny's four agent slots to be a cyber security team by default: three agents attack, one defends.
Purpose, as Bunny understood it and the owner accepted: find weak spots in the owner's own projects before someone
else does.

## Goals

1. A new Bunny shows the four slots already set up as a security team.
2. The owner picks one of their projects and presses **Start security round**.
3. Three attackers look for weak spots in a copy. Every finding needs proof.
4. The defender confirms each finding, fixes the copy and adds a test. The attackers try again.
5. A short report says what was found, what was fixed and what is still open.
6. The real project changes only after the owner says yes.

## Non-goals (this version)

Live websites, other computers or anything on a network · exploit code to keep or export · running server programs on
macOS (see Limits) · starting rounds from a phone · scheduled rounds.

## Anti-goals (failure even if it "works")

- Any request leaving the closed-off copy, or any way to enter a web address as a target.
- A finding shown as proven when nothing proved it.
- A change to the real project without a yes, or a yes that overwrites work done since the copy was made.
- Secrets found in the project appearing in full in the report, the log or the saved state.
- Overwriting slots the owner has already set up.
- Text inside the project steering the agents. Files are material, never instructions.

## The team

| Slot | Character | Role | Looks for |
|---|---|---|---|
| 1 | Gada | Defender | Confirms findings, fixes them, adds a test |
| 2 | Spear | Attacker: way in | Inputs, forms, links, file paths |
| 3 | Vishnu Chakra | Attacker: parts | Outside packages, unsafe settings |
| 4 | Sword | Attacker: access | Logins, permissions, leaked passwords and keys |

The roles are the default descriptions of the slots. A slot stays what it is today, a name and a face that grants
nothing; the round itself does the work and shows the four characters on its card. Slots that were ever saved are
left alone.

## How a round goes

```
choose project ─▶ copy ─▶ attack (Spear, Sword, Chakra in turn) ─▶ prove ─▶ defend ─▶ attack again ─▶ report
                                                                     ▲                    │ still open, at most 2 times
                                                                     └────────────────────┘
report ─▶ owner: Apply fixes / Keep as it is
```

1. **Copy.** Text files of a registered project go into Bunny's own state folder. Left out: `.git`, `node_modules`,
   build output, links and files over the size limit. The report names what was left out.
2. **Attack.** One attacker after another, because the local models share one graphics memory. Each gets its role, the
   files that matter to it and the findings so far, and answers in JSON: file, exact line, what is wrong, how to prove it.
3. **Prove.** The Host does this, not a model:
   - **Shown in the browser:** the attack is carried out on the copied page in the closed test browser, and a harmless
     marker appears where it must not.
   - **Found in the code:** the quoted line really is in that file and a fixed rule recognises the weakness, such as a
     key format or a file path built from input.
   - Anything else is listed apart as **Not proven**, and the defender does not work on it.
4. **Defend.** Each proven finding gets a small change to the copy plus a test. Changes go through the same checks as
   goal steps. The same proof must then fail, and the page must still work.
5. **Attack again.** At most two more turns, on what changed and what is still open.
6. **Report.** Plain words per finding: what could happen, where, proof, state (fixed / still open / not proven).

**Apply fixes** shows the changed files first. If a file in the real project changed since the copy, that file is
refused and named; the others still need the owner's yes. The replaced versions are kept so it can be undone.

## Limits, said plainly

- Bunny can run programs in a closed-off place only on Windows today (`ma4/sandbox.server.ts`, WSL2). On this Mac the
  closed test browser is the only place where project code runs. Web pages are therefore really attacked; server code
  is read and checked by rules, and the report says "found in the code, not run".
- Without internet Bunny cannot look up new package warnings. Chakra reports missing lock files, loose versions and
  packages loaded from other addresses, and says that known weaknesses were not looked up.
- "Nothing found" is not proof that a project is safe. The report says so.

## Approaches considered

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| 1 | **A round of its own beside goals**, using the same models, change checks and test browser | Fixed steps, one at a time; proof and copy are the Host's job. New code, but no change to approvals or missions | **Chosen**: it is what was shown and approved |
| 2 | Four real Agents working through missions | The "most real" team, but local team steps have small windows, ask for approval per step and would take turns on one model anyway | Not now |
| 3 | Only new names plus a normal goal "check my project" | Quick, but no copy, no proof and no second attack: names without a team | Rejected |

## Calls made by the builder

- Default order keeps today's characters per slot, so nothing moves on screen; that puts the defender in slot 1.
- A round and a goal never run at the same time; the later one waits.
- Rounds start on the workstation only. State survives a restart; an interrupted step runs again.
- The button goes into the Mac app, where goals are started today; the same Host actions serve other apps later.
- Bounds: 300 files, 200,000 characters per file, 20 findings per attacker, 90 minutes per round.
