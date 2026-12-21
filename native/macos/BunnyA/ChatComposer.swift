import AppKit
import SwiftUI

// MARK: - Markdown Block Parser & Renderer (Zero-Dependency, CLT-Safe — No @State Macros)

enum MarkdownBlock: Identifiable {
    case heading(id: Int, level: Int, text: String)
    case codeBlock(id: Int, language: String, code: String)
    case bullet(id: Int, text: String)
    case numbered(id: Int, index: String, text: String)
    case quote(id: Int, text: String)
    case divider(id: Int)
    case paragraph(id: Int, text: String)

    var id: Int {
        switch self {
        case .heading(let id, _, _),
             .codeBlock(let id, _, _),
             .bullet(let id, _),
             .numbered(let id, _, _),
             .quote(let id, _),
             .divider(let id),
             .paragraph(let id, _):
            return id
        }
    }
}

enum MarkdownParser {
    static func parse(_ source: String) -> [MarkdownBlock] {
        let lines = source.components(separatedBy: "\n")
        var blocks: [MarkdownBlock] = []
        var nextId = 0
        var inFence = false
        var fenceLang = ""
        var fenceLines: [String] = []
        var paraLines: [String] = []

        func flushParagraph() {
            let joined = paraLines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty {
                blocks.append(.paragraph(id: nextId, text: joined))
                nextId += 1
            }
            paraLines.removeAll()
        }

        for rawLine in lines {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)

            if trimmed.hasPrefix("```") {
                if !inFence {
                    flushParagraph()
                    inFence = true
                    fenceLang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                    fenceLines.removeAll()
                } else {
                    blocks.append(.codeBlock(id: nextId, language: fenceLang, code: fenceLines.joined(separator: "\n")))
                    nextId += 1
                    inFence = false
                    fenceLang = ""
                    fenceLines.removeAll()
                }
                continue
            }

            if inFence {
                fenceLines.append(rawLine)
                continue
            }

            if trimmed.isEmpty {
                flushParagraph()
                continue
            }

            if trimmed == "---" || trimmed == "***" || trimmed == "___" {
                flushParagraph()
                blocks.append(.divider(id: nextId))
                nextId += 1
                continue
            }

            if trimmed.hasPrefix("### ") {
                flushParagraph()
                blocks.append(.heading(id: nextId, level: 3, text: String(trimmed.dropFirst(4))))
                nextId += 1
                continue
            }
            if trimmed.hasPrefix("## ") {
                flushParagraph()
                blocks.append(.heading(id: nextId, level: 2, text: String(trimmed.dropFirst(3))))
                nextId += 1
                continue
            }
            if trimmed.hasPrefix("# ") {
                flushParagraph()
                blocks.append(.heading(id: nextId, level: 1, text: String(trimmed.dropFirst(2))))
                nextId += 1
                continue
            }

            if trimmed.hasPrefix("> ") {
                flushParagraph()
                blocks.append(.quote(id: nextId, text: String(trimmed.dropFirst(2))))
                nextId += 1
                continue
            }

            if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") || trimmed.hasPrefix("• ") {
                flushParagraph()
                blocks.append(.bullet(id: nextId, text: String(trimmed.dropFirst(2))))
                nextId += 1
                continue
            }

            if let dotIdx = trimmed.firstIndex(of: "."),
               dotIdx > trimmed.startIndex,
               trimmed.distance(from: trimmed.startIndex, to: dotIdx) <= 3 {
                let prefix = String(trimmed[..<dotIdx])
                let afterDot = trimmed.index(after: dotIdx)
                if prefix.allSatisfy(\.isNumber), afterDot < trimmed.endIndex, trimmed[afterDot] == " " {
                    flushParagraph()
                    let rest = String(trimmed[trimmed.index(after: afterDot)...])
                    blocks.append(.numbered(id: nextId, index: prefix, text: rest))
                    nextId += 1
                    continue
                }
            }

            paraLines.append(rawLine)
        }

        if inFence {
            // Unclosed fence while streaming: render live code card!
            blocks.append(.codeBlock(id: nextId, language: fenceLang, code: fenceLines.joined(separator: "\n")))
        } else {
            flushParagraph()
        }
        return blocks
    }
}

struct InlineMarkdownText: View {
    let text: String
    let size: CGFloat
    let weight: Font.Weight
    let color: Color

    init(_ text: String, size: CGFloat = 13, weight: Font.Weight = .regular, color: Color = BunnyPalette.text) {
        self.text = text
        self.size = size
        self.weight = weight
        self.color = color
    }

    var body: some View {
        if let attr = try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            Text(attr)
                .font(.system(size: size, weight: weight))
                .foregroundColor(color)
                .textSelection(.enabled)
        } else {
            Text(text)
                .font(.system(size: size, weight: weight))
                .foregroundColor(color)
                .textSelection(.enabled)
        }
    }
}

struct MarkdownMessageView: View {
    let text: String
    @ObservedObject var store: AppStore

