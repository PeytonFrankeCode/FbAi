import urllib.request,re,html
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
for p in ("/players/jaxon-smith-njigba/","/players/drew-allar/"):
    b=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0"}),timeout=60).read().decode()
    i=b.find("<main"); t=b[i:b.find("</main>")]; t=re.sub(r"<script.*?</script>|<style.*?</style>"," ",t,flags=re.S); t=re.sub(r"</(p|h\d|li|tr|section)>","\n",t); t=html.unescape(re.sub(r"<[^>]+>"," ",t)); L=[re.sub(r"\s+"," ",x).strip() for x in t.split("\n")]; L=[x for x in L if x]
    print("OUT ==",p,len(L))
    for x in L[:60]: print("OUT",x[:260])
