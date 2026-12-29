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
P=lambda x:"%+.1f%%"%((math.exp(x)-1)*100)
w=lambda v:wmed([(x[1],math.sqrt(min(x[2],x[3]))) for x in v])
au=lambda R:[r for r in R if r[14]=='auction']
e,o,l=grp(E_),grp(O_),grp(L_); ml=moves(e,l); mo=moves(e,o); ma=moves(grp(au(E_)),grp(au(L_))); random.seed(2)
print("OUT market",P(w(ml)),len(ml),"auction",P(w(ma)),len(ma),"rows",len(E_),len(O_),len(L_))
b=[x for x in ml if x[6][12] and x[6][12]<2000]; print("OUT pre2000",P(w(b)),len(b))
for n in ["Caleb Williams","Shedeur Sanders","Jaxson Dart","Drake Maye","Bo Nix","Jayden Daniels","Cam Ward","Tyler Shough","J.J. McCarthy","Michael Penix","Dillon Gabriel","Quinn Ewers","Will Howard","Jalen Milroe","Joe Milton","Spencer Rattler","Patrick Mahomes","Josh Allen","Brock Purdy"]:
    f=lambda m:[x for x in m if x[0]==n]
    v=f(ml)
    if not v: continue
    z=[(x[1],math.sqrt(min(x[2],x[3]))) for x in v]; bs=sorted(wmed(random.choices(z,k=len(z))) for _ in range(500))
    print("OUT #",n,"Dec",P(w(v)),"cards",len(v),"sales",sum(x[2] for x in v),sum(x[3] for x in v),"range80",P(bs[50]),P(bs[450]),"rose %d"%sum(x[1]>0 for x in v),"| Oct",P(w(f(mo))) if f(mo) else '-',len(f(mo)),"| auction",P(w(f(ma))) if f(ma) else '-',len(f(ma)))
    if n in ("Caleb Williams","Shedeur Sanders","Jaxson Dart","Drake Maye","Bo Nix","Jayden Daniels","Cam Ward","Tyler Shough"):
        for x in sorted(v,key=lambda x:-min(x[2],x[3]))[:8]: print("OUT    %.2f|%.2f|%d|%d|%s|%s %s|%s"%(x[4],x[5],x[2],x[3],x[6][17],x[6][10] or 'raw',x[6][11] or '',x[6][4]))
