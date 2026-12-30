import os,json,urllib.request,urllib.error,urllib.parse,collections
from concurrent.futures import ThreadPoolExecutor
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
def g(u):
    try: return urllib.request.urlopen(urllib.request.Request(NS+u,headers={"Authorization":"Bearer "+os.environ["T"]}),timeout=60).read()
    except urllib.error.HTTPError as e: return b'null'
def keys(p):
    out=[];c=''
    while 1:
        d=json.loads(g("/keys?limit=1000&prefix="+urllib.parse.quote(p)+("&cursor="+c if c else ""))); out+=d["result"];c=(d.get("result_info") or {}).get("cursor")
        if not c: return out
import re
for d in ("2026-12-30","2026-12-29","2026-12-27"):
    ks=keys("traffic:v2:"+d); cap=collections.Counter()
    for k in ks:
        for a,b in ((k.get("metadata") or {}).get("k") or {}).items(): cap[a]+=b
    print("OUT captcha",d,len(ks),dict(cap))
    if d=="2026-12-30":
        ks.sort(key=lambda k:-((k.get("metadata") or {}).get("c") or [0])[0])
        with ThreadPoolExecutor(6) as ex: V=list(ex.map(lambda k:json.loads(g("/values/"+urllib.parse.quote(k["name"],safe='')) or b'null'),ks[:300]))
        P=collections.Counter();U=collections.Counter()
        for v in V:
            if not isinstance(v,dict): continue
            for a,n in (v.get("byPath") or {}).items(): P[a]+=n
            for a,n in (v.get("byUa") or {}).items(): U[a]+=n
        print("OUT sample keys",[list(v)[:20] for v in V if isinstance(v,dict)][:1])
        for a,n in P.most_common(14): print("OUT path",n,a[:80])
        for a,n in U.most_common(14): print("OUT ua",n,a[:90])
# visitors: isolates' networks in relation to api count
