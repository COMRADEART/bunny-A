package com.routeragent.jev;

/**
 * BunnyRouter FreeMesh on the phone: read-only zero-cost status lines from the Host's device projection. A paired phone
 * never sees the routing priority, so AUTO_FREE reads as UNKNOWN here. Kept free of android.* and org.json for plain JVM
 * tests (android/tests/FreeMeshSummaryTest).
 */
final class FreeMeshSummary {
    private FreeMeshSummary() {}

    static String status(String zeroCost) {
        if ("VERIFIED_FREE".equals(zeroCost)) return "Verified free";
        if ("LOCAL".equals(zeroCost)) return "Local · workstation";
        if ("BLOCKED".equals(zeroCost)) return "Not eligible";
        return "UNKNOWN";
    }

    /** headroom and dailyLimit are null when the Host reports UNKNOWN; never replaced by a number. */
    static String row(String zeroCost, String reason, Double headroom, long requestsToday, Long dailyLimit, boolean published) {
        String text = status(zeroCost);
        if (reason != null && !reason.isEmpty()) text += " — " + reason;
        if ("LOCAL".equals(zeroCost)) return text + " · no provider quota";
        String limit = dailyLimit == null ? "limit UNKNOWN" : dailyLimit + "/day" + (published ? "" : " (Bunny ceiling)");
        String head = headroom == null ? "headroom UNKNOWN" : Math.round(headroom * 100) + "% headroom";
        return text + " · " + requestsToday + " today · " + limit + " · " + head;
    }

    static String summary(int usable, int total, boolean localReady, long requestsToday) {
        return "AUTO_FREE status is shown on Windows · " + usable + " of " + total + " usable at zero cost · local fallback "
            + (localReady ? "ready" : "unavailable") + " · today " + requestsToday + " requests, $0.00";
    }
}
