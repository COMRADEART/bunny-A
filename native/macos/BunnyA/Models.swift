import Foundation
import SwiftUI

// MARK: - Local App Configuration

enum NotchEdge: String, CaseIterable, Codable {
    case top = "Top"
    case right = "Right"
    case bottom = "Bottom"
    case left = "Left"

    var next: NotchEdge {
        switch self {
        case .top: return .right
        case .right: return .bottom
        case .bottom: return .left
        case .left: return .top
        }
    }

    var isHorizontal: Bool { self == .top || self == .bottom }
}

struct AppConfiguration: Codable {
    var notchEdge: String = "Top"
    var notchOffsetRatio: Double = 0.5
    var notchCollapsed: Bool = false
    var reducedMotion: Bool = false
    var notchTheme: String = "System" // System | Light | Dark | HighContrast
    var pinnedModel: String = "auto"

    var edge: NotchEdge {
        get { NotchEdge(rawValue: notchEdge) ?? .top }
        set { notchEdge = newValue.rawValue }
    }

    static var configURL: URL {
        if let dir = ProcessInfo.processInfo.environment["BUNNY_CONFIG_DIRECTORY"], !dir.isEmpty {
            return URL(fileURLWithPath: dir).appendingPathComponent("config.json")
        }
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        return appSupport.appendingPathComponent("BunnyA", isDirectory: true).appendingPathComponent("config.json")
    }

    static func load() -> AppConfiguration {
        guard let data = try? Data(contentsOf: configURL),
              let cfg = try? JSONDecoder().decode(AppConfiguration.self, from: data) else {
            return AppConfiguration()
        }
        return cfg
    }

    func save() {
        let url = Self.configURL
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(self) {
            try? data.write(to: url, options: .atomic)
        }
    }
}

// MARK: - JSON Helpers

func jsonStr(_ d: [String: Any], _ key: String, default def: String = "") -> String {
    return (d[key] as? String) ?? def
}
func jsonBool(_ d: [String: Any], _ key: String, default def: Bool = false) -> Bool {
    return (d[key] as? Bool) ?? def
}
func jsonInt(_ d: [String: Any], _ key: String, default def: Int = 0) -> Int {
    if let i = d[key] as? Int { return i }
    if let dbl = d[key] as? Double { return Int(dbl) }
    return def
}
func jsonDouble(_ d: [String: Any], _ key: String, default def: Double = 0) -> Double {
    if let dbl = d[key] as? Double { return dbl }
    if let i = d[key] as? Int { return Double(i) }
    return def
}
func jsonDict(_ d: [String: Any], _ key: String) -> [String: Any]? {
    return d[key] as? [String: Any]
}
func jsonArray(_ d: [String: Any], _ key: String) -> [[String: Any]] {
    return (d[key] as? [Any])?.compactMap { $0 as? [String: Any] } ?? []
}
func prettyJSON(_ obj: Any) -> String {
    guard JSONSerialization.isValidJSONObject(obj),
          let data = try? JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys]),
          let text = String(data: data, encoding: .utf8) else {
        return String(describing: obj)
    }
    return text
}

// MARK: - Hex Color Parsing

extension Color {
    init?(hex: String) {
        let clean = hex.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "#", with: "")
        guard clean.count == 6, let val = UInt64(clean, radix: 16) else { return nil }
        let r = Double((val >> 16) & 0xFF) / 255.0
        let g = Double((val >> 8) & 0xFF) / 255.0
        let b = Double(val & 0xFF) / 255.0
        self.init(red: r, green: g, blue: b)
    }
}

// MARK: - Host Notch Theme Tokens (uiTheme.notch parity)

struct ResolvedNotchTheme {
    let fill: Color
    let fillEnd: Color
    let stroke: Color
    let ink: Color
    let muted: Color
    let accent: Color
    let accentInk: Color
    let glow: Color
    let cornerRadius: CGFloat
    let borderWidth: CGFloat
    let sheenAlpha: Double
    let rimAlpha: Double
    let isHighContrast: Bool

