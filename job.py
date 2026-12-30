import os,json,urllib.request,re,subprocess,collections,tempfile,time
from concurrent.futures import ThreadPoolExecutor as T
B="https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"]
def q(s):
    for k in range(6):
        try:
            r=urllib.request.Request(B,data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
            return json.loads(urllib.request.urlopen(r,timeout=60).read())["result"][0]["results"]
        except Exception as e:
            print("OUT retry",str(e)[:60]); time.sleep(12)
    raise SystemExit("OUT gave up")
env={k:v for k,v in os.environ.items() if k not in("T","A")}
w=tempfile.mkdtemp()
subprocess.run("git clone -q --depth 1 -b claude/slab-scan https://github.com/peytonfrankecode/fbai site; npm init -y >/dev/null; npm i --silent --ignore-scripts playwright-core 2>&1|tail -2",shell=True,cwd=w,env=env)
rows=[]
for g in ("PSA","BGS","SGC","CGC"):
    rows+=q(f"select title,player,year,grade,grader,card_number num,image_url u from sales where price_cents>1500 and sold_date>='2026-12-10' and grader='{g}' and image_url like '%ebayimg%' and player is not null and year is not null and grade is not null and title not like '%lot%' and title not like '%/%' order by random() limit {60 if g=='PSA' else 16}")
def dl(a):
    i,r=a
    try: open(f"{w}/site/public/{i}.jpg","wb").write(urllib.request.urlopen(urllib.request.Request(re.sub(r"/s-l\d+\.","/s-l1600.",r["u"]),headers={"User-Agent":"Mozilla/5.0"}),timeout=20).read()); return i
    except Exception: return None
with T(12) as ex: ok=[i for i in ex.map(dl,enumerate(rows)) if i is not None]
print("OUT photos",len(ok))
open(w+"/o.js","w").write('''
const {chromium}=require("playwright-core"),http=require("http"),fs=require("fs");const ids=JSON.parse(process.argv[2]);
const s=http.createServer((q,r)=>{const p=q.url.split("?")[0];if(p=="/t"){r.setHeader("content-type","text/html");return r.end("<body><script src=/slab.js></script>")}fs.readFile("site/public"+p,(e,d)=>{if(e){r.statusCode=404;return r.end()}r.setHeader("content-type",p.endsWith(".js")?"text/javascript":p.endsWith(".json")?"application/json":p.endsWith(".jpg")?"image/jpeg":"application/octet-stream");r.end(d)})}).listen(0,async()=>{
const b=await chromium.launch({channel:"chrome"});const out={},Q=[...ids];await Promise.all([0,1,2,3].map(async()=>{const p=await b.newPage();await p.goto("http://localhost:"+s.address().port+"/t");while(Q.length){const i=Q.shift();try{out[i]=await p.evaluate(async i=>{const m=new Image();m.src="/"+i+".jpg";await m.decode();const c=document.createElement("canvas");c.width=m.naturalWidth;c.height=m.naturalHeight;c.getContext("2d").drawImage(m,0,0);const t=Date.now();const r=await SlabScan.readPhoto(c);r.ms=Date.now()-t;r.txt=SlabCore.cardText(r);return r},i)}catch(e){out[i]={err:String(e).slice(0,200)}}}}));
fs.writeFileSync("out.json",JSON.stringify(out));await b.close();s.close()})''')
p=subprocess.run(["timeout","240","node","o.js",json.dumps(ok)],cwd=w,env=env,capture_output=True,text=True)
if p.returncode: print("OUT node",p.returncode,p.stderr[-400:].replace("\n"," "))
o=json.load(open(w+"/out.json")); n=lambda s:re.sub(r"[^a-z]","",re.sub(r"\b(jr|sr|ii|iii|iv)\b","",str(s).lower()))
C=collections.defaultdict(collections.Counter)
for i in ok:
    r=rows[i]; x=o.get(str(i),{}); c=C[r["grader"]]; c["n"]+=1
    if "err" in x: c["err"]+=1; print("OUT",x["err"][:150]) if c["err"]==1 else 0; continue
    a,b=n(x.get("player") or ""),n(r["player"]); P=bool(a) and (a in b or b in a)
    c["player ok"]+=P; c["player WRONG"]+=bool(a) and not P; Y=x.get("year")==r["year"]; c["year ok"]+=Y; c["year WRONG"]+=bool(x.get("year")) and not Y; c["both"]+=P and Y
    c["set"]+=bool(x.get("set")) and all(t in r["title"].lower() for t in x["set"].lower().split()); c["set wrong"]+=bool(x.get("set")) and not all(t in r["title"].lower() for t in x["set"].lower().split())
    G=x.get("grade")==r["grade"]; c["grade ok"]+=G; c["grade WRONG"]+=x.get("grade") is not None and not G; c["grader ok"]+=x.get("grader")==r["grader"]; c["ms"]+=x["ms"]
for g,c in C.items(): print("OUT",g,dict(c))
