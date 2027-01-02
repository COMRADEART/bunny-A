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

/// Answers instead of the Host in tests; the app has none.
struct HostStandIn {
    let command: @MainActor (_ action: String, _ data: [String: Any], _ operationId: String) async -> CommandResult
    /// Nil when the Host cannot be reached.
    let state: @MainActor () -> [String: Any]?
    var browser: (@MainActor (_ id: String?) -> [String: Any]?)? = nil
}

@MainActor
final class AppStore: ObservableObject {
    @Published var config: AppConfiguration = AppConfiguration.load()
    @Published var stoppingWork = Set<String>()
    @Published var pendingStops: [String: PendingStop] = [:]
    @Published var unsavedChat = false
    var archiveChat: (SavedChat) throws -> Void = ChatArchive.save
    @Published var checkingSetup = false
    @Published var showingResults = false
    @Published var outputPreview: OutputPreview?
    @Published var openingOutput: String?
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
    @Published var chatMessages: [ChatMessage] = [] { didSet { scheduleChatSave() } }
    @Published var savedChats: [SavedChat] = ChatArchive.list()
    @Published var chatSearchQuery: String = ""
    @Published var chatHistoryOpen: Bool = false
    @Published var chatDeleteCandidate: UUID? = nil
    private(set) var currentChatId = UUID()
    private var chatSaveTask: Task<Void, Never>? = nil
    private(set) var chatRequestID = UUID()
    @Published var chatSending: Bool = false {
        didSet { if chatSending && !oldValue { chatRequestID = UUID() } }
    }
    @Published var activeChatTaskId: String? = nil
    /// The one the owner pressed Stop for, until it ends or Stop fails.
    private var stoppingChatTaskId: String? = nil
    /// True when Stop was pressed after sending a chat message, before the Host returned its task id.
    private var stopPendingBeforeTaskId: Bool = false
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
    /// The last answer that did not go through, shown on its own request until the next try.
    @Published var approvalProblem: (key: String, text: String)?
    /// Why the last Stop or Try again of a mission did not work.
    @Published var missionProblem: (mission: [String: Any], text: String)?
    @Published var missionBusy: String?
    @Published var inspectedAction: [String: Any]? = nil
    @Published var inspectedActionKey: String? = nil

    // Connector roots & Connected Task plan
    @Published var connectorRoots: [[String: Any]] = []
    @Published var pendingPlan: [String: Any]? = nil

    // Pairing & notices
    @Published var lastPairCode: String? = nil
    @Published var lastPairExpiresAt: Date? = nil
    @Published var pairQrMode: String = "https" // https | ios
    @Published var remoteGatewayDraft: String = ""
    @Published var toastMessage: String? = nil
    /// The notice says that something did not work.
    @Published var toastFailed = false
    /// The app on disk was replaced after this one was started.
    @Published var newVersionWaiting = false
    // Mac notifications (MacNotices.swift)
    var noticeCenter: NoticeCenter? = nil
    var inFront: @MainActor () -> Bool = { NSApp.isActive }
    /// Whether the main window is on the screen, also behind other apps.
    var windowShown: @MainActor () -> Bool = { true }
    @Published var noticeProblem: NoticeProblem? = nil
    @Published var noticesBusy = false
    /// Reminders that were said inside the app, and those that wait until Bunny is in front.
    var toldReminders: Set<String> = []
    var waitingReminders: [String] = []

    // Errors (ErrorReports.swift)
    /// Nil until the Host has sent the list once.
    @Published var errorReports: [[String: Any]]? = nil
    @Published var errorsAway: ErrorsAway? = nil
    @Published var errorsBusy: Set<String> = []
    @Published var errorDetailsOpen: Set<String> = []
    /// Why the last press did not work, shown at its report.
    @Published var errorProblem: (report: [String: Any], text: String)? = nil
    var errorsAsked = 0
    var errorsReload: Task<Void, Never>? = nil
    var errorSaidAt = Date.distantPast
    /// Where macOS writes down crashes; empty when there is nothing (more) to look for.
    var crashFolders: [URL] = []
    var pasteboard = NSPasteboard.general

    // Automations (Automations.swift & AutomationsStudio.swift)
    @Published var automationsBusy: Set<String> = []
    @Published var automationRunBusy: Set<String> = []
    @Published var automationToStop: String? = nil
    @Published var automationProblem: (id: String, version: Int, text: String)? = nil
    @Published var finishedAutomationsOpen = false
    @Published var automationStudioOpen = false
    @Published var automationEditingId: String? = nil
    @Published var automationEditingVersion: Int? = nil
    @Published var automationHistoryOpen: Set<String> = []
    @Published var automationStudioForm = AutomationStudioForm()
    @Published var automationStudioPreview: [String: Any]? = nil
    @Published var automationStudioPreviewBusy = false
    @Published var automationStudioError: String? = nil
    var automationOrder: (form: AutomationStudioForm, id: String)? = nil

    var standIn: HostStandIn? = nil
    /// Tests put a faster clock and a shorter pause here.
    var clock: @MainActor () -> Date = { Date() }
    var chatPause: UInt64 = 500_000_000
    private var startedProgram: ProgramStamp? = nil
    private var seenProgram: ProgramStamp? = nil

    // Screen form states (survive tab switches & avoid SwiftUIMacros dependency on CLT-only Macs)
    @Published var fileChoices: [String] = []
    @Published var excludedMemoryIds = Set<String>()
    @Published var editingMemoryId: String?
    @Published var memoryEditText = ""
    @Published var chatDraft: String = ""
    @Published var focusDraft = false
    @Published var focusSearch = false
    @Published var projFolderPath: String = ""
    @Published var projName: String = ""
    @Published var projDesc: String = ""
    @Published var selectedProjectId: String = ""
    @Published var missionObjective: String = ""
    @Published var teamObjective: String = ""
    @Published var teamOutputDir: String = ""
    @Published var connGoal: String = ""
    @Published var connSelectedModel: String = ""
    @Published var connGenerating: Bool = false
    @Published var connRootId: String = ""
    @Published var connFiles: [String] = []
    @Published var connProblem: String? = nil
    @Published var connPlanFolder: String = ""
    @Published var connResults: [String: String] = [:]
    @Published var connBusy: Set<String> = []
    @Published var remoteReadiness: [String: Any] = [:]
    var connPlanEnvelope: [String: Any] = [:]
    /// Read by a timeline, not published: an unchanged refresh should not redraw the app.
    private(set) var lastSyncAt: Date? = nil
    private var sectionTags: [String: String] = [:]
    /// The last event that came through the stream. `cursor` also moves with every refresh, and what happened while the
    /// stream was interrupted would then never be noticed.
    private var heardUpTo: Int64 = 0
    @Published var selectedApprovalKey: String? = nil
    /// The request whose answer is on its way to the Host.
    @Published var decidingApproval: String? = nil
    @Published var voiceTextTurn: String = ""
    @Published var selectedWork: (kind: String, id: String)?
    var historyRequest = UUID()
    @Published var historyDetailText: String = "Select a finished task or mission to inspect its canonical Host record."
    @Published var selectedUncertainPtaskId: String? = nil
    @Published var lotusLayer: String = "shared" {
        didSet { if oldValue != lotusLayer { lotusRecallResult = ""; editingMemoryId = nil; memoryEditText = "" } }
    }
    @Published var lotusKey: String = ""
    @Published var lotusValue: String = ""
    @Published var lotusLocalOnly = false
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
    /// The text as the Host last gave or took it. Any other text in the editor is unsaved work of the owner.
    @Published var skyDriveSavedContent: String = ""
    @Published var skyDriveSaveProblem: String? = nil
    /// Another file the owner wants to open while this one is not saved.
    @Published var skyDrivePendingOpen: String? = nil
    @Published var skyDriveTrashAsked = false
    private var skyDriveSaving = false
    var skyDriveUnsaved: Bool { !skyDriveSelectedPath.isEmpty && skyDriveFileEncoding == "utf8" && skyDriveFileContent != skyDriveSavedContent }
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
    @Published var composerMode: ComposerMode = .auto
    @Published var composerProjectId: String = ""
    @Published var composerAttachments: [String] = []
    @Published var composerThink: Bool = false
    /// How the owner wants the answers of this chat; kept with it.
    @Published var chatInstructions: String = ""
    @Published var showsInstructions = false
    /// The sent question that is being changed in the message box.
    @Published var editingMessageId: UUID? = nil
    @Published var attachingFiles = 0
    @Published var dropTarget = false
    /// The answers so far, while the same question is asked again.
    var earlierAnswers: [AnswerVersion]? = nil
    @Published var composerAcceptanceCriteria: String = ""
    @Published var composerVerifyCommand: String = ""
    @Published var composerShowTaskSpec: Bool = false
    @Published var composerCatalogSkyDriveFiles: [String] = []
    @Published var composerHistory: [String] = []
    @Published var composerHistoryIndex: Int = -1
    private var draftBeforeHistory = ""
    @Published var expandedThinkingIds: Set<UUID> = []
    @Published var chatStreamTick: Int = 0
    private var chatStreamTask: Task<Void, Never>? = nil

    private var refreshTimer: Timer? = nil
    private var voiceTimer: Timer? = nil
    private var sseTask: Task<Void, Never>? = nil
    private var refreshSeq: Int = 0
    private var appliedSeq: Int = 0
    private var debounceTask: Task<Void, Never>? = nil

