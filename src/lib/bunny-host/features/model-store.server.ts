import { statfs } from "node:fs/promises";
import { homedir, totalmem } from "node:os";
import { join } from "node:path";
import { localOllamaUrl } from "../../orch/model-gateway.server.ts";
import { sampleHost } from "../../orch/telemetry.server.ts";
import { CodedRefusal, WorkstationRequiredError } from "../device-authority.server.ts";
import { ModelStore } from "../model-store.server.ts";
import { ModelThinking, type Thinking } from "../model-thinking.server.ts";
import type { Command, Commands, Host } from "./host.server.ts";

const text = (value: unknown) => (typeof value === "string" ? value : "");

const inWords = (level: Thinking) => (level === true ? "on" : level === false || level === "none" ? "off" : level);

/** The Models page: what fits this computer, downloads and deletions. Only for the owner at this computer. */
export function modelStoreFeature(host: Host) {
  const thinking = new ModelThinking(join(host.dataDirectory, "model-thinking.json"));
  host.manager.localThinking = (model) => thinking.choice(model);
  const levels = (model: string) => thinking.options(localOllamaUrl(), model, AbortSignal.timeout(5_000));
  const modelStore = new ModelStore({
    stateFile: join(host.dataDirectory, "model-store.json"),
    base: localOllamaUrl,
    computer: async () => {
      const [disk, sample] = await Promise.all([statfs(process.env.OLLAMA_MODELS || homedir()).catch(() => statfs(homedir())), process.platform === "darwin" ? null : sampleHost()]);
      const cards = (sample?.gpus ?? []).flatMap((gpu) => (gpu.utilization !== null && gpu.memoryTotalBytes ? [gpu.memoryTotalBytes] : []));
      return { memory: totalmem(), diskFree: disk.bavail * disk.bsize, graphics: cards.length ? Math.max(...cards) : null };
    },
    fetch: host.options.modelRegistry ?? ((url, signal) => fetch(url, { signal })),
    busy: () => {
      const works = (runs: { status: string }[]) => runs.some((run) => run.status === "running" || run.status === "queued");
      if (works(host.goals.snapshot().runs)) return "A goal is running. Pause it first.";
      if (works(host.securityRounds.snapshot().runs)) return "A security round is running. Wait for it or stop it first.";
      return host.modelLab.snapshot().running ? "The models are being tested. Stop the test first." : null;
    },
    thinking: async (model) => { const chosen = thinking.choice(model); return { levels: [...new Set((await levels(model)).map(inWords))], level: chosen === null ? null : inWords(chosen) }; },
    changed: () => host.manager.discover().then(() => undefined),
    onUpdate: (type, detail) => host.manager.emit(host.db.event(type, null, detail)),
  });
  const own = (run: Command): Command => async (call) => {
    if (!call.local) throw new WorkstationRequiredError("Models are managed on the workstation.");
    await run(call);
    call.extra = { data: { modelStore: modelStore.snapshot() } };
  };
  const commands: Commands = {
    "models.open": own(() => modelStore.open()),
    "models.search": own((call) => modelStore.search(text(call.data.words))),
    "models.download": own((call) => modelStore.download(text(call.data.name), call.data.anyway === true)),
    "models.stop": own((call) => modelStore.stop(text(call.data.name))),
    "models.think": own(async (call) => {
      const model = text(call.data.name), word = text(call.data.level);
      const level = word ? (await levels(model).catch(() => [])).find((one) => inWords(one) === word) : null;
      if (level === undefined) throw new CodedRefusal("INVALID_INPUT", "This model does not offer that kind of thinking.", 400);
      thinking.choose(model, level);
      await modelStore.thinkingChanged();
    }),
    "models.delete": own((call) => {
      if (call.data.confirmed !== true) throw new CodedRefusal("CONFIRMATION_REQUIRED", "Deleting a model needs your confirmation.", 409);
      return modelStore.remove(text(call.data.name));
    }),
  };
  return { modelStore, thinking, commands };
}
