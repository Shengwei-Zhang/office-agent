#!/usr/bin/env python3
"""campus-oa MCP server —— 学校 OA 报销业务（当前为 Mock 后端）。

传输：stdio（MCP：换行分隔 JSON-RPC）。

安全设计（实施计划 #7/#8/#10）：
- 草稿写入 workspace/drafts/oa/（文件写入限工作目录）；
- 提交业务单据必须 expense_submit(confirm=true)，否则只返回待确认状态；
- 默认 OA_PROVIDER=mock（外部操作 Mock 测试，不得向真实系统提交）；
- 真实接入（OA_PROVIDER=http）的契约：
  * 环境变量 OA_BASE_URL / OA_APP_ID / OA_APP_SECRET
  * 端点：POST /api/expense/submit（单据 JSON）→ {code, receipt_id}
    POST /api/expense/status（receipt_id）→ {status, detail}
  实现 TODO 见 _real_submit/_real_status；接口未配置时明确报错，绝不伪造成功。
"""
import json
import os
import sys
import time
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(os.path.dirname(HERE))
WORKSPACE = os.path.realpath(os.path.join(PROJECT, "workspace"))
OA_DIR = os.path.join(WORKSPACE, "drafts", "oa")
PROVIDER = os.environ.get("OA_PROVIDER", "mock")

CATEGORIES = [
    {"id": "travel", "name": "差旅费", "needs": ["行程单", "票据"]},
    {"id": "office", "name": "办公用品", "needs": ["发票", "明细"]},
    {"id": "book", "name": "图书资料", "needs": ["发票", "书单"]},
    {"id": "conference", "name": "会议注册费", "needs": ["注册通知", "发票"]},
]


def _draft_path(draft_id):
    if "/" in draft_id or ".." in draft_id:
        raise ValueError("非法 draft_id")
    return os.path.join(OA_DIR, f"{draft_id}.json")


def oa_health():
    return {"ok": True, "provider": PROVIDER,
            "mock": PROVIDER == "mock", "drafts_dir": OA_DIR}


def expense_categories():
    return {"ok": True, "categories": CATEGORIES}


def expense_draft(category, amount, purpose, date="", attachments=None):
    if category not in {c["id"] for c in CATEGORIES}:
        raise ValueError(f"未知报销类别: {category}")
    try:
        amt = float(amount)
    except (TypeError, ValueError):
        raise ValueError("金额格式不对")
    if amt <= 0 or amt > 100000:
        raise ValueError("金额需在 0~100000 之间")
    os.makedirs(OA_DIR, exist_ok=True)
    draft_id = time.strftime("%Y%m%d_%H%M%S") + "_" + uuid.uuid4().hex[:4]
    doc = {"draft_id": draft_id, "category": category, "amount": amt,
           "purpose": str(purpose or ""), "date": str(date or ""),
           "attachments": list(attachments or []), "status": "draft",
           "created": time.strftime("%Y-%m-%d %H:%M:%S")}
    with open(_draft_path(draft_id), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False)
    return {"ok": True, **doc, "hint": "提交需 expense_submit(draft_id, confirm=true)"}


def expense_drafts_list():
    if not os.path.isdir(OA_DIR):
        return {"ok": True, "drafts": []}
    out = []
    for name in sorted(os.listdir(OA_DIR)):
        if name.endswith(".json"):
            with open(os.path.join(OA_DIR, name), encoding="utf-8") as f:
                out.append(json.load(f))
    return {"ok": True, "drafts": out}


def _real_submit(doc):
    # TODO(Phase 7.1)：接入学校 OA 真实提交接口（见模块 docstring 契约）
    raise RuntimeError("真实 OA 接口未配置（OA_PROVIDER=http 需要 OA_BASE_URL/凭据）")


