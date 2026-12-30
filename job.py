import os,json,urllib.request,urllib.error,re
H={"Authorization":"Bearer "+os.environ["T"]}
def g(u,h):
    try: r=urllib.request.urlopen(urllib.request.Request(u,headers=h),timeout=40); return r.status,r.read().decode(errors='replace'),dict(r.headers)
    except urllib.error.HTTPError as e: return e.code,e.read().decode(errors='replace'),dict(e.headers)
C="https://api.cloudflare.com/client/v4/"
z=json.loads(g(C+"zones?name=thecardhuddle.com",H)[1])["result"][0]["id"]
for p in ("bot_management","settings/security_level","rulesets","firewall/rules"): s,b,_=g(C+"zones/%s/%s"%(z,p),H); print("OUT",p,s,b[:700].replace(z,"Z"))
s,b,_=g("https://thecardhuddle.com/robots.txt",{"User-Agent":"Mozilla/5.0"}); print("OUT live robots",s,len(b)); print("OUT","\nOUT ".join(b.splitlines()[:70]))
for ua in ("GPTBot/1.2; +https://openai.com/gptbot","OAI-SearchBot/1.0; +https://openai.com/searchbot","ChatGPT-User/1.0; +https://openai.com/bot","bingbot/2.0; +http://www.bing.com/bingbot.htm","SomethingElse/1.0"):
    s,b,h=g("https://thecardhuddle.com/players/caleb-williams/",{"User-Agent":"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; "+ua+")"}); t=re.search("<title>(.*?)</title>",b,re.S); print("OUT",ua[:14],s,h.get("cf-mitigated"),(t[1] if t else b[:60])[:70])
