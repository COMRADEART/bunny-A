import SwiftUI

struct PairingView: View {
    @ObservedObject var store: CompanionStore
    @State private var address = ""
    @State private var pairCode = ""

    var body: some View {
        NavigationStack {
            ZStack {
                Color(red: 10/255, green: 13/255, blue: 22/255).ignoresSafeArea()
                ScrollView {
                    VStack(alignment: .leading, spacing: 18) {
                        HStack(spacing: 12) {
                            Image(systemName: "hare.fill")
                                .font(.system(size: 32))
                                .foregroundStyle(Color(red: 91/255, green: 108/255, blue: 255/255))
                            VStack(alignment: .leading, spacing: 2) {
                                Text("BUNNY A / LOKAM")
                                    .font(.caption.bold())
                                    .foregroundStyle(.secondary)
                                Text("Pair with Workstation")
                                    .font(.title2.bold())
                                    .foregroundStyle(.white)
                            }
                        }

                        Text("Secure companion pairing over HTTPS. Model work and consequential approvals stay on your desktop workstation. Credentials are stored only in Apple Keychain on this device.")
                            .font(.subheadline)
                            .foregroundStyle(Color(red: 154/255, green: 163/255, blue: 184/255))

                        VStack(alignment: .leading, spacing: 8) {
                            Text("Workstation HTTPS Gateway Address")
                                .font(.caption.bold())
                                .foregroundStyle(.secondary)
                            TextField("https://your-workstation.example", text: $address)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled(true)
                                .keyboardType(.URL)
                                .padding(12)
                                .background(Color(red: 13/255, green: 17/255, blue: 29/255))
                                .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color(red: 42/255, green: 53/255, blue: 80/255)))
                                .cornerRadius(10)
                                .foregroundStyle(.white)
                        }

                        VStack(alignment: .leading, spacing: 8) {
                            Text("One-Time 10-Minute Pairing Code")
                                .font(.caption.bold())
                                .foregroundStyle(.secondary)
                            SecureField("Code shown on Workstation", text: $pairCode)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled(true)
                                .padding(12)
                                .background(Color(red: 13/255, green: 17/255, blue: 29/255))
                                .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color(red: 42/255, green: 53/255, blue: 80/255)))
                                .cornerRadius(10)
                                .foregroundStyle(.white)
                        }

                        if let err = store.errorBanner {
                            Text(err)
                                .font(.footnote)
                                .foregroundStyle(Color(red: 229/255, green: 72/255, blue: 77/255))
                                .padding(10)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color(red: 229/255, green: 72/255, blue: 77/255).opacity(0.15))
                                .cornerRadius(8)
                        }

                        Button {
                            Task { await store.pair(origin: address, code: pairCode) }
                        } label: {
                            HStack {
                                if store.isPairing { ProgressView().tint(.white) }
                                Text(store.isPairing ? "Pairing…" : "Pair Securely")
                                    .font(.headline)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 14)
                            .background(Color(red: 74/255, green: 91/255, blue: 224/255))
                            .foregroundStyle(.white)
                            .cornerRadius(12)
                        }
                        .disabled(store.isPairing || address.isEmpty || pairCode.isEmpty)
                    }
                    .padding(20)
                }
            }
            .preferredColorScheme(.dark)
        }
    }
}
