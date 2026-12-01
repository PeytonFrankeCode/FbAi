"""publish_auctions (collect-sold-cardapi.py) against SQLite standing in for D1.
Prints one PASS/FAIL line per check; run by test/auction-publish.test.js."""
import importlib.util, sqlite3, sys, os
from datetime import datetime, timezone

os.environ.update(CARD_API_KEY="x", CLOUDFLARE_API_TOKEN="x", CLOUDFLARE_ACCOUNT_ID="x", CARDAPI_PLAN="starter")
spec = importlib.util.spec_from_file_location("c", sys.argv[1])
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)

db = sqlite3.connect(":memory:"); db.row_factory = sqlite3.Row
cols = ", ".join(f"{c} {'TEXT PRIMARY KEY' if c == 'item_id' else ''}" for c in m.EXPORT_COLUMNS)
db.execute(f"CREATE TABLE sales ({cols})")
db.execute("CREATE TABLE vendor_sales (item_id TEXT PRIMARY KEY, vendor TEXT NOT NULL, sold_date TEXT, added_at TEXT)")
db.execute("""CREATE TABLE auction_pilot (item_id TEXT PRIMARY KEY, legacy_id TEXT, title TEXT, end_at TEXT, pre_price_cents INTEGER,
  pre_bids INTEGER, seen_at TEXT, status TEXT, final_price_cents INTEGER, final_bids INTEGER, reserve_met INTEGER, checked_at TEXT,
  method TEXT, checks INTEGER DEFAULT 0, week_price_cents INTEGER, week_checked_at TEXT)""")
def d1(sql):
    out = []
    for stmt in [x for x in sql.split(";") if x.strip()]:
        cur = db.execute(stmt)
        out += [dict(r) for r in cur.fetchall()] if cur.description else []
    db.commit(); return out
class R:
    def as_dict(self): return {}
def push(a, b, c, sql):
    db.executescript(sql); db.commit(); return R()
m.d1 = d1; m.push_sql = push
fails = 0
def check(label, ok, detail=""):
    global fails
    print(("PASS  " if ok else "FAIL  ") + label + (f"  — {detail}" if detail else ""))
    if not ok: fails += 1

now = datetime(2026, 12, 2, 15, 0, tzinfo=timezone.utc)
names = ["Patrick Mahomes", "Joe Burrow", "Justin Jefferson", "Jalen Hurts", "Lamar Jackson", "Justin Herbert"]
for i in range(60):
    lid = str(900000 + i)
    title = f"2023 Panini Prizm {names[i % 6]} #{100 + i} Silver Prizm"
    db.execute("INSERT INTO auction_pilot (item_id, legacy_id, title, end_at, status, final_price_cents, final_bids) VALUES (?,?,?,?,?,?,?)",
               (f"v1|{lid}|0", lid, title, "2026-12-01T20:00:00Z", "sold", 5000 + i * 100, 4))
db.commit()
m.ensure_tracking()
check("nothing publishes before the cross-check has its first matches", m.publish_auctions(now) == 0)
# The Card API holds 50 of the same items at the same price.
for i in range(50):
    lid = str(900000 + i)
    db.execute("INSERT INTO sales (item_id, price_cents, title) VALUES (?,?,?)", (lid, 5000 + i * 100, "x"))
    db.execute("INSERT INTO vendor_sales (item_id, vendor, sold_date) VALUES (?,?,?)", (lid, "thecardapi", "2026-12-01"))
db.commit()
ok_sport = lambda i: bool(m.sport_of({}, f"2023 Panini Prizm {names[i % 6]} #{100 + i} Silver Prizm")[0])
want_new = sum(1 for i in range(50, 60) if ok_sport(i))
want_held = sum(1 for i in range(50) if ok_sport(i))
n = m.publish_auctions(now)
pub = db.execute("SELECT COUNT(*) FROM vendor_sales WHERE vendor = 'auctionwatch'").fetchone()[0]
check("with the cross-check passed, it publishes the sales nobody holds yet", want_new > 0 and n == want_new and pub == want_new, f"{n} {pub} want {want_new}")
row = db.execute("SELECT s.* FROM sales s JOIN vendor_sales v ON v.item_id = s.item_id AND v.vendor = 'auctionwatch' ORDER BY s.price_cents DESC").fetchone()
check("...read by the card parser like any sale (player, sport, auction, final price)", row and row["price_cents"] >= 10000 and row["listing_format"] == "auction" and row["sport"] == "football" and (row["player"] or ""), str(dict(row)) if row else "missing")
held = db.execute("SELECT COUNT(*) FROM auction_pilot WHERE publish_note = 'already held'").fetchone()[0]
check("...and leaves the ones The Card API already has alone", held == want_held, f"{held} want {want_held}")
skipped = db.execute("SELECT COUNT(*) FROM auction_pilot WHERE publish_note LIKE 'skipped%'").fetchone()[0]
check("...and skips (and notes) titles it cannot place in a sport", skipped == 60 - want_new - want_held, str(skipped))
check("a second run the same day publishes nothing new", m.publish_auctions(now) == 0)
os.environ["AUCTION_PUBLISH"] = "off"
check("AUCTION_PUBLISH=off stops it", m.publish_auctions(now) == 0)
del os.environ["AUCTION_PUBLISH"]
db.execute("UPDATE sales SET price_cents = price_cents + 1 WHERE item_id IN ('900000','900001','900002')")
db.execute("UPDATE auction_pilot SET published_at = NULL, publish_note = NULL")
db.commit()
check("with 3 of 50 matches wrong (94%), it pauses itself", m.publish_auctions(now) == 0)
print("RESULT", "FAIL" if fails else "OK")
