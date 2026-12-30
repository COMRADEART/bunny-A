import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import SwiftUI

private let skydiveHUDWidth: CGFloat = 704

// MARK: - Live Skydive Models

struct SkydiveAnnotation: Identifiable {
    let id: String
    let kind: String // circle | box | arrow | callout
    let x: Double
    let y: Double
    let w: Double
    let h: Double
    let label: String
    let colorHex: String
}

struct SkydivePendingAction: Identifiable {
    let id = UUID()
    let kind: String // click | double_click | right_click | scroll | type | key | hotkey | open_app | done
    let x: Double
    let y: Double
    let text: String
    let keys: [String]
    let deltaY: Double
    let appName: String
    let reason: String
    let risk: String
    let requiresConfirmation: Bool

    var summaryLine: String {
        switch kind.lowercased() {
        case "click":
            return String(format: "Click at (%.0f%%, %.0f%%)", x * 100.0, y * 100.0)
        case "double_click":
            return String(format: "Double-click at (%.0f%%, %.0f%%)", x * 100.0, y * 100.0)
        case "right_click":
            return String(format: "Right-click at (%.0f%%, %.0f%%)", x * 100.0, y * 100.0)
        case "scroll":
            return String(format: "Scroll %.0fpx at (%.0f%%, %.0f%%)", deltaY, x * 100.0, y * 100.0)
        case "type":
            let preview = text.count > 42 ? "\(text.prefix(42))…" : text
            return "Type \"\(preview)\""
        case "key", "hotkey":
            return "Press \(keys.joined(separator: "+"))"
        case "open_app":
            return "Open app \(appName)"
        default:
            return kind.isEmpty ? "Action" : kind
        }
    }
}

// MARK: - Focusable Floating HUD Panel

final class SkydiveHudPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

// MARK: - Live Skydive Controller

@MainActor
final class LiveSkydiveController: ObservableObject {
    weak var store: AppStore?
    var displayName: String { store?.previewEnabled == true ? WorkspaceTool.assistant.rawValue : "Live Skydive" }

    @Published var isPanelVisible: Bool = false
    @Published var isRunning: Bool = false
    @Published var isContinuousLoop: Bool = false
    @Published var mode: String = "guide" // guide | act
    @Published var tempo: String = "balanced" // deliberate | balanced | fast
    @Published var promptDraft: String = ""
    @Published var statusBadge: String = "Ready"
    @Published var narration: String = "Press Control+Space anywhere. Guide mode draws on screen; Act mode executes guarded actions."
    @Published var shieldedAppNotice: String? = nil
    @Published var annotations: [SkydiveAnnotation] = []
    @Published var agentCursorPoint: CGPoint? = nil
    @Published var pendingConfirmation: SkydivePendingAction? = nil
    @Published var privacyShieldEnabled: Bool = true
    @Published var hasAccessibilityPermission: Bool = false
    @Published var isAccessibilityPromptVisible: Bool = false
    @Published var stepCount: Int = 0
    @Published var lastLatencyMs: Int = 0
    @Published var lastModelName: String = "qwen3.5:9b"

    private var overlayPanel: NSPanel?
    private var hudPanel: SkydiveHudPanel?

    private var globalMonitor: Any?
    private var localMonitor: Any?
    private var lastEscapeAt: Date = .distantPast
    private var lastAgentActionAt: Date = .distantPast
    private var lastMouseLocation: NSPoint? = nil

    private var loopTask: Task<Void, Never>? = nil
    private var stepTask: Task<Void, Never>? = nil
    private var stepSerial = 0
    private var capturedApp: pid_t? = nil
    private var capturedMode = ""

    private let shieldedAppKeywords: [String] = [
        "1password",
        "keychain access",
        "passwords",
        "bitwarden",
        "keepass",
        "authy",
        "authenticator",
    ]

    init(store: AppStore? = nil) {
        self.store = store
        self.hasAccessibilityPermission = AXIsProcessTrusted()
    }

    // MARK: - Window Lifecycle

