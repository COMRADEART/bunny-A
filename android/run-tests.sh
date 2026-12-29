#!/usr/bin/env bash
# The JVM tests that scripts/build-android.ps1 runs, for a computer without PowerShell. Needs only Java 21.
set -euo pipefail
cd "$(dirname "$0")"
SRC=app/src/main/java/com/routeragent/jev
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
run() { # run <test> <class it needs>... [-- argument]
  local name=$1 sources=("tests/$1.java") arguments=(); shift
  while (($#)); do if [[ $1 == -- ]]; then shift; arguments=("$@"); break; fi; sources+=("$1"); shift; done
  javac --release 8 -Xlint:-options -encoding UTF-8 -d "$OUT/$name" "${sources[@]}"
  java -cp "$OUT/$name" "com.routeragent.jev.$name" ${arguments[@]+"${arguments[@]}"}
}
run ServerAddressTest $SRC/ServerAddress.java
run KeystoreErasureTest $SRC/KeystoreErasure.java
run NativeCookiePolicyTest $SRC/NativeCookiePolicy.java
run PollPolicyTest $SRC/PollPolicy.java
run HostExchangeTest $SRC/HostExchange.java
run ChatTurnTest $SRC/HostExchange.java $SRC/ChatTurn.java tests/HostExchangeTest.java
run ManifestLauncherTest -- app/src/main/AndroidManifest.xml
run FreeMeshSummaryTest $SRC/FreeMeshSummary.java
run CompanionAppearanceTest $SRC/CompanionAppearance.java
run CompanionUiTest $SRC/CompanionUi.java
run PairingInviteTest $SRC/ServerAddress.java $SRC/PairingInvite.java
run SseLineParserTest $SRC/SseLineParser.java

# Every test has its own source dependencies. Catch new suites missing from the list.
for suite in tests/*Test.java; do
  name="${suite##*/}"
  name="${name%.java}"
  if [[ ! -f "$OUT/$name/com/routeragent/jev/$name.class" ]]; then
    echo "Missing Android test registration: $name" >&2
    exit 1
  fi
done
