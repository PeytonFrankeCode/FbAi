import os,json,urllib.request,urllib.parse
NS="https://api.cloudflare.com/client/v4/accounts/%s/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f"%os.environ["A"]
H={"Authorization":"Bearer "+os.environ["T"]}
def raw(u): return urllib.request.urlopen(urllib.request.Request(NS+u,headers=H),timeout=60).read()
print("OUT keys",[ (k["name"],k.get("metadata"),k.get("expiration")) for k in json.loads(raw("/keys?limit=100&prefix=news"))["result"]])
v=raw("/values/news"); d=json.loads(v); print("OUT",type(d).__name__,len(v),len(d))
for a in (d if isinstance(d,list) else d.get("data") or d.get("value") or []):
    if "arch" in a["slug"]: print("OUT",a["slug"],a["status"],"|",a["standfirst"],"| body count 'Mannings':",a["body"].count("Mannings"),"| title:",a["title"])
