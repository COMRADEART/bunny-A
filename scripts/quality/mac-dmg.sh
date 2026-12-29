#!/usr/bin/env bash
# Install a local DMG into a unique Applications directory without replacing the user's app.
set -euo pipefail
cd "$(dirname "$0")/../.."
image="${1:?provide an absolute path to the locally built DMG}"
[[ "$image" = /* && -f "$image" ]] || exit 2
expected=$(awk 'NR == 1 {print $1}' "$image.sha256")
test "$(shasum -a 256 "$image" | awk '{print $1}')" = "$expected"
echo "PASS DMG SHA-256 $expected"
hdiutil verify "$image"
temp=$(mktemp -d)
mounted=0
cleanup() {
  if [[ "$mounted" = 1 ]]; then
    hdiutil detach "$temp/image" || return 1
  fi
  rm -rf "$temp"
}
trap cleanup EXIT
mkdir "$temp/Applications" "$temp/image"
hdiutil attach -readonly -nobrowse -mountpoint "$temp/image" "$image"
mounted=1
ditto "$temp/image/BunnyA.app" "$temp/Applications/BunnyA.app"
hdiutil detach "$temp/image"
mounted=0
codesign --verify --strict --deep "$temp/Applications/BunnyA.app"
echo "PASS copied app verified after unmount"
node scripts/quality/mac-smoke.mjs "$temp/Applications/BunnyA.app" --offline
