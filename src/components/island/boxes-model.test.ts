import test from "node:test";
import assert from "node:assert/strict";
import { boxStatus, consoleText, diffSummary, parseCommand, skippedSummary } from "./boxes-model.ts";
import type { BoxRecord } from "../../lib/bunny-host/ma4/box-types.ts";

const box = (patch: Partial<BoxRecord> = {}): BoxRecord => ({ agentId: "a", projectId: "p", projectName: "P", state: "ready", reason: "", limits: { memoryMb: 1024, pids: 128, diskMb: 512 }, startedAt: 0, pulled: null, runs: [], console: [], diff: null, ...patch });

test("box status reads blocked, stopped, busy and ready", () => {
  assert.deepEqual(boxStatus(box({ state: "blocked" })), { label: "Blocked", tone: "warn" });
  assert.deepEqual(boxStatus(box({ state: "closed" })), { label: "Stopped", tone: "off" });
  assert.equal(boxStatus(box({ runs: [{ id: 1, argv: ["x"], state: "running", exitCode: null, durationMs: null, outputTruncated: false, startedAt: 0 }] })).tone, "busy");
  assert.equal(boxStatus(box()).label, "Ready");
});

test("typed commands become argv with quotes and no shell expansion", () => {
  assert.deepEqual(parseCommand(`python3 -c "print('a b')"`), ["python3", "-c", "print('a b')"]);
  assert.deepEqual(parseCommand("  ls   -la  "), ["ls", "-la"]);
  assert.deepEqual(parseCommand(`echo "" x`), ["echo", "", "x"]);
  assert.deepEqual(parseCommand("echo $HOME | rm"), ["echo", "$HOME", "|", "rm"], "a pipe is just a word: the box gets argv");
  assert.equal(parseCommand(`echo "open`), null);
  assert.equal(parseCommand("   "), null);
});

test("backslashes follow sh rules, so escaped quotes inside double quotes reach the program intact", () => {
  assert.deepEqual(parseCommand(String.raw`python3 -c "print(\"hi there\")"`), ["python3", "-c", 'print("hi there")'], "the case that broke on the Windows PC run");
  assert.deepEqual(parseCommand(String.raw`python3 -c "print('a\nb')"`), ["python3", "-c", String.raw`print('a\nb')`], "\\n inside double quotes stays for Python");
  assert.deepEqual(parseCommand(String.raw`echo "a\\b" 'c\d' e\ f`), ["echo", String.raw`a\b`, String.raw`c\d`, "e f"]);
  assert.deepEqual(parseCommand(String.raw`echo \"x`), ["echo", '"x'], "an escaped quote outside quotes does not open one");
  assert.equal(parseCommand("echo x\\"), null, "a trailing backslash is an unfinished command");
});

test("summaries for the diff, the pull-in and the console", () => {
  assert.equal(diffSummary(null), "No diff taken yet.");
  assert.equal(diffSummary({ changes: [], unchanged: 3, ignoredLinks: [], truncated: false, at: 0 }), "No changes in the box.");
  assert.equal(diffSummary({ changes: [{ path: "a", change: "modified", binary: false, tooLarge: false, hunks: [], added: 2, removed: 1 }], unchanged: 0, ignoredLinks: [], truncated: false, at: 0 }), "1 file changed, +2 −1");
  assert.equal(skippedSummary([{ path: ".env", reason: "secret" }, { path: "x", reason: "link" }, { path: ".env.local", reason: "secret" }]), "Left behind: 2 secrets, 1 links.");
  assert.equal(consoleText([{ at: 0, kind: "command", runId: 1, text: "$ ls" }, { at: 0, kind: "stdout", runId: 1, text: "a\n" }, { at: 0, kind: "system", runId: 1, text: "exit 0" }]), "$ ls\na\n# exit 0\n");
});
