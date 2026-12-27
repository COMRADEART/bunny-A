#!/usr/bin/env bash
# The companion's checks are a program of their own, so that they need no Xcode: `swift test` does not find them.
set -euo pipefail
cd "$(dirname "$0")"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
swiftc -parse-as-library -module-cache-path "$OUT/cache" $(find Sources/BunnyCompanionCore -name '*.swift') Tests/BunnyCompanionTests.swift -o "$OUT/tests"
"$OUT/tests"
