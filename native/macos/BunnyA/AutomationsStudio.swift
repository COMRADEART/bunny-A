import SwiftUI

// MARK: - Visual Automations Studio Model

enum AutomationActionKind: String, CaseIterable, Identifiable, Equatable, Hashable {
    case remind
    case research
    case goal

    var id: String { rawValue }

    var label: String {
        switch self {
        case .remind: return "Reminder"
        case .research: return "Research briefing"
        case .goal: return "Goal run"
        }
    }

    var shortLabel: String {
        switch self {
        case .remind: return "Reminder"
        case .research: return "Research"
        case .goal: return "Goal"
        }
    }

    var icon: String {
        switch self {
        case .remind: return "bell.fill"
        case .research: return "globe.americas.fill"
        case .goal: return "target"
        }
    }

    var color: Color {
        switch self {
        case .remind: return BunnyPalette.glow
        case .research: return Color(red: 0.45, green: 0.80, blue: 1.0)
        case .goal: return BunnyPalette.positive
        }
    }

    var helperText: String {
        switch self {
        case .remind: return "Shows a timely reminder inside Bunny and in Mac notifications when enabled."
        case .research: return "Runs a web research briefing with checked sources and saves the summary."
        case .goal: return "Runs a local Goal in the chosen project for up to the selected duration."
        }
    }

    var promptLabel: String {
        switch self {
        case .remind: return "Reminder message"
        case .research: return "Research question"
        case .goal: return "Goal description"
        }
    }

    var promptPlaceholder: String {
        switch self {
        case .remind: return "Review today's top priorities and inbox"
        case .research: return "Latest developments in local AI models and developer tools"
        case .goal: return "Audit open project TODOs and write a concise status report"
        }
    }

    var maxPromptLength: Int {
        switch self {
        case .remind: return 200
        case .research: return 500
        case .goal: return 1000
        }
    }
}

enum AutomationTriggerKind: String, CaseIterable, Identifiable, Equatable, Hashable {
    case daily
    case interval
    case monthly
    case once

    var id: String { rawValue }

    var label: String {
        switch self {
        case .daily: return "Daily"
        case .interval: return "Every few hours"
        case .monthly: return "Monthly"
        case .once: return "Once"
        }
    }

    var icon: String {
        switch self {
        case .daily: return "calendar"
        case .interval: return "clock.arrow.2.circlepath"
        case .monthly: return "calendar.badge.clock"
        case .once: return "1.circle"
        }
    }
}

struct AutomationStudioForm: Equatable {
    var title: String = ""
    var actionKind: AutomationActionKind = .remind
    var prompt: String = ""
    var goalHours: Double = 1.0
    var goalModel: String? = nil
    var triggerKind: AutomationTriggerKind = .daily
    var time: String = "08:00"
    var weekdays: Set<Int> = [1, 2, 3, 4, 5]
    var everyMinutes: Int = 60
    var startTime: String = "09:00"
    var endTime: String = "17:00"
    var monthlyDay: Int = 1
    var onceDate: String = AutomationStudioForm.defaultOnceDate()
    var projectId: String = "personal"
    var timeZone: String = TimeZone.current.identifier
    /// What an automation being changed was started with; the Studio does not show it.
    var missedPolicy: String? = nil

    static let goalHourOptions: [(hours: Double, label: String)] = [
        (0.5, "30 min"),
        (1.0, "1 hr"),
        (2.0, "2 hrs"),
        (4.0, "4 hrs"),
        (8.0, "8 hrs"),
    ]

    static let intervalOptions: [(minutes: Int, label: String)] = [
        (30, "30 min"),
        (60, "1 hr"),
        (120, "2 hrs"),
        (180, "3 hrs"),
        (240, "4 hrs"),
        (360, "6 hrs"),
        (720, "12 hrs"),
    ]

    static let weekdayLabels: [(day: Int, short: String, full: String)] = [
        (0, "Sun", "Sunday"),
        (1, "Mon", "Monday"),
        (2, "Tue", "Tuesday"),
        (3, "Wed", "Wednesday"),
        (4, "Thu", "Thursday"),
        (5, "Fri", "Friday"),
        (6, "Sat", "Saturday"),
    ]

    static func defaultOnceDate(daysAhead: Int = 1, now: Date = Date(), timeZone: TimeZone = TimeZone.current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let target = calendar.date(byAdding: .day, value: daysAhead, to: now) ?? now.addingTimeInterval(Double(daysAhead) * 86_400)
        let comps = calendar.dateComponents([.year, .month, .day], from: target)
        return String(format: "%04d-%02d-%02d", comps.year ?? 2026, comps.month ?? 1, comps.day ?? 1)
    }
}

// MARK: - One-Click Presets

struct AutomationPreset: Identifiable, Equatable {
    let id: String
    let title: String
    let scheduleSummary: String
    let description: String
    let template: AutomationStudioForm

    var actionKind: AutomationActionKind { template.actionKind }

