import urllib.request,json,os,time
def q(s):
    err=None
    for i in range(5):
        try:
            r=urllib.request.Request("https://api.cloudflare.com/client/v4/accounts/"+os.environ["A"]+"/d1/database/a887dd0e-d852-4ebc-98f0-0e01bc82ad0b/query",data=json.dumps({"sql":s}).encode(),headers={"Authorization":"Bearer "+os.environ["T"],"Content-Type":"application/json"})
            return json.load(urllib.request.urlopen(r,timeout=60))["result"][0]["results"]
        except Exception as e: err=str(e)[:150]; time.sleep(4*(i+1))
    return err
q("CREATE TABLE IF NOT EXISTS cardapi_runs (ran_on TEXT PRIMARY KEY, added INTEGER NOT NULL)")
q("INSERT INTO cardapi_runs (ran_on, added) VALUES ('2027-01-01', 7153) ON CONFLICT(ran_on) DO NOTHING")
print("OUT",q("SELECT * FROM cardapi_runs"))
