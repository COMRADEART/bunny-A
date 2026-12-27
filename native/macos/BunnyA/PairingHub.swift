import AppKit
import CoreImage
import CoreImage.CIFilterBuiltins
import SwiftUI

// MARK: - Pairing Invite Codec & QR Generator (CLT-Safe — ZERO @State or Macros)

enum MacPairingInvite {
    static func normalizeHttpsOrigin(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let comps = URLComponents(string: trimmed),
              let scheme = comps.scheme?.lowercased(), scheme == "https",
              let host = comps.host?.lowercased(), !host.isEmpty,
              comps.user == nil, comps.password == nil,
              comps.query == nil, comps.fragment == nil,
              (comps.path.isEmpty || comps.path == "/") else {
            return nil
        }
        if host == "localhost" || host.hasSuffix(".localhost") || host.hasPrefix("127.") || host == "0.0.0.0" || host == "[::1]" || host == "[::]" {
            return nil
        }
        var out = URLComponents()
        out.scheme = "https"
        out.host = host
        if let p = comps.port, p != 443 { out.port = p }
        return out.string
    }

    static func isValidCode(_ code: String) -> Bool {
        let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 8 && trimmed.count <= 100 else { return false }
        return trimmed.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil
    }

    static func links(origin: String, code: String) -> (httpsLink: String, nativeLink: String, inviteText: String)? {
        guard let normalized = normalizeHttpsOrigin(origin), isValidCode(code) else { return nil }
        let cleanCode = code.trimmingCharacters(in: .whitespacesAndNewlines)
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        let encOrigin = normalized.addingPercentEncoding(withAllowedCharacters: allowed) ?? normalized
        let encCode = cleanCode.addingPercentEncoding(withAllowedCharacters: allowed) ?? cleanCode
        let httpsLink = "\(normalized)/?companion=1#pair=\(encCode)"
        let nativeLink = "bunnya://pair#origin=\(encOrigin)&code=\(encCode)"
        let inviteText = [
            "Bunny A Pairing Invite",
            "Address: \(normalized)",
            "Code: \(cleanCode)",
            "Link: \(httpsLink)",
        ].joined(separator: "\n")
        return (httpsLink, nativeLink, inviteText)
    }

    static func generateQRImage(from text: String) -> NSImage? {
        guard let data = text.data(using: .utf8) else { return nil }
        let filter = CIFilter.qrCodeGenerator()
        filter.message = data
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        let ctx = CIContext()
        guard let cg = ctx.createCGImage(scaled, from: scaled.extent) else { return nil }
        return NSImage(cgImage: cg, size: NSSize(width: scaled.extent.width, height: scaled.extent.height))
    }

    static func inferPlatform(_ name: String) -> (label: String, icon: String) {
        let lower = name.lowercased()
        if lower.contains("iphone") || lower.contains("ipad") || lower.contains("ios") || lower.contains("apple") {
            return ("iOS", "iphone")
        }
        if lower.contains("android") || lower.contains("pixel") || lower.contains("samsung") || lower.contains("galaxy") {
            return ("Android", "candybarphone")
        }
        return ("Web", "globe")
    }

    static func presence(lastSeenMs: Double?, revoked: Bool, nowMs: Double) -> (label: String, color: Color, online: Bool) {
        if revoked { return ("REVOKED", BunnyPalette.negative, false) }
        guard let seen = lastSeenMs, seen > 0 else {
            return ("NEVER SYNCED", BunnyPalette.subtle, false)
        }
        if nowMs - seen <= 90_000 {
            return ("ONLINE", BunnyPalette.positive, true)
        }
        return ("IDLE", BunnyPalette.muted, false)
    }

    static func relativeAgo(ms: Double?, nowMs: Double) -> String {
        guard let t = ms, t > 0 else { return "never" }
        let secs = max(0, Int((nowMs - t) / 1000))
        if secs < 10 { return "just now" }
        if secs < 60 { return "\(secs)s ago" }
        let mins = secs / 60
        if mins < 60 { return "\(mins)m ago" }
        let hrs = mins / 60
        if hrs < 24 { return "\(hrs)h ago" }
        return "\(hrs / 24)d ago"
    }

    static func formatCountdown(remainingSecs: Int) -> String {
        let clamped = max(0, remainingSecs)
        return String(format: "%02d:%02d", clamped / 60, clamped % 60)
    }
}

// MARK: - Unified Cross-App Connection & QR Pairing Hub

struct MacPairingHubView: View {
    @ObservedObject var store: AppStore
    var now = Date()

