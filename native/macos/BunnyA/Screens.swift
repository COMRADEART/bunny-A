import AppKit
import AVFoundation
import Speech
import SwiftUI

// MARK: - Main Workstation Shell (Orbit)

struct WorkstationRootView: View {
    @ObservedObject var store: AppStore
    let onToggleNotch: () -> Void
    let onToggleLiveSkydive: () -> Void
    let onDockChanged: () -> Void
    let onQuit: () -> Void
    let onReopen: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            if !store.config.sidebarCollapsed {
                WorkspaceSidebar(
                    store: store,
                    onToggleNotch: onToggleNotch,
                    onToggleLiveSkydive: onToggleLiveSkydive,
                    onQuit: onQuit
                )
                Rectangle().fill(BunnyPalette.border).frame(width: 1)
            }

            VStack(spacing: 0) {
                if store.previewEnabled {
                    WorkspaceBar(store: store, assistant: onToggleLiveSkydive)
                } else if store.config.sidebarCollapsed && store.selectedTab != .chat {
                    collapsedTopStrip
                    Rectangle().fill(BunnyPalette.border).frame(height: 1)
                }
                if store.newVersionWaiting {
                    ReopenNotice(store: store, onReopen: onReopen)
                    Rectangle().fill(BunnyPalette.border).frame(height: 1)
                }
                ZStack(alignment: .bottomTrailing) {
                    contentView
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(AtmosphericWorkspaceBackdrop())
                    if let toast = store.toastMessage {
                        let reminds = toast.hasPrefix("Reminder: ")
                        let isFailure = !reminds && ["error", "failed", "missing", "refused", "denied", "unavailable", "not connected"]
                            .contains { toast.localizedCaseInsensitiveContains($0) }
                        HStack(spacing: 8) {
                            Image(systemName: reminds ? "bell.fill" : isFailure ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundColor(isFailure ? BunnyPalette.negative : BunnyPalette.positive)
                            Text(toast)
                                .font(.system(size: 12, weight: .medium))
                                .foregroundColor(BunnyPalette.text)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(
                            ZStack {
                                VisualEffectSurface(material: .popover, blendingMode: .withinWindow)
                                BunnyPalette.elevated.opacity(0.92)
                            }
                        )
                        .clipShape(Capsule())
                        .overlay(
                            Capsule()
                                .strokeBorder(
                                    LinearGradient(
                                        colors: [Color.white.opacity(0.22), BunnyPalette.glow.opacity(0.35), Color.white.opacity(0.06)],
                                        startPoint: .topLeading,
                                        endPoint: .bottomTrailing
                                    ),
                                    lineWidth: 1
                                )
                        )
                        .beautifulShadow(.lg)
                        .allowsHitTesting(false)
                        .padding(18)
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .preferredColorScheme(store.previewEnabled ? nil : .dark)
        .environment(\.workspaceMotionOff, store.config.reducedMotion)
        .transaction { if store.config.reducedMotion { $0.disablesAnimations = true } }
        .tint(BunnyPalette.action)
        .foregroundStyle(BunnyPalette.text)
        .frame(minWidth: 820, minHeight: 560)
    }

    private var destinationTitle: String {
        switch store.selectedTab {
        case .chat: return "Chat"
        case .automations: return "Automations"
        case .tasks: return "Tasks & Agents"
        case .skydrive: return "SkyDrive"
        case .approvals: return "Approvals"
        case .memory: return "Memory"
        case .settings: return "Settings"
        }
    }

    private var collapsedTopStrip: some View {
        HStack(spacing: 10) {
            Button {
                store.toggleSidebar()
            } label: {
                Image(systemName: "sidebar.leading")
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundColor(BunnyPalette.text)
                    .frame(width: 28, height: 28)
                    .background(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .fill(Color.white.opacity(0.06))
                    )
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Show sidebar ⌘\\")
            .accessibilityLabel("Show sidebar")

            Button {
                Task {
                    await store.startNewChat()
                    store.savedChats = ChatArchive.list()
                    store.selectedTab = .chat
                }
            } label: {
                Label("New chat", systemImage: "plus.message")
                    .font(.system(size: 12, weight: .medium))
            }
            .buttonStyle(GlassSecondaryButtonStyle())
            .help("New chat ⌘N")

            Text(destinationTitle)
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundColor(BunnyPalette.text)
                .padding(.leading, 4)

            Spacer(minLength: 0)

            Button(action: onToggleLiveSkydive) {
                Label("HUD", systemImage: "macwindow")
                    .font(.system(size: 12, weight: .medium))
            }
            .buttonStyle(GlassSecondaryButtonStyle())
            .help("Live Skydive HUD · Control Space")

            Button {
                Task { await store.refreshState() }
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundColor(BunnyPalette.muted)
                    .frame(width: 28, height: 28)
                    .background(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .fill(Color.white.opacity(0.05))
                    )
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Refresh Host state ⌘R")
            .accessibilityLabel("Refresh Host state")
        }
        .padding(.horizontal, 16)
        .frame(height: 44)
        .background(BunnyPalette.sidebar.opacity(0.92))
    }

    @ViewBuilder
    private var contentView: some View {
        switch store.selectedTab {
        case .chat: ChatScreen(store: store)
        case .automations: AutomationsScreen(store: store)
        case .tasks, .skydrive:
            if store.previewEnabled && store.viewingProjects { ProjectHub(store: store) }
            else if store.selectedTab == .skydrive { SkyDriveScreen(store: store) }
            else { TasksHubScreen(store: store, onToggleLiveSkydive: onToggleLiveSkydive) }
        case .approvals:
            VStack(spacing: 0) {
                OrbitSummary(items: [("Review queue", String(store.pendingApprovals.count)),
                                     ("Task launches", String(store.pendingApprovals.filter { $0.category == "task_launch" }.count)),
                                     ("Action requests", String(store.pendingApprovals.filter { $0.category == "action" }.count))],
                             available: store.connected)
                    .padding(.horizontal, 20).padding(.top, 18)
                ApprovalsScreen(store: store)
            }
        case .memory: LotusScreen(store: store)
        case .settings: SettingsHubScreen(store: store, onDockChanged: onDockChanged)
        }
    }
}

struct TasksHubScreen: View {
    @ObservedObject var store: AppStore
    let onToggleLiveSkydive: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            AdaptiveToolbar(spacing: 12) {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text("02")
                                .font(.system(size: 10, weight: .bold, design: .monospaced))
                                .foregroundColor(BunnyPalette.glow)
                            Text("ORCHESTRATION")
                                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                .tracking(0.8)
                                .foregroundColor(BunnyPalette.muted)
                        }
                        Text(store.previewEnabled ? "Work" : "Tasks & Agents")
                            .font(.system(size: 18, weight: .semibold))
                            .tracking(-0.3)
                            .foregroundColor(BunnyPalette.text)
                    }
                    Spacer()
                    Button {
                        onToggleLiveSkydive()
                    } label: {
                        Label(store.previewEnabled ? "Quick assistant" : "Live Skydive HUD", systemImage: "eye.circle.fill")
                            .font(.system(size: 11.5, weight: .semibold))
                    }
                    .buttonStyle(GlassPrimaryButtonStyle(tint: BunnyPalette.action))
                }
            } trailing: {
                HStack(spacing: 12) {
                    SegmentedFieldDock(
                        options: store.previewEnabled ? [.agents, .skydive, .noca, .connected, .browser] : TasksSubTab.allCases,
                        selection: $store.tasksSubTab,
                        label: { store.previewEnabled && $0 == .skydive ? WorkspaceTool.briefing.rawValue : $0.rawValue }
                    )
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(BunnyPalette.field.opacity(0.76))
            Rectangle().fill(Color.white.opacity(0.08)).frame(height: 1)

            EngineHistory(store: store)
            switch store.tasksSubTab {
            case .agents: AgentsScreen(store: store)
            case .skydive: SkyDiveScreen(store: store)
            case .noca: NocaScreen(store: store)
            case .projects: ProjectsScreen(store: store)
            case .connected: ConnectedTaskScreen(store: store)
            case .browser: BrowserScreen(store: store)
            case .automations: AutomationsScreen(store: store)
            case .history: HistoryScreen(store: store)
            }
        }
    }
}

struct SkyDiveScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        let dives = store.skyDiveDives
        let activeDetail = store.selectedSkyDiveDetail

        return VStack(spacing: 12) {
            // Launch Card
            GlassCard {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Label(store.previewEnabled ? "Model briefing · No web sources" : "Bunny SkyDive · Multi-Altitude Deep-Dive Swarm", systemImage: "paperplane.circle.fill")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundColor(BunnyPalette.text)
                        Spacer()
                        Text("30,000 ft → 15,000 ft → 5,000 ft → 0 ft Touchdown")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundColor(BunnyPalette.glow)
                    }

                    HStack(spacing: 8) {
                        TextField(store.previewEnabled ? "Briefing topic or question…" : "Topic or question to SkyDive into…", text: $store.skyDiveTopic)
                            .glassInputWell()
                            .onSubmit { launchDive() }
                        Picker("Preset", selection: $store.skyDivePreset) {
                            Text(store.previewEnabled ? "Overview" : "Research").tag("research")
                            Text("Codebase").tag("codebase")
                            Text("Strategy").tag("strategy")
                            Text("Technical Audit").tag("audit")
                        }
                        .labelsHidden()
                        .frame(width: 140)
                        Button { launchDive() } label: {
                            Label(store.previewEnabled ? "Start briefing" : "Launch SkyDive", systemImage: "scope")
                                .font(.system(size: 12, weight: .semibold))
                        }
                            .buttonStyle(GlassPrimaryButtonStyle())
                            .disabled(store.skyDiveTopic.trimmingCharacters(in: .whitespaces).isEmpty || !store.connected)
                    }

                    TextField("Optional custom tracks (comma-separated, e.g. Architecture, Security, Performance)", text: $store.skyDiveCustomTracks)
                        .glassInputWell(verticalPadding: 6)
                }
            }

            // Split: Dives List (left) + 4-Altitude Dossier (right)
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("\(store.previewEnabled ? "Briefings" : "Dives") (\(dives.count))").font(.headline)
                        Spacer()
                        Button("Refresh") {
                            Task {
                                await store.refreshState()
                                if !store.selectedSkyDiveId.isEmpty { await store.loadSkyDiveDetail(store.selectedSkyDiveId) }
                            }
                        }.font(.system(size: 11))
                    }
                    ScrollView {
                        VStack(spacing: 6) {
                            if dives.isEmpty {
                                GlassCard {
                                    Text(store.previewEnabled ? "No briefings yet. Choose a topic to get a model summary without checking web sources." : "No SkyDives yet. Enter any topic above to get a briefing in four steps. It is written from the model's memory; no sources are read.")
                                        .font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                            ForEach(Array(dives.enumerated()), id: \.offset) { _, d in
                                let did = jsonStr(d, "id")
                                let status = jsonStr(d, "status")
                                let alt = jsonInt(d, "altitude", default: 30000)
                                let sel = store.selectedSkyDiveId == did
                                Button {
                                    Task { await store.loadSkyDiveDetail(did) }
                                } label: {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(jsonStr(d, "topic", default: did))
                                            .font(.system(size: 12.5, weight: .semibold))
                                            .foregroundColor(BunnyPalette.text)
                                            .lineLimit(2)
                                        HStack {
                                            if status == "running" {
                                                ThinkingOrbView(state: .searching, size: .compact20)
                                            }
                                            Text("\(alt) ft · \(status.uppercased())")
                                                .font(.system(size: 10, weight: .bold, design: .monospaced))
                                                .foregroundColor(status == "completed" ? BunnyPalette.positive : (status == "running" ? BunnyPalette.glow : BunnyPalette.warning))
                                            Spacer()
                                            Text("\(jsonInt(d, "completedTracks"))/\(jsonInt(d, "trackCount")) tracks")
                                                .font(.system(size: 10, design: .monospaced))
                                                .foregroundColor(BunnyPalette.muted)
                                        }
                                    }
                                    .padding(9).frame(maxWidth: .infinity, alignment: .leading)
                                    .background(sel ? BunnyPalette.action.opacity(0.32) : BunnyPalette.elevated.opacity(0.55))
                                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(sel ? BunnyPalette.glow : BunnyPalette.border, lineWidth: 1))
                                    .cornerRadius(8)
                                }.buttonStyle(.plain)
                            }
                        }
                    }
                }
                .frame(width: 300)

                // Right: Live Altitude Dossier
                ScrollView {
                    if !activeDetail.isEmpty {
                        let did = jsonStr(activeDetail, "id")
                        let status = jsonStr(activeDetail, "status")
                        let alt = jsonInt(activeDetail, "altitude", default: 30000)
                        let savedPath = jsonStr(activeDetail, "savedSkyDrivePath")
                        let horizon = jsonDict(activeDetail, "horizon") ?? [:]
                        let tracks = jsonArray(activeDetail, "tracks")
                        let canopy = jsonDict(activeDetail, "canopy") ?? [:]
                        let touchdown = jsonDict(activeDetail, "touchdown") ?? [:]

                        VStack(alignment: .leading, spacing: 10) {
                            GlassCard {
                                VStack(alignment: .leading, spacing: 10) {
                                    HStack {
                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(jsonStr(activeDetail, "topic")).font(.headline)
                                            Text("Altitude: \(alt) ft · Status: \(status.uppercased()) · Preset: \(jsonStr(activeDetail, "preset"))")
                                                .font(.system(size: 11, design: .monospaced))
                                                .foregroundColor(BunnyPalette.muted)
                                        }
                                        Spacer()
                                        if status == "running" {
                                            Button(store.previewEnabled ? "Stop briefing" : "Abort Dive") {
                                                Task {
                                                    _ = await store.sendCommand("skydive.cancel", data: ["id": did])
                                                    await store.refreshState()
                                                    await store.loadSkyDiveDetail(did)
                                                }
                                            }
                                            .buttonStyle(GlassDangerButtonStyle())
                                        }
                                        if !savedPath.isEmpty {
                                            Button(store.previewEnabled ? "Open in Files" : "Open in SkyDrive") {
                                                store.selectedTab = .skydrive
                                                Task { await store.openSkyDriveFile(savedPath) }
                                            }
                                            .buttonStyle(GlassSecondaryButtonStyle())
                                        }
                                        let finalOut = jsonStr(touchdown, "output")
                                        if !finalOut.isEmpty {
                                            Button("Copy Briefing") {
                                                NSPasteboard.general.clearContents()
                                                NSPasteboard.general.setString(finalOut, forType: .string)
                                                store.showToast("Briefing copied")
                                            }
                                            .buttonStyle(GlassSecondaryButtonStyle())
                                        }
                                    }
                                    SkyDiveAltitudeGauge(altitude: alt, status: status)
                                }
                            }

                            stageCard(title: "30,000 ft — Horizon Scan", stage: horizon)

                            ForEach(Array(tracks.enumerated()), id: \.offset) { _, tr in
                                stageCard(title: "15,000 ft — Track: \(jsonStr(tr, "name"))", stage: tr)
                            }

                            stageCard(title: "5,000 ft — Canopy Cross-Check", stage: canopy)
                            stageCard(title: "0 ft — Touchdown Briefing", stage: touchdown)
                        }
                    } else {
                        GlassCard {
                            Text(store.previewEnabled ? "Choose a model briefing to read it." : "Select a SkyDive on the left to inspect all 4 altitude layers (30,000 ft → 15,000 ft → 5,000 ft → 0 ft Touchdown).")
                                .foregroundColor(BunnyPalette.muted)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
        }
        .padding(18)
        .onAppear {
            if store.selectedSkyDiveId.isEmpty, let first = store.skyDiveDives.first {
                Task { await store.loadSkyDiveDetail(jsonStr(first, "id")) }
            }
        }
    }

    private func stageCard(title: String, stage: [String: Any]) -> some View {
        let st = jsonStr(stage, "state", default: "pending")
        let model = jsonStr(stage, "model")
        let out = jsonStr(stage, "output")
        let err = jsonStr(stage, "error")
        return GlassCard(cornerRadius: 12, padding: 13, elevation: .sm, interactive: true) {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(title).font(.system(size: 13, weight: .semibold))
                    Spacer()
                    StatusBadgePill(
                        text: "\(st.uppercased())\(model.isEmpty ? "" : " · \(model)")",
                        color: st == "completed" ? BunnyPalette.positive : (st == "running" ? BunnyPalette.glow : BunnyPalette.muted),
                        showDot: st == "running"
                    )
                }
                if !out.isEmpty {
                    Text(out).font(.system(size: 12)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                } else if !err.isEmpty {
                    Text(err).font(.system(size: 11.5)).foregroundColor(BunnyPalette.negative)
                } else {
                    Text(st == "running" ? "Analyzing locally…" : "Waiting for descent…")
                        .font(.system(size: 11.5)).foregroundColor(BunnyPalette.subtle)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func launchDive() {
        let topic = store.skyDiveTopic.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !topic.isEmpty else { return }
        let custom = store.skyDiveCustomTracks
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        var payload: [String: Any] = [
            "topic": topic,
            "preset": store.skyDivePreset,
            "localOnly": store.localOnly,
            "saveToSkyDrive": true,
        ]
        if !custom.isEmpty { payload["customTracks"] = custom }
        if store.selectedModelId != "auto" { payload["model"] = store.selectedModelId }
        store.skyDiveTopic = ""
        store.skyDiveCustomTracks = ""
        Task {
            let res = await store.sendCommand("skydive.start", data: payload)
            if res.ok {
                let d = jsonDict(res.data, "data") ?? res.data
                let dive = jsonDict(d, "dive") ?? [:]
                let did = jsonStr(dive, "id")
                store.showToast(store.previewEnabled ? "Model briefing started" : "SkyDive launched at 30,000 ft")
                await store.refreshState()
                if !did.isEmpty { await store.loadSkyDiveDetail(did) }
            } else {
                store.showToast("\(store.modeName(.skydive)) failed: \(res.error ?? "error")")
            }
        }
    }
}

struct SkyDriveScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        let s = store.skyDriveSummary
        let fileCount = jsonInt(s, "fileCount")
        let folderCount = jsonInt(s, "folderCount")
        let totalBytes = jsonInt(s, "totalBytes")
        let trashCount = jsonInt(s, "trashCount")
        let versionCount = jsonInt(s, "versionCount")
        let syncCursor = jsonStr(s, "syncCursor", default: "init")
        let rootPath = jsonStr(s, "root", default: "~/BunnySkyDrive")

        return VStack(spacing: 12) {
            OrbitSummary(items: [("Folders", String(folderCount)), ("Files", String(fileCount)),
                                 ("Stored locally", formatBytes(totalBytes))], available: store.connected)
            // Header stats + search + actions
            GlassCard {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 10) {
                        Image(systemName: "externaldrive.fill.badge.icloud")
                            .font(.system(size: 16))
                            .foregroundColor(BunnyPalette.glow)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(store.previewEnabled ? "Files on this Mac" : "Bunny SkyDrive · Private Local Cloud")
                                .font(.system(size: 14, weight: .bold))
                            Text("\(rootPath) · \(versionCount) versions · sync \(syncCursor.prefix(8))")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundColor(BunnyPalette.muted)
                                .lineLimit(1)
                        }
                        Spacer()
                        Button { pickAndUploadFile() } label: {
                            Label("Upload…", systemImage: "arrow.up.doc")
                                .font(.system(size: 12, weight: .semibold))
                        }
                            .buttonStyle(GlassPrimaryButtonStyle())
                        Button(store.skyDriveShowTrash ? "Browse Vault" : "Trash (\(trashCount))") {
                            store.skyDriveShowTrash.toggle()
                            Task { await store.loadSkyDrive() }
                        }
                        .buttonStyle(GlassSecondaryButtonStyle())
                        Button("Refresh") { Task { await store.loadSkyDrive() } }
                            .buttonStyle(GlassSecondaryButtonStyle())
                    }

                    AdaptiveToolbar(spacing: 8) {
                        HStack(spacing: 8) {
                            TextField("Search files…", text: $store.skyDriveSearchQuery)
                                .frame(minWidth: 135)
                                .glassInputWell()
                                .onSubmit { runSearch() }
                            Button("Search") { runSearch() }
                                .buttonStyle(GlassSecondaryButtonStyle())
                                .disabled(store.skyDriveSearchQuery.trimmingCharacters(in: .whitespaces).isEmpty)
                            if !store.skyDriveSearchHits.isEmpty {
                                Button("Clear") { store.skyDriveSearchHits = []; store.skyDriveSearchQuery = "" }
                                    .buttonStyle(GlassSecondaryButtonStyle())
                            }
                        }
                    } trailing: {
                        HStack(spacing: 8) {
                            TextField("New folder or note.md…", text: $store.skyDriveNewName)
                                .glassInputWell()
                                .frame(width: 190)
                            Button("+ Folder") { createFolder() }
                                .buttonStyle(GlassSecondaryButtonStyle())
                                .disabled(store.skyDriveNewName.trimmingCharacters(in: .whitespaces).isEmpty)
                            Button("+ Note") { createNote() }
                                .buttonStyle(GlassPrimaryButtonStyle())
                                .disabled(store.skyDriveNewName.trimmingCharacters(in: .whitespaces).isEmpty)
                        }
                    }
                }
            }

            // Main Split: Browser/Trash on left, Preview/Versions on right
            HStack(spacing: 12) {
                // Left Pane
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        if !store.skyDrivePath.isEmpty && !store.skyDriveShowTrash {
                            Button("↑ Up") {
                                let parts = store.skyDrivePath.split(separator: "/").dropLast()
                                Task { await store.loadSkyDrive(path: parts.joined(separator: "/")) }
                            }
                            .font(.system(size: 11))
                        }
                        Text(store.skyDriveShowTrash
                             ? "Trash (\(store.skyDriveTrash.count))"
                             : (!store.skyDriveSearchHits.isEmpty
                                ? "Search Results (\(store.skyDriveSearchHits.count))"
                                : "/\(store.skyDrivePath)"))
                            .font(.system(size: 12, weight: .semibold, design: .monospaced))
                            .foregroundColor(BunnyPalette.text)
                        Spacer()
                        if store.skyDriveShowTrash && !store.skyDriveTrash.isEmpty {
                            Button("Empty Trash") {
                                Task {
                                    let res = await store.sendCommand("skydrive.trash.purge", data: [:])
                                    store.showToast(res.ok ? "Trash emptied" : "Error: \(res.error ?? "failed")")
                                    await store.loadSkyDrive()
                                    await store.refreshState()
                                }
                            }
                            .tint(BunnyPalette.negative)
                            .font(.system(size: 11))
                        }
                    }

                    ScrollView {
                        VStack(spacing: 6) {
                            if store.skyDriveShowTrash {
                                if store.skyDriveTrash.isEmpty {
                                    Text("Trash is empty.").foregroundColor(BunnyPalette.muted).padding(.top, 12)
                                }
                                ForEach(Array(store.skyDriveTrash.enumerated()), id: \.offset) { _, item in
                                    let tid = jsonStr(item, "id")
                                    HStack {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(jsonStr(item, "originalPath")).font(.system(size: 12, weight: .semibold))
                                            Text("\(jsonStr(item, "kind")) · \(formatBytes(jsonInt(item, "size")))").font(.system(size: 10, design: .monospaced)).foregroundColor(BunnyPalette.muted)
                                        }
                                        Spacer()
                                        Button("Restore") {
                                            Task {
                                                let res = await store.sendCommand("skydrive.trash.restore", data: ["trashId": tid])
                                                store.showToast(res.ok ? "Restored from Trash" : "Error: \(res.error ?? "failed")")
                                                await store.loadSkyDrive()
                                                await store.refreshState()
                                            }
                                        }
                                        Button("Purge") {
                                            Task {
                                                _ = await store.sendCommand("skydrive.trash.purge", data: ["trashId": tid])
                                                await store.loadSkyDrive()
                                                await store.refreshState()
                                            }
                                        }.tint(BunnyPalette.negative)
                                    }
                                    .padding(9).background(BunnyPalette.elevated.opacity(0.55)).cornerRadius(8)
                                }
                            } else if !store.skyDriveSearchHits.isEmpty {
                                ForEach(Array(store.skyDriveSearchHits.enumerated()), id: \.offset) { _, hit in
                                    let hp = jsonStr(hit, "path")
                                    let isDir = jsonStr(hit, "kind") == "folder"
                                    Button {
                                        if isDir { Task { await store.loadSkyDrive(path: hp) } }
                                        else { Task { await store.openSkyDriveFile(hp) } }
                                    } label: {
                                        VStack(alignment: .leading, spacing: 2) {
                                            HStack(spacing: 6) {
                                                Image(systemName: isDir ? "folder.fill" : "doc.text.fill")
                                                    .foregroundColor(isDir ? BunnyPalette.glow : BunnyPalette.muted)
                                                Text(hp).font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.text)
                                            }
                                            if let snip = hit["snippet"] as? String, !snip.isEmpty {
                                                Text(snip).font(.system(size: 10.5)).foregroundColor(BunnyPalette.muted).lineLimit(2)
                                            }
                                        }
                                        .padding(9).frame(maxWidth: .infinity, alignment: .leading)
                                        .background(BunnyPalette.elevated.opacity(0.6)).cornerRadius(8)
                                    }.buttonStyle(.plain)
                                }
                            } else {
                                if store.skyDriveEntries.isEmpty {
                                    GlassCard {
                                        Text(store.previewEnabled ? "This folder is empty. Upload a file or create a note." : "This folder is empty. Click Upload… or + Note above to add files to your private SkyDrive.")
                                            .font(.system(size: 12))
                                            .foregroundColor(BunnyPalette.muted)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                }
                                ForEach(Array(store.skyDriveEntries.enumerated()), id: \.offset) { _, entry in
                                    let ep = jsonStr(entry, "path")
                                    let isDir = jsonStr(entry, "kind") == "folder"
                                    let selected = store.skyDriveSelectedPath == ep
                                    Button {
                                        if isDir { Task { await store.loadSkyDrive(path: ep) } }
                                        else { Task { await store.openSkyDriveFile(ep) } }
                                    } label: {
                                        HStack(spacing: 8) {
                                            Image(systemName: isDir ? "folder.fill" : "doc.text.fill")
                                                .foregroundColor(isDir ? BunnyPalette.glow : BunnyPalette.text)
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(jsonStr(entry, "name")).font(.system(size: 12.5, weight: .semibold)).foregroundColor(BunnyPalette.text).lineLimit(1).truncationMode(.middle).help(jsonStr(entry, "name"))
                                                Text(isDir ? "Folder" : "\(formatBytes(jsonInt(entry, "size"))) · v\(jsonInt(entry, "versionCount") + 1)")
                                                    .font(.system(size: 10, design: .monospaced))
                                                    .foregroundColor(BunnyPalette.muted)
                                            }
                                            Spacer()
                                        }
                                        .padding(9)
                                        .background(selected ? BunnyPalette.action.opacity(0.32) : BunnyPalette.elevated.opacity(0.55))
                                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(selected ? BunnyPalette.glow : BunnyPalette.border, lineWidth: 1))
                                        .cornerRadius(8)
                                    }.buttonStyle(.plain)
                                }
                            }
                        }
                    }
                }
                .frame(width: 310)

                // Right Pane: File Preview, Save, Export, Trash & SHA-256 Versions
                VStack(alignment: .leading, spacing: 10) {
                    if !store.skyDriveSelectedPath.isEmpty {
                        GlassCard {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("/\(store.skyDriveSelectedPath)").font(.system(size: 13.5, weight: .bold, design: .monospaced)).lineLimit(1).truncationMode(.middle).help(store.skyDriveSelectedPath)
                                        if !store.skyDriveFileSha256.isEmpty {
                                            Text("SHA-256: \(store.skyDriveFileSha256.prefix(16))…")
                                                .font(.system(size: 10, design: .monospaced))
                                                .foregroundColor(BunnyPalette.muted)
                                        }
                                    }
                                    Spacer()
                                    if store.skyDriveFileEncoding == "utf8" {
                                        Button("Save Version") {
                                            Task { await store.saveSkyDriveFile() }
                                        }
                                        .buttonStyle(GlassPrimaryButtonStyle())
                                    }
                                    Button("Share 60m") {
                                        let target = store.skyDriveSelectedPath
                                        Task {
                                            let res = await store.sendCommand("skydrive.share.create", data: ["path": target, "ttlMinutes": 60])
                                            if res.ok {
                                                let share = jsonDict(jsonDict(res.data, "data") ?? res.data, "share") ?? [:]
                                                let tok = jsonStr(share, "token")
                                                NSPasteboard.general.clearContents()
                                                NSPasteboard.general.setString(tok, forType: .string)
                                                store.showToast("Share token copied (valid 60m)")
                                                await store.loadSkyDrive()
                                            } else {
                                                store.showToast("Share failed: \(res.error ?? "error")")
                                            }
                                        }
                                    }
                                    Button("Export…") { exportSelectedFile() }
                                    Button("Trash") {
                                        let target = store.skyDriveSelectedPath
                                        Task {
                                            let res = await store.sendCommand("skydrive.delete", data: ["path": target])
                                            if res.ok {
                                                store.skyDriveSelectedPath = ""
                                                store.skyDriveFileContent = ""
                                                store.skyDriveFileVersions = []
                                                store.showToast("Moved /\(target) to Trash")
                                                await store.loadSkyDrive()
                                                await store.refreshState()
                                            }
                                        }
                                    }
                                    .tint(BunnyPalette.negative)
                                }

                                if let problem = store.skyDriveSaveProblem {
                                    VStack(alignment: .leading, spacing: 6) {
                                        Text("Not saved: \(problem) Your text is still here.").font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.warning).fixedSize(horizontal: false, vertical: true)
                                        HStack {
                                            Button("Save as a copy") { Task { await store.saveSkyDriveCopy() } }.buttonStyle(GlassSecondaryButtonStyle())
                                            Button("Load the file again") { store.skyDrivePendingOpen = store.skyDriveSelectedPath }.buttonStyle(GlassSecondaryButtonStyle())
                                        }
                                    }
                                }
                                TextEditor(text: $store.skyDriveFileContent)
                                    .font(.system(size: 12, design: .monospaced))
                                    .frame(minHeight: 220)
                                    .padding(6)
                                    .background(BunnyPalette.field)
                                    .cornerRadius(8)
                                    .disabled(store.skyDriveFileEncoding != "utf8")
                            }
                        }

                        // SHA-256 Version History
                        GlassCard {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Version History (\(store.skyDriveFileVersions.count) snapshots)")
                                    .font(.system(size: 12.5, weight: .semibold))
                                if store.skyDriveFileVersions.isEmpty {
                                    Text("Editing and saving creates automatic SHA-256 version snapshots here.")
                                        .font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
                                } else {
                                    ScrollView {
                                        VStack(spacing: 5) {
                                            ForEach(Array(store.skyDriveFileVersions.enumerated()), id: \.offset) { _, v in
                                                let vid = jsonStr(v, "id")
                                                HStack {
                                                    Text("\(jsonStr(v, "sha256").prefix(12)) · \(formatBytes(jsonInt(v, "size"))) · \(jsonStr(v, "actor"))")
                                                        .font(.system(size: 10.5, design: .monospaced))
                                                        .foregroundColor(BunnyPalette.muted)
                                                    Spacer()
                                                    Button("Restore") {
                                                        Task {
                                                            let res = await store.sendCommand("skydrive.restoreVersion", data: ["path": store.skyDriveSelectedPath, "versionId": vid])
                                                            store.showToast(res.ok ? "Version restored" : "Error: \(res.error ?? "failed")")
                                                            await store.openSkyDriveFile(store.skyDriveSelectedPath)
                                                            await store.loadSkyDrive()
                                                        }
                                                    }
                                                    .font(.system(size: 11))
                                                }
                                                .padding(6).background(BunnyPalette.field).cornerRadius(6)
                                            }
                                        }
                                    }
                                    .frame(maxHeight: 120)
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading)
                        }
                    } else {
                        GlassCard {
                            VStack(alignment: .leading, spacing: 6) {
                                Text(store.previewEnabled ? "Select a file" : "Select a file from Bunny SkyDrive").font(.headline)
                                Text("Files stored here stay on your workstation, sync over your paired HTTPS/Tailscale bridge to iOS & Android, and auto-snapshot SHA-256 versions on every save.")
                                    .font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
                            }.frame(maxWidth: .infinity, alignment: .leading)
                        }
                        Spacer()
                    }
                }
            }
        }
        .padding(18)
        .confirmationDialog("“\(store.skyDriveSelectedPath)” has changes that are not saved.", isPresented: Binding(get: { store.skyDrivePendingOpen != nil }, set: { if !$0 { store.skyDrivePendingOpen = nil } }), titleVisibility: .visible) {
            Button("Discard my changes", role: .destructive) { if let next = store.skyDrivePendingOpen { Task { await store.openSkyDriveFile(next, discard: true) } } }
            Button("Keep editing", role: .cancel) {}
        }
        .task(id: store.connected) {
            if store.connected { await store.loadSkyDrive() }
        }
    }

    private func runSearch() {
        let q = store.skyDriveSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return }
        store.skyDriveShowTrash = false
        Task {
            let res = await store.sendCommand("skydrive.search", data: ["query": q])
            if res.ok {
                let d = jsonDict(res.data, "data") ?? res.data
                store.skyDriveSearchHits = jsonArray(d, "hits")
            }
        }
    }

    private func createFolder() {
        let name = store.skyDriveNewName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        let target = store.skyDrivePath.isEmpty ? name : "\(store.skyDrivePath)/\(name)"
        store.skyDriveNewName = ""
        Task {
            let res = await store.sendCommand("skydrive.mkdir", data: ["path": target])
            store.showToast(res.ok ? "Created folder /\(target)" : "Error: \(res.error ?? "failed")")
            await store.loadSkyDrive()
            await store.refreshState()
        }
    }

    private func createNote() {
        var name = store.skyDriveNewName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        if !name.contains(".") { name += ".md" }
        let target = store.skyDrivePath.isEmpty ? name : "\(store.skyDrivePath)/\(name)"
        Task {
            // A new note never replaces a file that is there.
            if await store.sendCommand("skydrive.read", data: ["path": target]).ok {
                store.showToast("/\(target) already exists. Choose another name.")
                return
            }
            store.skyDriveNewName = ""
            let res = await store.sendCommand("skydrive.write", data: ["path": target, "content": "# \(name)\n\n", "encoding": "utf8"])
            store.showToast(res.ok ? "Created /\(target)" : "Error: \(res.error ?? "failed")")
            await store.loadSkyDrive()
            await store.openSkyDriveFile(target)
            await store.refreshState()
        }
    }

    private func pickAndUploadFile() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        if panel.runModal() == .OK, let url = panel.url, let data = try? Data(contentsOf: url) {
            let target = store.skyDrivePath.isEmpty ? url.lastPathComponent : "\(store.skyDrivePath)/\(url.lastPathComponent)"
            let b64 = data.base64EncodedString()
            Task {
                let res = await store.sendCommand("skydrive.write", data: ["path": target, "content": b64, "encoding": "base64"])
                store.showToast(res.ok ? "Uploaded /\(target)" : "Upload failed: \(res.error ?? "error")")
                await store.loadSkyDrive()
                await store.refreshState()
            }
        }
    }

    private func exportSelectedFile() {
        let target = store.skyDriveSelectedPath
        guard !target.isEmpty else { return }
        Task {
            let res = await store.sendCommand("skydrive.read", data: ["path": target, "encoding": "base64"])
            guard res.ok else { return }
            let d = jsonDict(res.data, "data") ?? res.data
            let b64 = jsonStr(d, "content")
            guard let bytes = Data(base64Encoded: b64) else { return }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = URL(fileURLWithPath: target).lastPathComponent
            if panel.runModal() == .OK, let url = panel.url {
                do {
                    try bytes.write(to: url)
                    store.showToast("Exported \(url.lastPathComponent)")
                } catch { store.showToast("Not exported: \(error.localizedDescription)") }
            }
        }
    }

    private func formatBytes(_ n: Int) -> String {
        if n < 1024 { return "\(n) B" }
        if n < 1024 * 1024 { return String(format: "%.1f KB", Double(n) / 1024.0) }
        return String(format: "%.1f MB", Double(n) / (1024.0 * 1024.0))
    }
}

