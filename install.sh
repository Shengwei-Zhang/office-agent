#!/bin/bash
# Install the office-agent Telegram bot as a launchd user agent (auto-start on login).
# Usage:  ./install.sh           install + (re)start
#         ./install.sh uninstall stop and remove the agent
set -euo pipefail

cd "$(dirname "$0")"
HERE="$(pwd)"
PY="$HERE/.venv/bin/python"
LABEL="com.zhangsw.office-agent"
DOMAIN="gui/$(id -u)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if [ "${1:-}" = "uninstall" ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "✅ 已停止并移除 $LABEL"
  exit 0
fi

# 1) virtualenv + dependencies
# Recreate venv if missing OR stale (e.g. the checkout was moved and the old
# venv still records the previous absolute path; Python venvs are not relocatable).
if [ ! -x "$PY" ] || ! "$PY" -c 'import sys; sys.exit(0 if sys.prefix == sys.argv[1] else 1)' "$HERE/.venv" 2>/dev/null; then
  rm -rf .venv
  python3 -m venv .venv
fi
"$PY" -m pip install -q -r requirements.txt

mkdir -p "$HERE/logs" "$HERE/state" "$HERE/output"

# 2) write the launchd plist with this checkout's absolute paths
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PY</string>
    <string>$HERE/bot.py</string>
  </array>
  <key>WorkingDirectory</key><string>$HERE</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key><string>$HOME</string>
    <key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin</string>
    <key>LANG</key><string>zh_CN.UTF-8</string>
  </dict>
  <key>StandardOutPath</key><string>$HERE/logs/launchd.out.log</string>
  <key>StandardErrorPath</key><string>$HERE/logs/launchd.err.log</string>
</dict>
</plist>
EOF

# 3) (re)load + kickstart
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl kickstart -k "$DOMAIN/$LABEL"

echo "✅ 已安装并启动 $LABEL"
echo "   日志: $HERE/logs/launchd.out.log"
echo "   卸载: ./install.sh uninstall"
