import os,json,urllib.request
from concurrent.futures import ThreadPoolExecutor as T
B="https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"]
def q(s):
    try:
        r=urllib.request.Request(B,data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
        return json.loads(urllib.request.urlopen(r,timeout=60).read())["result"][0]["results"]
    except Exception as e: return str(e)+" "+(e.read().decode()[:200] if hasattr(e,'read') else '')
F="(SELECT rowid AS rid FROM sales_search WHERE sales_search MATCH '%s') h CROSS JOIN sales s ON s.rowid=h.rid"
J=["select name,type from pragma_table_info('sales')",
"select count(*) n from sales_search where sales_search match '2025 prizm'",
"select count(*) n from sales_search where sales_search match '2024 prizm'"]
for r in T(3).map(q,J): print("OUT",r)
for y in ("2025","2024"):
    for d in ("sold_date","date","sale_date"):
        r=q("select substr(s.%s,1,7) m,count(*) n from %s group by m order by m"%(d,F%(y+" prizm")))
        if isinstance(r,list): print("OUT",y,d,r); break

