import SwiftUI
#if canImport(BunnyCompanionCore)
import BunnyCompanionCore
#endif

// MARK: - Bunny-A iOS Liquid Glass & Precision Instrument Design System

enum CompanionPalette {
    // The glass theme of src/lib/bunny-host/ui-theme.ts, dark. native-palette.test.ts fails when the two drift apart.
    static let bg = Color(red: 11/255, green: 13/255, blue: 18/255)
    static let cardTop = Color(red: 34/255, green: 39/255, blue: 58/255)
    static let cardBottom = Color(red: 20/255, green: 24/255, blue: 36/255)
    static let field = Color(red: 10/255, green: 13/255, blue: 22/255)
    static let text = Color(red: 238/255, green: 241/255, blue: 250/255)
    static let muted = Color(red: 166/255, green: 175/255, blue: 195/255)
    static let subtle = Color(red: 166/255, green: 175/255, blue: 195/255)
    static let action = Color(red: 154/255, green: 182/255, blue: 255/255)
    static let actionInk = Color(red: 11/255, green: 13/255, blue: 18/255)
    static let glow = Color(red: 184/255, green: 204/255, blue: 255/255)
    static let positive = Color(red: 143/255, green: 215/255, blue: 176/255)
    static let warning = Color(red: 240/255, green: 207/255, blue: 143/255)
    static let negative = Color(red: 255/255, green: 180/255, blue: 176/255)
}

struct CompanionAtmosphere: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            CompanionPalette.bg
            if !reduceTransparency {
                if reduceMotion {
                    atmosphereLayer(time: 0)
                } else {
                    TimelineView(.periodic(from: .now, by: 1.0 / 20.0)) { context in
                        atmosphereLayer(time: context.date.timeIntervalSinceReferenceDate)
                    }
                }
            }
        }
        .ignoresSafeArea()
    }

    private func atmosphereLayer(time t: Double) -> some View {
        Canvas { ctx, size in
            let w = size.width
            let h = size.height
            guard w > 10, h > 10 else { return }

            for i in 0..<4 {
                let fi = Double(i)
                let baseX = w * (0.16 + (fi / 3.0) * 0.72)
                let drift = sin(t * (0.12 + fi * 0.02) + fi * 1.4) * (w * 0.06)
                let foldW = w * 0.24
                let x = baseX + drift
                let alpha = 0.055 * (0.72 + 0.28 * sin(t * 0.17 + fi * 1.9))
                let tint = i % 2 == 0 ? CompanionPalette.glow : CompanionPalette.action
                ctx.fill(
                    Path(CGRect(x: x - foldW, y: 0, width: foldW * 2, height: h)),
                    with: .linearGradient(
                        Gradient(colors: [tint.opacity(0), tint.opacity(alpha * 0.5), tint.opacity(alpha), tint.opacity(0)]),
                        startPoint: CGPoint(x: x - foldW, y: 0),
                        endPoint: CGPoint(x: x + foldW, y: h)
                    )
                )
            }

            let bloomCenter = CGPoint(x: w * 0.85, y: h * 0.88)
            ctx.fill(
                Path(CGRect(origin: .zero, size: size)),
                with: .radialGradient(
                    Gradient(colors: [CompanionPalette.action.opacity(0.14), CompanionPalette.glow.opacity(0.04), Color.clear]),
                    center: bloomCenter,
                    startRadius: 8,
                    endRadius: max(w, h) * 0.55
                )
            )
        }
        .allowsHitTesting(false)
    }
}

enum CompanionOrbMode {
    case working
    case searching
    case solving
    case composing
}

