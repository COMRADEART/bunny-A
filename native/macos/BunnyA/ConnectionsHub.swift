import AppKit
import SwiftUI

// MARK: - State sync (pure, exercised by UITests)

/// Applies a section-level /state answer to the snapshot the app already holds.
enum StateSync {
    static let header = "x-bunny-sections"

    /// The tags the app holds, or "none" to ask for everything.
    static func tagHeader(_ tags: [String: String]) -> String {
        tags.isEmpty ? "none" : tags.map { "\($0.key)=\($0.value)" }.sorted().joined(separator: ",")
    }

    /// Nil means the answer does not fit what the app holds, so it must ask for everything again.
    static func merge(snapshot: [String: Any], tags: [String: String], reply: [String: Any])
        -> (snapshot: [String: Any], tags: [String: String], visible: Bool)? {
        guard let sections = reply["sections"] as? [String: String],
              let changed = reply["changed"] as? [String: Any] else { return nil }
        var next: [String: Any] = [:]
        for (name, tag) in sections {
            if let value = changed[name] { next[name] = value }
            else if tags[name] == tag, let value = snapshot[name] { next[name] = value }
            else { return nil }
        }
        // Sections no screen shows, and answers where only the Host's clock moved, need no redraw.
        let unseen: Set<String> = ["hostIdentity", "cursor", "instanceId", "samples"]
        let visible = Set(sections.keys) != Set(tags.keys)
            || changed.contains { !unseen.contains($0.key) && !sameApartFromClock(shown($0.key, $0.value), shown($0.key, snapshot[$0.key])) }
        return (next, sections, visible)
    }

    /// The part of a section that is on a screen. A monitor that looked at its file again, for example, changes nothing there.
    private static func shown(_ name: String, _ value: Any?) -> Any? {
        if name == "presentation" {
            // The Host revision changes on every read. Redraw only for actual work changes.
            return ["work": jsonArray(value as? [String: Any] ?? [:], "work")]
        }
        guard name == "proactive", let all = value as? [String: Any] else { return value }
        return AutomationWords.shown(all)
    }

    private static func sameApartFromClock(_ a: Any?, _ b: Any?) -> Bool {
        guard var x = a as? [String: Any], var y = b as? [String: Any] else { return false }
        x["at"] = nil
        y["at"] = nil
        return NSDictionary(dictionary: x).isEqual(to: y)
    }
}

// MARK: - App status (pure, exercised by UITests)

struct AppLinkStatus: Equatable {
    enum Step: Equatable { case none, install, signIn, confirmAccount, resume }
    let label: String
    let detail: String
    let tone: Tone
    let step: Step
    enum Tone { case good, attention, quiet }

    var color: Color {
        switch tone {
        case .good: return BunnyPalette.positive
        case .attention: return BunnyPalette.warning
        case .quiet: return BunnyPalette.muted
        }
    }

    /// Plain-language status from the Host's own record of the app. Never claims more than the Host reported.
    static func describe(_ app: [String: Any], provider: [String: Any]?) -> AppLinkStatus {
        let name = jsonStr(app, "name")
        let found = jsonBool(app, "found")
        switch jsonStr(app, "execution") {
        case "disabled":
            return .init(label: "Paused", detail: "You paused this app. Bunny won't send it work.", tone: .quiet, step: .resume)
        case "routable":
            if !found {
                return .init(label: "Not installed", detail: "Install \(name) on this Mac and Bunny will find it.", tone: .quiet, step: .install)
            }
            switch jsonStr(app, "authentication") {
            case "signed_in", "not_required":
                let availability = jsonStr(provider ?? [:], "availability", default: "ready")
                if availability == "ready" {
                    return .init(label: "Connected", detail: "Ready to take work from Bunny.", tone: .good, step: .none)
                }
                return .init(label: "Needs attention", detail: jsonStr(provider ?? [:], "detail", default: "The app is signed in but isn't ready."), tone: .attention, step: .none)
            case "account_switched":
                return .init(label: "Different account", detail: "The account changed since you last used it. Confirm it before Bunny sends work.", tone: .attention, step: .confirmAccount)
            default:
                return .init(label: "Sign in needed", detail: "Bunny opens the app's own sign-in in Terminal. It never sees your password.", tone: .attention, step: .signIn)
            }
        default:
            return found
                ? .init(label: "Found", detail: "Installed, but Bunny can't send it work yet.", tone: .quiet, step: .none)
                : .init(label: "Not supported yet", detail: "Bunny can't send work to this app yet.", tone: .quiet, step: .none)
        }
    }

