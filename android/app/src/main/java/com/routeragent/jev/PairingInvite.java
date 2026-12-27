package com.routeragent.jev;

import java.net.URI;
import java.net.URLDecoder;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Fragment-only pairing invite parser (Java 8 / minSdk 26 safe). Rejects query-param `?code=` leaks. */
public final class PairingInvite {
    public static final class Parsed {
        public final String origin;
        public final String code;

        public Parsed(String origin, String code) {
            this.origin = origin;
            this.code = code;
        }
    }

    private PairingInvite() {}

    public static boolean isValidCode(String code) {
        if (code == null) return false;
        String trimmed = code.trim();
        return trimmed.matches("[A-Za-z0-9_-]{8,100}");
    }

    private static String urlDecode(String value) {
        try {
            return URLDecoder.decode(value, "UTF-8");
        } catch (Exception ex) {
            return value;
        }
    }

    private static Map<String, String> fragmentMap(String rawFragment) {
        Map<String, String> out = new HashMap<String, String>();
        if (rawFragment == null || rawFragment.isEmpty()) return out;
        String[] parts = rawFragment.split("&");
        for (String part : parts) {
            int eq = part.indexOf('=');
            if (eq <= 0 || eq >= part.length() - 1) continue;
            String k = part.substring(0, eq).toLowerCase(Locale.ROOT);
            String v = urlDecode(part.substring(eq + 1));
            out.put(k, v);
        }
        return out;
    }

    private static boolean hasQuerySecret(String rawQuery) {
        if (rawQuery == null || rawQuery.isEmpty()) return false;
        String[] parts = rawQuery.split("&");
        for (String part : parts) {
            int eq = part.indexOf('=');
            String key = (eq >= 0 ? part.substring(0, eq) : part).toLowerCase(Locale.ROOT);
            if ("code".equals(key) || "pair".equals(key)) return true;
        }
        return false;
    }

    public static Parsed parse(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;

        // Multi-line pasted invite block ("Address: ..." + "Code: ..." or "Link: ...")
        if (trimmed.indexOf('\n') >= 0) {
            String foundOrigin = null;
            String foundCode = null;
            String[] lines = trimmed.split("\\r?\\n");
            for (String rawLine : lines) {
                String line = rawLine.trim();
                String lower = line.toLowerCase(Locale.ROOT);
                if (lower.startsWith("address:")) {
                    String cand = line.substring("address:".length()).trim();
                    try { foundOrigin = ServerAddress.normalize(cand); } catch (IllegalArgumentException ignored) {}
                } else if (lower.startsWith("code:")) {
                    String cand = line.substring("code:".length()).trim();
                    if (isValidCode(cand)) foundCode = cand;
                } else if (lower.startsWith("link:")) {
                    Parsed p = parse(line.substring("link:".length()).trim());
                    if (p != null) {
                        if (foundOrigin == null) foundOrigin = p.origin;
                        if (foundCode == null) foundCode = p.code;
                    }
                }
            }
            if (foundOrigin != null && foundCode != null) return new Parsed(foundOrigin, foundCode);
            return null;
        }

        URI uri;
        try {
            uri = new URI(trimmed);
        } catch (Exception ex) {
            return null;
        }
        String scheme = uri.getScheme();
        if (scheme == null) return null;
        scheme = scheme.toLowerCase(Locale.ROOT);
        if (hasQuerySecret(uri.getRawQuery())) return null;

        Map<String, String> frag = fragmentMap(uri.getRawFragment());

        if ("bunnya".equals(scheme)) {
            String host = uri.getHost();
            if (host == null || !"pair".equalsIgnoreCase(host)) return null;
            String rawOrigin = frag.get("origin");
            String rawCode = frag.containsKey("code") ? frag.get("code") : frag.get("pair");
            if (rawOrigin == null || !isValidCode(rawCode)) return null;
            try {
                return new Parsed(ServerAddress.normalize(rawOrigin), rawCode.trim());
            } catch (IllegalArgumentException ex) {
                return null;
            }
        }

        if ("https".equals(scheme)) {
            String rawCode = frag.containsKey("pair") ? frag.get("pair") : frag.get("code");
            if (!isValidCode(rawCode)) return null;
            String rawOrigin = frag.get("origin");
            if (rawOrigin == null || rawOrigin.isEmpty()) {
                String host = uri.getHost();
                if (host == null || host.isEmpty()) return null;
                int port = uri.getPort();
                rawOrigin = port > 0 && port != 443 ? "https://" + host + ":" + port : "https://" + host;
            }
            try {
                return new Parsed(ServerAddress.normalize(rawOrigin), rawCode.trim());
            } catch (IllegalArgumentException ex) {
                return null;
            }
        }

        return null;
    }
}
