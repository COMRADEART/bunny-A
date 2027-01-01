import AppKit
import PDFKit
import SwiftUI
import UniformTypeIdentifiers

/// Files and pictures dropped into the chat. They are read on this Mac; the Host looks for passwords before it keeps a copy.
enum ChatFiles {
    static let folder = "@skydrive:Chat-files/"
    static let most = 4
    struct Refused: LocalizedError { let why: String; var errorDescription: String? { why } }
    struct Ready { let name: String; let content: String; let encoding: String }

    static func isDropped(_ ref: String) -> Bool { ref.hasPrefix(folder) }

    /// What a chip says: the name without the folder and without the sign that tells versions apart.
    static func label(_ ref: String) -> String {
        guard isDropped(ref) else { return ref }
        return String(ref.dropFirst(folder.count)).replacingOccurrences(of: #"-[0-9a-f]{8}(?=\.|$| )"#, with: "", options: .regularExpression)
    }
    static func icon(_ ref: String) -> String {
        let name = ref.lowercased()
        if isDropped(ref) { return name.contains(".jpg") ? "photo" : "doc.text.fill" }
        return ref.hasPrefix("@skydrive:") ? "externaldrive.fill" : ref.hasPrefix("@project:") ? "folder.fill" : ref.hasPrefix("Memory: ") ? "brain" : "doc.text.fill"
    }

    static func read(_ url: URL) throws -> Ready {
        let name = url.lastPathComponent, stem = url.deletingPathExtension().lastPathComponent
        let facts = try url.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey, .contentTypeKey])
        if facts.isDirectory == true && facts.contentType?.conforms(to: .rtfd) != true { throw Refused(why: "\(name) is a folder. Add folders as a project instead.") }
        guard (facts.fileSize ?? 0) <= 50_000_000 else { throw Refused(why: "\(name) is larger than 50 MB.") }
        let type = facts.contentType ?? UTType(filenameExtension: url.pathExtension) ?? .data
        if type.conforms(to: .image), !type.conforms(to: .svg) {
            guard let image = NSImage(contentsOf: url) else { throw Refused(why: "\(name) could not be opened as a picture.") }
            return try picture(image, name: stem)
        }
        if type.conforms(to: .pdf) {
            guard let pdf = PDFDocument(url: url), !pdf.isLocked else { throw Refused(why: "\(name) is locked or damaged.") }
            let text = (0..<pdf.pageCount).compactMap { page in pdf.page(at: page)?.string.map { "[Page \(page + 1)]\n\($0)" } }.joined(separator: "\n\n")
            guard (pdf.string ?? "").contains(where: { !$0.isWhitespace }) else { throw Refused(why: "\(name) holds only scanned pages, no text. Drop a picture of the page instead.") }
            return try words(text, name: "\(stem).pdf.txt")
        }
        if ["docx", "doc", "rtf", "rtfd", "odt"].contains(url.pathExtension.lowercased()) {
            guard let text = try? NSAttributedString(url: url, options: [:], documentAttributes: nil).string else { throw Refused(why: "\(name) could not be read.") }
            return try words(text, name: "\(name).txt")
        }
        guard let text = String(data: try Data(contentsOf: url), encoding: .utf8), !text.contains("\0") else { throw Refused(why: "Bunny cannot read \(name). Text, code, PDF, Word files and pictures work.") }
        return try words(text, name: name)
    }

    private static func words(_ text: String, name: String) throws -> Ready {
        guard text.contains(where: { !$0.isWhitespace }) else { throw Refused(why: "\(name) is empty.") }
        // No local model holds more; the Host takes the part that fits.
        return Ready(name: name, content: String(text.prefix(400_000)), encoding: "utf8")
    }

    /// Small enough for a model and for every picture format the Mac can open.
    static func picture(_ image: NSImage, name: String) throws -> Ready {
        guard let source = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else { throw Refused(why: "This picture could not be read.") }
        let scale = min(1, 1_600 / CGFloat(max(source.width, source.height)))
        let wide = max(1, Int(CGFloat(source.width) * scale)), high = max(1, Int(CGFloat(source.height) * scale))
        guard let canvas = CGContext(data: nil, width: wide, height: high, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { throw Refused(why: "This picture could not be read.") }
        let all = CGRect(x: 0, y: 0, width: wide, height: high)
        canvas.setFillColor(.white); canvas.fill(all)
        canvas.interpolationQuality = .high
        canvas.draw(source, in: all)
        guard let made = canvas.makeImage(), let data = NSBitmapImageRep(cgImage: made).representation(using: .jpeg, properties: [.compressionFactor: 0.85]) else { throw Refused(why: "This picture could not be read.") }
        return Ready(name: "\(name).jpg", content: data.base64EncodedString(), encoding: "base64")
    }

    /// What lies on the clipboard or is being dragged: files first, then a bare picture such as a screenshot.
    @MainActor static func take(_ board: NSPasteboard, _ store: AppStore) -> Bool {
        let urls = (board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
        if !urls.isEmpty { Task { await store.attach(urls) }; return true }
        guard board.string(forType: .string) == nil, let image = NSImage(pasteboard: board) else { return false }
        Task { await store.attach(image) }
        return true
    }
}

extension AppStore {
    func attach(_ urls: [URL]) async {
        for url in urls {
            await attach { try ChatFiles.read(url) }
        }
    }
    func attach(_ image: NSImage) async {
        guard let data = image.tiffRepresentation else { return showToast("This picture could not be read.", failed: true) }
        await attach {
            guard let copy = NSImage(data: data) else { throw ChatFiles.Refused(why: "This picture could not be read.") }
            return try ChatFiles.picture(copy, name: "Picture")
        }
    }
    private func attach(_ read: @escaping @Sendable () throws -> ChatFiles.Ready) async {
        guard connected else { return showToast("Bunny Host is not connected yet", failed: true) }
        guard composerAttachments.count < ChatFiles.most else { return showToast("A question can have \(ChatFiles.most) files. Remove one first.", failed: true) }
        let chat = currentChatId
        attachingFiles += 1
        defer { attachingFiles -= 1 }
        do {
            let file = try await Task.detached(priority: .userInitiated, operation: read).value
            let kept = await sendCommand("composer.file", data: ["name": file.name, "content": file.content, "encoding": file.encoding])
            let ref = jsonStr(jsonDict(kept.data, "data") ?? kept.data, "ref")
            guard kept.ok, !ref.isEmpty else { return showToast(kept.error ?? "The file could not be added.", seconds: 7, failed: true) }
            guard chat == currentChatId else { return showToast("The chat was changed, so the file was not added.", failed: true) }
            addComposerAttachment(ref)
        } catch { showToast(error.localizedDescription, seconds: 7, failed: true) }
    }
    func chooseChatFiles() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.prompt = "Add"
        guard panel.runModal() == .OK else { return }
        let urls = panel.urls
        Task { await attach(urls) }
    }
}
