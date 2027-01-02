import type { IncomingMessage, ServerResponse } from "node:http";
import { localModelRunner, ollamaBaseUrl, ollamaGenerate } from "../../orch/model-gateway.server.ts";
import { attachmentRoom, COMPOSER_COMMANDS, type ComposerMode, keepChatFile, prepareComposerPrompt } from "../composer.server.ts";
import { CodedRefusal, WorkstationRequiredError } from "../device-authority.server.ts";
import { body, boundedJson, historyRoom, json } from "../http-io.server.ts";
import { LongChat, SUMMARIZE, type Summarize } from "../long-chat.server.ts";
import { CHAT_IDLE_MS, idleAbort, leastThinking, localContextTokens, localModelProblem, repeats, runsOnThisMachine, selectOllamaModel } from "../ollama-local.server.ts";
import { seesPictures } from "../model-thinking.server.ts";
import { personalAgentName } from "../personal-agent-context.ts";
import { chooseCategory, decideNeed, decisionFromWords, leansOnChat } from "../request-need.server.ts";
import { revisionLimit } from "../revision-limit.ts";
import { withMemory } from "../shared-memory.server.ts";
import type { Commands, Host } from "./host.server.ts";

/** Chat: what a message needs, the answer of a local model, and what the composer offers. */
export function chatFeature(host: Host) {

  // Keep a length-constrained draft private until checked. Normal chat still streams
  // immediately. A retry uses the same selected model, permitted history and deadline.
  type ChatAnswer = {
    model?: string; message?: { content?: string; thinking?: string }; load_duration?: number;
    prompt_eval_count?: number; eval_count?: number;
  };
  async function completeChat(input: {
    base: string; model: string; think: boolean | string; context: number | null; signal: AbortSignal;
    system: string; history: {role: string; content: string}[]; question: string;
    mode: ComposerMode; here: boolean; again?: boolean; revision: ReturnType<typeof revisionLimit>;
  }) {
    let draft = "", feedback = "", promptTokens = 0, outputTokens = 0;
    const attempts = input.revision && input.here ? 4 : 1;
    let nearest: { count: number; answer: ChatAnswer } | undefined;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const extra = input.revision ? "\n\n" + input.revision.instruction : "";
      const messages = [{ role: "system", content: input.system }, ...input.history,
        { role: "user", content: input.question + extra }];
      // A correction must see the actual draft, but never crowd the original out of context.
      if (draft && messages.reduce((n, m) => n + m.content.length, draft.length + feedback.length) < (input.context ?? 2048)) {
        messages.push({role: "assistant", content: draft}, {role:"user", content: feedback + " Return only the corrected text."});
      } else if (feedback) {
        messages.at(-1)!.content += " " + feedback;
      }
      const response = await ollamaGenerate({
        base: input.base, path: "/api/chat", cls: "interactive", signal: input.signal, count: (read, written) => host.tokenUse.add("chat", read, written),
        body: {
          model: input.model, stream: false, think: input.think,
          options: { temperature: input.revision ? (attempt || input.again ? 0.5 : 0) : input.mode === "plan" ? 0.25 : 0.35, ...(input.context ? { num_ctx: input.context } : {}) },
          messages,
        },
      }).catch((error: unknown) => {
        if (nearest && !input.signal.aborted) return null; // Stop still stops; only a lost connection leaves the short answer
        throw error;
      });
      if (!response) break;
      if (!response.ok && nearest) break; // a later correction failed: the earlier short answer still stands
      if (!response.ok) throw new CodedRefusal("INFERENCE_FAILED", localModelProblem(await response.text().catch(() => "")) ?? `Local model returned HTTP ${response.status}.`, 502);
      const payload = await (boundedJson(response) as Promise<ChatAnswer & { done?: boolean; done_reason?: string; error?: string }>).catch((error: unknown) => {
        if (nearest && !input.signal.aborted) return null; // the connection broke while the correction was read
        throw error;
      });
      if (!payload || (payload.error && nearest)) break;
      if (payload.error) throw new CodedRefusal("INFERENCE_FAILED", localModelProblem(payload.error) ?? payload.error, 502);
      if (payload.done === false) payload.done_reason = "length"; // broken off in the middle
      promptTokens += payload.prompt_eval_count ?? 0;
      outputTokens += payload.eval_count ?? 0;
      const problem = input.revision?.problem(payload.message?.content ?? "");
      if (!input.revision) {
        const said = (payload.message?.content ?? "").trim();
        if (!said) throw new CodedRefusal("INFERENCE_FAILED", "The model gave no answer. Try again, or choose another model.", 502);
        // In the text itself: every app that shows the answer then shows that it is not whole.
        if (payload.done_reason === "length") payload.message = { ...payload.message, content: `${said}\n\n(The answer was cut off here.)` };
      }
      if (!problem && (!input.revision || payload.done_reason !== "length")) {
        return { ...payload, prompt_eval_count: promptTokens, eval_count: outputTokens };
      }
      draft = payload.message?.content ?? "";
      const trimmed = payload.done_reason === "length" ? undefined : input.revision?.withoutFiller?.(draft);
      if (trimmed) return { ...payload, message: { ...payload.message, content: trimmed }, prompt_eval_count: promptTokens, eval_count: outputTokens };
      const short = payload.done_reason === "length" ? undefined : input.revision?.shortfall?.(draft);
      if (short && short.count > (nearest?.count ?? 0)) {
        nearest = { count: short.count, answer: { ...payload, message: { ...payload.message, content: `${short.text}\n\n${short.note}` } } };
      }
      feedback = problem ?? "Finish the revision without truncation.";
    }
    if (nearest) return { ...nearest.answer, prompt_eval_count: promptTokens, eval_count: outputTokens };
    throw new CodedRefusal("INFERENCE_FAILED", "Bunny could not produce a complete revision within the requested limits. Try a longer word limit.", 502);
  }

  const longChat = new LongChat<NonNullable<ReturnType<typeof host.usableNotes>>[number]>();
  /** The model that answers also shortens: it is loaded, and has read the beginning already. */
  const shorten = (at: { base: string; model: string; context: number | null; system: string; signal: AbortSignal; begins?: () => void }): Summarize => async (messages) => {
    at.begins?.();
    const { think, thinks } = await leastThinking(at.base, at.model, at.signal);
    try {
      const response = await ollamaGenerate({
        base: at.base, path: "/api/chat", cls: "interactive", signal: at.signal, timeoutMs: 120_000, count: (read, written) => host.tokenUse.add("chat", read, written),
        body: {
          model: at.model, stream: false, think, options: { temperature: 0.2, num_predict: thinks ? 3_000 : 1_200, ...(at.context ? { num_ctx: at.context } : {}) },
          messages: [{ role: "system", content: at.system }, ...messages, { role: "user", content: SUMMARIZE }],
        },
      });
      if (!response.ok) return null;
      const answer = await boundedJson(response) as ChatAnswer, text = answer.message?.content ?? "";
      return repeats(text) ? null : text;
    } catch { at.signal.throwIfAborted(); return null; } // the oldest messages are left out instead
  };
  async function chatHistory(raw: unknown, here: boolean, exclude: Set<string>, room: number, owner: boolean, summarize: Summarize) {
    const rows = (Array.isArray(raw) ? raw : []).slice(-2_000).flatMap(row => {
      if (typeof row?.content !== "string" || !row.content.trim() || (row.private && !here)) return [];
      if (!owner && row.notes != null) return [];
      const notes = host.usableNotes(row.notes, here, exclude);
      if (!notes) return [];
      return [{ role: row.role === "assistant" ? "assistant" as const : "user" as const, content: String(row.content), private: row.private === true, notes }];
    });
    const { messages, rows: kept, summarized } = await longChat.view(rows, room, summarize);
    const inherited = new Map(kept.flatMap(row => row.notes).map(note => [note.id, host.noteRef(note)]));
    return {
      messages, summarized,
      historyMemory: [...inherited.values()],
      privateContext: kept.some(row => row.private || row.notes.some(note => note.localOnly)),
    };
  }
  /** An answer in the chat, line by line as the local model writes it. */
  const stream = async (call: { req: IncomingMessage; res: ServerResponse; local: boolean }) => {
    if (!call.local) return json(call.res, { error: "Streaming chat requires workstation access." }, 403);
    const input = await body(call.req);
    const rawText = typeof input.input === "string" ? input.input : typeof input.prompt === "string" ? input.prompt : "";
    if (!rawText.trim()) return json(call.res, { error: "Message cannot be empty." }, 400);
    const rawMode = typeof input.mode === "string" ? input.mode.toLowerCase() : "ask";
    const mode: ComposerMode = rawMode === "plan" || rawMode === "build" || rawMode === "skydive" ? rawMode : "ask";
    const projects = host.db.projects().map((p) => ({ id: p.id, name: p.name, path: p.path }));
    const prepare = (model: { context: number | null; sees: boolean }) => prepareComposerPrompt({
      room: attachmentRoom(model.context),
      pictures: model.sees,
      input: rawText,
      mode,
      projectId: typeof input.projectId === "string" ? input.projectId : null,
      extraRefs: Array.isArray(input.attachments) ? input.attachments.filter((x): x is string => typeof x === "string") : [],
      acceptanceCriteria: Array.isArray(input.acceptanceCriteria) ? input.acceptanceCriteria.filter((x): x is string => typeof x === "string") : [],
      verifyCommand: typeof input.verifyCommand === "string" ? input.verifyCommand : null,
      projects,
      skyDrive: host.skyDrive,
    });

    call.res.writeHead(200, {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    call.res.flushHeaders();
    const emitLine = (obj: Record<string, unknown>) => {
      if (!call.res.destroyed && !call.res.writableEnded) call.res.write(`${JSON.stringify(obj)}\n`);
    };

    const ollamaBase = ollamaBaseUrl();
    const requestedModel = typeof input.model === "string" && input.model.trim() && input.model !== "auto" ? input.model.trim() : null;
    const thinkEnabled = input.think === true;
    const exclude = host.exclusions(input.excludedMemoryIds);

    const controller = new AbortController();
    const idle = idleAbort(host.options.chatIdleMs ?? CHAT_IDLE_MS);
    call.res.once("close", () => { idle.clear(); controller.abort(); });
    const startedAt = Date.now();
    try {
      const { model: chosenModel, refusal } = await selectOllamaModel({ base: ollamaBase, requested: requestedModel, localOnly: input.localOnly === true, signal: controller.signal });
      if (!chosenModel) {
        emitLine({ type: "fallback", reason: refusal ?? "No local Ollama model available." });
        call.res.end();
        return;
      }
      const speakerPersona = typeof input.speakerPersona === "string" ? input.speakerPersona.trim().slice(0, 1200) : "";
      const wishes = typeof input.instructions === "string" ? input.instructions.trim().slice(0, 4_000) : "";
      const selectedAt = Date.now();
      const [here, context, { think, show }, sees, preparationMs] = await Promise.all([
        runsOnThisMachine(ollamaBase, chosenModel, controller.signal),
        localContextTokens(ollamaBase, chosenModel, controller.signal),
        host.thinking.forAnswer(ollamaBase, chosenModel, thinkEnabled, controller.signal),
        seesPictures(ollamaBase, chosenModel, controller.signal),
        host.sharedMemory.prepare(rawText).then(() => Date.now() - selectedAt),
      ]);
      const prepared = prepare({ context, sees });
      const images = prepared.attachments.flatMap((a) => a.image ? [a.image] : []);
      const runner = localModelRunner(ollamaBase, chosenModel, images.length ? { images } : {});
      const finalSystemPrompt = [prepared.systemPrompt, speakerPersona, wishes && `The owner's instructions for this chat:\n${wishes}`].filter(Boolean).join("\n\n");
      const rankingAt = Date.now();
      const remembered = host.sharedMemory.now(rawText, { here, exclude });
      const retrievalMs = preparationMs + Date.now() - rankingAt;
      const question = withMemory(remembered, prepared.enrichedPrompt);
      const history = await chatHistory(input.history, here, exclude, historyRoom(context, finalSystemPrompt.length + question.length), true, shorten({
        base: ollamaBase, model: chosenModel, context, system: finalSystemPrompt, signal: controller.signal,
        begins: () => { idle.clear(); emitLine({ type: "shortening" }); },
      }));
      emitLine({
        type: "meta",
        memory: remembered.map(host.noteRef),
        historyMemory: history.historyMemory,
        privateContext: history.privateContext,
        mode: prepared.mode,
        slashCommand: prepared.slashCommand,
        model: chosenModel,
        provider: runner,
        think: show,
        summarized: history.summarized,
        attachments: prepared.attachments.map((a) => ({
          ref: a.ref,
          kind: a.kind,
          label: a.label,
          lines: a.lines,
          bytes: a.bytes,
          truncated: a.truncated,
          picture: !!a.image,
          ok: a.ok,
          error: a.error,
        })),
      });
      const providerAt = Date.now();
      let firstTokenAt: number | null = null;
      let loadMs: number | null = null;
      idle.touch();
      const revision = prepared.mode === "ask" && !prepared.attachments.length ? revisionLimit(rawText, history.messages) : undefined;
      if (revision) {
        const answer = await completeChat({
          base: ollamaBase, model: chosenModel, think, context, system: finalSystemPrompt,
          history: history.messages, question, mode: prepared.mode, here, again: input.again === true, revision,
          signal: AbortSignal.any([controller.signal, idle.signal]),
        });
        const visible = Date.now();
        if (show && answer.message?.thinking) emitLine({type:"thinking", delta:answer.message.thinking});
        emitLine({ type: "delta", delta: answer.message!.content!.trim() });
        emitLine({
          type: "done", model: answer.model ?? chosenModel, provider: runner,
          timing: { selectionMs: selectedAt - startedAt, retrievalMs,
            loadMs: answer.load_duration == null ? null : answer.load_duration / 1e6,
            providerWaitMs: visible - providerAt, firstTokenMs: visible - startedAt },
          durationMs: visible - startedAt, inputTokens: answer.prompt_eval_count, outputTokens: answer.eval_count,
        });
        call.res.end();
        host.learnFromChat(rawText, input.localOnly === true);
        return;
      }
      idle.clear(); // waiting in the queue is not the model being silent; it starts again with this request's turn
      const chatRes = await ollamaGenerate({
        base: ollamaBase, path: "/api/chat", cls: "interactive", started: idle.touch, count: (read, written) => host.tokenUse.add("chat", read, written),
        body: {
          model: chosenModel,
          stream: true,
          think,
          // Asked again, the model has to be freer, or it writes the same answer.
          options: { temperature: input.again === true ? 0.8 : prepared.mode === "plan" ? 0.25 : 0.35, ...(context ? { num_ctx: context } : {}) },
          messages: [
            { role: "system", content: finalSystemPrompt },
            ...history.messages,
            { role: "user", content: question, ...(images.length ? { images } : {}) },
          ],
        },
        signal: AbortSignal.any([controller.signal, idle.signal]),
      });
      if (!chatRes.ok || !chatRes.body) {
        emitLine({ type: "fallback", reason: localModelProblem(await chatRes.text().catch(() => "")) ?? `${runner === "bunny-engine" ? "Bunny Engine" : "Ollama"} returned HTTP ${chatRes.status}` });
        call.res.end();
        return;
      }
      const reader = chatRes.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let inputTokens = 0, cachedTokens = 0;
      let outputTokens = 0;
      let finalModel = chosenModel;
      // Only an answer with a real end is a finished one; a broken-off one says so instead of `done`.
      let finished = false, broken: string | null = null, said = "", looked = 0;
      const consume = (line: string) => {
        if (!line.trim()) return;
        try {
          const part = JSON.parse(line) as {
            model?: string;
            message?: { content?: string; thinking?: string };
            done?: boolean;
            done_reason?: string;
            load_duration?: number;
            prompt_eval_count?: number;
            prompt_eval_cached_count?: number;
            eval_count?: number;
            error?: string;
          };
          if (part.error) {
            broken ??= localModelProblem(part.error) ?? part.error;
            return;
          }
          if (part.model) finalModel = part.model;
          if (part.message?.content) firstTokenAt ??= Date.now();
          if (typeof part.load_duration === "number") loadMs = part.load_duration / 1e6;
          if (part.message?.thinking && show) emitLine({ type: "thinking", delta: part.message.thinking });
          if (part.message?.content) {
            said += part.message.content;
            emitLine({ type: "delta", delta: part.message.content });
          }
          if (part.done) {
            finished = true;
            if (part.done_reason === "length") broken ??= "The answer reached the length limit of the model and breaks off here.";
            inputTokens = part.prompt_eval_count ?? 0;
            cachedTokens = part.prompt_eval_cached_count ?? 0;
            outputTokens = part.eval_count ?? 0;
          }
        } catch {
          // Ignore malformed partial frame
        }
      };
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          idle.touch();
          buf += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            consume(buf.slice(0, nl));
            buf = buf.slice(nl + 1);
          }
          if (said.length - looked >= 400) {
            looked = said.length;
            if (repeats(said)) broken ??= "The model kept repeating itself, so Bunny stopped it.";
          }
          if (buf.length > 500_000 || said.length > 4_000_000) broken ??= "The model's answer was far too long and was stopped.";
          if (broken) break; // leaving closes the connection, which stops the model
        }
        buf += decoder.decode();
        if (!broken) consume(buf);
      } finally {
        await reader.cancel().catch(() => {});
      }
      if (!finished) broken ??= "The model stopped in the middle of the answer.";
      if (!said.trim()) broken ??= "The model gave no answer. Try again, or choose another model.";
      if (broken) {
        emitLine({ type: "error", error: broken });
        call.res.end();
        host.learnFromChat(rawText, input.localOnly === true);
        return;
      }
      emitLine({
        type: "done",
        model: finalModel,
        provider: runner,
        timing: {
          selectionMs: selectedAt - startedAt, retrievalMs, loadMs,
          providerWaitMs: firstTokenAt === null ? null : firstTokenAt - providerAt,
          firstTokenMs: firstTokenAt === null ? null : firstTokenAt - startedAt,
        },
        durationMs: Date.now() - startedAt,
        inputTokens,
        cachedTokens,
        outputTokens,
      });
      call.res.end();
      host.learnFromChat(rawText, input.localOnly === true);
    } catch (err) {
      if (!controller.signal.aborted) {
        emitLine({ type: "error", error: err instanceof Error ? err.message : "Streaming chat failed." });
      }
      if (!call.res.writableEnded) call.res.end();
    }
    return;
  };

  const commands: Commands = {
    "composer.catalog": (call) => {
      const projects = host.db.projects().map((p) => ({ id: p.id, name: p.name, path: call.local ? p.path : "" }));
      let skyDriveFiles: string[] = [];
      try {
        const rootList = call.drive.list("");
        skyDriveFiles = rootList.entries
          .filter((e) => e.kind === "file")
          .map((e) => e.path);
        for (const dir of rootList.entries.filter((e) => e.kind === "folder").slice(0, 6)) {
          try {
            const sub = call.drive.list(dir.path);
            for (const item of sub.entries.filter((e) => e.kind === "file").slice(0, 8)) {
              skyDriveFiles.push(item.path);
            }
          } catch {
            // Ignore unreadable subfolder
          }
        }
      } catch {
        skyDriveFiles = [];
      }
      call.extra = {
        data: {
          commands: COMPOSER_COMMANDS,
          projects,
          skyDriveFiles: skyDriveFiles.slice(0, 40),
        },
      };
    },
    "chat.decide": async (call) => {
      if (!call.local) throw new WorkstationRequiredError("Deciding what a request needs requires workstation access.");
      const input = typeof call.data.input === "string" ? call.data.input.trim() : "";
      if (!input) throw new CodedRefusal("INVALID_INPUT", "Message cannot be empty.", 400);
      // The model that would answer decides, when it runs here: it is loaded anyway. Otherwise the usual local one. Never a cloud model.
      const wanted = typeof call.data.model === "string" ? call.data.model.trim() : "";
      const stopped = new AbortController();
      call.res.once("close", () => stopped.abort());
      const classificationAt = Date.now();
      const before = host.currentExchange(call.data.before, true);
      let decision = decisionFromWords(input, before);
      if (!decision) {
        const chosen = wanted && (await runsOnThisMachine(ollamaBaseUrl(), wanted, stopped.signal)) ? wanted : null;
        decision = await decideNeed({ text: input, before, ...(await host.sorter(chosen, stopped.signal, "interactive")) });
      }
      call.extra = { data: decision, timing: { classificationMs: Date.now() - classificationAt } };
    },
    "composer.file": (call) => {
      if (!call.local) throw new WorkstationRequiredError("Dropping files into the chat requires workstation access.");
      call.extra = { data: keepChatFile(host.skyDrive, { name: call.data.name, content: call.data.content, encoding: call.data.encoding }, call.actor) };
    },
    "composer.prepare": async (call) => {
      const rawText = typeof call.data.input === "string" ? call.data.input : "";
      const rawMode = typeof call.data.mode === "string" ? call.data.mode.toLowerCase() : "ask";
      const mode: ComposerMode = rawMode === "plan" || rawMode === "build" || rawMode === "skydive" ? rawMode : "ask";
      const projects = call.local ? host.db.projects().map((p) => ({ id: p.id, name: p.name, path: p.path })) : [];
      const prepared = prepareComposerPrompt({
        input: rawText,
        mode,
        projectId: typeof call.data.projectId === "string" ? call.data.projectId : null,
        extraRefs: Array.isArray(call.data.attachments) ? call.data.attachments.filter((x): x is string => typeof x === "string") : [],
        acceptanceCriteria: Array.isArray(call.data.acceptanceCriteria) ? call.data.acceptanceCriteria.filter((x): x is string => typeof x === "string") : [],
        verifyCommand: typeof call.data.verifyCommand === "string" ? call.data.verifyCommand : null,
        before: call.data.useBefore === true || leansOnChat(rawText) ? host.currentExchange(call.data.before, call.data.localOnly === true) : null,
        projects,
        skyDrive: call.drive,
      });
      // The category is found on this computer, so it may read the chat that only sometimes goes along with the work.
      const list = call.local && prepared.mode === "build" ? host.categories.list() : [];
      const chosen = list.length ? await chooseCategory({ text: prepared.cleanPrompt, before: host.currentExchange(call.data.before, true), categories: list, ...(await host.sorter(null, AbortSignal.timeout(30_000))) }).catch(() => null) : null;
      const found = list.find((row) => row.id === chosen), owner = found?.slot ? host.manager.personalAgents.slots.find((row) => row.slot === found.slot) : undefined;
      const category = found ? { id: found.id, name: found.name, slot: found.slot, agent: owner ? personalAgentName(owner.weapon, owner.displayName) : null } : null;
      call.extra = {
        data: {
          ...prepared,
          category,
          attachments: prepared.attachments.map(({ content: _omit, ...meta }) => meta),
        },
      };
      if (call.local && prepared.mode === "build") host.learnFromChat(rawText, call.data.localOnly === true);
    },
    "chat.respond": async (call) => {
      const rawText = typeof call.data.input === "string" ? call.data.input : typeof call.data.prompt === "string" ? call.data.prompt : "";
      if (!rawText.trim()) throw new CodedRefusal("INVALID_INPUT", "Enter a message to send.", 400);
      const rawMode = typeof call.data.mode === "string" ? call.data.mode.toLowerCase() : "ask";
      const mode: ComposerMode = rawMode === "plan" || rawMode === "build" || rawMode === "skydive" ? rawMode : "ask";
      const projects = call.local ? host.db.projects().map((p) => ({ id: p.id, name: p.name, path: p.path })) : [];
      const prepared = prepareComposerPrompt({
        input: rawText,
        mode,
        projectId: typeof call.data.projectId === "string" ? call.data.projectId : null,
        extraRefs: Array.isArray(call.data.attachments) ? call.data.attachments.filter((x): x is string => typeof x === "string") : [],
        acceptanceCriteria: Array.isArray(call.data.acceptanceCriteria) ? call.data.acceptanceCriteria.filter((x): x is string => typeof x === "string") : [],
        verifyCommand: typeof call.data.verifyCommand === "string" ? call.data.verifyCommand : null,
        projects,
        skyDrive: call.drive,
      });
      const ollamaBase = ollamaBaseUrl();
      const requestedModel = typeof call.data.model === "string" && call.data.model.trim() && call.data.model !== "auto" ? call.data.model.trim() : null;
      const thinkEnabled = call.data.think === true;
      const exclude = host.exclusions(call.data.excludedMemoryIds);
      const startedAt = Date.now();
      // A paired phone only ever reaches models on this computer (deviceMayLaunch), whatever it asks for.
      const { model: chosenModel, refusal } = await selectOllamaModel({ base: ollamaBase, requested: requestedModel, localOnly: !call.local || call.data.localOnly === true, signal: AbortSignal.timeout(180_000) });
      if (refusal) throw new CodedRefusal("LOCAL_ONLY", refusal, 409);
      if (!chosenModel) throw new CodedRefusal("MODEL_UNAVAILABLE", "No local Ollama model is available.", 503);
      const context = await localContextTokens(ollamaBase, chosenModel, AbortSignal.timeout(10_000));
      const here = await runsOnThisMachine(ollamaBase, chosenModel, AbortSignal.timeout(10_000));
      const remembered = call.local ? await host.sharedMemory.find(rawText, { here, exclude }) : [];
      const question = withMemory(remembered, prepared.enrichedPrompt);
      const signal = AbortSignal.timeout(180_000);
      const history = await chatHistory(call.data.history, here, exclude, historyRoom(context, prepared.systemPrompt.length + question.length), call.local, shorten({ base: ollamaBase, model: chosenModel, context, system: prepared.systemPrompt, signal }));
      const { think, show } = await host.thinking.forAnswer(ollamaBase, chosenModel, thinkEnabled, signal);
      const payload = await completeChat({
        base: ollamaBase, model: chosenModel, context, mode: prepared.mode,
        think, system: prepared.systemPrompt, history: history.messages, question, here, signal,
        revision: prepared.mode === "ask" && !prepared.attachments.length ? revisionLimit(rawText, history.messages) : undefined,
      });
      call.extra = {
        data: {
          content: (payload.message?.content ?? "").trim(),
          thinking: show ? (payload.message?.thinking ?? "").trim() : "",
          model: payload.model ?? chosenModel,
          provider: "ollama",
          mode: prepared.mode,
          slashCommand: prepared.slashCommand,
          durationMs: Date.now() - startedAt,
          inputTokens: payload.prompt_eval_count ?? 0,
          outputTokens: payload.eval_count ?? 0,
          attachments: prepared.attachments.map(({ content: _omit, ...meta }) => meta),
          taskBrief: prepared.taskBrief,
        },
      };
      if (call.local) host.learnFromChat(rawText, call.data.localOnly === true);
    },
  };
  return { stream, commands };
}
