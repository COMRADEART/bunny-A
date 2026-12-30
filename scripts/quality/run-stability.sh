#!/usr/bin/env bash
# Bounded run. Keep all evidence outside the temporary Host and refuse to replace previous results.
set -euo pipefail
cd "$(dirname "$0")/../.."
mode="${1:?supply accelerated or overnight}"
out="${2:?supply a new absolute evidence directory}"
[[ "$out" = /* ]] || { echo "Use an absolute output path"; exit 2; }
case "$mode" in
  overnight|accelerated) ;;
  *) echo "Use accelerated or overnight"; exit 2 ;;
esac
mkdir -m 700 "$out"
start="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
report() {
  {
    echo "# Stability run"
    echo
    echo "Mode — $mode"
    echo
    echo "Started — $start"
    echo
    echo "Status — $1"
    echo
    echo "Last update — $(date -u '+%Y-%m-%d %H:%M:%S UTC')"
    echo
    echo "See [measurements](samples.jsonl) and [diagnostics](diagnostics.log). Only a finished run with all 24 task and receipt checks and a successful exit counts."
  } > "$out/status.tmp"
  mv "$out/status.tmp" "$out/status.md"
}
report "Pending, no final result"
printf '%s\n' "$$" > "$out/runner.pid"
set +e
node --expose-gc scripts/quality/stability.mjs "--$mode" > "$out/samples.jsonl" 2> "$out/diagnostics.log"
code=$?
set -e
printf '%s\n' "$code" > "$out/exit-code.txt"
if [[ "$code" == 0 ]]; then
  report "Passed"
else
  report "Failed"
fi
exit "$code"
