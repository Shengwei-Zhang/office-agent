#!/usr/bin/env python3
"""Outlook MCP server —— 日程 / 邮件（Microsoft Graph）。

传输：stdio（MCP：换行分隔 JSON-RPC）。复用项目根目录的 outlook_graph.py
（设备码登录令牌 state/outlook_token.json，令牌失效需重跑 login）。

安全设计：
- 读取（日程/未读邮件）自动执行（安全要求 #5）；
- 草稿写入 workspace/drafts/（文件写入限工作目录，要求 #6）；
- 真正发送邮件必须 mail_send(confirm=true)，否则只返回待确认状态（要求 #7）。
"""
import json
import os
import sys
import time
import traceback
import urllib.request
from datetime import datetime, timezone, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(os.path.dirname(HERE))
WORKSPACE = os.path.realpath(os.path.join(PROJECT, "workspace"))
sys.path.insert(0, PROJECT)

import outlook_graph as og  # noqa: E402

_UTC = timezone.utc


def _graph_post_json(path, payload):
    """POST 到 Graph 并返回解析后的 JSON 响应体。"""
    req = urllib.request.Request(og.GRAPH + path, data=json.dumps(payload).encode(),
                                 headers={"Authorization": f"Bearer {og.token()}",
                                          "Content-Type": "application/json"},
                                 method="POST")
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def _ok(**kw):
    return {"ok": True, **kw}


def health():
    tok = os.path.exists(og.TOKEN_FILE)
    return _ok(token_file=tok, calendars=og.CALENDARS,
               workspace=WORKSPACE)


def calendar_day(date_str=""):
    from datetime import date, timedelta
    try:
        target = date.fromisoformat(date_str) if date_str else date.today()
    except ValueError:
        target = date.today() + timedelta(days=1)
    all_day, timed = og.fetch_day(target)
    events = []
    for e in all_day:
        events.append({"type": "all_day", "span": e.get("_span", ""),
                       "subject": e.get("subject", ""), "location": e.get("_loc", ""),
                       "calendar": e.get("_cal", "")})
    for e in timed:
        events.append({"type": "timed", "start": e["_s"].strftime("%H:%M"),
                       "duration": e.get("_dur", ""), "subject": e.get("subject", ""),
                       "location": e.get("_loc", ""), "calendar": e.get("_cal", "")})
    label = og.day_label(target)
    return _ok(date=target.isoformat(),
               label=label or f"{target.month}月{target.day}日",
               weekday=og.WEEKDAYS[target.weekday()], events=events)


def inbox_list(n=10):
    n = max(1, min(int(n), 30))
    msgs = og.fetch_inbox(n)
    out = [{"subject": m["subject"], "sender": m["sender"],
            "received": m["received"].strftime("%m-%d %H:%M"),
            "importance": m["importance"],
            "hasAttachments": m["hasAttachments"]} for m in msgs]
    return _ok(count=len(out), messages=out)


def calendar_card(date_str=""):
    """生成日程长图卡片（复用旧 schedule_card 的 HTML+Chrome 渲染）。

    返回图片块（image/png）+ caption；图片落 workspace/cards/。
    """
    import base64
    from datetime import date, timedelta
    try:
        target = date.fromisoformat(date_str) if date_str else date.today()
    except ValueError:
        target = date.today() + timedelta(days=1)
    import schedule_card as sc
    out_dir = os.path.join(WORKSPACE, "cards")
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, f"schedule_{target}.png")
    all_day, timed = og.fetch_day(target)
    sc.render(sc.build_html(target, all_day, timed), out)
    label = og.day_label(target)
    weekday = "一二三四五六日"[target.weekday()]
    caption = f"📅 {label + ' ' if label else ''}{target.month}月{target.day}日 周{weekday} 日程"
    with open(out, "rb") as f:
        b64 = base64.b64encode(f.read()).decode()
    return {"ok": True, "image": b64, "mime": "image/png",
            "path": os.path.relpath(out, WORKSPACE), "caption": caption,
            "events": len(all_day) + len(timed)}


def _iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%S")


