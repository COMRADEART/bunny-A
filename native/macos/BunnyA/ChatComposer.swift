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
    case formula(id: Int, source: String)
    case table(id: Int, rows: [[String]])

    var id: Int {
        switch self {
        case .heading(let id, _, _),
             .codeBlock(let id, _, _),
             .bullet(let id, _),
             .numbered(let id, _, _),
             .quote(let id, _),
             .divider(let id),
             .paragraph(let id, _),
             .formula(let id, _),
             .table(let id, _):
            return id
        }
    }
}

enum MarkdownParser {
    /// A formula on lines of its own, between `$$` or `\\[ \\]`. Nothing while its end has not been written yet.
    private static func formula(_ lines: [String], from start: Int) -> (source: String, next: Int)? {
        let first = lines[start].trimmingCharacters(in: .whitespaces)
        for (open, close) in [("$$", "$$"), ("\\[", "\\]")] where first.hasPrefix(open) {
            var inside = [String(first.dropFirst(2))], at = start
            while true {
                let line = inside[inside.count - 1].trimmingCharacters(in: .whitespaces)
                if let end = line.range(of: close) {
                    // Words after it on the same line: the sentence is drawn as one, with the formula in it.
                    guard line[end.upperBound...].allSatisfy({ $0.isWhitespace || $0 == "." || $0 == "," }) else { return nil }
                    inside[inside.count - 1] = String(line[..<end.lowerBound])
                    let source = inside.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
                    return source.isEmpty ? nil : (source, at + 1)
                }
                at += 1
                guard at < lines.count, at - start < 60 else { return nil }
                inside.append(lines[at])
            }
        }
        return nil
    }

