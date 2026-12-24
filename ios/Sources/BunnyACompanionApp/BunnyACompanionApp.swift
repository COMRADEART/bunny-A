import SwiftUI

@main
struct BunnyACompanionApp: App {
    @StateObject private var store = CompanionStore()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ZStack {
                if store.session == nil {
                    PairingView(store: store)
                } else {
                    CompanionTabsView(store: store)
                }

                // App-switcher privacy curtain when backgrounded (iOS equivalent of FLAG_SECURE on pairing/credentials)
                if scenePhase != .active {
                    Color(red: 10/255, green: 13/255, blue: 22/255)
                        .ignoresSafeArea()
                        .overlay(
                            VStack(spacing: 10) {
                                Image(systemName: "lock.shield.fill")
                                    .font(.system(size: 44))
                                    .foregroundStyle(Color(red: 91/255, green: 108/255, blue: 255/255))
                                Text("Bunny A Protected")
                                    .font(.headline)
                                    .foregroundStyle(.white)
                            }
                        )
                }
            }
            .onOpenURL { url in
                store.handleIncomingURL(url)
            }
            .onChange(of: scenePhase) { newPhase in
                if newPhase == .active {
                    store.startPolling()
                } else {
                    store.stopPolling()
                }
            }
        }
    }
}