def expense_submit(draft_id, confirm=False):
    if not confirm:
        return {"ok": True, "draft_id": draft_id, "status": "pending_confirm",
                "error": "提交报销单需要显式确认（confirm=true），未提交。"}
    p = _draft_path(draft_id)
    if not os.path.exists(p):
        raise ValueError(f"草稿不存在: {draft_id}")
    with open(p, encoding="utf-8") as f:
        doc = json.load(f)
    if PROVIDER == "mock":
        receipt_id = "MOCK-" + draft_id
        doc["status"] = "submitted"
        doc["receipt_id"] = receipt_id
        doc["submit_time"] = time.strftime("%Y-%m-%d %H:%M:%S")
        with open(p, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False)
        return {"ok": True, "draft_id": draft_id, "status": "submitted",
                "receipt_id": receipt_id, "note": "Mock 提交成功（未触达真实系统）"}
    receipt_id = _real_submit(doc)  # 真实模式：未实现则抛错，绝不伪造
    doc["status"] = "submitted"
    doc["receipt_id"] = receipt_id
    with open(p, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False)
    return {"ok": True, "draft_id": draft_id, "status": "submitted",
            "receipt_id": receipt_id}


def expense_status(draft_id):
    p = _draft_path(draft_id)
    if not os.path.exists(p):
        raise ValueError(f"草稿不存在: {draft_id}")
    with open(p, encoding="utf-8") as f:
        doc = json.load(f)
    if PROVIDER != "mock" and doc.get("receipt_id"):
        doc["remote"] = _real_status(doc["receipt_id"])  # TODO 同 _real_submit
    return {"ok": True, **doc}


def _real_status(receipt_id):
    raise RuntimeError("真实 OA 接口未配置")


# ---------- MCP 协议 ----------

TOOLS = {
    "oa_health": {"description": "campus-oa 状态（provider、草稿目录）", "schema": {"type": "object"}},
    "expense_categories": {"description": "报销类别与所需材料", "schema": {"type": "object"}},
    "expense_draft": {
        "description": "创建报销草稿（不提交；类别/金额校验）",
        "schema": {"type": "object", "required": ["category", "amount", "purpose"],
                   "properties": {"category": {"type": "string"}, "amount": {"type": "number"},
                                  "purpose": {"type": "string"}, "date": {"type": "string"},
                                  "attachments": {"type": "array", "items": {"type": "string"}}}}},
    "expense_drafts_list": {"description": "列出报销草稿", "schema": {"type": "object"}},
    "expense_submit": {
        "description": "提交报销单。必须 confirm=true（安全要求：提交业务单据需二次确认）。",
        "schema": {"type": "object", "required": ["draft_id"],
                   "properties": {"draft_id": {"type": "string"},
                                  "confirm": {"type": "boolean"}}}},
    "expense_status": {"description": "查询报销单状态", "schema": {"type": "object", "required": ["draft_id"],
                        "properties": {"draft_id": {"type": "string"}}}},
}


def _reply(mid, result=None, error=None):
    out = {"jsonrpc": "2.0", "id": mid}
    if error is not None:
        out["error"] = error
    else:
        out["result"] = result
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _result(obj):
    return {"content": [{"type": "text", "text": json.dumps(obj, ensure_ascii=False)}],
            "isError": not obj.get("ok", False)}


def handle_call(name, args):
    args = args or {}
    try:
        if name == "oa_health":
            return _result(oa_health())
        if name == "expense_categories":
            return _result(expense_categories())
        if name == "expense_draft":
            return _result(expense_draft(args.get("category", ""), args.get("amount", 0),
                                         args.get("purpose", ""), args.get("date", ""),
                                         args.get("attachments")))
        if name == "expense_drafts_list":
            return _result(expense_drafts_list())
        if name == "expense_submit":
            return _result(expense_submit(str(args.get("draft_id", "")),
                                          bool(args.get("confirm", False))))
        if name == "expense_status":
            return _result(expense_status(str(args.get("draft_id", ""))))
        return _result({"ok": False, "error": f"未知工具: {name}"})
    except Exception as e:
        return _result({"ok": False, "error": f"{type(e).__name__}: {e}"})


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        method = msg.get("method", "")
        mid = msg.get("id")
        if method == "initialize":
            _reply(mid, {"protocolVersion": "2024-11-05",
                         "capabilities": {"tools": {}},
                         "serverInfo": {"name": "campus-oa", "version": "0.1.0-mock"}})
        elif method == "ping":
            _reply(mid, {})
        elif method == "tools/list":
            _reply(mid, {"tools": [
                {"name": n, "description": t["description"], "inputSchema": t["schema"]}
                for n, t in TOOLS.items()]})
        elif method == "tools/call":
            params = msg.get("params") or {}
            _reply(mid, handle_call(params.get("name", ""), params.get("arguments")))


if __name__ == "__main__":
    main()
