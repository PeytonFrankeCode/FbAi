import urllib.request,urllib.error,json
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
for p,b in (("/api/growth/visit",{"src":"not a real source !!"}),("/api/growth/ads",{"r":"none"})):
    try: r=urllib.request.urlopen(urllib.request.Request(B+p,data=json.dumps(b).encode(),headers={"Content-Type":"application/json","User-Agent":"Mozilla/5.0"}),timeout=40); print("OUT",p,r.status)
    except urllib.error.HTTPError as e: print("OUT",p,e.code,e.read()[:200])
def g(p):
    try: r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0"}),timeout=60); return r.status,r.read().decode()
    except urllib.error.HTTPError as e: return e.code,""
for p,w in (("/baseball/sets/2026-topps-chrome-update-sapphire-baseball/","Padparadscha"),("/data/checklists-basketball/2024-25-panini-uconn-basketball.json","Paige Bueckers"),("/data/checklists/2025-panini-immaculate-football.json","Past and Present Materials")): s,b=g(p); print("OUT",p,s,b.count(w))