    static func usable(_ app: [String: Any]) -> Bool { ["routable", "disabled"].contains(jsonStr(app, "execution")) }
}

// MARK: - Plan wording (pure, exercised by UITests)

enum PlanWording {
    static func step(_ step: [String: Any], folder: String) -> (icon: String, text: String) {
        let input = jsonDict(step, "input") ?? [:]
        let path = jsonStr(input, "path", default: "a file")
        let model = jsonStr(step, "model", default: "a local model")
        switch jsonStr(step, "kind") {
        case "file.read": return ("doc.text", "Read \(path) from \(folder)")
        case "file.stat": return ("info.circle", "Check that \(path) exists in \(folder)")
        case "local.generate": return ("sparkles", "Write the answer on this Mac with \(model)")
        case "local.review": return ("checkmark.seal", "Check the answer on this Mac with \(model)")
        case let other: return ("gearshape", other.replacingOccurrences(of: ".", with: " "))
        }
    }

    /// Read-only, local-only and limited to one folder. The same envelope is used for planning and for creating.
    static func envelope(rootId: String, model: String, now: Date = Date()) -> [String: Any] {
        [
            "capabilities": ["file.read", "file.stat", "local.generate"],
            "providers": ["ollama"], "localOnly": true, "models": [model], "projectScopes": ["personal"],
            "sideEffects": false, "background": false,
            "budgets": ["maxModelCalls": 10, "maxWallMs": 3_600_000],
            "expiresAt": Int(now.timeIntervalSince1970 * 1000) + 86_400_000,
            "grants": ["files": [["root": rootId, "access": "read"]]]
        ]
    }

    static func request(goal: String, files: [String]) -> String {
        let trimmed = goal.trimmingCharacters(in: .whitespacesAndNewlines)
        return files.isEmpty ? trimmed : trimmed + "\n\nUse these files in the granted folder: " + files.joined(separator: ", ")
    }

    /// The path of a chosen file inside the folder, or nil when it is somewhere else.
    static func relative(_ file: URL, to folder: String) -> String? {
        let root = URL(fileURLWithPath: folder).resolvingSymlinksInPath().path + "/"
        let path = file.resolvingSymlinksInPath().path
        return path.hasPrefix(root) ? String(path.dropFirst(root.count)) : nil
    }

    static func uniqueRootId(_ name: String, taken: Set<String>) -> String {
        let slug = name.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        let base = slug.isEmpty ? "folder" : String(slug.prefix(24))
        var id = base, n = 2
        while taken.contains(id) { id = "\(base)-\(n)"; n += 1 }
        return id
    }
}

// MARK: - Connections hub

