#!/usr/bin/env python3
"""Long-running Telegram bot for office tasks (Outlook schedule / mail / todo).

Run:  .venv/bin/python bot.py        (or let launchd keep it alive)

Telegram commands:
  /start  /help            this help
  /today                   today's agenda card
  /tomorrow                tomorrow's agenda card
  /schedule [YYYY-MM-DD]   agenda for a date (default: tomorrow)
  /inbox [n]               last n unread Outlook emails (default: 10)
  /todo add <text>         add a todo
  /todo list               list open todos
  /todo done <id>          mark todo done
  /todo del <id>           delete a todo
  /log [n]                 tail bot log (default: 20 lines)
  /status                  bot process status + recent log
  /check                   syntax/import check of project code
  /restart                 restart the bot itself
  /fix <描述>               AI code fix with auto-rollback (can attach screenshot)
  /rollback                restore the latest fix backup
  /pc <指令>                control the computer (click/type/open apps)
  /dev <需求>               develop a new feature (AI writes + deploys, auto-rollback)
"""
import io
import os
import sys
import threading
import time
from datetime import date, datetime, timedelta

import config
import localops
import nlp
import outlook_graph as g
import pc
import schedule_card as sc
import tg
import todo

HERE = os.path.dirname(os.path.abspath(__file__))
LOG = os.path.join(HERE, "logs", "bot.log")


def log(*a):
    line = " ".join(str(x) for x in a)
    print(f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {line}", flush=True)


def parse_date(arg):
    today = date.today()
    if not arg:
        return today + timedelta(days=1)
    try:
        return date.fromisoformat(arg)          # YYYY-MM-DD
    except ValueError:
        m, d = arg.split("-")
        return date(today.year, int(m), int(d))  # MM-DD


def format_inbox(n):
    msgs = g.fetch_inbox(n)
    if not msgs:
        return "📭 没有未读邮件"
    lines = [f"📬 未读邮件 {len(msgs)} 封："]
    for i, m in enumerate(msgs, 1):
        att = " 📎" if m["hasAttachments"] else ""
        imp = " 🔴" if m["importance"] == "high" else ""
        lines.append(f"{i}. {m['subject']}{imp}{att}")
        lines.append(f"   {m['sender']} · {m['received']:%m-%d %H:%M}")
    return "\n".join(lines)


def help_text():
    return (
        "🤖 办公助手命令：\n"
        "/today — 今天日程长图\n"
        "/tomorrow — 明天日程长图\n"
        "/schedule [YYYY-MM-DD] — 指定日期日程（默认明天）\n"
        "/inbox [n] — 最近 n 封未读邮件（默认 10）\n"
        "/todo add <内容> — 添加待办\n"
        "/todo list — 查看待办\n"
        "/todo done <id> — 完成待办\n"
        "/todo del <id> — 删除待办\n\n"
        "🛠 本机自维护：\n"
        "/log [n] — 看机器人日志\n"
        "/status — 机器人状态\n"
        "/check — 代码检查\n"
        "/restart — 重启机器人\n"
        "/fix <描述> — AI 修复 bug（可附截图，自动回滚）\n"
        "/rollback — 回滚上次修复\n\n"
        "🖥 电脑控制：\n"
        "/pc <指令> — 操作本机（打开应用/点击/输入）\n\n"
        "🧩 自我扩展：\n"
        "/dev <需求> — 开发新功能（AI 写代码+部署，自动回滚）\n\n"
        "💬 也可以直接说人话，比如：\n"
        "「明天有什么安排」「看看未读邮件」「看看日志」\n"
        "「帮我修个 bug：日程生成的图片里日期错了」\n"
        "「帮我控制电脑：打开备忘录，写一条待办」\n"
        "「帮我开发一个功能：每天下午5点提醒我喝水」"
    )


def do_schedule(tg_client, chat_id, target):
    tg_client.send_message(chat_id, "⏳ 正在生成日程…")
    out, caption, all_day, timed = sc.card_for(target)
    tg_client.send_photo(chat_id, out, caption)


def do_todo(tg_client, chat_id, arg):
    store = todo.TodoStore()
    sub, _, rest = arg.partition(" ")
    sub = sub.lower()
    if sub == "add":
        if not rest:
            tg_client.send_message(chat_id, "用法：/todo add <内容>")
            return
        tid = store.add(rest)
        tg_client.send_message(chat_id, f"✅ 已添加待办 #{tid}：{rest}")
    elif sub == "list":
        items = store.list()
        if not items:
            tg_client.send_message(chat_id, "📭 暂无待办")
            return
        lines = ["📋 待办："]
        for it in items:
            lines.append(f"{'✅' if it['done'] else '☐'} #{it['id']} {it['text']}（{it['created_at']}）")
        tg_client.send_message(chat_id, "\n".join(lines))
    elif sub == "done":
        if not rest.lstrip("-").isdigit():
            tg_client.send_message(chat_id, "用法：/todo done <id>")
            return
        ok = store.set_done(int(rest), True)
        tg_client.send_message(chat_id, f"✅ 已完成 #{rest}" if ok else f"⚠️ 没有找到 #{rest}")
    elif sub in ("del", "rm"):
        if not rest.lstrip("-").isdigit():
            tg_client.send_message(chat_id, "用法：/todo del <id>")
            return
        ok = store.delete(int(rest))
        tg_client.send_message(chat_id, f"🗑 已删除 #{rest}" if ok else f"⚠️ 没有找到 #{rest}")
    else:
        tg_client.send_message(chat_id, "用法：/todo add|list|done|del …")


def _prep_image(data):
    """图片过大时用 PIL 压缩到 1280 宽，返回 (bytes, mime)。"""
    if len(data) <= 3 * 1024 * 1024:
        return data, "image/jpeg"
    try:
        from PIL import Image
        img = Image.open(io.BytesIO(data)).convert("RGB")
        if img.width > 1280:
            img = img.resize((1280, int(img.height * 1280 / img.width)))
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=85)
        return buf.getvalue(), "image/jpeg"
    except Exception:
        return data, "image/jpeg"


