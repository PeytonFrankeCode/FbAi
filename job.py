import os,json,urllib.request,urllib.error,urllib.parse,collections,time
from concurrent.futures import ThreadPoolExecutor
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"}
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
g=lambda u:json.loads(urllib.request.urlopen(urllib.request.Request(NS+u,headers=H),timeout=60).read())
ks=[];c=''
while 1:
    x=g("/keys?limit=1000&prefix=traffic:v2:2026-12-30"+("&cursor="+c if c else "")); ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
    if not c: break
L=collections.Counter()
for k in ks:
    l=(k.get("metadata") or {}).get("l") or {}
    if isinstance(l,dict): L.update({a:b for a,b in l.items() if isinstance(b,(int,float))})
print("OUT limited",dict(L))
