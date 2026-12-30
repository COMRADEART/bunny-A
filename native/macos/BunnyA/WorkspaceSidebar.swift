import SwiftUI

// MARK: - Sidebar Pure Helpers (Unit-Tested in UITests)

enum SidebarHelper {
    /// Filters saved chats by case-insensitive substring match against title or any message text.
    static func filterChats(_ chats: [SavedChat], query: String) -> [SavedChat] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return chats }
        return chats.filter { chat in
            if chat.title.localizedCaseInsensitiveContains(trimmed) { return true }
            return chat.messages.contains { $0.text.localizedCaseInsensitiveContains(trimmed) }
        }
    }

    /// Groups chats into Today, Yesterday, and Earlier relative to `now`, omitting empty sections.
    static func groupChats(_ chats: [SavedChat], now: Date = Date()) -> [(section: String, chats: [SavedChat])] {
        let calendar = Calendar.current
        let startOfToday = calendar.startOfDay(for: now)
        let startOfYesterday = calendar.date(byAdding: .day, value: -1, to: startOfToday)
            ?? startOfToday.addingTimeInterval(-86_400)

        var today: [SavedChat] = []
        var yesterday: [SavedChat] = []
        var earlier: [SavedChat] = []

        for chat in chats {
            if chat.updatedAt >= startOfToday {
                today.append(chat)
            } else if chat.updatedAt >= startOfYesterday {
                yesterday.append(chat)
            } else {
                earlier.append(chat)
            }
        }

        var result: [(section: String, chats: [SavedChat])] = []
        if !today.isEmpty { result.append(("Today", today)) }
        if !yesterday.isEmpty { result.append(("Yesterday", yesterday)) }
        if !earlier.isEmpty { result.append(("Earlier", earlier)) }
        return result
    }

    /// Counts schedules in ACTIVE or AWAITING_APPROVAL state inside the Host proactive section.
    static func activeAutomationCount(in proactive: [String: Any]) -> Int {
        jsonArray(proactive, "schedules").filter { row in
            let state = jsonStr(row, "state")
            return state == "ACTIVE" || state == "AWAITING_APPROVAL"
        }.count
    }
}

// MARK: - AppStore Sidebar & Inspector Helpers

extension AppStore {
    func toggleSidebar() {
        config.sidebarCollapsed.toggle()
        config.save()
    }

    func toggleInspector() {
        config.inspectorOpen.toggle()
        config.save()
    }

    func openProjectInChat(_ projectId: String) {
        guard !chatSending else { showToast("Wait for this answer or press Stop before switching projects."); return }
        if composerProjectId != projectId {
            if !chatMessages.isEmpty || !composerProjectId.isEmpty {
                guard saveCurrentChat() else { return }
                savedChats = ChatArchive.list()
                resetForProject()
            }
            composerProjectId = projectId
        }
        selectedTab = .chat
    }
}

// MARK: - Collapsible Workspace Sidebar (CLT-Safe, Zero @State)

struct WorkspaceSidebar: View {
    @ObservedObject var store: AppStore
    let onToggleNotch: () -> Void
    let onToggleLiveSkydive: () -> Void
    let onQuit: () -> Void

    @FocusState private var searching: Bool
    private let classicTabs: [(tab: WorkstationTab, title: String, shortcut: String)] = [
        (.chat, "Chat", "1"),
        (.automations, "Automations", "2"),
        (.tasks, "Tasks & Agents", "3"),
        (.skydrive, "SkyDrive", "4"),
        (.approvals, "Approvals", "5"),
        (.memory, "Memory", "6"),
    ]

