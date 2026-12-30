import SwiftUI

// The preview changes labels and grouping only. Existing tabs, command identifiers and shortcuts stay valid.
enum WorkspaceTool: String, CaseIterable, Identifiable {
    case projects = "Projects", files = "Files", results = "Results", history = "History"
    case work = "Work", briefing = "Model briefing", assistant = "Quick assistant"
    case noca = "NOCA", connected = "Connected tasks", models = "Models"
    case connections = "Connections", voice = "Voice", pairing = "Pairing", errors = "Errors"
    case approvals = "Approvals", automations = "Automations", memory = "Memory", settings = "Settings", chat = "Chat"

    var id: String { rawValue }
    var aliases: String {
        switch self {
        case .files: "SkyDrive All files storage"
        case .results: "Project outputs artifacts"
        case .work: "Tasks Agents activity missions"
        case .briefing: "SkyDive Deep research"
        case .assistant: "Live Skydive HUD"
        case .noca: "computer control"
        case .models: "Ollama local model"
        case .connections: "provider setup"
        case .history: "past tasks"
        default: ""
        }
    }
    // An exact legacy name wins over a partial match such as "Live Skydive".
    static func destination(_ text: String) -> Self? {
        let key = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let choices = matches(key)
        if choices.count == 1 { return choices[0] }
        if key.lowercased() == "skydive" { return .briefing }
        return choices.first { $0.rawValue.localizedCaseInsensitiveCompare(key) == .orderedSame }
    }

    static func matches(_ text: String) -> [Self] {
        let key = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return key.isEmpty ? [] : allCases.filter { ($0.rawValue + " " + $0.aliases).localizedCaseInsensitiveContains(key) }
    }
}

enum SetupStatus: Equatable {
    case checking, offline, denied, missing, unavailable, busy, hosted, ready(String)

    var title: String {
        switch self {
        case .checking: "Checking this Mac…"
        case .offline: "Bunny Host is offline"
        case .denied: "Host access denied"
        case .missing: "No local chat model found"
        case .unavailable: "Local model unavailable"
        case .busy: "Local model busy"
        case .hosted: "Hosted model selected"
        case .ready(let name): "\(name) ready"
        }
    }
    var guidance: String {
        switch self {
        case .checking: "You can still browse saved chats."
        case .offline: "Start Bunny Host, then retry. Your chats and drafts stay here."
        case .denied: "Check your Host credentials and file permissions, then retry."
        case .missing: "Install a chat model in Ollama, then retry."
        case .unavailable: "Start Ollama and check the selected model, then retry."
        case .busy: "Wait for the current request to finish, then retry."
        case .hosted: "Choose a local model to keep your request on this Mac."
        case .ready: ""
        }
    }
}

struct WorkspaceJob: Identifiable, Equatable {
    let command: String
    let target: String
    let title: String
    var id: String { command + ":" + target }
}

extension AppStore {
    var previewEnabled: Bool { config.workspacePreview }
    func modeName(_ mode: ComposerMode) -> String {
        previewEnabled && mode == .skydive ? WorkspaceTool.briefing.rawValue : mode.label
    }
    var draftPlaceholder: String {
        previewEnabled && composerMode == .skydive
            ? "Enter a topic for a model briefing. No web sources will be checked."
            : composerMode.placeholder
    }
    func togglePreview() {
        showingResults = false
        config.workspacePreview = !previewEnabled
        config.save()
    }
    var viewingProjects: Bool {
        selectedTab == .skydrive || (selectedTab == .tasks && [.projects, .history].contains(tasksSubTab))
    }
    func openTool(_ tool: WorkspaceTool, assistant: () -> Void) {
        chatSearchQuery = ""
        switch tool {
        case .projects, .results: showingResults = tool == .results; tasksSubTab = .projects; selectedTab = .tasks
        case .history: tasksSubTab = .history; selectedTab = .tasks
        case .files: selectedTab = .skydrive
        case .work: tasksSubTab = .agents; selectedTab = .tasks
        case .briefing: tasksSubTab = .skydive; selectedTab = .tasks
        case .assistant: assistant()
        case .noca: tasksSubTab = .noca; selectedTab = .tasks
        case .connected: tasksSubTab = .connected; selectedTab = .tasks
        case .models: settingsSubTab = .models; selectedTab = .settings
        case .connections: settingsSubTab = .connections; selectedTab = .settings
        case .voice: settingsSubTab = .voice; selectedTab = .settings
        case .pairing: settingsSubTab = .pairing; selectedTab = .settings
        case .errors: settingsSubTab = .errors; selectedTab = .settings
        case .settings: selectedTab = .settings
        case .approvals: selectedTab = .approvals
        case .chat: selectedTab = .chat
        case .automations: selectedTab = .automations
        case .memory: selectedTab = .memory
        }
    }

