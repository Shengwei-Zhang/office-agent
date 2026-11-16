# 环境审计报告（Phase 0）

审计时间：2026-11-16（Asia/Shanghai）
审计人：办公 Agent 项目技术负责人（本会话 Agent）

## 1. 硬件与系统

| 项 | 值 | 结论 |
|---|---|---|
| 机型 | Intel Core i9-9980HK | ✅ Intel Mac（方案要求） |
| 架构 | x86_64 | ✅ |
| macOS | 14.5 (Sonoma, Build 23F79) | ✅（OpenClaw 要求版本内；Peekaboo/Computer Use 兼容性需 Phase 3 实测） |
| Homebrew | 7.0.13 | ✅ |

## 2. 运行时

| 项 | 值 | 结论 |
|---|---|---|
| Node.js | v24.14.0（nvm） | ✅ 满足 OpenClaw Node 要求 |
| npm | 11.9.0 | ✅ |
| Python | 3.9.6（项目 .venv） | ✅（Office MCP 使用） |
| OpenClaw | 未安装 | ⏳ Phase 1 安装 |
| DSH（DeepSeek Harness） | 运行中（本会话 GUI，127.0.0.1:3080） | ✅ |

## 3. 现有资产

| 项 | 状态 |
|---|---|
| DeepSeek API key | ✅ 已有（.env 中，勿入 Git） |
| DeepSeek 模型实测 | ✅ `deepseek-flash`（含视觉）、`deepseek-v4-pro` 均已实测可用 |
| 现有 Telegram 办公机器人 | launchd 运行中（com.zhangsw.office-agent），代码已提交 Git（deb5894） |
| cliclick | ✅ 已装（/usr/local/bin/cliclick），辅助功能权限已授予 |
| 微软 Outlook 令牌 | state/outlook_token.json（可复用于 Phase 6 邮件/日程工作流） |
| Git | 仓库 https://github.com/Shengwei-Zhang/office-agent.git，本地 commit deb5894 |

## 4. 关键外部依赖可行性（文档核对）

| 依赖 | 状态 | 依据 |
|---|---|---|
| OpenClaw 安装 | 可行 | 官方脚本 `curl -fsSL https://openclaw.ai/install.sh \| bash`，或 npm 安装 |
| DeepSeek Provider | 官方支持 | DeepSeek 官方文档《接入 OpenClaw》：onboard 选择 DeepSeek，填 key，模型 `deepseek-v4-pro` / `deepseek-flash` |
| 飞书渠道 | 官方插件 `@openclaw/feishu` | 需 OpenClaw ≥ 2026.5.29；`openclaw channels login --channel feishu`；需用户在飞书开放平台创建自建应用（App ID/Secret），事件订阅 `im.message.receive_v1`，WebSocket 长连接 |
| macOS Computer Use | 两条路径 | ① 内置 agent 驱动 `computer` 工具（screen.snapshot + computer.act，无需 App）；② PeekabooBridge（需 OpenClaw.app 托管）。Intel 兼容性需 Phase 3 实测 |
| 浏览器 | OpenClaw 原生 Browser 工具（CDP 复用本机 Chrome） | 已装 Chrome；Playwright MCP 作为备选 |
| Office MCP | Python + python-docx / openpyxl / python-pptx | pip 安装，stdlib MCP server 接入 |

## 5. 风险清单

1. **Intel Mac 兼容性**：Peekaboo/OpenClaw.app 对新 mac 特性依赖需实测；备选路径 = agent 驱动 computer.act + 现有 cliclick 封装为 MCP。
2. **飞书应用发布**：需要用户在 open.feishu.cn 手动创建应用、配权限、发布上线（Phase 2 的用户操作，无法代做）。
3. **沙箱权限**：OpenClaw 安装写入 ~/.openclaw、npm 全局目录等，需要用户逐次授权。
4. **Telegram 旧机器人**：重构期间保持运行（每日 20:30 日程推送依赖它）；飞书链路验收后再归档/下线。
