import Foundation

/// Strict extraction of the single `bunny_device` HttpOnly + Secure cookie returned by `POST api/bunny-pair`.
/// Parity with android/app/src/main/java/com/routeragent/jev/NativeCookiePolicy.java.
public enum CookiePolicyError: Error, LocalizedError, Equatable {
    case missingCookie
    case insecureCookie
    case duplicateCookie

    public var errorDescription: String? {
        switch self {
        case .missingCookie: return "Pairing response did not include a device credential cookie."
        case .insecureCookie: return "Device credential cookie must carry both Secure and HttpOnly attributes."
        case .duplicateCookie: return "Pairing response carried multiple device cookies."
        }
    }
}

public enum CookiePolicy {
    public static func extractDeviceToken(fromSetCookieHeaders headers: [String]) throws -> String {
        var found: String? = nil
        for raw in headers {
            let parts = raw.split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) }
            guard let first = parts.first else { continue }
            let kv = first.split(separator: "=", maxSplits: 1)
            guard kv.count == 2, kv[0].trimmingCharacters(in: .whitespaces) == "bunny_device" else { continue }
            let token = String(kv[1]).trimmingCharacters(in: .whitespaces)
            guard !token.isEmpty else { throw CookiePolicyError.missingCookie }

            let attrs = Set(parts.dropFirst().map { $0.lowercased() })
            guard attrs.contains("secure") && attrs.contains("httponly") else {
                throw CookiePolicyError.insecureCookie
            }
            if found != nil { throw CookiePolicyError.duplicateCookie }
            found = token
        }
        guard let result = found else { throw CookiePolicyError.missingCookie }
        return result
    }
}

/// Monotonic polling policy with bounded backoff.
/// Parity with android/app/src/main/java/com/routeragent/jev/PollPolicy.java.
public final class PollPolicy {
    public static let chatMs: Int64 = 1500
    public static let tasksMs: Int64 = 5000
    public static let otherMs: Int64 = 10_000
    public static let maxBackoffMs: Int64 = 60_000
    public static let maxNetworkRetryMs: Int64 = 5000

    private var issued: Int = 0
    private var applied: Int = 0

    public init() {}

    public static func interval(chatPending: Bool, tasksTab: Bool) -> Int64 {
        return chatPending ? chatMs : (tasksTab ? tasksMs : otherMs)
    }

    public static func backoff(consecutiveFailures: Int, retryAfterMs: Int64) -> Int64 {
        if retryAfterMs > 0 { return min(maxBackoffMs, retryAfterMs) }
        let exp = max(1, min(consecutiveFailures, 6))
        return min(maxNetworkRetryMs, Int64(1000) << exp)
    }

    public func issue() -> Int {
        issued += 1
        return issued
    }

    public func accept(_ generation: Int) -> Bool {
        if generation < applied { return false }
        applied = generation
        return true
    }
}

public enum SseSignal: Equatable {
    case ready
    case heartbeat
    case invalidate
}

/// Stateful line-by-line Server-Sent Events parser for `/api/bunny-events`.
public struct SseFrameParser {
    private var eventName: String = ""
    private var hasData: Bool = false
    private var pending: [UInt8] = []

    public init() {}

    /// Feed the raw stream. `AsyncBytes.lines` cannot be used: it leaves out empty lines, and an empty line ends a frame.
    public mutating func feed(byte: UInt8) -> SseSignal? {
        guard byte == 0x0A else {
            // Only the start of a line matters here, so a very long one is not kept.
            if pending.count < 4096 || byte == 0x0D { pending.append(byte) }
            return nil
        }
        defer { pending.removeAll(keepingCapacity: true) }
        return feed(line: String(decoding: pending, as: UTF8.self))
    }

    public mutating func feed(line rawLine: String) -> SseSignal? {
        let line = rawLine.hasSuffix("\r") ? String(rawLine.dropLast()) : rawLine
        if line.isEmpty {
            defer {
                eventName = ""
                hasData = false
            }
            if eventName == "ready" { return .ready }
            if eventName == "hb" { return .heartbeat }
            if hasData { return .invalidate }
            return nil
        }
        if line.hasPrefix(":") { return nil }
        if line.hasPrefix("event:") {
            eventName = line.dropFirst("event:".count).trimmingCharacters(in: .whitespaces).lowercased()
        } else if line.hasPrefix("data:") {
            hasData = true
        }
        return nil
    }
}
