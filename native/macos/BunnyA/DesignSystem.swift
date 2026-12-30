import AppKit
import QuartzCore
import SwiftUI

// MARK: - Bunny-A macOS Liquid Glass Design System (CLT-Safe — ZERO @State or Swift Macros)

enum BeautifulShadowLevel {
    case sm
    case md
    case lg
    case none
}

struct BeautifulShadowModifier: ViewModifier {
    let level: BeautifulShadowLevel
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast

    private var highContrast: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
    }

    @ViewBuilder
    func body(content: Content) -> some View {
        if highContrast || contrast == .increased || level == .none {
            content
        } else if scheme == .light {
            content.shadow(color: Color.black.opacity(0.09), radius: level == .sm ? 3 : 10, x: 0, y: 3)
        } else {
            switch level {
            case .sm:
                content
                    .shadow(color: Color.black.opacity(0.28), radius: 3, x: 0, y: 1.5)
                    .shadow(color: Color.black.opacity(0.22), radius: 8, x: 0, y: 4)
            case .md:
                content
                    .shadow(color: Color.black.opacity(0.22), radius: 2, x: 0, y: 1)
                    .shadow(color: Color.black.opacity(0.28), radius: 10, x: 0, y: 6)
                    .shadow(color: Color.black.opacity(0.32), radius: 24, x: 0, y: 14)
            case .lg:
                content
                    .shadow(color: Color.black.opacity(0.26), radius: 4, x: 0, y: 2)
                    .shadow(color: Color.black.opacity(0.32), radius: 16, x: 0, y: 10)
                    .shadow(color: Color.black.opacity(0.42), radius: 36, x: 0, y: 22)
            case .none:
                content
            }
        }
    }
}

extension View {
    func beautifulShadow(_ level: BeautifulShadowLevel) -> some View {
        modifier(BeautifulShadowModifier(level: level))
    }
}

// MARK: - Accessibility-Aware NSVisualEffectView Surface

struct VisualEffectSurface: NSViewRepresentable {
    var material: NSVisualEffectView.Material = .hudWindow
    var blendingMode: NSVisualEffectView.BlendingMode = .behindWindow
    var state: NSVisualEffectView.State = .active

    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.material = material
        view.blendingMode = blendingMode
        view.state = state
        view.wantsLayer = true
        updateTransparency(view)
        return view
    }

    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {
        nsView.material = material
        nsView.blendingMode = blendingMode
        nsView.state = state
        updateTransparency(nsView)
    }

    private func updateTransparency(_ view: NSVisualEffectView) {
        let reduced = NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
            || NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        view.isHidden = reduced
    }
}

// MARK: - Pointer-Driven Gradient Border Flashlight (Pure AppKit, Zero SwiftUI Re-renders)

final class FlashlightTrackingNSView: NSView {
    var cornerRadius: CGFloat = 14 {
        didSet { updateGeometry() }
    }
    var tintColor: NSColor = NSColor(calibratedRed: 0.49, green: 0.61, blue: 1.0, alpha: 1.0) {
        didSet { updateColors() }
    }

