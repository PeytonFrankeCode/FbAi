import os,json,urllib.request,urllib.error,urllib.parse,collections
from concurrent.futures import ThreadPoolExecutor
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"}
B="https://api.cloudflare.com/client/v4/accounts/%s/"%os.environ["A"]; NS=B+"storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"
def g(u,body=None):
    try: return urllib.request.urlopen(urllib.request.Request(u,data=body,headers=H),timeout=60).read()
    except urllib.error.HTTPError as e: return b'null'
def sql(q):
    d=json.loads(g(B+"d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query",json.dumps({"sql":q}).encode()) or b'null'); 
    return d["result"][0]["results"] if d else None
for r in sql("SELECT name,type,tbl_name,substr(sql,1,260) s FROM sqlite_master WHERE type IN ('table','index','trigger') AND sql IS NOT NULL") or []: print("OUT",r["type"],r["tbl_name"],"|"," ".join((r["s"] or '').split()))
for d in ("2026-12-29","2026-12-30"):
    ks=[];c=''
    while 1:
        x=json.loads(g(NS+"/keys?limit=1000&prefix=traffic:v2:"+d+("&cursor="+c if c else ""))); ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
        if not c: break
    ks.sort(key=lambda k:-((k.get("metadata") or {}).get("c") or [0]*8)[5])
    with ThreadPoolExecutor(8) as ex: V=[v for v in ex.map(lambda k:json.loads(g(NS+"/values/"+urllib.parse.quote(k["name"],safe='')) or b'null'),ks[:350]) if v]
    P=collections.Counter()
    for v in V:
        for p,q in (v.get("byPath") or {}).items():
            if '/api' in p: P[p]+=q
    print("OUT",d,"isolates",len(ks),"read",len(V),P.most_common(14))
