---
name: schedule-mail
description: 查 Outlook 日程与未读邮件的标准流程（用 outlook MCP 工具）。
---

# 日程与邮件工作流

用户问「日程/安排/会议/日历」时：

1. **优先用 `calendar_card`（MCP outlook）生成日程长图卡片**，然后用 `message`
   工具把返回的图片发给用户，附上返回的 caption 文字。
2. 只有用户明确要「文字版」或生成失败时，才退回 `calendar_day` 文本列表。
3. 用户没给日期就问，或默认今天/明天。
4. 用户问「邮件/收件箱」时用 `inbox_list` 列出未读邮件。

安全规则：

- 读取操作直接执行。
- **发送邮件绝不自动执行**：先用 `mail_draft` 存草稿，把草稿内容复述给用户，
  明确获得用户同意后，才允许 `mail_send(draft_id, confirm=true)`。
- 草稿一律存 workspace/drafts/，不写其他位置。