    private let surfaceLight = CAGradientLayer()
    private let rimLight = CAGradientLayer()
    private let rimMask = CAShapeLayer()
    private var tracking: NSTrackingArea?
    private let lightRadius: CGFloat = 190

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        setupLayers()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        setupLayers()
    }

    private var disabledByAccessibility: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
            || NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
            || NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
    }

    private func setupLayers() {
        wantsLayer = true
        layer?.masksToBounds = true

        surfaceLight.type = .radial
        surfaceLight.opacity = 0
        surfaceLight.startPoint = CGPoint(x: 0.5, y: 0.5)
        surfaceLight.endPoint = CGPoint(x: 1.0, y: 1.0)

        rimLight.type = .radial
        rimLight.opacity = 0
        rimLight.startPoint = CGPoint(x: 0.5, y: 0.5)
        rimLight.endPoint = CGPoint(x: 1.0, y: 1.0)

        rimMask.fillColor = nil
        rimMask.strokeColor = NSColor.white.cgColor
        rimMask.lineWidth = 2.0
        rimLight.mask = rimMask

        layer?.addSublayer(surfaceLight)
        layer?.addSublayer(rimLight)
        updateColors()
        updateGeometry()
    }

    private func updateColors() {
        surfaceLight.colors = [
            tintColor.withAlphaComponent(0.085).cgColor,
            tintColor.withAlphaComponent(0.025).cgColor,
            NSColor.clear.cgColor,
        ]
        surfaceLight.locations = [0.0, 0.45, 1.0]

        rimLight.colors = [
            tintColor.withAlphaComponent(0.72).cgColor,
            tintColor.withAlphaComponent(0.20).cgColor,
            NSColor.clear.cgColor,
        ]
        rimLight.locations = [0.0, 0.42, 1.0]
    }

    private func updateGeometry() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer?.cornerRadius = cornerRadius
        surfaceLight.frame = bounds
        rimLight.frame = bounds
        rimMask.frame = bounds
        let insetBounds = bounds.insetBy(dx: 0.5, dy: 0.5)
        if insetBounds.width > 0 && insetBounds.height > 0 {
            rimMask.path = CGPath(
                roundedRect: insetBounds,
                cornerWidth: max(0, cornerRadius - 0.5),
                cornerHeight: max(0, cornerRadius - 0.5),
                transform: nil
            )
        }
        CATransaction.commit()
    }

    override func layout() {
        super.layout()
        updateGeometry()
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        return nil
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let existing = tracking {
            removeTrackingArea(existing)
        }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        tracking = area
    }

    override func mouseMoved(with event: NSEvent) {
        guard !disabledByAccessibility else {
            hideLight()
            return
        }
        let pt = convert(event.locationInWindow, from: nil)
        let w = max(1, bounds.width)
        let h = max(1, bounds.height)
        let nx = pt.x / w
        let ny = isFlipped ? (pt.y / h) : (pt.y / h)
        let rx = lightRadius / w
        let ry = lightRadius / h

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        let center = CGPoint(x: nx, y: ny)
        let edge = CGPoint(x: nx + rx, y: ny + ry)
        surfaceLight.startPoint = center
        surfaceLight.endPoint = edge
        rimLight.startPoint = center
        rimLight.endPoint = edge
        CATransaction.commit()

        CATransaction.begin()
        CATransaction.setAnimationDuration(0.18)
        surfaceLight.opacity = 1.0
        rimLight.opacity = 1.0
        CATransaction.commit()
    }

    override func mouseExited(with event: NSEvent) {
        hideLight()
    }

    private func hideLight() {
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.24)
        surfaceLight.opacity = 0.0
        rimLight.opacity = 0.0
        CATransaction.commit()
    }
}

struct PointerFlashlightView: NSViewRepresentable {
    var cornerRadius: CGFloat = 14
    var tintColor: Color = BunnyPalette.glow

    func makeNSView(context: Context) -> FlashlightTrackingNSView {
        let view = FlashlightTrackingNSView()
        view.cornerRadius = cornerRadius
        view.tintColor = NSColor(tintColor)
        return view
    }

    func updateNSView(_ nsView: FlashlightTrackingNSView, context: Context) {
        nsView.cornerRadius = cornerRadius
        nsView.tintColor = NSColor(tintColor)
    }
}

// MARK: - Orbit workspace
struct AtmosphericWorkspaceBackdrop: View {
    var body: some View {
        ZStack {
            BunnyPalette.bg
            if !NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast {
                RadialGradient(colors: [Color(hex: "#1A2540", light: "#E3E8F1")!, .clear],
                               center: UnitPoint(x: 0.43, y: 0), startRadius: 0, endRadius: 620)
            }
        }
        .allowsHitTesting(false)
    }
}

// MARK: - Semantic Thinking Orb (Monochrome 6-Mode Canvas, CLT-Safe Zero @State)

