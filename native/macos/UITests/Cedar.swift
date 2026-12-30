// Driven by scripts/quality/mac-cedar.mjs with temporary credentials and an isolated profile.
import Foundation

@main
struct Cedar {
    enum Failure: Error { case isolation, connection, approval, decision, timeout(String), result, content }

    @MainActor static func main() async throws {
        let args = CommandLine.arguments
        guard args.count == 5, ["deny", "approve", "reopen"].contains(args[1]),
              ProcessInfo.processInfo.environment["BUNNY_HOST_CREDENTIALS_FILE"] == args[4] + "/credentials.json",
              ProcessInfo.processInfo.environment["BUNNY_CONFIG_DIRECTORY"] == args[4] + "/config"
        else { throw Failure.isolation }
        let action = args[1], id = args[2], project = args[3]
        let store = AppStore()
        defer { store.stop() }
        store.config.workspacePreview = true
        guard await store.refreshState() else { throw Failure.connection }
        if action != "reopen" {
            store.openTool(.approvals) {}
            guard store.selectedTab == .approvals, store.pendingApprovals.count == 1,
                  let item = store.pendingApprovals.first, item.targetId == id,
                  item.category == "agent_plan", item.planReference?.isEmpty == false,
                  item.scopeSummary.contains("Local filesystem"), item.scopeSummary.contains("Create file · update.md"),
                  item.scopeSummary.contains("No automatic undo")
            else { throw Failure.approval }
            await store.decideApproval(item, approve: action == "approve")
            guard store.approvalProblem == nil, store.approvalReceipts.count == 1 else { throw Failure.decision }
        }

        let expected = action == "deny" ? "stopped" : "completed"
        var state = ""
        for _ in 0..<100 {
            guard await store.refreshState() else { throw Failure.connection }
            if let mission = store.missions.first(where: { jsonStr($0, "id") == id && jsonStr($0, "projectId") == project }) {
                state = jsonStr(mission, "state")
                if state == expected && store.pendingApprovals.isEmpty { break }
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        guard state == expected, store.pendingApprovals.isEmpty else { throw Failure.timeout(state) }
        guard let work = WorkLifecycle(store.snapshot, kind: "mission", id: id),
              work.label == (action == "deny" ? "Stopped" : "Completed"),
              work.trail.contains("Waiting for approval") else { throw Failure.result }
        print("Host work history", work.trail)
        if action == "deny" { return }
        guard let outcome = work.outcome, outcome.contains("1 verified · 0 unchecked · 0 unfinished"),
              outcome.contains("update.md (verified)") else { throw Failure.result }
        print("PASS reviewed scope and verified completion evidence")
        let journal = URL(fileURLWithPath: args[4] + "/timeline.json")
        let timeline = try JSONEncoder().encode(work.sequence)
        if action == "approve" {
            guard work.trail.contains("Running → Checking → Completed") else { throw Failure.result }
            try timeline.write(to: journal)
        } else {
            guard try Data(contentsOf: journal) == timeline else { throw Failure.result }
            print("PASS same mission ID and journal sequence after restart")
        }
        store.openTool(.results) {}
        let files = store.projectOutputs.filter { $0.project == project && $0.title == "update.md" }
        guard store.showingResults, store.viewingProjects, files.count == 1,
              let file = files.first, file.canOpen else { throw Failure.result }
        await store.openOutput(file)
        let contents = try Data(contentsOf: URL(fileURLWithPath: args[4] + "/expected.md"))
        guard let preview = store.outputPreview, preview.output == file, Data(preview.text.utf8) == contents
        else { throw Failure.content }
    }
}