struct ConnectionsScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        let usable = store.apps.filter(AppLinkStatus.usable)
        let others = store.apps.filter { !AppLinkStatus.usable($0) }
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                SectionHeadingBar(title: "Connections", subtitle: "Everything Bunny is linked to, in one place") {
                    Button(store.connBusy.contains("discover") ? "Checking…" : "Check all") {
                        Task { await store.connectionAction("discover", key: "discover", data: [:], done: "Connections checked") }
                    }
                    .buttonStyle(GlassSecondaryButtonStyle())
                    .disabled(!store.connected || store.connBusy.contains("discover"))
                }
                TimelineView(.periodic(from: .now, by: 5)) { context in links(now: context.date) }

                Text("Apps Bunny can use").font(.system(size: 14, weight: .semibold)).padding(.top, 4)
                if usable.isEmpty {
                    GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
                        Text(store.connected ? "Looking for apps…" : "Bunny Host isn't connected, so app status isn't available.")
                            .foregroundColor(BunnyPalette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                ForEach(usable.indices, id: \.self) { AppLinkRow(store: store, app: usable[$0]) }
                if let router = store.providers.first(where: { jsonStr($0, "id") == "openrouter" }), jsonStr(router, "availability") != "ready" {
                    plainRow(name: "OpenRouter", label: "Not available on Mac", detail: "It needs a saved API key, and Bunny can't store keys securely on Mac yet.")
                }

                if !others.isEmpty {
                    Text("Not usable yet").font(.system(size: 14, weight: .semibold)).padding(.top, 4)
                    GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Bunny can detect these apps, but can't send them work in this version.")
                                .font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
                            ForEach(others.indices, id: \.self) { index in
                                HStack {
                                    Text(jsonStr(others[index], "name")).font(.system(size: 13))
                                    Spacer()
                                    Text(jsonBool(others[index], "found") ? "Installed" : "Not found")
                                        .font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
                                }
                            }
                        }
                    }
                }
            }
            .padding(18)
        }
        .task(id: store.connected) { if store.connected { await store.loadConnectorRoots() } }
    }

    private func links(now: Date) -> some View {
        let ready = store.apps.filter { AppLinkStatus.usable($0) && store.linkStatus($0).tone == .good }.count
        let phones = store.activeDeviceCount
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: 4), spacing: 12) {
            linkCard("desktopcomputer", "Bunny Host", store.linkSummary(now: now), good: store.connected, action: store.connected ? nil : ("Reconnect", { store.reconnectNow() }))
            linkCard("app.connected.to.app.below.fill", "Apps", store.connected ? "\(ready) ready" : "Unknown", good: ready > 0, action: nil)
            linkCard("folder", "Folders", store.connected ? (store.connectorRoots.isEmpty ? "None added" : "\(store.connectorRoots.count) connected") : "Unknown",
                     good: !store.connectorRoots.isEmpty, action: ("Open", { store.selectedTab = .tasks; store.tasksSubTab = .connected }))
            linkCard("iphone", "Phone", store.connected ? (phones == 0 ? "Not paired" : "\(phones) paired") : "Unknown",
                     good: phones > 0, action: (phones == 0 ? "Set up" : "Open", { store.settingsSubTab = .pairing }))
        }
    }

    private func linkCard(_ icon: String, _ title: String, _ value: String, good: Bool, action: (String, () -> Void)?) -> some View {
        GlassCard(cornerRadius: 12, padding: 12, elevation: .sm) {
            VStack(alignment: .leading, spacing: 6) {
                Image(systemName: icon).foregroundColor(good ? BunnyPalette.positive : BunnyPalette.muted)
                Text(title).font(.system(size: 12, weight: .semibold))
                Text(value).font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted).lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
                if let action {
                    Button(action.0, action: action.1).buttonStyle(.borderless).font(.system(size: 11.5, weight: .medium)).foregroundColor(BunnyPalette.glow)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 92, alignment: .topLeading)
        }
    }

    private func plainRow(name: String, label: String, detail: String) -> some View {
        GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(name).font(.system(size: 14, weight: .semibold))
                    Spacer()
                    StatusBadgePill(text: label, color: BunnyPalette.muted)
                }
                Text(detail).font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
            }
        }
    }
}

struct AppLinkRow: View {
    @ObservedObject var store: AppStore
    let app: [String: Any]

