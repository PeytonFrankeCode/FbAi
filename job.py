import os,json,urllib.request,urllib.error,collections,datetime
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"};A=os.environ["A"];DB="a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"
C="https://api.cloudflare.com/client/v4/";NS=C+"accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%A
def g(u,b=None):
    try: return json.loads(urllib.request.urlopen(urllib.request.Request(u,data=json.dumps(b).encode() if b else None,headers=H),timeout=60).read())
    except urllib.error.HTTPError as e: return {"err":e.code,"b":e.read()[:200].decode()}
def acc(b): return g(C+"graphql",{"query":'{viewer{accounts(filter:{accountTag:"%s"}){%s}}}'%(A,b)})["data"]["viewer"]["accounts"][0]
def sql(q): d=g(C+"accounts/%s/d1/database/%s/query"%(A,DB),{"sql":q}); return d["result"][0]["results"] if d.get("result") else d
import datetime as D
n=D.datetime.utcnow(); f=(n-D.timedelta(hours=26)).strftime("%Y-%m-%dT%H:00:00Z"); f6=(n-D.timedelta(hours=8)).strftime("%Y-%m-%dT%H:00:00Z")
x=acc('d1AnalyticsAdaptiveGroups(limit:60,filter:{datetimeHour_geq:"%s",databaseId:"%s"},orderBy:[datetimeHour_ASC]){sum{rowsRead rowsWritten readQueries writeQueries} dimensions{datetimeHour}}'%(f,DB))
print("OUT now",n,"hr,Mread,Kwritten,readq,writeq",[(r["dimensions"]["datetimeHour"][8:13],round(r["sum"]["rowsRead"]/1e6),round(r["sum"]["rowsWritten"]/1e3),r["sum"]["readQueries"],r["sum"]["writeQueries"]) for r in x["d1AnalyticsAdaptiveGroups"]])
x=acc('d1AnalyticsAdaptiveGroups(limit:40,filter:{date_geq:"2026-12-30",databaseId:"%s"},orderBy:[date_ASC]){sum{rowsRead rowsWritten readQueries writeQueries} dimensions{date}}'%DB)
print("OUT day,Mread,Mwritten,Kq",[(r["dimensions"]["date"][5:],round(r["sum"]["rowsRead"]/1e6),round(r["sum"]["rowsWritten"]/1e6,2),round((r["sum"]["readQueries"]+r["sum"]["writeQueries"])/1e3)) for r in x["d1AnalyticsAdaptiveGroups"]])
for o in ("count_DESC","sum_rowsRead_DESC"):
    for w,z in (("24h",f),("8h",f6)):
        x=acc('d1QueriesAdaptiveGroups(limit:10,filter:{datetimeHour_geq:"%s",databaseId:"%s"},orderBy:[%s]){count sum{rowsRead rowsWritten} dimensions{query}}'%(z,DB,o))
        for r in x["d1QueriesAdaptiveGroups"]: print("OUT",o[:5],w,r["count"],round(r["sum"]["rowsRead"]/1e6,1),"Mr",round(r["sum"]["rowsWritten"]/1e3),"Kw"," ".join(r["dimensions"]["query"].split())[:120])
def pg(p,j=True):
    try:
        b=urllib.request.urlopen(urllib.request.Request("https://the-card-huddle.thecardhuddleoffical.workers.dev"+p,headers={"User-Agent":"Mozilla/5.0"}),timeout=60).read().decode(); return json.loads(b) if j else b
    except Exception as e: return {"err":str(e)}
a=pg("/api/debug/auction-pilot"); print("OUT AP",json.dumps({k:a.get(k) for k in ("last24h","byStatus","snipes","published","lastTick","err")})[:1500]); c=a.get("crossCheck") or {}; print("OUT CC",{k:c.get(k) for k in ("matched","exact")})
print("OUT visits",sql("SELECT day,SUM(CASE WHEN src NOT LIKE 'ads%' THEN visits ELSE 0 END) v,SUM(signups) s,SUM(trials) t FROM growth_stats WHERE day>='2026-12-24' GROUP BY day"))
print("OUT src",sql("SELECT day,src,visits FROM growth_stats WHERE day>='2027-01-01' ORDER BY day,visits DESC LIMIT 20"))
print("OUT art",sql("SELECT day,slug,views,from_search,read_end FROM article_stats WHERE day>='2027-01-01'"))
print("OUT vendor",sql("SELECT vendor,substr(sold_date,1,10) d,COUNT(*) n FROM vendor_sales WHERE sold_date>='2026-12-30' GROUP BY 1,2"))
print("OUT search",sql("SELECT (SELECT MAX(rowid) FROM sales) a,(SELECT MAX(rowid) FROM sales_search) b"))

def lst(p):
    ks=[];c=''
    while 1:
        x=g(NS+"/keys?limit=1000&prefix="+p+("&cursor="+c if c else "")); ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
        if not c: return ks
N="total,pages,api,assets,verifiedBot,declaredBot,datacenter,human,noUa,blockedBot,humanPages".split(",")
for d in ("2026-12-31","2027-01-01"):
    V=[0]*11
    for k in lst("visitors:v1:"+d):
        for i,n in enumerate(((k.get("metadata") or {}).get("c") or [])[:11]): V[i]+=n
    print("OUT",d,dict(zip(N,V)))