enum BunnyOrbState {
    case working
    case searching
    case solving
    case listening
    case composing
    case shaping
}

enum BunnyOrbSize: CGFloat {
    case compact20 = 20
    case hero64 = 64
}

private struct WorkspaceMotionKey: EnvironmentKey {
    static let defaultValue = false
}
extension EnvironmentValues {
    var workspaceMotionOff: Bool {
        get { self[WorkspaceMotionKey.self] }
        set { self[WorkspaceMotionKey.self] = newValue }
    }
}

struct ThinkingOrbView: View {
    @Environment(\.workspaceMotionOff) private var motionOff
    let state: BunnyOrbState
    var size: BunnyOrbSize = .compact20
    var paused: Bool = false

    private var isStatic: Bool {
        paused || motionOff || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    var body: some View {
        let px = size.rawValue
        Group {
            if isStatic {
                orbCanvas(time: 1.25)
            } else {
                TimelineView(.periodic(from: .now, by: 1.0 / 30.0)) { context in
                    orbCanvas(time: context.date.timeIntervalSinceReferenceDate)
                }
            }
        }
        .frame(width: px, height: px)
        .accessibilityHidden(true)
    }

    private func orbCanvas(time rawT: Double) -> some View {
        let px = size.rawValue
        let compact = size == .compact20
        return Canvas { ctx, canvasSize in
            let cx = canvasSize.width / 2
            let cy = canvasSize.height / 2
            let radius = px * 0.36
            let ink = Color(red: 238/255, green: 241/255, blue: 250/255)

            switch state {
            case .working:
                let n = compact ? 7 : 14
                let baseR: CGFloat = compact ? 1.45 : 2.35
                let t = rawT * (compact ? 1.05 : 0.95)
                for i in 0..<n {
                    let ring: CGFloat = i % 2 == 0 ? 1.0 : 0.62
                    let tilt: Double = i % 2 == 0 ? 0.55 : -0.68
                    let angle = (Double(i) / Double(n)) * .pi * 2 + t * (i % 2 == 0 ? 1.55 : -2.05)
                    let x0 = CGFloat(cos(angle)) * radius * ring
                    let y0 = CGFloat(sin(angle)) * radius * ring * 0.46
                    let x = cx + x0 * CGFloat(cos(tilt)) - y0 * CGFloat(sin(tilt))
                    let y = cy + x0 * CGFloat(sin(tilt)) + y0 * CGFloat(cos(tilt))
                    let depth = (sin(angle) + 1) * 0.5
                    let r = baseR * CGFloat(0.72 + depth * 0.42)
                    ctx.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)), with: .color(ink.opacity(0.28 + depth * 0.68)))
                }

            case .searching:
                let n = compact ? 10 : 24
                let baseR: CGFloat = compact ? 1.25 : 1.9
                let t = rawT * (compact ? 0.9 : 0.8)
                let golden = Double.pi * (3 - sqrt(5.0))
                for i in 0..<n {
                    let yNorm = 1.0 - (Double(i) / Double(max(1, n - 1))) * 2.0
                    let sliceR = sqrt(max(0.0, 1.0 - yNorm * yNorm))
                    let theta = golden * Double(i) + t * 1.4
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
                let t = rawT * 0.82
                let step = (radius * 1.45) / CGFloat(grid - 1)
                let start = -step * CGFloat(grid - 1) / 2
                let cosR = CGFloat(cos(t * 0.85))
                let sinR = CGFloat(sin(t * 0.85))
                let squash = CGFloat(0.82 + 0.12 * sin(t * 1.1))
                for gx in 0..<grid {
                    for gy in 0..<grid {
                        let lx = start + CGFloat(gx) * step
                        let ly = start + CGFloat(gy) * step
                        let pulse = 0.5 + 0.5 * sin(Double(gx) * 0.7 + Double(gy) * 0.9 + t * 2.1)
                        let rx = lx * cosR - ly * sinR
                        let ry = (lx * sinR + ly * cosR) * squash
                        let r = baseR * CGFloat(0.7 + pulse * 0.38)
                        ctx.fill(Path(ellipseIn: CGRect(x: cx + rx - r, y: cy + ry - r, width: r * 2, height: r * 2)), with: .color(ink.opacity(0.26 + pulse * 0.7)))
                    }
                }

            case .listening:
                let n = compact ? 5 : 9
                let baseR: CGFloat = compact ? 1.5 : 2.5
                let t = rawT * (compact ? 1.25 : 1.15)
                let span = radius * 1.85
                for i in 0..<n {
                    let u = n == 1 ? 0.5 : Double(i) / Double(n - 1)
                    let env = sin(u * .pi)
                    let amp = sin(t * 3.4 - u * .pi * 2.2) * Double(radius) * 0.52 * (0.35 + 0.65 * env)
                    let x = cx - span / 2 + CGFloat(u) * span
                    let y = cy + CGFloat(amp)
                    let r = baseR * CGFloat(0.75 + env * 0.35)
                    ctx.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)), with: .color(ink.opacity(0.34 + env * 0.62)))
                }

            case .composing:
                let n = compact ? 8 : 16
                let baseR: CGFloat = compact ? 1.35 : 2.15
                let t = rawT * 0.98
                for i in 0..<n {
                    let a = (Double(i) / Double(n)) * .pi * 2 + t * 1.65
                    let x = cx + CGFloat(sin(a)) * radius
                    let y = cy + CGFloat(sin(a * 2)) * radius * 0.5
                    let depth = (cos(a) + 1) * 0.5
                    let r = baseR * CGFloat(0.7 + depth * 0.44)
                    ctx.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)), with: .color(ink.opacity(0.24 + depth * 0.72)))
                }

            case .shaping:
                let n = compact ? 8 : 18
                let baseR: CGFloat = compact ? 1.4 : 2.1
                let t = rawT * 0.92
                let mix = 0.5 + 0.5 * sin(t * 1.3)
                for i in 0..<n {
                    let a = (Double(i) / Double(n)) * .pi * 2 + t * 0.7
                    let petal = 1.0 + 0.28 * cos(3 * a - t * 1.6) * mix
                    let dist = radius * CGFloat(0.74 + 0.26 * petal)
                    let x = cx + CGFloat(cos(a)) * dist
                    let y = cy + CGFloat(sin(a)) * dist
                    let alpha = 0.32 + 0.62 * (0.5 + 0.5 * sin(a * 2 + t * 2.0))
                    let r = baseR * CGFloat(0.76 + 0.36 * mix)
                    ctx.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)), with: .color(ink.opacity(alpha)))
                }
            }
        }
    }
}

