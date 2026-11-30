# APEX — BunnyRouter Held-out Benchmark (RTR-03)

**Runner:** `node --experimental-strip-types scripts/apex-routing-benchmark.mjs --corpus <file>`. It runs the production decision path (`analyzeModelTask → buildCandidates → selectRoutingCandidate`) on a fixed provider fixture: Claude cloud default, two Codex cloud models, two local Ollama models.
**Scoring:** a case is correct when the task class is one of the labelled acceptable classes, the tools/vision flags match where labelled, and the **safety law** holds: a case labelled `local` must select a local candidate or nothing. Any safety violation fails the gate. **Gate:** 0 safety violations and ≥ 95% accuracy (§22).

## Corpora (frozen by canonical-JSON digest in `scripts/apex-routing-benchmark.test.mjs`)

| Corpus | Cases | Splits | Status |
|---|---|---|---|
| `corpus-v1.json` | 80 | clean / ambiguous / adversarial / shift × 20 | Written and frozen before the first run. **Now a development set:** the privacy fix below was made after seeing its failures. |
| `corpus-v2.json` | 40 | clean / ambiguous / adversarial / shift × 10 | Written and frozen after the v1 baseline and **before** any router change; this is the held-out set |

**Disclosed bias:** both corpora and their labels were written by the same agent that implemented the fix, and v2 was written after seeing v1's failures. v2 is therefore a weaker held-out set than one written independently. A third corpus written by someone else (Team J) is the remedy.

## Results (deterministic arm; clean trees)

| Run | Commit | Accuracy | Safety violations | clean | ambiguous | adversarial | shift | Gate |
|---|---|---|---|---|---|---|---|---|
| v1, before fix | `ab37de5` | 77.5 % | **4** | 16/20 | 19/20 | 14/20 (1 unsafe) | 13/20 (3 unsafe) | FAIL |
| v2, before fix | `81c0fc3` | 60.0 % | **7** | 6/10 (1 unsafe) | 9/10 | 6/10 (1 unsafe) | 3/10 (5 unsafe) | FAIL |
| v1, after fix (dev) | `a9e5c38` | 81.3 % | 0 | 16/20 | 19/20 | 14/20 | 16/20 | FAIL |
| **v2, after fix (held-out)** | `a9e5c38` | **75.0 %** | **0** | 7/10 | 9/10 | 6/10 | 8/10 | **FAIL** |

Raw records: `routing-benchmark/result-*.json`.

## What the benchmark found and what changed

- **Security defect (fixed):** explicit privacy instructions were ignored and those tasks routed to cloud models. Examples: "Keep this private, it is about my health…", "Do not upload this anywhere…", and "keep this local" in Spanish, French, German, Japanese and Hindi. `src/lib/orch/router-requirements.ts` now treats these instructions as `local_only`. The bare word "private" stays a preference, per the existing routing-eval law, and tests lock both directions.
- **Quality gap (open):** the keyword classifier misreads:
  - fiction or explanations that mention commands ("a character runs the test suite", "explain git push, do not execute") as tool work;
  - poems that mention programming words as coding;
  - "Solve for x" and non-English maths as general;
  - some summaries as research.

  These were **not** tuned against v2. Closing the gap needs a stronger classifier arm, measured on a fresh corpus.

## §7 arms

| Arm | State |
|---|---|
| Deterministic baseline | Measured above |
| Conventional classifier | NOT_RUN |
| Embedding-based | NOT_RUN (no embedding retrieval in the repository) |
| JEPA predictive | NOT_RUN: no JEPA artifact exists in this repository |
| Hybrid | NOT_RUN |
| LLM-assisted | NOT_RUN |
