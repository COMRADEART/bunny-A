import Foundation
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif
#if canImport(BunnyCompanionCore)
import BunnyCompanionCore
#endif

enum CompanionTab: Int, Hashable {
    case chat = 0
    case tasks = 1
    case skydrive = 2
    case approvals = 3
    case settings = 4
}

@MainActor
final class CompanionStore: ObservableObject {
    @Published var session: PairedSession? = nil
    @Published var selectedTab: CompanionTab = .chat
    @Published var snapshot: [String: Any] = [:]
    @Published var hostEpoch: String = ""
    @Published var statusLine: String = "Not paired"
    @Published var errorBanner: String? = nil
    @Published var turns: [ChatTurnRecord] = []
    @Published var isPairing: Bool = false

    // Bunny SkyDrive mobile sync state
    @Published var skyDrivePath: String = ""
    @Published var skyDriveEntries: [[String: Any]] = []
    @Published var skyDriveTrash: [[String: Any]] = []
    @Published var skyDriveSelectedPath: String = ""
    @Published var skyDriveFileContent: String = ""
    @Published var skyDriveFileSha256: String = ""
    @Published var skyDriveVersions: [[String: Any]] = []
    @Published var skyDriveShowTrash: Bool = false
    @Published var glassIntensity: Double = 0.7

    private let store: SessionStoreProtocol
    private let client = CompanionClient()
    private let pollPolicy = PollPolicy()
    private var pollTask: Task<Void, Never>? = nil
    private var consecutiveFailures = 0

    init(store: SessionStoreProtocol = KeychainSessionStore()) {
        self.store = store
        self.session = store.load()
        if session != nil {
            statusLine = "Connecting…"
        }
    }

    var hasActiveChat: Bool {
        turns.contains(where: { $0.state == .sending || $0.state == .following })
    }

    var sendBlocked: Bool {
        turns.contains(where: { $0.blocksNewSend })
    }

    // MARK: - Foreground Polling Lifecycle (matches Android onStart/onStop)

