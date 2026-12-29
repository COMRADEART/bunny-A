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
    @Published var transportMode: String = "Connecting"
    @Published var lastLatencyMs: Int? = nil
    @Published var lastSyncAt: Date? = nil
    @Published var errorBanner: String? = nil
    @Published var turns: [ChatTurnRecord] = []
    @Published var isPairing: Bool = false
    @Published var isUnpairing: Bool = false
    /// Why the workstation did not confirm the revocation; the owner then decides.
    @Published var unpairProblem: String? = nil
    var isInForeground = true
    @Published var pendingInviteOrigin: String = ""
    @Published var pendingInviteCode: String = ""
    @Published var inviteNotice: String? = nil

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
    private var sseTask: Task<Void, Never>? = nil
    private var debounceTask: Task<Void, Never>? = nil
    private var streamLive: Bool = false
    private var consecutiveFailures = 0
    private var streamFailures = 0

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

    // MARK: - Foreground Polling & Real-Time SSE Lifecycle

    func handleIncomingURL(_ url: URL) {
        if applyPastedInvite(url.absoluteString) {
            return
        }
        errorBanner = "Unrecognized pairing link. Only fragment-based bunnya://pair or https:// invites are accepted."
    }

    @discardableResult
    func applyPastedInvite(_ raw: String) -> Bool {
        guard let parsed = PairingInvite.parse(raw) else { return false }
        pendingInviteOrigin = parsed.origin
        pendingInviteCode = parsed.code
        errorBanner = nil
        inviteNotice = "Invite loaded for \(parsed.origin) — review the address and tap Pair Securely."
        return true
    }

    func startPolling() {
        guard session != nil, !isUnpairing else { return }
        if pollTask == nil {
            pollTask = Task { [weak self] in
                while !Task.isCancelled {
                    guard let self = self else { break }
                    let delayMs = await self.pollOnce()
                    try? await Task.sleep(nanoseconds: UInt64(max(500, delayMs)) * 1_000_000)
                }
            }
        }
        startEventStream()
    }

    func stopPolling() {
        pollTask?.cancel()
        pollTask = nil
        sseTask?.cancel()
        sseTask = nil
        debounceTask?.cancel()
        debounceTask = nil
        streamLive = false
    }

    func syncNow() async {
        _ = await pollOnce()
        if !streamLive && session != nil {
            sseTask?.cancel()
            sseTask = nil
            streamFailures = 0
            startEventStream()
        }
    }

    private func startEventStream() {
        guard session != nil, sseTask == nil else { return }
        sseTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self = self, let current = self.session else { break }
                let cursor = (self.snapshot["cursor"] as? Int64)
                    ?? (self.snapshot["cursor"] as? Int).map(Int64.init)
                    ?? 0
                do {
                    try await self.client.openEventStream(session: current, after: cursor) { [weak self] signal in
                        Task { @MainActor in
                            self?.handleStreamSignal(signal)
                        }
                    }
                    self.streamLive = false
                    if self.consecutiveFailures == 0 { self.transportMode = "HTTPS Poll" }
                    if !Task.isCancelled {
                        self.streamFailures += 1
                        let delay = PollPolicy.backoff(consecutiveFailures: self.streamFailures, retryAfterMs: 0)
                        try? await Task.sleep(nanoseconds: UInt64(max(1000, delay)) * 1_000_000)
                    }
                } catch let failure as HostFailure {
                    self.streamLive = false
                    if failure.kind == .auth {
                        self.errorBanner = failure.message
                        self.transportMode = "Offline"
                        self.stopPolling()
                        self.unpairProblem = nil
                        try? self.store.erase()
                        self.session = nil
                        self.statusLine = "Pairing required"
                        return
                    }
                    self.streamFailures += 1
                    self.transportMode = self.consecutiveFailures == 0 ? "HTTPS Poll" : "Reconnecting"
                    let delay = PollPolicy.backoff(consecutiveFailures: self.streamFailures, retryAfterMs: failure.kind == .identity ? 30_000 : failure.retryAfterMs)
                    try? await Task.sleep(nanoseconds: UInt64(max(1000, delay)) * 1_000_000)
                } catch {
                    if Task.isCancelled { break }
                    self.streamLive = false
                    self.streamFailures += 1
                    self.transportMode = self.consecutiveFailures == 0 ? "HTTPS Poll" : "Reconnecting"
                    let delay = PollPolicy.backoff(consecutiveFailures: self.streamFailures, retryAfterMs: 0)
                    try? await Task.sleep(nanoseconds: UInt64(max(1000, delay)) * 1_000_000)
                }
            }
        }
    }

    private func handleStreamSignal(_ signal: SseSignal) {
        switch signal {
        case .ready, .heartbeat:
            streamFailures = 0
            streamLive = true
            transportMode = "Live SSE"
            if signal == .ready {
                scheduleDebouncedRefresh()
            }
        case .invalidate:
            scheduleDebouncedRefresh()
        }
    }

    private func scheduleDebouncedRefresh() {
        debounceTask?.cancel()
        debounceTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 120_000_000)
            guard !Task.isCancelled else { return }
            _ = await self?.pollOnce()
        }
    }

    private func pollOnce() async -> Int64 {
        guard let current = session else { return PollPolicy.otherMs }
        let gen = pollPolicy.issue()
        do {
            let result = try await client.fetchStateTimed(session: current)
            guard pollPolicy.accept(gen) else {
                return streamLive ? 25_000 : PollPolicy.interval(chatPending: hasActiveChat, tasksTab: selectedTab == .tasks)
            }
            consecutiveFailures = 0
            errorBanner = nil
            lastLatencyMs = result.latencyMs
            lastSyncAt = Date()
            snapshot = result.snapshot
            transportMode = streamLive ? "Live SSE" : "HTTPS Poll"
            if let idObj = result.snapshot["hostIdentity"] as? [String: Any], let ep = idObj["epoch"] as? String {
                hostEpoch = ep
            }
            statusLine = "\(transportMode) · \(result.latencyMs) ms"
            updateFollowedTurns(from: result.snapshot)
            return streamLive ? 25_000 : PollPolicy.interval(chatPending: hasActiveChat, tasksTab: selectedTab == .tasks)
        } catch let failure as HostFailure {
            if failure.kind == .auth {
                errorBanner = failure.message
                transportMode = "Offline"
                stopPolling()
                unpairProblem = nil
                try? store.erase()
                session = nil
                statusLine = "Pairing required"
                return PollPolicy.otherMs
            }
            // An untrusted certificate or another Host is often just the network (a hotel sign-in page): keep the pairing, as
            // Android does, and let the owner decide in Settings. Only a refused credential (401) ends it.
            consecutiveFailures += 1
            errorBanner = failure.message
            transportMode = "Reconnecting"
            statusLine = "Reconnecting…"
            return PollPolicy.backoff(consecutiveFailures: consecutiveFailures, retryAfterMs: failure.kind == .identity ? 30_000 : failure.retryAfterMs)
        } catch {
            consecutiveFailures += 1
            errorBanner = error.localizedDescription
            transportMode = "Reconnecting"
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
                turns[idx].detail = ChatTurnRecord.noOutput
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
            pendingInviteOrigin = ""
            pendingInviteCode = ""
            inviteNotice = nil
            statusLine = "Paired with \(paired.hostId.prefix(8))"
            startPolling()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func unpairAndErase() async {
        guard let current = session, !isUnpairing else { return }
        isUnpairing = true
        stopPolling()
        var problem: String?
        do {
            try await client.revoke(session: current)
        } catch let failure as HostFailure where failure.kind == .auth {
            // The workstation already refuses this credential: nothing is left to revoke.
        } catch {
            problem = (error as? HostFailure)?.message ?? "The request failed."
        }
        isUnpairing = false
        // A slow reply is about the old pairing only; meanwhile there may be a new one.
        guard session == current else {
            if isInForeground { startPolling() }
            return
        }
        if let problem {
            // Erasing now would leave the workstation trusting a device nobody can revoke from here.
            unpairProblem = "\(problem) This device kept its pairing."
            if isInForeground { startPolling() }
            return
        }
        forgetHere()
    }

    /// Erases the pairing on this device only. The workstation still lists the device until the owner revokes it there.
    func forgetHere() {
        stopPolling()
        unpairProblem = nil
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
        // Looked up after the wait: unpairing meanwhile empties the list.
        func update(_ change: (inout ChatTurnRecord) -> Void) {
            if let idx = turns.firstIndex(where: { $0.id == opId }) { change(&turns[idx]) }
        }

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
            update { turn in
                turn.taskId = tid
                turn.model = taskObj["model"] as? String
                turn.state = tid != nil ? .following : .completed
                turn.detail = ((taskObj["state"] as? String) == "waiting_for_approval")
                    ? "Queued — approve on desktop workstation"
                    : "Running on workstation…"
            }
        } catch let failure as HostFailure {
            update { $0.applyFailure(failure) }
        } catch {
            update { $0.applyFailure(HostFailure.unknown(operationId: opId)) }
        }
    }

    func reconcileTurn(_ turnId: String) async {
        guard let current = session,
              turns.contains(where: { $0.id == turnId && $0.state == .outcomeUnknown }) else { return }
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
            guard let idx = turns.firstIndex(where: { $0.id == turnId }) else { return }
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