    var body: some View {
        let nowMs = now.timeIntervalSince1970 * 1000
        let activeDevices = store.devices.filter { !jsonBool($0, "revoked") }
        let onlineCount = activeDevices.filter { d in
            let seen = d["lastSeenAt"] as? Double ?? (d["lastSeenAt"] as? Int).map(Double.init)
            return MacPairingInvite.presence(lastSeenMs: seen, revoked: false, nowMs: nowMs).online
        }.count
        let pairLinks = store.lastPairCode.flatMap { code in
            store.remoteUrl.isEmpty ? nil : MacPairingInvite.links(origin: store.remoteUrl, code: code)
        }

        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                SectionHeadingBar(
                    title: "Device Pairing & Sync Hub",
                    subtitle: "Desktop Host ↔ iOS Companion ↔ Android Companion"
                ) {
                    Button {
                        Task {
                            let res = await store.sendCommand("pairing.create", data: [:])
                            let code = jsonStr(res.data, "pairCode", default: jsonStr(jsonDict(res.data, "data") ?? [:], "pairCode"))
                            if !code.isEmpty {
                                store.lastPairCode = code
                                store.lastPairExpiresAt = Date().addingTimeInterval(600)
                                store.showToast("10-minute pairing code ready")
                            } else {
                                store.showToast("Pairing failed: \(res.error ?? "error")")
                            }
                            await store.refreshState()
                        }
                    } label: {
                        Label("Generate 10-Min Pairing Code", systemImage: "qrcode")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .buttonStyle(GlassPrimaryButtonStyle())
                    .disabled(!store.connected)
                }

                // 3-Card Ecosystem Overview Strip
                HStack(spacing: 12) {
                    GlassCard(cornerRadius: 12, padding: 12, elevation: .sm, interactive: true) {
                        VStack(alignment: .leading, spacing: 4) {
                            VStack(alignment: .leading, spacing: 5) {
                                Image(systemName: "desktopcomputer")
                                    .foregroundColor(store.connected ? BunnyPalette.positive : BunnyPalette.negative)
                                Text("Desktop Host").font(.system(size: 11.5, weight: .semibold))
                                StatusBadgePill(
                                    text: store.connected ? (store.eventsConnected ? "LIVE SSE" : "POLL") : "OFFLINE",
                                    color: store.connected ? BunnyPalette.positive : BunnyPalette.negative,
                                    showDot: store.connected
                                )
                            }
                            Text(store.connected ? "epoch \(store.hostEpoch.prefix(8))" : "Not connected")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundColor(BunnyPalette.muted)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    GlassCard(cornerRadius: 12, padding: 12, elevation: .sm, interactive: true) {
                        VStack(alignment: .leading, spacing: 4) {
                            VStack(alignment: .leading, spacing: 5) {
                                Image(systemName: "lock.shield.fill")
                                    .foregroundColor(store.remoteConfigured && !store.remoteUrl.isEmpty ? BunnyPalette.glow : BunnyPalette.warning)
                                Text("HTTPS Gateway").font(.system(size: 11.5, weight: .semibold))
                                StatusBadgePill(
                                    text: store.remoteConfigured && !store.remoteUrl.isEmpty ? "READY" : "UNSET",
                                    color: store.remoteConfigured && !store.remoteUrl.isEmpty ? BunnyPalette.glow : BunnyPalette.warning
                                )
                            }
                            Text(store.remoteUrl.isEmpty ? "Configure URL below" : store.remoteUrl)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundColor(BunnyPalette.muted)
                                .lineLimit(1)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }

                    GlassCard(cornerRadius: 12, padding: 12, elevation: .sm, interactive: true) {
                        VStack(alignment: .leading, spacing: 4) {
                            VStack(alignment: .leading, spacing: 5) {
                                Image(systemName: "iphone.and.arrow.forward")
                                    .foregroundColor(onlineCount > 0 ? BunnyPalette.positive : BunnyPalette.muted)
                                Text("Companions").font(.system(size: 11.5, weight: .semibold))
                                StatusBadgePill(
                                    text: "\(onlineCount) ONLINE",
                                    color: onlineCount > 0 ? BunnyPalette.positive : BunnyPalette.muted,
                                    showDot: onlineCount > 0
                                )
                            }
                            Text("\(activeDevices.count) active · \(store.devices.count) total")
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundColor(BunnyPalette.muted)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }

                // Active Pairing Code & QR Card with Live Countdown
                if let code = store.lastPairCode {
                    TimelineView(.periodic(from: .now, by: 1.0)) { context in
                        let expires = store.lastPairExpiresAt ?? context.date.addingTimeInterval(600)
                        let rem = Int(expires.timeIntervalSince(context.date))
                        let expired = rem <= 0
                        let fraction = max(0.0, min(1.0, Double(rem) / 600.0))
                        let tone: Color = expired ? BunnyPalette.negative : (rem <= 120 ? BunnyPalette.warning : BunnyPalette.positive)

                        GlassCard(cornerRadius: 14, padding: 16, elevation: .md, accentTint: tone) {
                            VStack(alignment: .leading, spacing: 12) {
                                HStack {
                                    Label(
                                        expired ? "Pairing Code Expired" : "Active Pairing Invite",
                                        systemImage: expired ? "clock.badge.xmark" : "qrcode.viewfinder"
                                    )
                                    .font(.system(size: 13.5, weight: .semibold))
                                    .foregroundColor(tone)
                                    Spacer()
                                    StatusBadgePill(
                                        text: expired ? "EXPIRED" : "EXPIRES IN \(MacPairingInvite.formatCountdown(remainingSecs: rem))",
                                        color: tone,
                                        showDot: !expired
                                    )
                                }

                                GeometryReader { geo in
                                    ZStack(alignment: .leading) {
                                        Capsule().fill(Color.white.opacity(0.08)).frame(height: 4)
                                        Capsule().fill(tone).frame(width: max(0, geo.size.width * fraction), height: 4)
                                    }
                                }
                                .frame(height: 4)

                                HStack(alignment: .top, spacing: 16) {
                                    if let links = pairLinks, !expired {
                                        let qrTarget = store.pairQrMode == "ios" ? links.nativeLink : links.httpsLink
                                        if let qrImg = MacPairingInvite.generateQRImage(from: qrTarget) {
                                            VStack(spacing: 6) {
                                                Image(nsImage: qrImg)
                                                    .interpolation(.none)
                                                    .resizable()
                                                    .scaledToFit()
                                                    .frame(width: 152, height: 152)
                                                    .padding(10)
                                                    .background(Color.white)
                                                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                                Text(store.pairQrMode == "ios" ? "iPhone Camera → Bunny-A" : "Android / Web Camera")
                                                    .font(.system(size: 10, design: .monospaced))
                                                    .foregroundColor(BunnyPalette.subtle)
                                            }
                                        }
                                    }

                                    VStack(alignment: .leading, spacing: 10) {
                                        if pairLinks != nil && !expired {
                                            HStack(spacing: 6) {
                                                Button("Android / Web (https://)") {
                                                    store.pairQrMode = "https"
                                                }
                                                .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.action, active: store.pairQrMode == "https"))
                                                Button("iOS App (bunnya://)") {
                                                    store.pairQrMode = "ios"
                                                }
                                                .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.glow, active: store.pairQrMode == "ios"))
                                            }
                                        }

                                        VStack(alignment: .leading, spacing: 3) {
                                            Text("ONE-TIME CODE")
                                                .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                                .foregroundColor(BunnyPalette.subtle)
                                            Text(code)
                                                .font(.system(size: 22, weight: .bold, design: .monospaced))
                                                .foregroundColor(expired ? BunnyPalette.muted : BunnyPalette.text)
                                                .textSelection(.enabled)
                                        }
                                        .padding(10)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .insetGlassWell(cornerRadius: 10)

                                        Text("Codes are placed only in URL #fragments (never query params) and require confirmation on the phone.")
                                            .font(.system(size: 11))
                                            .foregroundColor(BunnyPalette.muted)

                                        HStack(spacing: 8) {
                                            Button {
                                                NSPasteboard.general.clearContents()
                                                NSPasteboard.general.setString(code, forType: .string)
                                                store.showToast("Pairing code copied")
                                            } label: {
                                                Label("Copy Code", systemImage: "doc.on.doc")
                                                    .font(.system(size: 11.5, weight: .medium))
                                            }
                                            .buttonStyle(GlassSecondaryButtonStyle())

                                            if let links = pairLinks, !expired {
                                                Button {
                                                    NSPasteboard.general.clearContents()
                                                    NSPasteboard.general.setString(links.inviteText, forType: .string)
                                                    store.showToast("Full invite copied for iOS & Android")
                                                } label: {
                                                    Label("Copy Full Invite", systemImage: "doc.on.clipboard")
                                                        .font(.system(size: 11.5, weight: .medium))
                                                }
                                                .buttonStyle(GlassSecondaryButtonStyle())

                                                Button {
                                                    let link = store.pairQrMode == "ios" ? links.nativeLink : links.httpsLink
                                                    NSPasteboard.general.clearContents()
                                                    NSPasteboard.general.setString(link, forType: .string)
                                                    store.showToast(store.pairQrMode == "ios" ? "iOS deep link copied" : "HTTPS invite link copied")
                                                } label: {
                                                    Label("Copy Link", systemImage: "link")
                                                        .font(.system(size: 11.5, weight: .medium))
                                                }
                                                .buttonStyle(GlassSecondaryButtonStyle())
                                            }
                                        }
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                        }
                    }
                }

                PhoneSetupGuide(store: store)

                // HTTPS Remote Gateway Configuration
                GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Label("Use your own HTTPS address", systemImage: "network")
                                .font(.system(size: 13, weight: .semibold))
                            Spacer()
                            if !store.remoteUrl.isEmpty {
                                Button {
                                    NSPasteboard.general.clearContents()
                                    NSPasteboard.general.setString(store.remoteUrl, forType: .string)
                                    store.showToast("Gateway URL copied")
                                } label: {
                                    Label("Copy URL", systemImage: "doc.on.doc")
                                        .font(.system(size: 11))
                                }
                                .buttonStyle(.borderless)
                                .foregroundColor(BunnyPalette.glow)
                            }
                        }
                        HStack(spacing: 8) {
                            TextField("https://your-mac.tailnet.ts.net", text: $store.remoteGatewayDraft)
                                .glassInputWell()
                                .font(.system(size: 12, design: .monospaced))
                            Button("Save Gateway") {
                                let url = store.remoteGatewayDraft
                                Task { await store.configureRemoteGateway(url: url, enabled: true) }
                            }
                            .buttonStyle(GlassPrimaryButtonStyle())
                            .disabled(MacPairingInvite.normalizeHttpsOrigin(store.remoteGatewayDraft) == nil || !store.connected)
                        }
                        Text("QR codes and native iOS/Android invite links use this HTTPS origin. Loopback and http:// addresses are rejected.")
                            .font(.system(size: 11))
                            .foregroundColor(BunnyPalette.subtle)
                    }
                }

                // Paired Devices Roster
                GlassCard(cornerRadius: 14, padding: 14, elevation: .sm) {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Paired Companion Devices (\(store.devices.count))")
                            .font(.system(size: 13.5, weight: .semibold))
                        if store.devices.isEmpty {
                            Text("No paired devices yet. Generate a 10-minute code above and scan the QR from iOS or Android.")
                                .font(.system(size: 12))
                                .foregroundColor(BunnyPalette.muted)
                        }
                        ForEach(Array(store.devices.enumerated()), id: \.offset) { _, d in
                            let id = jsonStr(d, "id")
                            let name = jsonStr(d, "name", default: id)
                            let revoked = jsonBool(d, "revoked")
                            let seenMs = d["lastSeenAt"] as? Double ?? (d["lastSeenAt"] as? Int).map(Double.init)
                            let plat = MacPairingInvite.inferPlatform(name)
                            let pres = MacPairingInvite.presence(lastSeenMs: seenMs, revoked: revoked, nowMs: nowMs)

                            HStack(spacing: 12) {
                                Image(systemName: plat.icon)
                                    .font(.system(size: 16))
                                    .foregroundColor(revoked ? BunnyPalette.subtle : BunnyPalette.glow)
                                    .frame(width: 34, height: 34)
                                    .insetGlassWell(cornerRadius: 9)

                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 7) {
                                        Text(name).font(.system(size: 13, weight: .semibold))
                                        Text(plat.label)
                                            .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                            .foregroundColor(BunnyPalette.muted)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 1.5)
                                            .background(Color.white.opacity(0.06))
                                            .cornerRadius(5)
                                        StatusBadgePill(text: pres.label, color: pres.color, showDot: pres.online)
                                    }
                                    Text("ID \(id.prefix(8)) · last seen \(MacPairingInvite.relativeAgo(ms: seenMs, nowMs: nowMs))")
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundColor(BunnyPalette.muted)
                                }
                                Spacer()
                                Button("Revoke") {
                                    Task {
                                        let result = await store.sendCommand("device.revoke", data: ["id": id])
                                        if !result.ok { store.showToast("Revoke failed: " + (result.error ?? "Refresh and try again")) }
                                        await store.refreshState()
                                    }
                                }
                                .disabled(revoked)
                                .tint(BunnyPalette.negative)
                            }
                            .padding(10)
                            .insetGlassWell(cornerRadius: 10)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(18)
        }
    }
}
