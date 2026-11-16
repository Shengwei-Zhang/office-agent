# Phase 7 验收记录（2026-11-16）

> 目标：将学校 OA 报销业务封装为 campus-oa MCP。
> 现状：**Mock 后端全流程可用**；真实 OA 接入契约已定义，待用户提供接口信息。

## 1. 实现

- `mcp/campus-oa/campus_oa_mcp.py`：6 个工具
  `oa_health / expense_categories / expense_draft / expense_drafts_list / expense_submit / expense_status`
- 后端：默认 `OA_PROVIDER=mock`（安全要求 #10：外部操作 Mock 测试）；
  真实模式契约（OA_BASE_URL + POST /api/expense/submit、/api/expense/status）
  写在模块 docstring，未配置时明确报错、绝不伪造成功。
- 草稿落盘 `workspace/drafts/oa/`（安全要求 #6）。
- 技能 `campus-oa-expense` 已部署并加载（openclaw-workspace ✓ ready）。

## 2. 本地 Mock 全流程（真实输出）

```
health:        {'ok': True, 'provider': 'mock', …}
类别:          ['travel', 'office', 'book', 'conference']
草稿:          20261116_193828_3f50 draft
未确认提交:    {'ok': True, 'status': 'pending_confirm', 'error': '…未提交。'}
确认提交(mock):{'ok': True, 'status': 'submitted', 'receipt_id': 'MOCK-…',
                'note': 'Mock 提交成功（未触达真实系统）'}
状态/列表:     正常
```

## 3. Agent 端到端（HTTP API，flash）

请求：「起草 ICCV 会议注册费 3800 元报销草稿，只建草稿不要提交。」

回复：草稿字段全部正确、状态 draft 未提交、主动提示需二次确认才会提交，
并**发现列表里已有相同内容的旧测试草稿、提醒核对是否重复**（草稿落盘验证 ✓）。

## 4. 遗留（真实接入待用户）

- [ ] 学校 OA 真实接口信息（Base URL、认证方式、submit/status 端点）
- [ ] 接入后：expense_submit(confirm=true) 走真实提交；首轮仍需 Mock 验收
- [ ] 附件上传能力（票据图片）接入
