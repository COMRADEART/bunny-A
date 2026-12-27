import AppKit
import SwiftUI

/// Settings > Errors. The Host collects what did not work and keeps the list; the app shows it, says when something new
/// is on it, and tells the Host about its own crashes. Nothing here leaves this Mac.

/// A report in plain words (pure, exercised by UITests).
enum ErrorWords {
    static func isFixed(_ report: [String: Any]) -> Bool { jsonStr(report, "status") == "fixed" }
    /// Fixed words of the Host, such as "Approving a mission" or "A task".
    static func what(_ report: [String: Any]) -> String { jsonStr(report, "what").isEmpty ? "Something" : jsonStr(report, "what") }
    static func badge(_ report: [String: Any]) -> (word: String, color: Color) {
        if isFixed(report) { return ("Fixed", BunnyPalette.positive) }
        return jsonInt(report, "reopened") > 0 ? ("Came back", BunnyPalette.negative) : ("Open", BunnyPalette.warning)
    }
    static func message(_ what: String) -> String { "\(what.isEmpty ? "Something" : what) did not work. See Settings > Errors." }

    /// How often, when and in which version.
    static func times(_ report: [String: Any], _ time: OwnerTime = OwnerTime()) -> String {
        let count = jsonInt(report, "count"), last = time.short(jsonDouble(report, "lastAt"))
        let when = count > 1 ? "\(count) times, first \(time.short(jsonDouble(report, "firstAt"))), last \(last)" : "Once, \(last)"
        let version = version(report)
        return version.isEmpty ? when : "\(when) · Version \(version)"
    }
    private static func version(_ report: [String: Any]) -> String {
        let first = jsonStr(report, "version"), last = jsonStr(report, "lastVersion")
        return first == last || last.isEmpty ? first : first.isEmpty ? last : "\(first), last in \(last)"
    }

    /// For whoever repairs it. The times are written out, because the text may be read much later.
    static func copied(_ report: [String: Any], zone: TimeZone = .current) -> String {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = zone
        format.dateFormat = "yyyy-MM-dd HH:mm"
        func time(_ key: String) -> String { format.string(from: Date(timeIntervalSince1970: jsonDouble(report, key) / 1000)) }
        let count = jsonInt(report, "count"), back = jsonInt(report, "reopened"), stack = jsonStr(report, "stack")
        return ([
            "\(what(report)) did not work.",
            "Why: \(jsonStr(report, "why"))",
            "Where: \(jsonStr(report, "where")) (\(jsonStr(report, "kind")))",
            "When: \(count > 1 ? "\(count) times, first \(time("firstAt")), last" : "once,") \(time("lastAt")) (\(zone.identifier))",
            "Version: \(version(report))",
            "Status: \(jsonStr(report, "status"))\(back > 0 ? ", came back \(back) time\(back == 1 ? "" : "s")" : "")",
            "Report: \(jsonStr(report, "id"))",
        ] + (stack.isEmpty ? [] : ["Stack:", stack])).joined(separator: "\n")
    }
}

/// Why the list could not be read.
enum ErrorsAway: Equatable {
    case noAnswer(String), olderHost

    /// `listed` when the list from before is still shown.
    func text(listed: Bool) -> String {
        switch self {
        case .noAnswer(let why): return "Bunny's service does not answer\(listed ? ". This is how the list was the last time." : ", so the errors cannot be shown.") \(why)"
        case .olderHost: return "Bunny's service is older than this app and does not note errors yet. It needs the update."
        }
    }
}

extension AppStore {
    /// In place of the list, or above it when it may be out of date.
    var errorsHint: (text: String, warns: Bool)? {
        if let errorsAway { return (errorsAway.text(listed: errorReports?.isEmpty == false), true) }
        guard let errorReports else { return ("Reading the list…", false) }
        return errorReports.isEmpty ? ("No errors. Bunny notes them here by itself.", false) : nil
    }