    static func resolve(snapshot: [String: Any], config: AppConfiguration, isHorizontal: Bool) -> ResolvedNotchTheme {
        let osHC = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast
        if osHC || config.notchTheme == "HighContrast" {
            return ResolvedNotchTheme(
                fill: .black, fillEnd: .black, stroke: .white, ink: .white, muted: Color(white: 0.85),
                accent: .yellow, accentInk: .black, glow: .white,
                cornerRadius: isHorizontal ? 20 : 16, borderWidth: 2, sheenAlpha: 0, rimAlpha: 1, isHighContrast: true
            )
        }

        let uiTheme = jsonDict(snapshot, "uiTheme") ?? [:]
        let notch = jsonDict(uiTheme, "notch") ?? [:]
        let rev = jsonInt(notch, "revision")
        let schema = jsonStr(notch, "schema")
        let variant = jsonStr(notch, "variant", default: "system").lowercased()

        let useLight: Bool = {
            if rev > 0 && variant == "light" { return true }
            if rev > 0 && variant == "dark" { return false }
            if config.notchTheme == "Light" { return true }
            if config.notchTheme == "Dark" { return false }
            let match = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua])
            return match == .aqua
        }()

        if rev > 0 && schema == "bunny-a.ui-theme.v1" {
            let palette = jsonDict(notch, useLight ? "light" : "dark") ?? jsonDict(notch, "dark") ?? [:]
            if let fill = Color(hex: jsonStr(palette, "fill")),
               let fillEnd = Color(hex: jsonStr(palette, "fillEnd")),
               let stroke = Color(hex: jsonStr(palette, "stroke")),
               let ink = Color(hex: jsonStr(palette, "ink")),
               let muted = Color(hex: jsonStr(palette, "muted")),
               let accent = Color(hex: jsonStr(palette, "accent")),
               let accentInk = Color(hex: jsonStr(palette, "accentInk")),
               let glow = Color(hex: jsonStr(palette, "glow")) {
                let shape = jsonStr(notch, "shape", default: "rounded").lowercased()
                let rawRadius = jsonDouble(notch, "radius", default: isHorizontal ? 24 : 20)
                let radius: CGFloat = (shape == "pill" || shape == "capsule") ? 999 : CGFloat(max(2, min(40, rawRadius)))
                let border = CGFloat(max(1, min(4, jsonDouble(notch, "border", default: 1))))
                let glass = jsonDict(notch, "glass") ?? [:]
                let sheen = max(0, min(1, jsonDouble(glass, "sheenAlpha", default: 0.18)))
                let rim = max(0, min(1, jsonDouble(glass, "rimAlpha", default: 0.85)))
                return ResolvedNotchTheme(
                    fill: fill, fillEnd: fillEnd, stroke: stroke, ink: ink, muted: muted,
                    accent: accent, accentInk: accentInk, glow: glow,
                    cornerRadius: radius, borderWidth: border, sheenAlpha: sheen, rimAlpha: rim, isHighContrast: false
                )
            }
        }

        if useLight {
            return ResolvedNotchTheme(
                fill: Color(red: 244/255, green: 247/255, blue: 255/255),
                fillEnd: Color(red: 230/255, green: 236/255, blue: 250/255),
                stroke: Color(red: 185/255, green: 196/255, blue: 222/255),
                ink: Color(red: 16/255, green: 20/255, blue: 34/255),
                muted: Color(red: 82/255, green: 92/255, blue: 118/255),
                accent: BunnyPalette.action, accentInk: .white, glow: BunnyPalette.glow,
                cornerRadius: isHorizontal ? 24 : 20, borderWidth: 1, sheenAlpha: 0.35, rimAlpha: 0.85, isHighContrast: false
            )
        }

        return ResolvedNotchTheme(
            fill: Color(red: 14/255, green: 18/255, blue: 30/255),
            fillEnd: Color(red: 22/255, green: 28/255, blue: 46/255),
            stroke: BunnyPalette.glassEdge,
            ink: BunnyPalette.text,
            muted: BunnyPalette.muted,
            accent: BunnyPalette.action,
            accentInk: .white,
            glow: BunnyPalette.glow,
            cornerRadius: isHorizontal ? 24 : 20,
            borderWidth: 1,
            sheenAlpha: 0.18,
            rimAlpha: 0.85,
            isHighContrast: false
        )
    }
}

