# Security Round Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bunny's four slots are a security team by default, and one press lets three attackers and a defender find, prove and fix weak spots in a closed-off copy of one of the owner's projects.

**Architecture:** A `SecurityRoundEngine` beside `GoalEngine`, with the same local-only chat, model choice and change parser. The Host owns everything that must be trusted: the copy, the fixed rules, the harmless test inputs, the proof and writing back. Models only add suspicions and write fixes.

**Tech Stack:** Node 24 `--experimental-strip-types`, node:test, Playwright (present), SwiftUI Mac app.

**Spec:** `docs/superpowers/specs/2026-12-25-security-round-design.md`

## Global Constraints

- Target is a registered project id only. No field anywhere accepts a web address, host or port.
- Round browser: no network at all, the three `LIBRARY_HOSTS` included.
- Models never write attack inputs. They name a page and a field; the Host uses its own harmless marker.
- Project code never runs outside the test browser. No package installs, no shell.
- Bounds: 300 files, 200,000 characters per file, 20 findings per attacker, 90 minutes per round, at most 2 more attack turns.
- Left out of the copy: `.git`, `node_modules`, `dist`, `build`, links, names starting with `.`, non-text files, files over the limit. The report names them (first 50, then a count).
- Secrets are masked (`first 4 characters + "…"`) in findings, events, report and saved state.
- Only local models (`goalChat`). Files enter prompts as material between fixed markers.
- Actions are workstation-only; `security` is left out of device projections.
- Exact copy: `"Shown in the browser"`, `"Found in the code, not run"`, `"Not proven"`, `"Nothing found. That is not proof that the project is safe."`, `"Known weaknesses of packages were not looked up, because a round has no internet."`
- Gates before each commit: the task's tests, `npm run typecheck`, `npm run lint`. Before the last: `npm run test:ui` and the full backend tests.

## Review Focus

1. The model is down or answers nonsense: the round pauses with the reason and never reports "Nothing found" (Task 5).
2. The owner edits a file during the round: that file is refused by name, never overwritten (Task 3).
3. A project without web pages: the round finishes on rules alone and says nothing was run (Task 5).
4. Text in a project file tells the agents to report all clear or write elsewhere: rule findings stay, paths outside the copy are refused (Task 5).
5. The Host restarts in the middle: the round continues from its saved copy, without a second copy or lost findings (Task 5).

---

### Task 1: The four slots are a security team by default

**Files:** Modify `src/lib/bunny-host/personal-agents.ts`; Test `personal-agents.test.ts`

**Interfaces — Produces:** `SECURITY_TEAM: Record<WeaponId, { role: "attacker" | "defender"; title: string; focus: string }>`; `defaultPersonalAgentsConfig` fills `description` (title), `purpose` (focus) and `responsibilities` from it. Names, order, `agentId: null` and `revision: 0` stay.

- [ ] **Step 1: Failing test**

```ts
test("defaults: three slots attack, one defends, and saved slots are left alone", () => {
  const slots = defaultPersonalAgentsConfig(0).slots;
  assert.deepEqual(slots.map((s) => [s.slot, s.weapon, SECURITY_TEAM[s.weapon].role]), [[1, "gada", "defender"], [2, "spear", "attacker"], [3, "chakra", "attacker"], [4, "sword", "attacker"]]);
  for (const s of slots) { assert.equal(s.description, SECURITY_TEAM[s.weapon].title); assert.equal(s.purpose, SECURITY_TEAM[s.weapon].focus); assert.equal(s.agentId, null); }
  const saved = JSON.stringify({ ...defaultPersonalAgentsConfig(0), revision: 1, slots: valid() });
  assert.equal(parsePersonalAgentsConfig(saved).slots[0].description, validatePersonalAgentSlots(valid(), ids())[0].description);
});
```

- [ ] **Step 2:** `node --experimental-strip-types --test src/lib/bunny-host/personal-agents.test.ts` → fails: no `SECURITY_TEAM`.
- [ ] **Step 3:** Implement. Titles: "Defender", "Attacker: way in", "Attacker: parts", "Attacker: access"; focus = the spec's "Looks for" column. Tags: gada `coding, testing`; the others `review, testing`.
- [ ] **Step 4:** Same command passes; `npm run test:ui` passes (Studio and preview use these defaults).
- [ ] **Step 5:** Commit "Make the four agent slots a security team by default".

