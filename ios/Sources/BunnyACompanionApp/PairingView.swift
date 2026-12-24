import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

struct PairingView: View {
    @ObservedObject var store: CompanionStore
    @State private var address = ""
    @State private var pairCode = ""

    private let obsidianBg = Color(red: 7/255, green: 9/255, blue: 15/255)
    private let cardTop = Color(red: 24/255, green: 30/255, blue: 46/255).opacity(0.78)
    private let cardBottom = Color(red: 14/255, green: 18/255, blue: 30/255).opacity(0.86)
    private let fieldBg = Color(red: 10/255, green: 14/255, blue: 24/255).opacity(0.92)
    private let accentGlow = Color(red: 124/255, green: 155/255, blue: 255/255)
    private let actionBlue = Color(red: 77/255, green: 107/255, blue: 255/255)
    private let positiveMint = Color(red: 52/255, green: 211/255, blue: 153/255)
    private let negativeCoral = Color(red: 248/255, green: 113/255, blue: 113/255)

    var body: some View {
        NavigationStack {
            ZStack {
                CompanionAtmosphere()

                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        HStack(spacing: 12) {
                            ZStack {
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .fill(Color(red: 11/255, green: 15/255, blue: 26/255))
                                Image(systemName: "hare.fill")
                                    .font(.system(size: 24, weight: .semibold))
                                    .foregroundStyle(accentGlow)
                            }
                            .frame(width: 48, height: 48)
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .strokeBorder(
                                        LinearGradient(
                                            colors: [Color.white.opacity(0.24), accentGlow.opacity(0.32), Color.white.opacity(0.06)],
                                            startPoint: .topLeading,
                                            endPoint: .bottomTrailing
                                        ),
                                        lineWidth: 1
                                    )
                            )
                            VStack(alignment: .leading, spacing: 2) {
                                Text("BUNNY A COMPANION")
                                    .font(.caption2.monospaced().bold())
                                    .foregroundStyle(Color(red: 152/255, green: 162/255, blue: 184/255))
                                Text("Pair with Workstation")
                                    .font(.title2.bold())
                                    .foregroundStyle(Color(red: 240/255, green: 243/255, blue: 250/255))
                            }
                        }

                        Text("Scan a QR code from your desktop, paste an invite, or enter the HTTPS address and one-time code. Credentials stay strictly in Apple Keychain on this device.")
                            .font(.subheadline)
                            .foregroundStyle(Color(red: 152/255, green: 162/255, blue: 184/255))

                        Button {
                            #if canImport(UIKit)
                            if let clip = UIPasteboard.general.string {
                                if !store.applyPastedInvite(clip) {
                                    store.errorBanner = "Clipboard did not contain a valid Bunny A pairing invite."
                                }
                            } else {
                                store.errorBanner = "Clipboard is empty."
                            }
                            #endif
                        } label: {
                            Label("Paste Pairing Invite", systemImage: "doc.on.clipboard")
                                .font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 12)
                                .background(Color.white.opacity(0.06))
                                .foregroundStyle(accentGlow)
                                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .strokeBorder(accentGlow.opacity(0.32), lineWidth: 1)
                                )
                        }

                        if let notice = store.inviteNotice {
                            HStack(spacing: 8) {
                                Image(systemName: "checkmark.circle.fill").foregroundStyle(positiveMint)
                                Text(notice).font(.footnote).foregroundStyle(positiveMint)
                            }
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(positiveMint.opacity(0.12))
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(positiveMint.opacity(0.35), lineWidth: 1))
                        }

                        VStack(alignment: .leading, spacing: 14) {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("WORKSTATION HTTPS ADDRESS")
                                    .font(.caption2.monospaced().bold())
                                    .foregroundStyle(Color(red: 152/255, green: 162/255, blue: 184/255))
                                TextField("https://your-workstation.example", text: $address)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled(true)
                                    .keyboardType(.URL)
                                    .padding(12)
                                    .background(fieldBg)
                                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
                                    .foregroundStyle(.white)
                                    .onChange(of: address) { newVal in
                                        if newVal.contains("://") && (newVal.contains("#") || newVal.contains("\n")) {
                                            if store.applyPastedInvite(newVal) {
                                                address = store.pendingInviteOrigin
                                                pairCode = store.pendingInviteCode
                                            }
                                        }
                                    }
                            }

                            VStack(alignment: .leading, spacing: 6) {
                                Text("ONE-TIME 10-MINUTE PAIRING CODE")
                                    .font(.caption2.monospaced().bold())
                                    .foregroundStyle(Color(red: 152/255, green: 162/255, blue: 184/255))
                                SecureField("Code shown on Workstation", text: $pairCode)
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled(true)
                                    .padding(12)
                                    .background(fieldBg)
                                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
                                    .foregroundStyle(.white)
                            }
                        }
                        .padding(16)
                        .background(LinearGradient(colors: [cardTop, cardBottom], startPoint: .top, endPoint: .bottom))
                        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .strokeBorder(
                                    LinearGradient(
                                        colors: [Color.white.opacity(0.20), accentGlow.opacity(0.22), Color.white.opacity(0.05)],
                                        startPoint: .topLeading,
                                        endPoint: .bottomTrailing
                                    ),
                                    lineWidth: 1
                                )
                        )

                        if let err = store.errorBanner {
                            Text(err)
                                .font(.footnote)
                                .foregroundStyle(negativeCoral)
                                .padding(10)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(negativeCoral.opacity(0.14))
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(negativeCoral.opacity(0.35), lineWidth: 1))
                        }

                        Button {
                            Task { await store.pair(origin: address, code: pairCode) }
                        } label: {
                            HStack(spacing: 8) {
                                if store.isPairing { CompanionThinkingOrb(mode: .working, size: 20) }
                                Text(store.isPairing ? "Pairing…" : "Pair Securely")
                                    .font(.headline)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                            .background(
                                ZStack {
                                    RoundedRectangle(cornerRadius: 12, style: .continuous).fill(actionBlue)
                                    LinearGradient(colors: [Color.white.opacity(0.22), Color.clear], startPoint: .top, endPoint: .center)
                                }
                            )
                            .foregroundStyle(.white)
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.white.opacity(0.24), lineWidth: 1))
                        }
                        .disabled(store.isPairing || address.isEmpty || pairCode.isEmpty)
                    }
                    .padding(20)
                }
            }
            .onAppear {
                if !store.pendingInviteOrigin.isEmpty { address = store.pendingInviteOrigin }
                if !store.pendingInviteCode.isEmpty { pairCode = store.pendingInviteCode }
            }
            .onChange(of: store.pendingInviteOrigin) { newOrigin in
                if !newOrigin.isEmpty { address = newOrigin }
            }
            .onChange(of: store.pendingInviteCode) { newCode in
                if !newCode.isEmpty { pairCode = newCode }
            }
            .preferredColorScheme(.dark)
        }
    }
}
