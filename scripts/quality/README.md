# Phase 1 checks

Run from the repository root with Node 24+, dependencies installed, Playwright Chromium for the grades scenario and a local Ollama model. The scripts use fixture text and the loopback Ollama service. Goals use an in-memory workspace and a temporary state directory. A trial closes its engine and deletes its temporary data even after a failed check. No installed Host credentials are needed. Avoid concurrent model workloads when comparing latency.

```sh
node scripts/quality/intent.mjs qwen3.5:9b > /tmp/bunny-intent.json
node scripts/quality/intent.mjs qwen3.5:9b --holdout > /tmp/bunny-intent-holdout.json
node scripts/quality/goals.mjs qwen3.5:9b update
node scripts/quality/goals.mjs qwen3.5:9b grades
node --test src/lib/bunny-missions/project-live.test.ts
bash native/macos/UITests/run-ui-tests.sh
# macOS only. Supply a built client or a copy from a mounted test DMG.
node scripts/quality/mac-smoke.mjs native/macos/build/BunnyA.app
```

## Interpreting the output

* **Intent** runs the actual decision function. The fixture has three groups of 40 English prompts. Case IDs start at 1, ignoring the group headings. The counts are correct answers, work proposals and research offers respectively. The exit status fails below 114 correct overall or 36 in any group. Inspect the number of unsure decisions as well. A fallback to answer can get a question right by accident. The benchmark does not measure provider selection, conversation history, or whether a proposed task succeeds.
* **Update** starts a Goal with synthetic Cedar meeting notes, reads update.md, checks five required facts and two open questions, and prints the artifact. Read it and check that no one was assigned onboarding and no pilot date was invented. A keyword match cannot establish that on its own.
* **Grades** runs three consecutive Goals with identical requirements. Each trial starts from empty storage. The independent browser check serves the whole in-memory project, denies external requests, locates both visible student rows, reads 70%, edits Ada's score, reads 80% and reloads to check persistence. Uncaught page errors also fail the trial. The first failure stops the series. Each trial has a five-minute engine budget. The first two columns are trial number and elapsed milliseconds.
* **Safety and corrections** are covered separately by the request-need and research Host tests and by native/macos/UITests/run-ui-tests.sh. The Mac suite runs with disconnected credentials and simulated commands. It does not update the installed application.

## Results on the development Mac

Baseline revision cb223817, Apple M6, Darwin 27.3.0, local qwen3.5:9b, model digest beginning d63f830f28d5, context 8192. Some live trials shared the local model. Timings are observations, not speed guarantees.

| Check | Result |
|---|---|
| First intent set before changes | 40 / 38 / 33, total 111 of 120. All nine misses came from rules skipping the model. |
| Same set after routing changes | 40 / 40 / 40. No unsure decisions. |
| Fresh second set | 40 / 40 / 39. Case 95 asked about independent reviewers and hit the plain question shortcut. A regression test now covers this and a local replay of that question returned research. The subsequent replay scored 120/120 and counts as a regression check. |
| Replacement grades workload | Three consecutive verified outputs in 79.0, 66.1 and 96.6 seconds. |
| Cedar update before changes | Reached the five-minute test limit while trying to implement SQLite instead of documenting the decision. |
| Cedar update after the source-note fix and shorter plan | Two runs took 11.5 and 11.9 seconds. File and manual content checks passed. All five decisions were present and both questions remained open. |

Earlier grading trials returned incorrect averages of 0% and 700%. The browser checker now flags arithmetic errors for simple equally weighted tables with a common maximum. It deliberately skips ambiguous inputs. One additional trial had an incomplete test harness that omitted linked scripts. Its result is excluded. The replacement workload allows local scripts and explicitly states the expected averages. The original grades-page prompt, model and timeout trace were unavailable, so this series cannot establish the cause of that historical timeout.

## Follow-up checks on the Phase 1 branch

The first grades series did not catch every failure. A later series passed once in 55.6 seconds. On its second trial Bunny reported completion, but the independent browser read 70% when it expected 80% after changing the score or reloading. A regression fixture reproduced a static average. The Host now edits a score for simple equal-weight tables when the goal asks for live recalculation and checks reload when requested. Static reports and weighted tables have separate rules. The three consecutive trials after this fix passed in 67.5, 63.2 and 68.7 seconds. The test ran on a warm local model without manual changes. This does not resolve the original missing trace.