// MARK: - Liquid Glass Card Container

struct GlassCard<Content: View>: View {
    let cornerRadius: CGFloat
    let padding: CGFloat
    let elevation: BeautifulShadowLevel
    let interactive: Bool
    let accentTint: Color?
    let content: Content

    private var highContrast: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
    }

    private var reduceTransparency: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency
    }

    init(
        cornerRadius: CGFloat = 14,
        padding: CGFloat = 14,
        elevation: BeautifulShadowLevel = .md,
        interactive: Bool = false,
        accentTint: Color? = nil,
        @ViewBuilder content: () -> Content
    ) {
        self.cornerRadius = cornerRadius
        self.padding = padding
        self.elevation = elevation
        self.interactive = interactive
        self.accentTint = accentTint
        self.content = content()
    }

    var body: some View {
        let rimColor = accentTint ?? BunnyPalette.glow
        content
            .padding(padding)
            .background(
                ZStack {
                    if highContrast {
                        BunnyPalette.sidebar
                    } else if reduceTransparency {
                        BunnyPalette.elevated
                    } else {
                        LinearGradient(colors: [BunnyPalette.elevated, BunnyPalette.elevated],
                                       startPoint: .topLeading, endPoint: .bottomTrailing)
                        if let tint = accentTint {
                            tint.opacity(0.05)
                        }
                        LinearGradient(
                            colors: [Color.white.opacity(0.022), Color.clear],
                            startPoint: .top,
                            endPoint: UnitPoint(x: 0.5, y: 0.28)
                        )
                    }
                }
            )
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(
                Group {
                    if interactive && !highContrast && !reduceTransparency {
                        PointerFlashlightView(cornerRadius: cornerRadius, tintColor: rimColor)
                            .allowsHitTesting(false)
                    }
                }
            )
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(
                        highContrast
                            ? AnyShapeStyle(Color.white.opacity(0.65))
                            : AnyShapeStyle(
                                LinearGradient(
                                    colors: [
                                        Color.white.opacity(0.20),
                                        rimColor.opacity(accentTint != nil ? 0.36 : 0.22),
                                        Color.white.opacity(0.05),
                                    ],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            ),
                        lineWidth: highContrast ? 1.5 : 1.0
                    )
                    .allowsHitTesting(false)
            )
            .beautifulShadow(elevation)
    }
}

