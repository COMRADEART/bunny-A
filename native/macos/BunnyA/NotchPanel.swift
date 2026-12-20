import AppKit
import SwiftUI

struct VisualEffectGlass: NSViewRepresentable {
    func makeNSView(context: Context) -> NSVisualEffectView {
        let v = NSVisualEffectView()
        v.material = .hudWindow
        v.blendingMode = .behindWindow
        v.state = .active
        v.wantsLayer = true
        return v
    }
    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {}
}

struct AnimatedChipView: View {
    let chip: NotchChipItem
    let isHorizontal: Bool
    let reducedMotion: Bool
    let theme: ResolvedNotchTheme
    let onTap: () -> Void

    private var borderColor: Color {
        chip.needsAttention ? BunnyPalette.warning
            : chip.isFailed ? BunnyPalette.negative
            : chip.isActive ? theme.glow
            : chip.isCompleted ? BunnyPalette.positive
            : theme.stroke
    }

    private var shouldAnimate: Bool {
        !reducedMotion && chip.appearance.amplitude > 0 && (chip.isActive || chip.needsAttention)
    }

    var body: some View {
        if shouldAnimate {
            TimelineView(.periodic(from: .now, by: 1.0 / 30.0)) { context in
                let t = context.date.timeIntervalSinceReferenceDate
                chipButton(time: t)
            }
        } else {
            chipButton(time: 0)
        }
    }

    private func chipButton(time t: Double) -> some View {
        let amp = chip.appearance.amplitude
        let period = chip.appearance.periodScale
        var scale: CGFloat = 1.0
        var offsetX: CGFloat = 0
        var offsetY: CGFloat = 0
        var angleDeg: Double = 0
        var imgOpacity: Double = 1.0

        if shouldAnimate && chip.isActive {
            switch chip.weapon {
            case "gada":
                let wave = 0.5 + 0.5 * sin(t * (.pi * 2.0) / (0.55 * period))
                scale = CGFloat(1.0 + 0.14 * amp * wave)
            case "spear":
                let wave = sin(t * (.pi * 2.0) / (0.45 * period))
                if isHorizontal { offsetX = CGFloat(2.5 * amp * wave) }
                else { offsetY = CGFloat(-2.5 * amp * wave) }
            case "chakra":
                angleDeg = (t / (2.4 * period)).truncatingRemainder(dividingBy: 1.0) * 360.0
                if chip.appearance.style == "pixel" {
                    angleDeg = (angleDeg / 90.0).rounded() * 90.0
                }
            case "sword":
                let wave = 0.5 + 0.5 * sin(t * (.pi * 2.0) / (1.1 * period))
                imgOpacity = 1.0 - 0.30 * amp * wave
            default:
                let wave = 0.5 + 0.5 * sin(t * (.pi * 2.0) / (0.9 * period))
                imgOpacity = 1.0 - 0.45 * amp * wave
            }
        }
        let badgeOpacity: Double = (shouldAnimate && chip.needsAttention)
            ? (0.35 + 0.65 * (0.5 + 0.5 * sin(t * (.pi * 2.0) / 0.7)))
            : 1.0

        return Button(action: onTap) {
            ZStack(alignment: .bottomTrailing) {
                Circle()
                    .fill(BunnyPalette.field)
                    .frame(width: 34, height: 34)
                    .overlay(
                        Group {
                            if let img = CharacterArt.image(named: "\(chip.weapon).compact") {
                                Image(nsImage: img)
                                    .interpolation(chip.appearance.style == "pixel" ? .none : .high)
                                    .resizable()
                                    .scaledToFit()
                                    .frame(width: 20, height: 20)
                                    .opacity(imgOpacity)
                                    .scaleEffect(scale)
                                    .offset(x: offsetX, y: offsetY)
                                    .rotationEffect(.degrees(angleDeg))
                                    .shadow(color: chip.appearance.shadowColor, radius: chip.appearance.shadowRadius, x: 0, y: 0)
                            } else {
                                Image(systemName: chip.weapon == "task" ? "bolt.fill" : "shield.fill")
                                    .font(.system(size: 12))
                                    .foregroundColor(borderColor)
                                    .opacity(imgOpacity)
                            }
                        }
                    )
                    .overlay(Circle().stroke(borderColor, lineWidth: theme.isHighContrast ? 2 : 1.6))
                    .opacity(chip.state == "idle" ? 0.55 : 1.0)

                if chip.isActive || chip.needsAttention || chip.isFailed || chip.isCompleted {
                    Circle()
                        .fill(borderColor)
                        .frame(width: 12, height: 12)
                        .opacity(badgeOpacity)
                        .overlay(
                            Text(chip.needsAttention ? "!" : (chip.isFailed ? "✕" : (chip.isCompleted ? "✓" : "▶")))
                                .font(.system(size: 7.5, weight: .bold))
                                .foregroundColor(chip.needsAttention ? .black : .white)
                        )
                }
            }
        }
        .buttonStyle(.plain)
        .help("\(chip.label) (\(chip.state) · \(chip.appearance.style))")
    }
}

