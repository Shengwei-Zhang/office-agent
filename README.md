# office-agent —— 个人办公 Agent（飞书平台）

在 Intel Mac 上部署的个人办公 Agent：通过飞书 Bot 自然语言交互，使用
DeepSeek API 理解任务并控制本地 Mac，完成 Office 办公、浏览器操作、
文件处理与飞书协同。业务报销与企业 OA 管线在独立项目
`/Users/zhangsw/reimbursement_agent`，与本仓库分离。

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

## 职责边界（2026-11-20 拆分）

本仓库**只负责个人对话与服务器运维**：通过飞书私聊与本机对话，做开发、排错、
文件处理、日程邮件等个人事务。不做业务报销申请、业务审核，不持有报销服务端
代码与数据。

企业报销项目（报销管线 + 学校 OA 自动化 + 审核机器人）已于 2026-11-20 整体
迁出至 **`/Users/zhangsw/reimbursement_agent`**，独立运行、独立版本控制。

### 迁移记录

| 项 | 情况 |
|---|---|
| 新位置 | `/Users/zhangsw/reimbursement_agent`（486M，含代码/配置/数据/日志） |
| 旧位置 | `office-agent/reimbursement/`（已无代码与数据） |
| 迁出服务 | `edu.reim.copilot.enterprise`：launchd 的 `ProgramArguments` 与 `WorkingDirectory` 已改指新路径，重启后长连接正常 |
| 未动 | 个人对话网关 `ai.openclaw.gateway`、MCP（office/computer/outlook）、`skills/` |
| 备份 | `~/backups/reimbursement-pre-move-20261120-113547.tar.gz`（迁移前完整归档） |
| 本仓库提交 | `77cb70a` 保存迁移前快照（含报销代码副本，未推送） |

### 注意

- `reimbursement/` 原先只是本仓库的子目录，**没有独立 Git**。迁出后
  `reimbursement_agent` 需单独 `git init` 才具备版本控制。
- 本仓库历史里的报销代码副本仅作快照留档，不再演进；后续改动一律在
  `reimbursement_agent` 进行。
- `campus-oa-expense`（Mock）技能仍留在本仓库，仅供测试/演示，不接入真实 OA。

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
skills/   技能（含 reim 客户端；服务端已迁出）
workspace/ Agent 工作目录（写入受限）
tests/    验收记录
scripts/  部署脚本
logs/     日志
legacy/   旧 Telegram 机器人（归档）
```

报销服务端已迁至 `/Users/zhangsw/reimbursement_agent`，本仓库不再包含。
