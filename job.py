import urllib.request
def g(u):
    try:
        r=urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'Mozilla/5.0'}),timeout=20); return r.status,r.read(),r.headers.get('content-type')
    except urllib.error.HTTPError as e: return e.code,e.read(),''
    except Exception as e: return str(e),b'',''
import urllib.error
W='https://the-card-huddle.thecardhuddleoffical.workers.dev'; P='/news/young-qb-card-prices-2026'
s,b,c=g(W+P); print('OUT page',s,b'Broncos fan bias' in b,b'Jaxson Dart' in b,b'index, follow' in b)
s,b,c=g(W+'/reports/young-qb-cards-2026.png'); print('OUT img',s,len(b),c)
for p in ('/news','/sitemap-news.xml'):
    s,b,c=g(W+p); print('OUT',p,s,b'young-qb-card-prices-2026' in b)
s,b,c=g('https://thecardhuddle.com'+P); print('OUT main',s,b'Broncos fan bias' in b)
s,b,c=g('https://thecardhuddle.com/reports/young-qb-cards-2026.png'); print('OUT main img',s,len(b))
