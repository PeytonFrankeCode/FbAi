import os,json,urllib.request,urllib.parse
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
H={"Authorization":"Bearer "+os.environ["T"]}
def raw(u): return urllib.request.urlopen(urllib.request.Request(NS+u,headers=H),timeout=60).read()

import datetime,copy
OLD="Arch Mannings Market is near impossible to decipher, but we can help make it more simple"
NEW="Arch Manning\u2019s market is near impossible to decipher, but we can help make it simpler."
d=json.loads(raw("/values/news")); before=copy.deepcopy(d)
hit=[a for a in d if a["slug"]=="is-now-the-time-to-sell-arch-manning"]
assert len(hit)==1 and hit[0]["standfirst"].strip()==OLD,"changed since"
hit[0]["standfirst"]=NEW; hit[0]["updatedAt"]=datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
r=urllib.request.Request(NS+"/values/news",data=json.dumps(d,ensure_ascii=False,separators=(",",":")).encode(),headers={**H,"Content-Type":"text/plain"},method="PUT")
print("OUT put",json.loads(urllib.request.urlopen(r,timeout=60).read())["success"])
now=json.loads(raw("/values/news"))
print("OUT articles",len(before),len(now),"changed fields",[(a["slug"],k) for a,b in zip(before,now) for k in b if a.get(k)!=b[k]])
print("OUT",[a["standfirst"] for a in now if "arch" in a["slug"]])