struct CompanionThinkingOrb: View {
    let mode: CompanionOrbMode
    var size: CGFloat = 20
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if reduceMotion {
                orbCanvas(time: 1.2)
            } else {
                TimelineView(.periodic(from: .now, by: 1.0 / 30.0)) { context in
                    orbCanvas(time: context.date.timeIntervalSinceReferenceDate)
                }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private func orbCanvas(time rawT: Double) -> some View {
        let compact = size <= 24
        return Canvas { ctx, canvasSize in
            let cx = canvasSize.width / 2
            let cy = canvasSize.height / 2
            let radius = size * 0.36
            let ink = CompanionPalette.text

            switch mode {
            case .working:
                let n = compact ? 7 : 14
                let baseR: CGFloat = compact ? 1.45 : 2.35
                for i in 0..<n {
                    let ring: CGFloat = i % 2 == 0 ? 1.0 : 0.62
                    let tilt: Double = i % 2 == 0 ? 0.55 : -0.68
                    let a = (Double(i) / Double(n)) * .pi * 2 + rawT * (i % 2 == 0 ? 1.6 : -2.1)
                    let x0 = CGFloat(cos(a)) * radius * ring
                    let y0 = CGFloat(sin(a)) * radius * ring * 0.46
                    let x = cx + x0 * CGFloat(cos(tilt)) - y0 * CGFloat(sin(tilt))
                    let y = cy + x0 * CGFloat(sin(tilt)) + y0 * CGFloat(cos(tilt))
                    let depth = (sin(a) + 1) * 0.5
                    let r = baseR * CGFloat(0.72 + depth * 0.42)
                    ctx.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)), with: .color(ink.opacity(0.28 + depth * 0.68)))
                }
            case .searching:
                let n = compact ? 10 : 24
                let baseR: CGFloat = compact ? 1.25 : 1.9
                let golden = Double.pi * (3 - sqrt(5.0))
                for i in 0..<n {
                    let yNorm = 1.0 - (Double(i) / Double(max(1, n - 1))) * 2.0
                    let sliceR = sqrt(max(0.0, 1.0 - yNorm * yNorm))
                    let theta = golden * Double(i) + rawT * 1.35
                    let x3 = cos(theta) * sliceR
                    let z3 = sin(theta) * sliceR
                    let depth = (z3 + 1) * 0.5
                    let x = cx + CGFloat(x3) * radius
                    let y = cy + CGFloat(yNorm) * radius * 0.88
                    let r = baseR * CGFloat(0.68 + depth * 0.48)
                    ctx.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)), with: .color(ink.opacity(0.22 + depth * 0.74)))
                }
            case .solving:
                let grid = compact ? 3 : 4
                let baseR: CGFloat = compact ? 1.35 : 2.2
                let step = (radius * 1.45) / CGFloat(grid - 1)
                let start = -step * CGFloat(grid - 1) / 2
                let cosR = CGFloat(cos(rawT * 0.75))
                let sinR = CGFloat(sin(rawT * 0.75))
                for gx in 0..<grid {
                    for gy in 0..<grid {
                        let lx = start + CGFloat(gx) * step
                        let ly = start + CGFloat(gy) * step
                        let pulse = 0.5 + 0.5 * sin(Double(gx) * 0.7 + Double(gy) * 0.9 + rawT * 2.0)
                        let rx = lx * cosR - ly * sinR
                        let ry = (lx * sinR + ly * cosR) * 0.86
                        let r = baseR * CGFloat(0.7 + pulse * 0.38)
                        ctx.fill(Path(ellipseIn: CGRect(x: cx + rx - r, y: cy + ry - r, width: r * 2, height: r * 2)), with: .color(ink.opacity(0.26 + pulse * 0.7)))
                    }
                }
            case .composing:
                let n = compact ? 8 : 16
                let baseR: CGFloat = compact ? 1.35 : 2.15
                for i in 0..<n {
                    let a = (Double(i) / Double(n)) * .pi * 2 + rawT * 1.65
                    let x = cx + CGFloat(sin(a)) * radius
                    let y = cy + CGFloat(sin(a * 2)) * radius * 0.5
                    let depth = (cos(a) + 1) * 0.5
                    let r = baseR * CGFloat(0.7 + depth * 0.44)
                    ctx.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)), with: .color(ink.opacity(0.24 + depth * 0.72)))
                }
            }
        }
    }
}

struct CompanionGlassCard<Content: View>: View {
    var intensity: Double = 0.82
    var cornerRadius: CGFloat = 16
    var padding: CGFloat = 14
    var accent: Color = CompanionPalette.glow
    let content: Content

    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    init(
        intensity: Double = 0.82,
        cornerRadius: CGFloat = 16,
        padding: CGFloat = 14,
        accent: Color = CompanionPalette.glow,
        @ViewBuilder content: () -> Content
    ) {
        self.intensity = intensity
        self.cornerRadius = cornerRadius
        self.padding = padding
        self.accent = accent
        self.content = content()
    }

