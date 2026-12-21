import AppKit
import AVFoundation
import Speech
import SwiftUI

// MARK: - Main Workstation Shell (Streamlined 5-Tab Minimal Shell)

struct WorkstationRootView: View {
    @ObservedObject var store: AppStore
    let onToggleNotch: () -> Void
    let onDockChanged: () -> Void
    let onQuit: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            sidebar
            Divider().background(BunnyPalette.border)
            ZStack(alignment: .bottomTrailing) {
                contentView
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(BunnyPalette.bg)
                if let toast = store.toastMessage {
                    Text(toast)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(BunnyPalette.text)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(BunnyPalette.elevated)
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(BunnyPalette.glow, lineWidth: 1))
                        .cornerRadius(10)
                        .shadow(radius: 10)
                        .padding(16)
                }
            }
        }
        .preferredColorScheme(.dark)
        .frame(minWidth: 820, minHeight: 560)
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Hero Header
            HStack(spacing: 10) {
                if let img = CharacterArt.image(named: "bunny.hero") {
                    Image(nsImage: img).resizable().scaledToFit().frame(width: 40, height: 40).clipShape(RoundedRectangle(cornerRadius: 10))
                } else {
                    Text("🐰").font(.system(size: 28))
                }
                VStack(alignment: .leading, spacing: 1) {
                    Text("BUNNY A")
                        .font(.system(size: 15, weight: .heavy))
                        .foregroundColor(BunnyPalette.text)
                    Text("LOKAM · macOS Native")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundColor(BunnyPalette.muted)
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 14)

            // Host Connection Capsule
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(store.connected ? BunnyPalette.positive : BunnyPalette.negative)
                        .frame(width: 8, height: 8)
                    Text(store.connected ? "Host Connected" : "Disconnected")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(BunnyPalette.text)
                }
                Text(store.connected
                     ? "Epoch \(store.hostEpoch.prefix(8)) · \(store.eventsConnected ? "live stream" : "3s poll")"
                     : store.statusText)
                    .font(.system(size: 10))
                    .foregroundColor(BunnyPalette.muted)
                    .lineLimit(2)
            }
            .padding(9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(BunnyPalette.field)
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(BunnyPalette.border, lineWidth: 1))
            .cornerRadius(10)
            .padding(.horizontal, 10)

            // 5 Minimal Navigation Tabs
            VStack(spacing: 4) {
                ForEach(WorkstationTab.allCases) { tab in
                    let selected = store.selectedTab == tab
                    Button {
                        store.selectedTab = tab
                        if tab == .tasks && store.tasksSubTab == .connected {
                            Task { await store.loadConnectorRoots() }
                        }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: tab.icon)
                                .font(.system(size: 13))
                                .frame(width: 18)
                            Text(tab.label)
                                .font(.system(size: 13, weight: selected ? .semibold : .regular))
                            Spacer()
                            if tab == .approvals && !store.pendingApprovals.isEmpty {
                                Text("\(store.pendingApprovals.count)")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundColor(.black)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(BunnyPalette.warning)
                                    .clipShape(Capsule())
                            } else if let d = tab.shortcutDigit {
                                Text("⌘\(d)")
                                    .font(.system(size: 10, design: .monospaced))
                                    .foregroundColor(BunnyPalette.subtle)
                            }
                        }
                        .foregroundColor(selected ? .white : BunnyPalette.muted)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .background(selected ? BunnyPalette.action.opacity(0.9) : Color.clear)
                        .cornerRadius(8)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 8)

            Spacer()
            Divider().background(BunnyPalette.border)

            // Compact Footer Actions
            VStack(spacing: 6) {
                Button(action: onToggleNotch) {
                    Label(store.notchVisible ? "Hide Glass Notch" : "Show Glass Notch", systemImage: "sparkles.rectangle.stack")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(SidebarFooterButtonStyle())

                Button { Task { await store.refreshState() } } label: {
                    Label("Refresh (⌘R)", systemImage: "arrow.clockwise")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(SidebarFooterButtonStyle())

                Button(action: onQuit) {
                    Label("Quit Bunny A", systemImage: "power")
                        .foregroundColor(BunnyPalette.negative)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(SidebarFooterButtonStyle())
            }
            .padding(10)
        }
        .frame(width: 208)
        .background(BunnyPalette.sidebar)
    }

    @ViewBuilder
    private var contentView: some View {
        switch store.selectedTab {
        case .chat: ChatScreen(store: store)
        case .tasks: TasksHubScreen(store: store)
        case .skydrive: SkyDriveScreen(store: store)
        case .approvals: ApprovalsScreen(store: store)
        case .memory: LotusScreen(store: store)
        case .settings: SettingsHubScreen(store: store, onDockChanged: onDockChanged)
        }
    }
}

