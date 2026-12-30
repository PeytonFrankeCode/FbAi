import urllib.request
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
def g(p):
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"}),timeout=60); return r,r.read()
    except Exception as e: return None,str(e).encode()
r,b=g("/"); print("OUT home policy:",r.headers.get("permissions-policy"),"tab:",b"openSlabScan()" in b)
for p in ["/slab.js","/vendor/ocr/tesseract.min.js","/vendor/ocr/worker.min.js","/vendor/ocr/tesseract-core-simd-lstm.wasm.js","/vendor/ocr/tesseract-core-lstm.wasm.js","/vendor/ocr/eng.traineddata.gz","/data/card-index.json","/data/sport-players.json","/data/set-index.json"]:
    r,b=g(p); print("OUT",p,r and r.status,r and r.headers.get("content-type"),r and r.headers.get("content-encoding"),len(b),b[:2].hex())
