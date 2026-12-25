import test from "node:test";
import assert from "node:assert/strict";
import { estimateTokens, TokenGauge } from "./token-count.ts";

const list = (count: number) => Array.from({ length: count }, (_, i) => `  { id: ${i}, name: "Hero ${i}", team: "Avengers", year: ${1960 + (i % 60)}, power: ${(i * 37) % 100}, image: "img/${i}.png" },`).join("\n");

test("tokens: the guess is close to what two models really counted", () => {
  // Counted by Ollama 0.40 for exactly this text: 5,532 by inkling-2-mini and 5,547 by qwen3.
  const guess = estimateTokens(list(120));
  assert.ok(guess > 4_400 && guess < 5_600, String(guess));
  const words = "The owner reads this text on the page and decides what happens next. ".repeat(50);
  assert.ok(words.length / estimateTokens(words) > 3.5, "plain words take few");
  assert.ok(estimateTokens("ఇది ఒక చిన్న వెబ్ పేజీ. ".repeat(50)) > 700, "other scripts take many");
  assert.equal(estimateTokens(""), 0);
});

test("tokens: a prompt is built smaller until it fits, and never larger than before", () => {
  const gauge = new TokenGauge(), text = list(2_000), asked: number[] = [];
  const prompt = gauge.fit("a", 10_000, (chars) => { asked.push(chars); return `TASK\n${text.slice(0, chars - 5)}`; });
  assert.equal(asked[0], 30_000);
  assert.ok(gauge.count("a", prompt) <= 10_000 && prompt.length > 15_000, `${prompt.length}`);
  assert.equal(gauge.fit("a", 10_000, () => "short"), "short");
  assert.ok(gauge.fit("a", 100, () => text).length, "what cannot shrink is still sent, not tried for ever");
});

test("tokens: it learns from the real count, at once when it guessed too few", () => {
  const gauge = new TokenGauge(), text = list(200), guess = gauge.count("a", text);
  gauge.learn("a", text, guess * 1.5);
  assert.ok(Math.abs(gauge.count("a", text) - guess * 1.5) < 2);
  gauge.learn("a", text, guess * 0.8);
  assert.ok(gauge.count("a", text) > guess * 1.2, "one cheap text does not make it careless");
  for (let i = 0; i < 40; i++) gauge.learn("a", text, guess * 0.8);
  assert.ok(Math.abs(gauge.count("a", text) - guess * 0.8) < guess * 0.05);
  assert.equal(gauge.count("b", text), guess, "each model counts in its own way");
  gauge.learn("b", "hi", 400);
  gauge.learn("b", text, 0);
  assert.equal(gauge.count("b", text), guess, "short texts and missing counts say nothing");
});
