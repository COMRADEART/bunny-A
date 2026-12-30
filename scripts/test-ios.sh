#!/usr/bin/env bash
set -euo pipefail

if [[ $# -gt 1 || ( $# -eq 1 && "$1" != "--require-app" ) ]]; then
  echo "Usage: $0 [--require-app]" >&2
  exit 2
fi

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

echo "==> 2. Verifying ATS, app sources and project membership..."
plutil -lint "$IOS_DIR/Info.plist" "$IOS_DIR/BunnyACompanion.xcodeproj/project.pbxproj"
python3 "$ROOT/scripts/quality/ios_project.py" "$IOS_DIR"
swiftc -frontend -parse "$IOS_DIR"/Sources/BunnyACompanionApp/*.swift "$IOS_DIR"/Sources/BunnyCompanionCore/*.swift
echo "PASS Swift source syntax (no linking or SDK validation)"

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

if xcrun --sdk iphonesimulator --show-sdk-path >/dev/null 2>&1 && xcrun --find xcodebuild >/dev/null 2>&1; then
  echo "==> 4. Xcode detected — building iOS Simulator target..."
  xcodebuild -project "$IOS_DIR/BunnyACompanion.xcodeproj" \
    -scheme BunnyACompanion \
    -sdk iphonesimulator \
    -destination "generic/platform=iOS Simulator" \
    -derivedDataPath "$TMP_DIR/DerivedData" \
    CODE_SIGNING_ALLOWED=NO \
    build
else
  echo "BLOCKED iOS app build requires Xcode and the iPhone Simulator SDK." >&2
  if [[ "${1:-}" == "--require-app" ]]; then exit 3; fi
fi
