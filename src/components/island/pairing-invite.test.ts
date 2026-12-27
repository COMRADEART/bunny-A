import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPairingLinks,
  devicePresenceStatus,
  formatCountdown,
  inferDevicePlatform,
  isValidPairCode,
  normalizeHttpsOrigin,
  parsePairingInvite,
} from "./pairing-invite.ts";

test("pairing invite builds fragment-only HTTPS and native bunnya:// links", () => {
  const links = buildPairingLinks("https://bunny.tailnet.ts.net/", "AbCdEfGh12345678");
  assert.equal(links.httpsLink, "https://bunny.tailnet.ts.net/?companion=1#pair=AbCdEfGh12345678");
  assert.equal(
    links.nativeLink,
    "bunnya://pair#origin=https%3A%2F%2Fbunny.tailnet.ts.net&code=AbCdEfGh12345678",
  );
  assert.match(links.inviteText, /Address: https:\/\/bunny\.tailnet\.ts\.net/);
  assert.match(links.inviteText, /Code: AbCdEfGh12345678/);
  assert.doesNotMatch(links.httpsLink, /[?&]code=/);
  assert.doesNotMatch(links.nativeLink.split("#")[0], /[?&](code|pair)=/);
  assert.doesNotMatch(links.nativeLink, /\?/);
});

test("parsePairingInvite accepts HTTPS link, bunnya:// deep link, multi-line invite, and raw code", () => {
  const code = "Zk9_xQ2-AbCdEf12";
  assert.deepEqual(parsePairingInvite(`https://mac.tailnet.ts.net/?companion=1#pair=${code}`), {
    origin: "https://mac.tailnet.ts.net",
    code,
  });
  assert.deepEqual(
    parsePairingInvite(`bunnya://pair#origin=${encodeURIComponent("https://mac.tailnet.ts.net:8443")}&code=${code}`),
    { origin: "https://mac.tailnet.ts.net:8443", code },
  );
  assert.deepEqual(
    parsePairingInvite(`Bunny A Pairing Invite\nAddress: https://mac.tailnet.ts.net\nCode: ${code}`),
    { origin: "https://mac.tailnet.ts.net", code },
  );
  assert.deepEqual(parsePairingInvite(code), { origin: null, code });
});

test("parsePairingInvite rejects query-param leaks, http, loopback, and invalid codes", () => {
  for (const bad of [
    "",
    "short",
    "https://mac.tailnet.ts.net/?code=AbCdEfGh12345678",
    "bunnya://pair?code=AbCdEfGh12345678",
    "http://mac.tailnet.ts.net/?companion=1#pair=AbCdEfGh12345678",
    "https://localhost/?companion=1#pair=AbCdEfGh12345678",
    "https://127.0.0.1/?companion=1#pair=AbCdEfGh12345678",
    "bunnya://other#origin=https%3A%2F%2Fmac.tailnet.ts.net&code=AbCdEfGh12345678",
    "https://user:pass@mac.tailnet.ts.net/#pair=AbCdEfGh12345678",
  ]) {
    assert.equal(parsePairingInvite(bad), null, `must reject: ${bad}`);
  }
  assert.equal(normalizeHttpsOrigin("https://100.64.2.10:8443"), "https://100.64.2.10:8443");
  assert.equal(normalizeHttpsOrigin("http://100.64.2.10"), null);
  assert.equal(isValidPairCode("AbCd1234"), true);
  assert.equal(isValidPairCode("bad code!"), false);
});

test("inferDevicePlatform, presence status, and countdown formatting", () => {
  assert.equal(inferDevicePlatform("Ravi's iPhone 16"), "ios");
  assert.equal(inferDevicePlatform("Pixel 9 Pro"), "android");
  assert.equal(inferDevicePlatform("Chrome Remote"), "web");

  const now = 1_000_000;
  assert.equal(devicePresenceStatus(now - 30_000, false, now).kind, "online");
  assert.equal(devicePresenceStatus(now - 120_000, false, now).kind, "idle");
  assert.equal(devicePresenceStatus(null, false, now).kind, "never");
  assert.equal(devicePresenceStatus(now - 1_000, true, now).kind, "revoked");
  assert.equal(formatCountdown(599_000), "09:59");
  assert.equal(formatCountdown(0), "00:00");
  assert.equal(formatCountdown(-5000), "00:00");
});
