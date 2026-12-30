import os,json,urllib.request,urllib.error,urllib.parse,collections,re,html
from concurrent.futures import ThreadPoolExecutor
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"}
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
g=lambda u:json.loads(urllib.request.urlopen(urllib.request.Request(NS+u,headers=H),timeout=60).read())
for d in ("2026-12-28","2026-12-29","2026-12-30"):
    ks=[];c=''
    while 1:
        x=g("/keys?limit=1000&prefix=visitors:v1:"+d+("&cursor="+c if c else "")); ks+=x["result"];c=(x.get("result_info") or {}).get("cursor")
        if not c: break
    ks.sort(key=lambda k:-((k.get("metadata") or {}).get("c") or [0])[0])
    with ThreadPoolExecutor(12) as ex: V=list(ex.map(lambda k:g("/values/"+urllib.parse.quote(k["name"],safe='')),ks[:450]))
    U=collections.Counter();P=collections.Counter()
    for v in V:
        us=v.get("byUa") or {}
        for u,n in us.items():
            m=re.search(r"GPTBot|OAI-SearchBot|ChatGPT-User|PerplexityBot|Perplexity-User|ClaudeBot|Claude-User|bingbot|Googlebot|meta-external\w+|Applebot|Amazonbot|DuckAssistBot|DuckDuckBot",u)
            if m: U[m[0]]+=n
        if us and all("ChatGPT-User" in u or "OAI-" in u for u in us): P.update(v.get("byPath") or {})
    print("OUT",d,len(ks),U.most_common(14)); print("OUT  chatgpt pages",P.most_common(12))
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
for ua in ("OAI-SearchBot/1.0; +https://openai.com/searchbot","ChatGPT-User/1.0; +https://openai.com/bot"):
  for p in ("/","/players/caleb-williams","/sets/2026-panini-prizm-football","/news/young-qb-card-prices-2026","/llms.txt"):
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; "+ua+")"}),timeout=60);t=r.read().decode(errors='replace')
        x=re.sub(r"<(script|style)[\s\S]*?</\1>","",t); x=" ".join(html.unescape(re.sub(r"<[^>]+>"," ",x)).split())
        ti=re.search(r"<title>(.*?)</title>",t); print("OUT",ua[:8],p,r.status,len(x),(ti[1] if ti else '')[:90],"| $ count",x.count("$"),"ld",len(re.findall("ld\+json",t)))
        if ua[0]=="O" and p.startswith("/players"): print("OUT TEXT",x[:1500])
    except urllib.error.HTTPError as e: print("OUT",ua[:8],p,e.code)
