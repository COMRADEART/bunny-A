package com.routeragent.jev;

import java.util.Locale;

/** Stateful line-by-line Server-Sent Events parser for `/api/bunny-events` (Java 8 pure). */
public final class SseLineParser {
    public static final int NONE = 0;
    public static final int READY = 1;
    public static final int HEARTBEAT = 2;
    public static final int INVALIDATE = 3;

    private String eventName = "";
    private boolean hasData = false;

    public int feedLine(String rawLine) {
        if (rawLine == null) return NONE;
        String line = rawLine.endsWith("\r") ? rawLine.substring(0, rawLine.length() - 1) : rawLine;
        if (line.isEmpty()) {
            int signal = NONE;
            if ("ready".equals(eventName)) signal = READY;
            else if ("hb".equals(eventName)) signal = HEARTBEAT;
            else if (hasData) signal = INVALIDATE;
            eventName = "";
            hasData = false;
            return signal;
        }
        if (line.startsWith(":")) return NONE;
        if (line.startsWith("event:")) {
            eventName = line.substring("event:".length()).trim().toLowerCase(Locale.ROOT);
        } else if (line.startsWith("data:")) {
            hasData = true;
        }
        return NONE;
    }
}
