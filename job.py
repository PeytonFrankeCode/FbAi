import os,json,urllib.request,urllib.error,urllib.parse,collections
def q(sql):
    r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"],data=json.dumps({"sql":sql}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"})
    try: return json.loads(urllib.request.urlopen(r,timeout=60).read())["result"][0]["results"]
    except urllib.error.HTTPError as e: return [e.read()[:200].decode()]
def g(p):
    try: return urllib.request.urlopen(urllib.request.Request('https://the-card-huddle.thecardhuddleoffical.workers.dev'+p,headers={"User-Agent":"Mozilla/5.0"}),timeout=90).read().decode()
    except urllib.error.HTTPError as e: return str(e.code)+e.read()[:200].decode()
print("OUT count",g('/api/debug/auction-count')[:1500])
print("OUT stats",g('/api/stats/api-calls')[:1200])
for r in q("SELECT name,sql FROM sqlite_master WHERE type='table' AND (name LIKE '%auction%' OR name LIKE '%api%' OR name LIKE '%search%')"): print("OUT",json.dumps(r)[:700])
print("OUT art",json.dumps(q("SELECT * FROM article_stats WHERE slug LIKE 'young-qb%'"))[:900])
print("OUT topart",json.dumps(q("SELECT day,slug,views FROM article_stats WHERE day>='2026-12-29' ORDER BY views DESC LIMIT 6"))[:700])
# Zone-free: Worker analytics of the raw KV pilot counters
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
def kv(u): 
    try: return urllib.request.urlopen(urllib.request.Request(NS+u,headers={"Authorization":"Bearer "+os.environ["T"]}),timeout=60).read().decode()
    except urllib.error.HTTPError as e: return "ERR %d"%e.code
d=json.loads(kv("/keys?limit=1000&prefix=auction-pilot:"))["result"]
for k in d[:12]: print("OUT kv",k["name"],kv("/values/"+urllib.parse.quote(k["name"],safe=''))[:300])
c=collections.Counter(); cur=''; n=0
while n<12:
    x=json.loads(kv("/keys?limit=1000&prefix=browse"+("&cursor="+cur if cur else ""))); n+=1
    for k in x["result"]: c[k["name"].split(":")[0]]+=1
    cur=(x.get("result_info") or {}).get("cursor")
    if not cur: break
print("OUT browsecache",dict(c),"more" if cur else "")
