import { join } from "node:path";
import { ollamaBaseUrl } from "../../orch/model-gateway.server.ts";
import { CodedRefusal } from "../device-authority.server.ts";
import { GoalEngine } from "../goal-run.server.ts";
import { runsOnThisMachine, selectOllamaModel } from "../ollama-local.server.ts";
import { tryPage } from "../page-check.server.ts";
import { memoryBlock } from "../shared-memory.server.ts";
import { SkyDriveError } from "../skydrive.server.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** Goals: long work toward one aim, step by step. */
export function goalsFeature(host: Host) {
  const goals = new GoalEngine({
    runs: host.runs,
    stateFile: join(host.dataDirectory, "goals.json"),
    turn: host.turn,
    contextTokens: host.goalWindow,
    chat: host.localChat("goal"),
    tryPage,
    pickModel: (role, avoid) => host.modelLab.best(role, avoid),
    memory: async (about, model, signal) => {
      const base = ollamaBaseUrl();
      // The model is chosen as the request itself chooses it a moment later. When Ollama cannot say where it runs, it counts as not here.
      const reader = await selectOllamaModel({ base, requested: model, localOnly: true, signal }).then((choice) => choice.model, () => null);
      const here = reader !== null && (await runsOnThisMachine(base, reader, signal));
      return memoryBlock(await host.sharedMemory.find(about, { here, work: true }));
    },
    unload: host.unloadModel,
    files: {
      list: (folder) => {
        const walk = (path: string): { path: string; size: number; updatedAt: number }[] =>
          host.skyDrive.list(path).entries.flatMap((entry) => (entry.kind === "folder" ? walk(entry.path) : [{ path: entry.path, size: entry.size, updatedAt: entry.updatedAt }]));
        try { return walk(folder); } catch (error) { if (error instanceof SkyDriveError && error.status === 404) return []; throw error; }
      },
      read: (path) => {
        const file = host.skyDrive.read(path);
        if (file.encoding !== "utf8") throw new Error("Not a text file.");
        return file.content;
      },
      write: (path, content) => { host.skyDrive.write(path, { content, encoding: "utf8", actor: "goal" }); },
    },
    onUpdate: (type, detail) => host.manager.emit(host.db.event(type, null, detail)),
    keepAwake: host.keepAwake,
  });
  const runGoal = <T>(fn: () => T): T => {
    try { return fn(); } catch (error) { throw new CodedRefusal("GOAL_REFUSED", error instanceof Error ? error.message : String(error), 409); }
  };

  const commands: Commands = {
    "goalrun.start": async (call) => {
      await host.modelLab.stop(); // the owner's work comes before measuring; finished models keep their scores
      const run = runGoal(() => goals.start({
        goal: typeof call.data.goal === "string" ? call.data.goal : "",
        model: typeof call.data.model === "string" && call.data.model !== "auto" ? call.data.model : null,
        hours: call.data.hours === undefined ? undefined : Number(call.data.hours),
        seed: typeof call.data.seed === "string" ? call.data.seed.slice(0, 200_000) : undefined,
      }));
      call.extra = { data: { run } };
    },
    ...same(["goalrun.pause", "goalrun.stop"], async (call) => {
      const id = String(call.data.id ?? "");
      runGoal(() => goals.get(id));
      call.extra = { data: { run: await goals.stop(id, call.action === "goalrun.pause" ? "paused" : "stopped") } };
    }),
    "goalrun.resume": async (call) => {
      await host.modelLab.stop();
      call.extra = { data: { run: runGoal(() => goals.resume(String(call.data.id ?? ""))) } };
    },
    "goalrun.steer": (call) => {
      call.extra = { data: { run: runGoal(() => goals.steer(String(call.data.id ?? ""), typeof call.data.text === "string" ? call.data.text : "")) } };
    },
  };
  return { goals, commands };
}