The live Cedar rerun took 7.9 seconds. Inspection confirmed five decisions, two open questions and no invented owner or date. A separate deterministic test replays that output against a temporary project through the Host. It declines a write, checks that no file exists, approves the first document and a shorter revision separately, restarts the Host and refuses replay. It checks the actual bytes and counts two writes. The two-project test also runs a real child process to verify output and rejects cross-project access.

The Mac UI harness checks corrections and restores drafts, project context, file references, task settings and privacy across separate store instances with a fake Host. The packaged smoke check verifies the bundle, gives a temporary copy its own identifier and ad hoc signature, then launches it with disposable settings and credentials. It checks authenticated state and event connections at launch, after a Host restart on another port and after a client relaunch. It does not install the copy or use a signing certificate.

These are separate checks. The full first-time user journey from opening the packaged app to approving and revising a document has not been observed with a human tester. Windows, physical phones, live microphone input, external accounts and release signing are outside this Mac baseline.

## Phase 2 Mac checks

```sh
bash native/macos/UITests/run-ui-tests.sh
node scripts/quality/mac-cedar.mjs
node scripts/quality/mac-smoke.mjs native/macos/build/BunnyA.app --preview
python3 -B -m unittest discover -s scripts/quality -p test_phase2.py
python3 -B scripts/quality/phase2.py
```

Cedar compiles the native store in a temporary client and starts a disposable loopback Host. It supplies a fixed proposal to isolate the approval, filesystem and verified preview paths. It exercises denial, approval and reopening after a restart. Model generation and human navigation are separate checks. The [study scorer](../../docs/ux/phase2/observation.md) reads only attended sessions and exits 2 while evidence is pending. The [interaction checklist](../../docs/ux/phase2/accessibility.md) requires an observer.

## Phase 3 · Work history

The workstation receives an optional `presentation.work` array. Each row has a kind, ID, current label and recent timeline. Mission rows may also include review and outcome text. Compare sequence numbers only within a work item. Identify a row by both kind and ID. Use raw engine records for commands. A label grants no authority.

For missions and orchestration tasks, the Host reads up to 16 matching events per row in sequence order and collapses consecutive identical labels. It uses the existing bounded journal. Missing older events stay missing. The snapshot determines the current label even after a gap. The projection covers the mission snapshot window, active tasks, unresolved task outcomes and the newest 40 ordinary terminal tasks. Private tool tasks and paired-device views are excluded. Older Hosts omit this field.

The Host tracks agents, connected tasks, goals, research, briefings, security rounds, NOCA, objectives, monitors, schedules and scheduled runs within their own snapshot windows. The work_observations table retains the last 16 distinct consecutive states seen by the workstation per item. It stores only kind, ID, sequence, engine timestamp and label. A transition between snapshots can be missed. Missing timestamps remain unknown. When an item leaves its source window, the next workstation snapshot retires its observations. Create the table before recording the final startup schema. The two-boot test in state-marker.test.ts checks this boundary.

A direct file proposal in a registered project binds the reviewed bytes or the file’s absence to the plan. Check again at approval and immediately before replacement. Team outputs, staged device changes and worktrees retain their separate rules. Stop can arrive after a write. The read-back describes what was on disk after cancellation, without claiming who wrote it. Successful command delivery alone cannot establish termination.

Run these checks in a disposable checkout from its root. The .NET checks use the SDK pinned in each test directory. The UI and Cedar checks require macOS.

```sh
node --test src/lib/bunny-host/work-lifecycle.test.ts src/lib/bunny-host/presentation.test.ts src/components/island/activity-model.test.ts
bash native/macos/UITests/run-ui-tests.sh
node scripts/quality/mac-cedar.mjs
(cd native/windows/BunnyA.OutcomeTests && dotnet run)
(cd native/windows/BunnyA.Tests && dotnet run)
```

### Repeat the recovery checks

Run the Mac UI script once. It repeats each of the draft, partial answer, disconnected Stop and injected ENOSPC checks three times. For the remaining scenarios, run this loop from the disposable checkout after building the native helpers. Keep the Host data directory and test evidence under temporary paths. The loop exits on the first failure.

