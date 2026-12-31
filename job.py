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
print("OUT checked",sql("SELECT substr(checked_at,1,13) h,status,COUNT(*) n FROM auction_pilot WHERE checked_at>='2026-12-30T12' GROUP BY 1,2"))
print("OUT seen",sql("SELECT substr(seen_at,1,13) h,COUNT(*) n FROM auction_pilot WHERE seen_at>='2026-12-30T12' GROUP BY 1"))
print("OUT perday",sql("SELECT substr(checked_at,1,10) d,COUNT(*) n FROM auction_pilot WHERE checked_at>='2026-12-22' GROUP BY 1"))
for d in ("2026-12-29",):
    V=[0]*11
    for k in lst("visitors:v1:"+d):
        for i,n in enumerate(((k.get("metadata") or {}).get("c") or [])[:11]): V[i]+=n
    print("OUT",d,dict(zip(N,V)))
