import { RunStore } from "./runs.server.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MissionManager } from "../bunny-missions/manager.server.ts";
import { closeEngine } from "../orch/model-gateway.server.ts";
import { sampleHost } from "../orch/telemetry.server.ts";
import { agentCommand, AgentRuntime } from "./agent-runtime.server.ts";
import {
  actorOf, assertDeviceAction, authenticateDevice, CodedRefusal, type DevicePrincipal, deviceStillValid, ensureDeviceSchema, mutating, OPERATION_ID,
  type OperationState, type Principal, taskFor, WorkstationRequiredError,
} from "./device-authority.server.ts";
import { ErrorReports, isCommandName, wordsOf } from "./error-reports.server.ts";
import { CommandRefusedError, HostContainment, HostUnavailableError, registerDiagnosticSecret, safeError, supervisedLoop } from "./failure.server.ts";
import { boxesFeature } from "./features/boxes.server.ts";
import { chatFeature } from "./features/chat.server.ts";
import { devicesFeature } from "./features/devices.server.ts";
import { goalsFeature } from "./features/goals.server.ts";
import { type Call, hostParts, run } from "./features/host.server.ts";
import { modelsFeature } from "./features/local-models.server.ts";
import { modelStoreFeature } from "./features/model-store.server.ts";
import { lookFeature } from "./features/look.server.ts";
import { memoryFeature } from "./features/memory.server.ts";
import { nocaFeature } from "./features/noca.server.ts";
import { studioFeature } from "./features/studio.server.ts";
import { personalAgentsFeature } from "./features/personal-agents.server.ts";
import { providersFeature } from "./features/providers.server.ts";
import { researchFeature } from "./features/research.server.ts";
import { learningFeature } from "./features/routing-learning.server.ts";
import { securityFeature } from "./features/security-rounds.server.ts";
import { skydiveFeature } from "./features/skydive.server.ts";
import { skydriveFeature } from "./features/skydrive.server.ts";
import { stateFeature } from "./features/state.server.ts";
import { ERROR_ACTIONS, supportFeature } from "./features/support.server.ts";
import { tasksFeature } from "./features/tasks.server.ts";
import { uiStudioFeature } from "./features/ui-studio.server.ts";
import { voiceFeature } from "./features/voice.server.ts";
import { workFeature } from "./features/work.server.ts";
import { workersFeature } from "./features/workers.server.ts";
import { seedZeroCostFirstRun } from "./freemesh.server.ts";
import { body, DEVICE_RESPONSES, equal, hash, type HostOptions, json, MAX_DEVICE_FIELDS, record, streamSse } from "./http-io.server.ts";
import { connectedActions } from "./ma4/connected-actions.server.ts";
import { LocalBetaFeedbackStore } from "./ma4/diagnostics-feedback.ts";
import { PROACTIVE_SAFE_ACTIONS } from "./ma4/proactive-commands.server.ts";
import { ProactiveStore } from "./ma4/proactive-store.server.ts";
import { ProactiveEngine } from "./ma4/proactive.server.ts";
import { ModelApprovalRequired } from "./ma4/selection.ts";
import { PTASK_SAFE_ACTIONS, ptaskCommand } from "./ma4/task-commands.server.ts";
import { productionTaskDeps } from "./ma4/task-executors.server.ts";
import { PersistentTaskRuntime } from "./ma4/task-runtime.server.ts";
import { TaskStore } from "./ma4/task-store.server.ts";
import { TaskManager } from "./manager.server.ts";
import { stopOwnedChildren } from "./owned-processes.server.ts";
import { HostDatabase } from "./persistence.server.ts";
import { passingFault } from "./faults.ts";
import { publicEventDetail, publicTask } from "./presentation.ts";
import { ProjectService } from "./project-service.server.ts";
import { splitQuestion } from "./research.server.ts";
import { SKYDRIVE_MAX_FILE_BYTES } from "./skydrive.server.ts";
import { parseSectionTags, STATE_SECTIONS_HEADER, stateDelta } from "./state-delta.ts";
import { hostStatePaths, refreshStateMarker } from "./state-paths.server.ts";
import { type StopKind, UnsavedStops } from "./unsaved-stops.server.ts";
import { VOICE_ACTIONS, VOICE_SAFE_ACTIONS } from "./voice/voice-protocol.ts";