    var body: some View {
        let id = jsonStr(app, "id")
        let status = store.linkStatus(app)
        let busy = store.connBusy.contains(id)
        let version = jsonStr(app, "version")
        let test = jsonDict(app, "lastTest")
        GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Text(jsonStr(app, "name")).font(.system(size: 14, weight: .semibold))
                    StatusBadgePill(text: status.label, color: status.color, showDot: status.tone == .good)
                    Spacer()
                    if busy { ProgressView().controlSize(.small) }
                }
                Text(status.detail).font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if !version.isEmpty {
                    Text(version).font(.system(size: 11)).foregroundColor(BunnyPalette.subtle).lineLimit(1)
                }
                if let test {
                    Text("Last test: \(jsonStr(test, "detail", default: jsonStr(test, "verdict")))")
                        .font(.system(size: 11)).foregroundColor(BunnyPalette.subtle)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: 8) {
                    primary(status.step, id: id)
                    if status.step != .install && status.step != .resume {
                        Button("Test") {
                            Task { await store.connectionAction("harness.test", key: id, data: ["id": id], done: "Test finished") }
                        }.buttonStyle(GlassSecondaryButtonStyle())
                        Button("Pause") {
                            Task { await store.connectionAction("harness.disable", key: id, data: ["id": id], done: "Paused") }
                        }.buttonStyle(GlassSecondaryButtonStyle())
                    }
                }
                .disabled(busy || !store.connected)
            }
        }
    }

    @ViewBuilder private func primary(_ step: AppLinkStatus.Step, id: String) -> some View {
        switch step {
        case .none: EmptyView()
        case .install:
            let source = jsonStr(jsonDict(app, "install") ?? [:], "source", default: jsonStr(app, "manageUrl"))
            if let url = URL(string: source), url.scheme == "https" {
                Button("How to install") { NSWorkspace.shared.open(url) }.buttonStyle(GlassPrimaryButtonStyle())
            }
        case .resume:
            Button("Resume") {
                Task { await store.connectionAction("harness.enable", key: id, data: ["id": id], done: "Resumed") }
            }.buttonStyle(GlassPrimaryButtonStyle())
        case .signIn, .confirmAccount:
            let route = jsonArray(app, "routes").first { jsonBool($0, "dispatch") && jsonStr($0, "connectionId").contains(":native_cli:") }
            if let route {
                let connection = jsonStr(route, "connectionId")
                if step == .signIn {
                    Button("Sign in") {
                        Task { await store.connectionAction("connections.signin.start", key: id, data: ["id": connection], done: "Finish signing in in Terminal, then press Check") }
                    }.buttonStyle(GlassPrimaryButtonStyle())
                    Button("Check") {
                        Task { await store.connectionAction("discover", key: id, data: [:], done: "Checked") }
                    }.buttonStyle(GlassSecondaryButtonStyle())
                } else {
                    Button("Use this account") {
                        Task { await store.connectionAction("connections.accept_account", key: id, data: ["id": connection], done: "Account confirmed") }
                    }.buttonStyle(GlassPrimaryButtonStyle())
                }
            }
        }
    }
}

// MARK: - Connected tasks: folder, goal, review, run

