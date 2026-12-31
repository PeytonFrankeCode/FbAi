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
x=acc('d1AnalyticsAdaptiveGroups(limit:40,filter:{date_geq:"2026-12-01",databaseId:"%s"},orderBy:[date_ASC]){sum{rowsRead rowsWritten readQueries writeQueries} dimensions{date}}'%DB)
print("OUT day,Mread,Mwritten,Kq",[(r["dimensions"]["date"][5:],round(r["sum"]["rowsRead"]/1e6),round(r["sum"]["rowsWritten"]/1e6,2),round((r["sum"]["readQueries"]+r["sum"]["writeQueries"])/1e3)) for r in x["d1AnalyticsAdaptiveGroups"]])
for o in ("count_DESC","sum_rowsRead_DESC"):
    for w,z in (("24h",f),("8h",f6)):
        x=acc('d1QueriesAdaptiveGroups(limit:10,filter:{datetimeHour_geq:"%s",databaseId:"%s"},orderBy:[%s]){count sum{rowsRead rowsWritten} dimensions{query}}'%(z,DB,o))
        for r in x["d1QueriesAdaptiveGroups"]: print("OUT",o[:5],w,r["count"],round(r["sum"]["rowsRead"]/1e6,1),"Mr",round(r["sum"]["rowsWritten"]/1e3),"Kw"," ".join(r["dimensions"]["query"].split())[:120])
