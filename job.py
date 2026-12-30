import os,json,urllib.request,urllib.parse
B="https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"]
def q(s):
    r=urllib.request.Request(B,data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
    return json.loads(urllib.request.urlopen(r,timeout=60).read())["result"][0]["results"]
print("OUT",[r["name"] for r in q("select name from sqlite_master where type='table' and (name like '%growth%' or name like '%visit%' or name like '%acq%')")])
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
r=urllib.request.Request(NS+"/keys?limit=60&prefix=growth",headers={"Authorization":"Bearer "+os.environ["T"]})
print("OUT",[k["name"] for k in json.loads(urllib.request.urlopen(r).read())["result"]][:40])
