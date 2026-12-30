import os,json,urllib.request,re,statistics as st,math,collections
from concurrent.futures import ThreadPoolExecutor as T
B="https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"]
def q(s):
    for k in range(3):
        try:
            r=urllib.request.Request(B,data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
            return json.loads(urllib.request.urlopen(r,timeout=60).read())["result"][0]["results"]
        except Exception as e: err=str(e)+(e.read().decode()[:200] if hasattr(e,'read') else '')
    print("OUT ERR",err); return []
BAD=re.compile(r"\b(lot|lots|break|digital|reprint|custom|case|box|pack|you pick|u pick|pick your|complete your|choose)\b",re.I)
def job(a):
    y,m=a
    return a,q(f"""select s.card_key k,s.player p,s.parallel par,s.subset sub,coalesce(s.grader,'')||coalesce(s.grade,'') g,s.is_rookie rk,s.is_auto au,s.price_cents c,s.title t,s.sold_date d
 from (SELECT rowid rid FROM sales_search WHERE sales_search MATCH '{y} prizm') h CROSS JOIN sales s ON s.rowid=h.rid
 where s.sold_date>='2026-{m}-01' and s.sold_date<'2026-{m}-32' and s.year={y} and (s.sport is null or lower(s.sport)='football') and s.card_key is not null and s.price_cents>=300""")
D={}
with T(6) as ex:
    for a,r in ex.map(job,[(y,m) for y in (2025,2024,2023) for m in ("08","12")]): D[a]=[x for x in r if not BAD.search(x["t"]) and not re.search("draft|collegiate|basketball|monopoly",x["t"],re.I)]
for a in D: print("OUT",a,len(D[a]),"days",len({x["d"] for x in D[a]}))
def cmp(y,f=lambda x:True,minn=2):
    G=[collections.defaultdict(list),collections.defaultdict(list)]
    for i,m in enumerate(("08","12")):
        for x in D[(y,m)]:
            if f(x): G[i][(x["k"],x["g"])].append(x["c"])
    R=[(math.log(st.median(G[1][k])/st.median(G[0][k])),k) for k in G[0] if len(G[0][k])>=minn and len(G[1].get(k,[]))>=minn]
    if len(R)<8: return len(R),None
    v=sorted(r for r,_ in R); return len(R),"typical %+.0f%%"%(100*(math.exp(st.median(v))-1)),"up %d%%"%(100*sum(r>0 for r in v)/len(v)),"sales %d/%d"%(sum(len(G[0][k]) for _,k in R),sum(len(G[1][k]) for _,k in R))
for y in (2025,2024,2023):
    print("OUT",y,"all",cmp(y),"min3",cmp(y,minn=3),"raw",cmp(y,lambda x:x["g"]==""),"psa10",cmp(y,lambda x:x["g"].upper().startswith("PSA10")),"rookie",cmp(y,lambda x:x["rk"]),"vets",cmp(y,lambda x:not x["rk"]))
cnt=collections.Counter(x["p"] for x in D[(2025,"12")]); res=[]
for p,_ in cnt.most_common(45):
    r=cmp(2025,lambda x:x["p"]==p)
    if r[1]: res.append((p,)+r)
for r in sorted(res,key=lambda r:-int(r[2].split()[1].strip('%'))): print("OUT",r)
