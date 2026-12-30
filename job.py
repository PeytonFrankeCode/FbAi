import os,json,urllib.request
u="https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"]
def q(s): 
    r=json.loads(urllib.request.urlopen(urllib.request.Request(u,data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"})).read())["result"][0]; return r["results"],r["meta"]["rows_read"]
print("OUT",q("SELECT sold_date,sales FROM daily ORDER BY 1 DESC LIMIT 4")); print("OUT",q("SELECT k,substr(v,1,40) v FROM meta LIMIT 40")); print("OUT",q("SELECT COUNT(*) a, SUM(n) n FROM player_alias"))
