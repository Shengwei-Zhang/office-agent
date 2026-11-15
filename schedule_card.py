#!/usr/bin/env python3
"""Render a day's Outlook agenda as a phone-style long screenshot and
optionally send it to Telegram.

Usage:
  python3 schedule_card.py [YYYY-MM-DD] [--send] [--out FILE]
  (default date: tomorrow)
"""
import argparse
import html
import os
import subprocess
import sys
import tempfile
from datetime import date, timedelta

import requests
from PIL import Image

import outlook_graph as g

HERE = os.path.dirname(os.path.abspath(__file__))
CHROME = os.environ.get("CHROME_BIN", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
WIDTH = 540          # CSS px; rendered at 2x -> 1080px wide
SCALE = 2
BG = (0, 0, 0)
WEEK = ["一", "二", "三", "四", "五", "六", "日"]

PIN_SVG = ('<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
           'stroke-width="2"><path d="M12 22s7-6.3 7-12a7 7 0 1 0-14 0c0 5.7 7 12 7 12z"/>'
           '<circle cx="12" cy="10" r="2.5"/></svg>')

CSS = """
*{box-sizing:border-box;margin:0;padding:0}
body{background:#000;color:#fff;width:%dpx;
 font-family:-apple-system,"PingFang SC","Hiragino Sans GB","Noto Sans CJK SC","Noto Sans SC",sans-serif;-webkit-font-smoothing:antialiased}
.top{background:#1c1c1e;border-radius:0 0 22px 22px;padding:26px 20px 18px}
.title{display:flex;align-items:center;gap:12px;font-size:34px;font-weight:700}
.logo{width:40px;height:40px;border-radius:50%%;background:#fff;display:flex;align-items:center;justify-content:center}
.logo i{display:block;width:20px;height:18px;border-radius:4px;background:#000;border-top:5px solid #000;box-shadow:inset 0 3px 0 #fff}
.week{display:grid;grid-template-columns:repeat(7,1fr);text-align:center;margin-top:22px}
.week .wd{font-size:14px;font-weight:600;color:#ddd;margin-bottom:14px}
.week .d{font-size:20px;width:44px;height:44px;line-height:44px;margin:0 auto;border-radius:50%%;color:#eee}
.week .d.today{background:#3a3a3c}
.week .d.sel{background:#3b8cf6;color:#fff;font-weight:600}
.grab{width:46px;height:4px;border-radius:2px;background:#48484a;margin:14px auto 0}
.sub{color:#8e8e93;font-size:18px;padding:18px 20px 10px}
.row{display:grid;grid-template-columns:78px 22px 1fr;align-items:start;padding:14px 20px 14px;border-bottom:1px solid #1f1f22}
.t{font-size:15px;letter-spacing:.3px;color:#f2f2f2;line-height:22px}
.t small{display:block;color:#8e8e93;font-size:14px;margin-top:3px}
.dot{width:12px;height:12px;border-radius:50%%;margin-top:5px}
.row.hl{border-left:5px solid var(--c);padding-left:15px}
.row.hl .s{font-weight:600}
.s{font-size:18px;line-height:24px;word-break:break-word}
.cal{color:#636366;font-size:12px;margin-top:3px}
.loc{display:flex;align-items:center;gap:5px;color:#a1a1a6;font-size:15px;margin-top:6px}
.loc svg{flex:none}
.empty{color:#8e8e93;text-align:center;padding:60px 0;font-size:16px}
.foot{color:#48484a;font-size:12px;text-align:center;padding:22px 0 26px}
""" % WIDTH


def _row(time_txt, sub_txt, color, e, show_cal):
    loc = (f'<div class="loc">{PIN_SVG}<span>{html.escape(e["_loc"])}</span></div>'
           if e["_loc"] else "")
    hl = (f' hl" style="--c:{color};background:{color}26' if e.get("_cat") else '')
    return (f'<div class="row{hl}"><div class="t">{time_txt}<small>{sub_txt}</small></div>'
            f'<div class="dot" style="background:{color}"></div>'
            f'<div><div class="s">{html.escape(e["subject"] or "(无标题)")}</div>{loc}'
            + (f'<div class="cal">{html.escape(e["_cal"])}</div>' if show_cal else '')
            + '</div></div>')


def build_html(target, all_day, timed):
    show_cal = len({e["_cal"] for e in all_day + timed}) > 1
    monday = target - timedelta(days=target.weekday())
    week = "".join(f'<div class="wd">{w}</div>' for w in WEEK)
    for i in range(7):
        d = monday + timedelta(days=i)
        cls = "sel" if d == target else ("today" if d == date.today() else "")
        week += f'<div><div class="d {cls}">{d.day}</div></div>'
    label = g.day_label(target)
    sub = f"{label + ' · ' if label else ''}周{WEEK[target.weekday()]}, {target.month}月{target.day}日"
    rows = [_row("全天", e["_span"], e["_color"], e, show_cal) for e in all_day]
    rows += [_row(f"{e['_s']:%H:%M}", e["_dur"], e["_color"], e, show_cal) for e in timed]
    body = "".join(rows) or '<div class="empty">当天没有日程</div>'
    n_loc = sum(1 for e in all_day + timed if e["_loc"])
    return (f'<!doctype html><html><head><meta charset="utf-8"><style>{CSS}</style></head><body>'
            f'<div class="top"><div class="title"><div class="logo"><i></i></div>'
            f'{target.year}年{target.month}月</div><div class="week">{week}</div>'
            f'<div class="grab"></div></div><div class="sub">{sub}</div>{body}'
            f'<div class="foot">共 {len(all_day) + len(timed)} 项 · {n_loc} 项有地点 · 来自 Outlook</div>'
            f'</body></html>')


def render(html_text, out_png):
    with tempfile.TemporaryDirectory() as td:
        page = os.path.join(td, "card.html")
        with open(page, "w", encoding="utf-8") as f:
            f.write(html_text)
        raw = os.path.join(td, "raw.png")
        profile = os.path.join(td, "profile")
        os.makedirs(profile, exist_ok=True)
        subprocess.run([CHROME, "--headless=new", "--no-sandbox", "--disable-gpu",
                        "--disable-crashpad", "--disable-breakpad", "--hide-scrollbars",
                        f"--user-data-dir={profile}",
                        f"--force-device-scale-factor={SCALE}", f"--window-size={WIDTH},6000",
                        "--default-background-color=000000ff", f"--screenshot={raw}",
                        f"file://{page}"], check=True, capture_output=True, timeout=60)
        img = Image.open(raw).convert("RGB")
    # Crop trailing black background
    px = img.load()
    w, h = img.size
    bottom = h - 1
    while bottom > 0 and all(px[x, bottom] == BG for x in range(0, w, 7)):
        bottom -= 1
    img.crop((0, 0, w, min(h, bottom + 30 * SCALE))).save(out_png, optimize=True)
    return out_png


def load_env():
    path = os.path.join(HERE, ".env")
    if os.path.exists(path):
        with open(path) as f:
            for line in f:
                if "=" in line and not line.lstrip().startswith("#"):
                    k, v = line.strip().split("=", 1)
                    os.environ.setdefault(k, v.strip().strip('"\''))


def send_telegram(png, caption):
    load_env()
    token, chat = os.environ.get("TELEGRAM_BOT_TOKEN"), os.environ.get("TELEGRAM_CHAT_ID")
    if not (token and chat):
        sys.exit("缺少 TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID")
    w, h = Image.open(png).size
    # sendPhoto limits: w+h <= 10000 and ratio <= 20; otherwise send as document (no compression)
    method, field = ("sendPhoto", "photo") if (w + h <= 10000 and h / w <= 20) else ("sendDocument", "document")
    try:
        with open(png, "rb") as f:
            r = requests.post(f"https://api.telegram.org/bot{token}/{method}",
                              data={"chat_id": chat, "caption": caption},
                              files={field: (os.path.basename(png), f, "image/png")}, timeout=60)
        d = r.json()
    except Exception as e:  # never leak token in error text
        sys.exit(f"Telegram 发送失败: {str(e).replace(token, '[REDACTED]')}")
    if not d.get("ok"):
        sys.exit(f"Telegram 发送失败: {d.get('description')}")
    print(f"已发送到 Telegram ({method}), message_id={d['result']['message_id']}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("date", nargs="?")
    ap.add_argument("--send", action="store_true")
    ap.add_argument("--out")
    a = ap.parse_args()
    target = date.fromisoformat(a.date) if a.date else date.today() + timedelta(days=1)
    all_day, timed = g.fetch_day(target)
    out = a.out or os.path.join(HERE, "output", f"schedule_{target}.png")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    render(build_html(target, all_day, timed), out)
    w, h = Image.open(out).size
    print(f"已生成 {out} ({w}x{h}), {len(all_day)} 项全天, {len(timed)} 项定时, "
          f"{sum(1 for e in all_day + timed if e['_loc'])} 项有地点")
    if a.send:
        label = g.day_label(target)
        send_telegram(out, f"📅 {label + ' ' if label else ''}{target.month}月{target.day}日 "
                           f"周{WEEK[target.weekday()]} 日程")


if __name__ == "__main__":
    main()
