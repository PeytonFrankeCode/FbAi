import urllib.request,re
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
gh=lambda p:urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}),timeout=60).read().decode()
for p in ["/players/bo-nix/","/sets/2026-panini-prizm-football/","/sets/2024-panini-prizm-football/","/teams/denver-broncos/"]:
    h=gh(p); print("OUT",p,"old",h.count("/?prefill="),"new",h.count("/#prefill="))
h=gh("/"); a=re.search(r'app\.js\?v=[^"]+',h).group(0); print("OUT",a,"reads hash:","h.get('prefill')" in gh("/"+a))
