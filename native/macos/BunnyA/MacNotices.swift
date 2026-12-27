import AppKit
import SwiftUI
import UserNotifications

/// Notices on the Mac. The Host decides which event deserves one, words it and gives each one out once; the app asks,
/// shows the answer and opens the right place on a click.

/// Which live events are worth asking about, by category. The Host has the same list (`NOTICE_EVENT_TYPES`); a test compares them.
let noticeTypes: [String: [String]] = [
    "approval_needed": ["approval.required", "mission.approval_required", "mission.permission_required", "agent.waiting_for_approval"],
    "task_completed": ["task.completed", "mission.completed", "ptask.notification", "goal.completed", "securityround.completed", "research.completed"],
    "task_failed": ["task.failed", "mission.failed", "research.failed"],
    "schedule_triggered": ["proactive.notification"],
    "recovery_needed": ["agent.waiting_for_input", "mission.waiting_for_user", "goal.needs_owner"]
]

enum MacNotices {
    static let reminder = "schedule_triggered"
    static let oldest: TimeInterval = 15 * 60

    static func category(of type: String) -> String? { noticeTypes.first { $0.value.contains(type) }?.key }
    /// `at` is the Host's time in milliseconds.
    static func fresh(_ at: Double, now: Date) -> Bool { at > 0 && now.timeIntervalSince1970 - at / 1000 <= oldest }
    /// Whoever looks at Bunny sees everything but the time of a reminder.
    static func shows(_ category: String, inFront: Bool) -> Bool { !inFront || category == reminder }
    static func place(for category: String) -> (tab: WorkstationTab, tasks: TasksSubTab?) {
        switch category {
        case "approval_needed": return (.approvals, nil)
        case reminder: return (.tasks, .automations)
        default: return (.chat, nil)
        }
    }
}

/// What the app needs from macOS. Tests put their own here.
@MainActor
protocol NoticeCenter: AnyObject {
    /// Asks the owner the first time; later it only tells what they answered.
    func ask() async -> Bool
    /// Never asks.
    func allowed() async -> Bool
    func show(id: String, title: String, body: String, category: String) async
}

final class SystemNoticeCenter: NSObject, NoticeCenter, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()
    private let inFront: @MainActor () -> Bool
    private let open: @MainActor (String) -> Void

    /// Nil outside a .app bundle: there `UNUserNotificationCenter.current()` ends the program.
    static func make(bundle: Bundle = .main, inFront: @escaping @MainActor () -> Bool, open: @escaping @MainActor (String) -> Void) -> SystemNoticeCenter? {
        guard bundle.bundleURL.pathExtension == "app", bundle.bundleIdentifier != nil else { return nil }
        return SystemNoticeCenter(inFront: inFront, open: open)
    }

    private init(inFront: @escaping @MainActor () -> Bool, open: @escaping @MainActor (String) -> Void) {
        self.inFront = inFront
        self.open = open
        super.init()
        center.delegate = self
    }

    func ask() async -> Bool { (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false }

    func allowed() async -> Bool { [.authorized, .provisional].contains(await center.notificationSettings().authorizationStatus) }

    func show(id: String, title: String, body: String, category: String) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.threadIdentifier = category
        content.userInfo = ["category": category]
        if category == MacNotices.reminder { content.sound = .default }
        try? await center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let category = notification.request.content.userInfo["category"] as? String ?? ""
        return MacNotices.shows(category, inFront: await inFront()) ? [.banner, .list, .sound] : []
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        await open(response.notification.request.content.userInfo["category"] as? String ?? "")
    }
}

/// Why Mac notifications are off, or show nothing although they are on.
enum NoticeProblem: Equatable {
    case refused, unavailable, offAtHost, notSaved(String)

    /// `on` is the app's own switch: macOS can also take its permission back later.
    func text(on: Bool) -> String {
        switch self {
        case .refused: return "macOS does not allow this. Allow it in System Settings > Notifications > Bunny A\(on ? "." : ", then turn it on here.")"
        case .unavailable: return "This copy of Bunny cannot show notifications. Open the installed app."
        case .offAtHost: return "Notifications were turned off on the browser page. Turn this off and on again to get them back."
        case .notSaved(let why): return "Not turned on: \(why)"
        }
    }
}

extension AppStore {
    /// On only after macOS and the Host both said yes. Off is only for this app: the browser page uses the Host's switch too.
    func setMacNotices(_ on: Bool) async {
        guard on else {
            config.macNotices = false
            config.save()
            noticeProblem = nil
            return
        }
        guard !noticesBusy else { return }
        noticesBusy = true
        defer { noticesBusy = false }
        guard let center = noticeCenter else { noticeProblem = .unavailable; return }
        guard await center.ask() else { noticeProblem = .refused; return }
        let res = await sendCommand("notification.prefs", data: ["prefs": ["enabled": true]])
        guard res.ok else { noticeProblem = .notSaved(res.error ?? "Bunny did not answer."); return }
        config.macNotices = true
        config.save()
        noticeProblem = nil
    }

