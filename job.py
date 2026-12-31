import urllib.request,urllib.error
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
for p in ("/data/checklists-baseball/2026-topps-chrome-update-sapphire-baseball.json","/baseball/2026-topps-chrome-update-sapphire-baseball/","/baseball/2026-topps-chrome-update-series-baseball/"):
    try: r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0"}),timeout=60); b=r.read().decode(); print("OUT",p,r.status,b.count("Padparadscha"),b.count("Goofy"),b[:50].replace("\n"," "))
    except urllib.error.HTTPError as e: print("OUT",p,e.code)