    var body: some View {
        let clamped = max(0.35, min(1.0, intensity))
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                ZStack {
                    if reduceTransparency {
                        Color(red: 20/255, green: 25/255, blue: 39/255)
                    } else {
                        LinearGradient(
                            colors: [
                                CompanionPalette.cardTop.opacity(clamped * 0.84),
                                CompanionPalette.cardBottom.opacity(clamped * 0.92),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                        LinearGradient(
                            colors: [Color.white.opacity(0.08), Color.clear],
                            startPoint: .top,
                            endPoint: UnitPoint(x: 0.5, y: 0.30)
                        )
                    }
                }
            )
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(
                        LinearGradient(
                            colors: [Color.white.opacity(0.22), accent.opacity(0.28), Color.white.opacity(0.05)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        lineWidth: 1
                    )
            )
            .shadow(color: Color.black.opacity(0.32), radius: 14, x: 0, y: 8)
            .shadow(color: Color.black.opacity(0.22), radius: 3, x: 0, y: 1.5)
    }
}

struct CompanionGlassPrimaryButtonStyle: ButtonStyle {
    var tint: Color = CompanionPalette.action
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(CompanionPalette.actionInk)
            .padding(.horizontal, 14)
            .padding(.vertical, 9)
            .background(
                ZStack {
                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                        .fill(tint.opacity(configuration.isPressed ? 0.86 : 1.0))
                    LinearGradient(
                        colors: [Color.white.opacity(0.24), Color.clear],
                        startPoint: .top,
                        endPoint: .center
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                }
            )
            .overlay(
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.26), lineWidth: 1)
            )
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1.0)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

struct CompanionGlassSecondaryButtonStyle: ButtonStyle {
    var tint: Color = CompanionPalette.glow
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.medium))
            .foregroundStyle(CompanionPalette.text)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Color.white.opacity(configuration.isPressed ? 0.12 : 0.06))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(tint.opacity(0.28), lineWidth: 1)
            )
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1.0)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

struct CompanionStatusPill: View {
    let text: String
    var color: Color = CompanionPalette.glow
    var showDot: Bool = false

    var body: some View {
        HStack(spacing: 5) {
            if showDot {
                Circle().fill(color).frame(width: 6, height: 6)
            }
            Text(text)
                .font(.caption2.monospaced().weight(.semibold))
                .foregroundStyle(color)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3.5)
        .background(color.opacity(0.14))
        .clipShape(Capsule())
        .overlay(Capsule().strokeBorder(color.opacity(0.32), lineWidth: 1))
    }
}

private struct CompanionSectionLabel: View {
    let index: String
    let title: String

    var body: some View {
        HStack(spacing: 6) {
            Text(index)
                .font(.caption2.monospaced().bold())
                .foregroundStyle(CompanionPalette.glow)
            Text(title.uppercased())
                .font(.caption2.monospaced().weight(.semibold))
                .tracking(0.8)
                .foregroundStyle(CompanionPalette.muted)
        }
    }
}

// MARK: - Root Tabs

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
        .tint(CompanionPalette.glow)
    }
}

// MARK: - Chat Tab

struct CompanionChatTab: View {
    @ObservedObject var store: CompanionStore
    @State private var draft = ""

