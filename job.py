import urllib.request,urllib.parse,os,json,datetime
B="https://api.cloudflare.com/client/v4/accounts/"+os.environ["A"]+"/storage/kv/namespaces/5cc96b5126ec4e57960b945fb810481f/"
def g(p):
    try: return urllib.request.urlopen(urllib.request.Request(B+p,headers={"Authorization":"Bearer "+os.environ["T"]}),timeout=40).read().decode()
    except Exception as e: return "ERR "+str(e)
print("OUT now",datetime.datetime.utcnow())
for pre in ("playerspot","cache:playerspot","priceblocks","cache:priceblocks"):
    print("OUT",pre,g("keys?limit=20&prefix="+urllib.parse.quote(pre))[:500])
for k in ("playerspot:attempt:v1","cache:playerspot:attempt:v1","playerspot:v1","cache:playerspot:v1"): print("OUT",k,g("values/"+urllib.parse.quote(k,safe=""))[:160])
