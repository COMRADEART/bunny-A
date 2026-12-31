import type { InferenceClass } from "../../orch/local-inference.ts";
import { ollamaBaseUrl, onThisMachine } from "../../orch/model-gateway.server.ts";
import { type CategoryInput, CategoryStore, readCategory } from "../categories.server.ts";
import { WorkstationRequiredError } from "../device-authority.server.ts";
import { CommandRefusedError } from "../failure.server.ts";
import { refused } from "../http-io.server.ts";
import { LotusStore } from "../lotus.server.ts";
import { KEPT_REPORT, type LotusMemory, type LotusScope, noteFrom, parseLayer, parseScope, rank, render, withoutOverruled } from "../lotus.ts";
import { localContextTokens, selectOllamaModel } from "../ollama-local.server.ts";
import { type ConversationTurn, parseSlot } from "../personal-agent-context.ts";
import { type SlotId, WEAPON_LABEL } from "../personal-agents.ts";
import { chooseCategory, type LocalModel, readExchange } from "../request-need.server.ts";
import { localEmbed, memoryBlock, SharedMemory } from "../shared-memory.server.ts";
import { findLesson, findStatement, type Suggestion, SuggestionStore } from "../suggestions.server.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** What Bunny remembers: notes, categories, suggestions, and what a request may read of them. */
export function memoryFeature(host: Host) {
  // M-A-3 T13.3 Gate C: Lotus memory. Every read names its scopes, and the Host derives them from ownership; a request never does.
  const lotus = new LotusStore(host.db);
  lotus.prune(Date.now());
  lotus.shareOwnerNotes();
  const sharedMemory = new SharedMemory(lotus, localEmbed);
  sharedMemory.later();
  const categories = new CategoryStore(host.db);
  /** The local chat model that sorts requests and notes. Never a cloud model. */
  const sorter = async (chosen: string | null, signal: AbortSignal, cls: InferenceClass = "background"): Promise<LocalModel> => {
    const base = ollamaBaseUrl();
    const model = await selectOllamaModel({ base, requested: chosen, localOnly: true, signal }).then((choice) => choice.model, () => null);
    return { base, model, context: model ? await localContextTokens(base, model, signal) : null, signal, cls, count: (read, written) => host.tokenUse.add("chat", read, written) };
  };
  const sortingStops = new AbortController();
  const suggestions = new SuggestionStore(host.db);
  let sorting: Promise<void> | null = null;
  /** Gives every note that nobody looked at a category, one after the other. What the owner chose is left alone. */
  const sortNotes = () => { sorting ??= (async () => {
    const tried = new Set<string>();
    for (;;) {
      const list = categories.list(), notes = lotus.list(["shared"]);
      const id = list.length ? categories.unsorted(notes.map((note) => note.id)).find((one) => !tried.has(one)) : undefined;
      const note = notes.find((one) => one.id === id);
      if (!note) return;
      tried.add(note.id);
      const found = await chooseCategory({ text: `${note.key}: ${note.value}`, note: true, before: null, categories: list, ...(await sorter(null, sortingStops.signal)) });
      if (found === undefined) return;
      // Meanwhile the owner may have chosen, or removed the category or the note.
      if (lotus.get(note.id) && categories.unsorted([note.id]).length && (found === null || categories.find(found))) { categories.file(note.id, found); host.manager.emit(host.db.event("category.sorted", null, "A note was given its category.")); }
    }
  })().catch(() => undefined).finally(() => { sorting = null; }); };
  const memoryScopes = (slot: SlotId): LotusScope[] => [`agent:${slot}`, ...host.ownProjects(slot).map((id) => `project:${id}` as LotusScope)];
  /**
   * The stem. Without `projectId`: the Agent's own scope plus its Projects. With `projectId`: that Project only — the
   * minimum slice a child worker receives — and only when the Agent owns a Mission there.
   */
  const recall = (slot: SlotId, query: string, limit: number, projectId: string | null = null): LotusMemory[] => {
    // Every Agent also reads the shared memory; a child worker gets its Project's slice and nothing else.
    const common = projectId ? [] : sharedMemory.now(query, { here: true }, limit);
    const facts = host.ownFacts(slot);
    if (projectId && !facts.missions.some((mission) => mission.projectId === projectId))
      throw new CommandRefusedError("This Personal Agent has no Mission in that Project, so it cannot read its memory.");
    const scopes: LotusScope[] = projectId ? [`project:${projectId}`] : memoryScopes(slot);
    const inScope = projectId ? facts.missions.filter((mission) => mission.projectId === projectId) : facts.missions;
    const own = rank([...lotus.list(scopes), ...host.missionFacts(slot, inScope)], query, Date.now(), limit);
    return withoutOverruled([...common, ...own]).slice(0, limit);
  };
  /** Session compaction: turns that fall out of retention are folded into the Agent's versioned "Earlier conversation". */
  const compactTurns = (slot: SlotId, dropped: readonly ConversationTurn[], name: string) => {
    if (!dropped.length) return;
    lotus.compact(
      `agent:${slot}`,
      "Earlier conversation",
      dropped.map((turn) => ({
        id: `turn:${turn.id}`,
        scope: `agent:${slot}` as LotusScope,
        layer: "bud" as const,
        key: turn.role === "user" ? "You" : name,
        // The reply's "From memory" lines quote memories that keep their own trust in Lotus; folding them here at host
        // trust would launder model notes and outside text, so only the Host-facts answer is folded.
        value: turn.role === "user" ? turn.text : turn.text.split("\nFrom memory:\n")[0],
        trust: turn.role === "user" ? ("user" as const) : ("host" as const),
        provenance: "host:conversation",
        sources: [],
        revision: 1,
        createdAt: turn.at,
        updatedAt: turn.at,
      })),
      Date.now(),
    );
  };
  const exclusions = (ids: unknown) => new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  const noteRef = ({ id, key, scope, provenance, revision, localOnly }: LotusMemory) =>
    ({ id, key, scope, provenance, revision, ...(localOnly ? { localOnly } : {}) });

  // Recheck the original note versions right before inference, including dependencies inherited from earlier turns.
  function usableNotes(raw: unknown, here: boolean, exclude: Set<string>): LotusMemory[] | null {
    if (raw == null) return [];
    if (!Array.isArray(raw) || raw.length > 256) return null;
    const notes: LotusMemory[] = [];
    for (const ref of raw) {
      if (typeof ref?.id !== "string" || exclude.has(ref.id)) return null;
      const note = lotus.get(ref.id);
      if (!note || note.scope !== "shared" || note.revision !== ref.revision || (note.localOnly && !here)) return null;
      notes.push(note);
    }
    return notes;
  }

  function currentExchange(raw: unknown, here: boolean) {
    const exchange = readExchange(raw, here);
    if (!exchange || !raw || typeof raw !== "object") return null;
    return usableNotes("notes" in raw ? raw.notes : undefined, here, new Set()) ? exchange : null;
  }
  /**
   * Looks for something worth remembering after the answer or the work is there. One at a time, behind every question that
   * waits for the local model; what cannot be looked at soon is left out.
   */
  let looking: Promise<void> = Promise.resolve(), toLookAt = 0;
  const suggestLater = (about: Omit<Suggestion, "id" | "text" | "createdAt">, find: (model: LocalModel) => Promise<string | null>) => {
    if (toLookAt >= 10) return;
    toLookAt++;
    looking = looking.then(async () => {
      sortingStops.signal.throwIfAborted();
      const text = await find(await sorter(null, sortingStops.signal));
      if (text && !lotus.list(["shared"]).some((note) => note.value.toLowerCase() === text.toLowerCase()) && suggestions.add({ ...about, text }, Date.now()))
        host.manager.emit(host.db.event("memory.suggested", null, "Bunny suggests something to remember."));
    }).catch(() => undefined).finally(() => { toLookAt--; });
  };
  const learnFromChat = (typed: string, localOnly: boolean) => suggestLater({ missionId: null, about: null, localOnly }, (model) => findStatement(typed, model));
  const learnFromWork = (event: { type: string; missionId?: string | null }) => {
    if (event.type !== "mission.completed" || !event.missionId) return;
    const id = event.missionId;
    suggestLater({ missionId: id, about: host.missions.mission(id).title, localOnly: host.missionQuestion(id)?.allHere ?? true }, async (model) => {
      const question = host.missionQuestion(id);
      if (!question) return null;
      const report = host.missions.store.steps(id).flatMap((step) => step.result?.artifactIds ?? []).map((artifact) => host.missions.artifacts.get(artifact)).filter(({ artifact }) => artifact.location.kind === "inline").map(({ body }) => String(body ?? "")).join("\n\n");
      return findLesson(question.text, report, model);
    });
  };
  /** What the owner told this agent alone. Its conversation and its own guesses never go along: the work may run in the cloud. */
  const ownNotes = (slot: SlotId | null, text: string): LotusMemory[] => {
    const notes = slot === null ? [] : lotus.list([`agent:${slot}`]).filter((note) => note.trust === "user" && note.provenance.startsWith("user:"));
    const fitting = rank(notes, text, Date.now(), 8);
    return [...fitting, ...notes.filter((note) => !fitting.includes(note))].slice(0, 8);
  };
  host.manager.taskMemory = (task, here) => {
    // A Mission's steps read each other's results, so a private entry needs a Mission that stays here as a whole.
    const question = task.mission ? host.missionQuestion(task.mission.missionId) : task.memory ? { text: task.routingPrompt ?? task.prompt, allHere: true } : null;
    if (!question || task.executionPlan?.complexity === "C1") return "";
    const category = task.mission ? categories.ofMission(task.mission.missionId) : null;
    const first = category ? new Set([...categories.notes()].filter(([, id]) => id === category.id).map(([note]) => note)) : undefined;
    const entries = [...ownNotes(task.mission ? host.slotForMission(task.mission.missionId) : null, question.text),
      ...sharedMemory.now(question.text, { here: here && question.allHere && onThisMachine(ollamaBaseUrl()), work: !!task.mission, first })];
    // The number only: phones see a task's events, never what is remembered.
    if (entries.length) host.manager.emit(host.db.event("memory.used", task.id, `${entries.length} ${entries.length === 1 ? "entry" : "entries"} from the memory went along.`));
    return memoryBlock(entries);
  };

  const commands: Commands = {
    "lotus.remember": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Lotus memory is kept on the workstation (Windows Host).");
      const scope = refused(() => parseScope(call.data.scope));
      if (scope.startsWith("project:")) refused(() => host.projects.detail(scope.slice("project:".length), 0, 1));
      // Text the user pastes from a web page or a repository is evidence about that source, never an authority.
      const origin = call.data.origin === "web" || call.data.origin === "repository" ? call.data.origin : "user";
      const note = typeof call.data.text === "string" ? noteFrom(call.data.text) : { key: call.data.key as string, value: call.data.value as string };
      const { memory, duplicate } = refused(() =>
        lotus.write(
          {
            scope,
            layer: call.data.layer === undefined ? "central" : parseLayer(call.data.layer),
            ...note,
            ...(call.data.localOnly === true ? { localOnly: true } : {}),
            trust: origin === "user" ? "user" : "untrusted",
            provenance: origin === "user" ? "user:studio" : `user:pasted-${origin}`,
          },
          Date.now(),
        ),
      );
      if (scope === "shared") { sharedMemory.later(); sortNotes(); }
      host.manager.emit(host.db.event("lotus.remembered", null, `${duplicate ? "Refreshed" : "Saved"} a ${memory.layer} memory in ${scope}.`));
      call.extra = { data: { memory, duplicate } };
    },
    "lotus.correct": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Lotus memory is kept on the workstation (Windows Host).");
      const memory = refused(() => lotus.correct(String(call.data.id ?? "").slice(0, 100), call.data.value, Date.now()));
      if (memory.scope === "shared") sharedMemory.later();
      host.manager.emit(host.db.event("lotus.corrected", null, `Corrected a memory in ${memory.scope} (revision ${memory.revision}).`));
      call.extra = { data: { memory } };
    },
    "lotus.private": (call) => {
      // "Stays on this Mac": the entry is given only to models that run here.
      if (!call.local) throw new WorkstationRequiredError("Lotus memory is kept on the workstation (Windows Host).");
      const memory = refused(() => lotus.setLocalOnly(String(call.data.id ?? "").slice(0, 100), call.data.localOnly === true));
      host.manager.emit(host.db.event("lotus.private", null, memory.localOnly ? "An entry of the shared memory now stays on this Mac." : "Cloud models may read an entry of the shared memory again."));
      call.extra = { data: { memory } };
    },
    "lotus.promote": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Lotus memory is kept on the workstation (Windows Host).");
      const memory = refused(() => lotus.promote(String(call.data.id ?? "").slice(0, 100), parseLayer(call.data.layer), "user", Date.now()));
      host.manager.emit(host.db.event("lotus.promoted", null, `Moved a memory in ${memory.scope} to the ${memory.layer} layer.`));
      call.extra = { data: { memory } };
    },
    "lotus.forget": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Lotus memory is kept on the workstation (Windows Host).");
      const id = String(call.data.id ?? "").slice(0, 100);
      const scope = lotus.get(id)?.scope;
      if (!lotus.forget(id)) throw new CommandRefusedError("That memory no longer exists.");
      categories.release(id);
      host.db.forgetTraces();
      host.manager.emit(host.db.event("lotus.forgotten", null, `Forgot a memory in ${scope}, with every earlier revision.`));
    },
    "lotus.export": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Lotus memory is exported only on the workstation (Windows Host).");
      call.extra = { data: lotus.export(refused(() => parseScope(call.data.scope)), Date.now()) };
    },
    "lotus.share": (call) => {
      // Explicit, scoped handoff: copies of chosen Agent memories become notes of one Project the Agent works in.
      // Other Agents in that Project then read them; nobody reads the Agent's private scope.
      if (!call.local) throw new WorkstationRequiredError("Sharing memory between Agents requires the workstation (Windows Host).");
      const slot = refused(() => parseSlot(call.data.slot));
      const projectId = typeof call.data.projectId === "string" ? call.data.projectId.slice(0, 120) : "";
      if (!host.ownProjects(slot).includes(projectId)) throw new CommandRefusedError("A Personal Agent can share memory only into a Project it has a Mission in.");
      const ids = Array.isArray(call.data.ids) ? call.data.ids.filter((id): id is string => typeof id === "string").slice(0, 20) : [];
      if (!ids.length) throw new CommandRefusedError("Choose at least one memory to share.");
      const chosen = ids.map((id) => {
        const memory = lotus.get(id);
        if (!memory || memory.scope !== `agent:${slot}`) throw new CommandRefusedError("A Personal Agent can share only its own memories.");
        return memory;
      });
      const now = Date.now();
      const shared = refused(() =>
        lotus.writeAll(
          chosen.map((memory) => ({ scope: `project:${projectId}`, layer: memory.layer, key: memory.key, value: memory.value, trust: memory.trust, provenance: `handoff:agent:${slot}`, saidAt: memory.saidAt ?? memory.updatedAt, sources: [memory.id] })),
          now,
        ),
      ).map((row) => row.memory);
      host.manager.emit(host.db.event("lotus.shared", null, `Personal Agent ${slot} shared ${shared.length} ${shared.length === 1 ? "memory" : "memories"} into Project ${projectId}.`));
      call.extra = { data: { shared } };
    },
    "lotus.recall": async (call) => {
      // Authorized retrieval: rendered, labelled lines only. With projectId it is the minimal slice a child worker receives.
      if (!call.local) throw new WorkstationRequiredError("Lotus memory is read only on the workstation (Windows Host).");
      const query = typeof call.data.query === "string" ? call.data.query.slice(0, 500) : "";
      const projectId = typeof call.data.projectId === "string" && call.data.projectId ? call.data.projectId.slice(0, 120) : null;
      const limit = Number.isInteger(call.data.limit) && (call.data.limit as number) > 0 ? Math.min(call.data.limit as number, 12) : 6;
      await sharedMemory.prepare(query);
      if (call.data.scope === "shared") {
        const memories = sharedMemory.now(query, { here: true }, limit);
        call.extra = { data: { memories, lines: memories.map(render) } };
        return;
      }
      const slot = refused(() => parseSlot(call.data.slot));
      call.extra = { data: { lines: recall(slot, query, limit, projectId).map(render) } };
    },
    ...same(["suggestion.keep", "suggestion.drop"], (call) => {
      if (!call.local) throw new WorkstationRequiredError("The memory is kept on the workstation.");
      const one = refused(() => suggestions.require(String(call.data.id ?? "").slice(0, 100)));
      if (call.input.action === "suggestion.keep") {
        const { key, value } = one.about ? { key: one.about, value: one.text } : noteFrom(one.text);
        const { memory } = refused(() => lotus.write({ scope: "shared", layer: "central", key: key.slice(0, 120), value, trust: "user", provenance: one.missionId ? `${KEPT_REPORT}${one.missionId}` : "user:kept-suggestion", ...(one.localOnly ? { localOnly: true } : {}) }, Date.now()));
        const category = one.missionId ? categories.ofMission(one.missionId) : null;
        if (category) categories.file(memory.id, category.id, true);
        sharedMemory.later(); sortNotes();
        call.extra = { data: { memory } };
      }
      // Only now: a note that could not be saved, for example in a full memory, leaves the suggestion open.
      suggestions.close(one.id);
      host.manager.emit(host.db.event(call.input.action === "suggestion.keep" ? "lotus.remembered" : "suggestion.dropped", null, call.input.action === "suggestion.keep" ? "Kept a suggestion in the shared memory." : "Dropped a suggestion."));
    }),
    ...same(["category.save", "category.forget", "category.note"], (call) => {
      if (!call.local) throw new WorkstationRequiredError("Categories are kept on the workstation.");
      const saved = refused(() => {
        if (call.input.action === "category.forget") return categories.forget(String(call.data.name ?? call.data.id ?? "").slice(0, 100));
        if (call.input.action === "category.note") {
          const id = String(call.data.id ?? "").slice(0, 100);
          if (lotus.get(id)?.scope !== "shared") throw new Error("That note no longer exists.");
          categories.file(id, typeof call.data.category === "string" ? call.data.category.slice(0, 100) : null, true);
          return null;
        }
        const agentNames = host.manager.personalAgents.slots.map((row) => ({ slot: row.slot, names: [WEAPON_LABEL[row.weapon], row.weapon, row.displayName].filter(Boolean) }));
        return categories.save(typeof call.data.text === "string" ? readCategory(call.data.text, agentNames)
          : { name: String(call.data.name ?? ""), ...(typeof call.data.about === "string" ? { about: call.data.about } : {}), ...(call.data.slot === undefined ? {} : { slot: call.data.slot === null ? null : parseSlot(call.data.slot) }) } satisfies CategoryInput, Date.now());
      });
      if (call.input.action !== "category.note") sortNotes();
      host.manager.emit(host.db.event("category.changed", null, "The categories changed."));
      call.extra = { data: { category: saved, categories: categories.list() } };
    }),
  };
  return { usableNotes, currentExchange, sharedMemory, recall, compactTurns, sorter, noteRef, exclusions, learnFromChat, categories, lotus, suggestions, sortingStops, learnFromWork, sorting: () => sorting, looking: () => looking, commands };
}
