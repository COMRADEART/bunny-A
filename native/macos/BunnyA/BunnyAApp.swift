import AppKit
import Combine
import SwiftUI

@MainActor
final class BunnyAppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let store = AppStore()
    lazy var liveSkydive = LiveSkydiveController(store: store)
    var mainWindow: NSWindow!
    var notchPanel: GlassNotchPanel!
    var statusItem: NSStatusItem?
    private var cancellables = Set<AnyCancellable>()

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Single-instance enforcement (matches Windows Global\BunnyA_Workstation_SingleInstance_Mutex)
        if let bundleId = Bundle.main.bundleIdentifier {
            let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
                .filter { $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
            if let existing = running.first {
                existing.activate(options: [.activateAllWindows])
                NSApp.terminate(nil)
                return
            }
        }

        NSApp.setActivationPolicy(.regular)
        setupStatusBarItem()
        setupMainMenu()

        // 1. Main Workstation Window (closing hides it; Glass Notch & Menu Bar stay alive)
        let rootView = WorkstationRootView(
            store: store,
            onToggleNotch: { [weak self] in self?.toggleNotch() },
            onToggleLiveSkydive: { [weak self] in self?.liveSkydive.toggleHud() },
            onDockChanged: { [weak self] in self?.redockNotch() },
            onQuit: { NSApp.terminate(nil) },
            onReopen: { [weak self] in self?.reopen() }
        )
        let hosting = NSHostingController(rootView: rootView)
        mainWindow = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1200, height: 750),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        mainWindow.title = "Bunny A — Local AI Workstation"
        mainWindow.titlebarAppearsTransparent = true
        mainWindow.backgroundColor = NSColor(BunnyPalette.bg)
        mainWindow.contentViewController = hosting
        mainWindow.center()
        mainWindow.delegate = self
        mainWindow.isReleasedWhenClosed = false

        // 2. Floating Glass Notch Panel
        let notchView = NotchContentView(
            store: store,
            onOpenMain: { [weak self] tab in
                guard let self = self else { return }
                if let t = tab { self.store.selectedTab = t }
                self.showMainWindow()
            },
            onCycleEdge: { [weak self] in
                guard let self = self else { return }
                self.store.config.edge = self.store.config.edge.next
                self.store.config.save()
                self.redockNotch()
            },
            onToggleCollapse: { [weak self] in
                guard let self = self else { return }
                self.store.config.notchCollapsed.toggle()
                self.store.config.save()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { self.redockNotch() }
            }
        )
        notchPanel = GlassNotchPanel(rootView: notchView)
        notchPanel.onSnapComplete = { [weak self] edge, ratio in
            guard let self = self else { return }
            self.store.config.edge = edge
            self.store.config.notchOffsetRatio = ratio
            self.store.config.save()
        }

        // Update menu bar title badge reactively when approvals or connectivity change
        store.$snapshot
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.refreshStatusItemTitle() }
            .store(in: &cancellables)
        store.$connected
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in self?.refreshStatusItemTitle() }
            .store(in: &cancellables)

        store.$config
            .map(\.reducedMotion)
            .removeDuplicates()
            .sink { [weak self] in self?.notchPanel.reduceMotion = $0 }
            .store(in: &cancellables)

        store.windowShown = { [weak self] in !NSApp.isHidden && self?.mainWindow.isVisible == true && self?.mainWindow.isMiniaturized == false }
        store.inFront = { [weak self] in NSApp.isActive && self?.mainWindow.isVisible == true }
        store.noticeCenter = SystemNoticeCenter.make(
            inFront: { [weak self] in self?.store.inFront() ?? false },
            open: { [weak self] category in
                self?.store.openNotice(category)
                self?.showMainWindow()
            }
        )
        store.start()
        liveSkydive.installSafetyMonitors()

        notchPanel.userWantsVisible = true
        notchPanel.orderFrontRegardless()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
            self?.redockNotch()
        }
        showMainWindow()
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if store.inFront() { store.sayWaitingReminders() }
    }

    /// Text in the SkyDrive editor lives only in this window until it is saved.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply { mayLoseText() ? .terminateNow : .terminateCancel }
    private var agreedToLose: String?
    private func mayLoseText() -> Bool {
        guard store.skyDriveUnsaved, agreedToLose != store.skyDriveFileContent else { return true }
        let alert = NSAlert()
        alert.messageText = "“\(plainLine(store.skyDriveSelectedPath))” has changes that are not saved."
        alert.informativeText = "If you quit now, they are lost."
        alert.addButton(withTitle: "Keep Editing")
        alert.addButton(withTitle: "Quit Without Saving")
        NSApp.activate(ignoringOtherApps: true)
        guard alert.runModal() == .alertSecondButtonReturn else { return false }
        agreedToLose = store.skyDriveFileContent
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        liveSkydive.removeSafetyMonitors()
        store.keepActiveChat()
        store.stop()
    }

    /// Ends this app and starts the one that is on disk now.
    private func reopen() {
        guard mayLoseText() else { return }
        do {
            try AppUpdate.relauncher(app: Bundle.main.bundlePath, after: ProcessInfo.processInfo.processIdentifier).run()
            NSApp.terminate(nil)
        } catch {
            store.showToast("Reopening failed. Quit Bunny and open it again.")
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showMainWindow()
        return true
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if sender == mainWindow {
            mainWindow.orderOut(nil)
            return false
        }
        return true
    }

    private func setupStatusBarItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "🐰"
        let menu = NSMenu()
        menu.addItem(withTitle: "Open Bunny A Workstation", action: #selector(menuShowMain), keyEquivalent: "")
        menu.addItem(withTitle: "Toggle Live Skydive HUD (⌃Space)", action: #selector(menuToggleLiveSkydive), keyEquivalent: "")
        menu.addItem(withTitle: "Open Approval Center", action: #selector(menuOpenApprovals), keyEquivalent: "")
        menu.addItem(withTitle: "Toggle Glass Notch", action: #selector(menuToggleNotch), keyEquivalent: "")
        menu.addItem(NSMenuItem.separator())
        menu.addItem(withTitle: "Refresh Host State", action: #selector(menuRefresh), keyEquivalent: "")
        menu.addItem(NSMenuItem.separator())
        menu.addItem(withTitle: "Quit Bunny A", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        item.menu = menu
        statusItem = item
    }

    private func refreshStatusItemTitle() {
        guard let btn = statusItem?.button else { return }
        if !store.connected {
            btn.title = "🐰 ·"
        } else {
            let count = store.pendingApprovals.count
            btn.title = count > 0 ? "🐰 !\(count)" : "🐰"
        }
    }

    private func showMainWindow() {
        if mainWindow.isMiniaturized { mainWindow.deminiaturize(nil) }
        mainWindow.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func toggleNotch() {
        store.notchVisible.toggle()
        notchPanel.userWantsVisible = store.notchVisible
        if store.notchVisible {
            notchPanel.orderFrontRegardless()
            redockNotch()
        } else {
            notchPanel.orderOut(nil)
        }
    }

    private func redockNotch() {
        notchPanel.reduceMotion = store.config.reducedMotion
        notchPanel.dock(edge: store.config.edge, offsetRatio: store.config.notchOffsetRatio)
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu(title: "Bunny A")
        appMenu.addItem(withTitle: "Show Workstation", action: #selector(menuShowMain), keyEquivalent: "")
        appMenu.addItem(withTitle: "Settings", action: #selector(menuOpenSettings), keyEquivalent: ",")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Toggle Live Skydive HUD (⌃Space)", action: #selector(menuToggleLiveSkydive), keyEquivalent: "")
        appMenu.addItem(withTitle: "Toggle Glass Notch", action: #selector(menuToggleNotch), keyEquivalent: "g")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "Quit Bunny A", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)

        let fileItem = NSMenuItem()
        let fileMenu = NSMenu(title: "File")
        fileMenu.addItem(withTitle: "New chat", action: #selector(menuNewChat), keyEquivalent: "n")
        fileItem.submenu = fileMenu
        mainMenu.addItem(fileItem)

        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "z").keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        mainMenu.addItem(editItem)

        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "View")
        viewMenu.addItem(withTitle: "Toggle Sidebar", action: #selector(menuToggleSidebar), keyEquivalent: "\\")
        let inspectorItem = NSMenuItem(title: "Toggle Activity", action: #selector(menuToggleInspector), keyEquivalent: "i")
        inspectorItem.keyEquivalentModifierMask = [.command, .option]
        viewMenu.addItem(inspectorItem)
        viewMenu.addItem(withTitle: "Search sidebar", action: #selector(menuSearch), keyEquivalent: "k").target = self
        viewMenu.addItem(withTitle: "Focus message", action: #selector(menuFocusMessage), keyEquivalent: "l").target = self
        viewMenu.addItem(NSMenuItem.separator())
        let preview = viewMenu.addItem(withTitle: "Preview project layout", action: #selector(menuPreview), keyEquivalent: "")
        preview.target = self
        preview.state = store.previewEnabled ? .on : .off
        store.$config.sink { [weak preview] value in
            preview?.state = value.workspacePreview ? .on : .off
        }.store(in: &cancellables)
        viewItem.submenu = viewMenu
        mainMenu.addItem(viewItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowItem.submenu = windowMenu
        mainMenu.addItem(windowItem)

        let navItem = NSMenuItem()
        let navMenu = NSMenu(title: "Navigate")
        navMenu.addItem(withTitle: "Refresh State", action: #selector(menuRefresh), keyEquivalent: "r")
        navMenu.addItem(NSMenuItem.separator())

        let mapped: [(WorkstationTab, String)] = [
            (.chat, "1"), (.automations, "2"), (.tasks, "3"), (.skydrive, "4"), (.approvals, "5"), (.memory, "6"), (.settings, "7")
        ]
        for (idx, pair) in mapped.enumerated() {
            let item = NSMenuItem(title: pair.0.label, action: #selector(menuSelectTab(_:)), keyEquivalent: pair.1)
            item.tag = idx
            navMenu.addItem(item)
        }
        let stop = navMenu.addItem(withTitle: "Choose work to stop…", action: #selector(menuChooseStop), keyEquivalent: ".")
        stop.keyEquivalentModifierMask = [.option, .command]
        stop.target = self
        navItem.submenu = navMenu
        mainMenu.addItem(navItem)

        NSApp.mainMenu = mainMenu
        store.$config.map(\.workspacePreview).removeDuplicates().sink { [weak self] preview in
            inspectorItem.title = preview ? "Toggle work details" : "Toggle Activity"
            stop.isHidden = !preview
            for item in navMenu.items where item.action == #selector(BunnyAppDelegate.menuSelectTab(_:)) {
                let tab = mapped[item.tag].0
                item.title = preview && tab == .tasks ? "Work" : preview && tab == .skydrive ? "Files" : tab.label
            }
            let title = preview ? "Toggle Quick assistant (⌃Space)" : "Toggle Live Skydive HUD (⌃Space)"
            for menu in [appMenu, self?.statusItem?.menu] {
                menu?.items.first { $0.action == #selector(BunnyAppDelegate.menuToggleLiveSkydive) }?.title = title
            }
        }.store(in: &cancellables)
    }

    @objc private func menuShowMain() { showMainWindow() }
    @objc private func menuNewChat() {
        Task {
            await store.startNewChat()
            store.savedChats = ChatArchive.list()
            store.selectedTab = .chat
        }
        showMainWindow()
    }
    @objc private func menuSearch() {
        if store.config.sidebarCollapsed { store.toggleSidebar() }
        store.focusSearch = true
        showMainWindow()
    }

    func stopChoices() -> NSMenu {
        let menu = NSMenu(title: "Choose work to stop")
        for job in store.workspaceJobs {
            let item = menu.addItem(withTitle: "Stop " + String(job.title.prefix(72)) + " · " + job.target.prefix(8),
                                    action: #selector(menuStopJob(_:)), keyEquivalent: "")
            item.representedObject = job
            item.target = self
        }
        return menu
    }

    @objc private func menuChooseStop() {
        guard store.previewEnabled else { return }
        showMainWindow()
        let choices = stopChoices()
        guard choices.numberOfItems > 0 else { store.showToast("No active work."); return }
        guard let view = mainWindow.contentView else { return }
        choices.popUp(positioning: nil, at: NSPoint(x: view.bounds.midX, y: view.bounds.midY), in: view)
    }

    @objc private func menuStopJob(_ sender: NSMenuItem) {
        guard let job = sender.representedObject as? WorkspaceJob else { return }
        Task { await store.stopJob(job) }
    }

    @objc private func menuFocusMessage() {
        store.selectedTab = .chat
        store.focusDraft = true
        showMainWindow()
    }
    @objc private func menuPreview() { store.togglePreview() }
    @objc private func menuToggleSidebar() {
        store.toggleSidebar()
        showMainWindow()
    }
    @objc private func menuToggleInspector() {
        store.toggleInspector()
        showMainWindow()
    }
    @objc private func menuOpenSettings() {
        store.selectedTab = .settings
        showMainWindow()
    }
    @objc private func menuToggleLiveSkydive() { liveSkydive.toggleHud() }
    @objc private func menuOpenApprovals() { store.selectedTab = .approvals; showMainWindow() }
    @objc private func menuToggleNotch() { toggleNotch() }
    @objc private func menuRefresh() { Task { await store.refreshState() } }

    @objc private func menuSelectTab(_ sender: NSMenuItem) {
        let mapped: [WorkstationTab] = [.chat, .automations, .tasks, .skydrive, .approvals, .memory, .settings]
        if sender.tag >= 0 && sender.tag < mapped.count {
            if store.previewEnabled && mapped[sender.tag] == .tasks { store.tasksSubTab = .agents }
            store.selectedTab = mapped[sender.tag]
            showMainWindow()
        }
    }
}

@main
struct BunnyAMain {
    static func main() {
        let app = NSApplication.shared
        let delegate = BunnyAppDelegate()
        app.delegate = delegate
        app.run()
    }
}