def handle_nl(tg_client, chat_id, text, photo_file_id=None):
    """自然语言入口：用 DeepSeek(flash) 理解意图，再调用本机功能执行。

    带截图时用 flash 的视觉能力把截图内容并进意图（如 fix 的问题描述）。
    """
    image_data = None
    if photo_file_id:
        try:
            image_data, _ = _prep_image(tg_client.download_file(photo_file_id))
        except Exception as e:
            log("下载图片失败，忽略图片:", e)
    intent = nlp.parse_intent(text, image_data=image_data)
    action = (intent.get("action") or "chat").strip().lower()

    if action == "chat":
        reply = (intent.get("reply") or "").strip()
        tg_client.send_message(chat_id, reply or "我还没太明白，发 /help 看我能做什么。")
        return

    if action == "today":
        do_schedule(tg_client, chat_id, date.today())
    elif action == "tomorrow":
        do_schedule(tg_client, chat_id, date.today() + timedelta(days=1))
    elif action == "schedule":
        do_schedule(tg_client, chat_id, parse_date(str(intent.get("date") or "").strip()))
    elif action == "inbox":
        n = intent.get("n") or 10
        try:
            n = max(1, min(int(n), 30))
        except (TypeError, ValueError):
            n = 10
        tg_client.send_message(chat_id, format_inbox(n))
    elif action == "todo_add":
        t = str(intent.get("text") or "").strip()
        if not t:
            tg_client.send_message(chat_id, "要记什么内容呀？比如：记个待办「周五交报告」")
        else:
            do_todo(tg_client, chat_id, f"add {t}")
    elif action == "todo_list":
        do_todo(tg_client, chat_id, "list")
    elif action == "todo_done":
        do_todo(tg_client, chat_id, f"done {intent.get('id')}")
    elif action == "todo_del":
        do_todo(tg_client, chat_id, f"del {intent.get('id')}")
    elif action == "log":
        n = intent.get("n") or 20
        try:
            n = max(5, min(int(n), 200))
        except (TypeError, ValueError):
            n = 20
        tg_client.send_message(chat_id, localops.tail_log(n)[:3900])
    elif action == "status":
        tg_client.send_message(chat_id, localops.bot_status()[:3900])
    elif action == "check":
        tg_client.send_message(chat_id, localops.code_check()[:3900])
    elif action == "restart":
        tg_client.send_message(chat_id, "🔁 正在重启…")
        localops.restart_bot(verify=False)  # 这一步会杀掉本进程，新进程接手
    elif action == "fix":
        issue = str(intent.get("text") or "").strip()
        if not issue:
            tg_client.send_message(chat_id, "要修什么问题呀？描述一下现象（可以附截图）。")
        else:
            tg_client.send_message(chat_id, "🔧 正在分析问题（pro 模型，需要一会儿）…")
            result = localops.start_fix(chat_id, issue)
            tg_client.send_message(chat_id, result[:3900])
    elif action == "rollback":
        restored = localops.rollback_files()
        if not restored:
            tg_client.send_message(chat_id, "⚠️ 没有可回滚的备份")
        else:
            tg_client.send_message(chat_id, f"{restored}，正在重启…")
            localops.restart_bot(verify=False)  # 重启后新代码生效
    elif action == "pc":
        goal = str(intent.get("text") or "").strip()
        if not goal:
            tg_client.send_message(chat_id, "要我操作电脑做什么？比如：打开备忘录写一条待办")
        else:
            tg_client.send_message(chat_id, "🖥 开始操作电脑（截图逐步执行，最多 10 步）…")
            res = pc.run(goal, progress=lambda s: tg_client.send_message(chat_id, s))
            tg_client.send_message(chat_id, res["reply"][:3900])
            if res.get("shot") and os.path.exists(res["shot"]):
                tg_client.send_photo(chat_id, res["shot"], "📸 最后屏幕")
    elif action == "dev":
        goal = str(intent.get("text") or "").strip()
        if not goal:
            tg_client.send_message(chat_id, "想开发什么功能？描述一下需求，比如：每天下午5点提醒我喝水")
        else:
            tg_client.send_message(chat_id, "🧩 开始开发新功能（pro 模型写代码，需要一会儿）…")
            result = localops.start_dev(chat_id, goal)
            tg_client.send_message(chat_id, result[:3900])
    else:
        tg_client.send_message(chat_id, "我还没太明白，发 /help 看我能做什么。")


