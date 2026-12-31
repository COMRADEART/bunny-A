import SwiftUI

/// Research on the web in the chat: first the parts, which the owner can leave out, then the search, and at the end how
/// much was checked. The answer itself is the text of the message. Nothing is looked up before the owner says so.
struct InlineResearchCard: View {
    let message: ChatMessage
    /// The last message, and nothing is being sent: only then can the same question be answered without the web.
    let newest: Bool
    @ObservedObject var store: AppStore

    private var id: String { message.linkedResearchId ?? "" }
    private var row: [String: Any] { store.researchRuns[id] ?? [:] }
    /// The Host announces a change with a new time; the whole research is fetched then.
    private var announced: Int { store.researchList.first(where: { jsonStr($0, "id") == id }).map { jsonInt($0, "changedAt") } ?? 0 }

    static func headline(_ row: [String: Any]) -> String {
        let parts = jsonArray(row, "parts"), findings = jsonArray(row, "findings")
        let checked = findings.filter { jsonBool($0, "checked") }
        switch jsonStr(row, "status") {
        case "planned": return "Search the web for this?"
        case "searching": return parts.count > 1 ? "Searching the web: \(parts.filter { jsonStr($0, "state") != "searching" }.count) of \(parts.count) parts done" : "Searching the web"
        case "checking": return "Checking \(count(findings.count, "quote")) on their pages"
        case "writing": return "Writing the answer from \(count(checked.count, "checked quote"))"
        case "completed": return checked.isEmpty ? "Nothing could be checked" : "\(count(checked.count, "quote")) checked on \(count(Set(checked.compactMap { URL(string: jsonStr($0, "url"))?.host }).count, "website"))"
        case "failed": return "The research did not work"
        case "stopped": return "Stopped"
        case "interrupted": return "Interrupted"
        default: return "Research"
        }
    }
    static func count(_ number: Int, _ word: String) -> String { "\(number) \(word)\(number == 1 ? "" : "s")" }