struct SettingsHubScreen: View {
    @ObservedObject var store: AppStore
    let onDockChanged: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            AdaptiveToolbar(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text("06")
                            .font(.system(size: 10, weight: .bold, design: .monospaced))
                            .foregroundColor(BunnyPalette.glow)
                        Text("SYSTEM & POLICY")
                            .font(.system(size: 10, weight: .semibold, design: .monospaced))
                            .tracking(0.8)
                            .foregroundColor(BunnyPalette.muted)
                    }
                    Text("Settings")
                        .font(.system(size: 18, weight: .semibold))
                        .tracking(-0.3)
                        .foregroundColor(BunnyPalette.text)
                }
            } trailing: {
                SegmentedFieldDock(
                    options: SettingsSubTab.allCases,
                    selection: $store.settingsSubTab,
                    label: { $0.rawValue }
                )
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .background(BunnyPalette.field.opacity(0.76))
            Rectangle().fill(Color.white.opacity(0.08)).frame(height: 1)

            switch store.settingsSubTab {
            case .general: SettingsScreen(store: store, onDockChanged: onDockChanged)
            case .connections: ConnectionsScreen(store: store)
            case .models: ModelsScreen(store: store)
            case .voice: VoiceScreen(store: store)
            case .pairing: DevicesScreen(store: store)
            case .errors: ErrorsScreen(store: store)
            }
        }
    }
}

