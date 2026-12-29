package com.routeragent.jev;

import java.util.Locale;

/** Display rules shared by the native work list and file browser. */
final class CompanionUi {
    private CompanionUi() {}
    static String state(String state) {
        String label = state.replace('_',' ').trim().toLowerCase(Locale.ROOT);
        if (label.isEmpty()) return "Unknown";
        return Character.toUpperCase(label.charAt(0)) + label.substring(1);
    }
    static String count(int n, String noun) {
        return n + " " + noun + (n == 1 ? "" : "s");
    }
    static String size(long n) {
        if (n < 1024) return n + " B";
        if (n < 1048576) return String.format(Locale.ROOT, "%.1f KB", n / 1024.0);
        return String.format(Locale.ROOT, "%.1f MB", n / 1048576.0);
    }
    static String parent(String path) {
        return path.substring(0,Math.max(0,path.lastIndexOf('/')));
    }
    static boolean validName(String name) {
        return !name.trim().isEmpty() && !".".equals(name) && !"..".equals(name)
                && name.indexOf('/') < 0 && name.indexOf('\\') < 0
                && name.chars().noneMatch(Character::isISOControl);
    }
    // Never turn a binary preview, missing payload or unversioned response into a text write.
    static boolean canEdit(String encoding,String version,boolean hasText) {
        return "utf8".equals(encoding) && !version.isEmpty() && hasText;
    }
}
