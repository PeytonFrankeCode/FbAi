import urllib.request,urllib.error,json
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
for p,b in (("/api/growth/visit",{"src":"not a real source !!"}),("/api/growth/ads",{"r":"none"}),("/api/sold-prices",{}),("/api/direct-search",{})):
    try: r=urllib.request.urlopen(urllib.request.Request(B+p,data=json.dumps(b).encode(),headers={"Content-Type":"application/json","User-Agent":"Mozilla/5.0"}),timeout=40); print("OUT",p,r.status)
    except urllib.error.HTTPError as e: print("OUT",p,e.code,e.read()[:200])
