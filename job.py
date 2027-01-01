import subprocess,os
subprocess.run("git clone -q --depth 1 -b claude/fix-player-section https://github.com/PeytonFrankeCode/FbAi r && cd r && npm ci --omit=dev --silent --no-audit --no-fund >/dev/null 2>&1",shell=True)
open("r/t.js","w").write(r'''
const q=async(sql,params)=>{const r=await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.A}/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query`,{method:'POST',headers:{Authorization:'Bearer '+process.env.T,'Content-Type':'application/json'},body:JSON.stringify({sql,params})});const j=await r.json();if(!j.success)throw new Error('D1_ERROR '+JSON.stringify(j.errors).slice(0,300));return j.result[0]};
const st=(sql,p=[])=>({bind:(...a)=>st(sql,a),all:async()=>{const t=Date.now();const r=await q(sql,p);if(/image_url/.test(sql))T.push([Date.now()-t,r.results.length,r.meta.duration]);return r},run:()=>q(sql,p),first:async()=>(await q(sql,p)).results[0]||null});
const T=[];const kv=new Map();const KV={get:async k=>kv.get(k)||null,put:async(k,v)=>{kv.set(k,v)},delete:async k=>kv.delete(k),list:async()=>({keys:[]})};
const env={};const db={prepare:s=>st(s),batch:async()=>[]};
(async()=>{const fs=require('fs');const w=fs.readFileSync('wrangler.toml','utf8');for(const m of w.matchAll(/binding\s*=\s*"([^"]+)"/g))env[m[1]]=/DB|D1/.test(m[1])?db:KV;delete env.ASSETS;console.log('OUT bindings',Object.keys(env).join());
const s=require('./server.js');await s.connectDB(env);const c=process.cpuUsage();const t=Date.now();let r;try{r=await s.buildPlayerSpotlights()}catch(e){r='THROW '+e.stack.slice(0,500)}
console.log('OUT',JSON.stringify(r),'sec',(Date.now()-t)/1000,'cpu',process.cpuUsage(c).user/1e6);console.log('OUT due',await s.playerSpotlightsDue());T.sort((a,b)=>b[1]-a[1]);console.log('OUT biggest',JSON.stringify(T.slice(0,4)),'keys',[...kv.keys()].join());process.exit()})()
''')
subprocess.run(["timeout","80","node","t.js"],cwd="r",stderr=subprocess.STDOUT)
