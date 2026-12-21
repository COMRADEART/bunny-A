#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IOS_DIR="$ROOT/ios"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "==> 1. Verifying zero WebKit / WKWebView / SFSafariViewController references in ios/Sources..."
if grep -rnE "import[[:space:]]+WebKit|WKWebView|SFSafariViewController" "$IOS_DIR/Sources"; then
  echo "ERROR: iOS companion must remain 100% native with zero WebView/WebKit references!" >&2
  exit 1
fi
echo "   PASS: Zero WebKit/WebView references"

echo "==> 2. Verifying strict ATS HTTPS-only Info.plist..."
if grep -q "<key>NSAllowsArbitraryLoads</key>" "$IOS_DIR/Info.plist" && grep -A1 "<key>NSAllowsArbitraryLoads</key>" "$IOS_DIR/Info.plist" | grep -q "<false/>"; then
  echo "   PASS: NSAllowsArbitraryLoads = false"
else
  echo "ERROR: Info.plist must explicitly disable arbitrary cleartext loads!" >&2
  exit 1
fi

echo "==> 3. Compiling and running BunnyCompanionCore Swift test suite..."
swiftc -O \
  -module-cache-path "$TMP_DIR/modcache" \
  -framework Foundation \
  -framework Security \
  "$IOS_DIR/Sources/BunnyCompanionCore/ServerAddress.swift" \
  "$IOS_DIR/Sources/BunnyCompanionCore/CookieAndPollPolicy.swift" \
  "$IOS_DIR/Sources/BunnyCompanionCore/HostExchangeAndChatTurn.swift" \
  "$IOS_DIR/Sources/BunnyCompanionCore/KeychainAndClient.swift" \
  "$IOS_DIR/Tests/BunnyCompanionTests.swift" \
  -o "$TMP_DIR/bunny-ios-tests"

"$TMP_DIR/bunny-ios-tests"

if command -v xcodebuild >/dev/null 2>&1 && xcode-select -p 2>/dev/null | grep -q "Xcode.app"; then
  echo "==> 4. Xcode detected — building iOS Simulator target..."
  xcodebuild -project "$IOS_DIR/BunnyACompanion.xcodeproj" \
    -scheme BunnyACompanion \
    -sdk iphonesimulator \
    -destination "generic/platform=iOS Simulator" \
    CODE_SIGNING_ALLOWED=NO \
    build
else
  echo "==> 4. Xcode.app not installed (Command Line Tools only) — iOS Simulator build skipped; open ios/BunnyACompanion.xcodeproj in Xcode to run on iPhone/iPad."
fi