    var body: some View {
        let blocks = MarkdownParser.parse(text)
        VStack(alignment: .leading, spacing: 7) {
            ForEach(blocks) { block in
                switch block {
                case .heading(_, let level, let content):
                    InlineMarkdownText(
                        content,
                        size: level == 1 ? 16 : (level == 2 ? 14.5 : 13.5),
                        weight: .bold,
                        color: level == 1 ? .white : BunnyPalette.text
                    )
                    .padding(.top, level == 1 ? 4 : 2)

                case .codeBlock(_, let lang, let code):
                    CodeBlockCard(language: lang, code: code, store: store)

                case .bullet(_, let content):
                    HStack(alignment: .top, spacing: 7) {
                        Text("•")
                            .font(.system(size: 13, weight: .bold))
                            .foregroundColor(BunnyPalette.glow)
                        InlineMarkdownText(content)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                case .numbered(_, let index, let content):
                    HStack(alignment: .top, spacing: 7) {
                        Text("\(index).")
                            .font(.system(size: 12, weight: .bold, design: .monospaced))
                            .foregroundColor(BunnyPalette.glow)
                            .frame(minWidth: 20, alignment: .trailing)
                        InlineMarkdownText(content)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }

                case .quote(_, let content):
                    HStack(spacing: 8) {
                        RoundedRectangle(cornerRadius: 2)
                            .fill(BunnyPalette.glow.opacity(0.75))
                            .frame(width: 3)
                        InlineMarkdownText(content, size: 12.5, color: BunnyPalette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.vertical, 2)

                case .divider:
                    Divider().background(BunnyPalette.border)

                case .paragraph(_, let content):
                    InlineMarkdownText(content)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct CodeBlockCard: View {
    let language: String
    let code: String
    @ObservedObject var store: AppStore

    var body: some View {
        let lines = code.components(separatedBy: "\n")
        let isDiff = language.lowercased() == "diff" || language.lowercased() == "patch"

        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(language.isEmpty ? "code" : language.lowercased())
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .foregroundColor(BunnyPalette.glow)
                Text("\(lines.count) line\(lines.count == 1 ? "" : "s")")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(BunnyPalette.subtle)
                Spacer()
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(code, forType: .string)
                    store.showToast("Code copied")
                } label: {
                    Label("Copy", systemImage: "doc.on.doc")
                        .font(.system(size: 10.5, weight: .medium))
                }
                .buttonStyle(.borderless)
                .foregroundColor(BunnyPalette.muted)

                Button {
                    Task { await store.saveCodeBlockToSkyDrive(code: code, language: language) }
                } label: {
                    Label("SkyDrive", systemImage: "externaldrive.badge.plus")
                        .font(.system(size: 10.5, weight: .medium))
                }
                .buttonStyle(.borderless)
                .foregroundColor(BunnyPalette.muted)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(Color.black.opacity(0.38))

            Divider().background(BunnyPalette.border.opacity(0.7))

            ScrollView(.horizontal, showsIndicators: true) {
                if isDiff {
                    VStack(alignment: .leading, spacing: 1) {
                        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                            Text(line.isEmpty ? " " : line)
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundColor(diffColor(for: line))
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 4)
                                .background(diffBg(for: line))
                        }
                    }
                    .padding(10)
                } else {
                    Text(code)
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundColor(Color(red: 0.88, green: 0.92, blue: 1.0))
                        .textSelection(.enabled)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .background(BunnyPalette.field)
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(BunnyPalette.border, lineWidth: 1))
        .cornerRadius(9)
    }

    private func diffColor(for line: String) -> Color {
        if line.hasPrefix("+") && !line.hasPrefix("+++") { return BunnyPalette.positive }
        if line.hasPrefix("-") && !line.hasPrefix("---") { return BunnyPalette.negative }
        if line.hasPrefix("@@") { return Color(red: 0.45, green: 0.82, blue: 1.0) }
        return BunnyPalette.text
    }

    private func diffBg(for line: String) -> Color {
        if line.hasPrefix("+") && !line.hasPrefix("+++") { return BunnyPalette.positive.opacity(0.12) }
        if line.hasPrefix("-") && !line.hasPrefix("---") { return BunnyPalette.negative.opacity(0.12) }
        return Color.clear
    }
}

// MARK: - Inline Live Task Cards (Mission + SkyDive inside Chat)

struct InlineMissionCard: View {
    let missionId: String
    @ObservedObject var store: AppStore

    var body: some View {
        let live = store.missions.first(where: { jsonStr($0, "id") == missionId })
        let title = live.map { jsonStr($0, "title", default: "Mission") } ?? "Mission \(missionId.prefix(8))"
        let state = live.map { jsonStr($0, "state", default: "pending") } ?? "pending"
        let steps = live.map { jsonArray($0, "steps") } ?? []
        let doneCount = steps.filter { jsonStr($0, "state") == "completed" }.count

        HStack(spacing: 10) {
            Image(systemName: "hammer.circle.fill")
                .font(.system(size: 18))
                .foregroundColor(state == "completed" ? BunnyPalette.positive : (state == "waiting_for_approval" ? BunnyPalette.warning : BunnyPalette.glow))
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(BunnyPalette.text)
                    .lineLimit(1)
                Text("STATE: \(state.uppercased())\(steps.isEmpty ? "" : " · \(doneCount)/\(steps.count) steps")")
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .foregroundColor(BunnyPalette.muted)
            }
            Spacer()
            if state == "waiting_for_approval" {
                Button("Review & Approve") {
                    store.selectedTab = .approvals
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
            }
            Button("Open Tasks") {
                store.selectedMissionId = missionId
                store.tasksSubTab = .agents
                store.selectedTab = .tasks
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            if ["running", "planning", "waiting_for_approval"].contains(state.lowercased()) {
                Button("Stop") {
                    Task {
                        _ = await store.sendCommand("mission.stop", data: ["id": missionId])
                        await store.refreshState()
                    }
                }
                .tint(BunnyPalette.negative)
                .controlSize(.small)
            }
        }
        .padding(10)
        .background(BunnyPalette.field.opacity(0.9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(BunnyPalette.positive.opacity(0.45), lineWidth: 1))
        .cornerRadius(9)
    }
}

struct InlineSkyDiveCard: View {
    let diveId: String
    @ObservedObject var store: AppStore

    var body: some View {
        let live = store.skyDiveDives.first(where: { jsonStr($0, "id") == diveId })
        let topic = live.map { jsonStr($0, "topic", default: "SkyDive") } ?? "SkyDive \(diveId.prefix(8))"
        let status = live.map { jsonStr($0, "status", default: "running") } ?? "running"
        let alt = live.map { jsonInt($0, "altitude", default: 30000) } ?? 30000
        let doneTracks = live.map { jsonInt($0, "completedTracks") } ?? 0
        let totalTracks = live.map { jsonInt($0, "trackCount") } ?? 0

        HStack(spacing: 10) {
            Text("🪂").font(.system(size: 18))
            VStack(alignment: .leading, spacing: 2) {
                Text(topic)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(BunnyPalette.text)
                    .lineLimit(1)
                Text("\(alt) ft · \(status.uppercased()) · \(doneTracks)/\(totalTracks) tracks")
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .foregroundColor(status == "completed" ? BunnyPalette.positive : Color(red: 0.35, green: 0.78, blue: 1.0))
            }
            Spacer()
            Button("Open Dossier") {
                store.tasksSubTab = .skydive
                store.selectedTab = .tasks
                Task { await store.loadSkyDiveDetail(diveId) }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            if status == "running" {
                Button("Abort") {
                    Task {
                        _ = await store.sendCommand("skydive.cancel", data: ["id": diveId])
                        await store.refreshState()
                    }
                }
                .tint(BunnyPalette.negative)
                .controlSize(.small)
            }
        }
        .padding(10)
        .background(BunnyPalette.field.opacity(0.9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(Color(red: 0.35, green: 0.78, blue: 1.0).opacity(0.5), lineWidth: 1))
        .cornerRadius(9)
    }
}

// MARK: - Native AppKit Composer TextView (Enter sends, Shift+Enter newline, Up/Down history)

final class BunnyComposerNSTextView: NSTextView {
    var onSubmit: (() -> Void)?
    var onHistoryOlder: (() -> Void)?
    var onHistoryNewer: (() -> Void)?

    override func keyDown(with event: NSEvent) {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        // Return / Enter (keyCode 36 or numpad Enter 76)
        if event.keyCode == 36 || event.keyCode == 76 {
            if flags.contains(.shift) || flags.contains(.option) {
                insertNewline(nil)
                return
            }
            onSubmit?()
            return
        }
        // Up arrow (126) on empty input -> previous prompt
        if event.keyCode == 126 && string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            onHistoryOlder?()
            return
        }
        // Down arrow (125) on single-line input -> next prompt
        if event.keyCode == 125 && !string.contains("\n") {
            onHistoryNewer?()
            return
        }
        super.keyDown(with: event)
    }
}

struct ComposerTextView: NSViewRepresentable {
    @Binding var text: String
    let placeholder: String
    let onSubmit: () -> Void
    let onHistoryOlder: () -> Void
    let onHistoryNewer: () -> Void

    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: ComposerTextView
        var isUpdating = false

        init(_ parent: ComposerTextView) { self.parent = parent }

        func textDidChange(_ notification: Notification) {
            guard !isUpdating, let tv = notification.object as? NSTextView else { return }
            parent.text = tv.string
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = false
        scroll.autohidesScrollers = true
        scroll.drawsBackground = false
        scroll.borderType = .noBorder

        let tv = BunnyComposerNSTextView(frame: .zero)
        tv.delegate = context.coordinator
        tv.isRichText = false
        tv.isEditable = true
        tv.isSelectable = true
        tv.allowsUndo = true
        tv.isAutomaticQuoteSubstitutionEnabled = false
        tv.isAutomaticDashSubstitutionEnabled = false
        tv.isAutomaticTextReplacementEnabled = false
        tv.drawsBackground = false
        tv.font = NSFont.systemFont(ofSize: 13)
        tv.textColor = NSColor(calibratedRed: 0.93, green: 0.95, blue: 0.98, alpha: 1.0)
        tv.insertionPointColor = NSColor(calibratedRed: 0.36, green: 0.43, blue: 1.0, alpha: 1.0)
        tv.textContainerInset = NSSize(width: 6, height: 8)
        tv.isVerticallyResizable = true
        tv.isHorizontallyResizable = false
        tv.autoresizingMask = [.width]
        tv.textContainer?.widthTracksTextView = true
        tv.textContainer?.containerSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        tv.onSubmit = onSubmit
        tv.onHistoryOlder = onHistoryOlder
        tv.onHistoryNewer = onHistoryNewer
        tv.string = text

        scroll.documentView = tv
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let tv = scroll.documentView as? BunnyComposerNSTextView else { return }
        tv.onSubmit = onSubmit
        tv.onHistoryOlder = onHistoryOlder
        tv.onHistoryNewer = onHistoryNewer
        if tv.string != text {
            context.coordinator.isUpdating = true
            tv.string = text
            tv.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
            context.coordinator.isUpdating = false
        }
    }
}

// MARK: - Upgraded ChatScreen (Claude Code / Codex Grade)

private struct SlashCommandItem: Identifiable {
    let id: String
    let usage: String
    let desc: String
    let fill: String
    let mode: ComposerMode?
}

private let SLASH_PALETTE: [SlashCommandItem] = [
    SlashCommandItem(id: "/ask", usage: "/ask <question>", desc: "Fast direct answer with Markdown & code", fill: "/ask ", mode: .ask),
    SlashCommandItem(id: "/plan", usage: "/plan <goal>", desc: "Step-by-step architecture & verification plan", fill: "/plan ", mode: .plan),
    SlashCommandItem(id: "/build", usage: "/build <objective>", desc: "Create structured autonomous Mission", fill: "/build ", mode: .build),
    SlashCommandItem(id: "/skydive", usage: "/skydive <topic>", desc: "Launch 30k ft → 0 ft multi-altitude SkyDive", fill: "/skydive ", mode: .skydive),
    SlashCommandItem(id: "/noca", usage: "/noca <goal>", desc: "Plan observation-bound NOCA computer-agent run", fill: "/noca ", mode: nil),
    SlashCommandItem(id: "/review", usage: "/review <@file or code>", desc: "Staff-engineer bug, security & patch audit", fill: "/review ", mode: .ask),
    SlashCommandItem(id: "/fix", usage: "/fix <bug or error>", desc: "Root cause + minimal diff + verify command", fill: "/fix ", mode: .ask),
    SlashCommandItem(id: "/explain", usage: "/explain <@file or topic>", desc: "Concise architectural walkthrough", fill: "/explain ", mode: .ask),
    SlashCommandItem(id: "/clear", usage: "/clear", desc: "Clear current conversation thread", fill: "/clear", mode: nil),
]

struct ChatScreen: View {
    @ObservedObject var store: AppStore

    var body: some View {
        VStack(spacing: 10) {
            // Top bar
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Bunny Workspace Chat")
                        .font(.system(size: 17, weight: .bold))
                        .foregroundColor(BunnyPalette.text)
                    Text("Multi-turn · Markdown & Code · /commands · @context")
                        .font(.system(size: 10.5))
                        .foregroundColor(BunnyPalette.subtle)
                }
                Spacer()
                Picker("Speaker", selection: $store.selectedSpeakerSlot) {
                    Text("Bunny (Main)").tag(0)
                    Text("Gada (Slot 1)").tag(1)
                    Text("Spear (Slot 2)").tag(2)
                    Text("Chakra (Slot 3)").tag(3)
                    Text("Sword (Slot 4)").tag(4)
                }
                .frame(width: 145)

                Picker("Model", selection: $store.selectedModelId) {
                    ForEach(store.modelOptions) { opt in
                        Text(opt.label).tag(opt.id)
                    }
                }
                .frame(width: 210)

                Toggle("Local only", isOn: $store.localOnly)
                    .toggleStyle(.checkbox)

                Button("New Chat") {
                    store.chatMessages.removeAll()
                    store.composerAttachments.removeAll()
                }
            }

            // Messages Stream
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        if store.chatMessages.isEmpty {
                            emptyStarterView
                        }
                        ForEach(store.chatMessages) { msg in
                            messageRow(msg)
                                .id(msg.id)
                        }
                    }
                    .padding(.vertical, 4)
                }
                .onChange(of: store.chatMessages.count) {
                    if let last = store.chatMessages.last {
                        proxy.scrollTo(last.id, anchor: .bottom)
                    }
                }
                .onChange(of: store.chatStreamTick) {
                    if let last = store.chatMessages.last {
                        proxy.scrollTo(last.id, anchor: .bottom)
                    }
                }
            }

            // Inline Voice Quick Bar
            voiceQuickBar

            // Contextual Popups (/ Slash Commands or @ Mention Suggestions)
            if let slashMatches = matchingSlashCommands(), !slashMatches.isEmpty {
                slashPaletteView(slashMatches)
            } else if let mentionMatches = matchingMentionSuggestions(), !mentionMatches.isEmpty {
                mentionPaletteView(mentionMatches)
            }

            // Claude Code / Codex Multi-Line Composer
            composerPanel
        }
        .padding(16)
        .onAppear {
            if store.composerCatalogSkyDriveFiles.isEmpty && store.connected {
                Task { await store.loadComposerCatalog() }
            }
        }
    }

    // MARK: - Starter Prompt Grid

    private var emptyStarterView: some View {
        VStack(alignment: .leading, spacing: 12) {
            GlassCard {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Claude Code / Codex-Grade Local AI on Apple M6")
                            .font(.system(size: 15, weight: .bold))
                        Spacer()
                        Text("Streaming · Multi-turn")
                            .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                            .foregroundColor(BunnyPalette.positive)
                    }
                    Text("Switch modes between Ask, Plan, Build, and SkyDive. Type `/` for commands or `@` to attach real SkyDrive files and registered project roots directly into your prompt.")
                        .font(.system(size: 12.5))
                        .foregroundColor(BunnyPalette.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                starterCard(
                    icon: "list.bullet.clipboard",
                    color: BunnyPalette.warning,
                    title: "Plan an Architecture",
                    subtitle: "/plan Design a local RAG pipeline with MLX + SQLite",
                    mode: .plan,
                    prompt: "/plan Design a fast local RAG pipeline on Apple M6 using MLX embeddings and SQLite FTS5"
                )
                starterCard(
                    icon: "hammer.fill",
                    color: BunnyPalette.positive,
                    title: "Draft a Build Mission",
                    subtitle: "/build Create a verified engineering task with checks",
                    mode: .build,
                    prompt: "/build "
                )
                starterCard(
                    icon: "ladybug.fill",
                    color: BunnyPalette.glow,
                    title: "Review & Fix Code",
                    subtitle: "/review Audit code for security & edge-case bugs",
                    mode: .ask,
                    prompt: "/review "
                )
                starterCard(
                    icon: "paperplane.fill",
                    color: Color(red: 0.35, green: 0.78, blue: 1.0),
                    title: "Launch a SkyDive",
                    subtitle: "/skydive 30,000 ft → 0 ft deep-dive dossier",
                    mode: .skydive,
                    prompt: "/skydive Compare local coding models on 32GB Apple Silicon"
                )
            }
        }
    }

    private func starterCard(icon: String, color: Color, title: String, subtitle: String, mode: ComposerMode, prompt: String) -> some View {
        Button {
            store.composerMode = mode
            store.chatDraft = prompt
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: icon)
                    .font(.system(size: 15))
                    .foregroundColor(color)
                    .frame(width: 24, height: 24)
                    .background(color.opacity(0.15))
                    .cornerRadius(6)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundColor(BunnyPalette.text)
                    Text(subtitle)
                        .font(.system(size: 11))
                        .foregroundColor(BunnyPalette.muted)
                        .lineLimit(2)
                }
                Spacer()
            }
            .padding(11)
            .background(BunnyPalette.elevated.opacity(0.55))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(BunnyPalette.border, lineWidth: 1))
            .cornerRadius(10)
        }
        .buttonStyle(.plain)
    }

    // MARK: - Rich Message Row

    private func messageRow(_ msg: ChatMessage) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            // Header row
            HStack(spacing: 8) {
                Text(msg.speaker)
                    .font(.system(size: 11.5, weight: .bold))
                    .foregroundColor(msg.isUser ? BunnyPalette.glow : BunnyPalette.positive)

                Text(msg.mode.label.uppercased())
                    .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                    .foregroundColor(msg.mode.accentColor)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(msg.mode.accentColor.opacity(0.16))
                    .cornerRadius(4)

                if !msg.meta.isEmpty {
                    Text(msg.meta)
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundColor(BunnyPalette.subtle)
                }
                if msg.isStreaming {
                    ProgressView()
                        .scaleEffect(0.55)
                        .frame(width: 12, height: 12)
                }
                Spacer()
                if !msg.text.isEmpty {
                    Button("Copy") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(msg.text, forType: .string)
                        store.showToast("Copied to clipboard")
                    }
                    .buttonStyle(.borderless)
                    .font(.system(size: 10.5))
                    .foregroundColor(BunnyPalette.muted)
                }
            }

            // Attached context chips
            if !msg.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(msg.attachments, id: \.self) { ref in
                            HStack(spacing: 4) {
                                Image(systemName: ref.hasPrefix("@skydrive:") ? "externaldrive.fill" : (ref.hasPrefix("@project:") ? "folder.fill" : "doc.text.fill"))
                                    .font(.system(size: 9.5))
                                Text(ref)
                                    .font(.system(size: 10.5, design: .monospaced))
                            }
                            .foregroundColor(BunnyPalette.glow)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(BunnyPalette.field)
                            .overlay(RoundedRectangle(cornerRadius: 6).stroke(BunnyPalette.border, lineWidth: 1))
                            .cornerRadius(6)
                        }
                    }
                }
            }

            // Collapsible Deep Think Reasoning Card
            if !msg.thinking.isEmpty {
                let isExpanded = store.expandedThinkingIds.contains(msg.id)
                VStack(alignment: .leading, spacing: 6) {
                    Button {
                        if isExpanded { store.expandedThinkingIds.remove(msg.id) }
                        else { store.expandedThinkingIds.insert(msg.id) }
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                                .font(.system(size: 10, weight: .bold))
                            Text("Reasoning Trace (\(msg.thinking.count) chars)")
                                .font(.system(size: 11, weight: .semibold, design: .monospaced))
                            Spacer()
                        }
                        .foregroundColor(BunnyPalette.warning)
                    }
                    .buttonStyle(.plain)

                    if isExpanded {
                        Text(msg.thinking)
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundColor(BunnyPalette.muted)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                .padding(9)
                .background(BunnyPalette.field.opacity(0.75))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(BunnyPalette.warning.opacity(0.35), lineWidth: 1))
                .cornerRadius(8)
            }

            // Message Body (Rich Markdown for assistant, clean selectable text for user)
            if !msg.text.isEmpty {
                if msg.isUser {
                    Text(msg.text)
                        .textSelection(.enabled)
                        .font(.system(size: 13))
                        .foregroundColor(BunnyPalette.text)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    MarkdownMessageView(text: msg.text, store: store)
                }
            } else if msg.isStreaming {
                Text(msg.thinking.isEmpty ? "Generating response…" : "Finalizing answer…")
                    .font(.system(size: 12.5))
                    .foregroundColor(BunnyPalette.muted)
            }

            // Inline Action Footer: Promote Plan -> Mission
            if msg.canPromoteToMission && !msg.isStreaming {
                HStack(spacing: 8) {
                    Button {
                        Task { await store.promotePlanToMission(planText: msg.text) }
                    } label: {
                        Label("Turn Plan into Mission", systemImage: "hammer.fill")
                            .font(.system(size: 11.5, weight: .semibold))
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(BunnyPalette.positive)
                    .controlSize(.small)

                    Button {
                        Task { await store.saveCodeBlockToSkyDrive(code: msg.text, language: "md") }
                    } label: {
                        Label("Save Plan to SkyDrive", systemImage: "externaldrive.badge.plus")
                            .font(.system(size: 11.5))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
                .padding(.top, 2)
            }

            // Inline Live Mission / SkyDive Cards
            if let mid = msg.linkedMissionId {
                InlineMissionCard(missionId: mid, store: store)
            }
            if let did = msg.linkedSkyDiveId {
                InlineSkyDiveCard(diveId: did, store: store)
            }
        }
        .padding(13)
        .background(msg.isUser ? BunnyPalette.action.opacity(0.18) : BunnyPalette.elevated.opacity(0.62))
        .overlay(RoundedRectangle(cornerRadius: 11).stroke(msg.isUser ? BunnyPalette.action.opacity(0.45) : BunnyPalette.border, lineWidth: 1))
        .cornerRadius(11)
    }

    // MARK: - Inline Voice Quick Bar

    private var voiceQuickBar: some View {
        let v = store.voiceState
        let voiceOpen = jsonBool(v, "open")
        let voiceStateLabel = jsonStr(v, "state", default: "OFF")
        let voiceMuted = jsonBool(v, "muted")
        let voiceCapturing = jsonBool(v, "capturing")
        return HStack(spacing: 8) {
            Button {
                Task {
                    if !voiceOpen {
                        let res = await store.sendCommand("voice.session.open", data: ["mode": "push_to_talk"])
                        if res.ok {
                            _ = await store.sendCommand("voice.listen.start", data: ["source": "chat_inline"])
                        } else {
                            store.showToast("Voice: \(res.error ?? "unavailable")")
                        }
                    } else if voiceCapturing {
                        let tid = jsonStr(v, "inputTurnId", default: jsonStr(v, "turnId"))
                        _ = await store.sendCommand("voice.listen.end", data: ["turnId": tid])
                    } else {
                        _ = await store.sendCommand("voice.listen.start", data: ["source": "chat_inline"])
                    }
                    await store.refreshState()
                }
            } label: {
                Label(voiceCapturing ? "Stop Mic" : (voiceOpen ? "Listen" : "Voice"), systemImage: voiceCapturing ? "waveform.circle.fill" : "mic.fill")
                    .font(.system(size: 11, weight: .medium))
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .tint(voiceCapturing ? BunnyPalette.positive : BunnyPalette.action)
            .disabled(!store.connected)

            if voiceOpen {
                Button(voiceMuted ? "Unmute" : "Mute") {
                    Task { _ = await store.sendCommand("voice.mute", data: ["muted": !voiceMuted]); await store.refreshState() }
                }.font(.system(size: 11))
                Button("Barge-In") {
                    Task { _ = await store.sendCommand("voice.interrupt", data: ["source": "chat_inline"]); await store.refreshState() }
                }.font(.system(size: 11))
                Button("End") {
                    Task { _ = await store.sendCommand("voice.session.close", data: ["source": "chat_inline"]); await store.refreshState() }
                }.font(.system(size: 11)).tint(BunnyPalette.negative)
                Text(voiceStateLabel)
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                    .foregroundColor(BunnyPalette.glow)
            } else {
                Text("Voice ready · tap Mic or open Settings → Voice")
                    .font(.system(size: 11))
                    .foregroundColor(BunnyPalette.subtle)
            }

            Spacer()
            Button("Voice Settings") {
                store.settingsSubTab = .voice
                store.selectedTab = .settings
            }
            .buttonStyle(.borderless)
            .font(.system(size: 11))
            .foregroundColor(BunnyPalette.muted)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(BunnyPalette.field)
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(BunnyPalette.border, lineWidth: 1))
        .cornerRadius(8)
    }

    // MARK: - Live Slash Command & @Mention Popups

    private func matchingSlashCommands() -> [SlashCommandItem]? {
        let trimmed = store.chatDraft.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("/"), !trimmed.contains(" ") else { return nil }
        let query = trimmed.lowercased()
        return SLASH_PALETTE.filter { $0.id.hasPrefix(query) }
    }

    private func matchingMentionSuggestions() -> [String]? {
        guard let lastToken = store.chatDraft.split(whereSeparator: { $0.isWhitespace }).last else { return nil }
        let tok = String(lastToken)
        guard tok.hasPrefix("@") else { return nil }
        let query = tok.lowercased()
        var candidates: [String] = []
        for p in store.projects {
            let name = jsonStr(p, "name", default: jsonStr(p, "id"))
            if !name.isEmpty { candidates.append("@project:\(name)") }
        }
        for f in store.composerCatalogSkyDriveFiles.prefix(16) {
            candidates.append("@skydrive:\(f)")
        }
        return candidates.filter { $0.lowercased().contains(query) || query == "@" }.prefix(6).map { $0 }
    }

    private func slashPaletteView(_ items: [SlashCommandItem]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("SLASH COMMANDS")
                .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                .foregroundColor(BunnyPalette.subtle)
                .padding(.horizontal, 6)
            ForEach(items) { item in
                Button {
                    if let m = item.mode { store.composerMode = m }
                    store.chatDraft = item.fill
                } label: {
                    HStack(spacing: 10) {
                        Text(item.usage)
                            .font(.system(size: 11.5, weight: .bold, design: .monospaced))
                            .foregroundColor(BunnyPalette.glow)
                            .frame(width: 195, alignment: .leading)
                        Text(item.desc)
                            .font(.system(size: 11.5))
                            .foregroundColor(BunnyPalette.muted)
                        Spacer()
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .background(BunnyPalette.field.opacity(0.75))
                    .cornerRadius(6)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(8)
        .background(BunnyPalette.elevated)
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(BunnyPalette.glow.opacity(0.6), lineWidth: 1))
        .cornerRadius(10)
    }

    private func mentionPaletteView(_ items: [String]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("ATTACH CONTEXT (@project / @skydrive)")
                .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                .foregroundColor(BunnyPalette.subtle)
                .padding(.horizontal, 6)
            ForEach(items, id: \.self) { ref in
                Button {
                    // Replace trailing @token with full ref and add chip
                    if let range = store.chatDraft.range(of: "@[^\\s]*$", options: .regularExpression) {
                        store.chatDraft.replaceSubrange(range, with: "\(ref) ")
                    }
                    store.addComposerAttachment(ref)
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: ref.hasPrefix("@project:") ? "folder.fill" : "externaldrive.fill")
                            .font(.system(size: 11))
                            .foregroundColor(BunnyPalette.glow)
                        Text(ref)
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundColor(BunnyPalette.text)
                        Spacer()
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 5)
                    .background(BunnyPalette.field.opacity(0.75))
                    .cornerRadius(6)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(8)
        .background(BunnyPalette.elevated)
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(BunnyPalette.glow.opacity(0.6), lineWidth: 1))
        .cornerRadius(10)
    }

    // MARK: - Claude Code / Codex Composer Panel

    private var composerPanel: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Row 1: Mode Pills + Project Picker + Attach Menu + Deep Think + Task Spec
            HStack(spacing: 6) {
                ForEach(ComposerMode.allCases) { mode in
                    let active = store.composerMode == mode
                    Button {
                        store.composerMode = mode
                        if mode == .build { store.composerShowTaskSpec = true }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: mode.icon)
                                .font(.system(size: 10.5))
                            Text(mode.label)
                                .font(.system(size: 11.5, weight: active ? .bold : .medium))
                        }
                        .foregroundColor(active ? .white : BunnyPalette.muted)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 5)
                        .background(active ? mode.accentColor.opacity(0.85) : BunnyPalette.field)
                        .overlay(RoundedRectangle(cornerRadius: 7).stroke(active ? mode.accentColor : BunnyPalette.border, lineWidth: 1))
                        .cornerRadius(7)
                    }
                    .buttonStyle(.plain)
                }

                Divider().frame(height: 18)

                // Workspace Project Picker
                Picker("Workspace", selection: $store.composerProjectId) {
                    Text("No Project").tag("")
                    ForEach(Array(store.projects.enumerated()), id: \.offset) { _, p in
                        let pid = jsonStr(p, "id")
                        let name = jsonStr(p, "name", default: pid)
                        Text(name).tag(pid)
                    }
                }
                .labelsHidden()
                .frame(width: 145)

                // + Attach Context Menu
                Menu {
                    Section("Registered Projects") {
                        if store.projects.isEmpty {
                            Text("No projects registered")
                        } else {
                            ForEach(Array(store.projects.enumerated()), id: \.offset) { _, p in
                                let name = jsonStr(p, "name", default: jsonStr(p, "id"))
                                Button("@project:\(name)") {
                                    store.addComposerAttachment("@project:\(name)")
                                }
                            }
                        }
                    }
                    Section("Bunny SkyDrive Files") {
                        if store.composerCatalogSkyDriveFiles.isEmpty {
                            Button("Refresh SkyDrive list") { Task { await store.loadComposerCatalog() } }
                        } else {
                            ForEach(store.composerCatalogSkyDriveFiles.prefix(15), id: \.self) { f in
                                Button("@skydrive:\(f)") {
                                    store.addComposerAttachment("@skydrive:\(f)")
                                }
                            }
                        }
                    }
                } label: {
                    Label("Attach", systemImage: "paperclip")
                        .font(.system(size: 11.5, weight: .medium))
                }
                .menuStyle(.borderlessButton)
                .fixedSize()

                Spacer()

                Toggle(isOn: $store.composerThink) {
                    Text("Deep Think")
                        .font(.system(size: 11))
                }
                .toggleStyle(.checkbox)

                if store.composerMode == .build {
                    Button {
                        store.composerShowTaskSpec.toggle()
                    } label: {
                        Label(store.composerShowTaskSpec ? "Hide Spec" : "Task Spec", systemImage: "checklist")
                            .font(.system(size: 11))
                    }
                    .buttonStyle(.borderless)
                    .foregroundColor(BunnyPalette.positive)
                }
            }

            // Row 2: Active Attachment Chips
            if !store.composerAttachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(store.composerAttachments, id: \.self) { ref in
                            HStack(spacing: 5) {
                                Text(ref)
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundColor(BunnyPalette.glow)
                                Button {
                                    store.removeComposerAttachment(ref)
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .font(.system(size: 11))
                                        .foregroundColor(BunnyPalette.muted)
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(BunnyPalette.field)
                            .overlay(RoundedRectangle(cornerRadius: 6).stroke(BunnyPalette.glow.opacity(0.45), lineWidth: 1))
                            .cornerRadius(6)
                        }
                    }
                }
            }

            // Row 3: Optional Structured Build Task Spec (Acceptance Criteria + Verify Command)
            if store.composerMode == .build && store.composerShowTaskSpec {
                HStack(spacing: 8) {
                    TextField("Acceptance criteria (one per line or semicolon-separated)", text: $store.composerAcceptanceCriteria)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 11.5))
                    TextField("Verify cmd (e.g. npm test)", text: $store.composerVerifyCommand)
                        .textFieldStyle(.roundedBorder)
                        .font(.system(size: 11.5, design: .monospaced))
                        .frame(width: 210)
                }
            }

            // Row 4: Native AppKit Multi-Line Composer (Enter sends, Shift+Enter newline)
            ZStack(alignment: .topLeading) {
                ComposerTextView(
                    text: $store.chatDraft,
                    placeholder: store.composerMode.placeholder,
                    onSubmit: { triggerSend() },
                    onHistoryOlder: { store.recallComposerHistory(older: true) },
                    onHistoryNewer: { store.recallComposerHistory(older: false) }
                )
                .frame(minHeight: 56, maxHeight: 110)
                .background(BunnyPalette.field)
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(store.composerMode.accentColor.opacity(0.55), lineWidth: 1))
                .cornerRadius(8)

                if store.chatDraft.isEmpty {
                    Text(store.composerMode.placeholder)
                        .font(.system(size: 12.5))
                        .foregroundColor(BunnyPalette.subtle)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .allowsHitTesting(false)
                }
            }

            // Row 5: Footer Bar (History ↑/↓, / commands shortcut, Char count, Stop, Send)
            HStack(spacing: 8) {
                Button {
                    store.recallComposerHistory(older: true)
                } label: {
                    Image(systemName: "arrow.up.circle")
                        .font(.system(size: 12))
                }
                .buttonStyle(.borderless)
                .foregroundColor(BunnyPalette.muted)
                .disabled(store.composerHistory.isEmpty)
                .help("Previous prompt")

                Button {
                    store.recallComposerHistory(older: false)
                } label: {
                    Image(systemName: "arrow.down.circle")
                        .font(.system(size: 12))
                }
                .buttonStyle(.borderless)
                .foregroundColor(BunnyPalette.muted)
                .disabled(store.composerHistoryIndex < 0)
                .help("Next prompt")

                Button("/") {
                    store.chatDraft = "/"
                }
                .buttonStyle(.bordered)
                .controlSize(.mini)
                .help("Show slash commands")

                Text("\(store.chatDraft.count) chars · Enter to send · Shift+Enter newline")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundColor(BunnyPalette.subtle)

                Spacer()

                if store.chatSending || store.activeStoppableItem != nil {
                    Button {
                        Task { await store.stopActive() }
                    } label: {
                        Label("Stop", systemImage: "stop.fill")
                            .font(.system(size: 11.5, weight: .semibold))
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(BunnyPalette.negative)
                }

                Button {
                    triggerSend()
                } label: {
                    Label(store.composerMode.actionTitle, systemImage: store.composerMode.icon)
                        .font(.system(size: 12, weight: .semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(store.composerMode.accentColor)
                .keyboardShortcut(.return, modifiers: [.command])
                .disabled(store.chatSending || store.chatDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.connected)
            }
        }
        .padding(11)
        .background(BunnyPalette.elevated.opacity(0.65))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(BunnyPalette.border, lineWidth: 1))
        .cornerRadius(12)
    }

    private func triggerSend() {
        let trimmed = store.chatDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !store.chatSending else { return }
        guard store.connected else {
            store.showToast("Bunny Host is not connected yet")
            return
        }
        let text = store.chatDraft
        store.chatDraft = ""
        Task { await store.sendChat(prompt: text) }
    }
}
