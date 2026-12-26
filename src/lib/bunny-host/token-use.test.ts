import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenUse } from "./token-use.server.ts";
import { shortCount, todayTokens, tokenRows, tokenWords } from "./token-words.ts";

const day = (text: string) => new Date(`${text}T12:00:00`).getTime();
const folder = () => { const dir = mkdtempSync(join(tmpdir(), "bunny-tokens-")); return { file: join(dir, "token-use.json"), clean: () => rmSync(dir, { recursive: true, force: true }) }; };

test("tokens are added up for today, by what used them", () => {
  const f = folder();
  try {
    const use = new TokenUse(f.file, () => day("2026-12-26"));
    assert.deepEqual(use.snapshot().today, { read: 0, written: 0, answers: 0, by: {} });
    use.add("chat", 100, 20); use.add("goal", 5_000, 900); use.add("chat", 200, 30);
    assert.deepEqual(use.snapshot().today, { read: 5_300, written: 950, answers: 3, by: { chat: { read: 300, written: 50, answers: 2 }, goal: { read: 5_000, written: 900, answers: 1 } } });
  } finally { f.clean(); }
});

test("a restart keeps the count, a new day starts at zero and the week adds up", () => {
  const f = folder(); let now = day("2026-12-26");
  try {
    new TokenUse(f.file, () => now).add("goal", 10, 5);
    const later = new TokenUse(f.file, () => now);
    assert.equal(later.snapshot().today.written, 5);
    now = day("2026-12-27");
    assert.equal(later.snapshot().today.written, 0);
    later.add("chat", 1, 2);
    assert.deepEqual([later.snapshot().week.read, later.snapshot().week.written, later.snapshot().week.answers], [11, 7, 2]);
    now = day("2027-01-02");
    assert.equal(later.snapshot().week.written, 2, "seven days, today included");
  } finally { f.clean(); }
});

test("a missing or odd number never spoils the count, and a damaged file starts anew", () => {
  const f = folder();
  try {
    writeFileSync(f.file, "{ not json");
    const use = new TokenUse(f.file, () => day("2026-12-26"));
    use.add("live", undefined, 7); use.add("live", Number.NaN, -4); use.add("live", null, null);
    assert.deepEqual(use.snapshot().today.by, { live: { read: 0, written: 7, answers: 1 } }, "an answer without any count is not one that used nothing");
  } finally { f.clean(); }
});

test("large counts are short, and an unknown part is left out instead of shown as zero", () => {
  assert.deepEqual([0, 950, 1_000, 12_345, 999_950, 1_175_063].map(shortCount), ["0", "950", "1K", "12.3K", "1M", "1.2M"]);
  assert.equal(tokenWords(3_400_000, 1_175_063), "1.2M tokens written, 3.4M read");
  assert.equal(tokenWords(null, 1_175_063), "1.2M tokens written");
  assert.equal(tokenWords(null, null), "");
  assert.equal(tokenWords(0, 0), "");
});

test("the usage page names what used tokens, most first, and today's line gives the total", () => {
  const sum = (read: number, written: number) => ({ read, written, answers: 1 });
  const today = { ...sum(1_200_000, 40_000), by: { chat: sum(200_000, 10_000), goal: sum(1_000_000, 30_000) } }, week = { ...sum(1_200_500, 40_100), by: { ...today.by, live: sum(500, 100) } };
  assert.deepEqual(tokenRows({ today, week }), [
    { name: "Goals", today: "30K tokens written, 1M read", week: "30K tokens written, 1M read" },
    { name: "Chat", today: "10K tokens written, 200K read", week: "10K tokens written, 200K read" },
    { name: "Live Skydive", today: "None", week: "100 tokens written, 500 read" },
  ]);
  assert.equal(todayTokens({ today, week }), "1.2M");
  assert.equal(todayTokens(null), "not counted", "a Host from before this says so");
});