// MARK: - 1. Chat Screen

// ChatScreen now lives in ChatComposer.swift (Claude Code / Codex-grade Markdown & Composer)

// MARK: - 2. Agent Dashboard Screen

struct AgentsScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("Agent dashboard").font(.system(size: 26, weight: .semibold))
                    Spacer()
                    Button("New mission") { store.tasksSubTab = .projects }.buttonStyle(GlassPrimaryButtonStyle())
                }
                OrbitSummary(items: [
                    ("Active agents", String(store.notchChips.filter { $0.kind == "slot" && $0.isActive }.count)),
                    ("Running missions", String(store.missions.filter { jsonStr($0, "state") == "running" }.count)),
                    ("Pending approvals", String(store.pendingApprovals.count))
                ], available: store.connected)

                // 4 Personal Agent Slots
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 4), spacing: 10) {
                    let weapons = ["gada", "spear", "chakra", "sword"]
                    let names = ["Gada", "Spear", "Chakra", "Sword"]
                    ForEach(0..<4, id: \.self) { idx in
                        let slot = idx < store.personalAgentSlots.count ? store.personalAgentSlots[idx] : [:]
                        let pres = jsonDict(slot, "presentation") ?? [:]
                        let st = jsonStr(pres, "state", default: "idle")
                        let lbl = jsonStr(pres, "label", default: names[idx])
                        let weapon = jsonStr(slot, "weapon", default: weapons[idx]).lowercased()
                        GlassCard(cornerRadius: 14, padding: 13, elevation: .sm, interactive: true) {
                            VStack(spacing: 8) {
                                ZStack {
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .fill(
                                            RadialGradient(
                                                colors: [BunnyPalette.elevated, BunnyPalette.field],
                                                center: UnitPoint(x: 0.5, y: 0.35),
                                                startRadius: 2,
                                                endRadius: 34
                                            )
                                        )
                                    if let img = CharacterArt.image(named: "\(weapon).compact") {
                                        Image(nsImage: img).resizable().scaledToFit().padding(6)
                                    }
                                }
                                .frame(width: 48, height: 48)
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .strokeBorder(Color.white.opacity(0.10), lineWidth: 1)
                                )
                                Text(lbl).font(.system(size: 13, weight: .semibold)).foregroundColor(BunnyPalette.text)
                                StatusBadgePill(
                                    text: st.uppercased(),
                                    color: st == "idle" ? BunnyPalette.muted : BunnyPalette.glow,
                                    showDot: st != "idle"
                                )
                            }
                            .frame(maxWidth: .infinity)
                        }
                    }
                }

                // Missions & Active Tasks
                GlassCard {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("Missions & Active Runs (\(store.missions.count))").font(.headline)
                            Spacer()
                            if !store.pendingApprovals.isEmpty {
                                Button("Review Plan & Approve") { store.selectedTab = .approvals }
                                    .buttonStyle(GlassPrimaryButtonStyle())
                            }
                        }
                        if store.missions.isEmpty && store.tasks.isEmpty {
                            Text("No active missions or tasks yet. Create one in Projects & Tasks or Chat.")
                                .foregroundColor(BunnyPalette.muted)
                        } else {
                            ForEach(Array(MissionWords.ordered(store.missions).prefix(15).enumerated()), id: \.offset) { _, m in
                                let mid = jsonStr(m, "id")
                                let title = jsonStr(m, "title", default: jsonStr(m, "objective", default: mid))
                                let state = jsonStr(m, "state")
                                let steps = jsonArray(m, "steps")
                                let isSelected = store.selectedMissionId == mid
                                let lifecycle = WorkLifecycle(store.snapshot, kind: "mission", id: mid)
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack {
                                        Button {
                                            store.selectedMissionId = isSelected ? nil : mid
                                        } label: {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(title).font(.system(size: 13, weight: .semibold)).foregroundColor(BunnyPalette.text)
                                                Text("ID \(mid.prefix(8)) · State: \(lifecycle?.label ?? MissionWords.state(m)) · Steps: \(steps.count)")
                                                    .font(.system(size: 11, design: .monospaced))
                                                    .foregroundColor(BunnyPalette.muted)
                                            }
                                        }.buttonStyle(.plain)
                                        Spacer()
                                        if state == "waiting_for_approval" {
                                            Button("Approve") { store.selectedTab = .approvals }.buttonStyle(GlassPrimaryButtonStyle())
                                        }
                                        MissionButtons(mission: m, store: store)
                                    }
                                    if isSelected, let lifecycle { WorkTrail(work: lifecycle) }
                                    MissionWhy(mission: m, store: store)
                                    if isSelected && !steps.isEmpty {
                                        Divider().background(BunnyPalette.border)
                                        ForEach(Array(steps.enumerated()), id: \.offset) { sIdx, st in
                                            let stState = jsonStr(st, "state", default: "pending")
                                            let role = jsonStr(st, "role", default: jsonStr(st, "team", default: "step"))
                                            let resObj = jsonDict(st, "result") ?? [:]
                                            let summary = jsonStr(resObj, "summary")
                                            let verified = jsonBool(resObj, "verified")
                                            HStack(alignment: .top, spacing: 8) {
                                                Text("#\(jsonInt(st, "index", default: sIdx + 1))")
                                                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                                                    .foregroundColor(BunnyPalette.glow)
                                                VStack(alignment: .leading, spacing: 2) {
                                                    HStack(spacing: 6) {
                                                        Text(role).font(.system(size: 11.5, weight: .semibold))
                                                        Text(stState.uppercased())
                                                            .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                                            .padding(.horizontal, 5).padding(.vertical, 1)
                                                            .background(stState == "completed" ? BunnyPalette.positive.opacity(0.25) : BunnyPalette.elevated)
                                                            .cornerRadius(4)
                                                        if verified {
                                                            Text("✓ verified").font(.system(size: 9.5)).foregroundColor(BunnyPalette.positive)
                                                        }
                                                    }
                                                    if !summary.isEmpty {
                                                        Text(summary).font(.system(size: 11)).foregroundColor(BunnyPalette.muted).lineLimit(2)
                                                    }
                                                }
                                                Spacer()
                                            }
                                            .padding(.vertical, 3)
                                        }
                                    }
                                }
                                .padding(8)
                                .background(BunnyPalette.field)
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(isSelected ? BunnyPalette.glow.opacity(0.6) : Color.clear, lineWidth: 1))
                                .cornerRadius(8)
                            }
                        }
                    }
                }

                // Agent Teams
                if !store.agents.isEmpty {
                    GlassCard {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Agent Teams (\(store.agents.count))").font(.headline)
                            ForEach(Array(store.agents.prefix(10).enumerated()), id: \.offset) { _, ag in
                                let aid = jsonStr(ag, "id")
                                let st = jsonStr(ag, "state")
                                HStack {
                                    VStack(alignment: .leading) {
                                        Text(jsonStr(ag, "objective", default: jsonStr(ag, "name", default: aid)))
                                            .font(.system(size: 13, weight: .semibold))
                                        Text("Agent \(aid.prefix(8)) · \(st)")
                                            .font(.system(size: 11, design: .monospaced))
                                            .foregroundColor(BunnyPalette.muted)
                                    }
                                    Spacer()
                                    if st == "CREATED" {
                                        Button("Start Planning") {
                                            Task { _ = await store.sendCommand("agent.start", data: ["id": aid]); await store.refreshState() }
                                        }.buttonStyle(GlassPrimaryButtonStyle())
                                    }
                                    if st == "RUNNING" {
                                        Button("Pause") { Task { _ = await store.sendCommand("agent.pause", data: ["id": aid]); await store.refreshState() } }
                                    }
                                    if st == "PAUSED" {
                                        Button("Resume") { Task { _ = await store.sendCommand("agent.resume", data: ["id": aid]); await store.refreshState() } }
                                    }
                                    if !["COMPLETED", "FAILED", "STOPPED"].contains(st) {
                                        Button("Stop") { Task { _ = await store.sendCommand("agent.stop", data: ["id": aid]); await store.refreshState() } }
                                            .tint(BunnyPalette.negative)
                                    }
                                }
                                .padding(8)
                                .background(BunnyPalette.field)
                                .cornerRadius(8)
                            }
                        }
                    }
                }
            }
            .padding(18)
        }
    }
}

