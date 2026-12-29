import os,json,urllib.request
def q(sql):
    r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"],data=json.dumps({"sql":sql}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"})
    try: d=json.loads(urllib.request.urlopen(r,timeout=100).read())
    except urllib.error.HTTPError as e: print("OUT ERR",sql[:80],e.read()[:300]); return []
    x=d["result"][0]; print("OUT  meta rows_read",x["meta"].get("rows_read"),"ms",x["meta"].get("duration")); return x["results"]
def show(t,s):
    print("OUT ==",t)
    for r in q(s): print("OUT",json.dumps(r,separators=(",",":"))[:700])
import concurrent.futures as cf
import datetime as D
show("sports","SELECT COALESCE(sport,'(null)') s, COUNT(*) n FROM sales WHERE sold_date>='2026-12-01' GROUP BY 1")
def wk(a,b): return q("SELECT '%s' w,COUNT(DISTINCT sold_date) days,COUNT(*) n,SUM(best_offer) bo,SUM(offer_known) ok,SUM(grader='PSA' AND grade=10) p10,SUM(grader IS NULL) raw,SUM(grader='PSA' AND grade=10 AND card_key IS NOT NULL AND player IS NOT NULL) p10k,COUNT(DISTINCT card_key) ck,ROUND(AVG(price_cents)/100.0,1) av,MIN(price_cents) mn,SUM(price_cents<500) u5,SUM(listing_format='auction') au FROM sales WHERE sold_date>='%s' AND sold_date<'%s' AND COALESCE(sport,'football') IN ('football','nfl')"%(a,a,b))
d=D.date(2026,7,13);ws=[]
while d<D.date(2026,12,30): e=d+D.timedelta(7); ws.append((str(d),str(e))); d=e
with cf.ThreadPoolExecutor(4) as ex:
    for r in ex.map(lambda w:wk(*w),ws):
        for x in r: print("OUT",json.dumps(x,separators=(",",":")))
