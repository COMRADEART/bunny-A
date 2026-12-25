import test from "node:test";
import assert from "node:assert/strict";
import { tryPage } from "./page-check.server.ts";
import { attackPages, proveAttack } from "./security-probe.server.ts";

const live = new AbortController().signal;
const site = (body: string, more: Record<string, string> = {}) => new Map(Object.entries({ "index.html": `<!DOCTYPE html><html><body>${body}</body></html>`, ...more }));
const browser = await tryPage(site("<p>hi</p>"), live, { play: false });
const options = { skip: browser ? false : "no browser here" };

const GREET = (how: string) => site(`<h1 id="hi"></h1><script>document.getElementById("hi").${how} = "Hello " + new URLSearchParams(location.search).get("name");</script>`);
const HASH = (how: string) => site(`<h1 id="hi"></h1><script src="app.js"></script>`, { "app.js": `document.getElementById("hi").${how} = decodeURIComponent(location.hash.slice(1));` });
const NOTES = (line: string, field = '<input id="note" required>') => site(`<form id="f"><input id="who" required>${field}<button>Add</button></form><ul id="list"></ul>
<script>document.getElementById("f").addEventListener("submit", (event) => { event.preventDefault(); const text = document.getElementById("note").value, li = document.createElement("li"); ${line}; document.getElementById("list").append(li); });</script>`);

test("attack: text from the address and from fields that runs as code is shown, plain text is not", options, async () => {
  const [greet, greetSafe, hash, hashSafe, notes, notesSafe] = await Promise.all([GREET("innerHTML"), GREET("textContent"), HASH("innerHTML"), HASH("textContent"), NOTES("li.innerHTML = text"), NOTES("li.textContent = text")].map((files) => attackPages(files, live)));
  assert.deepEqual(greet!.shown, [{ page: "index.html", kind: "query", name: "name" }]);
  assert.deepEqual(hash!.shown, [{ page: "index.html", kind: "hash", name: "" }]);
  assert.deepEqual(notes!.shown, [{ page: "index.html", kind: "field", name: "note" }], "only the field that is really weak");
  for (const safe of [greetSafe, hashSafe, notesSafe]) { assert.deepEqual(safe!.shown, []); assert.ok(safe!.tried >= 1); }
});

test("attack: a note that only runs after the page is opened again is found too", options, async () => {
  const files = site(`<input id="note"><button onclick="localStorage.setItem('n', document.getElementById('note').value)">Save</button><p id="old"></p><script>document.getElementById("old").innerHTML = localStorage.getItem("n") ?? "";</script>`);
  assert.deepEqual((await attackPages(files, live))!.shown, [{ page: "index.html", kind: "field", name: "note" }]);
});

test("proof: a real fix is safe and still works; removing or breaking the field is no fix", options, async () => {
  const attack = { page: "index.html", kind: "field", name: "note" } as const;
  const [weak, fixed, broken, gone] = await Promise.all([NOTES("li.innerHTML = text"), NOTES("li.textContent = text"), NOTES("return"), NOTES("li.textContent = text", '<input type="hidden" id="note">')].map((files) => proveAttack(files, attack, live)));
  assert.deepEqual(weak, { result: "shown", works: true });
  assert.deepEqual(fixed, { result: "safe", works: true });
  assert.deepEqual(broken, { result: "safe", works: false });
  assert.equal(gone!.result, "missing");
});

test("attack: suggestions from outside are tried only on real pages and never lead to another website", options, async () => {
  const result = await attackPages(GREET("innerHTML"), live, [{ page: "https://example.com/", kind: "query", name: "q" }, { page: "../x.html", kind: "hash", name: "" }, { page: "index.html", kind: "query", name: "name" }]);
  assert.equal(result!.tried, 1);
});

test("attack: a page that never stops loading ends the attempt in time", options, async () => {
  const started = Date.now(), files = site("<input id='a'><script>while (true) {}</script>");
  assert.deepEqual((await attackPages(files, live))!.shown, []);
  assert.ok(Date.now() - started < 30_000, `${Date.now() - started} ms`);
});

test("attack: stopping ends it, and a project without pages has nothing to try", options, async () => {
  const stop = new AbortController(); setTimeout(() => stop.abort(new Error("stopped")), 300);
  await assert.rejects(attackPages(NOTES("li.innerHTML = text"), stop.signal), /stopped/);
  assert.deepEqual(await attackPages(new Map([["server.js", "1"]]), live), { tried: 0, shown: [] });
});

test("page check offline: not even the script libraries are read, and the rest is still checked", options, async () => {
  const files = site('<script src="https://unpkg.com/react@18.2.0/umd/react.production.min.js"></script><script>document.title = typeof React; missing();</script>');
  const result = await tryPage(files, live, { offline: true, play: false, probe: "document.title" });
  assert.equal(result!.probe, "undefined");
  assert.ok(result!.problems.some((problem) => /unpkg\.com/.test(problem)));
  assert.ok(result!.problems.some((problem) => /missing is not defined/.test(problem)));
});
