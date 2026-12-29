// Windows only. Create the real WPF controls without Show/Run, so Loaded never starts polling or the notch.
using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using BunnyA.Models;
using BunnyA.Services;

namespace BunnyA.WorkTests;

static class Program
{
    private static int checks;

    static void Check(bool ok, string description)
    {
        if (!ok) throw new InvalidOperationException(description);
        Console.WriteLine($"PASS {description}");
        checks++;
    }

    [STAThread]
    static int Main()
    {
        var dir = Directory.CreateTempSubdirectory("bunny-wpf-");
        try
        {
            // Pin an existing invalid file, so even an unexpected read cannot fall back to another Host.
            var credentials = Path.Combine(dir.FullName, "no-host.json");
            File.WriteAllText(credentials, "{}");
            Environment.SetEnvironmentVariable("BUNNY_HOST_CREDENTIALS_FILE", credentials);
            Environment.SetEnvironmentVariable("BUNNY_HOST_DATA_DIRECTORY", dir.FullName);
            Application.ResourceAssembly = typeof(MainWindow).Assembly;
            var app = new App();
            app.InitializeComponent();
            var window = new MainWindow();
            T Control<T>(string name) where T : FrameworkElement =>
                window.FindName(name) as T ?? throw new InvalidOperationException("Missing " + name);
            const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
            var state = typeof(MainWindow).GetField("lastRoot", flags)!;
            var apply = typeof(MainWindow).GetMethod("ApplyTasks", flags)!;
            void Display(JsonElement root)
            {
                state.SetValue(window, root);
                apply.Invoke(window, [root]);
            }
            var active = Control<ListBox>("ActiveTasksList");
            var history = Control<ListBox>("TaskHistoryList");
            var approvals = Control<ListBox>("PendingApprovalsList");
            var cancel = Control<Button>("CancelActiveTaskButton");
            var start = Control<Button>("RunWithAgentsButton");
            var header = Control<TextBlock>("MissionStepsHeader");
            using var fixture = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "work-lifecycle.fixture.json")));
            var root = fixture.RootElement;
            var cases = root.JsonArr("cases").ToArray();
            var tasks = cases.Where(c => c.Json("kind") == "task").ToArray();
            var missions = cases.Where(c => c.Json("kind") == "mission").ToArray();
            var snapshot = JsonSerializer.SerializeToElement(new { tasks, missions = new { missions }, presentation = root.JsonObj("presentation") });
            Display(snapshot);
            var rows = active.Items.Cast<TaskRow>().Concat(history.Items.Cast<TaskRow>()).ToArray();
            Check(cases.Length > 0 && rows.Length == cases.Length, "all work rows bound");
            foreach (var c in cases)
            {
                var kind = c.Json("kind") == "mission" ? "mission" : "orch";
                var row = rows.Single(r => r.Kind == kind && r.Id == c.Json("id"));
                Check(row.ToString().Contains(" · " + c.Json("label")) && row.Lifecycle?.Trail == c.Json("trail")
                      && row.State == c.Json("state")!.ToUpperInvariant(), $"{kind} {row.Id} label, trail and raw command state");
            }
            Check(approvals.Items.Count == 1, "only the actual plan requests approval");
            active.SelectedItem = rows.Single(r => r.Id == "review");
            Check(header.Text.Contains("Proposed → Waiting for approval") && cancel.IsEnabled && start.IsEnabled,
                  "selected mission shows its history and available controls");
            active.SelectedItem = rows.Single(r => r.Id == "pending");
            Check(!start.IsEnabled && cancel.IsEnabled, "presentation alone cannot authorize a plan");
            Display(snapshot);
            Check(active.SelectedItem is TaskRow { Id: "pending", Kind: "mission" }, "selection survives a refresh");
            Display(JsonSerializer.SerializeToElement(new { tasks }));
            Check(active.SelectedItem == null && !start.IsEnabled && !cancel.IsEnabled, "removed selection disables commands");
            Check(active.Items.Cast<TaskRow>().All(row => row.Lifecycle == null), "older Host clears prior history");
            Check(!window.IsLoaded && !window.IsVisible, "no live workstation started");
            Console.WriteLine($"Windows WPF checks passed: {checks}");
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("FAIL " + ex.GetBaseException().Message);
            return 1;
        }
        finally { dir.Delete(true); }
    }
}
