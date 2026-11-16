# Phase 2 验收记录（2026-11-16）

> 目标：飞书官方插件接入，Bot 私聊、授权、消息双向交互。
> 结论：**验收通过**（2026-11-16 20:10 用户确认收到日程长图）。

## 1. 接入链路（全部真实发生）

| 步骤 | 证据 |
|---|---|
| 插件安装 | `openclaw plugins install @openclaw/feishu` → Installed plugin: feishu |
| 渠道配置 | WebSocket 长连接 + App ID/Secret（.env 注入 openclaw.json） |
| 渠道状态 | `Feishu ON / OK / configured`；日志 `feishu[default]: WebSocket client started` |
| 用户私聊入站 | 日志 `received message from ou_d000eccd… (p2p)` |
| 配对批准 | `Approved feishu sender ou_d000eccd…`；`Command owner configured feishu:ou_…` |
| 仅本人可用 | `dmPolicy=allowlist, allowFrom=[本人 open_id], groupPolicy=disabled`（安全要求 #4） |
| 出站文本 | 日志 `✅ Sent via feishu. Message ID: om_x100b…` |
| **出站图片（日程长图）** | 用户实测确认「现在发送的是图片了」✅ |

## 2. 过程中解决的问题（记录）

1. **缺 `im:message:send`**：出站 400（feishu_code 99991672）→ 用户按申请链接开通并发布版本。
2. **缺 `im:resource`**：图片消息上传需要 → 用户开通并发布。
3. **网络抖动**：open.feishu.cn TLS ECONNRESET（本机 TUN 代理不稳）→ 重试即恢复。
4. **会话历史污染**：主会话累积 58 条历史后，agent 从历史复述文字而不调工具 →
   `/reset` 重置会话 + 技能规则强化（日程必须 calendar_card + message 发图，禁止纯文本）。

## 3. 遗留

- [ ] 通讯录权限（contact:*）报错被渠道忽略，仅影响发件人姓名解析，不影响收发。
- [ ] 群聊能力保持 disabled（安全要求 #4：初期仅本人私聊）。
