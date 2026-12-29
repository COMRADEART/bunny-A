// An isolated Chromium context talks to the built gateway through a test-only in-memory HTTPS origin.
// All network sockets bind to loopback. No certificate, pairing secret or cookie is written to the report.
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { chromium } from "playwright";
import { allowedOrigins, requestAllowed } from "../../install/manifest.mjs";

const origin = "https://phase5.invalid";
const home = mkdtempSync(join(tmpdir(), "bunny-browser-"));
const root = join(home, "workspace"),
  dataDirectory = join(home, "data"),
  credentials = join(home, "credentials.json");
mkdirSync(root);
Object.assign(process.env, {
  BUNNY_HOST_DATA_DIRECTORY: dataDirectory,
  BUNNY_HOST_CREDENTIALS_FILE: credentials,
  BUNNY_SKYDRIVE_ROOT: join(home, "files"),
  BUNNY_REMOTE_ORIGIN: origin,
  OLLAMA_HOST: "http://127.0.0.1:1",
});
delete process.env.DATABASE_URL;
const { startHost } = await import("../../src/lib/bunny-host/http.server.ts");
const { middleware } = await import("../../.output/server/index.mjs");
const origins = allowedOrigins(origin);
const gateway = createServer(async (req, res) => {
  if (
    req.headers.host !== new URL(origin).host ||
    !requestAllowed(req.headers, req.method, origins)
  ) {
    res.writeHead(403);
    res.end();
    return;
  }
  await middleware(req, res);
});
let host, browser;
async function boot() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((done) => probe.close(done));
  host = await startHost({ port, root, workspaceRoot: root, dataDirectory, adapters: [] });
  writeFileSync(credentials, JSON.stringify({ port, token: host.token }), { mode: 0o600 });
  return async (action, data = {}) => {
    const r = await fetch("http://127.0.0.1:" + port + "/command", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + host.token },
      body: JSON.stringify({ action, data }),
    });
    assert.equal(r.status, 200, action);
    return r.json();
  };
}
try {
  let command = await boot();
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  browser = await chromium.launch({ headless: true });
  console.log("Chromium", browser.version());
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  let loss = false;
  await page.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin || loss) return route.abort("internetdisconnected");
    if (url.pathname === "/")
      return route.fulfill({ contentType: "text/html", body: "<title>Companion fixture</title>" });
    if (!["/api/bunny-native-v1-state", "/api/bunny-pair"].includes(url.pathname))
      return route.abort();
    const h = await req.allHeaders();
    const headers = { host: url.host, "x-forwarded-proto": "https", "accept-encoding": "identity" };
    for (const name of ["cookie", "origin", "content-type", "sec-fetch-site"])
      if (h[name]) headers[name] = h[name];
    const response = await new Promise((resolve, reject) => {
      const out = request(
        {
          hostname: "127.0.0.1",
          port: gateway.address().port,
          method: req.method(),
          path: url.pathname,
          headers,
          signal: AbortSignal.timeout(9000),
        },
        resolve,
      );
      out.on("error", reject);
      out.end(req.postData());
    });
    const parts = [];
    for await (const part of response) parts.push(part);
    const resultHeaders = { "content-type": "application/json" };
    if (response.headers["set-cookie"])
      resultHeaders["set-cookie"] = response.headers["set-cookie"][0];
    await route.fulfill({
      status: response.statusCode,
      headers: resultHeaders,
      body: Buffer.concat(parts),
    });
  });
  await page.goto(origin);
  const send = (path, body) =>
    page.evaluate(
      async ([path, body]) => {
        try {
          const res = await fetch(path, {
            method: body ? "POST" : "GET",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          const data = await res.json();
          return {
            status: res.status,
            deviceId: data.deviceId,
            tokenExposed: !!data.token,
            code: data.code,
          };
        } catch {
          return { status: 0 };
        }
      },
      [path, body],
    );
  const state = "/api/bunny-native-v1-state",
    pair = "/api/bunny-pair";
  assert.equal((await send(state)).status, 401);
  const { pairCode } = await command("pairing.create");
  const invite = { name: "Synthetic Chromium", code: pairCode };
  const paired = await send(pair, invite);
  assert.equal(paired.status, 200);
  assert.ok(paired.deviceId && !paired.tokenExposed);
  assert.equal((await send(pair, invite)).status, 403);
  const cookie = (await context.cookies()).find((c) => c.name === "bunny_device");
  assert.ok(cookie?.httpOnly && cookie.secure && cookie.sameSite === "Strict");
  assert.equal(await page.evaluate(() => document.cookie), "");
  assert.equal((await send(state)).status, 200);
  console.log("PASS pairing, single redemption and private cookie");
  const denied = await send(state, { action: "pairing.create", data: {} });
  assert.equal(denied.status, 400);
  assert.equal(denied.code, "WORKSTATION_REQUIRED");
  console.log("PASS device cannot issue pairing codes");
  loss = true;
  assert.equal((await send(state)).status, 0);
  loss = false;
  assert.equal((await send(state)).status, 200);
  await host.close();
  host = null;
  command = await boot();
  assert.equal((await send(state)).status, 200);
  console.log("PASS network loss, reconnect and Host restart");
  await command("device.revoke", { id: paired.deviceId });
  assert.equal((await send(state)).status, 401);
  console.log("PASS revoked session no longer reads state");
} finally {
  await browser?.close();
  gateway.closeAllConnections();
  gateway.close();
  await host?.close();
  rmSync(home, { recursive: true, force: true });
}