// MARK: - 3. Projects & Tasks Screen

struct ProjectsScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if !store.previewEnabled { Text("Projects & Tasks").font(.system(size: 24, weight: .bold)) }
                OrbitSummary(items: [("Projects", String(store.projects.count)), ("Agent slots", String(store.personalAgentSlots.count)), ("Missions", String(store.missions.count))], available: store.connected)

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Register Workspace").font(.headline)
                        HStack {
                            TextField("Folder path (/Users/...)", text: $store.projFolderPath).glassInputWell()
                            Button("Browse…") {
                                let panel = NSOpenPanel()
                                panel.canChooseFiles = false
                                panel.canChooseDirectories = true
                                if panel.runModal() == .OK, let u = panel.url {
                                    store.projFolderPath = u.path
                                    if store.projName.isEmpty { store.projName = u.lastPathComponent }
                                }
                            }
                        }
                        HStack {
                            TextField("Project name", text: $store.projName).glassInputWell()
                            TextField("Description (optional)", text: $store.projDesc).glassInputWell()
                            Button("Register") {
                                Task {
                                    let res = await store.sendCommand("project.add", data: ["path": store.projFolderPath, "name": store.projName, "description": store.projDesc])
                                    store.showToast(res.ok ? "Project registered" : "Error: \(res.error ?? "failed")")
                                    await store.refreshState()
                                }
                            }
                            .buttonStyle(GlassPrimaryButtonStyle())
                            .disabled(store.projFolderPath.isEmpty || store.projName.isEmpty)
                        }
                    }
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Registered Projects (\(store.projects.count))").font(.headline)
                        ForEach(Array(store.projects.enumerated()), id: \.offset) { _, p in
                            let pid = jsonStr(p, "id")
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(jsonStr(p, "name", default: pid)).font(.system(size: 13, weight: .semibold))
                                    Text(jsonStr(p, "path")).font(.system(size: 11, design: .monospaced)).foregroundColor(BunnyPalette.muted)
                                }
                                Spacer()
                                if store.previewEnabled {
                                    Button("Chat") { store.openProjectInChat(pid) }
                                        .accessibilityLabel("Chat in " + jsonStr(p, "name"))
                                }
                                Button(store.selectedProjectId == pid ? "Selected" : "Use") { store.selectedProjectId = pid }
                            }
                            .padding(8).background(BunnyPalette.field).cornerRadius(8)
                        }
                    }
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Submit Multi-Agent Mission").font(.headline)
                        TextField("Mission objective…", text: $store.missionObjective).glassInputWell()
                        Button("Propose Plan") {
                            var payload: [String: Any] = ["objective": store.missionObjective, "mode": "fast", "localOnly": store.localOnly]
                            if !store.selectedProjectId.isEmpty { payload["projectId"] = store.selectedProjectId }
                            Task {
                                let res = await store.sendCommand("mission.create", data: payload)
                                store.showToast(res.ok ? "Plan proposed!" : "Error: \(res.error ?? "failed")")
                                store.missionObjective = ""
                                store.tasksSubTab = .agents
                                store.selectedTab = .tasks
                                await store.refreshState()
                            }
                        }
                        .buttonStyle(GlassPrimaryButtonStyle())
                        .disabled(store.missionObjective.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Create Agent Team").font(.headline)
                        TextField("Team objective…", text: $store.teamObjective).glassInputWell()
                        TextField("Output folder (optional)", text: $store.teamOutputDir).glassInputWell()
                        Text("Requirements (one per line: `check [value] | description` — supports html_id, html_text, markdown_heading, link_to, dataset_values, no_external_resources)")
                            .font(.system(size: 10.5)).foregroundColor(BunnyPalette.muted)
                        TextEditor(text: $store.teamRequirementsText)
                            .font(.system(size: 11.5, design: .monospaced))
                            .frame(height: 68)
                            .padding(4)
                            .insetGlassWell(cornerRadius: 8)
                        Button("Create Team") {
                            let parsedReqs = parseTeamRequirements(store.teamRequirementsText)
                            var team: [String: Any] = ["requirements": parsedReqs]
                            if !store.teamOutputDir.isEmpty { team["outputDir"] = store.teamOutputDir }
                            var payload: [String: Any] = ["objective": store.teamObjective, "team": team]
                            if !store.selectedProjectId.isEmpty { payload["projectId"] = store.selectedProjectId }
                            Task {
                                let res = await store.sendCommand("agent.create", data: payload)
                                store.showToast(res.ok ? "Agent Team created (\(parsedReqs.count) requirements)" : "Error: \(res.error ?? "failed")")
                                store.teamObjective = ""
                                store.teamRequirementsText = ""
                                store.tasksSubTab = .agents
                                store.selectedTab = .tasks
                                await store.refreshState()
                            }
                        }
                        .buttonStyle(GlassPrimaryButtonStyle())
                        .disabled(store.teamObjective.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .padding(18)
        }
    }
}

