import Foundation

/// Compiled separately against the tagged and candidate clients. No installed application state.
@main struct UpgradeFixture {
    static func main() throws {
        guard let root = ProcessInfo.processInfo.environment["BUNNY_CONFIG_DIRECTORY"],
              root.contains("bunny-upgrade-"), AppConfiguration.configURL.deletingLastPathComponent().path == root
        else { fatalError("Expected an isolated upgrade fixture") }
        let mode = CommandLine.arguments[1]
        let question = "Summarize the Cedar pilot"
        let answer = "Twelve teachers will try offline mode."
        if mode == "seed" {
            precondition(ChatArchive.list().isEmpty)
            var config = AppConfiguration()
            config.notchEdge = "Left"
            config.notchOffsetRatio = 0.31
            config.reducedMotion = true
            config.notchTheme = "HighContrast"
            config.save()
            let messages = [
                ChatMessage(speaker: "You", isUser: true, text: question),
                ChatMessage(speaker: "Bunny", isUser: false, text: answer)
            ]
            try ChatArchive.save(SavedChat(id: UUID(), messages: messages))
        }
        let config = AppConfiguration.load()
        precondition(config.notchEdge == "Left" && config.notchOffsetRatio == 0.31)
        precondition(config.reducedMotion && config.notchTheme == "HighContrast")
        let chats = ChatArchive.list()
        precondition(chats.count == 1 && chats[0].messages.map(\.text) == [question, answer])
        if mode == "rewrite" {
            try ChatArchive.save(chats[0])
            config.save()
        }
        print("PASS", mode, "chat and four non-default preferences", chats[0].id)
    }
}
