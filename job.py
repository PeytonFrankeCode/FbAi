import urllib.request,re
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
for i in ["2026-panini-prizm-football","2024-panini-prizm-football"]:
    h=urllib.request.urlopen(urllib.request.Request(B+"/sets/%s/"%i,headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}),timeout=60).read().decode()
    print("OUT",i,[h[max(0,m.start()-90):m.end()+60].replace("\n"," ") for m in re.finditer("adsbygoogle|ad-gate|ads-gate",h)][:5])
