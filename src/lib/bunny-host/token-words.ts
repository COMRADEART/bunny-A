import type { TokenKind, TokenUseSnapshot } from "./token-use.server.ts";


/** Token counts in words. Pure; the Mac app says the same (see TokenWords in Models.swift). */
/** 950, 12.3K, 1.2M: short enough for a status line. */
export function shortCount(value: number): string {
  const short = (size: number, unit: string) => `${(value / size).toFixed(1).replace(/\.0$/, "")}${unit}`;
  return value < 1_000 ? String(value) : value < 999_950 ? short(1_000, "K") : short(1_000_000, "M");
}
/** What is not known is left out; nothing used says nothing. */
export function tokenWords(read: number | null | undefined, written: number | null | undefined): string {
  return written ? `${shortCount(written)} tokens written${read ? `, ${shortCount(read)} read` : ""}` : read ? `${shortCount(read)} tokens read` : "";
}

const NAMES: Record<TokenKind, string> = { chat: "Chat", goal: "Goals", security: "Security rounds", skydive: "SkyDive", live: "Live Skydive", task: "Tasks and Missions", test: "Model tests", research: "Research" };
export const todayTokens = (use: TokenUseSnapshot | null | undefined) => (use ? shortCount(use.today.read + use.today.written) : "not counted");
/** One row for everything that used tokens this week, most first. */
export function tokenRows(use: TokenUseSnapshot): { name: string; today: string; week: string }[] {
  const size = (kind: TokenKind) => (use.week.by[kind]?.read ?? 0) + (use.week.by[kind]?.written ?? 0);
  return (Object.keys(use.week.by) as TokenKind[]).sort((a, b) => size(b) - size(a)).map((kind) => ({
    name: NAMES[kind] ?? kind, today: tokenWords(use.today.by[kind]?.read, use.today.by[kind]?.written) || "None", week: tokenWords(use.week.by[kind]?.read, use.week.by[kind]?.written) || "None",
  }));
}
