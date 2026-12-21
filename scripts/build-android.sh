#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TOOLS="$ROOT/test-results/android-tools"
SRC_DIR="$ROOT/android/app/src/main"
BUILD_DIR="$ROOT/test-results/android-build-$(date +%Y%m%d-%H%M%S)"

# Use Java 21 (pinned policy: 21.0.x)
if command -v mise >/dev/null 2>&1; then
  JAVA21_HOME="$(mise where java temurin-21 2>/dev/null || true)"
  if [[ -n "$JAVA21_HOME" ]]; then
    export JAVA_HOME="$JAVA21_HOME"
    export PATH="$JAVA_HOME/bin:$PATH"
  fi
fi

echo "==> Java: $(java -version 2>&1 | head -n 1)"

mkdir -p "$TOOLS/aapt2" "$TOOLS/signing" "$ROOT/releases"

sha256_file() {
  shasum -a 256 "$1" | awk '{print $1}'
}

download_verified() {
  local url="$1" dest="$2" expected="$3"
  if [[ -f "$dest" ]] && [[ -z "$expected" || "$(sha256_file "$dest")" == "$expected" ]]; then
    return 0
  fi
  echo "==> Downloading $(basename "$dest")..."
  local tmp="${dest}.tmp"
  curl -fSL "$url" -o "$tmp"
  if [[ -n "$expected" ]]; then
    local actual
    actual="$(sha256_file "$tmp")"
    if [[ "$actual" != "$expected" ]]; then
      rm -f "$tmp"
      echo "ERROR: SHA-256 mismatch for $dest (got $actual, expected $expected)" >&2
      exit 1
    fi
  fi
  mv "$tmp" "$dest"
}

PLATFORM_JAR="$TOOLS/android.jar"
APKSIG_JAR="$TOOLS/apksig.jar"
R8_JAR="$TOOLS/r8.jar"
AAPT2_BIN="$TOOLS/aapt2/aapt2"

download_verified \
  "https://dl.google.com/dl/android/maven2/com/android/tools/build/apksig/9.4.1/apksig-9.4.1.jar" \
  "$APKSIG_JAR" \
  "7ae2e5980c77d853e3513074ee7c822bbdcdcde1668889d17faa7fe8bc8aa821"

download_verified \
  "https://dl.google.com/dl/android/maven2/com/android/tools/r8/9.4.28/r8-9.4.28.jar" \
  "$R8_JAR" \
  "51af0a9d41cc541d619064224aec628923bd779cbcc5a62cb914ea2d669c4063"

if [[ ! -f "$PLATFORM_JAR" ]] || [[ "$(sha256_file "$PLATFORM_JAR")" != "ee568219aa3754977207a8fd849fdbf3a299658dd26dd0907d39ca830587f8aa" ]]; then
  echo "==> Downloading Android API 35 android.jar..."
  curl -fSL "https://android.googlesource.com/platform/prebuilts/sdk/+/3af7c93524be6f51e092b87b17f009f13ee98b43/35/public/android.jar?format=TEXT" \
    | base64 -d > "${PLATFORM_JAR}.tmp"
  if [[ "$(sha256_file "${PLATFORM_JAR}.tmp")" != "ee568219aa3754977207a8fd849fdbf3a299658dd26dd0907d39ca830587f8aa" ]]; then
    rm -f "${PLATFORM_JAR}.tmp"
    echo "ERROR: android.jar SHA-256 mismatch" >&2
    exit 1
  fi
  mv "${PLATFORM_JAR}.tmp" "$PLATFORM_JAR"
fi

if [[ ! -x "$AAPT2_BIN" ]]; then
  echo "==> Downloading macOS aapt2 (9.4.1-15978811)..."
  AAPT_JAR="$TOOLS/aapt2/aapt2-osx.jar"
  curl -fSL "https://dl.google.com/dl/android/maven2/com/android/tools/build/aapt2/9.4.1-15978811/aapt2-9.4.1-15978811-osx.jar" -o "$AAPT_JAR"
  unzip -qo "$AAPT_JAR" aapt2 -d "$TOOLS/aapt2"
  chmod +x "$AAPT2_BIN"
  xattr -dr com.apple.quarantine "$AAPT2_BIN" 2>/dev/null || true
fi

mkdir -p "$BUILD_DIR"/{compiled,generated,classes,dex,helpers,tests}

