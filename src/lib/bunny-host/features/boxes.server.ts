import { WorkstationRequiredError } from "../device-authority.server.ts";
import { refused } from "../http-io.server.ts";
import { BOX_ACTIONS, type BoxAction, BoxManager } from "../ma4/box-manager.server.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** Agent boxes: isolated places where an agent runs code, on the workstation only. */
export function boxesFeature(host: Host) {
  // Sandbox phase 1: one isolated box per agent in the BunnyA-Sandbox distro. Only a registered, verified project folder
  // can be pulled in, read-only; nothing a box produces is written back here (the diff is for the owner to review).
  const boxes = new BoxManager({
    resolveProject: (id) => { const p = host.projects.registry.forExecution(id); return { id: p.id, name: p.name, path: p.path }; },
    emit: (type, detail) => host.manager.emit(host.db.event(type, null, detail)),
    ...host.options.boxes,
  });
  host.undo.push(() => boxes.close());

  const commands: Commands = {
    ...same(["box.start", "box.pull", "box.exec", "box.cancel", "box.diff", "box.stop", "box.clear"], async (call) => {
      // Agent boxes run code; they are started, driven and reviewed only on the workstation.
      if (!call.local) throw new WorkstationRequiredError("Agent boxes are used on the workstation (Windows Host).");
      const action = call.input.action as BoxAction;
      if (!(BOX_ACTIONS as readonly string[]).includes(action)) throw new Error("Unknown box action.");
      try { call.extra = { data: (await boxes.command(action, call.data)) as never }; }
      catch (error) { refused(() => { throw error; }); }
    }),
  };
  return { boxes, commands };
}
