import os,json,urllib.request
def q(sql):
    r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"],data=json.dumps({"sql":sql}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"})
    try: d=json.loads(urllib.request.urlopen(r,timeout=100).read())
    except urllib.error.HTTPError as e: print("OUT ERR",sql[:80],e.read()[:300]); return []
    x=d["result"][0]; print("OUT  meta rows_read",x["meta"].get("rows_read"),"ms",x["meta"].get("duration")); return x["results"]
def show(t,s):
    print("OUT ==",t)
    for r in q(s): print("OUT",json.dumps(r,separators=(",",":"))[:700])
show("schema","SELECT name,type,substr(sql,1,650) s FROM sqlite_master WHERE tbl_name IN ('sales','vendor_sales','daily','player_alias') ")
show("tables","SELECT group_concat(name,', ') n FROM sqlite_master WHERE type='table'")
show("months","SELECT substr(sold_date,1,7) m, COUNT(*) days, SUM(sales) sales, SUM(priced) priced, ROUND(SUM(total_cents)/100.0) usd FROM daily GROUP BY 1 ORDER BY 1")
show("vendors","SELECT vendor,substr(sold_date,1,7) m,COUNT(*) n FROM vendor_sales GROUP BY 1,2 ORDER BY 1,2")
show("sample","SELECT * FROM sales ORDER BY rowid DESC LIMIT 2")