    func loadErrors() async {
        errorsAsked += 1
        let asked = errorsAsked
        let res = await sendCommand("errors.list", data: [:])
        // Leaving the page cancels the request, and a later one knows better.
        guard asked == errorsAsked, !Task.isCancelled else { return }
        if res.ok, let data = jsonDict(res.data, "data"), data["reports"] is [Any] {
            errorReports = jsonArray(data, "reports")
            errorsAway = nil
        } else {
            // Reading the list cannot fail on a Host that has one: a Host that says so does not know the command.
            errorsAway = jsonStr(res.data, "code") == "FAILED" ? .olderHost : .noAnswer(res.error ?? "It sent no list.")
        }
    }

    func setError(_ report: [String: Any], fixed: Bool) async {
        await changeErrors(jsonStr(report, "id"), report, fixed ? "errors.fixed" : "errors.reopen", ["id": jsonStr(report, "id")], problem: fixed ? "Not marked as fixed" : "Not opened again")
    }
    func clearFixedErrors() async { await changeErrors("clear", [:], "errors.clear_fixed", [:], problem: "Not cleared") }

    private func changeErrors(_ key: String, _ report: [String: Any], _ action: String, _ data: [String: Any], problem: String) async {
        guard errorsBusy.insert(key).inserted else { return }
        defer { errorsBusy.remove(key) }
        let res = await sendCommand(action, data: data)
        errorProblem = res.ok ? nil : (report, "\(problem): \(res.error ?? "Bunny did not say why.")")
        await loadErrors()
    }
    /// It is over as soon as the report is in another state than when the button was pressed. An empty report asks about "Clear fixed".
    func errorProblem(of report: [String: Any]) -> String? {
        errorProblem.flatMap { jsonStr($0.report, "id") == jsonStr(report, "id") && jsonStr($0.report, "status") == jsonStr(report, "status") ? $0.text : nil }
    }

    func copyError(_ report: [String: Any]) {
        pasteboard.clearContents()
        pasteboard.setString(ErrorWords.copied(report), forType: .string)
        showToast("Copied to clipboard")
    }

    /// One live event from the Host. Its detail is what did not work, and nothing else.
    func errorReported(_ event: [String: Any]) {
        guard jsonStr(event, "type") == "error.reported" else { return }
        errorsReload?.cancel()
        errorsReload = Task {
            try? await Task.sleep(nanoseconds: 300_000_000)
            if !Task.isCancelled { await loadErrors() }
        }
        let now = clock()
        // A reminder is said only once, so it is not replaced.
        guard MacNotices.fresh(jsonDouble(event, "at"), now: now), now.timeIntervalSince(errorSaidAt) >= 60, toastMessage?.hasPrefix("Reminder: ") != true else { return }
        errorSaidAt = now
        showToast(ErrorWords.message(jsonStr(event, "detail")), seconds: 8)
    }

    // MARK: Crashes of this app

    /// Called at the start. The very first one only remembers the time: older crashes are no news.
    func watchCrashes(in folders: [URL]) {
        crashFolders = folders
        guard config.crashesToldAt == nil else { return }
        config.crashesToldAt = clock().timeIntervalSince1970 * 1000
        config.save()
    }

    /// Once the Host is connected. A crash counts as told after the Host has taken it; the others are tried again when it is
    /// connected the next time.
    func tellCrashes() async {
        guard !crashFolders.isEmpty, let told = config.crashesToldAt else { return }
        let folders = crashFolders
        crashFolders = []
        let crashes = await Task.detached(priority: .utility) { CrashFiles.newer(than: told, in: folders) }.value
        for crash in crashes {
            let res = await sendCommand("errors.report", data: ["kind": "app_crash", "why": crash.why, "stack": crash.stack, "at": Int(crash.at), "version": crash.version])
            guard res.ok else { crashFolders = folders; return }
            config.crashesToldAt = crash.at
            config.save()
        }
    }
}

/// What the Host gets to know about a crash.
struct AppCrash: Equatable, Sendable {
    /// Milliseconds, as everywhere on the Host.
    let at: Double
    let why: String
    let stack: String
    let version: String
}

