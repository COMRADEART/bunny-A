// Serves the phone companion page from the built web app on this machine only (127.0.0.1:8084).
// It opens nothing to the network: a private HTTPS address is a separate step the owner takes themselves.
// Requests pass the same origin check as the installed gateway, then the bridge's paired-device rules.
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { allowedOrigins, requestAllowed } from "../install/manifest.mjs";
import { developmentStateDirectory } from "../src/lib/bunny-host/state-paths.server.ts";

const PORT = 8084;
const entry = fileURLToPath(new URL("../.output/server/index.mjs", import.meta.url));
if (process.argv.includes("--build")) {
  // Without this setting the build is meant for the web host and lands in another folder; the page here stays the old one.
  const vite = [fileURLToPath(new URL("./with-app-env.mjs", import.meta.url)), process.execPath, "node_modules/vite/bin/vite.js", "build", "--mode", "development"];
  process.exit(spawnSync(process.execPath, vite, { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "inherit", env: { ...process.env, JEV_DESKTOP_BUILD: "1" } }).status ?? 1);
}
if (!existsSync(entry)) {
  console.error("The phone page is not built yet. Run: npm run companion:build");
  process.exit(1);
}
const credentialsFile = process.env.BUNNY_HOST_CREDENTIALS_FILE ?? join(developmentStateDirectory(), "credentials.json");
let checked = { at: -Infinity, origins: allowedOrigins(undefined, PORT) };
/** The address the owner saved on the Host. Without an answer the page stays local-only. */
async function origins() {
  if (performance.now() - checked.at < 5_000) return checked.origins;
  let url;
  try {
    const { port, token } = JSON.parse(readFileSync(credentialsFile, "utf8"));
    const state = await (await fetch(`http://127.0.0.1:${port}/state`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3_000) })).json();
    if (state.remoteConfigured && state.remoteUrl) url = new URL(state.remoteUrl).origin;
  } catch { /* the Host is down: refuse remote requests until it answers */ }
  if (url) process.env.BUNNY_REMOTE_ORIGIN = url;
  else delete process.env.BUNNY_REMOTE_ORIGIN;
  checked = { at: performance.now(), origins: allowedOrigins(url, PORT) };
  return checked.origins;
}
await origins();
const { middleware } = await import(entry);
const HEADERS = { "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'", "referrer-policy": "no-referrer" };
const server = createServer(async (req, res) => {
  res.on("error", () => res.destroy());
  try {
    for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
    if (!requestAllowed(req.headers, req.method ?? "GET", await origins())) { res.writeHead(403); res.end("Bunny-A origin refused."); return; }
    await middleware(req, res);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Request failed.");
    if (!res.headersSent) res.writeHead(500);
    res.end("The phone page could not answer.");
  }
});
server.on("error", (error) => { console.error(error.code === "EADDRINUSE" ? `Port ${PORT} is already in use; the phone page may already be running.` : error.message); process.exit(1); });
server.listen(PORT, "127.0.0.1", () => console.log(`Phone page ready on this Mac: http://127.0.0.1:${PORT}`));
