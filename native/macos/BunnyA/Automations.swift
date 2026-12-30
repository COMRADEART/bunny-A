import SwiftUI

/// Automations: typed in the chat, shown there as a card, and listed under Tasks. The Host understands the sentence, keeps
/// the automations and runs them; nothing exists there before the owner taps Start it.

/// What the owner typed, as the Host understood it, kept with its chat message.
struct AutomationDraft: Codable, Equatable {
    struct Run: Codable, Equatable { let at: Double; var note: String? = nil }

    let say: String
    /// The Host's own description, sent back to it word for word.
    let spec: String
    var next: [Run] = []
    var reads: [String] = []
    var problems: [String] = []
    var approvalUntil: Double = 0
    var expiresAt: Double = 0
    /// The same for every try, so that the Host starts it once.
    var order = UUID().uuidString.lowercased()
    /// The automations there were when Start was first tapped. As long as this is set, that try may have worked.
    var before: [String]? = nil
    var scheduleId: String? = nil
    var cancelled = false
    /// Why the last tap on Start did not work.
    var refusal: String? = nil

    /// Nil when the Host's answer has no automation in it.
    init?(_ answer: [String: Any]) {
        guard jsonBool(answer, "ok"), let spec = jsonDict(answer, "spec"), let data = try? JSONSerialization.data(withJSONObject: spec, options: .sortedKeys) else { return nil }
        let preview = jsonDict(answer, "preview") ?? [:]
        say = jsonStr(answer, "say", default: jsonStr(spec, "title"))
        self.spec = String(decoding: data, as: UTF8.self)
        next = jsonArray(preview, "next").prefix(3).map { Run(at: jsonDouble($0, "at"), note: $0["note"] as? String) }
        reads = preview["reads"] as? [String] ?? []
        problems = preview["problems"] as? [String] ?? []
        approvalUntil = jsonDouble(preview, "approvalUntil")
        expiresAt = jsonDouble(preview, "expiresAt", default: jsonDouble(spec, "expiresAt"))
    }

    var specification: [String: Any] { (try? JSONSerialization.jsonObject(with: Data(spec.utf8))) as? [String: Any] ?? [:] }
    var reminds: Bool { jsonStr(jsonDict(specification, "action") ?? [:], "type") == "remind" }
    var once: Bool { jsonStr(jsonDict(specification, "trigger") ?? [:], "type") == "once" }

    /// The automation an unclear try has made after all, among those the Host lists.
    func made(in rows: [[String: Any]]) -> [String: Any]? {
        guard let before else { return nil }
        let spec = specification, title = Self.plain(jsonStr(spec, "title"))
        return rows.first { row in
            let shown = Self.plain(jsonStr(row, "title"))
            return !before.contains(jsonStr(row, "id")) && jsonDouble(row, "expiresAt") == jsonDouble(spec, "expiresAt")
                && jsonStr(row, "projectId") == jsonStr(spec, "projectId") && jsonStr(row, "action") == jsonStr(jsonDict(spec, "action") ?? [:], "type")
                // The Host hides a path in the title it shows.
                && (shown == title || shown.contains("[path]") || shown.contains("[redacted]"))
        }
    }
    private static func plain(_ text: String) -> String { text.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
}

/// Times as the owner's Mac writes them.
struct OwnerTime {
    var locale = Locale.current
    var zone = TimeZone.current
    var now = Date()

    private func text(_ date: Date, _ template: String) -> String {
        let format = DateFormatter()
        format.locale = locale
        format.timeZone = zone
        format.setLocalizedDateFormatFromTemplate(template)
        return format.string(from: date)
    }
    private func year(_ date: Date) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.component(.year, from: date) == calendar.component(.year, from: now) ? "" : "y"
    }
    /// "Mon 08:00" inside a week, otherwise with the date. Never "tomorrow": the words may stay on the screen overnight.
    func short(_ ms: Double) -> String {
        let date = Date(timeIntervalSince1970: ms / 1000)
        return text(date, abs(date.timeIntervalSince(now)) < 6 * 86_400 ? "EEEjmm" : "dMMMjmm" + year(date))
    }
    func full(_ ms: Double) -> String { let date = Date(timeIntervalSince1970: ms / 1000); return text(date, "EEEdMMMjmm" + year(date)) }
    func day(_ ms: Double) -> String { text(Date(timeIntervalSince1970: ms / 1000), "dMMMy") }
}

