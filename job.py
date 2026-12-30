import json,urllib.request,urllib.error,collections,re
def g(p):
    try: return urllib.request.urlopen(urllib.request.Request('https://the-card-huddle.thecardhuddleoffical.workers.dev'+p,headers={"User-Agent":"Mozilla/5.0"}),timeout=60).read().decode()
    except urllib.error.HTTPError as e: return '{}'
d=json.loads(g('/api/stats/api-calls'))
print("OUT keys",list(d))
print("OUT days",{k:v["browse"] for k,v in list(d["daily"].items())[-14:]})
for k,v in d.items():
    if k in("daily",): continue
    if isinstance(v,list):
        print("OUT list",k,len(v))
        if v and isinstance(v[0],dict) and "time" in v[0]:
            c=collections.Counter((x.get("source"),x.get("endpoint")) for x in v); print("OUT  src",c.most_common(12))
            h=collections.Counter(x["time"][:13] for x in v); print("OUT  hours",sorted(h.items()))
            c=collections.Counter(len(set([x["keywords"]])) for x in v)
            u=collections.Counter(re.sub(r"\d","#",str(x["keywords"]))[:70] for x in v); print("OUT  shapes",u.most_common(25))
    else: print("OUT",k,json.dumps(v)[:1500])