    private func ensureWindows() {
        if overlayPanel == nil {
            let screenFrame = NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
            let overlay = NSPanel(
                contentRect: screenFrame,
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            overlay.isFloatingPanel = true
            overlay.level = .screenSaver
            overlay.ignoresMouseEvents = true
            overlay.isOpaque = false
            overlay.backgroundColor = .clear
            overlay.hasShadow = false
            overlay.hidesOnDeactivate = false
            overlay.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]

            let host = NSHostingView(rootView: SkydiveAnnotationOverlayView(controller: self))
            host.frame = NSRect(origin: .zero, size: screenFrame.size)
            host.autoresizingMask = [.width, .height]
            overlay.contentView = host
            overlayPanel = overlay
        }

        if hudPanel == nil {
            let hud = SkydiveHudPanel(
                contentRect: NSRect(x: 0, y: 0, width: skydiveHUDWidth, height: 155),
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            hud.isFloatingPanel = true
            hud.level = .floating
            hud.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            hud.isMovableByWindowBackground = true
            hud.isOpaque = false
            hud.backgroundColor = .clear
            hud.hasShadow = false
            hud.hidesOnDeactivate = false

            let host = NSHostingView(rootView: SkydiveFloatingHudView(controller: self))
            host.autoresizingMask = [.width, .height]
            hud.contentView = host
            hudPanel = hud
            positionHudTopCenter(animate: false)
        }
    }

    private func desiredHudHeight() -> CGFloat {
        var h: CGFloat = 156
        if pendingConfirmation != nil { h += 78 }
        if shieldedAppNotice != nil { h += 34 }
        if isAccessibilityPromptVisible && !hasAccessibilityPermission { h += 46 }
        return h
    }

    func updateHudLayout(animate: Bool = true) {
        guard let hud = hudPanel else { return }
        let targetHeight = desiredHudHeight()
        let cur = hud.frame
        let topY = cur.maxY
        let newFrame = NSRect(x: cur.origin.x, y: topY - targetHeight, width: skydiveHUDWidth, height: targetHeight)
        hud.setFrame(newFrame, display: true, animate: animate && store?.config.reducedMotion != true && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    }

    private func positionHudTopCenter(animate: Bool) {
        guard let hud = hudPanel else { return }
        let screen = NSScreen.main ?? NSScreen.screens.first
        let vis = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let w: CGFloat = skydiveHUDWidth
        let h = desiredHudHeight()
        let x = vis.midX - w / 2.0
        let y = vis.maxY - h - 18
        hud.setFrame(NSRect(x: x, y: y, width: w, height: h), display: true, animate: animate && store?.config.reducedMotion != true && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    }

    private func syncOverlayBoundsAndVisibility() {
        ensureWindows()
        guard let overlay = overlayPanel else { return }
        if let screen = NSScreen.main ?? NSScreen.screens.first {
            overlay.setFrame(screen.frame, display: true)
        }
        let shouldShow = isPanelVisible || !annotations.isEmpty || agentCursorPoint != nil || isRunning
        if shouldShow {
            overlay.orderFrontRegardless()
        } else {
            overlay.orderOut(nil)
        }
    }

    func showHud() {
        ensureWindows()
        hasAccessibilityPermission = AXIsProcessTrusted()
        isPanelVisible = true
        syncOverlayBoundsAndVisibility()
        positionHudTopCenter(animate: false)
        hudPanel?.orderFrontRegardless()
        hudPanel?.makeKey()
    }

    func hideHud() {
        isPanelVisible = false
        hudPanel?.orderOut(nil)
        if !isRunning && annotations.isEmpty && agentCursorPoint == nil {
            overlayPanel?.orderOut(nil)
        }
    }

    func toggleHud() {
        if isPanelVisible {
            hideHud()
        } else {
            showHud()
        }
    }

    // MARK: - Global Hotkeys & Safety Monitors

    func installSafetyMonitors() {
        removeSafetyMonitors()

        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.keyDown, .mouseMoved]) { [weak self] event in
            let eventType = event.type
            if eventType == .keyDown && event.isARepeat { return }
            let keyCode = eventType == .keyDown ? event.keyCode : 0
            let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            let mouseLoc = NSEvent.mouseLocation
            Task { @MainActor [weak self] in
                self?.handleMonitorEvent(type: eventType, keyCode: keyCode, modifiers: modifiers, mouseLocation: mouseLoc)
            }
        }

        localMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .mouseMoved]) { [weak self] event in
            let eventType = event.type
            if eventType == .keyDown && event.isARepeat { return event }
            let keyCode = eventType == .keyDown ? event.keyCode : 0
            let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            let mouseLoc = NSEvent.mouseLocation
            let consumed = MainActor.assumeIsolated { () -> Bool in
                guard let self else { return false }
                return self.handleMonitorEvent(type: eventType, keyCode: keyCode, modifiers: modifiers, mouseLocation: mouseLoc)
            }
            return consumed ? nil : event
        }
    }

    func removeSafetyMonitors() {
        if let g = globalMonitor {
            NSEvent.removeMonitor(g)
            globalMonitor = nil
        }
        if let l = localMonitor {
            NSEvent.removeMonitor(l)
            localMonitor = nil
        }
    }

    @discardableResult
    private func handleMonitorEvent(
        type: NSEvent.EventType,
        keyCode: UInt16,
        modifiers: NSEvent.ModifierFlags,
        mouseLocation: NSPoint
    ) -> Bool {
        if type == .keyDown {
            // Control + Space (keyCode 49) -> Toggle Skydive HUD from any app
            if keyCode == 49 && modifiers.contains(.control) && !modifiers.contains(.command) && !modifiers.contains(.option) && !modifiers.contains(.shift) {
                toggleHud()
                return true
            }

            // Command + D (keyCode 2) while HUD is visible -> Toggle Voice Listening
            if isPanelVisible && keyCode == 2 && modifiers.contains(.command) && !modifiers.contains(.control) && !modifiers.contains(.option) && !modifiers.contains(.shift) {
                toggleVoice()
                return true
            }

            // Double Escape (keyCode 53 twice within 0.9s) -> Instant Emergency Stop
            if keyCode == 53 {
                let now = Date()
                if now.timeIntervalSince(lastEscapeAt) <= 0.9 {
                    lastEscapeAt = .distantPast
                    if isRunning || isContinuousLoop || pendingConfirmation != nil || !annotations.isEmpty {
                        emergencyStop(reason: "double_escape")
                        return true
                    }
                } else {
                    lastEscapeAt = now
                }
            }
        } else if type == .mouseMoved {
            // Physical Mouse Move Override ("Driver's Seat Rule")
            if isRunning && mode == "act" {
                let sinceAgent = Date().timeIntervalSince(lastAgentActionAt)
                if sinceAgent <= 0.220 {
                    lastMouseLocation = mouseLocation
                } else if let anchor = lastMouseLocation {
                    let dist = hypot(mouseLocation.x - anchor.x, mouseLocation.y - anchor.y)
                    if dist > 42.0 {
                        emergencyStop(reason: "mouse_override")
                    }
                } else {
                    lastMouseLocation = mouseLocation
                }
            } else {
                lastMouseLocation = mouseLocation
            }
        }
        return false
    }

    func emergencyStop(reason: String) {
        loopTask?.cancel()
        loopTask = nil
        stepTask?.cancel()
        stepTask = nil
        isRunning = false
        isContinuousLoop = false
        pendingConfirmation = nil

        switch reason {
        case "double_escape":
            statusBadge = "Stopped (Esc×2)"
            narration = "Emergency stop triggered by double Escape. You have full control."
        case "mouse_override":
            statusBadge = "Driver's Seat"
            narration = "Driver's Seat Override: human mouse movement detected — Act mode paused immediately."
        default:
            statusBadge = "Stopped"
            narration = "\(displayName) stopped."
        }
        updateHudLayout()
        syncOverlayBoundsAndVisibility()
    }

    // MARK: - Voice Toggle (Command+D or Mic Button)

    var isVoiceCapturing: Bool {
        guard let store else { return false }
        return jsonBool(store.voiceState, "capturing")
    }

    private var voiceWatch: Task<Void, Never>?

    func toggleVoice() {
        guard let store, store.connected else {
            narration = "Connect Bunny Host to use voice dictation."
            return
        }
        voiceWatch?.cancel()
        voiceWatch = Task { @MainActor [weak self] in
            guard let self else { return }
            guard await store.refreshState(), !Task.isCancelled, self.isPanelVisible else { return }
            let voiceOpen = jsonBool(store.voiceState, "open")
            let voiceCapturing = jsonBool(store.voiceState, "capturing")
            let turnId = store.inputTurn
            if !voiceOpen {
                let opened = await store.sendCommand("voice.session.open", data: ["mode": "push_to_talk"])
                guard opened.ok else {
                    self.narration = opened.error ?? "Voice unavailable"
                    return
                }
            }
            guard !Task.isCancelled, self.isPanelVisible else { return }
            let response = voiceCapturing
                ? await store.sendCommand("voice.listen.end", data: ["turnId": turnId])
                : await store.sendCommand("voice.listen.start", data: ["source": "live_skydive"])
            guard response.ok else {
                self.statusBadge = "Voice unavailable"
                self.narration = response.error ?? "Check the microphone."
                await store.refreshState()
                return
            }
            self.statusBadge = voiceCapturing ? "Processing Voice" : "Listening…"
            let result = AppStore.voiceResponse(response.data)
            let expected = voiceCapturing ? turnId : jsonStr(result, "inputTurnId", default: jsonStr(result, "turnId"))
            await store.refreshState()
            guard !expected.isEmpty else { return }
            for _ in 0..<80 {
                let state = store.voiceState
                guard !Task.isCancelled, self.isPanelVisible, jsonBool(state, "open") else { return }
                guard store.inputTurn == expected || jsonStr(state, "turnId") == expected else { return }
                let busy = jsonBool(state, "capturing") || jsonStr(state, "state") == "ARMING"
                let text = jsonStr(state, "finalTranscript").trimmingCharacters(in: .whitespacesAndNewlines)
                if !busy && !text.isEmpty {
                    if self.promptDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { self.promptDraft = text }
                    self.statusBadge = "Ready"
                    return
                }
                if !busy, let error = jsonDict(state, "error") {
                    self.statusBadge = "Voice unavailable"
                    self.narration = jsonStr(error, "message")
                    return
                }
                try? await Task.sleep(nanoseconds: 500_000_000)
                guard !Task.isCancelled else { return }
                await store.refreshState()
            }
            self.statusBadge = "Ready"
        }
    }

    // MARK: - Privacy Shield & Local Screen Capture

    private func frontmostAppName() -> String {
        NSWorkspace.shared.frontmostApplication?.localizedName ?? ""
    }

    private func matchingShieldedApp() -> String? {
        guard privacyShieldEnabled else { return nil }
        let appName = frontmostAppName()
        let bundleId = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
        let lowerName = appName.lowercased()
        let lowerBundle = bundleId.lowercased()
        for kw in shieldedAppKeywords {
            if lowerName.contains(kw) || lowerBundle.contains(kw.replacingOccurrences(of: " ", with: "")) {
                return appName.isEmpty ? kw : appName
            }
        }
        return nil
    }

    private struct CapturedFrame: Sendable {
        let base64: String
        let width: Int
        let height: Int
    }

    func captureScreenJPEG() async -> String? {
        if let blockedApp = matchingShieldedApp() {
            shieldedAppNotice = "🔒 Privacy Shield paused capture for \(blockedApp)"
            statusBadge = "Shielded"
            narration = "🔒 Privacy Shield paused capture for \(blockedApp). Switch apps or turn off Shield to resume."
            updateHudLayout()
            return nil
        }

        // Briefly hide our annotation overlay so the vision model sees an unobstructed screen
        let prevAlpha = overlayPanel?.alphaValue ?? 1.0
        overlayPanel?.alphaValue = 0.0
        defer { overlayPanel?.alphaValue = prevAlpha }

        let captured = await Task.detached(priority: .userInitiated) { () -> CapturedFrame? in
            let tmpURL = FileManager.default.temporaryDirectory
                .appendingPathComponent("bunny-skydive-\(UUID().uuidString.lowercased()).jpg")
            defer { try? FileManager.default.removeItem(at: tmpURL) }

            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            proc.arguments = ["-x", "-t", "jpg", tmpURL.path]
            do {
                try proc.run()
                proc.waitUntilExit()
            } catch {
                return nil
            }
            guard proc.terminationStatus == 0,
                  let rawData = try? Data(contentsOf: tmpURL),
                  let image = NSImage(data: rawData) else {
                return nil
            }

            // Determine pixel dimensions from underlying representation
            let rep = image.representations.first
            let srcW = rep.map { Double($0.pixelsWide) } ?? Double(image.size.width)
            let srcH = rep.map { Double($0.pixelsHigh) } ?? Double(image.size.height)
            guard srcW > 0, srcH > 0 else { return nil }

            let maxWidth = 1280.0
            let scale = srcW > maxWidth ? (maxWidth / srcW) : 1.0
            let dstW = max(1, Int((srcW * scale).rounded()))
            let dstH = max(1, Int((srcH * scale).rounded()))

            guard let bitmap = NSBitmapImageRep(
                bitmapDataPlanes: nil,
                pixelsWide: dstW,
                pixelsHigh: dstH,
                bitsPerSample: 8,
                samplesPerPixel: 4,
                hasAlpha: true,
                isPlanar: false,
                colorSpaceName: .deviceRGB,
                bytesPerRow: 0,
                bitsPerPixel: 0
            ) else {
                return CapturedFrame(base64: rawData.base64EncodedString(), width: Int(srcW), height: Int(srcH))
            }

            NSGraphicsContext.saveGraphicsState()
            if let ctx = NSGraphicsContext(bitmapImageRep: bitmap) {
                NSGraphicsContext.current = ctx
                ctx.imageInterpolation = .high
                image.draw(
                    in: NSRect(x: 0, y: 0, width: dstW, height: dstH),
                    from: NSRect(origin: .zero, size: image.size),
                    operation: .copy,
                    fraction: 1.0
                )
            }
            NSGraphicsContext.restoreGraphicsState()

            let jpegData = bitmap.representation(using: .jpeg, properties: [.compressionFactor: NSNumber(value: 0.68)]) ?? rawData
            return CapturedFrame(base64: jpegData.base64EncodedString(), width: dstW, height: dstH)
        }.value

        return captured?.base64
    }

    // MARK: - Step Execution & Continuous Loop

    /// The Step button and Enter. Tracked, so an emergency stop also cancels a step that is waiting for the model.
    func step() {
        guard !isRunning else { return }
        stepTask = Task { @MainActor [weak self] in await self?.runSingleStep() }
    }

    /// Why an action must not run now, or nil. The model answers seconds after the capture; the screen may have changed.
    nonisolated static func actionRefusal(capturedApp: pid_t?, currentApp: pid_t?, capturedMode: String, currentMode: String, shieldedApp: String?) -> String? {
        if capturedMode != "act" || currentMode != "act" { return "Act mode was not on for the whole step, so nothing was done." }
        if let shieldedApp { return "🔒 Privacy Shield: \(shieldedApp) is in front, so nothing was done." }
        if capturedApp == nil || capturedApp != currentApp { return "Another app came to the front, so nothing was done. Step again to look at it." }
        return nil
    }

    /// UTF-16 chunks for key events that never cut a character pair (an emoji) in half.
    nonisolated static func typingChunks(_ text: String, size: Int = 16) -> [[UInt16]] {
        let units = Array(text.utf16)
        var chunks: [[UInt16]] = []
        var offset = 0
        while offset < units.count {
            var end = min(units.count, offset + size)
            if end < units.count, end - offset > 1, UTF16.isLeadSurrogate(units[end - 1]) { end -= 1 }
            chunks.append(Array(units[offset..<end]))
            offset = end
        }
        return chunks
    }

    private func frontmostPid() -> pid_t? { NSWorkspace.shared.frontmostApplication?.processIdentifier }

    /// Runs the action only if the screen it was chosen for is still in front.
    private func executeIfCurrent(_ action: SkydivePendingAction) {
        if let refusal = Self.actionRefusal(capturedApp: capturedApp, currentApp: frontmostPid(), capturedMode: capturedMode, currentMode: mode, shieldedApp: matchingShieldedApp()) {
            isContinuousLoop = false
            statusBadge = "Not Done"
            narration = refusal
            updateHudLayout()
            return
        }
        executeGuardedAction(action)
    }

    func runSingleStep() async {
        guard let store else {
            statusBadge = "No Host"
            narration = "\(displayName) is not attached to Bunny Host yet."
            return
        }
        guard store.connected else {
            statusBadge = "Offline"
            narration = "Bunny Host is offline. Start Bunny Host to use \(displayName)."
            return
        }
        guard !isRunning else { return }

        ensureWindows()
        shieldedAppNotice = nil
        pendingConfirmation = nil
        isAccessibilityPromptVisible = false
        hasAccessibilityPermission = AXIsProcessTrusted()
        lastMouseLocation = NSEvent.mouseLocation
        isRunning = true
        stepSerial += 1
        let serial = stepSerial
        capturedApp = frontmostPid()
        capturedMode = mode
        statusBadge = mode == "act" ? "Looking (Act)…" : "Looking (Guide)…"
        syncOverlayBoundsAndVisibility()
        updateHudLayout()

        defer {
            // A stopped step that ends late must not mark a newer one as finished.
            if serial == stepSerial { isRunning = false }
            syncOverlayBoundsAndVisibility()
            updateHudLayout()
        }

        let captured = await captureScreenJPEG()
        if Task.isCancelled { return }
        guard let imageBase64 = captured else {
            if shieldedAppNotice == nil {
                statusBadge = "Capture Error"
                narration = "Screen capture failed. Grant Screen Recording permission to Bunny A in System Settings."
            }
            isContinuousLoop = false
            return
        }

        let goal = promptDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectivePrompt = goal.isEmpty
            ? (mode == "act" ? "Inspect the screen and take the next helpful safe step." : "Analyze what is on screen and highlight key interactive elements.")
            : goal

        let screenFrame = NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let activeApp = frontmostAppName()
        let startedAt = Date()

        let payload: [String: Any] = [
            "prompt": effectivePrompt,
            "goal": effectivePrompt,
            "mode": capturedMode,
            "tempo": tempo,
            "step": stepCount + 1,
            "privacyShield": privacyShieldEnabled,
            "frontmostApp": activeApp,
            "screenWidth": Int(screenFrame.width),
            "screenHeight": Int(screenFrame.height),
            "imageBase64": imageBase64,
            "imageMime": "image/jpeg",
            "localOnly": store.localOnly,
        ]

        statusBadge = "Thinking…"
        let res = await store.sendCommand("live_skydive.step", data: payload, longTimeout: true)
        if Task.isCancelled { return }

        let measuredMs = Int(Date().timeIntervalSince(startedAt) * 1000.0)
        guard res.ok else {
            statusBadge = "Error"
            narration = "\(displayName) step failed: \(res.error ?? "unknown error")"
            isContinuousLoop = false
            return
        }

        let d = jsonDict(res.data, "data") ?? res.data
        let latency = jsonInt(d, "latencyMs", default: jsonInt(d, "durationMs", default: measuredMs))
        lastLatencyMs = max(1, latency)
        let modelUsed = jsonStr(d, "model")
        if !modelUsed.isEmpty { lastModelName = modelUsed }
        stepCount += 1

        if jsonBool(d, "shielded") || jsonBool(d, "privacyBlocked") {
            let notice = jsonStr(d, "notice", default: jsonStr(d, "narration", default: "🔒 Privacy Shield paused capture."))
            shieldedAppNotice = notice
            narration = notice
            statusBadge = "Shielded"
            isContinuousLoop = false
            return
        }

        let newNarration = jsonStr(d, "narration", default: jsonStr(d, "summary", default: jsonStr(d, "message", default: "")))
        if !newNarration.isEmpty {
            narration = newNarration
        }

        // Parse annotations (normalizing pixel coords if > 1.5)
        let rawAnns = jsonArray(d, "annotations")
        let sw = max(1.0, Double(screenFrame.width))
        let sh = max(1.0, Double(screenFrame.height))
        var parsedAnns: [SkydiveAnnotation] = []
        for (idx, item) in rawAnns.enumerated() {
            let aid = jsonStr(item, "id", default: "ann-\(stepCount)-\(idx)")
            let kind = jsonStr(item, "kind", default: jsonStr(item, "type", default: "box")).lowercased()
            var ax = jsonDouble(item, "x", default: 0.5)
            var ay = jsonDouble(item, "y", default: 0.5)
            var aw = jsonDouble(item, "w", default: jsonDouble(item, "width", default: 0.08))
            var ah = jsonDouble(item, "h", default: jsonDouble(item, "height", default: 0.05))
            if ax > 1.5 || ay > 1.5 || aw > 1.5 || ah > 1.5 {
                ax /= sw
                ay /= sh
                aw /= sw
                ah /= sh
            }
            ax = max(0.0, min(1.0, ax))
            ay = max(0.0, min(1.0, ay))
            aw = max(0.0, min(1.0, aw))
            ah = max(0.0, min(1.0, ah))
            let label = jsonStr(item, "label", default: jsonStr(item, "text", default: ""))
            let colorHex = jsonStr(item, "colorHex", default: jsonStr(item, "color", default: "#5B6CFF"))
            parsedAnns.append(SkydiveAnnotation(
                id: aid, kind: kind, x: ax, y: ay, w: aw, h: ah, label: label, colorHex: colorHex
            ))
        }
        annotations = parsedAnns

        // Parse optional proposed action
        let actionDict = jsonDict(d, "proposedAction") ?? jsonDict(d, "action")
        var parsedAction: SkydivePendingAction? = nil
        if let act = actionDict {
            let kind = jsonStr(act, "kind", default: jsonStr(act, "type", default: "")).lowercased()
            if !kind.isEmpty {
                var ax = jsonDouble(act, "x", default: 0.5)
                var ay = jsonDouble(act, "y", default: 0.5)
                if ax > 1.5 || ay > 1.5 {
                    ax /= sw
                    ay /= sh
                }
                ax = max(0.0, min(1.0, ax))
                ay = max(0.0, min(1.0, ay))
                let text = jsonStr(act, "text")
                let keys = (act["keys"] as? [String]) ?? []
                let deltaY = jsonDouble(act, "deltaY", default: jsonDouble(act, "dy", default: 0))
                let appName = jsonStr(act, "appName", default: jsonStr(act, "app", default: ""))
                let reason = jsonStr(act, "reason", default: newNarration)
                let risk = jsonStr(act, "risk", default: "low")
                let reqConfirm = jsonBool(act, "requiresConfirmation", default: false)
                    || ["high", "destructive", "critical"].contains(risk.lowercased())

                parsedAction = SkydivePendingAction(
                    kind: kind,
                    x: ax,
                    y: ay,
                    text: text,
                    keys: keys,
                    deltaY: deltaY,
                    appName: appName,
                    reason: reason,
                    risk: risk,
                    requiresConfirmation: reqConfirm
                )
            }
        }

        // Update glowing agent cursor point
        if let cur = jsonDict(d, "cursor") ?? jsonDict(d, "agentCursor") {
            var cx = jsonDouble(cur, "x", default: 0.5)
            var cy = jsonDouble(cur, "y", default: 0.5)
            if cx > 1.5 || cy > 1.5 { cx /= sw; cy /= sh }
            agentCursorPoint = CGPoint(x: max(0, min(1, cx)), y: max(0, min(1, cy)))
        } else if let act = parsedAction, ["click", "double_click", "right_click", "scroll"].contains(act.kind) {
            agentCursorPoint = CGPoint(x: act.x, y: act.y)
        } else if let first = parsedAnns.first {
            let cx = first.kind == "box" ? (first.x + first.w / 2.0) : first.x
            let cy = first.kind == "box" ? (first.y + first.h / 2.0) : first.y
            agentCursorPoint = CGPoint(x: max(0, min(1, cx)), y: max(0, min(1, cy)))
        }

        syncOverlayBoundsAndVisibility()

        // Guide mode stops after updating annotations & narration
        if capturedMode != "act" {
            statusBadge = "Guided · #\(stepCount)"
            if parsedAction?.kind == "done" {
                isContinuousLoop = false
                statusBadge = "Done"
            }
            return
        }

        // Act mode handling
        guard let action = parsedAction else {
            statusBadge = "Observed"
            return
        }

        if action.kind == "done" {
            isContinuousLoop = false
            statusBadge = "Done"
            if newNarration.isEmpty {
                narration = "Goal completed in \(stepCount) step\(stepCount == 1 ? "" : "s")."
            }
            return
        }

        if action.kind == "wait" || action.kind == "none" {
            statusBadge = "Waiting"
            return
        }

        if action.requiresConfirmation {
            pendingConfirmation = action
            isContinuousLoop = false
            statusBadge = "Confirm Action"
            updateHudLayout()
            return
        }

        // Guarded execution requires Accessibility permission
        hasAccessibilityPermission = AXIsProcessTrusted()
        if !hasAccessibilityPermission && action.kind != "open_app" {
            isAccessibilityPromptVisible = true
            isContinuousLoop = false
            statusBadge = "Accessibility Needed"
            narration = "Enable Accessibility for Bunny A in System Settings to execute clicks and typing in Act mode."
            updateHudLayout()
            return
        }

        executeIfCurrent(action)
    }

    func startContinuousLoop() {
        guard !isContinuousLoop else { return }
        isContinuousLoop = true
        statusBadge = "Auto Loop"
        loopTask?.cancel()
        loopTask = Task { @MainActor [weak self] in
            guard let self else { return }
            while self.isContinuousLoop && !Task.isCancelled {
                await self.runSingleStep()
                if !self.isContinuousLoop || Task.isCancelled { break }
                if self.pendingConfirmation != nil || self.shieldedAppNotice != nil {
                    self.isContinuousLoop = false
                    break
                }
                if self.statusBadge == "Done" || self.statusBadge == "Accessibility Needed" || self.statusBadge == "Error" {
                    self.isContinuousLoop = false
                    break
                }
                let delayNs = self.tempoDelayNanoseconds()
                try? await Task.sleep(nanoseconds: delayNs)
            }
            self.isContinuousLoop = false
        }
    }

    func stopContinuousLoop() {
        isContinuousLoop = false
        loopTask?.cancel()
        loopTask = nil
        if !isRunning {
            statusBadge = "Paused"
        }
    }

    func toggleContinuousLoop() {
        if isContinuousLoop {
            stopContinuousLoop()
        } else {
            startContinuousLoop()
        }
    }

    private func tempoDelayNanoseconds() -> UInt64 {
        switch tempo {
        case "deliberate": return 2_400_000_000
        case "fast": return 350_000_000
        default: return 1_000_000_000
        }
    }

    func confirmPendingAction() {
        guard let action = pendingConfirmation else { return }
        pendingConfirmation = nil
        hasAccessibilityPermission = AXIsProcessTrusted()
        if !hasAccessibilityPermission && action.kind != "open_app" {
            isAccessibilityPromptVisible = true
            statusBadge = "Accessibility Needed"
            narration = "Grant Accessibility permission in System Settings before approving desktop actions."
            updateHudLayout()
            return
        }
        executeIfCurrent(action)
        updateHudLayout()
    }

    func dismissPendingAction() {
        guard pendingConfirmation != nil else { return }
        pendingConfirmation = nil
        statusBadge = "Rejected"
        narration = "Proposed action rejected. Adjust your prompt or click Step when ready."
        updateHudLayout()
    }

    func clearAnnotations() {
        annotations = []
        agentCursorPoint = nil
        shieldedAppNotice = nil
        pendingConfirmation = nil
        statusBadge = "Cleared"
        updateHudLayout()
        syncOverlayBoundsAndVisibility()
    }

    func openAccessibilitySettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }

    func refreshAccessibilityPermission() {
        hasAccessibilityPermission = AXIsProcessTrusted()
        if hasAccessibilityPermission {
            isAccessibilityPromptVisible = false
            statusBadge = "Ready"
            narration = "Accessibility enabled! Act mode is ready."
            updateHudLayout()
        }
    }

    // MARK: - Guarded CGEvent & NSWorkspace Execution

    private func executeGuardedAction(_ action: SkydivePendingAction) {
        lastAgentActionAt = Date()
        let displayBounds = CGDisplayBounds(CGMainDisplayID())
        let pt = CGPoint(
            x: displayBounds.origin.x + CGFloat(max(0.0, min(1.0, action.x))) * displayBounds.width,
            y: displayBounds.origin.y + CGFloat(max(0.0, min(1.0, action.y))) * displayBounds.height
        )

        switch action.kind.lowercased() {
        case "click":
            agentCursorPoint = CGPoint(x: action.x, y: action.y)
            postMouseClick(at: pt, button: .left, clickCount: 1)
            statusBadge = "Clicked"

        case "double_click":
            agentCursorPoint = CGPoint(x: action.x, y: action.y)
            postMouseClick(at: pt, button: .left, clickCount: 2)
            statusBadge = "Double-Clicked"

        case "right_click":
            agentCursorPoint = CGPoint(x: action.x, y: action.y)
            postMouseClick(at: pt, button: .right, clickCount: 1)
            statusBadge = "Right-Clicked"

        case "scroll":
            agentCursorPoint = CGPoint(x: action.x, y: action.y)
            if let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left) {
                move.post(tap: .cghidEventTap)
            }
            let dy = Int32(max(-600, min(600, action.deltaY == 0 ? -120 : action.deltaY)))
            if let scroll = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: dy, wheel2: 0, wheel3: 0) {
                scroll.post(tap: .cghidEventTap)
            }
            statusBadge = "Scrolled"

        case "type":
            postUnicodeText(action.text)
            statusBadge = "Typed"

        case "key", "hotkey":
            postKeyCombo(action.keys)
            statusBadge = "Pressed Key"

        case "open_app":
            openApplication(named: action.appName)
            statusBadge = "Opened \(action.appName)"

        default:
            statusBadge = "Skipped (\(action.kind))"
        }

        lastAgentActionAt = Date()
        lastMouseLocation = NSEvent.mouseLocation
    }

    private func postMouseClick(at point: CGPoint, button: CGMouseButton, clickCount: Int64) {
        let downType: CGEventType = button == .right ? .rightMouseDown : .leftMouseDown
        let upType: CGEventType = button == .right ? .rightMouseUp : .leftMouseUp

        if let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: button) {
            move.post(tap: .cghidEventTap)
        }
        for count in 1...max(1, clickCount) {
            if let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: point, mouseButton: button) {
                down.setIntegerValueField(.mouseEventClickState, value: count)
                down.post(tap: .cghidEventTap)
            }
            if let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: point, mouseButton: button) {
                up.setIntegerValueField(.mouseEventClickState, value: count)
                up.post(tap: .cghidEventTap)
            }
        }
    }

    private func postUnicodeText(_ text: String) {
        guard !text.isEmpty else { return }
        for piece in Self.typingChunks(text) {
            var chunk = piece
            if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
                down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
                down.post(tap: .cghidEventTap)
            }
            if let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
                up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: &chunk)
                up.post(tap: .cghidEventTap)
            }
        }
    }

    private func postKeyCombo(_ keys: [String]) {
        guard !keys.isEmpty else { return }
        var flags: CGEventFlags = []
        var primaryKey: CGKeyCode? = nil

        for raw in keys {
            let k = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            switch k {
            case "cmd", "command", "meta", "super": flags.insert(.maskCommand)
            case "shift": flags.insert(.maskShift)
            case "opt", "option", "alt": flags.insert(.maskAlternate)
            case "ctrl", "control": flags.insert(.maskControl)
            default:
                if let code = virtualKeyCode(for: k) {
                    primaryKey = code
                }
            }
        }
        guard let code = primaryKey else { return }
        if let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true) {
            down.flags = flags
            down.post(tap: .cghidEventTap)
        }
        if let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) {
            up.flags = flags
            up.post(tap: .cghidEventTap)
        }
    }

    private func virtualKeyCode(for key: String) -> CGKeyCode? {
        let map: [String: CGKeyCode] = [
            "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
            "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
            "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28,
            "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36, "enter": 36,
            "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45,
            "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51,
            "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126,
        ]
        return map[key]
    }

    private func openApplication(named appName: String) {
        let clean = appName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }

        var targetURL: URL? = nil
        if let byBundle = NSWorkspace.shared.urlForApplication(withBundleIdentifier: clean) {
            targetURL = byBundle
        } else {
            let appBundle = clean.hasSuffix(".app") ? clean : "\(clean).app"
            let searchDirs = [
                "/Applications",
                "/System/Applications",
                "/System/Applications/Utilities",
                "\(FileManager.default.homeDirectoryForCurrentUser.path)/Applications",
            ]
            for dir in searchDirs {
                let candidate = URL(fileURLWithPath: dir).appendingPathComponent(appBundle)
                if FileManager.default.fileExists(atPath: candidate.path) {
                    targetURL = candidate
                    break
                }
            }
        }

        guard let url = targetURL else {
            narration = "Could not locate app \"\(clean)\" in Applications."
            return
        }
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: cfg) { _, _ in }
    }
}

