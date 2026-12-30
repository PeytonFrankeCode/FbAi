import os,json,urllib.request,urllib.parse,collections,re,random
from concurrent.futures import ThreadPoolExecutor
H={"Authorization":"Bearer "+os.environ["T"]}
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
g=lambda u:json.loads(urllib.request.urlopen(urllib.request.Request(NS+u,headers=H),timeout=60).read())
random.seed(1)
for d in ("2026-12-02","2026-12-12","2026-12-22","2026-12-29"):
    ks=[];c=''
    while 1:
        x=g("/keys?limit=1000&prefix=visitors:v1:"+d+("&cursor="+c if c else "")); ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
        if not c: break
    ks=[k for k in ks if ((k.get("metadata") or {}).get("c") or [0]*5)[4]>0]
    s=random.sample(ks,min(450,len(ks)))
    with ThreadPoolExecutor(14) as ex: V=list(ex.map(lambda k:g("/values/"+urllib.parse.quote(k["name"],safe='')),s))
    U=collections.Counter();A=collections.Counter()
    for v in V:
        for u,n in (v.get("byUa") or {}).items():
            m=re.search(r"GPTBot|OAI-\w+|ChatGPT-User|Perplexity\w*|Claude\w*|bingbot|Googlebot\S*|GoogleOther|AdsBot\S*|Mediapartners\S*|meta-\w+|Applebot|DuckAssistBot",u)
            if m: U[m[0][:22]]+=n
        for a,n in (v.get("byAsn") or {}).items():
            if re.match(r"15169 |32934 |8075 |714 ",a): A[a.split()[0]]+=n
    print("OUT",d,"isolates with verified bots",len(ks),"read",len(s),U.most_common(12),dict(A))