echo "==> Compiling Android resources with aapt2..."
"$AAPT2_BIN" compile --dir "$SRC_DIR/res" -o "$BUILD_DIR/compiled"
"$AAPT2_BIN" link \
  --manifest "$SRC_DIR/AndroidManifest.xml" \
  -I "$PLATFORM_JAR" \
  --java "$BUILD_DIR/generated" \
  -o "$BUILD_DIR/resources.apk" \
  "$BUILD_DIR/compiled"/*

echo "==> Compiling Java sources (--release 8)..."
JAVA_SRCS=()
while IFS= read -r f; do JAVA_SRCS+=("$f"); done < <(find "$SRC_DIR/java" "$BUILD_DIR/generated" -name '*.java')
javac --release 8 -encoding UTF-8 -classpath "$PLATFORM_JAR" -d "$BUILD_DIR/classes" "${JAVA_SRCS[@]}"

echo "==> Dexing with D8 (min-api 26)..."
CLASS_FILES=()
while IFS= read -r f; do CLASS_FILES+=("$f"); done < <(find "$BUILD_DIR/classes" -name '*.class')
java -cp "$R8_JAR" com.android.tools.r8.D8 --release --min-api 26 --lib "$PLATFORM_JAR" --output "$BUILD_DIR/dex" "${CLASS_FILES[@]}"

echo "==> Verifying zero android.webkit references in classes.dex..."
if grep -a -q "Landroid/webkit/" "$BUILD_DIR/dex/classes.dex"; then
  echo "ERROR: classes.dex references android.webkit!" >&2
  exit 1
fi
echo "classes.dex SHA-256: $(sha256_file "$BUILD_DIR/dex/classes.dex")"

echo "==> Compiling packaging helpers..."
HELPER_SRCS=()
while IFS= read -r f; do HELPER_SRCS+=("$f"); done < <(find "$ROOT/android/tools" -name '*.java')
javac -encoding UTF-8 -classpath "$APKSIG_JAR" -d "$BUILD_DIR/helpers" "${HELPER_SRCS[@]}"

echo "==> Running all 8 Android JVM test suites..."
run_jvm_test() {
  local main_cls="$1"; shift
  local args=()
  local srcs=()
  while [[ $# -gt 0 ]]; do
    if [[ "$1" == "--" ]]; then shift; args=("$@"); break; fi
    srcs+=("$1"); shift
  done
  javac --release 8 -encoding UTF-8 -d "$BUILD_DIR/tests" "${srcs[@]}"
  java -cp "$BUILD_DIR/tests" "$main_cls" ${args[@]+"${args[@]}"}
}

run_jvm_test com.routeragent.jev.ServerAddressTest \
  "$SRC_DIR/java/com/routeragent/jev/ServerAddress.java" \
  "$ROOT/android/tests/ServerAddressTest.java"

run_jvm_test com.routeragent.jev.KeystoreErasureTest \
  "$SRC_DIR/java/com/routeragent/jev/KeystoreErasure.java" \
  "$ROOT/android/tests/KeystoreErasureTest.java"

run_jvm_test com.routeragent.jev.NativeCookiePolicyTest \
  "$SRC_DIR/java/com/routeragent/jev/NativeCookiePolicy.java" \
  "$ROOT/android/tests/NativeCookiePolicyTest.java"

run_jvm_test com.routeragent.jev.PollPolicyTest \
  "$SRC_DIR/java/com/routeragent/jev/PollPolicy.java" \
  "$ROOT/android/tests/PollPolicyTest.java"

run_jvm_test com.routeragent.jev.HostExchangeTest \
  "$SRC_DIR/java/com/routeragent/jev/HostExchange.java" \
  "$ROOT/android/tests/HostExchangeTest.java"

run_jvm_test com.routeragent.jev.ChatTurnTest \
  "$SRC_DIR/java/com/routeragent/jev/HostExchange.java" \
  "$SRC_DIR/java/com/routeragent/jev/ChatTurn.java" \
  "$ROOT/android/tests/HostExchangeTest.java" \
  "$ROOT/android/tests/ChatTurnTest.java"

run_jvm_test com.routeragent.jev.ManifestLauncherTest \
  "$ROOT/android/tests/ManifestLauncherTest.java" -- "$SRC_DIR/AndroidManifest.xml"

run_jvm_test com.routeragent.jev.CompanionAppearanceTest \
  "$SRC_DIR/java/com/routeragent/jev/CompanionAppearance.java" \
  "$ROOT/android/tests/CompanionAppearanceTest.java"

echo "==> Packaging and signing APK (v2 + v3 schemes)..."
UNSIGNED="$BUILD_DIR/unsigned.apk"
java -cp "$BUILD_DIR/helpers" PackageApk "$BUILD_DIR/resources.apk" "$BUILD_DIR/dex/classes.dex" "$UNSIGNED"

KEY_PATH="$TOOLS/signing/jev.p12"
PASS_PATH="$TOOLS/signing/password.txt"
if [[ ! -f "$KEY_PATH" ]]; then
  openssl rand -base64 32 > "$PASS_PATH"
  chmod 600 "$PASS_PATH"
  keytool -genkeypair -keystore "$KEY_PATH" -storetype PKCS12 -alias jev \
    -storepass:file "$PASS_PATH" -keypass:file "$PASS_PATH" \
    -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=JEV Local Build"
fi

VER_CODE="$(grep -o 'android:versionCode="[0-9]*"' "$SRC_DIR/AndroidManifest.xml" | grep -o '[0-9]*' | head -n 1)"
SIGNED="$ROOT/releases/Bunny-A-Android-v${VER_CODE}.apk"
java -cp "$BUILD_DIR/helpers:$APKSIG_JAR" SignApk sign "$KEY_PATH" "$PASS_PATH" "$UNSIGNED" "$SIGNED"

echo "==> Verifying APK badging & launcher entry..."
"$AAPT2_BIN" dump badging "$SIGNED" | head -n 5
echo "APK SHA-256: $(sha256_file "$SIGNED")"
echo "APK: $SIGNED"
