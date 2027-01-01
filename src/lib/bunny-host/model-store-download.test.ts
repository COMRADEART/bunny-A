import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ModelStore, type ModelStoreDeps } from "./model-store.server.ts";

const GB = 1e9;
const manifest = (size: number) => Response.json({ layers: [{ mediaType: "application/vnd.ollama.image.model", size }, { mediaType: "application/vnd.ollama.image.license", size: 1000, digest: `sha256:${"a".repeat(64)}` }] });
const SIZES: Record<string, number> = { "library/qwen3.5/manifests/9b": 6.6 * GB, "library/qwen3.5/manifests/4b": 3.3 * GB, "library/gpt-oss/manifests/120b": 65 * GB, "Qwen/Q-GGUF/manifests/Q4_K_M": 5 * GB };

async function shop(more: Partial<ModelStoreDeps> = {}, folder = mkdtempSync(join(tmpdir(), "bunny-model-store-"))) {
  const pulls: { model: string; send(...lines: object[]): void; end(): void; res: ServerResponse; gone: boolean }[] = [], installed = new Map([["old:1b", 1 * GB]]), asked: string[] = [], events: string[] = [];
  const server = createServer(async (req, res) => {
    let body = ""; for await (const part of req) body += part;
    if (req.url === "/api/tags") return void res.end(JSON.stringify({ models: [...installed].map(([name, size]) => ({ name, size })) }));
    const { model } = JSON.parse(body) as { model: string };
    if (req.url === "/api/delete" && req.method === "DELETE") { res.statusCode = installed.delete(model) ? 200 : 404; return void res.end(); }
    const pull = { model, res, gone: false, send: (...lines: object[]) => { for (const line of lines) res.write(`${JSON.stringify(line)}\n`); }, end: () => { installed.set(model, 1); pull.send({ status: "success" }); res.end(); } };
    res.on("close", () => { pull.gone = true; });
    pulls.push(pull); pull.send({ status: "pulling manifest" });
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const deps: ModelStoreDeps = {
    stateFile: join(folder, "model-store.json"), base: () => `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    computer: async () => ({ memory: 32 * 2 ** 30, diskFree: 600 * GB, graphics: null }),
    fetch: async (url) => { asked.push(url); if (url.includes("/qwen3.5/blobs/sha256:a")) return new Response("\n  Apache License\nVersion 2.0\n"); const size = Object.entries(SIZES).find(([path]) => url.endsWith(path))?.[1]; return size ? manifest(size) : new Response("{}", { status: 404 }); },
    busy: () => null, thinking: async () => ({ levels: [], level: null }), changed: async () => { events.push("changed"); }, onUpdate: (type, detail) => events.push(`${type} ${detail}`), ...more,
  };
  const store = new ModelStore(deps);
  const until = async (what: string, check: () => unknown) => { for (let i = 0; i < 400; i++) { if (check()) return; await new Promise((later) => setTimeout(later, 10)); } assert.fail(`never: ${what}: ${JSON.stringify(store.snapshot().downloads)}`); };
  const row = (name: string) => store.snapshot().downloads.find((one) => one.name === name);
  const close = async () => { await store.close(); server.closeAllConnections(); await new Promise((done) => server.close(done)); };
  return { store, deps, folder, pulls, installed, asked, events, until, row, close, server };
}
const done = (folder: string) => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

test("the page: this computer, exact sizes, what fits, and what is installed", async () => {
  const s = await shop();
  try {
    assert.equal(s.asked.length, 0, "nothing is asked before the owner opens the page");
    await s.store.open();
    const page = s.store.snapshot(), one = (name: string) => page.suggested.find((row) => row.name === name)!;
    assert.deepEqual([one("qwen3.5:9b").fit, one("gpt-oss:120b").fit, one("gemma4:e4b").fit], ["well", "big", null]);
    assert.equal(one("qwen3.5:9b").size, 6.6 * GB + 1000);
    assert.deepEqual([one("qwen3.5:9b").licence, one("gpt-oss:120b").licence], ["Apache License", null]);
    assert.deepEqual(page.installed, [{ name: "old:1b", size: 1 * GB, fit: "well", levels: [], level: null }]);
    assert.ok(s.asked.every((url) => url.startsWith("https://registry.ollama.ai/v2/")));
  } finally { await s.close(); done(s.folder); }
});

test("a download adds up its parts, the next one waits for it, and the new model is found at once", async () => {
  const s = await shop();
  try {
    await s.store.download("qwen3.5:9b"); await s.store.download("qwen3.5:4b");
    await assert.rejects(s.store.download("Qwen3.5:9B"), /already being downloaded/);
    await s.until("it began", () => s.pulls.length === 1);
    s.pulls[0]!.send({ status: "pulling a", digest: "sha256:a", total: 5 * GB, completed: 2 * GB }, { status: "pulling b", digest: "sha256:b", total: GB, completed: GB }, { status: "pulling a", digest: "sha256:a", total: 5 * GB, completed: 3 * GB });
    await s.until("4 GB are there", () => s.row("qwen3.5:9b")?.got === 4 * GB);
    assert.equal(s.row("qwen3.5:4b")?.status, "waiting"); assert.equal(s.pulls.length, 1);
    s.pulls[0]!.end();
    await s.until("the second began", () => s.pulls.length === 2);
    assert.equal(s.row("qwen3.5:9b")?.status, "done");
    assert.ok(s.store.snapshot().installed.some((row) => row.name === "qwen3.5:9b"));
    assert.ok(s.events.includes("models.done qwen3.5:9b") && s.events.includes("changed"));
  } finally { await s.close(); done(s.folder); }
});

test("stop ends it at Ollama too, continue goes on, and a second stop takes it off the list", async () => {
  const s = await shop();
  try {
    await s.store.download("qwen3.5:9b"); await s.until("it began", () => s.pulls.length === 1);
    s.pulls[0]!.send({ status: "x", digest: "sha256:a", completed: 2 * GB }); await s.until("2 GB", () => s.row("qwen3.5:9b")?.got === 2 * GB);
    s.store.stop("qwen3.5:9b"); assert.equal(s.row("qwen3.5:9b")?.status, "stopped");
    await s.until("Ollama noticed", () => s.pulls[0]!.gone);
    await s.store.download("qwen3.5:9b"); assert.equal(s.row("qwen3.5:9b")?.got, 2 * GB, "it does not jump back to nothing");
    await s.until("it goes on", () => s.pulls.length === 2);
    s.pulls[1]!.send({ status: "x", digest: "sha256:a", completed: 1 * GB }, { status: "x", digest: "sha256:b", completed: 1.5 * GB }); await s.until("2.5 GB", () => s.row("qwen3.5:9b")?.got === 2.5 * GB); s.pulls[1]!.end(); await s.until("done", () => s.row("qwen3.5:9b")?.status === "done");
    s.store.stop("qwen3.5:9b"); assert.equal(s.row("qwen3.5:9b"), undefined);
    assert.throws(() => s.store.stop("qwen3.5:9b"), /not being downloaded/);
  } finally { await s.close(); done(s.folder); }
});

test("what went wrong is said in words, without the text of Ollama", async () => {
  const s = await shop();
  try {
    const attempt = async (act: (at: number) => void) => { const at = s.pulls.length; await s.store.download("qwen3.5:9b"); await s.until("it began", () => s.pulls.length > at); act(at); await s.until("it failed", () => s.row("qwen3.5:9b")?.status === "failed"); return s.row("qwen3.5:9b")!.reason!; };
    assert.match(await attempt((at) => s.pulls[at]!.res.destroy()), /broke off. Press Continue/);
    assert.match(await attempt((at) => s.pulls[at]!.res.end()), /broke off/, "an end without success is not a success");
    assert.match(await attempt((at) => { s.pulls[at]!.send({ error: "pull model manifest: 412: requires a newer version of Ollama" }); s.pulls[at]!.res.end(); }), /newer Ollama/);
    const full = await attempt((at) => { s.pulls[at]!.send({ error: "write /Users/someone/.ollama/x: no space left on device" }); s.pulls[at]!.res.end(); });
    assert.match(full, /disk is full/); assert.doesNotMatch(full, /someone/);
    const off = await shop({ base: () => "http://127.0.0.1:1" }, s.folder);
    try {
      await off.store.download("qwen3.5:4b"); await off.until("it failed", () => off.row("qwen3.5:4b")?.status === "failed");
      assert.match(off.row("qwen3.5:4b")!.reason!, /Ollama does not answer/);
      await off.store.open(); assert.match(off.store.snapshot().problem!, /Ollama does not answer/);
    } finally { await off.close(); }
  } finally { await s.close(); done(s.folder); }
});

test("refused before Ollama is asked: no such model, too big, no room, no internet, a hosted model", async () => {
  const s = await shop(), small = await shop({ computer: async () => ({ memory: 32 * 2 ** 30, diskFree: 12 * GB, graphics: null }) }), off = await shop({ fetch: async () => { throw new TypeError("fetch failed"); } });
  try {
    await assert.rejects(s.store.download("nothing:1b"), /no such model/);
    await assert.rejects(s.store.download("gpt-oss:120b-cloud"), /not the name of a model/);
    await assert.rejects(s.store.download("gpt-oss:120b"), (error: { code?: string }) => error.code === "MODEL_TOO_BIG");
    await assert.rejects(small.store.download("qwen3.5:9b", true), /not enough free space/);
    await assert.rejects(off.store.download("qwen3.5:9b"), /Check the internet connection/);
    assert.equal(s.pulls.length + small.pulls.length + off.pulls.length, 0);
    await s.store.download("gpt-oss:120b", true); await s.until("the owner decides", () => s.pulls.length === 1);
  } finally { for (const one of [s, small, off]) { await one.close(); done(one.folder); } }
});

test("after a restart a download stands still until the owner continues it", async () => {
  const s = await shop();
  await s.store.download("qwen3.5:9b"); await s.until("it began", () => s.pulls.length === 1); await s.close();
  const next = await shop({}, s.folder);
  try {
    await new Promise((later) => setTimeout(later, 50));
    assert.equal(next.row("qwen3.5:9b")?.status, "stopped"); assert.match(next.row("qwen3.5:9b")!.reason!, /restarted/); assert.equal(next.pulls.length, 0);
    await next.store.download("qwen3.5:9b"); await next.until("it goes on", () => next.pulls.length === 1);
  } finally { await next.close(); done(s.folder); }
});

test("delete: only an installed model, and never while something works with the models", async () => {
  let busy: string | null = "A goal is running. Pause it first.";
  const s = await shop({ busy: () => busy });
  try {
    await assert.rejects(s.store.remove("old:1b"), /goal is running/); assert.ok(s.installed.has("old:1b"));
    busy = null;
    await assert.rejects(s.store.remove("nothing:1b"), /not installed/);
    await s.store.remove("old:1b"); assert.equal(s.installed.size, 0); assert.deepEqual(s.store.snapshot().installed, []);
  } finally { await s.close(); done(s.folder); }
});

test("search: middle versions with their size, no picture makers, a locked model is marked, and only the last search counts", async () => {
  const file = (rfilename: string) => ({ rfilename });
  const rows = [
    { id: "Qwen/Q-GGUF", downloads: 9, gated: false, pipeline_tag: "text-generation", cardData: { license: "apache-2.0" }, siblings: [file("Q-Q8_0.gguf"), file("Q-Q4_K_M.gguf")] },
    { id: "locked/L-GGUF", downloads: 8, gated: "manual", siblings: [file("L-Q4_K_M.gguf")] },
    { id: "paint/P-GGUF", downloads: 7, pipeline_tag: "text-to-image", siblings: [file("P-Q4_K_M.gguf")] },
    { id: "gone/G-GGUF", downloads: 6, siblings: [file("G-Q4_K_M.gguf")] },
  ];
  let slow: (() => void) | undefined;
  const s = await shop({ fetch: async (url) => {
    if (url.includes("search=slow")) { await new Promise<void>((go) => { slow = go; }); return Response.json([]); }
    if (url.includes("search=off")) throw new TypeError("fetch failed");
    return url.includes("/api/models?") ? Response.json(rows) : url.endsWith("Qwen/Q-GGUF/manifests/Q4_K_M") ? manifest(5 * GB) : new Response("{}", { status: 404 });
  } });
  try {
    const old = s.store.search("slow"); await s.store.search(" qwen "); slow!(); await old;
    const found = s.store.snapshot().found!;
    assert.equal(found.words, "qwen");
    assert.deepEqual(found.models.map((row) => [row.name, row.size, row.fit, row.locked, row.licence]), [["hf.co/Qwen/Q-GGUF:Q4_K_M", 5 * GB + 1000, "well", false, "apache-2.0"], ["hf.co/locked/L-GGUF:Q4_K_M", null, null, true, null]]);
    await s.store.search("off"); assert.match(s.store.snapshot().found!.problem!, /internet connection/);
    await s.store.search(" "); assert.equal(s.store.snapshot().found, null);
  } finally { await s.close(); done(s.folder); }
});
