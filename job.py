import urllib.request,json,os,time
def q(s):
    for i in range(5):
        try:
            r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/"+os.environ["A"]+"/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query",data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
            j=json.load(urllib.request.urlopen(r,timeout=60))["result"][0]; return j["results"],j["meta"].get("rows_read")
        except Exception as e: err=str(e)[:150]; time.sleep(3*(i+1))
    return err,0
for r in q("SELECT name,sql FROM sqlite_master WHERE tbl_name='sales' AND type='index'")[0]: print("OUT",r["name"],(r["sql"] or "")[:220])
print("OUT",q("PRAGMA table_info(sales)")[0] and [c["name"] for c in q("PRAGMA table_info(sales)")[0]])
print("OUT",q("EXPLAIN QUERY PLAN SELECT item_id FROM sales WHERE player IN ('Jaxon Smith-Njigba','Puka Nacua') AND sold_date>='2026-11-02'"))
print("OUT",q("SELECT player,COUNT(*) n,SUM(card_key IS NOT NULL AND card_key<>'') k FROM sales WHERE player IN ('Jaxon Smith-Njigba','Puka Nacua','Drew Allar') AND sold_date>='2026-11-02' GROUP BY 1"))
print("OUT",q("SELECT card_key,parallel,grader,grade,COUNT(*) n FROM sales WHERE player='Jaxon Smith-Njigba' AND sold_date>='2026-12-02' GROUP BY 1,2,3,4 ORDER BY n DESC LIMIT 8"))
