#!/usr/bin/env bash
# Starts Desq: installs dependencies on first run, then opens the app.
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is missing. Install it with: brew install node"; exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is missing. Install it with: brew install python"; exit 1
fi

if [ ! -d node_modules ]; then
  echo "Installing Node packages (first run)..."
  npm install --no-audit --no-fund
fi
if [ ! -x .venv/bin/python ]; then
  echo "Setting up the SymPy step checker (first run)..."
  python3 -m venv .venv
  .venv/bin/pip install --quiet --upgrade pip
  .venv/bin/pip install --quiet -r requirements.txt
fi
if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created .env. Add your ANTHROPIC_API_KEY there to enable grading."
fi

PORT=$(grep -E '^PORT=' .env | cut -d= -f2); PORT=${PORT:-5180}
URL="http://localhost:$PORT"

node server/index.js &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT INT TERM
sleep 1.5

# Open as a standalone app window when Chrome is installed, otherwise in the default browser
if [ "$(uname)" = "Darwin" ]; then
  if [ -d "/Applications/Google Chrome.app" ]; then
    open -na "Google Chrome" --args --app="$URL" --window-size=1440,900
  else
    open "$URL"
  fi
fi
echo "Desq is running at $URL  (Ctrl+C to stop)"
wait $SERVER
