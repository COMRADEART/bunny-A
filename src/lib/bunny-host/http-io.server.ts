import { createHash, timingSafeEqual } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { redactReviewListing } from "../bunny-missions/authorization.server.ts";
import type { MissionManagerOptions } from "../bunny-missions/manager.server.ts";
import type { HostSample, Mode, ProviderId, TaskConstraints } from "../orch/types.ts";
import type { HostEvent, ProviderAdapter } from "./contracts.ts";
import { CodedRefusal } from "./device-authority.server.ts";
import { CommandRefusedError, HostContainment } from "./failure.server.ts";
import { probeHarness } from "./harnesses.server.ts";
import type { BoxDeps } from "./ma4/box-manager.server.ts";
import type { ConnectedOptions } from "./ma4/connected-actions.server.ts";
import { DATA_CATEGORIES, ROUTING_MODES } from "./ma4/hybrid.ts";
import type { ProactiveDeps } from "./ma4/proactive.server.ts";
import type { RuntimeDeps } from "./ma4/task-runtime.server.ts";
import type { ManagerOptions } from "./manager.server.ts";
import type { PageReader } from "./quote-check.server.ts";
import { validateVerifySpec } from "./verification.server.ts";

export const PROVIDERS: ProviderId[]=["codex","claude","ollama","opencode","cline","cursor","openrouter","freemesh"];
// Input validators: bad input executed nothing, so each failure is a refusal ("REFUSED"), never a Host failure.
export function record(value: unknown): Record<string,unknown> {if(!value || typeof value!=="object" || Array.isArray(value)) throw new CommandRefusedError("Expected an object.");return value as Record<string,unknown>;}
/** A phone says its own name, and the owner reads it next to an approval: one plain line, without hidden or turning characters. */
export function deviceName(value: unknown): string {
  // Joiners stay: emoji and some scripts need them. Other letters that show nothing go.
  const name = text(value, 100).replace(/\p{Cc}|\p{Zl}|\p{Zp}|\u115f|\u1160|\u3164|\uffa0|\u2800|\u034f|\u17b4|\u17b5|(?!\u200c|\u200d)\p{Cf}/gu, " ").replace(/\s+/g, " ").trim();
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(name) ? name : "Phone";
}
/** An answer of a model server, up to a size that no real one reaches: a broken server cannot fill the memory. */
export async function boundedJson(response: Response, most = 16_000_000): Promise<unknown> {
  const parts: Uint8Array[] = []; let size = 0;
  for await (const part of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) { size += part.length; if (size > most) throw new Error("The model's answer was far too long and was stopped."); parts.push(part); }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
/** Two Hosts on one folder would take each other's running work for left over. The system frees the lock when a Host ends in any way. */
export function text(value: unknown,max=100000): string {if(typeof value!=="string" || !value.trim() || value.length>max) throw new CommandRefusedError("Invalid or oversized text.");return value;}
export function provider(value: unknown): ProviderId {if(!PROVIDERS.includes(value as ProviderId)) throw new CommandRefusedError("Unknown provider.");return value as ProviderId;}
export function validateConstraints(value: unknown): TaskConstraints {
  if(value===undefined) return {};
  const input=record(value);const output:TaskConstraints={};
  for(const key of ["localOnly","offlineOnly","requiresFilesystem","requiresTerminal","requiresGit","requiresGPU","cloudOnly","privacyLocal","sensitive","requiresAudio",
  ] as const) if(input[key]!==undefined) {if(typeof input[key]!=="boolean") throw new CommandRefusedError("Invalid constraint.");output[key]=input[key];}
  if(input.workingDirectory!==undefined) output.workingDirectory=text(input.workingDirectory,2000);
  if(input.routingMode!==undefined) {if(!ROUTING_MODES.includes(input.routingMode as never)) throw new CommandRefusedError("Unknown routing mode.");output.routingMode=input.routingMode as TaskConstraints["routingMode"];}
  if(input.dataCategory!==undefined) {if(!DATA_CATEGORIES.includes(input.dataCategory as never)) throw new CommandRefusedError("Unknown data category.");output.dataCategory=input.dataCategory as TaskConstraints["dataCategory"];}
  if(input.language!==undefined) output.language=text(input.language,40);
  if (input.maxCostUsd !== undefined) { if (typeof input.maxCostUsd !== "number" || !Number.isFinite(input.maxCostUsd) || input.maxCostUsd < 0 || input.maxCostUsd > 10) throw new CommandRefusedError("Invalid task cost budget."); output.maxCostUsd = input.maxCostUsd; }
  for (const key of ["contextTokens", "outputTokens"] as const) if (input[key] !== undefined) { if (!Number.isSafeInteger(input[key]) || Number(input[key]) < 1 || Number(input[key]) > 1000000) throw new CommandRefusedError("Invalid token budget."); output[key] = Number(input[key]); }
  if (input.responseFormat !== undefined) { if (input.responseFormat !== "json") throw new CommandRefusedError("Only JSON response format is supported through this API."); output.responseFormat = { type: "object" }; }
  for(const key of ["providerAllowlist","providerDenylist"] as const) if(input[key]!==undefined) {if(!Array.isArray(input[key]) || input[key].length>6) throw new CommandRefusedError("Invalid provider constraint.");output[key]=input[key].map(provider);}
  // M-A-3 T3 §27 model-level user constraints; exact pins are honored only where a real model surface exists (§9).
  if(input.modelExact!==undefined) output.modelExact=text(input.modelExact,200);
  if(input.modelAllowlist!==undefined) {if(!Array.isArray(input.modelAllowlist) || input.modelAllowlist.length>6 || input.modelAllowlist.some((entry) =>typeof entry!=="string" || !entry.trim() || entry.length>200,
      )) throw new CommandRefusedError("Invalid model constraint.");output.modelAllowlist=input.modelAllowlist.map((entry) =>String(entry));}
  if(input.maxRuntimeMs!==undefined) {if(!Number.isInteger(input.maxRuntimeMs) || Number(input.maxRuntimeMs)<1000 || Number(input.maxRuntimeMs)>3600000) throw new CommandRefusedError("Runtime must be 1–3600 seconds.");output.maxRuntimeMs=Number(input.maxRuntimeMs);}
  for(const key of Object.keys(input)) if(!(key in output)) throw new CommandRefusedError(`Unsupported constraint: ${key}`);
  return output;
}
export function validateSubmit(value: unknown) {
  const input = record(value);
  const mode = input.mode;
  if (!["fast", "balanced", "deep"].includes(String(mode)))
    throw new CommandRefusedError("Unknown routing mode.");
  const projectId = input.projectId == null ? null : text(input.projectId, 200);
  const override =
    input.override === undefined || input.override === "auto"
      ? ("auto" as const)
      : provider(input.override);
  const modelOverride = input.modelOverride == null ? null : text(input.modelOverride, 200);
  return {
    prompt: text(input.prompt),
    mode: mode as Mode,
    projectId,
    override,
    modelOverride,
    constraints: validateConstraints(input.constraints),
    verify: validateVerifySpec(input.verify),
  };
}
/** Counts failures only, in a fixed window that blocked requests never extend, and clears on success. */
export class FailureLimiter {
  entries = new Map<string, { count: number; resetAt: number }>();
  limit: number;
  windowMs: number;
  maxKeys: number;
  constructor(limit: number, windowMs: number, maxKeys = 1000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }
  blocked(key: string, now = Date.now()) {
    const e = this.entries.get(key);
    if (!e) return false;
    if (e.resetAt <= now) {
      this.entries.delete(key);
      return false;
    }
    return e.count >= this.limit;
  }
  fail(key: string, now = Date.now()) {
    const e = this.entries.get(key);
    if (e && e.resetAt > now) {
      e.count++;
      return;
    }
    this.entries.delete(key);
    if (this.entries.size >= this.maxKeys) {
      for (const [k, v] of this.entries) if (v.resetAt <= now) this.entries.delete(k);
      if (this.entries.size >= this.maxKeys) this.entries.delete(this.entries.keys().next().value!);
    }
    this.entries.set(key, { count: 1, resetAt: now + this.windowMs });
  }
  succeed(key: string) {
    this.entries.delete(key);
  }
}
export function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
export function equal(a: string, b: string) {
  const aa = Buffer.from(a),
    bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}
/** Characters left for earlier chat turns: the window minus room for the answer, at a conservative 3 per token. */
export function historyRoom(context: number | null, used: number): number {
  const tokens = context ?? 8_192;
  return Math.max(2_000, (tokens - Math.min(12_000, Math.floor(tokens * 0.4))) * 3 - used);
}
export async function body(request: IncomingMessage, limit = 4_000_000) {
  // Decoded once, from all the bytes: decoding chunk by chunk turns a character split across two chunks into U+FFFD.
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) return void chunks.push(chunk);
      // Stop reading without destroying the socket, so the caller receives the 413 instead of a connection reset.
      request.pause();
      request.removeAllListeners("data");
      reject(new CodedRefusal("REQUEST_TOO_LARGE", "Request too large.", 413));
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
    // A caller that hangs up mid-body must not leave this waiting; after "end" this is a no-op.
    request.on("close", () => reject(new CommandRefusedError("The request ended before its body was complete.")));
  });
  let parsed: unknown;
  // Input that never parsed executed nothing: a refusal, not a Host failure.
  try { parsed = JSON.parse(bytes.toString("utf8")); } catch { throw new CommandRefusedError("The request body is not valid JSON."); }
  return record(parsed);
}
// charset is explicit: Windows PowerShell 5.1 (the native Island) otherwise decodes JSON as Latin-1.
/** Responses addressed to an authenticated paired device (M-A-3 T9R-F01 review-listing redaction). */
/** Every field of a phone's request is looked up in the tasks; no command of a phone has nearly as many. */
export const MAX_DEVICE_FIELDS = 50;
export const DEVICE_RESPONSES = new WeakSet<ServerResponse>();
export function json(response: ServerResponse, value: unknown, status = 200, headers: Record<string, string> = {}) {
  // M-A-3 T9R-F01: a paired device never receives the workstation's review listings, whatever surface carries them.
  const encoded = JSON.stringify(DEVICE_RESPONSES.has(response) ? redactReviewListing(value) : value);
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  response.end(encoded);
}

