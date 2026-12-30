import urllib.request,urllib.parse,json
from concurrent.futures import ThreadPoolExecutor as T
B="https://the-card-huddle.thecardhuddleoffical.workers.dev/api/direct-search?mode=sold&q="
def f(q):
    try:
        d=json.loads(urllib.request.urlopen(urllib.request.Request(B+urllib.parse.quote(q),headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}),timeout=50).read())
        r=next((d[k] for k in ("results","items","sales","listings") if isinstance(d.get(k),list)),None); ps=sum("psa 10" in str(x.get("title","")).lower() for x in r or [])
        return q,len(r) if r is not None else list(d)[:12],"psa10",ps
    except Exception as e: return q,str(e)[:80]
with T(4) as ex:
    for r in ex.map(f,["2024 Prizm Bo Nix Silver #333 PSA 10","2024 Prizm Bo Nix Silver PSA 10","2024 Prizm Bo Nix PSA 10","2023 Prizm C.J. Stroud #339 PSA 10","2023 Prizm CJ Stroud #339 PSA 10","2020 Prizm Justin Herbert #325 PSA 10","2020 Donruss Optic Justin Herbert #153 PSA 10","2017 Prizm Patrick Mahomes #269 PSA 9"]): print("OUT",r)
