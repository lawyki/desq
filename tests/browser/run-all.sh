#!/bin/bash
# Runs the local browser suites, each on a fresh start.sh, and prints one line per suite. Mocks only: no Claude,
# Google, Lean or desq.lwyki.com needed. Exits 1 if any suite failed. About 20 minutes.
HERE="$(cd "$(dirname "$0")" && pwd)"
failed=()
suite() { # mode, file, then VAR=value settings for the suite
  local mode=$1 file=$2
  shift 2
  if ! "$HERE/start.sh" "$mode" > /dev/null; then
    echo "== $file: start.sh $mode did not start"
    failed+=("$file")
    return
  fi
  local out code
  out=$(cd "$HERE" && env "$@" timeout 900 node "$file" 2>&1)
  code=$?
  echo "== $file ($mode${*:+ $*}): $(grep -E '^FAIL|passed|failed|ALL PASS|FAILED|Error' <<< "$out" | tr '\n' ' ')"
  [ $code -eq 0 ] || failed+=("$file${*:+ $*}")
}

for t in parts-ui sets-ui exam-ui drive-sync b1-palette b2-versions b3-search b4-review b5-progress b6-formulas \
  b7-print b8-saving b9-look grade-switch grade-set history-chart lobbies lobbies-sort; do
  suite worker $t.mjs
done
suite p2 p2-api.mjs
suite p2 p2-ui.mjs
suite signin signin-session.mjs
suite out grade-switch.mjs SIGNED_OUT=1 NAME=out
suite out grade-set.mjs SIGNED_OUT=1 NAME=out
suite out lobbies.mjs SIGNED_OUT=1 NAME=out
suite out lobbies-sort.mjs SIGNED_OUT=1 NAME=out
suite local grade-switch.mjs APP=http://localhost:5594 NAME=local
"$HERE/start.sh" stop

if [ ${#failed[@]} -gt 0 ]; then
  echo "Failed: ${failed[*]}"
  exit 1
fi
echo "All suites passed."