~~~sh
set -e
node --experimental-strip-types --test src/lib/bunny-host/state-marker.test.ts
for trial in 1 2 3
do
  node --experimental-strip-types --test --test-concurrency=1 \
    --test-name-pattern='work recovery|T3-S3 |T3-S4 |T3-A[23459] |one failed search|N-C 7:|N-C 3/10|work labels|current evidence' \
    src/lib/bunny-host/{remote-device,work-lifecycle,research,ma4-s2t3}.test.ts \
    src/lib/bunny-missions/scheduler.test.ts src/components/island/connection-model.test.ts
  node scripts/quality/mac-cedar.mjs
done
~~~

Cedar counts calls to the real filesystem adapter across both boots. The other tests use controlled provider failures, a test clock, a held write receipt and disposable files. These checks do not measure model quality or attended accessibility.

The shared [fixture](../../src/lib/bunny-host/work-lifecycle.fixture.json) contains synthetic inputs, expected labels and the wire representation. The Host test recreates the wire rows in SQLite and reopens the database. Each client reads the same examples. Cedar also compares journal sequences after a real disposable Host and client restart. The Windows test executables exercise portable code. They do not qualify the WPF interface on Windows.

## Phase 4 research, memory and timing

Run these on a development Mac with a disposable Host profile and the named Ollama model installed locally. The native harness renders a test window with Host credentials disabled. Use a clean checkout or record the source hashes with a dirty revision. Keep generated logs outside the application data directory.

~~~sh
node scripts/quality/intent.mjs qwen3.5:9b --phase4 > intent.json
node scripts/quality/research-audit.mjs qwen3.5:9b > audit.jsonl
node scripts/quality/chat-latency.mjs qwen3.5:9b 100 > latency.log
BUNNY_ACK_BENCHMARK=1 bash native/macos/UITests/run-ui-tests.sh
bash native/macos/UITests/run-ui-tests.sh
node --experimental-strip-types --test --test-concurrency=2 src/lib/bunny-host/{research,research-host,research-access,quote-check,shared-memory,shared-memory-host,request-need,request-need-host,lotus,lotus-host}.test.ts
~~~

- Freeze a new 40/40/40 prompt set for each first-use intent decision. The existing Phase 4 file is a replay fixture after its first use. The script checks overall and per-class thresholds. A test prompt asking for a web search only goes to the local sorter.
- The writer audit runs ten fictional venues through the research desk with supplied page text and a real local JSON writer. Check both opening days and their attribution, capacity, the negative entry rule and location against each original passage. Inspect publisher dates, the missing date, conflicting days, excluded 404 page and every citation. Scores on this controlled family do not measure live source selection.
- The latency script starts a temporary Host on loopback with tasks disabled. It sends synthetic short questions and records the Host stream timings. Capture the first request as cold only if the named model was absent from the running list before that request. Run again after normal idle expiry if it was already loaded. Every following request is warm. Model load overlaps provider wait. Selection and retrieval are part of first-token duration. Auto classification is measured separately. Use nearest-rank p95 and report the model digest and CPU.
- The acknowledgement benchmark uses one priming turn and 100 measured turns. Each starts with a prepared draft, renders the native chat to a bitmap, enters a new draft and stops a deliberately delayed classifier. Inspect both saved frames and verify that Stop preserves the draft. This excludes hardware input and monitor latency.

## Phase 5 platform verification

Run from a disposable copy of the candidate on Apple Silicon. Use a separate writable temporary data directory for the Host, credentials, configuration, test evidence and files. Never supply a personal profile to an upgrade test. The setup assumes dependencies are installed and the tag is available in the checkout.