def _target_calendar():
    """写入目标：优先 OUTLOOK_CALENDARS 配置的日历（与读取/卡片一致），
    找不到时退回默认日历。返回 {"id":..., "name":...}。"""
    wanted = og.CALENDARS[0] if og.CALENDARS else None
    cals = og.graph_all("/me/calendars",
                        {"$select": "id,name,isDefaultCalendar"})
    if wanted:
        for c in cals:
            if (c.get("name") or "") == wanted:
                return c
    for c in cals:
        if c.get("isDefaultCalendar"):
            return c
    return cals[0]


def calendar_create(subject, date_str, time_str="09:00", duration_minutes=60,
                    location="", all_day=False):
    """在 Outlook 日历创建日程（写入配置的日历，同主题同时段已存在则跳过，幂等）。

    时区：本机时区。返回 created/duplicate 状态与 event id。
    """
    from datetime import date, datetime, timedelta
    if not subject or not str(subject).strip():
        raise ValueError("缺少主题")
    subject = str(subject).strip()
    tz = datetime.now().astimezone().tzinfo
    try:
        d = date.fromisoformat(str(date_str))
    except ValueError:
        d = date.today() + timedelta(days=1)
    try:
        hh, mm = [int(x) for x in str(time_str).split(":")[:2]]
    except (ValueError, AttributeError):
        hh, mm = 9, 0
    dur = max(15, min(int(duration_minutes or 60), 1440))
    start = datetime(d.year, d.month, d.day, hh, mm, tzinfo=tz)
    end = start + timedelta(minutes=dur)
    cal = _target_calendar()

    # 去重：同主题且开始时间在 ±5 分钟内的已有日程 → 跳过
    day_start = datetime(d.year, d.month, d.day, tzinfo=tz)
    params = {"startDateTime": day_start.astimezone(_UTC).isoformat(),
              "endDateTime": (day_start + timedelta(days=1)).astimezone(_UTC).isoformat(),
              "$select": "subject,start"}
    for e in og.graph_all(f"/me/calendars/{cal['id']}/calendarView", params):
        if (e.get("subject") or "").strip() != subject:
            continue
        s = og._utc(e["start"]["dateTime"]).astimezone(tz)
        if abs((s - start).total_seconds()) <= 300:
            return {"ok": True, "status": "duplicate", "event_id": e.get("id"),
                    "calendar": cal["name"],
                    "note": "已存在同时段同主题日程，跳过创建"}

    payload = {
        "subject": subject,
        "body": {"contentType": "Text", "content": subject},
        "start": {"dateTime": _iso(start), "timeZone": "Asia/Shanghai"},
        "end": {"dateTime": _iso(end), "timeZone": "Asia/Shanghai"},
        "isAllDay": bool(all_day),
    }
    if location:
        payload["location"] = {"displayName": str(location)}
    created = _graph_post_json(f"/me/calendars/{cal['id']}/events", payload)
    return {"ok": True, "status": "created", "event_id": created.get("id"),
            "subject": subject, "start": _iso(start), "end": _iso(end),
            "calendar": cal["name"]}


def _graph_post(path, payload):
    url = og.GRAPH + path
    req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                 headers={"Authorization": f"Bearer {og.token()}",
                                          "Content-Type": "application/json"},
                                 method="POST")
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.status


def mail_draft(to, subject, body=""):
    if not to or "@" not in str(to):
        raise ValueError("收件人邮箱格式不对")
    drafts = os.path.join(WORKSPACE, "drafts")
    os.makedirs(drafts, exist_ok=True)
    draft_id = time.strftime("%Y%m%d_%H%M%S")
    p = os.path.join(drafts, f"{draft_id}.json")
    with open(p, "w", encoding="utf-8") as f:
        json.dump({"to": str(to), "subject": str(subject or ""), "body": str(body)},
                  f, ensure_ascii=False)
    return _ok(draft_id=draft_id, status="draft_saved",
               hint="确认发送需调用 mail_send(draft_id, confirm=true)")


def mail_send(draft_id, confirm=False):
    if not confirm:
        return {"ok": True, "draft_id": draft_id, "status": "pending_confirm",
                "error": "发送邮件需要显式确认（confirm=true），未发送。"}
    drafts = os.path.join(WORKSPACE, "drafts")
    p = os.path.join(drafts, f"{draft_id}.json")
    if not os.path.exists(p):
        raise ValueError(f"草稿不存在: {draft_id}")
    with open(p, encoding="utf-8") as f:
        d = json.load(f)
    payload = {
        "message": {
            "subject": d["subject"],
            "body": {"contentType": "Text", "content": d["body"]},
            "toRecipients": [{"emailAddress": {"address": d["to"]}}],
        },
        "saveToSentItems": "true",
    }
    status = _graph_post("/me/sendMail", payload)
    return _ok(draft_id=draft_id, status="sent", http=status)


