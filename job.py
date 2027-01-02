import os,json,urllib.request,urllib.parse,collections
from concurrent.futures import ThreadPoolExecutor
NS="https://api.cloudflare.com/client/v4/accounts/"+os.environ["A"]+"/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"
def g(p): return urllib.request.urlopen(urllib.request.Request(NS+p,headers={"Authorization":"Bearer "+os.environ["T"]}),timeout=40).read()
for d in ("2026-12-29","2027-01-01","2027-01-02"):
    ks=[];c=""
    while 1:
        x=json.loads(g("/keys?limit=1000&prefix=visitors:v1:"+d+("&cursor="+c if c else "")));ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
        if not c: break
    hp=sum(((k.get("metadata") or {}).get("c") or [0]*11)[10] if len((k.get("metadata") or {}).get("c") or [])>10 else 0 for k in ks)
    print("OUT ==",d,"keys",len(ks),"humanPages",hp)
    # those with the most human pages
    ks.sort(key=lambda k:-(((k.get("metadata") or {}).get("c") or [0]*11)+[0]*11)[10]); ks=ks[:350]
    def f(k):
        try: return json.loads(g("/values/"+urllib.parse.quote(k["name"],safe="")))
        except Exception: return {}
    T={b:collections.Counter() for b in ("byAsn","byUa","byKindCountry","byPath")}
    with ThreadPoolExecutor(20) as p:
        for t in p.map(f,ks):
            for b in T: T[b].update(t.get(b) or {})
    print("OUT kc",[x for x in T["byKindCountry"].most_common(60) if x[0].startswith("human")][:14])
    print("OUT asn",T["byAsn"].most_common(22))
    print("OUT ua",T["byUa"].most_common(14))