    func form(projectId: String = "personal", timeZone: String = TimeZone.current.identifier) -> AutomationStudioForm {
        var copy = template
        copy.projectId = projectId.isEmpty ? "personal" : projectId
        copy.timeZone = timeZone.isEmpty ? TimeZone.current.identifier : timeZone
        if copy.onceDate.isEmpty {
            copy.onceDate = AutomationStudioForm.defaultOnceDate(timeZone: TimeZone(identifier: copy.timeZone) ?? TimeZone.current)
        }
        return copy
    }
}

enum AutomationStudioPresets {
    static let all: [AutomationPreset] = [
        AutomationPreset(
            id: "morning-brief",
            title: "Morning brief",
            scheduleSummary: "Daily at 08:00",
            description: "Review today's top priorities and inbox.",
            template: AutomationStudioForm(
                title: "Morning brief",
                actionKind: .remind,
                prompt: "Review today's top priorities and inbox",
                triggerKind: .daily,
                time: "08:00",
                weekdays: [0, 1, 2, 3, 4, 5, 6]
            )
        ),
        AutomationPreset(
            id: "research-digest",
            title: "Research digest",
            scheduleSummary: "Weekdays at 08:30",
            description: "Web briefing on local AI models and developer tools.",
            template: AutomationStudioForm(
                title: "Research digest",
                actionKind: .research,
                prompt: "Latest developments in local AI models and developer tools",
                triggerKind: .daily,
                time: "08:30",
                weekdays: [1, 2, 3, 4, 5]
            )
        ),
        AutomationPreset(
            id: "hourly-stand-up",
            title: "Hourly stand-up",
            scheduleSummary: "Weekdays · every 2h (9-17)",
            description: "Stand up, stretch, and drink water.",
            template: AutomationStudioForm(
                title: "Hourly stand-up",
                actionKind: .remind,
                prompt: "Stand up, stretch, and drink water",
                triggerKind: .interval,
                weekdays: [1, 2, 3, 4, 5],
                everyMinutes: 120,
                startTime: "09:00",
                endTime: "17:00"
            )
        ),
        AutomationPreset(
            id: "weekly-goal-sprint",
            title: "Weekly goal sprint",
            scheduleSummary: "Fridays at 17:00 · 1 hr",
            description: "Audit open project TODOs and write a concise status report.",
            template: AutomationStudioForm(
                title: "Weekly goal sprint",
                actionKind: .goal,
                prompt: "Audit open project TODOs and write a concise status report",
                goalHours: 1.0,
                triggerKind: .daily,
                time: "17:00",
                weekdays: [5]
            )
        ),
        AutomationPreset(
            id: "monthly-check-in",
            title: "Monthly check-in",
            scheduleSummary: "Monthly on day 1 at 09:00",
            description: "Review monthly goals, subscriptions, and backups.",
            template: AutomationStudioForm(
                title: "Monthly check-in",
                actionKind: .remind,
                prompt: "Review monthly goals, subscriptions, and backups",
                triggerKind: .monthly,
                time: "09:00",
                monthlyDay: 1
            )
        ),
    ]
}

// MARK: - Pure Spec Builder, Hydration & Labels

struct AutomationValidationError: Error, Equatable, LocalizedError, CustomStringConvertible, ExpressibleByStringLiteral {
    let message: String
    init(_ message: String) { self.message = message }
    init(stringLiteral value: String) { self.message = value }
    var errorDescription: String? { message }
    var description: String { message }
}

enum AutomationSpecBuilder {
    private static let dayMs: Int64 = 86_400_000
    private static let yearMs: Int64 = 365 * 86_400_000
    private static let safetyMarginMs: Int64 = 60_000