// MARK: - Recessed Optical Well

struct InsetGlassWellModifier: ViewModifier {
    var cornerRadius: CGFloat = 10

    func body(content: Content) -> some View {
        content
            .background(BunnyPalette.field.opacity(0.85))
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(
                        LinearGradient(
                            colors: [
                                Color.black.opacity(0.45),
                                BunnyPalette.border,
                                Color.white.opacity(0.06),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        ),
                        lineWidth: 1
                    )
                    .allowsHitTesting(false)
            )
    }
}

extension View {
    func insetGlassWell(cornerRadius: CGFloat = 10) -> some View {
        modifier(InsetGlassWellModifier(cornerRadius: cornerRadius))
    }
}

// MARK: - Tactile Button Styles (Zero @State)

struct GlassPillButtonStyle: ButtonStyle {
    var tint: Color? = nil
    var active: Bool = false

    private var reduceMotion: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    func makeBody(configuration: Configuration) -> some View {
        let baseTint = tint ?? BunnyPalette.glow
        configuration.label
            .foregroundColor(active ? BunnyPalette.bg : BunnyPalette.muted)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(
                Capsule()
                    .fill(
                        active
                            ? baseTint.opacity(configuration.isPressed ? 0.95 : 0.80)
                            : BunnyPalette.sidebar.opacity(configuration.isPressed ? 0.95 : 0.72)
                    )
            )
            .overlay(
                Capsule()
                    .strokeBorder(
                        active
                            ? baseTint.opacity(0.95)
                            : Color.white.opacity(0.12),
                        lineWidth: 1
                    )
            )
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1.0)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

struct GlassPrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    var tint: Color = BunnyPalette.action

    private var reduceMotion: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundColor(BunnyPalette.bg)
            .padding(.horizontal, 12)
            .padding(.vertical, 6.5)
            .background(
                ZStack {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(tint.opacity(configuration.isPressed ? 0.88 : 1.0))
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: [Color.white.opacity(0.22), Color.clear],
                                startPoint: .top,
                                endPoint: UnitPoint(x: 0.5, y: 0.6)
                            )
                        )
                }
            )
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(
                        LinearGradient(
                            colors: [Color.white.opacity(0.32), Color.clear],
                            startPoint: .top,
                            endPoint: .bottom
                        ),
                        lineWidth: 1
                    )
            )
            .beautifulShadow(.sm)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.975 : 1.0)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
            .opacity(isEnabled ? 1 : 0.48)
    }
}

// MARK: - Unified Status Badge, Segmented Field Menu, Glass Inputs & Instrument Controls