/** Two Hosts on one folder would take each other's running work for left over. The system frees the lock when a Host ends in any way. */
function holdDataFolder(folder: string): () => void {
  const lock = new DatabaseSync(join(folder, "host.lock"));
  try { lock.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE"); }
  catch (error) { lock.close(); throw passingFault(error) && (error as { errcode?: number }).errcode !== 13 ? new Error(`Another Bunny Host is already using ${folder}.`) : error; }
  return () => lock.close();
}
export async function startHost(options: HostOptions = {}) {
  const port = options.port ?? Number(process.env.BUNNY_HOST_PORT ?? 43119);
  // MA4-S2-T2 (F-CI1-1): the port is the single-Host guard, so it is held before any state is opened or recovered. A
  // refused Host never opens or changes a running Host's data; a start that fails later releases everything it opened.
  let serve: ((req: IncomingMessage, res: ServerResponse) => void) | null = null;
  const server = createServer((req, res) => {
    if (serve) return serve(req, res);
    res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "1", Connection: "close" });
    res.end(JSON.stringify({ error: "The Host is starting." }));
  });
  await new Promise<void>((resolveListen, reject) => {
    const refused = (error: Error) => {
      // A refused listen() still holds its socket handle until the server is closed.
      server.close(() => reject(error));
    };
    server.once("error", refused);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", refused);
      resolveListen();
    });
  });
  const undo: (() => unknown)[] = [];
  try {
    return await openHost(options, port, server, (handler) => { serve = handler; }, undo);
  } catch (error) {
    for (const release of undo.reverse()) {
      try {
        await release();
      } catch {
        // Keep releasing the rest; the original failure is the one reported.
      }
    }
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    throw error;
  }
}