    var setupStatus: SetupStatus {
        if checkingSetup { return .checking }
        if !connected {
            if statusText.hasPrefix("Connecting") { return .checking }
            return statusText.contains("401") || statusText.contains("denied") ? .denied : .offline
        }
        let selection = modelOptions.first { $0.id == selectedModelId }
        if selection?.isLocal == false { return .hosted }
        let candidates = modelOptions.filter {
            $0.model != nil && $0.isLocal && (selectedModelId == "auto" || $0.id == selectedModelId)
        }
        let local = providers.filter { jsonStr($0, "id") == "ollama" || jsonStr($0, "local_or_cloud") == "local" }
        for candidate in candidates {
            if let model = candidate.model, local.contains(where: {
                jsonStr($0, "id") == candidate.provider && jsonStr($0, "availability") == "ready"
            }) {
                return .ready(model)
            }
        }
        if local.contains(where: { jsonStr($0, "availability") == "busy" }) { return .busy }
        if selectedModelId == "auto" && candidates.isEmpty && (local.isEmpty || local.contains(where: {
            ["ready", "not_installed"].contains(jsonStr($0, "availability"))
        })) { return .missing }
        return .unavailable
    }

    func retrySetup() async {
        guard !checkingSetup else { return }
        checkingSetup = true
        defer { checkingSetup = false }
        await refreshState()
    }

    var canDraftExample: Bool {
        !chatSending && chatMessages.isEmpty && chatDraft.isEmpty && composerAttachments.isEmpty &&
        composerAcceptanceCriteria.isEmpty && composerVerifyCommand.isEmpty
    }
    func draftExample() {
        guard canDraftExample else { return }
        composerMode = .build
        focusDraft = true
        chatDraft = "Save a one-page project update as update.md. Decisions: SQLite, navy header, PDF export, a pilot with 12 teachers and offline support. Keep the onboarding owner and pilot date open."
    }

    // Capture the target when a control is rendered. A delayed click must never stop the next job in line.
    var workspaceJobs: [WorkspaceJob] {
        var result: [WorkspaceJob] = []
        if chatSending {
            result.append(WorkspaceJob(command: "chat", target: chatRequestID.uuidString, title: "Chat response"))
        }
        func include(_ rows: [[String: Any]], _ command: String, _ title: String, _ key: String,
                     _ states: [String] = ["running", "queued"]) {
            for row in rows {
                let status = jsonStr(row, "status", default: jsonStr(row, "state")).lowercased()
                let id = jsonStr(row, "id")
                guard !id.isEmpty, states.contains(status) else { continue }
                let text = jsonStr(row, key)
                result.append(WorkspaceJob(command: command, target: id, title: text.isEmpty ? title : text))
            }
        }
        include(missions, "mission.stop", "Mission", "title", ["running", "planning", "ready", "verifying"])
        include(persistentTasks, "ptask.cancel", "Connected task", "title", ["running"])
        include(goalRuns, "goalrun.stop", "Goal", "goal")
        include(skyDiveDives, "skydive.cancel", WorkspaceTool.briefing.rawValue, "topic", ["running"])
        include(researchList, "research.stop", "Web research", "question", ["searching", "checking", "writing"])
        include(securityRounds, "securityround.stop", "Security round", "projectName")
        include(nocaRuns, "noca.stop", "NOCA", "goal", ["running"])
        include(standaloneTasks.filter { jsonStr($0, "id") != activeChatTaskId },
                "stop", "Task", "title", ["running", "queued", "routing", "launching", "verifying", "waiting_for_input", "waiting_for_agent_approval"])
        return result
    }

