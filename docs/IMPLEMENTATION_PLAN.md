# 实施计划（IMPLEMENTATION PLAN）

> 目标：在 Intel Mac 上部署个人办公 Agent，通过飞书 Bot 自然语言交互，
> DeepSeek API 理解任务并控制本地 Mac，完成 Office 办公、浏览器操作、
> 文件处理、飞书协同与学校 OA 操作。
>
> 技术架构：OpenClaw（Agent Runtime/Gateway）+ DeepSeek 官方 Provider
> + 飞书官方插件 `@openclaw/feishu` + macOS Computer Use + Browser
> + Office MCP + campus-oa MCP + Skills。

## 目录结构（目标态）

```
office-agent/
├── config/          # 项目配置模板（openclaw 配置片段、launchd plist 等）
├── docs/            # 实施计划、审计报告、每阶段验收记录
├── mcp/office/      # Office MCP（python-docx/openpyxl/python-pptx）
├── mcp/campus-oa/   # 学校 OA（报销 Copilot）MCP
├── skills/          # OpenClaw 技能（邮件/会议/Office/文件/OA 工作流）
├── workspace/       # Agent 工作目录（文件写入限制在此，安全要求 #6）
├── tests/           # 各阶段测试与验收脚本（真实命令输出，不虚构）
├── scripts/         # 安装/部署/恢复脚本
├── logs/            # 运行日志
└── legacy/          # 旧 Telegram 机器人代码（飞书验收后归档）
```

## 阶段总览

| Phase | 内容 | 验收标准（必须真实输出） |
|---|---|---|
| 0 | 硬件/系统/运行时审计 | ✅ 已完成，见 docs/ENV_AUDIT.md |
| 1 | 安装 OpenClaw，配置 Gateway + DeepSeek Provider | `openclaw terminal` 对话有实际回复；`openclaw doctor` 无阻断问题 |
| 2 | 飞书插件 + Bot 私聊双向交互（仅本人） | 飞书私聊发消息 → Agent 回复；dmPolicy=allowlist |
| 3 | macOS Computer Use（截图/鼠标/键盘/应用） | agent 驱动的 computer 工具实际完成一个 GUI 任务 |
| 4 | Office MCP：Word/Excel/PPT 读取与生成 | MCP 工具实际读写 workspace/ 下文档 |
| 5 | 浏览器自动化（原生 Browser，必要时 Playwright MCP） | Agent 实际完成一次网页操作 |
| 6 | 邮件、日程、飞书文档协同工作流（Skills） | 复用 outlook_graph 能力，实际查日程/发草稿（需确认） |
| 7 | campus-oa MCP（报销 Copilot 封装） | Mock 测试全部通过；真实提交必须二次确认 |
| 8 | 集成测试、部署文档、自动启动、故障恢复 | launchd 自启 + 重启恢复演练通过 |

## 安全要求映射（贯穿所有阶段）

1. 密钥不入 Git → `.env`/`config/` 模板化，Git 忽略实际密钥。
2. 密钥用环境变量或 Keychain 管理 → 优先 .env（600 权限）。
3. 工具参数与返回结构明确 → 每个 MCP 工具写 schema 与 docstring。
4. 初期仅本人飞书私聊 → `dmPolicy: "allowlist"` + 本人 open_id。
5. 读操作可自动执行；6. 文件写入限 workspace/ → MCP 内强制路径校验。
7. 发邮件/发消息/提交报销/删文件 → 二次确认（MCP 工具返回待确认状态，确认后执行）。
8. 不绕过学校业务权限/认证；9. 不 sudo、不删原文件、不改系统安全设置；10. 外部操作 Mock 测试。

## 工程管理

- 每 Phase：独立实现 → 测试（真实输出存档 tests/）→ 验收 → git commit。
- 每完成一阶段更新 README 与 docs/ 验收记录。
- 先备份再改配置；旧文件移 legacy/（Git 历史已含全部旧代码）。

---

# Phase 1 详细实施计划（待确认）

**目标**：安装 OpenClaw，跑通 Gateway，接入 DeepSeek 官方 Provider，
用 `openclaw terminal` 完成第一条真实对话。

### 步骤

1. **备份与准备**
   - Git 状态确认（当前 deb5894 已提交全部旧代码）。
   - 建目录骨架：`config/ docs/ mcp/office/ mcp/campus-oa/ skills/ workspace/ tests/ scripts/`。
   - 备份 `~/.openclaw`（不存在则跳过）。

2. **安装 OpenClaw**（写主目录，需你逐次授权）
   - 官方脚本：`curl -fsSL https://openclaw.ai/install.sh | bash`（失败则退回 `npm install -g openclaw`）。
   - 验证：`openclaw --version` ≥ 2026.5.29（飞书插件的最低要求）。

3. **接入 DeepSeek Provider（非交互优先，交互兜底）**
   - 优先：按配置参考直接写 `~/.openclaw` 的 json5 配置（provider=deepseek、api key 从项目 `.env` 读取，不落明文到 Git）；
   - 兜底：`openclaw onboard --install-daemon` 交互向导（QuickStart → DeepSeek → 填 key → 默认模型）。
   - 模型策略（对应方案第三节）：
     - 默认/常规工具与视觉 → `deepseek-flash`
     - 复杂规划任务 → `deepseek-v4-pro`
     - 不用已停用的模型 ID（以官方模型目录为准，已核对 pricing 页）。

4. **启动并验证 Gateway**
   - `openclaw gateway status` / `openclaw doctor` 无阻断问题。
   - `openclaw terminal` 发送「你好，介绍一下你自己」，记录真实回复与 token 用量。

5. **收尾**
   - 更新 README（项目现状与阶段进度）、docs/ 验收记录、git commit「Phase 1」。

### 验收标准
- `openclaw --version` 输出版本号；
- `openclaw doctor` 关键项通过（输出存档）；
- 终端对话返回 DeepSeek 真实回复（输出存档）；
- Git 提交记录存在。

### 风险与对策
- 安装脚本失败 → 回退 npm 安装；npm 失败 → 分析日志，不随意降级。
- onboard 向导交互无法自动化 → 用配置参考直接写配置，或请求你手动完成向导后我接管验证。
- 主目录写入被沙箱拦截 → 每次操作单独请求授权，绝不变通绕过。

---

## Phase 2 概要（飞书）

- **需要你手动**：飞书开放平台 open.feishu.cn 创建自建应用 → 开通
  `im:message`、`im:message.receive_v1` 事件订阅（WebSocket 长连接）→ 发布上线 → 把 App ID/Secret 给我（写 .env）。
- 我执行：`openclaw channels login --channel feishu`（手动模式）→ 配置
  `dmPolicy:"allowlist"`（仅你的 open_id）→ 重启 Gateway → 私聊双向验证。
- 验收：飞书私聊收到 Agent 真实回复（输出存档）。

## Phase 3~8 概要

见「阶段总览」；每阶段开始前补充详细步骤并实测验收。
