import os,json,urllib.request
B="https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"]
def q(s):
    r=urllib.request.Request(B,data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
    return json.loads(urllib.request.urlopen(r,timeout=60).read())["result"][0]["results"]
print("OUT",q("select grader,grade,typeof(grade) t,count(*) n from sales where sold_date>='2026-12-10' and grader in ('PSA','BGS','SGC','CGC') group by 1,2 order by 4 desc limit 16"))
