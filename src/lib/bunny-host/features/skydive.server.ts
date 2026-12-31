import { join } from "node:path";
import { ollamaBaseUrl, ollamaGenerate } from "../../orch/model-gateway.server.ts";
import { CodedRefusal, liveSkydiveForDevice, WorkstationRequiredError } from "../device-authority.server.ts";
import { boundedJson } from "../http-io.server.ts";
import { LiveSkydiveEngine, type LiveSkydiveMode, type LiveSkydiveTempo } from "../live-skydive.server.ts";
import { leastThinking, selectOllamaModel } from "../ollama-local.server.ts";
import { MAX_RUNNING_DIVES, SkyDiveEngine } from "../skydive.server.ts";
import type { Commands, Host } from "./host.server.ts";

/** SkyDives and the Live SkyDive. */
export function skydiveFeature(host: Host) {
  const liveSkydive = new LiveSkydiveEngine({ onTokens: (read, written) => host.tokenUse.add("live", read, written) });
  // Bunny SkyDive: multi-altitude deep-dive research & swarm mode.
  // Fast local-first Ollama path (think:false avoids 60s hidden-reasoning stalls on Qwen3/3.5), falling back to manager.submit.
  const skyDive = new SkyDiveEngine({
    runs: host.runs,
    stateFile: join(host.dataDirectory, "skydive.json"),
    runModel: async ({ prompt, localOnly, model, signal }) => {
      if (signal.aborted) return { ok: false, output: "", model: null, provider: null, error: "Cancelled" };
      if (localOnly) {
        try {
          const ollamaBase = ollamaBaseUrl();
          const { model: chosenModel, refusal } = await selectOllamaModel({ base: ollamaBase, requested: model, localOnly, signal });
          if (refusal) return { ok: false, output: "", model: null, provider: "ollama", error: refusal };
          if (chosenModel) {
            const { think, thinks } = await leastThinking(ollamaBase, chosenModel, signal);
            const chatRes = await ollamaGenerate({
              base: ollamaBase, path: "/api/chat", cls: "background", signal, timeoutMs: 60_000,
              count: (read, written) => host.tokenUse.add("skydive", read, written),
              body: {
                model: chosenModel,
                stream: false,
                think,
                options: { num_predict: thinks ? 2_400 : 900, temperature: 0.35 }, // the prompts ask for far less; this only stops a runaway
                messages: [{ role: "user", content: prompt }],
              },
            });
            if (chatRes.ok) {
              const data = (await boundedJson(chatRes)) as { message?: { content?: string }; model?: string; done_reason?: string; prompt_eval_count?: number; eval_count?: number };
              const content = (data.message?.content ?? "").trim();
              if (content) {
                return { ok: true, output: content, cut: data.done_reason === "length", model: data.model ?? chosenModel, provider: "ollama", error: null };
              }
            }
          }
        } catch {
          if (signal.aborted) return { ok: false, output: "", model: null, provider: "ollama", error: "Cancelled" };
          // Fall through to canonical Host manager.submit below
        }
      }
      return await new Promise((resolveModel) => {
        if (signal.aborted) {
          resolveModel({ ok: false, output: "", model: null, provider: null, error: "Cancelled" });
          return;
        }
        let taskId = "";
        try {
          const submitted = host.manager.submit({
            prompt,
            mode: "fast",
            override: localOnly ? "ollama" : "auto",
            modelOverride: model,
            constraints: { localOnly },
            executionScope: { access: "read" },
          });
          taskId = submitted.id;
        } catch (err) {
          resolveModel({
            ok: false,
            output: "",
            model: null,
            provider: null,
            error: err instanceof Error ? err.message : String(err),
          });
          return;
        }
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          off();
          signal.removeEventListener("abort", onAbort);
          const rec = (() => {
            try { return host.manager.db.get(taskId); } catch { return null; }
          })();
          if (!rec) {
            resolveModel({ ok: false, output: "", model: null, provider: null, error: "Task record unavailable" });
            return;
          }
          resolveModel({
            ok: rec.state === "completed",
            output: rec.output || "",
            model: rec.model ?? null,
            provider: rec.provider ?? null,
            error: rec.error ?? (rec.state !== "completed" ? `Task ended in state ${rec.state}` : null),
          });
        };
        const onAbort = () => {
          void host.manager.stop(taskId).catch(() => undefined); // it may be stopping already
          finish();
        };
        const off = host.manager.onTaskOutput(taskId, (ev) => {
          if ("done" in ev) setImmediate(finish);
        });
        signal.addEventListener("abort", onAbort, { once: true });
        try {
          const cur = host.manager.db.get(taskId);
          if (cur && ["completed", "failed", "stopped"].includes(cur.state)) setImmediate(finish);
        } catch { /* ignore */ }
      });
    },
    archiveToSkyDrive: (relPath, markdown, actor) => {
      host.skyDrive.write(relPath, { content: markdown, encoding: "utf8", actor });
    },
    onUpdate: (eventType, detail) => {
      try { host.manager.emit(host.db.event(eventType, null, detail)); } catch { /* ignore if closing */ }
    },
  });

  const commands: Commands = {
    "skydive.list": (call) => {
      call.extra = { data: skyDive.snapshot(call.device ? call.actor : undefined) };
    },
    "skydive.get": (call) => {
      const dive = skyDive.get(String(call.data.id ?? ""));
      if (!dive || (call.device && dive.actor !== call.actor)) throw new CodedRefusal("NOT_FOUND", "SkyDive not found.", 404);
      call.extra = { data: { dive } };
    },
    "skydive.start": (call) => {
      const topic = typeof call.data.topic === "string" ? call.data.topic.trim() : "";
      if (!topic) throw new CodedRefusal("INVALID_INPUT", "Enter a topic or objective to launch a SkyDive.", 400);
      if (skyDive.list().filter((item) => item.status === "running").length >= MAX_RUNNING_DIVES)
        throw new CodedRefusal("SKYDIVE_BUSY", `${MAX_RUNNING_DIVES} SkyDives are already running. Wait for one to finish or cancel it.`, 409);
      const dive = skyDive.start({
        topic,
        preset: call.data.preset,
        customTracks: call.data.customTracks,
        localOnly: call.local ? call.data.localOnly !== false : true,
        model: typeof call.data.model === "string" ? call.data.model : null,
        saveToSkyDrive: call.data.saveToSkyDrive !== false,
        actor: call.actor,
      });
      call.extra = { data: { dive } };
    },
    "skydive.cancel": (call) => {
      if (call.device && skyDive.get(String(call.data.id ?? ""))?.actor !== call.actor) throw new CodedRefusal("NOT_FOUND", "SkyDive not found.", 404);
      const dive = skyDive.cancel(String(call.data.id ?? ""));
      if (!dive) throw new CodedRefusal("NOT_FOUND", "SkyDive not found.", 404);
      call.extra = { data: { dive } };
    },
    "skydive.export": (call) => {
      if (call.device && skyDive.get(String(call.data.id ?? ""))?.actor !== call.actor) throw new CodedRefusal("NOT_FOUND", "SkyDive not found.", 404);
      const path = host.runSkyDrive(() => skyDive.exportToSkyDrive(String(call.data.id ?? ""), call.actor));
      call.extra = { data: { path } };
    },
    "live_skydive.status": (call) => {
      call.extra = { data: { liveSkydive: call.local ? liveSkydive.snapshot() : liveSkydiveForDevice(liveSkydive.snapshot()) } };
    },
    "live_skydive.stop": (call) => {
      const reason = typeof call.data.reason === "string" && call.data.reason.trim() ? call.data.reason.trim().slice(0, 80) : "user_stop";
      const state = liveSkydive.stop(reason);
      host.manager.emit(host.db.event("live_skydive.stopped", null, `Live Skydive stopped (${reason}).`));
      call.extra = { data: { liveSkydive: call.local ? state : liveSkydiveForDevice(state) } };
    },
    "live_skydive.shield": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Live Skydive privacy shield configuration requires the workstation.");
      const apps = Array.isArray(call.data.shieldedApps) ? call.data.shieldedApps.filter((a): a is string => typeof a === "string") : [];
      const state = liveSkydive.setShieldedApps(apps);
      call.extra = { data: { liveSkydive: state } };
    },
    "live_skydive.step": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Live Skydive screen vision runs only on the local workstation.");
      const instruction = typeof call.data.instruction === "string" ? call.data.instruction.trim() : "";
      const frameBase64 = typeof call.data.frameBase64 === "string" ? call.data.frameBase64 : "";
      if (!instruction) throw new CodedRefusal("INVALID_INPUT", "Enter an instruction for Live Skydive.", 400);
      if (!frameBase64) throw new CodedRefusal("INVALID_INPUT", "A desktop frame is required for Live Skydive.", 400);
      const rawMode = typeof call.data.mode === "string" ? call.data.mode.toLowerCase() : "guide";
      const mode: LiveSkydiveMode = rawMode === "act" ? "act" : "guide";
      const rawTempo = typeof call.data.tempo === "string" ? call.data.tempo.toLowerCase() : "balanced";
      const tempo: LiveSkydiveTempo = rawTempo === "deliberate" || rawTempo === "fast" ? rawTempo : "balanced";
      const history = Array.isArray(call.data.history)
        ? call.data.history
            .filter((h): h is { instruction?: unknown; narration?: unknown; action?: unknown } => !!h && typeof h === "object")
            .slice(-8)
            .map((h) => ({
              instruction: typeof h.instruction === "string" ? h.instruction : "",
              narration: typeof h.narration === "string" ? h.narration : "",
              ...(typeof h.action === "string" ? { action: h.action } : {}),
            }))
        : [];
      const stepResult = await liveSkydive.step({
        sessionId: typeof call.data.sessionId === "string" ? call.data.sessionId : undefined,
        instruction,
        mode,
        tempo,
        frameBase64,
        screenWidth: typeof call.data.screenWidth === "number" && call.data.screenWidth > 0 ? call.data.screenWidth : 1920,
        screenHeight: typeof call.data.screenHeight === "number" && call.data.screenHeight > 0 ? call.data.screenHeight : 1080,
        frontmostApp: typeof call.data.frontmostApp === "string" ? call.data.frontmostApp : "",
        windowTitle: typeof call.data.windowTitle === "string" ? call.data.windowTitle : "",
        model: typeof call.data.model === "string" ? call.data.model : null,
        localOnly: call.data.localOnly !== false,
        history,
      });
      call.extra = { data: { result: stepResult, liveSkydive: liveSkydive.snapshot() } };
    },
  };
  return { skyDive, commands };
}