    static func parseHHMM(_ raw: String) -> (hour: Int, minute: Int, totalMinutes: Int, formatted: String)? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count == 5, trimmed[trimmed.index(trimmed.startIndex, offsetBy: 2)] == ":" else { return nil }
        let parts = trimmed.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2, parts[0].count == 2, parts[1].count == 2,
              parts[0].allSatisfy(\.isNumber), parts[1].allSatisfy(\.isNumber),
              let h = Int(parts[0]), let m = Int(parts[1]),
              (0...23).contains(h), (0...59).contains(m) else { return nil }
        return (h, m, h * 60 + m, trimmed)
    }

    static func parseYYYYMMDD(_ raw: String) -> (year: Int, month: Int, day: Int, formatted: String)? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let parts = trimmed.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              parts[0].allSatisfy(\.isNumber), parts[1].allSatisfy(\.isNumber), parts[2].allSatisfy(\.isNumber),
              let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]),
              (2000...2100).contains(y), (1...12).contains(m), (1...31).contains(d) else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        var comps = DateComponents()
        comps.year = y
        comps.month = m
        comps.day = d
        guard let date = calendar.date(from: comps) else { return nil }
        let verified = calendar.dateComponents([.year, .month, .day], from: date)
        guard verified.year == y, verified.month == m, verified.day == d else { return nil }
        return (y, m, d, trimmed)
    }

    private static func validProjectId(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$", options: .regularExpression) != nil
    }

    private static func intArray(_ dict: [String: Any], _ key: String) -> [Int]? {
        guard let raw = dict[key] as? [Any] else { return nil }
        let nums = raw.compactMap { ($0 as? Int) ?? ($0 as? Double).map(Int.init) }
        return nums.isEmpty ? nil : nums
    }

    static func buildSpec(from form: AutomationStudioForm, now: Date = Date(), model: String? = nil) -> Result<[String: Any], AutomationValidationError> {
        let title = form.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if title.isEmpty { return .failure("Enter a title for this automation.") }
        if title.count > 120 { return .failure("Title must be 120 characters or fewer.") }

        let prompt = form.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        if prompt.isEmpty { return .failure(AutomationValidationError("Enter \(form.actionKind.promptLabel.lowercased()).")) }
        if prompt.count > form.actionKind.maxPromptLength {
            return .failure(AutomationValidationError("\(form.actionKind.promptLabel) must be \(form.actionKind.maxPromptLength) characters or fewer."))
        }

        let projectId = form.projectId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "personal" : form.projectId.trimmingCharacters(in: .whitespacesAndNewlines)
        if !validProjectId(projectId) {
            return .failure("Project id must start with a letter or number and use only letters, numbers, dots, underscores, colons, or hyphens.")
        }

        let tzName = form.timeZone.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? TimeZone.current.identifier : form.timeZone.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let timeZone = TimeZone(identifier: tzName) else {
            return .failure("Use a valid time zone such as America/New_York or Europe/London.")
        }

        let action: [String: Any]
        switch form.actionKind {
        case .remind:
            action = ["type": "remind", "text": prompt]
        case .research:
            action = ["type": "research", "question": prompt]
        case .goal:
            if form.goalHours < 0.25 || form.goalHours > 24.0 {
                return .failure("Goal duration must be between 15 minutes and 24 hours.")
            }
            var goalAction: [String: Any] = ["type": "goal", "goal": prompt, "hours": form.goalHours]
            if let model, !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                goalAction["model"] = model
            }
            action = goalAction
        }

        let nowMs = Int64((now.timeIntervalSince1970 * 1000.0).rounded())
        let maxExpiresAt = nowMs + yearMs - safetyMarginMs

        let trigger: [String: Any]
        let maxRunsPerDay: Int
        let expiresAt: Int64

        switch form.triggerKind {
        case .daily:
            guard let t = parseHHMM(form.time) else {
                return .failure("Enter a valid 24-hour time such as 08:00.")
            }
            var obj: [String: Any] = ["type": "daily", "time": t.formatted, "timeZone": tzName]
            let validDays = form.weekdays.filter { (0...6).contains($0) }.sorted()
            if !validDays.isEmpty && validDays.count < 7 {
                obj["days"] = validDays
            }
            trigger = obj
            maxRunsPerDay = 4
            expiresAt = maxExpiresAt

        case .interval:
            guard (30...720).contains(form.everyMinutes) else {
                return .failure("Repeat interval must be between 30 minutes and 12 hours.")
            }
            guard let start = parseHHMM(form.startTime) else {
                return .failure("Enter a valid start time in HH:MM format.")
            }
            guard let end = parseHHMM(form.endTime) else {
                return .failure("Enter a valid end time in HH:MM format.")
            }
            if start.totalMinutes > end.totalMinutes {
                return .failure("Start time must not be after end time.")
            }
            let slotCount = ((end.totalMinutes - start.totalMinutes) / form.everyMinutes) + 1
            if slotCount > 48 {
                return .failure("A schedule can run at most 48 times a day.")
            }
            var obj: [String: Any] = [
                "type": "interval",
                "everyMinutes": form.everyMinutes,
                "start": start.formatted,
                "end": end.formatted,
                "timeZone": tzName,
            ]
            let validDays = form.weekdays.filter { (0...6).contains($0) }.sorted()
            if !validDays.isEmpty && validDays.count < 7 {
                obj["days"] = validDays
            }
            trigger = obj
            maxRunsPerDay = max(1, min(48, slotCount))
            expiresAt = maxExpiresAt

        case .monthly:
            guard (1...31).contains(form.monthlyDay) else {
                return .failure("Monthly day must be between 1 and 31.")
            }
            guard let t = parseHHMM(form.time) else {
                return .failure("Enter a valid 24-hour time such as 09:00.")
            }
            trigger = ["type": "monthly", "day": form.monthlyDay, "time": t.formatted, "timeZone": tzName]
            maxRunsPerDay = 4
            expiresAt = maxExpiresAt

        case .once:
            guard let d = parseYYYYMMDD(form.onceDate) else {
                return .failure("Enter a real date in YYYY-MM-DD format.")
            }
            guard let t = parseHHMM(form.time) else {
                return .failure("Enter a valid 24-hour time such as 18:00.")
            }
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            var comps = DateComponents()
            comps.year = d.year
            comps.month = d.month
            comps.day = d.day
            comps.hour = t.hour
            comps.minute = t.minute
            comps.second = 0
            guard let slotDate = calendar.date(from: comps) else {
                return .failure("That date and time could not be scheduled.")
            }
            let slotMs = Int64((slotDate.timeIntervalSince1970 * 1000.0).rounded())
            if slotMs <= nowMs {
                return .failure("Choose a date and time in the future.")
            }
            if slotMs >= maxExpiresAt {
                return .failure("A one-time automation must be within the next year.")
            }
            trigger = ["type": "once", "at": "\(d.formatted)T\(t.formatted)", "timeZone": tzName]
            maxRunsPerDay = 4
            expiresAt = min(slotMs + dayMs, maxExpiresAt)
        }

        let spec: [String: Any] = [
            "title": title,
            "projectId": projectId,
            "goal": NSNull(),
            "trigger": trigger,
            "action": action,
            // A one-time reminder that the Mac slept through still comes.
            "missedPolicy": form.missedPolicy ?? (form.triggerKind == .once ? "run_once" : "skip"),
            "maxRunsPerDay": maxRunsPerDay,
            "expiresAt": expiresAt,
        ]
        return .success(spec)
    }

    static func form(fromScheduleRow row: [String: Any]) -> AutomationStudioForm? {
        if jsonStr(row, "action") == "task" { return nil }
        guard let summary = jsonDict(row, "specSummary"),
              let trigger = jsonDict(summary, "trigger"),
              let action = jsonDict(summary, "action") else { return nil }

        let actionType = jsonStr(action, "type", default: jsonStr(row, "action"))
        var result = AutomationStudioForm()
        result.title = jsonStr(row, "title")
        result.projectId = jsonStr(row, "projectId", default: "personal")
        result.missedPolicy = summary["missedPolicy"] as? String

        switch actionType {
        case "remind":
            result.actionKind = .remind
            result.prompt = jsonStr(action, "text")
        case "research":
            result.actionKind = .research
            result.prompt = jsonStr(action, "question")
        case "goal":
            result.actionKind = .goal
            result.prompt = jsonStr(action, "goal")
            let hours = jsonDouble(action, "hours", default: 1.0)
            result.goalHours = hours > 0 ? hours : 1.0
            let model = jsonStr(action, "model").trimmingCharacters(in: .whitespacesAndNewlines)
            result.goalModel = model.isEmpty ? nil : model
        default:
            return nil
        }

        let tz = jsonStr(trigger, "timeZone", default: TimeZone.current.identifier)
        result.timeZone = tz.isEmpty ? TimeZone.current.identifier : tz

        switch jsonStr(trigger, "type") {
        case "daily":
            result.triggerKind = .daily
            result.time = jsonStr(trigger, "time", default: "08:00")
            if let days = intArray(trigger, "days") {
                result.weekdays = Set(days.filter { (0...6).contains($0) })
            } else {
                result.weekdays = [0, 1, 2, 3, 4, 5, 6]
            }
        case "interval":
            result.triggerKind = .interval
            result.everyMinutes = max(30, min(720, jsonInt(trigger, "everyMinutes", default: 60)))
            result.startTime = jsonStr(trigger, "start", default: "09:00")
            result.endTime = jsonStr(trigger, "end", default: "17:00")
            if let days = intArray(trigger, "days") {
                result.weekdays = Set(days.filter { (0...6).contains($0) })
            } else {
                result.weekdays = [0, 1, 2, 3, 4, 5, 6]
            }
        case "monthly":
            result.triggerKind = .monthly
            result.monthlyDay = max(1, min(31, jsonInt(trigger, "day", default: 1)))
            result.time = jsonStr(trigger, "time", default: "09:00")
        case "once":
            result.triggerKind = .once
            let at = jsonStr(trigger, "at")
            let parts = at.split(separator: "T", maxSplits: 1).map(String.init)
            if parts.count == 2 {
                result.onceDate = parts[0]
                result.time = parts[1]
            }
        default:
            return nil
        }

        return result
    }

    static func actionBadge(for row: [String: Any]) -> (label: String, icon: String, color: Color) {
        switch jsonStr(row, "action") {
        case "remind": return ("Reminder", "bell.fill", BunnyPalette.glow)
        case "research": return ("Research", "globe.americas.fill", Color(red: 0.45, green: 0.80, blue: 1.0))
        case "goal": return ("Goal", "target", BunnyPalette.positive)
        case "task": return ("File task", "doc.text.fill", BunnyPalette.warning)
        default: return ("Automation", "clock.arrow.circlepath", BunnyPalette.muted)
        }
    }

    static func runOutcomeLabel(_ outcome: String) -> (label: String, color: Color) {
        switch outcome {
        case "execute": return ("Ran", BunnyPalette.positive)
        case "queue": return ("Queued", BunnyPalette.glow)
        case "notify": return ("Sent", BunnyPalette.positive)
        case "missed": return ("Missed", BunnyPalette.warning)
        case "defer": return ("Skipped", BunnyPalette.warning)
        case "fail_safe": return ("Failed", BunnyPalette.negative)
        case "request_approval": return ("Needs OK", BunnyPalette.warning)
        case "record_no_change": return ("No change", BunnyPalette.muted)
        case "stop_expired": return ("Ended", BunnyPalette.muted)
        default: return ("Recorded", BunnyPalette.muted)
        }
    }
}