// ConnectedTaskScreen now lives in ConnectionsHub.swift

// MARK: - 4. Approval Center Screen

struct ApprovalsScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 10) {
                GlassChapterHeader(index: "04", eyebrow: "Security Authority", title: "Approval Center (\(store.pendingApprovals.count))")
                if store.pendingApprovals.isEmpty {
                    GlassCard {
                        Text(store.connected ? "No pending approvals. Actions and plans requiring review will appear here." : "Connect to Bunny Host to check pending approvals.")
                            .foregroundColor(BunnyPalette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                } else {
                    ScrollView {
                        VStack(spacing: 8) {
                            ForEach(store.pendingApprovals) { item in
                                let sel = store.selectedApprovalKey == item.key
                                Button {
                                    store.selectedApprovalKey = item.key
                                    if item.category == "action" { Task { await store.inspectAction(item) } }
                                } label: {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(plainLine(item.title)).font(.system(size: 13, weight: .semibold)).foregroundColor(BunnyPalette.text).lineLimit(2)
                                        Text(plainLine(item.subtitle)).font(.system(size: 11)).foregroundColor(BunnyPalette.muted).lineLimit(3)
                                    }
                                    .padding(10)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(sel ? BunnyPalette.action.opacity(0.35) : BunnyPalette.elevated.opacity(0.6))
                                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(sel ? BunnyPalette.glow : BunnyPalette.border, lineWidth: 1))
                                    .cornerRadius(8)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
                Spacer()
                if !store.approvalReceipts.isEmpty {
                    GlassCard {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Session Receipts").font(.caption).bold()
                            ForEach(store.approvalReceipts.prefix(5), id: \.self) { r in
                                Text(r).font(.system(size: 10, design: .monospaced)).foregroundColor(BunnyPalette.muted)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .frame(width: 340)

            // Detail & Approve/Deny
            VStack(alignment: .leading, spacing: 12) {
                if let item = store.pendingApprovals.first(where: { $0.key == store.selectedApprovalKey }) {
                    GlassCard {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(plainLine(item.title)).font(.headline).lineLimit(4)
                            if !item.subtitle.isEmpty { Text(plainLine(item.subtitle)).font(.system(size: 12)).fixedSize(horizontal: false, vertical: true).lineLimit(8) }
                            Text(item.scopeSummary).font(.system(size: 12, design: .monospaced)).foregroundColor(BunnyPalette.muted)
                            if let d = item.digest { Text("Digest / Ref: \(d)").font(.system(size: 11, design: .monospaced)).foregroundColor(BunnyPalette.warning) }
                            if item.category == "action" && store.inspectedActionKey == item.key, let insp = store.inspectedAction {
                                let ctx = jsonDict(insp, "context") ?? [:]
                                VStack(alignment: .leading, spacing: 4) {
                                    if let se = ctx["sideEffect"] as? String, !se.isEmpty {
                                        Text("Side Effect: \(se)").font(.system(size: 11.5, weight: .semibold)).foregroundColor(BunnyPalette.warning)
                                    }
                                    if let exp = ctx["expected"] as? String, !exp.isEmpty {
                                        Text("Expected: \(exp)").font(.system(size: 11.5)).foregroundColor(BunnyPalette.text)
                                    }
                                    if let rec = ctx["recovery"] as? String, !rec.isEmpty {
                                        Text("Recovery: \(rec)").font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
                                    }
                                }
                                .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                                .background(BunnyPalette.field).cornerRadius(8)
                                ScrollView {
                                    Text(prettyJSON(insp)).font(.system(size: 11, design: .monospaced))
                                }.frame(maxHeight: 220)
                            } else if let diff = item.diffText {
                                ScrollView {
                                    Text(diff).font(.system(size: 11, design: .monospaced)).frame(maxWidth: .infinity, alignment: .leading)
                                }.frame(maxHeight: 280)
                            }
                            if let problem = store.approvalProblem, problem.key == item.key {
                                Label(problem.text, systemImage: "exclamationmark.triangle.fill")
                                    .font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.warning)
                                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                            }
                            HStack(spacing: 10) {
                                if item.category == "action" && store.inspectedActionKey != item.key {
                                    Button("Inspect Action") { Task { await store.inspectAction(item) } }
                                        .buttonStyle(GlassSecondaryButtonStyle())
                                }
                                Button { Task { await store.decideApproval(item, approve: true) } } label: {
                                    Label("Approve", systemImage: "checkmark")
                                        .font(.system(size: 12, weight: .semibold))
                                }
                                    .buttonStyle(GlassPrimaryButtonStyle(tint: BunnyPalette.positive))
                                    .disabled(store.decidingApproval != nil || item.category == "action" && store.inspectedActionKey != item.key)
                                Button { Task { await store.decideApproval(item, approve: false) } } label: {
                                    Label("Deny", systemImage: "xmark")
                                        .font(.system(size: 12, weight: .semibold))
                                }
                                    .buttonStyle(GlassDangerButtonStyle())
                                    .disabled(store.decidingApproval != nil)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                } else {
                    GlassCard {
                        Text(store.selectedApprovalKey == nil || store.pendingApprovals.isEmpty ? "Select an approval request to inspect its exact scope and receipts." : "This request has ended or changed. Choose another one.")
                            .foregroundColor(BunnyPalette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                Spacer()
            }
        }
        .padding(18)
        // Chosen once when the screen opens. A request that arrives later never takes the place of the one being read.
        .onAppear { if !store.pendingApprovals.contains(where: { $0.key == store.selectedApprovalKey }) { store.selectedApprovalKey = store.pendingApprovals.first?.key } }
    }
}

// MARK: - 5. Voice Studio Screen

struct VoiceScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        let v = store.voiceState
        let isOpen = jsonBool(v, "open")
        let st = jsonStr(v, "state", default: "CLOSED")
        let muted = jsonBool(v, "muted")
        let mode = jsonStr(v, "mode", default: "push_to_talk")
        let errMsg = jsonDict(v, "error").map { jsonStr($0, "message") } ?? ""
        let devs = jsonDict(v, "devices") ?? [:]
        let noInput = (jsonDict(devs, "input")?["present"] as? Bool) == false
        let micBlocked = noInput || jsonStr(devs, "micPrivacy") == "deny"

        let voiceOrbState: BunnyOrbState = {
            switch st.uppercased() {
            case "LISTENING", "ARMING": return .listening
            case "TRANSCRIBING", "PROCESSING": return .solving
            case "SPEAKING": return .composing
            default: return .working
            }
        }()

        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                GlassChapterHeader(index: "VOICE", eyebrow: "Native macOS Worker", title: "Voice Studio")
                Spacer()
                StatusBadgePill(
                    text: isOpen ? "\(st) · \(mode)" : "SESSION CLOSED",
                    color: isOpen ? BunnyPalette.positive : BunnyPalette.muted,
                    showDot: isOpen
                )
            }

            OrbitSummary(items: [("Session", isOpen ? "Open" : "Closed"),
                                 ("Mode", mode.replacingOccurrences(of: "_", with: " ").capitalized),
                                 ("Input", muted ? "Muted" : st.capitalized)], available: store.connected)
            if isOpen && micBlocked {
                Text(noInput ? "No microphone detected. Connect an input device or use a text turn below." : "Microphone access denied. Check Privacy & Security in System Settings.")
                    .foregroundColor(BunnyPalette.warning)
            }
            if !errMsg.isEmpty {
                Text(errMsg).foregroundColor(BunnyPalette.warning).font(.system(size: 12))
            }

            GlassCard(cornerRadius: 16, padding: 16, elevation: .md, interactive: true) {
                HStack(spacing: 18) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .fill(
                                RadialGradient(
                                    colors: [BunnyPalette.elevated, BunnyPalette.field],
                                    center: .center,
                                    startRadius: 4,
                                    endRadius: 56
                                )
                            )
                        ThinkingOrbView(state: voiceOrbState, size: .hero64, paused: !isOpen || muted)
                    }
                    .frame(width: 88, height: 88)
                    .overlay(
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .strokeBorder(
                                LinearGradient(
                                    colors: [Color.white.opacity(0.22), (isOpen ? BunnyPalette.positive : BunnyPalette.glow).opacity(0.32), Color.white.opacity(0.05)],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                ),
                                lineWidth: 1
                            )
                    )

                    VStack(alignment: .leading, spacing: 10) {
                        AdaptiveToolbar(spacing: 8) {
                            HStack(spacing: 8) {
                                Button(isOpen ? "Close Session" : "Open Voice Session") {
                                    Task {
                                        if isOpen {
                                            _ = await store.sendCommand("voice.session.close", data: ["source": "button"])
                                        } else {
                                            let res = await store.sendCommand("voice.session.open", data: ["mode": "push_to_talk"])
                                            if !res.ok { store.showToast("Voice open: \(res.error ?? "failed")") }
                                        }
                                        await store.refreshState()
                                    }
                                }
                                .buttonStyle(GlassPrimaryButtonStyle(tint: isOpen ? BunnyPalette.negative : BunnyPalette.action))

                                Button("Start Listening") {
                                    Task { _ = await store.sendCommand("voice.listen.start", data: ["source": "button"]); await store.refreshState() }
                                }
                                .buttonStyle(GlassSecondaryButtonStyle())
                                .disabled(!isOpen || micBlocked || jsonBool(v, "capturing"))

                                Button("Stop") {
                                    let tid = store.inputTurn
                                    Task { _ = await store.sendCommand("voice.listen.end", data: ["turnId": tid]); await store.refreshState() }
                                }
                                .buttonStyle(GlassSecondaryButtonStyle())
                                .disabled(!isOpen || !jsonBool(v, "capturing"))
                            }
                        } trailing: {
                            HStack(spacing: 8) {
                                Button {
                                    Task { _ = await store.sendCommand("voice.interrupt", data: ["source": "button"]); await store.refreshState() }
                                } label: {
                                    Label("Barge-In", systemImage: "bolt.fill")
                                }
                                .buttonStyle(GlassSecondaryButtonStyle())
                                .disabled(!isOpen)

                                Button(muted ? "Unmute" : "Mute") {
                                    Task { _ = await store.sendCommand("voice.mute", data: ["muted": !muted]); await store.refreshState() }
                                }
                                .buttonStyle(GlassSecondaryButtonStyle())
                                .disabled(!isOpen)

                                Button(mode == "hands_free" && isOpen ? "Stop Hands-Free" : "Hands-Free") {
                                    Task {
                                        if mode == "hands_free" && isOpen {
                                            _ = await store.sendCommand("voice.session.open", data: ["mode": "push_to_talk"])
                                        } else {
                                            _ = await store.sendCommand("voice.session.open", data: ["mode": "hands_free"])
                                            _ = await store.sendCommand("voice.listen.start", data: ["source": "hands_free"])
                                        }
                                        await store.refreshState()
                                    }
                                }
                                .buttonStyle(GlassSecondaryButtonStyle())
                            }
                        }

                        HStack {
                            Text("Input: \(jsonDict(devs, "input").map { jsonStr($0, "name", default: "none") } ?? "none") · Output: \(jsonDict(devs, "output").map { jsonStr($0, "name", default: "none") } ?? "none") · Mic: \(jsonStr(devs, "micPrivacy", default: "unknown"))")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundColor(BunnyPalette.muted)
                            Spacer()
                            Button("Grant Mic & Speech") {
                                AVCaptureDevice.requestAccess(for: .audio) { granted in
                                    DispatchQueue.main.async {
                                        store.micAuthStatus = granted ? "authorized" : "denied"
                                        store.showToast(granted ? "Microphone authorized" : "Microphone denied in System Settings")
                                    }
                                }
                                SFSpeechRecognizer.requestAuthorization { status in
                                    DispatchQueue.main.async {
                                        store.speechAuthStatus = (status == .authorized) ? "authorized" : "not_authorized"
                                    }
                                }
                            }
                            .buttonStyle(GlassSecondaryButtonStyle())
                        }
                    }
                }
            }

            HStack(spacing: 8) {
                TextField("Send text turn to Voice pipeline (e.g. 'what are my agents doing?')…", text: $store.voiceTextTurn)
                    .glassInputWell()
                Button("Ask") {
                    let t = store.voiceTextTurn
                    Task {
                        if !isOpen {
                            let opened = await store.sendCommand("voice.session.open", data: ["mode": "push_to_talk"])
                            guard opened.ok else { store.showToast("Voice open failed: " + (opened.error ?? "Unavailable")); return }
                        }
                        let res = await store.sendCommand("voice.text", data: ["text": t])
                        if res.ok && store.voiceTextTurn == t { store.voiceTextTurn = "" }
                        if !res.ok { store.showToast("Voice text failed: \(res.error ?? "error")") }
                        await store.refreshState()
                    }
                }
                .buttonStyle(GlassPrimaryButtonStyle())
                .disabled(store.voiceTextTurn.trimmingCharacters(in: .whitespaces).isEmpty)
            }

            GlassCard {
                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        if store.voiceLog.isEmpty {
                            Text("Voice transcript & spoken replies will appear here.").foregroundColor(BunnyPalette.muted)
                        }
                        ForEach(store.voiceLog, id: \.self) { line in
                            Text(line).font(.system(size: 12, design: .monospaced)).textSelection(.enabled)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .padding(18)
    }
}

// MARK: - 6. Task History Screen

struct HistoryScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        let doneTasks = store.tasks.filter { ["completed", "failed", "stopped"].contains(jsonStr($0, "state")) }
        let doneMissions = store.missions.filter { ["completed", "failed", "stopped"].contains(jsonStr($0, "state")) }

        return HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Task History").font(.system(size: 18, weight: .bold))
                ScrollView {
                    VStack(spacing: 6) {
                        ForEach(Array(doneMissions.prefix(20).enumerated()), id: \.offset) { _, m in
                            let id = jsonStr(m, "id")
                            Button {
                                let request = UUID()
                                store.historyRequest = request
                                store.selectedWork = ("mission", id)
                                store.selectedUncertainPtaskId = nil
                                store.historyReceiptChain = ""
                                store.historyDetailText = "Loading mission…"
                                Task {
                                    let res = await store.sendCommand("mission.get", data: ["id": id])
                                    guard store.historyRequest == request else { return }
                                    store.historyDetailText = res.ok ? prettyJSON(res.data) : (res.error ?? "Could not load the mission.")
                                }
                            } label: {
                                historyRow(title: "Mission: \(jsonStr(m, "title", default: id))", meta: WorkLifecycle(store.snapshot, kind: "mission", id: id)?.label ?? MissionWords.state(m))
                            }.buttonStyle(.plain)
                        }
                        ForEach(Array(doneTasks.prefix(30).enumerated()), id: \.offset) { _, t in
                            Button {
                                store.selectedUncertainPtaskId = nil
                                store.historyRequest = UUID()
                                store.selectedWork = ("task", jsonStr(t, "id"))
                                store.historyReceiptChain = ""
                                store.historyDetailText = prettyJSON(t)
                            } label: {
                                historyRow(title: String(jsonStr(t, "prompt", default: "Task").prefix(60)), meta: "\(WorkLifecycle(store.snapshot, kind: "task", id: jsonStr(t, "id"))?.label ?? jsonStr(t, "state")) · \(jsonStr(t, "model"))")
                            }.buttonStyle(.plain)
                        }
                        ForEach(Array(store.persistentTasks.prefix(20).enumerated()), id: \.offset) { _, pt in
                            let pid = jsonStr(pt, "id")
                            let st = jsonStr(pt, "state")
                            Button {
                                let request = UUID()
                                store.historyRequest = request
                                store.selectedWork = nil
                                store.historyDetailText = "Loading connected task…"
                                store.selectedUncertainPtaskId = (st == "UNCERTAIN") ? pid : nil
                                store.historyReceiptChain = ""
                                Task {
                                    let res = await store.sendCommand("ptask.get", data: ["id": pid])
                                    let rec = await store.sendCommand("action.receipts", data: ["id": pid])
                                    guard store.historyRequest == request else { return }
                                    if rec.ok {
                                        let ch = jsonDict(jsonDict(rec.data, "data") ?? rec.data, "chain") ?? [:]
                                        let ok = jsonBool(ch, "ok", default: true)
                                        let entries = jsonInt(ch, "entries")
                                        store.historyReceiptChain = ok ? "✓ Receipt Chain Verified (\(entries) entries)" : "✕ Receipt Chain Broken"
                                    }
                                    store.historyDetailText = prettyJSON(res.data)
                                }
                            } label: {
                                historyRow(title: "Connected: \(jsonStr(pt, "title", default: pid))", meta: st)
                            }.buttonStyle(.plain)
                        }
                    }
                }
            }.frame(width: 330)

            VStack(alignment: .leading, spacing: 10) {
                if let selectedWork = store.selectedWork, let work = WorkLifecycle(store.snapshot, kind: selectedWork.kind, id: selectedWork.id) {
                    Text(work.label).font(.headline)
                    WorkTrail(work: work)
                }
                if let uid = store.selectedUncertainPtaskId {
                    GlassCard {
                        HStack {
                            Text("Uncertain Operation Reconciliation:").font(.headline)
                            Button("Mark Happened") { Task { _ = await store.sendCommand("ptask.reconcile", data: ["id": uid, "decision": "happened"]); await store.refreshState() } }
                            Button("Not Happened") { Task { _ = await store.sendCommand("ptask.reconcile", data: ["id": uid, "decision": "not_happened"]); await store.refreshState() } }
                            Button("Abandon") { Task { _ = await store.sendCommand("ptask.reconcile", data: ["id": uid, "decision": "abandon"]); await store.refreshState() } }
                        }
                    }
                }
                if !store.historyReceiptChain.isEmpty {
                    Text(store.historyReceiptChain)
                        .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                        .foregroundColor(store.historyReceiptChain.hasPrefix("✓") ? BunnyPalette.positive : BunnyPalette.negative)
                        .padding(.horizontal, 10).padding(.vertical, 6)
                        .background(BunnyPalette.elevated).cornerRadius(8)
                }
                GlassCard {
                    ScrollView {
                        Text(store.historyDetailText)
                            .font(.system(size: 11, design: .monospaced))
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
        .padding(18)
    }

    private func historyRow(title: String, meta: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.system(size: 12.5, weight: .semibold)).foregroundColor(BunnyPalette.text).lineLimit(1)
            Text(meta).font(.system(size: 10.5, design: .monospaced)).foregroundColor(BunnyPalette.muted)
        }
        .padding(9).frame(maxWidth: .infinity, alignment: .leading)
        .background(BunnyPalette.elevated.opacity(0.55)).cornerRadius(8)
    }
}

// MARK: - 7. Lotus Memory Screen

struct NoteExclusionButton: View {
    @ObservedObject var store: AppStore
    let id: String

    var body: some View {
        Button(store.excludedMemoryIds.contains(id) ? "Include in this chat" : "Exclude from this chat") {
            store.toggleNote(id)
        }.disabled(store.chatSending).controlSize(.small)
    }
}

struct LotusScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                GlassChapterHeader(index: "05", eyebrow: "What your agents know", title: "Memory")
                OrbitSummary(items: [("Known by every agent", String(jsonInt(store.sharedMemory, "total"))),
                                     ("Shown below", String(store.lotusMemories.count)), ("Projects", String(store.projects.count))],
                             available: store.connected)

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Remember something").font(.headline)
                        Text(store.lotusLayer == "shared"
                             ? "The chat, every task and all four agents read this. A question gets up to six notes that fit, a Mission the eight closest."
                             : "Only this agent is given these notes, also when Claude or Codex does its work. Choose Every agent to share one.")
                            .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
                        HStack(spacing: 8) {
                            Picker("Scope", selection: $store.lotusLayer) {
                                Text("Every agent").tag("shared")
                                Text("Only Gada").tag("agent:1")
                                Text("Only Spear").tag("agent:2")
                                Text("Only Chakra").tag("agent:3")
                                Text("Only Sword").tag("agent:4")
                            }.labelsHidden().frame(width: 145)
                            TextField("Name", text: $store.lotusKey).glassInputWell()
                            TextField("What to remember", text: $store.lotusValue).glassInputWell()
                            Button("Remember") {
                                Task {
                                    let sc = store.lotusLayer, stays = sc == "shared" && store.lotusLocalOnly
                                    let res = await store.sendCommand("lotus.remember", data: ["scope": sc, "layer": "central", "key": store.lotusKey, "value": store.lotusValue, "origin": "user", "localOnly": stays])
                                    store.showToast(res.ok ? "Remembered" : "Error: \(res.error ?? "failed")")
                                    if res.ok { store.lotusKey = ""; store.lotusValue = ""; store.lotusLocalOnly = false }
                                    await store.refreshState()
                                }
                            }
                            .buttonStyle(GlassPrimaryButtonStyle())
                            .disabled(store.lotusKey.isEmpty || store.lotusValue.isEmpty)
                        }
                        if store.lotusLayer == "shared" {
                            Toggle("Stays on this Mac: never given to Claude, Codex or another cloud model", isOn: $store.lotusLocalOnly)
                                .toggleStyle(.checkbox).font(.system(size: 11.5))
                        }
                    }
                }

                if store.lotusLayer == "shared" && !store.suggestions.isEmpty {
                    GlassCard {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Worth remembering?").font(.headline)
                            Text("Sentences from your chat and from finished work. No agent reads them before you keep them.")
                                .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
                            ForEach(store.suggestions.map { (id: jsonStr($0, "id"), row: $0) }, id: \.id) { SuggestionRow(suggestion: $0.row, store: store) }
                        }
                    }
                }
                if store.lotusLayer == "shared" { CategoriesCard(store: store) }

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            TextField("Ask in your own words, as an agent would…", text: $store.lotusQuery).glassInputWell()
                                .onChange(of: store.lotusQuery) { store.lotusRecallResult = "" }
                            Button("Find") {
                                Task {
                                    await store.recallMemory()
                                }
                            }
                            .buttonStyle(GlassSecondaryButtonStyle())
                            .disabled(store.lotusQuery.isEmpty)
                        }
                        if store.lotusLayer == "shared" && !jsonBool(store.sharedMemory, "byMeaning", default: true) {
                            Text("Bunny finds entries only by exact words now: the search model does not answer. Start Ollama, or install it with: ollama pull nomic-embed-text")
                                .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted).textSelection(.enabled)
                        }
                        if !store.lotusRecallResult.isEmpty {
                            Text(store.lotusRecallResult).font(.system(size: 11, design: .monospaced)).textSelection(.enabled)
                        }
                    }
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(store.lotusLayer == "shared" ? "What every agent knows" : "What only this agent knows").frame(maxWidth: .infinity, alignment: .leading).font(.headline)
                        Text("Forgetting stops future retrieval. Previous messages and their note labels stay in saved chats. Exclusions apply only to this chat, not to separate tasks.")
                            .font(.caption).foregroundColor(BunnyPalette.muted)
                        ForEach(Array(store.lotusMemories.enumerated()), id: \.offset) { _, m in
                            let mid = jsonStr(m, "id"), stays = jsonBool(m, "localOnly")
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(jsonStr(m, "key") + (stays ? " · stays on this Mac" : "")).font(.system(size: 12.5, weight: .semibold))
                                    Text(verbatim: NoteReference(m).origin).font(.caption).foregroundColor(BunnyPalette.muted)
                                    if store.editingMemoryId == mid {
                                        TextField("Note", text: $store.memoryEditText, axis: .vertical)
                                        HStack {
                                            Button("Save") {
                                                let value = store.memoryEditText
                                                Task { await store.changeNote("lotus.correct", id: mid, fields: ["value": value]) }
                                            }.disabled(store.memoryEditText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                            Button("Cancel") { store.editingMemoryId = nil; store.memoryEditText = "" }
                                        }
                                    } else {
                                        Text(verbatim: jsonStr(m, "value")).font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
                                        HStack {
                                            Button("Edit") { store.editingMemoryId = mid; store.memoryEditText = jsonStr(m, "value") }
                                            if store.lotusLayer == "shared" { NoteExclusionButton(store: store, id: mid) }
                                        }.controlSize(.small)
                                    }
                                }
                                Spacer()
                                if store.lotusLayer == "shared" {
                                    if !store.categories.isEmpty {
                                        Picker("Category", selection: Binding(get: { jsonStr(m, "category") }, set: { chosen in
                                            Task { _ = await store.sendCommand("category.note", data: ["id": mid, "category": chosen.isEmpty ? NSNull() : chosen]); await store.refreshState() }
                                        })) {
                                            Text("No category").tag("")
                                            ForEach(store.categories.map { (id: jsonStr($0, "id"), name: jsonStr($0, "name")) }, id: \.id) { Text($0.name).tag($0.id) }
                                        }.labelsHidden().frame(width: 130)
                                    }
                                    Button(stays ? "Let cloud models read it" : "Keep on this Mac") {
                                        Task { await store.changeNote("lotus.private", id: mid, fields: ["localOnly": !stays]) }
                                    }
                                }
                                Button("Forget") {
                                    Task { await store.changeNote("lotus.forget", id: mid) }
                                }.tint(BunnyPalette.negative)
                            }
                            .padding(8).background(BunnyPalette.field).cornerRadius(8)
                        }
                    }
                }
            }
            .padding(18)
        }
    }
}

