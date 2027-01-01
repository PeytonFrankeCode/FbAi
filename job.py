import urllib.request,re,collections
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
def g(p):
    r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0"}),timeout=60); return r.status,r.headers,r.read().decode()
s,h,b=g("/sitemap.xml"); u=re.findall(r"<loc>([^<]+)",b); c=collections.Counter("/".join(x.split("/")[3:5]) if x.split("/")[3] in("basketball","baseball") else x.split("/")[3] for x in u); print("OUT",len(u),c.most_common(15))
for p in ("/players/jaxon-smith-njigba/","/players/puka-nacua/","/sets/2023-panini-prizm-football/"):
    s,h,b=g(p); t=re.sub(r"<script.*?</script>|<style.*?</style>|<[^>]+>"," ",b,flags=re.S)
    print("OUT",p,s,h.get("x-robots-tag"),re.findall(r'<meta name="robots"[^>]*>',b),re.findall(r'<link rel="canonical"[^>]*>',b),"words",len(t.split()),re.findall(r"<title>(.*?)</title>",b))
