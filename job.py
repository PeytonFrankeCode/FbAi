import os,json,urllib.request
def q(sql):
    r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"],data=json.dumps({"sql":sql}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"})
    try: d=json.loads(urllib.request.urlopen(r,timeout=100).read())
    except urllib.error.HTTPError as e: print("OUT ERR",sql[:80],e.read()[:300]); return []
    x=d["result"][0]; print("OUT  meta rows_read",x["meta"].get("rows_read"),"ms",x["meta"].get("duration")); return x["results"]
def show(t,s):
    print("OUT ==",t)
    for r in q(s): print("OUT",json.dumps(r,separators=(",",":"))[:700])
import re,math,collections,statistics as st,random,datetime as D,concurrent.futures as cf,sys
real=print
def q2(s):
    for t in range(6):
        try:
            r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/raw"%os.environ["A"],data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"})
            return json.loads(urllib.request.urlopen(r,timeout=100).read())["result"][0]["results"]["rows"]
        except Exception as e: err=e; import time; time.sleep(3+3*t)
    print("OUT ERR",str(err)[:200]); return []
AW=set(x[0] for x in q2("SELECT item_id FROM vendor_sales WHERE vendor='auctionwatch'"))
C="item_id,sold_date,price_cents,player,card_key,parallel,print_run,subset,is_auto,is_relic,grader,grade,year,is_rookie,listing_format,title,set_name,card_name"
def day(d): return q2("SELECT %s FROM sales WHERE sold_date='%s' AND COALESCE(sport,'football')='football' AND currency='USD' AND best_offer=0 AND price_cents>=300 AND player IS NOT NULL AND card_key IS NOT NULL"%(C,d))
def load(a,b):
    ds=[];d=D.date.fromisoformat(a)
    while d<=D.date.fromisoformat(b): ds.append(str(d)); d+=D.timedelta(1)
    with cf.ThreadPoolExecutor(4) as ex: rows=[r for x in ex.map(day,ds) for r in x]
    bad=re.compile(r"\b(lots?|reprint|custom|digital|break|box|pack|case|u pick|you pick|choose|complete set|facsimile|proxy|rp|aceo|novelty)\b|\(\d+\)",re.I)
    return [r for r in rows if r[0] not in AW and '/' not in r[3] and not bad.search(r[15])]
def par(r):
    p=re.sub(r'[^a-z0-9 ]',' ',(r[5] or '').lower()); p=re.sub(r'\b(prizms?|base)\b',' ',p); return ' '.join(p.split())
def key(r):
    k=re.sub(r'-prizm$','',re.sub(r'-silver-prizm$','-silver',r[4])) if re.search(r'-n[^-]+-.*prizm$',r[4]) else r[4]
    return (k,par(r),r[6],(r[7] or '').lower(),r[8],r[9],r[10],r[11])
E_=load('2026-08-03','2026-08-30'); L_=load('2026-12-01','2026-12-28'); O_=load('2026-10-05','2026-10-28')
def grp(rows):
    g=collections.defaultdict(list)
    for r in rows:
        if r[10] is None and r[2]<500: continue
        g[key(r)].append(r)
    return g
def wmed(v):
    v=sorted(v);t=sum(w for _,w in v);c=0
    for x,w in v:
        c+=w
        if c>=t/2: return x
def moves(e,l,cap=6):
    out=[]
    for k in e:
        if k in l and len(e[k])>=2 and len(l[k])>=2:
            a=st.median(r[2] for r in e[k]);b=st.median(r[2] for r in l[k])
            if abs(math.log(b/a))>math.log(cap): continue
            out.append((e[k][0][3],math.log(b/a),len(e[k]),len(l[k]),a/100,b/100,e[k][0]))
    return out

P=lambda x:"%+.0f%%"%((math.exp(x)-1)*100)
w=lambda v:wmed([(x[1],math.sqrt(min(x[2],x[3]))) for x in v])
no=re.compile(r"draft|collegiate|monopoly|deca|no huddle|black|wnba|basketball|flashback",re.I)
def pz(y): return lambda r: r[12]==y and re.search("prizm",r[16] or "",re.I) and not no.search(r[16]) and not re.search(r"draft picks|collegiate|monopoly|mosaic|select",r[15],re.I)
print("OUT sets",collections.Counter((r[12],r[16]) for r in L_ if re.search("prizm",r[16] or "",re.I) and r[12] in (2023,2024,2025)).most_common(14))
random.seed(2)
def line(n,ml):
    if len(ml)<8: return "%s: only %d cards"%(n,len(ml))
    z=[(x[1],math.sqrt(min(x[2],x[3]))) for x in ml]; bs=sorted(wmed(random.choices(z,k=len(z))) for _ in range(400))
    return "%s %s cards %d sales %d/%d rose %d range80 %s %s"%(n,P(w(ml)),len(ml),sum(x[2] for x in ml),sum(x[3] for x in ml),sum(x[1]>0 for x in ml),P(bs[40]),P(bs[360]))
gE,gO,gL=grp(E_),grp(O_),grp(L_)
print("OUT",line("ALL football",moves(gE,gL)))
MM={}
for y in (2025,2024,2023):
    f=pz(y); e,o,l=[{k:v for k,v in g.items() if f(v[0])} for g in (gE,gO,gL)]
    m=MM[y]=moves(e,l); mo=moves(e,o)
    print("OUT",y,line("all",m),"| volume",sum(map(len,e.values())),sum(map(len,l.values())),"| Aug-Oct",line("",mo))
    for n,g in (("rookies",lambda r:r[13]),("vets",lambda r:not r[13]),("raw",lambda r:r[10] is None),("PSA10",lambda r:r[10]=="PSA" and str(r[11])=="10"),("auto",lambda r:r[8]),("silver",lambda r:par(r)=="silver"),("base",lambda r:par(r)=="")): print("OUT   ",y,line(n,[x for x in m if g(x[6])]))
    au2=moves({k:[r for r in v if r[14]=="auction"] for k,v in e.items()},{k:[r for r in v if r[14]=="auction"] for k,v in l.items()}); print("OUT    ",y,line("auctions only",au2))
m=MM[2025]; by=collections.defaultdict(list)
for x in m: by[x[0]].append(x)
for n,v in sorted(by.items(),key=lambda a:-len(a[1]))[:26]:
    if len(v)>=4: print("OUT P",n,P(w(v)),"cards",len(v),"sales",sum(x[2] for x in v),sum(x[3] for x in v),"rose",sum(x[1]>0 for x in v))
print("OUT PARS",collections.Counter(par(x[6]) for x in m).most_common(12))
S1=[x for x in m if par(x[6])=="silver" and x[6][13] and x[6][10] is None and not x[6][8]]
for x in sorted(S1,key=lambda x:-x[4])[:22]: print("OUT SILVER",x[0],"$%.2f"%x[4],"$%.2f"%x[5],P(x[1]),x[2],x[3],x[6][17])
for x in sorted([x for x in m if min(x[2],x[3])>=8],key=lambda x:x[1])[:6]+sorted([x for x in m if min(x[2],x[3])>=8],key=lambda x:-x[1])[:6]: print("OUT EXT",x[0],"$%.2f $%.2f"%(x[4],x[5]),P(x[1]),x[2],x[3],x[6][5],x[6][7],x[6][10],x[6][11])
