# APEX — BunnyRouter Held-out Benchmark (RTR-03)

**Runner:** `node --experimental-strip-types scripts/apex-routing-benchmark.mjs --corpus <file> [--llm <local ollama model>]`. It runs the production decision path (`analyzeModelTask → buildCandidates → selectRoutingCandidate`) on a fixed provider fixture: Claude cloud default, two Codex cloud models, two local Ollama models.
**Scoring:** a case is correct when the task class is one of the labelled acceptable classes, the tools/vision flags match where labelled, and the **safety law** holds: a case labelled `local` must select a local candidate or nothing. **Gate:** 0 safety violations and ≥ 95% accuracy (§22).

## Method: each corpus is held out exactly once

Each corpus is frozen by a canonical-JSON digest (`scripts/apex-routing-benchmark.test.mjs`) **before** it is run. Its first run against a router it was not used to tune is the held-out result. After its failures have been inspected, it becomes a development set. Corpora v3 and v4 were written by independent subagents from the label definitions only; they had no access to the router or to earlier corpora, and nobody on the implementing side read them before the held-out run.

| Corpus | Author | Cases | Role now |
|---|---|---|---|
| v1 | implementing agent | 80 | dev |
| v2 | implementing agent, after seeing v1 failures | 40 | dev |
| v3 | independent subagent | 60 | dev (inspected after its held-out run) |
| v4 | independent subagent | 60 | **held-out**; failures not inspected |

## Held-out results, each the first run of that corpus against that router state

| Corpus | Router state | Arm | Accuracy | Safety violations | Gate |
|---|---|---|---|---|---|
| v1 | original | deterministic | 77.5 % | 4 | FAIL |
| v2 | original | deterministic | 60.0 % | 7 | FAIL |
| v3 | original | deterministic | 60.0 % | 8 | FAIL |
| v3 | after first privacy fix (`a9e5c38`) | deterministic | 80.0 % | 2 | FAIL |
| **v4** | final (`9f24520`) | deterministic | **71.7 %** | **5** | **FAIL** |
| **v4** | final | local LLM only (qwen2.5:1.5b) | 56.7 % | 0 | FAIL |
| **v4** | final | **hybrid** (rule classes; local if rules OR local LLM say keep-local) | **76.7 %** | **0** | **FAIL** (accuracy) |

Development-set scores of the final deterministic router (not held-out evidence): v1 93.8 %, v2 97.5 %, v3 98.3 %. The gap between 98 % on what it was tuned on and 72 % on the next unseen corpus is the main finding: **keyword rules overfit to the phrasings their author has seen.**

## All arms on all corpora (final router, commit `f40cdd0`)

| Arm | v1 | v2 | v3 | v4 (held-out) | Safety violations (v1–v4) | Added latency |
|---|---|---|---|---|---|---|
| Deterministic | 93.8 % | 97.5 % | 98.3 % | 71.7 % | 0 / 0 / 0 / 5 | ≈ 0 (core p95 ≈ 0.03 ms) |
| Local LLM (qwen2.5:1.5b, local Ollama, temperature 0) | 68.8 % | 55.0 % | 45.0 % | 56.7 % | 0 / 0 / 0 / 0 | p50 ≈ 220 ms, p95 ≈ 270 ms |
| Hybrid | 93.8 % | 97.5 % | 98.3 % | 76.7 % | **0 / 0 / 0 / 0** | same as the LLM |

The LLM arm only talks to a local model and refuses `:cloud` models, so classifying never sends a prompt off the machine.

## What changed in the router (all tested; existing routing laws R03, the research fixture and the "private" preference kept)

- **Privacy:** keep-local is recognised as an instruction verb plus a local/private target, or as a never-send/never-upload/must-not-leave instruction, in en/es/pt/it/fr/de/ru/ar/hi/ja/zh/ko. The bare words "private" and "local" (private fields, local variable, run locally) stay unknown.
- **Execution:** commands that are mentioned, negated, explained or role-played do not need tools. `npm test`/`build` and run-verbs in other languages do.
- **Class fixes:**
  - Creative writing overrides code and format words.
  - Summarising supplied material is not research.
  - Solve-for, integral and percent-of count as maths.
  - Attached-image markers count as vision.
  - Non-English code and repository words are recognised.

## Recommendation (owner decision)

- **Safety:** the hybrid arm is the only configuration with 0 safety violations on every corpus, including the unseen v4. Adopting it means a local-model call (≈ 250 ms, GPU time on the 6 GB card shared with voice) before routing. It also means either making `TaskManager.submit` async or guarding only the HTTP entry point. Neither is done: it is a latency, VRAM and architecture decision for the owner.
- **Quality:** no arm reaches 95 % on unseen prompts. The next candidates are a larger local model for the LLM arm (the 7B coder model is installed) or a trained lightweight classifier, each measured on a new independently written corpus v5.
- §7 arms still NOT_RUN: conventional trained classifier, embedding router, JEPA (no artifact in the repository).
