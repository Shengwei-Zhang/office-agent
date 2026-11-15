#!/usr/bin/env python3
"""Minimal Microsoft Graph calendar client (stdlib only).

Usage:
  python3 outlook_graph.py login            # device-code sign-in
  python3 outlook_graph.py day [YYYY-MM-DD] # agenda for a day (default: tomorrow)
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

# Microsoft Graph Command Line Tools (Microsoft first-party public client)
CLIENT_ID = "14d82eec-204b-4c2f-b7e8-296a70dab67e"
AUTHORITY = "https://login.microsoftonline.com/consumers/oauth2/v2.0"
SCOPE = "Calendars.ReadWrite offline_access"
GRAPH = "https://graph.microsoft.com/v1.0"
TOKEN_FILE = os.path.expanduser(os.environ.get("OUTLOOK_TOKEN_FILE", "~/.config/outlook_graph/token.json"))
TOKEN_DIR = os.path.dirname(TOKEN_FILE)
# Only these calendars are read; override with OUTLOOK_CALENDARS="a,b"
CALENDARS = [c for c in os.environ.get("OUTLOOK_CALENDARS", "日程安排").split(",") if c]
WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]


def _post(url, data, retries=5):
    body = urllib.parse.urlencode(data).encode()
    for attempt in range(retries):
        req = urllib.request.Request(url, data=body)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            return json.load(e)
        except (urllib.error.URLError, OSError) as e:
            if attempt == retries - 1:
                raise
            print(f"网络错误，重试中 ({attempt + 1}/{retries}): {e}", file=sys.stderr, flush=True)
            time.sleep(3)


def _save(tok):
    os.makedirs(TOKEN_DIR, mode=0o700, exist_ok=True)
    tok["expires_at"] = time.time() + int(tok.get("expires_in", 3600)) - 60
    fd = os.open(TOKEN_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(tok, f)


def login():
    d = _post(f"{AUTHORITY}/devicecode", {"client_id": CLIENT_ID, "scope": SCOPE})
    if "device_code" not in d:
        sys.exit(f"devicecode error: {d}")
    print(f"请在浏览器打开 {d['verification_uri']} 并输入验证码: {d['user_code']}", flush=True)
    deadline = time.time() + int(d.get("expires_in", 900))
    interval = int(d.get("interval", 5))
    while time.time() < deadline:
        time.sleep(interval)
        t = _post(f"{AUTHORITY}/token", {
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            "client_id": CLIENT_ID,
            "device_code": d["device_code"],
        })
        if "access_token" in t:
            _save(t)
            print("登录成功，令牌已保存。", flush=True)
            return
        err = t.get("error")
        if err == "slow_down":
            interval += 5
        elif err != "authorization_pending":
            sys.exit(f"登录失败: {t}")
    sys.exit("验证码已过期，请重新运行 login。")


def token():
    if not os.path.exists(TOKEN_FILE):
        sys.exit("未登录，请先运行: python3 outlook_graph.py login")
    with open(TOKEN_FILE) as f:
        tok = json.load(f)
    if time.time() < tok.get("expires_at", 0):
        return tok["access_token"]
    t = _post(f"{AUTHORITY}/token", {
        "grant_type": "refresh_token",
        "client_id": CLIENT_ID,
        "refresh_token": tok["refresh_token"],
        "scope": SCOPE,
    })
    if "access_token" not in t:
        sys.exit(f"刷新令牌失败，请重新 login: {t.get('error_description', t)}")
    _save(t)
    return t["access_token"]


def graph_get(path, params=None):
    url = path if path.startswith("http") else GRAPH + path
    if params:
        url += "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {token()}",
        "Prefer": 'outlook.timezone="UTC"',
    })
    with urllib.request.urlopen(req) as r:
        return json.load(r)


def graph_all(path, params=None):
    d = graph_get(path, params)
    items = d.get("value", [])
    while "@odata.nextLink" in d:
        d = graph_get(d["@odata.nextLink"])
        items += d.get("value", [])
    return items


def _utc(s):
    return datetime.fromisoformat(s[:26]).replace(tzinfo=timezone.utc)


def _dur(minutes):
    h, m = divmod(int(minutes), 60)
    return " ".join(p for p in (f"{h}h" if h else "", f"{m}m" if m else "") if p) or "0m"


# Outlook category preset colours (approximate Outlook palette)
PRESET_HEX = {
    "preset0": "#E74C3C", "preset1": "#F39C3D", "preset2": "#A0522D", "preset3": "#F5D547",
    "preset4": "#5BBF5B", "preset5": "#2BB5A8", "preset6": "#9AA33A", "preset7": "#4A90E2",
    "preset8": "#9B59B6", "preset9": "#C2185B", "preset10": "#5D7B93", "preset11": "#3E4A59",
    "preset12": "#8E8E93", "preset13": "#5A5A5E", "preset14": "#2C2C2E", "preset15": "#B71C1C",
    "preset16": "#E65100", "preset17": "#795548", "preset18": "#C9A400", "preset19": "#2E7D32",
    "preset20": "#00796B", "preset21": "#6B7A1F", "preset22": "#1565C0", "preset23": "#6A1B9A",
    "preset24": "#880E4F",
}


def category_colors():
    try:
        return {m["displayName"]: PRESET_HEX.get(m["color"], "#8E8E93")
                for m in graph_all("/me/outlook/masterCategories")}
    except urllib.error.HTTPError:
        return {}


def fetch_day(target):
    """Return (all_day, timed) event lists overlapping the local calendar day."""
    local_tz = datetime.now().astimezone().tzinfo
    start = datetime(target.year, target.month, target.day, tzinfo=local_tz)
    end = start + timedelta(days=1)
    params = {
        "startDateTime": start.astimezone(timezone.utc).isoformat(),
        "endDateTime": end.astimezone(timezone.utc).isoformat(),
        "$select": "subject,start,end,isAllDay,location,isCancelled,showAs,categories",
        "$top": "200",
    }
    cat_colors = category_colors()
    all_day, timed = [], []
    for cal in graph_all("/me/calendars", {"$select": "id,name,hexColor"}):
        if cal["name"] not in CALENDARS:
            continue
        cal_color = cal.get("hexColor") or "#e67e22"
        for e in graph_all(f"/me/calendars/{cal['id']}/calendarView", params):
            if e.get("isCancelled"):
                continue
            e["_cal"] = cal["name"]
            # Outlook rule: first category's colour wins, otherwise calendar colour
            cats = [c for c in e.get("categories") or [] if c in cat_colors]
            e["_cat"] = cats[0] if cats else ""
            e["_color"] = cat_colors[cats[0]] if cats else cal_color
            if e["isAllDay"]:
                s = date.fromisoformat(e["start"]["dateTime"][:10])
                t = date.fromisoformat(e["end"]["dateTime"][:10])
                e["_span"] = f"{(t - s).days}d"
                all_day.append(e)
            else:
                s = _utc(e["start"]["dateTime"]).astimezone(local_tz)
                t = _utc(e["end"]["dateTime"]).astimezone(local_tz)
                e["_s"], e["_dur"] = s, _dur((t - s).total_seconds() // 60)
                timed.append(e)
    for e in all_day + timed:
        e["_loc"] = ((e.get("location") or {}).get("displayName") or "").strip()
    all_day.sort(key=lambda x: (-int(x["_span"][:-1]), x["subject"]))
    timed.sort(key=lambda x: x["_s"])
    return all_day, timed


def day_label(target):
    if target == date.today() + timedelta(days=1):
        return "明天"
    if target == date.today():
        return "今天"
    if target == date.today() - timedelta(days=1):
        return "昨天"
    return ""


def day(target):
    all_day, timed = fetch_day(target)
    label = "明天" if target == date.today() + timedelta(days=1) else (
        "今天" if target == date.today() else "")
    head = f"{target.month}月{target.day}日 {WEEKDAYS[target.weekday()]}"
    print(f"{label + ' · ' if label else ''}{head}")
    print("─" * 48)
    for e in all_day:
        print(f"全天   {e['_span']:>6}  ● {e['subject']}   [{e['_cal']}]")
        if e["_loc"]:
            print(f"{'':15}📍 {e['_loc']}")
    for e in timed:
        print(f"{e['_s']:%H:%M}  {e['_dur']:>6}  ● {e['subject']}   [{e['_cal']}]")
        if e["_loc"]:
            print(f"{'':15}📍 {e['_loc']}")
    if not all_day and not timed:
        print("（无日程）")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "day"
    if cmd == "login":
        login()
    elif cmd == "day":
        d = date.fromisoformat(sys.argv[2]) if len(sys.argv) > 2 else date.today() + timedelta(days=1)
        day(d)
    else:
        sys.exit(__doc__)
