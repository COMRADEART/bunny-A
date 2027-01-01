import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import { totalmem } from "node:os";
import { execOwnedFile } from "../bunny-host/owned-processes.server.ts";
import { engineFile, type EngineFile } from "./engine-models.server.ts";
import type { InferenceClass } from "./local-inference.ts";

/**
 * Bunny's own engine as a child of the Host. It speaks JSON lines over its input and output (native/engine/protocol.h), and its
 * answers leave here in the form of Ollama's. One model at a time; another one waits until the running answers are done.
 */

export const NO_ROOM = "Not enough free memory for this model. Close other apps or wait until other work is done.";
export const STOPPED = "The model stopped unexpectedly. Try again.";
export const CANNOT_OPEN = "Bunny's engine cannot open this model.";
const NOT_TAKEN = "The model cannot take this request.";
const NOT_READ = "The answer was not read, so Bunny stopped it.";
/** The engine's reason within an error text, in words for the owner. */
export const engineProblem = (said: string): string | undefined =>
  [NO_ROOM, STOPPED, CANNOT_OPEN].find((words) => said.includes(words)) ?? /The text has (?:at least )?\d+ tokens, and there is room for \d+\./.exec(said)?.[0];

/** Tokens in one place when a request does not say. */
export const PLACE_TOKENS = 16_384;
const SMALLER = [16_384, 8_192], PLACES = [3, 2, 1];
const IDLE_MS = 5 * 60_000, END_MS = 5_000;
/** How long the engine may take to confirm something before it counts as stuck. Opening reads up to 20 GB from the disk. */
const CONFIRM_MS = 30_000, LOAD_MS = 5 * 60_000;
/** So much of an answer waits for a slow reader. Then the answer is given up: the output of the program is shared and never stops. */
const UNREAD_BYTES = 4 * 2 ** 20;
const LOG_KEPT = 8_192;

type EngineEvent = { event: string; id?: string; data?: { done?: boolean }; model?: string | null; slots?: number; ctx?: number; code?: string; message?: string };
class EngineError extends Error {
  readonly code: string;
  constructor(code: string, message = "") { super(message); this.code = code; }
}

function refusal(code: string, message = ""): Response {
  const [status, error] = code === "NO_MEMORY" ? [503, NO_ROOM]
    : code === "TOO_LONG" ? [400, message]
    : code === "BAD_REQUEST" ? [400, /\/\w+\//.test(message) ? NOT_TAKEN : message] // no paths for the owner
    : code === "LOAD_FAILED" ? [500, CANNOT_OPEN] : [500, STOPPED];
  return Response.json({ error }, { status });
}

/** Half an emoji, as a cut text can end, would make the whole line unreadable. */
function wellFormed(value: unknown): unknown {
  if (typeof value === "string") return value.toWellFormed();
  if (Array.isArray(value)) return value.map(wellFormed);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined).map(([name, one]) => [name.toWellFormed(), wellFormed(one)]));
  return value;
}

/** What `memory_pressure` prints, in bytes: it counts what other apps would give back, which os.freemem() does not. */
export function parseFreeMemory(text: string, total = totalmem()): number {
  const percent = /System-wide memory free percentage: (\d+)%/.exec(text)?.[1];
  if (!percent) throw new Error("The free memory could not be read.");
  return total * Number(percent) / 100;
}
export const freeMemory = async (): Promise<number> => parseFreeMemory((await execOwnedFile("/usr/bin/memory_pressure", ["-Q"], { timeout: 5_000 })).stdout);

export type EngineRequest = {
  /** The caller's name for it. The engine gets one of ours, which is never used twice. */
  id: string;
  model: string; cls: InferenceClass; kind: "chat" | "generate"; body: object; signal: AbortSignal;
  /** The model is open with so many places, and the request is about to be sent. */
  loaded?: (slots: number) => void;
};

