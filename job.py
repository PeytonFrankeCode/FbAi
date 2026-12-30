import urllib.request,re
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
gh=lambda p:urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}),timeout=60)
sm=gh("/sitemap.xml").read().decode(); print("OUT sitemap",sm.count("<loc>"))
for i in ["panini-prizm","panini-immaculate-collection","topps-inception","onit-athlete-texas"]:
    p="/sets/2026-%s-football/"%i; r=gh(p); h=r.read().decode()
    print("OUT",i,r.status,"header:",r.headers.get("x-robots-tag"),"meta:",re.findall(r'<meta name="robots"[^>]*>',h),"in sitemap:",p+"<" in sm,"ads:","adsbygoogle" in h)
