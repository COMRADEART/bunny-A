package com.routeragent.jev;

public final class CompanionUiTest {
    static int checks;
    static void eq(Object expected,Object actual) {
        if (!expected.equals(actual)) throw new AssertionError(expected+" != "+actual);
        checks++;
    }
    public static void main(String[] args) {
        eq("In progress", CompanionUi.state("IN_PROGRESS"));
        eq("Waiting for approval", CompanionUi.state("waiting_for_approval"));
        eq("Unknown", CompanionUi.state(""));
        eq("2 files", CompanionUi.count(2,"file"));
        eq("1 task", CompanionUi.count(1,"task"));
        eq("980 B", CompanionUi.size(980));
        eq("1.5 KB", CompanionUi.size(1536));
        eq("1.0 MB", CompanionUi.size(1048576));
        eq("a", CompanionUi.parent("a/b"));
        eq("", CompanionUi.parent("folder"));
        eq("", CompanionUi.parent(""));
        for (String s:new String[]{"..",".","x/y","x\\y"," ","a\nb"}) eq(false,CompanionUi.validName(s));
        eq(true,CompanionUi.validName("Project notes.md"));
        eq(false,CompanionUi.canEdit("base64","abcdef",true));
        eq(false,CompanionUi.canEdit("utf8","",true));
        eq(false,CompanionUi.canEdit("utf8","abcdef",false));
        eq(true,CompanionUi.canEdit("utf8","abcdef",true));
        System.out.println("CompanionUiTest: "+checks+" checks passed");
    }
}