### Task 2: Fixed rules and masking

**Files:** Create `src/lib/bunny-host/security-rules.ts`, `security-rules.test.ts`

**Interfaces — Produces:**
`type RuleHit = { rule: RuleId; by: "spear" | "chakra" | "sword"; file: string; line: number; quote: string; what: string; harm: string; fixable: boolean }`,
`scanFiles(files: ReadonlyMap<string, string>): RuleHit[]`, `stillThere(files, hit: Pick<RuleHit, "rule" | "file" | "quote">): boolean`, `maskSecrets(text: string): string`.

| Rule | By | Recognises | Fixable |
|---|---|---|---|
| `secret` | sword | private key blocks; AWS, GitHub, Google, Slack and Stripe live key formats; `password`/`secret`/`token` set to a literal of 8+ characters that is no placeholder | yes |
| `login-in-page` | sword | browser code comparing a password with a literal | yes |
| `path-from-input` | spear | file call or `path.join` using `req.query/params/body` | yes |
| `command-from-input` | spear | `exec`/`execSync`/`spawn(..., {shell:true})` with request input | yes |
| `sql-from-input` | spear | `query(`/`exec(` with request input joined into the text | yes |
| `eval-from-input` | spear | `eval`/`new Function` on input or address values | yes |
| `loose-version` | chakra | dependency `*`, `latest`, or a git/http address | no |
| `no-lock-file` | chakra | dependencies without any lock file | no |
| `outside-script` | chakra | `<script src="https://…">` without `integrity` | no |
| `tls-off` | chakra | `rejectUnauthorized: false`, `NODE_TLS_REJECT_UNAUTHORIZED = "0"` | yes |
| `open-cors` | chakra | any origin allowed together with credentials | yes |

- [ ] **Step 1: Failing tests**, one weak and one safe sample per rule in a table:

```ts
for (const [rule, name, weak, safe] of SAMPLES) test(`rule ${rule}: caught when weak, silent when safe`, () => {
  assert.deepEqual(scanFiles(new Map([[name, weak]])).map((hit) => hit.rule), [rule]);
  assert.deepEqual(scanFiles(new Map([[name, safe]])), []);
});
test("a secret never leaves in full", () => {
  const key = "ghp_" + "a1B2".repeat(9), [hit] = scanFiles(new Map([["a.js", `const k = "${key}";`]]));
  assert.ok(!JSON.stringify(hit).includes(key)); assert.match(hit!.quote, /ghp_…/); assert.equal(maskSecrets(`x ${key} y`), "x ghp_… y");
});
test("a finding is gone only when the weakness is gone, not when its line moved", () => { /* add a line above → stillThere true; replace the call → false */ });
```

  Safe samples include `password: ""`, `process.env.TOKEN`, `"your-password-here"`, a parameterised query, and a comment that mentions `eval`.
- [ ] **Step 2:** Run → module missing. **Step 3:** Implement. `stillThere` rescans and compares rule, file and masked quote. **Step 4:** Pass.
- [ ] **Step 5:** Run `scanFiles` over Bunny's own `src` once and read every hit; a false alarm becomes a safe sample. Commit "Recognise common weak spots with fixed rules".

### Task 3: The copy, writing back and undo

**Files:** Create `src/lib/bunny-host/security-copy.server.ts`, `security-copy.test.ts`

**Interfaces — Produces:** `copyProject(root: string, to: string): { left: string[]; hashes: Record<string, string> }`; `readCopy(folder: string): Map<string, string>`; `applyFixes(input: { root: string; copy: string; hashes: Record<string, string>; files: string[]; backup: string }): { written: string[]; refused: { file: string; why: string }[] }`; `undoFixes(input: { root: string; backup: string }): { restored: string[]; refused: { file: string; why: string }[] }`. Folders are made with mode 0700, files 0600.

