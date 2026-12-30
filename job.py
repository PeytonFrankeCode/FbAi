import os,json,urllib.request
u="https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"]
q=lambda s:json.loads(urllib.request.urlopen(urllib.request.Request(u,data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"})).read())["result"][0]["results"]
print("OUT",q("SELECT day,src,signups,trials,paid FROM growth_stats WHERE day>='2026-12-15' AND (signups>0 OR trials>0 OR paid>0) ORDER BY day"))
