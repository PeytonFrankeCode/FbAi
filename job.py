import os,json,urllib.request,urllib.error
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
def g(p,ua):
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":ua}),timeout=60); return r.status,r.read().decode(errors='replace')
    except urllib.error.HTTPError as e: return e.code,e.read().decode(errors='replace')
C="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"; F="meta-externalagent/1.1"
for n,ua in (("crawler",F),("browser-like, datacenter",C)):
    for p in ("/api/direct-search?q=bo+nix+downtown&mode=sold","/api/direct-search?q=bo+nix+downtown&mode=forsale"):
        s,b=g(p,ua)
        try: j=json.loads(b); print("OUT",n,p[-12:],s,"results",len(j.get("results") or []),"limited",j.get("rateLimited"),(j.get("rateLimitMessage") or "")[:60])
        except Exception: print("OUT",n,p[-12:],s,b[:80])
s,b=g("/robots.txt",C); print("OUT robots",s,"meta-externalagent" in b)
s,b=g("/",C); print("OUT home",s,len(b))
A=os.environ["A"];q='{viewer{accounts(filter:{accountTag:"%s"}){d1AnalyticsAdaptiveGroups(limit:20,filter:{datetimeHour_geq:"2026-12-30T14:00:00Z",databaseId:"a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"},orderBy:[datetimeHour_ASC]){sum{rowsRead readQueries} dimensions{datetimeHour}}}}}'%A
print("OUT",urllib.request.urlopen(urllib.request.Request("https://api.cloudflare.com/client/v4/graphql",data=json.dumps({"query":q}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"})).read().decode()[:900])