struct TasksHubScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text("Tasks & Agents")
                    .font(.system(size: 18, weight: .bold))
                Spacer()
                Picker("Tasks View", selection: $store.tasksSubTab) {
                    ForEach(TasksSubTab.allCases) { sub in
                        Text(sub.rawValue).tag(sub)
                    }
                }
                .pickerStyle(.segmented)
                .frame(width: 410)
            }
            .padding(.horizontal, 18)
            .padding(.top, 14)
            .padding(.bottom, 8)
            Divider().background(BunnyPalette.border)

            switch store.tasksSubTab {
            case .agents: AgentsScreen(store: store)
            case .skydive: SkyDiveScreen(store: store)
            case .projects: ProjectsScreen(store: store)
            case .connected: ConnectedTaskScreen(store: store)
            case .history: HistoryScreen(store: store)
            }
        }
        .onChange(of: store.tasksSubTab) {
            if store.tasksSubTab == .connected { Task { await store.loadConnectorRoots() } }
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
                        Text("🪂 Bunny SkyDive · Multi-Altitude Deep-Dive Swarm")
                            .font(.system(size: 14, weight: .bold))
                        Spacer()
                        Text("30,000 ft → 15,000 ft → 5,000 ft → 0 ft Touchdown")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundColor(BunnyPalette.glow)
                    }

                    HStack(spacing: 8) {
                        TextField("Topic or question to SkyDive into…", text: $store.skyDiveTopic)
                            .textFieldStyle(.roundedBorder)
                        Picker("Preset", selection: $store.skyDivePreset) {
                            Text("Research").tag("research")
                            Text("Codebase").tag("codebase")
                            Text("Strategy").tag("strategy")
                            Text("Technical Audit").tag("audit")
                        }
                        .frame(width: 145)
                        Button("🪂 Launch SkyDive") { launchDive() }
                            .buttonStyle(.borderedProminent)
                            .disabled(store.skyDiveTopic.trimmingCharacters(in: .whitespaces).isEmpty || !store.connected)
                    }

                    TextField("Optional custom tracks (comma-separated, e.g. Architecture, Security, Performance)", text: $store.skyDiveCustomTracks)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 11.5))
                }
            }

            // Split: Dives List (left) + 4-Altitude Dossier (right)
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Dives (\(dives.count))").font(.headline)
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
                                    Text("No SkyDives yet. Enter any topic above to drop from 30,000 ft to a Ground-Truth Briefing.")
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
                                HStack {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(jsonStr(activeDetail, "topic")).font(.headline)
                                        Text("Altitude: \(alt) ft · Status: \(status.uppercased()) · Preset: \(jsonStr(activeDetail, "preset"))")
                                            .font(.system(size: 11, design: .monospaced))
                                            .foregroundColor(BunnyPalette.muted)
                                    }
                                    Spacer()
                                    if status == "running" {
                                        Button("Abort Dive") {
                                            Task {
                                                _ = await store.sendCommand("skydive.cancel", data: ["id": did])
                                                await store.refreshState()
                                                await store.loadSkyDiveDetail(did)
                                            }
                                        }.tint(BunnyPalette.negative)
                                    }
                                    if !savedPath.isEmpty {
                                        Button("Open in SkyDrive") {
                                            store.selectedTab = .skydrive
                                            Task { await store.openSkyDriveFile(savedPath) }
                                        }
                                    }
                                    let finalOut = jsonStr(touchdown, "output")
                                    if !finalOut.isEmpty {
                                        Button("Copy Briefing") {
                                            NSPasteboard.general.clearContents()
                                            NSPasteboard.general.setString(finalOut, forType: .string)
                                            store.showToast("Briefing copied")
                                        }
                                    }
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
                            Text("Select a SkyDive on the left to inspect all 4 altitude layers (30,000 ft → 15,000 ft → 5,000 ft → 0 ft Touchdown).")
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
        return GlassCard {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(title).font(.system(size: 13, weight: .semibold))
                    Spacer()
                    Text("\(st.uppercased())\(model.isEmpty ? "" : " · \(model)")")
                        .font(.system(size: 10, weight: .bold, design: .monospaced))
                        .foregroundColor(st == "completed" ? BunnyPalette.positive : (st == "running" ? BunnyPalette.glow : BunnyPalette.muted))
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
                store.showToast("🪂 SkyDive launched at 30,000 ft!")
                await store.refreshState()
                if !did.isEmpty { await store.loadSkyDiveDetail(did) }
            } else {
                store.showToast("SkyDive failed: \(res.error ?? "error")")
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
            // Header stats + search + actions
            GlassCard {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 10) {
                        Image(systemName: "externaldrive.fill.badge.icloud")
                            .font(.system(size: 16))
                            .foregroundColor(BunnyPalette.glow)
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Bunny SkyDrive · Private Local Cloud")
                                .font(.system(size: 14, weight: .bold))
                            Text("\(rootPath) · \(fileCount) files · \(folderCount) folders · \(formatBytes(totalBytes)) · \(versionCount) versions · sync \(syncCursor.prefix(8))")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundColor(BunnyPalette.muted)
                                .lineLimit(1)
                        }
                        Spacer()
                        Button("Upload…") { pickAndUploadFile() }
                            .buttonStyle(.borderedProminent)
                        Button(store.skyDriveShowTrash ? "Browse Vault" : "Trash (\(trashCount))") {
                            store.skyDriveShowTrash.toggle()
                            Task { await store.loadSkyDrive() }
                        }
                        Button("Refresh") { Task { await store.loadSkyDrive() } }
                    }

                    HStack(spacing: 8) {
                        TextField("Search filenames or text content…", text: $store.skyDriveSearchQuery)
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { runSearch() }
                        Button("Search") { runSearch() }
                            .disabled(store.skyDriveSearchQuery.trimmingCharacters(in: .whitespaces).isEmpty)
                        if !store.skyDriveSearchHits.isEmpty {
                            Button("Clear") { store.skyDriveSearchHits = []; store.skyDriveSearchQuery = "" }
                        }
                        Divider().frame(height: 18)
                        TextField("New folder or note.md…", text: $store.skyDriveNewName)
                            .textFieldStyle(.roundedBorder)
                            .frame(width: 190)
                        Button("+ Folder") { createFolder() }
                            .disabled(store.skyDriveNewName.trimmingCharacters(in: .whitespaces).isEmpty)
                        Button("+ Note") { createNote() }
                            .disabled(store.skyDriveNewName.trimmingCharacters(in: .whitespaces).isEmpty)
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
                                            Text("\(isDir ? "📁" : "📄") \(hp)").font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.text)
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
                                        Text("This folder is empty. Click Upload… or + Note above to add files to your private SkyDrive.")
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
                                                Text(jsonStr(entry, "name")).font(.system(size: 12.5, weight: .semibold)).foregroundColor(BunnyPalette.text)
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
                                        Text("/\(store.skyDriveSelectedPath)").font(.system(size: 13.5, weight: .bold, design: .monospaced))
                                        if !store.skyDriveFileSha256.isEmpty {
                                            Text("SHA-256: \(store.skyDriveFileSha256.prefix(16))…")
                                                .font(.system(size: 10, design: .monospaced))
                                                .foregroundColor(BunnyPalette.muted)
                                        }
                                    }
                                    Spacer()
                                    if store.skyDriveFileEncoding == "utf8" {
                                        Button("Save Version") {
                                            Task {
                                                var payload: [String: Any] = ["path": store.skyDriveSelectedPath, "content": store.skyDriveFileContent, "encoding": "utf8"]
                                                if !store.skyDriveFileSha256.isEmpty { payload["expectedSha256"] = store.skyDriveFileSha256 }
                                                let res = await store.sendCommand("skydrive.write", data: payload)
                                                store.showToast(res.ok ? "Saved (prior version snapshotted)" : "Error: \(res.error ?? "failed")")
                                                await store.openSkyDriveFile(store.skyDriveSelectedPath)
                                                await store.loadSkyDrive()
                                                await store.refreshState()
                                            }
                                        }
                                        .buttonStyle(.borderedProminent)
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
                                Text("Select a file from Bunny SkyDrive").font(.headline)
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
        .onAppear { Task { await store.loadSkyDrive() } }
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
        store.skyDriveNewName = ""
        Task {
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
                try? bytes.write(to: url)
                store.showToast("Exported \(url.lastPathComponent)")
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
            HStack(spacing: 12) {
                Text("Settings")
                    .font(.system(size: 18, weight: .bold))
                Spacer()
                Picker("Settings View", selection: $store.settingsSubTab) {
                    ForEach(SettingsSubTab.allCases) { sub in
                        Text(sub.rawValue).tag(sub)
                    }
                }
                .pickerStyle(.segmented)
                .frame(width: 380)
            }
            .padding(.horizontal, 18)
            .padding(.top, 14)
            .padding(.bottom, 8)
            Divider().background(BunnyPalette.border)

            switch store.settingsSubTab {
            case .general: SettingsScreen(store: store, onDockChanged: onDockChanged)
            case .models: ModelsScreen(store: store)
            case .voice: VoiceScreen(store: store)
            case .pairing: DevicesScreen(store: store)
            }
        }
    }
}