/// The files macOS writes when a program crashes. Only Bunny's own are opened, and only the kind of the crash and the names of
/// the first functions are taken from them.
enum CrashFiles {
    /// macOS moves a file to "Retired" within a day.
    static var folders: [URL] {
        let reports = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/DiagnosticReports", isDirectory: true)
        return [reports, reports.appendingPathComponent("Retired", isDirectory: true)]
    }
    private static let largest = 4_000_000

    /// The oldest first. What cannot be read is passed over.
    static func newer(than told: Double, in folders: [URL]) -> [AppCrash] {
        folders.flatMap { (try? FileManager.default.contentsOfDirectory(at: $0, includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey])) ?? [] }
            .filter { $0.lastPathComponent.range(of: #"^BunnyA-\d{4}-\d\d-\d\d-\d{6}(\.\d+)?\.ips$"#, options: .regularExpression) != nil }
            .filter {
                // A link is no regular file, so nothing outside the folder is opened.
                guard let file = try? $0.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]) else { return false }
                return file.isRegularFile == true && file.fileSize ?? .max <= largest
            }
            .compactMap { (try? Data(contentsOf: $0)).flatMap(read) }
            .filter { $0.at > told }
            .sorted { $0.at < $1.at }
    }

    /// The first line is a small JSON object about the file, the rest a large one about the crash.
    static func read(_ file: Data) -> AppCrash? {
        guard let end = file.firstIndex(of: UInt8(ascii: "\n")),
              let head = (try? JSONSerialization.jsonObject(with: file[..<end])) as? [String: Any],
              let body = (try? JSONSerialization.jsonObject(with: file[(end + 1)...])) as? [String: Any],
              let at = time(jsonStr(body, "captureTime")) ?? time(jsonStr(head, "timestamp")) else { return nil }
        let exception = jsonDict(body, "exception") ?? [:], type = jsonStr(exception, "type"), signal = jsonStr(exception, "signal")
        let why = type.isEmpty ? jsonStr(jsonDict(body, "termination") ?? [:], "indicator") : signal.isEmpty ? type : "\(type) (\(signal))"
        guard !why.isEmpty else { return nil }
        let ran = jsonStr(head, "app_version"), runs = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        return AppCrash(at: at, why: String(why.prefix(200)), stack: stack(body), version: ran.isEmpty ? runs ?? "unknown" : String(ran.prefix(40)))
    }

    /// Up to twelve lines "<image> <symbol>" of the thread that crashed, each short enough for all of them to fit.
    private static func stack(_ body: [String: Any]) -> String {
        func item(_ list: Any?, _ at: Int) -> [String: Any] {
            guard let list = list as? [Any], list.indices.contains(at) else { return [:] }
            return list[at] as? [String: Any] ?? [:]
        }
        let lines = jsonArray(item(body["threads"], jsonInt(body, "faultingThread", default: -1)), "frames").prefix(12).map { frame in
            let image = jsonStr(item(body["usedImages"], jsonInt(frame, "imageIndex", default: -1)), "name", default: "?")
            return String("\(image) \(jsonStr(frame, "symbol", default: "?"))".prefix(160))
        }
        // The Host does not take an empty text.
        return lines.isEmpty ? "No functions were recorded." : lines.joined(separator: "\n")
    }

    /// "2026-12-27 08:46:38.5341 -0500" in milliseconds.
    private static func time(_ text: String) -> Double? {
        let parts = text.split(separator: " ")
        guard parts.count == 3 else { return nil }
        let clock = parts[1].split(separator: ".")
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy-MM-dd HH:mm:ss Z"
        guard let whole = format.date(from: "\(parts[0]) \(clock.first ?? "") \(parts[2])") else { return nil }
        let rest = clock.count > 1 ? Double("0.\(clock[1])") ?? 0 : 0
        return whole.timeIntervalSince1970 * 1000 + (rest * 1000).rounded(.down)
    }
}

// MARK: - Views

