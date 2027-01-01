import urllib.request,urllib.error,re
B="https://the-card-huddle.thecardhuddleoffical.workers.dev"
def g(p):
    try: r=urllib.request.urlopen(urllib.request.Request(B+p,headers={"User-Agent":"Mozilla/5.0"}),timeout=60); return r.status,r.read().decode()
    except urllib.error.HTTPError as e: return e.code,e.read().decode()[:300]
for p in ("/affiliate","/partner-terms","/privacy","/es"):
    s,b=g(p); print("OUT",p,s,"TCH LLC",b.count("TCH LLC"),"placeholder",b.count("OPERATOR LEGAL"),"per 1,000",b.count("per 1,000 real"),"adult",b.count('name="adult"'),"v5",b.count("Version 5"),"Partners",b.count("PayPal"))
for c in ("TCH","tch","NOPE123"): print("OUT code",c,g("/api/partners/code?c="+c))
