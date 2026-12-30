import os,json,urllib.request,urllib.error,urllib.parse,collections
from concurrent.futures import ThreadPoolExecutor
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
def g(u):
    try: return urllib.request.urlopen(urllib.request.Request(NS+u,headers={"Authorization":"Bearer "+os.environ["T"]}),timeout=60).read()
    except urllib.error.HTTPError as e: return b'null'
ks=[];c=''
while 1:
    d=json.loads(g("/keys?limit=1000&prefix=visitors:v1:2026-12-30"+("&cursor="+c if c else ""))); ks+=d["result"];c=(d.get("result_info") or {}).get("cursor")
    if not c: break
ks=[k for k in ks if ((k.get("metadata") or {}).get("c") or [0]*11)[10]>0]; ks.sort(key=lambda k:-k["metadata"]["c"][10])
with ThreadPoolExecutor(8) as ex: V=[v for v in ex.map(lambda k:json.loads(g("/values/"+urllib.parse.quote(k["name"],safe='')) or b'null'),ks[:700]) if v]
A=collections.defaultdict(lambda:[0,collections.Counter(),collections.Counter(),0])
for v in V:
    kc=v.get("byKindCountry") or {}
    if any(not x.startswith("human") for x in kc): continue
    n=v.get("byAsn") or {}
    if len(n)!=1: continue
    a=A[list(n)[0]]; a[0]+=v["pages"]; a[3]+=v.get("api",0)
    for p,q in v["byPath"].items(): a[1][p]+=q
    for p,q in v["byUa"].items(): a[2][p]+=q
print("OUT isolates",len(ks),"read",len(V))
for n,a in sorted(A.items(),key=lambda x:-x[1][0])[:16]: print("OUT",n,"pages",a[0],"api",a[3],a[1].most_common(2),[(u[:60],q) for u,q in a[2].most_common(2)])