    var body: some View {
        NavigationStack {
            ZStack {
                CompanionAtmosphere()
                VStack(spacing: 0) {
                    if let err = store.errorBanner {
                        HStack(spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundStyle(CompanionPalette.warning)
                            Text(err)
                                .font(.caption)
                                .foregroundStyle(CompanionPalette.warning)
                            Spacer()
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 9)
                        .background(CompanionPalette.warning.opacity(0.14))
                    }

                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 12) {
                            if store.turns.isEmpty {
                                CompanionGlassCard(intensity: store.glassIntensity, cornerRadius: 18, padding: 18) {
                                    VStack(alignment: .leading, spacing: 8) {
                                        CompanionSectionLabel(index: "01", title: "Local Workstation")
                                        Text("What should Bunny work on?")
                                            .font(.title3.weight(.semibold))
                                            .foregroundStyle(CompanionPalette.text)
                                        Text("Prompts run locally on your desktop workstation over pinned HTTPS. Consequential approvals always wait on your PC.")
                                            .font(.subheadline)
                                            .foregroundStyle(CompanionPalette.muted)
                                    }
                                }
                            }

                            ForEach(store.turns) { turn in
                                CompanionGlassCard(
                                    intensity: store.glassIntensity,
                                    cornerRadius: 16,
                                    padding: 14,
                                    accent: turn.state == .outcomeUnknown ? CompanionPalette.warning : CompanionPalette.glow
                                ) {
                                    VStack(alignment: .leading, spacing: 8) {
                                        Text(turn.prompt)
                                            .font(.subheadline.weight(.semibold))
                                            .foregroundStyle(CompanionPalette.text)

                                        if let ans = turn.answer, !ans.isEmpty {
                                            Text(ans)
                                                .font(.body)
                                                .foregroundStyle(CompanionPalette.text.opacity(0.92))
                                        } else {
                                            HStack(spacing: 8) {
                                                if turn.state == .following {
                                                    CompanionThinkingOrb(mode: .composing, size: 20)
                                                }
                                                Text(turn.detail)
                                                    .font(.caption)
                                                    .foregroundStyle(turn.state == .outcomeUnknown ? CompanionPalette.warning : CompanionPalette.muted)
                                            }
                                        }

                                        HStack(spacing: 8) {
                                            CompanionStatusPill(
                                                text: turn.state.rawValue.uppercased(),
                                                color: turn.state == .outcomeUnknown ? CompanionPalette.warning : (turn.state == .following ? CompanionPalette.glow : CompanionPalette.positive),
                                                showDot: turn.state == .following
                                            )
                                            if let m = turn.model {
                                                Text(m)
                                                    .font(.caption2.monospaced())
                                                    .foregroundStyle(CompanionPalette.subtle)
                                                    .lineLimit(1)
                                            }
                                            Spacer()
                                            if turn.state == .following, let tid = turn.taskId {
                                                Button("Stop") { Task { await store.stopItem(kind: "task", id: tid) } }
                                                    .font(.caption.weight(.semibold))
                                                    .foregroundStyle(CompanionPalette.negative)
                                            }
                                            if turn.state == .outcomeUnknown {
                                                Button("Check Outcome") { Task { await store.reconcileTurn(turn.id) } }
                                                    .font(.caption.weight(.semibold))
                                                    .foregroundStyle(CompanionPalette.glow)
                                                if !turn.acknowledgedUnknown {
                                                    Button("Acknowledge") { store.acknowledgeUnknownTurn(turn.id) }
                                                        .font(.caption)
                                                        .foregroundStyle(CompanionPalette.warning)
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        .padding(16)
                    }

                    // Floating Liquid Glass Composer Dock
                    HStack(spacing: 10) {
                        TextField("Message Bunny…", text: $draft)
                            .padding(.horizontal, 13)
                            .padding(.vertical, 10)
                            .background(CompanionPalette.field.opacity(0.92))
                            .foregroundStyle(CompanionPalette.text)
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .strokeBorder(Color.white.opacity(0.12), lineWidth: 1)
                            )

                        Button {
                            let t = draft
                            draft = ""
                            Task { await store.submitChat(t) }
                        } label: {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 14, weight: .bold))
                        }
                        .buttonStyle(CompanionGlassPrimaryButtonStyle())
                        .accessibilityLabel("Send")
                        .disabled(store.sendBlocked || draft.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .background(
                        LinearGradient(
                            colors: [CompanionPalette.cardTop.opacity(0.88), CompanionPalette.cardBottom.opacity(0.96)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )
                    .overlay(Rectangle().fill(Color.white.opacity(0.10)).frame(height: 1), alignment: .top)
                }
            }
            .navigationTitle("Bunny A")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    CompanionStatusPill(text: store.statusLine, color: CompanionPalette.glow, showDot: true)
                }
            }
        }
    }
}

// MARK: - Tasks & Agents Tab

struct CompanionTasksTab: View {
    @ObservedObject var store: CompanionStore
    @State private var diveTopic = ""

    var body: some View {
        NavigationStack {
            ZStack {
                CompanionAtmosphere()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        // 01: SkyDive
                        CompanionSectionLabel(index: "01", title: "Bunny SkyDive · 30k ft → 0 ft")
                        CompanionGlassCard(intensity: store.glassIntensity) {
                            VStack(alignment: .leading, spacing: 10) {
                                HStack(spacing: 8) {
                                    TextField("Deep-dive topic…", text: $diveTopic)
                                        .padding(10)
                                        .background(CompanionPalette.field.opacity(0.9))
                                        .foregroundStyle(CompanionPalette.text)
                                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
                                    Button("Dive") {
                                        let t = diveTopic.trimmingCharacters(in: .whitespaces)
                                        diveTopic = ""
                                        Task { await store.launchSkyDive(topic: t) }
                                    }
                                    .buttonStyle(CompanionGlassPrimaryButtonStyle())
                                    .disabled(diveTopic.trimmingCharacters(in: .whitespaces).isEmpty)
                                }

                                ForEach(Array(store.skyDiveDives.prefix(5).enumerated()), id: \.offset) { _, d in
                                    let id = (d["id"] as? String) ?? ""
                                    let status = (d["status"] as? String) ?? ""
                                    let alt = (d["altitude"] as? Int) ?? 30000
                                    HStack(spacing: 8) {
                                        if status == "running" {
                                            CompanionThinkingOrb(mode: .searching, size: 20)
                                        }
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text((d["topic"] as? String) ?? id)
                                                .font(.subheadline.weight(.semibold))
                                                .foregroundStyle(CompanionPalette.text)
                                            Text("\(alt) ft · \(status.uppercased()) · \((d["completedTracks"] as? Int) ?? 0)/\((d["trackCount"] as? Int) ?? 0) tracks")
                                                .font(.caption2.monospaced())
                                                .foregroundStyle(CompanionPalette.muted)
                                        }
                                        Spacer()
                                        if status == "running" {
                                            Button("Abort") { Task { await store.cancelSkyDive(id) } }
                                                .font(.caption.weight(.semibold))
                                                .foregroundStyle(CompanionPalette.negative)
                                        }
                                    }
                                    .padding(10)
                                    .background(CompanionPalette.field.opacity(0.65))
                                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                            }
                        }

                        // 02: Personal Agents
                        CompanionSectionLabel(index: "02", title: "Personal Agents")
                        LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                            ForEach(Array(store.personalAgents.enumerated()), id: \.offset) { idx, slot in
                                let pres = (slot["presentation"] as? [String: Any]) ?? [:]
                                let lbl = (pres["label"] as? String) ?? "Agent \(idx + 1)"
                                let st = (pres["state"] as? String) ?? "idle"
                                let active = !["idle", "unassigned", "unknown", "completed", "failed"].contains(st.lowercased())
                                CompanionGlassCard(intensity: store.glassIntensity, cornerRadius: 14, padding: 12) {
                                    VStack(alignment: .leading, spacing: 6) {
                                        HStack {
                                            Text(lbl)
                                                .font(.subheadline.weight(.semibold))
                                                .foregroundStyle(CompanionPalette.text)
                                                .lineLimit(1)
                                            Spacer()
                                            if active {
                                                CompanionThinkingOrb(mode: .working, size: 20)
                                            }
                                        }
                                        CompanionStatusPill(text: st.uppercased(), color: active ? CompanionPalette.glow : CompanionPalette.muted)
                                    }
                                }
                            }
                        }

                        // 03: Missions
                        CompanionSectionLabel(index: "03", title: "Missions (\(store.missions.count))")
                        CompanionGlassCard(intensity: store.glassIntensity) {
                            VStack(alignment: .leading, spacing: 8) {
                                if store.missions.isEmpty {
                                    Text("No active missions on your workstation.")
                                        .font(.caption)
                                        .foregroundStyle(CompanionPalette.muted)
                                }
                                ForEach(Array(store.missions.enumerated()), id: \.offset) { _, m in
                                    let id = (m["id"] as? String) ?? ""
                                    let title = (m["title"] as? String) ?? (m["objective"] as? String) ?? id
                                    let st = (m["state"] as? String) ?? ""
                                    HStack {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(CompanionPalette.text)
                                            Text(st.uppercased()).font(.caption2.monospaced()).foregroundStyle(CompanionPalette.muted)
                                        }
                                        Spacer()
                                        if ["running", "planning", "waiting_for_approval"].contains(st) {
                                            Button("Stop") { Task { await store.stopItem(kind: "mission", id: id) } }
                                                .font(.caption.weight(.semibold))
                                                .foregroundStyle(CompanionPalette.negative)
                                        }
                                    }
                                    .padding(10)
                                    .background(CompanionPalette.field.opacity(0.6))
                                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                            }
                        }

                        // 04: Connected Tasks
                        CompanionSectionLabel(index: "04", title: "Connected Tasks (\(store.persistentTasks.count))")
                        CompanionGlassCard(intensity: store.glassIntensity) {
                            VStack(alignment: .leading, spacing: 8) {
                                if store.persistentTasks.isEmpty {
                                    Text("No background connected tasks.")
                                        .font(.caption)
                                        .foregroundStyle(CompanionPalette.muted)
                                }
                                ForEach(Array(store.persistentTasks.enumerated()), id: \.offset) { _, pt in
                                    let id = (pt["id"] as? String) ?? ""
                                    let title = (pt["title"] as? String) ?? id
                                    let st = (pt["state"] as? String) ?? ""
                                    HStack {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(CompanionPalette.text)
                                            Text(st).font(.caption2.monospaced()).foregroundStyle(CompanionPalette.muted)
                                        }
                                        Spacer()
                                        if ["RUNNING", "AWAITING_APPROVAL"].contains(st) {
                                            Button("Cancel") { Task { await store.stopItem(kind: "ptask", id: id) } }
                                                .font(.caption.weight(.semibold))
                                                .foregroundStyle(CompanionPalette.negative)
                                        }
                                    }
                                    .padding(10)
                                    .background(CompanionPalette.field.opacity(0.6))
                                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                            }
                        }
                    }
                    .padding(16)
                }
            }
            .navigationTitle("Tasks & Agents")
        }
    }
}

// MARK: - Approvals Tab

struct CompanionApprovalsTab: View {
    @ObservedObject var store: CompanionStore

