import { createHash } from "node:crypto";
import { fitHistory } from "./goal-run.server.ts";

export interface ChatRow<Note> { role: "user" | "assistant"; content: string; private: boolean; notes: Note[] }
/** Writes a summary of `messages`, or null when the model could not. */
export type Summarize = (messages: { role: string; content: string }[]) => Promise<string | null>;

/** How much of the room the newest messages keep word for word. The rest is free, so that the next summary is far away. */
const NEWEST = 0.4;
const SUMMARY_CHARS = 6_000, ROUNDS = 4, KEPT = 50;
const size = (rows: readonly { content: string }[]) => rows.reduce((sum, row) => sum + row.content.length, 0);

/**
 * What a local model sees of a long chat. Ollama keeps what it already read and reads only what is new, as long as the
 * beginning stays the same. So nothing is left out while everything fits; when it does not, the older part becomes one
 * summary, which then is the unchanged beginning until the room is full again. Kept in memory only, never on the disk.
 */
export class LongChat<Note> {
  /** By the hash of the messages it stands for, so an edited or excluded message never meets an old summary. */
  private readonly summaries = new Map<string, string>();

  async view(rows: readonly ChatRow<Note>[], room: number, summarize: Summarize): Promise<{ messages: { role: string; content: string }[]; rows: readonly ChatRow<Note>[]; summarized: number }> {
    const hashes: string[] = [];
    for (const row of rows) hashes.push(createHash("sha256").update(JSON.stringify([hashes.at(-1) ?? "", row.role, row.content, row.private])).digest("hex"));
    let from = rows.length;
    while (from > 0 && !this.summaries.has(hashes[from - 1]!)) from--;
    let summary = from ? this.summaries.get(hashes[from - 1]!)! : null;
    if (from) { this.summaries.delete(hashes[from - 1]!); this.summaries.set(hashes[from - 1]!, summary!); } // used last, forgotten last
    const before = (text: string | null) => (text === null ? [] : [
      { role: "user", content: `The earlier part of our conversation, shortened:\n${text}` }, { role: "assistant", content: "I will keep this in mind." }]);

    if (size(before(summary)) + size(rows.slice(from)) > room) {
      // The newest messages stay; the cut is in front of a question, so that no answer stands without it.
      let cut = rows.length;
      for (let left = room * NEWEST, at = rows.length - 1; at > from; at--) { left -= rows[at]!.content.length; if (left < 0) break; if (rows[at]!.role === "user") cut = at; }
      // Only after a restart can there be more than a few rounds of it. The newest matter most.
      let start = cut;
      for (let left = room * ROUNDS; start > from && left > 0; start--) left -= rows[start - 1]!.content.length;
      while (start < cut) {
        const space = Math.max(1_000, room - size(before(summary)));
        let to = start + 1;
        for (let left = space - rows[start]!.content.length; to < cut && left >= rows[to]!.content.length; to++) left -= rows[to]!.content.length;
        // The same beginning as in the last answer, so most of it is already read.
        const text = await summarize([...before(summary), ...fitHistory(rows.slice(start, to), space).map(({ role, content }) => ({ role, content }))]);
        if (!text?.trim()) break;
        summary = text.trim().slice(0, SUMMARY_CHARS); start = from = to;
        this.summaries.set(hashes[from - 1]!, summary);
        while (this.summaries.size > KEPT) this.summaries.delete(this.summaries.keys().next().value!);
      }
    }
    const first = before(summary), last = rows.slice(from);
    // Only what does not fit is cut: dropping a message that fits would change the beginning.
    const kept = size(first) + size(last) <= room ? last : fitHistory(last, room - size(first));
    return { messages: [...first, ...kept.map(({ role, content }) => ({ role, content }))], rows: [...(summary === null ? [] : rows.slice(0, from)), ...rows.slice(rows.length - kept.length)], summarized: summary === null ? 0 : from };
  }
}

export const SUMMARIZE = "Shorten the conversation above, for yourself: you will see only this text instead of it. Keep what the user wants and decided, names, numbers, files, code that still matters, and what is still open. Leave out what is settled or outdated. At most 500 words, in the language of the conversation. Write only the shortened text.";
