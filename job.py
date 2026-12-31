import os,json,urllib.request,urllib.error,collections,datetime
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"};A=os.environ["A"];DB="a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"
C="https://api.cloudflare.com/client/v4/";NS=C+"accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%A
def g(u,b=None):
    try: return json.loads(urllib.request.urlopen(urllib.request.Request(u,data=json.dumps(b).encode() if b else None,headers=H),timeout=60).read())
    except urllib.error.HTTPError as e: return {"err":e.code,"b":e.read()[:200].decode()}
def acc(b): return g(C+"graphql",{"query":'{viewer{accounts(filter:{accountTag:"%s"}){%s}}}'%(A,b)})["data"]["viewer"]["accounts"][0]
def sql(q): d=g(C+"accounts/%s/d1/database/%s/query"%(A,DB),{"sql":q}); return d["result"][0]["results"] if d.get("result") else d
def lst(p):
    ks=[];c=''
    while 1:
        x=g(NS+"/keys?limit=1000&prefix="+p+("&cursor="+c if c else "")); ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
        if not c: return ks
print("OUT dec29",[(r["day"],r["src"],r["visits"]) for r in sql("SELECT day,src,visits FROM growth_stats WHERE day='2026-12-29' ORDER BY visits DESC LIMIT 12")])
N="total,pages,api,assets,verifiedBot,declaredBot,datacenter,human,noUa,blockedBot,humanPages".split(",")
for d in ("2026-12-26","2026-12-27","2026-12-28","2026-12-29","2026-12-30","2026-12-31"):
    h=collections.Counter()
    for k in lst("visitors:v1:"+d):
        c=(k.get("metadata") or {}).get("c") or []
        if len(c)>10: h[k["name"][len("visitors:v1:"):][:13]]+=c[10]
    print("OUT",d,sum(h.values()),h.most_common(5))
