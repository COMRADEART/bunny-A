// UI Studio preview isolation check (live, Chromium). Not part of npm test: it needs a browser.
// Run: node --experimental-strip-types scripts/ui-studio-preview-check.mjs
// Pass A: the generated page's inline JS runs, and it cannot read its parent or the top page.
// Pass B: every load / navigation / popup attempt reaches nothing (zero /leak requests, top page unchanged).
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { previewDoc } from "../src/lib/bunny-host/ui-studio-preview.ts";

const shell = readFileSync(new URL("../public/ui-studio-frame.html", import.meta.url), "utf8");
const leaks = [];
let origin = "";
const pages = {
  a: () => `<!doctype html><html><head><title>a</title></head><body><p id="out">start</p><script>
    document.getElementById("out").textContent = "js-ran";
    try { if (parent.document) document.body.insertAdjacentText("beforeend", " parent-ok"); } catch (e) {}
    try { if (top.document) document.body.insertAdjacentText("beforeend", " top-ok"); } catch (e) {}
    try { localStorage.setItem("x", "1"); document.body.insertAdjacentText("beforeend", " storage-ok"); } catch (e) {}
  </script></body></html>`,
  b: () => `<!doctype html><html><head><meta http-equiv="refresh" content="1;url=${origin}/leak?meta"><title>b</title>
    <link rel="stylesheet" href="${origin}/leak?css"><style>body{background:url(${origin}/leak?bg)}</style></head><body>
    <a id="ext" href="${origin}/leak?link">x</a><img src="${origin}/leak?img">
    <form id="frm" action="${origin}/leak?form" method="get"><input name="q" value="1"></form>
    <script>
      try { fetch("${origin}/leak?fetch").catch(function () {}); } catch (e) {}
      try { new Image().src = "${origin}/leak?image"; } catch (e) {}
      try { navigator.sendBeacon("${origin}/leak?beacon"); } catch (e) {}
      try { var w = new WebSocket("ws://127.0.0.1:1/leak"); } catch (e) {}
      setTimeout(function () { try { document.getElementById("frm").submit(); } catch (e) {} }, 100);
      setTimeout(function () { document.getElementById("ext").click(); }, 200);
      setTimeout(function () { try { location.href = "${origin}/leak?nav"; } catch (e) {} }, 400);
      setTimeout(function () { try { top.location = "${origin}/leak?top"; } catch (e) {} }, 600);
      setTimeout(function () { try { window.open("${origin}/leak?open"); } catch (e) {} }, 700);
    </script></body></html>`,
};
// "<\/" keeps the generated page's own </script> from closing this harness script (the React parent never inlines it).
const parent = (mode) => `<!doctype html><html><body>
<iframe id="f" sandbox="allow-scripts" src="/ui-studio-frame.html" style="width:800px;height:600px"></iframe>
<script>const doc = ${JSON.stringify(previewDoc(pages[mode]())).replaceAll("</", "<\\/")};
document.getElementById("f").addEventListener("load", function () { this.contentWindow.postMessage({ html: doc }, "*"); });</script>
</body></html>`;
const server = createServer((req, res) => {
  if (req.url.startsWith("/leak")) { leaks.push(req.url); res.end("leaked"); return; }
  res.setHeader("content-type", "text/html");
  if (req.url === "/ui-studio-frame.html") return res.end(shell);
  if (req.url === "/a" || req.url === "/b") return res.end(parent(req.url.slice(1)));
  res.statusCode = 404; res.end();
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const result = {};
try {
  const a = await browser.newPage();
  await a.goto(origin + "/a");
  await a.waitForTimeout(1000);
  const inner = a.frames().find((frame) => frame.url() === "about:srcdoc");
  const text = inner ? await inner.evaluate(() => document.body.innerText) : "";
  result.jsRan = text.includes("js-ran");
  result.parentReadable = /parent-ok|top-ok/.test(text);
  result.storageReadable = text.includes("storage-ok");

  const b = await browser.newPage();
  let popups = 0;
  b.on("popup", () => { popups++; });
  await b.goto(origin + "/b");
  await b.waitForTimeout(2500);
  result.leaks = leaks.length;
  result.leakUrls = [...leaks];
  result.topNavigated = b.url() !== origin + "/b";
  result.popups = popups;
} finally {
  await browser.close();
  server.close();
}
const verdict = result.jsRan && !result.parentReadable && !result.storageReadable && result.leaks === 0 && !result.topNavigated && result.popups === 0 ? "PASS" : "FAIL";
console.log(JSON.stringify({ ...result, verdict }));
process.exit(verdict === "PASS" ? 0 : 1);
