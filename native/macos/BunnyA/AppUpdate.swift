import AppKit
import SwiftUI

/// Replacing the app on disk does not change the one that runs. Bunny notices it and starts the new one when the owner says so.

/// Tells one program file from another. A new copy has a new file number, even with the same size and date.
struct ProgramStamp: Equatable {
    let number: Int, size: Int, modified: Date

    init?(path: String) {
        guard let file = try? FileManager.default.attributesOfItem(atPath: path),
              let number = file[.systemFileNumber] as? Int, let size = file[.size] as? Int, let modified = file[.modificationDate] as? Date
        else { return nil }
        self.number = number
        self.size = size
        self.modified = modified
    }
}

enum AppUpdate {
    /// Opens `app` once the process `pid` has ended: a second Bunny closes itself while the first one runs.
    /// Gives up after 20 seconds. The paths are arguments, never part of the script.
    static func relauncher(app: String, after pid: Int32, opener: String = "/usr/bin/open") -> Process {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", "n=0; while /bin/kill -0 \"$1\" 2>/dev/null; do n=$((n+1)); [ $n -gt 200 ] && exit 1; /bin/sleep 0.1; done; exec \"$2\" \"$3\"",
                             "bunny-reopen", String(pid), opener, app]
        return process
    }
}

/// What was typed but not sent, kept while the app is closed.
enum UnsentText {
    private static var file: URL { AppConfiguration.configURL.deletingLastPathComponent().appendingPathComponent("unsent.txt") }

    static func keep(_ text: String) {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { try? FileManager.default.removeItem(at: file); return }
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? Data(text.utf8).write(to: file, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    static func take() -> String {
        defer { try? FileManager.default.removeItem(at: file) }
        return (try? String(contentsOf: file, encoding: .utf8)) ?? ""
    }
}

struct ReopenNotice: View {
    @ObservedObject var store: AppStore
    let onReopen: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "arrow.triangle.2.circlepath").foregroundColor(BunnyPalette.glow)
            Text("A new version of Bunny is installed.").font(.system(size: 12, weight: .medium)).foregroundColor(BunnyPalette.text)
            Text(store.chatSending ? "You can reopen when this answer is finished." : "Your chats and unsent text are kept.")
                .font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
            Spacer(minLength: 8)
            Button("Reopen", action: onReopen)
                .buttonStyle(GlassPrimaryButtonStyle())
                .controlSize(.small)
                .disabled(store.chatSending)
        }
        .padding(.horizontal, 22)
        .padding(.vertical, 7)
        .background(BunnyPalette.elevated)
    }
}
