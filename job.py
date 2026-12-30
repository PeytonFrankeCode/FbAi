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
    rows+=q(f"select title,player,year,grade,grader,card_number num,image_url u from sales where sold_date>='2026-12-10' and grader='{g}' and image_url like '%ebayimg%' and player is not null and year is not null limit {48 if g=='PSA' else 14}")
def dl(a):
    i,r=a
    try:
        u=re.sub(r"/s-l\d+\.","/s-l1600.",r["u"]); d=urllib.request.urlopen(urllib.request.Request(u,headers={"User-Agent":"Mozilla/5.0"}),timeout=20).read(); open(f"{w}/{i}.img","wb").write(d); return i
    except Exception as e: return None
with T(12) as ex: ok=[i for i in ex.map(dl,enumerate(rows)) if i is not None]
print("OUT rows",len(rows),"photos",len(ok))
open(w+"/o.js","w").write('''
const {createWorker}=require("tesseract.js"),sharp=require("sharp"),path=require("path"),fs=require("fs");
const ids=JSON.parse(process.argv[2]);const lang=path.dirname(require.resolve("@tesseract.js-data/eng/package.json"))+"/4.0.0_best_int";
(async()=>{const out={},q=[...ids];await Promise.all([0,1,2,3].map(async()=>{const k=await createWorker("eng",1,{langPath:lang,gzip:true,cacheMethod:"none"});await k.setParameters({tessedit_pageseg_mode:"11"});
while(q.length){const i=q.shift();try{const m=await sharp(i+".img").rotate().toBuffer({resolveWithObject:true});const W=m.info.width,H=m.info.height;const b=await sharp(m.data).extract({left:0,top:0,width:W,height:Math.round(H*0.36)}).resize({width:1800}).grayscale().normalize().png().toBuffer();const t=Date.now();const r=await k.recognize(b);out[i]={t:r.data.text,ms:Date.now()-t,W,H}}catch(e){out[i]={t:"",err:String(e)}}}await k.terminate()}));fs.writeFileSync("out.json",JSON.stringify(out))})()''')
p=subprocess.run(["timeout","150","node","o.js",json.dumps(ok)],cwd=w,env=env,capture_output=True,text=True); 
if p.returncode: print("OUT node",p.returncode,p.stderr[-400:].replace("\n"," "))
o=json.load(open(w+"/out.json")); n=lambda s:re.sub(r"[^a-z0-9]","",str(s).lower())
C=collections.defaultdict(collections.Counter)
for i in ok:
    r=rows[i]; t=n(o[str(i)]["t"]); c=C[r["grader"]]; c["n"]+=1
    last=n(re.sub(r"\b(jr|sr|ii|iii)\b\.?","",r["player"].lower()).split()[-1]); g=("%g"%float(r["grade"])) if r["grade"] is not None else "x"
    P=last in t; Y=str(r["year"]) in t; G=re.search(r"(?<![0-9.])"+re.escape(g)+r"(?![0-9.])",o[str(i)]["t"]) is not None
    c["player"]+=P; c["year"]+=Y; c["grade"]+=G; c["player+year"]+=P and Y; c["num"]+=bool(r["num"]) and n(r["num"]) in t; c["cert"]+=bool(re.search(r"\d{7,10}",o[str(i)]["t"])); c["ms"]+=o[str(i)].get("ms",0); c["small"]+=o[str(i)].get("H",0)<900; c["err"]+="err" in o[str(i)]
for g,c in C.items(): print("OUT",g,dict(c))
