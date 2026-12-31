import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { canonical as canonicalPath, within as withinPath } from "../../bunny-missions/paths.server.ts";
import type { OrchTask } from "../../orch/types.ts";
import { WorkstationRequiredError } from "../device-authority.server.ts";
import { refused } from "../http-io.server.ts";
import { cleanFocus, critiquePrompt, critiqueRoutingPrompt, polishInstruction, revisePrompt, reviseRoutingPrompt, settleCritique } from "../ui-studio-polish.ts";
import { UiStudioStore } from "../ui-studio.server.ts";
import { checkSaveTarget, cleanTitle, createPrompt, refinePrompt, type SettledVersion, settleVersion, UI_STUDIO_LIMITS, type UiDesign, type UiVersion } from "../ui-studio.ts";
import { type Commands, type Host, same } from "./host.server.ts";

/** UI Studio: a page from a description, and its versions. */
export function uiStudioFeature(host: Host) {
  // UI Studio (OpenUI-style generator): presentation data plus ordinary tool-free Host tasks; workstation only.
  const uiStudioStore = new UiStudioStore(host.db);
  const UI_RESTARTED = "the Host restarted before this finished";
  const UI_TERMINAL = new Set(["completed", "failed", "stopped"]);
  const uiFailed = (problems: string[]): SettledVersion => ({ state: "failed", html: null, htmlSha256: null, problems, rawReply: null, provider: null, model: null });
  const settleUi = (versionId: string, taskId: string, prefix: string[] = []) => {
    let task: OrchTask | null = null;
    try { task = host.manager.db.get(taskId); } catch { task = null; }
    const result = task ? settleVersion({ state: task.state, output: task.output, error: task.error, provider: task.provider, model: task.model }) : uiFailed([UI_RESTARTED]);
    const saved = uiStudioStore.settle(versionId, prefix.length && result.state === "failed" ? { ...result, problems: [...prefix, ...result.problems] } : result, Date.now());
    if (saved) host.manager.emit(host.db.event("ui_studio.version", taskId, `UI Studio version ${saved.n} is ${saved.state}.`));
  };
  /** Settling never stops the Host: an unreadable result fails the version instead (closed database: next boot settles it). */
  const settleUiSafely = (versionId: string, taskId: string, prefix: string[] = []) => {
    try {
      settleUi(versionId, taskId, prefix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_INVALID_STATE") return;
      console.warn(`UI Studio could not settle version ${versionId}: ${error instanceof Error ? error.message : String(error)}`);
      try { uiStudioStore.settle(versionId, uiFailed([...prefix, "Bunny could not read the result of this generation."]), Date.now()); } catch { /* the next boot pass retries */ }
    }
  };
  const watchUiTask = (versionId: string, taskId: string) => {
    // "done" is announced before the manager saves the terminal record; settle on the next tick.
    const off = host.manager.onTaskOutput(taskId, (event) => { if ("done" in event) { off(); setImmediate(() => settleUiSafely(versionId, taskId)); } });
  };
  /** One ordinary tool-free, read-scope task; the design's project is never the task's project. */
  const submitUiTask = (prompt: string, routingPrompt: string, localOnly: boolean): string =>
    host.manager.submit({ prompt, routingPrompt, mode: "balanced", override: "auto", constraints: { localOnly }, executionScope: { access: "read" } }).id;
  /** Submits one generation and settles the version when it ends. */
  const submitUi = (version: UiVersion, prompt: string, routingPrompt: string, localOnly: boolean): UiVersion => {
    try {
      const task = { id: submitUiTask(prompt, routingPrompt, localOnly) };
      uiStudioStore.linkTask(version.id, task.id);
      if (UI_TERMINAL.has(host.manager.db.get(task.id).state)) settleUiSafely(version.id, task.id);
      else watchUiTask(version.id, task.id);
    } catch (error) {
      uiStudioStore.settle(version.id, uiFailed([error instanceof Error ? error.message : "The Host could not start this generation."]), Date.now());
    }
    return uiStudioStore.version(version.id)!;
  };
  // Polish (spec 2026-12-01): critique task → findings → revise task → the normal generation settle.
  /** A finished critique: stop if the design went away, settle the version, or submit the revise step. */
  const settleCritiqueStep = (versionId: string, taskId: string, prefix: string[] = []) => {
    const version = uiStudioStore.version(versionId);
    const design = version ? uiStudioStore.design(version.designId) : null;
    if (!version || !design || version.state !== "generating" || version.stage !== "critique") return;
    let task: OrchTask | null = null;
    try { task = host.manager.db.get(taskId); } catch { task = null; }
    const outcome = task ? settleCritique({ state: task.state, output: task.output, error: task.error, provider: task.provider, model: task.model }) : { kind: "settled" as const, result: uiFailed([UI_RESTARTED]), findings: null };
    if (outcome.kind === "settled") {
      const result = prefix.length && outcome.result.state === "failed" ? { ...outcome.result, problems: [...prefix, ...outcome.result.problems] } : outcome.result;
      const saved = uiStudioStore.settle(versionId, result, Date.now(), outcome.findings ?? undefined);
      if (saved) host.manager.emit(host.db.event("ui_studio.version", taskId, `UI Studio version ${saved.n} is ${saved.state}.`));
      return;
    }
    const base = version.baseVersionId ? uiStudioStore.version(version.baseVersionId) : null;
    if (!base?.html) { uiStudioStore.settle(versionId, uiFailed(["The version being polished is no longer available."]), Date.now(), outcome.findings); return; }
    if (!uiStudioStore.beginRevise(versionId, outcome.findings, Date.now())) return;
    try {
      // The design's local-only switch as it is now, not as it was when the polish started.
      const reviseId = submitUiTask(revisePrompt(base.html, outcome.findings), reviseRoutingPrompt(design.title), design.localOnly);
      uiStudioStore.linkTask(versionId, reviseId);
      if (UI_TERMINAL.has(host.manager.db.get(reviseId).state)) settleUiSafely(versionId, reviseId);
      else watchUiTask(versionId, reviseId);
    } catch (error) {
      uiStudioStore.settle(versionId, uiFailed([error instanceof Error ? error.message : "The Host could not start the revision."]), Date.now());
    }
  };
  /** Like settleUiSafely: a critique that cannot be read fails the version and never stops the Host. */
  const settleCritiqueSafely = (versionId: string, taskId: string, prefix: string[] = []) => {
    try {
      settleCritiqueStep(versionId, taskId, prefix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_INVALID_STATE") return;
      console.warn(`UI Studio could not settle the review for ${versionId}: ${error instanceof Error ? error.message : String(error)}`);
      try { uiStudioStore.settle(versionId, uiFailed([...prefix, "Bunny could not read the result of this review."]), Date.now()); } catch { /* the next boot pass retries */ }
    }
  };
  const watchCritique = (versionId: string, taskId: string) => {
    const off = host.manager.onTaskOutput(taskId, (event) => { if ("done" in event) { off(); setImmediate(() => settleCritiqueSafely(versionId, taskId)); } });
  };
  const startPolish = (design: UiDesign, base: UiVersion, focus: string | null): UiVersion => {
    const version = uiStudioStore.addVersion(design.id, { instruction: polishInstruction(focus), baseVersionId: base.id, kind: "polish", focus }, Date.now());
    try {
      const critiqueId = submitUiTask(critiquePrompt(base.html ?? "", focus), critiqueRoutingPrompt(design.title), design.localOnly);
      uiStudioStore.linkCritiqueTask(version.id, critiqueId);
      if (UI_TERMINAL.has(host.manager.db.get(critiqueId).state)) settleCritiqueSafely(version.id, critiqueId);
      else watchCritique(version.id, critiqueId);
    } catch (error) {
      uiStudioStore.settle(version.id, uiFailed([error instanceof Error ? error.message : "The Host could not start this review."]), Date.now());
    }
    return uiStudioStore.version(version.id)!;
  };
  const uiText = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const uiInstruction = (value: unknown, empty: string) => {
    const text = uiText(value);
    if (!text) throw new Error(empty);
    if (text.length > UI_STUDIO_LIMITS.instruction) throw new Error(`Keep it under ${UI_STUDIO_LIMITS.instruction} characters.`);
    return text;
  };
  const uiDesign = (id: unknown) => {
    const found = uiStudioStore.design(uiText(id).slice(0, 100));
    if (!found) throw new Error("That design no longer exists.");
    return found;
  };
  const uiVersion = (id: unknown) => {
    const found = uiStudioStore.version(uiText(id).slice(0, 100));
    if (!found) throw new Error("That version no longer exists.");
    return found;
  };
  function uiStudioCommand(action: string, data: Record<string, unknown>): unknown {
    switch (action) {
      case "ui.design.create": {
        const prompt = uiInstruction(data.prompt, "Describe the UI you want.");
        const projectId = uiText(data.projectId).slice(0, 200) || null;
        if (projectId) host.projects.registry.get(projectId);
        const design = uiStudioStore.createDesign({ title: cleanTitle(data.title, prompt), projectId, localOnly: data.localOnly === true }, Date.now());
        const version = submitUi(uiStudioStore.addVersion(design.id, { instruction: prompt, baseVersionId: null }, Date.now()), createPrompt(prompt), prompt, design.localOnly);
        return { design: uiStudioStore.design(design.id), version };
      }
      case "ui.design.refine": {
        const design = uiDesign(data.designId);
        const base = uiVersion(data.fromVersion);
        if (base.designId !== design.id || base.state !== "ready" || !base.html) throw new Error("Refine starts from a ready version of this design.");
        if (new TextEncoder().encode(base.html).length > UI_STUDIO_LIMITS.refineBaseBytes) throw new Error("This page is too large to refine reliably; start a new design or refine an earlier, smaller version");
        const instruction = uiInstruction(data.instruction, "Say what to change.");
        return { version: submitUi(uiStudioStore.addVersion(design.id, { instruction, baseVersionId: base.id }, Date.now()), refinePrompt(base.html, instruction), instruction, design.localOnly) };
      }
      case "ui.version.retry": {
        const previous = uiVersion(data.versionId);
        if (previous.state !== "rejected" && previous.state !== "failed") throw new Error("Only a rejected or failed version can be tried again.");
        const design = uiDesign(previous.designId);
        const base = previous.baseVersionId ? uiStudioStore.version(previous.baseVersionId) : null;
        if (previous.kind === "polish") {
          if (!base || base.state !== "ready" || !base.html) throw new Error("The version being polished is no longer available.");
          if (uiStudioStore.polishRunning(design.id)) throw new Error("A polish is already running for this design.");
          return { version: startPolish(design, base, previous.focus) };
        }
        if (previous.baseVersionId && (!base || base.state !== "ready" || !base.html)) throw new Error("The version this one refined is no longer available.");
        const prompt = base?.html ? refinePrompt(base.html, previous.instruction) : createPrompt(previous.instruction);
        return { version: submitUi(uiStudioStore.addVersion(design.id, { instruction: previous.instruction, baseVersionId: previous.baseVersionId }, Date.now()), prompt, previous.instruction, design.localOnly) };
      }
      case "ui.version.polish": {
        const base = uiVersion(data.versionId);
        const design = uiDesign(base.designId);
        if (base.state !== "ready" || !base.html) throw new Error("Polish starts from a ready version of this design.");
        if (new TextEncoder().encode(base.html).length > UI_STUDIO_LIMITS.refineBaseBytes) throw new Error("This page is too large to polish reliably; polish an earlier, smaller version.");
        if (uiStudioStore.polishRunning(design.id)) throw new Error("A polish is already running for this design.");
        return { version: startPolish(design, base, cleanFocus(data.focus)) };
      }
      case "ui.design.rename":
        return { design: uiStudioStore.rename(uiDesign(data.designId).id, uiText(data.title), Date.now()) };
      case "ui.design.delete":
        uiStudioStore.deleteDesign(uiDesign(data.designId).id);
        return { deleted: true };
      case "ui.design.set_local_only": {
        const design = uiDesign(data.designId);
        const localOnly = data.localOnly === true;
        if (design.localOnly && !localOnly && data.confirmed !== true) throw new Error("Later versions of this design may be sent to cloud models. Confirm to turn local-only off.");
        return { design: uiStudioStore.setLocalOnly(design.id, localOnly, Date.now()) };
      }
      case "ui.version.get":
        return { version: uiVersion(data.versionId) };
      case "ui.version.save": {
        const version = uiVersion(data.versionId);
        if (version.state !== "ready" || !version.html) throw new Error("Only a ready version can be saved.");
        const target = checkSaveTarget(typeof data.relativePath === "string" ? data.relativePath : "");
        if (!target.ok) throw new Error(target.reason);
        const project = host.projects.registry.forExecution(uiText(data.projectId).slice(0, 200));
        const root = canonicalPath(project.path);
        const full = resolve(root, target.path);
        if (!withinPath(root, full)) throw new Error("The path must stay inside the project folder.");
        mkdirSync(dirname(full), { recursive: true });
        if (!withinPath(root, canonicalPath(dirname(full)))) throw new Error("The path must stay inside the project folder.");
        try {
          writeFileSync(full, version.html, { flag: data.overwrite === true ? "w" : "wx" });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("A file already exists there; choose Overwrite to replace it.");
          throw error;
        }
        host.manager.emit(host.db.event("ui_studio.saved", null, `UI Studio saved version ${version.n} to ${target.path} in project ${project.name} (sha256 ${version.htmlSha256?.slice(0, 12)}).`));
        return { path: target.path, sha256: version.htmlSha256 };
      }
      default:
        throw new Error("Unknown UI Studio action.");
    }
  }
  /** Settles generations that ended while the Host was down, and watches the ones still pending again. */
  const resumeUiStudio = () => {
    for (const version of uiStudioStore.generating()) {
      if (version.stage === "critique") {
        let critiqueTask: OrchTask | null = null;
        try { critiqueTask = version.critiqueTaskId ? host.manager.db.get(version.critiqueTaskId) : null; } catch { critiqueTask = null; }
        if (!critiqueTask) uiStudioStore.settle(version.id, uiFailed([UI_RESTARTED]), Date.now());
        else if (UI_TERMINAL.has(critiqueTask.state)) settleCritiqueSafely(version.id, critiqueTask.id, [UI_RESTARTED]);
        else watchCritique(version.id, critiqueTask.id);
        continue;
      }
      let task: OrchTask | null = null;
      try { task = version.taskId ? host.manager.db.get(version.taskId) : null; } catch { task = null; }
      if (!task) uiStudioStore.settle(version.id, uiFailed([UI_RESTARTED]), Date.now());
      else if (UI_TERMINAL.has(task.state)) settleUiSafely(version.id, task.id, [UI_RESTARTED]);
      else watchUiTask(version.id, task.id);
    }
  };

  const commands: Commands = {
    ...same(["ui.design.create", "ui.design.refine", "ui.version.retry", "ui.version.polish", "ui.design.rename", "ui.design.delete", "ui.design.set_local_only", "ui.version.get", "ui.version.save"], (call) => {
      if (!call.local) throw new WorkstationRequiredError("UI Studio is used on the workstation (Windows Host).");
      const action = call.action;
      call.extra = { data: refused(() => uiStudioCommand(action, call.data)) as never };
    }),
  };
  return { uiStudioStore, resumeUiStudio, commands };
}