/// What belongs together, which agent does it, and how many notes go with it.
struct CategoriesCard: View {
    @ObservedObject var store: AppStore
    private func send(_ action: String, _ data: [String: Any], done: String) {
        Task {
            let res = await store.sendCommand(action, data: data)
            store.showToast(res.ok ? done : "Error: \(res.error ?? "failed")")
            if res.ok && data["text"] != nil { store.categoryText = "" }
            await store.refreshState()
        }
    }

    var body: some View {
        GlassCard {
            VStack(alignment: .leading, spacing: 8) {
                Text("Categories").font(.headline)
                Text("Work from the chat is prepared for the agent of its category, with the notes that belong to it. Bunny sorts both by itself, on this Mac.")
                    .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
                HStack(spacing: 8) {
                    TextField("3D for Gada: models and scenes in Blender", text: $store.categoryText).glassInputWell()
                    Button("Save") { send("category.save", ["text": store.categoryText], done: "Category saved") }
                        .buttonStyle(GlassPrimaryButtonStyle())
                        .disabled(store.categoryText.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                ForEach(store.categories.map { (id: jsonStr($0, "id"), row: $0) }, id: \.id) { item in
                    let notes = store.lotusMemories.filter { jsonStr($0, "category") == item.id }.count
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(jsonStr(item.row, "name")).font(.system(size: 12.5, weight: .semibold))
                            Text((jsonStr(item.row, "about").isEmpty ? "" : jsonStr(item.row, "about") + " · ") + (notes == 1 ? "1 note" : "\(notes) notes"))
                                .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
                        }
                        Spacer()
                        Picker("Agent", selection: Binding(get: { jsonInt(item.row, "slot") }, set: { slot in
                            send("category.save", ["name": jsonStr(item.row, "name"), "slot": slot == 0 ? NSNull() : slot], done: "Category saved")
                        })) {
                            Text("No agent").tag(0)
                            ForEach(1...4, id: \.self) { Text(store.agentName($0)).tag($0) }
                        }.labelsHidden().frame(width: 130)
                        Button("Remove") { send("category.forget", ["name": item.id], done: "Category removed. Its notes stay.") }.tint(BunnyPalette.negative)
                    }
                    .padding(8).background(BunnyPalette.field).cornerRadius(8)
                }
            }
        }
    }
}

