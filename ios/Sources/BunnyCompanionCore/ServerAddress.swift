import Foundation
import Darwin

/// Remote HTTPS origins only — never embeds credentials, paths, queries, fragments, or loopback/phone addresses.
/// Parity with android/app/src/main/java/com/routeragent/jev/ServerAddress.java.
public enum ServerAddressError: Error, LocalizedError, Equatable {
    case invalidSyntax(String)
    case loopbackDisallowed(String)

    public var errorDescription: String? {
        switch self {
        case .invalidSyntax(let msg), .loopbackDisallowed(let msg): return msg
        }
    }
}

public enum ServerAddress {
    public static func normalize(_ input: String) throws -> String {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let comps = URLComponents(string: trimmed),
              let scheme = comps.scheme?.lowercased(), scheme == "https",
              var host = comps.host?.lowercased(), !host.isEmpty,
              comps.user == nil, comps.password == nil,
              comps.query == nil, comps.fragment == nil,
              (comps.path.isEmpty || comps.path == "/") else {
            throw ServerAddressError.invalidSyntax("Enter only the HTTPS address, without a path, password or query.")
        }
        if let p = comps.port, (p <= 0 || p > 65535) {
            throw ServerAddressError.invalidSyntax("Enter only the HTTPS address, without a path, password or query.")
        }

        // Reject bare numeric/hex IP spellings unless strict dotted quad IPv4
        let bareNumericRegex = try! NSRegularExpression(pattern: "^(0x[0-9a-f]+|[0-9]+)([.](0x[0-9a-f]+|[0-9]+))*$")
        let dottedQuadRegex = try! NSRegularExpression(pattern: "^[0-9]{1,3}([.][0-9]{1,3}){3}$")
        let hostRange = NSRange(host.startIndex..<host.endIndex, in: host)
        if bareNumericRegex.firstMatch(in: host, range: hostRange) != nil &&
            dottedQuadRegex.firstMatch(in: host, range: hostRange) == nil {
            throw ServerAddressError.invalidSyntax("Enter a valid HTTPS address.")
        }

        var isLoopback = (host == "localhost" || host.hasSuffix(".localhost") || host.hasPrefix("127.") || host == "0.0.0.0")

        // Check IPv6 literal (URLComponents strips brackets in .host on modern Apple OSes)
        let bareIPv6 = host.hasPrefix("[") && host.hasSuffix("]")
            ? String(host.dropFirst().dropLast())
            : host
        if bareIPv6.contains(":") {
            var addr6 = in6_addr()
            if inet_pton(AF_INET6, bareIPv6, &addr6) == 1 {
                let bytes = withUnsafeBytes(of: addr6) { Array($0) }
                let allZero = bytes.allSatisfy { $0 == 0 }
                let isV6Loopback = bytes.prefix(15).allSatisfy { $0 == 0 } && bytes[15] == 1
                let isV4Mapped = bytes.prefix(10).allSatisfy { $0 == 0 } && bytes[10] == 0xff && bytes[11] == 0xff
                if allZero || isV6Loopback {
                    isLoopback = true
                } else if isV4Mapped {
                    let v4 = "\(bytes[12]).\(bytes[13]).\(bytes[14]).\(bytes[15])"
                    host = v4
                    isLoopback = (bytes[12] == 127 || (bytes[12] == 0 && bytes[13] == 0 && bytes[14] == 0 && bytes[15] == 0))
                }
            } else {
                throw ServerAddressError.invalidSyntax("Enter a valid HTTPS address.")
            }
        }

        if isLoopback {
            throw ServerAddressError.loopbackDisallowed("Use your computer's remote HTTPS address. Localhost refers to this device.")
        }

        var out = URLComponents()
        out.scheme = "https"
        out.host = host
        if let p = comps.port, p != 443 { out.port = p }
        out.path = "/"
        guard let result = out.string else {
            throw ServerAddressError.invalidSyntax("Enter a valid HTTPS address.")
        }
        return result
    }