// MARK: - Character Skin & Animation Metadata

struct ChipAppearance {
    let style: String      // glossy | cel | arcade | comic | pixel
    let intensity: String  // full | subtle | off
    let highContrast: Bool

    var amplitude: Double { intensity == "subtle" ? 0.5 : (intensity == "off" ? 0.0 : 1.0) }
    var periodScale: Double { intensity == "subtle" ? 1.6 : 1.0 }

    static func defaultStyle(for weapon: String) -> String {
        switch weapon {
        case "gada": return "glossy"
        case "spear": return "cel"
        case "chakra": return "arcade"
        case "sword": return "comic"
        default: return "glossy"
        }
    }

    var shadowColor: Color {
        if highContrast { return .clear }
        switch style {
        case "glossy": return Color(red: 1.0, green: 210/255, blue: 122/255).opacity(0.55)
        case "cel": return Color(red: 5/255, green: 6/255, blue: 10/255)
        case "arcade": return Color(red: 46/255, green: 242/255, blue: 1.0).opacity(0.8)
        case "comic": return Color.black
        default: return .clear
        }
    }

    var shadowRadius: CGFloat {
        if highContrast { return 0 }
        switch style {
        case "glossy": return 6
        case "cel": return 0.5
        case "arcade": return 7
        case "comic": return 2.5
        default: return 0
        }
    }
}

// MARK: - Navigation Tabs

enum WorkstationTab: String, CaseIterable, Identifiable {
    case chat = "Chat"
    case tasks = "Tasks"
    case skydrive = "SkyDrive"
    case approvals = "Approvals"
    case memory = "Memory"
    case settings = "Settings"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .chat: return "Chat"
        case .tasks: return "Tasks"
        case .skydrive: return "SkyDrive"
        case .approvals: return "Approvals"
        case .memory: return "Memory"
        case .settings: return "Settings"
        }
    }

    var icon: String {
        switch self {
        case .chat: return "bubble.left.and.bubble.right.fill"
        case .tasks: return "square.stack.3d.up.fill"
        case .skydrive: return "externaldrive.fill.badge.icloud"
        case .approvals: return "checkmark.seal.fill"
        case .memory: return "sparkles"
        case .settings: return "gearshape.fill"
        }
    }

    var shortcutDigit: String? {
        switch self {
        case .chat: return "1"
        case .tasks: return "2"
        case .skydrive: return "3"
        case .approvals: return "4"
        case .memory: return "5"
        case .settings: return "6"
        }
    }
}

enum TasksSubTab: String, CaseIterable, Identifiable {
    case agents = "Agents"
    case skydive = "SkyDive"
    case noca = "NOCA"
    case projects = "Projects"
    case connected = "Connected"
    case history = "History"

    var id: String { rawValue }
}

enum SettingsSubTab: String, CaseIterable, Identifiable {
    case general = "General & Notch"
    case models = "Models"
    case voice = "Voice"
    case pairing = "Pairing"

    var id: String { rawValue }
}

// MARK: - Domain View Models

