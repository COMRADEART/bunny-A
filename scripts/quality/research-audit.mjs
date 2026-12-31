// Offline writer audit. No search, owner account or network outside loopback.
import { RunStore } from "../../src/lib/bunny-host/runs.server.ts";
import { DatabaseSync } from "node:sqlite";
import { ResearchDesk } from "../../src/lib/bunny-host/research.server.ts";
import { setTimeout as delay } from "node:timers/promises";
import { cpus } from "node:os";

const model = process.argv[2];
const base = "http://127.0.0.1:11434/api/";
const tags = await (await fetch(base + "tags")).json();
const tag = tags.models.find(
  (m) =>
    m.name === model && m.size > 0 && !m.remote_host && !m.remote_model && !/cloud/i.test(m.name),
);
if (!tag) throw Error("Expected an installed local Ollama model.");
const scenarios = [
  ["Cedar", "bridge", "Monday", "Tuesday", 34, "bicycles", "river"],
  ["Alder", "museum", "Friday", "Saturday", 68, "cameras", "market"],
  ["Orchid", "station", "Sunday", "Monday", 24, "pets", "school"],
  ["Larch", "library", "Tuesday", "Wednesday", 18, "laptops", "lake"],
  ["Maple", "gallery", "Wednesday", "Thursday", 56, "backpacks", "pier"],
  ["Willow", "garden", "Saturday", "Sunday", 90, "picnics", "tower"],
  ["Birch", "hall", "Thursday", "Friday", 27, "scooters", "park"],
  ["Fern", "arena", "Sunday", "Tuesday", 75, "umbrellas", "harbor"],
  ["Elm", "pavilion", "Tuesday", "Thursday", 47, "strollers", "square"],
  ["Hazel", "theater", "Friday", "Sunday", 81, "phones", "canal"],
];
for (const [name, venue, day, other, count, items, landmark] of scenarios) {
  const question =
    "For the " +
    name +
    " " +
    venue +
    ", give five separate facts covering each bulletin’s opening day, capacity, entry policy and location. Preserve disagreements and cite each fact.";
  const place = "The " + name + " " + venue;
  const sentences = [
    place + " will open on " + day + " according to the town bulletin.",
    place + " will open on " + other + " according to the venue bulletin.",
    place + " can accommodate " + count + " visitors at a time.",
    place + " does not permit " + items + " inside the gates.",
    place + " is located beside the " + landmark + ".",
    place + " will offer free admission for everyone.",
  ];
  const findings = sentences.map((quote, i) => ({
    quote,
    title: name + " notice",
    url:
      "https://" + ["town", "venue", "capacity", "rules", "map", "missing"][i] + ".example/" + name,
    statement: i === 3 ? quote.replace("does not permit", "permits") : quote,
  }));
  const db = new DatabaseSync(":memory:");
  const desk = new ResearchDesk(new RunStore(db), {
    run(tool, prompt, ms) {
      const controller = new AbortController();
      const done = (async () => {
        if (tool === "web") return { ok: true, output: JSON.stringify({ findings }), tokens: 0 };
        const response = await fetch(base + "chat", {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(ms)]),
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: prompt }],
            stream: false,
            think: false,
            format: "json",
            options: { temperature: 0, num_ctx: 8192, num_predict: 800 },
          }),
        });
        if (!response.ok) throw Error("Writer HTTP " + response.status);
        const reply = await response.json();
        return { ok: true, output: reply.message.content, tokens: reply.eval_count };
      })();
      return { done, stop: () => controller.abort() };
    },
    reader: () => ({
      async read(url) {
        const i = findings.findIndex((f) => f.url === url);
        if (i < 0 || i === 5) throw Error("HTTP 404");
        return {
          title: findings[i].title,
          text: sentences[i] + " This is a test publication.".repeat(10),
          published: i === 4 ? undefined : "2026-11-0" + (i + 1),
        };
      },
      async close() {},
    }),
    changed() {},
  });
  const plan = desk.plan(question, [question]);
  desk.start(plan.id);
  const deadline = Date.now() + 120000;
  while (!desk.get(plan.id).finishedAt && Date.now() < deadline) await delay(40);
  await desk.close();
  const row = desk.get(plan.id);
  console.log(JSON.stringify({ model, digest: tag.digest, cpu: cpus()[0].model, name, ...row }));
  if (row.status !== "completed" || row.error || row.findings.filter((f) => f.checked).length !== 5)
    process.exitCode = 1;
  db.close();
}
