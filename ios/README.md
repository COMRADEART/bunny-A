# Bunny-A iOS / iPadOS Companion

Native SwiftUI companion app for iPhone and iPad (iOS 16+), matching the security posture and protocol contract of [android/](../android/README.md).

## Security & Protocol Parity

- **100% Native SwiftUI — Zero WebView:** No `WebKit`, `WKWebView`, or `SFSafariViewController` (verified by `scripts/test-ios.sh`).
- **HTTPS-Only + Strict Origin Pinning:** `ServerAddress` rejects `http://`, loopback/localhost (`127.x`, `0.0.0.0`, `[::1]`, `[::]`, hex/numeric IPs), userinfo, paths, queries, and redirects (`willPerformHTTPRedirection` refuses all redirects). `Info.plist` enforces `NSAllowsArbitraryLoads = false`.
- **Apple Keychain Credentials:** Paired `bunny_device` token + `hostId` are stored with `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` (never synced to iCloud Keychain) and erased immediately on self-revocation (`DELETE api/bunny-pair`).
- **Conservative Command Semantics:** `ChatTurnRecord` & `HostFailure` lock duplicate sends when an outcome is unknown and reconcile only against matching `(operationId, hostId, epoch)` receipts.
- **App-Switcher Privacy Curtain:** Hides pairing/session views automatically whenever `scenePhase != .active`.

## Test & Run

```bash
# Run Swift security & protocol test suite right now (works with Command Line Tools alone)
./scripts/test-ios.sh

# Require an unsigned simulator build for app verification (exit 3 if SDK unavailable)
./scripts/test-ios.sh --require-app

# Open in Xcode to run on iPhone, iPad, or iOS Simulator
open ios/BunnyACompanion.xcodeproj
```
