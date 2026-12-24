import test from "node:test";
import assert from "node:assert/strict";
import { remoteReadiness, tailscaleFacts } from "./remote-readiness.server.ts";

const status = JSON.stringify({ BackendState: "Running", Self: { DNSName: "my-mac.tail1234.ts.net." } });

test("phone readiness: a closed Tailscale app is never launched to ask it for its status", async () => {
  const calls: string[] = [];
  const facts = await remoteReadiness("http://127.0.0.1:8084", { platform: "darwin", exists: (path) => path.includes("Tailscale.app"), run: async (file) => { calls.push(file); return null; }, reachable: async () => false });
  assert.deepEqual(calls, ["/usr/bin/pgrep"]);
  assert.deepEqual(facts.tailscale, { installed: true, running: false, signedIn: false, origin: null });
  assert.equal(facts.serveCommand, null);
});

test("phone readiness: the private-address command appears only when Tailscale is connected and the companion page answers", async () => {
  const seams = (up: boolean) => ({ platform: "darwin", exists: (path: string) => path.includes("Tailscale.app"), run: async (file: string) => (file.endsWith("pgrep") ? "42\n" : status), reachable: async () => up });
  assert.equal((await remoteReadiness(undefined, seams(false))).serveCommand, null);
  const ready = await remoteReadiness(undefined, seams(true));
  assert.equal(ready.tailscale.origin, "https://my-mac.tail1234.ts.net");
  assert.match(ready.serveCommand!, /serve --bg http:\/\/127\.0\.0\.1:8084$/);
  assert.doesNotMatch(ready.serveCommand!, /funnel/, "never the public-internet variant");
});

test("phone readiness: a signed-out, damaged or odd status yields no address", () => {
  for (const text of [null, "", "nope", JSON.stringify({ BackendState: "NeedsLogin" })]) assert.deepEqual(tailscaleFacts(text), { signedIn: false, origin: null });
  assert.equal(tailscaleFacts(JSON.stringify({ BackendState: "Running", Self: { DNSName: "evil.example.com/x." } })).origin, null);
});
