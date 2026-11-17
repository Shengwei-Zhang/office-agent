#!/usr/bin/env bash
set -euo pipefail

LABEL="edu.reim.copilot"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/$LABEL.plist"
LOG_DIR="$REPO_ROOT/data/logs"
LOG_PATH="$LOG_DIR/service.log"

usage() {
  echo "用法: $0 [--uninstall]" >&2
}

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

uninstall() {
  local domain="gui/$(id -u)"

  # 服务不存在时 bootout 会失败，这里忽略即可，保证卸载可重复执行。
  launchctl bootout "$domain/$LABEL" >/dev/null 2>&1 || true
  rm -f "$PLIST_PATH"
  echo "已卸载 $LABEL 并删除 $PLIST_PATH"
}

if [[ $# -gt 1 ]]; then
  usage
  exit 2
fi

case "${1:-}" in
  --uninstall)
    uninstall
    exit 0
    ;;
  "")
    ;;
  *)
    usage
    exit 2
    ;;
esac

# 与 scripts/start-local.sh 保持一致：按顺序寻找可用的 Node.js 22+。
oa_node_binary=""
for oa_candidate in "${OA_NODE_BINARY:-}" "$(command -v node || true)" "$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node"; do
  if [[ -n "$oa_candidate" && -x "$oa_candidate" ]] && "$oa_candidate" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' >/dev/null 2>&1; then
    oa_node_binary="$oa_candidate"
    break
  fi
done

if [[ -z "$oa_node_binary" ]]; then
  echo '请安装 Node.js 22 或更新版本，或者通过 OA_NODE_BINARY 指定 Node 路径。' >&2
  exit 1
fi

# launchd 的 ProgramArguments 需要可靠的可执行文件路径，这里统一转成绝对路径。
if [[ "$oa_node_binary" != /* ]]; then
  oa_node_binary="$(cd "$(dirname "$oa_node_binary")" && pwd)/$(basename "$oa_node_binary")"
fi

mkdir -p "$PLIST_DIR" "$LOG_DIR"

plist_tmp=""
cleanup() {
  if [[ -n "$plist_tmp" && -f "$plist_tmp" ]]; then
    rm -f "$plist_tmp"
  fi
}
trap cleanup EXIT

plist_tmp="$(mktemp "$PLIST_DIR/.$LABEL.XXXXXX")"
cat > "$plist_tmp" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>WorkingDirectory</key>
  <string>$(xml_escape "$REPO_ROOT")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$oa_node_binary")</string>
    <string>dist/server/main.js</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$LOG_PATH")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$LOG_PATH")</string>
</dict>
</plist>
EOF
chmod 644 "$plist_tmp"
mv -f "$plist_tmp" "$PLIST_PATH"
plist_tmp=""
trap - EXIT

domain="gui/$(id -u)"

# 重复安装时先卸载旧服务，再重新加载新 plist。
launchctl bootout "$domain/$LABEL" >/dev/null 2>&1 || true
if ! launchctl bootstrap "$domain" "$PLIST_PATH"; then
  launchctl load "$PLIST_PATH"
fi

echo "已安装并加载 $LABEL"
echo "  Node:  $oa_node_binary"
echo "  Plist: $PLIST_PATH"
echo "  Log:   $LOG_PATH"