struct NotchContentView: View {
    @ObservedObject var store: AppStore
    let onOpenMain: (WorkstationTab?) -> Void
    let onCycleEdge: () -> Void
    let onToggleCollapse: () -> Void

    private var edge: NotchEdge { store.config.edge }
    private var collapsed: Bool { store.config.notchCollapsed }
    private var reducedMotion: Bool {
        store.config.reducedMotion || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    private var theme: ResolvedNotchTheme {
        ResolvedNotchTheme.resolve(snapshot: store.snapshot, config: store.config, isHorizontal: edge.isHorizontal)
    }

    private var visibleChips: [NotchChipItem] {
        let all = store.notchChips
        let filtered = collapsed ? all.filter { $0.isActive || $0.needsAttention || $0.isFailed } : all
        return Array(filtered.prefix(8))
    }

    private var overflowCount: Int {
        let all = store.notchChips
        let filtered = collapsed ? all.filter { $0.isActive || $0.needsAttention || $0.isFailed } : all
        return max(0, filtered.count - 8)
    }

    private var voiceInfo: (label: String, glyph: String, avatar: String, color: Color) {
        guard store.connected else { return ("Voice offline", "💤", "idle", Color(red: 32/255, green: 38/255, blue: 54/255)) }
        let v = store.voiceState
        let open = jsonBool(v, "open")
        let st = jsonStr(v, "state", default: "IDLE").uppercased()
        let muted = jsonBool(v, "muted")
        let hasActive = store.notchChips.contains(where: { $0.isActive })
        if !open { return ("Voice off", "🎙️", hasActive ? "processing" : "idle", BunnyPalette.elevated) }
        if muted || st == "MUTED" { return ("Muted", "🔇", "sleeping", Color(red: 32/255, green: 38/255, blue: 54/255)) }
        switch st {
        case "ARMING": return ("Mic starting", "🎙️", "listening", Color(red: 40/255, green: 60/255, blue: 150/255))
        case "LISTENING": return ("Listening", "🔴", "listening", Color(red: 53/255, green: 80/255, blue: 214/255))
        case "TRANSCRIBING": return ("Recognizing", "✍️", "thinking", Color(red: 53/255, green: 80/255, blue: 214/255))
        case "PROCESSING": return ("Thinking", "💭", "thinking", Color(red: 53/255, green: 80/255, blue: 214/255))
        case "SPEAKING": return ("Speaking", "🔊", "speaking", Color(red: 109/255, green: 79/255, blue: 224/255))
        case "INTERRUPTED": return ("Interrupted", "⏸", "interrupted", Color(red: 28/255, green: 36/255, blue: 56/255))
        case "ERROR", "DEVICE_UNAVAILABLE": return ("Voice error", "⚠️", "idle", Color(red: 70/255, green: 34/255, blue: 40/255))
        default: return ("Voice on", "🎙️", hasActive ? "processing" : "idle", BunnyPalette.elevated)
        }
    }

    private var levelFraction: Double {
        let rms = max(1e-6, store.voiceRms)
        let db = 20.0 * log10(rms)
        let norm = max(0.0, min(1.0, (db + 60.0) / 60.0))
        return (norm * 20.0).rounded() / 20.0
    }

    var body: some View {
        let th = theme
        let radius = th.cornerRadius
        Group {
            if edge.isHorizontal {
                horizontalBody(theme: th)
            } else {
                verticalBody(theme: th)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(
            ZStack {
                if !th.isHighContrast { VisualEffectGlass() }
                LinearGradient(
                    colors: [th.fill.opacity(th.isHighContrast ? 1.0 : 0.78), th.fillEnd.opacity(th.isHighContrast ? 1.0 : 0.72)],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
                if th.sheenAlpha > 0 {
                    LinearGradient(
                        colors: [Color.white.opacity(th.sheenAlpha), Color.clear],
                        startPoint: .top,
                        endPoint: .center
                    )
                }
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .stroke(th.stroke.opacity(th.rimAlpha), lineWidth: th.borderWidth)
        )
        .shadow(color: th.isHighContrast ? .clear : Color.black.opacity(0.45), radius: 14, x: 0, y: 4)
        .padding(10)
        .onTapGesture(count: 2) { onOpenMain(nil) }
    }

    private func horizontalBody(theme th: ResolvedNotchTheme) -> some View {
        HStack(spacing: 8) {
            Text("⋮⋮")
                .font(.system(size: 13, weight: .bold))
                .foregroundColor(th.muted.opacity(0.75))

            if !visibleChips.isEmpty {
                HStack(spacing: 4) {
                    ForEach(visibleChips) { chip in
                        AnimatedChipView(chip: chip, isHorizontal: true, reducedMotion: reducedMotion, theme: th) {
                            if chip.needsAttention {
                                onOpenMain(.approvals)
                            } else {
                                store.tasksSubTab = chip.isActive ? .agents : .history
                                onOpenMain(.tasks)
                            }
                        }
                    }
                    if overflowCount > 0 {
                        Button("+\(overflowCount)") {
                            store.tasksSubTab = .agents
                            onOpenMain(.tasks)
                        }
                            .buttonStyle(.plain)
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundColor(th.ink)
                            .frame(width: 28, height: 28)
                            .background(BunnyPalette.elevated)
                            .clipShape(Circle())
                    }
                }
            }

            bunnyButton(size: 38, theme: th)

            if !collapsed {
                VStack(alignment: .leading, spacing: 1) {
                    Text(store.connected ? "Bunny A · M6" : "Bunny A · Offline")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundColor(th.ink)
                        .lineLimit(1)
                    Text(subtitleText)
                        .font(.system(size: 10.5))
                        .foregroundColor(th.muted)
                        .lineLimit(1)
                        .frame(maxWidth: 220, alignment: .leading)
                }

                if !store.pendingApprovals.isEmpty {
                    Button { onOpenMain(.approvals) } label: {
                        Text("! \(store.pendingApprovals.count) Approval")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundColor(.black)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(BunnyPalette.warning)
                            .clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                }

                let vi = voiceInfo
                Button {
                    store.settingsSubTab = .voice
                    onOpenMain(.chat)
                } label: {
                    HStack(spacing: 5) {
                        Text("\(vi.glyph) \(vi.label)")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundColor(BunnyPalette.text)
                        if jsonBool(store.voiceState, "capturing") && !jsonBool(store.voiceState, "muted") {
                            ZStack(alignment: .leading) {
                                Capsule().fill(Color.white.opacity(0.2)).frame(width: 26, height: 5)
                                Capsule().fill(BunnyPalette.positive).frame(width: max(2, 26 * levelFraction), height: 5)
                            }
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(vi.color)
                    .clipShape(Capsule())
                }
                .buttonStyle(.plain)

                if store.activeStoppableItem != nil {
                    Button { Task { await store.stopActive() } } label: {
                        Text("■ Stop")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(BunnyPalette.negative)
                            .clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                }

                Button("⤢") { onOpenMain(nil) }
                    .buttonStyle(.plain)
                    .help("Open Workstation")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(th.ink)
                    .frame(width: 26, height: 26)
                    .background(th.fillEnd.opacity(0.9))
                    .clipShape(Circle())

                Button("⚓") { onCycleEdge() }
                    .buttonStyle(.plain)
                    .help("Dock Edge (\(edge.rawValue))")
                    .font(.system(size: 12))
                    .foregroundColor(th.ink)
                    .frame(width: 26, height: 26)
                    .background(th.fillEnd.opacity(0.9))
                    .clipShape(Circle())
            }
        }
    }

    private func verticalBody(theme th: ResolvedNotchTheme) -> some View {
        VStack(spacing: 8) {
            Text("⋯")
                .font(.system(size: 13, weight: .bold))
                .foregroundColor(th.muted.opacity(0.75))

            ForEach(visibleChips) { chip in
                AnimatedChipView(chip: chip, isHorizontal: false, reducedMotion: reducedMotion, theme: th) {
                    if chip.needsAttention {
                        onOpenMain(.approvals)
                    } else {
                        store.tasksSubTab = chip.isActive ? .agents : .history
                        onOpenMain(.tasks)
                    }
                }
            }

            bunnyButton(size: 34, theme: th)

            if !collapsed {
                if !store.pendingApprovals.isEmpty {
                    Button("!") { onOpenMain(.approvals) }
                        .buttonStyle(.plain)
                        .font(.system(size: 12, weight: .bold))
                        .foregroundColor(.black)
                        .frame(width: 28, height: 28)
                        .background(BunnyPalette.warning)
                        .clipShape(Circle())
                }
                Button(voiceInfo.glyph) { onOpenMain(.chat) }
                    .buttonStyle(.plain)
                    .frame(width: 28, height: 28)
                    .background(voiceInfo.color)
                    .clipShape(Circle())
                if store.activeStoppableItem != nil {
                    Button("■") { Task { await store.stopActive() } }
                        .buttonStyle(.plain)
                        .foregroundColor(.white)
                        .frame(width: 28, height: 28)
                        .background(BunnyPalette.negative)
                        .clipShape(Circle())
                }
                Button("⤢") { onOpenMain(nil) }
                    .buttonStyle(.plain)
                    .foregroundColor(th.ink)
                    .frame(width: 28, height: 28)
                    .background(th.fillEnd)
                    .clipShape(Circle())
                Button("⚓") { onCycleEdge() }
                    .buttonStyle(.plain)
                    .foregroundColor(th.ink)
                    .frame(width: 28, height: 28)
                    .background(th.fillEnd)
                    .clipShape(Circle())
            }
        }
    }

    private var subtitleText: String {
        if !store.connected { return store.statusText }
        let activeCount = store.notchChips.filter { $0.isActive }.count
        if activeCount > 0 { return "\(activeCount) active · \(store.eventsConnected ? "live stream" : "polling")" }
        return "Ready · \(store.providers.count) providers · \(store.eventsConnected ? "live" : "3s poll")"
    }

    private func bunnyButton(size: CGFloat, theme th: ResolvedNotchTheme) -> some View {
        Button(action: onToggleCollapse) {
            ZStack {
                Circle().fill(th.fillEnd)
                if let img = CharacterArt.image(named: "bunny.\(voiceInfo.avatar)") ?? CharacterArt.image(named: "bunny.idle") {
                    Image(nsImage: img)
                        .resizable()
                        .scaledToFit()
                        .padding(3)
                } else {
                    Text("🐰").font(.system(size: size * 0.55))
                }
            }
            .frame(width: size, height: size)
            .overlay(Circle().stroke(store.connected ? th.glow : th.muted, lineWidth: 1.5))
        }
        .buttonStyle(.plain)
        .help(collapsed ? "Expand Glass Notch" : "Collapse Glass Notch")
    }
}

final class GlassNotchPanel: NSPanel {
    var onSnapComplete: ((NotchEdge, Double) -> Void)?
    private var fullscreenTimer: Timer? = nil
    private var yieldedForFullscreen = false
    var userWantsVisible = true

    init(rootView: some View) {
        super.init(
            contentRect: NSRect(x: 300, y: 800, width: 420, height: 68),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        self.isFloatingPanel = true
        self.level = .statusBar
        self.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        self.isOpaque = false
        self.backgroundColor = .clear
        self.hasShadow = false
        self.isMovableByWindowBackground = true
        self.hidesOnDeactivate = false

        let hosting = NSHostingView(rootView: rootView)
        hosting.translatesAutoresizingMaskIntoConstraints = false
        self.contentView = hosting

        startFullscreenWatcher()
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    override func mouseUp(with event: NSEvent) {
        super.mouseUp(with: event)
        snapToNearestEdge()
    }

    /// Fullscreen auto-yield (matches Windows NotchFullscreen): hides notch while a fullscreen app/video occupies the display.
    private func startFullscreenWatcher() {
        fullscreenTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            guard let self = self, self.userWantsVisible else { return }
            let isFS = self.isAnotherAppFullscreenOnCurrentScreen()
            if isFS && !self.yieldedForFullscreen {
                self.yieldedForFullscreen = true
                self.orderOut(nil)
            } else if !isFS && self.yieldedForFullscreen {
                self.yieldedForFullscreen = false
                self.orderFrontRegardless()
            }
        }
    }

    private func isAnotherAppFullscreenOnCurrentScreen() -> Bool {
        guard let screen = self.screen ?? NSScreen.main else { return false }
        let sf = screen.frame
        let myPid = ProcessInfo.processInfo.processIdentifier
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return false
        }
        for win in list {
            guard let pid = win[kCGWindowOwnerPID as String] as? Int32, pid != myPid else { continue }
            guard let layer = win[kCGWindowLayer as String] as? Int, layer == 0 else { continue }
            guard let owner = win[kCGWindowOwnerName as String] as? String, owner != "Window Server", owner != "Dock", owner != "Finder" else { continue }
            guard let boundsDict = win[kCGWindowBounds as String] as? [String: Any],
                  let w = boundsDict["Width"] as? Double,
                  let h = boundsDict["Height"] as? Double else { continue }
            if w >= Double(sf.width) - 2 && h >= Double(sf.height) - 2 {
                return true
            }
        }
        return false
    }

    func snapToNearestEdge() {
        guard let screen = self.screen ?? NSScreen.main else { return }
        let vis = screen.visibleFrame
        let midX = frame.midX
        let midY = frame.midY

        let dTop = abs(vis.maxY - midY)
        let dBot = abs(midY - vis.minY)
        let dLeft = abs(midX - vis.minX)
        let dRight = abs(vis.maxX - midX)
        let minD = min(dTop, dBot, dLeft, dRight)

        let edge: NotchEdge
        let ratio: Double
        if minD == dTop {
            edge = .top
            ratio = Double((midX - vis.minX) / max(1, vis.width))
        } else if minD == dBot {
            edge = .bottom
            ratio = Double((midX - vis.minX) / max(1, vis.width))
        } else if minD == dLeft {
            edge = .left
            ratio = Double((vis.maxY - midY) / max(1, vis.height))
        } else {
            edge = .right
            ratio = Double((vis.maxY - midY) / max(1, vis.height))
        }
        let clamped = max(0.05, min(0.95, ratio))
        onSnapComplete?(edge, clamped)
        dock(edge: edge, offsetRatio: clamped, on: screen)
    }

    func dock(edge: NotchEdge, offsetRatio: Double, on targetScreen: NSScreen? = nil) {
        guard let screen = targetScreen ?? self.screen ?? NSScreen.main else { return }
        self.contentView?.layoutSubtreeIfNeeded()
        let fitting = self.contentView?.fittingSize ?? NSSize(width: 420, height: 68)
        let w = max(90, fitting.width)
        let h = max(56, fitting.height)
        let vis = screen.visibleFrame
        let ratio = CGFloat(max(0.0, min(1.0, offsetRatio)))

        var x: CGFloat
        var y: CGFloat
        switch edge {
        case .top:
            x = vis.minX + (vis.width - w) * ratio
            y = vis.maxY - h + 4
        case .bottom:
            x = vis.minX + (vis.width - w) * ratio
            y = vis.minY - 4
        case .left:
            x = vis.minX - 4
            y = vis.maxY - h - (vis.height - h) * ratio
        case .right:
            x = vis.maxX - w + 4
            y = vis.maxY - h - (vis.height - h) * ratio
        }
        x = max(vis.minX - 6, min(vis.maxX - w + 6, x))
        y = max(vis.minY - 6, min(vis.maxY - h + 6, y))
        self.setFrame(NSRect(x: x, y: y, width: w, height: h), display: true, animate: !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    }
}