struct ConnectedTaskScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                SectionHeadingBar(title: "Ask about a folder", subtitle: "Bunny reads the files you choose. It can't change them, and nothing leaves this Mac.")
                folderCard
                goalCard
                if let plan = store.pendingPlan { reviewCard(plan) }
                if !store.persistentTasks.isEmpty { tasksCard }
            }
            .padding(18)
        }
        .task(id: store.connected) { if store.connected { await store.loadConnectorRoots() } }
    }

    private func heading(_ number: String, _ title: String) -> some View {
        HStack(spacing: 8) {
            Text(number).font(.system(size: 12, weight: .bold)).foregroundColor(BunnyPalette.bg)
                .frame(width: 20, height: 20).background(BunnyPalette.glow).clipShape(Circle())
            Text(title).font(.system(size: 14, weight: .semibold))
        }
    }

    private var folderCard: some View {
        GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    heading("1", "Choose a folder")
                    Spacer()
                    Button("Add folder…") { store.addConnectorFolder() }.buttonStyle(GlassSecondaryButtonStyle()).disabled(!store.connected)
                }
                if store.connectorRoots.isEmpty {
                    Text(store.connected ? "No folders yet. Add the one you want to ask about." : "Bunny Host isn't connected.")
                        .font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
                }
                ForEach(store.connectorRoots.indices, id: \.self) { index in
                    let root = store.connectorRoots[index]
                    let id = jsonStr(root, "id")
                    let selected = store.activeConnectorRoot.map { jsonStr($0, "id") } == id
                    HStack(spacing: 10) {
                        Button { store.selectConnectorRoot(id) } label: {
                            HStack(spacing: 10) {
                                Image(systemName: selected ? "largecircle.fill.circle" : "circle").foregroundColor(selected ? BunnyPalette.glow : BunnyPalette.muted)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(jsonStr(root, "label")).font(.system(size: 13, weight: .medium)).foregroundColor(BunnyPalette.text)
                                    Text(jsonStr(root, "path")).font(.system(size: 11)).foregroundColor(BunnyPalette.muted).lineLimit(1).truncationMode(.middle)
                                }
                                Spacer(minLength: 0)
                            }.contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        Button("Disconnect") { store.removeConnectorFolder(id) }.buttonStyle(.borderless).foregroundColor(BunnyPalette.muted)
                    }
                }
            }
        }
    }

    private var goalCard: some View {
        GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
            VStack(alignment: .leading, spacing: 10) {
                heading("2", "Say what you want to know")
                TextField("For example: summarise what is still open", text: $store.connGoal).glassInputWell()
                HStack(spacing: 8) {
                    Button(store.connFiles.isEmpty ? "Choose files…" : "Change files…") { store.chooseConnectorFiles() }
                        .buttonStyle(GlassSecondaryButtonStyle()).disabled(store.activeConnectorRoot == nil)
                    Text(store.connFiles.isEmpty ? "Pick up to 4 files for Bunny to read." : store.connFiles.joined(separator: ", "))
                        .font(.system(size: 12)).foregroundColor(BunnyPalette.muted).lineLimit(2)
                    Spacer()
                    if store.connGenerating { ProgressView().controlSize(.small) }
                    Button(store.connGenerating ? "Planning…" : "Make a plan") { Task { await store.planConnectedTask() } }
                        .buttonStyle(GlassPrimaryButtonStyle())
                        .disabled(!store.canPlanConnectedTask)
                }
                if let problem = store.connProblem {
                    Text(problem).font(.system(size: 12)).foregroundColor(BunnyPalette.warning).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func reviewCard(_ plan: [String: Any]) -> some View {
        let spec = jsonDict(plan, "spec") ?? [:]
        let steps = jsonArray(spec, "steps")
        let needsApproval = jsonBool(jsonDict(plan, "review") ?? [:], "approvalRequired")
        return GlassCard(cornerRadius: 14, padding: 14, elevation: .md) {
            VStack(alignment: .leading, spacing: 10) {
                heading("3", "Check the plan")
                Text(jsonStr(spec, "title")).font(.system(size: 13, weight: .medium))
                ForEach(steps.indices, id: \.self) { index in
                    let line = PlanWording.step(steps[index], folder: store.connPlanFolder)
                    Label(line.text, systemImage: line.icon).font(.system(size: 12.5)).foregroundColor(BunnyPalette.text)
                }
                Label("Read-only, this folder only, nothing sent online", systemImage: "lock")
                    .font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
                HStack(spacing: 8) {
                    Button("Run") { Task { await store.runConnectedPlan() } }
                        .buttonStyle(GlassPrimaryButtonStyle()).disabled(!store.connected || store.connBusy.contains("run"))
                    Button("Discard") { store.pendingPlan = nil }.buttonStyle(GlassSecondaryButtonStyle())
                    if needsApproval {
                        Text("It will wait for you in Approvals.").font(.system(size: 12)).foregroundColor(BunnyPalette.warning)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var tasksCard: some View {
        GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
            VStack(alignment: .leading, spacing: 12) {
                Text("Recent tasks").font(.system(size: 14, weight: .semibold))
                ForEach(Array(store.persistentTasks.prefix(10).enumerated()), id: \.offset) { _, task in
                    ConnectedTaskRow(store: store, task: task)
                }
            }
        }
    }
}

struct ConnectedTaskRow: View {
    @ObservedObject var store: AppStore
    let task: [String: Any]

    var body: some View {
        let id = jsonStr(task, "id")
        let state = jsonStr(task, "state")
        let display = jsonStr(task, "display", default: state)
        let progress = jsonDict(task, "progress") ?? [:]
        let trouble = jsonStr(jsonDict(task, "blocked") ?? [:], "detail", default: jsonStr(jsonDict(task, "failure") ?? [:], "detail"))
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(jsonStr(task, "title")).font(.system(size: 13, weight: .medium)).lineLimit(2)
                Spacer()
                StatusBadgePill(text: display, color: display == "Completed" ? BunnyPalette.positive : trouble.isEmpty ? BunnyPalette.glow : BunnyPalette.warning)
            }
            Text("\(jsonInt(progress, "done")) of \(jsonInt(progress, "total")) steps done").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
            if !trouble.isEmpty {
                Text(trouble).font(.system(size: 12)).foregroundColor(BunnyPalette.warning).fixedSize(horizontal: false, vertical: true)
            }
            if let answer = store.connResults[id] {
                Text(answer).font(.system(size: 12.5)).textSelection(.enabled)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading).insetGlassWell(cornerRadius: 10)
            }
            HStack(spacing: 8) {
                if state == "COMPLETED" && store.connResults[id] == nil {
                    Button("Show answer") { Task { await store.loadConnectedAnswer(task) } }.buttonStyle(GlassSecondaryButtonStyle())
                }
                if state == "PAUSED" {
                    Button("Try again") {
                        Task { await store.connectionAction("ptask.resume", key: id, data: ["id": id], done: "Resumed") }
                    }.buttonStyle(GlassSecondaryButtonStyle())
                }
                if !["COMPLETED", "FAILED", "CANCELLED"].contains(state) {
                    Button("Cancel") {
                        Task { await store.connectionAction("ptask.cancel", key: id, data: ["id": id], done: "Cancelled") }
                    }.buttonStyle(.borderless).foregroundColor(BunnyPalette.muted)
                }
            }
            .disabled(store.connBusy.contains(id) || !store.connected)
        }
        .padding(10)
        .insetGlassWell(cornerRadius: 10)
    }
}

// MARK: - Phone setup guide

struct PhoneSetupGuide: View {
    @ObservedObject var store: AppStore

    var body: some View {
        let facts = store.remoteReadiness
        let tailscale = jsonDict(facts, "tailscale") ?? [:]
        let page = jsonDict(facts, "companion") ?? [:]
        let origin = jsonStr(tailscale, "origin")
        let connected = jsonBool(tailscale, "signedIn")
        let pageUp = jsonBool(page, "reachable")
        let saved = store.remoteConfigured && !store.remoteUrl.isEmpty
        GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("Set up your phone").font(.system(size: 14, weight: .semibold))
                    Spacer()
                    Button(store.connBusy.contains("readiness") ? "Checking…" : "Check again") { Task { await store.loadRemoteReadiness() } }
                        .buttonStyle(GlassSecondaryButtonStyle()).disabled(!store.connected || store.connBusy.contains("readiness"))
                }
                if facts.isEmpty {
                    Text(store.connected ? "Checking what is ready…" : "Bunny Host isn't connected.").font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
                } else {
                    step(done: connected, "Connect this Mac to Tailscale",
                         connected ? "Connected. Only devices on your own Tailscale network can reach this Mac."
                            : !jsonBool(tailscale, "installed") ? "Tailscale gives your phone a private, encrypted link to this Mac."
                            : jsonBool(tailscale, "running") ? "Tailscale is open, but not signed in or not connected."
                            : "Tailscale is installed, but not open. Open it and sign in, here and on your phone.") {
                        if !connected {
                            Button(jsonBool(tailscale, "installed") ? "Open Tailscale" : "Get Tailscale") {
                                if jsonBool(tailscale, "installed") { NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications/Tailscale.app")) }
                                else { NSWorkspace.shared.open(URL(string: "https://tailscale.com/download/mac")!) }
                            }.buttonStyle(GlassSecondaryButtonStyle())
                        }
                    }
                    step(done: pageUp, "Start the phone page",
                         pageUp ? "Running on this Mac." : "Run this in Terminal, in the Bunny-A project folder. It stays on this Mac until step 3.") {
                        if !pageUp { command("npm run companion") }
                    }
                    step(done: saved, "Give your phone a private address",
                         saved ? "Saved: \(store.remoteUrl)"
                            : jsonStr(facts, "serveCommand").isEmpty ? "Finish steps 1 and 2 first."
                            : "Run this in Terminal to share the page with your own Tailscale devices, then save the address.") {
                        if !saved && !jsonStr(facts, "serveCommand").isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                command(jsonStr(facts, "serveCommand"))
                                if !origin.isEmpty {
                                    Button("Save \(origin)") { Task { await store.configureRemoteGateway(url: origin, enabled: true) } }
                                        .buttonStyle(GlassSecondaryButtonStyle())
                                }
                            }
                        }
                    }
                    step(done: store.activeDeviceCount > 0, "Pair your phone",
                         store.activeDeviceCount > 0 ? "\(store.activeDeviceCount) paired." : saved ? "Create a pairing code above, then scan it with your phone." : "Available after step 3.") { EmptyView() }
                }
            }
        }
        .task(id: store.connected) { if store.connected { await store.loadRemoteReadiness() } }
    }

    private func step<Action: View>(done: Bool, _ title: String, _ detail: String, @ViewBuilder action: () -> Action) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: done ? "checkmark.circle.fill" : "circle").foregroundColor(done ? BunnyPalette.positive : BunnyPalette.muted)
                .accessibilityLabel(done ? "Done" : "Not done")
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(.system(size: 13, weight: .medium))
                Text(detail).font(.system(size: 12)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true)
                action()
            }
            Spacer(minLength: 0)
        }
    }

    private func command(_ text: String) -> some View {
        HStack {
            Text(text).font(.system(size: 11.5, design: .monospaced)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button("Copy") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
                store.showToast("Command copied")
            }.buttonStyle(.borderless).foregroundColor(BunnyPalette.glow)
        }
        .padding(8).insetGlassWell(cornerRadius: 8)
    }
}

