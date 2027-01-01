import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { attachmentRoom, keepChatFile, prepareComposerPrompt } from "./composer.server.ts";
import { startHost } from "./http.server.ts";
import { SkyDriveVault } from "./skydrive.server.ts";

const listen = async (server: ReturnType<typeof createServer>) => { await new Promise<void>((done) => server.listen(0, "127.0.0.1", done)); return (server.address() as { port: number }).port; };
const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]).toString("base64");

test("a dropped file is read as far as the model has room, a picture goes along only when it can be seen", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bunny-chat-files-")));
  try {
    const skyDrive = new SkyDriveVault(join(root, "drive")), long = `${"A line of the report.\n".repeat(1_200)}THE END`;
    skyDrive.write("Chat-files/report-1a2b.md", { content: long });
    skyDrive.write("Chat-files/cat-3c4d.png", { content: picture, encoding: "base64" });
    skyDrive.write("Chat-files/.env", { content: "API_KEY=sk-1234567890abcdef" });
    const refs = (names: string[], extra = {}) => prepareComposerPrompt({ input: "What is this?", projects: [], skyDrive, extraRefs: names.map((name) => `@skydrive:Chat-files/${name}`), ...extra });
    const small = refs(["report-1a2b.md"]).attachments[0];
    assert.ok(small.truncated && small.bytes < 7_000, "without knowing the model, as little as before");
    const whole = refs(["report-1a2b.md"], { room: attachmentRoom(32_768) });
    assert.ok(!whole.attachments[0].truncated && whole.enrichedPrompt.includes("THE END"));
    const two = refs(["report-1a2b.md", "report-1a2b.md "], { room: 20_000 });
    assert.ok(two.attachments.reduce((sum, file) => sum + file.bytes, 0) <= 20_100, "all files share the room");
    assert.deepEqual([attachmentRoom(null), attachmentRoom(4_096), attachmentRoom(1_000_000)], [18_432, 18_432, 120_000]);
    assert.match(refs(["report-1a2b.md"], { room: 20_000 }).enrichedPrompt, /only the first part of the file/);
    assert.doesNotMatch(whole.enrichedPrompt, /only the first part/);
    const seen = refs(["cat-3c4d.png"], { pictures: true });
    assert.equal(seen.attachments[0].image, picture);
    assert.ok(seen.enrichedPrompt.includes("Attached picture: Chat-files/cat-3c4d.png") && !seen.enrichedPrompt.includes(picture), "never as text");
    const blind = refs(["cat-3c4d.png"]).attachments[0];
    assert.ok(!blind.ok && !blind.image && /cannot look at pictures/.test(blind.error ?? ""));
    assert.equal(refs([".env"], { room: 30_000, pictures: true }).attachments[0].ok, false, "a file with keys stays out");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a dropped file is kept under a safe name, and one with keys is refused before it is copied", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bunny-chat-keep-")));
  try {
    const skyDrive = new SkyDriveVault(join(root, "drive"));
    const keep = (name: string, content: string, encoding = "utf8") => keepChatFile(skyDrive, { name, content, encoding }).ref;
    const ref = keep("My report, final (2).md", "Hello");
    assert.match(ref, /^@skydrive:Chat-files\/My-report-final-2-[0-9a-f]{8}\.md$/);
    assert.equal(skyDrive.read(ref.slice(10)).content, "Hello");
    assert.equal(keep("My report, final (2).md", "Hello"), ref, "the same file is kept once");
    assert.notEqual(keep("My report, final (2).md", "Changed"), ref, "an earlier question keeps its own version");
    assert.match(keep("../../../etc/main.weird", "x"), /^@skydrive:Chat-files\/main-[0-9a-f]{8}\.weird\.txt$/);
    assert.match(keep("cat.PNG", picture, "base64"), /\.png$/);
    const before = skyDrive.list("Chat-files").entries.length;
    for (const [name, content] of [[".env", "A=1"], ["id_rsa", "x"], ["settings.json", '{"password": "hunter2secret9"}']]) assert.throws(() => keep(name, content), /password or a key/, name);
    assert.throws(() => keep("tool.bin", picture, "base64"), /Only text and pictures/);
    assert.throws(() => keep("empty.md", ""), /empty/);
    assert.equal(skyDrive.list("Chat-files").entries.length, before, "nothing refused was written");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("the chat sends pictures beside the text, the owner's instructions, and a freer second try", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "bunny-chat-files-host-"))), old = process.env.OLLAMA_HOST;
  let sees = true;
  type Sent = { options: { temperature: number }; messages: { role: string; content: string; images?: string[] }[] };
  const sent: Sent[] = [];
  const ollama = createServer((req, res) => {
    let text = "";
    req.on("data", (part) => { text += part; }).on("end", () => {
      const capabilities = ["completion", ...(sees ? ["vision"] : [])];
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "fake:1b", model: "fake:1b", size: 1, details: { family: "fake" }, capabilities }] }));
      if (req.url === "/api/ps") return res.end('{"models":[]}');
      if (req.url === "/api/show") return res.end(JSON.stringify({ capabilities, model_info: { "fake.context_length": 32768 } }));
      if (req.url === "/api/chat") sent.push(JSON.parse(text) as Sent);
      res.end(`${JSON.stringify({ model: "fake:1b", message: { content: "A cat." } })}\n${JSON.stringify({ model: "fake:1b", message: { content: "" }, done: true, prompt_eval_count: 3, eval_count: 2 })}\n`);
    });
  });
  process.env.OLLAMA_HOST = `http://127.0.0.1:${await listen(ollama)}`;
  const probe = createServer(), port = await listen(probe); await new Promise((done) => probe.close(done));
  const host = await startHost({ dataDirectory: join(directory, "data"), root: directory, port, adapters: [] });
  const headers = { authorization: `Bearer ${host.token}`, "content-type": "application/json" };
  const ask = async (more: object) => {
    const answer = await fetch(`http://127.0.0.1:${port}/chat/stream`, { method: "POST", headers, body: JSON.stringify({ input: "What is on it?", mode: "ask", localOnly: true, attachments: ["@skydrive:Chat-files/cat.png"], ...more }) });
    const lines = (await answer.text()).trim().split("\n").map((line) => JSON.parse(line) as { type: string; attachments?: { ok: boolean; error: string | null }[] });
    return { files: lines.find((line) => line.type === "meta")?.attachments ?? [], chat: sent.at(-1)! };
  };
  try {
    const write = await fetch(`http://127.0.0.1:${port}/command`, { method: "POST", headers: { ...headers, "x-bunny-operation-id": "chat-files-1" }, body: JSON.stringify({ action: "skydrive.write", operationId: "chat-files-1", data: { path: "Chat-files/cat.png", content: picture, encoding: "base64" } }) });
    assert.equal(write.status, 200, await write.text());
    const first = await ask({ instructions: "  Answer in French.  " });
    assert.deepEqual(first.chat.messages.at(-1)!.images, [picture]);
    assert.ok(first.files[0].ok && first.chat.messages[0].content.endsWith("The owner's instructions for this chat:\nAnswer in French."));
    assert.ok(!JSON.stringify(first.files).includes(picture), "the picture is not sent back");
    const again = await ask({ again: true });
    assert.ok(again.chat.options.temperature > first.chat.options.temperature);
    assert.ok(!again.chat.messages[0].content.includes("instructions for this chat"));
    sees = false;
    const blind = await ask({});
    assert.equal(blind.chat.messages.at(-1)!.images, undefined);
    assert.match(blind.files[0].error ?? "", /cannot look at pictures/);
    assert.match(blind.chat.messages.at(-1)!.content, /You did not get this file .*do not guess what is in it/);
  } finally {
    await host.close(); ollama.closeAllConnections(); ollama.close();
    if (old === undefined) delete process.env.OLLAMA_HOST; else process.env.OLLAMA_HOST = old;
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
