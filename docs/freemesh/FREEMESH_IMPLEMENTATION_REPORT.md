# BunnyRouter FreeMesh — implementation report

Date: 2026-12-02 · Branch: `feat/freemesh` (from `origin/main` 89827d6) · Not committed, not pushed.

## Verdict: PARTIAL — not production-ready

- **Implemented and tested:** the Host engine, AUTO_FREE routing, the zero-cost gate, the persistent quota ledger, and status views on web, Windows and Android.
- **Real local-runtime smoke test: PASS.**
- **Real cloud-provider smoke tests: BLOCKED.** No authorized free-tier credentials were provided.
- Production readiness is **not** declared. Every cloud result below comes from mocked provider responses.

## Architecture decisions

1. **No second router.** `auto_free` is a new value of the existing routing priority (`fairness.ts` `ROUTING_PRIORITIES`), next to `local_only`.
   - It only narrows eligibility.
   - `routing.server.ts` `buildCandidates` adds one hard exclusion: every non-local candidate must pass a `zeroCost` gate.
   - Scoring, selection, recovery bounds, the circuit breaker, learning signals and decision records stay the existing ones.
2. **One new execution adapter, `freemesh`** (`freemesh.server.ts`), registered like the MA4 OpenRouter adapter.
   - Model ids look like `groq/openai/gpt-oss-120b` or `local/<runtime>/<model>`.
   - `connections.ts` maps each vendor prefix to its own account, so the existing `evaluateDispatch` gate binds one exact account. Cross-vendor stickiness, device refusal and revocation are all unchanged.
3. **Reuse.**
   - The transport is the MA4 OpenAI-compatible `CompatibleProvider`. It gained only an `onHeaders` hook and `models/` id normalisation.
   - Admission uses the MA4 `AdmissionQueue`, one per vendor.
   - Credentials use the DPAPI `ConnectionRegistry.inferenceKey`. It now also releases `free_tier` keys without a billing opt-in; OpenRouter still requires one.
   - Model records flow through `ModelCapabilityRegistry`. Measured task quality uses the existing `reliability` evidence, never model text.
4. **New billing provenance `free_tier`.** Defaults are off: `allowTasks: false`.
   - Cost is never assumed from the label. Dispatch also needs:
     - registry pricing evidence that is current (30 days at most),
     - an owner attestation bound to the key's connection epoch,
     - the owner's acknowledgement of each training and commercial-use caveat,
     - no billing or credential stop,
     - no cooldown,
     - one request of quota.
   - The session ledger keeps free-tier cost as UNKNOWN (conservative). The FreeMesh view shows $0 by construction and says so.
5. **AUTO_FREE never falls back to a paid model.**
   - A Host with no model facts used to fall back to the legacy BunnyRouter provider pick. In `submit` and `retarget` that path is now refused under `auto_free`, with `AUTO_FREE: no verified zero-cost model is available … Nothing was sent.`
   - Manual Codex or Claude picks are refused too. Choosing a paid model means switching priority first.
6. **Quota accounting.**
   - Every request is reserved inside one SQLite `BEGIN IMMEDIATE` transaction, using rolling 60 s, 24 h and 30 d windows.
   - The windows combine published limits, live Groq `x-ratelimit-*` headers and Retry-After cooldowns.
   - Where a provider publishes no number, Bunny applies its own ceilings: 5 RPM and 100 RPD.
   - Reservations are never refunded. A Host restart turns `pending` rows into `unknown_restart`, and they still count.
7. **Local fallback.**
   - Ollama local models are free by definition: the router admits `record.local === true`.
   - llama.cpp, OpenVINO and other loopback OpenAI-compatible servers are FreeMesh local runtimes, restricted to http loopback.
   - Models a loopback server lists as cloud tags (`:cloud`/`-cloud`) are never local.

## Verified provider inventory

All facts below were read from official documentation on 2026-12-02. They are dated in `FREEMESH_REGISTRY` and expire after 30 days.

