import SwiftUI

/// Display only. Keep all commands bound to the engine's original ID and state.
struct WorkLifecycle {
    let label: String
    let review: String?
    let outcome: String?
    let trail: String
    let sequence: [Int]

    init?(_ snapshot: [String: Any], kind: String, id: String) {
        guard !id.isEmpty, let presentation = jsonDict(snapshot, "presentation"),
              let row = jsonArray(presentation, "work").first(where: {
                  jsonStr($0, "kind") == kind && jsonStr($0, "id") == id
              }) else { return nil }
        review = row["review"] as? String
        outcome = row["outcome"] as? String
        label = jsonStr(row, "label")
        guard !label.isEmpty else { return nil }
        let entries = jsonArray(row, "timeline")
        sequence = entries.map { jsonInt($0, "sequence") }
        var names = entries.map { jsonStr($0, "label") }.filter { !$0.isEmpty }
        if names.last != label { names.append(label) }
        trail = names.joined(separator: " → ")
    }
}

struct WorkTrail: View {
    let work: WorkLifecycle
    var body: some View {
        if let outcome = work.outcome {
            Text(outcome).font(.callout).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
        Text(work.trail)
            .font(.callout)
            .foregroundColor(work.label == "Needs review" ? BunnyPalette.text : BunnyPalette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel("Recent work history, " + work.trail.replacingOccurrences(of: " → ", with: ", then "))
    }
}

struct PendingStop {
    static let kinds = ["stop": "task", "mission.stop": "mission", "ptask.cancel": "ptask",
                        "goalrun.stop": "goal", "skydive.cancel": "skydive", "research.stop": "research",
                        "securityround.stop": "security", "noca.stop": "noca"]
    let host: String
    let kind: String
    let target: String
    let operation: String
    var uncertain: Bool
}

extension AppStore {
    // A receipt acknowledges the command. Only a snapshot can confirm the actual ending.
    func reconcileStops() {
        guard !pendingStops.isEmpty else { return }
        for (key, pending) in pendingStops where pending.host == hostId {
            let work = WorkLifecycle(snapshot, kind: pending.kind, id: pending.target)
            let rows: [[String: Any]]
            switch pending.kind {
            case "mission": rows = missions
            case "ptask": rows = persistentTasks
            case "goal": rows = goalRuns
            case "skydive": rows = skyDiveDives
            case "research": rows = researchList
            case "security": rows = securityRounds
            case "noca": rows = nocaRuns
            default: rows = jsonArray(snapshot, "tasks")
            }
            let row = rows.first { jsonStr($0, "id") == pending.target }
            let status = row.map { jsonStr($0, "status", default: jsonStr($0, "state")).lowercased() }
            if work?.label == "Needs review" || (row == nil && work == nil) {
                if !pending.uncertain { pendingStops[key]?.uncertain = true }
            } else if ["Completed", "Stopped", "Failed"].contains(work?.label ?? "") ||
                        (work == nil && ["completed", "stopped", "failed", "cancelled"].contains(status ?? "")) {
                pendingStops.removeValue(forKey: key)
            }
        }
    }

    func stopStatus(_ key: String) -> String? {
        guard let pending = pendingStops[key], pending.host == hostId else { return nil }
        return pending.uncertain || !connected ? "Stop unconfirmed" : "Stopping…"
    }

    var pendingStopSummary: String? {
        let rows = pendingStops.filter { $0.value.host == hostId }
        guard !rows.isEmpty else { return nil }
        return rows.contains(where: { $0.value.uncertain }) || !connected ? "Stop unconfirmed" : "Stopping…"
    }

    func restoreFailedQuestion(_ answer: ChatMessage) {
        guard answer.retryableReply == true, chatMessages.last?.id == answer.id,
              !chatSending, chatDraft.isEmpty, let question = chatMessages.dropLast().last,
              question.isUser else { return }
        chatDraft = question.text
        composerMode = .ask
        focusDraft = true
    }
}

struct EngineHistory: View {
    @ObservedObject var store: AppStore
    private let names = ["agent":"Agent", "ptask":"Connected task", "goal":"Goal", "research":"Research",
                         "skydive":"Model briefing", "security":"Security round", "noca":"NOCA",
                         "objective":"Objective", "schedule":"Schedule", "monitor":"Monitor", "occurrence":"Scheduled run"]
    var body: some View {
        let rows = jsonArray(jsonDict(store.snapshot, "presentation") ?? [:], "work")
            .filter { names[jsonStr($0, "kind")] != nil }
        if !rows.isEmpty || store.pendingStopSummary != nil {
            DisclosureGroup(store.pendingStopSummary ?? "Other work · \(rows.count)") {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(store.pendingStops.keys.sorted()), id: \.self) { key in
                            if let state = store.stopStatus(key) { Text(state + " · " + key).textSelection(.enabled) }
                        }
                        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                            let kind = jsonStr(row, "kind"), id = jsonStr(row, "id")
                            if let work = WorkLifecycle(store.snapshot, kind: kind, id: id) {
                                Text((names[kind] ?? kind) + " · " + String(id.prefix(12))).help(id)
                                WorkTrail(work: work)
                            }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }.frame(maxHeight: 185)
            }.font(.callout).padding(.horizontal, 20).padding(.vertical, 6)
        }
    }
}
