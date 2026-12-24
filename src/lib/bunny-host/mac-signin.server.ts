import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Launchable } from "./discovery.server.ts";

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
/** What an interactive provider sign-in needs. Everything else, billing keys included, stays out of the Terminal session. */
const KEEP = ["HOME", "USER", "LOGNAME", "PATH", "LANG", "TMPDIR", "SHELL"];

/** The one-shot script Terminal runs: it removes itself, then becomes the provider's own client with a minimal environment. */
export function signInScript(launch: Launchable, args: readonly string[], env: Readonly<Record<string, string>>): string {
  const words = [launch.command, ...launch.args, ...args];
  if (words.some((word) => /[\0\r\n]/.test(word))) throw new Error("Sign-in command contains a line break; nothing was started.");
  const kept = KEEP.filter((name) => env[name] && !/[\0\r\n]/.test(env[name])).map((name) => quote(`${name}=${env[name]}`));
  return ["#!/bin/sh", 'rm -f -- "$0"; rmdir -- "$(dirname -- "$0")" 2>/dev/null', "clear", `exec /usr/bin/env -i TERM="$TERM" ${kept.join(" ")} ${words.map(quote).join(" ")}`, ""].join("\n");
}

/** Opens the provider's own sign-in in a visible Terminal window. The owner completes it there; Bunny captures nothing. */
export function launchMacSignIn(launch: Launchable, args: readonly string[], env: Readonly<Record<string, string>>) {
  const script = signInScript(launch, args, env);
  const folder = mkdtempSync(join(tmpdir(), "bunny-signin-"));
  const file = join(folder, "sign-in.command");
  writeFileSync(file, script, { mode: 0o700, flag: "wx" });
  const child = spawn("/usr/bin/open", ["-a", "Terminal", file], { stdio: "ignore", shell: false });
  const discard = () => rmSync(folder, { recursive: true, force: true });
  child.on("error", discard);
  child.on("exit", (code) => { if (code !== 0) discard(); });
}
