# 部署与运维手册（DEPLOYMENT）

## 1. 架构

```
飞书私聊（仅本人 allowlist）
   ↓ WebSocket 长连接
OpenClaw Gateway（LaunchAgent: ai.openclaw.gateway，127.0.0.1:18789）
   ├─ DeepSeek Provider（@openclaw/deepseek-provider）
   │    默认 deepseek-v4-flash（视觉/常规），复杂任务 deepseek-v4-pro
   ├─ 飞书渠道插件（@openclaw/feishu）
   ├─ MCP：office / computer / outlook / campus-oa（项目 .venv python 起 stdio）
   ├─ Skills：schedule-mail / office-docs / campus-oa-expense / reim（工作区拷贝）
   └─ 浏览器：托管独立 Chrome（openclaw profile）
```

## 2. 关键路径

| 项 | 路径 |
|---|---|
| OpenClaw 配置 | `~/.openclaw/openclaw.json`（备份：`openclaw.json.phase*.bak`） |
| Agent 工作区 | `~/.openclaw/workspace`（技能在 `skills/`，同步用 `scripts/sync-skills.sh`） |
| 网关日志 | `/tmp/openclaw/openclaw-*.log` |
| 项目密钥 | `office-agent/.env`（600 权限，Git 忽略） |
| 项目代码/验收 | `office-agent/`（Git 仓库 main 分支） |

## 3. 常用运维命令

```bash
openclaw gateway status            # 网关状态
openclaw status                    # 总览（含飞书渠道）
openclaw doctor                    # 健康检查
openclaw logs --follow             # 实时日志
bash scripts/integration-test.sh   # 集成测试（9 项）
bash scripts/sync-skills.sh        # 重新部署项目技能
launchctl kickstart -k gui/501/ai.openclaw.gateway   # 重启网关
```

## 4. 自动启动与故障恢复

- Gateway 由 LaunchAgent（`~/Library/LaunchAgents/ai.openclaw.gateway.plist`）托管，
  `KeepAlive` 开启：进程被杀后 launchd 自动重启（已演练：SIGKILL → 25 秒内恢复）。
- 彻底停用：`launchctl bootout gui/501/ai.openclaw.gateway`；恢复：
  `launchctl bootstrap gui/501 ~/Library/LaunchAgents/ai.openclaw.gateway.plist`。

## 5. macOS 权限（TCC，人工一次性）

| 权限 | 对象 | 用途 |
|---|---|---|
| 辅助功能 | `/usr/local/bin/cliclick`、CLT `python3.9` | 鼠标键盘（computer MCP） |
| 辅助功能 + 屏幕录制 | `/Users/zhangsw/.nvm/versions/node/v26.13.1/bin/node` | 网关上下文内的 computer/截图（待补授权） |
| 屏幕录制 | CLT `python3.9` | 截图（已生效） |

## 6. 密钥管理

- 项目 `.env`：`DEEPSEEK_API_KEY`、`FEISHU_APP_ID`、`FEISHU_APP_SECRET`、`REIM_BOT_TOKEN`、`TELEGRAM_*`（legacy）。
- OpenClaw 配置内的 DeepSeek key、Gateway token、飞书 App Secret：仅存在于
  `~/.openclaw/openclaw.json`（属主 600 级），不入 Git。
- 泄漏处置：飞书 App Secret 在开放平台重置后更新配置并重启网关；
  DeepSeek key 在 platform.deepseek.com 重置后同步 `.env` 与 openclaw.json。

## 7. 更新与回滚

- OpenClaw 升级：`openclaw update`；升级后跑 `bash scripts/integration-test.sh`。
- 配置回滚：`openclaw.json` 有带时间戳备份（`*.bak`），恢复后重启网关。
- 项目代码回滚：git revert / reset（各 Phase 独立提交，粒度到阶段）。

## 8. 已知环境特性

- 本机 TUN 代理（fake-ip DNS）：浏览器 SSRF 需 `dangerouslyAllowPrivateNetwork=true`（已配）；
  飞书/Telegram 等外部 API 依赖代理稳定，网络抖动会间歇性报 ECONNRESET（重试即恢复）。
- nvm：openclaw 运行在 Node 26；npm 全局 prefix 指向 v24 的坑已用符号链接处理，
  升级 Node 后需复查 `command -v openclaw`。

## 9. 锁屏 / 睡眠（7×24 在线）

问题：本机电源设置 `sleep 1`（系统 1 分钟睡眠），锁屏后整机睡眠 → Gateway 挂起，
飞书消息无法及时处理（唤醒后才补处理）。

修复（已装）：

- `scripts/install-caffeinate.sh` 安装常驻 `caffeinate -s` 守护（免 sudo）：
  系统不自动睡眠，屏幕照常锁屏/熄屏；验证
  `pmset -g assertions | grep PreventSystemSleep`（=1）。
- 限制：仅接电源时有效（caffeinate -s 的 AC 限制）。已按用户确认执行
  `sudo pmset -a sleep 0`（2026-11-17）：电池与插电均不再自动睡眠
  （验证 `pmset -g custom` 中 sleep=0）；注意电池供电不睡会持续耗电，插电使用最佳。
- 若机器确实睡眠过：唤醒后飞书 WebSocket 会自动重连，积压消息会在重连后补处理
  （可能延迟数分钟）；caffeinate 已杜绝 AC 电源下的此类延迟。

## 10. 报销（reim）服务端

`reim` 技能（客户端）已就绪；报销助手服务已迁入本项目 `reimbursement/`（Node 子项目）并常驻（2026-11-17）：

- 源码/构建/.env 均在 `reimbursement/` 下：`cd reimbursement && npm ci && npm run build`。
- launchd `edu.reim.copilot`：`bash reimbursement/scripts/install-launchd.sh` 安装（KeepAlive 自启），
  日志 `reimbursement/data/logs/service.log`；卸载加 `--uninstall`。
- `.env` 在 `reimbursement/.env`（gitignored），`REIM_BOT_TOKEN` 三处一致。
- 已验证：`/api/bot/` 无 token 返回 401；`reim.mjs list` 正常连通（申请人侧可用）。

**待用户密钥**（填入 `reimbursement/.env` 后重启即可完整跑通）：
- `OA_LIVE_ENABLED=true` + `OA_USERNAME`/`OA_PASSWORD`（审核人学校账号）
- `FEISHU_APP_ID`/`FEISHU_APP_SECRET`/`FEISHU_REVIEWER_OPEN_ID`（新建「报销审核」飞书自建应用）
- 可选 `QA_LLM_*`（学校 GenAI 网关）

重启：`launchctl kickstart -k gui/$(id -u)/edu.reim.copilot`；端到端：飞书私聊「报销差旅」。
注意：服务未启动时，飞书里报销会得到「连不上报销助手服务」。
