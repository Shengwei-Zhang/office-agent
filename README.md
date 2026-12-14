# office-agent —— 个人办公 Agent（飞书平台）

在 Intel Mac 上部署的个人办公 Agent：通过飞书 Bot 自然语言交互，控制本地 Mac 完成
Office 办公、浏览器操作、文件处理、开发排错与飞书协同。

**职责边界**：本仓库只负责**个人对话与服务器运维**。企业报销与学校 OA 管线在独立仓库
`/Users/zhangsw/reimbursement_agent`，独立运行、独立版本控制。

> 最近更新：2026-12-14

## 技术架构

- **OpenClaw**：长期运行的 Agent Runtime / Gateway（2026.11.4）
- **模型路由**：
  - 对话主模型 **DeepSeek**（`deepseek-v4-flash`，兜底 `deepseek-v4-pro`）
  - 重活派 **GPT**（codex CLI，`gpt-6.2-astra` + `model_reasoning_effort=ultra`）
  - GPT 限流/不可用时优先降级 **Gemini**（`agy` CLI，需 Clash 代理）
- **飞书官方插件** `@openclaw/feishu`：私聊文字/图片、卡片、文件收发
- **macOS Computer Use**：computer 工具 / PeekabooBridge
- **MCP**：office / campus-oa / computer / outlook（本地业务工具）
- **Skills**：`skills/` 下 4 个（office-docs、schedule-mail、campus-oa-expense、reim 客户端）

## 实施进度

| Phase | 内容 | 状态 |
|---|---|---|
| 0 | 环境审计 | ✅ docs/ENV_AUDIT.md |
| 1 | OpenClaw + DeepSeek Provider | ✅ tests/phase1_acceptance.md |
| 2 | 飞书 Bot 私聊（仅本人，文字+图片双向） | ✅ tests/phase2_acceptance.md |
| 3 | macOS Computer Use | 🔶 主体链路已验证，输入注入待 TCC 授权 |
| 4 | Office MCP | ✅ tests/phase4_acceptance.md |
| 5 | 浏览器自动化 | ✅ tests/phase5_acceptance.md |
| 6 | 邮件/日程工作流 | ✅ tests/phase6_acceptance.md |
| 7 | campus-oa MCP（Mock 后端） | ✅ tests/phase7_acceptance.md |
| 8 | 集成测试/部署/自启/恢复 | ✅ tests/phase8_acceptance.md（9 通过 / 0 失败） |

完整计划：docs/IMPLEMENTATION_PLAN.md；部署说明：docs/DEPLOYMENT.md。

## 模型与派单

重活（写改代码、跑批、长链路排查）不在对话里硬做，走派单：

```bash
gpt-task "任务描述" [工作目录]     # 派给 codex GPT，产出落 ~/codex-out/
agy --print="提示词"              # Gemini 单轮，GPT 429 时用它兜底
```

规则（详见 `~/.openclaw/workspace/AGENTS.md`）：

- 派单前先探测；GPT 返回 429 立即切 `agy`，两者都不可用才报错
- 单回合工具调用上限 12 次，超出即转派
- 批量付费生成（图/语音）先报「单价 × 数量 = 总价」，超过 20 元需确认
- 长任务用 detached 方式启动，避免网关重启把进程杀掉

## 2026-12 变更

- 模型路由明确为「DeepSeek 对话 / GPT 派单 / Gemini 兜底」，并对 GPT 429 做了降级路径
- 补齐成本约束：火山 Seedream 按输出分辨率分档计费（1K≈0.23 元/张，2K≈0.98 元/张），
  `gen_seedream.py` 已加成本守卫与复用跳过
- 长任务统一 detached 启动；心跳/巡检静默，只在真出问题时通知
- 图片与上下文省钱规则：图片走磁盘路径、长任务开子会话、大文件只在子任务内引用

## 常用命令

```bash
openclaw --version          # 版本
openclaw gateway status     # 网关状态
openclaw doctor             # 健康检查
openclaw dashboard          # Web UI
openclaw terminal           # 终端对话
openclaw automations list --all            # 自动化任务
openclaw infer model run --agent office-agent --prompt "..."   # 单轮推理
```

## 安全要求

- 密钥不入 Git（`.env` 已忽略）
- 仅本人飞书私聊（dmPolicy=allowlist）
- 文件写入限 `workspace/`
- 发邮件、提交报销、对外发布等操作必须二次确认；外部系统先 Mock 验证
- SSH 仅密钥登录，密码登录已关闭

## 目录

```
bot.py / nlp.py / pc.py / todo.py   本地 Agent 与工具实现
feishu-agent/    飞书应用清单（openapi.yaml、agent-prompt.md）
config/          配置模板
docs/            计划、部署、审计
mcp/             office / campus-oa / computer / outlook MCP
skills/          技能（office-docs、schedule-mail、campus-oa-expense、reim）
scripts/         部署与运维脚本（MCP 启动、日历导出、集成测试）
tests/           各 Phase 验收记录
workspace/       Agent 工作目录（写入受限）
logs/ state/     日志与状态
legacy/          旧 Telegram 机器人（归档）
```

报销服务端已迁至 `/Users/zhangsw/reimbursement_agent`，本仓库不再包含业务管线代码。