struct ErrorsScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        let reports = store.errorReports ?? []
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 12) {
                        Text("Errors").font(.system(size: 24, weight: .bold))
                        Spacer()
                        if reports.contains(where: ErrorWords.isFixed) {
                            Button("Clear fixed") { Task { await store.clearFixedErrors() } }
                                .buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small)
                                .disabled(store.errorsBusy.contains("clear"))
                                .accessibilityLabel("Clear fixed errors from the list")
                        }
                    }
                    Text("This list stays on this Mac. To have the errors repaired, tell Claude Code: fix the errors.")
                        .font(.system(size: 12.5)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    if let problem = store.errorProblem(of: [:]) { ErrorNote(text: problem) }
                }
                if let hint = store.errorsHint {
                    GlassCard {
                        HStack(spacing: 12) {
                            Text(hint.text).font(.system(size: 12.5)).foregroundColor(hint.warns ? BunnyPalette.warning : BunnyPalette.text).fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                            if hint.warns {
                                Button("Try again") { Task { await store.loadErrors() } }
                                    .buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small).fixedSize().accessibilityLabel("Read the list of errors again")
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                if !reports.isEmpty {
                    GlassCard {
                        // Not lazy: a lazy stack guesses its height, and the card then cuts off open details.
                        VStack(alignment: .leading, spacing: 8) {
                            ForEach(reports.map { (id: jsonStr($0, "id"), report: $0) }, id: \.id) { ErrorRow(report: $0.report, store: store) }
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
        }
        .task(id: "\(store.connected) \(store.hostEpoch)") { await store.loadErrors() }
    }
}

private struct ErrorNote: View {
    let text: String

    var body: some View {
        Text(text).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
    }
}

struct ErrorRow: View {
    let report: [String: Any]
    @ObservedObject var store: AppStore

    var body: some View {
        let id = jsonStr(report, "id"), what = ErrorWords.what(report), fixed = ErrorWords.isFixed(report), badge = ErrorWords.badge(report)
        let open = store.errorDetailsOpen.contains(id), stack = jsonStr(report, "stack")
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 8) {
                Text(what).font(.system(size: 13, weight: .semibold)).foregroundColor(BunnyPalette.text).fixedSize(horizontal: false, vertical: true)
                StatusBadgePill(text: badge.word, color: badge.color)
            }
            Text(jsonStr(report, "why")).font(.system(size: 12.5)).foregroundColor(BunnyPalette.text).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            Text(ErrorWords.times(report)).font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button(fixed ? "Open again" : "Mark as fixed") { Task { await store.setError(report, fixed: !fixed) } }
                    .buttonStyle(GlassSecondaryButtonStyle())
                    .disabled(store.errorsBusy.contains(id))
                    .accessibilityLabel(fixed ? "Open again: \(what)" : "Mark as fixed: \(what)")
                Button("Copy") { store.copyError(report) }
                    .buttonStyle(GlassSecondaryButtonStyle())
                    .accessibilityLabel("Copy the report: \(what)")
                Button {
                    if open { store.errorDetailsOpen.remove(id) } else { store.errorDetailsOpen.insert(id) }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: open ? "chevron.down" : "chevron.right").font(.system(size: 9.5, weight: .bold)).accessibilityHidden(true)
                        Text("Details").font(.system(size: 11.5, weight: .medium))
                    }
                    .foregroundColor(BunnyPalette.muted).padding(.horizontal, 4).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Details: \(what)")
                .accessibilityValue(open ? "Shown" : "Hidden")
            }
            .controlSize(.small)
            .padding(.top, 2)
            if let problem = store.errorProblem(of: report) { ErrorNote(text: problem) }
            if open {
                Text("Where: \(jsonStr(report, "where"))" + (stack.isEmpty ? "" : "\n\n\(stack)"))
                    .font(.system(size: 11, design: .monospaced)).foregroundColor(BunnyPalette.muted)
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(11)
        .background(BunnyPalette.field)
        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(BunnyPalette.border, lineWidth: 1))
    }
}