/** One SSE client owns its reads, serializer and writes; failure removes every listener and timer.
 * Backpressure on a large replay waits for the socket to drain instead of treating a healthy,
 * slow client as failed — destroying on response.write()===false would RST the connection and a
 * reconnecting UI could never replay more than the socket buffer (~16KB) of history. */
export function streamSse(
  response: ServerResponse,
  bus: EventEmitter,
  read: (cursor: number) => HostEvent[],
  after: number,
  containment: HostContainment,
  authorized: () => boolean = () => true,
) {
  let cursor = after,
    closed = false,
    again = false,
    pumping = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    bus.off("event", pump);
    response.off("close", close);
    response.off("error", failed);
    try {
      response.destroy();
    } catch {
      /* Broken client already gone. */
    }
  };
  const failed = (error: unknown) => {
    close();
    containment.background({ subsystem: "sse" }, () => {
      throw error;
    });
  };
  const pump = async () => {
    if (closed) return;
    if (pumping) {
      // Arrived while this client was draining: read again before going idle, or it waits for the next event.
      again = true;
      return;
    }
    pumping = true;
    try {
      let batches = 0;
      for (;;) {
        if (!authorized()) {
          close();
          return;
        }
        again = false;
        const events = read(cursor);
        for (const event of events) {
          if (!authorized() || response.destroyed || response.writableEnded) {
            close();
            return;
          }
          cursor = event.sequence;
          if (!response.write(`id: ${event.sequence}\ndata: ${JSON.stringify(event)}\n\n`)) {
            await new Promise<void>((resolve) => {
              response.once("drain", resolve);
              response.once("close", resolve);
            });
            if (closed) return;
          }
        }
        if ((events.length < 500 && !again) || ++batches >= 40) break;
      }
    } catch (error) {
      failed(error);
    } finally {
      pumping = false;
    }
  };
  const heartbeat = setInterval(() => {
    if (!closed) {
      try {
        if (!authorized() || response.destroyed || response.writableEnded) {
          close();
          return;
        }
        response.write(": heartbeat\n\n");
      } catch (error) {
        failed(error);
      }
    }
  }, 15000);
  response.on("close", close);
  response.on("error", failed);
  bus.on("event", pump);
  pump();
  return close;
}

