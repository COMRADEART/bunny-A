#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VERSION="1.0.0"
ARCH="$(uname -m)"
OUT_DIR="$ROOT/releases"
DMG_PATH="$OUT_DIR/BunnyA-macOS-${ARCH}-${VERSION}.dmg"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$OUT_DIR"

if [ "${SKIP_BUILD:-0}" != "1" ]; then
  echo "==> Building native macOS helpers and BunnyA.app..."
  (cd "$ROOT" && npm run build:ownership && npm run build:voice)
  "$ROOT/native/macos/build.sh"
fi

echo "==> Staging DMG layout..."
cp -R "$ROOT/native/macos/build/BunnyA.app" "$STAGE/BunnyA.app"
ln -s /Applications "$STAGE/Applications"

rm -f "$DMG_PATH"
echo "==> Creating compressed DMG at $DMG_PATH..."
hdiutil create -volname "Bunny A" -srcfolder "$STAGE" -ov -format UDZO "$DMG_PATH" >/dev/null

echo "==> Writing SHA-256 checksum & manifest..."
DMG_SHA="$(shasum -a 256 "$DMG_PATH" | awk '{print $1}')"
echo "${DMG_SHA}  $(basename "$DMG_PATH")" > "${DMG_PATH}.sha256"

node -e '
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");
const root = process.argv[1];
const dmg = process.argv[2];
const sha = p => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
const files = [
  "native/macos/build/BunnyA.app/Contents/MacOS/BunnyA",
  "native/macos/build/BunnyA.app/Contents/Info.plist",
  "native/macos/build/BunnyA.app/Contents/Resources/AppIcon.icns",
  `native/bunny-owned-process-darwin-${process.arch}.node`,
  "native/voice/bunny-voice-worker-macos",
].filter(rel => fs.existsSync(path.join(root, rel))).map(rel => ({
  path: rel,
  size: fs.statSync(path.join(root, rel)).size,
  sha256: sha(path.join(root, rel)),
}));
const manifest = {
  schema: "bunny-macos-release/1",
  builtAt: new Date().toISOString(),
  architecture: `darwin-${process.arch}`,
  dmg: { file: path.basename(dmg), size: fs.statSync(dmg).size, sha256: sha(dmg) },
  files,
};
fs.writeFileSync(`${dmg}.manifest.json`, JSON.stringify(manifest, null, 2) + "\n");
console.log(JSON.stringify(manifest, null, 2));
' "$ROOT" "$DMG_PATH"
