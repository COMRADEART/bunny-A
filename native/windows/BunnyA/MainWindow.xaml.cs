using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using BunnyA.Models;
using BunnyA.Services;

namespace BunnyA;

public partial class MainWindow : Window
{
    private static readonly string[] Tabs = { "Chat", "Tasks", "SkyDrive", "Approvals", "Memory", "Settings" };
    private string currentTasksSub = "Agents";
    private string currentSettingsSub = "General";
    private string skyDriveCurrentPath = "";
    private string skyDriveSelectedFile = "";
    private string skyDriveSelectedSha = "";
    private bool skyDriveShowTrash;
    private readonly List<JsonElement> skyDriveListRows = new();
    private readonly List<JsonElement> skyDriveVersionRows = new();
    private readonly List<JsonElement> skyDiveRows = new();
    private string selectedSkyDiveId = "";
    private readonly List<JsonElement> nocaRows = new();
    private string selectedNocaRunId = "";
    private string pendingNocaCallId = "";
    private string pendingNocaCallDigest = "";
    private static readonly HashSet<string> WorkingPresentation = new() { "PLANNING", "RESEARCHING", "CODING", "TESTING", "FILE_WORK", "ACTIVE", "VERIFYING" };
    private static readonly HashSet<string> WaitingPresentation = new() { "WAITING", "WAITING_FOR_USER", "PAUSED", "RECOVERING" };

    private readonly HostClient hostClient = new();
    private readonly DispatcherTimer refreshTimer = new() { Interval = TimeSpan.FromSeconds(3) };
    private readonly DispatcherTimer activityDebounce = new() { Interval = TimeSpan.FromMilliseconds(300) };
    /// <summary>Phase 3: level changes raise no Host event, so the voice section alone is read this often, only while capture is confirmed.</summary>
    private readonly DispatcherTimer voiceLevelTimer = new() { Interval = TimeSpan.FromMilliseconds(250) };
    private bool voiceLevelInFlight;
    private readonly CancellationTokenSource lifetime = new();
    private NotchWindow? notchWindow;

    private bool refreshInFlight;
    private long refreshSeq;
    private long appliedSeq;
    private int consecutiveFailures;
    private bool isClosed;
    private bool exiting;
    private bool rebinding;
    private bool hostRestartedDuringChat;
    private JsonElement lastRoot;

    private int selectedSpeakerSlot = 0; // 0 = Bunny, 1 = Gada, 2 = Spear, 3 = Chakra, 4 = Sword
    private string activeComposerMode = "ask"; // ask | plan | build | skydive
    private List<ProjectItem> registeredProjects = new();
    private string? activeInferenceTaskId;
    private readonly List<ChatMessage> chatMessages = new();
    private List<ModelItem> chatModels = new();
    private string chatModelSignature = "";

    private List<PendingApprovalItem> currentApprovals = new();
    private List<TaskRow> currentTaskRows = new();
    private readonly Dictionary<string, (bool ok, string scope, string effects, string context)> inspected = new();
    private readonly List<string> decisions = new();

    private string lastVoiceLine = "";
    private JsonElement taskPolicy;
    private (double cpu, double gpu)? thermalWarn;

    public MainWindow()
    {
        InitializeComponent();
        hostClient.HostChanged += OnHostChanged;
        activityDebounce.Tick += (_, _) => { activityDebounce.Stop(); _ = RefreshAllStateAsync(); };
        refreshTimer.Tick += (_, _) => _ = RefreshAllStateAsync();
        voiceLevelTimer.Tick += async (_, _) =>
        {
            if (voiceLevelInFlight) return;
            voiceLevelInFlight = true;
            try
            {
                var voice = (await hostClient.SendCommandAsync("voice.state", new { }, lifetime.Token)).JsonObj("voice");
                notchWindow?.UpdateVoice(voice);
                if (!voice.JsonBool("capturing")) voiceLevelTimer.Stop();
            }
            catch (Exception) { voiceLevelTimer.Stop(); }
            finally { voiceLevelInFlight = false; }
        };
        PreviewKeyDown += Window_PreviewKeyDown;

        Loaded += async (_, _) =>
        {
            notchWindow = new NotchWindow(this);
            notchWindow.EdgeChanged += SyncNotchEdgeCombo;
            notchWindow.Show();
            SyncNotchEdgeCombo(notchWindow.CurrentEdge);
            ToggleNotchButton.Content = "💎 Hide Glass Notch";

            await RefreshAllStateAsync();
            if (isClosed) return;
            refreshTimer.Start();
            // The activity stream only wakes a refresh; /state stays the source of truth and polling the fallback.
            _ = hostClient.RunEventStreamAsync(() => Dispatcher.BeginInvoke(() => { if (!activityDebounce.IsEnabled) activityDebounce.Start(); }), lifetime.Token);
        };

        Closing += (_, e) =>
        {
            // Closing hides the window; the notch keeps Bunny A reachable. Only Quit exits.
            if (exiting) return;
            e.Cancel = true;
            Hide();
            if (notchWindow is { IsVisible: false })
            {
                notchWindow.Show();
                ToggleNotchButton.Content = "💎 Hide Glass Notch";
            }
        };

        Closed += (_, _) =>
        {
            isClosed = true;
            refreshTimer.Stop();
            activityDebounce.Stop();
            voiceLevelTimer.Stop();
            lifetime.Cancel();
            hostClient.Dispose();
            lifetime.Dispose();
        };
    }

    // ==========================================
    // NAVIGATION & LIFECYCLE
    // ==========================================

    public void SelectTab(string tabName)
    {
        // Map both streamlined 5-tab names and legacy internal screen names cleanly.
        string topTab;
        string screen;
        switch (tabName)
        {
            case "Chat":
                topTab = "Chat"; screen = "Chat"; break;
            case "SkyDrive":
                topTab = "SkyDrive"; screen = "SkyDrive"; break;
            case "Tasks":
                topTab = "Tasks"; screen = currentTasksSub; break;
            case "Agents":
            case "SkyDive":
            case "NOCA":
            case "Projects":
            case "Connected":
            case "History":
            case "Security":
                topTab = "Tasks"; currentTasksSub = tabName; screen = tabName; break;
            case "Approvals":
                topTab = "Approvals"; screen = "Approvals"; break;
            case "Memory":
            case "Lotus":
                topTab = "Memory"; screen = "Lotus"; break;
            case "Settings":
                topTab = "Settings"; screen = currentSettingsSub; break;
            case "General":
            case "Models":
            case "Voice":
            case "Devices":
                topTab = "Settings"; currentSettingsSub = tabName; screen = tabName; break;
            default:
                topTab = "Chat"; screen = "Chat"; break;
        }

        TasksSubNavBar.Visibility = topTab == "Tasks" ? Visibility.Visible : Visibility.Collapsed;
        SettingsSubNavBar.Visibility = topTab == "Settings" ? Visibility.Visible : Visibility.Collapsed;

        ScreenChat.Visibility = screen == "Chat" ? Visibility.Visible : Visibility.Collapsed;
        ScreenSkyDrive.Visibility = screen == "SkyDrive" ? Visibility.Visible : Visibility.Collapsed;
        if (screen == "SkyDrive") _ = LoadSkyDriveAsync(skyDriveCurrentPath);
        ScreenAgents.Visibility = screen == "Agents" ? Visibility.Visible : Visibility.Collapsed;
        ScreenSkyDive.Visibility = screen == "SkyDive" ? Visibility.Visible : Visibility.Collapsed;
        ScreenNoca.Visibility = screen == "NOCA" ? Visibility.Visible : Visibility.Collapsed;
        ScreenProjects.Visibility = screen == "Projects" ? Visibility.Visible : Visibility.Collapsed;
        ScreenConnected.Visibility = screen == "Connected" ? Visibility.Visible : Visibility.Collapsed;
        if (screen == "Connected") _ = LoadConnectedRootsAsync();
        ScreenApprovals.Visibility = screen == "Approvals" ? Visibility.Visible : Visibility.Collapsed;
        ScreenVoice.Visibility = screen == "Voice" ? Visibility.Visible : Visibility.Collapsed;
        ScreenHistory.Visibility = screen == "History" ? Visibility.Visible : Visibility.Collapsed;
        ScreenSecurity.Visibility = screen == "Security" ? Visibility.Visible : Visibility.Collapsed;
        ScreenLotus.Visibility = screen == "Lotus" ? Visibility.Visible : Visibility.Collapsed;
        ScreenModels.Visibility = screen == "Models" ? Visibility.Visible : Visibility.Collapsed;
        ScreenDevices.Visibility = screen == "Devices" ? Visibility.Visible : Visibility.Collapsed;
        ScreenSettings.Visibility = screen == "General" ? Visibility.Visible : Visibility.Collapsed;

        StyleNavButtons(NavButtonsPanel, topTab);
        StyleNavButtons(TasksSubButtonsPanel, currentTasksSub);
        StyleNavButtons(SettingsSubButtonsPanel, currentSettingsSub);
    }

    private void StyleNavButtons(Panel panel, string activeTag)
    {
        foreach (var child in panel.Children)
        {
            if (child is Button btn)
            {
                var match = (string)btn.Tag == activeTag;
                btn.Style = match ? (Style)FindResource("PrimaryButtonStyle") : (Style)FindResource(typeof(Button));
                System.Windows.Automation.AutomationProperties.SetItemStatus(btn, match ? "current" : "");
            }
        }
    }

    public void ShowAndActivate()
    {
        Show();
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        Activate();
    }