/// Automations in plain words (pure, exercised by UITests).
enum AutomationWords {
    /// What the Host gets to read, without the slash. Empty when only the command was typed, nil for every other message.
    static func typed(_ message: String, mode: ComposerMode) -> String? {
        func cut(_ text: String) -> (first: String, rest: String) {
            let parts = text.split(maxSplits: 1, whereSeparator: \.isWhitespace).map(String.init)
            return (parts.first?.lowercased() ?? "", parts.count > 1 ? parts[1].trimmingCharacters(in: .whitespacesAndNewlines) : "")
        }
        let (command, rest) = cut(message), (next, after) = cut(rest)
        switch command {
        case "/every": return rest.isEmpty || next == "every" ? after.isEmpty ? "" : rest : "every " + rest
        case "/remind": return rest.isEmpty || next == "me" ? after.isEmpty ? "" : "remind " + rest : "remind me " + rest
        case "remind": return next == "me" && [.auto, .ask].contains(mode) ? after.isEmpty ? "" : message : nil
        default: return nil
        }
    }

    static let ended: Set<String> = ["COMPLETED", "CANCELLED", "EXPIRED", "FAILED"]

    static func state(_ row: [String: Any], _ time: OwnerTime = OwnerTime()) -> String {
        if !jsonStr(row, "runningTaskId").isEmpty { return "Running now" }
        switch jsonStr(row, "state") {
        case "ACTIVE":
            let next = jsonDouble(row, "nextAt")
            if next <= 0 { return "On" }
            return next / 1000 <= time.now.timeIntervalSince1970 ? "Due now" : "Runs next \(time.short(next))"
        case "PAUSED": return "Paused"
        case "AWAITING_APPROVAL": return "Waits for your OK"
        case "COMPLETED": return "Finished"
        case "CANCELLED": return "Stopped"
        case "EXPIRED": return "Ended"
        case "FAILED": return "Did not work"
        default: return "Unknown"
        }
    }
    static func color(_ row: [String: Any]) -> Color {
        if !jsonStr(row, "runningTaskId").isEmpty { return BunnyPalette.positive }
        switch jsonStr(row, "state") {
        case "ACTIVE": return BunnyPalette.positive
        case "AWAITING_APPROVAL": return BunnyPalette.warning
        case "FAILED": return BunnyPalette.negative
        default: return BunnyPalette.muted
        }
    }

    /// When it runs, and how the last time went. The time zone is only named when it is not the Mac's own.
    static func detail(_ row: [String: Any], _ time: OwnerTime = OwnerTime()) -> String {
        let trigger = jsonStr(row, "trigger").replacingOccurrences(of: " (\(time.zone.identifier))", with: "")
        let action = jsonStr(row, "action")
        let actionLabel: String = {
            switch action {
            case "research": return "Research briefing"
            case "goal": return "Goal run"
            default: return ""
            }
        }()
        guard let last = jsonDict(row, "lastAttempt") else {
            return [actionLabel, trigger].filter { !$0.isEmpty }.joined(separator: " · ")
        }
        let reason = jsonStr(last, "reason"), how: String
        switch jsonStr(last, "outcome") {
        case "notify": how = "reminder shown"
        case "execute", "queue":
            how = action == "research" ? "briefing started" : action == "goal" ? "goal started" : "started"
        case "record_no_change": how = "nothing new"
        default: how = "did not run" + (reason.isEmpty ? "" : ". " + reason)
        }
        return [actionLabel, trigger, "Last time \(time.short(jsonDouble(last, "at"))): \(how)"].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// Those that run first, the next one on top; then those that wait for the owner, then the paused ones.
    static func ordered(_ rows: [[String: Any]]) -> (open: [[String: Any]], ended: [[String: Any]]) {
        func rank(_ row: [String: Any]) -> (Double, Double) {
            if !jsonStr(row, "runningTaskId").isEmpty { return (0, 0) }
            switch jsonStr(row, "state") {
            case "ACTIVE": return (1, jsonDouble(row, "nextAt", default: .infinity))
            case "AWAITING_APPROVAL": return (2, 0)
            default: return (3, 0)
            }
        }
        let isEnded = { (row: [String: Any]) in ended.contains(jsonStr(row, "state")) }
        return (rows.filter { !isEnded($0) }.sorted { rank($0) < rank($1) },
                rows.filter(isEnded).sorted { jsonDouble($0, "updatedAt") > jsonDouble($1, "updatedAt") })
    }

    /// What became of an automation. A question for an OK is not among them: its automation says so itself.
    static func news(_ rows: [[String: Any]]) -> [[String: Any]] { rows.filter { jsonStr($0, "category") != "approval_required" } }
    static func kind(_ notice: [String: Any]) -> (word: String, icon: String, color: Color) {
        switch jsonStr(notice, "category") {
        case "reminder_due": return ("Reminder", "bell.fill", BunnyPalette.glow)
        case "task_completed", "goal_milestone": return ("Finished", "checkmark.circle.fill", BunnyPalette.positive)
        case "source_changed": return ("Changed", "arrow.triangle.2.circlepath", BunnyPalette.glow)
        case "schedule_missed": return ("Missed", "clock.badge.exclamationmark", BunnyPalette.warning)
        case "permission_expired": return ("Ended", "clock.badge.exclamationmark", BunnyPalette.warning)
        default: return ("Did not work", "exclamationmark.circle.fill", BunnyPalette.warning)
        }
    }

    static func monitors(_ count: Int) -> String {
        count == 0 ? "" : count == 1 ? "1 monitor is running. It is managed on the browser page." : "\(count) monitors are running. They are managed on the browser page."
    }

    // What the screens show of the Host's section. Only a change in here is worth a redraw.
    static func monitorCount(_ section: [String: Any]) -> Int { jsonArray(section, "monitors").filter { !["DISABLED", "EXPIRED"].contains(jsonStr($0, "state")) }.count }
    static func unreadable(_ section: [String: Any]) -> Int { jsonArray(section, "corrupt").filter { jsonStr($0, "kind") == "schedule" }.count }
    static func switchedOff(_ section: [String: Any]) -> Bool { !jsonBool(jsonDict(section, "policy") ?? [:], "enabled", default: true) }
    static func shown(_ section: [String: Any]) -> [String: Any] {
        ["schedules": jsonArray(section, "schedules"), "notifications": jsonArray(section, "notifications"),
         "monitors": monitorCount(section), "unreadable": unreadable(section), "off": switchedOff(section)]
    }
}

extension AppStore {
    var proactive: [String: Any] { jsonDict(snapshot, "proactive") ?? [:] }
    var automations: [[String: Any]] { jsonArray(proactive, "schedules") }
    /// Everything the Host announced, the newest first.
    var automationNotices: [[String: Any]] { jsonArray(proactive, "notifications") }

