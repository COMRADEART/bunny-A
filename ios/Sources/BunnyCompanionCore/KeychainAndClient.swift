import Foundation
import Security

public struct PairedSession: Codable, Equatable {
    public let origin: String
    public let token: String
    public let hostId: String

    public init(origin: String, token: String, hostId: String) {
        self.origin = origin
        self.token = token
        self.hostId = hostId
    }
}

public protocol SessionStoreProtocol {
    func load() -> PairedSession?
    func save(_ session: PairedSession) throws
    func erase() throws
}

/// Apple Keychain-backed session store (`WhenUnlockedThisDeviceOnly`, never synced to iCloud).
/// Parity with Android Keystore AES-GCM storage & verified erasure.
public final class KeychainSessionStore: SessionStoreProtocol {
    private let service: String
    private let account: String

    public init(service: String = "com.routeragent.jev.ios.session", account: String = "paired_workstation") {
        self.service = service
        self.account = account
    }

    public func load() -> PairedSession? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &out)
        guard status == errSecSuccess, let data = out as? Data else { return nil }
        return try? JSONDecoder().decode(PairedSession.self, from: data)
    }

    public func save(_ session: PairedSession) throws {
        try erase()
        let data = try JSONEncoder().encode(session)
        let attrs: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData as String: data,
        ]
        let status = SecItemAdd(attrs as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Keychain save failed (\(status))."])
        }
    }

    public func erase() throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status), userInfo: [NSLocalizedDescriptionKey: "Keychain erase failed (\(status))."])
        }
    }
}