- [ ] **Step 1: Failing tests** in a temp folder: copy leaves the project byte-identical and leaves out `.git`, `node_modules`, `.env`, a link to `/etc/hosts`, a binary and a 200,001-character file, each named in `left`; file 301 is named in `left`; `applyFixes` writes an unchanged file and refuses one edited since the copy with `"changed since the copy"`; refuses `../x`, an absolute path, and a file whose folder was replaced by a link; a new file is refused if one appeared there meanwhile; `undoFixes` restores the exact bytes, removes files it added, and refuses a file edited after the fix.
- [ ] **Step 2:** Run → fail. **Step 3:** Implement: sha256 of bytes, `realpath` of the parent must stay inside the real root, write to a temporary name then rename. **Step 4:** Pass. **Step 5:** Commit "Copy a project for a security round and write fixes back safely".

### Task 4: Proof in a browser without internet

**Files:** Modify `page-check.server.ts` (extract `launchTestBrowser(hosts: readonly string[])`; add `offline?: boolean` to `tryPage` options); Create `security-probe.server.ts`, `security-probe.test.ts`

**Interfaces — Produces:** `type PageAttack = { page: string; kind: "field" | "query" | "hash"; name: string }`; `attackPages(files, signal, extra?: PageAttack[]): Promise<{ tried: number; shown: PageAttack[] } | null>` (null: no browser here); `proveAttack(files, attack, signal): Promise<boolean | null>`.

- [ ] **Step 1: Failing tests:** a page writing `location.search`'s `name` with `innerHTML` is shown (`query`); a note field added to a list with `innerHTML` is shown (`field`); the same pages with `textContent` are not; `offline: true` blocks a script from `unpkg.com` and still reports the page's other results; a page in an endless loop ends within 30 s.
- [ ] **Step 2:** Run → fail. **Step 3:** Implement. The Host's only marker is an image tag whose error handler sets `window.bunnyMark`; shown means that value exists. Entries: every visible text field (fill, Enter, then the form's first button), every name read by `URLSearchParams.get("…")`, the hash; at most 40 per round, one fresh page each. **Step 4:** Pass, and `model-lab.test.ts` still passes. **Step 5:** Commit "Prove page weaknesses in a browser without internet".

### Task 5: The round itself

**Files:** Modify `goal-run.server.ts` (extract `mergeOutput`, add `turn`); Create `security-round.server.ts`, `security-round.test.ts`

**Interfaces**
- Consumes: Tasks 1–4; `GoalChat`, `parseOutput`, `checkFile`, `pickModel`.
- Produces from `goal-run.server.ts`: `mergeOutput(files: ReadonlyMap<string, string>, output: GoalOutput): { pending: Map<string, string>; problems: string[] }` (path rules included; `GoalEngine.apply` uses it), and `GoalDeps.turn?: (signal: AbortSignal) => Promise<() => void>`, held while a goal works.
- Produces: `type SecurityFinding = { id: string; by: WeaponId; file: string; line: number; quote: string; what: string; harm: string; proof: "browser" | "code" | "none"; state: "found" | "fixed" | "open" | "unproven"; note: string | null }`; `type SecurityRound = { id; projectId; projectName; status: "queued" | "running" | "paused" | "completed" | "stopped"; phase: "copy" | "attack" | "defend" | "again" | "report"; by: WeaponId | null; turn: number; findings: SecurityFinding[]; left: string[]; changed: string[]; decision: "applied" | "kept" | "undone" | null; activity: string; reason: string | null; activeMs: number; createdAt: number; updatedAt: number; finishedAt: number | null }`; `class SecurityRoundEngine { start(projectId); stop(id); resume(id); report(id): { round; changes: { file; before; after }[] }; apply(id); keep(id); undo(id); snapshot(); resumeAll(); close() }`.