    static func detail(_ row: [String: Any]) -> String {
        if jsonStr(row, "status") == "planned" { return "Claude receives your question and selected parts, uses your plan and searches the web. Attachments stay here. Bunny checks quotes against the pages." }
        let start = jsonInt(row, "startedAt"), end = jsonInt(row, "finishedAt"), tokens = jsonInt(row, "tokens")
        let seconds = (end - start) / 1_000
        return [start > 0 && end >= start ? (seconds < 100 ? "\(seconds) s" : "\(seconds / 60) min") : "", tokens > 0 ? "\(TokenWords.short(tokens)) tokens" : ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    static func passages(_ row: [String: Any], at index: Int) -> [[String: Any]] {
        let claims = jsonArray(row, "answer"), evidence = jsonArray(row, "evidence")
        guard claims.indices.contains(index) else { return [] }
        let related = evidence.indices.contains(index) ? evidence[index]["related"] as? [Int] ?? [] : []
        let ids = Set((claims[index]["sources"] as? [Int] ?? []) + related)
        return jsonArray(row, "findings").filter { jsonBool($0, "checked") && ids.contains(jsonInt($0, "n")) }
    }

    private var evidenceDetails: some View {
        let evidence = jsonArray(row, "evidence")
        return DisclosureGroup("Check claims and passages") {
            ForEach(Array(jsonArray(row, "answer").enumerated()), id: \.offset) { i, claim in
                let passages = Self.passages(row, at: i)
                VStack(alignment: .leading, spacing: 5) {
                    Text(verbatim: jsonStr(claim, "text")).bold()
                    if passages.isEmpty { Text("No checked passage").foregroundColor(BunnyPalette.warning) }
                    if evidence.indices.contains(i) {
                        if jsonStr(evidence[i], "kind") == "interpretation" { Text("Model interpretation") }
                        ForEach(evidence[i]["warnings"] as? [String] ?? [], id: \.self) { warning in
                            Text(verbatim: warning).foregroundColor(BunnyPalette.warning)
                        }
                    }
                    ForEach(Array(passages.enumerated()), id: \.offset) { _, passage in
                        let site = URL(string: jsonStr(passage, "url"))?.host ?? "Source"
                        let day = jsonStr(passage, "published")
                        Text(verbatim: "[\(jsonInt(passage, "n"))] \(site) · \(day.isEmpty ? "Date unknown" : day)").foregroundColor(BunnyPalette.muted)
                        Text(verbatim: jsonStr(passage, "quote")).textSelection(.enabled)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 6)
            }
        }.font(.system(size: 12))
    }

    var body: some View {
        let status = jsonStr(row, "status"), parts = jsonArray(row, "parts"), planned = status == "planned"
        let working = ["searching", "checking", "writing"].contains(status)
        let left = store.researchLeftOut[id] ?? []
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                if working { ProgressView().controlSize(.small) } else { Image(systemName: "globe").foregroundColor(BunnyPalette.glow).accessibilityHidden(true) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(Self.headline(row)).font(.system(size: 12.5, weight: .semibold)).foregroundColor(BunnyPalette.text)
                    if !Self.detail(row).isEmpty { Text(Self.detail(row)).font(.system(size: 11)).foregroundColor(BunnyPalette.muted).fixedSize(horizontal: false, vertical: true) }
                }
                Spacer()
                if working, jsonInt(row, "startedAt") > 0 {
                    TimelineView(.periodic(from: .now, by: 1)) { tick in
                        let seconds = max(0, Int(tick.date.timeIntervalSince1970 - Double(jsonInt(row, "startedAt")) / 1000))
                        Text("\(seconds) s").monospacedDigit().accessibilityLabel("\(seconds) seconds elapsed")
                    }
                }
                if working { Button("Stop") { Task { await store.researchCommand("research.stop", id) } }.tint(BunnyPalette.negative).controlSize(.small) }
            }
            if status == "completed", !jsonArray(row, "answer").isEmpty { evidenceDetails }
            if status != "completed" {
                ForEach(Array(parts.enumerated()), id: \.offset) { place, part in
                    if planned && parts.count > 1 {
                        Toggle(isOn: Binding(get: { !(store.researchLeftOut[id] ?? []).contains(place) }, set: { store.leaveOut(place, of: id, !$0) })) {
                            Text(jsonStr(part, "question")).font(.system(size: 12)).foregroundColor(left.contains(place) ? BunnyPalette.muted : BunnyPalette.text)
                        }
                        .toggleStyle(.checkbox)
                    } else { partRow(part) }
                }
            }
            // A failed search already shows its reason at its part.
            if ["failed", "interrupted"].contains(status), !jsonStr(row, "error").isEmpty, !parts.contains(where: { !jsonStr($0, "error").isEmpty }) {
                Text(jsonStr(row, "error")).font(.system(size: 11.5)).foregroundColor(BunnyPalette.warning).fixedSize(horizontal: false, vertical: true)
            }
            if planned || (newest && ["failed", "stopped", "interrupted"].contains(status)) {
                HStack(spacing: 8) {
                    if planned {
                        Button("Search the web") { Task { await store.researchCommand("research.start", id, leaveOut: left.sorted()) } }
                            .buttonStyle(GlassPrimaryButtonStyle())
                            .disabled(!parts.isEmpty && left.count >= parts.count)
                    }
                    if newest { Button("Make it a Mission") { Task { await store.correct(message, to: .work) } }.buttonStyle(GlassSecondaryButtonStyle()) }
                    if newest { Button("Just answer") { Task { await store.correct(message, to: .answer) } }.buttonStyle(GlassSecondaryButtonStyle()).help("Answers from the model's memory, without sources") }
                }
                .controlSize(.small)
            }
        }
        .padding(10)
        .background(BunnyPalette.field.opacity(0.9))
        .overlay(RoundedRectangle(cornerRadius: 9).stroke(BunnyPalette.glow.opacity(0.45), lineWidth: 1))
        .cornerRadius(9)
        .task(id: announced) { await store.loadResearch(id) }
    }

    private func partRow(_ part: [String: Any]) -> some View {
        let state = jsonStr(part, "state"), error = jsonStr(part, "error")
        let look: (icon: String, color: Color, word: String) = switch state {
        // Searched, but nothing there that can be used.
        case "done" where !error.isEmpty: ("exclamationmark.circle", BunnyPalette.warning, "No result")
        case "done": ("checkmark.circle.fill", BunnyPalette.positive, "Done")
        case "failed": ("exclamationmark.circle", BunnyPalette.warning, "No result")
        case "stopped": ("stop.circle", BunnyPalette.muted, "Stopped")
        default: ("circle", BunnyPalette.muted, "")
        }
        return HStack(alignment: .top, spacing: 6) {
            Image(systemName: look.icon).font(.system(size: 11)).foregroundColor(look.color).padding(.top, 1).accessibilityLabel(look.word)
            VStack(alignment: .leading, spacing: 1) {
                Text(jsonStr(part, "question")).font(.system(size: 12)).foregroundColor(BunnyPalette.text)
                if !error.isEmpty { Text(error).font(.system(size: 11)).foregroundColor(BunnyPalette.warning) }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }
}
