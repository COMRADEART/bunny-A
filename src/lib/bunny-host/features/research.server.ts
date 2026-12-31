import type { OrchTask } from "../../orch/types.ts";
import { CodedRefusal, WorkstationRequiredError } from "../device-authority.server.ts";
import { pageReader } from "../quote-check.server.ts";
import { leansOnChat } from "../request-need.server.ts";
import { ResearchDesk, type ResearchRun, researchText, splitQuestion } from "../research.server.ts";
import { eligibility as providerProblem } from "../router.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** Research on the web, with checked sources. */
export function researchFeature(host: Host) {
  /** One run of a research. The owner's tap on "Search the web" approved it: it can only search and read pages, or has no tools. */
  const researchRun = (tools: "web" | "none", prompt: string, ms: number): ResearchRun => {
    const { id } = host.manager.submit({ prompt, mode: "balanced", tools, constraints: { maxRuntimeMs: ms } });
    const done = new Promise<Awaited<ResearchRun["done"]>>((resolve) => {
      // "done" is announced before the manager saves the terminal record; read it on the next tick.
      const off = host.manager.onTaskOutput(id, (event) => { if ("done" in event) { off(); setImmediate(() => {
        let ended: OrchTask | null = null, why: string | null = null;
        try {
          ended = host.manager.db.get(id);
          // A run that Bunny ended itself, for example over its billing, has its reason only in its history.
          why = ended.error ?? (ended.state === "stopped" ? host.manager.db.taskEvents(id).filter((event) => event.type === "task.stopped").at(-1)?.detail.split(/(?<=\.)\s/)[0] ?? null : null);
        } catch { /* the Host is closing */ }
        const tokens = host.researchTokens.get(id) ?? 0;
        host.researchTokens.delete(id);
        resolve({ ok: ended?.state === "completed", output: ended?.output ?? "", error: why, tokens });
      }); } });
    });
    const stop = () => void host.manager.stop(id, "The research was stopped.").catch(() => undefined);
    try { host.manager.approve(id); } catch (error) { stop(); throw error; }
    return { done, stop };
  };
  const research = new ResearchDesk(host.runs, {
    run: researchRun,
    reader: host.options.pages ?? (() => pageReader()),
    changed: (row) => {
      host.manager.emit(host.db.event("research.changed", null, `Research is ${row.status}.`));
      // It ended by itself, and is saved only once like that. One the owner stopped is no news.
      if (row.status === "completed" || row.status === "failed") host.manager.emit(host.db.event(`research.${row.status}`, null, row.question.length > 120 ? `${row.question.slice(0, 119)}…` : row.question));
    },
  });
  /** Why there can be no web research now, in words for the owner; null when it can start. */
  const noResearch = (localOnly: boolean): string | null => {
    if (localOnly || host.manager.routingPriority === "local_only") return "Everything has to stay on this Mac, so nothing is looked up on the web.";
    const claude = host.manager.live().find((provider) => provider.id === "claude");
    const reason = claude ? providerProblem(claude, {}) : "Claude is not installed.";
    if (reason) return `Searching the web needs Claude. ${reason}`;
    const allowed = host.manager.connections.evaluate({ kind: "advice", provider: "claude", model: null, projectId: null, origin: "workstation", route: null });
    return allowed.ok ? null : `Searching the web needs Claude. ${allowed.reason}`;
  };

  const commands: Commands = {
    "research.plan": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Research on the web can only be started on the workstation.");
      const question = typeof call.data.question === "string" ? call.data.question.trim().slice(0, 2_000) : "";
      if (!question) throw new CodedRefusal("INVALID_INPUT", "Enter a question.", 400);
      const unavailable = noResearch(call.data.localOnly === true);
      if (unavailable) { call.extra = { data: { research: null, unavailable } }; return; }
      const stopped = new AbortController();
      call.res.once("close", () => stopped.abort());
      // Split on this computer. An exchange written with a private entry is left out, because the parts go to the web.
      const parts = await splitQuestion({ question, before: leansOnChat(question) ? host.currentExchange(call.data.before, false) : null, ...(await host.sorter(null, stopped.signal, "interactive")) });
      call.extra = { data: { research: research.plan(question, parts), unavailable: null } };
    },
    ...same(["research.start", "research.stop", "research.get"], (call) => {
      if (!call.local) throw new WorkstationRequiredError("Research on the web stays on the workstation.");
      const id = String(call.data.id ?? "").slice(0, 100), known = research.get(id);
      if (!known) throw new CodedRefusal("NOT_FOUND", "This research no longer exists.", 404);
      if (call.action === "research.start") {
        const unavailable = noResearch(call.data.localOnly === true);
        if (unavailable) throw new CodedRefusal("RESEARCH_UNAVAILABLE", unavailable, 409);
        try { research.start(id, Array.isArray(call.data.leaveOut) ? call.data.leaveOut.map(Number) : []); } catch (error) { throw new CodedRefusal("RESEARCH_REFUSED", error instanceof Error ? error.message : "The research could not be started.", 409); }
      } else if (call.action === "research.stop") research.stop(id);
      const now = research.get(id)!;
      call.extra = { data: { research: now, text: researchText(now) } };
    }),
  };
  return { research, noResearch, commands };
}