    /// The model for an automation that writes: the chosen one or the first that can answer, always on this Mac.
    var automationModel: String? {
        let remote = providers.first { jsonStr($0, "id") == "ollama" }?["remoteModels"] as? [String] ?? []
        let own = modelOptions.filter { option in option.provider == "ollama" && option.isLocal && option.model.map { !remote.contains($0) } == true }
        return (own.first { $0.id == selectedModelId } ?? own.first)?.model
    }

    func newAutomation() {
        // What was typed there already stays.
        if !chatDraft.lowercased().hasPrefix("/every") { chatDraft = "/every " + chatDraft }
        selectedTab = .chat
    }

    // MARK: From the sentence to the card

    func draftAutomation(_ text: String, typed: String) async {
        chatSending = true
        defer { chatSending = false }
        chatMessages.append(ChatMessage(speaker: "You", isUser: true, text: typed, meta: "AUTOMATION"))
        func say(_ words: String) { chatMessages.append(ChatMessage(speaker: "Bunny", isUser: false, text: words)) }
        guard !text.isEmpty else {
            return say("Write when and what, for example:\n\n" + (typed.lowercased().hasPrefix("/every") ? "`/every weekday at 8:00 remind me to check the mail`" : "`/remind tomorrow at 18:00 to call Anna`"))
        }
        var data: [String: Any] = ["text": text, "timeZone": TimeZone.current.identifier]
        if !composerProjectId.isEmpty { data["projectId"] = composerProjectId }
        if let model = automationModel { data["model"] = model }
        let res = await sendCommand("schedule.draft", data: data)
        guard res.ok else { return say("Nothing was prepared: \(res.error ?? "Bunny did not answer.")") }
        let answer = jsonDict(res.data, "data") ?? [:]
        if let draft = AutomationDraft(answer) {
            chatMessages.append(ChatMessage(speaker: "Bunny", isUser: false, text: "", meta: "Automation", automation: draft))
            return
        }
        let example = jsonStr(answer, "example")
        say([jsonStr(answer, "problem", default: "Bunny did not understand when or what."), example.isEmpty ? "" : "For example: `\(example)`",
             typed.hasPrefix("/") ? "" : "If this was a question, start it with `/ask`."].filter { !$0.isEmpty }.joined(separator: "\n\n"))
    }

    // MARK: Start and Cancel

    /// The running automation of a card: the one it started, or the one an unclear try made after all.
    func automation(of draft: AutomationDraft) -> [String: Any]? {
        draft.scheduleId.map { id in automations.first { jsonStr($0, "id") == id } } ?? draft.made(in: automations)
    }

    private func change(_ message: UUID, _ edit: (inout AutomationDraft) -> Void) {
        guard let at = chatMessages.firstIndex(where: { $0.id == message }), var draft = chatMessages[at].automation else { return }
        edit(&draft)
        if draft != chatMessages[at].automation { chatMessages[at].automation = draft }
    }
    func link(_ message: UUID, to schedule: String) {
        change(message) { $0.scheduleId = schedule; $0.before = nil; $0.refusal = nil }
    }

