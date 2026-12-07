package com.routeragent.jev;

/** FreeMesh phone status lines: UNKNOWN is never turned into a number. Runs without Android (scripts/build-android.ps1). */
public final class FreeMeshSummaryTest {
    private static int checks;
    private static void eq(String expected, String actual, String what) {
        if (!expected.equals(actual)) throw new AssertionError(what + ": expected <" + expected + "> got <" + actual + ">");
        checks++; System.out.println("  PASS " + what);
    }
    public static void main(String[] args) {
        eq("Verified free · 3 today · 1000/day · 50% headroom", FreeMeshSummary.row("VERIFIED_FREE", null, 0.5, 3, 1000L, true), "verified row");
        eq("Not eligible — not confirmed · 0 today · limit UNKNOWN · headroom UNKNOWN", FreeMeshSummary.row("BLOCKED", "not confirmed", null, 0, null, false), "unknown stays unknown");
        eq("Not eligible · 1 today · 100/day (Bunny ceiling) · headroom UNKNOWN", FreeMeshSummary.row("BLOCKED", "", null, 1, 100L, false), "bunny ceiling labelled");
        eq("Local · workstation · no provider quota", FreeMeshSummary.row("LOCAL", null, null, 0, null, false), "local row");
        eq("UNKNOWN", FreeMeshSummary.status("SOMETHING_NEW"), "unknown status");
        eq("AUTO_FREE status is shown on Windows · 2 of 3 usable at zero cost · local fallback ready · today 4 requests, $0.00", FreeMeshSummary.summary(2, 3, true, 4), "summary");
        System.out.println("FreeMeshSummaryTest: " + checks + " checks passed");
    }
}
