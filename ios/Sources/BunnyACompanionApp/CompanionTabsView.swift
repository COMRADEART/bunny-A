import SwiftUI
#if canImport(BunnyCompanionCore)
import BunnyCompanionCore
#endif

struct CompanionTabsView: View {
    @ObservedObject var store: CompanionStore

    var body: some View {
        TabView(selection: $store.selectedTab) {
            CompanionChatTab(store: store)
                .tabItem { Label("Chat", systemImage: "bubble.left.and.bubble.right.fill") }
                .tag(CompanionTab.chat)

            CompanionTasksTab(store: store)
                .tabItem { Label("Tasks", systemImage: "shield.lefthalf.filled") }
                .tag(CompanionTab.tasks)

            CompanionSkyDriveTab(store: store)
                .tabItem { Label("SkyDrive", systemImage: "externaldrive.fill.badge.icloud") }
                .tag(CompanionTab.skydrive)

            CompanionApprovalsTab(store: store)
                .tabItem { Label("Approvals", systemImage: "checkmark.seal.fill") }
                .badge(store.pendingApprovalCount)
                .tag(CompanionTab.approvals)

            CompanionSettingsTab(store: store)
                .tabItem { Label("Settings", systemImage: "gearshape.fill") }
                .tag(CompanionTab.settings)
        }
        .preferredColorScheme(.dark)
        .tint(Color(red: 91/255, green: 108/255, blue: 255/255))
    }
}

private let bgDark = Color(red: 10/255, green: 13/255, blue: 22/255)
private let cardDark = Color(red: 24/255, green: 30/255, blue: 48/255)
private let borderDark = Color(red: 42/255, green: 53/255, blue: 80/255)

struct CompanionChatTab: View {
    @ObservedObject var store: CompanionStore
    @State private var draft = ""

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let err = store.errorBanner {
                    Text(err)
                        .font(.caption)
                        .foregroundStyle(.orange)
                        .padding(8)
                        .frame(maxWidth: .infinity)
                        .background(Color.orange.opacity(0.15))
                }
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 10) {
                        if store.turns.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("Local Workstation Chat")
                                    .font(.headline)
                                Text("Prompts run locally on your desktop workstation. Consequential approvals stay on the desktop.")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                            .padding()
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(cardDark.opacity(store.glassIntensity))
                            .overlay(RoundedRectangle(cornerRadius: 12).stroke(borderDark))
                            .cornerRadius(12)
                        }
                        ForEach(store.turns) { turn in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(turn.prompt)
                                    .font(.subheadline.bold())
                                    .foregroundStyle(.white)
                                if let ans = turn.answer, !ans.isEmpty {
                                    Text(ans)
                                        .font(.body)
                                        .foregroundStyle(Color(red: 230/255, green: 235/255, blue: 248/255))
                                } else {
                                    Text(turn.detail)
                                        .font(.caption)
                                        .foregroundStyle(turn.state == .outcomeUnknown ? .orange : .secondary)
                                }
                                HStack {
                                    Text(turn.state.rawValue.uppercased())
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(.secondary)
                                    if let m = turn.model {
                                        Text("· \(m)")
                                            .font(.caption2.monospaced())
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if turn.state == .following, let tid = turn.taskId {
                                        Button("Stop") { Task { await store.stopItem(kind: "task", id: tid) } }
                                            .font(.caption.bold())
                                            .foregroundStyle(.red)
                                    }
                                    if turn.state == .outcomeUnknown {
                                        Button("Check Outcome") { Task { await store.reconcileTurn(turn.id) } }
                                            .font(.caption.bold())
                                        if !turn.acknowledgedUnknown {
                                            Button("Acknowledge") { store.acknowledgeUnknownTurn(turn.id) }
                                                .font(.caption)
                                                .foregroundStyle(.orange)
                                        }
                                    }
                                }
                            }
                            .padding(12)
                            .background(cardDark.opacity(store.glassIntensity))
                            .overlay(RoundedRectangle(cornerRadius: 12).stroke(borderDark))
                            .cornerRadius(12)
                        }
                    }
                    .padding()
                }
                HStack(spacing: 8) {
                    TextField("Message Bunny…", text: $draft)
                        .padding(10)
                        .background(cardDark)
                        .cornerRadius(10)
                    Button("Send") {
                        let t = draft
                        draft = ""
                        Task { await store.submitChat(t) }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(store.sendBlocked || draft.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                .padding()
            }
            .background(bgDark.ignoresSafeArea())
            .navigationTitle("Bunny A")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Text(store.statusLine).font(.caption2.monospaced()).foregroundStyle(.secondary)
                }
            }
        }
    }
}