    /// The owner may have changed the permission in System Settings meanwhile.
    func checkNotices() async {
        guard let center = noticeCenter else { return }
        let allowed = await center.allowed()
        if config.macNotices && !allowed { noticeProblem = .refused } else if allowed && noticeProblem == .refused { noticeProblem = nil }
    }

    func openNoticeSettings() {
        let page = "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(Bundle.main.bundleIdentifier ?? "ai.bunny.workstation.macos")"
        if let url = URL(string: page) { NSWorkspace.shared.open(url) }
    }

    /// One live event from the Host.
    func notice(_ event: [String: Any], now: Date = Date()) async {
        guard let category = MacNotices.category(of: jsonStr(event, "type")), MacNotices.fresh(jsonDouble(event, "at"), now: now) else { return }
        let reminder = category == MacNotices.reminder
        guard config.macNotices else {
            if reminder { await remindInside(now: now) }
            return
        }
        guard MacNotices.shows(category, inFront: inFront()) else { return }
        // Asked before the Host is: it gives each notice out once, and one that macOS then hides would be lost.
        guard let center = noticeCenter, await center.allowed() else {
            noticeProblem = noticeCenter == nil ? .unavailable : .refused
            if reminder { await remindInside(now: now) }
            return
        }
        let res = await sendCommand("notification.decide", data: ["sequence": jsonInt(event, "sequence")])
        let said = jsonDict(res.data, "data") ?? [:], decision = jsonDict(said, "decision") ?? [:]
        let offAtHost = jsonStr(decision, "suppressedReason") == "disabled_globally"
        if offAtHost { noticeProblem = .offAtHost } else if res.ok && !decision.isEmpty && noticeProblem != nil { noticeProblem = nil }
        if res.ok, jsonBool(decision, "deliver") {
            await center.show(id: jsonStr(decision, "dedupKey"), title: jsonStr(decision, "bannerTitle"), body: jsonStr(decision, "bannerBody"),
                              category: jsonStr(said, "category", default: category))
        } else if reminder, !res.ok || offAtHost {
            await remindInside(now: now)
        }
    }

    /// Without a banner, a reminder is said inside the app: at once, or when Bunny comes to the front.
    private func remindInside(now: Date) async {
        await refreshState()
        let due = automationNotices.filter { row in
            let shownAt = max(jsonDouble(row, "at"), jsonDouble(row, "deliverAt"), jsonDouble(row, "snoozedUntil"))
            return jsonStr(row, "category") == "reminder_due" && MacNotices.fresh(shownAt, now: now)
                && toldReminders.insert("\(jsonStr(row, "key")) \(Int(shownAt))").inserted
        }
        waitingReminders = due.map { jsonStr($0, "reason", default: jsonStr($0, "title")) } + waitingReminders
        if inFront() { sayWaitingReminders() }
    }

    func sayWaitingReminders() {
        guard let newest = waitingReminders.first else { return }
        let more = waitingReminders.count - 1
        waitingReminders = []
        showToast("Reminder: \(newest)" + (more > 0 ? " (\(more) more under Tasks > Automations)" : ""), seconds: 12)
    }

    func openNotice(_ category: String) {
        let place = MacNotices.place(for: category)
        if let tasks = place.tasks { tasksSubTab = tasks }
        selectedTab = place.tab
    }
}

/// Settings > General.
struct NoticesCard: View {
    @ObservedObject var store: AppStore

    var body: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 10) {
                Text("Notifications").font(.headline)
                Toggle("Mac notifications", isOn: Binding(get: { store.config.macNotices }, set: { on in Task { await store.setMacNotices(on) } }))
                    .disabled(store.noticesBusy)
                Text("Bunny tells you when work is finished, when it needs you, and when a reminder is due.")
                    .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true)
                NoticeProblemRow(store: store)
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
        .task { await store.checkNotices() }
    }
}

struct NoticeProblemRow: View {
    @ObservedObject var store: AppStore

    var body: some View {
        if let problem = store.noticeProblem {
            HStack(alignment: .center, spacing: 10) {
                Text(problem.text(on: store.config.macNotices)).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning).fixedSize(horizontal: false, vertical: true)
                if problem == .refused {
                    Button("Open System Settings") { store.openNoticeSettings() }.buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small).fixedSize()
                }
            }
        }
    }
}