struct SidebarFooterButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .medium))
            .foregroundColor(BunnyPalette.text)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(configuration.isPressed ? BunnyPalette.elevated : BunnyPalette.field)
            .overlay(RoundedRectangle(cornerRadius: 7).stroke(BunnyPalette.border, lineWidth: 1))
            .cornerRadius(7)
    }
}

struct GlassCard<Content: View>: View {
    let content: Content
    init(@ViewBuilder content: () -> Content) { self.content = content() }
    var body: some View {
        content
            .padding(14)
            .background(BunnyPalette.elevated.opacity(0.65))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(BunnyPalette.border, lineWidth: 1))
            .cornerRadius(12)
    }
}

// MARK: - 1. Chat Screen

struct ChatScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        VStack(spacing: 12) {
            // Top bar
            HStack(spacing: 10) {
                Text("Chat & Conversation")
                    .font(.system(size: 18, weight: .bold))
                    .foregroundColor(BunnyPalette.text)
                Spacer()
                Picker("Speaker", selection: $store.selectedSpeakerSlot) {
                    Text("Bunny (Main)").tag(0)
                    Text("Gada (Slot 1)").tag(1)
                    Text("Spear (Slot 2)").tag(2)
                    Text("Chakra (Slot 3)").tag(3)
                    Text("Sword (Slot 4)").tag(4)
                }
                .frame(width: 150)

                Picker("Model", selection: $store.selectedModelId) {
                    ForEach(store.modelOptions) { opt in
                        Text(opt.label).tag(opt.id)
                    }
                }
                .frame(width: 220)

                Toggle("Local only", isOn: $store.localOnly)
                    .toggleStyle(.checkbox)

                Button("New Chat") { store.chatMessages.removeAll() }
            }

