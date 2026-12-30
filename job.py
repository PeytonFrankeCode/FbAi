import urllib.request,re
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
def g(p):
    try: return urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}),timeout=60).read().decode()
    except Exception as e: return "ERR "+str(e)
for p in ["bo-nix","caleb-williams","arch-manning","jj-mccarthy","marvin-harrison-jr","tom-brady"]:
    b=g("/players/%s/"%p); m=re.search(r'<section class="lp-news">.*?</section>',b,re.S); print("OUT",p,len(b),re.findall(r'href="([^"]+)"',m.group(0)) if m else None)
for p in ["is-now-the-time-to-sell-arch-manning","why-im-still-buying-bo-nix-and-you-should-too","jj-mccarthy-should-you-buy-into-the-hype","marvin-harrison-jr-traded-to-the-texans-how-will-this-affect-his-market","young-qb-card-prices-2026"]:
    b=g("/news/"+p); print("OUT",p,re.findall(r'<meta name="(?:description|robots)"[^>]*>',b),re.findall(r'"author":\{"@type":"\w+"',b),[x for s in re.findall(r'<section class="story-links">.*?</section>',b,re.S) for x in re.findall(r'href="([^"]+)"',s)])
print("OUT",re.findall(r"<title>[^<]*|<h1>[^<]*",g("/news")),"news tags",g("/sitemap-news.xml").count("<news:news>"))
