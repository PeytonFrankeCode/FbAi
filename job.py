import os,json,urllib.request,urllib.error,collections,datetime
H={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"};A=os.environ["A"];DB="a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"
C="https://api.cloudflare.com/client/v4/";NS=C+"accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%A
def g(u,b=None):
    try: return json.loads(urllib.request.urlopen(urllib.request.Request(u,data=json.dumps(b).encode() if b else None,headers=H),timeout=60).read())
    except urllib.error.HTTPError as e: return {"err":e.code,"b":e.read()[:200].decode()}
def acc(b): return g(C+"graphql",{"query":'{viewer{accounts(filter:{accountTag:"%s"}){%s}}}'%(A,b)})["data"]["viewer"]["accounts"][0]
def sql(q): d=g(C+"accounts/%s/d1/database/%s/query"%(A,DB),{"sql":q}); return d["result"][0]["results"] if d.get("result") else d
C1="views,seconds,read_end,site_clicks,ad_clicks,from_search,from_social,from_direct,from_site,from_other".split(",")
s=",".join("SUM(%s) %s"%(c,c) for c in C1)
for r in sql("SELECT slug,MIN(day) d,MAX(day) e,%s FROM article_stats GROUP BY slug ORDER BY views DESC"%s): print("OUT",r)
print("OUT month",sql("SELECT substr(day,1,7) m,%s FROM article_stats GROUP BY m"%s))
print("OUT last14",sql("SELECT day,SUM(views) v,SUM(from_search) s FROM article_stats WHERE day>='2026-12-14' GROUP BY day"))
print("OUT tables",sql("SELECT name,sql FROM sqlite_master WHERE name LIKE 'growth%'"))