            // Messages
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        if store.chatMessages.isEmpty {
                            GlassCard {
                                VStack(alignment: .leading, spacing: 6) {
                                    Text("Local-first AI on Apple M6")
                                        .font(.headline)
                                    Text("Ask Bunny anything. Local Ollama queries launch automatically; external/tool actions route safely through the Approval Center.")
                                        .font(.subheadline)
                                        .foregroundColor(BunnyPalette.muted)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                        ForEach(store.chatMessages) { msg in
                            VStack(alignment: msg.isUser ? .trailing : .leading, spacing: 4) {
                                HStack {
                                    Text(msg.speaker)
                                        .font(.system(size: 11, weight: .semibold))
                                        .foregroundColor(msg.isUser ? BunnyPalette.glow : BunnyPalette.positive)
                                    if !msg.meta.isEmpty {
                                        Text(msg.meta)
                                            .font(.system(size: 10, design: .monospaced))
                                            .foregroundColor(BunnyPalette.subtle)
                                    }
                                    Spacer()
                                    Button("Copy") {
                                        NSPasteboard.general.clearContents()
                                        NSPasteboard.general.setString(msg.text, forType: .string)
                                        store.showToast("Copied to clipboard")
                                    }
                                    .buttonStyle(.borderless)
                                    .font(.system(size: 10.5))
                                }
                                Text(msg.text)
                                    .textSelection(.enabled)
                                    .font(.system(size: 13))
                                    .foregroundColor(BunnyPalette.text)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .padding(12)
                            .background(msg.isUser ? BunnyPalette.action.opacity(0.22) : BunnyPalette.elevated.opacity(0.65))
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(msg.isUser ? BunnyPalette.action.opacity(0.5) : BunnyPalette.border, lineWidth: 1))
                            .cornerRadius(10)
                            .id(msg.id)
                        }
                    }
                    .padding(.vertical, 4)
                }
                .onChange(of: store.chatMessages.count) {
                    if let last = store.chatMessages.last { proxy.scrollTo(last.id, anchor: .bottom) }
                }
            }

            // Inline Voice Quick Bar (Voice Studio folded into Chat + Settings -> Voice)
            let v = store.voiceState
            let voiceOpen = jsonBool(v, "open")
            let voiceStateLabel = jsonStr(v, "state", default: "OFF")
            let voiceMuted = jsonBool(v, "muted")
            let voiceCapturing = jsonBool(v, "capturing")
            HStack(spacing: 8) {
                Button {
                    Task {
                        if !voiceOpen {
                            let res = await store.sendCommand("voice.session.open", data: ["mode": "push_to_talk"])
                            if res.ok {
                                _ = await store.sendCommand("voice.listen.start", data: ["source": "chat_inline"])
                            } else {
                                store.showToast("Voice: \(res.error ?? "unavailable")")
                            }
                        } else if voiceCapturing {
                            let tid = jsonStr(v, "activeTurnId")
                            _ = await store.sendCommand("voice.listen.end", data: ["turnId": tid])
                        } else {
                            _ = await store.sendCommand("voice.listen.start", data: ["source": "chat_inline"])
                        }
                        await store.refreshState()
                    }
                } label: {
                    Label(voiceCapturing ? "Stop Mic" : (voiceOpen ? "Listen" : "Voice"), systemImage: voiceCapturing ? "waveform.circle.fill" : "mic.fill")
                        .font(.system(size: 11.5, weight: .medium))
                }
                .buttonStyle(.bordered)
                .tint(voiceCapturing ? BunnyPalette.positive : BunnyPalette.action)
                .disabled(!store.connected)

                if voiceOpen {
                    Button(voiceMuted ? "Unmute" : "Mute") {
                        Task { _ = await store.sendCommand("voice.mute", data: ["muted": !voiceMuted]); await store.refreshState() }
                    }
                    .font(.system(size: 11))

                    Button("Barge-In") {
                        Task { _ = await store.sendCommand("voice.interrupt", data: ["source": "chat_inline"]); await store.refreshState() }
                    }
                    .font(.system(size: 11))

                    Button("End") {
                        Task { _ = await store.sendCommand("voice.session.close", data: ["source": "chat_inline"]); await store.refreshState() }
                    }
                    .font(.system(size: 11))
                    .tint(BunnyPalette.negative)

                    Text(voiceStateLabel)
                        .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                        .foregroundColor(BunnyPalette.glow)
                } else {
                    Text("Voice ready · tap Mic or open Settings → Voice")
                        .font(.system(size: 11))
                        .foregroundColor(BunnyPalette.subtle)
                }

                Spacer()
                Button("Voice Settings") {
                    store.settingsSubTab = .voice
                    store.selectedTab = .settings
                }
                .buttonStyle(.borderless)
                .font(.system(size: 11))
                .foregroundColor(BunnyPalette.muted)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(BunnyPalette.field)
            .overlay(RoundedRectangle(cornerRadius: 9).stroke(BunnyPalette.border, lineWidth: 1))
            .cornerRadius(9)

            // Composer
            HStack(spacing: 8) {
                TextField("Message Bunny… (Enter to send)", text: $store.chatDraft)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit { triggerSend() }

                Button("Send") { triggerSend() }
                    .buttonStyle(.borderedProminent)
                    .disabled(store.chatSending || store.chatDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.connected)

                if store.chatSending || store.activeStoppableItem != nil {
                    Button("Stop") { Task { await store.stopActive() } }
                        .tint(BunnyPalette.negative)
                }

                Button("Delegate") {
                    let obj = store.chatDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !obj.isEmpty else { return }
                    store.chatDraft = ""
                    Task {
                        let res = await store.sendCommand("mission.create", data: ["objective": obj, "mode": "fast", "localOnly": store.localOnly])
                        store.showToast(res.ok ? "Mission drafted — open Tasks" : "Failed: \(res.error ?? "error")")
                        store.tasksSubTab = .agents
                        store.selectedTab = .tasks
                        await store.refreshState()
                    }
                }
                .disabled(store.chatDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.connected)
            }
        }
        .padding(18)
    }

    private func triggerSend() {
        let text = store.chatDraft
        store.chatDraft = ""
        Task { await store.sendChat(prompt: text) }
    }
}