    let session: URLSession = {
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

    private nonisolated var credentialPaths: [String] {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser.path
        var candidates: [String] = []
        if let envPath = ProcessInfo.processInfo.environment["BUNNY_HOST_CREDENTIALS_FILE"], !envPath.isEmpty {
            // A pinned session cannot fall back to another Host when its file disappears.
            candidates.append(envPath)
        } else {
            candidates.append("\(home)/.local/state/Bunny-A/development/credentials.json")
            candidates.append("\(home)/Library/Application Support/bunny-a/host-credentials.json")
            candidates.append("\(home)/.bunny/host-credentials.json")
        }

        return candidates
    }

    private var credentialsUnreadable: Bool {
        credentialPaths.contains { FileManager.default.fileExists(atPath: $0) && !FileManager.default.isReadableFile(atPath: $0) }
    }

    nonisolated func readCredentials() -> HostCredentials? {
        let fm = FileManager.default
        for p in credentialPaths {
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

    func keepActiveChat() {
        let saved = saveCurrentChat()
        ChatArchive.markForResume(saved ? currentChatId : nil)
        UnsentText.keep(saved ? "" : chatDraft)
    }

    func resumeDraft() {
        let legacyDraft = UnsentText.take()
        let id = ChatArchive.takeResumeId()
        if !legacyDraft.isEmpty { chatDraft = legacyDraft }
        else if let draft = savedChats.first(where: { $0.id == id && $0.composer?.hasDraft == true }) {
            restoreChat(draft)
        }
    }

    func start() {
        resumeDraft()
        lookForNewVersion()
        watchCrashes(in: CrashFiles.folders)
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
        sseTask = nil
        eventsConnected = false
        debounceTask?.cancel()
    }

    private func schedulePolling() {
        refreshTimer?.invalidate()
        let interval: TimeInterval = !connected ? 1.0 : eventsConnected ? 15.0 : 3.0
        refreshTimer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.lookForNewVersion()
                await self?.refreshState()
            }
        }
    }

    /// The owner asked: drop the event stream and what is held, and start over.
    func reconnectNow() {
        sseTask?.cancel()
        sseTask = nil
        eventsConnected = false
        sectionTags = [:]
        Task { await refreshState() }
    }

    /// Says so only when the new file looked the same twice: a file that still changes is being copied.
    func lookForNewVersion(at path: String? = Bundle.main.executablePath) {
        guard let path, let now = ProgramStamp(path: path) else { return }
        guard let started = startedProgram else { startedProgram = now; return }
        let waiting = now != started && now == seenProgram
        seenProgram = now
        if waiting != newVersionWaiting { newVersionWaiting = waiting }
    }

    func showToast(_ msg: String, seconds: UInt64 = 4, failed: Bool = false) {
        toastFailed = failed
        toastMessage = msg
        Task {
            try? await Task.sleep(nanoseconds: seconds * 1_000_000_000)
            if toastMessage == msg { toastMessage = nil }
        }
    }

    // MARK: - GET /state

    @discardableResult
    func refreshState() async -> Bool {
        if let standIn {
            let state = standIn.state(), back = !connected
            connected = state != nil
            if let state { snapshot = state; reconcileStops() }
            if back && connected { Task { await tellCrashes() } }
            return connected
        }
        refreshSeq += 1
        let seq = refreshSeq
        guard let creds = readCredentials() else {
            if seq >= appliedSeq {
                appliedSeq = seq
                connected = false
                eventsConnected = false
                statusText = credentialsUnreadable ? "Host access denied" : "Host credentials not found — start Bunny Host"
                schedulePolling()
            }
            return false
        }
        guard let url = URL(string: "http://127.0.0.1:\(creds.port)/state") else { return false }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("Bearer \(creds.token)", forHTTPHeaderField: "Authorization")
        req.setValue(StateSync.tagHeader(sectionTags), forHTTPHeaderField: StateSync.header)

        do {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else { return false }
            if http.statusCode == 401 {
                if seq >= appliedSeq {
                    appliedSeq = seq
                    connected = false
                    statusText = "Host rejected credentials (401)"
                    schedulePolling()
                }
                return false
            }
            guard (200..<300).contains(http.statusCode),
                  let reply = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let identity = (jsonBool(reply, "delta") ? jsonDict(reply, "changed") ?? [:] : reply)["hostIdentity"] as? [String: Any],
                  let newHostId = identity["hostId"] as? String, !newHostId.isEmpty,
                  let newEpoch = identity["epoch"] as? String, !newEpoch.isEmpty else {
                if seq >= appliedSeq {
                    appliedSeq = seq
                    connected = false
                    statusText = "Host returned unreadable /state"
                    schedulePolling()
                }
                return false
            }

            if seq < appliedSeq { return true }
            var obj = reply, visible = true
            if jsonBool(reply, "delta") {
                guard let merged = StateSync.merge(snapshot: snapshot, tags: sectionTags, reply: reply) else {
                    // Overlapping answers left a gap: ask once more for everything. With no tags the merge always fits.
                    guard !sectionTags.isEmpty else { return false }
                    sectionTags = [:]
                    return await refreshState()
                }
                obj = merged.snapshot
                sectionTags = merged.tags
                visible = merged.visible
            }
            appliedSeq = seq
            lastSyncAt = Date()
            let reconnected = !connected

            let hostChanged = (!hostId.isEmpty && (hostId != newHostId || hostEpoch != newEpoch))
            if hostId != newHostId { heardUpTo = 0 }
            if hostId != newHostId { hostId = newHostId }
            if hostEpoch != newEpoch { hostEpoch = newEpoch }
            if hostChanged || reconnected {
                if hostChanged { cursor = 0 }
                sseTask?.cancel()
                sseTask = nil
                eventsConnected = false
            }
            if let c = (obj["cursor"] as? Int64) ?? (obj["cursor"] as? Int).map(Int64.init), c > cursor { cursor = c }
            if revision != jsonInt(obj, "revision") { revision = jsonInt(obj, "revision") }
            if lastPairCode != nil {
                let known = Set(devices.map { jsonStr($0, "id") })
                if hostChanged || jsonArray(obj, "devices").contains(where: { !known.contains(jsonStr($0, "id")) }) {
                    lastPairCode = nil
                    lastPairExpiresAt = nil
                }
            }
            if visible || snapshot.isEmpty { snapshot = obj }
            reconcileStops()
            if reconnected {
                connected = true
                statusText = "Connected"
                schedulePolling()
            }
            // A quick restart of the Host is not seen as a lost connection.
            if hostChanged || reconnected { Task { await tellCrashes() } }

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
                statusText = "Bunny Host isn't answering. Trying again every second."
                schedulePolling()
            }
            return false
        }
    }

    // MARK: - GET /events (SSE)