    /// Creates and starts it, once. A try without a clear answer stays marked in the saved chat, and the next one first
    /// looks whether it worked.
    func startAutomation(_ message: UUID) async {
        func current() -> AutomationDraft? { chatMessages.first { $0.id == message }?.automation }
        guard let draft = current(), draft.scheduleId == nil, !draft.cancelled, automationsBusy.insert(message.uuidString).inserted else { return }
        defer { automationsBusy.remove(message.uuidString) }
        guard await refreshState() else { return change(message) { $0.refusal = "Bunny is not connected, so nothing was sent. Try again in a moment." } }
        if let made = draft.made(in: automations) { return link(message, to: jsonStr(made, "id")) }
        if draft.before == nil {
            let there = automations.map { jsonStr($0, "id") }
            change(message) { $0.before = there; $0.refusal = nil }
        }
        // Without the mark on disk, a restart in this moment could lead to a second one.
        guard current() != nil, saveCurrentChat() else { return change(message) { $0.before = draft.before; $0.refusal = "This chat could not be saved, so nothing was started." } }
        let res = await sendCommand("schedule.create", data: ["spec": draft.specification, "approve": true], operationId: draft.order)
        let id = jsonStr(jsonDict(res.data, "data") ?? [:], "id")
        if res.ok && !id.isEmpty {
            link(message, to: id)
            await refreshState()
        } else if res.ok || res.uncertain {
            // Also a repeated order ends here: the Host says that it was carried out, but not under which id.
            await refreshState()
            if let made = current()?.made(in: automations) { link(message, to: jsonStr(made, "id")) }
            else { change(message) { $0.refusal = "Bunny gave no clear answer. Tap Start it again: it will not start twice." } }
        } else {
            // Refused: nothing was made, and the next try is a new order.
            change(message) { $0.before = nil; $0.order = UUID().uuidString.lowercased(); $0.refusal = res.error ?? "Bunny did not say why." }
        }
    }

    func cancelAutomationDraft(_ message: UUID) { change(message) { if $0.before == nil && $0.scheduleId == nil { $0.cancelled = true } } }

    // MARK: Running automations

    /// `action` is schedule.approve, pause, resume or cancel.
    func automationCommand(_ action: String, _ row: [String: Any]) async {
        let id = jsonStr(row, "id"), version = jsonInt(row, "version")
        guard automationsBusy.insert(id).inserted else { return }
        defer { automationsBusy.remove(id) }
        automationToStop = nil
        let res = await sendCommand(action, data: action == "schedule.approve" ? ["id": id, "version": version] : ["id": id])
        automationProblem = res.ok ? nil : (id, version, "That did not work: \(res.error ?? "Bunny did not say why.")")
        await refreshState()
    }
    /// It is over as soon as the automation has changed since the button was pressed.
    func automationProblem(of row: [String: Any]) -> String? {
        automationProblem.flatMap { $0.id == jsonStr(row, "id") && $0.version == jsonInt(row, "version") ? $0.text : nil }
    }
    func dismissAutomationNotice(_ key: String) async {
        let res = await sendCommand("proactive.notification.dismiss", data: ["key": key])
        if !res.ok { showToast("Not dismissed: \(res.error ?? "the request failed")") }
        await refreshState()
    }

    // MARK: Visual Automations Studio

    func openAutomationStudio(preset: AutomationPreset? = nil) {
        let defaultProject = composerProjectId.isEmpty ? "personal" : composerProjectId
        automationEditingId = nil
        automationEditingVersion = nil
        automationStudioError = nil
        automationStudioPreview = nil
        if let preset {
            automationStudioForm = preset.form(projectId: defaultProject, timeZone: TimeZone.current.identifier)
        } else {
            var fresh = AutomationStudioForm()
            fresh.projectId = defaultProject
            fresh.timeZone = TimeZone.current.identifier
            automationStudioForm = fresh
        }
        automationStudioOpen = true
    }

    func openAutomationEditor(for row: [String: Any]) {
        guard let hydrated = AutomationSpecBuilder.form(fromScheduleRow: row) else {
            showToast("File-task schedules are edited via chat or the browser page.")
            return
        }
        automationEditingId = jsonStr(row, "id")
        automationEditingVersion = jsonInt(row, "version")
        automationStudioForm = hydrated
        automationStudioError = nil
        automationStudioPreview = nil
        automationStudioOpen = true
    }

    func closeAutomationStudio() {
        automationStudioOpen = false
        automationEditingId = nil
        automationEditingVersion = nil
        automationStudioPreview = nil
        automationStudioError = nil
    }

