import type { SecurityFinding, SecurityRound } from "../../lib/bunny-host/security-round.server.ts";
import { tokenWords } from "../../lib/bunny-host/token-words.ts";

/** What the security page says. Pure; the same words as the card in the Mac app. */
/** A round as the Host shows it: without what it only keeps for itself. */
export type FindingView = Omit<SecurityFinding, "attack" | "guard">;
export type RoundView = Omit<SecurityRound, "hashes" | "findings"> & { findings: FindingView[] };
export type SecurityChange = { file: string; lines: { kind: " " | "-" | "+" | "…"; text: string }[] };

export const SECURITY_TEAM = [
  { id: "spear", name: "Spear", role: "Way in" },
  { id: "sword", name: "Sword", role: "Access" },
  { id: "chakra", name: "Chakra", role: "Parts" },
  { id: "gada", name: "Gada", role: "Defender" },
] as const;

export const shownRound = (runs: readonly RoundView[], id: string | null) => runs.find((run) => run.id === id) ?? runs[0] ?? null;

export const roundLine = (run: RoundView) => [`${run.projectName} · ${run.status[0]!.toUpperCase()}${run.status.slice(1)} · ${Math.floor(run.activeMs / 60_000)} min of work`, tokenWords(run.inputTokens, run.outputTokens)].filter(Boolean).join(" · ");

const GROUPS = [["found", "Found so far"], ["fixed", "Fixed"], ["open", "Still open"], ["unproven", "Not proven"]] as const;
export const findingGroups = (findings: readonly FindingView[]) =>
  GROUPS.map(([state, title]) => ({ state, title, findings: findings.filter((finding) => finding.state === state) })).filter((group) => group.findings.length);

export function findingLine(finding: FindingView): string {
  const proof = { browser: "Shown in the browser", code: "Found in the code, not run", none: "Not proven" }[finding.proof];
  return `${finding.file}, line ${finding.line} · ${proof} · ${SECURITY_TEAM.find((member) => member.id === finding.by)?.name ?? finding.by}`;
}

/** What the owner can decide now. Fixes can be applied only after they were shown. */
export function decisionView(run: RoundView, changes: readonly SecurityChange[] | null, conflicts: readonly { file: string; why: string }[]) {
  const offer = run.status === "completed" && !run.decision && run.changed.length > 0;
  const seen = offer && !!changes?.length;
  const text = offer
    ? conflicts.length
      ? `Nothing was written yet. ${conflicts.length === 1 ? "1 file would stay as it is" : `${conflicts.length} files would stay as they are`}:`
      : "Your project has not been changed."
    : run.decision === "applied" ? "The fixes are in your project."
      : run.decision === "kept" ? "Your project was left as it is."
        : run.decision === "undone" ? (run.refused.length ? "Undone, except for these files:" : "Undone. Your project is as it was before.")
          : "";
  return { offer, apply: seen && !conflicts.length, leaveOut: seen && conflicts.length > 0, undo: run.decision === "applied", text };
}

/** "Apply" follows "Show changes", so what changes in the owner's files is shown, not only named. */
export const changeOpen = (file: string) => !file.startsWith("security-tests/");