def handle(tg_client, msg):
    chat_id = msg["chat"]["id"]
    user_id = msg.get("from", {}).get("id")
    text = (msg.get("text") or msg.get("caption") or "").strip()
    photo = (msg.get("photo") or [None])[-1] if msg.get("photo") else None
    photo_file_id = photo["file_id"] if photo else None

    allowed = config.allowed_ids()
    if user_id not in allowed and chat_id not in allowed:
        log(f"未授权消息 user={user_id} chat={chat_id} text={text!r}")
        tg_client.send_message(chat_id,
            f"⛔ 未授权使用。你的 id：user={user_id}, chat={chat_id}；"
            "请把其中一个填进 .env 的 TELEGRAM_CHAT_ID 或 TELEGRAM_ALLOWED_IDS")
        return
    if not text:
        return

    if not text.startswith("/"):
        try:
            handle_nl(tg_client, chat_id, text, photo_file_id=photo_file_id)
        except Exception as e:
            log("自然语言处理出错:", repr(e))
            tg_client.send_message(chat_id, f"⚠️ 出错了：{e}")
        return

    cmd, _, arg = text.partition(" ")
    cmd = cmd.lower().strip()
    if "@" in cmd:  # /cmd@YourBot -> /cmd
        cmd = cmd.split("@", 1)[0]
    arg = arg.strip()

    try:
        if cmd in ("/start", "/help"):
            tg_client.send_message(chat_id, help_text())
        elif cmd == "/today":
            do_schedule(tg_client, chat_id, date.today())
        elif cmd == "/tomorrow":
            do_schedule(tg_client, chat_id, date.today() + timedelta(days=1))
        elif cmd in ("/schedule", "/s", "/day"):
            do_schedule(tg_client, chat_id, parse_date(arg))
        elif cmd == "/inbox":
            n = int(arg) if arg.lstrip("-").isdigit() else 10
            n = max(1, min(n, 30))
            tg_client.send_message(chat_id, format_inbox(n))
        elif cmd == "/todo":
            do_todo(tg_client, chat_id, arg)
        elif cmd == "/log":
            n = int(arg) if arg.lstrip("-").isdigit() else 20
            n = max(5, min(n, 200))
            tg_client.send_message(chat_id, localops.tail_log(n)[:3900])
        elif cmd == "/status":
            tg_client.send_message(chat_id, localops.bot_status()[:3900])
        elif cmd == "/check":
            tg_client.send_message(chat_id, localops.code_check()[:3900])
        elif cmd == "/restart":
            tg_client.send_message(chat_id, "🔁 正在重启…")
            localops.restart_bot(verify=False)  # 本进程在此被杀，新进程接手
        elif cmd == "/fix":
            if not arg:
                tg_client.send_message(chat_id, "用法：/fix <问题描述>（可附截图）")
            else:
                tg_client.send_message(chat_id, "🔧 正在分析问题（pro 模型，需要一会儿）…")
                result = localops.start_fix(chat_id, arg)
                tg_client.send_message(chat_id, result[:3900])
        elif cmd == "/rollback":
            restored = localops.rollback_files()
            if not restored:
                tg_client.send_message(chat_id, "⚠️ 没有可回滚的备份")
            else:
                tg_client.send_message(chat_id, f"{restored}，正在重启…")
                localops.restart_bot(verify=False)
        elif cmd == "/pc":
            if not arg:
                tg_client.send_message(chat_id, "用法：/pc <指令>，例如 /pc 打开备忘录，写一条待办")
            else:
                tg_client.send_message(chat_id, "🖥 开始操作电脑（截图逐步执行，最多 10 步）…")
                res = pc.run(arg, progress=lambda s: tg_client.send_message(chat_id, s))
                tg_client.send_message(chat_id, res["reply"][:3900])
                if res.get("shot") and os.path.exists(res["shot"]):
                    tg_client.send_photo(chat_id, res["shot"], "📸 最后屏幕")
        elif cmd == "/dev":
            if not arg:
                tg_client.send_message(chat_id, "用法：/dev <功能需求>，例如 /dev 每天下午5点提醒我喝水")
            else:
                tg_client.send_message(chat_id, "🧩 开始开发新功能（pro 模型写代码，需要一会儿）…")
                result = localops.start_dev(chat_id, arg)
                tg_client.send_message(chat_id, result[:3900])
        else:
            tg_client.send_message(chat_id, "未知命令，发 /help 看用法；也可以直接说人话，比如「明天有什么安排」")
    except SystemExit as e:
        tg_client.send_message(chat_id, f"⚠️ {e}")
    except Exception as e:
        log("处理命令出错:", repr(e))
        tg_client.send_message(chat_id, f"⚠️ 出错了：{e}")


