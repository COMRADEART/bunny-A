import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostDatabase } from "./persistence.server.ts";
import { TaskManager } from "./manager.server.ts";
import { bunnyRoute } from "./router.ts";
import { OllamaAdapter, providerBase, parseAgentEvent } from "./adapters.server.ts";
import { ModelCapabilityRegistry } from "./model-capability.server.ts";
import { taskStatus } from "./presentation.ts";
import { startHost } from "./http.server.ts";
import { validateConstraints, validateSubmit, FailureLimiter } from "./http-io.server.ts";
import type { AdapterHooks, AdapterResult, ProviderAdapter } from "./contracts.ts";
import type { OrchTask, ProviderLive } from "../orch/types.ts";

function ready(id: "claude"|"ollama"="claude"):ProviderLive {return {...providerBase(id),installed:true,authenticated:true,availability:"ready",capabilities:id === "ollama" ? ["text"] : ["filesystem","terminal","text"],current_model:id === "ollama" ? "test" : null};}
function fakeAdapter() {
  const launched: { task:OrchTask; finish:(result:AdapterResult)=>void; hooks:AdapterHooks; stopped:boolean }[]=[];
  const adapter:ProviderAdapter={id:"claude",detect:async()=>ready(),launch:(task,hooks)=>{
    let finish!:(result:AdapterResult)=>void;const done=new Promise<AdapterResult>(resolve=>finish=resolve);
    const session={task,finish,hooks,stopped:false};launched.push(session);
    return {done,stop:async()=>{session.stopped=true;finish({ok:false,output:"",stopped:true});}};
  }};
  return {adapter,launched};
}
const flush=()=>new Promise(resolve=>setTimeout(resolve,10));
test("Host owns approved concurrent jobs across client snapshots; duplicate approval refused",async()=>{
  const db=new HostDatabase(":memory:");const fake=fakeAdapter();const host=new TaskManager(db,process.cwd(),[fake.adapter]);await host.discover();
  const a=host.submit({prompt:"First task",mode:"balanced"}),b=host.submit({prompt:"Second task",mode:"fast"});
  assert.equal(fake.launched.length,0);assert.equal(a.state,"waiting_for_approval");
  host.approve(a.id);host.approve(b.id);assert.equal(host.snapshot().tasks.filter(t=>t.state==="running").length,2);
  assert.throws(()=>host.approve(a.id),/duplicate/);
  // An entirely new UI reads registry state; no in-flight promise belongs to it.
  assert.equal(host.snapshot().tasks.find(t=>t.id===a.id)!.state,"running");
  fake.launched[0].hooks.output("Real captured output");await new Promise(r=>setTimeout(r,400));assert.match(db.get(a.id).output,/captured/);
  await host.stop(a.id);await flush();assert.equal(fake.launched[0].stopped,true);assert.equal(fake.launched[1].stopped,false);
  fake.launched[1].finish({ok:true,output:"B completed",exitCode:0});await flush();
  assert.equal(db.get(a.id).state,"stopped");assert.equal(db.get(b.id).state,"completed");assert.equal(db.get(b.id).exitCode,0);
  assert.equal(host.snapshot().performance[0].verified,0);db.close();
});
test("SQLite retains approval, results and replay events after reopen",async()=>{
  const root=mkdtempSync(join(tmpdir(),"bunny-registry-"));const path=join(root,"host.sqlite");
  try {const db=new HostDatabase(path);const fake=fakeAdapter();const host=new TaskManager(db,process.cwd(),[fake.adapter]);await host.discover();const task=host.submit({prompt:"Persisted task",mode:"deep"});const cursor=db.cursor();db.close();
    const reopened=new HostDatabase(path);assert.equal(reopened.get(task.id).state,"waiting_for_approval");assert.ok(reopened.events().some(e=>e.type==="approval.required"));assert.equal(reopened.cursor(),cursor);assert.deepEqual(reopened.events(cursor),[]);reopened.close();
  } finally {rmSync(root,{recursive:true,force:true});}
});
test("hard constraints and overrides fail closed; privacy preference does not exclude cloud",()=>{
  const providers=[ready(),ready("ollama")];
  assert.equal(bunnyRoute({prompt:"local only rewrite text",mode:"deep",providers}).recommended_provider,"ollama");
  assert.throws(()=>bunnyRoute({prompt:"local only modify code",mode:"balanced",providers,constraints:{requiresFilesystem:true}}),/hard constraints/);
  assert.throws(()=>bunnyRoute({prompt:"text",mode:"balanced",providers,constraints:{providerDenylist:["claude"]},override:"claude"}),/not eligible/);
  assert.equal(bunnyRoute({prompt:"private architecture analysis",mode:"deep",providers}).recommended_provider,"claude");
  assert.throws(()=>bunnyRoute({prompt:"text",mode:"fast",providers:[{...ready(),availability:"authentication_required"}]}),/No ready/);
});
test("task inputs reject unknown modes, constraint types and unbounded runtime",()=>{
  assert.throws(()=>validateSubmit({prompt:"x",mode:"turbo"}));assert.throws(()=>validateSubmit({prompt:"",mode:"fast"}));
  assert.throws(()=>validateConstraints({localOnly:"true"}));assert.throws(()=>validateConstraints({maxRuntimeMs:0}));assert.throws(()=>validateConstraints({unrecognized:true}));
});
test("legacy migration is idempotent and never fabricates a running session",async()=>{
  const db=new HostDatabase(":memory:");const fake=fakeAdapter();const host=new TaskManager(db,process.cwd(),[fake.adapter]);await host.discover();const original=host.submit({prompt:"Old task",mode:"balanced"});
  const imported={...original,id:"legacy",state:"running" as const};host.importLegacy([imported],[]);host.importLegacy([imported],[]);
  assert.equal(db.tasks().filter(t=>t.id==="legacy").length,1);assert.equal(db.get("legacy").state,"stopped");assert.equal(fake.launched.length,0);db.close();
});
test("CLI normalization reports real tool events and explicit session IDs",()=>{
  const events:string[]=[];let output="",session="";
  const hooks:AdapterHooks={event:(type)=>events.push(type),output:text=>output+=text,session:id=>session=id ?? session};
  parseAgentEvent("claude",{session_id:"owned-session",message:{content:[{type:"tool_use",name:"Read",input:{file_path:"a.ts"}},{type:"text",text:"Result"}]}},hooks);
  assert.deepEqual(events,["agent.reading"]);assert.equal(output,"Result");assert.equal(session,"owned-session");
});
test("thermal warnings use real readings, deduplicate and never stop by default",async()=>{
  const db=new HostDatabase(":memory:");const fake=fakeAdapter();const host=new TaskManager(db,process.cwd(),[fake.adapter]);await host.discover();const task=host.submit({prompt:"Work",mode:"balanced"});host.approve(task.id);
  const sample={at:Date.now(),cpu:{utilization:20,clockMhz:null,temperatureC:null},memory:{usedBytes:1,availableBytes:1,totalBytes:2},gpus:[{name:"Detected GPU",utilization:20,memoryUsedBytes:null,memoryTotalBytes:null,temperatureC:90,powerW:null,note:null}],notes:[]};
  host.sample(sample);host.sample(sample);assert.equal(db.events().filter(e=>e.type==="thermal.warning").length,1);assert.equal(fake.launched[0].stopped,false);
  host.sample({...sample,gpus:[{...sample.gpus[0],temperatureC:70}]});assert.ok(db.events().some(e=>e.type==="thermal.resolved"));
  assert.throws(()=>host.configureThermal(1000,85,false));await host.stop(task.id);await flush();db.close();
});
test("Host HTTP authentication, pairing revocation and approval validation",async()=>{
  const directory=mkdtempSync(join(tmpdir(),"bunny-http-"));
  const host=await startHost({dataDirectory:directory,port:43129,root:process.cwd()});
  const url="http://127.0.0.1:43129";
  const command=async(action:string,data:unknown={},token=host.token)=>fetch(`${url}/command`,{method:"POST",headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},body:JSON.stringify({action,data})});
  try {
    assert.equal((await fetch(`${url}/state`)).status,401);
    assert.equal((await fetch(`${url}/state`,{headers:{authorization:`Bearer ${host.token}`,origin:"https://evil.example"}})).status,403);
    assert.equal((await command("approve",{id:"unknown"})).status,400);
    const code=(await (await command("pairing.create")).json()).pairCode;
    const pair=await fetch(`${url}/pair`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code,name:"Test phone"})});const device=await pair.json();assert.equal(pair.status,200);
    assert.equal((await fetch(`${url}/state`,{headers:{authorization:`Bearer ${device.token}`}})).status,200);
    assert.equal((await command("project.add",{name:"Forbidden",path:process.cwd()},device.token)).status,400);
    await command("device.revoke",{id:device.deviceId});
    assert.equal((await fetch(`${url}/state`,{headers:{authorization:`Bearer ${device.token}`}})).status,401);
    assert.equal((await fetch(`${url}/pair`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({code,name:"Again"})})).status,403);
  } finally {await host.close();rmSync(directory,{recursive:true,force:true});}
});
test("Codex recoverable errors do not decide the outcome; failed turns do",()=>{
  const events:{type:string;detail:string}[]=[];
  const hooks:AdapterHooks={event:(type,detail)=>events.push({type,detail}),output:()=>{},session:()=>{}};
  parseAgentEvent("codex",{type:"error",message:"Reconnecting... 2/5"},hooks);
  assert.deepEqual(events.map(e=>e.type),["agent.warning"]);
  parseAgentEvent("codex",{type:"turn.failed",error:{message:"Quota exceeded"}},hooks);
  assert.deepEqual(events.at(-1),{type:"agent.error",detail:"Quota exceeded"});
});
test("streamed output is coalesced into one write instead of one per chunk",async()=>{
  const db=new HostDatabase(":memory:");const fake=fakeAdapter();const host=new TaskManager(db,process.cwd(),[fake.adapter]);await host.discover();
  const task=host.submit({prompt:"Work",mode:"balanced"});host.approve(task.id);
  const before=db.events().filter(e=>e.type==="agent.output").length;
  for(let i=0;i<200;i++) fake.launched[0].hooks.output("tok ");
  assert.equal(db.events().filter(e=>e.type==="agent.output").length,before);
  await new Promise(r=>setTimeout(r,450));
  assert.equal(db.events().filter(e=>e.type==="agent.output").length,before+1);
  const current=db.get(task.id);assert.equal(current.output,"tok ".repeat(200));assert.ok(current.logs.length<10);
  fake.launched[0].finish({ok:true,output:"done"});await new Promise(r=>setTimeout(r,20));db.close();
});
test("a failed background stop is reported instead of crashing the Host",async()=>{
  const db=new HostDatabase(":memory:");const fake=fakeAdapter();const host=new TaskManager(db,process.cwd(),[fake.adapter]);await host.discover();
  const task=host.submit({prompt:"Work",mode:"balanced"});host.approve(task.id);
  fake.launched[0].finish({ok:true,output:"done"});await new Promise(r=>setTimeout(r,20));
  host.stopInBackground(task.id,"late");await new Promise(r=>setTimeout(r,20));
  assert.ok(db.events().some(e=>e.type==="task.stop_failed"&&e.taskId===task.id));db.close();
});
test("pairing limiter counts failures only, never extends a lockout and resets on success",()=>{
  const limiter=new FailureLimiter(3,1000);
  limiter.fail("a",0);limiter.fail("a",10);assert.equal(limiter.blocked("a",20),false);
  limiter.fail("a",30);assert.equal(limiter.blocked("a",40),true);
  assert.equal(limiter.blocked("a",50),true);assert.equal(limiter.blocked("b",50),false);
  assert.equal(limiter.blocked("a",1001),false,"blocked polls must not push the window out");
  limiter.fail("c",2000);limiter.succeed("c");assert.equal(limiter.entries.has("c"),false);
});