struct CompanionTasksTab: View {
    @ObservedObject var store: CompanionStore
    @State private var diveTopic = ""

    var body: some View {
        NavigationStack {
            List {
                Section("🪂 Bunny SkyDive (30k ft → 0 ft)") {
                    HStack {
                        TextField("Deep-dive topic…", text: $diveTopic)
                            .textFieldStyle(.roundedBorder)
                        Button("Dive") {
                            let t = diveTopic.trimmingCharacters(in: .whitespaces)
                            diveTopic = ""
                            Task { await store.launchSkyDive(topic: t) }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(diveTopic.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                    ForEach(Array(store.skyDiveDives.prefix(5).enumerated()), id: \.offset) { _, d in
                        let id = (d["id"] as? String) ?? ""
                        let status = (d["status"] as? String) ?? ""
                        let alt = (d["altitude"] as? Int) ?? 30000
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text((d["topic"] as? String) ?? id).font(.subheadline.bold())
                                Text("\(alt) ft · \(status.uppercased()) · \((d["completedTracks"] as? Int) ?? 0)/\((d["trackCount"] as? Int) ?? 0) tracks")
                                    .font(.caption2.monospaced()).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if status == "running" {
                                Button("Abort") { Task { await store.cancelSkyDive(id) } }.tint(.red)
                            }
                        }
                    }
                }
                Section("Personal Agents") {
                    ForEach(Array(store.personalAgents.enumerated()), id: \.offset) { idx, slot in
                        let pres = (slot["presentation"] as? [String: Any]) ?? [:]
                        let lbl = (pres["label"] as? String) ?? "Agent \(idx + 1)"
                        let st = (pres["state"] as? String) ?? "idle"
                        HStack {
                            Text(lbl).font(.headline)
                            Spacer()
                            Text(st.uppercased()).font(.caption.monospaced()).foregroundStyle(.secondary)
                        }
                    }
                }
                Section("Missions (\(store.missions.count))") {
                    ForEach(Array(store.missions.enumerated()), id: \.offset) { _, m in
                        let id = (m["id"] as? String) ?? ""
                        let title = (m["title"] as? String) ?? (m["objective"] as? String) ?? id
                        let st = (m["state"] as? String) ?? ""
                        HStack {
                            VStack(alignment: .leading) {
                                Text(title).font(.subheadline.bold())
                                Text(st).font(.caption.monospaced()).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if ["running", "planning", "waiting_for_approval"].contains(st) {
                                Button("Stop") { Task { await store.stopItem(kind: "mission", id: id) } }
                                    .foregroundStyle(.red)
                            }
                        }
                    }
                }
                Section("Connected Tasks (\(store.persistentTasks.count))") {
                    ForEach(Array(store.persistentTasks.enumerated()), id: \.offset) { _, pt in
                        let id = (pt["id"] as? String) ?? ""
                        let title = (pt["title"] as? String) ?? id
                        let st = (pt["state"] as? String) ?? ""
                        HStack {
                            VStack(alignment: .leading) {
                                Text(title).font(.subheadline.bold())
                                Text(st).font(.caption.monospaced()).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if ["RUNNING", "AWAITING_APPROVAL"].contains(st) {
                                Button("Cancel") { Task { await store.stopItem(kind: "ptask", id: id) } }
                                    .foregroundStyle(.red)
                            }
                        }
                    }
                }
            }
            .navigationTitle("Tasks & Agents")
        }
    }
}

struct CompanionApprovalsTab: View {
    @ObservedObject var store: CompanionStore

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                Image(systemName: store.pendingApprovalCount > 0 ? "exclamationmark.shield.fill" : "checkmark.shield.fill")
                    .font(.system(size: 48))
                    .foregroundStyle(store.pendingApprovalCount > 0 ? .orange : .green)
                Text(store.pendingApprovalCount > 0
                     ? "\(store.pendingApprovalCount) Approval(s) Waiting on Desktop"
                     : "No Pending Approvals")
                    .font(.title3.bold())
                Text("By design, consequential approvals, file edits, and tool permissions stay on your desktop workstation and cannot be approved remotely from a paired phone.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal)
                Spacer()
            }
            .padding(.top, 48)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(bgDark.ignoresSafeArea())
            .navigationTitle("Approvals")
        }
    }
}

struct CompanionSkyDriveTab: View {
    @ObservedObject var store: CompanionStore
    @State private var searchQuery = ""
    @State private var newName = ""

    var body: some View {
        let s = store.skyDriveSummary
        let files = (s["fileCount"] as? Int) ?? 0
        let folders = (s["folderCount"] as? Int) ?? 0
        let trash = (s["trashCount"] as? Int) ?? 0
        let cursor = (s["syncCursor"] as? String) ?? ""

        return NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Bunny SkyDrive · Private Sync")
                            .font(.headline)
                        Text("\(files) files · \(folders) folders · \(trash) trash · sync \(cursor.prefix(8))")
                            .font(.caption.monospaced())
                            .foregroundStyle(.secondary)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(cardDark)
                    .cornerRadius(12)

                    HStack(spacing: 8) {
                        TextField("Search SkyDrive…", text: $searchQuery)
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { Task { await store.searchSkyDrive(searchQuery) } }
                        Button("Search") { Task { await store.searchSkyDrive(searchQuery) } }
                            .buttonStyle(.bordered)
                    }

                    HStack(spacing: 8) {
                        TextField("New folder or note.md…", text: $newName)
                            .textFieldStyle(.roundedBorder)
                        Button("+ Folder") {
                            let n = newName.trimmingCharacters(in: .whitespaces)
                            newName = ""
                            Task { await store.createSkyDriveFolder(n) }
                        }.buttonStyle(.bordered)
                        Button("+ Note") {
                            var n = newName.trimmingCharacters(in: .whitespaces)
                            guard !n.isEmpty else { return }
                            if !n.contains(".") { n += ".md" }
                            let target = store.skyDrivePath.isEmpty ? n : "\(store.skyDrivePath)/\(n)"
                            newName = ""
                            Task { await store.saveSkyDriveFile(path: target, content: "# \(n)\n\n") }
                        }.buttonStyle(.borderedProminent)
                    }

                    HStack {
                        if !store.skyDrivePath.isEmpty && !store.skyDriveShowTrash {
                            Button("↑ Up") {
                                let parent = store.skyDrivePath.split(separator: "/").dropLast().joined(separator: "/")
                                Task { await store.loadSkyDrive(path: parent) }
                            }
                            .buttonStyle(.bordered)
                        }
                        Text(store.skyDriveShowTrash ? "Trash (\(store.skyDriveTrash.count))" : "/\(store.skyDrivePath)")
                            .font(.subheadline.monospaced().bold())
                        Spacer()
                        Button(store.skyDriveShowTrash ? "Browse" : "Trash (\(trash))") {
                            store.skyDriveShowTrash.toggle()
                            Task { await store.loadSkyDrive() }
                        }
                        .font(.caption)
                    }

                    if store.skyDriveShowTrash {
                        ForEach(Array(store.skyDriveTrash.enumerated()), id: \.offset) { _, item in
                            let tid = (item["id"] as? String) ?? ""
                            HStack {
                                Text((item["originalPath"] as? String) ?? tid)
                                    .font(.subheadline)
                                Spacer()
                                Button("Restore") { Task { await store.restoreSkyDriveTrash(tid) } }
                                    .buttonStyle(.borderedProminent)
                            }
                            .padding(10)
                            .background(cardDark)
                            .cornerRadius(10)
                        }
                    } else {
                        ForEach(Array(store.skyDriveEntries.enumerated()), id: \.offset) { _, entry in
                            let ep = (entry["path"] as? String) ?? ""
                            let isDir = (entry["kind"] as? String) == "folder"
                            Button {
                                if isDir { Task { await store.loadSkyDrive(path: ep) } }
                                else { Task { await store.openSkyDriveFile(ep) } }
                            } label: {
                                HStack {
                                    Image(systemName: isDir ? "folder.fill" : "doc.text.fill")
                                        .foregroundStyle(isDir ? .indigo : .white)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text((entry["name"] as? String) ?? ep).font(.subheadline.bold()).foregroundStyle(.white)
                                        Text(isDir ? "Folder" : "\((entry["size"] as? Int) ?? 0) B")
                                            .font(.caption2.monospaced()).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                }
                                .padding(10)
                                .background(cardDark)
                                .cornerRadius(10)
                            }
                            .buttonStyle(.plain)
                        }
                    }

                    if !store.skyDriveSelectedPath.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                Text("/\(store.skyDriveSelectedPath)").font(.subheadline.monospaced().bold())
                                Spacer()
                                Button("Save") {
                                    Task { await store.saveSkyDriveFile(path: store.skyDriveSelectedPath, content: store.skyDriveFileContent, expectedSha256: store.skyDriveFileSha256) }
                                }.buttonStyle(.borderedProminent)
                                Button("Trash") {
                                    Task { await store.deleteSkyDriveFile(store.skyDriveSelectedPath) }
                                }.tint(.red)
                            }
                            TextEditor(text: $store.skyDriveFileContent)
                                .font(.caption.monospaced())
                                .frame(minHeight: 160)
                                .padding(6)
                                .background(bgDark)
                                .cornerRadius(8)
                        }
                        .padding(12)
                        .background(cardDark)
                        .cornerRadius(12)
                    }
                }
                .padding()
            }
            .background(bgDark)
            .navigationTitle("SkyDrive")
            .refreshable { await store.loadSkyDrive() }
            .task { await store.loadSkyDrive() }
        }
    }
}