// MARK: - Quick Start Preset Gallery

struct AutomationPresetGallery: View {
    @ObservedObject var store: AppStore

    private let columns = [GridItem(.adaptive(minimum: 205, maximum: 320), spacing: 10)]

    var body: some View {
        GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Quick start presets")
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundColor(BunnyPalette.text)
                        Text("Pick a starting template to customize and preview before it runs.")
                            .font(.system(size: 11.5))
                            .foregroundColor(BunnyPalette.muted)
                    }
                    Spacer(minLength: 8)
                }

                LazyVGrid(columns: columns, alignment: .leading, spacing: 10) {
                    ForEach(AutomationStudioPresets.all) { preset in
                        Button {
                            store.openAutomationStudio(preset: preset)
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 6) {
                                    Image(systemName: preset.actionKind.icon)
                                        .font(.system(size: 11, weight: .semibold))
                                        .foregroundColor(preset.actionKind.color)
                                        .accessibilityHidden(true)
                                    StatusBadgePill(text: preset.actionKind.shortLabel, color: preset.actionKind.color)
                                    Spacer(minLength: 4)
                                    Image(systemName: "plus.circle")
                                        .font(.system(size: 12))
                                        .foregroundColor(BunnyPalette.muted)
                                        .accessibilityHidden(true)
                                }
                                Text(preset.title)
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundColor(BunnyPalette.text)
                                    .lineLimit(1)
                                Text(preset.scheduleSummary)
                                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                                    .foregroundColor(BunnyPalette.glow)
                                    .lineLimit(1)
                                Text(preset.description)
                                    .font(.system(size: 11.5))
                                    .foregroundColor(BunnyPalette.muted)
                                    .lineLimit(2)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 0)
                            }
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                            .padding(11)
                            .background(BunnyPalette.field.opacity(0.92))
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(
                                        LinearGradient(
                                            colors: [Color.white.opacity(0.14), preset.actionKind.color.opacity(0.24), Color.white.opacity(0.05)],
                                            startPoint: .topLeading,
                                            endPoint: .bottomTrailing
                                        ),
                                        lineWidth: 1
                                    )
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Use preset: \(preset.title), \(preset.scheduleSummary)")
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