    func previewAutomationStudio() async {
        guard !automationStudioPreviewBusy else { return }
        let model = automationStudioForm.actionKind == .goal ? automationModel : nil
        switch AutomationSpecBuilder.buildSpec(from: automationStudioForm, model: model) {
        case .failure(let error):
            automationStudioError = error.message
            automationStudioPreview = nil
            return
        case .success(let spec):
            automationStudioError = nil
            automationStudioPreviewBusy = true
            defer { automationStudioPreviewBusy = false }
            let res = await sendCommand("schedule.preview", data: ["spec": spec])
            if res.ok {
                automationStudioPreview = jsonDict(res.data, "data") ?? res.data
            } else {
                automationStudioPreview = nil
                automationStudioError = res.error ?? "Could not preview this schedule."
            }
        }
    }

    func saveAutomationStudio() async {
        guard automationsBusy.insert("studio-save").inserted else { return }
        defer { automationsBusy.remove("studio-save") }
        let model = automationStudioForm.actionKind == .goal ? (automationStudioForm.goalModel ?? automationModel) : nil
        switch AutomationSpecBuilder.buildSpec(from: automationStudioForm, model: model) {
        case .failure(let error):
            automationStudioError = error.message
            return
        case .success(let spec):
            automationStudioError = nil
            let title = automationStudioForm.title.trimmingCharacters(in: .whitespacesAndNewlines)
            if let editId = automationEditingId, !editId.isEmpty {
                var payload: [String: Any] = ["id": editId, "spec": spec, "approve": true]
                if let version = automationEditingVersion, version > 0 {
                    payload["version"] = version
                }
                let res = await sendCommand("schedule.update", data: payload)
                if res.ok {
                    await refreshState()
                    closeAutomationStudio()
                    showToast("Saved \(title.isEmpty ? "automation" : title)")
                } else {
                    automationStudioError = res.error ?? "Could not save changes."
                }
            } else {
                // Pressed again after an answer that never came, the same form is the same order: it starts one automation.
                if automationOrder?.form != automationStudioForm { automationOrder = (automationStudioForm, UUID().uuidString.lowercased()) }
                let res = await sendCommand("schedule.create", data: ["spec": spec, "approve": true], operationId: automationOrder?.id)
                if !res.uncertain { automationOrder = nil }
                if res.ok {
                    await refreshState()
                    closeAutomationStudio()
                    showToast("Started \(title.isEmpty ? "automation" : title)")
                } else {
                    automationStudioError = res.error ?? "Could not start automation."
                }
            }
        }
    }

    func runAutomationNow(_ row: [String: Any]) async {
        let id = jsonStr(row, "id"), version = jsonInt(row, "version"), title = jsonStr(row, "title")
        guard !id.isEmpty, automationRunBusy.insert(id).inserted else { return }
        defer { automationRunBusy.remove(id) }
        automationToStop = nil
        let res = await sendCommand("schedule.run_now", data: ["id": id])
        if res.ok {
            let payload = jsonDict(res.data, "data") ?? res.data
            let outcome = jsonStr(payload, "outcome")
            let reason = jsonStr(payload, "reason")
            await refreshState()
            if outcome == "fail_safe" || outcome == "defer" {
                let latestVersion = jsonInt(
                    jsonDict(payload, "schedule") ?? [:],
                    "version",
                    default: automations.first { jsonStr($0, "id") == id }.map { jsonInt($0, "version") } ?? version
                )
                automationProblem = (id, latestVersion, reason.isEmpty ? "Could not run now." : reason)
            } else {
                automationProblem = nil
                showToast("Ran \(title.isEmpty ? "automation" : title)")
            }
        } else {
            automationProblem = (id, version, "Could not run now: \(res.error ?? "Bunny did not say why.")")
            await refreshState()
        }
    }

    func toggleAutomationHistory(_ id: String) {
        if automationHistoryOpen.contains(id) {
            automationHistoryOpen.remove(id)
        } else {
            automationHistoryOpen.insert(id)
        }
    }
}

// MARK: - Views

struct AutomationButtons: View {
    let row: [String: Any]
    @ObservedObject var store: AppStore

    var body: some View {
        let id = jsonStr(row, "id"), title = jsonStr(row, "title"), state = jsonStr(row, "state")
        if !AutomationWords.ended.contains(state) && store.automationToStop != id {
            HStack(spacing: 8) {
                if state == "AWAITING_APPROVAL" {
                    Button("Approve") { Task { await store.automationCommand("schedule.approve", row) } }.buttonStyle(GlassPrimaryButtonStyle()).accessibilityLabel("Approve \(title)")
                }
                if state == "ACTIVE" {
                    Button("Pause") { Task { await store.automationCommand("schedule.pause", row) } }.buttonStyle(GlassSecondaryButtonStyle()).accessibilityLabel("Pause \(title)")
                }
                if state == "PAUSED" {
                    Button("Resume") { Task { await store.automationCommand("schedule.resume", row) } }.buttonStyle(GlassSecondaryButtonStyle()).accessibilityLabel("Resume \(title)")
                }
                Button("Stop") { store.automationToStop = id }.buttonStyle(GlassDangerButtonStyle()).accessibilityLabel("Stop \(title)")
            }
            .controlSize(.small)
            .fixedSize()
            .disabled(store.automationsBusy.contains(id) || !store.connected)
        }
    }
}

/// Under an automation: the question before it is stopped, and what went wrong with the last press.
struct AutomationQuestion: View {
    let row: [String: Any]
    @ObservedObject var store: AppStore