# ---- daily next-day schedule push (20:30 local, retry every 15 min) ----

def last_sent():
    p = os.path.join(HERE, "state", "last_sent.txt")
    if os.path.exists(p):
        with open(p) as f:
            return f.read().strip()
    return ""


def set_last_sent(v):
    p = os.path.join(HERE, "state", "last_sent.txt")
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w") as f:
        f.write(v)


def daily_push(tg_client):
    today = date.today()
    if last_sent() == today.isoformat():
        return
    chat = config.chat_id()
    if not chat:
        log("缺少 TELEGRAM_CHAT_ID，跳过每日推送")
        return
    target = today + timedelta(days=1)
    out, caption, _, _ = sc.card_for(target)
    tg_client.send_photo(chat, out, caption)
    set_last_sent(today.isoformat())
    log("每日推送成功:", target)


def scheduler(tg_client):
    hh, mm = config.daily_time()
    while True:
        now = datetime.now()
        target = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if target <= now:
            target += timedelta(days=1)
        wait = max(1, (target - now).total_seconds())
        log(f"每日推送计划在 {target:%Y-%m-%d %H:%M}（约 {wait/60:.0f} 分钟后）")
        time.sleep(wait)
        for attempt in range(6):
            try:
                daily_push(tg_client)
                break
            except Exception as e:
                log(f"每日推送失败（第 {attempt + 1} 次）:", e)
                if attempt < 5:
                    time.sleep(15 * 60)


def main():
    config.load_env()
    os.makedirs(os.path.dirname(LOG), exist_ok=True)

    # 电报轮询开关：OFFICE_TELEGRAM_POLL=0 时只跑每日推送，不做 get_updates 长轮询。
    # 境外网络不可达时可关掉，避免每 5 秒重试刷爆日志。
    poll_enabled = (os.environ.get("OFFICE_TELEGRAM_POLL", "1").strip().lower()
                    not in ("0", "false", "no", "off"))
    if not poll_enabled:
        log("电报命令轮询已禁用（OFFICE_TELEGRAM_POLL=0），仅保留每日推送调度")

    tg_client = tg.Telegram()
    me = tg_client.get_me()
    log(f"机器人已启动 @{me.get('username')} (id={me.get('id')})")

    threading.Thread(target=scheduler, args=(tg_client,), daemon=True).start()

    if not poll_enabled:
        # 无轮询模式下让进程常驻，仅调度线程工作
        while True:
            time.sleep(3600)

    offset = None
    while True:
        try:
            for upd in tg_client.get_updates(offset, timeout=50):
                offset = upd["update_id"] + 1
                msg = upd.get("message")
                if not msg:
                    continue
                try:
                    handle(tg_client, msg)
                except Exception as e:
                    log("处理消息出错:", repr(e))
        except Exception as e:
            log("轮询错误，5 秒后重试:", e)
            time.sleep(5)


if __name__ == "__main__":
    main()
