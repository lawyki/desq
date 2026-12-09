#!/bin/bash
# Starts Desq on this machine for the browser tests, with mocks in place of Claude, Google and the containers.
# Each start stops the previous one and begins with an empty notebook. Logs: tests/browser/.state/logs/.
#
#   tests/browser/start.sh worker      the Worker (wrangler dev) on :8787, signed in as the owner (the default)
#   tests/browser/start.sh out         the Worker, signed out: a visitor with the IndexedDB notebook
#   tests/browser/start.sh p2          the Worker with Drive sync phase 2 (the suites start the Google mock on :5592)
#   tests/browser/start.sh lean        the Worker with Lean, signed in (the real Lean checker, see below)
#   tests/browser/start.sh lean-out    the same, signed out
#   tests/browser/start.sh signin      the Worker with real Google sign-in checks (the suite starts the Google mock)
#   tests/browser/start.sh move        the Worker, signed out, with the move on: 127.0.0.1:8787 is the old address
#   tests/browser/start.sh local       the local server (server/index.js) on :5594, mock grader
#   tests/browser/start.sh local-lean  the local server on :5594 with the Claude mock and the Lean checker
#   tests/browser/start.sh stop        stops what this script started
#
# Behind the Worker: the grader and step checker are the local server on :5590 with GRADER_MOCK=1, Claude is
# mocks/anthropic.mjs on :5591 (mocks/anthropic-lean.mjs, a scripted formaliser, in the Lean modes).
# Lean: a checker on :5612. If none answers, this runs the image $LEAN_IMAGE (default desq-lean:test), built with
# `docker build -t desq-lean:test checker/lean`. Loading Mathlib takes several minutes; the container keeps
# running between starts (docker rm -f desq-lean-test stops it).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
STATE="$HERE/.state"
MODE="${1:-worker}"

stop() {
  if [ -f "$STATE/pids" ]; then
    while read -r pid; do kill -- "-$pid" 2>/dev/null || kill "$pid" 2>/dev/null || true; done < "$STATE/pids"
    rm -f "$STATE/pids"
    sleep 2
  fi
}
# runs a command in its own process group (so stop ends its children too), logged to .state/logs/<name>.log
run() {
  local name=$1
  shift
  setsid "$@" > "$STATE/logs/$name.log" 2>&1 < /dev/null &
  echo $! >> "$STATE/pids"
}
wait_for() {
  for _ in $(seq 1 "$2"); do curl -s -m 2 -o /dev/null "$1" && return 0; sleep 1; done
  echo "nothing answers at $1 (logs in $STATE/logs)" >&2
  exit 1
}
lean_checker() {
  curl -s -m 2 -o /dev/null http://127.0.0.1:5612/health && return 0
  local img="${LEAN_IMAGE:-desq-lean:test}"
  if ! docker image inspect "$img" > /dev/null 2>&1; then
    echo "No Lean checker on :5612 and no image $img. Build it: docker build -t $img checker/lean" >&2
    exit 1
  fi
  docker run -d --rm --name desq-lean-test -p 5612:8080 --memory 12g "$img" > /dev/null
  echo "Lean checker starting on :5612 (Mathlib takes a few minutes; the Lean tab says when it is ready)"
}

case "$MODE" in
  worker) CFG=worker ;;
  out) CFG=worker-out ;;
  p2) CFG=worker-p2 ;;
  lean) CFG=worker-lean ;;
  lean-out) CFG=worker-lean-out ;;
  signin) CFG=worker-signin ;;
  move) CFG=worker-move ;;
  local | local-lean | stop) CFG= ;;
  *)
    sed -n '4,14p' "$0"
    exit 2
    ;;
esac

stop
[ "$MODE" = stop ] && exit 0
rm -rf "$STATE"
mkdir -p "$STATE/logs"

case "$MODE" in
  lean* | local-lean)
    run claude-mock node "$HERE/mocks/anthropic-lean.mjs"
    lean_checker
    ;;
  *) run claude-mock node "$HERE/mocks/anthropic.mjs" ;;
esac

if [ -n "$CFG" ]; then
  (cd "$REPO" && node cloud/build-assets.js > "$STATE/logs/build-assets.log")
  run compute env PORT=5590 GRADER_MOCK=1 DATA_DIR="$STATE/compute-data" node "$REPO/server/index.js"
  run worker "$REPO/node_modules/.bin/wrangler" dev --config "$HERE/config/$CFG.jsonc" --port 8787 \
    --persist-to "$STATE/worker" --test-scheduled
  wait_for http://127.0.0.1:5590/ 30
  wait_for http://127.0.0.1:8787/api/config 120
  echo "Desq ($MODE) on http://localhost:8787"
elif [ "$MODE" = local-lean ]; then
  # the key is a placeholder: every Claude call goes to the mock on :5591
  run local env PORT=5594 DATA_DIR="$STATE/local-data" ANTHROPIC_API_KEY=local-test-only \
    ANTHROPIC_BASE_URL=http://127.0.0.1:5591 LEAN_URL=http://127.0.0.1:5612 node "$REPO/server/index.js"
  wait_for http://127.0.0.1:5594/ 30
  echo "Desq (local server, Lean) on http://localhost:5594"
else
  run local env PORT=5594 GRADER_MOCK=1 DATA_DIR="$STATE/local-data" node "$REPO/server/index.js"
  wait_for http://127.0.0.1:5594/ 30
  echo "Desq (local server) on http://localhost:5594"
fi
