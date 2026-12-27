import test from "node:test";
import assert from "node:assert/strict";
import { changeOpen, decisionView, findingGroups, findingLine, roundLine, SECURITY_TEAM, shownRound } from "./security-model.ts";
import type { SecurityFinding, SecurityRound } from "../../lib/bunny-host/security-round.server.ts";

const finding = (patch: Partial<SecurityFinding> = {}): SecurityFinding => ({ id: "f", by: "sword", file: "server.js", line: 12, quote: "secret", what: "A key is in the code", harm: "Anyone can use it", proof: "code", state: "fixed", note: null, rule: null, attack: null, fixable: true, guard: null, test: null, ...patch });
const round = (patch: Partial<SecurityRound> = {}): SecurityRound => ({ id: "r", projectId: "p", projectName: "Shop", status: "completed", phase: "report", by: null, turn: 0, findings: [], left: [], changed: ["server.js"], notes: [], summary: "", decision: null, refused: [], activity: "Done", reason: null, hashes: {}, activeMs: 150_000, limitMs: 1, createdAt: 1, updatedAt: 1, finishedAt: 1, ...patch });

test("security page: three attack and one defends", () => {
  assert.deepEqual(SECURITY_TEAM.map((member) => `${member.name}: ${member.role}`), ["Spear: Way in", "Sword: Access", "Chakra: Parts", "Gada: Defender"]);
});

test("security page: the chosen round is shown, else the newest, and a removed one never", () => {
  const runs = [round({ id: "new" }), round({ id: "old" })];
  assert.equal(shownRound(runs, "old")?.id, "old");
  assert.equal(shownRound(runs, "gone")?.id, "new");
  assert.equal(shownRound([], "old"), null);
  assert.equal(roundLine(runs[0]!), "Shop · Completed · 2 min of work");
  assert.equal(roundLine({ ...runs[0]!, inputTokens: 40_000, outputTokens: 2_500 }), "Shop · Completed · 2 min of work · 2.5K tokens written, 40K read");
});

test("security page: every finding is in exactly one group, and says honestly how it is known", () => {
  const findings = (["found", "fixed", "open", "unproven"] as const).map((state) => finding({ id: state, state }));
  assert.deepEqual(findingGroups(findings).map((group) => [group.title, group.findings.length]), [["Found so far", 1], ["Fixed", 1], ["Still open", 1], ["Not proven", 1]]);
  assert.deepEqual(findingGroups([]), []);
  assert.equal(findingLine(finding()), "server.js, line 12 · Found in the code, not run · Sword");
  assert.match(findingLine(finding({ proof: "browser" })), /Shown in the browser/);
  assert.match(findingLine(finding({ proof: "none" })), /Not proven/);
});

test("security page: nothing can be applied before its changes were looked at", () => {
  const changes = [{ file: "server.js", lines: [] }];
  assert.deepEqual(decisionView(round(), null, []), { offer: true, apply: false, leaveOut: false, undo: false, text: "Your project has not been changed." });
  assert.equal(decisionView(round(), [], []).apply, false, "an empty list of changes shows nothing");
  assert.equal(decisionView(round(), changes, []).apply, true);
  const held = decisionView(round(), changes, [{ file: "server.js", why: "It changed since the copy was made, so your version stays." }]);
  assert.deepEqual([held.apply, held.leaveOut], [false, true]);
  assert.match(held.text, /^Nothing was written yet\. 1 file would stay as it is:$/);
});

test("security page: a decision is offered once, and only for a finished round with changes", () => {
  const changes = [{ file: "server.js", lines: [] }];
  for (const patch of [{ status: "running" }, { status: "stopped" }, { changed: [] }, { decision: "kept" }, { decision: "applied" }, { decision: "undone" }] as Partial<SecurityRound>[])
    assert.deepEqual([decisionView(round(patch), changes, []).offer, decisionView(round(patch), changes, []).apply], [false, false], JSON.stringify(patch));
  assert.equal(decisionView(round({ decision: "applied" }), null, []).undo, true);
  assert.equal(decisionView(round({ decision: "undone" }), null, []).undo, false);
  assert.match(decisionView(round({ decision: "undone" }), null, []).text, /as it was before/);
  assert.match(decisionView(round({ decision: "undone", refused: [{ file: "a.js", why: "changed" }] }), null, []).text, /except for these files/);
});

test("security page: every change to the owner's own files is open to read; only added tests may stay folded", () => {
  assert.equal(changeOpen("server.js"), true);
  assert.equal(changeOpen("src/security-tests/a.js"), true);
  assert.equal(changeOpen("security-tests/secret-1.test.mjs"), false);
});
