import os,json,urllib.request,urllib.error,urllib.parse,collections
from concurrent.futures import ThreadPoolExecutor
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"}
B="https://api.cloudflare.com/client/v4/accounts/%s/"%os.environ["A"]; NS=B+"storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"; D=B+"d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"
def g(u,body=None):
    try: return urllib.request.urlopen(urllib.request.Request(u,data=body,headers=H),timeout=60).read()
    except urllib.error.HTTPError as e: return b'null'
def sql(q):
    d=json.loads(g(D+"/query",json.dumps({"sql":q}).encode()) or b'null'); return (d["result"][0]["results"],d["result"][0]["meta"].get("rows_read")) if d else None
i=json.loads(g(D))["result"]; print("OUT db",{k:i.get(k) for k in("file_size","num_tables","read_replication")})
print("OUT",sql("SELECT sqlite_version() v, max(rowid) mx, min(rowid) mn FROM sales"))
print("OUT",sql("SELECT sold_date d, COUNT(*) n FROM daily GROUP BY 1 ORDER BY 1 LIMIT 1"), sql("SELECT SUM(sales) n, MIN(sold_date) a FROM daily"))
def lst(p):
    ks=[];c=''
    while 1:
        x=json.loads(g(NS+"/keys?limit=1000&prefix="+p+("&cursor="+c if c else ""))); ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
        if not c: return ks
t=lst("traffic:v2:2026-12-30"); t.sort(key=lambda k:-((k.get("metadata") or {}).get("c") or [0]*8)[5]); t=t[:300]
vis={k["name"].split(":")[-1]:k for k in lst("visitors:v1:2026-12-30")}
def rd(k): return json.loads(g(NS+"/values/"+urllib.parse.quote(k["name"],safe='')) or b'null')
with ThreadPoolExecutor(8) as ex: T=list(ex.map(rd,t))
K=collections.Counter(); hit=0; ds=0; names=["total","pages","api","assets","verifiedBot","declaredBot","datacenter","human","noUa","blockedBot","humanPages"]
W=collections.Counter(); N=collections.Counter(); U=collections.Counter()
need=[]
for k,v in zip(t,T):
    d=(v.get("byPath") or {}).get("/api/direct-search",0)
    m=vis.get(k["name"].split(":")[-1])
    if d<3 or not m: continue
    hit+=1; ds+=d; c=m["metadata"]["c"]; s=sum(c[4:10]) or 1
    for i in range(4,10): W[names[i]]+=d*c[i]/s
    need.append((d,m))
print("OUT matched",hit,"calls",ds,"kind share",{a:round(b) for a,b in W.most_common()})
with ThreadPoolExecutor(8) as ex: VV=list(ex.map(lambda x:(x[0],rd(x[1])),need[:250]))
print("OUT keys",list(VV[0][1].keys()) if VV else None)
for d,v in VV:
    a=v.get("byAsn") or {}; s=sum(a.values()) or 1
    for n,q in a.items(): N[n]+=d*q/s
print("OUT nets",[(a,round(b)) for a,b in N.most_common(15)])