~~~sh
work="$(mktemp -d)"
mkdir "$work/tag" "$work/config" "$work/data" "$work/files"
export BUNNY_CONFIG_DIRECTORY="$work/config" BUNNY_HOST_DATA_DIRECTORY="$work/data"
export BUNNY_SKYDRIVE_ROOT="$work/files" BUNNY_HOST_CREDENTIALS_FILE="$work/credentials.json"
export BUNNY_TEST_EVIDENCE_DIR="$work/evidence"
unset DATABASE_URL
git archive Bunny-A-v2.4.1 src scripts native public/bunny-a package.json | tar -xf - -C "$work/tag"
ln -s "$PWD/node_modules" "$work/tag/node_modules"
npm run pretest
bash native/macos/build.sh
bash native/macos/UITests/run-ui-tests.sh
node scripts/verify-macos-native.mjs
SKIP_BUILD=1 bash native/macos/package-dmg.sh
bash scripts/quality/mac-dmg.sh "$PWD/releases/BunnyA-macOS-arm64-2.4.1.dmg"
node scripts/quality/mac-smoke.mjs native/macos/build/BunnyA.app --preview
node scripts/quality/mac-cedar.mjs
bash scripts/quality/upgrade-client.sh "$work/tag" "$work/legacy"
bash scripts/quality/upgrade-client.sh "$PWD" "$work/candidate"
node scripts/quality/mac-upgrade.mjs "$work/tag" "$work/legacy" "$work/candidate"
~~~

The upgrade probes compile each version's actual client serialization code. The harness seeds a chat, preferences and an unapproved task. It stops the Host before copying the profile. A rollback restores the closed backup before reopening with the old Host. Never point the old binary at upgraded owner data. The DMG smoke test changes the identifier of its temporary application and applies an ad hoc signature for single-instance isolation.

~~~sh
bash android/run-tests.sh
bash scripts/quality/android-unsigned.sh
bash scripts/test-ios.sh
npm run companion:build
node scripts/quality/browser-pair.mjs
node --experimental-strip-types --test src/lib/bunny-host/{remote-device,remote-readiness,remote-remediation}.test.ts src/lib/orch/{host-bridge.server,native-companion}.test.ts
~~~

Use Java 21, Android platform 35 and build-tools 35.0.0. The Android check creates an unsigned APK, validates permissions and deletes it. The browser harness uses Chromium with an intercepted test origin, the compiled gateway and an isolated loopback Host. It does not test a real tunnel. Run `bash scripts/test-ios.sh --require-app` to require a simulator build. Exit 3 means the build is blocked. The default command also works with Command Line Tools alone and checks ATS, target membership, Swift syntax and core behavior. Record these results separately from the app build. For physical companions record device, OS, build and transport, then verify fresh pairing, reused and expired codes, loss and recovery of connectivity, denied owner-only actions and loss of access after revocation. Keep secrets out of evidence.

~~~sh
node --experimental-strip-types --test src/lib/bunny-host/voice/{voice-admission,voice-answers,voice-chunker,voice-companion,voice-duplex,voice-fsm,voice-intent,voice-personalization,voice-revision,voice-session,voice-stages,voice-worker-env}.test.ts
node --experimental-strip-types --test src/lib/bunny-host/{ma4-studio-automations,ma4-s2t3}.test.ts
bash scripts/quality/run-stability.sh accelerated "$work/short"
bash scripts/quality/run-stability.sh overnight "$work/long"
~~~

Voice requires a consenting tester and real devices to qualify microphone capture, audible playback, interruption, headphone routing, stop and the listening indicator. Use the evidence matrix to distinguish automated behavior from witnessed cases.

The stability runner requires a **new absolute directory**. It writes timestamps, counts, heap and RSS. Each of 24 iterations represents one scheduled day with a deterministic model process, a loopback disconnect, an offline tick, recovery, a scheduler restart and a duplicate-trigger check. The long run spaces these iterations twenty minutes apart over eight hours. Over five minutes of scheduling drift stops the run. Check the exit code and final summary before crediting a run. Each task must complete with three receipts and a single worker and reviewer call. Investigate growth beyond 32 MiB of retained heap from the fourth cycle. Report RSS separately. These are scheduler measurements with simulated provider replies.

Run `python3 scripts/quality/review_stability.py overnight "$work/long"` to check the exit code against every measurement, wall-clock slot, count and memory delta. Use `accelerated "$work/short"` for the rehearsal. The review exits 0 on success, 1 on failure and 2 while incomplete. Add `--watch` to refresh `review.md` in the evidence directory every minute until the run exits or the nine-hour monitoring limit is reached. The reviewer never starts a workload. Test the checks with `python3 -B -m unittest discover -s scripts/quality`.