// MARK: - Inline Visual Builder Panel

struct AutomationStudioPanel: View {
    @ObservedObject var store: AppStore

    private var isEditing: Bool { store.automationEditingId != nil }
    private var saving: Bool { store.automationsBusy.contains("studio-save") }

    var body: some View {
        let form = store.automationStudioForm
        GlassCard(cornerRadius: 14, padding: 16, elevation: .md, accentTint: form.actionKind.color) {
            VStack(alignment: .leading, spacing: 14) {
                header(form)

                Divider().overlay(BunnyPalette.border)

                actionSection(form)

                Divider().overlay(BunnyPalette.border)

                scheduleSection(form)

                if store.automationStudioPreviewBusy || store.automationStudioPreview != nil {
                    previewSection
                }

                if let error = store.automationStudioError, !error.isEmpty {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.system(size: 12))
                            .foregroundColor(BunnyPalette.warning)
                            .accessibilityHidden(true)
                        Text(error)
                            .font(.system(size: 12))
                            .foregroundColor(BunnyPalette.warning)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(BunnyPalette.warning.opacity(0.10))
                    .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(BunnyPalette.warning.opacity(0.32), lineWidth: 1))
                }

                footer
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func header(_ form: AutomationStudioForm) -> some View {
        HStack(alignment: .center, spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(form.actionKind.color.opacity(0.16))
                    .frame(width: 32, height: 32)
                Image(systemName: form.actionKind.icon)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundColor(form.actionKind.color)
            }
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                Text(isEditing ? "Edit automation" : "New automation")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundColor(BunnyPalette.text)
                Text(isEditing ? "Update what runs or when it runs, then save to approve." : "Set what Bunny should do and when. Nothing runs until you start it.")
                    .font(.system(size: 11.5))
                    .foregroundColor(BunnyPalette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: 8)

            Button {
                store.closeAutomationStudio()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(BunnyPalette.muted)
                    .frame(width: 26, height: 26)
                    .background(BunnyPalette.field.opacity(0.9))
                    .clipShape(Circle())
                    .overlay(Circle().strokeBorder(BunnyPalette.border, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Close automation builder")
        }
    }

    private func actionSection(_ form: AutomationStudioForm) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Action")
                .font(.system(size: 11, weight: .semibold, design: .monospaced))
                .foregroundColor(BunnyPalette.muted)

            SegmentedFieldDock(
                options: AutomationActionKind.allCases,
                selection: $store.automationStudioForm.actionKind,
                label: { $0.label },
                icon: { $0.icon }
            )

            Text(form.actionKind.helperText)
                .font(.system(size: 11.5))
                .foregroundColor(BunnyPalette.muted)
                .fixedSize(horizontal: false, vertical: true)

            VStack(alignment: .leading, spacing: 5) {
                Text("Title")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundColor(BunnyPalette.text)
                TextField("Morning brief", text: $store.automationStudioForm.title)
                    .glassInputWell()
                    .accessibilityLabel("Automation title")
            }

            VStack(alignment: .leading, spacing: 5) {
                HStack {
                    Text(form.actionKind.promptLabel)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(BunnyPalette.text)
                    Spacer()
                    Text("\(form.prompt.count)/\(form.actionKind.maxPromptLength)")
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundColor(form.prompt.count > form.actionKind.maxPromptLength ? BunnyPalette.warning : BunnyPalette.subtle)
                }
                TextField(form.actionKind.promptPlaceholder, text: $store.automationStudioForm.prompt, axis: .vertical)
                    .lineLimit(2...5)
                    .glassInputWell()
                    .accessibilityLabel(form.actionKind.promptLabel)
            }

            if form.actionKind == .goal {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Run duration")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(BunnyPalette.text)
                    HStack(spacing: 6) {
                        ForEach(AutomationStudioForm.goalHourOptions, id: \.hours) { option in
                            let selected = abs(form.goalHours - option.hours) < 0.01
                            Button(option.label) {
                                store.automationStudioForm.goalHours = option.hours
                            }
                            .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.positive, active: selected))
                            .font(.system(size: 11.5, weight: selected ? .semibold : .medium))
                            .accessibilityLabel("Goal duration \(option.label)")
                        }
                    }
                }
            }

