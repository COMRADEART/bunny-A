# Bunny Engine, part 1: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A native engine that answers Bunny's local requests for one chosen model, off by default, measured against Ollama.

**Architecture:** `bunny-engine` is a C++ program linked to a pinned llama.cpp. The Host starts it as a child and speaks JSON lines over stdin/stdout. `model-gateway.server.ts` routes a request to it or to Ollama, and turns its events into the same Response form Ollama gives.

**Tech Stack:** C++17, CMake, llama.cpp v1.3.0, TypeScript on Node, `node:test`.

**Spec:** `docs/superpowers/specs/2027-01-01-bunny-engine-design.md`

## Global Constraints

- llama.cpp pin: tag `v1.3.0`, commit `f1abd29bce8675f9c57a8d970e8a520b37f87b2a`. Source is fetched by hash, never committed.
- macOS arm64 only. Elsewhere, and when the program is not built, everything behaves exactly as today.
- No network port in the engine. Off unless the model is named in `BUNNY_ENGINE_MODELS` (comma separated, default empty).
- Requests with pictures, and all embeddings, always go to Ollama.
- Saved work: folder mode 0700, files 0600, 8 GB in total, 24 hours.
- Never load a model while a Goal runs. Check `ollama ps`, `goals.runs` and `memory_pressure` first. Tests use the tiny model or a fake engine.
- Do not touch the installed Host or `~/projects/bunny-A`. Use `BUNNY_HOST_DATA_DIRECTORY` in a scratch folder.
- New tests are added by name to the scripts in `package.json`. No CI workflow changes without the owner's yes.

## Review Focus

1. The owner presses Stop while a long text is still being read: it stops within one batch, and the next request works (Task 3).
2. The engine dies in the middle of an answer: the chat gets a clear error, not a silent or cut answer shown as complete (Task 4).
3. Umlauts or emoji split over two tokens: no broken characters in the stream (Task 3).
4. A conversation longer than its place: a clear error that names the limit, never a silently shortened text (Task 3).
5. Saved work from another model file, another llama.cpp or a half-written file: ignored and deleted, never loaded (Task 5).

---

### Task 1: Pinned build

**Files:** Create `native/engine/llama-pin.json`, `native/engine/CMakeLists.txt`, `native/engine/main.cpp`, `scripts/build-engine.mjs`, `scripts/build-engine.test.mjs`. Modify `package.json` (`build:engine`), `.gitignore` (`native/engine/vendor/`, `native/engine/build/`), `scripts/third-party-notices.mjs` and `THIRD_PARTY_NOTICES.md` (llama.cpp, MIT).

**Interfaces:** Produces `buildEngine(root?: string): { binary: string; llamaCommit: string; sourceSha256: string; binarySha256: string }`; binary at `native/engine/build/bunny-engine`; `bunny-engine --version` prints `{"engine":1,"llama":"<commit>"}`.

- [ ] Write tests: a source archive whose SHA-256 differs from the pin throws `/does not match the pin/` and leaves nothing in `vendor/`; on a platform other than darwin-arm64 it throws `/only for Macs with Apple chips/`.
- [ ] Run `node --test scripts/build-engine.test.mjs`. Expected: FAIL, module not found.
- [ ] Implement. Download the commit's archive from GitHub once, record its SHA-256 in the pin, verify on every build. Link `llama` and its common library statically; switch off llama.cpp's tests, tools, examples and server; embed the Metal source so that no Metal toolchain is needed (it is not installed here). Check option names in the pinned `CMakeLists.txt`.
- [ ] Run the test, `npm run build:engine`, then the binary with `--version`. Expected: PASS, and the pinned commit.
- [ ] Commit.

### Task 2: Places and order, without a model

**Files:** Create `native/engine/scheduler.h`, `native/engine/scheduler.cpp`, `native/engine/tests/scheduler_test.cpp`. Modify `native/engine/CMakeLists.txt`.

**Interfaces:** Produces
```cpp
enum class Cls { interactive, background };
struct Request { std::string id; Cls cls; std::vector<int32_t> tokens; };
struct Placement { int slot; size_t reuse; };            // reuse = tokens already read
struct Work { int slot; size_t count; };                 // tokens of this slot in the next batch
class Scheduler {
 public:
  Scheduler(int slots, size_t batch);                    // the last slot is kept for interactive
  std::optional<Placement> place(const Request&);        // nullopt: wait
  std::vector<Work> next_batch() const;
  void advanced(int slot, size_t count);
  void finished(int slot, std::vector<int32_t> kept);    // the conversation stays for reuse
};
```