/** One request in the engine, and its answer on the way to the caller. */
class Answer {
  private out: ReadableStreamDefaultController<Uint8Array> | undefined;
  private readonly request: EngineRequest;
  private readonly answer: (response: Response) => void;
  private readonly refuse: (reason: unknown) => void;
  /** Stops listening to the caller's signal once this answer is over. */
  private readonly unlisten: () => void;
  /** Nobody wants it any more, and the engine has not confirmed that yet. */
  left = false;
  overdue: NodeJS.Timeout | undefined;

  constructor(request: EngineRequest, answer: (response: Response) => void, refuse: (reason: unknown) => void, unlisten: () => void) {
    this.request = request;
    this.answer = answer;
    this.refuse = refuse;
    this.unlisten = unlisten;
  }
  /** Whether the engine has shown that it knows this request. */
  get begun() { return !!this.out; }

  /** One line of Ollama's answer. False when too much of the answer waits unread. */
  take(data: { done?: boolean }, left: () => void): boolean {
    const line = JSON.stringify({ ...data, model: this.request.model }); // a model has several names; the caller's is used
    if ((this.request.body as { stream?: boolean }).stream === false) {
      this.done();
      this.answer(new Response(line, { headers: { "content-type": "application/json" } }));
      return true;
    }
    if (!this.out) {
      const body = new ReadableStream<Uint8Array>({ start: (out) => { this.out = out; }, cancel: left }, new ByteLengthQueuingStrategy({ highWaterMark: UNREAD_BYTES }));
      this.answer(new Response(body, { headers: { "content-type": "application/x-ndjson" } }));
    }
    if (this.out!.desiredSize! <= 0) { this.done(); this.out!.error(new Error(NOT_READ)); return false; }
    this.out!.enqueue(new TextEncoder().encode(`${line}\n`));
    if (data.done) { this.done(); this.out!.close(); }
    return true;
  }
  fail(code: string, message?: string) {
    this.done();
    if (this.out) this.out.error(new Error(STOPPED)); else this.answer(refusal(code, message));
  }
  stop() {
    this.done();
    const { reason } = this.request.signal;
    if (this.out) this.out.error(reason); else this.refuse(reason);
  }
  done() {
    this.unlisten();
  }
}

export class EngineProcess {
  private readonly options: ConstructorParameters<typeof EngineProcess>[0];
  private child: ChildProcessWithoutNullStreams | null = null;
  private loaded: { digest: string; slots: number; ctx: number } | null = null;
  /** After a failed computation the engine may have closed the model, and is asked. */
  private doubtful = false;
  private readonly running = new Map<string, Answer>();
  private sent = 0;
  /** What opens, closes or sends goes one after another. */
  private turn: Promise<void> = Promise.resolve();
  private asked: { event: string; resolve: (event: EngineEvent) => void; reject: (error: EngineError) => void } | null = null;
  private readonly waiting = new Set<() => void>();
  private idle: NodeJS.Timeout | undefined;
  /** Close the model as soon as its last answer is done. */
  private soon = false;
  private closed = false;

  /** `makeRoom` may free memory of others when so many bytes are missing. */
  constructor(options: { binary: string; cacheDir: string; freeMemory(): Promise<number>; makeRoom?(missing: number): Promise<void>; idleMs?: number }) { this.options = options; }

  /** An answer as Ollama gives it. Resolves with its first part, or with the status of an error before that. */
  generate(request: EngineRequest): Promise<Response> {
    const { signal } = request;
    return new Promise((resolve, reject) => {
      signal.throwIfAborted();
      const id = `r${++this.sent}`;
      const onAbort = () => { if (!answer.left) answer.stop(); this.leave(id); };
      const answer = new Answer(request, resolve, reject, () => signal.removeEventListener("abort", onAbort));
      signal.addEventListener("abort", onAbort, { once: true });
      clearTimeout(this.idle);
      this.inTurn(async () => {
        if (signal.aborted) return;
        const file = engineFile(request.model), refused = file ? await this.open(file, request) : refusal("LOAD_FAILED");
        if (signal.aborted) return;
        if (refused) { answer.done(); return resolve(refused); }
        request.loaded?.(this.slots());
        this.soon = false;
        const body = wellFormed(request.body) as { options?: object }, options = { ...file!.options, ...body.options };
        this.running.set(id, answer);
        this.send({ op: "generate", id, cls: request.cls, kind: request.kind, body: { ...body, model: undefined, options } });
      }).catch((error) => { console.error("Bunny's engine could not be used:", error); answer.fail("FAILED"); });
    });
  }