// ── time limits: a local answer may take its time while it keeps writing ─────
type Session = { task: OrchTask; finish: (result: AdapterResult) => void; hooks: AdapterHooks; stopped: boolean };
type Submitted = Parameters<TaskManager["submit"]>;
const QUIET = "Runtime limit reached. No new text for 2 minutes.", TOTAL = "Runtime limit reached. One answer may take 15 minutes.";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A Host with one local service: "test" answers here, "proxied" and "big:cloud" are hosted tags of it. Its limits are milliseconds. */
async function localHost(options: { model?: string; quietMs?: number; totalMs?: number; adapters?: ProviderAdapter[]; facts?: boolean; sessionDirectory?: string } = {}) {
  const db = new HostDatabase(":memory:"), launched: Session[] = [];
  const fake = (live: ProviderLive): ProviderAdapter => ({ id: live.id, detect: async () => live, launch: (task, hooks) => {
    let finish!: (result: AdapterResult) => void; const done = new Promise<AdapterResult>((resolve) => (finish = resolve));
    const session: Session = { task, finish, hooks, stopped: false }; launched.push(session);
    return { done, stop: async () => { session.stopped = true; finish({ ok: false, output: "", stopped: true }); } };
  } });
  const local = { ...ready("ollama"), current_model: options.model ?? "test", models: ["test", "proxied", "big:cloud"], remoteModels: ["proxied", "big:cloud"] };
  // Made-up model facts, or none: the registry's own probes would ask this computer's Ollama.
  const modelRegistry = new ModelCapabilityRegistry(db, options.facts
    ? { availableProviders: () => ["ollama", "claude"], ollamaProbe: async () => ({ up: true, models: ["test"], remote: [] }), ollamaShow: async () => ({ capabilities: ["completion"], context_length: 8192 }), ollamaPs: async () => ({ models: [] }) }
    : { availableProviders: () => [] });
  const host = new TaskManager(db, process.cwd(), options.adapters ?? [fake(local), fake(ready())], { modelRegistry, sessionDirectory: options.sessionDirectory });
  await host.discover();
  Object.assign(host.localAnswerLimits, { quietMs: options.quietMs ?? 200, totalMs: options.totalMs ?? 60_000 });
  const start = (input: Partial<Submitted[0]> = {}, delegated?: Submitted[1]) => { const task = host.submit({ prompt: "Tell a long story", mode: "balanced", override: "ollama", ...input }, delegated); host.approve(task.id); return task.id; };
  const ended = async (id: string) => { for (let n = 0; n < 200 && !["completed", "failed", "stopped"].includes(db.get(id).state); n++) await wait(10); return db.get(id); };
  /** Writes every 20 ms until `ms` have passed or the task has ended. */
  const write = async (id: string, ms: number) => { for (const end = Date.now() + ms; Date.now() < end && db.get(id).state === "running"; await wait(20)) launched.at(-1)!.hooks.output("word "); };
  const timers = () => [host.runtimeTimers.size, host.quietTimers.size];
  return { db, host, launched, start, ended, write, timers };
}
test("a local answer may be silent for 2 minutes and take 15 in all, and the adapter is told the 15", async () => {
  const { db, host, launched, start, timers } = await localHost();
  try {
    Object.assign(host.localAnswerLimits, new TaskManager(new HostDatabase(":memory:"), process.cwd(), []).localAnswerLimits);
    assert.deepEqual(host.localAnswerLimits, { quietMs: 2 * 60_000, totalMs: 15 * 60_000 });
    const id = start();
    assert.equal(launched[0].task.maxRuntimeMs, 15 * 60_000, "its own timer never fires before the Host's");
    assert.deepEqual(timers(), [1, 1]);
    await host.stop(id);
  } finally { db.close(); }
});
test("a local answer that keeps writing goes on past the quiet limit, and stops once it falls silent", async () => {
  const { db, launched, start, ended, write, timers } = await localHost();
  try {
    const id = start();
    await write(id, 700);
    assert.equal(db.get(id).state, "running", "three times the quiet limit, but never silent for long");
    const task = await ended(id);
    assert.deepEqual([task.state, task.stopReason, launched[0].stopped], ["stopped", QUIET, true]);
    assert.match(task.output, /^word word /, "what was written stays");
    assert.equal(taskStatus(task).label, "Stopped · runtime limit reached");
    await flush();
    assert.deepEqual(timers(), [0, 0]);
  } finally { db.close(); }
});
test("a local answer that never begins stops at the quiet limit: queueing and loading count as silence", async () => {
  const { db, launched, start, ended } = await localHost({ quietMs: 60 });
  try {
    const id = start();
    // What the adapter reports while it waits is no text, and neither is an empty piece of an answer.
    for (let n = 0; n < 6; n++) { launched[0].hooks.event("agent.started", "Ollama generation requested"); launched[0].hooks.output(""); await wait(20); }
    assert.equal((await ended(id)).stopReason, QUIET);
  } finally { db.close(); }
});
test("a local answer stops at the total limit even while it is still writing", async () => {
  const { db, start, ended, write, timers } = await localHost({ quietMs: 5_000, totalMs: 200 });
  try {
    const id = start();
    await write(id, 3_000);
    assert.equal((await ended(id)).stopReason, TOTAL);
    await flush();
    assert.deepEqual(timers(), [0, 0]);
  } finally { db.close(); }
});
test("a limit in the request holds for a local answer as before, however much it writes", async () => {
  const { db, launched, start, ended, write, timers } = await localHost({ quietMs: 20 });
  try {
    const id = start({ constraints: { maxRuntimeMs: 250 } });
    assert.equal(launched[0].task.maxRuntimeMs, 250);
    assert.deepEqual(timers(), [1, 0]);
    await wait(100);
    assert.equal(db.get(id).state, "running", "silence does not matter here");
    await write(id, 3_000);
    assert.equal((await ended(id)).stopReason, "Runtime limit reached.");
  } finally { db.close(); }
});
for (const [who, options, input, delegated] of [
  ["a hosted tag", { model: "big:cloud" }, {}],
  ["a hosted model with an ordinary name", { model: "proxied" }, {}],
  ["another provider", {}, { override: "claude" }],
  ["a mission's step", {}, {}, { missionId: "m", stepId: "s", executionScope: { access: "read" } }],
] as [string, Parameters<typeof localHost>[0], Partial<Submitted[0]>, Submitted[1]?][]) test(`${who} keeps the one fixed limit`, async () => {
  const { db, host, launched, start, timers } = await localHost({ ...options, quietMs: 20, totalMs: 40 });
  try {
    host.missionScopeCheck = () => null;
    // The Host starts no hosted tag today (`connections.ts`: dispatch false). Should it ever, the fixed limit must hold.
    const evaluate = host.connections.evaluate.bind(host.connections);
    host.connections.evaluate = (request, own) => evaluate({ ...request, ...(request.provider === "ollama" ? { model: "test" } : {}) }, own);
    const id = start(input, delegated);
    assert.equal(launched[0].task.maxRuntimeMs, 120_000);
    assert.deepEqual(timers(), [1, 0]);
    await wait(120);
    assert.equal(db.get(id).state, "running", "neither local limit applies");
    await host.stop(id);
  } finally { db.close(); }
});
test("a long job of another provider ends when nothing is heard of it, and any sign of life counts", async () => {
  const { db, host, launched, start, ended, timers } = await localHost();
  try {
    assert.equal(host.workQuietMs, 20 * 60_000); host.workQuietMs = 200;
    const long = { override: "claude" as const, constraints: { maxRuntimeMs: 60 * 60_000 } };
    const id = start(long); assert.deepEqual(timers(), [1, 1]);
    for (const end = Date.now() + 600; Date.now() < end; await wait(20)) launched.at(-1)!.hooks.raw?.("stdout", "{}");
    assert.equal(db.get(id).state, "running", "a tool that writes is a sign of life");
    assert.equal((await ended(id)).stopReason, "Runtime limit reached. No sign of work for 20 minutes."); assert.deepEqual(timers(), [0, 0]);
    host.workQuietMs = 20 * 60_000; const short = start({ override: "claude", constraints: { maxRuntimeMs: 10 * 60_000 } }); assert.deepEqual(timers(), [1, 0], "a short limit is enough"); await host.stop(short);
    host.missionScopeCheck = () => null; const waiting = start({ constraints: { maxRuntimeMs: 30 * 60_000 } }, { missionId: "m", stepId: "s", executionScope: { access: "read" } });
    assert.deepEqual(timers(), [1, 0], "a model of this computer may wait for its turn"); await host.stop(waiting);
  } finally { db.close(); }
});
test("no limit is left behind when a local answer ends, is stopped, or the Host closes", async () => {
  const { db, host, launched, start, timers } = await localHost({ quietMs: 5_000 });
  try {
    start(); launched[0].finish({ ok: true, output: "done" }); await flush();
    assert.deepEqual(timers(), [0, 0], "after its end");
    await host.stop(start()); await flush();
    assert.deepEqual(timers(), [0, 0], "after a Stop");
    const id = start();
    assert.deepEqual(timers(), [1, 1]);
    host.dispose();
    assert.deepEqual(timers(), [0, 0], "on shutdown");
    launched[2].hooks.output("late");
    assert.deepEqual(timers(), [0, 0], "late text starts none");
    await host.shutdown();
    assert.equal(db.get(id).state, "running", "the next start records the interruption");
  } finally { db.close(); }
});
test("each attempt gets the limits of the model it runs on, and a repeat gets them anew", async () => {
  const { db, host, launched, start, timers } = await localHost({ quietMs: 5_000, facts: true });
  try {
    const id = start({ override: "auto", executionScope: { access: "read" } });
    const next = async (error: string) => { const n = launched.length; launched[n - 1].finish({ ok: false, output: "", error }); for (let i = 0; i < 100 && launched.length === n; i++) await wait(10); return launched.at(-1)!.task; };
    assert.deepEqual([launched[0].task.provider, launched[0].task.maxRuntimeMs, ...timers()], ["claude", 120_000, 1, 0]);
    const moved = await next("HTTP 429 rate limit");
    assert.deepEqual([launched.length, moved.provider, moved.maxRuntimeMs, ...timers()], [2, "ollama", 60_000, 1, 1], db.get(id).error ?? "");
    const first = [host.runtimeTimers.get(id), host.quietTimers.get(id)];
    const again = await next("fetch failed: ECONNRESET");
    assert.deepEqual([launched.length, again.provider, again.maxRuntimeMs, ...timers()], [3, "ollama", 60_000, 1, 1], db.get(id).error ?? "");
    assert.ok(host.runtimeTimers.get(id) !== first[0] && host.quietTimers.get(id) !== first[1], "new timers, not what was left of the first");
    await host.stop(id);
  } finally { db.close(); }
});
/** Stands in for this computer's Ollama: every 10 ms it sends what `next` gives, and nothing for null. It never ends by itself. */
async function withOllama(next: () => { response?: string; thinking?: string } | null, run: () => Promise<void>) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).endsWith("/api/generate")) return new Response(JSON.stringify({ version: "1", models: [{ name: "test" }] }));
    let timer: ReturnType<typeof setInterval>;
    return new Response(new ReadableStream({
      start(stream) {
        timer = setInterval(() => { const part = next(); if (part) stream.enqueue(new TextEncoder().encode(`${JSON.stringify({ model: "test", response: "", ...part, done: false })}\n`)); }, 10);
        init!.signal!.addEventListener("abort", () => { clearInterval(timer); stream.error(new Error("aborted")); });
      },
      cancel() { clearInterval(timer); },
    }));
  }) as typeof fetch;
  try { await run(); } finally { globalThis.fetch = realFetch; }
}
test("with the real local adapter the Host's reason wins over the adapter's own timer", () => withOllama(() => ({ response: "word " }), async () => {
  const { db, start, ended } = await localHost({ adapters: [new OllamaAdapter()], totalMs: 400 });
  try {
    const task = await ended(start());
    assert.deepEqual([task.state, task.stopReason], ["stopped", TOTAL]);
    assert.match(task.output, /^word word /);
  } finally { db.close(); }
}));
test("a local model that thinks is not silent, and its thoughts are kept nowhere", async () => {
  const folder = mkdtempSync(join(tmpdir(), "bunny-thinking-"));
  let phase: "thinks" | "answers" | "silent" = "thinks", thoughts = 0;
  const next = () => { if (phase === "thinks") { thoughts++; return { thinking: "SECRET-THOUGHT " }; } if (phase === "silent") return null; phase = "silent"; return { response: "word " }; };
  await withOllama(next, async () => {
    const { db, host, start, ended } = await localHost({ adapters: [new OllamaAdapter()], sessionDirectory: folder });
    try {
      const id = start(), shown: unknown[] = [];
      host.onTaskOutput(id, (event) => shown.push(event));
      while (thoughts < 4) await wait(5);
      const rows = db.taskEvents(id).length;
      await wait(700);
      assert.equal(db.get(id).state, "running", "three times the quiet limit with nothing but thoughts");
      assert.ok(thoughts > 20 && db.taskEvents(id).length === rows, "no event is written for a thought");
      assert.deepEqual([shown, db.get(id).output], [[], ""]);
      phase = "answers";
      const task = await ended(id);
      assert.deepEqual([task.state, task.stopReason, task.output], ["stopped", QUIET, "word "]);
      const tables = db.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
      const kept = [JSON.stringify(shown), ...tables.map(({ name }) => JSON.stringify(db.db.prepare(`SELECT * FROM "${name}"`).all())), ...readdirSync(folder).map((name) => readFileSync(join(folder, name), "utf8"))];
      assert.ok(kept.some((text) => text.includes("word ")) && !kept.some((text) => text.includes("SECRET-THOUGHT")));
    } finally { db.close(); }
  });
  rmSync(folder, { recursive: true, force: true });
});
test("a local model that only thinks still stops at the total limit", () => withOllama(() => ({ thinking: "round and round " }), async () => {
  const { db, start, ended } = await localHost({ adapters: [new OllamaAdapter()], totalMs: 500 });
  try {
    const task = await ended(start());
    assert.deepEqual([task.state, task.stopReason, task.output], ["stopped", TOTAL, ""]);
  } finally { db.close(); }
}));
