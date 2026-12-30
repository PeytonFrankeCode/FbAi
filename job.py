import os,json,urllib.request,urllib.error,urllib.parse,collections
from concurrent.futures import ThreadPoolExecutor
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"}
C="https://api.cloudflare.com/client/v4/"; B=C+"accounts/%s/"%os.environ["A"]; NS=B+"storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"; D=B+"d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"
def g(u,body=None):
    try: return urllib.request.urlopen(urllib.request.Request(u,data=body,headers=H),timeout=60).read()
    except urllib.error.HTTPError as e: return json.dumps({"err":e.code,"b":e.read()[:300].decode()}).encode()
def sql(q):
    d=json.loads(g(D+"/query",json.dumps({"sql":q}).encode())); return (d["result"][0]["results"],d["result"][0]["meta"]) if d.get("result") else d
print("OUT",sql("SELECT max(rowid) mx FROM sales")); print("OUT",sql("SELECT min(rowid) mn FROM sales")); print("OUT",sql("SELECT SUM(sales) n, MIN(sold_date) a FROM daily"))
print("OUT",sql("SELECT sold_date>='2026-01-01' y, COUNT(*) n, SUM(length(title)) l FROM (SELECT sold_date,title FROM sales WHERE rowid>1000000 LIMIT 20000) GROUP BY 1"))
z=json.loads(g(C+"zones?name=thecardhuddle.com")); zid=(z.get("result") or [{}])[0].get("id"); print("OUT zone",bool(zid),str(z)[:150] if not zid else "")
if zid:
    for dims in ("clientAsn clientASNDescription","userAgent","clientCountryName"):
        q='{viewer{zones(filter:{zoneTag:"%s"}){httpRequestsAdaptiveGroups(limit:14,filter:{datetime_geq:"2026-12-30T08:00:00Z",datetime_leq:"2026-12-30T10:00:00Z",clientRequestPath:"/api/direct-search"},orderBy:[count_DESC]){count dimensions{%s}}}}}'%(zid,dims)
        print("OUT",g(C+"graphql",json.dumps({"query":q}).encode()).decode()[:1800])
def lst(p):
    ks=[];c=''
    while 1:
        x=json.loads(g(NS+"/keys?limit=1000&prefix="+p+("&cursor="+c if c else ""))); ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
        if not c: return ks
print("OUT tk",[k["name"] for k in lst("traffic:v2:2026-12-30")[:2]]); v=lst("visitors:v1:2026-12-30"); print("OUT vk",[k["name"] for k in v[:2]])
v.sort(key=lambda k:-k["metadata"]["c"][2]); print("OUT top api",[k["metadata"]["c"] for k in v[:6]])
def rd(k): return json.loads(g(NS+"/values/"+urllib.parse.quote(k["name"],safe='')))
with ThreadPoolExecutor(8) as ex: V=list(ex.map(rd,v[:300]))
print("OUT keys",list(V[0].keys()))
# isolates dominated by one kind give api by kind
A=collections.Counter(); N=collections.Counter()
for k,x in zip(v,V):
    c=k["metadata"]["c"]; s=sum(c[4:10]) or 1
    for i,n in zip(range(4,10),["verifiedBot","declaredBot","datacenter","human","noUa","blockedBot"]): A[n]+=x.get("api",0)*c[i]/s
    a=x.get("byAsn") or {}; s=sum(a.values()) or 1
    for n,q in a.items(): N[n]+=x.get("api",0)*q/s
print("OUT api by kind",{a:round(b) for a,b in A.most_common()}); print("OUT api nets",[(a,round(b)) for a,b in N.most_common(16)])
