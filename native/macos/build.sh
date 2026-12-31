#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC_DIR="$ROOT/native/macos/BunnyA"
OUT_DIR="$ROOT/native/macos/build"
APP_BUNDLE="$OUT_DIR/BunnyA.app"
MODCACHE="$(mktemp -d)"
ICON_WORK="$(mktemp -d)"
trap 'rm -rf "$MODCACHE" "$ICON_WORK"' EXIT

mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources/characters"

echo "==> Compiling BunnyA.app (Apple Silicon Swift 6 + SwiftUI + AppKit)..."
swiftc -O \
  -parse-as-library \
  -module-cache-path "$MODCACHE" \
  -framework AppKit \
  -framework SwiftUI \
  -framework Foundation \
  -framework Combine \
  -framework AVFoundation \
  -framework Speech \
  -framework QuartzCore \
  -framework CoreImage \
  -framework UserNotifications \
  "$SRC_DIR/Models.swift" \
  "$SRC_DIR/DesignSystem.swift" \
  "$SRC_DIR/HostClient.swift" \
  "$SRC_DIR/PairingHub.swift" \
  "$SRC_DIR/ConnectionsHub.swift" \
  "$SRC_DIR/NotchPanel.swift" \
  "$SRC_DIR/LiveSkydive.swift" \
  "$SRC_DIR/NocaScreen.swift" \
  "$SRC_DIR/ChatComposer.swift" \
  "$SRC_DIR/SecurityRound.swift" \
  "$SRC_DIR/Studio.swift" \
  "$SRC_DIR/Research.swift" \
  "$SRC_DIR/ModelStore.swift" \
  "$SRC_DIR/AppUpdate.swift" \
  "$SRC_DIR/MacNotices.swift" \
  "$SRC_DIR/ErrorReports.swift" \
  "$SRC_DIR/BrowserView.swift" \
  "$SRC_DIR/Automations.swift" \
  "$SRC_DIR/AutomationsStudio.swift" \
  "$SRC_DIR/WorkLifecycle.swift" \
  "$SRC_DIR/WorkspacePreview.swift" \
  "$SRC_DIR/WorkspaceSidebar.swift" \
  "$SRC_DIR/Screens.swift" \
  "$SRC_DIR/BunnyAApp.swift" \
  -o "$APP_BUNDLE/Contents/MacOS/BunnyA"

echo "==> Generating macOS AppIcon.icns from bunny.hero.png..."
HERO_PNG="$ROOT/public/bunny-a/characters/bunny.hero.png"
if [[ -f "$HERO_PNG" ]] && command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  ICONSET="$ICON_WORK/AppIcon.iconset"
  mkdir -p "$ICONSET"
  for sz in 16 32 128 256 512; do
    sips -z "$sz" "$sz" "$HERO_PNG" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null 2>&1 || true
    sz2=$((sz * 2))
    sips -z "$sz2" "$sz2" "$HERO_PNG" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1 || true
  done
  iconutil -c icns "$ICONSET" -o "$APP_BUNDLE/Contents/Resources/AppIcon.icns" 2>/dev/null || true
fi

cat > "$APP_BUNDLE/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key>
    <string>en</string>
    <key>CFBundleExecutable</key>
    <string>BunnyA</string>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>CFBundleIdentifier</key>
    <string>ai.bunny.workstation.macos</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleName</key>
    <string>BunnyA</string>
    <key>CFBundleDisplayName</key>
    <string>Bunny A</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>2.4.1</string>
    <key>CFBundleVersion</key>
    <string>7</string>
    <key>LSMinimumSystemVersion</key>
    <string>14.0</string>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>NSMicrophoneUsageDescription</key>
    <string>Bunny A uses the microphone for local on-device voice interaction.</string>
    <key>NSSpeechRecognitionUsageDescription</key>
    <string>Bunny A uses on-device speech recognition for local voice commands.</string>
</dict>
</plist>
EOF

echo "==> Bundling Bunny character artwork..."
if [[ -d "$ROOT/public/bunny-a/characters" ]]; then
  cp -R "$ROOT/public/bunny-a/characters/"*.png "$APP_BUNDLE/Contents/Resources/characters/" 2>/dev/null || true
fi

codesign --force --deep --sign - "$APP_BUNDLE" 2>/dev/null || true

echo "==> Built: $APP_BUNDLE"
