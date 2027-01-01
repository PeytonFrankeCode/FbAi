import urllib.request,json,os,time
def q(s):
    for i in range(5):
        try:
            r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/"+os.environ["A"]+"/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query",data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
            j=json.load(urllib.request.urlopen(r,timeout=60)); return j["result"][0]["results"]
        except Exception as e: err=str(e)[:150]; time.sleep(3*(i+1))
    return err
print("OUT vs",q("SELECT vendor,COUNT(*) n,MIN(sold_date) a,MAX(sold_date) b FROM vendor_sales GROUP BY vendor"))
print("OUT sch",q("SELECT sql FROM sqlite_master WHERE name='vendor_sales'"))
print("OUT days",q("SELECT substr(sold_date,1,10) d,COUNT(*) n FROM vendor_sales WHERE vendor='thecardapi' GROUP BY d ORDER BY d LIMIT 12"))
print("OUT sales",q("SELECT COUNT(*) n FROM sales"))
