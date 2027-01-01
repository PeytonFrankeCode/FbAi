import urllib.request,json,os,re,base64
def q(s):
    r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/"+os.environ["A"]+"/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query",data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
    return json.load(urllib.request.urlopen(r,timeout=60))["result"][0]["results"]
print("OUT",[(r["player"],r["n"],r["r"]) for r in q("SELECT player,COUNT(*) n,SUM(sold_date>='2026-12-02') r FROM sales WHERE player>='Amon' AND player<'Amoo' GROUP BY 1 ORDER BY 2 DESC LIMIT 8")])
h=urllib.request.urlopen(urllib.request.Request("https://the-card-huddle.thecardhuddleoffical.workers.dev/players/jaxon-smith-njigba/",headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}),timeout=40).read().decode()
m=re.search(r'<div[^>]*data-price-key[^>]*>(.*?)</section>',h,re.S); b=base64.b64encode(m.group(1).encode()).decode() if m else ''
for i in range(0,len(b),3000): print("OUTP",b[i:i+3000])
