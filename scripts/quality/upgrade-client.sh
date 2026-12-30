#!/usr/bin/env bash
set -euo pipefail
src="$1/native/macos/BunnyA"
probe="$(cd "$(dirname "$0")/../.." && pwd)/native/macos/UITests/Upgrade.swift"
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT
sed '/^@main/,$d' "$src/BunnyAApp.swift" > "$temp/Delegate.swift"
files=()
for f in "$src"/*.swift; do
  if [[ "$f" != */BunnyAApp.swift ]]; then files+=("$f"); fi
done
swiftc -j 4 -parse-as-library -module-cache-path "$temp/modules" "${files[@]}" "$temp/Delegate.swift" "$probe" -o "$2"
