package com.routeragent.jev;

public final class SseLineParserTest {
    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError("FAIL: " + label);
    }

    public static void main(String[] args) {
        SseLineParser p = new SseLineParser();
        check(p.feedLine(": keepalive") == SseLineParser.NONE, "comment ignored");
        check(p.feedLine("event: ready") == SseLineParser.NONE, "ready buffered");
        check(p.feedLine("data: {\"ok\":true}") == SseLineParser.NONE, "data buffered");
        check(p.feedLine("") == SseLineParser.READY, "ready emitted");
        check(p.feedLine("event: hb") == SseLineParser.NONE, "hb buffered");
        check(p.feedLine("") == SseLineParser.HEARTBEAT, "hb emitted");
        check(p.feedLine("data: 99\r") == SseLineParser.NONE, "CRLF data buffered");
        check(p.feedLine("\r") == SseLineParser.INVALIDATE, "invalidate emitted");
        check(p.feedLine("") == SseLineParser.NONE, "empty frame ignored");
        System.out.println("SseLineParserTest passed: 9 checks.");
    }
}
