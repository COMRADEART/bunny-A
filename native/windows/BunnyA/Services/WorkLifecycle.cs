using System.Text.Json;

namespace BunnyA.Services;

// Read-only. The raw TaskRow.State remains the source for command routing.
public sealed record WorkLifecycle(string Label, string Trail)
{
    public static WorkLifecycle? Find(JsonElement root, string kind, string id)
    {
        var item = root.JsonObj("presentation").JsonArr("work")
            .FirstOrDefault(row => row.Json("kind") == kind && row.Json("id") == id);
        if (item.Json("label") is not { Length: > 0 } label) return null;
        var names = item.JsonArr("timeline").Select(entry => entry.Json("label"))
            .Where(name => !string.IsNullOrEmpty(name)).ToList();
        if (names.LastOrDefault() != label) names.Add(label);
        return new(label, string.Join(" → ", names));
    }
}
