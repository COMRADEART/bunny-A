import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signInScript } from "./mac-signin.server.ts";

const launch = (command: string) => ({ command, args: [], path: command, kind: "native" as const, source: "test" });

test("mac sign-in: arguments stay literal, keys never reach the session, and the script removes itself", { skip: process.platform === "win32" && "POSIX shell" }, () => {
  const root = mkdtempSync(join(tmpdir(), "bunny-signin-test-"));
  try {
    const folder = join(root, "run"), marker = join(root, "pwned"); mkdirSync(folder);
    const file = join(folder, "sign-in.command");
    const hostile = `it's $(touch ${marker}); touch ${marker}`;
    writeFileSync(file, signInScript(launch(process.execPath), ["-e", "console.log(JSON.stringify([process.argv.slice(1),process.env]))", hostile], { HOME: "/tmp/it's home", OPENAI_API_KEY: "sk-secret", PATH: "/usr/bin" }), { mode: 0o700 });
    const text = execFileSync(file, { encoding: "utf8", env: { TERM: "dumb", PATH: "/usr/bin:/bin", ANTHROPIC_API_KEY: "sk-inherited" } });
    const [argv, env] = JSON.parse(text.slice(text.indexOf("[[")));
    assert.deepEqual(argv, [hostile]);
    assert.equal(env.HOME, "/tmp/it's home");
    assert.equal(env.OPENAI_API_KEY, undefined); assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(existsSync(marker), false); assert.equal(existsSync(folder), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("mac sign-in: a line break in the command is refused", () => {
  assert.throws(() => signInScript(launch("/bin/echo"), ["a\nrm -rf x"], {}), /line break/);
});