// MARK: - Store actions

extension AppStore {
    var apps: [[String: Any]] { jsonArray(jsonDict(snapshot, "harnesses") ?? [:], "harnesses") }

    func linkStatus(_ app: [String: Any]) -> AppLinkStatus {
        let providerIds = ["openai": "codex", "anthropic": "claude"]
        let id = jsonStr(app, "id")
        return .describe(app, provider: providers.first { jsonStr($0, "id") == providerIds[id] ?? id })
    }

    func linkSummary(now: Date) -> String {
        guard connected else { return statusText }
        guard let last = lastSyncAt else { return "Connected" }
        let seconds = max(0, Int(now.timeIntervalSince(last)))
        return (eventsConnected ? "Live" : "Connected") + (seconds < 5 ? ", up to date" : ", updated \(seconds)s ago")
    }

    /// One command with a busy marker, a plain result message and a refresh.
    func connectionAction(_ action: String, key: String, data: [String: Any], done: String) async {
        guard !connBusy.contains(key) else { return }
        connBusy.insert(key)
        defer { connBusy.remove(key) }
        let result = await sendCommand(action, data: data, longTimeout: true)
        showToast(result.ok ? done : "Couldn't do that: \(result.error ?? "try again")")
        await refreshState()
    }

    func loadRemoteReadiness() async {
        guard !connBusy.contains("readiness") else { return }
        connBusy.insert("readiness")
        defer { connBusy.remove("readiness") }
        let result = await sendCommand("remote.readiness", data: [:])
        if result.ok { remoteReadiness = jsonDict(result.data, "data") ?? [:] }
        else { showToast("Couldn't check phone setup: \(result.error ?? "try again")") }
    }