/// Non-redirecting HTTPS-only companion client speaking `api/bunny-pair` & `api/bunny-native-v1-state`.
public final class CompanionClient: NSObject, URLSessionTaskDelegate {
    private lazy var session: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.timeoutIntervalForRequest = 15
        cfg.timeoutIntervalForResource = 30
        return URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    }()

    private lazy var streamSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.timeoutIntervalForRequest = 35
        cfg.timeoutIntervalForResource = 0
        return URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    }()

    // Refuse ALL HTTP redirects (exact parity with Android setInstanceFollowRedirects(false))
    public func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    private func makeRequest(origin: String, path: String, method: String, token: String?) throws -> URLRequest {
        let normalized = try ServerAddress.normalize(origin)
        guard let url = URL(string: normalized + path),
              ServerAddress.sameOrigin(normalized, url.absoluteString) else {
            throw HostFailure(kind: .identity, message: "Origin changed.")
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let originNoSlash = String(normalized.dropLast())
        req.setValue(originNoSlash, forHTTPHeaderField: "Origin")
        if let tok = token {
            req.setValue("bunny_device=\(tok)", forHTTPHeaderField: "Cookie")
        }
        return req
    }

    public func pair(origin: String, code: String, deviceName: String) async throws -> PairedSession {
        let normalized = try ServerAddress.normalize(origin)
        var req = try makeRequest(origin: normalized, path: "api/bunny-pair", method: "POST", token: nil)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: ["code": code, "name": deviceName])

        let (data, resp): (Data, URLResponse)
        do {
            (data, resp) = try await session.data(for: req)
        } catch let urlErr as URLError {
            if urlErr.code == .serverCertificateUntrusted || urlErr.code == .secureConnectionFailed {
                throw HostFailure(kind: .identity, message: "The workstation's HTTPS certificate was not trusted. Nothing was sent.")
            }
            throw HostFailure(kind: .network, message: "The workstation could not be reached. Nothing was sent.")
        }

        guard let http = resp as? HTTPURLResponse else {
            throw HostFailure(kind: .protocolError, message: "Invalid HTTP response.")
        }
        let bodyObj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        guard (200..<300).contains(http.statusCode) else {
            throw HostFailure.classifyRefusal(
                status: http.statusCode,
                code: bodyObj["code"] as? String,
                message: bodyObj["error"] as? String,
                retryAfterMs: Int64((bodyObj["retryAfterMs"] as? Int) ?? 5000),
                operationId: nil
            )
        }
        guard (bodyObj["paired"] as? Bool) == true,
              let hostId = bodyObj["hostId"] as? String, !hostId.isEmpty else {
            throw HostFailure(kind: .protocolError, message: "Pairing was not confirmed by the workstation.")
        }
        let setCookies = http.allHeaderFields.compactMap { (k, v) -> String? in
            guard let ks = k as? String, ks.lowercased() == "set-cookie", let vs = v as? String else { return nil }
            return vs
        }
        let token = try CookiePolicy.extractDeviceToken(fromSetCookieHeaders: setCookies)
        return PairedSession(origin: normalized, token: token, hostId: hostId)
    }

    public func fetchState(session paired: PairedSession) async throws -> [String: Any] {
        let req = try makeRequest(origin: paired.origin, path: "api/bunny-native-v1-state", method: "GET", token: paired.token)
        let (data, resp): (Data, URLResponse)
        do {
            (data, resp) = try await self.session.data(for: req)
        } catch let urlErr as URLError {
            if urlErr.code == .serverCertificateUntrusted || urlErr.code == .secureConnectionFailed {
                throw HostFailure(kind: .identity, message: "The workstation's HTTPS certificate was not trusted.")
            }
            throw HostFailure(kind: .network, message: "The workstation could not be reached.")
        }
        guard let http = resp as? HTTPURLResponse else {
            throw HostFailure(kind: .protocolError, message: "Unreadable response.")
        }
        let bodyObj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        guard (200..<300).contains(http.statusCode) else {
            throw HostFailure.classifyRefusal(
                status: http.statusCode,
                code: bodyObj["code"] as? String,
                message: bodyObj["error"] as? String,
                retryAfterMs: Int64((bodyObj["retryAfterMs"] as? Int) ?? 5000),
                operationId: nil
            )
        }
        guard (bodyObj["schema"] as? String) == "bunny.native.state.v1",
              let snapshot = bodyObj["snapshot"] as? [String: Any],
              let identity = snapshot["hostIdentity"] as? [String: Any],
              let returnedHostId = identity["hostId"] as? String else {
            throw HostFailure(kind: .protocolError, message: "Unsupported Host response.")
        }
        // Strict Host identity pinning
        guard returnedHostId == paired.hostId else {
            throw HostFailure(kind: .identity, message: "A different workstation answered. Pair again if this is expected.", code: "HOST_IDENTITY_CHANGED")
        }
        return snapshot
    }

    public func fetchStateTimed(session paired: PairedSession) async throws -> (snapshot: [String: Any], latencyMs: Int) {
        let start = Date()
        let snapshot = try await fetchState(session: paired)
        let ms = max(0, Int(Date().timeIntervalSince(start) * 1000.0))
        return (snapshot, ms)
    }

    public func openEventStream(
        session paired: PairedSession,
        after: Int64 = 0,
        onSignal: @escaping (SseSignal) -> Void
    ) async throws {
        var req = try makeRequest(
            origin: paired.origin,
            path: "api/bunny-events?after=\(max(0, after))",
            method: "GET",
            token: paired.token
        )
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        let (bytes, resp): (URLSession.AsyncBytes, URLResponse)
        do {
            (bytes, resp) = try await streamSession.bytes(for: req)
        } catch let urlErr as URLError {
            if urlErr.code == .serverCertificateUntrusted || urlErr.code == .secureConnectionFailed {
                throw HostFailure(kind: .identity, message: "The workstation's HTTPS certificate was not trusted.")
            }
            throw HostFailure(kind: .network, message: "Activity stream unavailable.")
        }
        guard let http = resp as? HTTPURLResponse else {
            throw HostFailure(kind: .protocolError, message: "Invalid stream response.")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw HostFailure.classifyRefusal(
                status: http.statusCode,
                code: nil,
                message: nil,
                retryAfterMs: 5000,
                operationId: nil
            )
        }
        var parser = SseFrameParser()
        for try await byte in bytes {
            if let signal = parser.feed(byte: byte) {
                onSignal(signal)
            }
        }
    }

    public func sendCommand(
        session paired: PairedSession,
        epoch: String,
        action: String,
        data payload: [String: Any],
        operationId: String
    ) async throws -> [String: Any] {
        var req = try makeRequest(origin: paired.origin, path: "api/bunny-native-v1-state", method: "POST", token: paired.token)
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var expect: [String: Any] = ["hostId": paired.hostId]
        if !epoch.isEmpty { expect["epoch"] = epoch }
        req.httpBody = try JSONSerialization.data(withJSONObject: [
            "action": action,
            "data": payload,
            "operationId": operationId,
            "expect": expect,
        ])

        let (data, resp): (Data, URLResponse)
        do {
            (data, resp) = try await self.session.data(for: req)
        } catch let urlErr as URLError {
            // Only connection-refused/DNS/TLS handshake proves nothing was sent; mid-flight drop is outcomeUnknown
            switch urlErr.code {
            case .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed, .notConnectedToInternet:
                throw HostFailure(kind: .network, message: "The workstation could not be reached. Nothing was sent.", operationId: operationId)
            case .serverCertificateUntrusted, .secureConnectionFailed:
                throw HostFailure(kind: .identity, message: "The workstation's HTTPS certificate was not trusted. Nothing was sent.", operationId: operationId)
            default:
                throw HostFailure.unknown(operationId: operationId)
            }
        }
        guard let http = resp as? HTTPURLResponse else {
            throw HostFailure.unknown(operationId: operationId)
        }
        let bodyObj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        guard (200..<300).contains(http.statusCode) else {
            throw HostFailure.classifyRefusal(
                status: http.statusCode,
                code: bodyObj?["code"] as? String,
                message: bodyObj?["error"] as? String,
                retryAfterMs: Int64((bodyObj?["retryAfterMs"] as? Int) ?? 5000),
                operationId: operationId
            )
        }
        guard let obj = bodyObj else {
            throw HostFailure.unknown(operationId: operationId)
        }
        return obj
    }

    public func revoke(session paired: PairedSession) async throws {
        let req = try makeRequest(origin: paired.origin, path: "api/bunny-pair", method: "DELETE", token: paired.token)
        let (data, resp): (Data, URLResponse)
        do {
            (data, resp) = try await self.session.data(for: req)
        } catch is URLError {
            throw HostFailure(kind: .network, message: "The workstation could not be reached.")
        }
        try Self.confirmRevocation(status: (resp as? HTTPURLResponse)?.statusCode ?? 0, body: data)
    }

    /// Returns only when the workstation confirmed the revocation. A credential it no longer accepts is an `.auth` failure:
    /// directly as 401, or from the workstation's page as `hostStatus` 401.
    public static func confirmRevocation(status: Int, body: Data) throws {
        let answer = (try? JSONSerialization.jsonObject(with: body) as? [String: Any]) ?? [:]
        if status == 401 || ((200..<300).contains(status) && (answer["hostStatus"] as? Int) == 401) {
            throw HostFailure.classifyRefusal(status: 401, code: nil, message: nil, retryAfterMs: 0, operationId: nil)
        }
        guard (200..<300).contains(status), (answer["signedOut"] as? Bool) == true, (answer["revoked"] as? Bool) == true else {
            throw HostFailure(kind: .protocolError, message: "Workstation did not confirm revocation.")
        }
    }
}