export type HostOptions = {
    dataDirectory?: string;
    root?: string;
    workspaceRoot?: string;
    port?: number;
    missions?: Omit<MissionManagerOptions, "dataDirectory">;
    containment?: HostContainment;
    removeProcessHandlers?: () => void;
    adapters?: ProviderAdapter[];
    sample?: () => Promise<HostSample>;
    /** Test-only: how long a silent local model is waited for. */
    chatIdleMs?: number;
    /** M-A-3 T10 test-only voice worker flags (fixture input, null output). Never reachable from HTTP. */
    voice?: { workerExtraArgs?: string[]; recognitionOnly?: boolean };
    /**
     * MA5-S2 S3R1 test-only (attended acoustic harness): the Host database lives in memory and provider session logs are
     * not written, so no transcript or answer reaches the disposable data directory. Never reachable from HTTP.
     */
    ephemeral?: boolean;
    /** Real entry points only: a brand-new Host starts in AUTO_FREE (zero-cost) routing. Tests leave it off. */
    zeroCostFirstRun?: boolean;
    /** M-A-3 T13.1 test-only intelligence seams (fake transport/protector). Never reachable from HTTP. */
    intelligence?: ManagerOptions["intelligence"];
    connections?: ManagerOptions["connections"];
    /** MA4-S1R3-CI2 test-only model probes (fixture Ollama/Codex catalogs). Never reachable from HTTP. */
    modelProbes?: ManagerOptions["modelProbes"];
    ma4Fetch?: typeof fetch;
    /** M-A-3 T13.3 Gate E test-only harness `--version` probe. Never reachable from HTTP. */
    harnessProbe?: typeof probeHarness;
    /** MA4-S2-T1 test-only task executors and model seams (recorded fakes). Never reachable from HTTP. */
    ptasks?: Partial<Pick<RuntimeDeps, "executors" | "call" | "modelAvailable" | "resources" | "leaseMs" | "maintenanceMs" | "now">>;
    /** MA4-S2-T2 test-only connected-action seams (loopback synthetic sites, recorded synthetic services). Never reachable from HTTP. */
    connected?: ConnectedOptions;
    /** MA4-S2-T3 test-only proactive seams (recorded synthetic sources, a fake clock, a short idle sleep). Never reachable from HTTP. */
    proactive?: Partial<Pick<ProactiveDeps, "sources" | "now" | "maxSleepMs">>;
    /** Test-only: what a research reads instead of the web. Never reachable from HTTP. */
    pages?: () => PageReader;
    /** Test-only: what answers for the registries of models. Never reachable from HTTP. */
    modelRegistry?: (url: string, signal: AbortSignal) => Promise<Response>;
    /** Sandbox phase 1 test-only agent box seams (a fake wsl.exe spawner and probe). Never reachable from HTTP. */
    boxes?: Partial<Pick<BoxDeps, "spawner" | "launcher" | "availability">>;
};

/** A store that says no has changed nothing: a refusal, with its reason. */
export const refused = <T,>(work: () => T): T => {
  try {
    return work();
  } catch (error) {
    throw new CommandRefusedError(error instanceof Error ? error.message : "The Host refused this change.");
  }
};