    var body: some View {
        let id = jsonStr(row, "id"), title = jsonStr(row, "title")
        if store.automationToStop == id && !AutomationWords.ended.contains(jsonStr(row, "state")) {
            HStack(spacing: 8) {
                Text("Stop it for good? This cannot be undone.").font(.system(size: 12)).foregroundColor(BunnyPalette.text)
                Spacer(minLength: 8)
                Button("Stop it") { Task { await store.automationCommand("schedule.cancel", row) } }.buttonStyle(GlassDangerButtonStyle()).accessibilityLabel("Stop \(title) for good")
                Button("Keep it") { store.automationToStop = nil }.buttonStyle(GlassSecondaryButtonStyle()).accessibilityLabel("Keep \(title)")
            }
            .controlSize(.small)
        }
        if let problem = store.automationProblem(of: row) {
            Text(problem).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
    }
}

/// In the chat: the sentence, the next runs and what it reads, then Start it or Cancel. After that, how it stands now.
struct InlineAutomationCard: View {
    let messageId: UUID
    let draft: AutomationDraft
    @ObservedObject var store: AppStore

    var body: some View {
        let live = store.automation(of: draft), busy = store.automationsBusy.contains(messageId.uuidString)
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 8) {
                if busy { ProgressView().controlSize(.small) } else {
                    Image(systemName: draft.reminds ? "bell" : "clock.arrow.circlepath").foregroundColor(BunnyPalette.glow).accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(draft.say).font(.system(size: 12.5, weight: .semibold)).foregroundColor(BunnyPalette.text).textSelection(.enabled)
                    if let live { Text(AutomationWords.state(live)).font(.system(size: 11)).foregroundColor(AutomationWords.color(live)) }
                    else if draft.cancelled { Text("Cancelled. Nothing was started.").font(.system(size: 11)).foregroundColor(BunnyPalette.muted) }
                    else if draft.scheduleId != nil { Text(store.connected ? "No longer listed." : "Bunny is not connected.").font(.system(size: 11)).foregroundColor(BunnyPalette.muted) }
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                if let live { AutomationButtons(row: live, store: store) }
            }
            if let live { AutomationQuestion(row: live, store: store) }
            else if !draft.cancelled && draft.scheduleId == nil { plan(busy: busy) }
            if draft.reminds && !store.config.macNotices && !draft.cancelled && live.map({ !AutomationWords.ended.contains(jsonStr($0, "state")) }) ?? (draft.scheduleId == nil) { quiet }
        }
        .padding(10)
        .background(BunnyPalette.field.opacity(0.9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(BunnyPalette.glow.opacity(0.45), lineWidth: 1))
        .cornerRadius(9)
        // An unclear try that worked after all is kept as started.
        .task(id: live.map { jsonStr($0, "id") }) { if let live, draft.scheduleId == nil { store.link(messageId, to: jsonStr(live, "id")) } }
    }

    @ViewBuilder private func plan(busy: Bool) -> some View {
        let time = OwnerTime()
        if !draft.next.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                Text(draft.once ? "It runs once" : draft.next.count == 1 ? "The next run" : "The next \(draft.next.count) runs").font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
                ForEach(Array(draft.next.enumerated()), id: \.offset) { _, run in
                    Text(time.full(run.at)).font(.system(size: 12)).foregroundColor(BunnyPalette.text)
                    if let note = run.note, !note.isEmpty { Text(note).font(.system(size: 11)).foregroundColor(BunnyPalette.warning) }
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        if !draft.reads.isEmpty { small("It reads: " + draft.reads.joined(separator: ", ")) }
        if !draft.once && draft.expiresAt > 0 {
            small("It runs until \(time.day(draft.expiresAt))." + (draft.approvalUntil > 0 && draft.approvalUntil < draft.expiresAt ? " Bunny asks you again on \(time.day(draft.approvalUntil))." : ""))
        }
        ForEach(draft.problems, id: \.self) { warning($0) }
        if let refusal = draft.refusal { warning(refusal) }
        HStack(spacing: 8) {
            Button("Start it") { Task { await store.startAutomation(messageId) } }.buttonStyle(GlassPrimaryButtonStyle()).disabled(!draft.problems.isEmpty).accessibilityLabel("Start it: \(draft.say)")
            // After an unclear try there may be something to stop, not only a draft to drop.
            if draft.before == nil { Button("Cancel") { store.cancelAutomationDraft(messageId) }.buttonStyle(GlassSecondaryButtonStyle()).accessibilityLabel("Cancel: \(draft.say)") }
        }
        .controlSize(.small)
        .disabled(busy)
    }

    private var quiet: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                small("Mac notifications are off, so you only see this reminder inside Bunny.")
                Button("Turn on") { Task { await store.setMacNotices(true) } }.buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small).disabled(store.noticesBusy).accessibilityLabel("Turn on Mac notifications")
            }
            NoticeProblemRow(store: store)
        }
    }

    private func small(_ text: String) -> some View { Text(text).font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true) }
    private func warning(_ text: String) -> some View { Text(text).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning).fixedSize(horizontal: false, vertical: true).textSelection(.enabled) }
}

