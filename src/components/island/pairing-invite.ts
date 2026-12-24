export const PAIR_CODE_TTL_MS = 10 * 60 * 1000;

export type DevicePlatform = "ios" | "android" | "web";

export type DevicePresence = {
  kind: "revoked" | "online" | "idle" | "never";
  label: string;
};

export type ParsedPairingInvite = {
  origin: string | null;
  code: string;
};

const PAIR_CODE_RE = /^[A-Za-z0-9_-]{8,100}$/;

export function isValidPairCode(code: string): boolean {
  return PAIR_CODE_RE.test(code.trim());
}

/**
 * Validates a remote HTTPS workstation gateway origin (no credentials, no loopback, no path/query).
 * Returns the canonical `https://host[:port]` origin string, or null if invalid.
 */
export function normalizeHttpsOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.search || url.hash) return null;
  if (url.pathname && url.pathname !== "/") return null;
  const host = url.hostname.toLowerCase();
  if (!host) return null;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.startsWith("127.") ||
    host === "0.0.0.0" ||
    host === "[::1]" ||
    host === "[::]"
  ) {
    return null;
  }
  return url.origin;
}

/**
 * Builds fragment-only pairing links so the one-time code never leaves the client in HTTP query logs.
 */
export function buildPairingLinks(
  origin: string,
  code: string,
): { httpsLink: string; nativeLink: string; inviteText: string } {
  const normalizedOrigin = normalizeHttpsOrigin(origin);
  if (!normalizedOrigin) throw new Error("Enter a valid remote HTTPS origin.");
  const trimmedCode = code.trim();
  if (!isValidPairCode(trimmedCode)) throw new Error("Invalid pairing code.");
  const encodedOrigin = encodeURIComponent(normalizedOrigin);
  const encodedCode = encodeURIComponent(trimmedCode);
  const httpsLink = `${normalizedOrigin}/?companion=1#pair=${encodedCode}`;
  const nativeLink = `bunnya://pair#origin=${encodedOrigin}&code=${encodedCode}`;
  const inviteText = [
    "Bunny A Pairing Invite",
    `Address: ${normalizedOrigin}`,
    `Code: ${trimmedCode}`,
    `Link: ${httpsLink}`,
  ].join("\n");
  return { httpsLink, nativeLink, inviteText };
}

function parseFragmentParams(hash: string): URLSearchParams {
  const clean = hash.startsWith("#") ? hash.slice(1) : hash;
  return new URLSearchParams(clean);
}

/**
 * Extracts a pairing invite from a fragment-only `bunnya://` deep link, an HTTPS companion link,
 * a multi-line pasted invite block, or a raw valid pairing code. Rejects query-string `?code=` leaks.
 */
export function parsePairingInvite(raw: string): ParsedPairingInvite | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Standalone code
  if (isValidPairCode(trimmed)) {
    return { origin: null, code: trimmed };
  }

  // 2. Multi-line invite block ("Address: ..." + "Code: ..." or "Link: ...")
  if (trimmed.includes("\n")) {
    let foundOrigin: string | null = null;
    let foundCode: string | null = null;
    for (const line of trimmed.split(/\r?\n/)) {
      const clean = line.trim();
      if (/^address:\s*/i.test(clean)) {
        const candidate = clean.replace(/^address:\s*/i, "").trim();
        const normalized = normalizeHttpsOrigin(candidate);
        if (normalized) foundOrigin = normalized;
      } else if (/^code:\s*/i.test(clean)) {
        const candidate = clean.replace(/^code:\s*/i, "").trim();
        if (isValidPairCode(candidate)) foundCode = candidate;
      } else if (/^link:\s*/i.test(clean)) {
        const parsed = parsePairingInvite(clean.replace(/^link:\s*/i, "").trim());
        if (parsed) {
          if (parsed.origin) foundOrigin = foundOrigin ?? parsed.origin;
          if (!foundCode) foundCode = parsed.code;
        }
      }
    }
    if (foundCode) return { origin: foundOrigin, code: foundCode };
    return null;
  }

  // 3. Single URL (`bunnya://pair#origin=...&code=...` or `https://.../?companion=1#pair=...`)
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  // Never accept credentials in URLs or pairing codes leaked in query parameters.
  if (url.username || url.password) return null;
  if (url.searchParams.has("code") || url.searchParams.has("pair")) return null;
  const fragment = parseFragmentParams(url.hash);

  if (url.protocol === "bunnya:") {
    if (url.hostname.toLowerCase() !== "pair") return null;
    const rawOrigin = fragment.get("origin") ?? "";
    const rawCode = (fragment.get("code") ?? fragment.get("pair") ?? "").trim();
    const origin = normalizeHttpsOrigin(rawOrigin);
    if (!origin || !isValidPairCode(rawCode)) return null;
    return { origin, code: rawCode };
  }

  if (url.protocol === "https:") {
    const rawCode = (fragment.get("pair") ?? fragment.get("code") ?? "").trim();
    const rawOrigin = fragment.get("origin") ?? url.origin;
    const origin = normalizeHttpsOrigin(rawOrigin);
    if (!origin || !isValidPairCode(rawCode)) return null;
    return { origin, code: rawCode };
  }

  return null;
}

export function inferDevicePlatform(name: string): DevicePlatform {
  const lower = name.toLowerCase();
  if (/\b(iphone|ipad|ios|apple)\b/.test(lower)) return "ios";
  if (/\b(android|pixel|samsung|galaxy|oneplus|xiaomi)\b/.test(lower)) return "android";
  return "web";
}

export function devicePresenceStatus(
  lastSeenAt: number | null | undefined,
  revoked: boolean | undefined,
  now: number,
): DevicePresence {
  if (revoked) return { kind: "revoked", label: "Revoked" };
  if (lastSeenAt == null || !Number.isFinite(lastSeenAt) || lastSeenAt <= 0) {
    return { kind: "never", label: "Never synced" };
  }
  if (now - lastSeenAt <= 90_000) return { kind: "online", label: "Online now" };
  return { kind: "idle", label: "Idle" };
}

export function formatCountdown(remainingMs: number): string {
  const clamped = Math.max(0, Math.floor(remainingMs / 1000));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
