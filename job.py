import os,json,urllib.request
u="https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"]
def q(s,p=[]):
    r=json.loads(urllib.request.urlopen(urllib.request.Request(u,data=json.dumps({"sql":s,"params":p}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"}),timeout=60).read())["result"][0]; return r["results"],r["meta"]["rows_read"],round(r["meta"]["duration"])
F="(SELECT rowid AS rid FROM sales_search WHERE sales_search MATCH ?) AS hit CROSS JOIN sales ON sales.rowid = hit.rid"
for t in (["Bo","Nix","Prizm"],["Tom","Brady","2005","Topps","Chrome"],["Caleb","Williams","Downtown"],["Prizm"]):
    m=" AND ".join('"%s"%s'%(w.lower(),"*" if len(w)>3 else "") for w in t); L=" AND ".join("title LIKE ?" for _ in t)+" AND "+" AND ".join("(' '||lower(title)||' ') LIKE ?" for _ in t); B=["%%%s%%"%w for w in t]+["%% %s%s%%"%(w.lower()," " if len(w)<4 else "") for w in t]
    c,cr,_=q("SELECT COUNT(*) n FROM (SELECT 1 FROM sales_search WHERE sales_search MATCH ? LIMIT 20001)",[m]); n=c[0]["n"]
    sel="SELECT item_id FROM %s WHERE price_cents IS NOT NULL AND confidence>=0 AND "+L+" ORDER BY sold_date DESC, item_id LIMIT 500"
    old=q(sel%"sales",B); 
    if n>20000: print("OUT",t,"common, count read",cr,"table read",old[1]); continue
    new=q(sel%F,[m]+B); print("OUT",t,"hits",n,"same",[r["item_id"] for r in old[0]]==[r["item_id"] for r in new[0]],len(new[0]),"| old read",old[1],old[2],"ms | new read",cr+new[1],new[2],"ms")
print("OUT",q("SELECT name FROM sqlite_master WHERE name LIKE 'sales_search_a%'")[0])
