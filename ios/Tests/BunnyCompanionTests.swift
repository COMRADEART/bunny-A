import Foundation
#if canImport(BunnyCompanionCore)
import BunnyCompanionCore
#endif

private final class MemoryStore: SessionStoreProtocol {
    var current: PairedSession?
    func load() -> PairedSession? { current }
    func save(_ session: PairedSession) throws { current = session }
    func erase() throws { current = nil }
}

@main
enum BunnyCompanionTestRunner {
    static var passed = 0

    static func check(_ cond: Bool, _ msg: String) {
        if !cond {
            fputs("FAIL: \(msg)\n", stderr)
            exit(1)
        }
        passed += 1
    }

    static func main() {
        // 1. ServerAddress strict HTTPS & anti-loopback policy (parity with ServerAddressTest.java)
        do {
            check(try ServerAddress.normalize("https://bunny.example.com") == "https://bunny.example.com/", "basic https normalize")
            check(try ServerAddress.normalize("HTTPS://BUNNY.EXAMPLE.COM:443/") == "https://bunny.example.com/", "default 443 stripped")
            check(try ServerAddress.normalize("https://bunny.example.com:8443") == "https://bunny.example.com:8443/", "custom port kept")
            check(try ServerAddress.normalize("https://192.168.1.50:8443") == "https://192.168.1.50:8443/", "dotted IPv4 accepted")
            check(ServerAddress.sameOrigin("https://bunny.example.com/", "https://BUNNY.EXAMPLE.COM:443/api/bunny-pair"), "sameOrigin default port")
            check(!ServerAddress.sameOrigin("https://bunny.example.com/", "https://bunny.example.com:8443/"), "sameOrigin rejects port change")

            let bad = [
                "http://bunny.example.com",
                "https://localhost",
                "https://sub.localhost",
                "https://127.0.0.1",
                "https://0.0.0.0",
                "https://[::1]",
                "https://[::]",
                "https://[::ffff:127.0.0.1]",
                "https://2130706433",
                "https://0x7f.0.0.1",
                "https://user:pass@bunny.example.com",
                "https://bunny.example.com/path",
                "https://bunny.example.com/?token=123",
                "https://bunny.example.com/#frag",
                "",
            ]
            for url in bad {
                var threw = false
                do { _ = try ServerAddress.normalize(url) } catch { threw = true }
                check(threw, "ServerAddress must reject: \(url)")
            }
        } catch {
            fputs("FAIL: unexpected ServerAddress throw: \(error)\n", stderr)
            exit(1)
        }

        // 2. CookiePolicy strict HttpOnly + Secure extraction (parity with NativeCookiePolicyTest.java)
        do {
            let tok = try CookiePolicy.extractDeviceToken(fromSetCookieHeaders: [
                "bunny_device=abc123token; Path=/; HttpOnly; Secure; SameSite=Strict"
            ])
            check(tok == "abc123token", "extracts valid secure httponly token")

            for badHeader in [
                ["bunny_device=abc123; HttpOnly"],
                ["bunny_device=abc123; Secure"],
                ["other=xyz; HttpOnly; Secure"],
                ["bunny_device=; HttpOnly; Secure"],
                ["bunny_device=a; HttpOnly; Secure", "bunny_device=b; HttpOnly; Secure"],
            ] {
                var threw = false
                do { _ = try CookiePolicy.extractDeviceToken(fromSetCookieHeaders: badHeader) } catch { threw = true }
                check(threw, "CookiePolicy must reject: \(badHeader)")
            }
        } catch {
            fputs("FAIL: unexpected CookiePolicy throw: \(error)\n", stderr)
            exit(1)
        }

        // 3. PollPolicy intervals, backoff, and monotonic generation guard (parity with PollPolicyTest.java)
        do {
            check(PollPolicy.interval(chatPending: true, tasksTab: false) == 1500, "chat interval 1500ms")
            check(PollPolicy.interval(chatPending: false, tasksTab: true) == 5000, "tasks interval 5000ms")
            check(PollPolicy.interval(chatPending: false, tasksTab: false) == 10_000, "other interval 10000ms")
            check(PollPolicy.backoff(consecutiveFailures: 1, retryAfterMs: 0) == 2000, "backoff 1 -> 2s")
            check(PollPolicy.backoff(consecutiveFailures: 2, retryAfterMs: 0) == 4000, "backoff 2 -> 4s")
            check(PollPolicy.backoff(consecutiveFailures: 3, retryAfterMs: 0) == 5000, "backoff 3 capped at 5s")
            check(PollPolicy.backoff(consecutiveFailures: 1, retryAfterMs: 120_000) == 60_000, "Retry-After capped at 60s")

            let p = PollPolicy()
            let g1 = p.issue()
            let g2 = p.issue()
            check(p.accept(g2), "accepts newer generation")
            check(!p.accept(g1), "drops older out-of-order response")
        }

        // 4. HostFailure classification (parity with HostExchangeTest.java)
        do {
            let f401 = HostFailure.classifyRefusal(status: 401, code: nil, message: nil, retryAfterMs: 0, operationId: "op1")
            check(f401.kind == .auth, "401 -> auth")
            let f429 = HostFailure.classifyRefusal(status: 429, code: nil, message: nil, retryAfterMs: 7500, operationId: "op1")
            check(f429.kind == .rateLimited && f429.retryAfterMs == 7500, "429 preserves retryAfterMs")
            let fId = HostFailure.classifyRefusal(status: 409, code: "HOST_IDENTITY_CHANGED", message: nil, retryAfterMs: 0, operationId: "op1")
            check(fId.kind == .identity, "HOST_IDENTITY_CHANGED -> identity")
            let f500 = HostFailure.classifyRefusal(status: 500, code: nil, message: nil, retryAfterMs: 0, operationId: "op1")
            check(f500.kind == .outcomeUnknown && f500.operationId == "op1", "500 command -> outcomeUnknown keeping opId")
            let fInProg = HostFailure.classifyRefusal(status: 409, code: "OPERATION_IN_PROGRESS", message: nil, retryAfterMs: 0, operationId: "op1")
            check(fInProg.kind == .outcomeUnknown, "OPERATION_IN_PROGRESS -> outcomeUnknown")
            let fFailed = HostFailure.classifyRefusal(status: 500, code: "FAILED", message: nil, retryAfterMs: 0, operationId: "op1")
            check(fFailed.kind == .failed, "FAILED -> partly applied failure")
        }

        // 5. ChatTurn conservative state machine & epoch-pinned reconciliation (parity with ChatTurnTest.java)
        do {
            var turn = ChatTurnRecord(id: "op-123", prompt: "hello", hostId: "host-a", epoch: "ep-1")
            check(turn.blocksNewSend, "sending blocks duplicate sends")
            turn.applyFailure(HostFailure.unknown(operationId: "op-123"))
            check(turn.state == .outcomeUnknown && turn.blocksNewSend, "outcomeUnknown keeps send locked until reconciled or acknowledged")

            // Another epoch must NOT resolve the turn
            turn.applyReconciliation(opId: "op-123", opHostId: "host-a", opEpoch: "ep-2", opState: "applied", taskId: "t-99", error: nil)
            check(turn.state == .outcomeUnknown, "different epoch ignored")

            // Exact host + epoch + opId resolves cleanly into following
            turn.applyReconciliation(opId: "op-123", opHostId: "host-a", opEpoch: "ep-1", opState: "applied", taskId: "t-99", error: nil)
            check(turn.state == .following && turn.taskId == "t-99" && !turn.blocksNewSend, "matching epoch reconciles into following")

            // Explicit acknowledgement unlocks send while preserving unknown state
            var t2 = ChatTurnRecord(id: "op-456", prompt: "second", hostId: "host-a", epoch: "ep-1")
            t2.applyFailure(HostFailure.unknown(operationId: "op-456"))
            t2.acknowledgeUnknown()
            check(t2.state == .outcomeUnknown && !t2.blocksNewSend, "acknowledge unlocks Send while keeping outcomeUnknown truthful")
        }

        // 6. Session store round-trip & erasure contract
        do {
            let mem = MemoryStore()
            let s = PairedSession(origin: "https://bunny.example.com/", token: "secret-tok", hostId: "host-1")
            try mem.save(s)
            check(mem.load() == s, "session round-trip")
            try mem.erase()
            check(mem.load() == nil, "session erased cleanly")
        } catch {
            fputs("FAIL: store test error: \(error)\n", stderr)
            exit(1)
        }

        print("iOS BunnyCompanionCore tests: \(passed)/\(passed) checks passed!")
    }
}
