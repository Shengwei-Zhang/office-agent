#!/usr/bin/env python3
"""Export Outlook calendars (OUTLOOK_CALENDARS, all of them) to an .ics file.

Usage:
  PYTHONPATH=/Users/zhangsw/office-agent .venv/bin/python scripts/export_ics.py \
      --from 2026-11-01 --to 2027-05-01 [--out path.ics] [--cal 日程安排]

Rules:
  * cross-calendar de-dup key = (subject, start, end, allDay)
  * timed events -> TZID:Asia/Shanghai, local time
  * all-day events -> VALUE=DATE (end is exclusive)
  * CRLF only once per line (avoid \r\r\n)
"""
import argparse
import hashlib
import re
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, "/Users/zhangsw/office-agent")
import outlook_graph as og  # noqa: E402

TZ = "Asia/Shanghai"
DEFAULT_OUT = "/Users/zhangsw/office-agent/workspace/outlook_calendar_export.ics"


def esc(value):
    s = (value or "").replace("\\", "\\\\").replace(";", "\\;")
    s = s.replace(",", "\\,").replace("\r", "").replace("\n", "\\n")
    return s


def parse_day(text, field):
    try:
        return datetime.strptime(text, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        sys.exit(f"--{field} must be YYYY-MM-DD")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--from", dest="start", required=True)
    ap.add_argument("--to", dest="end", required=True)
    ap.add_argument("--out", default=DEFAULT_OUT)
    ap.add_argument("--cal", action="append", default=None,
                    help="limit to these calendar names (default: OUTLOOK_CALENDARS)")
    args = ap.parse_args()

    start = parse_day(args.start, "from")
    end = parse_day(args.end, "to")
    wanted = args.cal or og.CALENDARS
    params = {
        "startDateTime": start.isoformat(),
        "endDateTime": end.isoformat(),
        "$select": "id,subject,start,end,isAllDay,location,body,isCancelled",
        "$top": "200",
    }

    local = datetime.now().astimezone().tzinfo
    rows, seen = [], set()
    for cal in og.graph_all("/me/calendars", {"$select": "id,name"}):
        if cal["name"] not in wanted:
            continue
        for e in og.graph_all(f"/me/calendars/{cal['id']}/calendarView", params):
            if e.get("isCancelled"):
                continue
            subject = (e.get("subject") or "").strip()
            if not subject:
                continue
            if e.get("isAllDay"):
                s, t = e["start"]["dateTime"][:10], e["end"]["dateTime"][:10]
            else:
                s_dt = og._utc(e["start"]["dateTime"]).astimezone(local)
                t_dt = og._utc(e["end"]["dateTime"]).astimezone(local)
                s, t = s_dt.strftime("%Y%m%dT%H%M%S"), t_dt.strftime("%Y%m%dT%H%M%S")
            key = (subject, s, t, bool(e.get("isAllDay")))
            if key in seen:
                continue
            seen.add(key)
            desc = re.sub(r"<[^>]+>", "", ((e.get("body") or {}).get("content") or ""))
            rows.append({
                "subject": subject, "start": s, "end": t,
                "all_day": bool(e.get("isAllDay")),
                "loc": ((e.get("location") or {}).get("displayName") or "").strip(),
                "desc": desc.strip(),
            })

    rows.sort(key=lambda r: r["start"])
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//OpenClaw//Outlook Export//CN",
        "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:Outlook 日程安排",
        "X-WR-TIMEZONE:" + TZ, "BEGIN:VTIMEZONE", "TZID:" + TZ,
        "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0800",
        "TZOFFSETTO:+0800", "TZNAME:CST", "END:STANDARD", "END:VTIMEZONE",
    ]
    for r in rows:
        uid = hashlib.sha1("|".join([r["subject"], r["start"], r["end"]]).encode()).hexdigest()[:24]
        lines += ["BEGIN:VEVENT", f"UID:{uid}@openclaw.local", f"DTSTAMP:{stamp}"]
        if r["all_day"]:
            lines += [f"DTSTART;VALUE=DATE:{r['start'].replace('-', '')}",
                      f"DTEND;VALUE=DATE:{r['end'].replace('-', '')}"]
        else:
            lines += [f"DTSTART;TZID={TZ}:{r['start']}", f"DTEND;TZID={TZ}:{r['end']}"]
        lines.append("SUMMARY:" + esc(r["subject"]))
        if r["loc"]:
            lines.append("LOCATION:" + esc(r["loc"]))
        if r["desc"]:
            lines.append("DESCRIPTION:" + esc(r["desc"][:500]))
        lines.append("END:VEVENT")
    lines.append("END:VCALENDAR")

    data = "\r\n".join(lines) + "\r\n"
    with open(args.out, "w", encoding="utf-8", newline="") as f:
        f.write(data)
    raw = open(args.out, "rb").read()
    assert b"\r\r" not in raw, "double CR in output"
    print(f"events={len(rows)} calendars={','.join(wanted)} out={args.out} bytes={len(raw)}")


if __name__ == "__main__":
    main()
