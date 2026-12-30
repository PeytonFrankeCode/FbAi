import urllib.request,re,json
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
def g(p):
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}),timeout=60); return r.status,dict(r.headers),r.read().decode()
    except Exception as e: return str(e),{},""
s,h,b=g("/sitemap.xml"); print("OUT sitemap news:",re.findall(r"<loc>([^<]*/news[^<]*)</loc>(.{0,80})",b,re.S)[:20])
for p in ["/news-sitemap.xml","/rss.xml","/feed","/news/rss.xml","/news/feed.xml"]: s,h,b=g(p); print("OUT",p,s,b[:80].replace("\n"," "))
s,h,b=g("/news"); links=list(dict.fromkeys(re.findall(r'href="(/news/[^"#?]+)"',b))); print("OUT /news",s,len(b),links,re.findall(r'<meta name="robots"[^>]*>|<title>[^<]*|<link rel="canonical"[^>]*>',b))
for p in links[:14]:
    s,h,b=g(p); t=re.sub(r"<(script|style)[\s\S]*?</\1>","",b); w=len(re.sub(r"<[^>]+>"," ",t).split())
    ld=re.findall(r'<script type="application/ld\+json">([\s\S]*?)</script>',b)
    print("OUT",p,s,h.get("x-robots-tag"),"words",w,re.findall(r'<title>[^<]*|<meta name="(?:robots|description|author)"[^>]*>|<meta property="(?:og:image|article:[a-z_]+)"[^>]*>|<link rel="canonical"[^>]*>',b),"LD",[x[:700] for x in ld],"internal links",len(set(re.findall(r'href="(/(?:players|sets|teams|news)/[^"]+)"',b))),"ttfb",h.get("cache-control"))
for p in ["/","/sets/2026-panini-prizm-football/","/players/bo-nix/","/players/caleb-williams/"]:
    s,h,b=g(p); print("OUT links to news from",p,sorted(set(re.findall(r'href="(/news[^"]*)"',b))))
