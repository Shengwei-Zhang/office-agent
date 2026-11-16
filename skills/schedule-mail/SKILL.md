---
name: schedule-mail
description: 用户要日程时必须用 calendar_card 生成长图卡片并用 message 工具把图片发给用户，禁止只回纯文本。
---

# 日程与邮件工作流

用户问「日程/安排/会议/日历」时——**必须执行图片流程，禁止只发文本列表**：

1. 调用 `calendar_card`（MCP outlook）生成日程长图卡片（用户没给日期就问，或默认今天/明天）。
2. 拿到返回的 image 与 caption 后，**立即用 `message` 工具把图片发给用户**，
   caption 作为图片说明文字。
3. 只有用户明确要「文字版」或 calendar_card 生成失败时，才退回 `calendar_day`
   文本列表；**从对话历史里复述旧日程不算数，每次都必须重新调用工具**。
4. 如果 message 工具发送图片失败，明确告诉用户「图片发送失败」及原因，不要假装已发送。

用户问「邮件/收件箱」时用 `inbox_list` 列出未读邮件。

安全规则：

- 读取操作直接执行。
- **发送邮件绝不自动执行**：先用 `mail_draft` 存草稿，把草稿内容复述给用户，
  明确获得用户同意后，才允许 `mail_send(draft_id, confirm=true)`。
- 草稿一律存 workspace/drafts/，不写其他位置。
