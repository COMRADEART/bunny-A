using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using BunnyA.Services;

namespace BunnyA;

/// <summary>
/// The Security page: three agents attack a copy of one of the owner's projects, one repairs the copy. The Host does the
/// work; this page shows it and sends the owner's decisions. Nothing can be applied before the changes were on screen.
/// </summary>
public partial class MainWindow
{
    private List<JsonElement> securityRuns = new();
    private string? securitySelectedId;
    private bool securityBinding;
    private readonly Dictionary<string, string> securityChanges = new();
    private readonly Dictionary<string, List<string>> securityConflicts = new();

    private void ApplySecurity(JsonElement root)
    {
        securityRuns = SecurityView.Runs(root);
        securityBinding = true;
        try
        {
            BindRows(SecurityProjectCombo, SecurityView.Projects(root), (SecurityProjectCombo.SelectedItem as SecurityRow)?.Id);
            BindRows(SecurityRunsList, SecurityView.RunRows(securityRuns), SecurityView.Shown(securityRuns, securitySelectedId)?.Json("id"));
        }
        finally { securityBinding = false; }
        RenderSecurity();
    }

    /// <summary>Leaves an unchanged list alone, so a refresh never closes an open list or moves the focus.</summary>
    private static void BindRows(System.Windows.Controls.Primitives.Selector list, List<SecurityRow> rows, string? selected)
    {
        if (list.ItemsSource is not List<SecurityRow> shown || !shown.SequenceEqual(rows)) list.ItemsSource = rows;
        var item = ((List<SecurityRow>)list.ItemsSource).FirstOrDefault(row => row.Id == selected);
        if (!Equals(list.SelectedItem, item)) list.SelectedItem = item;
    }

    private void RenderSecurity()
    {
        var shown = SecurityView.Shown(securityRuns, securitySelectedId);
        SecurityStartButton.IsEnabled = SecurityProjectCombo.SelectedItem is SecurityRow;
        if (shown is not { } run)
        {
            SecurityActivityText.Text = "No rounds yet. Pick a project to start one.";
            SecurityHeadlineText.Text = "";
            SetText(SecurityReportBox, "");
            SetText(SecurityChangesBox, "");
            foreach (var button in SecurityButtons.Children.OfType<Button>()) button.Visibility = Visibility.Collapsed;
            return;
        }
        var id = run.Json("id")!;
        var changes = securityChanges.GetValueOrDefault(id);
        var conflicts = securityConflicts.GetValueOrDefault(id) ?? new List<string>();
        var decision = SecurityView.Decide(run, changes != null, conflicts);
        SecurityActivityText.Text = run.Json("activity") ?? "";
        SecurityHeadlineText.Text = SecurityView.Headline(run);
        SetText(SecurityReportBox, SecurityView.Report(run, decision, conflicts));
        SetText(SecurityChangesBox, decision.Show ? changes ?? "Choose Show changes to see every line that would change." : "");

        static Visibility When(bool on) => on ? Visibility.Visible : Visibility.Collapsed;
        SecurityContinueButton.Visibility = When(decision.Continue);
        SecurityStopButton.Visibility = When(decision.Stop);
        SecurityShowButton.Visibility = When(decision.Show);
        SecurityApplyButton.Visibility = When(decision.Show && !decision.LeaveOut);
        SecurityApplyButton.IsEnabled = decision.Apply;
        SecurityApplyButton.ToolTip = decision.Apply ? "Writes these changes into your project" : "Look at the changes first";
        SecurityLeaveOutButton.Visibility = When(decision.LeaveOut);
        SecurityKeepButton.Visibility = When(decision.Keep);
        SecurityUndoButton.Visibility = When(decision.Undo);
    }

    /// <summary>Writes only a real change: a refresh must not throw the reader back to the top.</summary>
    private static void SetText(TextBox box, string text)
    {
        if (box.Text != text) box.Text = text;
    }

    private string? SecurityShownId() => SecurityView.Shown(securityRuns, securitySelectedId)?.Json("id");

    private void SecurityProject_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (!securityBinding) RenderSecurity();
    }

    private void SecurityRuns_Changed(object sender, SelectionChangedEventArgs e)
    {
        if (securityBinding || SecurityRunsList.SelectedItem is not SecurityRow row) return;
        securitySelectedId = row.Id;
        RenderSecurity();
    }

    private async void SecurityStart_Click(object sender, RoutedEventArgs e)
    {
        if (SecurityProjectCombo.SelectedItem is not SecurityRow project) return;
        var reply = await RunCommandAsync("securityround.start", new { projectId = project.Id }, "Security round not started");
        if (reply?.JsonObj("data").JsonObj("run").Json("id") is not { } id) return;
        securitySelectedId = id;
        if (lastRoot.ValueKind == JsonValueKind.Object) ApplySecurity(lastRoot);
    }

    /// <summary>Stop, Continue, Keep and Undo need only the round; the button's Tag names the command.</summary>
    private async void SecurityCommand_Click(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: string action } && SecurityShownId() is { } id)
            await RunCommandAsync(action, new { id }, "Security round");
    }

    private async void SecurityShow_Click(object sender, RoutedEventArgs e)
    {
        if (SecurityShownId() is not { } id) return;
        var reply = await RunCommandAsync("securityround.report", new { id }, "Changes not shown");
        if (reply is not { } answer || SecurityView.ChangesFrom(answer) is not { } changes) return;
        securityChanges[id] = changes;
        RenderSecurity();
    }

    private async void SecurityApply_Click(object sender, RoutedEventArgs e) => await ApplySecurityFixesAsync(leaveOut: false);
    private async void SecurityLeaveOut_Click(object sender, RoutedEventArgs e) => await ApplySecurityFixesAsync(leaveOut: true);

    private async Task ApplySecurityFixesAsync(bool leaveOut)
    {
        if (SecurityShownId() is not { } id || !securityChanges.ContainsKey(id)) return;
        var reply = await RunCommandAsync("securityround.apply", new { id, leaveOut }, "Fixes not applied");
        if (reply is not { } answer) return;
        securityConflicts[id] = SecurityView.ConflictsFrom(answer);
        RenderSecurity();
    }
}