    private var primaryTabs: [(tab: WorkstationTab, title: String, shortcut: String)] {
        store.previewEnabled ? [(.chat, "Chat", "1"), (.tasks, "Projects", ""), (.automations, "Automations", "2"), (.memory, "Memory", "6")] : classicTabs
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            headerRow
            newChatButton
            searchField
            navigationSection

            Rectangle()
                .fill(BunnyPalette.border)
                .frame(height: 1)
                .padding(.horizontal, 12)
                .padding(.top, 8)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 14) {
                    if store.previewEnabled && !store.chatSearchQuery.isEmpty {
                        ForEach(WorkspaceTool.matches(store.chatSearchQuery)) { tool in
                            Button {
                                store.openTool(tool, assistant: onToggleLiveSkydive)
                            } label: {
                                HStack {
                                    Text(tool.rawValue)
                                    Spacer()
                                    Image(systemName: "arrow.up.right").accessibilityHidden(true)
                                }.contentShape(Rectangle()).padding(.horizontal, 8)
                            }
                            .buttonStyle(.plain).font(.callout)
                        }
                    } else if !store.projects.isEmpty {
                        projectsSection
                    }
                    recentChatsSection
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 10)
            }

            Rectangle()
                .fill(BunnyPalette.border)
                .frame(height: 1)

            footerSection
        }
        .frame(width: 248)
        .frame(maxHeight: .infinity)
        .background(
            ZStack {
                VisualEffectSurface(material: .sidebar, blendingMode: .withinWindow)
                BunnyPalette.sidebar.opacity(0.92)
            }
        )
        .onAppear {
            store.savedChats = ChatArchive.list()
        }
        .onChange(of: store.currentChatId) {
            store.savedChats = ChatArchive.list()
        }
    }

    // MARK: - Header Row

    private var headerRow: some View {
        HStack(spacing: 9) {
            if let image = CharacterArt.image(named: "bunny.hero") {
                Image(nsImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 26, height: 26)
            }
            Text("Bunny A")
                .font(.system(size: 15.5, weight: .bold))
                .tracking(-0.35)
                .foregroundColor(BunnyPalette.text)
            Spacer(minLength: 4)
            Button {
                store.toggleSidebar()
            } label: {
                Image(systemName: "sidebar.leading")
                    .font(.system(size: 13.5, weight: .medium))
                    .foregroundColor(BunnyPalette.muted)
                    .frame(width: 28, height: 28)
                    .background(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .fill(Color.white.opacity(0.05))
                    )
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Hide sidebar ⌘\\")
            .accessibilityLabel("Hide sidebar")
        }
        .padding(.horizontal, 12)
        .padding(.top, 12)
        .padding(.bottom, 10)
    }

    // MARK: - New Chat CTA

    private var newChatButton: some View {
        Button {
            Task {
                await store.startNewChat()
                store.savedChats = ChatArchive.list()
                store.selectedTab = .chat
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "plus.message")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(BunnyPalette.glow)
                Text("New chat")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(BunnyPalette.text)
                Spacer()
                Text("⌘N")
                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                    .foregroundColor(BunnyPalette.muted)
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity)
            .background(
                ZStack {
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(BunnyPalette.action.opacity(0.14))
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: [Color.white.opacity(0.08), Color.clear],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                }
            )
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .strokeBorder(BunnyPalette.glow.opacity(0.32), lineWidth: 1)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help("New chat ⌘N")
        .accessibilityLabel("New chat")
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }

    // MARK: - Live Chat Search

    private var searchField: some View {
        HStack(spacing: 7) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11.5, weight: .medium))
                .foregroundColor(BunnyPalette.muted)
                .accessibilityHidden(true)
            TextField(store.previewEnabled ? "Search chats and tools" : "Search chats", text: $store.chatSearchQuery)
                .focused($searching)
                .onChange(of: store.focusSearch, initial: true) {
                    if store.focusSearch {
                        searching = true
                        store.focusSearch = false
                    }
                }
                .onSubmit {
                    guard store.previewEnabled, let tool = WorkspaceTool.destination(store.chatSearchQuery) else { return }
                    searching = false
                    store.openTool(tool, assistant: onToggleLiveSkydive)
                }
                .onKeyPress(.tab) {
                    guard store.previewEnabled, store.selectedTab == .chat, searching,
                          !NSApp.isFullKeyboardAccessEnabled, !NSWorkspace.shared.isVoiceOverEnabled else { return .ignored }
                    searching = false
                    store.focusDraft = true
                    return .handled
                }
                .help(store.previewEnabled ? "Search chats and tools (⌘K). Return opens a matching tool." : "Search chats (⌘K)")
                .textFieldStyle(.plain)
                .font(.system(size: 12))
                .foregroundColor(BunnyPalette.text)
            if !store.chatSearchQuery.isEmpty {
                Button {
                    store.chatSearchQuery = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 12))
                        .foregroundColor(BunnyPalette.muted)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 6.5)
        .background(BunnyPalette.field.opacity(0.92))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(Color.white.opacity(0.11), lineWidth: 1)
        )
        .padding(.horizontal, 12)
        .padding(.bottom, 10)
    }

    // MARK: - Primary Navigation

    private var navigationSection: some View {
        let activeAutomations = SidebarHelper.activeAutomationCount(in: store.proactive)
        let pendingCount = store.pendingApprovals.count

        return VStack(alignment: .leading, spacing: 2) {
            ForEach(primaryTabs, id: \.tab) { item in
                let project = store.previewEnabled && item.tab == .tasks
                let selected = project ? store.viewingProjects : store.selectedTab == item.tab
                Button {
                    if project { store.openTool(.projects, assistant: onToggleLiveSkydive) }
                    else { store.selectedTab = item.tab }
                } label: {
                    HStack(spacing: 9) {
                        Image(systemName: project ? "folder.fill" : item.tab.icon)
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundColor(selected ? BunnyPalette.glow : BunnyPalette.muted)
                            .frame(width: 17, alignment: .center)
                            .accessibilityHidden(true)
                        Text(item.title)
                            .font(.system(size: 12.5, weight: selected ? .semibold : .medium))
                            .foregroundColor(selected ? BunnyPalette.text : BunnyPalette.text.opacity(0.86))
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        if item.tab == .automations && activeAutomations > 0 {
                            badgePill(text: String(activeAutomations), color: BunnyPalette.glow)
                        } else if item.tab == .approvals && pendingCount > 0 {
                            badgePill(text: String(pendingCount), color: BunnyPalette.warning)
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(selected ? BunnyPalette.action.opacity(0.16) : Color.clear)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(selected ? BunnyPalette.glow.opacity(0.24) : Color.clear, lineWidth: 1)
                    )
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(project ? item.title : "\(item.title) ⌘\(item.shortcut)")
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(.horizontal, 8)
    }

    private func badgePill(text: String, color: Color) -> some View {
        Text(text)
            .font(.system(size: 10, weight: .bold, design: .monospaced))
            .foregroundColor(color)
            .padding(.horizontal, 6.5)
            .padding(.vertical, 2)
            .background(Capsule().fill(color.opacity(0.16)))
            .overlay(Capsule().strokeBorder(color.opacity(0.35), lineWidth: 1))
    }

    // MARK: - Projects Section

    private var projectsSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("PROJECTS")
                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundColor(BunnyPalette.muted)
                Spacer()
                Button("See all") {
                    store.openTool(.projects, assistant: onToggleLiveSkydive)
                }
                .buttonStyle(.plain)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundColor(BunnyPalette.glow)
            }
            .padding(.horizontal, 6)

            ForEach(Array(store.projects.prefix(5).enumerated()), id: \.offset) { _, project in
                let pid = jsonStr(project, "id")
                let name = jsonStr(project, "name", default: pid)
                let active = store.selectedTab == .chat && store.composerProjectId == pid
                Button {
                    store.openProjectInChat(pid)
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "folder.fill")
                            .font(.system(size: 11))
                            .foregroundColor(active ? BunnyPalette.glow : BunnyPalette.muted)
                            .frame(width: 15, alignment: .center)
                            .accessibilityHidden(true)
                        Text(name)
                            .font(.system(size: 12, weight: active ? .semibold : .regular))
                            .foregroundColor(active ? BunnyPalette.text : BunnyPalette.text.opacity(0.86))
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 7, style: .continuous)
                            .fill(active ? BunnyPalette.action.opacity(0.14) : Color.clear)
                    )
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help("Open \(name) in Chat")
                .accessibilityAddTraits(active ? .isSelected : [])
            }
        }
    }

    // MARK: - Recent Chats Section

    private var mergedChats: [SavedChat] {
        var list = store.savedChats
        if !store.chatMessages.isEmpty {
            let live = SavedChat(id: store.currentChatId, messages: store.chatMessages)
            if let idx = list.firstIndex(where: { $0.id == store.currentChatId }) {
                list[idx] = live
            } else {
                list.insert(live, at: 0)
            }
        }
        return list.sorted { $0.updatedAt > $1.updatedAt }
    }

    private var recentChatsSection: some View {
        let filtered = SidebarHelper.filterChats(mergedChats, query: store.chatSearchQuery)
        let grouped = SidebarHelper.groupChats(filtered, now: Date())
        let hasQuery = !store.chatSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty

        return VStack(alignment: .leading, spacing: 6) {
            Text("RECENT CHATS")
                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                .tracking(0.8)
                .foregroundColor(BunnyPalette.muted)
                .padding(.horizontal, 6)

            if ChatArchive.unreadable > 0 {
                Button("\(ChatArchive.unreadable) chat\(ChatArchive.unreadable == 1 ? "" : "s") could not be read") { NSWorkspace.shared.open(ChatArchive.folder) }
                    .buttonStyle(.plain).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning)
                    .padding(.horizontal, 8).help("Nothing was deleted. Click to see the files.")
            }

            if grouped.isEmpty {
                Text(hasQuery ? "No matching chats" : "No chats yet")
                    .font(.system(size: 12))
                    .foregroundColor(BunnyPalette.muted)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
            } else {
                ForEach(grouped, id: \.section) { group in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(group.section)
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundColor(BunnyPalette.muted.opacity(0.85))
                            .padding(.horizontal, 8)
                            .padding(.top, 4)
                            .padding(.bottom, 1)

                        ForEach(group.chats) { chat in
                            chatRow(chat)
                        }
                    }
                }
            }
        }
    }

    private func chatRow(_ chat: SavedChat) -> some View {
        let isCurrent = chat.id == store.currentChatId
        let isHighlighted = isCurrent && store.selectedTab == .chat
        let confirmingDelete = store.chatDeleteCandidate == chat.id

        return Group {
            if confirmingDelete {
                HStack(spacing: 6) {
                    Text("Delete chat?")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(BunnyPalette.text)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    Button("Delete") {
                        Task { await store.deleteChat(chat.id) }
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundColor(BunnyPalette.negative)
                    .accessibilityLabel("Confirm delete chat: \(chat.title)")

                    Button("Keep") {
                        store.chatDeleteCandidate = nil
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundColor(BunnyPalette.muted)
                    .accessibilityLabel("Keep chat: \(chat.title)")
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .fill(BunnyPalette.negative.opacity(0.12))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .strokeBorder(BunnyPalette.negative.opacity(0.32), lineWidth: 1)
                )
            } else {
                HStack(spacing: 6) {
                    Button {
                        Task {
                            store.selectedTab = .chat
                            if chat.id != store.currentChatId {
                                await store.openChat(chat)
                            }
                        }
                    } label: {
                        Text(chat.title)
                            .font(.system(size: 12, weight: isCurrent ? .semibold : .regular))
                            .foregroundColor(isCurrent ? BunnyPalette.text : BunnyPalette.text.opacity(0.84))
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open chat: \(chat.title)")
                    .accessibilityAddTraits(isHighlighted ? .isSelected : [])

                    Button {
                        store.chatDeleteCandidate = chat.id
                    } label: {
                        Image(systemName: "trash")
                            .font(.system(size: 10.5))
                            .foregroundColor(BunnyPalette.muted.opacity(0.65))
                            .frame(width: 20, height: 20)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("Delete chat")
                    .accessibilityLabel("Delete chat: \(chat.title)")
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5.5)
                .background(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                        .fill(isHighlighted ? BunnyPalette.action.opacity(0.16) : (isCurrent ? BunnyPalette.elevated.opacity(0.65) : Color.clear))
                )
                .contextMenu {
                    Button("Open chat") {
                        Task {
                            store.selectedTab = .chat
                            if chat.id != store.currentChatId {
                                await store.openChat(chat)
                            }
                        }
                    }
                    Button("Delete chat") {
                        store.chatDeleteCandidate = chat.id
                    }
                }
            }
        }
    }

    // MARK: - Footer Section

    private var footerSection: some View {
        let settingsSelected = store.selectedTab == .settings

        return VStack(alignment: .leading, spacing: 6) {
            Button {
                store.selectedTab = .settings
            } label: {
                HStack(spacing: 9) {
                    Image(systemName: WorkstationTab.settings.icon)
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundColor(settingsSelected ? BunnyPalette.glow : BunnyPalette.muted)
                        .frame(width: 17, alignment: .center)
                        .accessibilityHidden(true)
                    Text("Settings")
                        .font(.system(size: 12.5, weight: settingsSelected ? .semibold : .medium))
                        .foregroundColor(settingsSelected ? BunnyPalette.text : BunnyPalette.text.opacity(0.86))
                    Spacer()
                    Text("⌘,")
                        .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                        .foregroundColor(BunnyPalette.muted)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6.5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(settingsSelected ? BunnyPalette.action.opacity(0.16) : Color.clear)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(settingsSelected ? BunnyPalette.glow.opacity(0.24) : Color.clear, lineWidth: 1)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("Settings ⌘,")
            .accessibilityAddTraits(settingsSelected ? .isSelected : [])

            HStack(spacing: 8) {
                HStack(spacing: 6) {
                    Circle()
                        .fill(store.connected ? BunnyPalette.positive : BunnyPalette.negative)
                        .frame(width: 7, height: 7)
                    Text(store.connected ? "Host connected" : "Host offline")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(BunnyPalette.muted)
                        .lineLimit(1)
                }
                .help(store.statusText)

                Spacer(minLength: 4)

                Button(action: onToggleLiveSkydive) {
                    Image(systemName: "macwindow")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundColor(BunnyPalette.muted)
                        .frame(width: 26, height: 26)
                        .background(
                            RoundedRectangle(cornerRadius: 6, style: .continuous)
                                .fill(Color.white.opacity(0.05))
                        )
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(store.previewEnabled ? "Quick assistant · Control Space" : "Live Skydive HUD · Control Space")
                .accessibilityLabel(store.previewEnabled ? "Quick assistant" : "Toggle Live Skydive HUD")

                Menu {
                    Button(store.notchVisible ? "Hide Glass Notch" : "Show Glass Notch", action: onToggleNotch)
                    Button("Refresh Host State") { Task { await store.refreshState() } }
                    Divider()
                    Button("Quit Bunny A", action: onQuit)
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundColor(BunnyPalette.muted)
                        .frame(width: 26, height: 26)
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
                .accessibilityLabel("Workstation actions")
            }
            .padding(.horizontal, 6)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 9)
    }
}