/// Visual Automations Studio (sidebar tab and Tasks > Automations).
struct AutomationsScreen: View {
    @ObservedObject var store: AppStore

    private func summarySubtitle(_ open: [[String: Any]]) -> String {
        let active = open.filter { jsonStr($0, "state") == "ACTIVE" }.count
        let waiting = open.filter { jsonStr($0, "state") == "AWAITING_APPROVAL" }.count
        let paused = open.filter { jsonStr($0, "state") == "PAUSED" }.count
        var parts: [String] = []
        if active > 0 { parts.append("\(active) active") }
        if waiting > 0 { parts.append("\(waiting) waiting for OK") }
        if paused > 0 { parts.append("\(paused) paused") }
        return parts.isEmpty ? "Scheduled reminders, research briefings, and goals" : parts.joined(separator: " · ")
    }

    var body: some View {
        let section = store.proactive, rows = AutomationWords.ordered(store.automations), news = AutomationWords.news(store.automationNotices)
        let monitors = AutomationWords.monitors(AutomationWords.monitorCount(section)), unreadable = AutomationWords.unreadable(section)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                SectionHeadingBar(title: "Automations", subtitle: summarySubtitle(rows.open)) {
                    HStack(spacing: 8) {
                        Button {
                            store.newAutomation()
                        } label: {
                            Label("Type in chat", systemImage: "bubble.left")
                        }
                        .buttonStyle(GlassSecondaryButtonStyle())
                        .accessibilityLabel("Type automation in chat")

                        Button {
                            store.openAutomationStudio()
                        } label: {
                            Label("New automation", systemImage: "plus")
                        }
                        .buttonStyle(GlassPrimaryButtonStyle())
                        .accessibilityLabel("New automation")
                    }
                }
                if !store.connected { hint("Bunny is not connected. This is how it was the last time.") }
                if AutomationWords.switchedOff(section) { hint("Automations are switched off in the Host's settings. Nothing runs until they are on again.") }
                if unreadable > 0 { hint(unreadable == 1 ? "1 automation could not be read and does not run." : "\(unreadable) automations could not be read and do not run.") }
                if store.automationStudioOpen {
                    AutomationStudioPanel(store: store)
                }
                AutomationPresetGallery(store: store)
                if rows.open.isEmpty { empty(ended: !rows.ended.isEmpty) } else { GlassCard { list(rows.open) } }
                if !news.isEmpty { newsCard(news) }
                if !rows.ended.isEmpty { endedCard(rows.ended) }
                if !monitors.isEmpty { Text(monitors).font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
        }
    }

    private func hint(_ text: String) -> some View {
        Text(text).font(.system(size: 12)).foregroundColor(BunnyPalette.warning).fixedSize(horizontal: false, vertical: true)
    }

