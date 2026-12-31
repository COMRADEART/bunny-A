# Models page (part 1: Ollama) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner finds, downloads and deletes local models in Settings → Models and sees which ones fit this computer.

**Architecture:** A pure file decides names, suggestions and fit. A store class asks the registries for sizes and runs one Ollama download at a time through the model gateway. A feature adds the commands and the snapshot; a SwiftUI card shows them.

**Tech Stack:** Node 24+ TypeScript (strip types), `node:test`, SwiftUI. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-31-models-page-design.md`

## Global Constraints
- Only `src/lib/orch/model-gateway.server.ts` talks to Ollama, and only to `localOllamaUrl()`.
- Outside requests only to `registry.ollama.ai` and `huggingface.co`, only after an action of the owner.
- `need = size × 1.15 + 1 GB`; disk needs `size + 10 GB`; 50 % and 75 % of the memory.
- Verdict texts: "Runs well", "Tight", "Too big", "Not enough disk".
- Paired devices: no command, nothing in their snapshot.

## Review Focus
- The connection breaks halfway: the card says so and "Continue" goes on from there (Task 2).
- Ollama is not running, or too old for the model: the owner reads which of the two (Task 2).
- The Host restarts during a download: it shows as stopped and does not go on by itself (Task 2).
- A pasted web address, capital letters or spaces as a name: accepted or refused in words (Task 1).
- Deleting the model a goal is using: refused (Task 3).

### Task 1: Names, suggestions and fit
**Files:** Create `src/lib/bunny-host/model-store.ts`, `src/lib/bunny-host/model-store.test.ts`; add the test to `package.json`.
**Produces:** `type Fit = "well" | "tight" | "big" | "disk"`; `interface Computer { memory: number; diskFree: number; graphics: number | null }`; `fitOf(size: number, computer: Computer, installed?: boolean): Fit`; `modelName(raw: string): string | null` (canonical `name:tag`, `user/name:tag` or `hf.co/owner/repo:QUANT`); `manifestUrl(name: string): string`; `SUGGESTED: readonly { name: string; kind: "chat" | "coding" | "vision" | "search"; about: string }[]`; `quantsOf(files: string[]): string[]`.
- [ ] Tests: 32 GB Mac: 6.6 GB well, 18 GB tight, 65 GB big; 12 GB free disk: 6.6 GB "disk", but not when installed; 6 GB card and 32 GB memory: 3.3 GB well, 6.6 GB tight. Names: `qwen3.5` → `qwen3.5:latest`; `https://huggingface.co/Qwen/Qwen3-8B-GGUF` → `hf.co/Qwen/Qwen3-8B-GGUF:latest`; `x:cloud`, `../x`, `http://evil/x`, empty → null.
- [ ] Run, see it fail; implement; run, pass; commit.

### Task 2: The store
**Files:** Modify `src/lib/orch/model-gateway.server.ts`; create `src/lib/bunny-host/model-store.server.ts`, `src/lib/bunny-host/model-store-download.test.ts`.
**Consumes:** Task 1. **Produces:** gateway `ollamaPull(base, model, signal): Promise<Response>`, `ollamaDelete(base, model, signal): Promise<Response>`; `class ModelStore { snapshot(); open(): Promise<void>; search(words: string): Promise<void>; download(raw: string, anyway?: boolean): Promise<void>; stop(name: string): void; remove(name: string): Promise<void>; close(): Promise<void> }`; a download is `{ name, status: "waiting" | "running" | "stopped" | "failed" | "done", got, size, reason }`.
- [ ] Tests with a fake Ollama and fake registries: progress adds up the parts; two downloads run one after the other; stop, then continue; a broken connection → "failed" with words; restart → "stopped"; not running; needs a newer Ollama; unknown model; too big only with `anyway`; no disk → refused before a request to Ollama; search shows sizes and models that need a licence.
- [ ] Run, fail; implement; pass; commit.

### Task 3: Commands and snapshot
**Files:** Create `src/lib/bunny-host/features/model-store.server.ts`, `src/lib/bunny-host/model-store-host.test.ts`; modify `http.server.ts`, `contracts.ts`, `device-authority.server.ts`, `error-reports.server.ts`.
**Produces:** commands `models.open {}`, `models.search {words}`, `models.download {name, anyway?}`, `models.stop {name}`, `models.delete {name, confirmed: true}`; `state.modelStore`.
- [ ] Tests on a real Host: each command; delete without `confirmed` refused; delete while a goal, round or model test runs refused; a paired phone is refused and sees no `modelStore`.
- [ ] Run, fail; implement; pass; commit.

### Task 4: The Mac page
**Files:** Create `native/macos/BunnyA/ModelStore.swift`; modify `build.sh`, `HostClient.swift`, `Screens.swift` (`ModelsScreen`), `UITests/Test.swift`, `docs/GUIDE.md`.
- [ ] A card at the top of Settings → Models: this computer, running downloads, tabs Installed / Chat / Coding / Vision / Search / Hugging Face. UI test: words of the verdicts, progress words, the size is shown before Download.
- [ ] Build, UI tests; one real download and delete of a small model in a disposable Host; full suite; commit.
