#!/bin/bash
# office-agent 集成测试：检查 OpenClaw/Gateway/4 个 MCP/技能/HTTP 端点。
# 用法：bash scripts/integration-test.sh 2>&1 | tee tests/integration_$(date +%Y%m%d_%H%M%S).log
set -uo pipefail
. ~/.nvm/nvm.sh >/dev/null 2>&1 || true
nvm use 26 >/dev/null 2>&1 || true

PASS=0; FAIL=0
ok()   { echo "✅ $1"; PASS=$((PASS+1)); }
bad()  { echo "❌ $1"; FAIL=$((FAIL+1)); }

echo "===== office-agent 集成测试 $(date '+%F %T') ====="

# 1. OpenClaw 版本
V=$(openclaw --version 2>/dev/null | grep -o '20[0-9][0-9]\.[0-9.]*' | head -1)
[ -n "$V" ] && ok "openclaw 版本 $V" || bad "openclaw 不可用"

# 2. Gateway
if openclaw gateway status 2>/dev/null | grep -q 'Runtime: running'; then
  ok "Gateway 运行中"
else
  bad "Gateway 未运行"
fi

# 3. MCP 服务器（4 个，用 mcp list 校验注册状态）
MCPS=$(openclaw mcp list 2>/dev/null)
for s in office computer outlook campus-oa; do
  if echo "$MCPS" | grep -q "^- $s\|- $s$"; then
    ok "MCP $s 已注册"
  else
    bad "MCP $s 未注册"
  fi
done

# 4. 技能
N=$(openclaw skills list --agent office-agent 2>/dev/null | grep -c 'openclaw-workspace')
[ "$N" -ge 3 ] && ok "工作区技能已加载（$N 个）" || bad "工作区技能不足（$N）"

# 5. HTTP 端点（模型列表）
TOKEN=$(python3 -c 'import json;print(json.load(open("'$HOME'/.openclaw/openclaw.json"))["gateway"]["auth"]["token"])' 2>/dev/null)
if curl -sS --max-time 15 http://127.0.0.1:18789/v1/models -H "Authorization: Bearer $TOKEN" | grep -q 'openclaw'; then
  ok "HTTP /v1/models 正常"
else
  bad "HTTP 端点异常"
fi

# 6. 飞书渠道
if openclaw status 2>/dev/null | grep -A2 -i 'Feishu' | grep -q 'OK'; then
  ok "飞书渠道 OK"
else
  bad "飞书渠道异常"
fi

echo "===== 结果：$PASS 通过 / $FAIL 失败 ====="
[ "$FAIL" -eq 0 ]
