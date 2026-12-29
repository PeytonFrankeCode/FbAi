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
with cf.ThreadPoolExecutor(1): pass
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
def moves(e,l):
    out=[]
    for k in e:
        if k in l and len(e[k])>=2 and len(l[k])>=2:
            a=st.median(r[2] for r in e[k]);b=st.median(r[2] for r in l[k])
            if abs(math.log(b/a))>math.log(6): continue
            out.append((e[k][0][3],math.log(b/a),len(e[k]),len(l[k]),a/100,b/100,e[k][0]))
    return out
P=lambda x:"%+.0f%%"%((math.exp(x)-1)*100)
e,o,l=grp(E_),grp(O_),grp(L_); ml=moves(e,l); mo=moves(e,o)
w=lambda v:wmed([(x[1],math.sqrt(min(x[2],x[3]))) for x in v])
print("OUT market Aug-Oct",P(w(mo)),len(mo),"Aug-Dec",P(w(ml)),len(ml))
ups=["Brock Purdy","Jahmyr Gibbs","Jaxon Smith-Njigba","Josh Allen","Caleb Williams"]; dn=["Omarion Hampton","Fernando Mendoza","Cam Ward","Jayden Daniels","Drake Maye","Bo Nix","Jaxson Dart"]
for n in ups+dn+["Patrick Mahomes","Tom Brady"]:
    a=[x for x in mo if x[0]==n]; b=[x for x in ml if x[0]==n]
    print("OUT #",n,"Aug-Oct",P(w(a)) if a else '-',len(a),"| Aug-Dec",P(w(b)),len(b),"| up share %d%%"%(100*sum(x[1]>0 for x in b)/len(b)))
    for x in sorted(b,key=lambda x:-min(x[2],x[3]))[:4]: print("OUT     $%.0f -> $%.0f (%d,%d)"%(x[4],x[5],x[2],x[3]),(x[6][17] or '')[:80],x[6][10] or 'raw',x[6][11] or '')
import collections as c
for y in range(2017,2027):
    a=[x for x in mo if x[6][12]==y and x[6][13]]; b=[x for x in ml if x[6][12]==y and x[6][13]]
    if len(b)>9: print("OUT rookies",y,"Oct",P(w(a)),len(a),"Dec",P(w(b)),len(b),"players",len(set(x[0] for x in b)))
b=[x for x in ml if x[6][12] and x[6][12]<2000]; print("OUT pre-2000",P(w(b)),len(b))
# grading
base=c.defaultdict(dict)
for k,v in grp(E_+O_+L_).items(): base[k[:6]][(k[6],k[7])]=v
T=[(5,20),(20,50),(50,150),(150,1e9)]
for g in (('PSA',10),('PSA',9),('PSA',8),('SGC',10),('BGS',9.5),('CGC',10)):
    for lo,hi in T:
        r=[]
        for d in base.values():
            if (None,None) in d and g in d and len(d[(None,None)])>=5 and len(d[g])>=3:
                m=st.median(x[2] for x in d[(None,None)])/100
                if lo<=m<hi: r.append(st.median(x[2] for x in d[g])/100/m)
        if len(r)>14: print("OUT grade",g,"raw $%s-%s"%(lo,hi if hi<1e8 else '+'),"cards",len(r),"median x%.1f"%st.median(r),"below raw %d%%"%(100*sum(x<1 for x in r)/len(r)))
A=E_+O_+L_
def dol(rows):
    d=c.defaultdict(lambda:[0,0])
    for r in rows: d[r[3]][0]+=1; d[r[3]][1]+=r[2]/100
    return d
for nm,rows in (("Aug",E_),("Dec",L_)):
    d=dol(rows); tot=sum(v[1] for v in d.values()); print("OUT most money",nm,[(n,v[0],round(v[1]),"%.1f%%"%(100*v[1]/tot)) for n,v in sorted(d.items(),key=lambda x:-x[1][1])[:12]])
print("OUT == top sales")
seen=set()
for r in q2("SELECT %s FROM sales INDEXED BY idx_sales_sport WHERE sport='football' AND sold_date>='2026-07-14' AND best_offer=0 AND price_cents>=3000000 ORDER BY price_cents DESC LIMIT 45"%C):
    if r[0] in AW: continue
    print("OUT $%d %s %s | %s"%(r[2]/100,r[1],r[14],r[15][:110]))
