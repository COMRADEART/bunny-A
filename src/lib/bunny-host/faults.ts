/** A full disk or a database that another program holds: it passes, and nothing half-written stays behind. */
export function passingFault(error: unknown): boolean {
  const { code, errcode } = (error ?? {}) as { code?: unknown; errcode?: unknown };
  // SQLite: 5 busy, 6 locked, 13 full. Its extended codes keep these in the low byte.
  return ["ENOSPC", "EDQUOT"].includes(String(code)) || (code === "ERR_SQLITE_ERROR" && typeof errcode === "number" && [5, 6, 13].includes(errcode & 0xff));
}
