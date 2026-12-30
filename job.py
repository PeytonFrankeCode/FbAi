import os,json,urllib.request,re,collections
H={"Authorization":"Bearer "+os.environ["T"]}
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
g=lambda u:json.loads(urllib.request.urlopen(urllib.request.Request(NS+u,headers=H),timeout=60).read())
ks=[k["name"] for k in g("/keys?limit=100&prefix=priceblocks")["result"]]+[k["name"] for k in g("/keys?limit=100&prefix=price")["result"]]
print("OUT",ks[:30])
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
gh=lambda p:urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}),timeout=60)
live=set(re.findall(r"<loc>https://[^/]+(/[^<]*)</loc>",gh("/sitemap.xml").read().decode()))
print("OUT live sitemap",len(live))
d=json.loads(gh("/data/checklists/index.json").read()); L=d if isinstance(d,list) else d.get('products') or d.get('checklists')
full=open("sm.txt").read().split() if os.path.exists("sm.txt") else []
y=collections.defaultdict(lambda:[0,0]);hid=[]
for x in L:
    i=x["id"]; p="/sets/%s/"%i; yr=i[:4]; ok=p in live or p[:-1] in live; y[yr][0]+=1; y[yr][1]+=ok
    if not ok and yr>="2025": hid.append((i,x.get("totalCards") or x.get("cards") or x.get("cardCount")))
print("OUT by year (all, shown)",{k:v for k,v in sorted(y.items())[-10:]}); print("OUT hidden 2025+",len(hid),hid[:90])
r=gh("/sets/2026-panini-prizm-football/"); print("OUT",r.headers.get("x-robots-tag"))
