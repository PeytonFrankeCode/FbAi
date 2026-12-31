import urllib.request,urllib.error,json
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
for p,b in (("/api/growth/visit",{"src":"not a real source !!"}),("/api/growth/ads",{"r":"none"})):
    try: r=urllib.request.urlopen(urllib.request.Request(B+p,data=json.dumps(b).encode(),headers={"Content-Type":"application/json","User-Agent":"Mozilla/5.0"}),timeout=40); print("OUT",p,r.status)
    except urllib.error.HTTPError as e: print("OUT",p,e.code,e.read()[:200])
def g(p):
for p in ("/data/checklists-baseball/2026-topps-chrome-update-sapphire-baseball.json","/api/checklist?id=2026-topps-chrome-update-sapphire-baseball","/growth.js","/"):
    r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0"}),timeout=60); b=r.read().decode(); print("OUT",p,r.status,r.headers.get("content-type"),b.count("Padparadscha"),b.count("growth.js"),b[:60].replace(chr(10)," "))