| Vendor | Free basis | At the limit | What would make it billable | Owner must confirm | Free models (registry) | Limits used |
|---|---|---|---|---|---|---|
| Groq | Free plan, organisation-scoped | HTTP 429 + retry-after | Upgrade to the Developer tier (payment method) | Free plan, never upgraded; non-commercial (commercial terms UNKNOWN) | `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` | 30 RPM, 1K RPD, 8K TPM, 200K TPD + live headers |
| Google Gemini API | Free tier: unpaid quota, no linked billing account | HTTP 429 RESOURCE_EXHAUSTED | A billing account linked to the project | No billing account linked; **free-tier prompts may be used for training and human review** | Flash/Flash-Lite families from the pricing page; confirmed only by the live `/models` list | UNKNOWN (shown only in AI Studio), so Bunny ceilings apply |
| Cloudflare Workers AI | 10,000 neurons/day on the Workers Free plan | HTTP 429 (3036); paid-only models 403 (5035) | Workers Paid (uncapped overage) or AI Gateway credits | Workers Free plan, no prepaid credits | `@cf/meta/llama-3.1-8b-instruct-fp8-fast` (published neuron rates) | 300 RPM; 10K neurons/day |
| Cohere | Trial key, free | HTTP 429; 1,000 calls/month | A Production key | Trial key; **non-commercial only**; training acknowledged | `command-a-03-2025`, `command-r7b-12-2024` (a wrong id fails closed with 404) | 20 RPM; 1,000/month |

**Excluded, with reasons shown in the UI:**
- GitHub Models: retired on 2026-07-30.
- Mistral: free mode includes no API usage.
- Cerebras: time-limited trial only.
- SambaNova: evaluation-only, and official pages conflict on whether a card is needed.
- NVIDIA NIM: evaluation-only trial.
- Hugging Face: no free credits.
- OpenRouter `:free`: stays on the existing OpenRouter adapter. AUTO_FREE admits only enabled, zero-priced `:free` variants, and those are sent with `max_price` 0.

## Acceptance criteria

| Criterion | Evidence | Result |
|---|---|---|
| Zero paid-model dispatches (adversarial) | FM-18: Codex, Claude, Ollama-cloud and priced OpenRouter are never eligible; with no gate supplied, only local passes. FMH-01..04 drive the real TaskManager: local is chosen; fact-less, manual-paid and retarget-to-paid are refused; nothing is launched. | PASS (simulated providers) |
| Zero privacy bypasses | Local-only and sensitive rules unchanged. FM-17b: cloud models behind a loopback runtime are refused (**found and fixed during this work**). FM-09: a phone cannot authorise cloud work. A07/A08: the phone snapshot carries no `connectionId`, fingerprint or key wording (**found and fixed**). | PASS |
| Zero unauthorized cloud dispatches | FM-09/FM-10: consent off, no attestation, or a rotated key each refuse before any request is sent. FM-11: an undocumented model sends nothing. | PASS |
| No quota oversubscription under concurrency | FM-12: 60 simultaneous requests stay within 30 RPM and 8K TPM; provider calls equal reserved successes. | PASS |
| Exhaustion, network failure, changed prices, revoked keys | FM-13: 429 + Retry-After cooldown; 402 stops the vendor until re-attested; 401 stops it. FM-14: a network failure is one attempt, reserved and `uncertain`. FM-15: a model removed from the list, or a 403, drops out. FM-02: evidence older than 30 days is ineligible. | PASS (mocked) |
| No duplicate execution after uncertain outcomes | The adapter never retries. Uncertain requests stay counted. FreeMesh is tool-free (`ADAPTER_TOOL_CONTRACTS.freemesh = false`), so write work never routes to it, and the existing write-pause rules apply. | PASS |
| Verified local fallback | FM-17, FM-19. **Real run:** `scripts/freemesh-smoke.mjs --local http://127.0.0.1:11434/v1 --local-model qwen2.5:1.5b` returned `PONG` (cold 5,849 ms, warm 328 ms; 37 in / 3 out tokens). The same harness refused `gpt-oss:120b-cloud`. | PASS (real) |
| Persistent accounting across restarts | FM-16 uses a file database closed and reopened. | PASS |
| No regressions | See Test evidence below. | See below |
| Real-provider smoke with authorized credentials | Cloud: **BLOCKED**, no keys provided. The harness is ready (below). Local runtime: PASS. | BLOCKED (cloud) |

