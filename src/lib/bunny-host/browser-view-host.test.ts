import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "./http.server.ts";
import { BrowserCapability as Capability, type BrowserCapability } from "../bunny-missions/capabilities/browser.server.ts";
import { BrowserLive } from "../bunny-missions/capabilities/browser-live.server.ts";
import { BrowserSessions } from "./ma4/connectors/browser.server.ts";

const listen = async (handler: RequestListener) => { const server = createServer(handler); await new Promise<void>((done) => server.listen(0, "127.0.0.1", done)); return { server, port: (server.address() as { port: number }).port, close: () => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }) }; };
const files = (folder: string): string[] => readdirSync(folder).flatMap((name) => { const path = join(folder, name); return statSync(path).isDirectory() ? files(path) : [path]; });

test("the workstation sees the page Bunny is on; a paired phone and a stranger do not, and no picture is stored", { timeout: 90_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "bunny-browser-view-")), root = join(directory, "project"); mkdirSync(root);
  const site = await listen((req, res) => { res.setHeader("content-type", "text/html"); res.end(req.url === "/stuck" ? "<title>Stuck</title><input oninput='for(;;);'>" : "<title>Opening hours</title><h1>Museum</h1><label>Search <input></label>"); });
  const probe = await listen((_req, res) => res.end()); await probe.close();
  const host = await startHost({ dataDirectory: directory, root, port: probe.port, adapters: [], missions: { browser: { allowLoopback: true } } });
  t.after(async () => { await host.close(); await site.close(); rmSync(directory, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${probe.port}`;
  const get = (path: string, token?: string) => fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const post = async (path: string, body: unknown) => (await (await fetch(base + path, { method: "POST", headers: { authorization: `Bearer ${host.token}`, "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as Record<string, never>;
  assert.deepEqual(await (await get("/browser", host.token)).json(), { sessions: [], picture: null });

  const browser = host.missions.bus.adapters.get("browser") as BrowserCapability;
  try { await browser.ensure(); } catch (error) { t.skip((error as Error).message); return; }
  const run = (action: string, params: Record<string, unknown>) => browser.execute(action, params, { signal: AbortSignal.timeout(20_000), timeoutMs: 15_000, missionId: "m-1", dataDirectory: directory } as never);
  assert.equal((await run("browser.navigate", { url: `http://127.0.0.1:${site.port}/hours?token=secret-word` })).ok, true);
  assert.equal((await run("browser.type", { label: "Search", text: "typed-secret" })).ok, true);
  const seen = await (await get("/browser?id=mission:m-1", host.token)).json() as { sessions: { workId: string; open: boolean; title: string; steps: { text: string; state: string }[] }[]; picture: { data: string } };
  assert.deepEqual([seen.sessions.length, seen.sessions[0]!.workId, seen.sessions[0]!.open, seen.sessions[0]!.title], [1, "m-1", true, "Opening hours"]);
  assert.deepEqual(seen.sessions[0]!.steps.map((step) => [step.text, step.state]), [[`Opening 127.0.0.1:${site.port}/hours`, "done"], ["Filling in “Search”", "done"]]);
  const picture = Buffer.from(seen.picture.data, "base64");
  assert.deepEqual([...picture.subarray(0, 3)], [0xff, 0xd8, 0xff], "a JPEG picture");

  const created = await post("/command", { action: "pairing.create", data: {} }) as unknown as { data?: { pairCode: string }; pairCode?: string };
  const phone = (await post("/pair", { code: created.data?.pairCode ?? created.pairCode, name: "Phone" }) as unknown as { token: string }).token;
  assert.ok(phone);
  const refused = await get("/browser?id=mission:m-1", phone), said = await refused.text();
  assert.ok(refused.status >= 400 && refused.status < 500, String(refused.status)); assert.ok(!said.includes("Opening") && !said.includes("sessions"));
  assert.equal((await get("/browser")).status, 401);
  assert.ok(!(await (await get("/state", phone)).text()).includes("Opening hours"));
  for (const path of files(directory).filter((path) => !path.includes("browser-profile"))) { const bytes = readFileSync(path); assert.ok(!bytes.includes(picture.subarray(0, 600)) && !bytes.includes(seen.picture.data.slice(0, 200)), path); }
  // Another Mission in the same browser has a tab of its own: the first one stays on its page.
  const mine = seen.picture.data, other = (action: string, params: Record<string, unknown>) => browser.execute(action, params, { signal: AbortSignal.timeout(20_000), timeoutMs: 15_000, missionId: "m-2", dataDirectory: directory } as never);
  await other("browser.navigate", { url: `http://127.0.0.1:${site.port}/stuck` });
  const first = await (await get("/browser?id=mission:m-1", host.token)).json() as typeof seen;
  assert.deepEqual(first.sessions.map((one) => [one.workId, one.open, one.title]), [["m-2", true, ""], ["m-1", true, "Opening hours"]]); assert.ok(first.picture.data.length > 0 && mine.length > 0);
  // Its page hangs for good while the owner looks: the work's step and the view both go on.
  void other("browser.type", { selector: "input", text: "x" }).catch(() => {}); await new Promise((done) => setTimeout(done, 500));
  const began = Date.now(); await other("browser.wait", { state: "load" }); assert.ok(Date.now() - began < 1_500, "the step does not wait for the view");
  assert.equal((await get("/browser?id=mission:m-2", host.token)).status, 200); assert.ok(Date.now() - began < 6_000);
  await browser.close();
  const after = await (await get("/browser?id=mission:m-1", host.token)).json() as typeof seen;
  assert.ok(after.sessions.every((one) => !one.open)); assert.ok(after.picture, "the last picture stays while Bunny runs");
});

test("Connected Tasks and Missions with their own browser are in the view too", { timeout: 60_000 }, async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "bunny-browser-view-")), live = new BrowserLive();
  const site = await listen((_req, res) => { res.setHeader("content-type", "text/html"); res.end("<title>Trains</title>"); }), url = `http://127.0.0.1:${site.port}/`, origins = [url.slice(0, -1)];
  const tasks = new BrowserSessions({ dataDirectory: directory, allowLoopback: true, live }), shared = new Capability(directory, { allowLoopback: true, live });
  t.after(async () => { await tasks.closeAll(); await shared.close(); await site.close(); rmSync(directory, { recursive: true, force: true }); });
  try { await shared.ensure(); } catch (error) { t.skip((error as Error).message); return; }
  const context = { signal: AbortSignal.timeout(20_000), timeoutMs: 15_000, missionId: null };
  await tasks.with("p-1", origins, (cap) => cap.execute("browser.navigate", { url }, context as never));
  assert.equal((await shared.execute("browser.navigate", { url }, { ...context, missionId: "m-3", crossApp: true, browserOrigins: origins } as never)).ok, true);
  assert.deepEqual((await live.view()).sessions.map((one) => [one.id, one.open]), [["mission:m-3", true], ["ptask:p-1", true]]);
  const seen = await live.view("ptask:p-1"); assert.ok(seen.picture); assert.equal(seen.sessions[1]!.title, "Trains");
});
