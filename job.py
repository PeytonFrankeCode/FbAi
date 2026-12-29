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
    for t in range(3):
        try:
            r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/raw"%os.environ["A"],data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"content-type":"application/json"})
            return json.loads(urllib.request.urlopen(r,timeout=100).read())["result"][0]["results"]["rows"]
        except Exception as e: err=e
    print("OUT ERR",str(err)[:200]); return []
AW=set(x[0] for x in q2("SELECT item_id FROM vendor_sales WHERE vendor='auctionwatch'"))
C="item_id,sold_date,price_cents,player,card_key,parallel,print_run,subset,is_auto,is_relic,grader,grade,year,is_rookie,listing_format,title,set_name,card_name"
def day(d): return q2("SELECT %s FROM sales WHERE sold_date='%s' AND COALESCE(sport,'football')='football' AND currency='USD' AND best_offer=0 AND price_cents>=300 AND player IS NOT NULL AND card_key IS NOT NULL"%(C,d))
def load(a,b):
    ds=[];d=D.date.fromisoformat(a)
    while d<=D.date.fromisoformat(b): ds.append(str(d)); d+=D.timedelta(1)
    with cf.ThreadPoolExecutor(6) as ex: rows=[r for x in ex.map(day,ds) for r in x]
    bad=re.compile(r"\b(lots?|reprint|custom|digital|break|box|pack|case|u pick|you pick|choose|complete set|facsimile|proxy|rp|aceo|novelty)\b|\(\d+\)",re.I)
    return [r for r in rows if r[0] not in AW and '/' not in r[3] and not bad.search(r[15])]
def key(r): return (r[4],(r[5] or '').lower(),r[6],(r[7] or '').lower(),r[8],r[9],r[10],r[11])
E_=load('2026-08-03','2026-08-30'); L_=load('2026-12-01','2026-12-28')
print("OUT rows early",len(E_),"late",len(L_),"early auctions",sum(r[14]=='auction' for r in E_),"late auctions",sum(r[14]=='auction' for r in L_))
def grp(rows,auc=True):
    g=collections.defaultdict(list)
    for r in rows:
        if auc and r[14]!='auction': continue
        if r[10] is None and r[2]<500: continue
        g[key(r)].append(r)
    return g
def moves(e,l,mn=2):
    out=[]
    for k in e:
        if k in l and len(e[k])>=mn and len(l[k])>=mn:
            a=st.median(r[2] for r in e[k]);b=st.median(r[2] for r in l[k])
            x=math.log(b/a)
            if abs(x)>math.log(6): continue
            out.append((e[k][0][3],x,len(e[k]),len(l[k]),a,b,k,e[k][0]))
    return out
def wmed(v):
    v=sorted(v);t=sum(w for _,w in v);c=0
    for x,w in v:
        c+=w
        if c>=t/2: return x
for name,auc in (("auctions",True),("all non-offer",False)):
    ge,gl=grp(E_,auc),grp(L_,auc); m=moves(ge,gl)
    print("OUT ##",name,"matched cards",len(m),"market median %+.0f%%"%((math.exp(wmed([(x[1],math.sqrt(min(x[2],x[3]))) for x in m]))-1)*100))
    for lab,f in (("raw",lambda k:k[6] is None),("PSA10",lambda k:k[6]=='PSA' and k[7]==10),("PSA9",lambda k:k[6]=='PSA' and k[7]==9)):
        s=[x for x in m if f(x[6])]
        if s: print("OUT   ",lab,len(s),"%+.0f%%"%((math.exp(wmed([(x[1],math.sqrt(min(x[2],x[3]))) for x in s]))-1)*100))
    for y in range(2017,2027):
        s=[x for x in m if x[7][12]==y and x[7][13]]
        if len(s)>9: print("OUT    rookies",y,len(s),"%+.0f%%"%((math.exp(wmed([(x[1],math.sqrt(min(x[2],x[3]))) for x in s]))-1)*100))
    p=collections.defaultdict(list)
    for x in m: p[x[0]].append(x)
    res=[]
    random.seed(1)
    for n,v in p.items():
        if len(v)<6 or sum(x[3] for x in v)<20: continue
        z=[(x[1],math.sqrt(min(x[2],x[3]))) for x in v]
        bs=sorted(wmed(random.choices(z,k=len(z))) for _ in range(300))
        res.append((wmed(z),n,len(v),sum(x[2] for x in v),sum(x[3] for x in v),bs[30],bs[270]))
    res.sort()
    P=lambda x:"%+.0f%%"%((math.exp(x)-1)*100)
    print("OUT players",len(res))
    for t,s in (("UP",res[::-1][:22]),("DOWN",res[:22])):
        for r in s: print("OUT ",t,r[1],P(r[0]),"cards",r[2],"sales",r[3],r[4],"80%",P(r[5]),P(r[6]))
