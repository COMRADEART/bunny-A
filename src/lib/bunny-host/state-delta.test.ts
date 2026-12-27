import test from "node:test";
import assert from "node:assert/strict";
import { parseSectionTags, stateDelta } from "./state-delta.ts";

const header = (tags: Record<string, string>) => Object.entries(tags).map(([name, tag]) => `${name}=${tag}`).join(",");

test("state delta: a first sync sends everything; the next sends only what changed, plus the Host identity", () => {
  const before = { hostIdentity: { hostId: "h", epoch: "1" }, cursor: 4, tasks: [{ id: "a" }], catalogue: { big: "x".repeat(5000) }, gone: true, absent: undefined };
  const first = stateDelta(before, parseSectionTags("")!);
  assert.deepEqual(Object.keys(first.changed).sort(), ["catalogue", "cursor", "gone", "hostIdentity", "tasks"]);
  const { gone: _gone, ...rest } = before;
  const next = stateDelta({ ...rest, tasks: [{ id: "a" }, { id: "b" }] }, parseSectionTags(header(first.sections))!);
  assert.deepEqual(Object.keys(next.changed).sort(), ["cursor", "hostIdentity", "tasks"]);
  assert.ok(!("gone" in next.sections), "a removed section leaves the list, so the client drops it");
});

test("state delta: a malformed, forged or stale tag can only cause a resend", () => {
  assert.equal(parseSectionTags(undefined), null, "a client that sends no header keeps the full snapshot");
  assert.equal(parseSectionTags("tasks=short,=abcdefghijklmnop,nonsense,ta/sks=abcdefghijklmnop")!.size, 0);
  assert.deepEqual(stateDelta({ tasks: [1] }, new Map([["tasks", "AAAAAAAAAAAAAAAA"]])).changed, { tasks: [1] });
});
