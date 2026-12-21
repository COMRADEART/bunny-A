import Foundation
import SwiftUI

struct HostCredentials {
    let port: Int
    let token: String
    let path: String
}

struct CommandResult {
    let ok: Bool
    let data: [String: Any]
    let error: String?
    let uncertain: Bool
    let operationId: String
}

@MainActor
final class AppStore: ObservableObject {
    @Published var config: AppConfiguration = AppConfiguration.load()
    @Published var selectedTab: WorkstationTab = .chat
    @Published var tasksSubTab: TasksSubTab = .agents
    @Published var settingsSubTab: SettingsSubTab = .general
    @Published var notchVisible: Bool = true

    // Host connectivity
    @Published var connected: Bool = false
    @Published var eventsConnected: Bool = false
    @Published var statusText: String = "Connecting to Bunny Host…"
    @Published var hostId: String = ""
    @Published var hostEpoch: String = ""
    @Published var cursor: Int64 = 0
    @Published var revision: Int = 0
    @Published var snapshot: [String: Any] = [:]

    // Chat state
    @Published var chatMessages: [ChatMessage] = []
    @Published var chatSending: Bool = false
    @Published var activeChatTaskId: String? = nil
    @Published var selectedSpeakerSlot: Int = 0 // 0 = Bunny, 1..4 = Personal Agents
    @Published var selectedModelId: String = "auto"
    @Published var localOnly: Bool = true

    // Voice live state & log
    @Published var voiceLog: [String] = []
    @Published var voiceRms: Double = 0
    @Published var lastVoiceTranscript: String = ""
    @Published var lastVoiceAnswer: String = ""

    // Approval center state
    @Published var approvalReceipts: [String] = []
    @Published var inspectedAction: [String: Any]? = nil
    @Published var inspectedActionKey: String? = nil

    // Connector roots & Connected Task plan
    @Published var connectorRoots: [[String: Any]] = []
    @Published var pendingPlan: [String: Any]? = nil

    // Pairing & notices
    @Published var lastPairCode: String? = nil
    @Published var toastMessage: String? = nil

    // Screen form states (survive tab switches & avoid SwiftUIMacros dependency on CLT-only Macs)
    @Published var chatDraft: String = ""
    @Published var projFolderPath: String = ""
    @Published var projName: String = ""
    @Published var projDesc: String = ""
    @Published var selectedProjectId: String = ""
    @Published var missionObjective: String = ""
    @Published var teamObjective: String = ""
    @Published var teamOutputDir: String = ""
    @Published var connGoal: String = ""
    @Published var connSelectedModel: String = ""
    @Published var connReviewed: Bool = false
    @Published var connGenerating: Bool = false
    @Published var selectedApprovalKey: String? = nil
    @Published var voiceTextTurn: String = ""
    @Published var historyDetailText: String = "Select a finished task or mission to inspect its canonical Host record."
    @Published var selectedUncertainPtaskId: String? = nil
    @Published var lotusLayer: String = "agent:1"
    @Published var lotusKey: String = ""
    @Published var lotusValue: String = ""
    @Published var lotusQuery: String = ""
    @Published var lotusRecallResult: String = ""
    @Published var selectedMissionId: String? = nil
    @Published var teamRequirementsText: String = ""
    @Published var historyReceiptChain: String = ""
    @Published var micAuthStatus: String = "unknown"
    @Published var speechAuthStatus: String = "unknown"
    @Published var macEcosystem: [String: Any] = [:]

    // Bunny SkyDrive state
    @Published var skyDrivePath: String = ""
    @Published var skyDriveEntries: [[String: Any]] = []
    @Published var skyDriveTrash: [[String: Any]] = []
    @Published var skyDriveShowTrash: Bool = false
    @Published var skyDriveSearchQuery: String = ""
    @Published var skyDriveSearchHits: [[String: Any]] = []
    @Published var skyDriveSelectedPath: String = ""
    @Published var skyDriveFileContent: String = ""
    @Published var skyDriveFileSha256: String = ""
    @Published var skyDriveFileEncoding: String = "utf8"
    @Published var skyDriveFileVersions: [[String: Any]] = []
    @Published var skyDriveShares: [[String: Any]] = []
    @Published var skyDriveNewName: String = ""

    // Bunny SkyDive (Multi-Altitude Deep-Dive Swarm) state
    @Published var skyDiveTopic: String = ""
    @Published var skyDivePreset: String = "research"
    @Published var skyDiveCustomTracks: String = ""
    @Published var selectedSkyDiveId: String = ""
    @Published var selectedSkyDiveDetail: [String: Any] = [:]

    // NVIDIA-Labs NOCA (Open Computer Agent) state
    @Published var nocaGoal: String = ""
    @Published var nocaRequirementsText: String = ""
    @Published var nocaProjectId: String = ""
    @Published var nocaUseComputer: Bool = true
    @Published var nocaUseBrowser: Bool = true
    @Published var nocaUseTerminal: Bool = true
    @Published var selectedNocaRunId: String = ""
    @Published var selectedNocaRunDetail: [String: Any] = [:]
    @Published var nocaBusy: Bool = false

    // Claude-Code / Codex Composer state
    @Published var composerMode: ComposerMode = .ask
    @Published var composerProjectId: String = ""
    @Published var composerAttachments: [String] = []
    @Published var composerThink: Bool = false
    @Published var composerAcceptanceCriteria: String = ""
    @Published var composerVerifyCommand: String = ""
    @Published var composerShowTaskSpec: Bool = false
    @Published var composerCatalogSkyDriveFiles: [String] = []
    @Published var composerHistory: [String] = []
    @Published var composerHistoryIndex: Int = -1
    @Published var expandedThinkingIds: Set<UUID> = []
    @Published var chatStreamTick: Int = 0
    private var chatStreamTask: Task<Void, Never>? = nil

    private var refreshTimer: Timer? = nil
    private var voiceTimer: Timer? = nil
    private var sseTask: Task<Void, Never>? = nil
    private var refreshSeq: Int = 0
    private var appliedSeq: Int = 0
    private var debounceTask: Task<Void, Never>? = nil