// MARK: - 2. Agent Dashboard Screen

struct AgentsScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Agent Dashboard")
                    .font(.system(size: 18, weight: .bold))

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
                        GlassCard {
                            VStack(spacing: 6) {
                                if let img = CharacterArt.image(named: "\(weapon).compact") {
                                    Image(nsImage: img).resizable().scaledToFit().frame(width: 34, height: 34)
                                }
                                Text(lbl).font(.system(size: 13, weight: .semibold))
                                Text(st.uppercased())
                                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                                    .foregroundColor(st == "idle" ? BunnyPalette.muted : BunnyPalette.glow)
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
                                    .buttonStyle(.borderedProminent)
                            }
                        }
                        if store.missions.isEmpty && store.tasks.isEmpty {
                            Text("No active missions or tasks yet. Create one in Projects & Tasks or Chat.")
                                .foregroundColor(BunnyPalette.muted)
                        } else {
                            ForEach(Array(store.missions.prefix(15).enumerated()), id: \.offset) { _, m in
                                let mid = jsonStr(m, "id")
                                let title = jsonStr(m, "title", default: jsonStr(m, "objective", default: mid))
                                let state = jsonStr(m, "state")
                                let steps = jsonArray(m, "steps")
                                let isSelected = store.selectedMissionId == mid
                                VStack(alignment: .leading, spacing: 6) {
                                    HStack {
                                        Button {
                                            store.selectedMissionId = isSelected ? nil : mid
                                        } label: {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(title).font(.system(size: 13, weight: .semibold)).foregroundColor(BunnyPalette.text)
                                                Text("ID \(mid.prefix(8)) · State: \(state) · Steps: \(steps.count)")
                                                    .font(.system(size: 11, design: .monospaced))
                                                    .foregroundColor(BunnyPalette.muted)
                                            }
                                        }.buttonStyle(.plain)
                                        Spacer()
                                        if state == "waiting_for_approval" {
                                            Button("Approve") { store.selectedTab = .approvals }.buttonStyle(.borderedProminent)
                                        }
                                        if ["running", "planning", "waiting_for_approval"].contains(state) {
                                            Button("Stop") {
                                                Task { _ = await store.sendCommand("mission.stop", data: ["id": mid]); await store.refreshState() }
                                            }
                                            .tint(BunnyPalette.negative)
                                        }
                                    }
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
                                        }.buttonStyle(.borderedProminent)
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
                Text("Projects & Tasks").font(.system(size: 18, weight: .bold))

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Register Workspace").font(.headline)
                        HStack {
                            TextField("Folder path (/Users/...)", text: $store.projFolderPath).textFieldStyle(.roundedBorder)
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
                            TextField("Project name", text: $store.projName).textFieldStyle(.roundedBorder)
                            TextField("Description (optional)", text: $store.projDesc).textFieldStyle(.roundedBorder)
                            Button("Register") {
                                Task {
                                    let res = await store.sendCommand("project.add", data: ["path": store.projFolderPath, "name": store.projName, "description": store.projDesc])
                                    store.showToast(res.ok ? "Project registered" : "Error: \(res.error ?? "failed")")
                                    await store.refreshState()
                                }
                            }
                            .buttonStyle(.borderedProminent)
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
                                Button(store.selectedProjectId == pid ? "Selected" : "Use") { store.selectedProjectId = pid }
                            }
                            .padding(8).background(BunnyPalette.field).cornerRadius(8)
                        }
                    }
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Submit Multi-Agent Mission").font(.headline)
                        TextField("Mission objective…", text: $store.missionObjective).textFieldStyle(.roundedBorder)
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
                        .buttonStyle(.borderedProminent)
                        .disabled(store.missionObjective.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Create Agent Team").font(.headline)
                        TextField("Team objective…", text: $store.teamObjective).textFieldStyle(.roundedBorder)
                        TextField("Output folder (optional)", text: $store.teamOutputDir).textFieldStyle(.roundedBorder)
                        Text("Requirements (one per line: `check [value] | description` — supports html_id, html_text, markdown_heading, link_to, dataset_values, no_external_resources)")
                            .font(.system(size: 10.5)).foregroundColor(BunnyPalette.muted)
                        TextEditor(text: $store.teamRequirementsText)
                            .font(.system(size: 11.5, design: .monospaced))
                            .frame(height: 68)
                            .padding(4)
                            .background(BunnyPalette.field)
                            .cornerRadius(6)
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
                        .disabled(store.teamObjective.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .padding(18)
        }
    }
}

// MARK: - 3b. Connected Task Screen

