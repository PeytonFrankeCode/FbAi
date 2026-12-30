import os,json,urllib.request,urllib.error
from concurrent.futures import ThreadPoolExecutor
A=os.environ["A"];DB="a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"
def gql(q):
    r=urllib.request.Request("https://api.cloudflare.com/client/v4/graphql",data=json.dumps({"query":q}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"})
    try: return json.loads(urllib.request.urlopen(r,timeout=60).read())
    except urllib.error.HTTPError as e: return {"errors":e.read()[:300].decode()}
def acc(body): 
    d=gql('{viewer{accounts(filter:{accountTag:"%s"}){%s}}}'%(A,body))
    if d.get("errors"): print("OUT ERR",json.dumps(d["errors"])[:400]); return {}
    return d["data"]["viewer"]["accounts"][0]
d=acc('d1AnalyticsAdaptiveGroups(limit:200,filter:{date_geq:"2026-12-01"},orderBy:[date_ASC]){sum{rowsRead rowsWritten readQueries writeQueries} dimensions{date databaseId}}')
for g in d.get("d1AnalyticsAdaptiveGroups",[]): print("OUT day",g["dimensions"]["date"],g["dimensions"]["databaseId"][:6],{k:round(v/1e6,3) for k,v in g["sum"].items()})
for day in ("2026-12-29","2026-12-30","2026-12-27"):
    for m in ("rowsRead","rowsWritten"):
        d=acc('d1QueriesAdaptiveGroups(limit:%d,filter:{date:"%s",databaseId:"%s"},orderBy:[sum_%s_DESC]){count sum{rowsRead rowsWritten} dimensions{query}}'%(12 if m=="rowsRead" else 6,day,DB,m))
        for g in d.get("d1QueriesAdaptiveGroups",[]): print("OUT",day,m,"n",g["count"],"R",round(g["sum"]["rowsRead"]/1e6,2),"W",round(g["sum"]["rowsWritten"]/1e6,3)," ".join(g["dimensions"]["query"].split())[:330])
d=acc('d1AnalyticsAdaptiveGroups(limit:60,filter:{datetimeHour_geq:"2026-12-29T00:00:00Z",databaseId:"%s"},orderBy:[datetimeHour_ASC]){sum{rowsRead rowsWritten readQueries} dimensions{datetimeHour}}'%DB)
print("OUT hours",[(g["dimensions"]["datetimeHour"][8:13],round(g["sum"]["rowsRead"]/1e6),round(g["sum"]["rowsWritten"]/1e6,2),g["sum"]["readQueries"]) for g in d.get("d1AnalyticsAdaptiveGroups",[])])
