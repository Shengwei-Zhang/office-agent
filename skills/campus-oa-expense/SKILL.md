---
name: campus-oa-expense
description: 学校 OA 报销流程：查类别、建草稿、二次确认提交、查状态（当前 Mock 后端）。
---

# 报销工作流（campus-oa MCP）

> 真实境内差旅报销请走 `reim` 技能（`node reim.mjs`）；本技能仅用于 Mock 测试/演示。

1. 用户要报销时，先用 `expense_categories` 确认类别与所需材料。
2. 用 `expense_draft` 建草稿（类别、金额、事由），**把草稿内容复述给用户确认**。
3. **绝不自动提交**：只有用户明确说「提交/确认」后，才允许
   `expense_submit(draft_id, confirm=true)`。
4. 用 `expense_status` 汇报状态；`expense_drafts_list` 查看未提交草稿。

安全边界：

- 不绕过学校业务权限或认证；不代填虚假票据/金额；
- 当前后端是 Mock（不会触达真实系统）；真实接口上线前不要声称已真实提交。
