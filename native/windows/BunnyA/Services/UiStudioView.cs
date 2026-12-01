using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace BunnyA.Services;

/// <summary>One UI Studio version as the Windows tab lists it. Only a ready version can be copied or downloaded.</summary>
public sealed record UiVersionRow(string Id, int N, string State, string Instruction)
{
    public bool CanExport => State == "Ready";
    public string ShortInstruction
    {
        get
        {
            var text = Regex.Replace(Instruction, @"\s+", " ").Trim();
            return text.Length > 60 ? text[..59] + "…" : text;
        }
    }
    public override string ToString() => $"v{N} · {State} · {ShortInstruction}";
}

public sealed record UiDesignRow(string Id, string Title, IReadOnlyList<UiVersionRow> Versions)
{
    public override string ToString() => $"{Title} · {Versions.Count} version{(Versions.Count == 1 ? "" : "s")}";
}

/// <summary>
/// UI Studio (read-and-export tab): the `uiStudio` section of the workstation /state (metadata only, never HTML),
/// the HTML from `ui.version.get`, and the web's download name. Pure; never throws on Host data.
/// </summary>
public static class UiStudioView
{
    private static readonly Dictionary<string, string> States = new()
    {
        ["generating"] = "Generating", ["ready"] = "Ready", ["rejected"] = "Rejected", ["failed"] = "Failed",
    };

    public static IReadOnlyList<UiDesignRow> Parse(JsonElement root) =>
        root.JsonObj("uiStudio").JsonArr("designs")
            .Where(d => d.ValueKind == JsonValueKind.Object && d.Json("id") is { Length: > 0 })
            .Select(d => new UiDesignRow(d.Json("id")!, d.Json("title") ?? "Untitled design",
                d.JsonArr("versions")
                    .Where(v => v.ValueKind == JsonValueKind.Object && v.Json("id") is { Length: > 0 })
                    .Select(v => new UiVersionRow(v.Json("id")!, (int)v.JsonLong("n"), States.GetValueOrDefault(v.Json("state") ?? "", "Unknown"), v.Json("instruction") ?? ""))
                    .ToList()))
            .ToList();

    /// <summary>The version to select: the owner's choice while it still exists, else the newest ready one, else the newest.</summary>
    public static UiVersionRow? PickVersion(IReadOnlyList<UiVersionRow> versions, string? previousId) =>
        versions.FirstOrDefault(v => v.Id == previousId)
        ?? versions.Where(v => v.CanExport).MaxBy(v => v.N)
        ?? versions.MaxBy(v => v.N);

    /// <summary>The page from a `ui.version.get` reply, or null when it carries none.</summary>
    public static string? HtmlFrom(JsonElement reply) => reply.JsonObj("data").JsonObj("version").Json("html");

    /// <summary>Same rule as the web Island's downloadName.</summary>
    public static string DownloadName(string title, int n)
    {
        var slug = Regex.Replace(title.ToLowerInvariant(), "[^a-z0-9]+", "-").Trim('-');
        if (slug.Length > 60) slug = slug[..60];
        return $"{(slug.Length == 0 ? "design" : slug)}-v{n}.html";
    }
}
