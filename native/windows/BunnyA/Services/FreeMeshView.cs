using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace BunnyA.Services;

/// <summary>One FreeMesh model as the Models screen lists it.</summary>
public sealed record FreeMeshRow(string Model, string Status, string Reason, string Quota)
{
    public override string ToString() => $"{Model} · {Status}{(Reason.Length > 0 ? $" — {Reason}" : "")} · {Quota}";
}

/// <summary>
/// BunnyRouter FreeMesh (AUTO_FREE): the read-only "freeMesh" section of /state. UNKNOWN stays UNKNOWN; edits
/// (attestations, runtimes, re-verification) happen in the Island's AI &amp; Models → FreeMesh. Pure; never throws on Host data.
/// </summary>
public static class FreeMeshView
{
    private static readonly Dictionary<string, string> Status = new() { ["VERIFIED_FREE"] = "Verified free", ["LOCAL"] = "Local · this PC", ["BLOCKED"] = "Not eligible" };

    private static double? Num(JsonElement e, string name) =>
        e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : null;

    public static string Quota(JsonElement e)
    {
        if (e.Json("zeroCost") == "LOCAL") return "no provider quota";
        var q = e.JsonObj("quota");
        var limit = Num(q, "dailyLimit") is { } l ? $"{l:0}/day{(q.Json("dailyLimitSource") == "published" ? "" : " (Bunny ceiling)")}" : "limit UNKNOWN";
        var head = Num(q, "headroom") is { } h ? $"{h * 100:0}% headroom" : "headroom UNKNOWN";
        return $"{q.JsonLong("requestsToday")} today · {limit} · {head}";
    }

    public static IReadOnlyList<FreeMeshRow> Rows(JsonElement root) =>
        root.JsonObj("freeMesh").JsonArr("endpoints")
            .Where(e => e.ValueKind == JsonValueKind.Object && e.Json("model") is { Length: > 0 })
            .Select(e => new FreeMeshRow(e.Json("model")!, Status.GetValueOrDefault(e.Json("zeroCost") ?? "", "UNKNOWN"), e.Json("reason") ?? "", Quota(e)))
            .ToList();

    /// <summary>Null when the Host predates FreeMesh.</summary>
    public static string? Summary(JsonElement root, string? routingPriority)
    {
        var mesh = root.JsonObj("freeMesh");
        if (mesh.ValueKind != JsonValueKind.Object) return null;
        var rows = Rows(root);
        var usable = rows.Count(r => r.Status != "Not eligible" && r.Status != "UNKNOWN");
        var fallback = mesh.Json("localFallback") == "ready" ? "ready" : "unavailable";
        var today = mesh.JsonObj("totals").JsonLong("requestsToday");
        return $"FreeMesh · AUTO_FREE {(routingPriority == "auto_free" ? "on" : "off")} · {usable} of {rows.Count} usable at zero cost · local fallback {fallback} · today {today} requests, $0.00";
    }
}
