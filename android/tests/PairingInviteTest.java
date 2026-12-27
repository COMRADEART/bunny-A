package com.routeragent.jev;

public final class PairingInviteTest {
    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError("FAIL: " + label);
    }

    public static void main(String[] args) {
        String code = "AbCdEfGh12345678";
        PairingInvite.Parsed https = PairingInvite.parse("https://mac.tailnet.ts.net/?companion=1#pair=" + code);
        check(https != null && "https://mac.tailnet.ts.net/".equals(https.origin) && code.equals(https.code), "HTTPS fragment invite");

        PairingInvite.Parsed deep = PairingInvite.parse("bunnya://pair#origin=https%3A%2F%2Fmac.tailnet.ts.net%3A8443&code=" + code);
        check(deep != null && "https://mac.tailnet.ts.net:8443/".equals(deep.origin) && code.equals(deep.code), "bunnya:// fragment invite");

        PairingInvite.Parsed block = PairingInvite.parse("Bunny A Pairing Invite\nAddress: https://mac.tailnet.ts.net\nCode: " + code);
        check(block != null && "https://mac.tailnet.ts.net/".equals(block.origin) && code.equals(block.code), "multi-line invite");

        String[] invalid = {
            "",
            "short",
            "https://mac.tailnet.ts.net/?code=" + code,
            "bunnya://pair?code=" + code,
            "http://mac.tailnet.ts.net/?companion=1#pair=" + code,
            "https://localhost/?companion=1#pair=" + code,
            "https://127.0.0.1/?companion=1#pair=" + code,
            "bunnya://other#origin=https%3A%2F%2Fmac.tailnet.ts.net&code=" + code,
            "https://mac.tailnet.ts.net/?companion=1#pair=bad!code",
        };
        for (String bad : invalid) {
            check(PairingInvite.parse(bad) == null, "must reject: " + bad);
        }
        System.out.println("PairingInviteTest passed: 12 checks.");
    }
}
