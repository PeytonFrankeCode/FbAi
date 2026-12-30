import os,json,urllib.request,re,subprocess,collections,tempfile
from concurrent.futures import ThreadPoolExecutor as T
B="https://api.cloudflare.com/client/v4/accounts/%s/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query"%os.environ["A"]
def q(s):
    r=urllib.request.Request(B,data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
    return json.loads(urllib.request.urlopen(r,timeout=60).read())["result"][0]["results"]
env={k:v for k,v in os.environ.items() if k not in("T","A")}
w=tempfile.mkdtemp(); subprocess.run("npm init -y >/dev/null; npm i --silent --ignore-scripts tesseract.js@5 @tesseract.js-data/eng sharp 2>&1 | tail -3",shell=True,cwd=w,env=env)
rows=[]
for g in ("PSA","BGS","SGC","CGC"):
    rows+=q(f"select title,player,year,grade,grader,card_number num,image_url u from sales where price_cents>1500 and sold_date>='2026-12-10' and grader='{g}' and image_url like '%ebayimg%' and player is not null and year is not null and grade is not null and title not like '%lot%' and title not like '%/%' order by random() limit {60 if g=='PSA' else 16}")
def dl(a):
    i,r=a
    try:
        u=re.sub(r"/s-l\d+\.","/s-l1600.",r["u"]); d=urllib.request.urlopen(urllib.request.Request(u,headers={"User-Agent":"Mozilla/5.0"}),timeout=20).read(); open(f"{w}/{i}.img","wb").write(d); return i
    except Exception as e: return None
with T(12) as ex: ok=[i for i in ex.map(dl,enumerate(rows)) if i is not None]
print("OUT rows",len(rows),"photos",len(ok))

open(w+"/o.js","w").write("""
const {createWorker}=require("tesseract.js"),sharp=require("sharp"),path=require("path"),fs=require("fs");
const [,,S,part]=process.argv;const ids=JSON.parse(S).filter((_,i)=>i%4==part);const lang=path.dirname(require.resolve("@tesseract.js-data/eng/package.json"))+"/4.0.0_best_int";
// find the label: rows/cols where dark text sits on a bright area, from a first pass's word boxes
(async()=>{const out={};const k=await createWorker("eng",1,{langPath:lang,gzip:true,cacheMethod:"none"});
const rd=async(b,psm)=>{await k.setParameters({tessedit_pageseg_mode:String(psm)});return (await k.recognize(b,{},{blocks:true,text:true})).data};
for(const i of ids){try{const m=await sharp(i+".img").rotate().toBuffer({resolveWithObject:true});const W=m.info.width,H=m.info.height;const h=Math.round(H*0.36);
const t0=Date.now();const a=await rd(await sharp(m.data).extract({left:0,top:0,width:W,height:h}).resize({width:1800}).grayscale().normalize().png().toBuffer(),11);
const ws=(a.blocks||[]).flatMap(b=>b.paragraphs.flatMap(p=>p.lines.flatMap(l=>l.words))).filter(w=>w.confidence>55&&/[A-Za-z0-9]{3,}/.test(w.text));
const r={a:a.text,b:"",c:"",W,H};
if(ws.length>=2){const s=W/1800;const med=(x)=>x.sort((p,q)=>p-q)[Math.floor(x.length/2)];const hh=med(ws.map(w=>w.bbox.y1-w.bbox.y0));const my=med(ws.map(w=>(w.bbox.y0+w.bbox.y1)/2));const near=ws.filter(w=>Math.abs((w.bbox.y0+w.bbox.y1)/2-my)<hh*7);
let x0=Math.min(...near.map(w=>w.bbox.x0)),x1=Math.max(...near.map(w=>w.bbox.x1)),y0=Math.min(...near.map(w=>w.bbox.y0)),y1=Math.max(...near.map(w=>w.bbox.y1));
const px=(x1-x0)*0.3+hh*2,py=hh*2.5;x0=Math.max(0,(x0-px)*s);x1=Math.min(W,(x1+px)*s);y0=Math.max(0,(y0-py)*s);y1=Math.min(H,(y1+py)*s);
const crop=sharp(await sharp(m.data).extract({left:Math.floor(x0),top:Math.floor(y0),width:Math.floor(x1-x0),height:Math.floor(y1-y0)}).toBuffer()).resize({width:2000}).grayscale().normalize();
r.b=(await rd(await crop.clone().sharpen().png().toBuffer(),6)).text;r.c=(await rd(await crop.clone().png().toBuffer(),11)).text}
r.ms=Date.now()-t0;out[i]=r}catch(e){out[i]={a:"",b:"",c:"",err:String(e)}}}
await k.terminate();fs.writeFileSync("out"+part+".json",JSON.stringify(out))})()""")
ps=[subprocess.Popen(["timeout","170","node","o.js",json.dumps(ok),str(i)],cwd=w,env=env,stderr=subprocess.PIPE,text=True) for i in range(4)]
o={}
for i,p in enumerate(ps):
    e=p.communicate()[1]
    if p.returncode: print("OUT node",p.returncode,e[-300:].replace("\n"," "))
    else: o.update(json.load(open(f"{w}/out{i}.json")))
import difflib
n=lambda s:re.sub(r"[^a-z0-9]","",str(s).lower())
def near(name,t):
    k=n(name); t=n(t)
    if k in t: return True
    L=len(k)
    return L>=6 and any(difflib.SequenceMatcher(None,k,t[j:j+L]).ratio()>=.84 for j in range(max(1,len(t)-L+1)))
def grade(t):
    u=t.upper()
    m=re.search(r"(?:GEM|MINT|MT|PRISTINE|EX|NM|VG)[^0-9]{0,12}(10|9\.5|8\.5|[1-9])(?![0-9])",u)
    if m: return m.group(1)
    if re.search(r"GEM\s*M(IN)?T|GEMMT|PRISTINE",u): return "10"
    if re.search(r"NM[- ]*MT",u): return "8"
    if re.search(r"\bMINT\b",u): return "9"
    m=re.search(r"(?m)^\s*(10|9\.5|8\.5|9|8|7)\s*$",u); return m.group(1) if m else None
C=collections.defaultdict(collections.Counter)
for i in ok:
    r=rows[i]; x=o.get(str(i)); c=C[r["grader"]]; c["n"]+=1
    if not x: continue
    al="\n".join((x["a"],x["b"],x["c"])); last=re.sub(r"\b(jr|sr|ii|iii)\b\.?","",r["player"].lower()).split()[-1]
    for nm,t in (("1pass",x["a"]),("crop",x["b"]+"\n"+x["c"]),("all",al)):
        P=near(r["player"],t) or n(last) in n(t); Y=str(r["year"]) in t.replace("O","0"); g=grade(t); G="%g"%float(r["grade"] or 0)
        c[nm+" player"]+=P; c[nm+" p+y"]+=P and Y; c[nm+" grade ok"]+=g==G; c[nm+" grade wrong"]+=g is not None and g!=G
    c["ms"]+=x.get("ms",0); c["err"]+="err" in x
for g,c in C.items(): print("OUT",g,dict(c))