## Test evidence (all runs on 2026-12-02)

- `src/lib/bunny-host/freemesh.test.ts`: 21/21 pass.
- `src/lib/bunny-host/freemesh-host.test.ts`: 5/5 pass.
- `npm run test:ui`: 495/495 pass. This includes the new `free-mesh-model.test.ts` and the updated billing-label invariant: only `free_tier` may say "free", and only with "when eligible".
- `npm test`, by stage:
  - `scripts/*.test.mjs`: 554/554 pass.
  - Main Host list: 1,868/1,868 pass (final rerun after fixes)
  - Agent-runtime list: 62/62 pass.
  - `test:ma4`: 319 tests, 296 pass, 0 fail, the rest skipped (live tests).
- Two existing pinned-table tests were updated on purpose: `MODEL_SOURCE_PROVIDERS` and `ADAPTER_TOOL_CONTRACTS` now include `freemesh`.
- `npm run typecheck`: clean. `npm run lint`: 0 errors; 21 warnings, all in existing files. `npm run build`: pass.
- Windows (`native/windows/build.ps1` with the repo-pinned SDK 8.0.408): 0 warnings, 0 errors; ALL PASSED, including 7 new FreeMesh checks.
- Android (`scripts/build-android.ps1`): APK built; every JVM suite passes, including `FreeMeshSummaryTest` (6 checks). No signing step was run.

## Measured performance (local, in-process, 2026-12-02)

| Operation | Mean |
|---|---|
| `exclusion()` per FreeMesh candidate (900 usage rows) | 0.49 ms |
| `score()` per candidate | 0.23 ms |
| `reserve()` (IMMEDIATE transaction) | 0.47 ms |
| `view()` for the snapshot (3 endpoints) | 7.3 ms |
| Real local request via FreeMesh (qwen2.5:1.5b, Ollama loopback) | warm 328 ms; cold 5,849 ms |

## Unresolved blockers and risks

1. **Real cloud smoke tests are BLOCKED** until the owner supplies free-tier keys. Run: `FREEMESH_SMOKE_GROQ_KEY=… node --experimental-strip-types scripts/freemesh-smoke.mjs --confirm-free-plan groq`. The same works for `google`, `cohere`, and `cloudflare` (which also needs `FREEMESH_SMOKE_CLOUDFLARE_ACCOUNT`). It uses a disposable in-memory Host and never prints keys.
2. **Account tier is owner-attested.** No provider exposes the free-vs-paid tier through its API. The attestation is the control that rules out billable overage. Price changes are caught only through:
   - evidence expiry (30 days),
   - 402, 401 or 403 signals,
   - model-list removal.
   A silent change with no API signal inside that 30-day window would not be detected.
3. **Ambiguities in provider documentation:**
   - Groq's rate-limit page header mentions Developer-plan base limits; live headers override where present.
   - Gemini free model ids are inferred families, so they need live-list confirmation.
   - Cohere ids are exact but were not confirmed against a live account.
   - Cloudflare's key check uses `/user/tokens/verify`, so account-owned tokens fail the metadata check.
   - Commercial-use terms are UNKNOWN for Groq and Cloudflare, so a non-commercial declaration is required.
4. **Native clients are read-only.**
   - Windows: Models & AI screen.
   - Android: Supervised Work tab.
   - Confirmations, runtimes, re-verification and AUTO_FREE itself are set in the Island (web) under AI & Models → FreeMesh / Usage & limits.
   - Attended visual, Narrator and TalkBack checks: **NOT RUN.**
5. **Cross-vendor failover** (for example Groq to Gemini) is refused unless the vendor is on the Routing & Privacy switch allowlist. This is the existing stickiness rule, kept on purpose.
6. A Task queued and approved before the owner switched to AUTO_FREE still runs on its approved provider. Approval is explicit, not silent.

## Changed files