    func startPolling() {
        guard session != nil, pollTask == nil else { return }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self = self else { break }
                let delayMs = await self.pollOnce()
                try? await Task.sleep(nanoseconds: UInt64(max(500, delayMs)) * 1_000_000)
            }
        }
    }

    func stopPolling() {
        pollTask?.cancel()
        pollTask = nil
    }

    private func pollOnce() async -> Int64 {
        guard let current = session else { return PollPolicy.otherMs }
        let gen = pollPolicy.issue()
        do {
            let snap = try await client.fetchState(session: current)
            guard pollPolicy.accept(gen) else {
                return PollPolicy.interval(chatPending: hasActiveChat, tasksTab: selectedTab == .tasks)
            }
            consecutiveFailures = 0
            errorBanner = nil
            snapshot = snap
            if let idObj = snap["hostIdentity"] as? [String: Any], let ep = idObj["epoch"] as? String {
                hostEpoch = ep
            }
            statusLine = "Connected · Epoch \(hostEpoch.prefix(8))"
            updateFollowedTurns(from: snap)
            return PollPolicy.interval(chatPending: hasActiveChat, tasksTab: selectedTab == .tasks)
        } catch let failure as HostFailure {
            if failure.kind == .auth || failure.kind == .identity {
                errorBanner = failure.message
                stopPolling()
                try? store.erase()
                session = nil
                statusLine = "Pairing required"
                return PollPolicy.otherMs
            }
            consecutiveFailures += 1
            errorBanner = failure.message
            statusLine = "Reconnecting…"
            return PollPolicy.backoff(consecutiveFailures: consecutiveFailures, retryAfterMs: failure.retryAfterMs)
        } catch {
            consecutiveFailures += 1
            errorBanner = error.localizedDescription
            return PollPolicy.backoff(consecutiveFailures: consecutiveFailures, retryAfterMs: 0)
        }
    }

    private func updateFollowedTurns(from snap: [String: Any]) {
        guard let tasks = snap["tasks"] as? [[String: Any]] else { return }
        for idx in turns.indices where turns[idx].state == .following {
            guard let tid = turns[idx].taskId,
                  let live = tasks.first(where: { ($0["id"] as? String) == tid }) else { continue }
            let st = (live["state"] as? String) ?? ""
            let out = (live["output"] as? String) ?? ""
            let model = live["model"] as? String
            if !out.isEmpty { turns[idx].answer = out }
            if let m = model { turns[idx].model = m }
            if st == "completed" {
                turns[idx].state = .completed
                turns[idx].detail = "Completed"
            } else if st == "failed" || st == "stopped" {
                turns[idx].state = .failed
                turns[idx].detail = (live["error"] as? String) ?? "Task \(st)"
            } else if st == "waiting_for_approval" {
                turns[idx].detail = "Waiting for approval on desktop workstation"
            } else {
                turns[idx].detail = "Running on workstation…"
            }
        }
    }

    // MARK: - Pairing & Self-Revocation

    func pair(origin: String, code: String) async {
        guard !isPairing else { return }
        isPairing = true
        errorBanner = nil
        defer { isPairing = false }
        #if canImport(UIKit)
        let devName = UIDevice.current.name
        #else
        let devName = "Apple Device"
        #endif
        do {
            let paired = try await client.pair(origin: origin, code: code.trimmingCharacters(in: .whitespacesAndNewlines), deviceName: devName)
            try store.save(paired)
            session = paired
            statusLine = "Paired with \(paired.hostId.prefix(8))"
            startPolling()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func unpairAndErase() async {
        stopPolling()
        if let current = session {
            try? await client.revoke(session: current)
        }
        try? store.erase()
        session = nil
        snapshot = [:]
        turns = []
        hostEpoch = ""
        errorBanner = nil
        statusLine = "Unpaired & Keychain erased"
    }

    // MARK: - Commands (Pinned HostId + Epoch + Unique OperationId)

    func submitChat(_ prompt: String) async {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !sendBlocked, let current = session else { return }
        let opId = UUID().uuidString.lowercased()
        let record = ChatTurnRecord(id: opId, prompt: trimmed, hostId: current.hostId, epoch: hostEpoch)
        turns.append(record)
        let idx = turns.count - 1

        do {
            let res = try await client.sendCommand(
                session: current,
                epoch: hostEpoch,
                action: "submit",
                data: [
                    "prompt": trimmed,
                    "mode": "fast",
                    "constraints": ["localOnly": true, "offlineOnly": true],
                ],
                operationId: opId
            )
            let taskObj = (res["task"] as? [String: Any]) ?? ((res["data"] as? [String: Any])?["task"] as? [String: Any]) ?? [:]
            let tid = taskObj["id"] as? String
            turns[idx].taskId = tid
            turns[idx].model = taskObj["model"] as? String
            turns[idx].state = tid != nil ? .following : .completed
            turns[idx].detail = ((taskObj["state"] as? String) == "waiting_for_approval")
                ? "Queued — approve on desktop workstation"
                : "Running on workstation…"
        } catch let failure as HostFailure {
            turns[idx].applyFailure(failure)
        } catch {
            turns[idx].applyFailure(HostFailure.unknown(operationId: opId))
        }
    }

    func reconcileTurn(_ turnId: String) async {
        guard let current = session,
              let idx = turns.firstIndex(where: { $0.id == turnId }),
              turns[idx].state == .outcomeUnknown else { return }
        let checkOpId = UUID().uuidString.lowercased()
        do {
            let res = try await client.sendCommand(
                session: current,
                epoch: hostEpoch,
                action: "operation.status",
                data: ["operationId": turnId],
                operationId: checkOpId
            )
            let d = (res["data"] as? [String: Any]) ?? res
            turns[idx].applyReconciliation(
                opId: (d["operationId"] as? String) ?? "",
                opHostId: current.hostId,
                opEpoch: (d["epoch"] as? String) ?? "",
                opState: (d["state"] as? String) ?? "unknown",
                taskId: d["taskId"] as? String,
                error: d["error"] as? String
            )
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func acknowledgeUnknownTurn(_ turnId: String) {
        if let idx = turns.firstIndex(where: { $0.id == turnId }) {
            turns[idx].acknowledgeUnknown()
        }
    }

    func stopItem(kind: String, id: String) async {
        guard let current = session else { return }
        let action: String
        var data: [String: Any] = ["id": id]
        switch kind {
        case "mission": action = "mission.stop"
        case "ptask": action = "ptask.cancel"
        default: action = "stop"; data["reason"] = "companion_stop"
        }
        do {
            _ = try await client.sendCommand(session: current, epoch: hostEpoch, action: action, data: data, operationId: UUID().uuidString.lowercased())
            _ = await pollOnce()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func sendVoiceText(_ text: String) async {
        guard let current = session, !text.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        do {
            _ = try await client.sendCommand(session: current, epoch: hostEpoch, action: "voice.text", data: ["text": text], operationId: UUID().uuidString.lowercased())
            _ = await pollOnce()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    // MARK: - Bunny SkyDrive Commands (over paired HTTPS bridge)

    func loadSkyDrive(path: String? = nil) async {
        guard let current = session else { return }
        let target = path ?? skyDrivePath
        do {
            let res = try await client.sendCommand(session: current, epoch: hostEpoch, action: "skydrive.list", data: ["path": target], operationId: UUID().uuidString.lowercased())
            let d = (res["data"] as? [String: Any]) ?? res
            skyDrivePath = (d["path"] as? String) ?? target
            skyDriveEntries = (d["entries"] as? [[String: Any]]) ?? []
            let tRes = try await client.sendCommand(session: current, epoch: hostEpoch, action: "skydrive.trash.list", data: [:], operationId: UUID().uuidString.lowercased())
            let td = (tRes["data"] as? [String: Any]) ?? tRes
            skyDriveTrash = (td["items"] as? [[String: Any]]) ?? []
            errorBanner = nil
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func openSkyDriveFile(_ path: String) async {
        guard let current = session else { return }
        do {
            let res = try await client.sendCommand(session: current, epoch: hostEpoch, action: "skydrive.read", data: ["path": path], operationId: UUID().uuidString.lowercased())
            let d = (res["data"] as? [String: Any]) ?? res
            skyDriveSelectedPath = path
            skyDriveFileSha256 = (d["sha256"] as? String) ?? ""
            let enc = (d["encoding"] as? String) ?? "utf8"
            skyDriveFileContent = enc == "utf8" ? ((d["content"] as? String) ?? "") : "[Binary file · \((d["size"] as? Int) ?? 0) bytes]"
            let vRes = try await client.sendCommand(session: current, epoch: hostEpoch, action: "skydrive.versions", data: ["path": path], operationId: UUID().uuidString.lowercased())
            let vd = (vRes["data"] as? [String: Any]) ?? vRes
            skyDriveVersions = (vd["versions"] as? [[String: Any]]) ?? []
            errorBanner = nil
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func saveSkyDriveFile(path: String, content: String, expectedSha256: String? = nil) async {
        guard let current = session else { return }
        var payload: [String: Any] = ["path": path, "content": content, "encoding": "utf8"]
        if let sha = expectedSha256, !sha.isEmpty { payload["expectedSha256"] = sha }
        do {
            _ = try await client.sendCommand(session: current, epoch: hostEpoch, action: "skydrive.write", data: payload, operationId: UUID().uuidString.lowercased())
            await openSkyDriveFile(path)
            await loadSkyDrive(path: skyDrivePath)
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func createSkyDriveFolder(_ name: String) async {
        guard let current = session, !name.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        let target = skyDrivePath.isEmpty ? name : "\(skyDrivePath)/\(name)"
        do {
            _ = try await client.sendCommand(session: current, epoch: hostEpoch, action: "skydrive.mkdir", data: ["path": target], operationId: UUID().uuidString.lowercased())
            await loadSkyDrive(path: skyDrivePath)
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func searchSkyDrive(_ query: String) async {
        guard let current = session else { return }
        let q = query.trimmingCharacters(in: .whitespaces)
        if q.isEmpty { await loadSkyDrive(path: skyDrivePath); return }
        do {
            let res = try await client.sendCommand(session: current, epoch: hostEpoch, action: "skydrive.search", data: ["query": q], operationId: UUID().uuidString.lowercased())
            let d = (res["data"] as? [String: Any]) ?? res
            skyDriveEntries = (d["hits"] as? [[String: Any]]) ?? []
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func deleteSkyDriveFile(_ path: String) async {
        guard let current = session else { return }
        do {
            _ = try await client.sendCommand(session: current, epoch: hostEpoch, action: "skydrive.delete", data: ["path": path], operationId: UUID().uuidString.lowercased())
            if skyDriveSelectedPath == path { skyDriveSelectedPath = ""; skyDriveFileContent = ""; skyDriveVersions = [] }
            await loadSkyDrive(path: skyDrivePath)
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func restoreSkyDriveTrash(_ trashId: String) async {
        guard let current = session else { return }
        do {
            _ = try await client.sendCommand(session: current, epoch: hostEpoch, action: "skydrive.trash.restore", data: ["trashId": trashId], operationId: UUID().uuidString.lowercased())
            await loadSkyDrive(path: skyDrivePath)
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    var skyDriveSummary: [String: Any] {
        (snapshot["skydrive"] as? [String: Any]) ?? [:]
    }
    var skyDiveDives: [[String: Any]] {
        ((snapshot["skydive"] as? [String: Any])?["dives"] as? [[String: Any]]) ?? []
    }

    func launchSkyDive(topic: String, preset: String = "research") async {
        guard let current = session, !topic.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        do {
            _ = try await client.sendCommand(
                session: current,
                epoch: hostEpoch,
                action: "skydive.start",
                data: ["topic": topic, "preset": preset, "localOnly": true, "saveToSkyDrive": true],
                operationId: UUID().uuidString.lowercased()
            )
            _ = await pollOnce()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func cancelSkyDive(_ id: String) async {
        guard let current = session else { return }
        do {
            _ = try await client.sendCommand(session: current, epoch: hostEpoch, action: "skydive.cancel", data: ["id": id], operationId: UUID().uuidString.lowercased())
            _ = await pollOnce()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    // MARK: - Snapshot Projections

    var missions: [[String: Any]] {
        ((snapshot["missions"] as? [String: Any])?["missions"] as? [[String: Any]]) ?? []
    }
    var persistentTasks: [[String: Any]] {
        ((snapshot["persistentTasks"] as? [String: Any])?["tasks"] as? [[String: Any]]) ?? []
    }
    var personalAgents: [[String: Any]] {
        ((snapshot["personalAgents"] as? [String: Any])?["slots"] as? [[String: Any]]) ?? []
    }
    var tasks: [[String: Any]] {
        (snapshot["tasks"] as? [[String: Any]]) ?? []
    }
    var voiceState: [String: Any] {
        (snapshot["voice"] as? [String: Any]) ?? [:]
    }
    var pendingApprovalCount: Int {
        let tCount = tasks.filter { ($0["state"] as? String) == "waiting_for_approval" && $0["missionId"] == nil }.count
        let mCount = missions.filter { ($0["state"] as? String) == "waiting_for_approval" }.count
        let pCount = persistentTasks.filter { ($0["state"] as? String) == "AWAITING_APPROVAL" }.count
        return tCount + mCount + pCount
    }
}
