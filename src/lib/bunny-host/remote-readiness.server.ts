import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

/**
 * Read-only facts for the phone setup guide. Nothing here starts Tailscale, a tunnel or a server, and nothing is exposed:
 * publishing a private address stays the owner's own step.
 */
export type RemoteReadiness = {
  tailscale: { installed: boolean; running: boolean; signedIn: boolean; origin: string | null };
  companion: { origin: string; reachable: boolean };
  /** The owner runs this themselves; it publishes to their own tailnet only, never to the public internet. */
  serveCommand: string | null;
};
export type ReadinessSeams = {
  exists?: (path: string) => boolean;
  run?: (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string | null>;
  reachable?: (url: string) => Promise<boolean>;
  platform?: string;
};

const MAC_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const CANDIDATES = ["/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale", "/usr/bin/tailscale", MAC_APP];

const run = (file: string, args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<string | null>((resolve) => {
    execFile(file, args, { timeout: 3_000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, windowsHide: true, env }, (error, stdout) => resolve(error ? null : stdout));
  });
const reachable = async (url: string) => {
  try { return (await fetch(url, { signal: AbortSignal.timeout(1_000), redirect: "manual" })).status < 500; } catch { return false; }
};

/** The MagicDNS origin from `tailscale status --json`, only when this Mac is connected. */
export function tailscaleFacts(text: string | null): { signedIn: boolean; origin: string | null } {
  try {
    const status = JSON.parse(text ?? "") as { BackendState?: unknown; Self?: { DNSName?: unknown } };
    if (status.BackendState !== "Running") return { signedIn: false, origin: null };
    const name = typeof status.Self?.DNSName === "string" ? status.Self.DNSName.replace(/\.$/, "").toLowerCase() : "";
    return { signedIn: true, origin: /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(name) ? `https://${name}` : null };
  } catch { return { signedIn: false, origin: null }; }
}

export async function remoteReadiness(companionOrigin = "http://127.0.0.1:8084", seams: ReadinessSeams = {}): Promise<RemoteReadiness> {
  const exists = seams.exists ?? existsSync, exec = seams.run ?? run, probe = seams.reachable ?? reachable;
  const binary = CANDIDATES.find((path) => exists(path)) ?? null;
  // The app binary opens its window when it is not already running, so ask the process table first.
  const running = !!binary && ((seams.platform ?? process.platform) !== "darwin" || !!(await exec("/usr/bin/pgrep", ["-x", "Tailscale|tailscaled"], process.env))?.trim());
  const facts = running ? tailscaleFacts(await exec(binary!, ["status", "--json"], { ...process.env, TAILSCALE_BE_CLI: "1" })) : { signedIn: false, origin: null };
  const companion = { origin: companionOrigin, reachable: await probe(companionOrigin) };
  const cli = binary === MAC_APP ? `TAILSCALE_BE_CLI=1 ${MAC_APP}` : binary;
  return {
    tailscale: { installed: !!binary, running, ...facts },
    companion,
    serveCommand: cli && facts.signedIn && companion.reachable ? `${cli} serve --bg ${companionOrigin}` : null,
  };
}