    private void NavButton_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is string tabName) SelectTab(tabName);
    }

    private void Window_PreviewKeyDown(object sender, KeyEventArgs e)
    {
        // Ctrl+1..6 select minimal tabs; F5 refreshes from the Host.
        if (Keyboard.Modifiers == ModifierKeys.Control && e.Key is >= Key.D1 and <= Key.D6)
        {
            var index = e.Key - Key.D1;
            SelectTab(Tabs[index]);
            e.Handled = true;
        }
        else if (e.Key == Key.F5)
        {
            _ = RefreshAllStateAsync(force: true);
            e.Handled = true;
        }
    }

    private void Quit_Click(object sender, RoutedEventArgs e)
    {
        // The only clean exit: closing the window just hides it to the notch.
        exiting = true;
        notchWindow?.Close();
        Application.Current.Shutdown(0);
    }

    private void ToggleNotch_Click(object sender, RoutedEventArgs e)
    {
        if (notchWindow == null) return;
        if (notchWindow.IsVisible)
        {
            notchWindow.Hide();
            ToggleNotchButton.Content = "💎 Show Glass Notch";
        }
        else
        {
            notchWindow.Show();
            ToggleNotchButton.Content = "💎 Hide Glass Notch";
        }
    }

    private async void RefreshAll_Click(object sender, RoutedEventArgs e) => await RefreshAllStateAsync(force: true);

    private void OnHostChanged(bool identityChanged)
    {
        // Anything reviewed against the previous Host or epoch is reviewed again; nothing carries over.
        inspected.Clear();
        PendingApprovalsList.SelectedItem = null;
        hostRestartedDuringChat = activeInferenceTaskId != null;
        if (connectedPlan != null) DiscardConnectedPlan("The Host restarted after planning. Generate a new plan.");
        RecordDecision(identityChanged
            ? "A different Bunny A Host is now answering. Pending approvals were cleared for review."
            : "The Host restarted. Pending approvals were cleared for review.");
    }

    // ==========================================
    // HOST STATE
    // ==========================================

    /// <summary>Fetches /state and applies it unless a newer refresh already did. Returns false when no fresh state arrived.</summary>
    private async Task<bool> RefreshAllStateAsync(bool force = false)
    {
        if (isClosed || (refreshInFlight && !force)) return false;
        refreshInFlight = true;
        var seq = ++refreshSeq;
        try
        {
            var root = await hostClient.GetStateAsync(lifetime.Token);
            if (isClosed) return false;
            consecutiveFailures = 0;
            if (seq < appliedSeq) return true; // an older response never overwrites a newer one
            appliedSeq = seq;
            ApplySnapshot(root);
            return true;
        }
        catch (OperationCanceledException) { return false; }
        catch (Exception ex)
        {
            consecutiveFailures++;
            if (!isClosed && seq >= appliedSeq) ShowOffline(ex);
            return false;
        }
        finally
        {
            refreshInFlight = false;
            if (!isClosed) refreshTimer.Interval = NextRefreshInterval();
        }
    }

    // Bounded backoff while disconnected (3, 6, 12, 24, 30 s); a slow safety poll while the activity stream is live.
    private TimeSpan NextRefreshInterval() => consecutiveFailures > 0
        ? TimeSpan.FromSeconds(Math.Min(30, 3 * Math.Pow(2, consecutiveFailures - 1)))
        : TimeSpan.FromSeconds(hostClient.EventsConnected ? 15 : 3);

    private void ShowOffline(Exception ex)
    {
        HostStatusDot.Fill = (SolidColorBrush)FindResource("NegativeBrush");
        HostStatusText.Text = ex is HostException h ? h.Kind switch
        {
            HostFailure.CredentialsMissing or HostFailure.Unreachable => "Host not running",
            HostFailure.CredentialsInvalid => "Host credentials invalid",
            HostFailure.AuthRejected => "Host rejected credential",
            HostFailure.Timeout => "Host not responding",
            HostFailure.Malformed => "Host data unreadable",
            _ => "Host connection lost",
        } : "Host connection lost";
        HostEpochText.Text = $"{ex.Message} Retrying in {NextRefreshInterval().TotalSeconds:0} s.";
        notchWindow?.ShowOffline(HostStatusText.Text);
        UpdateApprovalButtons();
    }

    private readonly List<string> malformedSections = new();

    private void Section(string name, Action apply)
    {
        try { apply(); }
        catch (Exception) { malformedSections.Add(name); }
    }

    private void ApplySnapshot(JsonElement root)
    {
        lastRoot = root;
        malformedSections.Clear();
        HostStatusDot.Fill = (SolidColorBrush)FindResource("PositiveBrush");
        HostStatusText.Text = "Connected to Workstation Host";

        notchWindow?.UpdateSnapshot(root);
        Section("tasks", () => ApplyTasks(root));
        Section("agents", () => ApplyAgents(root));
        Section("projects", () => ApplyProjects(root));
        Section("memory", () => ApplyLotus(root));
        Section("skydrive", () => ApplySkyDriveSummary(root));
        Section("skydive", () => ApplySkyDive(root));
        Section("noca", () => ApplyNoca(root));
        Section("security", () => ApplySecurity(root));
        Section("models", () => ApplyModels(root));
        Section("FreeMesh", () => ApplyFreeMesh(root));
        Section("devices", () => ApplyDevices(root));
        Section("voice", () => ApplyVoice(root));
        Section("settings", () => ApplySettings(root));

        var id = hostClient.HostId ?? "";
        HostEpochText.Text = $"Epoch {hostClient.HostEpoch} · Host {id[..Math.Min(8, id.Length)]}… · " +
            (hostClient.EventsConnected ? "live activity stream" : "polling every 3 s") +
            (malformedSections.Count > 0 ? $" · could not read: {string.Join(", ", malformedSections)}" : "");
        UpdateApprovalButtons();
    }

    private static void SetItems<T>(ListBox list, List<T> items, Func<T, string> key) where T : class
    {
        // Keep the user's selection by identity; a vanished item leaves nothing selected rather than a neighbour.
        var previous = list.SelectedItem is T p ? key(p) : null;
        list.ItemsSource = items;
        list.SelectedItem = previous == null ? null : items.FirstOrDefault(i => key(i) == previous);
    }

    private void ApplyTasks(JsonElement root)
    {
        var activeTasks = new List<TaskRow>();
        var historyTasks = new List<TaskRow>();
        var approvals = new List<PendingApprovalItem>();

        foreach (var task in root.JsonArr("tasks"))
        {
            var id = task.Json("id");
            if (string.IsNullOrEmpty(id)) continue;
            var title = task.Json("title") ?? "Task";
            var state = task.Json("state") ?? "unknown";
            var provider = task.Json("provider");
            var model = task.Json("model");
            var isStep = task.JsonObj("mission").ValueKind == JsonValueKind.Object;
            var row = new TaskRow(id, isStep ? $"[Step] {title}" : title, state.ToUpperInvariant(), Model: $"{provider} · {model}", Error: task.Json("error"),
                CanCancel: state is "queued" or "routing" or "waiting_for_approval" or "running", Kind: "orch", Lifecycle: WorkLifecycle.Find(root, "task", id));
            (state is "completed" or "failed" or "stopped" ? historyTasks : activeTasks).Add(row);

            // Mission children are released through their Mission's own approval, never as a bare task launch.
            if (state == "waiting_for_approval" && !isStep)
            {
                var cwd = task.Json("cwd");
                // A task a paired phone queued must never read as one the owner typed.
                var queuedBy = task.JsonObj("submittedBy").ValueKind == JsonValueKind.Object ? task.JsonObj("submittedBy").Json("name") : null;
                approvals.Add(new PendingApprovalItem(
                    TaskId: id, TaskTitle: title, ActionId: id, OperationKind: "task.approve",
                    Summary: queuedBy is null ? $"Launch {provider} · {model}" : $"Queued from paired device “{queuedBy}” — launch {provider} · {model}",
                    PayloadSha256: "-", Category: "task_launch", Reversible: true, ExpiresAt: 0,
                    Scope: cwd is { Length: > 0 } ? $"Working folder: {cwd}" : "No working folder (tool-free conversation)",
                    ProposedDiff: task.Json("prompt") ?? "",
                    ExpectedEffects: $"Runs {provider} · {model} ({(IsLocalLaunch(task) ? "local model on this computer" : "hosted or tool-capable route")})."));
            }
        }

        foreach (var mission in root.JsonObj("missions").JsonArr("missions"))
        {
            var mId = mission.Json("id");
            if (string.IsNullOrEmpty(mId)) continue;
            var mTitle = mission.Json("title") ?? "Mission";
            var mState = mission.Json("state") ?? "unknown";
            var progress = mission.JsonObj("progress");
            // MA5-S2: a team Mission is controlled through its Coordinator, identified by the Host's teamView (never guessed).
            var teamView = mission.JsonObj("teamView");
            var coordinatorId = teamView.ValueKind == JsonValueKind.Object ? teamView.Json("coordinatorAgentId") : null;
            var coordinator = coordinatorId == null ? default : AgentRow(root, coordinatorId);
            var cState = coordinator.ValueKind == JsonValueKind.Object ? coordinator.Json("state") : null;
            var row = new TaskRow(mId, $"[{(coordinatorId != null ? "Team" : "Mission")}] {mTitle}", mState.ToUpperInvariant(),
                Progress: progress.ValueKind == JsonValueKind.Object ? $"{progress.JsonLong("completed")}/{progress.JsonLong("total")} steps done" : null,
                CanCancel: coordinatorId != null ? cState is not (null or "COMPLETED" or "FAILED" or "STOPPED")
                    : mState is "draft" or "planning" or "waiting_for_approval" or "ready" or "running" or "waiting_for_user" or "verifying",
                CanPause: coordinatorId != null && AgentStarted(coordinator)
                    && cState is "PLANNING" or "RUNNING" or "VERIFYING" or "WAITING_FOR_DEPENDENCY" or "WAITING_FOR_USER",
                CanResume: cState == "PAUSED",
                Kind: "mission", CoordinatorId: coordinatorId, Lifecycle: WorkLifecycle.Find(root, "mission", mId),
                CanStartTeam: cState == "CREATED" && !AgentStarted(coordinator));
            (mState is "completed" or "failed" or "stopped" ? historyTasks : activeTasks).Add(row);

            if (coordinatorId != null)
            {
                // A team plan is reviewable only once its Planner proposed it; before that the team is started, not approved.
                var reference = teamView.Json("planReference");
                if (mState == "waiting_for_approval" && teamView.Json("phase") == "review" && reference != null)
                {
                    var plan = string.Join("\n", mission.JsonArr("steps").Where(s => s.JsonObj("team").ValueKind == JsonValueKind.Object && s.Json("state") != "skipped")
                        .Select(s => $"{s.JsonObj("team").Json("key")} · {s.JsonObj("team").Json("role")} · {s.JsonObj("team").Json("kind")}: {s.Json("objective")}"));
                    var reqs = string.Join("\n", teamView.JsonArr("requirements").Select(r => $"{r.Json("id")}: {r.Json("text")}"));
                    approvals.Add(new PendingApprovalItem(
                        TaskId: mId, TaskTitle: mTitle, ActionId: coordinatorId, OperationKind: "agent.team.approve",
                        Summary: $"Team plan: {mTitle}", PayloadSha256: reference, Category: "team_plan", Reversible: true, ExpiresAt: 0,
                        Scope: $"Output folder {teamView.Json("outputDir")} only · {teamView.JsonArr("members").Count()} agents · plan revisions {teamView.JsonLong("planRevisions")}",
                        ProposedDiff: $"Objective: {mission.Json("objective")}\n\nRequirements:\n{reqs}\n\nPlan:\n{plan}",
                        ExpectedEffects: "Approves this exact team plan through its Coordinator and starts the members."));
                }
            }
            else if (mState == "waiting_for_approval")
            {
                var plan = string.Join("\n", mission.JsonArr("steps").Select(s => $"{s.JsonLong("index") + 1}. [{s.Json("role")}] {s.Json("objective")}"));
                approvals.Add(new PendingApprovalItem(
                    TaskId: mId, TaskTitle: mTitle, ActionId: mId, OperationKind: "mission.approve",
                    Summary: $"Multi-Agent Execution Plan: {mTitle}",
                    // The Host refuses the approval if the plan changed after this reference was reviewed.
                    PayloadSha256: mission.Json("planReference") ?? "-", Category: "agent_plan", Reversible: true, ExpiresAt: 0,
                    Scope: $"Mission {mId}",
                    ProposedDiff: $"Objective: {mission.Json("objective")}\n\nPlan:\n{plan}",
                    ExpectedEffects: "Approves this exact plan and starts it."));
            }

            foreach (var req in mission.JsonArr("requests"))
            {
                if (req.TryGetProperty("resolvedAt", out var resAt) && resAt.ValueKind != JsonValueKind.Null) continue;
                var reqId = req.Json("id");
                if (string.IsNullOrEmpty(reqId)) continue;
                var action = req.Json("action") ?? "operation";
                var reason = req.Json("reason") ?? "";
                var sha256 = "-";
                var diff = reason;
                var scope = $"Mission {mId} / Step {req.Json("stepId")}";
                var promo = req.JsonObj("promotion");
                var dOp = req.JsonObj("desktopOperation");
                if (promo.ValueKind == JsonValueKind.Object)
                {
                    sha256 = promo.Json("contentHash") ?? "-";
                    var dest = promo.Json("destination") ?? "";
                    diff = $"Staged Destination: {dest}\nSHA-256: {sha256}\n{reason}";
                    scope = $"Promote File: {dest}";
                }
                else if (dOp.ValueKind == JsonValueKind.Object)
                {
                    sha256 = dOp.Json("digest") ?? "-";
                    scope = dOp.Json("cwd") ?? scope;
                }
                approvals.Add(new PendingApprovalItem(
                    TaskId: mId, TaskTitle: mTitle, ActionId: reqId, OperationKind: action, Summary: reason,
                    PayloadSha256: sha256, Category: "consequential", Reversible: false, ExpiresAt: 0, Scope: scope, ProposedDiff: diff,
                    ExpectedEffects: $"Consequential {action} ({req.Json("risk") ?? "WRITE"} risk), answered once for this exact request."));
            }
        }

        var known = new HashSet<string>(activeTasks.Concat(historyTasks).Select(t => t.Id));
        foreach (var task in root.JsonObj("persistentTasks").JsonArr("tasks"))
        {
            var id = task.Json("id");
            if (string.IsNullOrEmpty(id) || !known.Add(id)) continue;
            if (task.JsonBool("corrupt"))
            {
                historyTasks.Add(new TaskRow(id, "Unreadable task record", "NEEDS ATTENTION", Error: task.Json("detail"), Kind: "ptask"));
                continue;
            }
            var title = task.Json("title") ?? "Task";
            var state = task.Json("state") ?? "UNKNOWN";
            var progress = task.JsonObj("progress");
            var row = new TaskRow(id, title, state,
                Progress: progress.ValueKind == JsonValueKind.Object ? $"{progress.JsonLong("done")}/{progress.JsonLong("total")} steps" : null,
                Model: string.Join(", ", task.JsonArr("models").Select(m => m.GetString())),
                Error: task.JsonObj("blocked").Json("detail") ?? task.JsonObj("failure").Json("detail"),
                CanCancel: state is "VALIDATED" or "AWAITING_APPROVAL" or "QUEUED" or "RUNNING" or "PAUSED" or "RESUMING",
                CanPause: state is "RUNNING" or "RESUMING", CanResume: state is "PAUSED", Kind: "ptask");
            (state is "COMPLETED" or "FAILED" or "CANCELLED" or "UNCERTAIN" ? historyTasks : activeTasks).Add(row);

            var pending = task.JsonObj("pendingAction");
            var actionId = pending.Json("actionId");
            var sha = pending.Json("payloadSha256");
            // Only a task that is actually waiting asks for a decision; a cancelled one may still carry its last action.
            if (state == "AWAITING_APPROVAL" && actionId != null && sha != null)
            {
                approvals.Add(new PendingApprovalItem(
                    TaskId: id, TaskTitle: title, ActionId: actionId, OperationKind: pending.Json("kind") ?? "action",
                    Summary: pending.Json("summary") ?? "",
                    PayloadSha256: sha,
                    // Not "consequential": that category answers mission requests via mission.respond.
                    Category: "action", Reversible: pending.JsonBool("reversible"), ExpiresAt: pending.JsonLong("expiresAt"),
                    Scope: "Loading the Host's exact grants…",
                    ProposedDiff: $"{pending.Json("summary")}\nTarget: {pending.Json("target")}",
                    ExpectedEffects: string.Join(" ", pending.JsonArr("effects").Select(e => e.GetString()))));
            }
            // MA5-S2: a whole task waiting to start (background or side-effect envelope) had no native approval path.
            else if (state == "AWAITING_APPROVAL" && actionId == null)
            {
                var version = task.JsonLong("version");
                var models = string.Join(", ", task.JsonArr("models").Select(m => m.GetString()));
                approvals.Add(new PendingApprovalItem(
                    TaskId: id, TaskTitle: title, ActionId: version.ToString(System.Globalization.CultureInfo.InvariantCulture), OperationKind: "Start persistent task",
                    Summary: title, PayloadSha256: "-", Category: "ptask_launch", Reversible: true, ExpiresAt: 0,
                    Scope: $"{progress.JsonLong("total")} step(s) · {(models.Length > 0 ? models : "no model")} · {(task.JsonBool("background") ? "background" : "foreground")}",
                    ProposedDiff: $"Start “{title}” under the envelope it was created with.",
                    ExpectedEffects: "Starts the task's steps. Consequential actions still ask for their own approval when they run."));
            }
        }

        rebinding = true;
        try
        {
            SetItems(ActiveTasksList, activeTasks, r => r.Id);
            SetItems(TaskHistoryList, historyTasks, r => r.Id);
            currentTaskRows = [.. activeTasks, .. historyTasks];
            currentApprovals = approvals;
            SetItems(PendingApprovalsList, approvals, a => a.Key);
        }
        finally { rebinding = false; }
        UpdateTaskButtons();
        UpdateHistoryButtons();
        RenderMissionSteps();
        RenderApprovalDetails();
    }

    private void ApplyAgents(JsonElement root)
    {
        var chips = new (TextBlock text, Border chip, TextBlock detail, Image art)[]
        {
            (GadaStatusText, GadaStatusChip, GadaDetailText, GadaArt), (SpearStatusText, SpearStatusChip, SpearDetailText, SpearArt),
            (ChakraStatusText, ChakraStatusChip, ChakraDetailText, ChakraArt), (SwordStatusText, SwordStatusChip, SwordDetailText, SwordArt),
        };
        foreach (var s in root.JsonObj("personalAgents").JsonArr("slots"))
        {
            var slot = (int)s.JsonLong("slot");
            if (slot is < 1 or > 4) continue;
            var (text, chip, detail, art) = chips[slot - 1];
            var presentation = s.JsonObj("presentation");
            var state = presentation.Json("state") ?? "UNKNOWN";
            var agent = s.JsonObj("agent");
            text.Text = state.Replace('_', ' ');
            chip.Background = WorkingPresentation.Contains(state) ? (SolidColorBrush)FindResource("PositiveBrush")
                : WaitingPresentation.Contains(state) ? (SolidColorBrush)FindResource("WarningBrush")
                : state == "FAILED" ? (SolidColorBrush)FindResource("NegativeBrush")
                : new SolidColorBrush(Color.FromRgb(38, 52, 80));
            detail.Text = agent.ValueKind == JsonValueKind.Object
                ? $"{presentation.Json("label")}{(agent.Json("missionTitle") is { Length: > 0 } m ? $" · {m}" : "")}"
                : "No Agent bound to this slot";
            // E2b: the card shows the slot's live pose — the board tile its presentation state names (a verified outcome
            // draws the hero tile for chakra and sword, which have no fifth pose). The compact art stays for a slot with
            // no pose change, so a card never blinks at every snapshot.
            var weapon = NotchModel.Weapons.Contains(s.Json("weapon")) ? s.Json("weapon")! : NotchModel.Weapons[slot - 1];
            var id = CharacterArt.WeaponArtId(weapon, state, "pose");
            if (id != null && (art.Tag as string) != id)
            {
                art.Tag = id;
                art.Source = new BitmapImage(new Uri($"pack://application:,,,/Assets/characters/{id}.png"));
            }
        }
    }

    private void ApplyProjects(JsonElement root)
    {
        var projects = root.JsonArr("projects")
            .Where(p => p.Json("id") is { Length: > 0 })
            .Select(p => new ProjectItem(p.Json("id")!, p.Json("name") ?? p.Json("id")!, p.Json("path") ?? "", p.JsonLong("createdAt"), 0))
            .ToList();
        registeredProjects = projects;
        SetItems(ProjectsList, projects, p => p.Id);
        // The Host's default project when none is registered, as on the web workstation.
        RebindConnectedCombo(ConnectedProjectCombo, projects.Count > 0 ? projects.Select(p => p.Id).ToList() : ["personal"]);
        var chatProjChoices = new List<string> { "None" };
        chatProjChoices.AddRange(projects.Select(p => p.Name));
        RebindConnectedCombo(ChatProjectCombo, chatProjChoices);
        var nocaProjChoices = new List<string> { "SkyDrive Root" };
        nocaProjChoices.AddRange(projects.Select(p => p.Name));
        RebindConnectedCombo(NocaProjectCombo, nocaProjChoices);
    }

    private void ApplyLotus(JsonElement root)
    {
        var memories = root.JsonObj("lotus").JsonArr("memories")
            .Where(m => m.Json("id") is { Length: > 0 })
            .Select(m => new LotusMemoryRow(m.Json("id")!, m.Json("scope") ?? "", m.Json("layer") ?? "", m.Json("key") ?? "", m.Json("value") ?? "",
                m.Json("trust") ?? "", m.Json("provenance") ?? "", m.JsonLong("updatedAt")))
            .ToList();
        SetItems(LotusMemoriesList, memories, m => m.Id);
    }

    private void ApplyFreeMesh(JsonElement root)
    {
        var summary = FreeMeshView.Summary(root, root.JsonObj("scheduler").Json("priority"));
        FreeMeshSummaryText.Text = summary ?? "";
        FreeMeshSummaryText.Visibility = FreeMeshHint.Visibility = summary is null ? Visibility.Collapsed : Visibility.Visible;
        FreeMeshList.ItemsSource = FreeMeshView.Rows(root).Select(r => r.ToString()).ToList();
    }

    private void ApplyModels(JsonElement root)
    {
        var models = new List<ModelItem>();
        foreach (var p in root.JsonArr("providers"))
        {
            var pId = p.Json("id") ?? "";
            var local = p.Json("local_or_cloud") == "local";
            var availability = p.Json("availability") ?? "unknown";
            var remote = new HashSet<string>(p.JsonArr("remoteModels").Select(m => m.GetString() ?? ""));
            foreach (var pm in p.JsonArr("models"))
            {
                var name = pm.GetString() ?? "";
                if (name.Length == 0 || models.Any(x => x.Id == name)) continue;
                var isLocal = local && !remote.Contains(name) && !IsCloudTag(name);
                var where = isLocal ? "local" : remote.Contains(name) || IsCloudTag(name) ? "Ollama cloud (hosted)" : "hosted";
                models.Add(new ModelItem(name, name, pId, availability is "ready" or "busy", false, $"{pId} · {where} · {availability}", isLocal));
            }
        }
        SetItems(ModelsList, models, m => m.Id);
        chatModels = models;
        RebuildChatModels();
        // Connected tasks are local-only by Host contract: only installed, non-hosted Ollama models can be pinned.
        RebindConnectedCombo(ConnectedModelCombo, models.Where(m => m.IsLocal && m.Provider == "ollama").Select(m => m.Id).ToList());
    }

    private void RebuildChatModels()
    {
        var localOnly = LocalOnlyCheck.IsChecked == true;
        var options = new[] { "Auto" }
            .Concat(chatModels
                .Where(m => (!localOnly || m.IsLocal)
                    && !m.Id.Contains("embed", StringComparison.OrdinalIgnoreCase)
                    && !m.Id.StartsWith("bge-", StringComparison.OrdinalIgnoreCase))
                .Select(m => m.Id))
            .ToList();
        var signature = string.Join("|", options);
        if (signature == chatModelSignature) return;
        chatModelSignature = signature;
        var previous = ChatModelCombo.SelectedItem as string;
        ChatModelCombo.ItemsSource = options;
        // R1R2: default to Host routing; silently pinning models[0] sent chats to whatever listed first.
        ChatModelCombo.SelectedItem = previous != null && options.Contains(previous) ? previous : "Auto";
    }

    // Checked/Unchecked, not Click: keyboard and UI Automation toggles must refilter the picker too.
    private void LocalOnly_Changed(object sender, RoutedEventArgs e) { if (IsLoaded) RebuildChatModels(); }

    private void ApplyDevices(JsonElement root)
    {
        var devices = root.JsonArr("devices")
            .Where(d => d.Json("id") is { Length: > 0 })
            .Select(d => new DeviceItem(d.Json("id")!, d.Json("name") ?? "Companion Phone", d.JsonLong("createdAt"), d.JsonBool("revoked")))
            .ToList();
        SetItems(PairedDevicesList, devices, d => d.Id);
    }

    private void ApplyVoice(JsonElement root)
    {
        var voice = root.JsonObj("voice");
        var open = voice.JsonBool("open");
        var state = voice.Json("state") ?? "IDLE";
        var muted = voice.JsonBool("muted");
        VoiceSessionButton.Content = open ? "🎙️ Close Voice Session" : "🎙️ Open Voice Session";
        VoiceSessionButton.IsEnabled = voice.ValueKind == JsonValueKind.Object;
        VoiceStateText.Text = voice.ValueKind != JsonValueKind.Object ? "Voice: not available from this Host"
            : open ? $"Voice: {state.Replace('_', ' ')}{(voice.JsonBool("capturing") ? " · microphone open" : "")}{(voice.JsonBool("playing") ? " · speaking" : "")}"
            : "Voice: no session (microphone closed)";
        ListenStartButton.IsEnabled = open && !muted && state is "IDLE" or "INTERRUPTED" or "ERROR";
        ListenEndButton.IsEnabled = open && state is "ARMING" or "LISTENING";
        VoiceBargeInButton.IsEnabled = open && state is "SPEAKING" or "PROCESSING" or "TRANSCRIBING";
        VoiceMuteButton.IsEnabled = open;
        VoiceMuteButton.Content = muted ? "Unmute Mic" : "Mute Mic";
        // Phase 3: hands-free is on while the Host holds a live grant or the echo-cancelled lane is open or starting.
        var duplex = voice.JsonObj("duplex");
        var handsFree = open && voice.Json("mode") == "hands_free" && (duplex.JsonBool("active") || duplex.JsonBool("starting") || duplex.JsonLong("grantExpiresAt") > 0);
        HandsFreeButton.Content = handsFree ? "■ Stop Hands-Free" : "🎧 Start Hands-Free";
        System.Windows.Automation.AutomationProperties.SetName(HandsFreeButton, handsFree ? "Stop hands-free conversation and release the microphone" : "Start hands-free conversation");
        HandsFreeButton.IsEnabled = voice.ValueKind == JsonValueKind.Object && !muted;
        VoiceTextBox.IsEnabled = VoiceTextSend.IsEnabled = open && !muted;
        if (open && voice.JsonBool("capturing")) VoiceStateText.Text += handsFree ? " · 🔴 hands-free microphone on" : " · 🔴 microphone on";
        ChatVoiceMicButton.Content = voice.JsonBool("capturing") ? "■ Stop Mic" : (open ? "🎙️ Listen" : "🎙️ Voice");
        ChatVoiceStatusText.Text = open ? VoiceStateText.Text : "Voice ready · click Voice or open Settings → Voice";
        if (open && voice.JsonBool("capturing")) { if (!voiceLevelTimer.IsEnabled && !isClosed) voiceLevelTimer.Start(); }
        else voiceLevelTimer.Stop();

        var devices = voice.JsonObj("devices");
        static string Endpoint(JsonElement d) => d.ValueKind != JsonValueKind.Object ? "Not reported"
            : !d.JsonBool("present") ? "No device present" : $"{d.Json("name") ?? "Default device"}{(d.JsonBool("muted") ? " (muted in Windows)" : "")}";
        VoiceInputText.Text = Endpoint(devices.JsonObj("input")) + (devices.Json("micPrivacy") == "deny" ? " · blocked by Windows privacy settings" : "");
        VoiceOutputText.Text = Endpoint(devices.JsonObj("output"));

        // Only what the Host reports: the final transcript, its answer and errors. Nothing is narrated locally.
        var line = string.Join("\n", new[]
        {
            voice.Json("finalTranscript") is { Length: > 0 } t ? $"You: {t}" : null,
            voice.Json("answer") is { Length: > 0 } a ? $"Bunny ({voice.Json("answerSource")}): {a}" : null,
            voice.JsonObj("error").Json("message") is { Length: > 0 } err ? $"[Voice error] {err}" : null,
        }.Where(x => x != null));
        if (line.Length > 0 && line != lastVoiceLine)
        {
            lastVoiceLine = line;
            VoiceTranscriptBox.AppendText($"\n{DateTime.Now:T}\n{line}\n");
            VoiceTranscriptBox.ScrollToEnd();
        }
    }

    // Checked/Unchecked fire for mouse, keyboard and screen-reader toggles alike; this suppresses the Host's own updates.
    private bool applyingSettings;

    private void ApplySettings(JsonElement root)
    {
        applyingSettings = true;
        try { ApplySettingsCore(root); }
        finally { applyingSettings = false; }
    }

    private void ApplySettingsCore(JsonElement root)
    {
        var thermal = root.JsonObj("thermal");
        if (thermal.ValueKind == JsonValueKind.Object && thermal.TryGetProperty("cpuWarn", out var cpu) && thermal.TryGetProperty("gpuWarn", out var gpu))
        {
            thermalWarn = (cpu.GetDouble(), gpu.GetDouble());
            AutoStopThermalCheck.IsChecked = thermal.JsonBool("autoStop");
            AutoStopThermalCheck.IsEnabled = true;
            ThermalPolicyText.Text = $"Host policy: warn at CPU {cpu.GetDouble():0} °C, GPU {gpu.GetDouble():0} °C.";
        }
        var missions = root.JsonObj("missions");
        MissionsEnabledCheck.IsEnabled = missions.ValueKind == JsonValueKind.Object;
        MissionsEnabledCheck.IsChecked = missions.JsonBool("enabled");
        taskPolicy = root.JsonObj("persistentTasks").JsonObj("policy");
        ResumeOnStartCheck.IsEnabled = taskPolicy.ValueKind == JsonValueKind.Object;
        ResumeOnStartCheck.IsChecked = taskPolicy.JsonBool("resumeOnStart");
    }

    // ==========================================
    // COMMANDS
    // ==========================================

    /// <summary>One Host command, never retried; failures are shown and the view is refreshed either way.</summary>
    private async Task<JsonElement?> RunCommandAsync(string action, object data, string failTitle)
    {
        try
        {
            return await hostClient.SendCommandAsync(action, data, lifetime.Token);
        }
        catch (HostException ex) when (ex.Kind == HostFailure.OutcomeUnknown)
        {
            Warn(failTitle, await hostClient.ResolveOutcomeAsync(ex, lifetime.Token));
        }
        catch (HostException ex)
        {
            Warn(failTitle, ex.Message);
        }
        catch (OperationCanceledException) { }
        finally
        {
            await RefreshAllStateAsync(force: true);
        }
        return null;
    }

    private void Warn(string title, string message)
    {
        if (!isClosed) MessageBox.Show(this, message, title, MessageBoxButton.OK, MessageBoxImage.Warning);
    }

    private bool Confirm(string title, string message) =>
        MessageBox.Show(this, message, title, MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) == MessageBoxResult.Yes;

    /// <summary>Stops one item with the single command its kind accepts; nothing guesses between command families.</summary>
    /// <summary>
    /// MA5-S2: a notch chip opens its item in the existing UI: the Approval Center when it waits for the owner, the Agent
    /// Dashboard while active, History once finished. The notch only navigates; every decision stays in these screens.
    /// </summary>
    public void OpenItem(string? kind, string? id, bool needsOwner)
    {
        ShowAndActivate();
        if (needsOwner && id != null && currentApprovals.FirstOrDefault(a => a.TaskId == id) is { } approval)
        {
            SelectTab("Approvals");
            PendingApprovalsList.SelectedItem = approval;
            return;
        }
        var row = id == null ? null : currentTaskRows.FirstOrDefault(r => r.Id == id && (kind == null || r.Kind == kind));
        if (row != null && ActiveTasksList.Items.Contains(row)) { SelectTab("Agents"); ActiveTasksList.SelectedItem = row; ActiveTasksList.ScrollIntoView(row); }
        else if (row != null) { SelectTab("History"); TaskHistoryList.SelectedItem = row; TaskHistoryList.ScrollIntoView(row); }
        else SelectTab("Agents");
    }

    /// <summary>A run record can exist before anything ran; only a Host start time means the Agent actually started.</summary>
    private static bool AgentStarted(JsonElement agent) =>
        agent.ValueKind == JsonValueKind.Object && agent.JsonObj("run").ValueKind == JsonValueKind.Object && agent.JsonObj("run").JsonLong("startedAt") > 0;

    private static JsonElement AgentRow(JsonElement root, string agentId) =>
        root.JsonObj("agents").JsonArr("agents").FirstOrDefault(a => a.Json("id") == agentId);

    public async Task StopItemAsync(string kind, string id, string reason)
    {
        // A team stops through its Coordinator, which stops every member (scope "team" in the Host's lifecycle).
        if (kind == "mission" && currentTaskRows.FirstOrDefault(r => r.Id == id)?.CoordinatorId is { } coordinator)
        {
            await RunCommandAsync("agent.stop", new { id = coordinator }, "Stop Failed");
            return;
        }
        _ = kind switch
        {
            "mission" => await RunCommandAsync("mission.stop", new { id }, "Stop Failed"),
            "ptask" => await RunCommandAsync("ptask.cancel", new { id }, "Cancel Failed"),
            _ => await RunCommandAsync("stop", new { id, reason }, "Stop Failed"),
        };
    }

    // ==========================================
    // CHAT & CONVERSATION
    // ==========================================

    private void Speaker_Changed(object sender, RoutedEventArgs e)
    {
        if (RadioSpeakerGada?.IsChecked == true) selectedSpeakerSlot = 1;
        else if (RadioSpeakerSpear?.IsChecked == true) selectedSpeakerSlot = 2;
        else if (RadioSpeakerChakra?.IsChecked == true) selectedSpeakerSlot = 3;
        else if (RadioSpeakerSword?.IsChecked == true) selectedSpeakerSlot = 4;
        else selectedSpeakerSlot = 0;
    }

    private void NewChat_Click(object sender, RoutedEventArgs e)
    {
        chatMessages.Clear();
        ChatHistoryList.ItemsSource = null;
        PromptInput.Clear();
    }

    private void PromptInput_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter && !Keyboard.IsKeyDown(Key.LeftShift) && !Keyboard.IsKeyDown(Key.RightShift))
        {
            e.Handled = true;
            SendPrompt();
        }
    }

    private void SendPrompt_Click(object sender, RoutedEventArgs e) => SendPrompt();

    private void AddChatMessage(ChatMessage message)
    {
        chatMessages.Add(message);
        ChatHistoryList.ItemsSource = chatMessages.ToList();
        ChatHistoryList.ScrollIntoView(message);
    }

    private void ComposerMode_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string mode) return;
        SetComposerMode(mode);
    }

    private void SetComposerMode(string mode)
    {
        activeComposerMode = mode is "plan" or "build" or "skydive" ? mode : "ask";
        var primary = (Style)FindResource("PrimaryButtonStyle");
        var def = (Style)FindResource(typeof(Button));
        ModeAskButton.Style = activeComposerMode == "ask" ? primary : def;
        ModePlanButton.Style = activeComposerMode == "plan" ? primary : def;
        ModeBuildButton.Style = activeComposerMode == "build" ? primary : def;
        ModeSkyDiveButton.Style = activeComposerMode == "skydive" ? primary : def;
        ChatBuildSpecPanel.Visibility = activeComposerMode == "build" ? Visibility.Visible : Visibility.Collapsed;
        SendButton.Content = activeComposerMode switch
        {
            "plan" => "Generate Plan",
            "build" => "Draft Mission",
            "skydive" => "Launch SkyDive",
            _ => "Send",
        };
    }

    private void QuickSlash_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is string prefix)
        {
            PromptInput.Text = prefix + PromptInput.Text.TrimStart();
            PromptInput.CaretIndex = PromptInput.Text.Length;
            PromptInput.Focus();
        }
    }

    private void AttachProjectRef_Click(object sender, RoutedEventArgs e)
    {
        var name = ChatProjectCombo.SelectedItem as string;
        if (string.IsNullOrWhiteSpace(name) || name == "None")
        {
            var first = registeredProjects.FirstOrDefault()?.Name;
            if (string.IsNullOrWhiteSpace(first)) return;
            name = first;
        }
        var token = $"@project:{name} ";
        PromptInput.Text = PromptInput.Text.Length > 0 && !PromptInput.Text.EndsWith(' ')
            ? $"{PromptInput.Text} {token}"
            : $"{PromptInput.Text}{token}";
        PromptInput.CaretIndex = PromptInput.Text.Length;
        PromptInput.Focus();
    }

    private static string? ExtractFirstCodeBlock(string markdown)
    {
        var start = markdown.IndexOf("```", StringComparison.Ordinal);
        if (start < 0) return null;
        var lineEnd = markdown.IndexOf('\n', start + 3);
        if (lineEnd < 0) return null;
        var end = markdown.IndexOf("```", lineEnd + 1, StringComparison.Ordinal);
        if (end < 0) return null;
        var block = markdown[(lineEnd + 1)..end].Trim('\r', '\n');
        return string.IsNullOrWhiteSpace(block) ? null : block;
    }

    private string? SelectedChatProjectId()
    {
        var name = ChatProjectCombo.SelectedItem as string;
        if (string.IsNullOrWhiteSpace(name) || name == "None") return null;
        return registeredProjects.FirstOrDefault(p => p.Name == name)?.Id;
    }

    private void CopyCodeBlock_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is string code && !string.IsNullOrEmpty(code))
        {
            Clipboard.SetText(code);
        }
    }

    private async void PromotePlan_Click(object sender, RoutedEventArgs e)
    {
        if (sender is not Button btn || btn.Tag is not string planText || string.IsNullOrWhiteSpace(planText)) return;
        btn.IsEnabled = false;
        try
        {
            var payload = new Dictionary<string, object?>
            {
                ["objective"] = $"Execute this approved plan:\n\n{planText}",
                ["mode"] = "fast",
                ["localOnly"] = LocalOnlyCheck.IsChecked == true,
            };
            if (SelectedChatProjectId() is { } pid) payload["projectId"] = pid;
            var res = await RunCommandAsync("mission.create", payload, "Mission Creation Failed");
            if (res is JsonElement r)
            {
                var mission = r.JsonObj("mission");
                AddChatMessage(new ChatMessage(Guid.NewGuid().ToString(), "Agent Coordinator",
                    $"Mission {mission.Json("id")} drafted from your plan ({mission.Json("state")}). Review & approve it in Approvals or Tasks.",
                    false, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Model: "Mission", Status: "Drafted", Mode: "BUILD"));
                await RefreshAllStateAsync(force: true);
            }
        }
        finally { btn.IsEnabled = true; }
    }

    private void UpdateChatMessage(string id, string text, string status, string? model = null, string? thinking = null, string? attachments = null, bool canPromotePlan = false)
    {
        var i = chatMessages.FindIndex(m => m.Id == id);
        if (i < 0) return;
        chatMessages[i] = chatMessages[i] with
        {
            Text = text,
            Status = status,
            Model = model ?? chatMessages[i].Model,
            Thinking = thinking ?? chatMessages[i].Thinking,
            AttachmentsSummary = attachments ?? chatMessages[i].AttachmentsSummary,
            CanPromotePlan = canPromotePlan || chatMessages[i].CanPromotePlan,
            FirstCodeBlock = ExtractFirstCodeBlock(text) ?? chatMessages[i].FirstCodeBlock,
        };
        ChatHistoryList.ItemsSource = chatMessages.ToList();
        ChatHistoryList.ScrollIntoView(chatMessages[i]);
    }

    private static bool IsCloudTag(string model) =>
        model.EndsWith(":cloud", StringComparison.OrdinalIgnoreCase) || model.EndsWith("-cloud", StringComparison.OrdinalIgnoreCase);

    /// <summary>The Host's own rule for a tool-free local launch (device-authority deviceMayLaunch), checked before auto-starting a chat.</summary>
    private bool IsLocalLaunch(JsonElement task)
    {
        // Ollama is the Host's only tool-free provider, so the default working folder it records grants no tools.
        var model = task.Json("model") ?? "";
        if (task.Json("provider") != "ollama" || model.Length == 0 || IsCloudTag(model)) return false;
        var ollama = lastRoot.ValueKind == JsonValueKind.Object ? lastRoot.JsonArr("providers").FirstOrDefault(p => p.Json("id") == "ollama") : default;
        return !ollama.JsonArr("remoteModels").Any(m => m.GetString() == model);
    }

    private JsonElement? FindTask(string id) =>
        lastRoot.ValueKind == JsonValueKind.Object ? lastRoot.JsonArr("tasks").Where(t => t.Json("id") == id).Cast<JsonElement?>().FirstOrDefault() : null;

    private async void SendPrompt()
    {
        var prompt = PromptInput.Text.Trim();
        if (string.IsNullOrEmpty(prompt) || !SendButton.IsEnabled) return;
        if (prompt.Equals("/clear", StringComparison.OrdinalIgnoreCase))
        {
            NewChat_Click(this, new RoutedEventArgs());
            return;
        }
        if (!hostClient.IsConnected)
        {
            AddChatMessage(new ChatMessage(Guid.NewGuid().ToString(), "Bunny", "Not connected to the Host. Your message was not sent.", false, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Status: "Offline"));
            return;
        }

        // Resolve effective mode from leading slash command or active mode pill
        var effectiveMode = activeComposerMode;
        var lower = prompt.ToLowerInvariant();
        if (lower.StartsWith("/plan ")) effectiveMode = "plan";
        else if (lower.StartsWith("/build ") || lower.StartsWith("/task ") || lower.StartsWith("/mission ") || lower.StartsWith("/do ")) effectiveMode = "build";
        else if (lower.StartsWith("/skydive ") || lower.StartsWith("/dive ")) effectiveMode = "skydive";
        else if (lower.StartsWith("/ask ") || lower.StartsWith("/review ") || lower.StartsWith("/fix ") || lower.StartsWith("/explain ")) effectiveMode = "ask";

        PromptInput.Clear();
        SendButton.IsEnabled = false;
        AddChatMessage(new ChatMessage(Guid.NewGuid().ToString(), "You", prompt, true, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Mode: effectiveMode.ToUpperInvariant()));
        var aiMsgId = Guid.NewGuid().ToString();
        try
        {
            if (selectedSpeakerSlot > 0)
            {
                await RunAgentChatAsync(prompt, aiMsgId);
            }
            else if (effectiveMode == "skydive")
            {
                var topic = lower.StartsWith("/skydive ") ? prompt[9..].Trim() : (lower.StartsWith("/dive ") ? prompt[6..].Trim() : prompt);
                var res = await RunCommandAsync("skydive.start", new { topic, preset = "research", localOnly = LocalOnlyCheck.IsChecked == true, saveToSkyDrive = true }, "SkyDive Failed");
                if (res is JsonElement r)
                {
                    var dive = r.JsonObj("data").JsonObj("dive");
                    AddChatMessage(new ChatMessage(aiMsgId, "Bunny SkyDive",
                        $"Launched 4-altitude SkyDive ({dive.Json("id")}) for \"{topic}\" (30,000 ft → 0 ft Touchdown). Open Tasks → 🪂 SkyDive to follow live progress.",
                        false, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Model: "SkyDive", Status: "Running", Mode: "SKYDIVE"));
                    await RefreshAllStateAsync(force: true);
                }
            }
            else if (effectiveMode == "build")
            {
                var criteria = ChatAcceptanceCriteriaInput.Text
                    .Split(new[] { '\n', ';' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                var verifyCmd = ChatVerifyCommandInput.Text.Trim();
                var projectId = SelectedChatProjectId();
                var prep = await RunCommandAsync("composer.prepare", new
                {
                    input = prompt,
                    mode = "build",
                    projectId,
                    acceptanceCriteria = criteria,
                    verifyCommand = string.IsNullOrEmpty(verifyCmd) ? null : verifyCmd,
                }, "Task Prep Failed");
                var objective = prep is JsonElement pr ? (pr.JsonObj("data").Json("enrichedPrompt") ?? prompt) : prompt;
                var missionPayload = new Dictionary<string, object?>
                {
                    ["objective"] = objective,
                    ["mode"] = "fast",
                    ["localOnly"] = LocalOnlyCheck.IsChecked == true,
                };
                if (projectId != null) missionPayload["projectId"] = projectId;
                var res = await RunCommandAsync("mission.create", missionPayload, "Mission Creation Failed");
                if (res is JsonElement mr)
                {
                    var m = mr.JsonObj("mission");
                    AddChatMessage(new ChatMessage(aiMsgId, "Agent Coordinator",
                        $"Structured Mission {m.Json("id")} drafted ({m.Json("state")}). Review & approve its plan in Approvals or Tasks.",
                        false, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Model: "Mission", Status: "Drafted", Mode: "BUILD"));
                    ChatAcceptanceCriteriaInput.Clear();
                    ChatVerifyCommandInput.Clear();
                    await RefreshAllStateAsync(force: true);
                }
            }
            else
            {
                await RunBunnyChatAsync(prompt, aiMsgId, effectiveMode);
            }
        }
        finally
        {
            activeInferenceTaskId = null;
            SendButton.IsEnabled = true;
            StopButton.IsEnabled = false;
        }
    }

    private async Task RunBunnyChatAsync(string prompt, string aiMsgId, string effectiveMode = "ask")
    {
        var model = ChatModelCombo.SelectedItem as string;
        if (model == "Auto") model = null;
        var selectedModelObj = model == null ? null : chatModels.FirstOrDefault(m => m.Id == model);
        var selectedProvider = selectedModelObj?.Provider;
        var localOnly = LocalOnlyCheck.IsChecked == true;
        var think = ChatDeepThinkCheck.IsChecked == true;
        var canUseFastMultiTurn = model == null || (selectedProvider == "ollama" && selectedModelObj?.IsLocal == true);

        AddChatMessage(new ChatMessage(aiMsgId, "Bunny", effectiveMode == "plan" ? "Generating structured plan…" : (think ? "Deep thinking…" : "Generating…"), false, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            Model: model ?? "Auto", Status: effectiveMode == "plan" ? "Planning" : "Generating", Mode: effectiveMode.ToUpperInvariant()));
        hostRestartedDuringChat = false;

        if (canUseFastMultiTurn)
        {
            try
            {
                var history = chatMessages
                    .Take(Math.Max(0, chatMessages.Count - 2))
                    .TakeLast(10)
                    .Where(m => !string.IsNullOrWhiteSpace(m.Text))
                    .Select(m => new { role = m.IsUser ? "user" : "assistant", content = m.Text.Length > 4000 ? m.Text[..4000] : m.Text })
                    .ToList();
                var res = await hostClient.SendCommandAsync("chat.respond", new
                {
                    input = prompt,
                    mode = effectiveMode,
                    projectId = SelectedChatProjectId(),
                    model,
                    think,
                    localOnly,
                    history,
                }, lifetime.Token);
                var data = res.JsonObj("data");
                var content = data.Json("content") ?? "";
                var thinking = data.Json("thinking");
                var usedModel = data.Json("model") ?? model ?? "local";
                var durMs = data.JsonLong("durationMs");
                var inTok = data.JsonLong("inputTokens");
                var outTok = data.JsonLong("outputTokens");
                var secs = Math.Max(0.1, durMs / 1000.0);
                var tps = outTok > 0 ? $" · {outTok / secs:0} tok/s" : "";
                var tokInfo = (inTok > 0 || outTok > 0) ? $" · {inTok} in / {outTok} out" : "";
                var attLabels = data.JsonArr("attachments").Select(a => $"{a.Json("ref")}{(a.JsonBool("ok") ? $" ({a.JsonLong("lines")}L)" : " (!)")}").ToList();
                var attSummary = attLabels.Count > 0 ? "Attached: " + string.Join(" · ", attLabels) : null;
                UpdateChatMessage(
                    aiMsgId,
                    string.IsNullOrWhiteSpace(content) ? "(Empty response)" : content,
                    "Completed",
                    $"ollama · {usedModel} · {secs:0.1}s{tokInfo}{tps}",
                    thinking,
                    attSummary,
                    canPromotePlan: effectiveMode == "plan" && !string.IsNullOrWhiteSpace(content));
                return;
            }
            catch (HostException)
            {
                // Fall back cleanly to canonical Host submit path below
            }
        }

        try
        {
            // The Host enforces local/offline-only at routing, launch and failover; it refuses rather than substitutes.
            var submit = new Dictionary<string, object?>
            {
                ["prompt"] = prompt,
                ["mode"] = "fast",
                ["override"] = selectedProvider ?? "auto",
                ["modelOverride"] = model,
            };
            if (localOnly) submit["constraints"] = new { localOnly = true, offlineOnly = true };
            var res = await hostClient.SendCommandAsync("submit", submit, lifetime.Token);
            var taskObj = res.JsonObj("task");
            var taskId = taskObj.Json("id");
            if (taskId == null)
            {
                UpdateChatMessage(aiMsgId, "The Host did not create a task for this message.", "Refused", model);
                return;
            }
            activeInferenceTaskId = taskId;
            StopButton.IsEnabled = true;

            if (taskObj.Json("state") == "waiting_for_approval")
            {
                if (IsLocalLaunch(taskObj))
                {
                    // Sending a chat is consent to run it on this computer's local model, tool-free. Anything else is reviewed.
                    await hostClient.SendCommandAsync("approve", new { id = taskId }, lifetime.Token);
                    UpdateChatMessage(aiMsgId, "Running on the local model…", "Running", $"{taskObj.Json("provider")} · {taskObj.Json("model")}");
                }
                else
                {
                    UpdateChatMessage(aiMsgId, $"The Host routed this chat to {taskObj.Json("provider")} · {taskObj.Json("model")}, which is not a local tool-free model. It waits for you in the Approval Center.",
                        "Awaiting approval", $"{taskObj.Json("provider")} · {taskObj.Json("model")}");
                }
            }

            var started = DateTime.UtcNow;
            var lastState = "";
            while (!lifetime.Token.IsCancellationRequested)
            {
                await Task.Delay(hostClient.EventsConnected ? 750 : 500, lifetime.Token);
                var fresh = await RefreshAllStateAsync(force: true);
                var elapsed = DateTime.UtcNow - started;
                var limit = lastState == "waiting_for_approval" ? TimeSpan.FromMinutes(10) : TimeSpan.FromMinutes(3);
                if (elapsed > limit)
                {
                    UpdateChatMessage(aiMsgId, $"No result after {elapsed.TotalSeconds:0} s. The task is still on the Host and was not stopped; see Agent Dashboard.", "Timeout", model);
                    return;
                }
                if (!fresh)
                {
                    UpdateChatMessage(aiMsgId, "Reconnecting to the Host…", "Reconnecting", model);
                    continue;
                }
                if (FindTask(taskId) is not JsonElement t)
                {
                    UpdateChatMessage(aiMsgId, "The Host no longer lists this task.", "Unknown", model);
                    return;
                }

                var curState = t.Json("state") ?? "";
                lastState = curState;
                var providerUsed = t.Json("provider");
                var served = t.JsonObj("servedModel");
                var digest = served.Json("digest");
                var modelLine = $"{providerUsed} · {t.Json("model")}{(digest is { Length: > 12 } ? $" · digest {digest[..19]}" : "")}";
                var restarted = hostRestartedDuringChat ? " (The Host restarted during this request.)" : "";

                // Defence in depth: a pinned local chat never shows an answer from a different provider.
                if (selectedProvider != null && providerUsed != null && providerUsed != selectedProvider)
                {
                    await hostClient.SendCommandAsync("stop", new { id = taskId, reason = "Route changed from the selected provider." }, lifetime.Token);
                    UpdateChatMessage(aiMsgId, $"Refused: the Host routed this chat to {providerUsed}, not the selected {selectedProvider}.", "Refused", modelLine);
                    return;
                }

                switch (curState)
                {
                    case "completed":
                        var output = t.Json("output") ?? "";
                        var usage = t.JsonObj("usage");
                        var usageInfo = usage.ValueKind == JsonValueKind.Object ? $" · {usage.JsonLong("inputTokens")} in / {usage.JsonLong("outputTokens")} out" : "";
                        UpdateChatMessage(aiMsgId, (string.IsNullOrEmpty(output) ? "(The model completed with empty output.)" : output) + restarted, "Completed", modelLine + usageInfo);
                        return;
                    case "failed":
                        UpdateChatMessage(aiMsgId, $"Failed: {t.Json("error") ?? "the task failed."}{restarted}", "Failed", modelLine);
                        return;
                    case "stopped":
                        UpdateChatMessage(aiMsgId, $"Stopped.{restarted}", "Cancelled", modelLine);
                        return;
                    case "running":
                        UpdateChatMessage(aiMsgId, $"{t.Json("model")} is generating ({elapsed.TotalSeconds:0} s)…{restarted}", "Generating", modelLine);
                        break;
                    case "waiting_for_approval":
                        UpdateChatMessage(aiMsgId, "Waiting for your review in the Approval Center.", "Awaiting approval", modelLine);
                        break;
                    default:
                        UpdateChatMessage(aiMsgId, $"Host state: {curState}…", curState, modelLine);
                        break;
                }
            }
        }
        catch (OperationCanceledException)
        {
            UpdateChatMessage(aiMsgId, "Cancelled.", "Cancelled", model);
        }
        catch (HostException ex) when (ex.Kind == HostFailure.OutcomeUnknown)
        {
            UpdateChatMessage(aiMsgId, await hostClient.ResolveOutcomeAsync(ex, lifetime.Token), "Uncertain", model);
        }
        catch (HostException ex) when (ex.Kind == HostFailure.Failed)
        {
            UpdateChatMessage(aiMsgId, ex.Message, "Failed", model);
        }
        catch (HostException ex)
        {
            UpdateChatMessage(aiMsgId, $"Host refused: {ex.Message}", "Refused", model);
        }
    }

    private async Task RunAgentChatAsync(string prompt, string aiMsgId)
    {
        var agentName = selectedSpeakerSlot switch { 1 => "Gada", 2 => "Spear", 3 => "Vishnu Chakra", 4 => "Sword", _ => "Agent" };
        AddChatMessage(new ChatMessage(aiMsgId, agentName, "Asking the Host…", false, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            Model: $"Personal Agent (Slot {selectedSpeakerSlot})", Status: "Querying"));
        try
        {
            var res = await hostClient.SendCommandAsync("personal_agent.converse", new { slot = selectedSpeakerSlot, text = prompt }, lifetime.Token);
            var reply = res.JsonObj("data").JsonObj("reply").Json("text") ?? res.JsonObj("reply").Json("text") ?? "The Host returned no reply.";
            UpdateChatMessage(aiMsgId, reply, "Answered", $"Personal Agent (Slot {selectedSpeakerSlot})");
        }
        catch (HostException ex) when (ex.Kind == HostFailure.OutcomeUnknown)
        {
            UpdateChatMessage(aiMsgId, await hostClient.ResolveOutcomeAsync(ex, lifetime.Token), "Uncertain");
        }
        catch (HostException ex)
        {
            UpdateChatMessage(aiMsgId, $"Agent error: {ex.Message}", "Error");
        }
        catch (OperationCanceledException) { }
    }

    private async void StopInference_Click(object sender, RoutedEventArgs e)
    {
        if (activeInferenceTaskId is { } id) await StopItemAsync("orch", id, "User cancelled inference from native UI.");
    }

    private async void DelegatePrompt_Click(object sender, RoutedEventArgs e)
    {
        var prompt = PromptInput.Text.Trim();
        if (string.IsNullOrEmpty(prompt)) return;
        DelegateButton.IsEnabled = false;
        try
        {
            var res = await RunCommandAsync("mission.create", new { objective = prompt, mode = "fast", localOnly = LocalOnlyCheck.IsChecked == true }, "Delegation Failed");
            if (res is not JsonElement r) return;
            PromptInput.Clear();
            var mission = r.JsonObj("mission");
            AddChatMessage(new ChatMessage(Guid.NewGuid().ToString(), "Agent Coordinator",
                $"Mission {mission.Json("id")} created ({mission.Json("state")}). Its plan appears in the Approval Center when the Host asks you to review it.",
                false, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Model: "Mission"));
            SelectTab("Agents");
        }
        finally { DelegateButton.IsEnabled = true; }
    }

    private void CopyMessage_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button btn && btn.Tag is string text) Clipboard.SetText(text);
    }

    // ==========================================
    // AGENT DASHBOARD & TASKS
    // ==========================================

    private void ActiveTasksList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        UpdateTaskButtons();
        if (!rebinding) RenderMissionSteps();
    }

    private void UpdateTaskButtons()
    {
        var row = ActiveTasksList.SelectedItem as TaskRow;
        CancelActiveTaskButton.IsEnabled = row?.CanCancel == true;
        PauseTaskButton.IsEnabled = row is { Kind: "ptask", CanPause: true } or { Kind: "mission", CoordinatorId: not null, CanPause: true };
        ResumeTaskButton.IsEnabled = row is { Kind: "ptask", CanResume: true } or { Kind: "mission", CoordinatorId: not null, CanResume: true };
        StartTeamButton.IsEnabled = row is { CanStartTeam: true };
        RunWithAgentsButton.IsEnabled = row is { Kind: "mission", State: "WAITING_FOR_APPROVAL" } && currentApprovals.Any(a => a.TaskId == row.Id);
    }

    /// <summary>
    /// MA5-S2: a team as the Host reports it. Agent states come from the Agent runtime; a configured or created member is
    /// never shown as working. Reviewer findings are advisory; requirement verdicts are Bunny's own Tester checks.
    /// </summary>
    private string TeamSummary(JsonElement mission, string coordinatorId)
    {
        var view = mission.JsonObj("teamView");
        var agents = lastRoot.JsonObj("agents").JsonArr("agents").ToList();
        string RoleOf(string? agentId) => agents.FirstOrDefault(a => a.Json("id") == agentId).JsonObj("team").Json("role") ?? "Bunny";
        var coordinator = agents.FirstOrDefault(a => a.Json("id") == coordinatorId);
        var lines = new List<string>
        {
            $"Team · Coordinator “{coordinator.Json("name") ?? "?"}” {(AgentStarted(coordinator) ? coordinator.Json("state") : "not started")} · phase {view.Json("phase")} · output folder {view.Json("outputDir")}",
        };
        foreach (var a in agents.Where(a => a.Json("missionId") == mission.Json("id") && a.JsonObj("team").ValueKind == JsonValueKind.Object && a.Json("id") != coordinatorId))
        {
            var current = a.JsonObj("current");
            var owned = a.JsonObj("owned");
            var failure = a.JsonObj("failure");
            // The Agent state names a role phase (a Planner is PLANNING from team creation, with its step still pending);
            // "working" is claimed only while the Host reports the member's current step running or verifying.
            var working = current.ValueKind == JsonValueKind.Object && current.Json("state") is "running" or "verifying";
            lines.Add($"  {a.JsonObj("team").Json("role"),-12} {(working ? "working" : "idle")} · Host state {(AgentStarted(a) ? a.Json("state") : "not started")}" +
                (current.ValueKind == JsonValueKind.Object ? $" · {current.Json("kind")} ({current.Json("state")}){(current.Json("model") is { } m ? $" · {current.Json("provider")} · {m}" : "")}" : "") +
                (owned.ValueKind == JsonValueKind.Object ? $" · {owned.JsonLong("verified")}/{owned.JsonLong("total")} verified, {owned.JsonLong("failed")} failed" : "") +
                (failure.ValueKind == JsonValueKind.Object ? $" · FAILED {failure.Json("code")}: {failure.Json("detail")}" : ""));
        }
        var handoffs = view.JsonArr("handoffs").TakeLast(8).Select(h =>
            $"  {RoleOf(h.Json("sourceAgentId"))} → {RoleOf(h.Json("destinationAgentId"))} · {h.Json("artifactType")} sha {(h.Json("artifactSha256") ?? "")[..Math.Min(12, (h.Json("artifactSha256") ?? "").Length)]} · {h.Json("purpose")} · {h.Json("state")}").ToList();
        if (handoffs.Count > 0) lines.Add("Handoffs:"); lines.AddRange(handoffs);
        var requirements = view.JsonArr("requirementResults").Select(r =>
        {
            var passed = r.TryGetProperty("passed", out var p) ? p.ValueKind : JsonValueKind.Null;
            return $"  {r.Json("id")} {(passed == JsonValueKind.True ? "PASSED (Host check)" : passed == JsonValueKind.False ? "FAILED (Host check)" : "not checked yet")} · {r.Json("text")}";
        }).ToList();
        if (requirements.Count > 0) lines.Add("Requirements:"); lines.AddRange(requirements);
        return string.Join("\n", lines);
    }

    private void RenderMissionSteps()
    {
        if (ActiveTasksList.SelectedItem is not TaskRow { Kind: "mission" } row || lastRoot.ValueKind != JsonValueKind.Object)
        {
            MissionStepsHeader.Text = "Select a Mission to see its Host-reported steps.";
            MissionStepsList.ItemsSource = null;
            MissionTeamText.Visibility = Visibility.Collapsed;
            return;
        }
        var mission = lastRoot.JsonObj("missions").JsonArr("missions").FirstOrDefault(m => m.Json("id") == row.Id);
        MissionTeamText.Text = row.CoordinatorId is { } coordinatorId ? TeamSummary(mission, coordinatorId) : "";
        MissionTeamText.Visibility = row.CoordinatorId != null ? Visibility.Visible : Visibility.Collapsed;
        var steps = mission.JsonArr("steps").Select(s =>
        {
            var result = s.JsonObj("result");
            var flag = result.ValueKind == JsonValueKind.Object && result.TryGetProperty("verified", out var v) ? v.ValueKind : JsonValueKind.Undefined;
            var verified = result.ValueKind != JsonValueKind.Object ? null
                : flag == JsonValueKind.True ? "Host-verified" : flag == JsonValueKind.False ? "verification failed" : "not verified";
            var task = s.Json("taskId") is { } tid ? FindTask(tid) : null;
            var team = s.JsonObj("team");
            var role = team.ValueKind == JsonValueKind.Object ? $"{team.Json("role")} · {team.Json("kind")}{(team.JsonLong("round") > 0 ? $" · rework {team.JsonLong("round")}" : "")}" : s.Json("role");
            return new StepRow(s.Json("id") ?? "", $"Step {s.JsonLong("index") + 1}", (s.Json("state") ?? "unknown").ToUpperInvariant(), role,
                task is JsonElement t ? $"{t.Json("provider")} · {t.Json("model")}" : null,
                null, result.Json("summary") ?? s.Json("objective"), verified);
        }).ToList();
        MissionStepsHeader.Text = $"Steps of “{row.Title}” — states as the Host reports them" + (row.Progress is { } p ? $" ({p})" : "");
        if (row.Lifecycle is { } history) MissionStepsHeader.Text += "\n" + history.Trail;
        MissionStepsList.ItemsSource = steps;
    }

    private void RunWithAgents_Click(object sender, RoutedEventArgs e)
    {
        if (ActiveTasksList.SelectedItem is not TaskRow { Kind: "mission" } row) return;
        // A plan is approved only after its exact steps and reference are shown; this button opens that review.
        SelectTab("Approvals");
        PendingApprovalsList.SelectedItem = currentApprovals.FirstOrDefault(a => a.Category is "agent_plan" or "team_plan" && a.TaskId == row.Id);
    }

    private async void StartTeam_Click(object sender, RoutedEventArgs e)
    {
        if (ActiveTasksList.SelectedItem is not TaskRow { CanStartTeam: true, CoordinatorId: { } coordinator } row) return;
        if (!Confirm("Start Team Planning", $"{row.Title}\n\nThe Coordinator starts and its Planner proposes a plan on the local model. No member runs until you approve that exact plan in the Approval Center.")) return;
        await RunCommandAsync("agent.start", new { id = coordinator }, "Team Not Started");
    }

    private async void CancelSelectedTask_Click(object sender, RoutedEventArgs e)
    {
        if (ActiveTasksList.SelectedItem is TaskRow { CanCancel: true } row)
            await StopItemAsync(row.Kind, row.Id, "User cancelled task from native UI.");
    }

    private async void PauseSelectedTask_Click(object sender, RoutedEventArgs e)
    {
        if (ActiveTasksList.SelectedItem is TaskRow { Kind: "ptask", CanPause: true } row)
            await RunCommandAsync("ptask.pause", new { id = row.Id }, "Pause Failed");
        else if (ActiveTasksList.SelectedItem is TaskRow { Kind: "mission", CanPause: true, CoordinatorId: { } coordinator })
            await RunCommandAsync("agent.pause", new { id = coordinator }, "Pause Failed");
    }

    private async void ResumeSelectedTask_Click(object sender, RoutedEventArgs e)
    {
        if (ActiveTasksList.SelectedItem is TaskRow { Kind: "ptask", CanResume: true } row)
            await RunCommandAsync("ptask.resume", new { id = row.Id }, "Resume Failed");
        else if (ActiveTasksList.SelectedItem is TaskRow { Kind: "mission", CanResume: true, CoordinatorId: { } coordinator })
            await RunCommandAsync("agent.resume", new { id = coordinator }, "Resume Failed");
    }

    // ==========================================
    // APPROVAL CENTER (workstation only)
    // ==========================================

    private void PendingApprovalsList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (rebinding) return;
        RenderApprovalDetails();
    }

    private void RenderApprovalDetails()
    {
        if (PendingApprovalsList.SelectedItem is not PendingApprovalItem app)
        {
            ApprovalOpKind.Text = "Operation: -";
            ApprovalTaskTitle.Text = currentApprovals.Count == 0 ? "No pending approvals." : "Select a request to review it.";
            ApprovalScopeText.Text = ApprovalPayloadShaText.Text = ApprovalEffectsText.Text = ApprovalContextText.Text = "-";
            ApprovalDiffText.Text = "Select an approval request to inspect.";
            UpdateApprovalButtons();
            return;
        }
        ApprovalOpKind.Text = $"Operation: {app.OperationKind}";
        ApprovalTaskTitle.Text = $"{app.TaskTitle} ({app.TaskId})";
        ApprovalScopeText.Text = app.Scope;
        ApprovalPayloadShaText.Text = app.PayloadSha256 != "-" ? app.PayloadSha256
            : app.Category == "task_launch" ? "No payload digest: the Host binds this launch to the task id and its current state."
            : app.Category == "ptask_launch" ? $"No payload digest: the Host binds this approval to task version {app.ActionId}; if the task changed, it is refused."
            : "No digest supplied by the Host.";
        ApprovalEffectsText.Text = app.ExpectedEffects;
        ApprovalDiffText.Text = app.ProposedDiff;
        ApprovalContextText.Text = app.Category switch
        {
            "agent_plan" => "Bound to the plan reference above; a re-planned Mission is refused until reviewed again.",
            "team_plan" => "Approved through the team's Coordinator and bound to the plan reference above; a re-planned team is refused until reviewed again. Deny stops the whole team.",
            "consequential" => "Answers this one request once; a new request needs a new decision.",
            "task_launch" => "Launch only; the task can be stopped from the Agent Dashboard.",
            "ptask_launch" => "Approves this task for up to 24 hours or until its envelope expires. Deny cancels it.",
            _ => "Loading the Host's recovery rule…",
        };
        if (app.Category == "action")
        {
            if (inspected.TryGetValue(app.Key, out var facts))
            {
                ApprovalScopeText.Text = facts.scope;
                ApprovalEffectsText.Text = facts.effects;
                ApprovalContextText.Text = facts.context;
            }
            else _ = InspectActionAsync(app);
        }
        UpdateApprovalButtons();
    }

    private async Task InspectActionAsync(PendingApprovalItem app)
    {
        inspected[app.Key] = (false, "Loading the Host's exact grants…", app.ExpectedEffects, "Loading…");
        try
        {
            var res = await hostClient.SendCommandAsync("action.inspect", new { id = app.TaskId, actionId = app.ActionId }, lifetime.Token);
            var data = res.JsonObj("data");
            var action = data.JsonObj("action");
            var ctx = data.JsonObj("context");
            if (ctx.ValueKind != JsonValueKind.Object || action.Json("payloadSha256") != app.PayloadSha256)
            {
                inspected[app.Key] = (false, "The Host no longer has this exact action pending.", app.ExpectedEffects, "Approval is unavailable; review the current request.");
            }
            else
            {
                var scope = string.Join("\n", ctx.JsonArr("scope").Select(s => s.GetString()));
                var expires = ctx.JsonLong("approvalExpiresAt");
                inspected[app.Key] = (true,
                    scope.Length > 0 ? scope : "No folder, website or account grants.",
                    $"{ctx.Json("sideEffect")}. {ctx.Json("expected")}",
                    $"{ctx.Json("role")} · {ctx.Json("step")}. {ctx.Json("recovery")}" +
                    (expires > 0 ? $" Approval window ends {DateTimeOffset.FromUnixTimeMilliseconds(expires).LocalDateTime:T}." : "") +
                    $" {data.JsonArr("receipts").Count()} prior receipt(s) for this task.");
            }
        }
        catch (Exception ex) when (ex is HostException or OperationCanceledException)
        {
            // Without the Host's exact context the action cannot be approved here.
            inspected[app.Key] = (false, $"The Host's context is unavailable: {ex.Message}", app.ExpectedEffects, "Approval is unavailable until the Host answers.");
        }
        if ((PendingApprovalsList.SelectedItem as PendingApprovalItem)?.Key == app.Key) RenderApprovalDetails();
    }

    private void UpdateApprovalButtons()
    {
        var app = PendingApprovalsList.SelectedItem as PendingApprovalItem;
        var reviewable = app != null && hostClient.IsConnected && app.Category switch
        {
            "action" => inspected.TryGetValue(app.Key, out var f) && f.ok,
            "agent_plan" or "team_plan" => app.PayloadSha256 != "-",
            _ => true,
        };
        ApproveActionButton.IsEnabled = reviewable;
        DenyActionButton.IsEnabled = app != null && hostClient.IsConnected;
    }

    private void RecordDecision(string line)
    {
        decisions.Insert(0, $"{DateTime.Now:T}  {line}");
        if (decisions.Count > 20) decisions.RemoveAt(decisions.Count - 1);
        ApprovalReceiptText.Text = string.Join("\n", decisions);
    }

    private static string Short(string digest) => digest.Length > 16 ? digest[..16] + "…" : digest;

    private async Task DecideAsync(bool approve)
    {
        if (PendingApprovalsList.SelectedItem is not PendingApprovalItem app) return;
        ApproveActionButton.IsEnabled = DenyActionButton.IsEnabled = false;
        var verb = approve ? "APPROVED" : "DENIED";
        try
        {
            if (approve)
            {
                // Fail closed unless the exact reviewed request is still pending on the same Host epoch.
                var epoch = hostClient.HostEpoch;
                if (!await RefreshAllStateAsync(force: true) || hostClient.HostEpoch != epoch || currentApprovals.All(a => a.Key != app.Key))
                {
                    RecordDecision($"NOT SENT · {app.OperationKind} · {app.TaskTitle}: it changed, ended or the Host restarted after you reviewed it.");
                    Warn("Approval Not Sent", "This request changed, is no longer pending, or the Host restarted after you reviewed it. Nothing was approved; review the current request.");
                    return;
                }
            }
            (string Action, object Data) cmd = (app.Category, approve) switch
            {
                ("agent_plan", true) => ("mission.approve", new { id = app.TaskId, start = true, plan = app.PayloadSha256 }),
                ("agent_plan", false) => ("mission.stop", new { id = app.TaskId }),
                ("team_plan", true) => ("agent.team.approve", new { id = app.ActionId, planReference = app.PayloadSha256 }),
                ("team_plan", false) => ("agent.stop", new { id = app.ActionId }),
                ("task_launch", true) => ("approve", new { id = app.TaskId }),
                ("task_launch", false) => ("stop", new { id = app.TaskId, reason = "User denied task approval." }),
                ("ptask_launch", true) => ("ptask.approve", new { id = app.TaskId, version = long.Parse(app.ActionId, System.Globalization.CultureInfo.InvariantCulture) }),
                ("ptask_launch", false) => ("ptask.cancel", new { id = app.TaskId }),
                ("consequential", _) =>("mission.respond", new { requestId = app.ActionId, decision = approve ? "allow_once" : "deny" }),
                (_, true) => ("action.approve", new { id = app.TaskId, actionId = app.ActionId, payloadSha256 = app.PayloadSha256 }),
                (_, false) => ("action.deny", new { id = app.TaskId, actionId = app.ActionId }),
            };
            var res = await hostClient.SendCommandAsync(cmd.Action, cmd.Data, lifetime.Token);
            var op = res.JsonObj("operation");
            RecordDecision($"{verb} · {app.OperationKind} · {app.TaskTitle} · digest {Short(app.PayloadSha256)} · Host operation {op.Json("id")} {op.Json("state")}");
        }
        catch (HostException ex) when (ex.Kind == HostFailure.OutcomeUnknown)
        {
            var outcome = await hostClient.ResolveOutcomeAsync(ex, lifetime.Token);
            RecordDecision($"UNCERTAIN · {app.OperationKind} · {app.TaskTitle}: {outcome}");
            Warn("Decision Outcome Uncertain", outcome);
        }
        catch (HostException ex) when (ex.Kind == HostFailure.Failed)
        {
            RecordDecision($"FAILED, MAY HAVE PARTLY APPLIED · {app.OperationKind} · {app.TaskTitle} · Host operation {ex.OperationId}: {ex.Message}");
            Warn("Decision Failed", ex.Message);
        }
        catch (HostException ex)
        {
            RecordDecision($"REFUSED BY HOST · {app.OperationKind} · {app.TaskTitle}: {ex.Message}");
            Warn(approve ? "Approval Refused" : "Denial Refused", ex.Message);
        }
        catch (OperationCanceledException) { }
        finally
        {
            inspected.Remove(app.Key);
            await RefreshAllStateAsync(force: true);
            UpdateApprovalButtons();
        }
    }

    private async void ApproveAction_Click(object sender, RoutedEventArgs e) => await DecideAsync(approve: true);
    private async void DenyAction_Click(object sender, RoutedEventArgs e) => await DecideAsync(approve: false);

    // ==========================================
    // VOICE STUDIO
    // ==========================================

    private JsonElement Voice => lastRoot.ValueKind == JsonValueKind.Object ? lastRoot.JsonObj("voice") : default;

    private async void ChatVoiceMic_Click(object sender, RoutedEventArgs e)
    {
        if (!Voice.JsonBool("open"))
        {
            if (await RunCommandAsync("voice.session.open", new { mode = "push_to_talk" }, "Voice Session Error") is not null)
                await RunCommandAsync("voice.listen.start", new { source = "chat_inline" }, "Listen Failed");
            return;
        }
        if (Voice.JsonBool("capturing"))
            await RunCommandAsync("voice.listen.end", new { turnId = Voice.Json("inputTurnId") ?? Voice.Json("turnId") }, "Listen End Failed");
        else
            await RunCommandAsync("voice.listen.start", new { source = "chat_inline" }, "Listen Failed");
    }

    private void ChatVoiceSettings_Click(object sender, RoutedEventArgs e) => SelectTab("Voice");

    private async void ToggleVoiceSession_Click(object sender, RoutedEventArgs e)
    {
        if (Voice.JsonBool("open")) await RunCommandAsync("voice.session.close", new { source = "button" }, "Voice Session Error");
        else await RunCommandAsync("voice.session.open", new { mode = "push_to_talk" }, "Voice Session Error");
    }

    private async void VoiceListenStart_Click(object sender, RoutedEventArgs e) =>
        await RunCommandAsync("voice.listen.start", new { source = "button" }, "Listen Failed");

    private async void VoiceListenEnd_Click(object sender, RoutedEventArgs e) =>
        await RunCommandAsync("voice.listen.end", new { turnId = Voice.Json("inputTurnId") ?? Voice.Json("turnId") }, "Listen End Failed");

    private async void VoiceInterrupt_Click(object sender, RoutedEventArgs e) =>
        await RunCommandAsync("voice.interrupt", new { source = "button" }, "Interrupt Failed");

    /// <summary>
    /// Phase 3: an explicit press is the only thing that grants the hands-free microphone. Stop switches the open session
    /// back to push-to-talk, which ends the echo-cancelled lane and revokes the grant without closing the session.
    /// </summary>
    private async void HandsFree_Click(object sender, RoutedEventArgs e)
    {
        var duplex = Voice.JsonObj("duplex");
        var active = Voice.JsonBool("open") && Voice.Json("mode") == "hands_free" && (duplex.JsonBool("active") || duplex.JsonBool("starting") || duplex.JsonLong("grantExpiresAt") > 0);
        if (active) { await RunCommandAsync("voice.session.open", new { mode = "push_to_talk" }, "Hands-Free Stop Failed"); return; }
        if (await RunCommandAsync("voice.session.open", new { mode = "hands_free" }, "Voice Session Error") is not null)
            await RunCommandAsync("voice.listen.start", new { source = "hands_free" }, "Hands-Free Start Failed");
    }

    private async void VoiceTextSend_Click(object sender, RoutedEventArgs e)
    {
        var text = VoiceTextBox.Text.Trim();
        if (text.Length == 0) return;
        if (await RunCommandAsync("voice.text", new { text }, "Voice Question Failed") is not null) VoiceTextBox.Clear();
    }

    private void VoiceTextBox_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.Enter) VoiceTextSend_Click(sender, e);
    }

    private async void VoiceMute_Click(object sender, RoutedEventArgs e) =>
        await RunCommandAsync("voice.mute", new { muted = !Voice.JsonBool("muted") }, "Mute Failed");

    // ==========================================
    // PROJECTS & RECONCILIATION
    // ==========================================

    private void BrowseProjectFolder_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new Microsoft.Win32.OpenFolderDialog { Title = "Select Project Root Folder" };
        if (dialog.ShowDialog() == true) NewProjectPathInput.Text = dialog.FolderName;
    }

    private async void RegisterProject_Click(object sender, RoutedEventArgs e)
    {
        var path = NewProjectPathInput.Text.Trim();
        if (string.IsNullOrEmpty(path)) return;
        var name = Path.GetFileName(path.TrimEnd('\\', '/'));
        if (string.IsNullOrEmpty(name)) name = "Project";

        JsonElement? res;
        if (Directory.Exists(path))
        {
            res = await RunCommandAsync("project.add", new { path, name, description = "Registered workspace folder" }, "Project Registration Failed");
        }
        else
        {
            // project.create makes a new folder; it needs the owner's explicit yes, never an implied one.
            if (!Confirm("Create New Project?", $"No folder exists at:\n{path}\n\nCreate a new, empty Bunny-owned project named “{name}” in the Host's project folder instead?")) return;
            res = await RunCommandAsync("project.create", new { name, confirmed = true }, "Project Creation Failed");
        }
        if (res != null) NewProjectPathInput.Clear();
    }

    private async void ProposeProjectMission_Click(object sender, RoutedEventArgs e)
    {
        var objective = ProjectMissionObjectiveInput.Text.Trim();
        if (string.IsNullOrEmpty(objective)) return;
        var projectId = (ProjectsList.SelectedItem as ProjectItem)?.Id;
        var res = await RunCommandAsync("mission.create", new { objective, mode = "fast", projectId, localOnly = LocalOnlyCheck.IsChecked == true }, "Proposal Error");
        if (res == null) return;
        ProjectMissionObjectiveInput.Clear();
        SelectTab("Agents");
    }

    // ==========================================
    // MA5-S2 NEW CONNECTED TASK (workstation-only)
    // describe → folders → ptask.plan → review (Host facts) → explicit ptask.create → monitor
    // ==========================================

    /// <summary>A Host-validated proposal and the exact envelope it was planned under; Create sends both unchanged.</summary>
    private sealed record ConnectedPlan(JsonElement Spec, object Envelope, string Signature);
    private ConnectedPlan? connectedPlan;
    private List<ConnectedRoot> connectedRoots = new();
    private bool rebindingConnected;

    private void RebindConnectedCombo(ComboBox combo, List<string> options)
    {
        if (combo.ItemsSource is List<string> old && old.SequenceEqual(options)) return;
        var previous = combo.SelectedItem as string;
        rebindingConnected = true;
        try
        {
            combo.ItemsSource = options;
            combo.SelectedItem = previous != null && options.Contains(previous) ? previous : options.FirstOrDefault();
        }
        finally { rebindingConnected = false; }
        ConnectedInput_Changed(combo, new RoutedEventArgs());
    }

    private List<string> ConnectedCapabilities()
    {
        var caps = new List<string>();
        if (ConnectedCapRead.IsChecked == true) caps.Add("file.read");
        if (ConnectedCapGenerate.IsChecked == true) caps.Add("local.generate");
        if (ConnectedCapReview.IsChecked == true) caps.Add("local.review");
        return caps;
    }

    private List<ConnectedRoot> ConnectedGrantedRoots() =>
        ConnectedRootsList.SelectedItems.OfType<ConnectedRoot>().OrderBy(r => r.Id, StringComparer.Ordinal).ToList();

    private string ConnectedSignature() => string.Join("\u001f", ConnectedGoalInput.Text.Trim(), ConnectedProjectCombo.SelectedItem as string ?? "",
        ConnectedModelCombo.SelectedItem as string ?? "", string.Join(",", ConnectedCapabilities()), string.Join(",", ConnectedGrantedRoots().Select(r => r.Id)));

    private void ConnectedInput_Changed(object sender, RoutedEventArgs e)
    {
        if (!IsLoaded || rebindingConnected) return;
        ConnectedPlanButton.IsEnabled = ConnectedGoalInput.Text.Trim().Length > 0 && ConnectedModelCombo.SelectedItem is string && ConnectedCapabilities().Count > 0;
        RemoveConnectedRootButton.IsEnabled = ConnectedRootsList.SelectedItems.Count > 0;
        if (ConnectedModelCombo.Items.Count == 0) ConnectedPlanStatus.Text = "No local Ollama model is installed; the Planner needs one.";
        // A proposal is bound to the inputs it was planned from: any change means planning again, never creating a stale plan.
        if (connectedPlan != null && connectedPlan.Signature != ConnectedSignature())
            DiscardConnectedPlan("The goal, folders, model or permissions changed after planning. Generate a new plan.");
    }

    private async Task LoadConnectedRootsAsync()
    {
        try
        {
            var res = await hostClient.SendCommandAsync("connector.roots.list", new { }, lifetime.Token);
            ApplyConnectedRoots(res.JsonObj("data"));
            ConnectedRootsStatus.Text = connectedRoots.Count == 0 ? "No folders registered yet. A task can still use the local model without reading files." : "";
        }
        catch (HostException ex) { ConnectedRootsStatus.Text = $"Folders unavailable: {ex.Message}"; }
        catch (OperationCanceledException) { }
    }

    private void ApplyConnectedRoots(JsonElement data)
    {
        var granted = ConnectedGrantedRoots().Select(r => r.Id).ToHashSet();
        connectedRoots = data.JsonArr("roots").Where(r => r.Json("id") is { Length: > 0 })
            .Select(r => new ConnectedRoot(r.Json("id")!, r.Json("label") ?? r.Json("id")!, r.Json("path") ?? "")).ToList();
        rebindingConnected = true;
        try
        {
            ConnectedRootsList.ItemsSource = connectedRoots;
            foreach (var r in connectedRoots.Where(r => granted.Contains(r.Id))) ConnectedRootsList.SelectedItems.Add(r);
        }
        finally { rebindingConnected = false; }
        ConnectedInput_Changed(ConnectedRootsList, new RoutedEventArgs());
    }

    private async Task SaveConnectedRootsAsync(List<ConnectedRoot> next)
    {
        var res = await RunCommandAsync("connector.roots.set", new { roots = next.Select(r => new { id = r.Id, label = r.Label, path = r.Path }) }, "Folder Not Changed");
        // After a refusal or an uncertain outcome, show the Host's actual list rather than what was asked for.
        if (res is JsonElement ok) ApplyConnectedRoots(ok.JsonObj("data")); else await LoadConnectedRootsAsync();
    }

    /// <summary>Same rule as the web workstation's folderId: a stable, readable id unique among registered folders.</summary>
    private static string FolderId(string label, IReadOnlyCollection<string> taken)
    {
        var slug = System.Text.RegularExpressions.Regex.Replace(label.ToLowerInvariant(), "[^a-z0-9]+", "-");
        slug = slug[..Math.Min(36, slug.Length)].Trim('-');
        var stem = slug.Length == 0 ? "folder" : char.IsAsciiLetterLower(slug[0]) ? slug : $"f-{slug}";
        var id = stem;
        for (var n = 2; taken.Contains(id); n++) id = $"{stem}-{n}";
        return id;
    }

    private void BrowseConnectedRoot_Click(object sender, RoutedEventArgs e)
    {
        var dialog = new Microsoft.Win32.OpenFolderDialog { Title = "Select a folder Bunny A may read" };
        if (dialog.ShowDialog() != true) return;
        ConnectedRootPathInput.Text = dialog.FolderName;
        if (ConnectedRootLabelInput.Text.Trim().Length == 0) ConnectedRootLabelInput.Text = Path.GetFileName(dialog.FolderName.TrimEnd('\\', '/'));
    }

    private async void AddConnectedRoot_Click(object sender, RoutedEventArgs e)
    {
        var label = ConnectedRootLabelInput.Text.Trim();
        var path = ConnectedRootPathInput.Text.Trim();
        if (label.Length == 0 || path.Length == 0) { ConnectedRootsStatus.Text = "Enter a folder name and its full path."; return; }
        var root = new ConnectedRoot(FolderId(label, connectedRoots.Select(r => r.Id).ToList()), label, path);
        await SaveConnectedRootsAsync([.. connectedRoots, root]);
        if (connectedRoots.Any(r => r.Id == root.Id)) { ConnectedRootLabelInput.Clear(); ConnectedRootPathInput.Clear(); }
    }

    private async void RemoveConnectedRoot_Click(object sender, RoutedEventArgs e)
    {
        var remove = ConnectedGrantedRoots();
        if (remove.Count == 0) return;
        if (!Confirm("Remove Folders", $"Stop letting Bunny A read:\n{string.Join("\n", remove.Select(r => r.ToString()))}\n\nTasks that use them will be refused until they are registered again.")) return;
        await SaveConnectedRootsAsync(connectedRoots.Where(r => remove.All(x => x.Id != r.Id)).ToList());
    }

    private async void ConnectedPlan_Click(object sender, RoutedEventArgs e)
    {
        if (ConnectedModelCombo.SelectedItem is not string model) return;
        var project = ConnectedProjectCombo.SelectedItem as string ?? "personal";
        var signature = ConnectedSignature();
        var caps = ConnectedCapabilities();
        var roots = ConnectedGrantedRoots();
        var expiresAt = DateTimeOffset.UtcNow.AddDays(1);
        // Local-only, no side effects, foreground: the narrowest envelope that can do the work. The Host re-validates it on create.
        var envelope = new
        {
            capabilities = caps, providers = new[] { "ollama" }, localOnly = true, models = new[] { model }, projectScopes = new[] { project },
            sideEffects = false, background = false, budgets = new { maxModelCalls = 10, maxWallMs = 3_600_000 },
            expiresAt = expiresAt.ToUnixTimeMilliseconds(),
            grants = new { files = roots.Select(r => new { root = r.Id, access = "read" }).ToArray(), origins = Array.Empty<string>(), services = Array.Empty<object>() },
        };
        var permissions = string.Join("\n",
            $"Folders (read only): {(roots.Count > 0 ? string.Join(", ", roots.Select(r => r.ToString())) : "none")}",
            $"Actions allowed:     {string.Join(", ", caps)}",
            $"Model:               {model} (local Ollama only; never a hosted provider)",
            "Side effects:        none · runs in the foreground only",
            $"Budget:              at most 10 model calls and 1 hour · project {project}",
            $"Envelope expires:    {expiresAt.LocalDateTime:g}");
        DiscardConnectedPlan(null);
        ConnectedResultText.Text = "";
        ConnectedResultActions.Visibility = Visibility.Collapsed;
        ConnectedPlanButton.IsEnabled = false;
        ConnectedPlanStatus.Text = $"The Planner is proposing on {model}… (a proposal changes nothing)";
        try
        {
            // A local Planner can take minutes; the Host itself stops it at 5 minutes.
            var res = await hostClient.SendCommandAsync("ptask.plan", new { request = ConnectedGoalInput.Text.Trim(), projectId = project, model, envelope }, lifetime.Token, TimeSpan.FromMinutes(5.5));
            if (signature != ConnectedSignature()) { ConnectedPlanStatus.Text = "The inputs changed while planning; that proposal was discarded."; return; }
            ShowConnectedPlan(res.JsonObj("data"), envelope, signature, permissions);
            ConnectedPlanStatus.Text = "";
        }
        catch (HostException ex) { ConnectedPlanStatus.Text = $"No plan: {ex.Message}"; }
        catch (OperationCanceledException) { }
        finally { ConnectedInput_Changed(ConnectedPlanButton, new RoutedEventArgs()); }
    }

    private void ShowConnectedPlan(JsonElement plan, object envelope, string signature, string permissions)
    {
        var spec = plan.JsonObj("spec");
        var review = plan.JsonObj("review");
        var ok = plan.JsonBool("ok") && spec.ValueKind == JsonValueKind.Object && review.ValueKind == JsonValueKind.Object;
        var problems = plan.JsonArr("problems").Select(p => p.GetString()).ToList();
        var advisories = plan.JsonArr("advisories").Select(p => p.GetString()).ToList();
        ConnectedReviewTitle.Text = spec.Json("title") ?? "No usable plan";
        ConnectedReviewVerdict.Text = ok
            ? "The Host validated this proposal against your folders, model pin and permissions." + (advisories.Count > 0 ? $"\nPlanner notes: {string.Join(" ", advisories)}" : "")
            : $"The Host did not accept this proposal; it cannot be created:\n{string.Join("\n", problems)}";
        ConnectedReviewVerdict.Foreground = (Brush)FindResource(ok ? "PositiveBrush" : "NegativeBrush");
        var facts = review.JsonArr("steps").Where(s => s.Json("id") != null).GroupBy(s => s.Json("id")!).ToDictionary(g => g.Key, g => g.First());
        ConnectedStepsList.ItemsSource = spec.JsonArr("steps").Select((s, i) =>
        {
            var stepId = s.Json("id") ?? "?";
            var f = facts.GetValueOrDefault(stepId);
            var effect = f.ValueKind != JsonValueKind.Object ? "not checked by the Host"
                : !f.JsonBool("registered") ? "NO REGISTERED EXECUTOR" : $"{f.Json("category")?.Replace('_', '-')}{(f.JsonBool("consequential") ? " · asks for your approval when it runs" : "")}";
            var inputs = s.JsonObj("input").ValueKind == JsonValueKind.Object
                ? string.Join("; ", s.JsonObj("input").EnumerateObject().Select(p => $"{p.Name}={ClipText(p.Value.ToString(), 90)}")) : "";
            return $"{i + 1}. {stepId} · {s.Json("kind")}{(s.Json("model") is { } m ? $" · model {m}" : "")} · {effect}\n    {inputs}";
        }).ToList();
        ConnectedPermissionsText.Text = permissions;
        ConnectedApprovalText.Text = !ok ? ""
            : review.JsonBool("approvalRequired")
                ? "After Create, the task waits for your approval in the Approval Center before any step runs."
                : "Create starts this task immediately: every step is read-only on this PC and none needs approval. You can Pause or Cancel it from the Agent Dashboard.";
        connectedPlan = ok ? new ConnectedPlan(spec.Clone(), envelope, signature) : null;
        ConnectedReviewedCheck.IsChecked = false;
        ConnectedReviewedCheck.IsEnabled = ok;
        ConnectedCreateButton.IsEnabled = false;
        ConnectedReviewPanel.Visibility = Visibility.Visible;
    }

    private static string ClipText(string text, int max) => text.Length > max ? text[..max] + "…" : text;

    private void DiscardConnectedPlan(string? reason)
    {
        connectedPlan = null;
        ConnectedReviewPanel.Visibility = Visibility.Collapsed;
        ConnectedReviewedCheck.IsChecked = false;
        ConnectedCreateButton.IsEnabled = false;
        if (reason != null) ConnectedPlanStatus.Text = reason;
    }

    private void ConnectedReviewed_Changed(object sender, RoutedEventArgs e) =>
        ConnectedCreateButton.IsEnabled = connectedPlan != null && ConnectedReviewedCheck.IsChecked == true;

    private void ConnectedDiscard_Click(object sender, RoutedEventArgs e) => DiscardConnectedPlan("Proposal discarded; nothing was created.");

    private async void ConnectedCreate_Click(object sender, RoutedEventArgs e)
    {
        if (connectedPlan is not { } plan || ConnectedReviewedCheck.IsChecked != true || plan.Signature != ConnectedSignature()) return;
        // One attempt per reviewed proposal: success, refusal or an uncertain outcome all consume it, so nothing is created twice.
        DiscardConnectedPlan(null);
        var res = await RunCommandAsync("ptask.create", new { spec = plan.Spec, envelope = plan.Envelope }, "Task Not Created");
        ConnectedResultActions.Visibility = Visibility.Visible;
        if (res is not JsonElement created)
        {
            ConnectedResultText.Text = "The Host did not confirm a new task (see the message). Check the Agent Dashboard before planning again.";
            return;
        }
        var t = created.JsonObj("data");
        ConnectedResultText.Text = t.Json("state") == "AWAITING_APPROVAL"
            ? $"Created “{t.Json("title")}” ({t.Json("id")}). It waits for your approval in the Approval Center."
            : $"Created “{t.Json("title")}” ({t.Json("id")}): {t.Json("display") ?? t.Json("state")}.";
        ConnectedGoalInput.Clear();
    }

    private void ConnectedMonitor_Click(object sender, RoutedEventArgs e) => SelectTab("Agents");
    private void ConnectedApprovals_Click(object sender, RoutedEventArgs e) => SelectTab("Approvals");

    private static readonly string[] TeamChecks = ["html_id", "html_text", "markdown_heading", "link_to", "dataset_values", "no_external_resources"];

    /// <summary>Same grammar as the web workstation's parseRequirementLines: `check [value] | description`. The Host validates again.</summary>
    internal static (List<object> Requirements, List<string> Errors) ParseTeamRequirements(string text)
    {
        var requirements = new List<object>();
        var errors = new List<string>();
        var lines = text.Split('\n').Select(l => l.Trim()).Where(l => l.Length > 0).ToList();
        for (var i = 0; i < lines.Count; i++)
        {
            var bar = lines[i].IndexOf('|');
            var spec = (bar < 0 ? lines[i] : lines[i][..bar]).Trim();
            var description = bar < 0 ? "" : lines[i][(bar + 1)..].Trim();
            var parts = spec.Split((char[]?)null, 2, StringSplitOptions.RemoveEmptyEntries);
            var kind = parts.Length > 0 ? parts[0] : "";
            var value = parts.Length > 1 ? parts[1].Trim() : "";
            if (!TeamChecks.Contains(kind)) { errors.Add($"Line {i + 1}: unknown check \"{kind}\". Use one of {string.Join(", ", TeamChecks)}."); continue; }
            var needsValue = kind is not ("dataset_values" or "no_external_resources");
            if (needsValue && value.Length == 0) { errors.Add($"Line {i + 1}: {kind} needs a value."); continue; }
            if (description.Length == 0) { errors.Add($"Line {i + 1}: add a description after \"|\"."); continue; }
            var id = $"R{requirements.Count + 1}";
            var clipped = description[..Math.Min(200, description.Length)];
            requirements.Add(needsValue ? new { id, text = clipped, check = new { kind, value } } : new { id, text = clipped, check = new { kind } });
        }
        if (requirements.Count > 12) errors.Add("At most 12 requirements.");
        return (requirements, errors);
    }

    private async void CreateTeam_Click(object sender, RoutedEventArgs e)
    {
        var objective = TeamObjectiveInput.Text.Trim();
        var (requirements, errors) = ParseTeamRequirements(TeamRequirementsInput.Text);
        if (objective.Length == 0) errors.Insert(0, "Describe what the team should build.");
        if (requirements.Count == 0 && errors.Count == 0) errors.Add("Add at least one requirement; the team succeeds only when Bunny's own checks pass.");
        if (errors.Count > 0) { TeamCreateStatus.Text = string.Join("\n", errors); return; }
        var projectId = (ProjectsList.SelectedItem as ProjectItem)?.Id;
        var output = TeamOutputInput.Text.Trim();
        var team = output.Length > 0 ? (object)new { requirements, outputDir = output } : new { requirements };
        var res = await RunCommandAsync("agent.create", projectId != null ? new { objective, projectId, team } : new { objective, team }, "Team Not Created");
        if (res == null) { TeamCreateStatus.Text = "No team was confirmed created (see the message)."; return; }
        TeamObjectiveInput.Clear(); TeamRequirementsInput.Clear(); TeamOutputInput.Clear();
        TeamCreateStatus.Text = "Team created. Select it in the Agent Dashboard and press Start Team Planning; nothing runs before that.";
    }

    private void TaskHistoryList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        UpdateHistoryButtons();
        _ = RenderHistoryDetailAsync();
    }

    // ==========================================
    // MA5-S2 MISSION HISTORY: the selected record as the Host reports it. Nothing is estimated: no progress percentages,
    // no verdicts the Host did not record. Workstation-only reads (mission.get, ptask.get, action.receipts).
    // ==========================================

    private string? historyDetailKey;

    private static string When(long ms) => ms > 0 ? DateTimeOffset.FromUnixTimeMilliseconds(ms).LocalDateTime.ToString("yyyy-MM-dd HH:mm:ss") : "—";
    private static string Span(long from, long to) => from > 0 && to >= from ? $" ({TimeSpan.FromMilliseconds(to - from).TotalSeconds:0.#} s)" : "";

    private async Task RenderHistoryDetailAsync()
    {
        if (TaskHistoryList.SelectedItem is not TaskRow row) { historyDetailKey = null; HistoryDetailText.Text = "Select an item to see its Host record."; return; }
        // Refreshes rebind the list every few seconds; refetch only when the selection or its Host state changed.
        var key = $"{row.Kind}|{row.Id}|{row.State}|{row.Progress}|{row.Lifecycle?.Trail}";
        if (key == historyDetailKey) return;
        historyDetailKey = key;
        string text;
        try
        {
            text = row.Kind switch
            {
                "mission" => MissionDetail((await hostClient.SendCommandAsync("mission.get", new { id = row.Id }, lifetime.Token)).JsonObj("data")),
                "ptask" => PtaskDetail((await hostClient.SendCommandAsync("ptask.get", new { id = row.Id }, lifetime.Token)).JsonObj("data"),
                    (await hostClient.SendCommandAsync("action.receipts", new { id = row.Id }, lifetime.Token)).JsonObj("data")),
                _ => DirectTaskDetail(row.Id),
            };
        }
        catch (HostException ex) { text = $"The Host record is unavailable: {ex.Message}"; historyDetailKey = null; }
        catch (OperationCanceledException) { return; }
        // A newer selection may have rendered while this one was loading.
        if (historyDetailKey == key)
            HistoryDetailText.Text = row.Lifecycle is { } history ? $"{history.Trail}\n\n{text}" : text;
    }

    private string MissionDetail(JsonElement data)
    {
        var m = data.JsonObj("mission");
        var lines = new List<string>
        {
            $"{(m.JsonObj("teamView").ValueKind == JsonValueKind.Object ? "Team Mission" : "Mission")} “{m.Json("title")}” — {m.Json("state")?.ToUpperInvariant()}",
            $"Objective: {m.Json("objective")}",
            $"Created {When(m.JsonLong("createdAt"))} · started {When(m.JsonLong("startedAt"))} · finished {When(m.JsonLong("finishedAt"))}{Span(m.JsonLong("startedAt"), m.JsonLong("finishedAt"))}",
        };
        var planning = m.JsonObj("planning");
        if (planning.ValueKind == JsonValueKind.Object) lines.Add($"Planner: {planning.Json("planner")} · {planning.Json("complexity")} · planned {When(planning.JsonLong("plannedAt"))} · replans {planning.JsonLong("replans")}");
        var result = m.JsonObj("result");
        if (result.ValueKind == JsonValueKind.Object) lines.Add($"Result: {result.Json("summary")} · {result.JsonLong("verifiedSteps")} verified, {result.JsonLong("unverifiedSteps")} unverified step(s)");
        var failure = m.JsonObj("failure");
        if (failure.ValueKind == JsonValueKind.Object) lines.Add($"Failure: {failure.Json("category")} — {failure.Json("detail")}");
        var recovery = m.JsonObj("recovery");
        if (recovery.ValueKind == JsonValueKind.Object) lines.Add($"Recovery {When(recovery.JsonLong("at"))}: {recovery.Json("detail")}");
        if (m.JsonObj("teamView") is { ValueKind: JsonValueKind.Object } tv && tv.Json("coordinatorAgentId") is { } coordinator)
            lines.Add(TeamSummary(m, coordinator));

        var steps = m.JsonArr("steps").ToList();
        string Label(string? id) { var s = steps.FirstOrDefault(x => x.Json("id") == id); return s.ValueKind != JsonValueKind.Object ? "?" : s.JsonObj("team").Json("key") ?? $"{s.JsonLong("index") + 1}"; }
        lines.Add("Steps:");
        foreach (var s in steps)
        {
            var team = s.JsonObj("team");
            var verifiedFlag = s.JsonObj("result").ValueKind == JsonValueKind.Object && s.JsonObj("result").TryGetProperty("verified", out var v) ? v.ValueKind : JsonValueKind.Undefined;
            var deps = s.JsonArr("dependsOn").Select(d => Label(d.GetString())).ToList();
            lines.Add($"  {Label(s.Json("id"))}. [{(team.ValueKind == JsonValueKind.Object ? $"{team.Json("role")} · {team.Json("kind")}" : s.Json("role"))}] {s.Json("state")?.ToUpperInvariant()}" +
                (deps.Count > 0 ? $" · after {string.Join(", ", deps)}" : "") +
                (verifiedFlag == JsonValueKind.True ? " · Host-verified" : verifiedFlag == JsonValueKind.False ? " · verification FAILED" : "") +
                $" — {s.Json("objective")}");
            foreach (var a in s.JsonArr("attempts"))
            {
                var task = a.Json("taskId") is { } tid ? FindTask(tid) : null;
                var served = task is JsonElement t && t.Json("model") is { } model ? $"{t.Json("provider")} · {model}" : a.Json("provider") ?? "no model (Host step)";
                lines.Add($"     attempt {a.JsonLong("attempt")}: {served} · {When(a.JsonLong("startedAt"))}{Span(a.JsonLong("startedAt"), a.JsonLong("finishedAt"))} · {a.Json("outcome")}" +
                    (a.Json("category") is { } cat ? $" · {cat}: {a.Json("detail")}" : ""));
            }
        }
        var requests = m.JsonArr("requests").ToList();
        lines.Add(requests.Count > 0 ? "Permission decisions:" : "Permission decisions: none requested");
        foreach (var r in requests)
            lines.Add($"  {When(r.JsonLong("createdAt"))} {r.Json("action")} ({r.Json("risk")}) · " +
                (r.JsonLong("resolvedAt") > 0 ? $"{r.Json("resolution")} by {r.Json("resolvedBy")} at {When(r.JsonLong("resolvedAt"))}" : "PENDING"));
        var events = data.JsonArr("events").ToList();
        var agentRoles = lastRoot.JsonObj("agents").JsonArr("agents").Where(a => a.Json("id") != null)
            .ToDictionary(a => a.Json("id")!, a => a.JsonObj("team").Json("role") ?? a.Json("name") ?? "agent");
        // Decisions the Host logged: a team plan approval is an agent.started event marked approved "team-plan".
        var approvals = events.Where(e => e.Json("type") is { } t && (t.Contains("approv") || (t == "agent.started" && (e.Json("detail") ?? "").Contains("\"approved\"")))).ToList();
        lines.Add(approvals.Count > 0 ? "Approvals logged by the Host:" : "Approvals logged by the Host: none in the retained events");
        lines.AddRange(approvals.Select(e => $"  {When(e.JsonLong("at"))} {EventLine(e, agentRoles)}"));
        lines.Add($"Host events (latest {Math.Min(60, events.Count)} of {events.Count} retained):");
        lines.AddRange(events.TakeLast(60).Select(e => $"  {When(e.JsonLong("at"))} {EventLine(e, agentRoles)}"));
        return string.Join("\n", lines);
    }

    /// <summary>One Host event, readable: agent ids become their team role; internal run/step ids are dropped.</summary>
    private static string EventLine(JsonElement e, IReadOnlyDictionary<string, string> roles)
    {
        var type = e.Json("type") ?? "event";
        var detail = e.Json("detail") ?? "";
        if (!detail.StartsWith('{')) return detail.Length > 0 ? $"{type} — {ClipText(detail, 160)}" : type;
        try
        {
            using var doc = JsonDocument.Parse(detail);
            var d = doc.RootElement;
            var who = d.Json("agentId") is { } id ? roles.GetValueOrDefault(id, "agent") + " " : "";
            var change = d.Json("from") is { } from ? $" {from} → {d.Json("to")}" : "";
            var rest = string.Join(", ", d.EnumerateObject()
                .Where(p => p.Name is not ("kind" or "agentId" or "runId" or "stepId" or "from" or "to" or "missionId") && p.Value.ValueKind is JsonValueKind.String or JsonValueKind.Number or JsonValueKind.True or JsonValueKind.False)
                .Select(p => $"{p.Name}={ClipText(p.Value.ToString(), 60)}"));
            return $"{who}{type}{change}{(rest.Length > 0 ? $" ({rest})" : "")}";
        }
        catch (JsonException) { return $"{type} — {ClipText(detail, 160)}"; }
    }

    private static string PtaskDetail(JsonElement t, JsonElement receiptsData)
    {
        var lines = new List<string>
        {
            $"Persistent task “{t.Json("title")}” — {t.Json("state")} ({t.Json("display")})",
            $"Created {When(t.JsonLong("createdAt"))} · last change {When(t.JsonLong("updatedAt"))} · version {t.JsonLong("version")}",
            $"Steps done: {t.JsonObj("progress").JsonLong("done")} of {t.JsonObj("progress").JsonLong("total")} · models: {string.Join(", ", t.JsonArr("models").Select(m => m.GetString()))}",
            $"Approval: {(t.JsonObj("approval").JsonBool("required") ? $"required · approved until {When(t.JsonObj("approval").JsonLong("approvedUntil"))}" : "not required (read-only, foreground)")}",
        };
        if (t.JsonObj("failure") is { ValueKind: JsonValueKind.Object } f) lines.Add($"Failure: {f.Json("code")} — {f.Json("detail")}");
        if (t.JsonObj("blocked") is { ValueKind: JsonValueKind.Object } b) lines.Add($"Blocked: {b.Json("code")} — {b.Json("detail")}");
        if (t.Json("uncertainOperation") is { } u) lines.Add($"Uncertain operation: {u} — reconcile it below; Bunny never re-runs it on its own.");
        var evidence = t.JsonArr("evidence").ToList();
        lines.Add(evidence.Count > 0 ? "Completed steps (output digests):" : "Completed steps: none");
        lines.AddRange(evidence.Select(e => $"  {e.Json("stepId")} · sha256 {e.Json("outputSha256")}"));
        var receipts = receiptsData.JsonArr("receipts").ToList();
        var chain = receiptsData.JsonObj("chain");
        lines.Add($"Receipts ({receipts.Count}) · ledger chain {(chain.ValueKind != JsonValueKind.Object ? "not available" : chain.JsonBool("ok") ? $"verified ({chain.JsonLong("entries")} entries)" : $"BROKEN at {chain.JsonLong("brokenAt")}")}:");
        lines.AddRange(receipts.Select(r => $"  {When(r.JsonLong("at"))} {r.Json("stepId")} · {r.Json("kind")} · {r.Json("event")}{(r.Json("detail") is { Length: > 0 } d ? $" — {ClipText(d, 120)}" : "")}"));
        return string.Join("\n", lines);
    }

    private string DirectTaskDetail(string id)
    {
        if (FindTask(id) is not JsonElement t) return "This task is no longer in the Host's recent task list.";
        return string.Join("\n",
            $"Task “{t.Json("title")}” — {t.Json("state")?.ToUpperInvariant()}",
            $"Served by: {t.Json("provider")} · {t.Json("model")}",
            $"Created {When(t.JsonLong("createdAt"))} · last change {When(t.JsonLong("updatedAt"))}",
            t.Json("error") is { Length: > 0 } err ? $"Error: {err}" : "");
    }

    private void UpdateHistoryButtons()
    {
        var uncertain = TaskHistoryList.SelectedItem is TaskRow { Kind: "ptask", State: "UNCERTAIN" };
        ReconcileHappenedButton.IsEnabled = ReconcileNotHappenedButton.IsEnabled = ReconcileAbandonButton.IsEnabled = uncertain;
    }

    private async void ReconcileHappened_Click(object sender, RoutedEventArgs e) => await ReconcileSelectedTask("happened", "You confirm the uncertain action did take effect; the task continues from after it.");
    private async void ReconcileNotHappened_Click(object sender, RoutedEventArgs e) => await ReconcileSelectedTask("not_happened", "You confirm the uncertain action did NOT take effect; the Host may run it again.");
    private async void ReconcileAbandon_Click(object sender, RoutedEventArgs e) => await ReconcileSelectedTask("abandon", "The task is abandoned and nothing more runs.");

    private async Task ReconcileSelectedTask(string decision, string meaning)
    {
        if (TaskHistoryList.SelectedItem is not TaskRow { Kind: "ptask", State: "UNCERTAIN" } row) return;
        if (!Confirm("Reconcile Uncertain Task", $"{row.Title}\n\n{meaning}\n\nContinue?")) return;
        await RunCommandAsync("ptask.reconcile", new { id = row.Id, decision }, "Reconcile Failed");
    }

    // ==========================================
    // LOTUS MEMORY
    // ==========================================

    private async void LotusRemember_Click(object sender, RoutedEventArgs e)
    {
        var key = LotusKeyInput.Text.Trim();
        var val = LotusValueInput.Text.Trim();
        var layer = (LotusLayerCombo.SelectedItem as ComboBoxItem)?.Content?.ToString() ?? "central";
        if (string.IsNullOrEmpty(key) || string.IsNullOrEmpty(val)) return;
        if (await RunCommandAsync("lotus.remember", new { scope = "central", layer, key, value = val, origin = "user" }, "Memory Save Failed") != null)
        {
            LotusKeyInput.Clear();
            LotusValueInput.Clear();
        }
    }

    private async void LotusRecall_Click(object sender, RoutedEventArgs e)
    {
        var query = LotusSearchInput.Text.Trim();
        if (string.IsNullOrEmpty(query)) return;
        if (await RunCommandAsync("lotus.recall", new { slot = 1, query }, "Recall Failed") is JsonElement res)
        {
            var text = res.TryGetProperty("data", out var d) ? JsonSerializer.Serialize(d, new JsonSerializerOptions { WriteIndented = true }) : "No recall data returned.";
            MessageBox.Show(this, text.Length > 4000 ? text[..4000] + "…" : text, "Lotus Recall", MessageBoxButton.OK, MessageBoxImage.Information);
        }
    }

    private async void LotusForget_Click(object sender, RoutedEventArgs e)
    {
        if (LotusMemoriesList.SelectedItem is LotusMemoryRow mem && Confirm("Forget Memory", $"Forget “{mem.Key}”?"))
            await RunCommandAsync("lotus.forget", new { id = mem.Id }, "Forget Failed");
    }

    // ==========================================
    // MODELS, DEVICES & SETTINGS
    // ==========================================

    private async void DiscoverModels_Click(object sender, RoutedEventArgs e) =>
        await RunCommandAsync("ma4.discover", new { }, "Discovery Failed");

    private async void TestModelConnection_Click(object sender, RoutedEventArgs e)
    {
        if (await RunCommandAsync("intelligence.test", new { }, "Test Failed") is not JsonElement res) return;
        var last = res.JsonObj("snapshot").JsonObj("intelligence").JsonObj("jev").JsonObj("lastTest");
        var message = last.ValueKind != JsonValueKind.Object ? "The Host reported no test result."
            : $"{(last.JsonBool("ok") ? "Connected" : "Not connected")}: {last.Json("detail")}";
        MessageBox.Show(this, message, "TypeSafe (hosted) Connection", MessageBoxButton.OK, last.JsonBool("ok") ? MessageBoxImage.Information : MessageBoxImage.Warning);
    }

    private async void GeneratePairingCode_Click(object sender, RoutedEventArgs e)
    {
        if (await RunCommandAsync("pairing.create", new { }, "Pairing Code Error") is not JsonElement res) return;
        PairingCodeDisplay.Text = res.Json("pairCode") is { Length: > 0 } code
            ? $"{code}   (one use, expires {DateTime.Now.AddMinutes(10):t})"
            : "The Host did not return a pairing code.";
    }

    private async void RevokeDevice_Click(object sender, RoutedEventArgs e)
    {
        if (PairedDevicesList.SelectedItem is not DeviceItem dev || dev.IsRevoked) return;
        if (!Confirm("Revoke Device", $"Revoke {dev.Name}? It loses access immediately and must pair again.")) return;
        await RunCommandAsync("device.revoke", new { id = dev.Id }, "Revoke Failed");
    }

    private async void AutoStopThermal_Click(object sender, RoutedEventArgs e)
    {
        if (applyingSettings || thermalWarn is not (double cpu, double gpu)) return;
        await RunCommandAsync("thermal.configure", new { cpuWarn = cpu, gpuWarn = gpu, autoStop = AutoStopThermalCheck.IsChecked == true }, "Thermal Policy Not Saved");
    }

    private async void ResumeOnStart_Click(object sender, RoutedEventArgs e)
    {
        if (applyingSettings || taskPolicy.ValueKind != JsonValueKind.Object) return;
        var policy = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(taskPolicy.GetRawText())!;
        var updated = policy.ToDictionary(kv => kv.Key, kv => (object)kv.Value);
        updated["resumeOnStart"] = ResumeOnStartCheck.IsChecked == true;
        await RunCommandAsync("ptask.policy", new { policy = updated }, "Task Policy Not Saved");
    }

    private async void MissionsEnabled_Click(object sender, RoutedEventArgs e)
    {
        if (!applyingSettings) await RunCommandAsync("mission.configure", new { enabled = MissionsEnabledCheck.IsChecked == true }, "Mission Setting Not Saved");
    }

    private bool syncingEdge;

    private void SyncNotchEdgeCombo(string edge)
    {
        syncingEdge = true;
        SettingsNotchEdgeCombo.SelectedItem = SettingsNotchEdgeCombo.Items.OfType<ComboBoxItem>().FirstOrDefault(i => (string)i.Content == edge);
        syncingEdge = false;
    }

    private void NotchEdgeCombo_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (!syncingEdge && notchWindow != null && SettingsNotchEdgeCombo.SelectedItem is ComboBoxItem item)
            notchWindow.ApplyEdgePlacement(item.Content.ToString() ?? "Top");
    }

    // ==========================================
    // BUNNY SKYDRIVE (LOCAL-FIRST PRIVATE CLOUD)
    // ==========================================

    private void ApplySkyDriveSummary(JsonElement root)
    {
        var sd = root.JsonObj("skydrive");
        if (sd.ValueKind != JsonValueKind.Object) return;
        var rootDir = sd.Json("root") ?? "~/BunnySkyDrive";
        var files = sd.JsonLong("fileCount");
        var folders = sd.JsonLong("folderCount");
        var bytes = sd.JsonLong("totalBytes");
        var versions = sd.JsonLong("versionCount");
        var trash = sd.JsonLong("trashCount");
        var cursor = sd.Json("syncCursor") ?? "";
        SkyDriveSummaryText.Text = $"{rootDir} · {files} files · {folders} folders · {bytes / 1024.0:0.#} KB · {versions} versions · sync {cursor}";
        SkyDriveTrashButton.Content = skyDriveShowTrash ? "Browse Vault" : $"Trash ({trash})";
    }

    private async Task LoadSkyDriveAsync(string path)
    {
        skyDriveCurrentPath = path;
        SkyDriveUpButton.IsEnabled = !skyDriveShowTrash && !string.IsNullOrEmpty(path);
        SkyDriveTrashActions.Visibility = skyDriveShowTrash ? Visibility.Visible : Visibility.Collapsed;
        skyDriveListRows.Clear();

        if (skyDriveShowTrash)
        {
            SkyDriveBreadcrumbText.Text = "Trash";
            if (await RunCommandAsync("skydrive.trash.list", new { }, "SkyDrive Trash Error") is not JsonElement res) return;
            var items = res.JsonObj("data").JsonArr("items").ToList();
            skyDriveListRows.AddRange(items);
            SkyDriveEntriesList.ItemsSource = items.Select(i => $"🗑 {i.Json("originalPath")} ({i.Json("kind")})").ToList();
            return;
        }

        SkyDriveBreadcrumbText.Text = string.IsNullOrEmpty(path) ? "/" : $"/{path}";
        if (await RunCommandAsync("skydrive.list", new { path }, "SkyDrive List Error") is not JsonElement listRes) return;
        var entries = listRes.JsonObj("data").JsonArr("entries").ToList();
        skyDriveListRows.AddRange(entries);
        SkyDriveEntriesList.ItemsSource = entries.Select(e =>
            e.Json("kind") == "folder" ? $"📁 {e.Json("name")}" : $"📄 {e.Json("name")}  ({e.JsonLong("size")} B · v{e.JsonLong("versionCount") + 1})").ToList();
    }

    private async Task OpenSkyDriveFileAsync(string path)
    {
        if (await RunCommandAsync("skydrive.read", new { path }, "SkyDrive Read Error") is not JsonElement res) return;
        var d = res.JsonObj("data");
        skyDriveSelectedFile = path;
        skyDriveSelectedSha = d.Json("sha256") ?? "";
        var enc = d.Json("encoding") ?? "utf8";
        SkyDriveSelectedPathText.Text = $"/{path}  (sha256: {skyDriveSelectedSha[..Math.Min(12, skyDriveSelectedSha.Length)]})";
        SkyDriveContentBox.Text = enc == "utf8" ? (d.Json("content") ?? "") : $"[Binary file · {d.JsonLong("size")} bytes · click Export… to save locally]";
        SkyDriveContentBox.IsReadOnly = enc != "utf8";
        SkyDriveSaveButton.IsEnabled = enc == "utf8";
        SkyDriveShareButton.IsEnabled = SkyDriveExportButton.IsEnabled = SkyDriveDeleteButton.IsEnabled = true;

        skyDriveVersionRows.Clear();
        if (await RunCommandAsync("skydrive.versions", new { path }, "SkyDrive Versions Error") is JsonElement vRes)
        {
            var vers = vRes.JsonObj("data").JsonArr("versions").ToList();
            skyDriveVersionRows.AddRange(vers);
            SkyDriveVersionsList.ItemsSource = vers.Select(v => $"{v.Json("sha256")?[..Math.Min(12, v.Json("sha256")?.Length ?? 0)]} · {v.JsonLong("size")} B · {v.Json("actor")}").ToList();
            SkyDriveRestoreVersionButton.IsEnabled = vers.Count > 0;
        }
    }

    private async void SkyDriveRefresh_Click(object sender, RoutedEventArgs e) => await LoadSkyDriveAsync(skyDriveCurrentPath);

    private async void SkyDriveUp_Click(object sender, RoutedEventArgs e)
    {
        var idx = skyDriveCurrentPath.LastIndexOf('/');
        await LoadSkyDriveAsync(idx > 0 ? skyDriveCurrentPath[..idx] : "");
    }

    private async void SkyDriveToggleTrash_Click(object sender, RoutedEventArgs e)
    {
        skyDriveShowTrash = !skyDriveShowTrash;
        await LoadSkyDriveAsync(skyDriveCurrentPath);
    }

    private async void SkyDriveEntriesList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (skyDriveShowTrash) return;
        var idx = SkyDriveEntriesList.SelectedIndex;
        if (idx < 0 || idx >= skyDriveListRows.Count) return;
        var row = skyDriveListRows[idx];
        if (row.Json("kind") == "file" && row.Json("path") is { Length: > 0 } p)
            await OpenSkyDriveFileAsync(p);
    }

    private async void SkyDriveEntriesList_DoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (skyDriveShowTrash) return;
        var idx = SkyDriveEntriesList.SelectedIndex;
        if (idx < 0 || idx >= skyDriveListRows.Count) return;
        var row = skyDriveListRows[idx];
        if (row.Json("kind") == "folder" && row.Json("path") is { Length: > 0 } p)
            await LoadSkyDriveAsync(p);
    }

    private async void SkyDriveSearch_Click(object sender, RoutedEventArgs e)
    {
        var query = SkyDriveSearchInput.Text.Trim();
        if (string.IsNullOrEmpty(query)) { await LoadSkyDriveAsync(skyDriveCurrentPath); return; }
        skyDriveShowTrash = false;
        SkyDriveTrashActions.Visibility = Visibility.Collapsed;
        if (await RunCommandAsync("skydrive.search", new { query }, "SkyDrive Search Error") is not JsonElement res) return;
        var hits = res.JsonObj("data").JsonArr("hits").ToList();
        skyDriveListRows.Clear();
        skyDriveListRows.AddRange(hits);
        SkyDriveBreadcrumbText.Text = $"Search: {query} ({hits.Count})";
        SkyDriveEntriesList.ItemsSource = hits.Select(h => $"{(h.Json("kind") == "folder" ? "📁" : "📄")} {h.Json("path")}").ToList();
    }

    private async void SkyDriveMkdir_Click(object sender, RoutedEventArgs e)
    {
        var name = SkyDriveNewNameInput.Text.Trim();
        if (string.IsNullOrEmpty(name)) return;
        var path = string.IsNullOrEmpty(skyDriveCurrentPath) ? name : $"{skyDriveCurrentPath}/{name}";
        if (await RunCommandAsync("skydrive.mkdir", new { path }, "Create Folder Failed") is not null)
        {
            SkyDriveNewNameInput.Clear();
            await LoadSkyDriveAsync(skyDriveCurrentPath);
        }
    }

    private async void SkyDriveNewNote_Click(object sender, RoutedEventArgs e)
    {
        var name = SkyDriveNewNameInput.Text.Trim();
        if (string.IsNullOrEmpty(name)) return;
        if (!name.Contains('.')) name += ".md";
        var path = string.IsNullOrEmpty(skyDriveCurrentPath) ? name : $"{skyDriveCurrentPath}/{name}";
        if (await RunCommandAsync("skydrive.write", new { path, content = $"# {name}\n\n", encoding = "utf8" }, "Create Note Failed") is not null)
        {
            SkyDriveNewNameInput.Clear();
            await LoadSkyDriveAsync(skyDriveCurrentPath);
            await OpenSkyDriveFileAsync(path);
        }
    }

    private async void SkyDriveUpload_Click(object sender, RoutedEventArgs e)
    {
        var dlg = new Microsoft.Win32.OpenFileDialog { Title = "Upload file to Bunny SkyDrive" };
        if (dlg.ShowDialog(this) != true) return;
        var bytes = File.ReadAllBytes(dlg.FileName);
        var path = string.IsNullOrEmpty(skyDriveCurrentPath) ? Path.GetFileName(dlg.FileName) : $"{skyDriveCurrentPath}/{Path.GetFileName(dlg.FileName)}";
        if (await RunCommandAsync("skydrive.write", new { path, content = Convert.ToBase64String(bytes), encoding = "base64" }, "Upload Failed") is not null)
            await LoadSkyDriveAsync(skyDriveCurrentPath);
    }

    private async void SkyDriveSave_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(skyDriveSelectedFile)) return;
        if (await RunCommandAsync("skydrive.write", new { path = skyDriveSelectedFile, content = SkyDriveContentBox.Text, encoding = "utf8", expectedSha256 = skyDriveSelectedSha }, "Save Failed") is not null)
        {
            await OpenSkyDriveFileAsync(skyDriveSelectedFile);
            await LoadSkyDriveAsync(skyDriveCurrentPath);
        }
    }

    private async void SkyDriveShare_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(skyDriveSelectedFile)) return;
        if (await RunCommandAsync("skydrive.share.create", new { path = skyDriveSelectedFile, ttlMinutes = 60 }, "Share Failed") is not JsonElement res) return;
        var tok = res.JsonObj("data").JsonObj("share").Json("token") ?? "";
        if (tok.Length > 0)
        {
            Clipboard.SetText(tok);
            MessageBox.Show(this, $"Temporary 60-minute share token copied to clipboard:\n\n{tok}", "Bunny SkyDrive Share", MessageBoxButton.OK, MessageBoxImage.Information);
        }
    }

    private async void SkyDriveExport_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(skyDriveSelectedFile)) return;
        if (await RunCommandAsync("skydrive.read", new { path = skyDriveSelectedFile, encoding = "base64" }, "Export Failed") is not JsonElement res) return;
        var b64 = res.JsonObj("data").Json("content") ?? "";
        var dlg = new Microsoft.Win32.SaveFileDialog { FileName = Path.GetFileName(skyDriveSelectedFile), OverwritePrompt = true };
        if (dlg.ShowDialog(this) == true) File.WriteAllBytes(dlg.FileName, Convert.FromBase64String(b64));
    }

    private async void SkyDriveDelete_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(skyDriveSelectedFile)) return;
        if (await RunCommandAsync("skydrive.delete", new { path = skyDriveSelectedFile }, "Trash Failed") is not null)
        {
            skyDriveSelectedFile = "";
            skyDriveSelectedSha = "";
            SkyDriveSelectedPathText.Text = "Select a file to inspect or edit";
            SkyDriveContentBox.Clear();
            SkyDriveVersionsList.ItemsSource = null;
            SkyDriveSaveButton.IsEnabled = SkyDriveShareButton.IsEnabled = SkyDriveExportButton.IsEnabled = SkyDriveDeleteButton.IsEnabled = SkyDriveRestoreVersionButton.IsEnabled = false;
            await LoadSkyDriveAsync(skyDriveCurrentPath);
        }
    }

    private async void SkyDriveRestoreVersion_Click(object sender, RoutedEventArgs e)
    {
        var idx = SkyDriveVersionsList.SelectedIndex;
        if (string.IsNullOrEmpty(skyDriveSelectedFile) || idx < 0 || idx >= skyDriveVersionRows.Count) return;
        var vid = skyDriveVersionRows[idx].Json("id") ?? "";
        if (await RunCommandAsync("skydrive.restoreVersion", new { path = skyDriveSelectedFile, versionId = vid }, "Restore Version Failed") is not null)
            await OpenSkyDriveFileAsync(skyDriveSelectedFile);
    }

    private async void SkyDriveTrashRestore_Click(object sender, RoutedEventArgs e)
    {
        var idx = SkyDriveEntriesList.SelectedIndex;
        if (!skyDriveShowTrash || idx < 0 || idx >= skyDriveListRows.Count) return;
        var tid = skyDriveListRows[idx].Json("id") ?? "";
        if (await RunCommandAsync("skydrive.trash.restore", new { trashId = tid }, "Restore Failed") is not null)
            await LoadSkyDriveAsync(skyDriveCurrentPath);
    }

    private async void SkyDriveTrashPurge_Click(object sender, RoutedEventArgs e)
    {
        if (!Confirm("Empty SkyDrive Trash", "Permanently delete all items in SkyDrive Trash? This cannot be undone.")) return;
        if (await RunCommandAsync("skydrive.trash.purge", new { }, "Purge Failed") is not null)
            await LoadSkyDriveAsync(skyDriveCurrentPath);
    }

    // ==========================================
    // BUNNY SKYDIVE (MULTI-ALTITUDE SWARM MODE)
    // ==========================================

    private void ApplySkyDive(JsonElement root)
    {
        var sd = root.JsonObj("skydive");
        if (sd.ValueKind != JsonValueKind.Object) return;
        var dives = sd.JsonArr("dives").ToList();
        skyDiveRows.Clear();
        skyDiveRows.AddRange(dives);
        var prev = selectedSkyDiveId;
        SkyDiveList.ItemsSource = dives.Select(d =>
            $"🪂 {d.Json("topic")}  [{d.JsonLong("altitude")} ft · {d.Json("status")?.ToUpperInvariant()}]").ToList();
        var idx = dives.FindIndex(d => d.Json("id") == prev);
        if (idx >= 0) SkyDiveList.SelectedIndex = idx;
    }

    private async void SkyDiveLaunch_Click(object sender, RoutedEventArgs e)
    {
        var topic = SkyDiveTopicInput.Text.Trim();
        if (string.IsNullOrEmpty(topic)) return;
        var preset = (SkyDivePresetCombo.SelectedItem as ComboBoxItem)?.Content?.ToString() ?? "research";
        var custom = SkyDiveCustomTracksInput.Text
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToArray();
        object payload = custom.Length > 0
            ? new { topic, preset, customTracks = custom, localOnly = LocalOnlyCheck.IsChecked == true, saveToSkyDrive = true }
            : new { topic, preset, localOnly = LocalOnlyCheck.IsChecked == true, saveToSkyDrive = true };
        if (await RunCommandAsync("skydive.start", payload, "SkyDive Failed") is JsonElement res)
        {
            SkyDiveTopicInput.Clear();
            SkyDiveCustomTracksInput.Clear();
            var id = res.JsonObj("data").JsonObj("dive").Json("id") ?? "";
            if (!string.IsNullOrEmpty(id)) await LoadSkyDiveDetailAsync(id);
        }
    }

    private async void SkyDiveList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        var idx = SkyDiveList.SelectedIndex;
        if (idx < 0 || idx >= skyDiveRows.Count) return;
        var id = skyDiveRows[idx].Json("id") ?? "";
        if (!string.IsNullOrEmpty(id)) await LoadSkyDiveDetailAsync(id);
    }

    private async Task LoadSkyDiveDetailAsync(string id)
    {
        selectedSkyDiveId = id;
        if (await RunCommandAsync("skydive.get", new { id }, "SkyDive Fetch Failed") is not JsonElement res) return;
        var d = res.JsonObj("data").JsonObj("dive");
        if (d.ValueKind != JsonValueKind.Object) return;
        var status = d.Json("status") ?? "";
        SkyDiveAbortButton.IsEnabled = status == "running";
        SkyDiveDetailHeader.Text = $"{d.Json("topic")}  —  {d.JsonLong("altitude")} ft · {status.ToUpperInvariant()}";

        var lines = new List<string>
        {
            "=== 30,000 ft — HORIZON SCAN ===",
            d.JsonObj("horizon").Json("output") ?? "(pending)",
            "",
            "=== 15,000 ft — FREEFALL SPECIALIST TRACKS ===",
        };
        foreach (var tr in d.JsonArr("tracks"))
        {
            lines.Add($"[{tr.Json("name")} · {tr.Json("state")}]");
            lines.Add(tr.Json("output") ?? tr.Json("error") ?? "(pending)");
            lines.Add("");
        }
        lines.Add("=== 5,000 ft — CANOPY CROSS-CHECK ===");
        lines.Add(d.JsonObj("canopy").Json("output") ?? "(pending)");
        lines.Add("");
        lines.Add("=== 0 ft — TOUCHDOWN BRIEFING ===");
        lines.Add(d.JsonObj("touchdown").Json("output") ?? "(pending)");
        if (d.Json("savedSkyDrivePath") is { Length: > 0 } saved)
        {
            lines.Add("");
            lines.Add($"Archived in SkyDrive: /{saved}");
        }
        SkyDiveDetailBox.Text = string.Join("\n", lines);
    }

    private async void SkyDiveAbort_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(selectedSkyDiveId)) return;
        await RunCommandAsync("skydive.cancel", new { id = selectedSkyDiveId }, "Abort Failed");
        await LoadSkyDiveDetailAsync(selectedSkyDiveId);
    }

    private static double ReadDouble(JsonElement obj, string name) =>
        obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetDouble(out var d) ? d : 0.0;

    private async void LiveSkydiveStep_Click(object sender, RoutedEventArgs e)
    {
        var instruction = LiveSkydiveInstructionInput.Text.Trim();
        if (string.IsNullOrEmpty(instruction)) return;
        var mode = (LiveSkydiveModeCombo.SelectedItem as ComboBoxItem)?.Content?.ToString() ?? "guide";
        LiveSkydiveStepButton.IsEnabled = false;
        LiveSkydiveStatusText.Text = "Capturing screen & analyzing locally…";
        try
        {
            var captured = await Task.Run(() => CaptureWindowsScreenJpegBase64());
            if (string.IsNullOrEmpty(captured.base64))
            {
                LiveSkydiveStatusText.Text = "Screen capture failed";
                return;
            }
            var res = await RunCommandAsync("live_skydive.step", new
            {
                instruction,
                mode,
                tempo = "balanced",
                frameBase64 = captured.base64,
                screenWidth = captured.width,
                screenHeight = captured.height,
                frontmostApp = "Windows Desktop",
                windowTitle = "",
                localOnly = LocalOnlyCheck.IsChecked == true,
            }, "Live Skydive Failed");
            if (res is not JsonElement r) return;
            var result = r.JsonObj("data").JsonObj("result");
            var status = result.Json("status") ?? "ok";
            var narration = result.Json("narration") ?? "";
            var model = result.Json("model") ?? "local";
            var durMs = result.JsonLong("durationMs");
            LiveSkydiveStatusText.Text = $"{status.ToUpperInvariant()} · {model} · {durMs}ms";
            SkyDiveDetailHeader.Text = $"👁️ Live Skydive ({mode.ToUpperInvariant()}) — {status.ToUpperInvariant()}";

            var lines = new List<string>
            {
                $"Instruction: {instruction}",
                $"Status: {status} ({model}, {durMs} ms)",
                "",
                "=== NARRATION ===",
                narration,
            };
            var anns = result.JsonArr("annotations").ToList();
            if (anns.Count > 0)
            {
                lines.Add("");
                lines.Add("=== GUIDE ANNOTATIONS ===");
                foreach (var a in anns)
                {
                    lines.Add($"• [{a.Json("kind")}] ({ReadDouble(a, "x"):0.00}, {ReadDouble(a, "y"):0.00}) {a.Json("label")}");
                }
            }
            var action = result.JsonObj("proposedAction");
            if (action.ValueKind == JsonValueKind.Object)
            {
                lines.Add("");
                lines.Add("=== PROPOSED ACTION ===");
                lines.Add($"Kind: {action.Json("kind")} · Risk: {action.Json("risk")} · Confirm Required: {action.JsonBool("requiresConfirmation")}");
                lines.Add($"Target: ({ReadDouble(action, "x"):0.00}, {ReadDouble(action, "y"):0.00}) · Reason: {action.Json("reason")}");
            }
            SkyDiveDetailBox.Text = string.Join("\n", lines);
        }
        finally
        {
            LiveSkydiveStepButton.IsEnabled = true;
        }
    }

    private async void LiveSkydiveStop_Click(object sender, RoutedEventArgs e)
    {
        await RunCommandAsync("live_skydive.stop", new { reason = "user_stop" }, "Live Skydive Stop Failed");
        LiveSkydiveStatusText.Text = "Stopped";
    }

    private static (string base64, int width, int height) CaptureWindowsScreenJpegBase64()
    {
        try
        {
            const string script = """
                Add-Type -AssemblyName System.Windows.Forms,System.Drawing
                $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
                $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
                $g = [System.Drawing.Graphics]::FromImage($bmp)
                $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
                $g.Dispose()
                $scale = if ($b.Width -gt 1280) { 1280.0 / $b.Width } else { 1.0 }
                $nw = [int]($b.Width * $scale); $nh = [int]($b.Height * $scale)
                $out = New-Object System.Drawing.Bitmap $nw, $nh
                $g2 = [System.Drawing.Graphics]::FromImage($out)
                $g2.DrawImage($bmp, 0, 0, $nw, $nh)
                $g2.Dispose(); $bmp.Dispose()
                $ms = New-Object System.IO.MemoryStream
                $out.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
                $out.Dispose()
                Write-Output ("$($b.Width)x$($b.Height):" + [Convert]::ToBase64String($ms.ToArray()))
                """;
            var psi = new System.Diagnostics.ProcessStartInfo("powershell.exe", $"-NoProfile -NonInteractive -Command \"{script.Replace("\"", "\\\"")}\"")
            {
                RedirectStandardOutput = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            using var proc = System.Diagnostics.Process.Start(psi);
            if (proc == null) return ("", 0, 0);
            var stdout = proc.StandardOutput.ReadToEnd().Trim();
            proc.WaitForExit(8000);
            var sep = stdout.IndexOf(':');
            if (sep <= 0) return ("", 0, 0);
            var dims = stdout[..sep].Split('x');
            var w = dims.Length == 2 && int.TryParse(dims[0], out var pw) ? pw : 1920;
            var h = dims.Length == 2 && int.TryParse(dims[1], out var ph) ? ph : 1080;
            return (stdout[(sep + 1)..], w, h);
        }
        catch
        {
            return ("", 0, 0);
        }
    }

    // ==========================================
    // NVIDIA-LABS NOCA (OPEN COMPUTER AGENT)
    // ==========================================

    private void ApplyNoca(JsonElement root)
    {
        nocaRows.Clear();
        var items = new List<string>();
        foreach (var r in root.JsonObj("noca").JsonArr("runs"))
        {
            nocaRows.Add(r);
            var st = (r.Json("status") ?? "planned").ToUpperInvariant();
            var done = r.JsonLong("completedSteps");
            var total = r.JsonLong("stepCount");
            var ev = r.JsonLong("evidenceCount");
            items.Add($"[{st}] {r.Json("goal")} ({done}/{total} steps · {ev} ev)");
        }
        var keep = nocaRows.FindIndex(r => r.Json("id") == selectedNocaRunId);
        NocaRunsList.ItemsSource = items;
        if (keep >= 0) NocaRunsList.SelectedIndex = keep;
    }

    private string? SelectedNocaProjectId()
    {
        var name = NocaProjectCombo.SelectedItem as string;
        if (string.IsNullOrWhiteSpace(name) || name == "SkyDrive Root") return null;
        return registeredProjects.FirstOrDefault(p => p.Name == name)?.Id;
    }

    private async void NocaPlan_Click(object sender, RoutedEventArgs e)
    {
        var goal = NocaGoalInput.Text.Trim();
        if (string.IsNullOrEmpty(goal)) return;
        var profiles = new List<string>();
        if (NocaProfileTerminal.IsChecked == true) profiles.Add("terminal_use");
        if (NocaProfileComputer.IsChecked == true) profiles.Add("computer_use");
        if (NocaProfileBrowser.IsChecked == true) profiles.Add("browser_use");
        if (profiles.Count == 0) profiles.Add("terminal_use");
        var reqs = NocaRequirementsInput.Text
            .Split(new[] { '\n', ';' }, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToArray();

        NocaPlanButton.IsEnabled = false;
        try
        {
            var payload = new Dictionary<string, object?>
            {
                ["goal"] = goal,
                ["profiles"] = profiles,
                ["requirements"] = reqs,
            };
            if (SelectedNocaProjectId() is { } pid) payload["projectId"] = pid;
            if (await RunCommandAsync("noca.plan", payload, "NOCA Plan Failed") is JsonElement res)
            {
                NocaGoalInput.Clear();
                NocaRequirementsInput.Clear();
                var run = res.JsonObj("data").JsonObj("run");
                RenderNocaRunDetail(run);
                await RefreshAllStateAsync(force: true);
            }
        }
        finally { NocaPlanButton.IsEnabled = true; }
    }

    private async void NocaRunsList_SelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        var idx = NocaRunsList.SelectedIndex;
        if (idx < 0 || idx >= nocaRows.Count) return;
        var id = nocaRows[idx].Json("id") ?? "";
        if (!string.IsNullOrEmpty(id)) await LoadNocaDetailAsync(id);
    }

    private async Task LoadNocaDetailAsync(string id)
    {
        selectedNocaRunId = id;
        if (await RunCommandAsync("noca.get", new { id }, "NOCA Fetch Failed") is not JsonElement res) return;
        RenderNocaRunDetail(res.JsonObj("data").JsonObj("run"));
    }

    private void RenderNocaRunDetail(JsonElement run)
    {
        if (run.ValueKind != JsonValueKind.Object) return;
        selectedNocaRunId = run.Json("id") ?? "";
        var status = run.Json("status") ?? "planned";
        var pending = run.JsonObj("pendingCall");
        var hasPending = pending.ValueKind == JsonValueKind.Object && !string.IsNullOrEmpty(pending.Json("callId"));

        pendingNocaCallId = hasPending ? (pending.Json("callId") ?? "") : "";
        pendingNocaCallDigest = hasPending ? (pending.Json("callDigest") ?? "") : "";

        NocaDetailHeader.Text = $"{run.Json("goal")}  —  {status.ToUpperInvariant()} ({selectedNocaRunId})";
        NocaStepButton.IsEnabled = !hasPending && status != "uncertain" && status != "stopped";
        NocaAssessButton.IsEnabled = !string.IsNullOrEmpty(selectedNocaRunId);
        NocaReconcileButton.IsEnabled = !string.IsNullOrEmpty(selectedNocaRunId);
        NocaStopButton.IsEnabled = status is not ("stopped" or "completed");

        if (hasPending)
        {
            var digest = pendingNocaCallDigest;
            var digestPreview = digest.Length > 20 ? digest[..20] + "…" : digest;
            NocaApprovalText.Text = $"EXACT-CALL APPROVAL ({pending.Json("risk")?.ToUpperInvariant()}): {pending.Json("profile")} · {pending.Json("action")}\nstate_id: {pending.Json("stateId")} · callDigest: {digestPreview}\nargs: {pending.JsonObj("args").GetRawText()}";
            NocaApprovalBar.Visibility = Visibility.Visible;
        }
        else
        {
            NocaApprovalBar.Visibility = Visibility.Collapsed;
        }

        var lines = new List<string>();
        if (run.Json("lastError") is { Length: > 0 } err)
        {
            lines.Add($"NOTE: {err}");
            lines.Add("");
        }

        lines.Add("=== OBSERVATIONS (state_id) ===");
        var obsMap = run.JsonObj("latestObservationByProfile");
        if (obsMap.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in obsMap.EnumerateObject())
            {
                lines.Add($"• {prop.Name}: {prop.Value.Json("stateId")} — {prop.Value.Json("summary")} ({prop.Value.JsonArr("nodes").Count()} nodes)");
            }
        }
        lines.Add("");
        lines.Add("=== PLAN STEPS ===");
        foreach (var s in run.JsonArr("steps"))
        {
            var ro = s.JsonBool("readOnly") ? "READ" : "MUTATING";
            lines.Add($"{s.JsonLong("index") + 1}. [{ro}] [{s.Json("profile")}] [{s.Json("state")?.ToUpperInvariant()}] {s.Json("title")} ({s.Json("action")})");
            if (s.Json("output") is { Length: > 0 } output) lines.Add($"   -> {(output.Length > 220 ? output[..220] + "…" : output)}");
            if (s.Json("error") is { Length: > 0 } serr) lines.Add($"   ! {serr}");
        }
        var assessment = run.JsonObj("assessment");
        if (assessment.ValueKind == JsonValueKind.Object)
        {
            lines.Add("");
            lines.Add($"=== ASSESSOR VERDICT: {(assessment.Json("verdict") ?? "").ToUpperInvariant()} ===");
            lines.Add(assessment.Json("summary") ?? "");
            foreach (var req in assessment.JsonArr("requirements"))
            {
                var cites = string.Join(", ", req.JsonArr("evidenceIds").Select(x => x.GetString()));
                lines.Add($"• [{req.Json("status")}] {req.Json("text")}  (evidence: {(string.IsNullOrEmpty(cites) ? "none" : cites)})");
            }
        }
        lines.Add("");
        lines.Add($"=== EVIDENCE LOG ({run.JsonArr("evidence").Count()}) ===");
        foreach (var ev in run.JsonArr("evidence").TakeLast(12).Reverse())
        {
            var sha = ev.Json("sha256") ?? "";
            lines.Add($"• {ev.Json("id")} [{ev.Json("kind")}] {ev.Json("summary")} ({(sha.Length > 10 ? sha[..10] : sha)})");
        }
        NocaDetailBox.Text = string.Join("\n", lines);
    }

    private async void NocaStep_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(selectedNocaRunId)) return;
        if (await RunCommandAsync("noca.step", new { id = selectedNocaRunId }, "NOCA Step Failed") is JsonElement res)
        {
            RenderNocaRunDetail(res.JsonObj("data").JsonObj("run"));
            await RefreshAllStateAsync(force: true);
        }
    }

    private async void NocaApprove_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(selectedNocaRunId) || string.IsNullOrEmpty(pendingNocaCallId)) return;
        if (await RunCommandAsync("noca.approve", new { id = selectedNocaRunId, callId = pendingNocaCallId, callDigest = pendingNocaCallDigest }, "NOCA Approval Refused") is JsonElement res)
        {
            RenderNocaRunDetail(res.JsonObj("data").JsonObj("run"));
            await RefreshAllStateAsync(force: true);
        }
        else
        {
            await LoadNocaDetailAsync(selectedNocaRunId);
        }
    }

    private async void NocaDeny_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(selectedNocaRunId) || string.IsNullOrEmpty(pendingNocaCallId)) return;
        if (await RunCommandAsync("noca.deny", new { id = selectedNocaRunId, callId = pendingNocaCallId, reason = "Denied in Windows NOCA screen" }, "NOCA Deny Failed") is JsonElement res)
        {
            RenderNocaRunDetail(res.JsonObj("data").JsonObj("run"));
            await RefreshAllStateAsync(force: true);
        }
    }

    private async void NocaReconcile_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(selectedNocaRunId)) return;
        if (await RunCommandAsync("noca.reconcile", new { id = selectedNocaRunId }, "NOCA Reconcile Failed") is JsonElement res)
        {
            RenderNocaRunDetail(res.JsonObj("data").JsonObj("run"));
            await RefreshAllStateAsync(force: true);
        }
    }

    private async void NocaAssess_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(selectedNocaRunId)) return;
        if (await RunCommandAsync("noca.assess", new { id = selectedNocaRunId }, "NOCA Assess Failed") is JsonElement res)
        {
            RenderNocaRunDetail(res.JsonObj("data").JsonObj("run"));
            await RefreshAllStateAsync(force: true);
        }
    }

    private async void NocaStop_Click(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrEmpty(selectedNocaRunId)) return;
        if (await RunCommandAsync("noca.stop", new { id = selectedNocaRunId, reason = "Stopped by operator" }, "NOCA Stop Failed") is JsonElement res)
        {
            RenderNocaRunDetail(res.JsonObj("data").JsonObj("run"));
            await RefreshAllStateAsync(force: true);
        }
    }
}