    public static func sameOrigin(_ left: String, _ right: String) -> Bool {
        guard let a = URLComponents(string: left), let b = URLComponents(string: right),
              a.scheme?.lowercased() == "https", b.scheme?.lowercased() == "https",
              let ah = a.host?.lowercased(), let bh = b.host?.lowercased(), ah == bh else {
            return false
        }
        let ap = a.port ?? 443
        let bp = b.port ?? 443
        return ap == bp
    }
}

public struct ParsedPairingInvite: Equatable {
    public let origin: String
    public let code: String

    public init(origin: String, code: String) {
        self.origin = origin
        self.code = code
    }
}

/// Fragment-only pairing invite parser. Never accepts `?code=` or `?pair=` query parameters.
public enum PairingInvite {
    public static func isValidCode(_ code: String) -> Bool {
        let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 8 && trimmed.count <= 100 else { return false }
        return trimmed.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil
    }

    private static func fragmentMap(_ fragment: String?) -> [String: String] {
        guard let fragment = fragment, !fragment.isEmpty else { return [:] }
        var map: [String: String] = [:]
        for part in fragment.split(separator: "&") {
            let kv = part.split(separator: "=", maxSplits: 1)
            guard kv.count == 2 else { continue }
            let key = String(kv[0]).lowercased()
            let val = String(kv[1]).removingPercentEncoding ?? String(kv[1])
            map[key] = val
        }
        return map
    }

    public static func parse(_ raw: String) -> ParsedPairingInvite? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        // Multi-line pasted invite ("Address: ..." + "Code: ..." or "Link: ...")
        if trimmed.contains("\n") {
            var foundOrigin: String?
            var foundCode: String?
            for rawLine in trimmed.components(separatedBy: .newlines) {
                let line = rawLine.trimmingCharacters(in: .whitespaces)
                let lower = line.lowercased()
                if lower.hasPrefix("address:") {
                    let cand = String(line.dropFirst("address:".count)).trimmingCharacters(in: .whitespaces)
                    if let norm = try? ServerAddress.normalize(cand) { foundOrigin = norm }
                } else if lower.hasPrefix("code:") {
                    let cand = String(line.dropFirst("code:".count)).trimmingCharacters(in: .whitespaces)
                    if isValidCode(cand) { foundCode = cand }
                } else if lower.hasPrefix("link:") {
                    let cand = String(line.dropFirst("link:".count)).trimmingCharacters(in: .whitespaces)
                    if let parsed = parse(cand) {
                        if foundOrigin == nil { foundOrigin = parsed.origin }
                        if foundCode == nil { foundCode = parsed.code }
                    }
                }
            }
            guard let origin = foundOrigin, let code = foundCode else { return nil }
            return ParsedPairingInvite(origin: origin, code: code)
        }

        guard let comps = URLComponents(string: trimmed),
              let scheme = comps.scheme?.lowercased() else {
            return nil
        }
        // Reject codes leaked in query strings.
        if let qItems = comps.queryItems, qItems.contains(where: { ["code", "pair"].contains($0.name.lowercased()) }) {
            return nil
        }
        let frag = fragmentMap(comps.fragment)

        if scheme == "bunnya" {
            guard comps.host?.lowercased() == "pair",
                  let rawOrigin = frag["origin"],
                  let rawCode = (frag["code"] ?? frag["pair"])?.trimmingCharacters(in: .whitespacesAndNewlines),
                  let origin = try? ServerAddress.normalize(rawOrigin),
                  isValidCode(rawCode) else {
                return nil
            }
            return ParsedPairingInvite(origin: origin, code: rawCode)
        }

        if scheme == "https" {
            guard let rawCode = (frag["pair"] ?? frag["code"])?.trimmingCharacters(in: .whitespacesAndNewlines),
                  isValidCode(rawCode) else {
                return nil
            }
            let baseOrigin: String
            if let fragOrigin = frag["origin"], !fragOrigin.isEmpty {
                baseOrigin = fragOrigin
            } else if let host = comps.host {
                var o = URLComponents()
                o.scheme = "https"
                o.host = host
                o.port = comps.port
                baseOrigin = o.string ?? ""
            } else {
                return nil
            }
            guard let origin = try? ServerAddress.normalize(baseOrigin) else { return nil }
            return ParsedPairingInvite(origin: origin, code: rawCode)
        }

        return nil
    }
}
