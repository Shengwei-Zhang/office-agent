"""Create an all-day event directly in OUTLOOK_CALENDARS[0].

Usage: python scripts/cal_create_allday.py YYYY-MM-DD "subject" ["location"]
"""
import json, sys, urllib.request
from datetime import date, timedelta
import outlook_graph as og

d = date.fromisoformat(sys.argv[1])
subject = sys.argv[2]
loc = sys.argv[3] if len(sys.argv) > 3 else ""
target_name = og.CALENDARS[0]
cals = {c["name"]: c["id"] for c in og.graph_all("/me/calendars", {"$select": "id,name"})}
cid = cals[target_name]
payload = {
    "subject": subject,
    "body": {"contentType": "Text", "content": subject},
    "start": {"dateTime": f"{d.isoformat()}T00:00:00", "timeZone": "Asia/Shanghai"},
    "end": {"dateTime": f"{(d + timedelta(days=1)).isoformat()}T00:00:00", "timeZone": "Asia/Shanghai"},
    "isAllDay": True,
}
if loc:
    payload["location"] = {"displayName": loc}
req = urllib.request.Request(og.GRAPH + f"/me/calendars/{cid}/events",
                             data=json.dumps(payload).encode(),
                             headers={"Authorization": "Bearer " + og.token(),
                                      "Content-Type": "application/json"}, method="POST")
with urllib.request.urlopen(req, timeout=60) as r:
    ev = json.load(r)
print("created", ev.get("subject"), ev.get("start"), "cal:", target_name, ev.get("id", "")[-8:])
