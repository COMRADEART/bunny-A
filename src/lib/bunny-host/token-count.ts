/**
 * How many tokens a text takes, without asking the model. Ollama says nothing when a prompt does not fit: it drops a part
 * and answers from the rest. Three characters per token was thought to be careful, but a list of data takes two, and
 * other scripts fewer than one. So the guess looks at what the text is made of, and learns from the real counts.
 */
export function estimateTokens(text: string): number {
  let tokens = 0;
  for (const [part] of text.matchAll(/[A-Za-z]+|\d|\s+|[!-~]|\P{ASCII}/gu)) {
    const code = part.charCodeAt(0);
    if (code > 0x7f) tokens += 1;
    else if (/[A-Za-z]/.test(part)) tokens += Math.max(1, part.length / 5.5);
    else if (/\s/.test(part)) tokens += part === " " ? 0 : 0.7; // one space belongs to the word after it
    else if (/\d/.test(part)) tokens += 0.9;
    else tokens += 0.75; // marks often come in pairs, such as "); or =>
  }
  return Math.ceil(tokens);
}

/** Room asked for at first. Texts that take fewer tokens could have more, but reading it would only cost time. */
const MOST_CHARS = 3;
/** Before the first real count: what the two models measured needed at most for code and data. */
const CAREFUL = 1.2;

/** Knows how each model counts, and makes prompts fit. */
export class TokenGauge {
  private readonly factors = new Map<string, number>();
  count(model: string, text: string): number { return Math.ceil(estimateTokens(text) * (this.factors.get(model) ?? CAREFUL)); }
  /** Builds the prompt with less and less room until it fits. What cannot be made smaller is returned as it is. */
  fit(model: string, tokens: number, build: (chars: number) => string): string {
    let chars = Math.floor(tokens * MOST_CHARS), text = build(chars);
    for (let i = 0; i < 6; i++) {
      const used = this.count(model, text);
      if (used <= tokens) break;
      chars = Math.floor((Math.min(chars, text.length) * tokens / used) * 0.98);
      text = build(chars);
    }
    return text;
  }
  /** The real count of a text that was sent. Too low a guess is corrected at once, too high a one slowly. */
  learn(model: string, text: string, real: number | undefined): void {
    const guess = estimateTokens(text);
    if (!real || guess < 400) return; // in a short text the frame around it counts more than its words
    const now = Math.min(4, Math.max(0.5, real / guess)), before = this.factors.get(model) ?? CAREFUL;
    this.factors.set(model, now > before ? now : before + (now - before) * 0.2);
  }
}