    func stopJob(_ job: WorkspaceJob) async {
        guard workspaceJobs.contains(where: { $0.id == job.id }), !stoppingWork.contains(job.id) else { return }
        if job.command == "chat" { await stopActive(); return }
        guard connected else { showToast("Host offline. Stop was not sent."); return }
        var data: [String: Any] = ["id": job.target]
        if job.command == "noca.stop" { data["reason"] = "user_stop" }
        let result = job.command == "stop" ? await stopTask(job.target) : await sendCommand(job.command, data: data)
        await refreshState()
        if !result.ok { showToast("Stop not confirmed. " + (result.error ?? "Check Work before retrying.")) }
    }
}

struct WorkspaceBar: View {
    @ObservedObject var store: AppStore
    let assistant: () -> Void

    var body: some View {
        let jobs = store.workspaceJobs
        let count = store.pendingApprovals.count
        HStack(spacing: 10) {
            if store.config.sidebarCollapsed {
                Button { store.toggleSidebar() } label: { Image(systemName: "sidebar.leading") }
                    .accessibilityLabel("Show sidebar").help("Show sidebar ⌘\\")
            }
            Button { store.openTool(.work, assistant: assistant) } label: {
                Label(store.pendingStopSummary ?? (jobs.isEmpty ? "Work" : "Work · \(jobs.count)"), systemImage: "square.stack")
            }
            .accessibilityLabel("Work, \(jobs.count) active").help("Open Work ⌘3")
            if let first = jobs.first {
                Text(store.connected || first.command == "chat" ? first.title : "Last seen · " + first.title)
                    .font(.callout).foregroundColor(BunnyPalette.muted)
                    .lineLimit(1).truncationMode(.middle).help(first.title)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if jobs.count == 1 {
                    Button {
                        Task { await store.stopJob(first) }
                    } label: { Label(store.stopStatus(first.id) ?? "Stop", systemImage: "stop.fill") }
                    .buttonStyle(GlassDangerButtonStyle())
                    .disabled(store.stoppingWork.contains(first.id) || store.stopStatus(first.id) == "Stopping…" || !store.connected && first.command != "chat")
                    .accessibilityLabel("Stop " + first.title)
                } else {
                    Menu {
                        ForEach(jobs) { job in
                            Button((store.stopStatus(job.id) ?? "Stop") + " " + job.title + " · " + String(job.target.prefix(8))) { Task { await store.stopJob(job) } }
                                .disabled(store.stoppingWork.contains(job.id) || store.stopStatus(job.id) == "Stopping…")
                        }
                    } label: { Label("Stop", systemImage: "stop.fill") }
                    .fixedSize().foregroundColor(BunnyPalette.negative).accessibilityLabel("Choose work to stop")
                }
            } else {
                Spacer(minLength: 0)
            }
            Button { store.selectedTab = .approvals } label: {
                HStack(spacing: 6) {
                    Label("Approvals", systemImage: "checkmark.seal")
                    Text(store.connected ? String(count) : "–")
                        .monospacedDigit().padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Capsule().fill((count > 0 ? BunnyPalette.warning : BunnyPalette.muted).opacity(0.18)))
                }
            }
            .foregroundColor(store.connected && count > 0 ? BunnyPalette.warning : BunnyPalette.text)
            .accessibilityLabel(store.connected ? "Approvals, \(count) pending" : "Approvals, Host offline")
            .help("Open approvals ⌘5")
            Menu {
                ForEach([WorkspaceTool.projects, .results, .files, .history, .briefing, .assistant, .noca, .connected, .models]) { tool in
                    Button(tool.rawValue) { store.openTool(tool, assistant: assistant) }
                }
                Divider()
                Button("Use classic layout") { store.togglePreview() }
            } label: { Image(systemName: "ellipsis.circle") }
            .menuStyle(.borderlessButton).fixedSize().accessibilityLabel("More tools and layout")
        }
        .font(.system(.callout, weight: .semibold))
        .buttonStyle(.plain)
        .padding(.horizontal, 18).padding(.vertical, 9)
        .background(BunnyPalette.sidebar)
        Rectangle().fill(BunnyPalette.border).frame(height: 1)
    }
}

