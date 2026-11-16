---
name: schedule-mail
description: 查 Outlook 日程与未读邮件的标准流程（用 outlook MCP 工具）。
---

# 日程与邮件工作流

用户问「日程/安排/会议/日历」时：

1. 用 `calendar_day`（MCP outlook）查询；用户没给日期就问，或默认今天/明天。
2. 按时间顺序汇报，说明日期、星期、时段、主题、地点；全天事项单独列出。
3. 用户问「邮件/收件箱」时用 `inbox_list` 列出未读邮件。

安全规则：

- 读取操作直接执行。
- **发送邮件绝不自动执行**：先用 `mail_draft` 存草稿，把草稿内容复述给用户，
  明确获得用户同意后，才允许 `mail_send(draft_id, confirm=true)`。
- 草稿一律存 workspace/drafts/，不写其他位置。
