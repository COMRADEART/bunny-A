import { spawn } from "node:child_process";
import { join } from "node:path";
import { ollamaBaseUrl, ollamaUnload } from "../../orch/model-gateway.server.ts";
import { CodedRefusal } from "../device-authority.server.ts";
import { type GoalChat, oneAtATime } from "../goal-run.server.ts";
import { ModelLab } from "../model-lab.server.ts";
import { localContextTokens, selectOllamaModel, streamLocalChat, usableLocalModels } from "../ollama-local.server.ts";
import { tryPage } from "../page-check.server.ts";
import { type TokenKind, TokenUse } from "../token-use.server.ts";
import type { Commands, Host } from "./host.server.ts";

/** The local models as a goal, a round or a measurement uses them, and the test bench for them. */
export function modelsFeature(host: Host) {
  // Bunny Goal: long-running work on one goal. Local models only; it writes only into its own SkyDrive folder.
  const goalModel = async (requested: string | null, signal: AbortSignal) => {
    const base = ollamaBaseUrl();
    const { model, refusal } = await selectOllamaModel({ base, requested, localOnly: true, signal });
    if (!model) throw new Error(refusal ?? "No local Ollama model is available.");
    return { base, model, context: (await localContextTokens(base, model, signal)) ?? 8_192 };
  };
  const tokenUse = new TokenUse(join(host.dataDirectory, "token-use.json"));
  const researchTokens = new Map<string, number>();
  host.manager.onTokens = (usage, task) => {
    tokenUse.add(task.tools ? "research" : "task", usage.inputTokens, usage.outputTokens);
    if (task.tools) researchTokens.set(task.id, (researchTokens.get(task.id) ?? 0) + usage.inputTokens + usage.outputTokens);
  };
  const localChat = (kind: TokenKind): GoalChat => async ({ model: requested, messages, schema, maxTokens, signal, temperature = 0.4 }) => {
    const { base, model, context } = await goalModel(requested, signal);
    const reply = await streamLocalChat({ base, model, messages, format: schema, signal, options: { num_ctx: context, num_predict: maxTokens, temperature, presence_penalty: 0 }, count: (read, written) => tokenUse.add(kind, read, written) });
    return reply;
  };
  const unloadModel = (model: string) => ollamaUnload(ollamaBaseUrl(), model);
  // Measures the installed models on the jobs a goal is made of; goals then use the best one for each job.
  const modelLab = new ModelLab({
    stateFile: join(host.dataDirectory, "model-lab.json"),
    models: (signal) => usableLocalModels(ollamaBaseUrl(), signal),
    chat: localChat("test"),
    tryPage,
    unload: unloadModel,
    onUpdate: (type, detail) => host.manager.emit(host.db.event(type, null, detail)),
  });
  host.manager.localScores = () => modelLab.snapshot().scores;
  const goalWindow = async (requested: string | null, signal: AbortSignal) => {
    // An outage here is retried by the model call that follows; a small window is always safe.
    try { return (await goalModel(requested, signal)).context; } catch { signal.throwIfAborted(); return 8_192; }
  };
  const keepAwake = process.platform !== "darwin" ? undefined : () => {
    const child = spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
    child.on("error", () => undefined); // the work still runs; the Mac may just sleep
    return () => { child.kill(); };
  };
  const turn = oneAtATime();

  const commands: Commands = {
    "modellab.start": (call) => {
      if (host.goals.snapshot().runs.some((run) => run.status === "running" || run.status === "queued")) throw new CodedRefusal("MODEL_LAB_REFUSED", "A goal is running. Pause it first, so the test does not slow it down.", 409);
      if (host.securityRounds.snapshot().runs.some((run) => run.status === "running" || run.status === "queued")) throw new CodedRefusal("MODEL_LAB_REFUSED", "A security round is running. Wait for it or stop it first.", 409);
      modelLab.start(typeof call.data.model === "string" && call.data.model ? call.data.model : null);
      call.extra = { data: { modelLab: modelLab.snapshot() } };
    },
    "modellab.stop": async (call) => {
      await modelLab.stop();
      call.extra = { data: { modelLab: modelLab.snapshot() } };
    },
  };
  return { tokenUse, researchTokens, turn, goalWindow, localChat, modelLab, unloadModel, keepAwake, commands };
}
