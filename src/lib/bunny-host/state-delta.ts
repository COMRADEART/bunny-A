import { createHash } from "node:crypto";

/**
 * Section-level /state sync for the workstation client. The client sends back the section tags it already holds and gets
 * only the sections that differ. Tags are content hashes, so the Host keeps no per-client state and a restart, a missed
 * update or a wrong tag can only cause a section to be sent again, never to be silently stale.
 */
export const STATE_SECTIONS_HEADER = "x-bunny-sections";
const TAG = /^[A-Za-z0-9_-]{16}$/;

/** Always sent: the client checks these before trusting anything else in the answer. */
const ALWAYS = new Set(["hostIdentity", "cursor", "instanceId"]);

export type StateDelta = { delta: true; sections: Record<string, string>; changed: Record<string, unknown> };

/** Parses `name=tag,name=tag`; anything malformed is dropped, which only means that section is sent in full. */
export function parseSectionTags(header: string | string[] | undefined): Map<string, string> | null {
  if (typeof header !== "string") return null;
  const tags = new Map<string, string>();
  for (const pair of header.slice(0, 8_000).split(",")) {
    const at = pair.indexOf("=");
    const name = pair.slice(0, at).trim(), tag = pair.slice(at + 1).trim();
    if (at > 0 && /^[A-Za-z0-9]{1,64}$/.test(name) && TAG.test(tag)) tags.set(name, tag);
  }
  return tags;
}

export function stateDelta(snapshot: Record<string, unknown>, held: ReadonlyMap<string, string>): StateDelta {
  const sections: Record<string, string> = {}, changed: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(snapshot)) {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) continue;
    const tag = createHash("sha256").update(encoded).digest("base64url").slice(0, 16);
    sections[name] = tag;
    if (ALWAYS.has(name) || held.get(name) !== tag) changed[name] = value;
  }
  return { delta: true, sections, changed };
}