// MARK: - Full-Screen Click-Through Annotation Overlay View (ZERO @State!)

struct SkydiveAnnotationOverlayView: View {
    @ObservedObject var controller: LiveSkydiveController

    private var shouldPulse: Bool {
        controller.isRunning || controller.isContinuousLoop || !controller.annotations.isEmpty || controller.agentCursorPoint != nil
    }

    var body: some View {
        if shouldPulse && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            TimelineView(.periodic(from: .now, by: 1.0 / 24.0)) { context in
                overlayCanvas(time: context.date.timeIntervalSinceReferenceDate)
            }
        } else {
            overlayCanvas(time: 0)
        }
    }

    private func overlayCanvas(time t: Double) -> some View {
        let pulse = 0.5 + 0.5 * sin(t * 3.6)

        return GeometryReader { geo in
            let w = geo.size.width
            let h = geo.size.height

            ZStack(alignment: .topLeading) {
                Color.clear

                // Spatial AR corner frame brackets when Live Skydive is active (design-spatial-ar-readouts)
                if controller.isRunning || controller.isContinuousLoop {
                    let edgeColor = controller.mode == "act" ? BunnyPalette.warning : BunnyPalette.glow
                    SpatialCornerBracketsShape(cornerLength: 28)
                        .stroke(edgeColor.opacity(0.65 + 0.30 * pulse), style: StrokeStyle(lineWidth: 2.5, lineCap: .square))
                        .shadow(color: edgeColor.opacity(0.65), radius: 10)
                        .padding(10)
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(edgeColor.opacity(0.16 + 0.14 * pulse), lineWidth: 1)
                        .padding(10)
                }

                // Annotations
                ForEach(controller.annotations) { ann in
                    annotationNode(ann, screenWidth: w, screenHeight: h, pulse: pulse)
                }

                // Precision Spatial AR Agent Reticle + Live Coordinate Readout
                if let cursor = controller.agentCursorPoint {
                    let cx = CGFloat(cursor.x) * w
                    let cy = CGFloat(cursor.y) * h
                    let cursorColor = controller.mode == "act" ? BunnyPalette.warning : BunnyPalette.glow

                    ZStack {
                        Circle()
                            .stroke(cursorColor.opacity(0.28 + 0.32 * pulse), lineWidth: 1.5)
                            .frame(width: CGFloat(38 + 10 * pulse), height: CGFloat(38 + 10 * pulse))
                        SpatialCrosshairShape()
                            .stroke(cursorColor.opacity(0.95), lineWidth: 1.4)
                            .frame(width: 26, height: 26)
                            .shadow(color: cursorColor.opacity(0.85), radius: 6)
                        Circle()
                            .fill(Color.white)
                            .frame(width: 5, height: 5)
                            .shadow(color: cursorColor, radius: 4)
                        Text(String(format: "%02.0f,%02.0f", cursor.x * 100.0, cursor.y * 100.0))
                            .font(.system(size: 9, weight: .bold, design: .monospaced))
                            .foregroundColor(.white)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 2)
                            .background(BunnyPalette.field.opacity(0.92))
                            .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).stroke(cursorColor.opacity(0.65), lineWidth: 0.8))
                            .offset(x: 28, y: 18)
                    }
                    .position(x: cx, y: cy)
                }
            }
            .frame(width: w, height: h)
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }

    @ViewBuilder
    private func annotationNode(_ ann: SkydiveAnnotation, screenWidth w: CGFloat, screenHeight h: CGFloat, pulse: Double) -> some View {
        let accent = Color(hex: ann.colorHex) ?? Color(red: 0.35, green: 0.78, blue: 1.0)
        let px = CGFloat(ann.x) * w
        let py = CGFloat(ann.y) * h
        let pw = max(28, CGFloat(ann.w) * w)
        let ph = max(24, CGFloat(ann.h) * h)

        switch ann.kind {
        case "circle":
            let diameter = max(44, min(220, max(pw, ph)))
            ZStack {
                Circle()
                    .stroke(accent.opacity(0.35 + 0.3 * pulse), lineWidth: 4)
                    .frame(width: diameter + CGFloat(10 * pulse), height: diameter + CGFloat(10 * pulse))
                Circle()
                    .fill(accent.opacity(0.10))
                    .frame(width: diameter, height: diameter)
                    .overlay(
                        Circle()
                            .stroke(accent, lineWidth: 2.6)
                            .shadow(color: accent.opacity(0.9), radius: 8)
                    )
                if !ann.label.isEmpty {
                    calloutPill(text: ann.label, accent: accent)
                        .offset(y: diameter / 2.0 + 18)
                }
            }
            .position(x: px, y: py)

        case "arrow":
            let endPt = CGPoint(x: px, y: py)
            let dx = ann.w > 0.01 ? CGFloat(ann.w) * w : -72
            let dy = ann.h > 0.01 ? CGFloat(ann.h) * h : -56
            let startPt = CGPoint(
                x: max(24, min(w - 24, endPt.x + dx)),
                y: max(24, min(h - 24, endPt.y + dy))
            )
            ZStack(alignment: .topLeading) {
                SkydiveArrowShape(start: startPt, end: endPt)
                    .stroke(accent, style: StrokeStyle(lineWidth: 3.2, lineCap: .round, lineJoin: .round))
                    .shadow(color: accent.opacity(0.9), radius: 7)
                if !ann.label.isEmpty {
                    calloutPill(text: ann.label, accent: accent)
                        .position(x: startPt.x, y: max(24, startPt.y - 16))
                }
            }

        case "callout":
            VStack(spacing: 4) {
                calloutPill(text: ann.label.isEmpty ? "Look here" : ann.label, accent: accent)
                Circle()
                    .fill(accent)
                    .frame(width: 8, height: 8)
                    .shadow(color: accent, radius: 5)
            }
            .position(x: px, y: max(28, py - 14))

        default:
            // Spatial AR Measurement Bracket Target Box (design-spatial-ar-readouts)
            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(accent.opacity(0.08))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .stroke(accent.opacity(0.32), lineWidth: 1)
                    )
                    .overlay(
                        SpatialCornerBracketsShape(cornerLength: min(16, min(pw, ph) * 0.35))
                            .stroke(accent.opacity(0.85 + 0.15 * pulse), style: StrokeStyle(lineWidth: 2.4, lineCap: .square))
                            .shadow(color: accent.opacity(0.8), radius: 7)
                    )
                    .frame(width: pw, height: ph)

                if !ann.label.isEmpty {
                    calloutPill(text: ann.label, accent: accent)
                        .offset(x: 0, y: -28)
                }
            }
            .position(x: px + pw / 2.0, y: py + ph / 2.0)
        }
    }

    private func calloutPill(text: String, accent: Color) -> some View {
        HStack(spacing: 6) {
            Rectangle()
                .fill(accent)
                .frame(width: 3, height: 11)
                .clipShape(Capsule())
            Text(text)
                .font(.system(size: 11, weight: .semibold, design: .monospaced))
                .foregroundColor(.white)
                .lineLimit(1)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 4.5)
        .background(BunnyPalette.field.opacity(0.95))
        .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 7, style: .continuous)
                .stroke(
                    LinearGradient(
                        colors: [Color.white.opacity(0.28), accent.opacity(0.85), Color.white.opacity(0.10)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1.1
                )
        )
        .shadow(color: Color.black.opacity(0.68), radius: 10, x: 0, y: 3)
    }
}