    private static func isTableRule(_ line: String) -> Bool {
        line.contains("|") && line.range(of: #"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$"#, options: .regularExpression) != nil
    }

    /// The cells of a row. A `|` in code, in a formula or after a backslash belongs to the cell.
    static func cells(_ line: String) -> [String] {
        var row = line.trimmingCharacters(in: .whitespaces)
        if row.hasPrefix("|") { row.removeFirst() }
        if row.hasSuffix("|"), !row.hasSuffix("\\|") { row.removeLast() }
        var out = [""], code = false, escaped = false
        let (text, formulas) = MathInline.lift(row)
        for c in text {
            if let source = formulas[c] { out[out.count - 1] += "$\(source)$"; continue }
            if escaped { out[out.count - 1] += c == "|" ? "|" : "\\\(c)"; escaped = false; continue }
            if c == "\\" { escaped = true; continue }
            if c == "`" { code.toggle() }
            if c == "|" && !code { out.append("") } else { out[out.count - 1].append(c) }
        }
        return out.map { $0.trimmingCharacters(in: .whitespaces) }
    }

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

        var index = 0
        while index < lines.count {
            let rawLine = lines[index]
            index += 1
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

            if let found = formula(lines, from: index - 1) {
                flushParagraph()
                blocks.append(.formula(id: nextId, source: found.source))
                nextId += 1
                index = found.next
                continue
            }

            if trimmed.contains("|"), index < lines.count, isTableRule(lines[index]), cells(trimmed).count == cells(lines[index]).count {
                flushParagraph()
                let wide = cells(trimmed).count
                var rows = [cells(trimmed)]
                index += 1
                while index < lines.count, lines[index].contains("|") {
                    rows.append(Array((cells(lines[index]) + Array(repeating: "", count: wide)).prefix(wide)))
                    index += 1
                }
                blocks.append(.table(id: nextId, rows: rows))
                nextId += 1
                continue
            }

            if trimmed.hasPrefix("#### ") {
                flushParagraph()
                blocks.append(.heading(id: nextId, level: 4, text: String(trimmed.dropFirst(5))))
                nextId += 1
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

    /// Only web links work, and each shows the site it leads to: the words of an answer can come from a page or a file.
    static func honestLinks(_ text: AttributedString) -> AttributedString {
        var out = AttributedString()
        let runs = Array(text.runs)
        for (index, run) in runs.enumerated() {
            var piece = AttributedString(text[run.range])
            guard let link = run.link else { out += piece; continue }
            guard ["http", "https"].contains(link.scheme?.lowercased() ?? ""), let host = link.host, !host.isEmpty else {
                piece.link = nil
                out += piece
                continue
            }
            out += piece
            if index + 1 < runs.count, runs[index + 1].link == link { continue }
            if String(piece.characters) != link.absoluteString { out += AttributedString(" (\(host))") }
        }
        return out
    }

    init(_ text: String, size: CGFloat = 13, weight: Font.Weight = .regular, color: Color = BunnyPalette.text) {
        self.text = text
        self.size = size
        self.weight = weight
        self.color = color
    }

    var body: some View {
        let lifted = MathInline.lift(text)
        if let attr = try? AttributedString(markdown: lifted.text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            Text(MathInline.lower(InlineMarkdownText.honestLinks(attr), lifted.formulas, size: size + 0.5))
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

                case .formula(_, let source):
                    MathView(source: source).frame(maxWidth: .infinity, alignment: .leading)

                case .table(_, let rows):
                    MarkdownTable(rows: rows)

                case .paragraph(_, let content):
                    InlineMarkdownText(content)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct MarkdownTable: View {
    let rows: [[String]]
    var body: some View {
        Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 7) {
            ForEach(Array(rows.enumerated()), id: \.offset) { line in
                GridRow {
                    ForEach(Array(line.element.enumerated()), id: \.offset) { cell in
                        InlineMarkdownText(cell.element, size: 12.5, weight: line.offset == 0 ? .semibold : .regular)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if line.offset < rows.count - 1 { Divider().gridCellUnsizedAxes(.horizontal) }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(BunnyPalette.field.opacity(0.6))
        .overlay(RoundedRectangle(cornerRadius: 8).stroke(BunnyPalette.border, lineWidth: 1))
        .cornerRadius(8)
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
                    Label(store.previewEnabled ? "Files" : "SkyDrive", systemImage: "externaldrive.badge.plus")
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
        .insetGlassWell(cornerRadius: 10)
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

/// Try again and Stop, wherever a mission is shown.
struct MissionButtons: View {
    let mission: [String: Any]
    @ObservedObject var store: AppStore

    var body: some View {
        let id = jsonStr(mission, "id")
        HStack(spacing: 8) {
            if MissionWords.canTryAgain(mission) {
                Button(MissionWords.bringsInAnyway(mission) ? "Bring it in anyway" : "Try again") { Task { await store.tryAgain(mission: id) } }.buttonStyle(GlassPrimaryButtonStyle())
            }
            if MissionWords.canStop(mission) {
                Button(store.stopStatus("mission.stop:" + id) ?? "Stop") { Task { await store.stopMission(id) } }.disabled(store.stopStatus("mission.stop:" + id) == "Stopping…").tint(BunnyPalette.negative)
            }
        }.disabled(store.missionBusy != nil)
    }
}

/// Why a mission waits or failed, and what went wrong with the last press.
struct MissionWhy: View {
    let mission: [String: Any]
    @ObservedObject var store: AppStore

    var body: some View {
        let why = MissionWords.why(mission)
        if !why.isEmpty {
            Text(why).font(.system(size: 12)).foregroundColor(BunnyPalette.text).fixedSize(horizontal: false, vertical: true)
        }
        if let problem = store.missionProblem(of: mission) {
            Label(problem, systemImage: "exclamationmark.triangle.fill")
                .font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.warning)
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
    }
}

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
                .foregroundColor(state == "completed" ? BunnyPalette.positive : (["waiting_for_approval", "waiting_for_user"].contains(state) ? BunnyPalette.warning : BunnyPalette.glow))
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(BunnyPalette.text)
                    .lineLimit(1)
                Text("STATE: \(MissionWords.state(["state": state]).uppercased())\(steps.isEmpty ? "" : " · \(doneCount)/\(steps.count) steps")")
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .foregroundColor(BunnyPalette.muted)
                if let live { MissionWhy(mission: live, store: store) }
            }
            if let category = store.categoryLabel(mission: missionId) {
                Text(category).font(.system(size: 11, weight: .semibold)).foregroundColor(BunnyPalette.text).lineLimit(1)
                    .padding(.horizontal, 8).padding(.vertical, 3).background(BunnyPalette.glow.opacity(0.18)).clipShape(Capsule())
            }
            Spacer()
            if state == "waiting_for_approval" {
                Button("Review & Approve") {
                    store.selectedTab = .approvals
                }
                .buttonStyle(GlassPrimaryButtonStyle())
                .controlSize(.small)
            }
            Button("Open Tasks") {
                store.selectedMissionId = missionId
                store.tasksSubTab = .agents
                store.selectedTab = .tasks
            }
            .buttonStyle(GlassSecondaryButtonStyle())
            .controlSize(.small)
            if let live { MissionButtons(mission: live, store: store).controlSize(.small) }
        }
        .padding(10)
        .background(BunnyPalette.field.opacity(0.9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(BunnyPalette.positive.opacity(0.45), lineWidth: 1))
        .cornerRadius(9)
    }
}

/// Corrections for the newest Auto reply or unapproved proposal.
struct OtherWay: View {
    let message: ChatMessage
    @ObservedObject var store: AppStore

    /// Work that was approved, or research that has ended, is no longer undone with a tap here.
    private var open: Bool {
        if let mission = message.linkedMissionId { return store.missions.first(where: { jsonStr($0, "id") == mission }).map { jsonStr($0, "state") == "waiting_for_approval" } ?? false }
        if let dive = message.linkedSkyDiveId { return store.skyDiveDives.first(where: { jsonStr($0, "id") == dive }).map { jsonStr($0, "status") == "running" } ?? false }
        return true
    }

    var body: some View {
        if let need = message.decided, message.asked != nil, open {
            HStack(spacing: 8) {
                Button(need == .answer ? "Make it a Mission" : "Just answer") {
                    Task { await store.correct(message, to: need == .answer ? .work : .answer) }
                }
                Button("Research") { Task { await store.correct(message, to: .research) } }
                    .help("Prepare a search. You review the questions before anything goes to Claude.")
            }
            .buttonStyle(GlassSecondaryButtonStyle())
            .controlSize(.small)
            .padding(.top, 2)
        }
    }
}

/// A sentence worth remembering, word for word. Only Keep puts it into the memory.
struct SuggestionRow: View {
    let suggestion: [String: Any]
    @ObservedObject var store: AppStore

    var body: some View {
        let id = jsonStr(suggestion, "id"), about = jsonStr(suggestion, "about")
        HStack(alignment: .center, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text((about.isEmpty ? "Remember this for every agent?" : "Remember this from the work “\(about)”?") + (jsonBool(suggestion, "localOnly") ? " It stays on this Mac." : ""))
                    .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted).lineLimit(2)
                Text("“\(jsonStr(suggestion, "text"))”").font(.system(size: 12.5)).foregroundColor(BunnyPalette.text).textSelection(.enabled)
            }
            Spacer(minLength: 8)
            Button("Keep") { Task { await store.answerSuggestion(id, keep: true) } }.buttonStyle(GlassSecondaryButtonStyle()).controlSize(.small)
            Button("Drop") { Task { await store.answerSuggestion(id, keep: false) } }.controlSize(.small)
        }
        .padding(8).background(BunnyPalette.field).cornerRadius(8).padding(.top, 2)
    }
}

struct InlineSkyDiveCard: View {
    let diveId: String
    @ObservedObject var store: AppStore

    var body: some View {
        let live = store.skyDiveDives.first(where: { jsonStr($0, "id") == diveId })
        let name = store.modeName(.skydive)
        let topic = live.map { jsonStr($0, "topic", default: name) } ?? "\(name) \(diveId.prefix(8))"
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
                Text("From the model's memory, no sources read")
                    .font(.system(size: 10.5))
                    .foregroundColor(BunnyPalette.muted)
            }
            Spacer()
            Button(store.previewEnabled ? "Open briefing" : "Open Dossier") {
                store.tasksSubTab = .skydive
                store.selectedTab = .tasks
                Task { await store.loadSkyDiveDetail(diveId) }
            }
            .buttonStyle(GlassPrimaryButtonStyle())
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

struct ModelLabCard: View {
    @ObservedObject var store: AppStore

    var body: some View {
        let lab = store.modelLab
        let running = jsonBool(lab, "running")
        let best = jsonDict(lab, "best") ?? [:]
        let scores = jsonArray(lab, "scores")
        let problem = jsonStr(lab, "problem")

        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                if running { ProgressView().controlSize(.small) }
                Text(running ? "Testing \(jsonStr(lab, "activity"))" : (scores.isEmpty ? "No model has been tested yet" : "Best for each job"))
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(BunnyPalette.text)
                Spacer()
                Button(running ? "Stop test" : (scores.isEmpty ? "Test my models" : "Test again")) {
                    Task { await store.modelLabCommand(running ? "modellab.stop" : "modellab.start") }
                }
                .buttonStyle(GlassSecondaryButtonStyle())
                .controlSize(.small)
                .disabled(lab.isEmpty)
            }
            if !problem.isEmpty { Text(problem).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning) }
            if !scores.isEmpty {
                Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 5) {
                    GridRow {
                        ForEach(["Model", "Code", "Plan", "Review", "Speed"], id: \.self) { Text($0).foregroundColor(BunnyPalette.muted) }
                    }
                    ForEach(Array(scores.enumerated()), id: \.offset) { _, score in row(score, best) }
                }
                .font(.system(size: 11.5))
                Text("Points out of 100. Green is the one goals use. Speed is in tokens per second.")
                    .font(.system(size: 11))
                    .foregroundColor(BunnyPalette.muted)
            }
        }
        .padding(10)
        .background(BunnyPalette.field.opacity(0.9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(BunnyPalette.positive.opacity(0.45), lineWidth: 1))
        .cornerRadius(9)
    }

    @ViewBuilder private func row(_ score: [String: Any], _ best: [String: Any]) -> some View {
        let model = jsonStr(score, "model")
        let failed = !jsonStr(score, "error").isEmpty
        GridRow {
            Text(model).foregroundColor(BunnyPalette.text).lineLimit(1).truncationMode(.middle).frame(maxWidth: 260, alignment: .leading)
                .help((score["detail"] as? [String] ?? []).joined(separator: "\n"))
            if failed {
                Text("Could not be tested").foregroundColor(BunnyPalette.warning).help(jsonStr(score, "error")).gridCellColumns(4)
            } else {
                ForEach(["code", "plan", "review"], id: \.self) { job in
                    let chosen = jsonStr(best, job) == model
                    Text("\(jsonInt(score, job))").fontWeight(chosen ? .bold : .regular).foregroundColor(chosen ? BunnyPalette.positive : BunnyPalette.text)
                }
                Text("\(Int(jsonDouble(score, "tokensPerSecond").rounded()))").foregroundColor(BunnyPalette.text)
            }
        }
    }
}

struct InlineGoalCard: View {
    let goalId: String
    @ObservedObject var store: AppStore

    var body: some View {
        let run = store.goalRuns.first(where: { jsonStr($0, "id") == goalId }) ?? [:]
        let status = jsonStr(run, "status", default: store.connected ? "not listed" : "offline")
        let steps = jsonArray(run, "steps")
        let total = jsonInt(run, "total")
        let working = status == "running" || status == "queued"
        let reason = jsonStr(run, "reason"), used = TokenWords.used(run)

        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                if status == "running" { ProgressView().controlSize(.small) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(run.isEmpty ? "Goal" : jsonStr(run, "activity"))
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundColor(BunnyPalette.text)
                        .lineLimit(status == "completed" ? nil : 2)
                    Text("\(status.capitalized) · \(jsonInt(run, "done")) of \(total) steps · \(jsonInt(run, "activeMs") / 60_000) min of work\(used.isEmpty ? "" : " · " + used)")
                        .font(.system(size: 11))
                        .foregroundColor(status == "completed" ? BunnyPalette.positive : BunnyPalette.muted)
                }
                Spacer()
                Button("Open result") { store.openGoalResult(jsonStr(run, "folder"), page: true) }
                    .buttonStyle(GlassPrimaryButtonStyle())
                Button("Files") { store.openGoalResult(jsonStr(run, "folder"), page: false) }
                    .buttonStyle(GlassSecondaryButtonStyle())
                if working {
                    Button("Pause") { Task { _ = await store.goalCommand("goalrun.pause", goalId) } }
                        .buttonStyle(GlassSecondaryButtonStyle())
                } else if !run.isEmpty {
                    Button("Continue") { Task { _ = await store.goalCommand("goalrun.resume", goalId) } }
                        .buttonStyle(GlassSecondaryButtonStyle())
                }
                if working || status == "paused" {
                    Button("Stop") { Task { _ = await store.goalCommand("goalrun.stop", goalId) } }
                        .tint(BunnyPalette.negative)
                }
            }
            .controlSize(.small)
            .disabled(run.isEmpty)
            if total > 0 { ProgressView(value: Double(jsonInt(run, "done")), total: Double(total)).tint(BunnyPalette.positive) }
            if !reason.isEmpty { Text(reason).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning) }
            ForEach(Array(steps.enumerated()), id: \.offset) { _, step in stepRow(step) }
            if !run.isEmpty { noteField(finished: status == "completed") }
        }
        .padding(10)
        .background(BunnyPalette.field.opacity(0.9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(BunnyPalette.positive.opacity(0.45), lineWidth: 1))
        .cornerRadius(9)
    }

    private func stepRow(_ step: [String: Any]) -> some View {
        let state = jsonStr(step, "state")
        let icon = ["done": "checkmark.circle.fill", "running": "circle.dotted", "problem": "exclamationmark.triangle.fill"][state] ?? "circle"
        let color = state == "done" ? BunnyPalette.positive : (state == "problem" ? BunnyPalette.warning : BunnyPalette.muted)
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: icon).foregroundColor(color).accessibilityLabel(state)
            Text(jsonStr(step, "title")).foregroundColor(state == "pending" ? BunnyPalette.muted : BunnyPalette.text)
        }
        .font(.system(size: 11.5))
        .help(jsonStr(step, "note"))
    }

