import os,json,urllib.request,urllib.error,collections,datetime
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"};A=os.environ["A"];DB="a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"
C="https://api.cloudflare.com/client/v4/";NS=C+"accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%A
def g(u,b=None):
    try: return json.loads(urllib.request.urlopen(urllib.request.Request(u,data=json.dumps(b).encode() if b else None,headers=H),timeout=60).read())
    except urllib.error.HTTPError as e: return {"err":e.code,"b":e.read()[:200].decode()}
def acc(b): return g(C+"graphql",{"query":'{viewer{accounts(filter:{accountTag:"%s"}){%s}}}'%(A,b)})["data"]["viewer"]["accounts"][0]
def sql(q): d=g(C+"accounts/%s/d1/database/%s/query"%(A,DB),{"sql":q}); return d["result"][0]["results"] if d.get("result") else d
x=acc('d1AnalyticsAdaptiveGroups(limit:60,filter:{datetimeHour_geq:"2026-12-30T14:00:00Z",databaseId:"%s"},orderBy:[datetimeHour_ASC]){sum{rowsRead rowsWritten readQueries} dimensions{datetimeHour}}'%DB)
print("OUT hr",[(r["dimensions"]["datetimeHour"][8:13],round(r["sum"]["rowsRead"]/1e6,1),r["sum"]["readQueries"]) for r in x["d1AnalyticsAdaptiveGroups"]])
x=acc('d1QueriesAdaptiveGroups(limit:9,filter:{datetimeHour_geq:"2026-12-30T17:00:00Z",databaseId:"%s"},orderBy:[sum_rowsRead_DESC]){count sum{rowsRead} dimensions{query}}'%DB)
for r in x["d1QueriesAdaptiveGroups"]: print("OUT q",r["count"],round(r["sum"]["rowsRead"]/1e6,1)," ".join(r["dimensions"]["query"].split())[:170])
def lst(p):
    ks=[];c=''
    while 1:
        x=g(NS+"/keys?limit=1000&prefix="+p+("&cursor="+c if c else "")); ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
        if not c: return ks
N="total,pages,api,assets,verifiedBot,declaredBot,datacenter,human,noUa,blockedBot,humanPages".split(",")
today=datetime.datetime.utcnow().strftime("%Y-%m-%d")
for d in sorted({"2026-12-30",today}):
    L=collections.Counter()
    for k in lst("traffic:v2:"+d):
        l=(k.get("metadata") or {}).get("l") or {}
        if isinstance(l,dict): L.update({a:b for a,b in l.items() if isinstance(b,(int,float))})
    V=[0]*11
    for k in lst("visitors:v1:"+d):
        for i,n in enumerate(((k.get("metadata") or {}).get("c") or [])[:11]): V[i]+=n
    print("OUT",d,"limited",dict(L),dict(zip(N,V)))
print("OUT auction",sql("SELECT vendor,substr(added_at,1,13) h,COUNT(*) n FROM vendor_sales WHERE added_at>='2026-12-30 12' GROUP BY 1,2 ORDER BY 2"))
print("OUT ended",sql("SELECT substr(checked_at,1,13) h,COUNT(*) n FROM auction_pilot WHERE checked_at>='2026-12-31' GROUP BY 1"))
print("OUT views",sql("SELECT day,SUM(views) v FROM article_stats WHERE slug LIKE '%young-qb%' GROUP BY 1"))
print("OUT missing",sql("SELECT (SELECT COUNT(*) FROM sales WHERE rowid>2559876) n,(SELECT COUNT(*) FROM sales_search WHERE rowid>2559876) i"))
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
for p,ua in (("/api/direct-search?q=bo+nix+downtown&mode=sold","python-requests/2.31"),("/sets/2026-panini-prizm-football","Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36")):
    try: r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":ua}),timeout=60);t=r.read().decode(errors='replace');print("OUT",p[:30],r.status,len(t),t[:120].replace("\n"," "))
    except urllib.error.HTTPError as e: print("OUT",p[:30],e.code)

for p in ("/data/checklists/2026-panini-prizm-football.json","/data/checklists-baseball/2025-bowman-s-best-baseball.json"):
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}),timeout=60); j=json.loads(r.read()); print("OUT",p[-40:],r.status,len(j["sets"]),sum(len(s["cards"]) for s in j["sets"]))
    except urllib.error.HTTPError as e: print("OUT",p[-40:],e.code)