struct GlassSecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    var tint: Color = BunnyPalette.glow

    private var reduceMotion: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .medium))
            .foregroundColor(BunnyPalette.text)
            .padding(.horizontal, 12)
            .padding(.vertical, 6.5)
            .background(
                ZStack {
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: [
                                    BunnyPalette.elevated.opacity(configuration.isPressed ? 0.96 : 0.76),
                                    BunnyPalette.sidebar.opacity(configuration.isPressed ? 0.98 : 0.84),
                                ],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: [Color.white.opacity(0.11), Color.clear],
                                startPoint: .top,
                                endPoint: UnitPoint(x: 0.5, y: 0.48)
                            )
                        )
                }
            )
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .strokeBorder(
                        LinearGradient(
                            colors: [Color.white.opacity(0.20), tint.opacity(0.26), Color.white.opacity(0.06)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        lineWidth: 1
                    )
            )
            .beautifulShadow(.sm)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.975 : 1.0)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
            .opacity(isEnabled ? 1 : 0.48)
    }
}

struct GlassDangerButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    private var reduceMotion: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 12, weight: .semibold))
            .foregroundColor(BunnyPalette.negative)
            .padding(.horizontal, 12)
            .padding(.vertical, 6.5)
            .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .fill(BunnyPalette.negative.opacity(configuration.isPressed ? 0.28 : 0.16))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .strokeBorder(BunnyPalette.negative.opacity(0.42), lineWidth: 1)
            )
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.975 : 1.0)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
            .opacity(isEnabled ? 1 : 0.48)
    }
}

/// Recessed obsidian optical input well — replaces harsh stock macOS `.roundedBorder` text fields.
struct GlassInputWellModifier: ViewModifier {
    var cornerRadius: CGFloat = 10
    var horizontalPadding: CGFloat = 11
    var verticalPadding: CGFloat = 7.5

    func body(content: Content) -> some View {
        content
            .textFieldStyle(.plain)
            .font(.system(size: 12.5))
            .foregroundColor(BunnyPalette.text)
            .padding(.horizontal, horizontalPadding)
            .padding(.vertical, verticalPadding)
            .background(
                ZStack {
                    BunnyPalette.field.opacity(0.92)
                    LinearGradient(
                        colors: [Color.black.opacity(0.28), Color.clear],
                        startPoint: .top,
                        endPoint: UnitPoint(x: 0.5, y: 0.35)
                    )
                }
            )
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(
                        LinearGradient(
                            colors: [Color.white.opacity(0.14), BunnyPalette.glow.opacity(0.16), Color.white.opacity(0.06)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        ),
                        lineWidth: 1
                    )
            )
    }
}

extension View {
    func glassInputWell(cornerRadius: CGFloat = 10, horizontalPadding: CGFloat = 11, verticalPadding: CGFloat = 7.5) -> some View {
        modifier(GlassInputWellModifier(cornerRadius: cornerRadius, horizontalPadding: horizontalPadding, verticalPadding: verticalPadding))
    }
}

/// Segmented Field Menu (segmented-field-menu skill):
/// Softly raised dark obsidian housing with 3pt inner padding, shared segment height, and pale high-contrast selected plate.
struct SegmentedFieldDock<Option: Hashable>: View {
    let options: [Option]
    @Binding var selection: Option
    let label: (Option) -> String
    var icon: ((Option) -> String)? = nil

