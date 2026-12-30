import os,json,urllib.request,urllib.error,urllib.parse,collections
from concurrent.futures import ThreadPoolExecutor
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"};A=os.environ["A"];DB="a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"
C="https://api.cloudflare.com/client/v4/";NS=C+"accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%A
def g(u,b=None):
    try: return json.loads(urllib.request.urlopen(urllib.request.Request(u,data=json.dumps(b).encode() if b else None,headers=H),timeout=60).read())
    except urllib.error.HTTPError as e: return {"err":e.code,"b":e.read()[:200].decode()}
def sql(q): d=g(C+"accounts/%s/d1/database/%s/query"%(A,DB),{"sql":q}); return d["result"][0]["results"] if d.get("result") else d
print("OUT gs", [tuple(r.values()) for r in sql("SELECT day,src,visits,signups FROM growth_stats WHERE day>='2026-12-20' AND visits>0 ORDER BY day,visits DESC")])
print("OUT gt", [tuple(r.values()) for r in sql("SELECT day,SUM(visits) FROM growth_stats WHERE day>='2026-12-10' GROUP BY 1")])
print("OUT art",[tuple(r.values()) for r in sql("SELECT day,slug,views,seconds,read_end FROM article_stats WHERE day>='2026-12-25' AND views>0 ORDER BY day,views DESC")][:50])
def lst(p):
    ks=[];c=''
    while 1:
        x=g(NS+"/keys?limit=1000&prefix="+p+("&cursor="+c if c else "")); ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
        if not c: return ks
for d in range(24,31):
    d="2026-12-%d"%d; ks=lst("visitors:v1:"+d); hp=sum(((k.get("metadata") or {}).get("c") or [0]*11)[10] for k in ks if len((k.get("metadata") or {}).get("c") or [])>10)
    ks=[k for k in ks if len((k.get("metadata") or {}).get("c") or [])>10 and k["metadata"]["c"][10]>0]; ks.sort(key=lambda k:-k["metadata"]["c"][10])
    with ThreadPoolExecutor(12) as ex: V=[v for v in ex.map(lambda k:g(NS+"/values/"+urllib.parse.quote(k["name"],safe='')),ks[:350]) if v and "byAsn" in v]
    n=collections.defaultdict(lambda:[0,0,0,collections.Counter(),collections.Counter()]); cc=collections.Counter()
    for v in V:
        for a,b in (v.get("byKindCountry") or {}).items():
            if a.startswith("human"): cc[a]+=b
        if any(not a.startswith("human") for a in (v.get("byKindCountry") or {})) or len(v["byAsn"])!=1: continue
        a=n[list(v["byAsn"])[0]]; a[0]+=v["pages"];a[1]+=v["api"];a[2]+=v["assets"]
        a[3].update(v["byPath"]); a[4].update(v["byUa"])
    print("OUT",d,"humanPages",hp,"isolates",len(ks),"cc",cc.most_common(6))
    # real page use = api calls or assets alongside pages
    for k,a in sorted([x for x in n.items() if x[1][1]>=5],key=lambda x:-x[1][0])[:9]: print("OUT   ",k,a[0],"api",a[1],"as",a[2],[p for p in a[3].most_common(4)],[u[13:62] for u,_ in a[4].most_common(1)])