    private func empty(ended: Bool) -> some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 8) {
                Text(ended ? "Nothing is running" : "No automations yet").font(.headline)
                Text("Pick a preset above, click New automation to build one visually, or type a schedule in chat. Nothing starts before you approve it.")
                    .font(.system(size: 12.5)).foregroundColor(BunnyPalette.text)
                ForEach(["/every weekday at 8:00 remind me to check the mail", "/every weekday at 8:30 research local AI news", "/every friday at 17:00 run goal tidy project notes"], id: \.self) {
                    Text($0).font(.system(size: 12, design: .monospaced)).foregroundColor(BunnyPalette.glow).textSelection(.enabled)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func list(_ rows: [[String: Any]]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(rows.map { (id: jsonStr($0, "id"), row: $0) }, id: \.id) { item in
                automationRow(item.id, item.row)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func automationRow(_ id: String, _ row: [String: Any]) -> some View {
        let title = jsonStr(row, "title")
        let state = jsonStr(row, "state")
        let actionType = jsonStr(row, "action")
        let badge = AutomationSpecBuilder.actionBadge(for: row)
        let editable = AutomationSpecBuilder.form(fromScheduleRow: row) != nil
        let recentRuns = jsonArray(row, "recentRuns")
        let historyOpen = store.automationHistoryOpen.contains(id)
        let runningNow = store.automationRunBusy.contains(id)
        let rowBusy = store.automationsBusy.contains(id) || runningNow

        return VStack(alignment: .leading, spacing: 8) {
            AdaptiveToolbar(spacing: 10) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 7) {
                        Image(systemName: badge.icon)
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundColor(badge.color)
                            .accessibilityHidden(true)
                        StatusBadgePill(text: badge.label, color: badge.color)
                        Text(title)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundColor(BunnyPalette.text)
                            .lineLimit(2)
                    }
                    Text(AutomationWords.state(row))
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(AutomationWords.color(row))
                    Text(AutomationWords.detail(row))
                        .font(.system(size: 11.5))
                        .foregroundColor(BunnyPalette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                if !AutomationWords.ended.contains(state) && store.automationToStop != id {
                    HStack(spacing: 6) {
                        if state == "ACTIVE" {
                            Button {
                                Task { await store.runAutomationNow(row) }
                            } label: {
                                HStack(spacing: 4) {
                                    if runningNow {
                                        ProgressView().controlSize(.mini)
                                    } else {
                                        Image(systemName: "play.fill")
                                            .font(.system(size: 9.5, weight: .semibold))
                                    }
                                    Text("Run now")
                                }
                            }
                            .buttonStyle(GlassSecondaryButtonStyle(tint: BunnyPalette.positive))
                            .controlSize(.small)
                            .disabled(rowBusy || !store.connected)
                            .accessibilityLabel("Run \(title) now")
                        }

                        if editable {
                            Button("Edit") {
                                store.openAutomationEditor(for: row)
                            }
                            .buttonStyle(GlassSecondaryButtonStyle())
                            .controlSize(.small)
                            .disabled(rowBusy)
                            .accessibilityLabel("Edit \(title)")
                        }

                        AutomationButtons(row: row, store: store)
                    }
                    .fixedSize()
                }
            }

            if actionType == "task" && !AutomationWords.ended.contains(state) {
                Text("File-task schedules are managed via chat or on the browser page.")
                    .font(.system(size: 11))
                    .foregroundColor(BunnyPalette.subtle)
            }

            AutomationQuestion(row: row, store: store)

            if !recentRuns.isEmpty {
                Button {
                    store.toggleAutomationHistory(id)
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: historyOpen ? "chevron.down" : "chevron.right")
                            .font(.system(size: 9.5, weight: .bold))
                            .accessibilityHidden(true)
                        Text("History (\(recentRuns.count))")
                            .font(.system(size: 11.5, weight: .medium))
                    }
                    .foregroundColor(BunnyPalette.muted)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Run history for \(title), \(recentRuns.count) entries")
                .accessibilityValue(historyOpen ? "Shown" : "Hidden")

                if historyOpen {
                    AutomationRunHistoryView(runs: recentRuns)
                }
            }
        }
        .padding(11)
        .background(BunnyPalette.field)
        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .strokeBorder(BunnyPalette.border, lineWidth: 1)
        )
    }

    private func newsCard(_ news: [[String: Any]]) -> some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 8) {
                Text("Latest reminders and results").font(.headline)
                ForEach(news.prefix(10).map { (id: jsonStr($0, "key"), row: $0) }, id: \.id) { item in
                    let kind = AutomationWords.kind(item.row), title = jsonStr(item.row, "title"), reason = jsonStr(item.row, "reason")
                    HStack(spacing: 10) {
                        Image(systemName: kind.icon).font(.system(size: 12)).foregroundColor(kind.color).frame(width: 16).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(title).font(.system(size: 12.5, weight: .semibold)).foregroundColor(BunnyPalette.text)
                            if !reason.isEmpty && reason != title { Text(reason).font(.system(size: 11.5)).foregroundColor(BunnyPalette.text) }
                            Text("\(kind.word) · \(OwnerTime().short(jsonDouble(item.row, "at")))").font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 8)
                        Button("Dismiss") { Task { await store.dismissAutomationNotice(item.id) } }
                            .buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small).disabled(!store.connected).accessibilityLabel("Dismiss \(title)")
                    }
                    .padding(10).background(BunnyPalette.field).cornerRadius(8)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func endedCard(_ rows: [[String: Any]]) -> some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 8) {
                let open = store.finishedAutomationsOpen
                Button { store.finishedAutomationsOpen.toggle() } label: {
                    HStack(spacing: 6) {
                        Image(systemName: open ? "chevron.down" : "chevron.right").font(.system(size: 10, weight: .bold)).accessibilityHidden(true)
                        Text("Finished (\(rows.count))").font(.system(size: 12.5, weight: .semibold))
                        Spacer()
                    }
                    .foregroundColor(BunnyPalette.text).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(open ? "Shown" : "Hidden")
                if open { list(rows) }
            }
        }
    }
}
