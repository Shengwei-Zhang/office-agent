# Phase 3 验收记录（2026-11-16）

> 目标：macOS Computer Use（截图、鼠标、键盘、应用操作）。
> 结论：**主体链路已验证；输入注入待一项 TCC 授权后完成最终验收。**

## 1. 实现（两条路线）

### A. computer MCP（已实现并注册，工作区代码）
- `mcp/computer/computer_mcp.py`：`computer_screenshot`（截图返回图片块 + 坐标换算元信息）
  与 `computer_act`（mouse_move/left_click/right_click/double_click/type/key/scroll/wait）。
- 执行后端：Quartz(CGEvent) 优先 + cliclick 备选；坐标自动按 scale 换算；越界拒绝。
- `scripts/mcp-computer.sh` 包装脚本；已 `openclaw mcp add computer` 注册并 reload。

### B. OpenClaw.app（官方执行器，已安装待启用）
- Intel 兼容性确认：官方发布含 `OpenClaw-2026.11.4-x86_64.dmg` ✅
- 已安装 `/Applications/OpenClaw.app`（2026.11.4）。
- 官方路径需用户在 App 内：Settings → Allow Computer Control + 授予
  Accessibility / Screen Recording，并将 Mac 节点与 Gateway 配对（待用户 GUI 操作）。

## 2. 已验证（真实输出）

- MCP 本地测试：initialize/tools 清单/截图（1280×800, scale=1.4）/health/越界拒绝 ✅
- Agent 端到端（HTTP API，flash 视觉）：agent 正确完成
  「截图 → 读取元信息 → 计算中心 (640,400)→(896,560) → 移动」全流程，
  最终光标 `cliclick p` = **896,560**（屏幕正中心）✅
  （该次移动由 agent 兜底路径完成；见第 3 节）

## 3. 待授权问题（TCC 归因，已定位）

网关由 launchd 以 node 启动，其 spawn 的进程（MCP python、cliclick）的
TCC「责任进程」是 node 二进制。诊断证据（agent exec 真实输出）：

- `python CGEvent 移动` → exit 0，光标不变（事件被静默丢弃）
- `cliclick m:300,300` → `WARNING: Accessibility privileges not enabled`，光标不变

**修复动作（用户一次完成）**：
系统设置 → 隐私与安全性 → **辅助功能** 和 **屏幕录制**，用 ⌘⇧G 添加：
`/Users/zhangsw/.nvm/versions/node/v26.13.1/bin/node`
（或直接启动 /Applications/OpenClaw.app 按其权限提示授权，两条路等效）

## 4. 遗留

- [ ] 授权 node 后重跑端到端（mouse_move 由 computer_act 原生完成）
- [ ] OpenClaw.app 节点配对 + Allow Computer Control（官方 executor 路线）
- [ ] token 消耗观察：computer 回合 prompt≈90 万 token（缓存命中 87 万），
      后续可考虑压缩上下文策略（Phase 8 优化项）