    private func noteField(finished: Bool) -> some View {
        let note = Binding<String>(get: { store.goalNotes[goalId] ?? "" }, set: { store.goalNotes[goalId] = $0 })
        return TextField(finished ? "Ask for a change and Bunny continues…" : "Add a note for the next steps…", text: note)
            .textFieldStyle(.roundedBorder)
            .font(.system(size: 12))
            .onSubmit {
                let text = note.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { return }
                Task { if await store.goalCommand("goalrun.steer", goalId, text: text) { store.goalNotes[goalId] = nil } }
            }
    }
}

// MARK: - Native AppKit Composer TextView (Enter sends, Shift+Enter newline, Up/Down history)

final class BunnyComposerNSTextView: NSTextView {
    /// True when the clipboard or the drag held files or a picture and they were taken.
    var onFiles: ((NSPasteboard) -> Bool)?

    override func paste(_ sender: Any?) {
        if onFiles?(.general) != true { super.paste(sender) }
    }
    // By itself a text view would write the path of a dropped file into the message.
    override func performDragOperation(_ info: NSDraggingInfo) -> Bool {
        onFiles?(info.draggingPasteboard) == true || super.performDragOperation(info)
    }
    var browsingHistory = false
    var onSubmit: (() -> Void)?
    var onHistoryOlder: (() -> Void)?
    var onHistoryNewer: (() -> Void)?

    override func keyDown(with event: NSEvent) {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if hasMarkedText() { super.keyDown(with: event); return }
        // Return / Enter (keyCode 36 or numpad Enter 76)
        if event.keyCode == 36 || event.keyCode == 76 {
            if flags.contains(.shift) || flags.contains(.option) {
                insertNewline(nil)
                return
            }
            onSubmit?()
            return
        }
        let unmodified = flags.intersection([.control, .option, .command, .shift]).isEmpty
        if unmodified && event.keyCode == 126 && (string.isEmpty || browsingHistory) {
            onHistoryOlder?()
            return
        }
        if unmodified && event.keyCode == 125 && browsingHistory {
            onHistoryNewer?()
            return
        }
        super.keyDown(with: event)
    }
}

struct ComposerTextView: NSViewRepresentable {
    @Binding var text: String
    @Binding var focusDraft: Bool
    let placeholder: String
    let onSubmit: () -> Void
    let browsingHistory: Bool
    let onHistoryOlder: () -> Void
    let onHistoryNewer: () -> Void
    let onFiles: (NSPasteboard) -> Bool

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
        tv.setAccessibilityLabel("Message")
        tv.isRichText = false
        tv.isEditable = true
        tv.isSelectable = true
        tv.allowsUndo = true
        tv.isAutomaticQuoteSubstitutionEnabled = false
        tv.isAutomaticDashSubstitutionEnabled = false
        tv.isAutomaticTextReplacementEnabled = false
        tv.drawsBackground = false
        tv.font = NSFont.systemFont(ofSize: 13)
        tv.textColor = NSColor(BunnyPalette.text)
        tv.insertionPointColor = NSColor(calibratedRed: 0.36, green: 0.43, blue: 1.0, alpha: 1.0)
        tv.textContainerInset = NSSize(width: 6, height: 8)
        tv.isVerticallyResizable = true
        tv.isHorizontallyResizable = false
        tv.autoresizingMask = [.width]
        tv.textContainer?.widthTracksTextView = true
        tv.textContainer?.containerSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        tv.browsingHistory = browsingHistory
        tv.onSubmit = onSubmit
        tv.onHistoryOlder = onHistoryOlder
        tv.onHistoryNewer = onHistoryNewer
        tv.onFiles = onFiles
        tv.string = text

        scroll.documentView = tv
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let tv = scroll.documentView as? BunnyComposerNSTextView else { return }
        tv.browsingHistory = browsingHistory
        tv.onSubmit = onSubmit
        tv.onHistoryOlder = onHistoryOlder
        tv.onHistoryNewer = onHistoryNewer
        tv.onFiles = onFiles
        tv.setAccessibilityHelp(placeholder)
        if focusDraft {
            // Defer until SwiftUI has mounted the AppKit editor and applied any new draft.
            DispatchQueue.main.async { [weak tv] in
                guard focusDraft else { return }
                focusDraft = false
                if let tv { tv.window?.makeFirstResponder(tv) }
            }
        }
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
    SlashCommandItem(id: "/goal", usage: "/goal <result you want>", desc: "Work on it for hours until it is done", fill: "/goal ", mode: .goal),
    SlashCommandItem(id: "/secure", usage: "/secure", desc: "Three agents attack a copy of your project, one defends it", fill: "/secure", mode: nil),
    SlashCommandItem(id: "/studio", usage: "/studio <what to make>", desc: "Lead, Game, Software and Quality make it together", fill: "/studio ", mode: nil),
    SlashCommandItem(id: "/models", usage: "/models", desc: "See and test which local model is best at what", fill: "/models", mode: nil),
    SlashCommandItem(id: "/plan", usage: "/plan <goal>", desc: "Step-by-step architecture & verification plan", fill: "/plan ", mode: .plan),
    SlashCommandItem(id: "/build", usage: "/build <objective>", desc: "Create structured autonomous Mission", fill: "/build ", mode: .build),
    SlashCommandItem(id: "/research", usage: "/research <question>", desc: "Look it up on the web, with quotes checked on their pages", fill: "/research ", mode: nil),
    SlashCommandItem(id: "/skydive", usage: "/skydive <topic>", desc: "Launch 30k ft → 0 ft multi-altitude SkyDive", fill: "/skydive ", mode: .skydive),
    SlashCommandItem(id: "/every", usage: "/every <when> <what>", desc: "Do it again and again, for example every weekday at 8:00", fill: "/every ", mode: nil),
    SlashCommandItem(id: "/remind", usage: "/remind <when> <what>", desc: "Remind you of something, once or again and again", fill: "/remind ", mode: nil),
    SlashCommandItem(id: "/noca", usage: "/noca <goal>", desc: "Plan observation-bound NOCA computer-agent run", fill: "/noca ", mode: nil),
    SlashCommandItem(id: "/review", usage: "/review <@file or code>", desc: "Staff-engineer bug, security & patch audit", fill: "/review ", mode: .ask),
    SlashCommandItem(id: "/fix", usage: "/fix <bug or error>", desc: "Root cause + minimal diff + verify command", fill: "/fix ", mode: .ask),
    SlashCommandItem(id: "/explain", usage: "/explain <@file or topic>", desc: "Concise architectural walkthrough", fill: "/explain ", mode: .ask),
    SlashCommandItem(id: "/remember", usage: "/remember <note>", desc: "Tell the chat and every agent something for good", fill: "/remember ", mode: nil),
    SlashCommandItem(id: "/category", usage: "/category <name> for <agent>: <what belongs to it>", desc: "Work and notes that belong together, and the agent that does it", fill: "/category ", mode: nil),
    SlashCommandItem(id: "/clear", usage: "/clear", desc: "Start a new chat (this one stays in Chats)", fill: "/clear", mode: nil),
]