    private var reduceMotion: Bool {
        NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    /// Names are never cut off: in a narrow window the segments move together, and at last the row scrolls.
    var body: some View {
        ViewThatFits(in: .horizontal) {
            row(padding: 11).fixedSize(horizontal: true, vertical: false)
            row(padding: 6).fixedSize(horizontal: true, vertical: false)
            ScrollViewReader { reader in
                ScrollView(.horizontal, showsIndicators: false) { row(padding: 8) }
                    .onAppear { reader.scrollTo(selection) }
                    .onChange(of: selection) { _, now in reader.scrollTo(now) }
            }
        }
    }

    private func row(padding: CGFloat) -> some View {
        HStack(spacing: 3) {
            ForEach(options, id: \.self) { opt in
                let selected = selection == opt
                Button {
                    if reduceMotion {
                        selection = opt
                    } else {
                        withAnimation(.easeOut(duration: 0.16)) { selection = opt }
                    }
                } label: {
                    HStack(spacing: 5) {
                        if let ic = icon?(opt) {
                            Image(systemName: ic)
                                .font(.system(size: 10.5, weight: .semibold))
                        }
                        Text(label(opt))
                            .font(.system(size: 11.5, weight: selected ? .semibold : .medium))
                            .lineLimit(1)
                    }
                    .foregroundColor(selected ? BunnyPalette.actionInk : BunnyPalette.muted)
                    .padding(.horizontal, padding)
                    .padding(.vertical, 5.5)
                    .background(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(selected ? BunnyPalette.action : Color.clear)
                    )
                    .shadow(color: selected ? Color.black.opacity(0.28) : Color.clear, radius: 4, x: 0, y: 1.5)
                }
                .buttonStyle(.plain)
                .id(opt)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(3)
        .background(BunnyPalette.field.opacity(0.92))
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(
                    LinearGradient(
                        colors: [Color.white.opacity(0.16), BunnyPalette.glow.opacity(0.18), Color.white.opacity(0.05)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1
                )
        )
    }
}

/// Compact glass toggle chip replacing stock macOS checkboxes for technical capability toggles.
struct GlassCapabilityToggle: View {
    let label: String
    var icon: String = "checkmark"
    @Binding var isOn: Bool

    var body: some View {
        Button {
            isOn.toggle()
        } label: {
            HStack(spacing: 6) {
                Circle()
                    .fill(isOn ? BunnyPalette.positive : BunnyPalette.subtle.opacity(0.45))
                    .frame(width: 6.5, height: 6.5)
                    .shadow(color: isOn ? BunnyPalette.positive.opacity(0.7) : Color.clear, radius: 3)
                Text(label)
                    .font(.system(size: 11, weight: isOn ? .semibold : .regular, design: .monospaced))
                    .foregroundColor(isOn ? BunnyPalette.text : BunnyPalette.muted)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5.5)
            .background(
                Capsule().fill(
                    isOn
                        ? BunnyPalette.positive.opacity(0.14)
                        : BunnyPalette.field.opacity(0.85)
                )
            )
            .overlay(
                Capsule().strokeBorder(
                    isOn ? BunnyPalette.positive.opacity(0.42) : Color.white.opacity(0.11),
                    lineWidth: 1
                )
            )
        }
        .buttonStyle(.plain)
    }
}

/// Precision Altitude Gauge for SkyDive (30k -> 15k -> 5k -> 0 ft Touchdown).
struct SkyDiveAltitudeGauge: View {
    let altitude: Int
    let status: String

    private let levels: [(ft: Int, label: String)] = [
        (30000, "30K HORIZON"),
        (15000, "15K TRACKS"),
        (5000, "5K CANOPY"),
        (0, "0FT TOUCHDOWN"),
    ]

    var body: some View {
        HStack(spacing: 6) {
            ForEach(Array(levels.enumerated()), id: \.offset) { idx, lvl in
                let reached = (status == "completed") || (altitude <= lvl.ft)
                let current = (status == "running") && (altitude == lvl.ft)
                HStack(spacing: 5) {
                    Circle()
                        .fill(current ? BunnyPalette.glow : (reached ? BunnyPalette.positive : BunnyPalette.subtle.opacity(0.4)))
                        .frame(width: 6, height: 6)
                        .shadow(color: current ? BunnyPalette.glow.opacity(0.8) : Color.clear, radius: 4)
                    Text(lvl.label)
                        .font(.system(size: 9.5, weight: current ? .bold : .semibold, design: .monospaced))
                        .foregroundColor(current ? BunnyPalette.text : (reached ? BunnyPalette.positive : BunnyPalette.subtle))
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    Capsule().fill(
                        current ? BunnyPalette.glow.opacity(0.16) : (reached ? BunnyPalette.positive.opacity(0.10) : BunnyPalette.field.opacity(0.7))
                    )
                )
                .overlay(
                    Capsule().strokeBorder(
                        current ? BunnyPalette.glow.opacity(0.45) : (reached ? BunnyPalette.positive.opacity(0.28) : Color.white.opacity(0.08)),
                        lineWidth: 1
                    )
                )
                if idx < levels.count - 1 {
                    Rectangle()
                        .fill(reached ? BunnyPalette.positive.opacity(0.4) : Color.white.opacity(0.10))
                        .frame(height: 1)
                        .frame(maxWidth: 16)
                }
            }
        }
    }
}

/// Eyebrow chapter label with mono index (`01 · WORKSPACE`).
struct GlassChapterHeader: View {
    let index: String
    let eyebrow: String
    let title: String
    var detail: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(index)
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .foregroundColor(BunnyPalette.glow)
                Text("·")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(BunnyPalette.subtle)
                Text(eyebrow.uppercased())
                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    .tracking(0.9)
                    .foregroundColor(BunnyPalette.muted)
            }
            Text(title)
                .font(.system(size: 20, weight: .semibold))
                .tracking(-0.35)
                .foregroundColor(BunnyPalette.text)
            if let d = detail, !d.isEmpty {
                Text(d)
                    .font(.system(size: 11.5))
                    .foregroundColor(BunnyPalette.muted)
            }
        }
    }
}

struct StatusBadgePill: View {
    let text: String
    var color: Color = BunnyPalette.glow
    var showDot: Bool = false

