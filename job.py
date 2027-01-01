exec(open('q.py').read()) if 0 else None
import urllib.request,json,os
def q(s):
    r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/"+os.environ["A"]+"/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query",data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
    return json.load(urllib.request.urlopen(r,timeout=60))["result"][0]["results"]
for a,b,w in (("Amon","Amoo","%brown%"),("D","E","%Swift%"),("De","Df","%Achane%"),("L","M","%Sneed%"),("DJ","DK","%Turner%"),("Budda","Buddb","%"),("Penei","Penej","%"),("Patrick Mah","Patrick Mai","%")):
    print("OUT",[(r["player"],r["n"]) for r in q("SELECT player,COUNT(*) n FROM sales WHERE player>='%s' AND player<'%s' AND player LIKE '%s' GROUP BY 1 ORDER BY 2 DESC LIMIT 6"%(a,b,w))])