struct CompanionVoiceTab: View {
    @ObservedObject var store: CompanionStore
    @State private var prompt = ""

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 14) {
                let open = (store.voiceState["open"] as? Bool) ?? false
                let st = (store.voiceState["state"] as? String) ?? "CLOSED"
                Text("Workstation Voice: \(open ? st : "CLOSED")")
                    .font(.headline.monospaced())
                if let ans = store.voiceState["answer"] as? String, !ans.isEmpty {
                    Text(ans)
                        .padding()
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(cardDark)
                        .cornerRadius(10)
                }
                HStack {
                    TextField("Ask workstation voice…", text: $prompt)
                        .padding(10)
                        .background(cardDark)
                        .cornerRadius(10)
                    Button("Ask") {
                        let t = prompt
                        prompt = ""
                        Task { await store.sendVoiceText(t) }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(prompt.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                Spacer()
            }
            .padding()
            .background(bgDark.ignoresSafeArea())
            .navigationTitle("Voice")
        }
    }
}

struct CompanionSettingsTab: View {
    @ObservedObject var store: CompanionStore
    @State private var confirmUnpair = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Pinned Workstation") {
                    LabeledContent("Origin", value: store.session?.origin ?? "—")
                    LabeledContent("Host ID", value: String((store.session?.hostId ?? "—").prefix(12)))
                    LabeledContent("Epoch", value: String(store.hostEpoch.prefix(12)))
                }
                Section("Appearance") {
                    VStack(alignment: .leading) {
                        Text("Glass Intensity: \(Int(store.glassIntensity * 100))%")
                        Slider(value: $store.glassIntensity, in: 0.3...1.0)
                    }
                }
                Section("Security") {
                    Button("Unpair & Erase Keychain", role: .destructive) {
                        confirmUnpair = true
                    }
                }
            }
            .navigationTitle("Settings")
            .confirmationDialog("Unpair this device?", isPresented: $confirmUnpair) {
                Button("Revoke & Erase Keychain", role: .destructive) {
                    Task { await store.unpairAndErase() }
                }
            } message: {
                Text("This revokes the device session on the workstation and deletes the Keychain credential on this device.")
            }
        }
    }
}
