import os,json,hashlib,urllib.request,urllib.parse,datetime,concurrent.futures as cf
B="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
def g(u): return json.loads(urllib.request.urlopen(urllib.request.Request(B+u,headers={"Authorization":"Bearer "+os.environ["T"]}),timeout=30).read())
h=lambda n:hashlib.md5(n.encode()).hexdigest()[:8]
old=set(open("seen.txt").read().split()) if os.path.exists("seen.txt") else None
d=datetime.datetime.utcnow().strftime("%Y-%m-%d"); ks=[]; cur=""
while True:
  r=g("/keys?prefix=visitors:v1:%s&limit=1000%s"%(d,"&cursor="+cur if cur else "")); ks+=r["result"]; cur=(r.get("result_info") or {}).get("cursor")
  if not cur: break
N=["total","pages","api","assets","verifiedBot","declaredBot","datacenter","human","noUa","blockedBot","humanPages"]
def tot(k): return dict(zip(N,[sum(((x.get("metadata") or {}).get("c") or [0]*11)[i] for x in k if len((x.get("metadata") or {}).get("c") or [])>10) for i in range(11)]))
print("LIVE",datetime.datetime.utcnow().strftime("%H:%M"),"all",len(ks),tot(ks))
if old is None:
  s=sorted(h(k["name"]) for k in ks)
  for i in range(0,len(s),100): print("SEEN"," ".join(s[i:i+100]))
else:
  new=[k for k in ks if h(k["name"]) not in old]; print("LIVE new isolates",len(new),tot(new))
  new.sort(key=lambda k:-((k.get("metadata") or {}).get("c") or [0]*11)[-1])
  def v(k):
    try: return g("/values/"+urllib.parse.quote(k["name"],safe=""))
    except Exception: return {}
  m={}
  with cf.ThreadPoolExecutor(8) as ex:
    for t in ex.map(v,new[:250]):
      for a,b in t.items():
        if isinstance(b,dict):
          for c,n in b.items(): m.setdefault(a,{}); m[a][c]=m[a].get(c,0)+n
  for a,b in m.items(): print("LIVE  ",a,sorted(b.items(),key=lambda x:-x[1])[:14])
