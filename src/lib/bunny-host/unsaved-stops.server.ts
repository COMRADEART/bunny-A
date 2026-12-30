import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { passingFault } from "./persistence.server.ts";

export type StopKind = "agent.stop" | "agent.pause" | "mission.stop" | "ptask.cancel" | "ptask.revoke" | "ptask.pause";
export type UnsavedStop = { kind: StopKind; id: string; actor: string };
const KINDS = new Set<string>(["agent.stop", "agent.pause", "mission.stop", "ptask.cancel", "ptask.revoke", "ptask.pause"]);
/** The file always has this size, so that writing into it needs no new space on a full disk. */
const SIZE = 16_384;

/**
 * Stops and pauses the owner asked for that are not in the database yet: the disk is full, or another program holds it.
 * They stand in a small file beside it, so that work the owner ended does not go on by itself at the next start.
 */
export class UnsavedStops {
  private readonly path: string;
  private stops: UnsavedStop[] = [];
  constructor(path: string) {
    this.path = path;
    try {
      const saved: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (Array.isArray(saved)) this.stops = (saved as UnsavedStop[]).filter((one) => one && KINDS.has(one.kind) && typeof one.id === "string" && typeof one.actor === "string");
    } catch { /* none, or not readable: then there is nothing to go by */ }
    if (!this.write()) try { mkdirSync(dirname(path), { recursive: true, mode: 0o700 }); writeFileSync(path, this.text(), { mode: 0o600 }); } catch { /* the database remains the first place for a stop */ }
  }
  /** What an earlier run of Bunny left here. It goes away with `done`, once the database has it. */
  left(): readonly UnsavedStop[] { return this.stops.filter((one, at, all) => all.findIndex((other) => other.kind === one.kind && other.id === one.id) === at); }
  done(stop: UnsavedStop) { this.stops = this.stops.filter((one) => one.kind !== stop.kind || one.id !== stop.id); this.write(); }
  /** Does `work`, which notes the stop in the database. Until that is done the stop stands in the file. */
  async track<T>(stop: UnsavedStop, work: () => Promise<T>): Promise<T> {
    // Pressed twice it stands here twice: a refusal of the second press must not take away the first.
    this.stops = [...this.stops, stop];
    // Too many for the file: those of phones make room first, so that they cannot push out the owner's own.
    while (this.stops.length > 60 || Buffer.byteLength(JSON.stringify(this.stops)) > SIZE) {
      const phone = this.stops.findIndex((one) => one.actor.startsWith("device:")); this.stops.splice(Math.max(phone, 0), 1);
    }
    this.write();
    let open = false;
    try { return await work(); }
    catch (error) { open = passingFault(error) || /database is not open/.test(String((error as Error)?.message)); throw error; }
    finally { if (!open) { this.stops = this.stops.filter((one) => one !== stop); this.write(); } }
  }
  private text() { return JSON.stringify(this.stops).padEnd(SIZE, " "); }
  /** Over what is there, in place. */
  private write(): boolean {
    let file: number | null = null;
    try { file = openSync(this.path, "r+"); writeSync(file, this.text(), 0); ftruncateSync(file, SIZE); return true; }
    catch { return false; }
    finally { if (file !== null) closeSync(file); }
  }
}