    var body: some View {
        NavigationStack {
            ZStack {
                CompanionAtmosphere()
                VStack(spacing: 18) {
                    CompanionGlassCard(
                        intensity: store.glassIntensity,
                        cornerRadius: 20,
                        padding: 22,
                        accent: store.pendingApprovalCount > 0 ? CompanionPalette.warning : CompanionPalette.positive
                    ) {
                        VStack(spacing: 14) {
                            Image(systemName: store.pendingApprovalCount > 0 ? "exclamationmark.shield.fill" : "checkmark.shield.fill")
                                .font(.system(size: 46))
                                .foregroundStyle(store.pendingApprovalCount > 0 ? CompanionPalette.warning : CompanionPalette.positive)

                            Text(store.pendingApprovalCount > 0
                                 ? "\(store.pendingApprovalCount) Approval(s) Waiting on Desktop"
                                 : "No Pending Approvals")
                                .font(.title3.weight(.semibold))
                                .foregroundStyle(CompanionPalette.text)
                                .multilineTextAlignment(.center)

                            Text("By design, consequential approvals, file edits, and tool permissions stay on your desktop workstation and cannot be approved remotely from a paired phone.")
                                .font(.subheadline)
                                .foregroundStyle(CompanionPalette.muted)
                                .multilineTextAlignment(.center)

                            CompanionStatusPill(
                                text: "DESKTOP AUTHORITY ONLY",
                                color: store.pendingApprovalCount > 0 ? CompanionPalette.warning : CompanionPalette.positive,
                                showDot: true
                            )
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .padding(18)
                    Spacer()
                }
                .padding(.top, 20)
            }
            .navigationTitle("Approvals")
        }
    }
}

// MARK: - SkyDrive Tab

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
            ZStack {
                CompanionAtmosphere()
                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        CompanionGlassCard(intensity: store.glassIntensity) {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    CompanionSectionLabel(index: "01", title: "Private Vault Sync")
                                    Spacer()
                                    CompanionStatusPill(text: "SYNC \(cursor.prefix(8))", color: CompanionPalette.positive)
                                }
                                Text("Bunny SkyDrive")
                                    .font(.headline)
                                    .foregroundStyle(CompanionPalette.text)
                                Text("\(files) files · \(folders) folders · \(trash) trash")
                                    .font(.caption.monospaced())
                                    .foregroundStyle(CompanionPalette.muted)
                            }
                        }