    private let session: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.connectionProxyDictionary = [:]
        cfg.timeoutIntervalForRequest = 10
        return URLSession(configuration: cfg)
    }()

    private let commandSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.connectionProxyDictionary = [:]
        cfg.timeoutIntervalForRequest = 30
        return URLSession(configuration: cfg)
    }()

    private let longCommandSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.connectionProxyDictionary = [:]
        cfg.timeoutIntervalForRequest = 330
        return URLSession(configuration: cfg)
    }()

    // MARK: - Credentials Discovery (re-read every call)

    nonisolated func readCredentials() -> HostCredentials? {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser.path
        var candidates: [String] = []
        if let envPath = ProcessInfo.processInfo.environment["BUNNY_HOST_CREDENTIALS_FILE"], !envPath.isEmpty {
            candidates.append(envPath)
        }
        candidates.append("\(home)/.local/state/Bunny-A/development/credentials.json")
        candidates.append("\(home)/Library/Application Support/bunny-a/host-credentials.json")
        candidates.append("\(home)/.bunny/host-credentials.json")

        for p in candidates {
            guard fm.fileExists(atPath: p),
                  let data = try? Data(contentsOf: URL(fileURLWithPath: p)),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let token = obj["token"] as? String, !token.isEmpty else { continue }
            let port: Int
            if let pInt = obj["port"] as? Int { port = pInt }
            else if let pDbl = obj["port"] as? Double { port = Int(pDbl) }
            else { continue }
            if port >= 1 && port <= 65535 {
                return HostCredentials(port: port, token: token, path: p)
            }
        }
        return nil
    }

    // MARK: - Lifecycle

    func start() {
        Task { await refreshState() }
        schedulePolling()
        voiceTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            Task { @MainActor in
                await self?.pollVoiceLevelIfCapturing()
            }
        }
    }

    func stop() {
        refreshTimer?.invalidate()
        voiceTimer?.invalidate()
        sseTask?.cancel()
        debounceTask?.cancel()
    }

    private func schedulePolling() {
        refreshTimer?.invalidate()
        let interval: TimeInterval = eventsConnected ? 15.0 : 3.0
        refreshTimer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
            Task { @MainActor in
                await self?.refreshState()
            }
        }
    }

    func showToast(_ msg: String) {
        toastMessage = msg
        Task {
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            if toastMessage == msg { toastMessage = nil }
        }
    }

    // MARK: - GET /state

    @discardableResult
    func refreshState() async -> Bool {
        refreshSeq += 1
        let seq = refreshSeq
        guard let creds = readCredentials() else {
            if seq >= appliedSeq {
                appliedSeq = seq
                connected = false
                eventsConnected = false
                statusText = "Host credentials not found — start Bunny Host"
            }
            return false
        }
        guard let url = URL(string: "http://127.0.0.1:\(creds.port)/state") else { return false }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("Bearer \(creds.token)", forHTTPHeaderField: "Authorization")

        do {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else { return false }
            if http.statusCode == 401 {
                if seq >= appliedSeq {
                    appliedSeq = seq
                    connected = false
                    statusText = "Host rejected credentials (401)"
                }
                return false
            }
            guard (200..<300).contains(http.statusCode),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let identity = obj["hostIdentity"] as? [String: Any],
                  let newHostId = identity["hostId"] as? String, !newHostId.isEmpty,
                  let newEpoch = identity["epoch"] as? String, !newEpoch.isEmpty else {
                if seq >= appliedSeq {
                    appliedSeq = seq
                    connected = false
                    statusText = "Host returned unreadable /state"
                }
                return false
            }

            if seq < appliedSeq { return true }
            appliedSeq = seq

            let hostChanged = (!hostId.isEmpty && (hostId != newHostId || hostEpoch != newEpoch))
            hostId = newHostId
            hostEpoch = newEpoch
            if let c = obj["cursor"] as? Int64 { cursor = max(cursor, c) }
            else if let c = obj["cursor"] as? Int { cursor = max(cursor, Int64(c)) }
            revision = jsonInt(obj, "revision")
            snapshot = obj
            connected = true
            statusText = "Connected"

            if hostChanged {
                inspectedAction = nil
                inspectedActionKey = nil
                pendingPlan = nil
                approvalReceipts.insert("[\(timeString())] Host restarted (epoch \(newEpoch.prefix(8))) — review approvals again.", at: 0)
            }

            // Track voice transcript/answer log
            if let v = jsonDict(obj, "voice") {
                let ft = jsonStr(v, "finalTranscript")
                if !ft.isEmpty && ft != lastVoiceTranscript {
                    lastVoiceTranscript = ft
                    voiceLog.append("[\(timeString())] You: \(ft)")
                }
                let ans = jsonStr(v, "answer")
                if !ans.isEmpty && ans != lastVoiceAnswer {
                    lastVoiceAnswer = ans
                    voiceLog.append("[\(timeString())] Bunny: \(ans)")
                }
                if let lv = jsonDict(v, "level") {
                    voiceRms = jsonDouble(lv, "rms")
                }
            }

            if sseTask == nil { startEventsStream() }
            return true
        } catch {
            if seq >= appliedSeq {
                appliedSeq = seq
                connected = false
                eventsConnected = false
                statusText = "Host unreachable on 127.0.0.1:\(creds.port)"
                schedulePolling()
            }
            return false
        }
    }

    // MARK: - GET /events (SSE)

    private func startEventsStream() {
        sseTask?.cancel()
        sseTask = Task { [weak self] in
            var backoffSec: UInt64 = 2
            while !Task.isCancelled {
                guard let self = self, let creds = self.readCredentials() else {
                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                    continue
                }
                let cur = await MainActor.run { self.cursor }
                guard let url = URL(string: "http://127.0.0.1:\(creds.port)/events?after=\(cur)") else { break }
                var req = URLRequest(url: url)
                req.setValue("Bearer \(creds.token)", forHTTPHeaderField: "Authorization")
                req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                req.timeoutInterval = 45

                do {
                    let (bytes, resp) = try await self.session.bytes(for: req)
                    guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                        throw URLError(.badServerResponse)
                    }
                    backoffSec = 2
                    await MainActor.run {
                        self.eventsConnected = true
                        self.schedulePolling()
                    }
                    for try await line in bytes.lines {
                        if Task.isCancelled { break }
                        if line.hasPrefix("id:") {
                            let numStr = line.dropFirst(3).trimmingCharacters(in: .whitespaces)
                            if let n = Int64(numStr) {
                                await MainActor.run { if n > self.cursor { self.cursor = n } }
                            }
                        } else if line.hasPrefix("data:") {
                            await MainActor.run { self.scheduleDebouncedRefresh() }
                        }
                    }
                } catch {
                    await MainActor.run {
                        self.eventsConnected = false
                        self.schedulePolling()
                    }
                }
                try? await Task.sleep(nanoseconds: backoffSec * 1_000_000_000)
                backoffSec = min(30, backoffSec * 2)
            }
        }
    }

    private func scheduleDebouncedRefresh() {
        debounceTask?.cancel()
        debounceTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 300_000_000)
            if !Task.isCancelled { await self?.refreshState() }
        }
    }

    private func pollVoiceLevelIfCapturing() async {
        guard connected,
              let v = jsonDict(snapshot, "voice"),
              jsonBool(v, "capturing") else { return }
        let res = await sendCommand("voice.state", data: [:])
        if res.ok, let vObj = jsonDict(res.data, "voice") ?? jsonDict(jsonDict(res.data, "data") ?? [:], "voice"),
           let lv = jsonDict(vObj, "level") {
            voiceRms = jsonDouble(lv, "rms")
        }
    }

    // MARK: - POST /command

    @discardableResult
    func sendCommand(_ action: String, data payload: [String: Any], longTimeout: Bool = false) async -> CommandResult {
        let opId = UUID().uuidString.lowercased()
        guard let creds = readCredentials() else {
            return CommandResult(ok: false, data: [:], error: "Host credentials missing.", uncertain: false, operationId: opId)
        }
        guard connected, !hostId.isEmpty, !hostEpoch.isEmpty else {
            return CommandResult(ok: false, data: [:], error: "Host is not connected.", uncertain: false, operationId: opId)
        }
        guard let url = URL(string: "http://127.0.0.1:\(creds.port)/command") else {
            return CommandResult(ok: false, data: [:], error: "Invalid Host URL.", uncertain: false, operationId: opId)
        }
        let body: [String: Any] = [
            "action": action,
            "data": payload,
            "operationId": opId,
            "expect": ["hostId": hostId, "epoch": hostEpoch]
        ]
        guard let bodyData = try? JSONSerialization.data(withJSONObject: body) else {
            return CommandResult(ok: false, data: [:], error: "Failed to encode command JSON.", uncertain: false, operationId: opId)
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("Bearer \(creds.token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = bodyData

        let sess = longTimeout ? longCommandSession : commandSession
        do {
            let (respData, resp) = try await sess.data(for: req)
            guard let http = resp as? HTTPURLResponse else {
                return CommandResult(ok: false, data: [:], error: "Uncertain outcome: invalid response.", uncertain: true, operationId: opId)
            }
            let obj = (try? JSONSerialization.jsonObject(with: respData) as? [String: Any]) ?? [:]
            if (200..<300).contains(http.statusCode) {
                let opState = jsonStr(jsonDict(obj, "operation") ?? [:], "state")
                if opState == "failed" {
                    return CommandResult(ok: false, data: obj, error: jsonStr(obj, "error", default: "Operation failed."), uncertain: false, operationId: opId)
                }
                return CommandResult(ok: true, data: obj, error: nil, uncertain: false, operationId: opId)
            } else {
                let code = jsonStr(obj, "code")
                let errMsg = jsonStr(obj, "error", default: "HTTP \(http.statusCode)")
                if code == "HOST_IDENTITY_CHANGED" || code == "HOST_EPOCH_CHANGED" {
                    Task { await self.refreshState() }
                }
                let unc = http.statusCode >= 500 || code == "OPERATION_IN_PROGRESS"
                return CommandResult(ok: false, data: obj, error: errMsg, uncertain: unc, operationId: opId)
            }
        } catch {
            return CommandResult(ok: false, data: [:], error: error.localizedDescription, uncertain: true, operationId: opId)
        }
    }

    // MARK: - Derived Views from /state

    var providers: [[String: Any]] { jsonArray(snapshot, "providers") }
    var tasks: [[String: Any]] { jsonArray(snapshot, "tasks") }
    var missions: [[String: Any]] { jsonArray(jsonDict(snapshot, "missions") ?? [:], "missions") }
    var missionsEnabled: Bool { jsonBool(jsonDict(snapshot, "missions") ?? [:], "enabled", default: true) }
    var persistentTasks: [[String: Any]] { jsonArray(jsonDict(snapshot, "persistentTasks") ?? [:], "tasks") }
    var persistentPolicy: [String: Any] { jsonDict(jsonDict(snapshot, "persistentTasks") ?? [:], "policy") ?? [:] }
    var personalAgentSlots: [[String: Any]] { jsonArray(jsonDict(snapshot, "personalAgents") ?? [:], "slots") }
    var agents: [[String: Any]] { jsonArray(jsonDict(snapshot, "agents") ?? [:], "agents") }
    var projects: [[String: Any]] { jsonArray(snapshot, "projects") }
    var lotusMemories: [[String: Any]] { jsonArray(jsonDict(snapshot, "lotus") ?? [:], "memories") }
    var skyDriveSummary: [String: Any] { jsonDict(snapshot, "skydrive") ?? [:] }
    var skyDiveDives: [[String: Any]] { jsonArray(jsonDict(snapshot, "skydive") ?? [:], "dives") }
    var nocaRuns: [[String: Any]] { jsonArray(jsonDict(snapshot, "noca") ?? [:], "runs") }

    func loadNocaRun(_ id: String) async {
        guard !id.isEmpty else { return }
        selectedNocaRunId = id
        let res = await sendCommand("noca.get", data: ["id": id])
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            selectedNocaRunDetail = jsonDict(d, "run") ?? [:]
        }
    }

    func planNocaRun(goalOverride: String? = nil) async {
        let goal = (goalOverride ?? nocaGoal).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !goal.isEmpty, !nocaBusy else { return }
        nocaBusy = true
        defer { nocaBusy = false }

        var profiles: [String] = []
        if nocaUseTerminal { profiles.append("terminal_use") }
        if nocaUseComputer { profiles.append("computer_use") }
        if nocaUseBrowser { profiles.append("browser_use") }
        if profiles.isEmpty { profiles = ["terminal_use"] }

        let reqs = nocaRequirementsText
            .split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }

        var payload: [String: Any] = [
            "goal": goal,
            "profiles": profiles,
            "requirements": reqs,
        ]
        if !nocaProjectId.isEmpty { payload["projectId"] = nocaProjectId }

        let res = await sendCommand("noca.plan", data: payload, longTimeout: true)
        if res.ok {
            if goalOverride == nil {
                nocaGoal = ""
                nocaRequirementsText = ""
            }
            let d = jsonDict(res.data, "data") ?? res.data
            let run = jsonDict(d, "run") ?? [:]
            let rid = jsonStr(run, "id")
            selectedNocaRunId = rid
            selectedNocaRunDetail = run
            showToast("NOCA run planned (\(jsonArray(run, "steps").count) steps)")
            await refreshState()
        } else {
            showToast("NOCA plan failed: \(res.error ?? "error")")
        }
    }

    func stepNocaRun() async {
        let rid = selectedNocaRunId
        guard !rid.isEmpty, !nocaBusy else { return }
        nocaBusy = true
        defer { nocaBusy = false }
        let res = await sendCommand("noca.step", data: ["id": rid], longTimeout: true)
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            selectedNocaRunDetail = jsonDict(d, "run") ?? [:]
            let st = jsonStr(selectedNocaRunDetail, "status")
            showToast(st == "awaiting_approval" ? "Approval required for exact call" : "NOCA step: \(st)")
            await refreshState()
        } else {
            showToast("NOCA step failed: \(res.error ?? "error")")
            await loadNocaRun(rid)
        }
    }

    func approveNocaPendingCall() async {
        let rid = selectedNocaRunId
        guard !rid.isEmpty, let pending = jsonDict(selectedNocaRunDetail, "pendingCall"), !nocaBusy else { return }
        let cid = jsonStr(pending, "callId")
        let digest = jsonStr(pending, "callDigest")
        guard !cid.isEmpty, !digest.isEmpty else { return }
        nocaBusy = true
        defer { nocaBusy = false }
        let res = await sendCommand("noca.approve", data: ["id": rid, "callId": cid, "callDigest": digest], longTimeout: true)
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            selectedNocaRunDetail = jsonDict(d, "run") ?? [:]
            showToast("Approved exact call executed")
            await refreshState()
        } else {
            showToast("Approval refused: \(res.error ?? "error")")
            await loadNocaRun(rid)
        }
    }

    func denyNocaPendingCall() async {
        let rid = selectedNocaRunId
        guard !rid.isEmpty, let pending = jsonDict(selectedNocaRunDetail, "pendingCall"), !nocaBusy else { return }
        let cid = jsonStr(pending, "callId")
        guard !cid.isEmpty else { return }
        nocaBusy = true
        defer { nocaBusy = false }
        let res = await sendCommand("noca.deny", data: ["id": rid, "callId": cid, "reason": "Denied in macOS NOCA screen"])
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            selectedNocaRunDetail = jsonDict(d, "run") ?? [:]
            showToast("Pending call denied")
            await refreshState()
        } else {
            showToast("Deny failed: \(res.error ?? "error")")
        }
    }

    func reconcileNocaRun() async {
        let rid = selectedNocaRunId
        guard !rid.isEmpty, !nocaBusy else { return }
        nocaBusy = true
        defer { nocaBusy = false }
        let res = await sendCommand("noca.reconcile", data: ["id": rid])
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            selectedNocaRunDetail = jsonDict(d, "run") ?? [:]
            showToast("Target state reconciled with fresh state_id")
            await refreshState()
        } else {
            showToast("Reconcile failed: \(res.error ?? "error")")
        }
    }

    func assessNocaRun() async {
        let rid = selectedNocaRunId
        guard !rid.isEmpty, !nocaBusy else { return }
        nocaBusy = true
        defer { nocaBusy = false }
        let res = await sendCommand("noca.assess", data: ["id": rid])
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            selectedNocaRunDetail = jsonDict(d, "run") ?? [:]
            let verdict = jsonStr(jsonDict(selectedNocaRunDetail, "assessment") ?? [:], "verdict", default: "assessed")
            showToast("Evidence verdict: \(verdict.uppercased())")
            await refreshState()
        } else {
            showToast("Assess failed: \(res.error ?? "error")")
        }
    }

    func stopNocaRun() async {
        let rid = selectedNocaRunId
        guard !rid.isEmpty else { return }
        let res = await sendCommand("noca.stop", data: ["id": rid, "reason": "Stopped by operator"])
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            selectedNocaRunDetail = jsonDict(d, "run") ?? [:]
            showToast("NOCA run stopped")
            await refreshState()
        } else {
            showToast("Stop failed: \(res.error ?? "error")")
        }
    }

    func loadSkyDiveDetail(_ id: String) async {
        guard !id.isEmpty else { return }
        selectedSkyDiveId = id
        let res = await sendCommand("skydive.get", data: ["id": id])
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            selectedSkyDiveDetail = jsonDict(d, "dive") ?? [:]
        }
    }

    func loadSkyDrive(path: String? = nil) async {
        let target = path ?? skyDrivePath
        let res = await sendCommand("skydrive.list", data: ["path": target])
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            skyDrivePath = jsonStr(d, "path", default: target)
            skyDriveEntries = jsonArray(d, "entries")
            skyDriveSearchHits = []
        } else {
            showToast("SkyDrive: \(res.error ?? "load failed")")
        }
        let trashRes = await sendCommand("skydrive.trash.list", data: [:])
        if trashRes.ok {
            let td = jsonDict(trashRes.data, "data") ?? trashRes.data
            skyDriveTrash = jsonArray(td, "items")
        }
        let shareRes = await sendCommand("skydrive.share.list", data: [:])
        if shareRes.ok {
            let sd = jsonDict(shareRes.data, "data") ?? shareRes.data
            skyDriveShares = jsonArray(sd, "shares")
        }
    }

    func openSkyDriveFile(_ virtualPath: String) async {
        let res = await sendCommand("skydrive.read", data: ["path": virtualPath])
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            skyDriveSelectedPath = virtualPath
            skyDriveFileEncoding = jsonStr(d, "encoding", default: "utf8")
            skyDriveFileSha256 = jsonStr(d, "sha256")
            skyDriveFileContent = skyDriveFileEncoding == "utf8" ? jsonStr(d, "content") : "[Binary file · \(jsonInt(d, "size")) bytes · use Export to save locally]"
            let vRes = await sendCommand("skydrive.versions", data: ["path": virtualPath])
            if vRes.ok {
                let vd = jsonDict(vRes.data, "data") ?? vRes.data
                skyDriveFileVersions = jsonArray(vd, "versions")
            }
        } else {
            showToast("Read failed: \(res.error ?? "error")")
        }
    }
    var devices: [[String: Any]] { jsonArray(snapshot, "devices") }
    var voiceState: [String: Any] { jsonDict(snapshot, "voice") ?? [:] }
    var thermalState: [String: Any] { jsonDict(snapshot, "thermal") ?? [:] }

    var modelOptions: [ModelOption] {
        var opts: [ModelOption] = [ModelOption(id: "auto", label: "Auto (Host Router)", provider: "auto", model: nil, isLocal: true)]
        for p in providers {
            let pid = jsonStr(p, "id")
            let isLocalProv = (pid == "ollama" || jsonStr(p, "local_or_cloud") == "local")
            let models = (p["models"] as? [String]) ?? []
            for m in models {
                let lowerM = m.lowercased()
                if lowerM.contains("embed") || lowerM.hasPrefix("bge-") || lowerM.hasPrefix("all-minilm") { continue }
                let cloudTagged = m.contains(":cloud") || m.contains("-cloud")
                let local = isLocalProv && !cloudTagged
                if localOnly && !local { continue }
                opts.append(ModelOption(id: "\(pid)::\(m)", label: "\(pid) · \(m)\(local ? " (local)" : " (cloud)")", provider: pid, model: m, isLocal: local))
            }
        }
        return opts
    }

    var pendingApprovals: [PendingApproval] {
        var list: [PendingApproval] = []
        // 1. Direct task launches waiting_for_approval
        for t in tasks where jsonStr(t, "state") == "waiting_for_approval" && t["missionId"] == nil {
            let id = jsonStr(t, "id")
            let prompt = jsonStr(t, "prompt", default: "Task")
            let submitted = jsonDict(t, "submittedBy").map { " (from \(jsonStr($0, "name")))" } ?? ""
            list.append(PendingApproval(
                id: "task:\(id)", key: "task:\(id)", category: "task_launch",
                title: "Task Launch\(submitted)", subtitle: String(prompt.prefix(80)),
                targetId: id, actionId: nil, requestId: nil, planReference: nil, version: nil,
                digest: nil, scopeSummary: "Provider: \(jsonStr(t, "provider", default: "auto")) · Model: \(jsonStr(t, "model", default: "auto"))",
                diffText: prompt
            ))
        }
        // 2 & 3. Mission / Team plans waiting_for_approval
        for m in missions {
            let mid = jsonStr(m, "id")
            let mTitle = jsonStr(m, "title", default: jsonStr(m, "objective", default: "Mission"))
            let mState = jsonStr(m, "state")
            let planRef = m["planReference"] as? String
            if mState == "waiting_for_approval" {
                let tv = jsonDict(m, "teamView")
                let isTeam = tv != nil && jsonStr(tv!, "phase") == "review"
                let coordId = tv.map { jsonStr($0, "coordinatorId") } ?? mid
                list.append(PendingApproval(
                    id: "mission:\(mid)", key: "mission:\(mid):\(planRef ?? "")",
                    category: isTeam ? "team_plan" : "agent_plan",
                    title: isTeam ? "Team Plan: \(mTitle)" : "Mission Plan: \(mTitle)",
                    subtitle: "Plan review required before execution",
                    targetId: isTeam ? coordId : mid, actionId: nil, requestId: nil,
                    planReference: planRef, version: nil, digest: planRef,
                    scopeSummary: "Mission \(mid.prefix(8)) · Plan ref: \(planRef ?? "missing")",
                    diffText: prettyJSON(m["steps"] ?? [])
                ))
            }
            // 4. Consequential mission permission requests
            for r in jsonArray(m, "requests") where jsonStr(r, "status") == "pending" || r["decision"] == nil {
                let rid = jsonStr(r, "id")
                let reason = jsonStr(r, "reason", default: jsonStr(r, "action", default: "Permission required"))
                let digest = jsonDict(r, "promotion").flatMap { $0["contentHash"] as? String }
                    ?? jsonDict(r, "desktopOperation").flatMap { $0["digest"] as? String }
                list.append(PendingApproval(
                    id: "req:\(rid)", key: "req:\(rid):\(digest ?? "")",
                    category: "consequential",
                    title: "Permission Request (\(mTitle))", subtitle: reason,
                    targetId: mid, actionId: nil, requestId: rid, planReference: nil, version: nil,
                    digest: digest, scopeSummary: "Action: \(jsonStr(r, "action", default: "consequential"))",
                    diffText: prettyJSON(r)
                ))
            }
        }
        // 5 & 6. Persistent tasks AWAITING_APPROVAL
        for pt in persistentTasks where jsonStr(pt, "state") == "AWAITING_APPROVAL" {
            let pid = jsonStr(pt, "id")
            let pTitle = jsonStr(pt, "title", default: "Connected Task")
            let ver = jsonInt(pt, "version")
            if let pa = jsonDict(pt, "pendingAction") {
                let aid = jsonStr(pa, "id")
                let sha = pa["payloadSha256"] as? String
                list.append(PendingApproval(
                    id: "action:\(pid):\(aid)", key: "action:\(pid):\(aid):\(sha ?? "")",
                    category: "action", title: "Action: \(pTitle)",
                    subtitle: jsonStr(pa, "summary", default: "Inspect required before approval"),
                    targetId: pid, actionId: aid, requestId: nil, planReference: nil, version: ver,
                    digest: sha, scopeSummary: "Persistent task action (must inspect)",
                    diffText: nil
                ))
            } else {
                list.append(PendingApproval(
                    id: "ptask:\(pid)", key: "ptask:\(pid):v\(ver)",
                    category: "ptask_launch", title: "Connected Task: \(pTitle)",
                    subtitle: "Version \(ver) awaiting launch approval",
                    targetId: pid, actionId: nil, requestId: nil, planReference: nil, version: ver,
                    digest: nil, scopeSummary: "Version \(ver)", diffText: prettyJSON(pt)
                ))
            }
        }
        return list
    }

    var notchChips: [NotchChipItem] {
        var chips: [NotchChipItem] = []
        let activeStates: Set<String> = ["thinking", "planning", "executing", "delegating", "running", "RUNNING", "ACTIVE"]
        let attnStates: Set<String> = ["waiting_for_approval", "waiting_for_user", "needs_check", "AWAITING_APPROVAL", "WAITING_FOR_USER"]
        let weapons = ["gada", "spear", "chakra", "sword"]
        let appearanceSlots = jsonArray(jsonDict(snapshot, "characterAppearance") ?? [:], "slots")
        let osHC = NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast

        func appearanceFor(slotIndex: Int, weapon: String) -> ChipAppearance {
            if slotIndex >= 0 && slotIndex < appearanceSlots.count {
                let s = appearanceSlots[slotIndex]
                let style = jsonStr(s, "style", default: ChipAppearance.defaultStyle(for: weapon)).lowercased()
                let intensity = jsonStr(s, "intensity", default: "full").lowercased()
                let hc = osHC || jsonBool(s, "highContrast")
                return ChipAppearance(style: style, intensity: intensity, highContrast: hc)
            }
            return ChipAppearance(style: ChipAppearance.defaultStyle(for: weapon), intensity: "full", highContrast: osHC)
        }

        for (idx, slot) in personalAgentSlots.prefix(4).enumerated() {
            let pres = jsonDict(slot, "presentation") ?? [:]
            let st = jsonStr(pres, "state", default: "idle").lowercased()
            let lbl = jsonStr(pres, "label", default: "Slot \(idx + 1)")
            let weapon = jsonStr(slot, "weapon", default: weapons[idx % 4]).lowercased()
            let slotNum = jsonInt(slot, "slot", default: idx + 1)
            chips.append(NotchChipItem(
                id: "slot:\(slotNum)", weapon: weapon, label: lbl, state: st,
                kind: "slot", itemId: "\(slotNum)",
                isActive: activeStates.contains(st),
                needsAttention: attnStates.contains(st),
                isFailed: st == "failed",
                isCompleted: st == "completed",
                appearance: appearanceFor(slotIndex: idx, weapon: weapon)
            ))
        }
        for t in tasks {
            let st = jsonStr(t, "state").lowercased()
            if st == "completed" || st == "failed" || st == "stopped" { continue }
            let tid = jsonStr(t, "id")
            chips.append(NotchChipItem(
                id: "orch:\(tid)", weapon: "task",
                label: String(jsonStr(t, "prompt", default: "Task").prefix(28)),
                state: st, kind: "orch", itemId: tid,
                isActive: activeStates.contains(st),
                needsAttention: attnStates.contains(st),
                isFailed: false, isCompleted: false,
                appearance: appearanceFor(slotIndex: -1, weapon: "task")
            ))
        }
        return chips
    }

    var activeStoppableItem: (kind: String, id: String)? {
        if let m = missions.first(where: { ["running", "planning", "waiting_for_approval"].contains(jsonStr($0, "state").lowercased()) }) {
            return ("mission", jsonStr(m, "id"))
        }
        if let pt = persistentTasks.first(where: { ["RUNNING", "AWAITING_APPROVAL"].contains(jsonStr($0, "state")) }) {
            return ("ptask", jsonStr(pt, "id"))
        }
        if let t = tasks.first(where: { ["running", "queued", "waiting_for_approval"].contains(jsonStr($0, "state").lowercased()) }) {
            return ("orch", jsonStr(t, "id"))
        }
        return nil
    }

    // MARK: - High-Level Actions (Claude Code / Codex Composer & Streaming Chat)

    func loadComposerCatalog() async {
        let res = await sendCommand("composer.catalog", data: [:])
        if res.ok {
            let payload = jsonDict(res.data, "data") ?? res.data
            if let files = payload["skyDriveFiles"] as? [String] {
                composerCatalogSkyDriveFiles = files
            }
        }
    }

    func addComposerAttachment(_ ref: String) {
        let clean = ref.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, !composerAttachments.contains(clean), composerAttachments.count < 4 else { return }
        composerAttachments.append(clean)
    }

    func removeComposerAttachment(_ ref: String) {
        composerAttachments.removeAll { $0 == ref }
    }

    func recallComposerHistory(older: Bool) {
        guard !composerHistory.isEmpty else { return }
        if older {
            if composerHistoryIndex < 0 {
                composerHistoryIndex = composerHistory.count - 1
            } else if composerHistoryIndex > 0 {
                composerHistoryIndex -= 1
            }
            chatDraft = composerHistory[composerHistoryIndex]
        } else {
            if composerHistoryIndex < 0 { return }
            if composerHistoryIndex < composerHistory.count - 1 {
                composerHistoryIndex += 1
                chatDraft = composerHistory[composerHistoryIndex]
            } else {
                composerHistoryIndex = -1
                chatDraft = ""
            }
        }
    }

    func saveCodeBlockToSkyDrive(code: String, language: String) async {
        let ext: String = {
            switch language.lowercased() {
            case "swift": return "swift"
            case "ts", "typescript": return "ts"
            case "js", "javascript": return "js"
            case "py", "python": return "py"
            case "sh", "bash", "zsh": return "sh"
            case "json": return "json"
            case "md", "markdown": return "md"
            case "cs", "csharp": return "cs"
            case "diff", "patch": return "diff"
            default: return "txt"
            }
        }()
        let stamp = Int(Date().timeIntervalSince1970)
        let path = "Snippets/snippet-\(stamp).\(ext)"
        let res = await sendCommand("skydrive.write", data: [
            "path": path,
            "content": code,
            "encoding": "utf8",
        ])
        if res.ok {
            showToast("Saved to SkyDrive: /\(path)")
            await loadComposerCatalog()
        } else {
            showToast("Save failed: \(res.error ?? "error")")
        }
    }

    func promotePlanToMission(planText: String) async {
        let trimmed = planText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var payload: [String: Any] = [
            "objective": "Execute this approved plan:\n\n\(trimmed)",
            "mode": "fast",
            "localOnly": localOnly,
        ]
        if !composerProjectId.isEmpty { payload["projectId"] = composerProjectId }
        let res = await sendCommand("mission.create", data: payload)
        if res.ok {
            let mObj = jsonDict(res.data, "mission") ?? jsonDict(jsonDict(res.data, "data") ?? [:], "mission") ?? [:]
            let mid = jsonStr(mObj, "id")
            let mTitle = jsonStr(mObj, "title", default: "Planned Mission")
            chatMessages.append(ChatMessage(
                speaker: "Agent Coordinator",
                isUser: false,
                text: "Mission **\(mTitle)** drafted from your plan. Review and approve it below or in the Approval Center.",
                meta: "Mission · \(jsonStr(mObj, "state", default: "waiting_for_approval"))",
                mode: .build,
                linkedMissionId: mid.isEmpty ? nil : mid
            ))
            showToast("Mission drafted from plan")
            await refreshState()
        } else {
            showToast("Mission draft failed: \(res.error ?? "error")")
        }
    }

    func sendChat(prompt: String) async {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !chatSending else { return }

        // Save to prompt history
        if composerHistory.last != trimmed {
            composerHistory.append(trimmed)
            if composerHistory.count > 40 { composerHistory.removeFirst() }
        }
        composerHistoryIndex = -1

        // Instant /clear command
        if trimmed.lowercased() == "/clear" {
            chatMessages.removeAll()
            composerAttachments.removeAll()
            showToast("Conversation cleared")
            return
        }

        // Instant /noca <goal> command -> plans an observation-bound NOCA run & opens Tasks -> NOCA
        if trimmed.lowercased().hasPrefix("/noca ") || trimmed.lowercased() == "/noca" {
            let nocaGoalText = String(trimmed.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
            if nocaGoalText.isEmpty {
                tasksSubTab = .noca
                selectedTab = .tasks
                return
            }
            chatMessages.append(ChatMessage(speaker: "You", isUser: true, text: trimmed, meta: "NOCA", mode: .build))
            await planNocaRun(goalOverride: nocaGoalText)
            let rid = selectedNocaRunId
            chatMessages.append(ChatMessage(
                speaker: "Bunny NOCA",
                isUser: false,
                text: rid.isEmpty
                    ? "Could not plan NOCA run. Open **Tasks → NOCA** to inspect."
                    : "Planned observation-bound NOCA run **`\(rid)`** for **\(nocaGoalText)**. Open **Tasks → NOCA** to step through, review exact SHA-256 call approvals, and run evidence assessment.",
                meta: "NOCA · observation-bound",
                mode: .build
            ))
            tasksSubTab = .noca
            selectedTab = .tasks
            return
        }

        // Resolve effective mode from leading slash command or active pill
        var effectiveMode = composerMode
        var bodyText = trimmed
        let lower = trimmed.lowercased()
        if lower.hasPrefix("/plan ") || lower == "/plan" {
            effectiveMode = .plan
            bodyText = String(trimmed.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if lower.hasPrefix("/build ") || lower.hasPrefix("/task ") || lower.hasPrefix("/mission ") || lower.hasPrefix("/do ") {
            effectiveMode = .build
            if let sp = trimmed.firstIndex(of: " ") {
                bodyText = String(trimmed[sp...]).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        } else if lower.hasPrefix("/skydive ") || lower.hasPrefix("/dive ") {
            effectiveMode = .skydive
            if let sp = trimmed.firstIndex(of: " ") {
                bodyText = String(trimmed[sp...]).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        } else if lower.hasPrefix("/ask ") {
            effectiveMode = .ask
        } else if lower.hasPrefix("/review ") || lower.hasPrefix("/fix ") || lower.hasPrefix("/explain ") {
            effectiveMode = .ask
        }

        let currentAttachments = composerAttachments
        let currentCriteria = composerAcceptanceCriteria
            .split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        let currentVerify = composerVerifyCommand.trimmingCharacters(in: .whitespacesAndNewlines)

        chatSending = true
        defer { chatSending = false }

        let speakerName = selectedSpeakerSlot == 0 ? "Bunny" : ["", "Gada", "Spear", "Chakra", "Sword"][selectedSpeakerSlot]
        chatMessages.append(ChatMessage(
            speaker: "You",
            isUser: true,
            text: trimmed,
            meta: effectiveMode.label.uppercased(),
            mode: effectiveMode,
            attachments: currentAttachments
        ))
        // Consume one-shot task spec inputs on send
        composerAttachments.removeAll()

        // 1. Personal Agent slot persona (grounded in real Host facts, then streamed through local AI)
        var speakerPersonaPrompt = ""
        if selectedSpeakerSlot > 0 {
            let factRes = await sendCommand("personal_agent.converse", data: ["slot": selectedSpeakerSlot, "text": trimmed])
            let hostFactText: String = {
                guard factRes.ok else { return "" }
                let reply = jsonDict(jsonDict(factRes.data, "data") ?? factRes.data, "reply")
                return reply.map { jsonStr($0, "text") } ?? jsonStr(factRes.data, "text")
            }()
            speakerPersonaPrompt = "You are speaking as \(speakerName) (Personal Agent Slot \(selectedSpeakerSlot)) inside Bunny-A. Respond naturally and helpfully to the user's request. If they ask about your mission/task status, rely ONLY on this canonical Host fact: \"\(hostFactText)\" — never invent mission progress."
        }

        // 2. SkyDive Mode -> launch multi-altitude deep dive and embed live inline card
        if effectiveMode == .skydive {
            let topic = bodyText.isEmpty ? trimmed : bodyText
            let res = await sendCommand("skydive.start", data: [
                "topic": topic,
                "preset": skyDivePreset,
                "localOnly": localOnly,
                "saveToSkyDrive": true,
            ])
            if res.ok {
                let diveObj = jsonDict(jsonDict(res.data, "data") ?? res.data, "dive") ?? [:]
                let did = jsonStr(diveObj, "id")
                chatMessages.append(ChatMessage(
                    speaker: "Bunny SkyDive",
                    isUser: false,
                    text: "Launched 4-altitude SkyDive for **\(topic)** (`30,000 ft → 15,000 ft → 5,000 ft → 0 ft Touchdown`).",
                    meta: "SkyDive · \(skyDivePreset)",
                    mode: .skydive,
                    linkedSkyDiveId: did.isEmpty ? nil : did
                ))
                await refreshState()
                if !did.isEmpty { await loadSkyDiveDetail(did) }
            } else {
                chatMessages.append(ChatMessage(speaker: "Bunny SkyDive", isUser: false, text: "Refused: \(res.error ?? "Unknown error")", mode: .skydive))
            }
            return
        }

        // 3. Build Mode -> resolve @context + criteria via composer.prepare, then draft structured Mission
        if effectiveMode == .build {
            var prepData: [String: Any] = [
                "input": trimmed,
                "mode": "build",
                "attachments": currentAttachments,
                "acceptanceCriteria": currentCriteria,
            ]
            if !composerProjectId.isEmpty { prepData["projectId"] = composerProjectId }
            if !currentVerify.isEmpty { prepData["verifyCommand"] = currentVerify }

            let prep = await sendCommand("composer.prepare", data: prepData)
            let prepPayload = jsonDict(prep.data, "data") ?? prep.data
            let enrichedObjective = jsonStr(prepPayload, "enrichedPrompt", default: bodyText.isEmpty ? trimmed : bodyText)
            let resolvedRefs = jsonArray(prepPayload, "attachments")
                .filter { jsonBool($0, "ok") }
                .map { jsonStr($0, "ref") }

            var missionPayload: [String: Any] = [
                "objective": enrichedObjective,
                "mode": "fast",
                "localOnly": localOnly,
            ]
            if !composerProjectId.isEmpty { missionPayload["projectId"] = composerProjectId }

            let res = await sendCommand("mission.create", data: missionPayload)
            if res.ok {
                let mObj = jsonDict(res.data, "mission") ?? jsonDict(jsonDict(res.data, "data") ?? [:], "mission") ?? [:]
                let mid = jsonStr(mObj, "id")
                let mTitle = jsonStr(mObj, "title", default: "Mission")
                let mState = jsonStr(mObj, "state", default: "waiting_for_approval")
                chatMessages.append(ChatMessage(
                    speaker: "Agent Coordinator",
                    isUser: false,
                    text: "Structured Mission **\(mTitle)** created with \(currentCriteria.count) acceptance criteria\(currentVerify.isEmpty ? "" : " and verify check `\(currentVerify)`"). Review & approve before execution.",
                    meta: "Build · \(mState)",
                    mode: .build,
                    attachments: resolvedRefs,
                    linkedMissionId: mid.isEmpty ? nil : mid
                ))
                composerAcceptanceCriteria = ""
                composerVerifyCommand = ""
                await refreshState()
            } else {
                chatMessages.append(ChatMessage(speaker: "Agent Coordinator", isUser: false, text: "Mission creation failed: \(res.error ?? "Unknown error")", mode: .build))
            }
            return
        }

        // 4. Ask / Plan / Review / Fix / Explain -> live NDJSON streaming via POST /chat/stream when local
        let opt = modelOptions.first(where: { $0.id == selectedModelId })
        let canStreamLocal = (opt == nil || opt?.id == "auto" || (opt?.provider == "ollama" && opt?.isLocal == true))

        if canStreamLocal, let creds = readCredentials(), let streamURL = URL(string: "http://127.0.0.1:\(creds.port)/chat/stream") {
            let placeholderIdx = chatMessages.count
            chatMessages.append(ChatMessage(
                speaker: speakerName,
                isUser: false,
                text: "",
                meta: effectiveMode == .plan ? "Planning…" : (composerThink ? "Deep thinking…" : "Streaming…"),
                mode: effectiveMode,
                isStreaming: true
            ))
            chatStreamTick += 1

            // Build bounded multi-turn conversation history (exclude current turn & placeholder)
            let historySlice = chatMessages.dropLast(2).suffix(10).compactMap { msg -> [String: String]? in
                let t = msg.text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !t.isEmpty, msg.linkedMissionId == nil, msg.linkedSkyDiveId == nil else { return nil }
                return ["role": msg.isUser ? "user" : "assistant", "content": String(t.prefix(4000))]
            }

            var reqBody: [String: Any] = [
                "input": trimmed,
                "mode": effectiveMode.rawValue,
                "attachments": currentAttachments,
                "think": composerThink,
                "localOnly": localOnly,
                "history": historySlice,
            ]
            if !speakerPersonaPrompt.isEmpty { reqBody["speakerPersona"] = speakerPersonaPrompt }
            if !composerProjectId.isEmpty { reqBody["projectId"] = composerProjectId }
            if let m = opt?.model { reqBody["model"] = m }

            var req = URLRequest(url: streamURL)
            req.httpMethod = "POST"
            req.setValue("Bearer \(creds.token)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: reqBody)

            var needsFallback = false
            let startedAt = Date()
            var streamModel = opt?.model ?? "local"
            var resolvedAttachmentLabels: [String] = []
            var pendingText = ""
            var pendingThinking = ""
            var lastFlush = Date.distantPast

            func flushBuffers(force: Bool = false) {
                let now = Date()
                if !force && now.timeIntervalSince(lastFlush) < 0.045 { return }
                guard placeholderIdx < self.chatMessages.count else { return }
                var changed = false
                if !pendingThinking.isEmpty {
                    self.chatMessages[placeholderIdx].thinking += pendingThinking
                    pendingThinking = ""
                    changed = true
                }
                if !pendingText.isEmpty {
                    self.chatMessages[placeholderIdx].text += pendingText
                    pendingText = ""
                    changed = true
                }
                if changed || force {
                    let secs = String(format: "%.1fs", now.timeIntervalSince(startedAt))
                    if self.chatMessages[placeholderIdx].isStreaming {
                        self.chatMessages[placeholderIdx].meta = "ollama · \(streamModel) · \(secs)"
                    }
                    self.chatStreamTick += 1
                    lastFlush = now
                }
            }

            let task = Task { [weak self] in
                guard let self else { return }
                do {
                    let (bytes, response) = try await self.longCommandSession.bytes(for: req)
                    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                        if placeholderIdx < self.chatMessages.count {
                            self.chatMessages[placeholderIdx].isStreaming = false
                            self.chatMessages[placeholderIdx].text = "Host returned HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0). Check that Bunny Host and Ollama are running."
                            self.chatMessages[placeholderIdx].meta = "error"
                        }
                        return
                    }
                    for try await line in bytes.lines {
                        if Task.isCancelled { break }
                        guard let lineData = line.data(using: .utf8),
                              let obj = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any] else { continue }
                        let evType = jsonStr(obj, "type")
                        switch evType {
                        case "meta":
                            let m = jsonStr(obj, "model")
                            if !m.isEmpty { streamModel = m }
                            let atts = jsonArray(obj, "attachments")
                            resolvedAttachmentLabels = atts.map { a in
                                let ref = jsonStr(a, "ref")
                                let ok = jsonBool(a, "ok")
                                let lines = jsonInt(a, "lines")
                                return ok ? "\(ref) (\(lines)L)" : "\(ref) (!)"
                            }
                            if placeholderIdx < self.chatMessages.count {
                                self.chatMessages[placeholderIdx].attachments = resolvedAttachmentLabels
                                self.chatMessages[placeholderIdx].meta = "ollama · \(streamModel) · streaming…"
                            }
                        case "thinking":
                            let delta = jsonStr(obj, "delta")
                            if !delta.isEmpty {
                                pendingThinking += delta
                                flushBuffers()
                            }
                        case "delta":
                            let delta = jsonStr(obj, "delta")
                            if !delta.isEmpty {
                                pendingText += delta
                                flushBuffers()
                            }
                        case "done":
                            flushBuffers(force: true)
                            let m = jsonStr(obj, "model", default: streamModel)
                            let durMs = jsonInt(obj, "durationMs", default: Int(Date().timeIntervalSince(startedAt) * 1000))
                            let iTok = jsonInt(obj, "inputTokens")
                            let oTok = jsonInt(obj, "outputTokens")
                            let secs = max(0.1, Double(durMs) / 1000.0)
                            let tps = oTok > 0 ? String(format: " · %.0f tok/s", Double(oTok) / secs) : ""
                            let tokStr = (iTok > 0 || oTok > 0) ? " · \(iTok) in / \(oTok) out" : ""
                            if placeholderIdx < self.chatMessages.count {
                                self.chatMessages[placeholderIdx].isStreaming = false
                                self.chatMessages[placeholderIdx].meta = "ollama · \(m) · \(String(format: "%.1fs", secs))\(tokStr)\(tps)"
                                if effectiveMode == .plan && !self.chatMessages[placeholderIdx].text.isEmpty {
                                    self.chatMessages[placeholderIdx].canPromoteToMission = true
                                }
                                self.chatStreamTick += 1
                            }
                        case "fallback":
                            let reason = jsonStr(obj, "reason")
                            if self.localOnly {
                                if placeholderIdx < self.chatMessages.count {
                                    self.chatMessages[placeholderIdx].isStreaming = false
                                    self.chatMessages[placeholderIdx].text = "Local model unavailable: \(reason.isEmpty ? "Check Ollama" : reason)"
                                    self.chatMessages[placeholderIdx].meta = "unavailable"
                                }
                            } else {
                                needsFallback = true
                            }
                        case "error":
                            flushBuffers(force: true)
                            let err = jsonStr(obj, "error", default: "Stream error")
                            if placeholderIdx < self.chatMessages.count {
                                self.chatMessages[placeholderIdx].isStreaming = false
                                if self.chatMessages[placeholderIdx].text.isEmpty {
                                    self.chatMessages[placeholderIdx].text = "Error: \(err)"
                                }
                                self.chatMessages[placeholderIdx].meta = "ollama · \(streamModel) · error"
                            }
                        default:
                            break
                        }
                    }
                    flushBuffers(force: true)
                    if placeholderIdx < self.chatMessages.count && self.chatMessages[placeholderIdx].isStreaming {
                        self.chatMessages[placeholderIdx].isStreaming = false
                        if Task.isCancelled {
                            self.chatMessages[placeholderIdx].meta = "ollama · \(streamModel) · stopped"
                        }
                    }
                } catch {
                    flushBuffers(force: true)
                    if Task.isCancelled {
                        if placeholderIdx < self.chatMessages.count {
                            self.chatMessages[placeholderIdx].isStreaming = false
                            self.chatMessages[placeholderIdx].meta = "Stopped"
                        }
                    } else if placeholderIdx < self.chatMessages.count {
                        self.chatMessages[placeholderIdx].isStreaming = false
                        self.chatMessages[placeholderIdx].text = "Stream error: \(error.localizedDescription)"
                        self.chatMessages[placeholderIdx].meta = "error"
                    }
                }
            }
            chatStreamTask = task
            await task.value
            chatStreamTask = nil

            if !needsFallback { return }
            if placeholderIdx < chatMessages.count && chatMessages[placeholderIdx].text.isEmpty {
                chatMessages.remove(at: placeholderIdx)
            }
        }

        // 5. Canonical Host submit fallback (cloud providers or fallback when Ollama unavailable)
        var payload: [String: Any] = [
            "prompt": trimmed,
            "mode": "fast",
            "override": opt?.provider ?? "auto"
        ]
        if let m = opt?.model { payload["modelOverride"] = m }
        if localOnly { payload["constraints"] = ["localOnly": true, "offlineOnly": true] }

        let sub = await sendCommand("submit", data: payload)
        guard sub.ok else {
            chatMessages.append(ChatMessage(speaker: "Bunny", isUser: false, text: "Refused: \(sub.error ?? "Unknown error")", mode: effectiveMode))
            return
        }
        let taskObj = jsonDict(sub.data, "task") ?? jsonDict(jsonDict(sub.data, "data") ?? [:], "task") ?? [:]
        let taskId = jsonStr(taskObj, "id")
        let provider = jsonStr(taskObj, "provider")
        let model = jsonStr(taskObj, "model")
        let state = jsonStr(taskObj, "state")
        activeChatTaskId = taskId

        let isLocalLaunch = (provider == "ollama" && !model.contains(":cloud") && !model.contains("-cloud"))
        if state == "waiting_for_approval" && isLocalLaunch {
            _ = await sendCommand("approve", data: ["id": taskId])
        }

        let placeholderIdx = chatMessages.count
        chatMessages.append(ChatMessage(
            speaker: "Bunny",
            isUser: false,
            text: state == "waiting_for_approval" && !isLocalLaunch ? "Waiting in Approval Center…" : "Thinking…",
            meta: "\(provider) · \(model)",
            mode: effectiveMode,
            isStreaming: true
        ))

        let deadline = Date().addingTimeInterval(180)
        while Date() < deadline && activeChatTaskId == taskId {
            try? await Task.sleep(nanoseconds: 500_000_000)
            _ = await refreshState()
            if let live = tasks.first(where: { jsonStr($0, "id") == taskId }) {
                let st = jsonStr(live, "state")
                let out = jsonStr(live, "output")
                if !out.isEmpty {
                    chatMessages[placeholderIdx].text = out
                }
                if ["completed", "failed", "stopped"].contains(st) {
                    chatMessages[placeholderIdx].isStreaming = false
                    let err = jsonStr(live, "error")
                    if out.isEmpty && !err.isEmpty { chatMessages[placeholderIdx].text = "Error: \(err)" }
                    var metaParts = ["\(jsonStr(live, "provider", default: provider)) · \(jsonStr(live, "model", default: model))"]
                    if let u = jsonDict(live, "usage") {
                        let iTok = jsonInt(u, "inputTokens")
                        let oTok = jsonInt(u, "outputTokens")
                        if iTok > 0 || oTok > 0 { metaParts.append("\(iTok) in / \(oTok) out tok") }
                    }
                    if let sm = jsonDict(live, "servedModel"), !jsonStr(sm, "digest").isEmpty {
                        metaParts.append("digest \(jsonStr(sm, "digest").prefix(12))")
                    }
                    chatMessages[placeholderIdx].meta = metaParts.joined(separator: " · ")
                    if effectiveMode == .plan && st == "completed" && !out.isEmpty {
                        chatMessages[placeholderIdx].canPromoteToMission = true
                    }
                    break
                }
            }
        }
        if placeholderIdx < chatMessages.count { chatMessages[placeholderIdx].isStreaming = false }
        activeChatTaskId = nil
    }

    func stopActive() async {
        if let st = chatStreamTask {
            st.cancel()
            chatStreamTask = nil
        }
        guard let item = activeStoppableItem else {
            activeChatTaskId = nil
            return
        }
        switch item.kind {
        case "mission": _ = await sendCommand("mission.stop", data: ["id": item.id])
        case "ptask": _ = await sendCommand("ptask.cancel", data: ["id": item.id])
        default: _ = await sendCommand("stop", data: ["id": item.id, "reason": "user_stop"])
        }
        activeChatTaskId = nil
        await refreshState()
    }

    func inspectAction(_ item: PendingApproval) async {
        guard let aid = item.actionId else { return }
        let res = await sendCommand("action.inspect", data: ["id": item.targetId, "actionId": aid])
        if res.ok {
            inspectedAction = jsonDict(res.data, "data") ?? res.data
            inspectedActionKey = item.key
        } else {
            showToast("Inspect failed: \(res.error ?? "unknown")")
        }
    }

    func decideApproval(_ item: PendingApproval, approve: Bool) async {
        let epochBefore = hostEpoch
        guard await refreshState(), hostEpoch == epochBefore else {
            showToast("Host restarted — review approval again.")
            return
        }
        guard pendingApprovals.contains(where: { $0.key == item.key }) else {
            showToast("Approval request changed or ended — nothing sent.")
            return
        }

        let res: CommandResult
        switch item.category {
        case "task_launch":
            res = approve
                ? await sendCommand("approve", data: ["id": item.targetId])
                : await sendCommand("stop", data: ["id": item.targetId, "reason": "denied"])
        case "team_plan":
            res = approve
                ? await sendCommand("agent.team.approve", data: ["id": item.targetId, "planReference": item.planReference ?? ""])
                : await sendCommand("agent.stop", data: ["id": item.targetId])
        case "agent_plan":
            res = approve
                ? await sendCommand("mission.approve", data: ["id": item.targetId, "start": true, "plan": item.planReference ?? ""])
                : await sendCommand("mission.stop", data: ["id": item.targetId])
        case "consequential":
            res = await sendCommand("mission.respond", data: ["requestId": item.requestId ?? "", "decision": approve ? "allow_once" : "deny"])
        case "action":
            if approve {
                guard inspectedActionKey == item.key else {
                    showToast("Inspect action before approving.")
                    return
                }
                let sha = jsonDict(inspectedAction ?? [:], "action").flatMap { $0["payloadSha256"] as? String } ?? item.digest ?? ""
                res = await sendCommand("action.approve", data: ["id": item.targetId, "actionId": item.actionId ?? "", "payloadSha256": sha])
            } else {
                res = await sendCommand("action.deny", data: ["id": item.targetId, "actionId": item.actionId ?? ""])
            }
        case "ptask_launch":
            res = approve
                ? await sendCommand("ptask.approve", data: ["id": item.targetId, "version": item.version ?? 1])
                : await sendCommand("ptask.cancel", data: ["id": item.targetId])
        default:
            return
        }

        let verb = approve ? "APPROVED" : "DENIED"
        let receipt = "[\(timeString())] \(verb) \(item.title) · op \(res.operationId.prefix(8)) · \(res.ok ? "ok" : (res.error ?? "failed"))"
        approvalReceipts.insert(receipt, at: 0)
        if approvalReceipts.count > 20 { approvalReceipts = Array(approvalReceipts.prefix(20)) }
        await refreshState()
    }

    func loadConnectorRoots() async {
        let res = await sendCommand("connector.roots.list", data: [:])
        if res.ok {
            let d = jsonDict(res.data, "data") ?? res.data
            connectorRoots = jsonArray(d, "roots")
        }
    }

    private func timeString() -> String {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss"
        return f.string(from: Date())
    }
}
