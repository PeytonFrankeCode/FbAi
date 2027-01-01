import urllib.request,base64
for i,u in enumerate(["https://i.ebayimg.com/images/g/uSIAAeSwDPFrEipA/s-l225.webp","https://i.ebayimg.com/images/g/kpcAAeSwAEVrJyKm/s-l225.jpg","https://i.ebayimg.com/images/g/H8MAAeSwlYNrMeKa/s-l225.jpg","https://i.ebayimg.com/images/g/stYAAeSwKYprEcvc/s-l225.jpg","https://i.ebayimg.com/images/g/m~wAAeSw2QZrKTwH/s-l225.jpg"]):
  try:
    b=base64.b64encode(urllib.request.urlopen(urllib.request.Request(u,headers={"User-Agent":"Mozilla/5.0"}),timeout=20).read()).decode()
    for j in range(0,len(b),3000): print("OUTI%d"%i,b[j:j+3000])
  except Exception as e: print("OUT",i,str(e)[:80])
