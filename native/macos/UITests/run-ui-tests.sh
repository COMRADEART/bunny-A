#!/bin/bash
# Run from a logged-in macOS desktop. Render in a temporary client with Host access disabled.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
echo "UI test output: $work"
cd "$work"
export BUNNY_CONFIG_DIRECTORY="$work/config"
mkdir -p characters
cp "$here"/../../../public/bunny-a/characters/*.png characters/
cp "$here"/../BunnyA/*.swift .
cp "$here"/Test.swift .
cp "$here"/../../../src/lib/bunny-host/work-lifecycle.fixture.json .
cp "$here"/../../../src/lib/bunny-host/literal-text.fixture.json .
# Only instrument disposable source copies. Do not start polling, monitors or visible windows.
grep -q 'func readCredentials() -> HostCredentials? {' HostClient.swift
sed -i '' '/func readCredentials() -> HostCredentials? {/a\
        return nil
' HostClient.swift
sed -i '' 's/private func redockNotch/func redockNotch/; /^@main/,$d; /store.start()/d; /liveSkydive.installSafetyMonitors()/d; /notchPanel.orderFrontRegardless()/d; /        showMainWindow()$/d' BunnyAApp.swift
swiftc -j 6 -parse-as-library -module-cache-path "$work/modcache" *.swift -o test
./test