enum ComposerMode: String, CaseIterable, Identifiable {
    case ask = "ask"
    case plan = "plan"
    case build = "build"
    case skydive = "skydive"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .ask: return "Ask"
        case .plan: return "Plan"
        case .build: return "Build"
        case .skydive: return "SkyDive"
        }
    }

    var icon: String {
        switch self {
        case .ask: return "sparkles"
        case .plan: return "list.bullet.clipboard"
        case .build: return "hammer.fill"
        case .skydive: return "paperplane.fill"
        }
    }

    var actionTitle: String {
        switch self {
        case .ask: return "Send"
        case .plan: return "Generate Plan"
        case .build: return "Draft Mission"
        case .skydive: return "Launch SkyDive"
        }
    }

    var placeholder: String {
        switch self {
        case .ask: return "Ask Bunny anything… Type / for commands or @ to attach context (Enter to send, Shift+Enter newline)"
        case .plan: return "Describe what you want to plan… Bunny will outline files, steps, and verification before editing"
        case .build: return "Describe the engineering task to build… Add acceptance criteria & verify command below"
        case .skydive: return "Enter a topic or question for a 30,000 ft → 0 ft multi-altitude SkyDive briefing…"
        }
    }

    var accentColor: Color {
        switch self {
        case .ask: return BunnyPalette.glow
        case .plan: return BunnyPalette.warning
        case .build: return BunnyPalette.positive
        case .skydive: return Color(red: 0.35, green: 0.78, blue: 1.0)
        }
    }
}

struct ChatMessage: Identifiable {
    let id = UUID()
    let speaker: String
    let isUser: Bool
    var text: String
    var meta: String = ""
    var mode: ComposerMode = .ask
    var thinking: String = ""
    var attachments: [String] = []
    var linkedMissionId: String? = nil
    var linkedSkyDiveId: String? = nil
    var isStreaming: Bool = false
    var canPromoteToMission: Bool = false
    let timestamp = Date()
}

struct PendingApproval: Identifiable {
    let id: String
    let key: String
    let category: String
    let title: String
    let subtitle: String
    let targetId: String
    let actionId: String?
    let requestId: String?
    let planReference: String?
    let version: Int?
    let digest: String?
    let scopeSummary: String
    let diffText: String?
}

struct NotchChipItem: Identifiable {
    let id: String
    let weapon: String // gada | spear | chakra | sword | task
    let label: String
    let state: String
    let kind: String // slot | team | ptask | orch
    let itemId: String
    let isActive: Bool
    let needsAttention: Bool
    let isFailed: Bool
    let isCompleted: Bool
    let appearance: ChipAppearance
}

struct ModelOption: Identifiable, Hashable {
    let id: String
    let label: String
    let provider: String
    let model: String?
    let isLocal: Bool
}

// MARK: - Theme Palette (Dark Glass matching BunnyA.exe)

enum BunnyPalette {
    static let bg = Color(red: 10/255, green: 13/255, blue: 22/255)          // #0A0D16
    static let sidebar = Color(red: 20/255, green: 24/255, blue: 36/255)    // #141824
    static let elevated = Color(red: 31/255, green: 38/255, blue: 59/255)   // #1F263B
    static let field = Color(red: 13/255, green: 17/255, blue: 29/255)      // #0D111D
    static let border = Color(red: 42/255, green: 53/255, blue: 80/255)     // #2A3550
    static let glassEdge = Color(red: 62/255, green: 76/255, blue: 112/255) // #3E4C70
    static let text = Color(red: 238/255, green: 241/255, blue: 250/255)    // #EEF1FA
    static let muted = Color(red: 154/255, green: 163/255, blue: 184/255)   // #9AA3B8
    static let subtle = Color(red: 107/255, green: 117/255, blue: 141/255)  // #6B758D
    static let action = Color(red: 74/255, green: 91/255, blue: 224/255)    // #4A5BE0
    static let glow = Color(red: 91/255, green: 108/255, blue: 255/255)     // #5B6CFF
    static let positive = Color(red: 34/255, green: 160/255, blue: 107/255) // #22A06B
    static let negative = Color(red: 229/255, green: 72/255, blue: 77/255)  // #E5484D
    static let warning = Color(red: 229/255, green: 160/255, blue: 0/255)   // #E5A000
}

// MARK: - Bundled Character Art Loader

enum CharacterArt {
    static func image(named name: String) -> NSImage? {
        if let url = Bundle.main.url(forResource: name, withExtension: "png", subdirectory: "characters"),
           let img = NSImage(contentsOf: url) {
            return img
        }
        if let url = Bundle.main.url(forResource: name, withExtension: "png"),
           let img = NSImage(contentsOf: url) {
            return img
        }
        return nil
    }
}
