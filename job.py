import os,json,urllib.request,urllib.error,collections,datetime
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"};A=os.environ["A"];DB="a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"
C="https://api.cloudflare.com/client/v4/";NS=C+"accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%A
def g(u,b=None):
    try: return json.loads(urllib.request.urlopen(urllib.request.Request(u,data=json.dumps(b).encode() if b else None,headers=H),timeout=60).read())
    except urllib.error.HTTPError as e: return {"err":e.code,"b":e.read()[:200].decode()}
def acc(b): return g(C+"graphql",{"query":'{viewer{accounts(filter:{accountTag:"%s"}){%s}}}'%(A,b)})["data"]["viewer"]["accounts"][0]
def sql(q): d=g(C+"accounts/%s/d1/database/%s/query"%(A,DB),{"sql":q}); return d["result"][0]["results"] if d.get("result") else d
import time
def sq(q):
    for k in range(5):
        r=sql(q)
        if isinstance(r,list): return r
        print("OUT retry",str(r)[:150]); time.sleep(5)
    return []
print("OUT",[(r["day"][5:],r["src"],r["visits"]) for r in sq("SELECT day,src,visits FROM growth_stats WHERE day>='2026-12-30' ORDER BY day,visits DESC")])
print("OUT",[(r["day"][5:],r["v"],r["a"]) for r in sq("SELECT day,SUM(CASE WHEN src NOT LIKE 'ads%' THEN visits ELSE 0 END) v,SUM(CASE WHEN src LIKE 'ads%' THEN visits ELSE 0 END) a FROM growth_stats WHERE day>='2026-12-20' GROUP BY day")])
