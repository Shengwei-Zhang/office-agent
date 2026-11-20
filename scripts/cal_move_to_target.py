"""Move/clean overflow: ensure events matching a subject live in OUTLOOK_CALENDARS[0] only.

Usage: python scripts/cal_move_to_target.py YYYY-MM-DD "substring"
"""
import json, sys, urllib.request
from datetime import date, datetime, timedelta, timezone
import outlook_graph as og

d = date.fromisoformat(sys.argv[1])
needle = sys.argv[2]
tz = datetime.now().astimezone().tzinfo
s = datetime(d.year, d.month, d.day, tzinfo=tz)
params = {"startDateTime": s.astimezone(timezone.utc).isoformat(),
          "endDateTime": (s + timedelta(days=1)).astimezone(timezone.utc).isoformat(),
          "$select": "id,subject,start,end,isAllDay,location", "$top": "200"}
target_name = og.CALENDARS[0]
cals = {c["name"]: c["id"] for c in og.graph_all("/me/calendars", {"$select": "id,name"})}
found = {}
for name, cid in cals.items():
    for e in og.graph_all(f"/me/calendars/{cid}/calendarView", params):
        if needle.lower() in (e.get("subject") or "").lower():
            found.setdefault(name, []).append(e)
print({k: [x["subject"] for x in v] for k, v in found.items()})
if target_name in found or not found:
    print("target already has it (or nothing found); no move")
else:
    src_name, evs = next(iter(found.items()))
    for e in evs:
        payload = {"subject": e["subject"], "start": e["start"], "end": e["end"],
                   "isAllDay": e["isAllDay"], "location": e.get("location") or {}}
        req = urllib.request.Request(og.GRAPH + f"/me/calendars/{cals[target_name]}/events",
                                     data=json.dumps(payload).encode(),
                                     headers={"Authorization": "Bearer " + og.token(),
                                              "Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=60) as r:
            new = json.load(r)
        print("copied ->", target_name, new.get("id", "")[-10:])
        dreq = urllib.request.Request(og.GRAPH + f"/me/calendars/{cals[src_name]}/events/{e['id']}",
                                      headers={"Authorization": "Bearer " + og.token()}, method="DELETE")
        with urllib.request.urlopen(dreq, timeout=60) as r2:
            print("deleted from", src_name, r2.status)
