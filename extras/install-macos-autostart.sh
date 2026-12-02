#!/usr/bin/env bash
# Makes Desq start at login on macOS (LaunchAgent) and restart if it stops.
# Usage: ./extras/install-macos-autostart.sh          install
#        ./extras/install-macos-autostart.sh --remove remove
set -e
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.desq.notebook"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ "$1" = "--remove" ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Removed. Desq no longer starts at login."
  exit 0
fi

NODE="$(command -v node || true)"
if [ -z "$NODE" ]; then echo "Node.js is missing. Install it with: brew install node"; exit 1; fi
if [ ! -d "$APP_DIR/node_modules" ] || [ ! -x "$APP_DIR/.venv/bin/python" ]; then
  echo "Run ./start.sh once first (it installs the dependencies), stop it with Ctrl+C, then run this again."
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$NODE</string><string>$APP_DIR/server/index.js</string></array>
  <key>WorkingDirectory</key><string>$APP_DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$APP_DIR/desq.log</string>
  <key>StandardErrorPath</key><string>$APP_DIR/desq.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
PORT=$(grep -E '^PORT=' "$APP_DIR/.env" 2>/dev/null | cut -d= -f2); PORT=${PORT:-5180}
echo "Done. Desq now runs in the background: http://localhost:$PORT"
echo "After changing .env, restart it with: launchctl kickstart -k gui/\$(id -u)/$LABEL"
