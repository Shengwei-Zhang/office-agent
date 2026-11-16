# Phase 1 验收记录（2026-11-16）

> 验收标准：版本输出、doctor、真实对话回复，全部真实命令输出存档。

## 1. 安装与版本

```
$ openclaw --version
OpenClaw 2026.11.4 (d843d6a)
```

✅ 满足飞书插件最低要求（≥ 2026.5.29）。安装方式：官方脚本 + npm（Node 26，nvm）。

## 2. 初始化（非交互 onboard）

```
$ openclaw onboard --non-interactive --accept-risk --auth-choice deepseek-api-key ...
已安装 DeepSeek 插件
Workspace OK: ~/.openclaw/workspace
Sessions OK: ~/.openclaw/agents/office-agent/sessions
Updated config: ~/.openclaw/openclaw.json
Installed LaunchAgent: /Users/zhangsw/Library/LaunchAgents/ai.openclaw.gateway.plist
Gateway check duration: 1956ms
Agents: office-agent (default)
```

## 3. Gateway 状态

```
Runtime: running (pid 20541)
Connectivity check: ok
Listening: 127.0.0.1:18789
```

## 4. 模型路由（config: agents.defaults）

```json
"models": {
  "deepseek/deepseek-v4-flash": {"alias": "Flash"},
  "deepseek/deepseek-v4-pro":   {"alias": "Pro"}
},
"model": {"primary": "deepseek/deepseek-v4-flash"}
```

## 5. 真实对话测试（infer model run）

**默认模型（flash）：**
```
$ openclaw infer model run --agent office-agent --prompt "你好，用一句话介绍你自己"
provider: deepseek
model: deepseek-v4-flash
outputs: 1
你好！我是DeepSeek，由深度求索公司创造的AI助手，很高兴为你服务！
```

**pro 覆盖：**
```
$ openclaw infer model run --agent office-agent --model deepseek/deepseek-v4-pro --prompt "1+1 等于几？只回答数字"
provider: deepseek
model: deepseek-v4-pro
outputs: 1
2
```

## 6. doctor

`Doctor complete.`（无阻断问题；仅提示部分内置技能缺少本地二进制，属预期）

## 7. 遗留问题（转入后续阶段）

- [ ] 飞书渠道接入（Phase 2）
- [ ] memory.search.provider 已设 none（keyword-only 检索，避免引入 embedding 依赖）
- [ ] nvm 环境：openclaw bin 通过符号链接暴露在 Node 26 目录（~/.npmrc 无 prefix 配置，npm 全局安装路径与 nvm 默认版本不一致，已用 symlink 解决并记录）
