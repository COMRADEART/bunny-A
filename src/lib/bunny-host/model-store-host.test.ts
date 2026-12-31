import assert from "node:assert/strict";
import test from "node:test";
import { hostWithModels, type Body } from "./host-with-models.fixture.ts";

test("the owner sees, downloads and deletes models; a phone neither sees nor starts any of it", async () => {
  const installed = new Set(["small:7b"]), urls: string[] = [];
  const h = await hostWithModels(() => ({}), {
    modelRegistry: async (url) => { urls.push(url); return url.includes("/api/models?") ? Response.json([]) : url.endsWith("/ministral-3/manifests/8b") ? Response.json({ layers: [{ mediaType: "application/vnd.ollama.image.model", size: 1000 }] }) : new Response("{}", { status: 404 }); },
    ollama: (path, body, res) => {
      if (path === "/api/tags") res.end(JSON.stringify({ models: [...installed].map((name) => ({ name, size: 1000 })) }));
      else if (path === "/api/pull") { installed.add(JSON.parse(body).model); res.end(`${JSON.stringify({ status: "success" })}\n`); }
      else if (path === "/api/delete") { installed.delete(JSON.parse(body).model); res.end(); }
      else return false;
      return true;
    },
  });
  try {
    assert.equal(((await h.state()).modelStore as Body).computer, null); assert.deepEqual(urls, [], "nothing is asked by itself");
    const { data } = await h.ok("models.open");
    assert.ok(data.modelStore.computer.memory > 0 && data.modelStore.computer.diskFree > 0);
    assert.deepEqual(data.modelStore.installed.map((row: Body) => row.name), ["small:7b"]);
    await h.ok("models.search", { words: "qwen" });
    await h.ok("models.download", { name: "ministral-3:8b", anyway: true });
    await h.until("it is installed", async () => ((await h.state()).modelStore as Body).downloads[0]?.status === "done");
    await h.ok("models.stop", { name: "ministral-3:8b" });
    const unsure = await h.command("models.delete", { name: "ministral-3:8b" }); assert.equal(unsure.status, 409); assert.match(unsure.body.error, /confirmation/); assert.ok(installed.has("ministral-3:8b"));
    await h.ok("models.delete", { name: "ministral-3:8b", confirmed: true }); assert.ok(!installed.has("ministral-3:8b"));
    const wrong = await h.command("models.download", { name: "not a name" }); assert.equal(wrong.status, 400); assert.match(wrong.body.error, /Example: qwen3\.5:9b/);
    const phone = await h.pair(), before = urls.length;
    for (const [action, more] of [["models.open", {}], ["models.search", { words: "x" }], ["models.download", { name: "ministral-3:8b" }], ["models.stop", { name: "x" }], ["models.delete", { name: "small:7b", confirmed: true }]] as const)
      { const refused = await h.command(action, more, phone); assert.notEqual(refused.status, 200, action); assert.match(JSON.stringify(refused.body), /workstation|not available|denied|not allowed/i, action); }
    assert.equal((await h.state(phone)).modelStore, undefined); assert.equal(urls.length, before); assert.ok(installed.has("small:7b"));
  } finally { await h.close(); }
});