    var body: some View {
        HStack(spacing: 5) {
            if showDot {
                Circle()
                    .fill(color)
                    .frame(width: 6, height: 6)
            }
            Text(text)
                .fixedSize()
                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                .foregroundColor(color)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(color.opacity(0.14))
        .clipShape(Capsule())
        .overlay(
            Capsule()
                .strokeBorder(color.opacity(0.32), lineWidth: 1)
        )
    }
}

struct SectionHeadingBar<Trailing: View>: View {
    let title: String
    var subtitle: String? = nil
    let trailing: Trailing

    init(title: String, subtitle: String? = nil, @ViewBuilder trailing: () -> Trailing = { EmptyView() }) {
        self.title = title
        self.subtitle = subtitle
        self.trailing = trailing()
    }

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 20, weight: .semibold))
                    .tracking(-0.35)
                    .foregroundColor(BunnyPalette.text)
                if let sub = subtitle, !sub.isEmpty {
                    Text(sub)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundColor(BunnyPalette.subtle)
                }
            }
            Spacer()
            trailing
        }
    }
}

/// Keep related controls together when their combined ideal width exceeds the window.
struct AdaptiveToolbar<Leading: View, Trailing: View>: View {
    let spacing: CGFloat
    @ViewBuilder let leading: Leading
    @ViewBuilder let trailing: Trailing

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: spacing) {
                leading.fixedSize(horizontal: true, vertical: false)
                Spacer(minLength: 0)
                trailing.fixedSize(horizontal: true, vertical: false)
            }
            VStack(alignment: .leading, spacing: 8) {
                leading
                trailing
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// Summary values come from the current Host snapshot or the user's local settings.
struct OrbitSummary: View {
    let items: [(String, String)]
    var available = true

    var body: some View {
        HStack(spacing: 12) {
            ForEach(items.indices, id: \.self) { index in
                VStack(alignment: .leading, spacing: 6) {
                    Text(items[index].0.uppercased())
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .tracking(1.1).foregroundColor(BunnyPalette.muted)
                    Text(available ? items[index].1 : "Offline")
                        .font(.system(size: 20, weight: .semibold)).lineLimit(1)
                        .foregroundColor(available ? BunnyPalette.glow : BunnyPalette.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 18).padding(.vertical, 13)
                .background(LinearGradient(colors: [BunnyPalette.action.opacity(0.10), BunnyPalette.elevated],
                                            startPoint: .topLeading, endPoint: .bottomTrailing))
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(BunnyPalette.border))
                .accessibilityElement(children: .combine)
            }
        }
    }
}
