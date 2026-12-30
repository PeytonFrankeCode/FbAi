#!/usr/bin/env python3
"""Build sales_search, the full-text index of sale titles (server.js
_salesFrom), and the triggers that keep it current.

Every sold search used to read the whole sales table (2.3 million rows, $4 of
D1 reads on Dec 29, 2026). Safe to run again: it goes on from the last sale
indexed, and searches use the index only once it is complete
(meta.sales_search_ready = '1'). `--drop` takes the index and triggers away;
searches go back to reading the table.

Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID.
"""
import json, os, sys, time, urllib.error, urllib.request

DB = "a887dd0e-d852-4ebc-98f0-0e01bc82ad0b"
STEP = 20000

TABLE = ("CREATE VIRTUAL TABLE IF NOT EXISTS sales_search USING fts5"
         "(title, content='', contentless_delete=1, detail=none)")
# Triggers first, then the backfill of everything up to the highest rowid at
# that moment, so a sale that lands meanwhile is indexed exactly once.
TRIGGERS = [
    "CREATE TRIGGER IF NOT EXISTS sales_search_ai AFTER INSERT ON sales BEGIN "
    "INSERT INTO sales_search(rowid, title) VALUES (new.rowid, new.title); END",
    "CREATE TRIGGER IF NOT EXISTS sales_search_ad AFTER DELETE ON sales BEGIN "
    "DELETE FROM sales_search WHERE rowid = old.rowid; END",
    "CREATE TRIGGER IF NOT EXISTS sales_search_au AFTER UPDATE OF title ON sales BEGIN "
    "DELETE FROM sales_search WHERE rowid = old.rowid; "
    "INSERT INTO sales_search(rowid, title) VALUES (new.rowid, new.title); END",
]
# OR REPLACE: a step whose answer was lost can be sent again.
FILL = ("INSERT OR REPLACE INTO sales_search(rowid, title) "
        "SELECT rowid, title FROM sales WHERE rowid > ? AND rowid <= ?")
SET = "INSERT INTO meta(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"
DROP = ["DROP TRIGGER IF EXISTS sales_search_ai", "DROP TRIGGER IF EXISTS sales_search_ad",
        "DROP TRIGGER IF EXISTS sales_search_au", "DROP TABLE IF EXISTS sales_search"]


def build(run, step=STEP, say=print):
    """run(sql, params) -> (rows, meta)."""
    get = lambda k: next((r["v"] for r in run("SELECT v FROM meta WHERE k = ?", [k])[0]), None)
    if get("sales_search_ready") == "1":
        say("already built"); return
    run(TABLE, [])
    top = get("sales_search_top")
    if top is None:
        for t in TRIGGERS:
            run(t, [])
        top = run("SELECT COALESCE(MAX(rowid), 0) AS n FROM sales", [])[0][0]["n"]
        run(SET, ["sales_search_top", str(top)])
    top, at, written = int(top), int(get("sales_search_at") or 0), 0
    while at < top:
        to = min(at + step, top)
        written += int((run(FILL, [at, to])[1] or {}).get("rows_written") or 0)
        run(SET, ["sales_search_at", str(to)])
        at = to
        if (at // step) % 10 == 0 or at == top:
            say(f"indexed to {at:,} of {top:,} ({written:,} rows written)")
    run(SET, ["sales_search_ready", "1"])
    say("ready")


def drop(run):
    run("DELETE FROM meta WHERE k LIKE 'sales_search_%'", [])
    for q in DROP:
        run(q, [])


def d1(sql, params):
    url = f"https://api.cloudflare.com/client/v4/accounts/{os.environ['A']}/d1/database/{DB}/query"
    body = json.dumps({"sql": sql, "params": params}).encode()
    for go in range(5):
        try:
            req = urllib.request.Request(url, data=body, headers={
                "Authorization": "Bearer " + os.environ["T"], "content-type": "application/json"})
            r = json.loads(urllib.request.urlopen(req, timeout=120).read())["result"][0]
            return r.get("results") or [], r.get("meta") or {}
        except urllib.error.HTTPError as e:
            text = e.read()[:400].decode(errors="replace")
            if e.code < 500 and e.code != 429 or go == 4:
                raise SystemExit(f"D1 said {e.code}: {text}")
        except (urllib.error.URLError, TimeoutError):
            if go == 4:
                raise
        time.sleep(3 * (go + 1))



T0=time.time(); steps=0; W=0
def run(q,p):
    global steps,W
    if q==FILL:
        if steps>=9999 or time.time()-T0>420: print('OUT paused after',steps,'steps, written',W,'secs',round(time.time()-T0)); sys.exit(0)
        steps+=1
    r=d1(q,p)
    if q==FILL:
        W+=r[1].get('rows_written') or 0
        if steps<5: print('OUT',{k:r[1].get(k) for k in('rows_read','rows_written','duration','size_after')},flush=True)
        if W/steps>150000: print('OUT too many writes',W,steps); sys.exit(0)
    return r
try: build(run,say=lambda s:print('OUT',s,flush=True))
except SystemExit as e: print('OUT exit',e)
