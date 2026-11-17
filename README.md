# office-agent —— 个人办公 Agent（飞书平台）

在 Intel Mac 上部署的个人办公 Agent：通过飞书 Bot 自然语言交互，使用
DeepSeek API 理解任务并控制本地 Mac，完成 Office 办公、浏览器操作、
文件处理、飞书协同与学校 OA 操作。

## 技术架构

- **OpenClaw**：长期运行的 Agent Runtime / Gateway（已安装 2026.11.4）
- **DeepSeek 官方 Provider**：`@openclaw/deepseek-provider`（已接入）
- **飞书官方插件**：`@openclaw/feishu`（Phase 2 接入）
- **macOS Computer Use**：agent 驱动 computer 工具 / PeekabooBridge（Phase 3）
- **Office MCP / campus-oa MCP / Skills**：本地业务工具与工作流（Phase 4~7）

## 实施进度

| Phase | 内容 | 状态 |
|---|---|---|
| 0 | 环境审计 | ✅ docs/ENV_AUDIT.md |
| 1 | OpenClaw + DeepSeek Provider | ✅ tests/phase1_acceptance.md |
| 2 | 飞书 Bot 私聊（仅本人，文字+图片双向） | ✅ tests/phase2_acceptance.md |
| 3 | macOS Computer Use | 🔶 tests/phase3_acceptance.md（待 node TCC 授权） |
| 4 | Office MCP | ✅ tests/phase4_acceptance.md |
| 5 | 浏览器自动化 | ✅ tests/phase5_acceptance.md |
| 6 | 邮件/日程工作流 | ✅ tests/phase6_acceptance.md（飞书文档待 Phase 2） |
| 7 | campus-oa MCP（Mock 后端） | ✅ tests/phase7_acceptance.md |
| 8 | 集成测试/部署/自启/恢复 | ⏳ |

完整计划：docs/IMPLEMENTATION_PLAN.md

## 报销（境内差旅）

真实报销走 `reim` 技能（`skills/reim/`，已同步到 OpenClaw 工作区）：

- **客户端**：同事在飞书私聊「报销差旅」，agent 调用 `skills/reim/scripts/reim.mjs` 访问本机报销助手服务（`REIM_BOT_TOKEN` 已配在 OpenClaw `skills.entries.reim.apiKey` 与项目 `.env`）。
- **服务端**：已迁入本项目 `reimbursement/`（Node 子项目：报销助手服务 + 审核机器人 + 学校 OA 自动化），launchd `edu.reim.copilot` 常驻（`bash reimbursement/scripts/install-launchd.sh`）；需配 `OA_LIVE_ENABLED`、`OA_USERNAME/PASSWORD`、`REIM_BOT_TOKEN`（与客户端同值）、`FEISHU_APP_ID/SECRET/REVIEWER_OPEN_ID`（审核应用）。
- `campus-oa-expense`（Mock）仍保留，与 reim 并存，仅供测试/演示。

## 常用命令

```bash
openclaw --version          # 版本
openclaw gateway status     # 网关状态
openclaw doctor             # 健康检查
openclaw dashboard          # Web UI
openclaw terminal           # 终端对话
openclaw infer model run --agent office-agent --prompt "..."   # 单轮推理
```

## 安全要求

密钥不入 Git（.env 忽略）；初期仅本人飞书私聊（dmPolicy=allowlist）；
文件写入限 workspace/；发邮件/提交报销等操作必须二次确认；外部操作 Mock 测试。
详见 docs/IMPLEMENTATION_PLAN.md 安全章节。

## 目录

```
config/   配置模板
docs/     计划与审计
mcp/      office / campus-oa / computer / outlook MCP
skills/   技能
reimbursement/ 报销助手服务（Node 子项目：报销+审核+OA 自动化）
workspace/ Agent 工作目录（写入受限）
tests/    验收记录
scripts/  部署脚本
logs/     日志
legacy/   旧 Telegram 机器人（归档）
```
