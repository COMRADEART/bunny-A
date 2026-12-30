// Real streamed requests through a temporary Host. No account probes, tasks or owner data.
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "../../src/lib/bunny-host/http.server.ts";
import { providerBase } from "../../src/lib/bunny-host/adapters.server.ts";
const model = process.argv[2];
const count = Number(process.argv[3] ?? 100);
if (!model || !Number.isInteger(count) || count < 1 || count > 100)
  throw Error("Supply the local model and 1 to 100 warm samples.");
const base = "http://127.0.0.1:11434";
process.env.OLLAMA_HOST = base;
async function models(which) {
  return (await (await fetch(base + "/api/" + which)).json()).models;
}
const tag = (await models("tags")).find(
  (m) =>
    m.name === model && m.size > 0 && !m.remote_host && !m.remote_model && !/cloud/i.test(m.name),
);
if (!tag) throw Error("Expected an installed local model");
const directory = mkdtempSync(join(tmpdir(), "bunny-latency-"));
const root = join(directory, "project");
mkdirSync(root);
const probe = createServer();
await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
let host;
try {
  host = await startHost({
    port,
    dataDirectory: directory,
    root,
    adapters: [
      {
        id: "ollama",
        detect: async () => ({
          ...providerBase("ollama"),
          installed: true,
          authenticated: true,
          availability: "ready",
          current_model: model,
          models: [model],
          remoteModels: [],
        }),
        launch() {
          throw Error("No tasks in this benchmark");
        },
      },
    ],
    modelProbes: {
      ollamaProbe: async () => ({ up: true, models: [model], remote: [] }),
      ollamaShow: async () => ({ capabilities: ["completion"] }),
      ollamaPs: async () => null,
      codexLaunch: () => null,
      codexCatalog: async () => ({ model: "none", models: [], limited: false, usageRead: false }),
    },
  });
  const loaded = (await models("ps")).some((m) => m.name === model);
  console.log(JSON.stringify({ model, digest: tag.digest, hardware: cpus()[0].model, loaded }));
  for (let i = 0; i <= count; i++) {
    const prompt = "What is " + (i + 21) + " plus 5? Reply with the number only.";
    const start = performance.now();
    const result = await fetch("http://127.0.0.1:" + port + "/chat/stream", {
      method: "POST",
      headers: { authorization: "Bearer " + host.token, "content-type": "application/json" },
      body: JSON.stringify({ input: prompt, model, localOnly: true, mode: "ask" }),
      signal: AbortSignal.timeout(90000),
    });
    if (!result.ok) throw Error("Host error " + result.status);
    const lines = (await result.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const done = lines.find((line) => line.type === "done");
    if (
      !done ||
      done.model !== model ||
      done.timing.firstTokenMs == null ||
      lines.some((line) => line.type === "error")
    )
      throw Error("Missing stream measurement at " + i);
    const text = lines
      .filter((l) => l.type === "delta")
      .map((l) => l.delta)
      .join("")
      .trim();
    console.log(
      JSON.stringify({
        i,
        sample: i ? "warm" : loaded ? "priming" : "cold",
        ...done.timing,
        outputTokens: done.outputTokens,
        totalMs: Math.round(performance.now() - start),
        correct: text === String(i + 26),
      }),
    );
  }
} finally {
  await host?.close();
  rmSync(directory, { recursive: true, force: true });
}