                        HStack(spacing: 8) {
                            TextField("Search SkyDrive…", text: $searchQuery)
                                .padding(10)
                                .background(CompanionPalette.field.opacity(0.9))
                                .foregroundStyle(CompanionPalette.text)
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
                                .onSubmit { Task { await store.searchSkyDrive(searchQuery) } }
                            Button("Search") { Task { await store.searchSkyDrive(searchQuery) } }
                                .buttonStyle(CompanionGlassSecondaryButtonStyle())
                        }

                        HStack(spacing: 8) {
                            TextField("New folder or note.md…", text: $newName)
                                .padding(10)
                                .background(CompanionPalette.field.opacity(0.9))
                                .foregroundStyle(CompanionPalette.text)
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
                            Button("+ Folder") {
                                let n = newName.trimmingCharacters(in: .whitespaces)
                                newName = ""
                                Task { await store.createSkyDriveFolder(n) }
                            }
                            .buttonStyle(CompanionGlassSecondaryButtonStyle())
                            Button("+ Note") {
                                var n = newName.trimmingCharacters(in: .whitespaces)
                                guard !n.isEmpty else { return }
                                if !n.contains(".") { n += ".md" }
                                let target = store.skyDrivePath.isEmpty ? n : "\(store.skyDrivePath)/\(n)"
                                newName = ""
                                Task { await store.saveSkyDriveFile(path: target, content: "# \(n)\n\n") }
                            }
                            .buttonStyle(CompanionGlassPrimaryButtonStyle())
                        }

