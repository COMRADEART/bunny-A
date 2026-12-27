import SwiftUI

/// Collapsible workspace sidebar (ChatGPT / Gemini / Claude style). Implemented by SU-B.
struct WorkspaceSidebar: View {
    @ObservedObject var store: AppStore
    let onToggleNotch: () -> Void
    let onToggleLiveSkydive: () -> Void
    let onQuit: () -> Void

    var body: some View { EmptyView() }
}