struct ConnectedTaskScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("New Connected Task").font(.system(size: 18, weight: .bold))

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("Connected Folders (\(store.connectorRoots.count))").font(.headline)
                            Spacer()
                            Button("Refresh") { Task { await store.loadConnectorRoots() } }
                            Button("Add Folder…") {
                                let panel = NSOpenPanel()
                                panel.canChooseFiles = false
                                panel.canChooseDirectories = true
                                if panel.runModal() == .OK, let u = panel.url {
                                    let slug = u.lastPathComponent.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
                                    var roots = store.connectorRoots
                                    roots.append(["id": slug.isEmpty ? "folder" : slug, "label": u.lastPathComponent, "path": u.path])
                                    Task {
                                        _ = await store.sendCommand("connector.roots.set", data: ["roots": roots])
                                        await store.loadConnectorRoots()
                                    }
                                }
                            }
                        }
                        ForEach(Array(store.connectorRoots.enumerated()), id: \.offset) { idx, r in
                            HStack {
                                Text("\(jsonStr(r, "label")) — \(jsonStr(r, "path"))")
                                    .font(.system(size: 12, design: .monospaced))
                                Spacer()
                                Button("Remove") {
                                    var roots = store.connectorRoots
                                    roots.remove(at: idx)
                                    Task {
                                        _ = await store.sendCommand("connector.roots.set", data: ["roots": roots])
                                        await store.loadConnectorRoots()
                                    }
                                }
                            }
                        }
                    }
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Plan Local Read-Only Connected Task").font(.headline)
                        TextField("Goal…", text: $store.connGoal).textFieldStyle(.roundedBorder)
                        Button(store.connGenerating ? "Planning…" : "Generate Plan") {
                            store.connGenerating = true
                            store.connReviewed = false
                            let localOllama = store.modelOptions.first(where: { $0.provider == "ollama" && $0.isLocal })?.model ?? "qwen3.5:9b"
                            let envelope: [String: Any] = [
                                "maxModelCalls": 10, "maxWallMs": 3600000,
                                "sideEffects": false, "background": false, "localOnly": true
                            ]
                            Task {
                                let res = await store.sendCommand("ptask.plan", data: [
                                    "request": store.connGoal, "projectId": "personal",
                                    "model": store.connSelectedModel.isEmpty ? localOllama : store.connSelectedModel,
                                    "envelope": envelope
                                ], longTimeout: true)
                                store.connGenerating = false
                                if res.ok {
                                    store.pendingPlan = jsonDict(res.data, "data") ?? res.data
                                } else {
                                    store.showToast("Plan failed: \(res.error ?? "error")")
                                }
                            }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(store.connGenerating || store.connGoal.trimmingCharacters(in: .whitespaces).isEmpty)

                        if let plan = store.pendingPlan {
                            Text(prettyJSON(plan))
                                .font(.system(size: 11, design: .monospaced))
                                .padding(8)
                                .background(BunnyPalette.field)
                                .cornerRadius(8)
                            Toggle("I reviewed these steps and permissions", isOn: $store.connReviewed)
                            HStack {
                                Button("Create Task") {
                                    guard let spec = plan["spec"] else { return }
                                    let envelope: [String: Any] = ["maxModelCalls": 10, "maxWallMs": 3600000, "sideEffects": false, "background": false, "localOnly": true]
                                    Task {
                                        let res = await store.sendCommand("ptask.create", data: ["spec": spec, "envelope": envelope])
                                        store.pendingPlan = nil
                                        store.showToast(res.ok ? "Connected Task created" : "Error: \(res.error ?? "failed")")
                                        await store.refreshState()
                                    }
                                }
                                .buttonStyle(.borderedProminent)
                                .disabled(!store.connReviewed)
                                Button("Discard") { store.pendingPlan = nil }
                            }
                        }
                    }
                }
            }
            .padding(18)
        }
        .onAppear { Task { await store.loadConnectorRoots() } }
    }
}

// MARK: - 4. Approval Center Screen