struct ChatScreen: View {
    @ObservedObject var store: AppStore

    private var activityNeedsAttention: Bool {
        !store.pendingApprovals.isEmpty || MissionWords.current(store.missions) != nil
    }

    var body: some View {
        GeometryReader { area in
            HStack(alignment: .top, spacing: 0) {
                conversation(compact: area.size.height < 590 || store.composerMode == .build && area.size.height < 670)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                if store.config.inspectorOpen && area.size.width >= 860 {
                    Rectangle()
                        .fill(BunnyPalette.border)
                        .frame(width: 1)
                    OrbitActivity(store: store)
                        .frame(width: min(310, max(256, area.size.width * 0.27)))
                        .padding(.vertical, 16)
                        .padding(.horizontal, 16)
                }
            }
        }
    }

    private func conversation(compact: Bool) -> some View {
        VStack(spacing: 0) {
            AdaptiveToolbar(spacing: 8) {
                HStack(spacing: 8) {
                    if store.config.sidebarCollapsed && !store.previewEnabled {
                        Button {
                            store.toggleSidebar()
                        } label: {
                            Image(systemName: "sidebar.leading")
                                .font(.system(size: 13.5, weight: .medium))
                                .foregroundColor(BunnyPalette.text)
                                .frame(width: 28, height: 28)
                                .background(
                                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                                        .fill(Color.white.opacity(0.06))
                                )
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .help("Show sidebar ⌘\\")
                        .accessibilityLabel("Show sidebar")

                        Button {
                            Task {
                                await store.startNewChat()
                                store.savedChats = ChatArchive.list()
                            }
                        } label: {
                            Image(systemName: "plus.message")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundColor(BunnyPalette.text)
                                .frame(width: 28, height: 28)
                                .background(
                                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                                        .fill(Color.white.opacity(0.06))
                                )
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .help("New chat ⌘N")
                        .accessibilityLabel("New chat")
                    }

                    Picker("Speaker", selection: $store.selectedSpeakerSlot) {
                        Text("Bunny (Main)").tag(0)
                        Text("Gada (Slot 1)").tag(1)
                        Text("Spear (Slot 2)").tag(2)
                        Text("Chakra (Slot 3)").tag(3)
                        Text("Sword (Slot 4)").tag(4)
                    }
                    .labelsHidden()
                    .frame(width: 132)

                    Picker("Model", selection: $store.selectedModelId) {
                        ForEach(store.modelOptions) { opt in
                            Text(opt.label).tag(opt.id)
                        }
                    }
                    .labelsHidden()
                    .frame(width: 195)
                }
            } trailing: {
                HStack(spacing: 8) {
                    if store.config.sidebarCollapsed && !store.connected {
                        HStack(spacing: 5) {
                            Circle().fill(BunnyPalette.negative).frame(width: 6.5, height: 6.5)
                            Text("Offline")
                                .font(.system(size: 11, weight: .medium))
                                .foregroundColor(BunnyPalette.muted)
                        }
                        .help(store.statusText)
                    }

                    Menu {
                        Picker("Approvals", selection: Binding(get: { store.config.approvalMode }, set: { mode in Task { await store.chooseApprovals(mode) } })) {
                            ForEach(ApprovalMode.allCases, id: \.self) { Text($0.label).tag($0) }
                        }
                        .pickerStyle(.inline)
                        Text(store.config.approvalMode.explanation)
                    } label: {
                        Text(store.config.approvalMode.label)
                            .font(.system(size: 11, weight: .semibold, design: .monospaced))
                            .foregroundColor(store.config.approvalMode == .bypass ? BunnyPalette.warning : BunnyPalette.text)
                    }
                    .menuStyle(.borderlessButton)
                    .fixedSize()
                    .help(store.config.approvalMode.explanation)
                    .accessibilityLabel("Approvals for work from the chat: \(store.config.approvalMode.label)")

                    GlassCapabilityToggle(label: "Local only", isOn: $store.localOnly)

                    Button {
                        store.toggleInspector()
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "sidebar.trailing")
                                .font(.system(size: 12, weight: .medium))
                            Text(store.previewEnabled ? "Details" : "Activity")
                                .font(.system(size: 12, weight: store.config.inspectorOpen ? .semibold : .medium))
                            if activityNeedsAttention {
                                Circle()
                                    .fill(BunnyPalette.warning)
                                    .frame(width: 6, height: 6)
                            }
                        }
                        .foregroundColor(store.config.inspectorOpen ? BunnyPalette.glow : BunnyPalette.text)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .fill(store.config.inspectorOpen ? BunnyPalette.action.opacity(0.18) : BunnyPalette.elevated.opacity(0.68))
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .strokeBorder(
                                    store.config.inspectorOpen ? BunnyPalette.glow.opacity(0.42) : Color.white.opacity(0.14),
                                    lineWidth: 1
                                )
                        )
                    }
                    .buttonStyle(.plain)
                    .help(store.previewEnabled ? "Toggle work details ⌥⌘I" : (store.config.inspectorOpen ? "Hide activity ⌥⌘I" : "Show activity ⌥⌘I"))
                    .accessibilityLabel(store.previewEnabled ? "Toggle work details" : (store.config.inspectorOpen ? "Hide activity inspector" : "Show activity inspector"))
                    .accessibilityAddTraits(store.config.inspectorOpen ? .isSelected : [])
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 10)

            Rectangle()
                .fill(BunnyPalette.border.opacity(0.65))
                .frame(height: 1)

            // Messages Stream (centered reading column, full-width scroll track)
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        if store.chatMessages.isEmpty {
                            if store.previewEnabled {
                                FirstSession(store: store, compact: compact)
                                    .frame(minHeight: compact ? 0 : 274)
                            } else {
                                OrbitWelcome(compact: compact, asksFirst: store.config.approvalMode == .ask)
                                    .containerRelativeFrame(.vertical, alignment: .center)
                            }
                        }
                        ForEach(store.chatMessages) { msg in
                            messageRow(msg)
                                .id(msg.id)
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.vertical, 14)
                    .frame(maxWidth: 820, alignment: .leading)
                    .frame(maxWidth: .infinity)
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

            // Centered composer and contextual bars
            VStack(spacing: 8) {
                // Inline Voice Quick Bar
                if jsonBool(store.voiceState, "open") { voiceQuickBar }

                // Contextual Popups (/ Slash Commands or @ Mention Suggestions)
                if let slashMatches = matchingSlashCommands(), !slashMatches.isEmpty {
                    slashPaletteView(slashMatches)
                } else if let mentionMatches = matchingMentionSuggestions(), !mentionMatches.isEmpty {
                    mentionPaletteView(mentionMatches)
                }

                if store.unsavedChat {
                    HStack {
                        Text("Unsaved chat. Keep this window open and check free disk space.")
                        Button("Retry save") { _ = store.saveCurrentChat() }
                    }.font(.callout)
                }
                // Claude Code / Codex Multi-Line Composer
                composerPanel
                if !store.previewEnabled && store.chatMessages.isEmpty && !compact && store.chatDraft.isEmpty {
                    HStack(spacing: 22) {
                        suggestion("Plan a release", "list.bullet.clipboard", .plan, "/plan Plan the next release")
                        suggestion("Review code", "chevron.left.forwardslash.chevron.right", .ask, "/review ")
                        suggestion(store.previewEnabled ? "Brief me on sync" : "Research sync", "binoculars", .skydive, "/skydive Compare offline sync strategies")
                    }
                    .padding(.vertical, 4)
                }
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 16)
            .padding(.top, 6)
            .frame(maxWidth: 820)
            .frame(maxWidth: .infinity)
        }
        .dropDestination(for: URL.self) { urls, _ in
            let files = urls.filter(\.isFileURL)
            Task { await store.attach(files) }
            return !files.isEmpty
        } isTargeted: { store.dropTarget = $0 }
        .overlay {
            if store.dropTarget {
                RoundedRectangle(cornerRadius: 14).strokeBorder(BunnyPalette.glow, style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
                    .background(BunnyPalette.sidebar.opacity(0.72))
                    .overlay(Label("Drop files or pictures to ask about them", systemImage: "arrow.down.doc").font(.system(size: 15, weight: .semibold)).foregroundColor(BunnyPalette.text))
                    .padding(10).allowsHitTesting(false)
            }
        }
        .onAppear {
            if store.composerCatalogSkyDriveFiles.isEmpty && store.connected {
                Task { await store.loadComposerCatalog() }
            }
        }
    }

    private func suggestion(_ label: String, _ icon: String, _ mode: ComposerMode, _ draft: String) -> some View {
        Button {
            if store.composerMode != .auto { store.composerMode = mode }
            store.chatDraft = draft
        } label: { Label(label, systemImage: icon) }
        .buttonStyle(.plain)
        .font(.system(size: 12, weight: .medium))
        .foregroundColor(BunnyPalette.muted)
    }

    // MARK: - Rich Message Row

    private func messageRow(_ msg: ChatMessage) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            // Header row
            HStack(spacing: 8) {
                Text(msg.speaker)
                    .font(.system(size: 11.5, weight: .bold))
                    .foregroundColor(msg.isUser ? BunnyPalette.glow : BunnyPalette.positive)

                StatusBadgePill(text: store.modeName(msg.mode).uppercased(), color: msg.mode.accentColor)

                if !msg.meta.isEmpty {
                    Text(msg.meta)
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundColor(BunnyPalette.subtle)
                }
                if msg.isStreaming {
                    ThinkingOrbView(state: msg.thinking.isEmpty ? .composing : .solving, size: .compact20)
                    TimelineView(.periodic(from: .now, by: 1)) { tick in
                        let seconds = max(0, Int(tick.date.timeIntervalSince(msg.timestamp)))
                        Text("\(seconds) s").monospacedDigit().font(.caption).accessibilityLabel("\(seconds) seconds elapsed")
                    }
                }
                Spacer()
                if let all = msg.versions, all.count > 1, !msg.isStreaming {
                    let shown = msg.shownVersion ?? all.count - 1
                    HStack(spacing: 3) {
                        Button { store.showAnswer(-1, of: msg) } label: { Image(systemName: "chevron.left") }
                            .disabled(shown == 0 || store.chatSending).accessibilityLabel("Earlier answer")
                        Text("\(shown + 1) of \(all.count)").monospacedDigit()
                        Button { store.showAnswer(1, of: msg) } label: { Image(systemName: "chevron.right") }
                            .disabled(shown == all.count - 1 || store.chatSending).accessibilityLabel("Later answer")
                    }
                    .font(.system(size: 10.5, weight: .medium)).buttonStyle(.borderless).foregroundColor(BunnyPalette.muted)
                }
                if store.canAskAgain(msg) {
                    Button { Task { await store.askAgain() } } label: {
                        Label("New answer", systemImage: "arrow.clockwise").font(.system(size: 10.5, weight: .medium))
                    }
                    .buttonStyle(.borderless).foregroundColor(BunnyPalette.muted)
                    .help("Ask the same question again. This answer stays.")
                }
                if msg.isUser && store.editingMessageId == nil && [.auto, .ask, .plan].contains(msg.mode) {
                    Button { store.beginEdit(msg) } label: {
                        Label("Edit", systemImage: "pencil").font(.system(size: 10.5, weight: .medium))
                    }
                    .buttonStyle(.borderless).foregroundColor(BunnyPalette.muted)
                    .disabled(!store.canEdit(msg))
                    .help(store.chatDraft.isEmpty ? "Change this question and go on from here" : "Send or clear your new message first")
                }
                if !msg.text.isEmpty {
                    Button {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(msg.text, forType: .string)
                        store.showToast("Copied to clipboard")
                    } label: {
                        Label("Copy", systemImage: "doc.on.doc")
                            .font(.system(size: 10.5, weight: .medium))
                    }
                    .buttonStyle(.borderless)
                    .foregroundColor(BunnyPalette.muted)
                }
            }

            // Attached context chips
            if !msg.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(msg.attachments, id: \.self) { ref in
                            HStack(spacing: 4) {
                                Image(systemName: ChatFiles.icon(ref))
                                    .font(.system(size: 9.5))
                                Text(ChatFiles.label(ref))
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
                Text(msg.thinking.isEmpty ? "Waiting for a response…" : "Thinking…")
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
                    .buttonStyle(GlassPrimaryButtonStyle(tint: BunnyPalette.positive))

                    Button {
                        Task { await store.saveCodeBlockToSkyDrive(code: msg.text, language: "md") }
                    } label: {
                        Label(store.previewEnabled ? "Save plan to Files" : "Save Plan to SkyDrive", systemImage: "externaldrive.badge.plus")
                            .font(.system(size: 11.5))
                    }
                    .buttonStyle(GlassSecondaryButtonStyle())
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
            if let notes = msg.notesUsed, !notes.isEmpty {
                DisclosureGroup("Notes used · \(notes.count)") {
                    ForEach(notes) { note in
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: note.key + (note.inherited ? " · from chat history" : "")).bold()
                            Text(verbatim: "\(note.origin) · \(note.audience)").foregroundColor(BunnyPalette.muted)
                            NoteExclusionButton(store: store, id: note.id)
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 4)
                    }
                    Text("Access shown at answer time. Edit or forget notes in Memory.").foregroundColor(BunnyPalette.muted)
                }.font(.system(size: 12))
            }
            if let note = msg.note { Text(note).font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true) }
            if msg.linkedResearchId != nil {
                InlineResearchCard(message: msg, newest: store.chatMessages.last?.id == msg.id && !store.chatSending, store: store)
            }
            if store.chatMessages.last?.id == msg.id && !msg.isStreaming && !store.chatSending {
                if msg.retryableReply == true {
                    Button("Retry in composer") { store.restoreFailedQuestion(msg) }.disabled(!store.chatDraft.isEmpty)
                }
                OtherWay(message: msg, store: store)
                ForEach(store.chatSuggestions.map { (id: jsonStr($0, "id"), row: $0) }, id: \.id) { SuggestionRow(suggestion: $0.row, store: store) }
            }
            if msg.showsModels == true { ModelLabCard(store: store) }
            if msg.showsSecurity == true { InlineSecurityCard(messageId: msg.id, roundId: msg.linkedSecurityId, store: store) }
            if let gid = msg.linkedGoalId {
                InlineGoalCard(goalId: gid, store: store)
            }
            if let draft = msg.automation { InlineAutomationCard(messageId: msg.id, draft: draft, store: store) }
        }
        .padding(14)
        .background(
            ZStack {
                LinearGradient(
                    colors: msg.isUser
                        ? [BunnyPalette.action.opacity(0.20), BunnyPalette.elevated.opacity(0.58)]
                        : [BunnyPalette.elevated.opacity(0.72), BunnyPalette.sidebar.opacity(0.76)],
                    startPoint: .top,
                    endPoint: .bottom
                )
                LinearGradient(
                    colors: [Color.white.opacity(0.06), Color.clear],
                    startPoint: .top,
                    endPoint: UnitPoint(x: 0.5, y: 0.25)
                )
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .strokeBorder(
                    LinearGradient(
                        colors: msg.isUser
                            ? [Color.white.opacity(0.22), BunnyPalette.glow.opacity(0.42), BunnyPalette.action.opacity(0.18)]
                            : [Color.white.opacity(0.18), BunnyPalette.glow.opacity(0.16), Color.white.opacity(0.05)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1
                )
        )
        .beautifulShadow(.sm)
    }

    // MARK: - Inline Voice Quick Bar

    private var voiceButton: some View {
        let v = store.voiceState
        let voiceOpen = jsonBool(v, "open")
        let voiceCapturing = jsonBool(v, "capturing")
        return Button {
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
                HStack(spacing: 5) {
                    if voiceCapturing {
                        ThinkingOrbView(state: .listening, size: .compact20)
                    } else {
                        Image(systemName: "mic.fill")
                            .font(.system(size: 10.5, weight: .semibold))
                    }
                    if voiceOpen { Text(voiceCapturing ? "Stop Mic" : "Listen").font(.system(size: 11, weight: .semibold)) }
                }
            }
            .buttonStyle(GlassPillButtonStyle(tint: voiceCapturing ? BunnyPalette.positive : BunnyPalette.action, active: voiceCapturing))
            .disabled(!store.connected)
            .help("Talk to Bunny")
            .accessibilityLabel(voiceCapturing ? "Stop the microphone" : voiceOpen ? "Listen" : "Voice")
    }

    private var voiceQuickBar: some View {
        let v = store.voiceState
        let voiceOpen = jsonBool(v, "open")
        let voiceStateLabel = jsonStr(v, "state", default: "OFF")
        let voiceMuted = jsonBool(v, "muted")
        let voiceCapturing = jsonBool(v, "capturing")
        return HStack(spacing: 8) {
            voiceButton
            if voiceOpen {
                Button(voiceMuted ? "Unmute" : "Mute") {
                    Task { _ = await store.sendCommand("voice.mute", data: ["muted": !voiceMuted]); await store.refreshState() }
                }
                .buttonStyle(GlassPillButtonStyle())
                .font(.system(size: 10.5))
                Button("Barge-In") {
                    Task { _ = await store.sendCommand("voice.interrupt", data: ["source": "chat_inline"]); await store.refreshState() }
                }
                .buttonStyle(GlassPillButtonStyle())
                .font(.system(size: 10.5))
                Button("End") {
                    Task { _ = await store.sendCommand("voice.session.close", data: ["source": "chat_inline"]); await store.refreshState() }
                }
                .buttonStyle(GlassPillButtonStyle(tint: BunnyPalette.negative))
                .font(.system(size: 10.5))
                StatusBadgePill(text: voiceStateLabel, color: BunnyPalette.glow, showDot: voiceCapturing)
            } else {
                Text(store.connected ? "Voice ready · tap Voice or open Settings → Voice" : "Connect Bunny Host to use voice")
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
        .padding(.vertical, 5.5)
        .insetGlassWell(cornerRadius: 9)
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
                    if let m = item.mode, store.composerMode != .auto { store.composerMode = m } // In Auto the command itself decides.
                    store.chatDraft = item.fill
                } label: {
                    HStack(spacing: 10) {
                        Text(item.usage)
                            .font(.system(size: 11.5, weight: .bold, design: .monospaced))
                            .foregroundColor(BunnyPalette.glow)
                            .frame(width: 195, alignment: .leading)
                        Text(store.previewEnabled && item.id == "/skydive" ? "Model briefing without web sources" : item.desc)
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
        .padding(9)
        .background(
            ZStack {
                VisualEffectSurface(material: .popover, blendingMode: .withinWindow)
                BunnyPalette.elevated.opacity(0.92)
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(
                    LinearGradient(
                        colors: [Color.white.opacity(0.22), BunnyPalette.glow.opacity(0.45), Color.white.opacity(0.06)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1
                )
        )
        .beautifulShadow(.md)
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
        .padding(9)
        .background(
            ZStack {
                VisualEffectSurface(material: .popover, blendingMode: .withinWindow)
                BunnyPalette.elevated.opacity(0.92)
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(
                    LinearGradient(
                        colors: [Color.white.opacity(0.22), BunnyPalette.glow.opacity(0.45), Color.white.opacity(0.06)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1
                )
        )
        .beautifulShadow(.md)
    }

    // MARK: - Claude Code / Codex Composer Panel

    private var composerPanel: some View {
        VStack(alignment: .leading, spacing: 8) {
            if store.editingMessageId != nil {
                HStack(spacing: 8) {
                    Label("Changing your question. It goes on in a copy; this chat stays as it is.", systemImage: "pencil")
                    Spacer()
                    Button("Cancel") { store.cancelEdit() }.buttonStyle(.borderless)
                }
                .font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
            }
            if store.showsInstructions {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Instructions for this chat").font(.system(size: 12, weight: .semibold)).foregroundColor(BunnyPalette.text)
                        Spacer()
                        Button("Done") { store.showsInstructions = false; _ = store.saveCurrentChat() }.buttonStyle(.borderless)
                    }
                    TextField("For example: answer in simple words, in two or three sentences", text: $store.chatInstructions, axis: .vertical)
                        .lineLimit(2...6).glassInputWell().font(.system(size: 12.5))
                    Text("Every answer of a local model in this chat follows them.").font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
                }
            }

            // Row 2: Active Attachment Chips
            if !store.fileChoices.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(store.fileChoices.count == 1 ? "Use this file again?" : "Which file should I use?").font(.headline)
                    ForEach(store.fileChoices, id: \.self) { file in
                        Button(file) { store.chooseChatFile(file) }
                    }
                    Button("Cancel") { store.fileChoices = [] }
                }.controlSize(.small)
            }
            if !store.composerAttachments.isEmpty || store.attachingFiles > 0 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(store.composerAttachments, id: \.self) { ref in
                            HStack(spacing: 5) {
                                Image(systemName: ChatFiles.icon(ref)).font(.system(size: 10.5)).foregroundColor(BunnyPalette.glow)
                                Text(ChatFiles.label(ref))
                                    .font(.system(size: 11.5))
                                    .foregroundColor(BunnyPalette.text)
                                Button {
                                    store.removeComposerAttachment(ref)
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .font(.system(size: 11))
                                        .foregroundColor(BunnyPalette.muted)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Take off \(ChatFiles.label(ref))")
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(BunnyPalette.field)
                            .overlay(RoundedRectangle(cornerRadius: 6).stroke(BunnyPalette.glow.opacity(0.45), lineWidth: 1))
                            .cornerRadius(6)
                        }
                        if store.attachingFiles > 0 { Text("Reading the file…").font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted) }
                    }
                }
            }

            // Row 3: Optional Structured Build Task Spec (Acceptance Criteria + Verify Command)
            if store.composerMode == .build && store.composerShowTaskSpec {
                HStack(spacing: 8) {
                    TextField("Acceptance criteria", text: $store.composerAcceptanceCriteria)
                        .glassInputWell()
                        .font(.system(size: 11.5))
                    TextField("Verify cmd (e.g. npm test)", text: $store.composerVerifyCommand)
                        .glassInputWell()
                        .font(.system(size: 11.5, design: .monospaced))
                        .frame(width: 210)
                }
            }

            // Row 4: Native AppKit Multi-Line Composer (Enter sends, Shift+Enter newline)
            ZStack(alignment: .topLeading) {
                ComposerTextView(
                    text: Binding(get: { store.chatDraft }, set: {
                        store.chatDraft = $0
                        store.composerHistoryIndex = -1
                    }),
                    focusDraft: $store.focusDraft,
                    placeholder: store.draftPlaceholder,
                    onSubmit: { triggerSend() },
                    browsingHistory: store.composerHistoryIndex >= 0,
                    onHistoryOlder: { store.recallComposerHistory(older: true) },
                    onHistoryNewer: { store.recallComposerHistory(older: false) },
                    onFiles: { ChatFiles.take($0, store) }
                )
                .frame(height: draftHeight)

                if store.chatDraft.isEmpty {
                    Text(store.draftPlaceholder)
                        .font(.system(size: 12.5))
                        .foregroundColor(BunnyPalette.subtle)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }

            HStack(spacing: 6) {
                addMenu
                modeMenu
                if !store.projects.isEmpty { projectMenu }
                if store.composerMode == .build {
                    Button(store.composerShowTaskSpec ? "Hide checks" : "Checks") { store.composerShowTaskSpec.toggle() }
                        .buttonStyle(.borderless).font(.system(size: 11.5)).foregroundColor(BunnyPalette.muted)
                }
                if !store.chatInstructions.isEmpty && !store.showsInstructions {
                    Button { store.showsInstructions = true } label: { Image(systemName: "text.quote").font(.system(size: 12)) }
                        .buttonStyle(.borderless).foregroundColor(BunnyPalette.glow)
                        .help("This chat has instructions: \(store.chatInstructions)").accessibilityLabel("Instructions for this chat")
                }
                Spacer()
                if !jsonBool(store.voiceState, "open") { voiceButton }
                if !store.previewEnabled && (store.chatSending || store.activeStoppableItem != nil) {
                    Button {
                        Task { await store.stopActive() }
                    } label: {
                        Label("Stop", systemImage: "stop.fill")
                            .font(.system(size: 11.5, weight: .semibold))
                    }
                    .buttonStyle(GlassDangerButtonStyle())
                }

                let action = store.previewEnabled && store.composerMode == .skydive ? "Start briefing" : store.composerMode.actionTitle
                Button {
                    triggerSend()
                } label: {
                    if action == "Send" { Image(systemName: "arrow.up").font(.system(size: 13, weight: .bold)) }
                    else { Label(action, systemImage: store.composerMode.icon).font(.system(size: 12, weight: .semibold)) }
                }
                .help("\(action) (Enter)")
                .accessibilityLabel(action)
                .buttonStyle(GlassPrimaryButtonStyle(tint: store.composerMode.accentColor))
                .keyboardShortcut(.return, modifiers: [.command])
                .disabled(store.chatSending || store.chatDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !store.connected)
            }
        }
        .padding(13)
        .background(
            ZStack {
                LinearGradient(
                    colors: [
                        BunnyPalette.elevated.opacity(0.82),
                        BunnyPalette.sidebar.opacity(0.88),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                LinearGradient(
                    colors: [Color.white.opacity(0.025), Color.clear],
                    startPoint: .top,
                    endPoint: UnitPoint(x: 0.5, y: 0.25)
                )
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 15, style: .continuous)
                .strokeBorder(
                    LinearGradient(
                        colors: [
                            BunnyPalette.glow.opacity(0.68),
                            store.composerMode.accentColor.opacity(0.42),
                            BunnyPalette.glow.opacity(0.32),
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1.1
                )
        )
        .beautifulShadow(.lg)
    }

    /// Grows with the message, up to about eight lines.
    private var draftHeight: CGFloat {
        let lines = store.chatDraft.split(separator: "\n", omittingEmptySubsequences: false).reduce(0) { $0 + 1 + $1.count / 100 }
        return min(150, CGFloat(max(2, lines)) * 17 + 18)
    }

    private var addMenu: some View {
        Menu {
            Button("Files or pictures…") { store.chooseChatFiles() }
            if !store.projects.isEmpty {
                Menu("Project") {
                    ForEach(Array(store.projects.enumerated()), id: \.offset) { _, p in
                        let name = jsonStr(p, "name", default: jsonStr(p, "id"))
                        Button(name) { store.addComposerAttachment("@project:\(name)") }
                    }
                }
            }
            Menu(store.previewEnabled ? "From Files" : "From SkyDrive") {
                ForEach(store.composerCatalogSkyDriveFiles.prefix(15), id: \.self) { f in
                    Button(f) { store.addComposerAttachment("@skydrive:\(f)") }
                }
                Divider()
                Button("Refresh the list") { Task { await store.loadComposerCatalog() } }
            }
            Divider()
            Button("Instructions for this chat…") { store.showsInstructions = true }
            Button("Commands") { store.chatDraft = "/"; store.focusDraft = true }.disabled(!store.chatDraft.isEmpty)
            if let use = store.tokenUse, let today = jsonDict(use, "today") {
                Divider()
                Text("\(TokenWords.short(TokenWords.total(today))) tokens today")
            }
        } label: { Image(systemName: "plus").font(.system(size: 13, weight: .semibold)) }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .help("Add files, pictures or instructions").accessibilityLabel("Add")
    }

    private var modeMenu: some View {
        Menu {
            Picker("Mode", selection: Binding(get: { store.composerMode }, set: { mode in
                store.composerMode = mode
                if mode == .build { store.composerShowTaskSpec = true }
            })) {
                ForEach(ComposerMode.allCases) { mode in
                    Label("\(store.modeName(mode)): \(mode.explanation)", systemImage: mode.icon).tag(mode)
                }
            }
            .pickerStyle(.inline).labelsHidden()
            Divider()
            Toggle("Think longer", isOn: $store.composerThink)
        } label: {
            Label(store.modeName(store.composerMode) + (store.composerThink ? " · thinks longer" : ""), systemImage: store.composerMode.icon)
                .labelStyle(.titleAndIcon).font(.system(size: 12, weight: .medium))
        }
        .menuStyle(.borderlessButton).fixedSize()
        .help(store.composerMode.explanation).accessibilityLabel("Mode: \(store.modeName(store.composerMode))")
    }

    private var projectMenu: some View {
        let chosen = store.projects.first { jsonStr($0, "id") == store.composerProjectId }
        return Menu {
            Picker("Project", selection: Binding(get: { store.composerProjectId }, set: { store.openProjectInChat($0) })) {
                Text("No project").tag("")
                ForEach(Array(store.projects.enumerated()), id: \.offset) { _, p in
                    Text(jsonStr(p, "name", default: jsonStr(p, "id"))).tag(jsonStr(p, "id"))
                }
            }
            .pickerStyle(.inline).labelsHidden()
        } label: {
            Label(chosen.map { jsonStr($0, "name", default: jsonStr($0, "id")) } ?? "No project", systemImage: "folder")
                .labelStyle(.titleAndIcon).font(.system(size: 12, weight: .medium)).lineLimit(1)
        }
        .menuStyle(.borderlessButton).fixedSize()
        .accessibilityLabel("Project")
    }

    private func triggerSend() {
        let trimmed = store.chatDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !store.chatSending else { return }
        guard store.connected else {
            store.showToast("Bunny Host is not connected yet")
            return
        }
        let text = store.chatDraft
        if store.editingMessageId != nil { Task { await store.sendEdit(text) }; return }
        store.chatDraft = ""
        Task { await store.sendChat(prompt: text) }
    }
}

private struct OrbitWelcome: View {
    let compact: Bool
    let asksFirst: Bool

    var body: some View {
        VStack(spacing: compact ? 6 : 14) {
            ZStack {
                Canvas { context, size in
                    let center = CGPoint(x: size.width / 2, y: size.height / 2)
                    for i in 0..<120 {
                        let x = CGFloat(i * 173 % 791) / 791 * size.width
                        let y = CGFloat(i * i * 37 % 251) / 251 * size.height
                        let d = CGFloat(i % 3 + 1) * 0.75
                        let star = Path(ellipseIn: CGRect(x: x, y: y, width: d, height: d))
                        context.fill(star, with: .color(BunnyPalette.glow.opacity(0.44)))
                    }
                    context.translateBy(x: center.x, y: center.y)
                    context.rotate(by: .degrees(-12))
                    for i in 0..<4 {
                        let w = min(size.width * 0.36, size.height * 1.32) * (0.4 + CGFloat(i) * 0.2)
                        let h = w * 0.31
                        let path = Path(ellipseIn: CGRect(x: -w, y: -h, width: 2*w, height: 2*h))
                        context.stroke(path, with: .color(BunnyPalette.glow.opacity(0.42 - Double(i)*0.08)), lineWidth: 1)
                        if i == 1 || i == 3 {
                            let x = i == 1 ? -w : w
                            context.fill(Path(ellipseIn: CGRect(x: x-4, y: -4, width: 8, height: 8)),
                                         with: .color(i == 1 ? BunnyPalette.glow : .orange))
                        }
                    }
                }
                if let image = CharacterArt.image(named: "bunny.hero") {
                    Image(nsImage: image).resizable().scaledToFit()
                        .frame(height: compact ? 65 : 106)
                        .shadow(color: BunnyPalette.action.opacity(0.65), radius: 25)
                }
            }
            .frame(height: compact ? 110 : 180)
            Text("What are we building?")
                .font(.system(size: compact ? 25 : 36, weight: .semibold)).tracking(-1)
            Text("Local only keeps model requests on this Mac. Web research uses Claude\(asksFirst ? " after you approve it" : "").")
                .multilineTextAlignment(.center)
                .font(.system(size: 14)).foregroundColor(BunnyPalette.muted)
        }
        .frame(maxWidth: .infinity)
    }
}

private struct OrbitActivity: View {
    @ObservedObject var store: AppStore
    private let names = ["Gada", "Spear", "Chakra", "Sword"]

    private func showTasks(_ tab: TasksSubTab) {
        store.tasksSubTab = tab
        store.selectedTab = .tasks
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                team
                mission
                approvals
                Button { store.settingsSubTab = .voice; store.selectedTab = .settings } label: {
                    Label("Voice Studio", systemImage: "waveform")
                }.buttonStyle(GlassSecondaryButtonStyle())
            }.padding(3)
        }
    }

    private var team: some View {
        let active = store.notchChips.filter { $0.kind == "slot" && $0.isActive }.count
        return GlassCard(padding: 18) {
            VStack(spacing: 22) {
                HStack {
                    Text("Agent team").font(.headline)
                    Spacer()
                    Button(store.connected ? "\(active) active" : "Offline") { showTasks(.agents) }
                        .buttonStyle(.plain).foregroundColor(BunnyPalette.glow)
                }
                HStack(spacing: 4) {
                    ForEach(0..<4, id: \.self) { index in
                        let slots = store.personalAgentSlots
                        let slot = index < slots.count ? slots[index] : [:]
                        let name = jsonStr(jsonDict(slot, "presentation") ?? [:], "label", default: names[index])
                        let weapon = jsonStr(slot, "weapon", default: names[index]).lowercased()
                        Button { showTasks(.agents) } label: {
                            VStack(spacing: 9) {
                                if let image = CharacterArt.image(named: weapon + ".hero") ?? CharacterArt.image(named: weapon + ".compact") {
                                    Image(nsImage: image).resizable().scaledToFit().frame(width: 44, height: 46)
                                }
                                Text(name).lineLimit(1).font(.caption).foregroundColor(BunnyPalette.muted)
                            }.frame(maxWidth: .infinity)
                        }.buttonStyle(.plain).help("View " + name + " in Tasks")
                    }
                }
            }
        }
    }

    private var mission: some View {
        let current = MissionWords.current(store.missions)
        return GlassCard(padding: 18) {
            VStack(alignment: .leading, spacing: 14) {
                Text("CURRENT MISSION").font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .tracking(1.2).foregroundColor(BunnyPalette.muted)
                if let m = current, store.connected {
                    let steps = jsonArray(m, "steps")
                    let done = steps.filter { jsonStr($0, "state") == "completed" }.count
                    Text(jsonStr(m, "title", default: jsonStr(m, "objective"))).font(.title3.bold()).lineLimit(2)
                    Text(MissionWords.state(m))
                        .foregroundColor(BunnyPalette.muted)
                    if !steps.isEmpty {
                        ProgressView(value: Double(done), total: Double(steps.count)).tint(BunnyPalette.glow)
                    }
                    HStack {
                        Text("\(done) of \(steps.count) steps").font(.caption)
                        Spacer()
                        Button("Details →") {
                            store.selectedMissionId = jsonStr(m, "id")
                            showTasks(.agents)
                        }.buttonStyle(GlassSecondaryButtonStyle())
                    }
                } else {
                    Text(store.connected ? "No active mission" : "Waiting for Host").font(.title3.bold())
                    Text(store.connected ? "Start a mission from a project or use Build in chat." : store.statusText)
                        .foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true)
                    if store.connected {
                        Button("Open projects →") { showTasks(.projects) }.buttonStyle(GlassSecondaryButtonStyle())
                    } else {
                        Button("Reconnect") { Task { await store.refreshState() } }.buttonStyle(GlassSecondaryButtonStyle())
                    }
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var approvals: some View {
        GlassCard(padding: 18) {
            VStack(alignment: .leading, spacing: 16) {
                Button { store.selectedTab = .approvals } label: {
                    HStack {
                        Text("Needs review").font(.headline)
                        Spacer()
                        Text(store.connected ? String(store.pendingApprovals.count) : "—").foregroundColor(BunnyPalette.glow)
                        Image(systemName: "chevron.right").font(.caption)
                    }
                }.buttonStyle(.plain)
                if !store.connected || store.pendingApprovals.isEmpty {
                    Text(store.connected ? "No pending approvals" : "Connect to check approvals.")
                        .foregroundColor(BunnyPalette.muted)
                } else {
                    ForEach(store.pendingApprovals.prefix(3)) { item in
                        Button {
                            store.selectedApprovalKey = item.key
                            store.selectedTab = .approvals
                            if item.category == "action" { Task { await store.inspectAction(item) } }
                        } label: {
                            HStack {
                                Image(systemName: "checkmark.shield").foregroundColor(BunnyPalette.glow)
                                VStack(alignment: .leading) {
                                    Text(item.title).lineLimit(1)
                                    Text(item.subtitle).font(.caption).foregroundColor(BunnyPalette.muted).lineLimit(1)
                                }
                                Spacer()
                                Image(systemName: "chevron.right").font(.caption)
                            }
                        }.buttonStyle(.plain)
                    }
                }
            }
        }
    }
}

// MARK: - Past chats

struct ChatHistoryList: View {
    @ObservedObject var store: AppStore

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Past chats").font(.system(size: 14, weight: .semibold)).foregroundColor(BunnyPalette.text)
            if store.savedChats.isEmpty {
                Text("No chats yet. Every chat you have is saved here, on this Mac only.")
                    .font(.system(size: 12)).foregroundColor(BunnyPalette.muted)
            } else {
                ScrollView {
                    LazyVStack(spacing: 4) { ForEach(store.savedChats) { row($0) } }
                }
                .frame(maxHeight: 380)
            }
        }
        .padding(14)
        .frame(width: 380, alignment: .leading)
        .background(BunnyPalette.bg)
    }

    private func row(_ chat: SavedChat) -> some View {
        let current = chat.id == store.currentChatId
        return HStack(spacing: 8) {
            Button { Task { await store.openChat(chat) } } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(chat.title).font(.system(size: 12.5, weight: .medium)).foregroundColor(BunnyPalette.text).lineLimit(1)
                    Text("\(chat.updatedAt.formatted(date: .abbreviated, time: .shortened)) · \(chat.messages.count) message\(chat.messages.count == 1 ? "" : "s")\(current ? " · open now" : "")")
                        .font(.system(size: 11)).foregroundColor(BunnyPalette.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open chat: \(chat.title)")
            if store.chatDeleteCandidate == chat.id {
                Button("Delete") { Task { await store.deleteChat(chat.id) } }.foregroundColor(BunnyPalette.negative)
                Button("Keep") { store.chatDeleteCandidate = nil }
            } else {
                Button { store.chatDeleteCandidate = chat.id } label: { Image(systemName: "trash") }
                    .buttonStyle(.plain).foregroundColor(BunnyPalette.muted)
                    .accessibilityLabel("Delete chat: \(chat.title)")
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 9).fill(current ? BunnyPalette.elevated : Color.clear))
    }
}