  /** How many requests the open model answers at once. 0 without one. */
  slots(): number { return this.loaded?.slots ?? 0; }

  /** How many tokens a place of this model holds. Null when it is not open. */
  context(model: string): number | null { return this.loaded && this.loaded.digest === engineFile(model)?.digest ? this.loaded.ctx : null; }

  /** Takes a model out of the memory: now, or when its last answer is done. */
  async unload(model: string): Promise<void> {
    if (this.context(model) === null) return;
    if (this.running.size) { this.soon = true; return; }
    await this.inTurn(() => this.putAway());
  }

  /** Ends the program. What still runs fails. */
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.idle);
    await this.end();
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    const mine = this.turn.then(work);
    this.turn = mine.catch(() => undefined).then(() => this.rest());
    return mine;
  }

  /** Makes sure that the model is open. Returns why it is not. */
  private async open(file: EngineFile, { model, body, signal }: EngineRequest): Promise<Response | null> {
    if (this.doubtful && this.loaded) {
      if (!(await this.ask({ op: "status" }, "status", CONFIRM_MS)).model) this.loaded = null;
      this.doubtful = false;
    }
    if (this.loaded?.digest === file.digest) return null;
    await this.allDone(signal);
    if (signal.aborted) return null;
    if (this.loaded) await this.closeModel();

    // A try that fails would first push everything else out of the memory.
    const needed = file.size * 1.15 + 2 ** 30, free = () => this.options.freeMemory().catch(() => NaN);
    let room = await free();
    if (room < needed && this.options.makeRoom) { await this.options.makeRoom(needed - room); room = await free(); }
    if (!(room >= needed)) return refusal("NO_MEMORY");

    const asked = (body as { options?: { num_ctx?: unknown } }).options?.num_ctx, wanted = typeof asked === "number" && Number.isInteger(asked) && asked > 0 ? asked : PLACE_TOKENS;
    if (this.closed) return refusal("CLOSED");
    if (!this.child) this.start();
    for (const ctx of [wanted, ...SMALLER.filter((size) => size < wanted)]) for (const slots of PLACES) {
      if (signal.aborted) return null;
      try {
        const opened = await this.ask({ op: "load", model, path: file.path, ctx, slots, cacheDir: this.options.cacheDir, digest: file.digest }, "loaded", LOAD_MS);
        this.loaded = { digest: file.digest, slots: opened.slots!, ctx: opened.ctx! };
        return null;
      } catch (error) {
        const { code } = error as EngineError;
        if (code !== "NO_MEMORY") return refusal(code === "BAD_REQUEST" ? "LOAD_FAILED" : code);
      }
    }
    return refusal("NO_MEMORY");
  }

  /** Resolves when no request runs, or when nobody waits for that any more. */
  private allDone(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (!this.running.size || signal.aborted) return resolve();
      const done = () => { this.waiting.delete(done); signal.removeEventListener("abort", done); resolve(); };
      this.waiting.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }

  private async closeModel() {
    await this.ask({ op: "unload" }, "unloaded", CONFIRM_MS);
    this.loaded = null;
  }
  /** Without work the model goes out of the memory, and the program with it. */
  private async putAway() {
    if (this.running.size) return;
    if (this.loaded) await this.closeModel();
    await this.end();
  }
  /** Called whenever nothing may be left to do. */
  private rest() {
    if (this.running.size) return;
    for (const done of [...this.waiting]) done();
    clearTimeout(this.idle);
    if (this.child && !this.closed) this.idle = setTimeout(() => void this.inTurn(() => this.putAway()).catch(() => undefined), this.soon ? 0 : this.options.idleMs ?? IDLE_MS);
  }

  /** Tells the engine that nobody wants this answer. It counts as running until the engine confirms. */
  private leave(id: string) {
    const answer = this.running.get(id);
    if (!answer || answer.left) return;
    answer.left = true;
    answer.overdue = setTimeout(() => this.kill(), CONFIRM_MS);
    this.send({ op: "cancel", id });
  }
  private finished(id: string) {
    const answer = this.running.get(id);
    clearTimeout(answer?.overdue);
    answer?.done();
    this.running.delete(id);
    this.rest();
  }

  /** Sends a command that is not a request, and waits for its event. One at a time, because of `inTurn`. */
  private ask(command: object, event: string, ms: number): Promise<EngineEvent> {
    const late = setTimeout(() => this.kill(), ms);
    return new Promise<EngineEvent>((resolve, reject) => { this.asked = { event, resolve, reject }; this.send(command); })
      .finally(() => { this.asked = null; clearTimeout(late); });
  }
  private send(command: object) { this.child?.stdin.write(`${JSON.stringify(command)}\n`); }

  private take(event: EngineEvent) {
    const answer = event.id === undefined ? undefined : this.running.get(event.id);
    if (event.event === "part" && answer) {
      const { id, data } = event as { id: string; data: { done?: boolean } };
      if (!answer.left && !answer.take(data, () => this.leave(id))) this.leave(id);
      if (data.done) this.finished(id);
    } else if (event.event === "error") {
      if (event.code === "COMPUTE_FAILED") this.doubtful = true;
      if (answer) { if (!answer.left) answer.fail(event.code!, event.message); this.finished(event.id!); }
      else if (event.id === undefined) this.nameless(event);
    } else if (event.event === "cancelled" && answer) this.finished(event.id!);
    else if (event.event === this.asked?.event) this.asked.resolve(event);
  }
  /**
   * An error that does not say what it belongs to: a line that the engine could not read. It is the command that waits for its
   * event, or one of the requests without any part so far. All of these end, so that none waits for ever.
   */
  private nameless({ code, message }: EngineEvent) {
    this.asked?.reject(new EngineError(code!, message));
    for (const [id, answer] of this.running) if (!answer.begun && !answer.left) { answer.fail(code!, message); this.leave(id); }
  }

  private start() {
    const { binary, cacheDir } = this.options;
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
    chmodSync(cacheDir, 0o700); // also one from before
    const { HOME, TMPDIR } = process.env;
    const child = this.child = spawn(binary, [], { shell: false, stdio: "pipe", env: { ...(HOME && { HOME }), ...(TMPDIR && { TMPDIR }) } });
    let log = "", rest = "";
    child.stderr.setEncoding("utf8").on("data", (text: string) => { log = (log + text).slice(-LOG_KEPT); });
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      const lines = (rest + text).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        let event: EngineEvent;
        try { event = JSON.parse(line) as EngineEvent; } catch { child.kill("SIGKILL"); return; }
        this.take(event);
      }
    });
    child.stdin.on("error", () => undefined); // it has ended, and that is handled below
    child.on("error", (error) => { if (child.pid === undefined) this.ended(child, error.message); });
    child.on("close", (code, signal) => this.ended(child, `${signal ?? code}\n${log}`));
  }

  private ended(child: ChildProcessWithoutNullStreams, how: string) {
    if (this.child !== child) return;
    if (!child.stdin.writableEnded) console.error(`Bunny's engine ended unexpectedly: ${how}`);
    this.child = this.loaded = null;
    this.doubtful = false;
    this.asked?.reject(new EngineError("ENDED"));
    for (const [id, answer] of this.running) { if (!answer.left) answer.fail("ENDED"); this.finished(id); }
  }
  private kill() { this.child?.kill("SIGKILL"); }

  /** Closes the input, which ends the program, and does not wait long for it. */
  private async end() {
    const { child } = this;
    if (!child) return;
    const gone = new Promise((done) => child.once("close", done)), late = setTimeout(() => child.kill("SIGKILL"), END_MS);
    child.stdin.end();
    await gone;
    clearTimeout(late);
  }
}