// MARK: - 8. Models & AI Section (inside Settings)

struct ModelsScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                OrbitSummary(items: [("Model selection", store.selectedModelId == "auto" ? "Auto" : "Manual"),
                                     ("Providers", store.connected ? String(store.providers.count) : "Offline"),
                                     ("Local only", store.localOnly ? "On" : "Off")])
                HStack {
                    GlassChapterHeader(index: "MODELS", eyebrow: "Local-First Runtime", title: "Models & Local AI Providers")
                    Spacer()
                    Button("Discover Ollama") {
                        Task {
                            let res = await store.sendCommand("ma4.discover", data: [:])
                            store.showToast(res.ok ? "Ollama discovery refreshed" : "Error: \(res.error ?? "failed")")
                            await store.refreshState()
                        }
                    }.buttonStyle(GlassPrimaryButtonStyle())
                    Button("Test Hosted") {
                        Task {
                            let res = await store.sendCommand("intelligence.test", data: [:])
                            store.showToast(res.ok ? "Connection check completed" : "Error: \(res.error ?? "failed")")
                            await store.refreshState()
                        }
                    }.buttonStyle(GlassSecondaryButtonStyle())
                    Button("Scan Local Stack") {
                        Task {
                            let res = await store.sendCommand("macos.bridge.status", data: [:])
                            if res.ok { store.macEcosystem = jsonDict(res.data, "data") ?? res.data }
                        }
                    }.buttonStyle(GlassSecondaryButtonStyle())
                }

                if let use = store.tokenUse {
                    GlassCard {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Tokens used").font(.system(size: 13, weight: .semibold)).foregroundColor(BunnyPalette.text)
                            ForEach([("Today", "today"), ("Last 7 days", "week")], id: \.1) { title, key in
                                let day = jsonDict(use, key) ?? [:]
                                Text("\(title): \(TokenWords.short(TokenWords.total(day)))").font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.text)
                                ForEach(TokenWords.rows(day), id: \.name) { row in
                                    Text("\(row.name): \(row.used)").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
                                }
                            }
                            Text("Counted when an answer ends. Answers you stop halfway are not included.").font(.system(size: 11)).foregroundColor(BunnyPalette.subtle)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }

                if !store.macEcosystem.isEmpty {
                    let cli = jsonDict(store.macEcosystem, "bunnyCli") ?? [:]
                    let svcs = jsonDict(store.macEcosystem, "services") ?? [:]
                    GlassCard {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Apple M6 Local AI Ecosystem").font(.headline)
                            Text("Bunny CLI: \(jsonBool(cli, "installed") ? (jsonStr(cli, "version", default: "installed")) : "not found")")
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundColor(jsonBool(cli, "installed") ? BunnyPalette.positive : BunnyPalette.muted)
                            HStack(spacing: 12) {
                                ForEach(["ollama", "openWebUi", "mlxServer", "llamaServer", "comfyUi"], id: \.self) { k in
                                    let s = jsonDict(svcs, k) ?? [:]
                                    let up = jsonBool(s, "reachable")
                                    Text("\(up ? "●" : "○") \(k)")
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundColor(up ? BunnyPalette.positive : BunnyPalette.subtle)
                                }
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                }

                ForEach(Array(store.providers.enumerated()), id: \.offset) { _, p in
                    let pid = jsonStr(p, "id")
                    let avail = jsonStr(p, "availability")
                    let kind = jsonStr(p, "local_or_cloud")
                    let models = (p["models"] as? [String]) ?? []
                    GlassCard {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(pid.uppercased()).font(.headline)
                                Text("\(kind) · \(avail)")
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundColor(avail == "ready" ? BunnyPalette.positive : BunnyPalette.muted)
                            }
                            if models.isEmpty {
                                Text("No models reported").font(.caption).foregroundColor(BunnyPalette.subtle)
                            } else {
                                Text(models.joined(separator: "  ·  "))
                                    .font(.system(size: 11.5, design: .monospaced))
                                    .foregroundColor(BunnyPalette.text)
                                    .textSelection(.enabled)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            .padding(18)
        }
    }
}

// MARK: - 9. Device Pairing Screen

struct DevicesScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { context in MacPairingHubView(store: store, now: context.date) }
    }
}