struct ApprovalsScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Approval Center (\(store.pendingApprovals.count))")
                    .font(.system(size: 18, weight: .bold))
                if store.pendingApprovals.isEmpty {
                    GlassCard {
                        Text("No pending approvals. All consequential actions and plans will pause here for your explicit review.")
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
                                        Text(item.title).font(.system(size: 13, weight: .semibold)).foregroundColor(BunnyPalette.text)
                                        Text(item.subtitle).font(.system(size: 11)).foregroundColor(BunnyPalette.muted).lineLimit(2)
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
                if let item = store.pendingApprovals.first(where: { $0.key == store.selectedApprovalKey }) ?? store.pendingApprovals.first {
                    GlassCard {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(item.title).font(.headline)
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
                            HStack(spacing: 10) {
                                if item.category == "action" && store.inspectedActionKey != item.key {
                                    Button("Inspect Action") { Task { await store.inspectAction(item) } }
                                }
                                Button("✓ Approve") { Task { await store.decideApproval(item, approve: true) } }
                                    .buttonStyle(.borderedProminent)
                                    .tint(BunnyPalette.positive)
                                    .disabled(item.category == "action" && store.inspectedActionKey != item.key)
                                Button("✗ Deny") { Task { await store.decideApproval(item, approve: false) } }
                                    .tint(BunnyPalette.negative)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                } else {
                    GlassCard {
                        Text("Select an approval request to inspect its exact scope and receipts.")
                            .foregroundColor(BunnyPalette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                Spacer()
            }
        }
        .padding(18)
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

        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("Voice Studio (Native macOS Worker)").font(.system(size: 18, weight: .bold))
                Spacer()
                Text(isOpen ? "\(st) · \(mode)" : "SESSION CLOSED")
                    .font(.system(size: 11, weight: .bold, design: .monospaced))
                    .padding(.horizontal, 10).padding(.vertical, 4)
                    .background(isOpen ? BunnyPalette.positive.opacity(0.25) : BunnyPalette.elevated)
                    .cornerRadius(8)
            }

            if !errMsg.isEmpty {
                Text(errMsg).foregroundColor(BunnyPalette.warning).font(.system(size: 12))
            }

            GlassCard {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 8) {
                        Button(isOpen ? "Close Voice Session" : "Open Voice Session") {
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
                        .buttonStyle(.borderedProminent)

                        Button("Start Listening") {
                            Task { _ = await store.sendCommand("voice.listen.start", data: ["source": "button"]); await store.refreshState() }
                        }.disabled(!isOpen)

                        Button("Stop Listening") {
                            let tid = jsonStr(v, "activeTurnId")
                            Task { _ = await store.sendCommand("voice.listen.end", data: ["turnId": tid]); await store.refreshState() }
                        }.disabled(!isOpen)

                        Button("⚡ Barge-In") {
                            Task { _ = await store.sendCommand("voice.interrupt", data: ["source": "button"]); await store.refreshState() }
                        }.disabled(!isOpen)

                        Button(muted ? "Unmute Mic" : "Mute Mic") {
                            Task { _ = await store.sendCommand("voice.mute", data: ["muted": !muted]); await store.refreshState() }
                        }.disabled(!isOpen)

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
                    }

                    HStack {
                        Text("Devices: Input = \(jsonDict(devs, "input").map { jsonStr($0, "name", default: "none") } ?? "none") · Output = \(jsonDict(devs, "output").map { jsonStr($0, "name", default: "none") } ?? "none") · Mic Privacy = \(jsonStr(devs, "micPrivacy", default: "unknown"))")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundColor(BunnyPalette.muted)
                        Spacer()
                        Button("Grant macOS Mic & Speech Access") {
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
                        .font(.system(size: 11))
                    }
                }
            }

            HStack {
                TextField("Send text turn to Voice pipeline (e.g. 'what are my agents doing?')…", text: $store.voiceTextTurn)
                    .textFieldStyle(.roundedBorder)
                Button("Ask") {
                    let t = store.voiceTextTurn
                    store.voiceTextTurn = ""
                    Task {
                        if !isOpen { _ = await store.sendCommand("voice.session.open", data: ["mode": "push_to_talk"]) }
                        let res = await store.sendCommand("voice.text", data: ["text": t])
                        if !res.ok { store.showToast("Voice text failed: \(res.error ?? "error")") }
                        await store.refreshState()
                    }
                }
                .buttonStyle(.borderedProminent)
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
                                store.selectedUncertainPtaskId = nil
                                Task {
                                    let res = await store.sendCommand("mission.get", data: ["id": id])
                                    store.historyDetailText = prettyJSON(res.data)
                                }
                            } label: {
                                historyRow(title: "Mission: \(jsonStr(m, "title", default: id))", meta: jsonStr(m, "state"))
                            }.buttonStyle(.plain)
                        }
                        ForEach(Array(doneTasks.prefix(30).enumerated()), id: \.offset) { _, t in
                            Button {
                                store.selectedUncertainPtaskId = nil
                                store.historyDetailText = prettyJSON(t)
                            } label: {
                                historyRow(title: String(jsonStr(t, "prompt", default: "Task").prefix(60)), meta: "\(jsonStr(t, "state")) · \(jsonStr(t, "model"))")
                            }.buttonStyle(.plain)
                        }
                        ForEach(Array(store.persistentTasks.prefix(20).enumerated()), id: \.offset) { _, pt in
                            let pid = jsonStr(pt, "id")
                            let st = jsonStr(pt, "state")
                            Button {
                                store.selectedUncertainPtaskId = (st == "UNCERTAIN") ? pid : nil
                                store.historyReceiptChain = ""
                                Task {
                                    let res = await store.sendCommand("ptask.get", data: ["id": pid])
                                    let rec = await store.sendCommand("action.receipts", data: ["id": pid])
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

struct LotusScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Lotus Memory (\(store.lotusMemories.count))").font(.system(size: 18, weight: .bold))

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Remember Note").font(.headline)
                        HStack {
                            Picker("Scope", selection: $store.lotusLayer) {
                                Text("Gada (agent:1)").tag("agent:1")
                                Text("Spear (agent:2)").tag("agent:2")
                                Text("Chakra (agent:3)").tag("agent:3")
                                Text("Sword (agent:4)").tag("agent:4")
                            }.frame(width: 150)
                            TextField("Key", text: $store.lotusKey).textFieldStyle(.roundedBorder)
                            TextField("Value", text: $store.lotusValue).textFieldStyle(.roundedBorder)
                            Button("Remember") {
                                Task {
                                    let sc = store.lotusLayer.hasPrefix("agent:") ? store.lotusLayer : "agent:1"
                                    let res = await store.sendCommand("lotus.remember", data: ["scope": sc, "layer": "central", "key": store.lotusKey, "value": store.lotusValue, "origin": "user"])
                                    store.showToast(res.ok ? "Saved to Lotus Memory" : "Error: \(res.error ?? "failed")")
                                    store.lotusKey = ""; store.lotusValue = ""
                                    await store.refreshState()
                                }
                            }
                            .buttonStyle(.borderedProminent)
                            .disabled(store.lotusKey.isEmpty || store.lotusValue.isEmpty)
                        }
                    }
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            TextField("Search / recall memory…", text: $store.lotusQuery).textFieldStyle(.roundedBorder)
                            Button("Recall") {
                                Task {
                                    let res = await store.sendCommand("lotus.recall", data: ["slot": 1, "query": store.lotusQuery])
                                    store.lotusRecallResult = prettyJSON(res.data)
                                }
                            }.disabled(store.lotusQuery.isEmpty)
                        }
                        if !store.lotusRecallResult.isEmpty {
                            Text(store.lotusRecallResult).font(.system(size: 11, design: .monospaced)).textSelection(.enabled)
                        }
                    }
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Stored Memories").font(.headline)
                        ForEach(Array(store.lotusMemories.enumerated()), id: \.offset) { _, m in
                            let mid = jsonStr(m, "id")
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(jsonStr(m, "key")) [\(jsonStr(m, "layer"))]").font(.system(size: 12.5, weight: .semibold))
                                    Text(jsonStr(m, "value")).font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
                                }
                                Spacer()
                                Button("Forget") {
                                    Task { _ = await store.sendCommand("lotus.forget", data: ["id": mid]); await store.refreshState() }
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

// MARK: - 8. Models & AI Section (inside Settings)

struct ModelsScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("Models & Local AI Providers").font(.system(size: 18, weight: .bold))
                    Spacer()
                    Button("Discover Ollama Models") {
                        Task {
                            let res = await store.sendCommand("ma4.discover", data: [:])
                            store.showToast(res.ok ? "Ollama discovery refreshed" : "Error: \(res.error ?? "failed")")
                            await store.refreshState()
                        }
                    }.buttonStyle(.borderedProminent)
                    Button("Test Hosted Connection") {
                        Task {
                            let res = await store.sendCommand("intelligence.test", data: [:])
                            store.showToast(res.ok ? "Connection check completed" : "Error: \(res.error ?? "failed")")
                            await store.refreshState()
                        }
                    }
                    Button("Scan Local M6 Stack") {
                        Task {
                            let res = await store.sendCommand("macos.bridge.status", data: [:])
                            if res.ok { store.macEcosystem = jsonDict(res.data, "data") ?? res.data }
                        }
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
                                    .foregroundColor(avail == "available" ? BunnyPalette.positive : BunnyPalette.muted)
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
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("Device Pairing (\(store.devices.count))").font(.system(size: 18, weight: .bold))
                    Spacer()
                    Button("🔑 Generate 10-Min Pairing Code") {
                        Task {
                            let res = await store.sendCommand("pairing.create", data: [:])
                            let code = jsonStr(res.data, "pairCode", default: jsonStr(jsonDict(res.data, "data") ?? [:], "pairCode"))
                            store.lastPairCode = code.isEmpty ? prettyJSON(res.data) : code
                            await store.refreshState()
                        }
                    }.buttonStyle(.borderedProminent)
                }

                if let code = store.lastPairCode {
                    GlassCard {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Active Pairing Code (valid 10 min)").font(.caption).foregroundColor(BunnyPalette.muted)
                            Text(code).font(.system(size: 24, weight: .bold, design: .monospaced)).foregroundColor(BunnyPalette.positive).textSelection(.enabled)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 8) {
                        if store.devices.isEmpty {
                            Text("No paired companion devices yet.").foregroundColor(BunnyPalette.muted)
                        }
                        ForEach(Array(store.devices.enumerated()), id: \.offset) { _, d in
                            let id = jsonStr(d, "id")
                            let revoked = jsonBool(d, "revoked")
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(jsonStr(d, "name", default: id)).font(.system(size: 13, weight: .semibold))
                                    Text("ID \(id.prefix(8)) · \(revoked ? "Revoked" : "Active")").font(.system(size: 11, design: .monospaced)).foregroundColor(BunnyPalette.muted)
                                }
                                Spacer()
                                Button("Revoke") {
                                    Task { _ = await store.sendCommand("device.revoke", data: ["id": id]); await store.refreshState() }
                                }
                                .disabled(revoked)
                                .tint(BunnyPalette.negative)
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
                Text("Settings & Policy").font(.system(size: 18, weight: .bold))

                GlassCard {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Glass Notch Appearance & Docking").font(.headline)
                        Picker("Dock Edge", selection: Binding(
                            get: { store.config.edge },
                            set: { newEdge in
                                store.config.edge = newEdge
                                store.config.save()
                                onDockChanged()
                            }
                        )) {
                            ForEach(NotchEdge.allCases, id: \.self) { e in Text(e.rawValue).tag(e) }
                        }
                        .pickerStyle(.segmented)
                        .frame(width: 320)

                        Picker("Notch Theme", selection: Binding(
                            get: { store.config.notchTheme },
                            set: { v in store.config.notchTheme = v; store.config.save() }
                        )) {
                            Text("System").tag("System")
                            Text("Dark").tag("Dark")
                            Text("Light").tag("Light")
                            Text("High Contrast").tag("HighContrast")
                        }
                        .pickerStyle(.segmented)
                        .frame(width: 360)

                        Toggle("Reduced Motion", isOn: Binding(
                            get: { store.config.reducedMotion },
                            set: { v in store.config.reducedMotion = v; store.config.save() }
                        ))
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }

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
        let parts = trimmed.split(separator: "|", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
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