                        HStack {
                            if !store.skyDrivePath.isEmpty && !store.skyDriveShowTrash {
                                Button("↑ Up") {
                                    let parent = store.skyDrivePath.split(separator: "/").dropLast().joined(separator: "/")
                                    Task { await store.loadSkyDrive(path: parent) }
                                }
                                .buttonStyle(CompanionGlassSecondaryButtonStyle())
                            }
                            Text(store.skyDriveShowTrash ? "Trash (\(store.skyDriveTrash.count))" : "/\(store.skyDrivePath)")
                                .font(.subheadline.monospaced().bold())
                                .foregroundStyle(CompanionPalette.text)
                            Spacer()
                            Button(store.skyDriveShowTrash ? "Browse" : "Trash (\(trash))") {
                                store.skyDriveShowTrash.toggle()
                                Task { await store.loadSkyDrive() }
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(CompanionPalette.glow)
                        }

                        if store.skyDriveShowTrash {
                            ForEach(Array(store.skyDriveTrash.enumerated()), id: \.offset) { _, item in
                                let tid = (item["id"] as? String) ?? ""
                                CompanionGlassCard(intensity: store.glassIntensity, cornerRadius: 12, padding: 11) {
                                    HStack {
                                        Text((item["originalPath"] as? String) ?? tid)
                                            .font(.subheadline)
                                            .foregroundStyle(CompanionPalette.text)
                                        Spacer()
                                        Button("Restore") { Task { await store.restoreSkyDriveTrash(tid) } }
                                            .buttonStyle(CompanionGlassPrimaryButtonStyle())
                                    }
                                }
                            }
                        } else {
                            ForEach(Array(store.skyDriveEntries.enumerated()), id: \.offset) { _, entry in
                                let ep = (entry["path"] as? String) ?? ""
                                let isDir = (entry["kind"] as? String) == "folder"
                                Button {
                                    if isDir { Task { await store.loadSkyDrive(path: ep) } }
                                    else { Task { await store.openSkyDriveFile(ep) } }
                                } label: {
                                    CompanionGlassCard(intensity: store.glassIntensity, cornerRadius: 13, padding: 11) {
                                        HStack(spacing: 10) {
                                            Image(systemName: isDir ? "folder.fill" : "doc.text.fill")
                                                .foregroundStyle(isDir ? CompanionPalette.glow : CompanionPalette.text)
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text((entry["name"] as? String) ?? ep)
                                                    .font(.subheadline.weight(.semibold))
                                                    .foregroundStyle(CompanionPalette.text)
                                                Text(isDir ? "FOLDER" : "\((entry["size"] as? Int) ?? 0) B")
                                                    .font(.caption2.monospaced())
                                                    .foregroundStyle(CompanionPalette.muted)
                                            }
                                            Spacer()
                                            Image(systemName: "chevron.right")
                                                .font(.caption)
                                                .foregroundStyle(CompanionPalette.subtle)
                                        }
                                    }
                                }
                                .buttonStyle(.plain)
                            }
                        }

                        if !store.skyDriveSelectedPath.isEmpty {
                            CompanionGlassCard(intensity: store.glassIntensity) {
                                VStack(alignment: .leading, spacing: 10) {
                                    HStack {
                                        Text("/\(store.skyDriveSelectedPath)")
                                            .font(.subheadline.monospaced().bold())
                                            .foregroundStyle(CompanionPalette.text)
                                        Spacer()
                                        Button("Save") {
                                            Task { await store.saveSkyDriveFile(path: store.skyDriveSelectedPath, content: store.skyDriveFileContent, expectedSha256: store.skyDriveFileSha256) }
                                        }
                                        .buttonStyle(CompanionGlassPrimaryButtonStyle())
                                        Button("Trash") {
                                            Task { await store.deleteSkyDriveFile(store.skyDriveSelectedPath) }
                                        }
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(CompanionPalette.negative)
                                    }
                                    TextEditor(text: $store.skyDriveFileContent)
                                        .font(.caption.monospaced())
                                        .scrollContentBackground(.hidden)
                                        .foregroundStyle(CompanionPalette.text)
                                        .frame(minHeight: 160)
                                        .padding(8)
                                        .background(CompanionPalette.field.opacity(0.92))
                                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                            }
                        }
                    }
                    .padding(16)
                }
            }
            .navigationTitle("SkyDrive")
            .refreshable { await store.loadSkyDrive() }
            .task { await store.loadSkyDrive() }
        }
    }
}

// MARK: - Voice Tab

struct CompanionVoiceTab: View {
    @ObservedObject var store: CompanionStore
    @State private var prompt = ""

