import os,json,urllib.request
from concurrent.futures import ThreadPoolExecutor as T
B="https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"]
def q(s):
    try:
        r=urllib.request.Request(B,data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
        return json.loads(urllib.request.urlopen(r,timeout=60).read())["result"][0]["results"]
    except Exception as e: return str(e)+" "+(e.read().decode()[:200] if hasattr(e,'read') else '')
print("OUT",q("select name,sql from sqlite_master where name in ('vendor_sales','sales_search')"))
print("OUT",q("select * from vendor_sales limit 0"))
print("OUT",q("select name from pragma_table_info('vendor_sales')"))
