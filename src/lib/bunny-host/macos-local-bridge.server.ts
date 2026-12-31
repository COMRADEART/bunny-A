import { localOllamaUrl } from "../orch/model-gateway.server.ts";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runWindowsOwnedProcess } from "./owned-process-group.server.ts";

export type LocalEcosystemStatus = {
  platform: NodeJS.Platform;
  bunnyCli: { installed: boolean; path: string | null; version: string | null };
  services: {
    ollama: { url: string; reachable: boolean };
    openWebUi: { url: string; reachable: boolean };
    mlxServer: { url: string; reachable: boolean };
    llamaServer: { url: string; reachable: boolean };
    comfyUi: { url: string; reachable: boolean };
  };
};

async function probeHttp(url: string, timeoutMs = 800): Promise<boolean> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ac.signal });
    return res.status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

export function locateBunnyCli(): string | null {
  const candidates = [
    join(homedir(), ".local", "bin", "bunny"),
    join(homedir(), "projects", "bunny", "dist", "bunny"),
    "/usr/local/bin/bunny",
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

export async function probeMacLocalEcosystem(): Promise<LocalEcosystemStatus> {
  const cliPath = locateBunnyCli();
  let cliVersion: string | null = null;
  if (cliPath && process.platform === "darwin") {
    try {
      const res = await runWindowsOwnedProcess(cliPath, ["--version"], {
        cwd: homedir(),
        signal: new AbortController().signal,
        timeoutMs: 3000,
        maxOutput: 4096,
        owner: { action: "bridge.bunny_cli_probe" },
      });
      if (res.exitCode === 0) cliVersion = res.stdout.trim();
    } catch {
      cliVersion = null;
    }
  }
  const [ollama, openWebUi, mlxServer, llamaServer, comfyUi] = await Promise.all([
    probeHttp(`${localOllamaUrl()}/api/version`),
    probeHttp("http://127.0.0.1:3000/health"),
    probeHttp("http://127.0.0.1:8080/v1/models"),
    probeHttp("http://127.0.0.1:8081/health"),
    probeHttp("http://127.0.0.1:8188/"),
  ]);
  return {
    platform: process.platform,
    bunnyCli: { installed: Boolean(cliPath), path: cliPath, version: cliVersion },
    services: {
      ollama: { url: localOllamaUrl(), reachable: ollama },
      openWebUi: { url: "http://127.0.0.1:3000", reachable: openWebUi },
      mlxServer: { url: "http://127.0.0.1:8080/v1", reachable: mlxServer },
      llamaServer: { url: "http://127.0.0.1:8081/v1", reachable: llamaServer },
      comfyUi: { url: "http://127.0.0.1:8188", reachable: comfyUi },
    },
  };
}

/** Runs `bunny` CLI in read-only plan mode inside our kernel-contained macOS OwnedProcessGroup. */
export async function runBunnyCliPlan(prompt: string, cwd: string, timeoutMs = 90_000): Promise<{ ok: boolean; exitCode: number | null; stdout: string; stderr: string }> {
  const cliPath = locateBunnyCli();
  if (!cliPath) throw new Error("bunny CLI is not installed at ~/.local/bin/bunny.");
  const res = await runWindowsOwnedProcess(
    cliPath,
    ["--cd", cwd, "--permission-mode", "plan", "-p", prompt],
    {
      cwd,
      signal: new AbortController().signal,
      timeoutMs,
      maxOutput: 256 * 1024,
      // Planning never trusts the folder: its own settings, plugins and MCP servers can start programs.
      env: { ...process.env, BUNNY_TRUST_ALL: undefined },
      owner: { action: "bridge.bunny_cli" },
    },
  );
  return { ok: res.exitCode === 0, exitCode: res.exitCode, stdout: res.stdout, stderr: res.stderr };
}