// MARK: - 10. Settings & Policy Screen

struct SettingsScreen: View {
    @ObservedObject var store: AppStore
    let onDockChanged: () -> Void

    var body: some View {
        let th = store.thermalState
        let autoStop = jsonBool(th, "autoStop")
        let cpuWarn = jsonInt(th, "cpuWarn", default: 85)
        let gpuWarn = jsonInt(th, "gpuWarn", default: 85)
        let resumeOnStart = jsonBool(store.persistentPolicy, "resumeOnStart")

        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Settings & Policy").font(.system(size: 24, weight: .bold))
                OrbitSummary(items: [("Dock edge", store.config.edge.rawValue), ("Notch theme", store.config.notchTheme), ("Reduced motion", store.config.reducedMotion ? "On" : "Off")])

                GlassCard {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Glass Notch Appearance & Docking").font(.headline)
                        Text("Dock Edge").font(.subheadline)
                        SegmentedFieldDock(
                            options: NotchEdge.allCases,
                            selection: Binding(
                                get: { store.config.edge },
                                set: { edge in
                                    guard edge != store.config.edge else { return }
                                    store.config.edge = edge
                                    store.config.save()
                                    onDockChanged()
                                }
                            ),
                            label: { $0.rawValue }
                        )
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel("Dock Edge")

                        Text("Notch Theme").font(.subheadline)
                        SegmentedFieldDock(
                            options: ["Orbit", "System", "Dark", "Light", "HighContrast"],
                            selection: Binding(
                                get: { store.config.notchTheme },
                                set: { store.config.notchTheme = $0; store.config.save() }
                            ),
                            label: { $0 == "HighContrast" ? "High Contrast" : $0 }
                        )
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel("Notch Theme")

                        Toggle("Reduced Motion", isOn: Binding(
                            get: { store.config.reducedMotion },
                            set: { v in store.config.reducedMotion = v; store.config.save() }
                        ))
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }

                NoticesCard(store: store)

                GlassCard {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Host Policies (Authoritative on 127.0.0.1)").font(.headline)

                        Toggle("Allow Missions", isOn: Binding(
                            get: { store.missionsEnabled },
                            set: { v in
                                Task { _ = await store.sendCommand("mission.configure", data: ["enabled": v]); await store.refreshState() }
                            }
                        ))

                        Toggle("Auto-stop on thermal threshold (CPU \(cpuWarn)°C / GPU \(gpuWarn)°C)", isOn: Binding(
                            get: { autoStop },
                            set: { v in
                                Task { _ = await store.sendCommand("thermal.configure", data: ["cpuWarn": cpuWarn, "gpuWarn": gpuWarn, "autoStop": v]); await store.refreshState() }
                            }
                        ))

                        Toggle("Resume incomplete Connected Tasks on Host start", isOn: Binding(
                            get: { resumeOnStart },
                            set: { v in
                                var pol = store.persistentPolicy
                                pol["resumeOnStart"] = v
                                Task { _ = await store.sendCommand("ptask.policy", data: ["policy": pol]); await store.refreshState() }
                            }
                        ))
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(18)
        }
    }
}

// MARK: - Team Requirements Parser (matches Windows Projects screen)

func parseTeamRequirements(_ raw: String) -> [[String: Any]] {
    let allowed: Set<String> = ["html_id", "html_text", "markdown_heading", "link_to", "dataset_values", "no_external_resources"]
    var result: [[String: Any]] = []
    for line in raw.split(separator: "\n") {
        if result.count >= 12 { break }
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { continue }
        // Keep empty parts: a line of only "|" otherwise has no first part to read.
        let parts = trimmed.split(separator: "|", maxSplits: 1, omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
        let spec = parts[0]
        let desc = parts.count > 1 && !parts[1].isEmpty ? parts[1] : spec
        let tokens = spec.split(separator: " ", maxSplits: 1).map(String.init)
        guard let kind = tokens.first, allowed.contains(kind) else { continue }
        var check: [String: Any] = ["kind": kind]
        if tokens.count > 1 && !tokens[1].isEmpty { check["value"] = tokens[1] }
        result.append(["id": "req-\(result.count + 1)", "text": desc, "check": check])
    }
    return result
}
