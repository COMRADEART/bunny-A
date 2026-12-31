import { WorkstationRequiredError } from "../device-authority.server.ts";
import { CommandRefusedError } from "../failure.server.ts";
import { text } from "../http-io.server.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** What routing learns from finished work, and the policies made of it. */
export function learningFeature(host: Host) {

  const commands: Commands = {
    "policy.candidate": (call) => {
      if (!call.local) throw new Error("Policy evaluation requires workstation access.");
      const result = host.manager.policy.candidate(
        Number(call.data.historyWeight),
        Number(call.data.workloadWeight),
        host.manager.live(),
        call.data.latencyWeight === undefined ? 0 : Number(call.data.latencyWeight),
      );
      host.manager.emit(host.db.event("policy.evaluated", null, JSON.stringify(result)));
    },
    "policy.promote": (call) => {
      if (!call.local) throw new Error("Policy promotion requires workstation access.");
      host.manager.policy.promote(text(call.data.id, 200), host.manager.live());
    },
    ...same(["routing.learning.propose", "routing.learning.candidate", "routing.learning.shadow", "routing.learning.accept", "routing.learning.reject", "routing.learning.autopilot", "routing.learning.rollback"], (call) => {
      // T13.3 Gate G: OBSERVE → EVALUATE → PROPOSE → SHADOW → ACCEPT/REJECT → VERSION/ROLLBACK, owner-decided on the workstation.
      if (!call.local) throw new WorkstationRequiredError("Routing improvement is decided only on the workstation (Windows Host).");
      const id = () => text(call.data.id, 200);
      let detail: string;
      try {
        if (call.input.action === "routing.learning.propose") {
          const result = host.manager.policy.proposeFromEvidence(host.manager.live());
          detail = `Bunny proposed routing policy ${result.policy.id} from recorded evidence (${result.replay.decisions.improvements} measured improvement(s)).`;
        } else if (call.input.action === "routing.learning.candidate") {
          const result = host.manager.policy.candidate(Number(call.data.historyWeight), 0, host.manager.live(), call.data.latencyWeight === undefined ? 0 : Number(call.data.latencyWeight), call.data.perTaskType === true);
          detail = `Routing policy ${result.policy.id} evaluated: ${result.replay.gate.ok ? "ready for a shadow test" : result.replay.gate.reason}`;
        } else if (call.input.action === "routing.learning.shadow") {
          detail = `Routing policy ${host.manager.policy.startShadow(id()).id} is being shadow tested; it never changes which model runs.`;
        } else if (call.input.action === "routing.learning.accept") {
          detail = `Routing policy ${host.manager.policy.accept(id(), host.manager.live()).id} accepted.`;
        } else if (call.input.action === "routing.learning.autopilot") {
          if (typeof call.data.enabled !== "boolean") throw new Error("enabled must be true or false.");
          host.manager.policy.setAutopilot(call.data.enabled);
          detail = call.data.enabled ? "Routing autopilot on: Bunny proposes, shadow tests and accepts policies through the same gates." : "Routing autopilot off: every step waits for the owner.";
        } else if (call.input.action === "routing.learning.reject") {
          host.manager.policy.reject(id());
          detail = `Routing policy ${id()} rejected.`;
        } else {
          detail = `Routing policy rolled back to ${host.manager.policy.rollback().id}.`;
        }
      } catch (error) {
        throw new CommandRefusedError(error instanceof Error ? error.message : String(error));
      }
      host.manager.emit(host.db.event(call.input.action === "routing.learning.accept" || call.input.action === "routing.learning.rollback" ? "policy.changed" : "policy.evaluated", null, detail));
    }),
    "policy.rollback": (call) => {
      if (!call.local) throw new Error("Policy rollback requires workstation access.");
      host.manager.policy.rollback();
    },
  };
  return { commands };
}