    private func startEventsStream() {
        sseTask?.cancel()
        sseTask = Task { [weak self] in
            var backoffMs: UInt64 = 500
            while !Task.isCancelled {
                guard let self = self, let creds = self.readCredentials() else {
                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                    continue
                }
                let cur = self.heardUpTo > 0 ? min(self.heardUpTo, self.cursor) : self.cursor
                self.heardUpTo = cur
                guard let url = URL(string: "http://127.0.0.1:\(creds.port)/events?after=\(cur)") else { break }
                var req = URLRequest(url: url)
                req.setValue("Bearer \(creds.token)", forHTTPHeaderField: "Authorization")
                req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
                req.cachePolicy = .reloadIgnoringLocalCacheData
                req.timeoutInterval = 45

                do {
                    let (bytes, resp) = try await self.session.bytes(for: req)
                    guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                        throw URLError(.badServerResponse)
                    }
                    backoffMs = 500
                    guard !Task.isCancelled else { return }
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
                                self.heardUpTo = n
                            }
                        } else if line.hasPrefix("data:") {
                            if let event = (try? JSONSerialization.jsonObject(with: Data(line.dropFirst(5).utf8))) as? [String: Any] {
                                self.errorReported(event)
                                Task { await self.notice(event) }
                            }
                            await MainActor.run { self.scheduleDebouncedRefresh() }
                        }
                    }
                } catch {
                    // A closed stream and a transport error both need the polling fallback.
                }
                guard !Task.isCancelled else { return }
                self.eventsConnected = false
                self.schedulePolling()
                try? await Task.sleep(nanoseconds: backoffMs * 1_000_000)
                backoffMs = min(10_000, backoffMs * 2)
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

    static func voiceResponse(_ body: [String: Any]) -> [String: Any] {
        let data = jsonDict(body, "data") ?? body
        return jsonDict(data, "voice") ?? data
    }

    var inputTurn: String {
        jsonStr(voiceState, "inputTurnId", default: jsonStr(voiceState, "turnId"))
    }

    private func pollVoiceLevelIfCapturing() async {
        guard connected,
              let v = jsonDict(snapshot, "voice"),
              jsonBool(v, "capturing") else { return }
        let res = await sendCommand("voice.state", data: [:])
        let response = Self.voiceResponse(res.data)
        if res.ok, let lv = jsonDict(response, "level") {
            voiceRms = jsonDouble(lv, "rms")
        }
    }

    // MARK: - POST /command

    @discardableResult
    /// With an `operationId` of its own, a command that is sent again is still carried out only once.
    func sendCommand(_ action: String, data payload: [String: Any], longTimeout: Bool = false, operationId: String? = nil) async -> CommandResult {
        let target = jsonStr(payload, "id")
        guard let kind = PendingStop.kinds[action], !target.isEmpty else {
            return await performCommand(action, data: payload, longTimeout: longTimeout, operationId: operationId)
        }
        let key = action + ":" + target
        let previous = pendingStops[key].flatMap { $0.host == hostId ? $0 : nil }
        if let previous, !previous.uncertain || stoppingWork.contains(key) {
            return CommandResult(ok: false, data: [:], error: "Stopping…", uncertain: true, operationId: previous.operation)
        }
        let op = previous?.operation ?? operationId ?? UUID().uuidString.lowercased()
        pendingStops[key] = PendingStop(host: hostId, kind: kind, target: target, operation: op, uncertain: false)
        stoppingWork.insert(key)
        defer { stoppingWork.remove(key) }
        let result = await performCommand(action, data: payload, longTimeout: longTimeout, operationId: op)
        if pendingStops[key]?.operation == op {
            if result.uncertain { pendingStops[key]?.uncertain = true }
            else if !result.ok { pendingStops.removeValue(forKey: key) }
        }
        return result
    }

    private func performCommand(_ action: String, data payload: [String: Any], longTimeout: Bool, operationId: String?) async -> CommandResult {
        let opId = operationId ?? UUID().uuidString.lowercased()
        if let standIn { return await standIn.command(action, payload, opId) }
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
                if action.hasPrefix("voice.") {
                    let v = Self.voiceResponse(obj)
                    if let error = jsonDict(v, "error"),
                       (action == "voice.session.open" && !jsonBool(v, "open")) ||
                       (action == "voice.listen.start" && !jsonBool(v, "capturing") && jsonStr(v, "state") != "ARMING") {
                        let reason = jsonStr(error, "message", default: "Voice unavailable")
                        showToast("Voice error: " + reason)
                        return CommandResult(ok: false, data: obj, error: reason, uncertain: false, operationId: opId)
                    }
                }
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
    static func isChatFile(_ ref: String) -> Bool {
        ref.lowercased().hasPrefix("@file:") || ref.lowercased().hasPrefix("@skydrive:")
    }

    static func chatFiles(in prompt: String, attachments: [String]) -> [String] {
        var files = attachments.filter(isChatFile)
        guard let pattern = try? NSRegularExpression(pattern: #"@(skydrive|file):[^\s,;'"<>]+"#, options: [.caseInsensitive]) else { return files }
        for match in pattern.matches(in: prompt, range: NSRange(prompt.startIndex..., in: prompt)) {
            let ref = (prompt as NSString).substring(with: match.range)
            if !files.contains(ref) { files.append(ref) }
        }
        return files
    }

    func chooseChatFile(_ file: String) {
        guard fileChoices.contains(file) else { return }
        // Remove inline mentions too, otherwise the Host will resolve the rejected file again.
        for ref in fileChoices.sorted(by: { $0.count > $1.count }) {
            chatDraft = chatDraft.replacingOccurrences(of: ref, with: "")
        }
        chatDraft = chatDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        composerAttachments.removeAll(where: Self.isChatFile)
        composerAttachments.append(file)
        fileChoices = []
        saveCurrentChat()
    }

    func toggleNote(_ id: String) {
        guard !chatSending else { return }
        if excludedMemoryIds.remove(id) == nil { excludedMemoryIds.insert(id) }
        saveCurrentChat()
    }

    func changeNote(_ action: String, id: String, fields: [String: Any] = [:]) async {
        var data = fields
        data["id"] = id
        let result = await sendCommand(action, data: data)
        guard result.ok else { showToast(result.error ?? "Could not change the note."); return }
        lotusRecallResult = ""
        if editingMemoryId == id { editingMemoryId = nil; memoryEditText = "" }
        await refreshState()
    }

    // The classifier, research planner and goal seed bypass streamed chat history.
    // Withhold a dependent answer if the snapshot cannot confirm its current visibility.
    func reusable(_ message: ChatMessage) -> Bool {
        guard let notes = message.notesUsed, !notes.isEmpty else { return true }
        let entries = jsonArray(sharedMemory, "entries")
        return notes.allSatisfy { note in
            !excludedMemoryIds.contains(note.id) && entries.contains { row in
                jsonStr(row, "id") == note.id && jsonInt(row, "revision") == note.revision &&
                (!jsonBool(row, "localOnly") || message.usedPrivateNotes == true)
            }
        }
    }

    var lotusSlot: Int { Int(lotusLayer.split(separator: ":").last ?? "") ?? 1 }

    var sharedMemory: [String: Any] { jsonDict(snapshot, "sharedMemory") ?? [:] }
    var lotusMemories: [[String: Any]] {
        if lotusLayer == "shared" { return jsonArray(sharedMemory, "entries") }
        let slots = jsonArray(jsonDict(snapshot, "personalAgentContext") ?? [:], "slots")
        if let slot = slots.first(where: { jsonInt($0, "slot") == lotusSlot }) {
            return jsonArray(slot, "memories")
        }
        return jsonArray(jsonDict(snapshot, "lotus") ?? [:], "memories").filter {
            jsonStr($0, "scope") == lotusLayer
        }
    }

    var categories: [[String: Any]] { jsonArray(sharedMemory, "categories") }
    /// Sentences worth remembering, the newest first. Nothing reads them before Keep.
    var suggestions: [[String: Any]] { jsonArray(sharedMemory, "suggestions") }
    /// Those that came up since the owner's last message here: at most two, the rest waits on the Memory page.
    var chatSuggestions: [[String: Any]] {
        guard let mine = chatMessages.last(where: { $0.isUser }) else { return [] }
        return Array(suggestions.filter { jsonDouble($0, "createdAt") >= mine.timestamp.timeIntervalSince1970 * 1000 }.prefix(2))
    }
    func answerSuggestion(_ id: String, keep: Bool) async {
        let res = await sendCommand(keep ? "suggestion.keep" : "suggestion.drop", data: ["id": id])
        showToast(res.ok ? (keep ? "Remembered" : "Dropped") : "Error: \(res.error ?? "failed")")
        await refreshState()
    }
    /// The name an agent answers to: the owner's own, or its weapon's.
    func agentName(_ slot: Int) -> String {
        guard (1...4).contains(slot) else { return "" }
        let own = personalAgentSlots.first(where: { jsonInt($0, "slot") == slot }).map { jsonStr($0, "displayName") } ?? ""
        return own.isEmpty ? ["Gada", "Spear", "Chakra", "Sword"][slot - 1] : own
    }
    /// "3D · Gada", or "3D" when no agent has it.
    func categoryLabel(_ category: [String: Any]) -> String {
        let agent = agentName(jsonInt(category, "slot"))
        return jsonStr(category, "name") + (agent.isEmpty ? "" : " · " + agent)
    }
    func categoryLabel(mission id: String) -> String? {
        let category = jsonStr(jsonDict(sharedMemory, "work") ?? [:], id)
        return categories.first(where: { !category.isEmpty && jsonStr($0, "id") == category }).map { categoryLabel($0) }
    }

    /// What `/category` answers: the list, or what became of the category that was typed.
    private func categoryReply(_ typed: String) async -> String {
        let example = "/category 3D for Gada: models and scenes in Blender"
        if typed.isEmpty {
            if categories.isEmpty { return "You have no categories yet. Make one like this:\n\n`\(example)`" }
            return categories.map { "- **\(categoryLabel($0))**" + (jsonStr($0, "about").isEmpty ? "" : ": \(jsonStr($0, "about"))") }.joined(separator: "\n") + "\n\nRemove one with `/category forget <name>`."
        }
        let gone = typed.lowercased().hasPrefix("forget ")
        let res = await sendCommand(gone ? "category.forget" : "category.save", data: gone ? ["name": String(typed.dropFirst(7)).trimmingCharacters(in: .whitespacesAndNewlines)] : ["text": typed])
        guard res.ok, let saved = jsonDict(jsonDict(res.data, "data") ?? [:], "category") else { return "Not changed: \(res.error ?? "the Host did not answer")" }
        if gone { return "Removed the category **\(jsonStr(saved, "name"))**. Its notes are still in the memory." }
        let agent = agentName(jsonInt(saved, "slot"))
        return "Category **\(categoryLabel(saved))** is ready. Work that belongs to it is " + (agent.isEmpty ? "prepared with its notes. To give it an agent, type for example `/category \(jsonStr(saved, "name")) for Gada`." : "prepared for \(agent), with its notes. Nothing runs before you approve it.")
    }

    func recallMemory() async {
        let layer = lotusLayer, query = lotusQuery
        let res = await sendCommand("lotus.recall", data: layer == "shared" ? ["scope": layer, "query": query] : ["slot": lotusSlot, "query": query])
        guard layer == lotusLayer, query == lotusQuery else { return }
        let lines = jsonDict(res.data, "data")?["lines"] as? [String] ?? []
        lotusRecallResult = res.ok ? (lines.isEmpty ? "No matching memories" : lines.joined(separator: "\n")) : (res.error ?? "Recall failed")
    }
    var skyDriveSummary: [String: Any] { jsonDict(snapshot, "skydrive") ?? [:] }
    var skyDiveDives: [[String: Any]] { jsonArray(jsonDict(snapshot, "skydive") ?? [:], "dives") }
    /// A category being typed on the Memory page.
    @Published var categoryText = ""
    /// Unsent notes, by goal.
    @Published var goalNotes: [String: String] = [:]
    @Published var securityProjects: [[String: Any]] = []
    @Published var studioGoal = ""
    @Published var studioKind = ""
    @Published var studioProjectId = ""
    @Published var studioBusy = false
    @Published var studioProblem: String?
    @Published var studioSkills: [[String: Any]] = []
    @Published var studioOpenSkill: String?
    /// What the owner typed into a skill and did not save yet, by skill.
    @Published var studioDrafts: [String: String] = [:]
    @Published var studioSkillProblem: String?
    @Published var studioSkillsProblem: String?
    @Published var studioCheck = ""
    /// Quality's reports of the Mission whose report is open.
    @Published var studioReport: (id: String, texts: [String], titles: [String], work: String, problem: String?)?
    /// What each finished round would change, once the owner asked to see it.
    /// Whole researches by their id, and the parts the owner left out before the start.
    @Published var researchRuns: [String: [String: Any]] = [:]
    @Published var researchLeftOut: [String: Set<Int>] = [:]
    @Published var securityChanges: [String: [[String: Any]]] = [:]
    @Published var securityConflicts: [String: [[String: Any]]] = [:]
    var modelLab: [String: Any] { jsonDict(snapshot, "modelLab") ?? [:] }
    var modelStore: [String: Any] { jsonDict(snapshot, "modelStore") ?? [:] }
    /// Tokens used today and over seven days; nil with a Host that does not count them yet.
    var tokenUse: [String: Any]? { jsonDict(snapshot, "tokenUse") }
    var researchList: [[String: Any]] { jsonArray(snapshot, "research") }
    var goalRuns: [[String: Any]] { jsonArray(jsonDict(snapshot, "goals") ?? [:], "runs") }
    var nocaRuns: [[String: Any]] { jsonArray(jsonDict(snapshot, "noca") ?? [:], "runs") }

    func loadNocaRun(_ id: String) async {
        guard !id.isEmpty else { return }
        selectedNocaRunId = id
        let res = await sendCommand("noca.get", data: ["id": id])
        if res.ok, selectedNocaRunId == id { // another one may have been opened meanwhile
            let d = jsonDict(res.data, "data") ?? res.data
            selectedNocaRunDetail = jsonDict(d, "run") ?? [:]
        }
    }

    /// The id of the run this call planned; nil when none was planned (an earlier run may still be selected).
    @discardableResult
    func planNocaRun(goalOverride: String? = nil) async -> String? {
        let goal = (goalOverride ?? nocaGoal).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !goal.isEmpty, !nocaBusy else { return nil }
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
            return rid.isEmpty ? nil : rid
        }
        showToast("NOCA plan failed: \(res.error ?? "error")")
        return nil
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
        if res.ok, selectedSkyDiveId == id {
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
            showToast("\(previewEnabled ? "Files" : "SkyDrive"): \(res.error ?? "load failed")")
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

    func openSkyDriveFile(_ virtualPath: String, discard: Bool = false) async {
        if skyDriveUnsaved && !discard { skyDrivePendingOpen = virtualPath; return }
        let edited = skyDriveFileContent
        let res = await sendCommand("skydrive.read", data: ["path": virtualPath])
        if res.ok {
            // Typed while the file was being read: that text stays.
            if !discard && skyDriveFileContent != edited { skyDrivePendingOpen = virtualPath; return }
            let d = jsonDict(res.data, "data") ?? res.data
            skyDriveSelectedPath = virtualPath
            skyDriveSaveProblem = nil
            skyDriveFileEncoding = jsonStr(d, "encoding", default: "utf8")
            skyDriveFileSha256 = jsonStr(d, "sha256")
            skyDriveFileContent = skyDriveFileEncoding == "utf8" ? jsonStr(d, "content") : "[Binary file · \(jsonInt(d, "size")) bytes · use Export to save locally]"
            skyDriveSavedContent = skyDriveFileContent
            await loadSkyDriveVersions(virtualPath)
        } else {
            showToast("Read failed: \(res.error ?? "error")")
        }
    }
    private func loadSkyDriveVersions(_ path: String) async {
        let res = await sendCommand("skydrive.versions", data: ["path": path])
        if res.ok && skyDriveSelectedPath == path { skyDriveFileVersions = jsonArray(jsonDict(res.data, "data") ?? res.data, "versions") }
    }
    /// Unsaved text would be gone with the file, also when it comes back from the Trash: that is asked first.
    func trashSkyDriveFile(discard: Bool = false) async {
        if skyDriveUnsaved && !discard { skyDriveTrashAsked = true; return }
        let target = skyDriveSelectedPath, text = skyDriveFileContent
        let res = await sendCommand("skydrive.delete", data: ["path": target])
        guard res.ok else { showToast("Not moved to Trash: \(res.error ?? "Bunny did not say why.")"); return }
        // Typed meanwhile: that text stays, and can still be saved as a copy.
        if skyDriveSelectedPath == target && skyDriveFileContent == text { skyDriveSelectedPath = ""; skyDriveFileContent = ""; skyDriveFileVersions = [] }
        showToast("Moved /\(target) to Trash")
        await loadSkyDrive()
        await refreshState()
    }
    /// Saves the open file. When the Host refuses, the owner's text stays in the editor.
    func saveSkyDriveFile() async {
        guard !skyDriveSaving else { return }
        skyDriveSaving = true
        defer { skyDriveSaving = false }
        let path = skyDriveSelectedPath, text = skyDriveFileContent
        var payload: [String: Any] = ["path": path, "content": text, "encoding": "utf8"]
        if !skyDriveFileSha256.isEmpty { payload["expectedSha256"] = skyDriveFileSha256 }
        let res = await sendCommand("skydrive.write", data: payload)
        guard skyDriveSelectedPath == path else { return }
        if res.ok {
            skyDriveSavedContent = text
            skyDriveSaveProblem = nil
            showToast("Saved (prior version snapshotted)")
            // The next save starts from this one. The file is not read again: the owner may be typing on already.
            skyDriveFileSha256 = jsonStr(jsonDict(jsonDict(res.data, "data") ?? res.data, "entry") ?? [:], "sha256")
            await loadSkyDriveVersions(path)
        } else {
            skyDriveSaveProblem = res.error ?? "Bunny did not say why."
        }
        await loadSkyDrive()
        await refreshState()
    }
    /// The way out when somebody else changed the file meanwhile: both texts are kept.
    func saveSkyDriveCopy() async {
        let path = skyDriveSelectedPath as NSString, text = skyDriveFileContent
        let stamp = Int(Date().timeIntervalSince1970) % 1_000_000
        let copy = path.deletingPathExtension + " (my copy \(stamp))" + (path.pathExtension.isEmpty ? "" : ".\(path.pathExtension)")
        let res = await sendCommand("skydrive.write", data: ["path": copy, "content": text, "encoding": "utf8"])
        guard res.ok else { skyDriveSaveProblem = res.error ?? "Bunny did not say why."; return }
        showToast("Saved as /\(copy)")
        if skyDriveFileContent == text { await openSkyDriveFile(copy, discard: true) }
        await loadSkyDrive()
    }
    var devices: [[String: Any]] { jsonArray(snapshot, "devices") }
    var activeDeviceCount: Int { devices.filter { !jsonBool($0, "revoked") }.count }
    var remoteConfigured: Bool { jsonBool(snapshot, "remoteConfigured") }
    var remoteUrl: String { jsonStr(snapshot, "remoteUrl") }
    var voiceState: [String: Any] { jsonDict(snapshot, "voice") ?? [:] }
    var thermalState: [String: Any] { jsonDict(snapshot, "thermal") ?? [:] }

    func configureRemoteGateway(url: String, enabled: Bool) async {
        let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
        var payload: [String: Any] = ["enabled": enabled]
        if enabled {
            payload["url"] = trimmed
        }
        let res = await sendCommand("remote.configure", data: payload)
        if res.ok {
            showToast(enabled ? "HTTPS gateway saved" : "Remote gateway disabled")
            if enabled { remoteGatewayDraft = "" }
            await refreshState()
        } else {
            showToast("Gateway error: \(res.error ?? "failed")")
        }
    }

    static func runnerLabel(_ provider: String) -> String {
        if provider == "bunny-engine" { return "Bunny Engine" }
        return provider.isEmpty ? "ollama" : provider
    }

    var modelOptions: [ModelOption] {
        var opts: [ModelOption] = [ModelOption(id: "auto", label: "Auto (Host Router)", provider: "auto", model: nil, isLocal: true)]
        for p in providers {
            let pid = jsonStr(p, "id")
            let isLocalProv = (pid == "ollama" || jsonStr(p, "local_or_cloud") == "local")
            let models = (p["models"] as? [String]) ?? []
            let engineModels = Set((p["engineModels"] as? [String]) ?? [])
            for m in models {
                if ModelOption.comparesOnly(m) { continue }
                let cloudTagged = m.contains(":cloud") || m.contains("-cloud")
                let local = isLocalProv && !cloudTagged
                if localOnly && !local { continue }
                let displayProvider = (pid == "ollama" && local && engineModels.contains(m)) ? "Bunny Engine" : pid
                opts.append(ModelOption(id: "\(pid)::\(m)", label: "\(displayProvider) · \(m)\(local ? " (local)" : " (cloud)")", provider: pid, model: m, isLocal: local))
            }
        }
        return opts
    }

    // Host tasks carry their parent in mission.missionId. Older snapshots used a flat field.
    var standaloneTasks: [[String: Any]] {
        tasks.filter { jsonStr($0, "missionId").isEmpty && jsonStr(jsonDict($0, "mission") ?? [:], "missionId").isEmpty }
    }

    var pendingApprovals: [PendingApproval] {
        var list: [PendingApproval] = []
        // 1. Direct task launches waiting_for_approval
        for t in standaloneTasks where jsonStr(t, "state") == "waiting_for_approval" {
            let id = jsonStr(t, "id")
            let prompt = jsonStr(t, "prompt", default: "Task")
            let submitted = jsonDict(t, "submittedBy").map { " (from \(jsonStr($0, "name")))" } ?? ""
            list.append(PendingApproval(
                id: "task:\(id)", key: "task:\(id)", category: "task_launch",
                title: "Task Launch\(submitted)", subtitle: String(prompt.prefix(80)),
                targetId: id, actionId: nil, requestId: nil, planReference: nil, version: nil,
                digest: nil, scopeSummary: "Provider: \(jsonStr(t, "provider", default: "auto")) · Model: \(jsonStr(t, "model", default: "auto"))",
                diffText: "Target · " + jsonStr(t, "cwd", default: "Provider session") + "\nScope · Direct task. Provider tools may change files. No automatic undo.\n\n" + prompt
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
                    scopeSummary: (WorkLifecycle(snapshot, kind: "mission", id: mid)?.review ?? "Mission \(mid.prefix(8))") + "\nPlan ref · \(planRef ?? "missing")",
                    diffText: prettyJSON(m["steps"] ?? [])
                ))
            }
            // 4. Consequential mission permission requests
            for r in jsonArray(m, "requests") where jsonDouble(r, "resolvedAt") == 0 {
                let rid = jsonStr(r, "id")
                let reason = jsonStr(r, "reason", default: jsonStr(r, "action", default: "Permission required"))
                let digest = jsonDict(r, "promotion").flatMap { $0["contentHash"] as? String }
                    ?? jsonDict(r, "desktopOperation").flatMap { $0["digest"] as? String }
                list.append(PendingApproval(
                    id: "req:\(rid)", key: "req:\(rid):\(digest ?? "")",
                    category: "consequential",
                    title: "Permission Request (\(mTitle))", subtitle: [jsonStr(r, "target"), reason].filter { !$0.isEmpty }.joined(separator: "\n"),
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

    /// Work that runs now. A plan that waits for the owner is not running, so Stop never throws it away.
    var stoppableItems: [(kind: String, id: String, title: String)] {
        missions.filter { ["running", "planning"].contains(jsonStr($0, "state").lowercased()) }.map { ("mission", jsonStr($0, "id"), jsonStr($0, "title", default: "Mission")) }
            + persistentTasks.filter { jsonStr($0, "state") == "RUNNING" }.map { ("ptask", jsonStr($0, "id"), jsonStr($0, "title", default: "Connected Task")) }
            // The task of a mission step ends with its mission.
            + tasks.filter { ["running", "queued", "launching", "verifying"].contains(jsonStr($0, "state").lowercased()) && jsonDict($0, "mission") == nil }.map { ("orch", jsonStr($0, "id"), jsonStr($0, "title", default: "Task")) }
    }
    var activeStoppableItem: (kind: String, id: String)? {
        stoppableItems.first.map { ($0.kind, $0.id) }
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
                draftBeforeHistory = chatDraft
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
                chatDraft = draftBeforeHistory
                draftBeforeHistory = ""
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
            showToast("Saved to \(previewEnabled ? "Files" : "SkyDrive"): /\(path)")
            await loadComposerCatalog()
        } else {
            showToast("Save failed: \(res.error ?? "error")")
        }
    }

    private func startedByMode(_ title: String) -> String {
        "I started this as work: **\(title)**. " + (config.approvalMode == .bypass ? "It runs without asking you; press Stop to end it." : "I ask you before risky steps.")
    }
    /// A stricter choice also counts for work under way; the Host leaves everything else as it is.
    func chooseApprovals(_ mode: ApprovalMode) async {
        guard mode != config.approvalMode else { return }
        config.approvalMode = mode
        config.save()
        guard mode != .bypass else { return }
        let res = await sendCommand("mission.approvals", data: ["mode": mode.rawValue])
        if !res.ok { showToast("New work asks you now. Work that already runs may go on as before: \(res.error ?? "Bunny did not say why.")", seconds: 10) }
    }

    func promotePlanToMission(planText: String) async {
        let trimmed = planText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        var payload: [String: Any] = [
            "objective": "Execute this approved plan:\n\n\(trimmed)",
            "mode": "fast",
            "localOnly": localOnly,
            "approvals": config.approvalMode.rawValue,
        ]
        if !composerProjectId.isEmpty { payload["projectId"] = composerProjectId }
        let chat = currentChatId
        let res = await sendCommand("mission.create", data: payload)
        if res.ok {
            let mObj = jsonDict(res.data, "mission") ?? jsonDict(jsonDict(res.data, "data") ?? [:], "mission") ?? [:]
            let mid = jsonStr(mObj, "id")
            let mTitle = jsonStr(mObj, "title", default: "Planned Mission")
            // Another chat may have been opened meanwhile; the mission itself is in Tasks either way.
            if chat == currentChatId { chatMessages.append(ChatMessage(
                speaker: "Agent Coordinator",
                isUser: false,
                text: jsonStr(mObj, "state", default: "waiting_for_approval") == "waiting_for_approval" ? "Mission **\(mTitle)** drafted from your plan. Review and approve it below or in the Approval Center." : startedByMode(mTitle),
                meta: "Mission · \(jsonStr(mObj, "state", default: "waiting_for_approval"))",
                mode: .build,
                linkedMissionId: mid.isEmpty ? nil : mid
            )) }
            showToast("Mission drafted from plan")
            await refreshState()
        } else {
            // The reason needs reading and acting on; a toast is gone in seconds.
            let reason = "Mission not created: \(res.error ?? "Unknown error")"
            if chat == currentChatId { chatMessages.append(ChatMessage(speaker: "Agent Coordinator", isUser: false, text: reason, mode: .build)) }
            else { showToast(reason) }
        }
    }

    // MARK: Past chats

    private func scheduleChatSave() {
        chatSaveTask?.cancel()
        chatSaveTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 800_000_000)
            if !Task.isCancelled { self?.saveCurrentChat() }
        }
    }

    /// False when the chat could not be written; callers then keep it on screen.
    @discardableResult
    func saveCurrentChat() -> Bool {
        chatSaveTask?.cancel()
        let composer = SavedComposer(project: composerProjectId, localOnly: localOnly, text: chatDraft,
                                     attachments: composerAttachments, criteria: composerAcceptanceCriteria,
                                     verify: composerVerifyCommand, mode: composerMode, savedAt: Date(),
                                     excludedMemoryIds: excludedMemoryIds.sorted())
        do {
            if chatMessages.isEmpty && !composer.hasDraft {
                if savedChats.contains(where: { $0.id == currentChatId && $0.messages.isEmpty }) {
                    try ChatArchive.delete(currentChatId)
                    savedChats.removeAll { $0.id == currentChatId }
                }
                return true
            }
            try archiveChat(SavedChat(id: currentChatId, messages: chatMessages, composer: composer, instructions: chatInstructions.isEmpty ? nil : chatInstructions))
            if unsavedChat { unsavedChat = false }
            return true
        } catch {
            unsavedChat = true
            showToast("This chat could not be saved: \(error.localizedDescription)")
            return false
        }
    }

    /// Ends any answer still being written, so its text cannot land in another chat, then saves this one.
    private func leaveChat() async -> Bool {
        chatStreamTask?.cancel()
        activeChatTaskId = nil
        for _ in 0..<40 where chatSending { try? await Task.sleep(nanoseconds: 100_000_000) }
        guard !chatSending else {
            showToast("This chat is still working. Try again in a moment.")
            return false
        }
        guard saveCurrentChat() else { return false }
        savedChats = ChatArchive.list()
        return true
    }

    private func resetComposer() {
        fileChoices.removeAll()
        excludedMemoryIds.removeAll()
        editingMessageId = nil
        chatInstructions = ""
        showsInstructions = false
        chatDraft = ""
        composerAttachments = []
        composerAcceptanceCriteria = ""
        composerVerifyCommand = ""
        composerHistory = []
        composerHistoryIndex = -1
        draftBeforeHistory = ""
    }

    func startNewChat() async {
        guard await leaveChat() else { return }
        resetForProject()
    }

    func resetForProject() {
        currentChatId = UUID()
        chatMessages.removeAll()
        resetComposer()
    }

    /// A new chat that begins with the first messages of this one. Save this one before.
    func goOnInCopy(upTo end: Int) {
        currentChatId = UUID()
        chatMessages = Array(chatMessages.prefix(end))
    }

    func showChatHistory() {
        saveCurrentChat()
        savedChats = ChatArchive.list()
        chatDeleteCandidate = nil
        chatHistoryOpen = true
    }

    func openChat(_ chat: SavedChat) async {
        chatHistoryOpen = false
        guard chat.id != currentChatId, await leaveChat() else { return }
        restoreChat(savedChats.first(where: { $0.id == chat.id }) ?? chat)
        selectedTab = .chat
        if let dive = chatMessages.last(where: { $0.linkedSkyDiveId != nil })?.linkedSkyDiveId { await loadSkyDiveDetail(dive) }
    }

    private func restoreChat(_ chat: SavedChat) {
        resetComposer()
        currentChatId = chat.id
        composerProjectId = chat.project
        chatInstructions = chat.instructions ?? ""
        // Reopening a chat must never switch off a stricter setting in the current session.
        localOnly = localOnly || (chat.composer?.localOnly ?? chat.messages.last(where: { $0.isUser })?.turnContext?.localOnly ?? true)
        if let draft = chat.composer {
            excludedMemoryIds = Set(draft.excludedMemoryIds ?? [])
            chatDraft = draft.text
            composerAttachments = draft.attachments
            composerAcceptanceCriteria = draft.criteria
            composerVerifyCommand = draft.verify
            composerMode = draft.mode
        }
        composerHistory = chat.messages.filter { $0.isUser && ($0.turnContext?.projectId ?? "") == composerProjectId }.suffix(40).map(\.text)
        chatMessages = chat.messages.map { message in
            var restored = message
            if restored.isStreaming { restored.isStreaming = false; restored.meta = "Interrupted" }
            if !restored.isUser && Self.noTextYet.contains(restored.text) { restored.text = Self.seeTasks }
            return restored
        }
    }

    func deleteChat(_ id: UUID) async {
        chatDeleteCandidate = nil
        if id == currentChatId {
            guard await leaveChat() else { return }
            currentChatId = UUID()
            chatMessages.removeAll()
            resetComposer()
        }
        do { try ChatArchive.delete(id) } catch { showToast("Could not delete the chat: \(error.localizedDescription)") }
        savedChats = ChatArchive.list()
    }

    /// Starts a long-running goal. What this chat already produced goes along as material.
    private func startGoal(_ goal: String) async {
        guard !goal.isEmpty else {
            chatMessages.append(ChatMessage(speaker: "Bunny Goal", isUser: false, text: "Write what you want after /goal, for example: /goal Make a complete 3D city game.", mode: .goal))
            return
        }
        let earlier = projectHistory(before: chatMessages.count - 1, project: composerProjectId).suffix(10)
            .filter { reusable($0) && !$0.text.isEmpty && $0.linkedGoalId == nil && $0.showsModels == nil && $0.showsSecurity == nil && $0.linkedMissionId == nil && $0.linkedSkyDiveId == nil }
            .map { "\($0.isUser ? "Owner" : "Bunny"): \($0.forModel)" }.joined(separator: "\n\n")
        var data: [String: Any] = ["goal": goal]
        if !earlier.isEmpty { data["seed"] = String(earlier.suffix(100_000)) }
        // Goals run on this Mac only. A cloud choice in the model menu falls back to the automatic local one.
        let opt = modelOptions.first(where: { $0.id == selectedModelId })
        if let opt, opt.provider == "ollama", opt.isLocal, let model = opt.model { data["model"] = model }
        let res = await sendCommand("goalrun.start", data: data)
        guard res.ok, let run = jsonDict(jsonDict(res.data, "data") ?? res.data, "run") else {
            chatMessages.append(ChatMessage(speaker: "Bunny Goal", isUser: false, text: "The goal was not started: \(res.error ?? "unknown error")", mode: .goal))
            return
        }
        chatMessages.append(ChatMessage(
            speaker: "Bunny Goal",
            isUser: false,
            text: "Working on **\(goal)**. This runs on your Mac until it is done, for up to \(jsonInt(run, "limitMs") / 3_600_000) hours. You can keep chatting, switch chats or close this window.",
            meta: "Goal · local",
            mode: .goal,
            linkedGoalId: jsonStr(run, "id")
        ))
        await refreshState()
    }

    /// Tests the installed local models, or stops doing so.
    func modelLabCommand(_ action: String) async {
        let res = await sendCommand(action, data: [:])
        if !res.ok { showToast(res.error ?? "That did not work.") }
        await refreshState()
    }

    /// The Models page. A search or the sizes of all suggestions can take a moment.
    func modelStoreCommand(_ action: String, _ data: [String: Any] = [:]) async -> Bool {
        let res = await sendCommand(action, data: data, longTimeout: true)
        if !res.ok { showToast(res.error ?? "That did not work.") }
        await refreshState()
        return res.ok
    }

    func goalCommand(_ action: String, _ id: String, text: String? = nil) async -> Bool {
        var data: [String: Any] = ["id": id]
        if let text { data["text"] = text }
        let res = await sendCommand(action, data: data)
        if !res.ok { showToast(res.error ?? "That did not work.") }
        await refreshState()
        return res.ok
    }

    /// Opens the finished page, or the folder when there is no page yet.
    func openGoalResult(_ folder: String, page: Bool) {
        let root = jsonStr(skyDriveSummary, "root")
        guard !root.isEmpty, !folder.isEmpty else { showToast("The folder is not known yet."); return }
        let url = URL(fileURLWithPath: root, isDirectory: true).appendingPathComponent(folder, isDirectory: true)
        let index = url.appendingPathComponent("index.html")
        guard FileManager.default.fileExists(atPath: url.path) else { showToast("No files yet."); return }
        NSWorkspace.shared.open(page && FileManager.default.fileExists(atPath: index.path) ? index : url)
    }

    /// Older chats could contain several projects. Never send a previous workspace as context.
    func projectHistory(before end: Int, project: String) -> ArraySlice<ChatMessage> {
        let history = chatMessages.prefix(max(0, end))
        if let boundary = history.lastIndex(where: { $0.isUser && ($0.turnContext?.projectId ?? "") != project }) {
            guard let start = history[(boundary + 1)...].firstIndex(where: { $0.isUser }) else { return [] }
            return history[start...]
        }
        return history
    }

    /// The last question and its answer, for a follow-up such as "make it blue".
    private func lastExchange(before end: Int? = nil, project: String) -> [String: Any]? {
        let history = projectHistory(before: end ?? chatMessages.count, project: project)
        guard let answer = history.lastIndex(where: { !$0.isUser && !$0.text.isEmpty && $0.showsModels == nil && $0.showsSecurity == nil }),
              reusable(history[answer]),
              let question = history[..<answer].last(where: { $0.isUser }) else { return nil }
        var exchange: [String: Any] = ["owner": question.text, "bunny": history[answer].forModel, "private": history[answer].usedPrivateNotes == true]
        if let notes = history[answer].notesUsed, !notes.isEmpty {
            exchange["notes"] = notes.map { ["id": $0.id, "revision": $0.revision] as [String: Any] }
        }
        return exchange
    }

    /// What a request typed in Auto needs. The Host asks a model on this Mac, never a cloud model; without a decision it is a question.
    /// Nil when the owner pressed Stop.
    private func decideNeed(_ request: String, before: [String: Any]?) async -> RequestNeed? {
        var data: [String: Any] = ["input": request]
        if let before { data["before"] = before }
        if let model = modelOptions.first(where: { $0.id == selectedModelId })?.model { data["model"] = model }
        guard let result = await waitInChat("Reading your request…", "chat.decide", data) else { return nil }
        guard result.ok, let said = jsonDict(result.data, "data"), let need = RequestNeed(rawValue: jsonStr(said, "needs")) else { return .answer }
        return need
    }

    /// A command the owner waits for in the chat and can stop; nil when they did.
    private func waitInChat(_ words: String, _ action: String, _ data: [String: Any]) async -> CommandResult? {
        let waiting = ChatMessage(speaker: "Bunny", isUser: false, text: "", meta: words, isStreaming: true)
        chatMessages.append(waiting)
        chatStreamTick += 1
        var result: CommandResult? = nil
        let task = Task { result = await sendCommand(action, data: data, longTimeout: true) }
        chatStreamTask = task
        await task.value
        chatStreamTask = nil
        chatMessages.removeAll { $0.id == waiting.id }
        return task.isCancelled ? nil : result
    }
    private func sayStopped(_ attachments: [String]?) {
        if let attachments { composerAttachments = attachments }
        chatMessages.append(ChatMessage(speaker: "Bunny", isUser: false, text: "Stopped.", meta: "Stopped"))
    }

    // MARK: Research on the web

    private enum ResearchPlan { case offered, stopped, unavailable(String) }
    /// Splits the question on this Mac and shows the parts. With "Ask me", nothing is looked up before the owner taps "Search the web".
    private func planResearch(_ question: String, asked: String, before: [String: Any]?, localOnly: Bool) async -> ResearchPlan {
        var data: [String: Any] = ["question": question, "localOnly": localOnly]
        if let before { data["before"] = before }
        guard let result = await waitInChat("Preparing the search…", "research.plan", data) else { return .stopped }
        let said = jsonDict(result.data, "data") ?? [:]
        guard result.ok, let row = jsonDict(said, "research") else { return .unavailable(result.ok ? jsonStr(said, "unavailable") : result.error ?? "The search could not be prepared.") }
        researchRuns[jsonStr(row, "id")] = row
        chatMessages.append(ChatMessage(speaker: "Bunny Research", isUser: false, text: "", meta: "Research", linkedResearchId: jsonStr(row, "id"), asked: asked))
        await refreshState()
        if config.approvalMode != .ask { await researchCommand("research.start", jsonStr(row, "id")) }
        return .offered
    }
    func leaveOut(_ part: Int, of id: String, _ out: Bool) {
        if out { researchLeftOut[id, default: []].insert(part) } else { researchLeftOut[id]?.remove(part) }
    }
    func loadResearch(_ id: String) async {
        guard !id.isEmpty else { return }
        let res = await sendCommand("research.get", data: ["id": id])
        if res.ok { takeResearch(jsonDict(res.data, "data") ?? [:]) }
    }
    /// "Local only" may have been switched on after the parts were shown, so the start says how it stands now.
    func researchOrder(_ id: String, leaveOut: [Int] = []) -> [String: Any] {
        ["id": id, "localOnly": localOnly].merging(leaveOut.isEmpty ? [:] : ["leaveOut": leaveOut]) { $1 }
    }
    func researchCommand(_ action: String, _ id: String, leaveOut: [Int] = []) async {
        let res = await sendCommand(action, data: researchOrder(id, leaveOut: leaveOut))
        if res.ok { takeResearch(jsonDict(res.data, "data") ?? [:]) } else { showToast(res.error ?? "That did not work.") }
        await refreshState()
    }
    /// The finished answer becomes the text of its message, so that it is kept, copied and referred to like any other.
    func takeResearch(_ data: [String: Any]) {
        guard let row = jsonDict(data, "research") else { return }
        let id = jsonStr(row, "id"), text = jsonStr(data, "text")
        researchRuns[id] = row
        if jsonStr(row, "status") == "completed", let at = chatMessages.firstIndex(where: { $0.linkedResearchId == id }), chatMessages[at].text != text {
            chatMessages[at].text = text
            chatStreamTick += 1
        }
    }

    /// Only a pending proposal can be replaced. Never use the next draft or silently relax Local only.
    func correct(_ message: ChatMessage, to need: RequestNeed) async {
        guard !chatSending, chatMessages.last?.id == message.id, let asked = message.asked,
              let original = chatMessages.last(where: { $0.isUser }) else { return }
        if need == .research && (localOnly || original.turnContext?.localOnly != false) {
            chatMessages[chatMessages.count - 1].note = "No web sources checked. This request is local only. To use Claude, send a new request with Local only off."
            return
        }
        if let id = message.linkedMissionId {
            guard missions.contains(where: { jsonStr($0, "id") == id && jsonStr($0, "state") == "waiting_for_approval" }) else { return }
        }
        if let id = message.linkedResearchId {
            guard let row = researchRuns[id], ["planned", "failed", "stopped", "interrupted"].contains(jsonStr(row, "status")) else { return }
        }
        chatSending = true
        let stopped: CommandResult?
        if let mission = message.linkedMissionId { stopped = await sendCommand("mission.stop", data: ["id": mission]) }
        else if let dive = message.linkedSkyDiveId { stopped = await sendCommand("skydive.cancel", data: ["id": dive]) }
        else if let research = message.linkedResearchId { stopped = await sendCommand("research.stop", data: ["id": research]) }
        else { stopped = nil }
        chatSending = false
        if let stopped, !stopped.ok { showToast("It could not be stopped: \(stopped.error ?? "unknown error")"); return }
        guard chatMessages.last?.id == message.id else { return }
        // Keep a completed answer as material when turning it into work.
        if message.decided != .answer { chatMessages.removeLast() }
        await sendChat(prompt: asked, as: need.mode, correction: need, original: original)
    }

    func sendChat(prompt: String, as forced: ComposerMode? = nil, correction: RequestNeed? = nil, original: ChatMessage? = nil) async {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !chatSending else { return }

        // Save to prompt history
        if composerHistory.last != trimmed {
            composerHistory.append(trimmed)
            if composerHistory.count > 40 { composerHistory.removeFirst() }
        }
        composerHistoryIndex = -1

        // Reinterpret the text only as a message, even if a research question began with a slash.
        let command = correction == nil ? trimmed.lowercased() : ""
        // Instant /clear command
        if command == "/clear" {
            await startNewChat()
            showToast("New chat started. The old one is in Chats.")
            return
        }

        // Instant /noca <goal> command -> plans an observation-bound NOCA run & opens Tasks -> NOCA
        if command.hasPrefix("/noca ") || command == "/noca" {
            let nocaGoalText = String(trimmed.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
            if nocaGoalText.isEmpty {
                tasksSubTab = .noca
                selectedTab = .tasks
                return
            }
            chatSending = true
            defer { chatSending = false }
            chatMessages.append(ChatMessage(speaker: "You", isUser: true, text: trimmed, meta: "NOCA", mode: .build))
            let rid = await planNocaRun(goalOverride: nocaGoalText) ?? ""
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

        // /secure -> three attackers and a defender on a copy of one of the owner's projects
        if command == "/secure" || command.hasPrefix("/secure ") {
            await openSecurity(String(trimmed.dropFirst(7)).trimmingCharacters(in: .whitespacesAndNewlines))
            return
        }

        // /studio -> the goal goes to the Studio page, where the project is chosen
        if command == "/studio" || command.hasPrefix("/studio ") {
            let wanted = String(trimmed.dropFirst(7)).trimmingCharacters(in: .whitespacesAndNewlines)
            if !wanted.isEmpty { studioGoal = wanted }
            tasksSubTab = .studio
            selectedTab = .tasks
            return
        }

        // /models -> what each local model is good at, measured on this Mac
        if command == "/models" {
            chatMessages.append(ChatMessage(speaker: "Bunny", isUser: false, text: "These are the models on this Mac, tested on the jobs a goal is made of. A goal uses the best one for each job, unless you choose a model yourself.", meta: "Models · local", showsModels: true))
            await refreshState()
            return
        }

        // /remember -> one entry in the memory every agent reads
        if command == "/remember" || command.hasPrefix("/remember ") {
            let note = String(trimmed.dropFirst(9)).trimmingCharacters(in: .whitespacesAndNewlines)
            var reply = "Type what every agent should know after /remember, for example: /remember Export: always GLB"
            if !note.isEmpty {
                let res = await sendCommand("lotus.remember", data: ["scope": "shared", "text": note])
                let saved = jsonDict(jsonDict(res.data, "data") ?? [:], "memory") ?? [:]
                reply = res.ok
                    ? "Remembered: \(jsonStr(saved, "value")). The chat and every agent can use it, also Claude and Codex. To keep it on this Mac only, mark it in Memory."
                    : "Not remembered: \(res.error ?? "the Host did not answer")"
            }
            chatMessages.append(ChatMessage(speaker: "Bunny", isUser: false, text: reply))
            await refreshState()
            return
        }

        if command == "/research" {
            chatMessages.append(ChatMessage(speaker: "Bunny", isUser: false, text: "Write your question after /research, for example: /research Which database works offline and syncs later?"))
            return
        }

        // /category -> what belongs together, and which agent does it
        if command == "/category" || command.hasPrefix("/category ") {
            chatMessages.append(ChatMessage(speaker: "Bunny", isUser: false, text: await categoryReply(String(trimmed.dropFirst(9)).trimmingCharacters(in: .whitespacesAndNewlines))))
            await refreshState()
            return
        }

        // /every, /remind and "remind me" -> an automation, which waits for the owner's Start
        if correction == nil, let asked = AutomationWords.typed(trimmed, mode: forced ?? composerMode) {
            await draftAutomation(asked, typed: trimmed)
            return
        }

        // Resolve effective mode from leading slash command or active pill
        var effectiveMode = forced ?? composerMode
        var bodyText = trimmed
        var onTheWeb = correction == .research
        if command.hasPrefix("/plan ") || command == "/plan" {
            effectiveMode = .plan
            bodyText = String(trimmed.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if command.hasPrefix("/build ") || command.hasPrefix("/task ") || command.hasPrefix("/mission ") || command.hasPrefix("/do ") {
            effectiveMode = .build
            if let sp = trimmed.firstIndex(of: " ") {
                bodyText = String(trimmed[sp...]).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        } else if command.hasPrefix("/skydive ") || command.hasPrefix("/dive ") {
            effectiveMode = .skydive
            if let sp = trimmed.firstIndex(of: " ") {
                bodyText = String(trimmed[sp...]).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        } else if command.hasPrefix("/goal ") || command == "/goal" {
            effectiveMode = .goal
            bodyText = String(trimmed.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if command.hasPrefix("/ask ") {
            effectiveMode = .ask
        } else if command.hasPrefix("/research ") {
            effectiveMode = .ask
            onTheWeb = true
            bodyText = String(trimmed.dropFirst(9)).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if command.hasPrefix("/review ") || command.hasPrefix("/fix ") || command.hasPrefix("/explain ") {
            effectiveMode = .ask
        }
        let inAuto = effectiveMode == .auto

        // The choice at the moment of sending holds for this whole message: switching the toggle while a local answer is
        // streaming must not send the same words to a cloud provider.
        let saved = original?.turnContext
        let localOnly = self.localOnly || (original != nil && saved?.localOnly != false)
        let projectId = saved?.projectId ?? (original == nil ? composerProjectId : "")
        var currentAttachments = original?.attachments ?? composerAttachments
        if original == nil && correction == nil && !onTheWeb {
            let prior = projectHistory(before: chatMessages.count, project: projectId).last(where: { $0.isUser })
            let attached = Self.chatFiles(in: bodyText, attachments: currentAttachments)
            let files = attached.isEmpty ? Self.chatFiles(in: prior?.text ?? "", attachments: prior?.attachments ?? []) : attached
            fileChoices = []
            if files.count > 1 {
                let request = bodyText.lowercased()
                let second = request.range(of: #"^(?:use|edit|update|fix|open) (?:the )?second (?:one|file)[.!?]?$"#, options: .regularExpression) != nil
                let ambiguous = request.range(of: #"\b(?:edit|use|open|rewrite|fix|update|change|summarize|shorten|make) (?:it|this|that|the file)\b"#, options: .regularExpression) != nil
                if second && !attached.isEmpty {
                    currentAttachments.removeAll { Self.isChatFile($0) && $0 != files[1] }
                } else if second || ambiguous {
                    // A previous file may have changed since the last turn. Ask before reading it again.
                    fileChoices = second ? [files[1]] : files
                    if chatDraft.isEmpty { chatDraft = prompt }
                    saveCurrentChat()
                    return
                }
            }
        }
        let currentCriteria = saved?.criteria ?? (original == nil ? composerAcceptanceCriteria
            .split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty } : [])
        let currentVerify = saved?.verify ?? (original == nil ? composerVerifyCommand.trimmingCharacters(in: .whitespacesAndNewlines) : "")
        let repeated = original != nil
        let turn = TurnContext(projectId: projectId, localOnly: localOnly, criteria: currentCriteria, verify: currentVerify)

        chatSending = true
        defer { chatSending = false }

        // Taken before the new message joins the chat.
        let originalIndex = original.flatMap { old in chatMessages.lastIndex(where: { $0.id == old.id }) }
        let before = lastExchange(before: correction == .research ? originalIndex : nil, project: projectId)
        let speakerName = selectedSpeakerSlot == 0 ? "Bunny" : ["", "Gada", "Spear", "Chakra", "Sword"][selectedSpeakerSlot]
        if !repeated {
            chatMessages.append(ChatMessage(
                speaker: "You", isUser: true, text: trimmed, meta: effectiveMode.label.uppercased(),
                mode: effectiveMode, attachments: currentAttachments, turnContext: turn
            ))
            // A dropped file stays for the next question until the owner takes it off; the model sees it only with a question.
            composerAttachments.removeAll { !ChatFiles.isDropped($0) }
        } else if let index = originalIndex {
            chatMessages[index].turnContext = turn
            chatMessages[index].mode = effectiveMode
            chatMessages[index].meta = onTheWeb ? "RESEARCH" : effectiveMode.label.uppercased()
        }

        // 0. Auto -> find out what the request needs. A shortcut is still correctable.
        var decided = correction
        if inAuto {
            guard let decision = await decideNeed(trimmed, before: before) else { return sayStopped(currentAttachments) }
            effectiveMode = decision.mode
            onTheWeb = decision == .research
            decided = decision
            if let mine = chatMessages.lastIndex(where: { $0.isUser }) {
                chatMessages[mine].mode = effectiveMode
                chatMessages[mine].meta = onTheWeb ? "RESEARCH" : effectiveMode.label.uppercased()
            }
        }
        // Research -> show what would be looked up. When it cannot be, the answer comes from memory and says so.
        var note: String? = nil
        if onTheWeb {
            switch await planResearch(bodyText, asked: bodyText, before: before, localOnly: localOnly) {
            case .offered: return
            case .stopped: return sayStopped(repeated ? nil : currentAttachments)
            case .unavailable(let why):
                if repeated, chatMessages.last?.decided == .answer {
                    chatMessages[chatMessages.count - 1].note = "\(why) No web sources checked."
                    return
                }
                decided = .answer
                note = "\(why) This answer comes from the model's memory, without sources."
            }
        }

        let correctablePrompt = decided == nil ? nil : (onTheWeb ? bodyText : trimmed)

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
                    speaker: previewEnabled ? modeName(.skydive) : "Bunny SkyDive",
                    isUser: false,
                    text: previewEnabled ? "Started a model briefing for **\(topic)**. No web sources will be checked." : "Launched 4-altitude SkyDive for **\(topic)** (`30,000 ft → 15,000 ft → 5,000 ft → 0 ft Touchdown`).",
                    meta: "\(modeName(.skydive)) · \(skyDivePreset)",
                    mode: .skydive,
                    linkedSkyDiveId: did.isEmpty ? nil : did,
                    decided: decided,
                    asked: correctablePrompt
                ))
                await refreshState()
                if !did.isEmpty { await loadSkyDiveDetail(did) }
            } else {
                chatMessages.append(ChatMessage(speaker: previewEnabled ? modeName(.skydive) : "Bunny SkyDive", isUser: false, text: "Refused: \(res.error ?? "Unknown error")", mode: .skydive, decided: decided, asked: correctablePrompt))
            }
            return
        }

        // Goal -> the Host works on it for hours; the card in this chat follows it
        if effectiveMode == .goal {
            await startGoal(bodyText)
            return
        }

        // 3. Build Mode -> resolve @context + criteria via composer.prepare, then draft structured Mission
        if effectiveMode == .build {
            var prepData: [String: Any] = [
                "input": trimmed,
                "mode": "build",
                "attachments": currentAttachments,
                "acceptanceCriteria": currentCriteria,
                "localOnly": localOnly,
            ]
            // The Host uses it only when the request leans on it, or when a button turned the answer itself into work.
            if inAuto || repeated, let before { prepData["before"] = before; prepData["useBefore"] = repeated && chatMessages.last?.decided == .answer }
            if !projectId.isEmpty { prepData["projectId"] = projectId }
            if !currentVerify.isEmpty { prepData["verifyCommand"] = currentVerify }

            let prep = await sendCommand("composer.prepare", data: prepData)
            guard prep.ok else {
                // Going on would create a mission without the files, criteria and check the owner asked for.
                if !repeated { composerAttachments = currentAttachments }
                chatMessages.append(ChatMessage(speaker: "Agent Coordinator", isUser: false, text: "No mission was created: \(prep.error ?? "the request could not be prepared").", mode: .build, decided: decided, asked: correctablePrompt))
                return
            }
            let prepPayload = jsonDict(prep.data, "data") ?? prep.data
            let enrichedObjective = jsonStr(prepPayload, "enrichedPrompt", default: bodyText.isEmpty ? trimmed : bodyText)
            let resolvedRefs = jsonArray(prepPayload, "attachments")
                .map { jsonBool($0, "ok") ? jsonStr($0, "ref") : "\(jsonStr($0, "ref")) (not attached)" }
                + (jsonBool(prepPayload, "withChat") ? ["Goes along: your last question and its answer"] : [])

            let category = jsonDict(prepPayload, "category") ?? [:]
            var missionPayload: [String: Any] = [
                "objective": enrichedObjective,
                "mode": "fast",
                "localOnly": localOnly,
                "approvals": config.approvalMode.rawValue,
            ]
            if !projectId.isEmpty { missionPayload["projectId"] = projectId }
            // Bunny runs it itself; the work is not finished before it passes.
            if !currentVerify.isEmpty { missionPayload["check"] = currentVerify }
            if !category.isEmpty { missionPayload["categoryId"] = jsonStr(category, "id") }

            let res = await sendCommand("mission.create", data: missionPayload)
            if res.ok {
                let mObj = jsonDict(res.data, "mission") ?? jsonDict(jsonDict(res.data, "data") ?? [:], "mission") ?? [:]
                let mid = jsonStr(mObj, "id")
                let mTitle = jsonStr(mObj, "title", default: "Mission")
                let mState = jsonStr(mObj, "state", default: "waiting_for_approval")
                chatMessages.append(ChatMessage(
                    speaker: "Agent Coordinator",
                    isUser: false,
                    text: mState != "waiting_for_approval" ? startedByMode(mTitle) : inAuto || repeated ? "I prepared this as work: **\(mTitle)**. Nothing runs before you approve it." : "Structured Mission **\(mTitle)** created with \(currentCriteria.count) acceptance criteria\(currentVerify.isEmpty ? "" : " and verify check `\(currentVerify)`"). Review & approve before execution.",
                    meta: "Build · \(mState)",
                    mode: .build,
                    attachments: resolvedRefs,
                    linkedMissionId: mid.isEmpty ? nil : mid,
                    decided: decided,
                    asked: correctablePrompt
                ))
                if !repeated {
                    composerAcceptanceCriteria = ""
                    composerVerifyCommand = ""
                }
                await refreshState()
            } else {
                chatMessages.append(ChatMessage(speaker: "Agent Coordinator", isUser: false, text: "Mission creation failed: \(res.error ?? "Unknown error")", mode: .build, decided: decided, asked: correctablePrompt))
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
                isStreaming: true,
                decided: decided,
                asked: correctablePrompt,
                note: note,
                versions: earlierAnswers
            ))
            chatStreamTick += 1

            // The whole chat, without this turn and its placeholder: the Host decides what the model sees.
            let historySlice = Self.newest(projectHistory(before: originalIndex ?? (placeholderIdx - 1), project: projectId).compactMap { msg -> [String: Any]? in
                let t = msg.forModel.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !msg.text.isEmpty, !t.isEmpty, msg.linkedMissionId == nil, msg.linkedSkyDiveId == nil, msg.linkedGoalId == nil, msg.showsModels == nil, msg.showsSecurity == nil else { return nil }
                // Sent whole: the Host fits the history to the model and keeps how each answer ended, which "continue" needs.
                let notes: [[String: Any]] = (msg.notesUsed ?? []).map { ["id": $0.id, "revision": $0.revision] }
                return ["role": msg.isUser ? "user" : "assistant", "content": String(t.prefix(100_000)), "private": msg.usedPrivateNotes == true, "notes": notes]
            })

            var reqBody: [String: Any] = [
                "input": onTheWeb ? bodyText : trimmed,
                "mode": effectiveMode.rawValue,
                "attachments": currentAttachments,
                "think": composerThink,
                "localOnly": localOnly,
                "history": historySlice,
                "excludedMemoryIds": excludedMemoryIds.sorted(),
            ]
            if !chatInstructions.isEmpty { reqBody["instructions"] = chatInstructions }
            if earlierAnswers != nil { reqBody["again"] = true }
            if !speakerPersonaPrompt.isEmpty { reqBody["speakerPersona"] = speakerPersonaPrompt }
            if !projectId.isEmpty { reqBody["projectId"] = projectId }
            if let m = opt?.model { reqBody["model"] = m }

            var req = URLRequest(url: streamURL)
            req.httpMethod = "POST"
            req.setValue("Bearer \(creds.token)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: reqBody)

            var needsFallback = false
            let startedAt = Date()
            var streamModel = opt?.model ?? "local"
            var streamRunner = (opt?.label.hasPrefix("Bunny Engine ·") == true) ? "Bunny Engine" : "ollama"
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
                        self.chatMessages[placeholderIdx].meta = "\(streamRunner) · \(streamModel) · \(secs)"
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
                            let p = jsonStr(obj, "provider")
                            if !p.isEmpty { streamRunner = Self.runnerLabel(p) }
                            let atts = jsonArray(obj, "attachments")
                            resolvedAttachmentLabels = atts.map { a in
                                let ref = jsonStr(a, "ref")
                                let ok = jsonBool(a, "ok")
                                let lines = jsonInt(a, "lines")
                                if jsonBool(a, "picture") { return ref }
                                return ok ? jsonBool(a, "truncated") ? "\(ref) (first \(lines) lines only)" : "\(ref) (\(lines)L)" : "\(ref) (!)"
                            }
                            // A file the model did not get must not be passed over in silence.
                            let unread = atts.filter { !jsonBool($0, "ok") }.map { "\(ChatFiles.label(jsonStr($0, "ref"))): \(jsonStr($0, "error"))" }
                            var seen = Set<String>()
                            let direct = jsonArray(obj, "memory").map { NoteReference($0) }
                            let prior = jsonArray(obj, "historyMemory").map { NoteReference($0, inherited: true) }
                            let notes = (direct + prior).filter { !$0.id.isEmpty && seen.insert($0.id).inserted }
                            if placeholderIdx < self.chatMessages.count {
                                self.chatMessages[placeholderIdx].attachments = resolvedAttachmentLabels
                                if !unread.isEmpty { self.chatMessages[placeholderIdx].note = ([self.chatMessages[placeholderIdx].note].compactMap { $0 } + unread).joined(separator: " ") }
                                self.chatMessages[placeholderIdx].notesUsed = notes
                                if jsonBool(obj, "privateContext") || notes.contains(where: \.localOnly) { self.chatMessages[placeholderIdx].usedPrivateNotes = true }
                                self.chatMessages[placeholderIdx].meta = "\(streamRunner) · \(streamModel) · streaming…"
                            }
                        case "shortening":
                            if placeholderIdx < self.chatMessages.count { self.chatMessages[placeholderIdx].meta = "Shortening the earlier conversation…" }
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
                            let p = jsonStr(obj, "provider")
                            if !p.isEmpty { streamRunner = Self.runnerLabel(p) }
                            let durMs = jsonInt(obj, "durationMs", default: Int(Date().timeIntervalSince(startedAt) * 1000))
                            let iTok = jsonInt(obj, "inputTokens")
                            let oTok = jsonInt(obj, "outputTokens"), again = jsonInt(obj, "cachedTokens")
                            let secs = max(0.1, Double(durMs) / 1000.0)
                            let tps = oTok > 0 ? String(format: " · %.0f tok/s", Double(oTok) / secs) : ""
                            let tokStr = (iTok > 0 || oTok > 0) ? " · \(iTok) in\(again > 0 ? " (\(again) from cache)" : "") / \(oTok) out" : ""
                            if placeholderIdx < self.chatMessages.count {
                                self.chatMessages[placeholderIdx].isStreaming = false
                                self.chatMessages[placeholderIdx].meta = "\(streamRunner) · \(m) · \(String(format: "%.1fs", secs))\(tokStr)\(tps)"
                                if effectiveMode == .plan && !self.chatMessages[placeholderIdx].text.isEmpty {
                                    self.chatMessages[placeholderIdx].canPromoteToMission = true
                                }
                                self.chatStreamTick += 1
                            }
                        case "fallback":
                            let reason = jsonStr(obj, "reason")
                            if localOnly {
                                if placeholderIdx < self.chatMessages.count {
                                    self.chatMessages[placeholderIdx].isStreaming = false
                                    self.chatMessages[placeholderIdx].text = "The local model could not answer. \(reason.isEmpty ? "Check that Ollama is running." : reason) Your message is still in this chat. Choose an available local model and resend it."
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
                                self.chatMessages[placeholderIdx].meta = "\(streamRunner) · \(streamModel) · error: \(err)"
                            }
                        default:
                            break
                        }
                    }
                    flushBuffers(force: true)
                    if placeholderIdx < self.chatMessages.count && self.chatMessages[placeholderIdx].isStreaming {
                        self.chatMessages[placeholderIdx].isStreaming = false
                        if Task.isCancelled {
                            self.chatMessages[placeholderIdx].meta = "\(streamRunner) · \(streamModel) · stopped"
                        } else if !needsFallback {
                            self.chatMessages[placeholderIdx].meta = "Cut off: Bunny stopped before the answer was finished"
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
                        let why = error.localizedDescription
                        if self.chatMessages[placeholderIdx].text.isEmpty {
                            self.chatMessages[placeholderIdx].text = "Stream error: \(why)"
                            self.chatMessages[placeholderIdx].meta = "error"
                        } else {
                            // What was already written stays.
                            self.chatMessages[placeholderIdx].meta = "Cut off: \(why)"
                        }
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
            "prompt": onTheWeb ? bodyText : trimmed,
            "mode": "fast",
            "override": opt?.provider ?? "auto"
        ]
        if !excludedMemoryIds.isEmpty { payload["withoutMemory"] = true }
        if let m = opt?.model { payload["modelOverride"] = m }
        if localOnly { payload["constraints"] = ["localOnly": true, "offlineOnly": true] }

        let sub = await sendCommand("submit", data: payload)
        guard sub.ok else {
            stopPendingBeforeTaskId = false
            chatMessages.append(ChatMessage(speaker: "Bunny", isUser: false, text: "Refused: \(sub.error ?? "Unknown error")", mode: effectiveMode, decided: decided, asked: correctablePrompt, note: note))
            return
        }
        let taskObj = jsonDict(sub.data, "task") ?? jsonDict(jsonDict(sub.data, "data") ?? [:], "task") ?? [:]
        let taskId = jsonStr(taskObj, "id")
        let provider = jsonStr(taskObj, "provider")
        let model = jsonStr(taskObj, "model")
        let state = jsonStr(taskObj, "state")
        activeChatTaskId = taskId
        let stopEarly = stopPendingBeforeTaskId
        stopPendingBeforeTaskId = false

        let isLocalLaunch = (provider == "ollama" && !model.contains(":cloud") && !model.contains("-cloud"))
        var waitsForOwner = state == "waiting_for_approval"
        if !stopEarly && waitsForOwner && (isLocalLaunch || config.approvalMode != .ask) { waitsForOwner = !(await sendCommand("approve", data: ["id": taskId])).ok }

        let answer = ChatMessage(
            speaker: "Bunny",
            isUser: false,
            text: waitsForOwner ? Self.waitsForApproval : Self.thinking,
            meta: "\(provider) · \(model)",
            mode: effectiveMode,
            isStreaming: true,
            decided: decided,
            asked: correctablePrompt,
            note: note
        )
        chatMessages.append(answer)
        if stopEarly { Task { await stopActive() } }
        await followAnswer(of: taskId, in: answer, waitsForOwner: waitsForOwner)
        if stoppingChatTaskId == taskId { stoppingChatTaskId = nil }
        activeChatTaskId = nil
    }

    private static let thinking = "Thinking…"
    /// The newest messages that fit into one request to the Host. Only a chat of several hundred pages is longer.
    static func newest(_ rows: [[String: Any]], most: Int = 1_500_000) -> [[String: Any]] {
        var left = most
        return Array(rows.reversed().prefix { left -= jsonStr($0, "content").utf8.count; return left >= 0 }.reversed())
    }
    private static let waitsForApproval = "Waiting in Approval Center…"
    private static let noTextYet = [thinking, waitsForApproval]
    private static let seeTasks = "No answer arrived here yet. See **Tasks** for this request."

    private func listedTask(_ id: String) -> [String: Any]? { tasks.first { jsonStr($0, "id") == id } }
    private func hasEnded(_ id: String) -> Bool { listedTask(id).map { AnswerEnd.states.contains(jsonStr($0, "state")) } ?? false }

    /// Shows the answer of a task until the task has ended, however long that takes. Only the Host says how it ended, also
    /// after Stop. Leaving the chat ends the wait too, and so does a Host that has been away, or has not known the task,
    /// for two minutes.
    private func followAnswer(of taskId: String, in message: ChatMessage, waitsForOwner: Bool) async {
        func change(_ edit: (inout ChatMessage) -> Void) {
            if let at = chatMessages.firstIndex(where: { $0.id == message.id }) { edit(&chatMessages[at]) }
        }
        /// `instead` is for an answer without any text, `under` for one that has some.
        func finish(_ meta: String, instead: String, under: String?) {
            change {
                $0.isStreaming = false
                $0.meta = meta
                if Self.noTextYet.contains($0.text) { $0.text = instead }
                else if let under { $0.note = [$0.note, under].compactMap { $0 }.joined(separator: " ") }
            }
        }
        /// Shows how the task stands; true when it has ended, and the message with it.
        func show(_ live: [String: Any]) -> Bool {
            let state = jsonStr(live, "state"), output = jsonStr(live, "output")
            let waiting = waitsForOwner && state == "waiting_for_approval" ? Self.waitsForApproval : Self.thinking
            change {
                if !output.isEmpty { $0.text = output } else if Self.noTextYet.contains($0.text) { $0.text = waiting }
                $0.meta = stoppingChatTaskId == taskId ? "\(message.meta) · stopping…" : message.meta
            }
            guard AnswerEnd.states.contains(state) else { return false }
            var meta = jsonStr(live, "provider").isEmpty ? [message.meta] : ["\(jsonStr(live, "provider")) · \(jsonStr(live, "model"))"]
            if let used = jsonDict(live, "usage") {
                let read = jsonInt(used, "inputTokens"), written = jsonInt(used, "outputTokens")
                if read > 0 || written > 0 { meta.append("\(read) in / \(written) out tok") }
            }
            if let digest = jsonDict(live, "servedModel").map({ jsonStr($0, "digest") }), !digest.isEmpty { meta.append("digest \(digest.prefix(12))") }
            if state == "stopped" { meta.append("stopped") }
            if state == "failed" && message.mode == .ask {
                change { $0.retryableReply = true }
            }
            change { if $0.mode == .plan && state == "completed" && !output.isEmpty { $0.canPromoteToMission = true } }
            let end = AnswerEnd.words(live)
            finish(meta.joined(separator: " · "), instead: end.instead, under: end.under)
            return true
        }
        let since = clock()
        var missingSince: Date? = nil, looks = 0
        while activeChatTaskId == taskId {
            try? await Task.sleep(nanoseconds: chatPause)
            looks += 1
            // Stop, an event or the timer may have brought the end already.
            if hasEnded(taskId), let live = listedTask(taskId), show(live) { return }
            // A long answer is looked at less often: each look costs the Host some of the time it needs for the model.
            if clock().timeIntervalSince(since) > 180 && looks % 4 != 0 { continue }
            let reached = await refreshState()
            guard reached, let live = listedTask(taskId) else {
                let now = clock()
                if now.timeIntervalSince(missingSince ?? now) >= 120 {
                    let why = reached ? "Bunny's service no longer lists this request." : "Bunny's service does not answer. When it is back, you find this request under Tasks."
                    return finish(message.meta, instead: why, under: why)
                }
                missingSince = missingSince ?? now
                continue
            }
            missingSince = nil
            if show(live) { return }
        }
        // The owner left this chat. What the app has heard since the last look still belongs to it.
        if let live = listedTask(taskId), show(live) { return }
        finish(message.meta, instead: Self.seeTasks, under: stoppingChatTaskId == taskId
            ? "Stop was pressed before this answer was finished. How it ended is under Tasks."
            : "This answer was not finished yet. It goes on under Tasks.")
    }

    func stopTask(_ id: String, reason: String = "user_stop", operationId: String? = nil) async -> CommandResult {
        await sendCommand("stop", data: ["id": id, "reason": reason], operationId: operationId)
    }

    func stopActive() async {
        if let st = chatStreamTask {
            st.cancel()
            chatStreamTask = nil
            return // The answer being written is what Stop is for; an unrelated mission keeps running.
        }
        if let id = activeChatTaskId {
            // The chat goes on following the task: how it ended, and with which text, only the Host knows.
            guard stoppingChatTaskId != id else { return }
            stoppingChatTaskId = id
            let res = await stopTask(id)
            await refreshState()
            // Keep stoppingChatTaskId set until followAnswer finishes if Stop succeeded or the task already ended,
            // so a quick second click does not send a duplicate stop command.
            if !res.ok && !hasEnded(id) {
                if stoppingChatTaskId == id { stoppingChatTaskId = nil }
                showToast("It could not be stopped: \(res.error ?? "Bunny did not say why.")")
            }
            return
        }
        if chatSending {
            // Stop was pressed while submit is still in flight; never stop an unrelated mission.
            stopPendingBeforeTaskId = true
            return
        }
        let running = stoppableItems
        guard let item = running.first else {
            activeChatTaskId = nil
            return
        }
        if running.count > 1 {
            showToast("\(running.count) things are running. Stop the right one in the Missions or Tasks list.")
            return
        }
        let res: CommandResult
        switch item.kind {
        case "mission": res = await sendCommand("mission.stop", data: ["id": item.id])
        case "ptask": res = await sendCommand("ptask.cancel", data: ["id": item.id])
        default: res = await stopTask(item.id)
        }
        if res.ok {
            showToast("Stopped: \(item.title.prefix(60))")
            activeChatTaskId = nil
        } else {
            showToast("It could not be stopped: \(res.error ?? "Bunny did not say why.")", seconds: 10)
        }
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
        // One decision at a time: a double click must not reach the next request or send the same one twice.
        guard decidingApproval == nil else { return }
        decidingApproval = item.key
        defer { decidingApproval = nil }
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
                : await stopTask(item.targetId, reason: "denied")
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

        approvalProblem = res.ok ? nil : (item.key, "\(approve ? "Not started" : "Not denied"): \(res.error ?? "Bunny did not say why.")")
        let verb = approve ? "APPROVED" : "DENIED"
        let receipt = "[\(timeString())] \(verb) \(item.title): \(item.subtitle.prefix(60)) · op \(res.operationId.prefix(8)) · \(res.ok ? "ok" : (res.error ?? "failed"))"
        approvalReceipts.insert(receipt, at: 0)
        if approvalReceipts.count > 20 { approvalReceipts = Array(approvalReceipts.prefix(20)) }
        await refreshState()
    }

    /// Runs the failed step again. When the approval has run out the Host makes a new plan instead, which waits under Approvals.
    func tryAgain(mission id: String) async {
        if await changeMission(id, "mission.retry", ["id": id, "orPlan": true], problem: "Not started"), missions.contains(where: { jsonStr($0, "id") == id && jsonStr($0, "state") == "waiting_for_approval" }) {
            showToast("It needs a new plan. Bunny made one for the whole mission; it runs once you approve it.")
        }
    }
    func stopMission(_ id: String) async { _ = await changeMission(id, "mission.stop", ["id": id], problem: "Not stopped") }
    /// It is over as soon as the mission is in another state than when the button was pressed.
    func missionProblem(of mission: [String: Any]) -> String? {
        missionProblem.flatMap { jsonStr($0.mission, "id") == jsonStr(mission, "id") && jsonStr($0.mission, "state") == jsonStr(mission, "state") ? $0.text : nil }
    }
    private func changeMission(_ id: String, _ action: String, _ data: [String: Any], problem: String) async -> Bool {
        guard missionBusy == nil, let mission = missions.first(where: { jsonStr($0, "id") == id }) else { return false }
        missionBusy = id
        defer { missionBusy = nil }
        let res = await sendCommand(action, data: data)
        missionProblem = res.ok ? nil : (mission, "\(problem): \(res.error ?? "Bunny did not say why.")")
        await refreshState()
        return res.ok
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