private struct SpatialCornerBracketsShape: Shape {
    let cornerLength: CGFloat

    func path(in rect: CGRect) -> Path {
        let len = max(6, min(cornerLength, min(rect.width, rect.height) * 0.45))
        var p = Path()
        // Top-left
        p.move(to: CGPoint(x: rect.minX, y: rect.minY + len))
        p.addLine(to: CGPoint(x: rect.minX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.minX + len, y: rect.minY))
        // Top-right
        p.move(to: CGPoint(x: rect.maxX - len, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + len))
        // Bottom-left
        p.move(to: CGPoint(x: rect.minX, y: rect.maxY - len))
        p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        p.addLine(to: CGPoint(x: rect.minX + len, y: rect.maxY))
        // Bottom-right
        p.move(to: CGPoint(x: rect.maxX - len, y: rect.maxY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - len))
        return p
    }
}

private struct SpatialCrosshairShape: Shape {
    func path(in rect: CGRect) -> Path {
        let cx = rect.midX
        let cy = rect.midY
        let gap: CGFloat = 5
        var p = Path()
        p.move(to: CGPoint(x: cx, y: rect.minY))
        p.addLine(to: CGPoint(x: cx, y: cy - gap))
        p.move(to: CGPoint(x: cx, y: cy + gap))
        p.addLine(to: CGPoint(x: cx, y: rect.maxY))
        p.move(to: CGPoint(x: rect.minX, y: cy))
        p.addLine(to: CGPoint(x: cx - gap, y: cy))
        p.move(to: CGPoint(x: cx + gap, y: cy))
        p.addLine(to: CGPoint(x: rect.maxX, y: cy))
        return p
    }
}

