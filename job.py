import urllib.request,re
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
def g(p):
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}),timeout=40); return r.status,r.read().decode(),r.headers.get("X-Robots-Tag")
    except Exception as e: return 0,str(e),None
s,x,_=g("/sitemap.xml"); L=re.findall(r"<loc>https://[^/]+([^<]*)",x)
print("OUT sitemap",s,len(L),"players",sum(l.startswith("/players/") for l in L),"sets",sum(l.startswith("/sets/") for l in L),"home","/" in L)
for p in ("/","/players/jaxon-smith-njigba/","/players/amon-ra-st-brown/","/players/shedeur-sanders/","/sets/2024-panini-prizm-football/","/sets/2025/","/players/terrell-davis/","/players/kurt-warner/","/teams/denver-broncos/"):
    s,h,r=g(p); m=re.search(r'id="last-30-days".*?lp-price-lede">(.*?)</p>',h,re.S)
    print("OUT",p,s,"robots",r,"gbot",'name="googlebot"' in h,"ads",h.count('class="lp-ad'),"fold",h.count("lp-fold"),"spot",re.sub("<[^>]+>","",m.group(1))[:200] if m else None)
