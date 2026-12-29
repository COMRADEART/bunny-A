import Foundation

/// Conservative failure classification & command exchange semantics.
/// Parity with android/app/src/main/java/com/routeragent/jev/HostExchange.java.
public enum HostFailureKind: Int, Equatable {
    case network = 1
    case auth = 2
    case identity = 3
    case rateLimited = 4
    case refused = 5
    case unavailable = 6
    case protocolError = 7
    case outcomeUnknown = 8
    case failed = 9
}

public struct HostFailure: Error, LocalizedError, Equatable {
    public static let unconfirmedMessage = "Connection interrupted. Bunny A cannot confirm whether this operation completed. It was not automatically retried. Review the current task and Host state before taking another action."
    public static let partlyAppliedMessage = "The operation failed on the workstation and may have partly taken effect. It was not automatically retried. Review the current task and Host state before taking another action."

    public let kind: HostFailureKind
    public let message: String
    public let code: String?
    public let retryAfterMs: Int64
    public let operationId: String?

    public var errorDescription: String? { message }

    public init(kind: HostFailureKind, message: String, code: String? = nil, retryAfterMs: Int64 = 0, operationId: String? = nil) {
        self.kind = kind
        self.message = message
        self.code = code
        self.retryAfterMs = retryAfterMs
        self.operationId = operationId
    }

    public static func unknown(operationId: String?) -> HostFailure {
        HostFailure(kind: .outcomeUnknown, message: unconfirmedMessage, code: nil, retryAfterMs: 0, operationId: operationId)
    }

    public static func classifyRefusal(status: Int, code: String?, message: String?, retryAfterMs: Int64, operationId: String?) -> HostFailure {
        let isCommand = (operationId != nil)
        if status == 401 {
            return HostFailure(kind: .auth, message: "This device's access ended (revoked, expired or replaced). Pair it again from your workstation.", code: code, retryAfterMs: 0)
        }
        if status == 429 {
            return HostFailure(kind: .rateLimited, message: "The workstation asked this device to slow down.", code: code, retryAfterMs: max(1000, retryAfterMs))
        }
        if code == "HOST_IDENTITY_CHANGED" {
            return HostFailure(kind: .identity, message: "A different workstation answered. Nothing was changed; pair again if this is expected.", code: code, retryAfterMs: 0)
        }
        if isCommand && (code == "FAILED" || code == "HOST_UNAVAILABLE") {
            return HostFailure(kind: .failed, message: partlyAppliedMessage, code: code, retryAfterMs: 0, operationId: operationId)
        }
        if isCommand && code == "OUTCOME_UNKNOWN" {
            return unknown(operationId: operationId)
        }
        if isCommand && code == "OPERATION_IN_PROGRESS" {
            return HostFailure(kind: .outcomeUnknown, message: unconfirmedMessage + " The workstation reports it may still be executing.", code: code, retryAfterMs: 0, operationId: operationId)
        }
        if isCommand && code == nil && status >= 500 {
            return unknown(operationId: operationId)
        }
        if status == 503 {
            return HostFailure(kind: .unavailable, message: "The workstation Host is not available right now.", code: code, retryAfterMs: 0)
        }
        let msg = (message?.isEmpty == false) ? message! : "The workstation refused this request (HTTP \(status))."
        return HostFailure(kind: .refused, message: msg, code: code, retryAfterMs: 0, operationId: operationId)
    }
}

/// Conservative chat-turn state machine that never duplicates unconfirmed sends.
/// Parity with android/app/src/main/java/com/routeragent/jev/ChatTurn.java.
public enum ChatTurnState: String, Equatable {
    case sending
    case outcomeUnknown
    case following
    case completed
    case refused
    case failed
    case notSent
}

public struct ChatTurnRecord: Identifiable, Equatable {
    /// The Host does not send model output to paired devices, so "Completed" alone would look like a lost answer.
    public static let noOutput = "Completed on the workstation. No answer text reached this phone: the Host does not send model output to paired devices. Read the answer on your workstation."

    public let id: String          // operationId chosen before send
    public let prompt: String
    public let hostId: String
    public let epoch: String
    public var state: ChatTurnState
    public var taskId: String?
    public var answer: String?
    public var model: String?
    public var detail: String
    public var acknowledgedUnknown: Bool = false

    public init(id: String, prompt: String, hostId: String, epoch: String) {
        self.id = id
        self.prompt = prompt
        self.hostId = hostId
        self.epoch = epoch
        self.state = .sending
        self.detail = "Sending…"
    }

    public var blocksNewSend: Bool {
        if state == .sending { return true }
        if state == .outcomeUnknown && !acknowledgedUnknown { return true }
        return false
    }

    public mutating func applyFailure(_ failure: HostFailure) {
        guard state == .sending else { return }
        switch failure.kind {
        case .network, .unavailable:
            state = .notSent
            detail = failure.message
        case .refused, .auth, .rateLimited, .identity, .protocolError:
            state = .refused
            detail = failure.message
        case .failed:
            state = .failed
            detail = failure.message
        case .outcomeUnknown:
            state = .outcomeUnknown
            detail = failure.message
        }
    }

    public mutating func applyReconciliation(opId: String, opHostId: String, opEpoch: String, opState: String, taskId: String?, error: String?) {
        guard state == .outcomeUnknown else { return }
        guard opId == id, opHostId == hostId, opEpoch == epoch else {
            detail = "Workstation restarted or answered for a different epoch; outcome remains unknown."
            return
        }
        switch opState {
        case "applied":
            if let tid = taskId, !tid.isEmpty {
                self.taskId = tid
                self.state = .following
                self.detail = "Confirmed on workstation; following task…"
            } else {
                self.state = .completed
                self.detail = "Confirmed on workstation."
            }
        case "refused":
            self.state = .refused
            self.detail = error ?? "Workstation refused the request."
        case "failed":
            self.state = .failed
            self.detail = HostFailure.partlyAppliedMessage
        case "in_progress":
            self.detail = "Workstation reports this operation is still in progress."
        default:
            self.detail = HostFailure.unconfirmedMessage
        }
    }

    public mutating func acknowledgeUnknown() {
        if state == .outcomeUnknown { acknowledgedUnknown = true }
    }
}