private struct SkydiveArrowShape: Shape {
    let start: CGPoint
    let end: CGPoint

    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: start)
        p.addLine(to: end)

        let angle = atan2(end.y - start.y, end.x - start.x)
        let headLen: CGFloat = 14
        let spread: CGFloat = .pi / 6.5

        let wing1 = CGPoint(
            x: end.x - headLen * cos(angle - spread),
            y: end.y - headLen * sin(angle - spread)
        )
        let wing2 = CGPoint(
            x: end.x - headLen * cos(angle + spread),
            y: end.y - headLen * sin(angle + spread)
        )
        p.move(to: wing1)
        p.addLine(to: end)
        p.addLine(to: wing2)
        return p
    }
}

// MARK: - Top-Center Floating HUD View (ZERO @State!)

struct SkydiveFloatingHudView: View {
    @ObservedObject var controller: LiveSkydiveController

    private var latencyText: String {
        guard controller.lastLatencyMs > 0 else { return controller.lastModelName }
        let secs = Double(controller.lastLatencyMs) / 1000.0
        return String(format: "%.1fs · %@", secs, controller.lastModelName)
    }

    private var activeHudOrb: BunnyOrbState? {
        if controller.isVoiceCapturing { return .listening }
        if controller.isRunning || controller.isContinuousLoop {
            return controller.mode == "act" ? .working : .solving
        }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            topControlStrip
            narrationStrip

            if let notice = controller.shieldedAppNotice {
                shieldNoticeBanner(notice)
            }

            if controller.isAccessibilityPromptVisible && !controller.hasAccessibilityPermission {
                accessibilityBanner
            }

            if let pending = controller.pendingConfirmation {
                confirmationBanner(pending)
            }

            promptBar
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(width: skydiveHUDWidth - 16)
        .background(
            ZStack {
                VisualEffectGlass()
                // Black Liquid Glass HUD shell (legible over bright white pages & dark editors alike)
                LinearGradient(
                    colors: [
                        Color(hex: "#1A2540")!,
                        BunnyPalette.elevated,
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                LinearGradient(
                    colors: [Color.white.opacity(0.035), Color.clear],
                    startPoint: .top,
                    endPoint: UnitPoint(x: 0.5, y: 0.34)
                )
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 19, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 19, style: .continuous)
                .strokeBorder(
                    AnyShapeStyle(
                        LinearGradient(
                            colors: controller.pendingConfirmation != nil
                                ? [BunnyPalette.warning.opacity(0.95), BunnyPalette.warning.opacity(0.45), Color.white.opacity(0.10)]
                                : (controller.isRunning || controller.isContinuousLoop
                                    ? [Color.white.opacity(0.30), BunnyPalette.glow.opacity(0.80), Color.white.opacity(0.08)]
                                    : [Color.white.opacity(0.24), BunnyPalette.glow.opacity(0.32), Color.white.opacity(0.06)]),
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    ),
                    lineWidth: 1.15
                )
        )
        .beautifulShadow(.lg)
        .padding(8)
    }

    private var topControlStrip: some View {
        HStack(spacing: 6) {
            HStack(spacing: 6) {
                if let orb = activeHudOrb {
                    ThinkingOrbView(state: orb, size: .compact20)
                } else {
                    Image(systemName: "circle.hexagongrid.fill")
                        .foregroundColor(BunnyPalette.glow)
                        .shadow(color: BunnyPalette.glow.opacity(0.75), radius: 4)
                }
                Text(controller.store?.previewEnabled == true ? controller.displayName : "Skydive")
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .tracking(0.6)
                    .foregroundColor(BunnyPalette.text)
                    .lineLimit(1)
            }

            // Segmented Field Menu: Guide / Act
            HStack(spacing: 2) {
                modePill(id: "guide", label: "Guide", tint: BunnyPalette.action)
                modePill(id: "act", label: "Act", tint: BunnyPalette.warning)
            }
            .padding(2.5)
            .background(BunnyPalette.field.opacity(0.95))
            .clipShape(RoundedRectangle(cornerRadius: 8.5, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8.5, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))

            // Tempo segmented strip
            HStack(spacing: 2) {
                tempoPill(id: "deliberate", label: "Deliberate")
                tempoPill(id: "balanced", label: "Balanced")
                tempoPill(id: "fast", label: "Fast")
            }
            .padding(2.5)
            .background(BunnyPalette.field.opacity(0.95))
            .clipShape(RoundedRectangle(cornerRadius: 8.5, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8.5, style: .continuous).strokeBorder(Color.white.opacity(0.10), lineWidth: 1))

            Spacer(minLength: 2)

            if controller.stepCount > 0 {
                Text(String(format: "S%02d", controller.stepCount))
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .foregroundColor(BunnyPalette.glow)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 3)
                    .background(BunnyPalette.glow.opacity(0.14))
                    .clipShape(Capsule())
            }

            // Privacy Shield toggle
            Button {
                controller.privacyShieldEnabled.toggle()
                if !controller.privacyShieldEnabled {
                    controller.shieldedAppNotice = nil
                    controller.updateHudLayout()
                }
            } label: {
                Label(
                    controller.privacyShieldEnabled ? "Shield" : "Off",
                    systemImage: controller.privacyShieldEnabled ? "lock.shield.fill" : "lock.open"
                )
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(controller.privacyShieldEnabled ? BunnyPalette.positive : BunnyPalette.muted)
                    .padding(.horizontal, 7.5)
                    .padding(.vertical, 3.5)
                    .background(
                        controller.privacyShieldEnabled
                            ? BunnyPalette.positive.opacity(0.16)
                            : BunnyPalette.elevated.opacity(0.8)
                    )
                    .clipShape(Capsule())
                    .overlay(
                        Capsule().strokeBorder(
                            controller.privacyShieldEnabled ? BunnyPalette.positive.opacity(0.32) : Color.white.opacity(0.10),
                            lineWidth: 1
                        )
                    )
            }
            .buttonStyle(.plain)
            .help("Privacy Shield pauses screen capture over password managers")

            Button("Clear") {
                controller.clearAnnotations()
            }
            .buttonStyle(.plain)
            .font(.system(size: 10.5, weight: .medium))
            .foregroundColor(BunnyPalette.muted)
            .padding(.horizontal, 7)
            .padding(.vertical, 3.5)
            .background(BunnyPalette.elevated.opacity(0.8))
            .clipShape(Capsule())

            Button {
                controller.emergencyStop(reason: "manual_stop")
            } label: {
                Text("Stop (Esc×2)")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3.5)
                    .background(
                        (controller.isRunning || controller.isContinuousLoop)
                            ? BunnyPalette.negative
                            : BunnyPalette.negative.opacity(0.55)
                    )
                    .clipShape(Capsule())
            }
            .buttonStyle(.plain)

            Button {
                controller.hideHud()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundColor(BunnyPalette.muted)
                    .frame(width: 22, height: 22)
                    .background(BunnyPalette.elevated.opacity(0.85))
                    .clipShape(Circle())
                    .overlay(Circle().strokeBorder(Color.white.opacity(0.10), lineWidth: 1))
            }
            .buttonStyle(.plain)
            .help("Hide \(controller.displayName) (Control+Space to reopen)")
        }
    }

    private func modePill(id: String, label: String, tint: Color) -> some View {
        let active = controller.mode == id
        return Button {
            controller.mode = id
            if id == "act" {
                controller.hasAccessibilityPermission = AXIsProcessTrusted()
            }
        } label: {
            Text(label)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundColor(active ? BunnyPalette.actionInk : BunnyPalette.muted)
                .padding(.horizontal, 8)
                .padding(.vertical, 3.5)
                .background(active ? tint : Color.clear)
                .clipShape(RoundedRectangle(cornerRadius: 6.5, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func tempoPill(id: String, label: String) -> some View {
        let active = controller.tempo == id
        return Button {
            controller.tempo = id
        } label: {
            Text(label)
                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                .foregroundColor(active ? BunnyPalette.bg : BunnyPalette.muted)
                .padding(.horizontal, 6.5)
                .padding(.vertical, 3.5)
                .background(active ? BunnyPalette.action.opacity(0.85) : Color.clear)
                .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        }
        .buttonStyle(.plain)
        .help("Step pace: \(id.capitalized)")
    }

    private var narrationStrip: some View {
        HStack(spacing: 8) {
            Text(controller.statusBadge)
                .font(.system(size: 10, weight: .bold, design: .monospaced))
                .foregroundColor(controller.isRunning ? BunnyPalette.bg : BunnyPalette.text)
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(controller.isRunning ? BunnyPalette.action : BunnyPalette.elevated)
                .clipShape(Capsule())

            Text(controller.narration)
                .font(.system(size: 11.5))
                .foregroundColor(BunnyPalette.text.opacity(0.92))
                .lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)

            Text(latencyText)
                .font(.system(size: 10, weight: .medium, design: .monospaced))
                .foregroundColor(BunnyPalette.muted)
                .padding(.horizontal, 6)
                .padding(.vertical, 2.5)
                .background(BunnyPalette.field.opacity(0.8))
                .clipShape(Capsule())
        }
    }

    private func shieldNoticeBanner(_ notice: String) -> some View {
        HStack(spacing: 8) {
            Text(notice)
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(BunnyPalette.warning)
                .lineLimit(1)
            Spacer()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(BunnyPalette.warning.opacity(0.14))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(BunnyPalette.warning.opacity(0.45), lineWidth: 1)
        )
    }

    private var accessibilityBanner: some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 11, weight: .semibold))
                .foregroundColor(BunnyPalette.warning)
            Text("Accessibility permission required to click/type in Act mode.")
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(BunnyPalette.warning)
                .lineLimit(1)
            Spacer()
            Button("Open Settings") {
                controller.openAccessibilitySettings()
            }
            .buttonStyle(.plain)
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundColor(.black)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(BunnyPalette.warning)
            .clipShape(Capsule())

            Button("Re-check") {
                controller.refreshAccessibilityPermission()
            }
            .buttonStyle(.plain)
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundColor(BunnyPalette.text)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(BunnyPalette.elevated)
            .clipShape(Capsule())
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(BunnyPalette.warning.opacity(0.14))
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(BunnyPalette.warning.opacity(0.5), lineWidth: 1)
        )
    }

