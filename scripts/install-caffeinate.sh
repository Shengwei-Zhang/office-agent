#!/bin/bash
# 安装/卸载 caffeinate 守护：保持系统不睡眠（屏幕可正常锁屏/熄屏），保证网关 7x24 在线。
# 用法: bash scripts/install-caffeinate.sh           安装
#       bash scripts/install-caffeinate.sh uninstall 卸载
# 免 sudo；仅接电源时有效（caffeinate -s 的 AC 限制）。若要电池供电也不睡，
# 需管理员运行: sudo pmset -a sleep 0
set -euo pipefail
LABEL="com.zhangsw.office-agent.caffeinate"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

if [ "${1:-}" = "uninstall" ]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "✅ 已卸载 caffeinate 守护"
  exit 0
fi

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-s</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
</dict>
</plist>
EOF
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
echo "✅ 已安装 caffeinate 守护（系统不再自动睡眠，屏幕照常锁屏熄屏）"
echo "   验证: pmset -g assertions | grep PreventSystemSleep"
echo "   卸载: bash scripts/install-caffeinate.sh uninstall"