- [ ] Write tests: with slots holding `{1,2,3,4}` and `{1,2,9}`, a request `{1,2,3,4,5}` is placed in the first with `reuse == 4`; an identical request `{1,2,3,4}` gives `reuse == 3` (one token must be read to get an answer); with 3 slots, two background requests fill up and a third waits while an interactive one is placed; `next_batch` gives every answering slot its 1 token first, then interactive reading, then background reading, never more than `batch` in total; without a match the slot unused longest is taken.
- [ ] Run `ctest --test-dir native/engine/build --output-on-failure`. Expected: FAIL.
- [ ] Implement, rerun. Expected: PASS. Commit.

### Task 3: Answers

**Files:** Create `native/engine/protocol.h`, `native/engine/protocol.cpp`, `native/engine/runner.h`, `native/engine/runner.cpp`, `native/engine/tests/engine.test.mjs`, `native/engine/tests/tiny-model.json` (address and SHA-256 of a test model of about 1 MB, `stories260K.gguf` from the `ggml-org` account). Modify `native/engine/main.cpp`.

**Interfaces:** Consumes `Scheduler`. Produces the protocol, one JSON object per line:

| In | Out |
|---|---|
| `{"op":"load","model","path","ctx","slots","cacheDir","digest"}` | `{"event":"loaded","model","slots","ctx"}` |
| `{"op":"generate","id","cls","kind":"chat"\|"generate","body"}` with Ollama's body | `{"event":"part","id","data"}`, where `data` is one line as Ollama sends it; the last has `done`, `done_reason`, `prompt_eval_count`, `eval_count` and the durations in nanoseconds |
| `{"op":"cancel","id"}` | `{"event":"cancelled","id"}` |
| `{"op":"unload"}` / `{"op":"status"}` | `{"event":"unloaded"}` / `{"event":"status","model","running","reused"}` |
| anything wrong | `{"event":"error","id"?,"code","message"}`, codes `BAD_REQUEST`, `TOO_LONG`, `LOAD_FAILED`, `NO_MEMORY` |