    // Connected folders

    var activeConnectorRoot: [String: Any]? {
        connectorRoots.first { jsonStr($0, "id") == connRootId } ?? connectorRoots.first
    }

    func selectConnectorRoot(_ id: String) {
        guard activeConnectorRoot.map({ jsonStr($0, "id") }) != id else { return }
        connRootId = id
        connFiles = []
        connProblem = nil
    }

    func addConnectorFolder() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.prompt = "Connect"
        guard panel.runModal() == .OK, let url = panel.url else { return }
        if let known = connectorRoots.first(where: { jsonStr($0, "path") == url.path }) {
            selectConnectorRoot(jsonStr(known, "id"))
            return
        }
        let id = PlanWording.uniqueRootId(url.lastPathComponent, taken: Set(connectorRoots.map { jsonStr($0, "id") }))
        let roots = connectorRoots + [["id": id, "label": url.lastPathComponent, "path": url.path]]
        Task { if await saveConnectorRoots(roots) { selectConnectorRoot(id) } }
    }

    func removeConnectorFolder(_ id: String) {
        let roots = connectorRoots.filter { jsonStr($0, "id") != id }
        Task { if await saveConnectorRoots(roots) { connFiles = [] } }
    }

    private func saveConnectorRoots(_ roots: [[String: Any]]) async -> Bool {
        let result = await sendCommand("connector.roots.set", data: ["roots": roots])
        connProblem = result.ok ? nil : result.error ?? "The folder list wasn't saved."
        await loadConnectorRoots()
        return result.ok
    }

    func chooseConnectorFiles() {
        guard let root = activeConnectorRoot else { return }
        let folder = jsonStr(root, "path")
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.directoryURL = URL(fileURLWithPath: folder)
        guard panel.runModal() == .OK else { return }
        let inside = panel.urls.compactMap { PlanWording.relative($0, to: folder) }
        connFiles = Array(inside.prefix(4))
        connProblem = inside.count < panel.urls.count ? "Files outside this folder were left out."
            : inside.count > 4 ? "Only the first 4 files were kept." : nil
    }

    // Plan and run

    var connectedPlannerModel: String? {
        let ollama = providers.first { jsonStr($0, "id") == "ollama" } ?? [:]
        let current = jsonStr(ollama, "current_model")
        if !connSelectedModel.isEmpty { return connSelectedModel }
        return current.isEmpty ? modelOptions.first { $0.provider == "ollama" && $0.isLocal }?.model : current
    }

    var canPlanConnectedTask: Bool {
        connected && !connGenerating && activeConnectorRoot != nil && !connFiles.isEmpty
            && !connGoal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func planConnectedTask() async {
        guard canPlanConnectedTask, let root = activeConnectorRoot else { return }
        guard let model = connectedPlannerModel else {
            connProblem = "No local model is ready. Start Ollama and try again."
            return
        }
        let envelope = PlanWording.envelope(rootId: jsonStr(root, "id"), model: model)
        connGenerating = true
        connProblem = nil
        pendingPlan = nil
        let result = await sendCommand("ptask.plan", data: [
            "request": PlanWording.request(goal: connGoal, files: connFiles), "projectId": "personal",
            "model": model, "envelope": envelope
        ], longTimeout: true)
        connGenerating = false
        let plan = jsonDict(result.data, "data") ?? [:]
        if result.ok, jsonBool(plan, "ok"), plan["spec"] is [String: Any] {
            connPlanEnvelope = envelope
            connPlanFolder = jsonStr(root, "label")
            pendingPlan = plan
        } else {
            let problems = (plan["problems"] as? [String])?.joined(separator: " ") ?? ""
            connProblem = "Bunny couldn't make a plan. " + (result.error ?? (problems.isEmpty ? "Try wording it differently." : problems))
        }
    }

    func runConnectedPlan() async {
        guard let spec = pendingPlan?["spec"], !connBusy.contains("run") else { return }
        connBusy.insert("run")
        defer { connBusy.remove("run") }
        let result = await sendCommand("ptask.create", data: ["spec": spec, "envelope": connPlanEnvelope])
        if result.ok {
            pendingPlan = nil
            connGoal = ""
            showToast("Started. Progress is below.")
        } else {
            connProblem = "The task didn't start. " + (result.error ?? "Try again.")
        }
        await refreshState()
    }

    func loadConnectedAnswer(_ task: [String: Any]) async {
        let id = jsonStr(task, "id")
        guard let step = jsonArray(task, "evidence").last.map({ jsonStr($0, "stepId") }), !step.isEmpty else { return }
        let result = await sendCommand("ptask.output", data: ["id": id, "stepId": step])
        let text = jsonStr(jsonDict(result.data, "data") ?? [:], "content")
        if result.ok && !text.isEmpty { connResults[id] = text }
        else { showToast("Couldn't load the answer: \(result.error ?? "it is empty")") }
    }
}
