using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.Json;

namespace BunnyA.Services;

/// <summary>One row of the round list or the project list: what it says, and the id a command needs.</summary>
public sealed record SecurityRow(string Id, string Title)
{
    public override string ToString() => Title;
}

/// <summary>What the owner can do with a round now, and the sentence that goes with it.</summary>
public sealed record SecurityDecision(bool Continue, bool Stop, bool Show, bool Apply, bool LeaveOut, bool Keep, bool Undo, string Text);

/// <summary>
/// The security round page: the `security` section of the workstation /state and the replies of the `securityround.*`
/// commands. Same words and rules as the web page (security-model.ts). Pure; never throws on Host data.
/// </summary>
public static class SecurityView
{
    private static readonly (string Id, string Name, string Role)[] Team =
    {
        ("spear", "Spear", "Way in"), ("sword", "Sword", "Access"), ("chakra", "Chakra", "Parts"), ("gada", "Gada", "Defender"),
    };
    private static readonly (string State, string Title)[] Groups =
    {
        ("found", "Found so far"), ("fixed", "Fixed"), ("open", "Still open"), ("unproven", "Not proven"),
    };

    public static List<JsonElement> Runs(JsonElement root) =>
        root.JsonObj("security").JsonArr("runs").Where(r => r.Json("id") is { Length: > 0 }).ToList();

    public static List<SecurityRow> RunRows(IEnumerable<JsonElement> runs) =>
        runs.Select(r => new SecurityRow(r.Json("id")!, $"{r.Json("projectName") ?? "Project"} · {Label(r.Json("status"))}")).ToList();

    public static List<SecurityRow> Projects(JsonElement root) =>
        root.JsonArr("projects")
            .Where(p => p.Json("id") is { Length: > 0 } && p.Json("lifecycle") != "ARCHIVED")
            .Select(p => new SecurityRow(p.Json("id")!, p.Json("name") ?? p.Json("id")!))
            .ToList();

    /// <summary>The owner's choice while it is still listed, else the newest round, which the Host lists first.</summary>
    public static JsonElement? Shown(IReadOnlyList<JsonElement> runs, string? id)
    {
        foreach (var run in runs) if (run.Json("id") == id) return run;
        return runs.Count > 0 ? runs[0] : null;
    }

    public static string Headline(JsonElement run) =>
        $"{run.Json("projectName") ?? "Project"} · {Label(run.Json("status"))} · {run.JsonLong("activeMs") / 60_000} min of work";

    /// <summary>Fixes can be applied only after they were shown, and files the owner changed since are left out only on request.</summary>
    public static SecurityDecision Decide(JsonElement run, bool changesShown, IReadOnlyList<string> conflicts)
    {
        var status = run.Json("status");
        var decided = run.Json("decision");
        var offer = status == "completed" && decided == null && run.JsonArr("changed").Any();
        var seen = offer && changesShown;
        var text = offer
            ? conflicts.Count switch
            {
                0 => "Your project has not been changed.",
                1 => "Nothing was written yet. 1 file would stay as it is:",
                _ => $"Nothing was written yet. {conflicts.Count} files would stay as they are:",
            }
            : decided switch
            {
                "applied" => "The fixes are in your project.",
                "kept" => "Your project was left as it is.",
                "undone" => run.JsonArr("refused").Any() ? "Undone, except for these files:" : "Undone. Your project is as it was before.",
                _ => "",
            };
        return new SecurityDecision(
            Continue: status == "paused",
            Stop: status is "running" or "queued" or "paused",
            Show: offer,
            Apply: seen && conflicts.Count == 0,
            LeaveOut: seen && conflicts.Count > 0,
            Keep: offer,
            Undo: decided == "applied",
            Text: text);
    }

    /// <summary>The page's text: who is at work, what was found, the notes, and how the owner's decision stands.</summary>
    public static string Report(JsonElement run, SecurityDecision decision, IReadOnlyList<string> conflicts)
    {
        var text = new StringBuilder();
        var by = run.Json("status") == "running" ? run.Json("by") : null;
        text.AppendLine(string.Join("   ", Team.Select(m => $"{m.Name} ({m.Role}){(m.Id == by ? " · At work" : "")}")));
        if (run.Json("reason") is { Length: > 0 } reason) text.AppendLine().AppendLine(reason);
        foreach (var (state, title) in Groups)
        {
            var findings = run.JsonArr("findings").Where(f => f.Json("state") == state).ToList();
            if (findings.Count == 0) continue;
            text.AppendLine().AppendLine($"{title} ({findings.Count})");
            foreach (var finding in findings)
            {
                text.AppendLine($"• {finding.Json("what")}");
                if (finding.Json("harm") is { Length: > 0 } harm) text.AppendLine($"  {harm}");
                text.AppendLine($"  {FindingLine(finding)}");
                if (finding.Json("note") is { Length: > 0 } note && note != finding.Json("harm")) text.AppendLine($"  {note}");
            }
        }
        var notes = run.JsonArr("notes").Where(n => n.ValueKind == JsonValueKind.String).Select(n => n.GetString()).ToList();
        if (notes.Count > 0) text.AppendLine().AppendLine(string.Join(Environment.NewLine, notes));
        if (decision.Text.Length > 0) text.AppendLine().AppendLine(decision.Text);
        foreach (var line in run.Json("decision") != null ? Refused(run) : conflicts) text.AppendLine($"  {line}");
        return text.ToString().TrimEnd();
    }

    public static string FindingLine(JsonElement finding)
    {
        var proof = finding.Json("proof") switch { "browser" => "Shown in the browser", "code" => "Found in the code, not run", _ => "Not proven" };
        var by = finding.Json("by") ?? "";
        var who = Team.Where(m => m.Id == by).Select(m => m.Name).FirstOrDefault() ?? by;
        return $"{finding.Json("file")}, line {finding.JsonLong("line")} · {proof} · {who}";
    }

    /// <summary>All changes of a `securityround.report` reply in full, or null when it carries none: nothing was shown then.</summary>
    public static string? ChangesFrom(JsonElement reply)
    {
        var text = new StringBuilder();
        foreach (var change in reply.JsonObj("data").JsonArr("changes").Where(c => c.Json("file") is { Length: > 0 }))
        {
            if (text.Length > 0) text.AppendLine();
            text.AppendLine($"── {change.Json("file")}");
            foreach (var line in change.JsonArr("lines")) text.AppendLine($"{line.Json("kind")} {line.Json("text")}");
        }
        return text.Length > 0 ? text.ToString().TrimEnd('\r', '\n') : null;
    }

    /// <summary>Why nothing was written, from a `securityround.apply` reply. Empty once something was written.</summary>
    public static List<string> ConflictsFrom(JsonElement reply)
    {
        var data = reply.JsonObj("data");
        return data.JsonArr("written").Any() ? new List<string>() : Refused(data);
    }

    private static List<string> Refused(JsonElement from) =>
        from.JsonArr("refused").Where(r => r.Json("file") is { Length: > 0 }).Select(r => $"{r.Json("file")}: {r.Json("why")}").ToList();

    private static string Label(string? status) => status is { Length: > 0 } ? char.ToUpperInvariant(status[0]) + status[1..] : "Unknown";
}