# ---------- MCP 协议 ----------

TOOLS = {
    "outlook_health": {"description": "检查 Outlook 令牌与配置", "schema": {"type": "object"}},
    "calendar_day": {
        "description": "查询某天日程，返回纯文本列表。仅当用户明确要「文字版」时使用；"
                       "默认的日程请求请改用 calendar_card 生成图片卡片。",
        "schema": {"type": "object",
                   "properties": {"date": {"type": "string"}}}},
    "calendar_card": {
        "description": "生成某天日程的长图卡片（图片，适合直接发给用户）。返回图片与 caption，"
                       "用 message 工具把图片发给用户时附上 caption。",
        "schema": {"type": "object",
                   "properties": {"date": {"type": "string"}}}},
    "calendar_create": {
        "description": "在 Outlook 日历创建日程（每次新增立即写入；同主题同时段已存在则跳过防重复）。"
                       "date=YYYY-MM-DD，time=HH:MM（默认 09:00），duration_minutes 默认 60。",
        "schema": {"type": "object", "required": ["subject", "date"],
                   "properties": {"subject": {"type": "string"}, "date": {"type": "string"},
                                  "time": {"type": "string"},
                                  "duration_minutes": {"type": "integer"},
                                  "location": {"type": "string"},
                                  "all_day": {"type": "boolean"}}}},
    "inbox_list": {
        "description": "列出最近 n 封未读邮件（默认 10）",
        "schema": {"type": "object",
                   "properties": {"n": {"type": "integer"}}}},
    "mail_draft": {
        "description": "保存邮件草稿到 workspace/drafts/（不会发送）",
        "schema": {"type": "object", "required": ["to", "subject"],
                   "properties": {"to": {"type": "string"}, "subject": {"type": "string"},
                                  "body": {"type": "string"}}}},
    "mail_send": {
        "description": "发送草稿。必须 confirm=true 才真正发送（安全要求：发送需二次确认）",
        "schema": {"type": "object", "required": ["draft_id"],
                   "properties": {"draft_id": {"type": "string"},
                                  "confirm": {"type": "boolean"}}}},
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
    if obj.get("ok") and obj.get("image"):
        b64 = obj.pop("image")
        mime = obj.pop("mime", "image/png")
        return {"content": [
            {"type": "image", "data": b64, "mimeType": mime},
            {"type": "text", "text": json.dumps(obj, ensure_ascii=False)},
        ], "isError": False}
    return {"content": [{"type": "text", "text": json.dumps(obj, ensure_ascii=False)}],
            "isError": not obj.get("ok", False)}


def handle_call(name, args):
    args = args or {}
    try:
        if name == "outlook_health":
            return _result(health())
        if name == "calendar_day":
            return _result(calendar_day(str(args.get("date", "") or "")))
        if name == "calendar_card":
            return _result(calendar_card(str(args.get("date", "") or "")))
        if name == "calendar_create":
            return _result(calendar_create(args.get("subject", ""), args.get("date", ""),
                                           args.get("time", "09:00"),
                                           args.get("duration_minutes", 60),
                                           args.get("location", ""),
                                           bool(args.get("all_day", False))))
        if name == "inbox_list":
            return _result(inbox_list(args.get("n", 10)))
        if name == "mail_draft":
            return _result(mail_draft(args.get("to", ""), args.get("subject", ""),
                                      args.get("body", "")))
        if name == "mail_send":
            return _result(mail_send(str(args.get("draft_id", "")),
                                     bool(args.get("confirm", False))))
        return _result({"ok": False, "error": f"未知工具: {name}"})
    except SystemExit as e:  # outlook_graph 在令牌缺失时 sys.exit
        return _result({"ok": False, "error": f"Outlook 登录失效: {e}（需重跑 login）"})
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
                         "serverInfo": {"name": "outlook", "version": "1.0.0"}})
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