async function openHost(
  options: HostOptions,
  port: number,
  server: Server,
  attach: (handler: (req: IncomingMessage, res: ServerResponse) => void) => void,
  undo: (() => unknown)[],
) {
  const paths = hostStatePaths(options.dataDirectory);
  const dataDirectory = paths.data;
  if (!paths.installed) {
    mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    // The chats and files in it are the owner's: other accounts on this computer do not read them, also in an older folder.
    if (process.platform !== "win32" && statSync(dataDirectory).mode & 0o077) chmodSync(dataDirectory, 0o700);
  }
  const credentialPath = paths.credentials;
  let saved: { token: string } | null = null;
  if (existsSync(credentialPath)) {
    // A damaged credential must stop the start with the file named: started anyway, every request answers 500 (a
    // non-string token) or the Host silently mints a token no client holds (a missing one).
    try { saved = JSON.parse(readFileSync(credentialPath, "utf8")) as { token: string }; } catch { saved = null; }
    if (!saved || typeof saved.token !== "string" || !/^\S+$/.test(saved.token))
      throw new Error(`The Host credential file is damaged: ${credentialPath}. Restore it from a backup before starting the Host.`);
  }
  const token = saved?.token ?? randomBytes(32).toString("base64url");
  const containment =
    options.containment ??
    new HostContainment({
      diagnosticDirectory: paths.diagnostics,
      runtimeDirectory: paths.runtime,
    });
  containment.options.secrets = [...(containment.options.secrets ?? []), token];
  registerDiagnosticSecret(token);
  // The errors for the owner. A Host without a folder of its own keeps them only as long as it runs.
  const reports =
    containment.options.reports instanceof ErrorReports
      ? containment.options.reports
      : new ErrorReports(options.ephemeral ? { diagnostics: null } : { diagnostics: paths.diagnostics, runtime: paths.runtime });
  containment.options.reports = reports;
  undo.push(() => reports.close());
  if (options.ephemeral && paths.installed) throw new Error("An ephemeral Host cannot use installed Bunny state.");
  const releaseFolder = options.ephemeral ? () => undefined : holdDataFolder(dataDirectory);
  undo.push(releaseFolder);
  // The database is gone but other work of the owner is there: that is no first start, and is said.
  const lost = !options.ephemeral && (statSync(paths.database, { throwIfNoEntry: false })?.size ?? 0) === 0 && ["goals.json", "goals.json.imported", "skydive.json", "skydive.json.imported"].some((name) => existsSync(join(dataDirectory, name)));
  const db = new HostDatabase(options.ephemeral ? ":memory:" : paths.database);
  undo.push(() => db.close());
  // Each try waits for a held database, and nobody is answered meanwhile: 5 s are for once, not for every try of a pause.
  let patience = 5_000;
  const wait = (ms: number) => db.db.exec(`PRAGMA busy_timeout=${ms}`);
  containment.options.waiting = (paused) => wait(patience = paused ? 100 : 5_000);
  containment.options.probe = () => {
    wait(100);
    try { db.db.exec("BEGIN IMMEDIATE"); } finally { wait(patience); }
    try { db.db.prepare("INSERT INTO migrations(key) VALUES(?)").run(`probe ${"x".repeat(8_192)}`); db.db.exec("DELETE FROM migrations WHERE key LIKE 'probe %'; COMMIT"); }
    catch (error) { try { db.db.exec("ROLLBACK"); } catch { /* the first error counts */ } throw error; }
  };
  // M-A-3 T9: additive device tables exist before the state marker is reconciled below; never on a request path.
  ensureDeviceSchema(db.db);
  if (options.zeroCostFirstRun && !options.ephemeral) seedZeroCostFirstRun(db);
  containment.options.persist = (type, detail, owner) => {
    db.event(type, owner.taskId ?? null, detail, owner.missionId ?? null);
  };
  db.onFailure = (error, rollbackFailed) => {
    if (rollbackFailed) containment.fatal(error, { subsystem: "persistence" });
    else if (passingFault(error)) containment.pause();
    else
      containment.degrade(
        "*",
        "A persistence boundary failed; new execution requires Host recovery.",
      );
  };
  containment.recoverMarker(false);
  if (lost) void containment.contain(new Error(`Bunny's database was missing or empty at the start, so its tasks and memory are not here. Restore ${paths.database} from a backup if you have one.`), "boundary", { owner: { subsystem: "persistence" } });
  const workspaceRoot =
    options.workspaceRoot ??
    (paths.installed ? process.env.BUNNY_HOST_WORKSPACE : join(dataDirectory, "workspace"));
  if (!workspaceRoot) throw new Error("Configured Bunny workspace root is required.");
  if (!paths.installed && !options.workspaceRoot) mkdirSync(workspaceRoot, { recursive: true });
  const manager = new TaskManager(db, options.root ?? process.cwd(), options.adapters, {
    sessionDirectory: options.ephemeral ? null : paths.sessions,
    dataDirectory,
    containment,
    workspaceRoot,
    ...(options.intelligence ? { intelligence: options.intelligence } : {}),
    ...(options.connections ? { connections:options.connections } : {}),
    ...(options.modelProbes ? { modelProbes: options.modelProbes } : {}),
    ...(options.ma4Fetch ? { ma4Fetch: options.ma4Fetch } : {}),
  });
  undo.push(() => manager.dispose());
  undo.push(closeEngine);
  containment.options.persist = (type, detail, owner) =>
    manager.emit(db.event(type, owner.taskId ?? null, detail, owner.missionId ?? null));
  db.onFailure = (error, rollbackFailed) => {
    if (rollbackFailed) containment.fatal(error, { subsystem: "persistence" });
    else if (passingFault(error)) containment.pause();
    else
      containment.degrade(
        "*",
        "A persistence boundary failed; new execution requires Host recovery.",
      );
  };
  // M-A-0 mission layer: additive tables are created, but nothing runs unless missions are enabled.
  const missions = new MissionManager(manager, { dataDirectory, ...options.missions });
  undo.push(() => missions.close());
  // M-A-3 T4: the durable Agent runtime sits above Missions — it owns continuity only, and construction
  // runs the recovery walk after MissionManager.recover() has reconciled the mission rows.
  const agents = new AgentRuntime(db, missions);
  // What the owner stopped or paused before Bunny ended, and the database does not know: held back until it does.
  const unsaved = new UnsavedStops(join(paths.runtime, "unsaved-stops.json")), left = unsaved.left();
  agents.unsaved = unsaved;
  const heldMissions = new Set(left.filter((stop) => stop.kind === "mission.stop").map((stop) => stop.id));
  for (const stop of left) if (stop.kind.startsWith("agent.")) agents.holdBack(stop.id);
  undo.push(() => agents.close());
  // MA4-S2-T1: work continues with no window open only while this Host runs, and only under the owner's policy.
  // A workstation client (Island poll or dashboard stream) seen in the last 20 s counts as an attached window.
  const workstationClients = { seen: 0, streams: 0 };
  // MA4-S2-T2: connected actions — owner-registered folders, the controlled browser, and (tests only) synthetic services —
  // each wrapped by the permission broker. A folder may never contain or sit inside the Host's own state.
  const connected = connectedActions({ db, dataDirectory, protectedPaths: [dataDirectory, dirname(credentialPath), paths.diagnostics, paths.runtime], containment, live: missions.live, ...options.connected });
  undo.push(() => connected.close());
  // MA4-S3-T0: durable local-only beta feedback (opt-in, no remote upload). Survives Host restart via diagnostics dir.
  const betaFeedback = new LocalBetaFeedbackStore({ filePath: join(paths.diagnostics, "beta-feedback.json") });
  const ptasks = new PersistentTaskRuntime({
    store: new TaskStore(db),
    roots: connected.roots,
    ...productionTaskDeps(),
    ...options.ptasks,
    executors: [...(options.ptasks?.executors ?? productionTaskDeps().executors), ...connected.executors],
    // A task's browser session (and its profile) ends with the task.
    onTerminal: (taskId) => connected.browser.close(taskId),
    instanceId: manager.instanceId,
    uiAttached: () => workstationClients.streams > 0 || Date.now() - workstationClients.seen < 20_000,
    // MA4-S2-T3: a task change wakes the proactive engine (settling scheduled runs, goal progress) without polling.
    // MA4-S3-T0: preserve taskId so /events?task= and UI projections can follow ptask.* evidence.
    emit: (type, detail, taskId) => { manager.emit(db.event(type, taskId ?? null, detail)); if (type === "ptask.changed") proactive?.wake(); },
    // Started only after this Host holds its port (below), so a lease left by any other instance is a dead Host's.
    exclusive: true,
    saveable: () => containment.saveable(),
  });
  const saveStop = (actor: string) => <T,>(write: () => T, kind: StopKind, id: string) => unsaved.track({ kind, id, actor }, () => containment.save(write));
  // MA4-S2-T3: owner-approved goals, schedules and monitors. It only creates S2-T1 tasks; it executes nothing itself.
  const proactive: ProactiveEngine = new ProactiveEngine({
    store: new ProactiveStore(db), runtime: ptasks, roots: connected.roots,
    sources: options.proactive?.sources ?? null,
    modelAvailable: options.ptasks?.modelAvailable ?? productionTaskDeps().modelAvailable,
    uiAttached: () => workstationClients.streams > 0 || Date.now() - workstationClients.seen < 20_000,
    emit: (type, detail) => manager.emit(db.event(type, null, detail)),
    now: options.proactive?.now, maxSleepMs: options.proactive?.maxSleepMs,
    runResearch: async (question) => {
      const unavailable = host.noResearch(false);
      if (unavailable) return { ok: false, reason: unavailable };
      if (host.research.snapshot().some((row) => row.status === "searching" || row.status === "checking" || row.status === "writing"))
        return { ok: false, reason: "Another research is already running. Wait for it or stop it.", transient: true };
      try {
        const parts = await splitQuestion({ question, before: null, ...(await host.sorter(null, AbortSignal.timeout(30_000))) });
        const planned = host.research.plan(question, parts);
        host.research.start(planned.id);
        return { ok: true, id: planned.id };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "The research could not be started.";
        return { ok: false, reason, transient: /already running/i.test(reason) };
      }
    },
    runGoal: async ({ goal, hours, model }) => {
      try {
        const run = host.goals.start({ goal, hours, model });
        return { ok: true, id: run.id };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "The goal could not be started.";
        return { ok: false, reason, transient: /already running/i.test(reason) };
      }
    },
  });
  manager.setExecutionRuntime({ ptasks, connected, proactive });
  const projects = new ProjectService(missions, agents);
  const { host, add, commands } = hostParts({ db, manager, agents, missions, projects, dataDirectory, paths, options, heldMissions, undo, containment, ptasks, proactive, connected, reports, unsaved, betaFeedback, saveStop, runs: new RunStore(db.db) });
  for (const feature of [boxesFeature, personalAgentsFeature, memoryFeature, skydriveFeature, nocaFeature, studioFeature, modelsFeature, researchFeature, goalsFeature, securityFeature, modelStoreFeature]) add(feature(host));
  // Listens from here on: what the recovery above found was ended by the restart, not by an error of its own.
  reports.attach((what) => manager.emit(db.event("error.reported", null, what)), {
    committed: (event) => !!db.db.prepare("SELECT 1 FROM events WHERE sequence=? AND at=? AND type=?").get(event.sequence, event.at, event.type),
    task: (id) => db.get(id),
    mission: (id) => missions.store.mission(id),
    steps: (missionId) => missions.store.steps(missionId),
    research: () => host.research.list().filter((row) => row.status === "failed").sort((a, b) => b.changedAt - a.changedAt)[0] ?? null,
    goal: () => { const [run] = host.goals.snapshot().runs.filter((row) => row.status === "paused").sort((a, b) => b.updatedAt - a.updatedAt); return run ? host.goals.get(run.id) : null; },
    named: (id) => {
      const agent = agents.store.agent(id);
      if (agent) return [agent.name];
      const looked = host.research.get(id);
      if (looked) return [looked.question, ...looked.parts.map((part) => part.question)];
      const goal = host.goals.snapshot().runs.some((row) => row.id === id) ? host.goals.get(id) : null;
      return goal ? [goal.goal, ...goal.guidance] : [];
    },
  });
  db.onEvent = (event) => reports.saw(event);
  for (const feature of [skydiveFeature, workersFeature, chatFeature, devicesFeature, lookFeature, uiStudioFeature, voiceFeature, stateFeature, providersFeature, tasksFeature, learningFeature, workFeature, supportFeature]) add(feature(host));
  manager.bus.on("event", host.learnFromWork); // it needs all of them
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const authority = req.headers.host ?? "";
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(authority))
      return json(res, { error: "Host header rejected." }, 403);
    if (req.headers.origin || req.headers["sec-fetch-site"] === "cross-site")
      return json(res, { error: "Use the authenticated same-origin application bridge." }, 403);
    const address = req.url ?? "/";
    if (!URL.canParse(address, `http://${authority}`)) return json(res, { error: "Invalid address." }, 400);
    const path = new URL(address, `http://${authority}`);
    if(path.pathname === "/health" && req.method === "GET") return json(res,{app:"Bunny-A",instanceId:manager.instanceId,pid:process.pid,...containment.snapshot(),
      });
    // M-A-3 T9R-F02 (D4): only an exact "Bearer <credential>" header authenticates; a bare or other-scheme value is no credential.
    const bearer=/^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
    const local=equal(bearer,token);
    // M-A-3 T9: every request re-authenticates the device: present, unrevoked, within its lifetime and idle bound.
    const auth=local || !bearer ? null : authenticateDevice(db.db,hash(bearer));
    const device:DevicePrincipal | null=auth?.ok ? auth.device : null;
    if(device) { registerDiagnosticSecret(bearer); DEVICE_RESPONSES.add(res); }
    if(path.pathname === "/pair" && req.method === "POST") return host.pair({ req, res });
    if (!local && !device)
      return json(res, { error: "Authentication required.", code: auth && !auth.ok ? auth.code : "AUTH_REQUIRED" }, 401);
    const principal: Principal = device ?? { kind: "workstation" };
    const actor = actorOf(principal);
    const drive = host.driveFor(principal);
    if (device) {
      // Paired-device load is bounded per device; the workstation is unchanged.
      const limiter = path.pathname === "/command" ? host.deviceCommands : path.pathname === "/events" ? host.deviceStreamOpens : host.deviceReads;
      const wait = limiter.take(device.id);
      if (wait !== null)
        return json(res, { error: "Too many requests from this device. Try again shortly.", code: "RATE_LIMITED", retryAfterMs: wait }, 429, { "retry-after": String(Math.max(1, Math.ceil(wait / 1000))) });
      // Paused, the Host no longer waits for the database at every request.
      if (!host.presence.touch(device.id, path.pathname)) containment.pause();
    }
    let action = "";
    let operationId: string | null = null;
    let began = false;
    /** What the command was given, to keep the owner's words out of a report about it. */
    let given: Record<string, unknown> = {};
    try {
      const after = Number(path.searchParams.get("after") ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) throw new CommandRefusedError("Invalid event cursor.");
      if (local && (path.pathname === "/state" || path.pathname === "/events")) workstationClients.seen = Date.now();
      if (req.method === "GET" && path.pathname === "/state") {
        const view = host.viewFor(after, principal);
        // Workstation only: a paired device always gets its own redacted projection in full.
        const held = local ? parseSectionTags(req.headers[STATE_SECTIONS_HEADER]) : null;
        return json(res, held ? stateDelta(view as unknown as Record<string, unknown>, held) : view);
      }
      if (req.method === "GET" && path.pathname === "/browser") {
        // Pages, addresses and pictures of the owner's work: never for a paired device.
        if (!local) throw new WorkstationRequiredError("The browser view stays on the workstation.");
        return json(res, await missions.live.view(path.searchParams.get("id")?.slice(0, 200) || undefined));
      }
      if (req.method === "GET" && path.pathname === "/events") {
        if (local) { workstationClients.streams++; res.once("close", () => { workstationClients.streams--; workstationClients.seen = Date.now(); }); }
        if (device && !host.deviceStreams.admit(device.id))
          return json(res, { error: "Too many open activity streams for this device.", code: "RATE_LIMITED", retryAfterMs: 5000 }, 429, { "retry-after": "5" });
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        // Deliver the authenticated handshake even when the caller is already at the journal head.
        res.flushHeaders();
        const taskId = path.searchParams.get("task");
        // ?task=<id> streams one task's normalized events (the Host-side streamEvents for that session).
        const read = (from: number) => {
          if (device) return db.deviceEvents(taskId, from).map((event) => ({ ...event, detail: publicEventDetail(event.type) }));
          return taskId ? db.taskEvents(taskId, from) : db.events(from);
        };
        // Device identity, revocation and expiry are checked for every delivery, including an already-open
        // stream; revocation also closes the device's open streams at once (DeviceStreams).
        const tokenHash = hash(bearer);
        const stillAuthorized = () => local || deviceStillValid(db.db, device!.id, tokenHash);
        const closeStream = streamSse(res, manager.bus, read, after, containment, stillAuthorized);
        if (device) res.once("close", host.deviceStreams.add(device.id, closeStream));
        return;
      }
      if (req.method === "POST" && path.pathname === "/chat/stream") return host.stream({ req, res, local });
      if (req.method !== "POST" || path.pathname !== "/command")
        return json(res, { error: "Not found" }, 404);
      // The workstation may upload a whole SkyDrive file (base64 adds a third); paired devices keep the small limit.
      const input = await body(req, local ? Math.ceil(SKYDRIVE_MAX_FILE_BYTES * 1.4) : undefined);
      if (input.action !== "skydrive.write" && Number(req.headers["content-length"] ?? 0) > 4_000_000) throw new CodedRefusal("REQUEST_TOO_LARGE", "Request too large.", 413);
      // Body delivery can be delayed while another request revokes the device. Revalidate at dispatch.
      if (device) {
        const currentAuth = authenticateDevice(db.db, hash(bearer));
        if (!currentAuth.ok) return json(res, { error: "Authentication required.", code: currentAuth.code }, 401);
      }
      action = typeof input.action === "string" ? input.action.slice(0, 100) : "";
      // M-A-3 T9: default-deny paired-device role, checked before anything is read or dispatched.
      if (device) assertDeviceAction(action);
      const data = record(input.data ?? {});
      given = data;
      if (device && Object.keys(data).length > MAX_DEVICE_FIELDS) throw new CommandRefusedError("The request has too many fields.");
      // Whatever a phone may do with a task, it never does it with a run of a research, also when it knows its id.
      if (device && Object.values(data).some((value) => typeof value === "string" && value.length <= 200 && db.ofResearch(value)))
        throw new WorkstationRequiredError("Research on the web stays on the workstation.");
      // A view from another Host or an earlier epoch never drives a command; nothing below executes.
      if (input.expect !== undefined) {
        const expect = record(input.expect);
        if (expect.hostId !== undefined && expect.hostId !== host.hostIdentity.hostId)
          throw new CodedRefusal("HOST_IDENTITY_CHANGED", "This is not the Bunny-A Host this view came from. Nothing was changed.", 409);
        if (expect.epoch !== undefined && expect.epoch !== host.hostIdentity.epoch)
          throw new CodedRefusal("HOST_EPOCH_CHANGED", "The Host restarted after this view was loaded. Nothing was changed; review the current state.", 409);
      }
      // Idempotency: a retried operation id returns its recorded outcome and never executes twice.
      if (input.operationId !== undefined) {
        if (typeof input.operationId !== "string" || !OPERATION_ID.test(input.operationId))
          throw new CommandRefusedError("Invalid operation id.");
        if (mutating(action)) {
          const prior = host.ledger.get(actor, input.operationId);
          if (prior && prior.action !== action)
            throw new CodedRefusal("OPERATION_CONFLICT", "This operation id was already used for a different action.", 409);
          if (prior?.state === "in_progress")
            throw new CodedRefusal("OPERATION_IN_PROGRESS", "The Host is still applying this operation.", 409);
          operationId = input.operationId;
          if (prior) {
            const operation = { id: operationId, state: prior.state, replayed: true };
            if (prior.state === "applied") return json(res, { snapshot: host.viewFor(after, principal), operation });
            return json(
              res,
              { requestId: containment.context.getStore()?.owner.requestId, error: prior.error, code: prior.code, operation },
              prior.status ?? 400,
            );
          }
          host.ledger.begin(actor, operationId, action);
          began = true;
        }
      }
      const safeActions = new Set([
        "stop",
        "mission.stop",
        "device.revoke", // a lost phone is locked out in any state
        "session.get",
        "mission.get",
        "capability.list",
        "skill.list",
        "inbox.list",
        "trigger.list",
        "agent.list",
        "agent.get",
        // M-A-3 T9: holding or stopping an Agent must work exactly when the Host is degraded.
        "agent.stop",
        "agent.pause",
        "agent.authorization.deny",
        "agent.authorization.revoke",
        "skydive.cancel",
        "goalrun.stop",
        "goalrun.pause",
        "securityround.stop",
        "research.stop",
        "modellab.stop",
        "models.stop",
        "live_skydive.stop",
        "live_skydive.status",
        "noca.stop",
        "noca.list",
        "noca.get",
        "operation.status",
        // M-A-3 T10: stopping audio, releasing devices and cancelling a proposal never wait for a degraded Host.
        ...VOICE_SAFE_ACTIONS,
        ...PTASK_SAFE_ACTIONS,
        ...PROACTIVE_SAFE_ACTIONS,
        "feedback.status",
        "feedback.preview",
        "feedback.list",
        "feedback.export",
        "feedback.submit",
        "feedback.delete",
        "feedback.clear",
        "feedback.opt_in",
        "feedback.opt_out",
        "onboarding.get",
        "onboarding.save",
        "notification.decide",
        "notification.prefs",
        "diagnostics.health",
        // The list of errors is needed most when something is broken.
        ...ERROR_ACTIONS,
      ]);
      if (!safeActions.has(action)) containment.assertAccepting("http");
      const call: Call = { action, input, data, local, device, principal, actor, drive, after, res, extra: {} };
      await run(commands, call);
      if (call.answer) {
        if (began && operationId) host.ledger.finish(actor, operationId, { state: "applied", status: 200 });
        return json(res, call.answer);
      }
      const { task, pairCode, session, extra } = call;
      manager.emit(
        db.event(
          "audit.command",
          task?.id ?? null,
          `${local ? "workstation" : `device ${device!.id}`}: ${String(input.action)}`,
        ),
      );
      if (began && operationId) host.ledger.finish(actor, operationId, { state: "applied", status: 200, ...(task ? { taskId: task.id } : {}) });
      if (device && action === "device.revoke")
        return json(res, { signedOut: true, ...(operationId ? { operation: { id: operationId, state: "applied", replayed: false } } : {}) });
      // Already-admitted effects may finish, but a revoked device receives no new protected projection.
      if (device) {
        const currentAuth = authenticateDevice(db.db, hash(bearer));
        if (!currentAuth.ok) return json(res, { error: "Authentication required.", code: currentAuth.code }, 401);
      }
      // Voice responses are cheap: the VoiceSnapshot only, never the full dashboard.
      if (VOICE_ACTIONS.has(action)) return json(res, { data: extra.voice });
      const projected = host.viewFor(after, principal);
      if (device) {
        if (extra.agents) extra.agents = projected.agents;
        if (extra.agent) extra.agent = projected.agents?.agents.find((row) => row.id === data.id);
        if (extra.mission && typeof extra.mission === "object" && "id" in extra.mission)
          extra.mission = projected.missions?.missions.find((row) => row.id === (extra.mission as { id: string }).id);
      }
      json(res, {
        snapshot: projected,
        task: device && task ? projected.tasks.find((row) => row.id === task!.id) ?? publicTask(taskFor(task, device.id)) : task,
        pairCode,
        session,
        ...extra,
        ...(began && operationId ? { operation: { id: operationId, state: "applied", replayed: false } } : {}),
      });
    } catch (error) {
      const requestId = containment.context.getStore()?.owner.requestId;
      if (!(error instanceof CommandRefusedError) && !(error instanceof HostUnavailableError))
        await containment.contain(error, "boundary", {
          owner: { subsystem: "http-command", requestId, ...(isCommandName(action) ? { action } : {}) },
          words: () => [...wordsOf(given), ...reports.wordsAbout(given)],
        });
      const status = error instanceof HostUnavailableError ? 503 : error instanceof CodedRefusal ? error.status : 400;
      const code =
        error instanceof HostUnavailableError
          ? "HOST_UNAVAILABLE"
          : error instanceof WorkstationRequiredError
            ? "WORKSTATION_REQUIRED"
            : error instanceof ModelApprovalRequired
              ? "MODEL_APPROVAL_REQUIRED"
            : error instanceof CodedRefusal
              ? error.code
              : error instanceof CommandRefusedError
                ? "REFUSED"
                : "FAILED";
      const message =
        error instanceof HostUnavailableError
          ? error.message
          : error instanceof CommandRefusedError
            ? safeError(error, [token]).message
            : "Host command failed. Inspect operation state before retrying.";
      // A refusal executed nothing; a failure (or an unavailable Host mid-command) may have partly applied,
      // so its operation is "failed" and the client reconciles from canonical state.
      const state: OperationState = code === "FAILED" || code === "HOST_UNAVAILABLE" ? "failed" : "refused";
      if (began && operationId) host.ledger.finish(actor, operationId, { state, status, code, error: message });
      if (device && action && code !== "RATE_LIMITED") {
        const note = () => manager.emit(db.event("audit.device_refused", null, `device ${device.id}: ${action} (${code})`));
        // The phone gets its answer also while nothing can be saved; the note follows.
        try { note(); } catch (fault) { if (!passingFault(fault)) throw fault; containment.pause(note); }
      }
      json(
        res,
        {
          requestId,
          error: message,
          code,
          ...(began && operationId ? { operation: { id: operationId, state, replayed: false } } : {}),
        },
        status,
      );
    }
  };
  // Record the final boot schema only after every store has initialized. Presentation
  // stores (voice preferences, appearance, theme and widgets) also add tables; recording
  // before them makes the next installed launch reject this healthy database.
  // Boot validation still runs before any store opens, so unknown/corrupt state is refused.
  refreshStateMarker({ installed: paths.installed, data: paths.data, database: paths.database });
  attach((req, res) => {
    const requestId = randomUUID();
    res.on("error", () => {
      try {
        res.destroy();
      } catch {
        /* Disconnected client. */
      }
    });
    containment.background(
      { subsystem: "http", requestId },
      () => handler(req, res),
      () => {
        try {
          if (!res.headersSent)
            json(
              res,
              { error: "Host request failed. Inspect operation state before retrying.", requestId },
              500,
            );
          else res.destroy();
        } catch {
          res.destroy();
        }
      },
    );
  });
  writeFileSync(
    credentialPath,
    JSON.stringify({ token, port, pid: process.pid, instanceId: manager.instanceId }),
    { mode: 0o600 },
  );
  undo.push(() => ptasks.close());
  for (const stop of left) if (stop.kind.startsWith("ptask.")) ptasks.holdBack(stop.id, stop.kind === "ptask.pause" ? "pause" : "end");
  await ptasks.start();
  for (const stop of left)
    containment.background({ subsystem: "unsaved-stops" }, async () => {
      try {
        if (stop.kind === "mission.stop") await unsaved.track({ ...stop }, () => missions.stop(stop.id, stop.actor));
        else if (stop.kind.startsWith("agent.")) await agentCommand(agents, stop.kind, { id: stop.id }, stop.actor);
        else await ptaskCommand(ptasks, stop.kind, { id: stop.id }, stop.actor, connected, proactive, saveStop(stop.actor));
      } catch (error) { if (!(error instanceof CommandRefusedError)) throw error; } // it has ended by itself
      unsaved.done(stop); agents.letGo(stop.id); heldMissions.delete(stop.id);
      if (stop.kind.startsWith("ptask.")) await ptasks.takeUp(stop.id);
    });
  undo.push(() => proactive.close());
  await proactive.start();
  let closing = false;
  let closed: Promise<void> | null = null;
  const loops: { stop: () => void }[] = [];
  const close = () => {
    if (closed) return closed;
    closing = true;
    containment.leave();
    // Said first: whoever waits for this Host may lose patience and kill it, and it still was a clean stop.
    reports.goodbye();
    host.sortingStops.abort();
    for (const loop of loops) loop.stop();
    missions.deactivate();
    closed = (async () => {
      const ownedCleanup = stopOwnedChildren();
      const taskCleanupErrors: unknown[] = [];
      try {
        // M-A-3 T10: release the microphone and speaker before anything else stops.
        await host.voice.close().catch(() => undefined);
        // MA4-S2-T1: running task steps stop and are handed to recovery with their durable state intact.
        await host.modelLab.stop().catch(() => undefined);
        await host.modelStore.close();
        await host.research.close().catch(() => undefined);
        manager.bus.off("event", host.learnFromWork);
        await Promise.all([host.sorting(), host.looking()]);
        await Promise.all([host.goals.close(), host.securityRounds.close()]).catch(() => undefined); // the step in progress runs again after the restart
        await proactive.close().catch(() => undefined);
        await ptasks.close().catch(error => { taskCleanupErrors.push(error); });
        await connected.close().catch(error => { taskCleanupErrors.push(error); });
        await Promise.allSettled(
          [...manager.sessions.keys()].map((id) =>
            containment.health.operationalState === "draining"
              ? manager.failOperation(id, {
                  name: "HostFatal",
                  message:
                    "Host fatal shutdown interrupted this owned task; no session was resumed.",
                })
              : manager.stop(id, "Host shutdown stopped this owned task."),
          ),
        );
        agents.close();
        await missions.close();
      } finally {
        await ownedCleanup;
        await stopOwnedChildren();
        // M-A-3 T9R-F04: a Stop already in flight (user, Mission, runtime limit) finishes its job accounting first.
        await manager.settleStops();
        manager.dispose();
        await closeEngine(); // after the work that could still start it
      }
      await new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      });
      await containment.lastWords();
      reports.close();
      db.close();
      releaseFolder();
      process.off("SIGTERM", signalClose);
      process.off("SIGINT", signalClose);
      if (containment.health.operationalState !== "draining") options.removeProcessHandlers?.();
      if (taskCleanupErrors.length) throw new AggregateError(taskCleanupErrors, "Task resource cleanup failed during Host shutdown.");
    })();
    return closed;
  };
  containment.options.shutdown = close;
  // From here a failed start releases everything through the Host's own shutdown.
  undo.splice(0, undo.length, close);
  const signalClose = () =>
    containment.background(
      { subsystem: "shutdown" },
      async () => {
        await close();
        process.exit(0);
      },
      undefined,
      "HOST_FATAL",
    );
  process.once("SIGTERM", signalClose);
  process.once("SIGINT", signalClose);
  // Not before the lines above: until then a normal request to stop would look like an end without a goodbye.
  if (!closing) reports.started();
  server.on("error", (error) =>
    containment.background(
      { subsystem: "http" },
      () => {
        throw error;
      },
      undefined,
      "SUBSYSTEM_FAILURE",
    ),
  );
  containment.finishRecovery();
  await manager.discover();
  host.resumeUiStudio();
  const poll = async () => {
    if (closing) return;
    manager.sample(await (options.sample ?? sampleHost)());
  };
  const unavailable = () => {
    manager.samples = manager.samples.map((sample) => ({
      ...sample,
      cpu: { ...sample.cpu, utilization: null, temperatureC: null, clockMhz: null },
      gpus: sample.gpus.map((gpu) => ({
        ...gpu,
        utilization: null,
        temperatureC: null,
        note: "Sensor unavailable.",
      })),
    }));
  };
  // Every 30 s: cheap health checks; full CLI probes only when their interval is due (the registry decides).
  try {
    await poll();
  } catch (error) {
    unavailable();
    await containment.contain(error, "boundary", { owner: { subsystem: "telemetry" } });
  }
  loops.push(supervisedLoop(containment, { subsystem: "telemetry" }, poll, 3000, unavailable));
  loops.push(
    supervisedLoop(
      containment,
      { subsystem: "provider-discovery" },
      () => manager.refreshProviders(),
      30000,
      undefined,
      "SUBSYSTEM_FAILURE",
    ),
  );
  // A model removed since the last test must not be chosen. Without Ollama the goal waits for it anyway.
  void host.modelLab.refresh(AbortSignal.timeout(5_000)).catch(() => undefined).finally(() => { host.goals.resumeAll(); host.securityRounds.resumeAll(); });
  console.log(`Bunny-A Host ready on loopback (${manager.instanceId}).`);
  return { server, manager, missions, agents, projects, ptasks, proactive, connected, close, token, port, containment };
}

/** M-A-3 T10: maps one voice action to the session. Every branch is a workstation-only session operation. */
