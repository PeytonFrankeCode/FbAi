import urllib.request,re
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
gh=lambda p:urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}),timeout=60).read().decode()
h=gh("/"); u=re.search(r'"(/?app\.js\?v=[^"]+)',h).group(1); a=gh("/"+u.lstrip("/"))
print("OUT",u,len(a),[a[max(0,m.start()-160):m.end()+60] for m in re.finditer("prefill",a)][:4])
