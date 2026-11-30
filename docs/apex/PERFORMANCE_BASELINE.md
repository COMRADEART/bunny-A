# APEX — Performance Baseline (PRF-01)

**Harness:** `node --experimental-strip-types scripts/apex-perf.mjs`, which defines every measured number (method, corpus, warm-up).
**Commit measured:** `9b7939c` (clean tree), 2026-11-30. **Machine:** Intel Core Ultra 9 185H, 22 logical cores, 32 GB, Windows 11, Node v26.13.1. This is the §13 reference machine; the GPU and NPU were not exercised.
**Record:** [perf/perf-2026-11-30-9b7939c.json](perf/perf-2026-11-30-9b7939c.json). Two more runs on the same commit produced the second and third values below; their JSON stayed in a scratch folder.

## Results (three runs, same commit)

| Metric | Run 1 | Run 2 | Run 3 | §22 target | Gate |
|---|---|---|---|---|---|
| Routing decision core p95 | 0.032 ms | 0.019 ms | 0.023 ms | < 50 ms (warm decision) | **PASS (core scope)**, see scope note |
| Lotus retrieval p95 (5,760-memory storage-limit corpus) | 10.0 ms | 9.9 ms | 10.7 ms | < 100 ms | **PASS** |
| Host cold start to `/health` 200 | 1,252 ms | 1,176 ms | 1,210 ms | none set for the Host | recorded |
| Host tree idle CPU (30 s window after 15 s settle), % of machine | 0.005 % | 0.016 % | 0.007 % | < 1 % | **PASS (Host only)** |
| Host tree idle CPU, % of one core | 0.10 % | n/a | n/a | n/a | recorded |
| Host tree working set | 119 MB | 119 MB | 120 MB | < 250 MB Host + desktop | see desktop rows |

## Desktop client (`scripts/apex-live-notch.ps1`, Debug build, disposable Host, 2026-11-30)

| Metric | Runs (clean build of the fullscreen fix) | §22 target | Gate |
|---|---|---|---|
| BunnyA.exe cold start to main window | 479 ms, 392 ms (earlier runs: 500, 580, 415 ms) | < 2 s | **PASS** |
| Desktop idle CPU (30 s after 15 s settle), % of machine | 0.019 %, 0.012 % | < 1 % | **PASS** |
| Desktop working set / private | 235 / 175 MB, 232 / 172 MB (first-ever run: 318 / 239 MB) | n/a | recorded |
| **Host + desktop working set** | **≈ 346–349 MB** (Host 113–114 MB + desktop 232–235 MB) | < 250 MB | **FAIL** |

The memory target fails by about 100 MB. A Release build measures the same (234–235 MB working set, 171 MB private, 2 runs), so this is not Debug overhead. GC settings (`GCgen0size`, non-concurrent GC, `GCConserveMemory`) change nothing, so the managed heap is not the driver.

**Bottleneck (§22: target infeasible as specified).** An **empty** WPF window built with the same SDK and roll-forward runtime measures **154–168 MB working set / 113–118 MB private** on this machine. Host (≈ 114 MB) plus an empty WPF window is already ≈ 270 MB, above 250 MB before any Bunny UI exists; BunnyA adds ≈ 70 MB on top of the empty-window floor. Remediation options, none taken:
1. Reduce the Node Host footprint (≈ 114 MB, of which the Node runtime itself is a large share).
2. Replace the always-on WPF process with a lighter notch surface (Win32/composition) and load the full workstation window on demand.
3. Change the target to private bytes or exclude shared framework pages. That is an owner decision: §22 forbids silently redefining a metric.

## Scope notes (what these numbers do not cover)

- **Routing:** this measures the pure decision path TaskManager runs (`analyzeModelTask → buildCandidates → selectRoutingCandidate`) on a fixture of 3 providers and 8 candidates. It excludes capability/usage snapshot reads, the connection gate and HTTP. An end-to-end "submit → routed" latency through the Host API is **NOT_RUN**.
- **Host idle:** a fresh, empty disposable data directory with no paired devices, missions or provider sessions. The tree held only `node` and `conhost`. A populated owner state may differ.
- **Lotus:** a synthetic seeded vocabulary corpus, sized to Lotus's own per-scope storage limits across 9 scopes. This is a latency measurement, not a relevance measurement.

## Not measured yet (NOT_RUN)

UI interaction p95 · rendering frame times · model startup, TTFT, tokens/s · GPU/NPU utilisation · voice response and interruption latency (needs the attended audio path) · battery, thermal, network · 72 h stability · crash recovery time.