- [ ] Write tests against the tiny model: an answer streams and ends with `done:true` and `eval_count <= num_predict`; temperature 0 twice gives the same text; cancel while reading 4,000 tokens gives `cancelled` within 2 s and the next request answers; three requests at once give the same texts as one after another at temperature 0; a text longer than the place gives `TOO_LONG` with both numbers; the second request with the same beginning reports fewer newly read tokens in `status.reused`; a broken line gives `BAD_REQUEST` and the program goes on; closing stdin ends it with code 0.
- [ ] Write C++ tests: the bytes of `ä` and `🐰` handed over one by one come out only as whole characters; `format` with a schema produces a grammar; `think:false` sets `enable_thinking` to false; a level such as `"minimal"` arrives as `reasoning_effort`.
- [ ] Run both. Expected: FAIL.
- [ ] Implement. One thread reads lines, one owns the model; stop flags are checked between batches (the library's abort callback works only on the CPU). Use the pinned `common_chat_templates_apply` and `common_chat_parse` for templates, tools and thinking, and `common_sampler` for choosing tokens. Shorten a place with `llama_memory_seq_rm`; when it returns false, clear the place and read again. stdout carries the protocol only, llama.cpp's log goes to stderr.
- [ ] Rerun. Expected: PASS. Commit.

### Task 4: Bunny uses it

**Files:** Create `src/lib/orch/engine-process.server.ts`, `src/lib/orch/engine-models.server.ts`, `src/lib/orch/engine.test.ts`, `src/lib/orch/fake-engine.fixture.mjs`. Modify `src/lib/orch/model-gateway.server.ts`, `src/lib/bunny-host/http.server.ts` (stop with the Host), `package.json`.

**Interfaces:** Produces
```ts
// engine-models.server.ts
export function engineFile(model: string, root?: string): { path: string; digest: string; size: number } | null; // null: not GGUF, or has a projector only Ollama can use
export function engineTakes(model: string, body: object): boolean; // named in BUNNY_ENGINE_MODELS, built, file found, no images
// engine-process.server.ts
export class EngineProcess {
  constructor(options: { binary: string; cacheDir: string; freeMemory(): Promise<number>; idleMs?: number });
  generate(request: { id: string; model: string; cls: InferenceClass; kind: "chat" | "generate"; body: object; signal: AbortSignal }): Promise<Response>;
  slots(): number;
  close(): Promise<void>;
}
```

- [ ] Write tests with the fake engine: with `BUNNY_ENGINE_MODELS` empty nothing is started and Ollama gets the request; a named model is answered by the engine, with token counts reaching `count`; `stream:false` gives one JSON object; a body with `images` goes to Ollama; the engine dies mid-answer, then the stream fails with "The model stopped unexpectedly. Try again." and the next request starts a new one; an aborted request sends `cancel` and gives its place back; free memory below file size × 1.15 + 1 GB gives status 503 and "Not enough free memory for this model. Close other apps or wait until other work is done." with no load sent; a model name with `..` gives `null`; closing the Host leaves no child process.
- [ ] Run `node --experimental-strip-types --import ./scripts/quality/offline-ollama.mjs --test src/lib/orch/engine.test.ts`. Expected: FAIL.
- [ ] Implement. In `ollamaGenerate` the queue stays in front. For the engine, skip `openForSeveral` and `lookForRoom` and call `localInference.prove(key, slots - 1)`, because the number is known. Free memory on a Mac comes from `memory_pressure`, not `os.freemem()`. Before loading, unload an Ollama model only when Bunny's queue has nothing running there and `/api/ps` shows it was Bunny's last one; otherwise answer 503. Close the model after 5 minutes without work. Another model waits until running answers are done.
- [ ] Rerun, then `npm run typecheck`, `npm run lint`, `node --test scripts/import-boundaries.test.mjs`. Expected: PASS. Commit.

### Task 5: Work survives a restart

**Files:** Create `native/engine/disk_cache.h`, `native/engine/disk_cache.cpp`, `native/engine/tests/disk_cache_test.cpp`. Modify `native/engine/runner.cpp`, `native/engine/tests/engine.test.mjs`, and, if its test fails, `src/lib/bunny-host/mac-sandbox.server.ts` with its test.

**Interfaces:** Produces
```cpp
struct Saved { std::filesystem::path file; std::vector<int32_t> tokens; };
class DiskCache {
 public:
  DiskCache(std::filesystem::path dir, std::string key, uint64_t max_bytes, std::chrono::hours max_age);
  std::optional<Saved> best(const std::vector<int32_t>& tokens, size_t at_least);
  std::filesystem::path begin(const std::vector<int32_t>& tokens); // temporary name
  void commit(const std::filesystem::path&);                       // rename, then make room
  void sweep();
};
```
`key` is the file digest, the llama.cpp commit and the size of a place.

- [ ] Write tests: another key, a damaged file and a leftover temporary file are never returned and are deleted by `sweep`; above 8 GB (test with a small limit) the one unused longest goes first; files are 0600 and the folder 0700; an entry older than 24 hours goes.
- [ ] Write an engine test: read a long text, `unload`, start a new process, ask the same text again: `reused` covers all but the last batch and the answer at temperature 0 is the same.
- [ ] Write a sandbox test: a sandboxed program cannot read the cache folder.
- [ ] Run. Expected: FAIL for the cache. Implement with `llama_state_seq_save_file` and `llama_state_seq_load_file`, only for conversations of 2,048 tokens or more, when a model is closed or the engine ends. Rerun. Expected: PASS. Commit.

### Task 6: Measurement and the owner's decision

**Files:** Create `tools/bench/engine-compare.ts`, `tools/bench/engine-compare.test.ts`, `docs/superpowers/specs/2027-01-01-bunny-engine-measurement.md`. Modify `package.json`, `CHANGELOG.md`.

**Interfaces:** Produces `verdict(rows: { name: string; ollama: number; engine: number; higherIsBetter: boolean }[], quality: { ollama: number; engine: number }): "pass" | "fail"`.

- [ ] Write tests: 5 % slower in one row passes, 6 % fails; one fewer correct answer than Ollama fails.
- [ ] Run, implement, rerun. Expected: FAIL, then PASS.
- [ ] Ask the owner for a time when no Goal runs. The model takes about 19 GB.
- [ ] Measure `qwen3:30b-a3b` from the same file, one engine in memory at a time, two rounds: the four rows of `2026-12-31-vllm-measurement.md` (1 and 4 short questions, 1 and 4 about a long file), time to the first word, a scripted Goal of six files, the same after a restart, peak memory. Quality: the 60 frozen tasks in `tools/bench/live-benchmark.server.ts`, temperature 0.
- [ ] Write down every number, also bad ones, and what was not measured.
- [ ] Run `npm test`, `npm run typecheck`, `npm run lint`. Commit. Give the owner the table and ask whether part 2 starts. Merging and pushing are separate questions.