    private func confirmationBanner(_ action: SkydivePendingAction) -> some View {
        let isHighRisk = ["high", "destructive", "critical"].contains(action.risk.lowercased())
        let tone = isHighRisk ? BunnyPalette.negative : BunnyPalette.warning

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Label(
                    isHighRisk ? "High-Risk Action" : "Confirm Guarded Action",
                    systemImage: isHighRisk ? "hand.raised.fill" : "exclamationmark.shield.fill"
                )
                    .font(.system(size: 11, weight: .bold))
                    .foregroundColor(tone)
                Text(action.summaryLine)
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .foregroundColor(BunnyPalette.text)
                    .lineLimit(1)
                Spacer()
                Button("Reject") {
                    controller.dismissPendingAction()
                }
                .buttonStyle(.plain)
                .font(.system(size: 11, weight: .semibold))
                .foregroundColor(.white)
                .padding(.horizontal, 9)
                .padding(.vertical, 4)
                .background(BunnyPalette.negative.opacity(0.85))
                .clipShape(Capsule())

                Button("Approve Once") {
                    controller.confirmPendingAction()
                }
                .buttonStyle(.plain)
                .font(.system(size: 11, weight: .bold))
                .foregroundColor(.black)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(BunnyPalette.positive)
                .clipShape(Capsule())
            }
            if !action.reason.isEmpty {
                Text(action.reason)
                    .font(.system(size: 10.5))
                    .foregroundColor(BunnyPalette.muted)
                    .lineLimit(2)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(tone.opacity(0.16))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(tone.opacity(0.65), lineWidth: 1.2)
        )
    }

    private var promptBar: some View {
        HStack(spacing: 7) {
            TextField(controller.store?.previewEnabled == true ? "What should Quick assistant show or do?" : "Tell Skydive what to show or do… (Enter)", text: $controller.promptDraft)
                .textFieldStyle(.plain)
                .font(.system(size: 12.5))
                .foregroundColor(BunnyPalette.text)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .insetGlassWell(cornerRadius: 9)
                .onSubmit {
                    controller.step()
                }

            Button {
                controller.step()
            } label: {
                HStack(spacing: 5) {
                    if controller.isRunning {
                        ThinkingOrbView(state: controller.mode == "act" ? .working : .solving, size: .compact20)
                    } else {
                        Image(systemName: "arrow.right")
                            .font(.system(size: 10.5, weight: .bold))
                    }
                    Text(controller.isRunning ? "Running" : "Step")
                        .font(.system(size: 11.5, weight: .semibold))
                }
            }
            .buttonStyle(GlassPrimaryButtonStyle())
            .disabled(controller.isRunning)

            Button {
                controller.toggleContinuousLoop()
            } label: {
                Text(controller.isContinuousLoop ? "Auto ●" : "Auto")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundColor(controller.isContinuousLoop ? .black : BunnyPalette.text)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .background(controller.isContinuousLoop ? BunnyPalette.positive : BunnyPalette.elevated)
                    .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
            }
            .buttonStyle(.plain)

            Button {
                controller.toggleVoice()
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: controller.isVoiceCapturing ? "waveform.circle.fill" : "mic.fill")
                        .font(.system(size: 11))
                    Text("⌘D")
                        .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                }
                .foregroundColor(controller.isVoiceCapturing ? .black : BunnyPalette.text)
                .padding(.horizontal, 9)
                .padding(.vertical, 7)
                .background(controller.isVoiceCapturing ? BunnyPalette.positive : BunnyPalette.elevated)
                .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 9, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
            }
            .buttonStyle(.plain)
            .help("Toggle Voice Dictation (⌘D)")
        }
    }
}