struct ProjectHub: View {
    @ObservedObject var store: AppStore

    var body: some View {
        let section: WorkspaceTool = store.selectedTab == .skydrive ? .files : store.tasksSubTab == .history ? .history : store.showingResults ? .results : .projects
        VStack(spacing: 0) {
            HStack {
                Text("Projects").font(.title2.bold())
                Spacer()
                SegmentedFieldDock(options: [WorkspaceTool.projects, .results, .files, .history],
                    selection: Binding(get: { section }, set: { store.openTool($0) {} }),
                    label: { $0 == .projects ? "Folders" : $0 == .files ? "All files" : $0.rawValue })
            }
            .padding(.horizontal, 20).padding(.vertical, 12)
            Rectangle().fill(BunnyPalette.border).frame(height: 1)
            if section == .files { SkyDriveScreen(store: store) }
            else if section == .results { ProjectResults(store: store) }
            else if section == .history { HistoryScreen(store: store) }
            else { ProjectsScreen(store: store) }
        }
    }
}

struct FirstSession: View {
    @ObservedObject var store: AppStore
    let compact: Bool

    var body: some View {
        let status = store.setupStatus
        VStack(spacing: compact ? 7 : 12) {
            if let bunny = CharacterArt.image(named: "bunny.hero") {
                Image(nsImage: bunny).resizable().scaledToFit()
                    .frame(height: compact ? 44 : 82)
                    .shadow(color: BunnyPalette.glow.opacity(0.34), radius: 18).accessibilityHidden(true)
            }
            Text("What can I help with?")
                .font(.system(size: compact ? 23 : 32, weight: .semibold)).tracking(-0.7)
                .accessibilityAddTraits(.isHeader)
            HStack(spacing: 5) {
                Image(systemName: status.guidance.isEmpty ? "checkmark.circle.fill" : "info.circle")
                    .foregroundColor(status.guidance.isEmpty ? BunnyPalette.positive : BunnyPalette.warning)
                    .accessibilityHidden(true)
                Text(status.title).lineLimit(1).truncationMode(.middle).help(status.title)
                Text("·")
                Text(store.localOnly ? "Local only" : "Hosted models allowed").fixedSize()
            }
            .font(.callout).foregroundColor(BunnyPalette.muted)
            if !status.guidance.isEmpty {
                Text(status.guidance).font(.callout).multilineTextAlignment(.center)
                    .foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 10) {
                if store.canDraftExample {
                    Button { store.draftExample() } label: {
                        Label("Draft a project update", systemImage: "doc.text")
                    }
                    .buttonStyle(GlassSecondaryButtonStyle())
                    .help("Fill in example notes to edit. Nothing is sent.")
                }
                if !status.guidance.isEmpty && status != .checking {
                    Button("Retry") { Task { await store.retrySetup() } }.buttonStyle(GlassSecondaryButtonStyle())
                    if store.connected {
                        Button("Models") { store.openTool(.models) {} }.buttonStyle(GlassSecondaryButtonStyle())
                    }
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, compact ? 0 : 16)
    }
}

struct ProjectOutput: Identifiable, Equatable {
    let id: String, project: String, title: String, source: String, digest: String
    let verified: Bool
    let created: Int
    var canOpen: Bool { verified && !project.isEmpty && !digest.isEmpty }
}

struct OutputPreview {
    let output: ProjectOutput
    let text: String
}

extension AppStore {
    var projectOutputs: [ProjectOutput] {
        var rows: [ProjectOutput] = []
        for mission in missions {
            let project = jsonStr(mission, "projectId")
            let owner = projects.first { jsonStr($0, "id") == project }
            let name = jsonStr(owner ?? [:], "name", default: project.isEmpty ? "Unassigned" : "Project")
            for file in jsonArray(mission, "artifacts") {
                let id = jsonStr(file, "id")
                guard !id.isEmpty else { continue }
                rows.append(ProjectOutput(id: id, project: project, title: jsonStr(file, "title", default: "Result"),
                                          source: name + " · " + jsonStr(mission, "title", default: "Mission"),
                                          digest: jsonStr(file, "sha256"), verified: jsonStr(file, "verification") == "verified",
                                          created: jsonInt(file, "createdAt")))
            }
        }
        return rows.sorted { $0.created > $1.created }
    }

    func openOutput(_ output: ProjectOutput) async {
        guard connected, openingOutput == nil, output.canOpen, projectOutputs.contains(output) else { return }
        openingOutput = output.id
        outputPreview = nil
        defer { openingOutput = nil }
        // Only the Host may resolve the file and check its hash. Never open a path from an artifact title.
        let reply = await sendCommand("project.artifact", data: ["projectId": output.project, "artifactId": output.id])
        guard showingResults, viewingProjects, connected, projectOutputs.contains(output) else { return }
        guard reply.ok, let data = jsonDict(reply.data, "data"), let artifact = jsonDict(data, "artifact"),
              jsonStr(artifact, "id") == output.id, jsonStr(artifact, "sha256") == output.digest,
              jsonStr(artifact, "verification") == "verified" else {
            showToast("Could not verify this file. " + (reply.error ?? "Refresh and try again."))
            return
        }
        let body = jsonStr(data, "encoding") == "utf8" ? jsonStr(data, "body") : "Preview is available for text files only."
        outputPreview = OutputPreview(output: output, text: body)
    }
}

struct ProjectResults: View {
    @ObservedObject var store: AppStore
    var body: some View {
        let rows = store.projectOutputs
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let preview = store.outputPreview, rows.contains(preview.output) {
                    HStack {
                        Text(preview.output.title).font(.headline).lineLimit(1).truncationMode(.middle)
                        Spacer()
                        Button("Close preview") { store.outputPreview = nil }
                    }
                    Text(preview.text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    HStack {
                        Text("Project results").font(.headline)
                        Spacer()
                        Button("Refresh") { Task { await store.refreshState() } }
                    }
                    if !store.connected {
                        Text("Reconnect to Bunny Host to check and open results.")
                    } else if rows.isEmpty {
                        Text("No results yet. Files produced by Missions appear here.")
                    }
                    ForEach(rows) { row in
                        HStack {
                            Image(systemName: "doc.text").foregroundColor(BunnyPalette.glow)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(row.title).font(.headline).lineLimit(1).truncationMode(.middle).help(row.title)
                                Text(row.source).font(.callout).foregroundColor(BunnyPalette.muted).lineLimit(1)
                            }
                            Spacer()
                            if row.canOpen {
                                Button(store.openingOutput == row.id ? "Checking…" : "Open") {
                                    Task { await store.openOutput(row) }
                                }
                                .accessibilityLabel("Open " + row.title)
                                .disabled(!store.connected || store.openingOutput != nil)
                            } else {
                                Text(row.project.isEmpty ? "No project" : "Not verified").foregroundColor(BunnyPalette.warning)
                            }
                        }.padding(12).background(BunnyPalette.elevated, in: RoundedRectangle(cornerRadius: 10))
                    }
                }
            }.padding(20)
        }
        .onDisappear { store.outputPreview = nil }
    }
}