            if !store.projects.isEmpty {
                projectRow(form)
            }
        }
    }

    @ViewBuilder
    private func projectRow(_ form: AutomationStudioForm) -> some View {
        let projectItems: [(id: String, name: String)] = [("personal", "Personal")] + store.projects.compactMap { row in
            let id = jsonStr(row, "id")
            let name = jsonStr(row, "name", default: id)
            return id.isEmpty || id == "personal" ? nil : (id, name)
        }
        if isEditing {
            let label = projectItems.first(where: { $0.id == form.projectId })?.name ?? form.projectId
            Text("Project: \(label)")
                .font(.system(size: 11.5))
                .foregroundColor(BunnyPalette.muted)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                Text("Project")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundColor(BunnyPalette.text)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(projectItems, id: \.id) { item in
                            let selected = form.projectId == item.id
                            Button(item.name) {
                                store.automationStudioForm.projectId = item.id
                            }
                            .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.glow, active: selected))
                            .font(.system(size: 11.5, weight: selected ? .semibold : .medium))
                        }
                    }
                }
            }
        }
    }

    private func scheduleSection(_ form: AutomationStudioForm) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Schedule")
                .font(.system(size: 11, weight: .semibold, design: .monospaced))
                .foregroundColor(BunnyPalette.muted)

            SegmentedFieldDock(
                options: AutomationTriggerKind.allCases,
                selection: $store.automationStudioForm.triggerKind,
                label: { $0.label },
                icon: { $0.icon }
            )

            switch form.triggerKind {
            case .daily:
                dailyControls(form)
            case .interval:
                intervalControls(form)
            case .monthly:
                monthlyControls(form)
            case .once:
                onceControls(form)
            }

            Text("Time zone: \(form.timeZone)")
                .font(.system(size: 11))
                .foregroundColor(BunnyPalette.subtle)
        }
    }

    private func dailyControls(_ form: AutomationStudioForm) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            timeFieldRow(label: "Time (24-hour)", binding: $store.automationStudioForm.time)
            weekdaySelector(form)
        }
    }

    private func intervalControls(_ form: AutomationStudioForm) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Repeat every")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundColor(BunnyPalette.text)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(AutomationStudioForm.intervalOptions, id: \.minutes) { option in
                            let selected = form.everyMinutes == option.minutes
                            Button(option.label) {
                                store.automationStudioForm.everyMinutes = option.minutes
                            }
                            .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.glow, active: selected))
                            .font(.system(size: 11.5, weight: selected ? .semibold : .medium))
                            .accessibilityLabel("Repeat every \(option.label)")
                        }
                    }
                }
            }

            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("From")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(BunnyPalette.text)
                    TextField("09:00", text: $store.automationStudioForm.startTime)
                        .font(.system(size: 12.5, design: .monospaced))
                        .glassInputWell()
                        .frame(width: 96)
                        .accessibilityLabel("Window start time")
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text("To")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(BunnyPalette.text)
                    TextField("17:00", text: $store.automationStudioForm.endTime)
                        .font(.system(size: 12.5, design: .monospaced))
                        .glassInputWell()
                        .frame(width: 96)
                        .accessibilityLabel("Window end time")
                }
                Spacer(minLength: 0)
            }

            weekdaySelector(form)
        }
    }

    private func monthlyControls(_ form: AutomationStudioForm) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Day of month")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(BunnyPalette.text)
                    HStack(spacing: 6) {
                        Button {
                            store.automationStudioForm.monthlyDay = max(1, form.monthlyDay - 1)
                        } label: {
                            Image(systemName: "minus")
                                .font(.system(size: 11, weight: .semibold))
                                .frame(width: 26, height: 26)
                        }
                        .buttonStyle(GlassSecondaryButtonStyle())
                        .disabled(form.monthlyDay <= 1)
                        .accessibilityLabel("Previous day of month")

                        Text("Day \(form.monthlyDay)")
                            .font(.system(size: 12.5, weight: .semibold, design: .monospaced))
                            .foregroundColor(BunnyPalette.text)
                            .frame(minWidth: 58)

                        Button {
                            store.automationStudioForm.monthlyDay = min(31, form.monthlyDay + 1)
                        } label: {
                            Image(systemName: "plus")
                                .font(.system(size: 11, weight: .semibold))
                                .frame(width: 26, height: 26)
                        }
                        .buttonStyle(GlassSecondaryButtonStyle())
                        .disabled(form.monthlyDay >= 31)
                        .accessibilityLabel("Next day of month")

                        ForEach([(1, "1st"), (15, "15th"), (31, "Last")], id: \.0) { presetDay, label in
                            let selected = form.monthlyDay == presetDay
                            Button(label) {
                                store.automationStudioForm.monthlyDay = presetDay
                            }
                            .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.glow, active: selected))
                            .font(.system(size: 11, weight: selected ? .semibold : .medium))
                        }
                    }
                }
                Spacer(minLength: 0)
            }
            timeFieldRow(label: "Time (24-hour)", binding: $store.automationStudioForm.time)
        }
    }

    private func onceControls(_ form: AutomationStudioForm) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .bottom, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Date (YYYY-MM-DD)")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(BunnyPalette.text)
                    TextField("2026-12-28", text: $store.automationStudioForm.onceDate)
                        .font(.system(size: 12.5, design: .monospaced))
                        .glassInputWell()
                        .frame(width: 132)
                        .accessibilityLabel("Run date")
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text("Time (24-hour)")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(BunnyPalette.text)
                    TextField("08:00", text: $store.automationStudioForm.time)
                        .font(.system(size: 12.5, design: .monospaced))
                        .glassInputWell()
                        .frame(width: 96)
                        .accessibilityLabel("Run time")
                }
                Spacer(minLength: 0)
            }

            HStack(spacing: 6) {
                ForEach([(1, "Tomorrow"), (3, "In 3 days"), (7, "Next week")], id: \.0) { offset, label in
                    let candidate = AutomationStudioForm.defaultOnceDate(daysAhead: offset)
                    Button(label) {
                        store.automationStudioForm.onceDate = candidate
                    }
                    .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.glow, active: form.onceDate == candidate))
                    .font(.system(size: 11, weight: form.onceDate == candidate ? .semibold : .medium))
                }
            }
        }
    }

    private func timeFieldRow(label: String, binding: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(label)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundColor(BunnyPalette.text)
            HStack(spacing: 8) {
                TextField("08:00", text: binding)
                    .font(.system(size: 12.5, design: .monospaced))
                    .glassInputWell()
                    .frame(width: 96)
                    .accessibilityLabel(label)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(["08:00", "08:30", "09:00", "12:00", "17:00", "20:00"], id: \.self) { presetTime in
                            let selected = binding.wrappedValue == presetTime
                            Button(presetTime) {
                                binding.wrappedValue = presetTime
                            }
                            .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.glow, active: selected))
                            .font(.system(size: 11, weight: selected ? .semibold : .medium, design: .monospaced))
                        }
                    }
                }
            }
        }
    }

    private func weekdaySelector(_ form: AutomationStudioForm) -> some View {
        let allDays: Set<Int> = [0, 1, 2, 3, 4, 5, 6]
        let weekdaySet: Set<Int> = [1, 2, 3, 4, 5]
        let isEveryDay = form.weekdays.isEmpty || form.weekdays == allDays
        let isWeekdays = form.weekdays == weekdaySet

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text("Days")
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundColor(BunnyPalette.text)
                Button("Every day") {
                    store.automationStudioForm.weekdays = allDays
                }
                .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.glow, active: isEveryDay))
                .font(.system(size: 10.5, weight: isEveryDay ? .semibold : .medium))

                Button("Weekdays") {
                    store.automationStudioForm.weekdays = weekdaySet
                }
                .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.glow, active: isWeekdays))
                .font(.system(size: 10.5, weight: isWeekdays ? .semibold : .medium))
                Spacer(minLength: 0)
            }

            HStack(spacing: 5) {
                ForEach(AutomationStudioForm.weekdayLabels, id: \.day) { item in
                    let active = form.weekdays.isEmpty ? true : form.weekdays.contains(item.day)
                    Button(item.short) {
                        var next = form.weekdays.isEmpty ? allDays : form.weekdays
                        if next.contains(item.day) {
                            next.remove(item.day)
                        } else {
                            next.insert(item.day)
                        }
                        store.automationStudioForm.weekdays = next
                    }
                    .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.action, active: active))
                    .font(.system(size: 11, weight: active ? .semibold : .medium))
                    .accessibilityLabel("Toggle \(item.full)")
                    .accessibilityValue(active ? "Selected" : "Not selected")
                }
            }
        }
    }

    private var previewSection: some View {
        let preview = store.automationStudioPreview ?? [:]
        let time = OwnerTime()
        let nextRuns = jsonArray(preview, "next")
        let willDo = preview["willDo"] as? [String] ?? []
        let reads = preview["reads"] as? [String] ?? []
        let problems = preview["problems"] as? [String] ?? []
        let expiresAt = jsonDouble(preview, "expiresAt")
        let approvalUntil = jsonDouble(preview, "approvalUntil")

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Preview")
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .foregroundColor(BunnyPalette.glow)
                if store.automationStudioPreviewBusy {
                    ProgressView().controlSize(.small)
                }
                Spacer()
            }

            if !nextRuns.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    Text(nextRuns.count == 1 ? "Next run" : "Next \(nextRuns.count) runs")
                        .font(.system(size: 11))
                        .foregroundColor(BunnyPalette.muted)
                    ForEach(Array(nextRuns.prefix(3).enumerated()), id: \.offset) { _, run in
                        Text(time.full(jsonDouble(run, "at")))
                            .font(.system(size: 12, weight: .medium))
                            .foregroundColor(BunnyPalette.text)
                        let note = jsonStr(run, "note")
                        if !note.isEmpty {
                            Text(note)
                                .font(.system(size: 11))
                                .foregroundColor(BunnyPalette.warning)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }

            if !willDo.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("What it does")
                        .font(.system(size: 11))
                        .foregroundColor(BunnyPalette.muted)
                    ForEach(willDo, id: \.self) { line in
                        Text(line)
                            .font(.system(size: 11.5))
                            .foregroundColor(BunnyPalette.text)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }

            if !reads.isEmpty {
                Text("Reads: " + reads.joined(separator: ", "))
                    .font(.system(size: 11.5))
                    .foregroundColor(BunnyPalette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if expiresAt > 0 {
                let reapprove = approvalUntil > 0 && approvalUntil < expiresAt ? " Bunny asks you again on \(time.day(approvalUntil))." : ""
                Text("Runs until \(time.day(expiresAt)).\(reapprove)")
                    .font(.system(size: 11))
                    .foregroundColor(BunnyPalette.muted)
            }

            ForEach(problems, id: \.self) { problem in
                Text(problem)
                    .font(.system(size: 11.5))
                    .foregroundColor(BunnyPalette.warning)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .insetGlassWell(cornerRadius: 10)
    }

    private var footer: some View {
        AdaptiveToolbar(spacing: 10) {
            Button {
                Task { await store.previewAutomationStudio() }
            } label: {
                HStack(spacing: 6) {
                    if store.automationStudioPreviewBusy {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "eye")
                            .font(.system(size: 11.5))
                    }
                    Text("Preview runs")
                }
            }
            .buttonStyle(GlassSecondaryButtonStyle())
            .disabled(store.automationStudioPreviewBusy || saving || !store.connected)
            .accessibilityLabel("Preview next runs")
        } trailing: {
            HStack(spacing: 8) {
                Button("Cancel") {
                    store.closeAutomationStudio()
                }
                .buttonStyle(GlassSecondaryButtonStyle())
                .disabled(saving)

                Button {
                    Task { await store.saveAutomationStudio() }
                } label: {
                    HStack(spacing: 6) {
                        if saving {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: isEditing ? "checkmark" : "play.fill")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        Text(isEditing ? "Save changes" : "Start automation")
                    }
                }
                .buttonStyle(GlassPrimaryButtonStyle())
                .disabled(saving || !store.connected)
                .accessibilityLabel(isEditing ? "Save automation changes" : "Start automation")
            }
        }
    }
}

// MARK: - Expandable Run History Timeline

struct AutomationRunHistoryView: View {
    let runs: [[String: Any]]
    var time: OwnerTime = OwnerTime()

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if runs.isEmpty {
                Text("No runs recorded yet.")
                    .font(.system(size: 11.5))
                    .foregroundColor(BunnyPalette.muted)
            } else {
                ForEach(Array(runs.enumerated()), id: \.offset) { _, run in
                    let outcome = AutomationSpecBuilder.runOutcomeLabel(jsonStr(run, "outcome"))
                    let at = jsonDouble(run, "at")
                    let manual = jsonBool(run, "manual")
                    let reason = jsonStr(run, "reason")
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(at > 0 ? time.short(at) : "Unknown time")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundColor(BunnyPalette.muted)
                            .fixedSize()
                        StatusBadgePill(text: outcome.label, color: outcome.color)
                        if manual {
                            StatusBadgePill(text: "Manual", color: BunnyPalette.glow)
                        }
                        if !reason.isEmpty {
                            Text(reason)
                                .font(.system(size: 11.5))
                                .foregroundColor(BunnyPalette.text.opacity(0.88))
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 0)
                    }
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .insetGlassWell(cornerRadius: 8)
    }
}