- [ ] **Step 1: Failing tests** with a scripted chat (as `rig` in `goal-run.test.ts`):
  1. Weak project → attackers run in the order spear, sword, chakra; the defender fixes; the second attack finds nothing; `completed`; the real folder is byte-identical until `apply`.
  2. A model's suspicion without proof is `unproven` and never sent to the defender.
  3. A fix that leaves the weakness, breaks `checkFile`, or makes the page fail is thrown away; after 2 turns the finding is `open` with a note.
  4. Each fixed finding adds `security-tests/<rule>-<n>.test.mjs`, written by the Host; it passes on the fixed copy and fails on the original.
  5. Not fixable rules stay `open` with advice and cost no model call.
  6. The five Review Focus cases marked Task 5, each as its own test.
  7. `stop` ends within one call; 90 minutes used → `paused` with the reason; a goal and a round started together never overlap in `chat`.
  8. `apply`, `keep` and `undo` each work once and in the right state only; the copy is deleted after `keep` and `apply`, the backup kept until `undo` or the 20th newer round.
- [ ] **Step 2:** Run → fail. **Step 3:** Implement. Rule hits and `attackPages` give the base findings; each attacker's model call (JSON schema: `file`, `line`, `quote`, `what`, `harm`, optional `page` + `field`) adds to them. Same file + rule or same page + field counts once. State file `security-rounds.json`, written like `goals.json`; copies in `security/<id>/`. The page counts as working when `tryPage(..., { offline: true })` reports no problem that the original did not have.
- [ ] **Step 4:** Pass, and `goal-run.test.ts` unchanged and passing. **Step 5:** Commit "Let three attackers and a defender work through a project copy".

### Task 6: Host actions

**Files:** Modify `http.server.ts`; Test `security-round-host.test.ts`

**Interfaces — Produces:** `securityround.projects | start {projectId} | stop | resume | report | apply | keep | undo {id}`; snapshot field `security: { schema: "bunny.security.v1", runs }`; `projects` and `report` count as reads in `connection-model.ts`; `stop` is in the list of actions that work while the Host is degraded.

- [ ] **Step 1: Failing tests** with `startHost`: a paired device is refused every action and sees no `security`; an unknown project id, a path and `https://example.com` as `projectId` are refused; a moved project is refused with the registry's own words; `modellab.start` is refused during a round; no event contains the sample secret.
- [ ] **Steps 2–4:** Fail, wire up (`registry.forExecution`, the same `goalChat`, `pickModel`, `unload`, `keepAwake`; one shared turn lock; `resumeAll` and `close` beside those of goals), pass. **Step 5:** Commit "Start security rounds from the workstation".

### Task 7: The Mac app

**Files:** Modify `native/macos/BunnyA/{Models,HostClient,ChatComposer}.swift`; Test `native/macos/UITests/Test.swift`

- [ ] **Step 1:** Add captures of the card to the UI test: running, finished with fixed + open + not proven, nothing found. Build fails: no `InlineSecurityCard`.
- [ ] **Step 2:** Add mode `security` ("Security round", `shield.lefthalf.filled`) and `/secure [project]`. Without a name, the card lists the projects, each with **Start security round**.
- [ ] **Step 3:** `InlineSecurityCard(roundId:store:)`: the four characters with their role, the one at work marked; progress line; findings grouped Fixed / Still open / Not proven, each with harm, place and proof wording; **Stop** while running; **Show changes**, **Apply fixes**, **Keep as it is** when finished, **Undo** after applying. **Apply fixes** is enabled only after the changes were shown.
- [ ] **Step 4:** `native/macos/UITests/run-ui-tests.sh` passes; look at each capture. **Step 5:** Commit "Show security rounds in the Mac app".

### Task 8: A real round

- [ ] **Step 1:** Scratch project with one weakness per attacker (page field, leaked made-up key, server file path) and one safe page. Run a real round with the local models on a scratch Host (`BUNNY_HOST_DATA_DIRECTORY`, `BUNNY_SKYDRIVE_ROOT` set). Record time, found, fixed, false alarms.
- [ ] **Step 2:** The same project with the weaknesses removed: expect no proven finding.
- [ ] **Step 3:** What goes wrong gets a failing test and a fix. Then `npm run test:ui` and the full backend tests; report numbers, and `*.live.test` as NOT RUN.
- [ ] **Step 4:** Commit; restart the Host only when no goal is running or queued.