**New:**
- `src/lib/bunny-host/freemesh.ts`
- `src/lib/bunny-host/freemesh.server.ts`
- `src/lib/bunny-host/freemesh.test.ts`
- `src/lib/bunny-host/freemesh-host.test.ts`
- `src/components/island/free-mesh.tsx`
- `src/components/island/free-mesh-model.ts`
- `src/components/island/free-mesh-model.test.ts`
- `scripts/freemesh-smoke.mjs`
- `native/windows/BunnyA/Services/FreeMeshView.cs`
- `android/app/src/main/java/com/routeragent/jev/FreeMeshSummary.java`
- `android/tests/FreeMeshSummaryTest.java`
- this report

**Modified:**
- Router and types: `orch/types.ts` (ProviderId), `orch/router.ts`, `routing.server.ts`, `fairness.ts`
- Connections and billing: `connections.ts`, `connections.server.ts`
- Host core: `manager.server.ts`, `http.server.ts`, `device-authority.server.ts`, `contracts.ts`, `model-capability.server.ts`
- Adapters: `adapters.server.ts`, `discovery.server.ts`, `harnesses.ts`, `ma4/transport.server.ts`
- Web UI: `account-model.ts` (+ its test), `ai-models.tsx`, `session-usage.tsx`, `ui.tsx`, `routing-improvement.tsx`, `store/use-island.ts`
- Tests: `routing.test.ts`
- Build: `package.json` (test list), `scripts/build-android.ps1`
- Windows: `MainWindow.xaml`, `MainWindow.xaml.cs`, `BunnyA.Tests/Program.cs`, `BunnyA.Tests.csproj`
- Android: `NativeCompanionActivity.java`

## Rollback

- **Runtime (no code change):** set Routing priority back to any other value. AUTO_FREE then adds nothing.
- **Disable FreeMesh dispatch:** turn off "Allow Bunny to send Tasks" on the Groq, Gemini, Cloudflare and Cohere connections, or remove the confirmations.
- **Code:** revert the FreeMesh commit(s).
- **Database:** the new SQLite tables (`freemesh_usage`, `freemesh_state`, `freemesh_attestations`, and the `settings` keys `freemesh_*`) are additive. Older Hosts ignore them; no migration is needed.
- **Saved preference:** a saved `routing_priority = auto_free` is ignored by an older Host, which falls back to `balanced` because it validates against its own list.

## Addendum — first-install free access (2026-12-02)

Owner request: a person who installs Bunny for the first time should have access to free tokens.

What "free tokens" can honestly mean here: Bunny ships **no** shared or Bunny-owned API key (that would put a credential in a public build and make one account pay for every user, which this spec forbids). New users get free inference from (a) a local model, or (b) their **own** free-tier key, created on the provider's site.

Changes:
- `seedZeroCostFirstRun` (`freemesh.server.ts`): on a brand-new Host (no Task, no saved `routing_priority`, no onboarding record) the routing priority is set to `auto_free` once. Existing Hosts are never switched; the owner's later choice survives restarts.
- `startHost` option `zeroCostFirstRun`, set by `runHostEntry` (the source and installed entry points). Test Hosts that call `startHost` directly leave it off.
- Registry entries carry `keyUrl` (the provider's own key page): Groq `console.groq.com/keys`, Gemini `aistudio.google.com/app/apikey`, Cloudflare `dash.cloudflare.com/profile/api-tokens`, Cohere `dashboard.cohere.com/api-keys`. These URLs are from general knowledge and were not opened in a signed-in browser.
- First-run setup (Local model step) says whether free-only mode is on and links each provider's key page; the FreeMesh panel shows "Get your own free key" for vendors without a checked key.
- The AUTO_FREE refusal now says how to fix it (add a free key or local model, or change Routing priority).

Evidence: FMH-06 (seed rules), FMH-07 (real `startHost`: new directory starts in AUTO_FREE, restart keeps the owner's choice, control without the option stays balanced); FreeMesh suites 28/28; typecheck clean; lint clean on touched files; test:ui 495/495; host/state-marker/startup/onboarding 24/24; failure + remote-device 53/53; scripts/bunny-t3 6/6. The full `npm test` was **not** rerun after this addendum.

Behaviour to know: a new user who later connects Codex or Claude has them refused until they change Routing priority away from AUTO_FREE; the refusal text says so. Rollback: drop `zeroCostFirstRun: true` from `entry.server.ts`.
