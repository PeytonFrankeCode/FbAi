import os,json,urllib.request,urllib.parse,collections
from concurrent.futures import ThreadPoolExecutor
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
def g(u,h=True):
    r=urllib.request.Request(u,headers={"Authorization":"Bearer "+os.environ["T"]} if h else {"User-Agent":"Mozilla/5.0"})
    try: return urllib.request.urlopen(r,timeout=60).read()
    except urllib.error.HTTPError as e: return b'{"err":%d}'%e.code
import urllib.error
def keys(p):
    out=[];c=''
    while 1:
        d=json.loads(g(NS+"/keys?limit=1000&prefix="+urllib.parse.quote(p)+("&cursor="+c if c else "")))
        out+=d["result"];c=(d.get("result_info") or {}).get("cursor")
        if not c: return out
def p(*a): print("OUT",*[json.dumps(x)[:900] if not isinstance(x,str) else x for x in a])
W='https://the-card-huddle.thecardhuddleoffical.workers.dev'
p("browse",g(W+'/api/debug/browse-test?q=mahomes%20prizm',False).decode()[:400])
for d in ("2026-12-30","2026-12-29","2026-12-28"):
    ks=keys("traffic:v2:"+d); c=collections.Counter(); e=collections.Counter(); l=collections.Counter()
    for k in ks:
        m=k.get("metadata") or {}
        for i,v in enumerate(m.get("c") or []): c[i]+=v or 0
        for a,b in (m.get("e") or {}).items(): e[a]+=b
        for a,b in (m.get("l") or {}).items(): l[a]+=b
    p("traffic",d,dict(c),"ebayclicks",dict(e),"limited",dict(l))
ks=keys("visitors:v1:2026-12-30"); ks.sort(key=lambda k:-((k.get("metadata") or {}).get("c") or [0]*11)[10]); p("isolates",len(ks))
def val(k):
    try: return json.loads(g(NS+"/values/"+urllib.parse.quote(k["name"],safe='')))
    except Exception: return {}
with ThreadPoolExecutor(6) as ex: V=list(ex.map(val,ks[:250]))
for b in ("byAsn","byUa","byPath","byKindCountry"):
    c=collections.Counter()
    for v in V:
        for a,n in (v.get(b) or {}).items(): c[a]+=n
    p(b); [p("  ",a,n) for a,n in c.most_common(28)]