    var body: some View {
        NavigationStack {
            ZStack {
                CompanionAtmosphere()
                VStack(alignment: .leading, spacing: 14) {
                    let open = (store.voiceState["open"] as? Bool) ?? false
                    let st = (store.voiceState["state"] as? String) ?? "CLOSED"
                    CompanionGlassCard(intensity: store.glassIntensity) {
                        HStack {
                            Text("Workstation Voice: \(open ? st : "CLOSED")")
                                .font(.headline.monospaced())
                                .foregroundStyle(CompanionPalette.text)
                            Spacer()
                            if open {
                                CompanionThinkingOrb(mode: .working, size: 20)
                            }
                        }
                    }
                    if let ans = store.voiceState["answer"] as? String, !ans.isEmpty {
                        CompanionGlassCard(intensity: store.glassIntensity) {
                            Text(ans).foregroundStyle(CompanionPalette.text)
                        }
                    }
                    HStack {
                        TextField("Ask workstation voice…", text: $prompt)
                            .padding(10)
                            .background(CompanionPalette.field.opacity(0.9))
                            .foregroundStyle(CompanionPalette.text)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        Button("Ask") {
                            let t = prompt
                            prompt = ""
                            Task { await store.sendVoiceText(t) }
                        }
                        .buttonStyle(CompanionGlassPrimaryButtonStyle())
                        .disabled(prompt.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                    Spacer()
                }
                .padding(16)
            }
            .navigationTitle("Voice")
        }
    }
}

// MARK: - Settings Tab

struct CompanionSettingsTab: View {
    @ObservedObject var store: CompanionStore
    @State private var confirmUnpair = false

    var body: some View {
        NavigationStack {
            ZStack {
                CompanionAtmosphere()
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        CompanionSectionLabel(index: "01", title: "Connection & Live Sync")
                        CompanionGlassCard(intensity: store.glassIntensity) {
                            VStack(spacing: 10) {
                                settingsRow("Transport", value: store.transportMode)
                                settingsRow("Latency", value: store.lastLatencyMs.map { "\($0) ms" } ?? "—")
                                settingsRow("Last Synced", value: store.lastSyncAt.map { $0.formatted(date: .omitted, time: .standard) } ?? "—")
                                Button {
                                    Task { await store.syncNow() }
                                } label: {
                                    Label("Test & Sync Now", systemImage: "arrow.triangle.2.circlepath")
                                        .frame(maxWidth: .infinity)
                                }
                                .buttonStyle(CompanionGlassSecondaryButtonStyle())
                                .padding(.top, 4)
                            }
                        }

                        CompanionSectionLabel(index: "02", title: "Pinned Workstation")
                        CompanionGlassCard(intensity: store.glassIntensity) {
                            VStack(spacing: 10) {
                                settingsRow("Origin", value: store.session?.origin ?? "—")
                                settingsRow("Host ID", value: String((store.session?.hostId ?? "—").prefix(12)))
                                settingsRow("Epoch", value: String(store.hostEpoch.prefix(12)))
                            }
                        }

                        CompanionSectionLabel(index: "03", title: "Liquid Glass Surface")
                        CompanionGlassCard(intensity: store.glassIntensity) {
                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    Text("Glass Intensity")
                                        .font(.subheadline.weight(.medium))
                                        .foregroundStyle(CompanionPalette.text)
                                    Spacer()
                                    Text("\(Int(store.glassIntensity * 100))%")
                                        .font(.caption.monospaced().bold())
                                        .foregroundStyle(CompanionPalette.glow)
                                }
                                Slider(value: $store.glassIntensity, in: 0.35...1.0)
                                    .tint(CompanionPalette.glow)
                            }
                        }

                        CompanionSectionLabel(index: "04", title: "Security")
                        CompanionGlassCard(intensity: store.glassIntensity, accent: CompanionPalette.negative) {
                            Button(role: .destructive) {
                                confirmUnpair = true
                            } label: {
                                Label("Unpair & Erase Keychain", systemImage: "key.slash.fill")
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(CompanionPalette.negative)
                                    .frame(maxWidth: .infinity)
                            }
                            .disabled(store.isUnpairing)
                        }
                    }
                    .padding(16)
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
            .alert("Revocation not confirmed", isPresented: Binding(
                get: { store.unpairProblem != nil },
                set: { if !$0 { store.unpairProblem = nil } }
            )) {
                Button("Try Again") {
                    Task {
                        // Lets this alert close first: a failure at once would ask for the next one too early.
                        try? await Task.sleep(nanoseconds: 500_000_000)
                        await store.unpairAndErase()
                    }
                }
                Button("Erase Here Only", role: .destructive) { store.forgetHere() }
                Button("Keep Pairing", role: .cancel) {}
            } message: {
                Text("\(store.unpairProblem ?? "") If you erase it here only, also revoke this device on your workstation.")
            }
        }
    }

    private func settingsRow(_ label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(CompanionPalette.muted)
            Spacer()
            Text(value)
                .font(.caption.monospaced())
                .foregroundStyle(CompanionPalette.text)
                .lineLimit(1)
        }
    }
}
