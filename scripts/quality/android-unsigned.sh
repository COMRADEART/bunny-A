#!/usr/bin/env bash
# Build using the installed SDK only. No release keys, app installation or network access.
set -euo pipefail
cd "$(dirname "$0")/../.."
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
tools="$sdk/build-tools/35.0.0"
platform="$sdk/platforms/android-35/android.jar"
src=android/app/src/main
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
mkdir "$out"/{generated,classes,dex}
"$tools/aapt2" compile --dir "$src/res" -o "$out/resources.zip"
"$tools/aapt2" link --manifest "$src/AndroidManifest.xml" -I "$platform" --java "$out/generated" -o "$out/resources.apk" "$out/resources.zip"
sources=()
while IFS= read -r path; do sources+=("$path"); done < <(find "$src/java" "$out/generated" -name '*.java')
javac --release 8 -Xlint:-options -encoding UTF-8 -classpath "$platform" -d "$out/classes" "${sources[@]}"
jar cf "$out/classes.jar" -C "$out/classes" .
"$tools/d8" --release --min-api 26 --lib "$platform" --output "$out/dex" "$out/classes.jar"
if grep -aq 'Landroid/webkit/' "$out/dex/classes.dex"; then echo 'Unexpected WebView dependency'; exit 1; fi
javac -d "$out" android/tools/PackageApk.java
java -cp "$out" PackageApk "$out/resources.apk" "$out/dex/classes.dex" "$out/companion.apk"
unzip -tq "$out/companion.apk"
"$tools/aapt2" dump permissions "$out/companion.apk" > "$out/permissions"
cat "$out/permissions"
test "$(grep -c 'uses-permission' "$out/permissions")" = 1
grep -q "name='android.permission.INTERNET'" "$out/permissions"
echo 'PASS unsigned Android compilation, DEX, package and INTERNET-only manifest'
