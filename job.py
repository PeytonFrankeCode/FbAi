import urllib.request,json
d=json.loads(urllib.request.urlopen(urllib.request.Request("https://the-card-huddle.thecardhuddleoffical.workers.dev/data/checklists-baseball/2026-topps-black-white-baseball.json",headers={"User-Agent":"Mozilla/5.0"}),timeout=60).read())
print("OUT",sum(len(s["cards"]) for s in d["sets"]),sum(c["player"]=="Shohei Ohtani" for s in d["sets"] for c in s["cards"]))
