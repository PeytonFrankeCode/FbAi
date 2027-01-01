// The Card API collector (scripts/collect-sold-cardapi.py, owner Nov 2026:
// "$15 a month" budget) stores eBay sales under their eBay item id and other
// platforms' sales as "<platform>-<id>". The site must label those by platform
// and never send a collector to a broken eBay /itm/ page for them.
'use strict';
process.env.NODE_ENV = 'test';
process.env.CF_WORKER = '1';
const path = require('path');
const fs = require('fs');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const ROOT = path.join(__dirname, '..');
const S = require(path.join(ROOT, 'server.js'));

check('an eBay sale links to its eBay page', S._saleLink({ item_id: '1234567890123', title: 'x' }) === 'https://www.ebay.com/itm/1234567890123');
check('an eBay sale is labelled eBay', S._salePlatform('1234567890123') === 'eBay');
const fan = S._saleLink({ item_id: 'fanatics-42', title: '2024 Prizm Bo Nix Silver  PSA 10' });
check('a Fanatics sale links to an eBay sold search for its title, not /itm/', fan.startsWith('https://www.ebay.com/sch/i.html?_nkw=2024%20Prizm%20Bo%20Nix%20Silver%20PSA%2010') && fan.includes('LH_Sold=1') && !fan.includes('/itm/'), fan);
check('a Fanatics sale is labelled Fanatics Collect', S._salePlatform('fanatics-42') === 'Fanatics Collect');
check('a Goldin sale is labelled Goldin', S._salePlatform('goldin-7') === 'Goldin');
check('no title, no link (never a broken one)', S._saleLink({ item_id: 'goldin-7' }) === '');
check('a test-style id like s1 or w1 keeps its eBay link', S._saleLink({ item_id: 's1', title: 'x' }) === 'https://www.ebay.com/itm/s1' && S._salePlatform('j1') === 'eBay');
check('no id, no link', S._saleLink({}) === '');

const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
check('no D1 sale link is built straight from item_id any more', !/ebay\.com\/itm\/\$\{encodeURIComponent\(r\.item_id\)\}/.test(src.replace(/function _saleLink[\s\S]*?\n}\n/, '')));
const py = fs.readFileSync(path.join(ROOT, 'scripts', 'collect-sold-cardapi.py'), 'utf8');
check('the collector uploads nothing on the free key (non-commercial terms)', /DRY_RUN = os\.environ\.get\("DRY_RUN"\) == "1" or not PAID/.test(py));
const slugs = (py.match(/KNOWN_SLUGS = \{([^}]*)\}/) || [])[1] || '';
check('every platform the collector writes is one the site labels', slugs && slugs.match(/"([a-z]+)"/g).every(q => S._salePlatform(q.slice(1, -1) + '-1') !== 'eBay'), slugs);
check('the collector keeps under the plan storage cap and can purge after cancelling', /def prune_to_cap/.test(py) && /def purge/.test(py) && /"starter": \{"rows": 10_000,\s+"store": 500_000,/.test(py));
check('most expensive first, and at most 6 of one card in one grade a day', /SORT = os\.environ\.get\("CARDAPI_SORT"\) or "price_desc"/.test(py) && /PER_CARD_DAY = int\(os\.environ\.get\("CARDAPI_PER_CARD_DAY"\) or 6\)/.test(py) && /def cap_per_card/.test(py));
check('a blank sport is filled from the site\'s basketball, baseball and football player lists', /sport-players\.json/.test(py) && /players" \/ "index\.json/.test(py) && /def _player_sport/.test(py));
check('a dry run never spends more than 300 rows, on any plan', /if os\.environ\.get\("DRY_RUN"\) == "1":\s+ROWS = min\(ROWS, 300\)/.test(py));
check('the rows the fresh day leaves go to the day 14 days back, nearly complete by then', /def process_day/.test(py) && /## complete pass/.test(py) && /"window": 60/.test(py) && /MATURE_DAYS = int\(os\.environ\.get\("CARDAPI_MATURE_DAYS"\) or 14\)/.test(py));
const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'collect-sold-cardapi.yml'), 'utf8');
check('the Builder promotion runs Starter as Builder until 1 Jan 2027, then ends by itself',
  /BUILDER_PROMO_UNTIL = "2027-01-01"/.test(py) && /if PLAN == "starter" and datetime\.now\(timezone\.utc\)\.date\(\)\.isoformat\(\) < BUILDER_PROMO_UNTIL:\s+PLAN = "builder"/.test(py));
check('  ...and the cap is enforced in batches, so the 1 Jan excess never goes to D1 as one statement',
  /PRUNE_BATCH = 10_000/.test(py) && /while done < extra:/.test(py) && /LIMIT \{k\}/.test(py));
check('the stored-sales tidy-up reads in pages and can never stop a collection',
  /FIX_PAGE = 20_000/.test(py) && /ORDER BY s\.item_id LIMIT \{FIX_PAGE\}/.test(py) && /fix: skipped/.test(py));
check('the workflow runs nightly and reads CARDAPI_PLAN from a repo variable', /cron:/.test(wf) && /vars\.CARDAPI_PLAN/.test(wf));

check('every fetched page is saved as a 30-day artifact, and a saved run can be replayed without spending rows', /def save_raw/.test(py) && /save_raw\(j\.get\("data"\)/.test(py) && /REPLAY_DIR/.test(py) && /actions\/upload-artifact@v4/.test(wf) && /retention-days: 30/.test(wf) && /cardapi-replay\.txt/.test(wf) && /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/.test(wf));
check('a photo-less sale borrows an eBay photo of the same card (same grade first, then any), marked #same-card', /def fill_photos/.test(py) && /any_grade\.get\(r\["card_key"\]\)/.test(py) && /SAME_CARD_TAG = "#same-card"/.test(py) && /fill_photos\(rows\)/.test(py));
check('soccer is dropped, and the player lists outrank a set name when the sport is blank', /SOCCER_RE = re\.compile/.test(py) && py.indexOf('by_player = _player_sport(title)') < py.indexOf('guess = sport_from_title(title)'));
check('a change pushed to main re-checks stored sales (sport, photos) first', /def fix_stored/.test(py) && /CARDAPI_FIX/.test(wf));
const appjs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
check('the site labels a borrowed photo "Photo of the same card"', /card: 'Photo of the same card'/.test(appjs) && /#same-card\$\/\.test/.test(appjs));
check('the chosen sport is final: set on the card before it is stored, so the parser\'s set-name guess cannot undo it', /attrs\.sport = s\.sport/.test(py));
const ninja = fs.readFileSync(path.join(ROOT, 'scripts', 'collect-sold-ninja.py'), 'utf8');
check('soccer is kept out of football: the OpenWeb Ninja collector drops it, and the fix pass sweeps what any collector stored', /SOCCER\.search/.test(ninja) && /SOCCER_SQL_WORDS/.test(py) && /removed from football/.test(py));
check('the collection has backup starts (other workflows finishing), which wait until 11:00 UTC', /workflow_run:\s+workflows: \["Collect sold sales \(nightly\)"/.test(wf) && /GITHUB_EVENT_NAME"\) == "workflow_run" and datetime\.now\(timezone\.utc\)\.hour < 11/.test(py));
check('...but auction publishing, which spends no Card API rows, runs on every start, before that rule (Dec 2026)',
  py.indexOf('if mode == "publish-auctions":') > 0 && py.indexOf('if mode == "publish-auctions":') < py.indexOf('backup start before 11:00 UTC'));
check('only the day\'s first run collects: a later start asks the vendor how much of today\'s allowance is left and stops when it is nearly gone', /left = allowance_left\(\)/.test(py) && /if left == 0 or \(left is not None and left < ALLOWANCE_DONE_BELOW\):/.test(py) && /ALLOWANCE_DONE_BELOW = 2000/.test(py) && !/BACKUP_SKIP_AT/.test(py));
check('the fix pass only files a sale that has no sport; it never moves one between sports on a title guess', /elif new and not \(r\.get\("sport"\) or ""\):/.test(py));
check('every D1 call waits and retries when Cloudflare answers 429', /push_sql = _cf_retry\(_push_sql\)/.test(py) && /run_sql = _cf_retry\(_run_sql\)/.test(py) && /waits = \(20, 40, 80, 160\)/.test(py));
// eBay sales only (owner, Nov 2026).
check('the collector keeps eBay sales only, by default', /EBAY_ONLY = os\.environ\.get\("CARDAPI_EBAY_ONLY", "1"\) != "0"/.test(py) && /if EBAY_ONLY and not is_ebay\(s\):\s+return None, "not eBay"/.test(py));
check('...asks the vendor for eBay only, and drops the filter if it is refused or empties the day', /PLATFORM_PARAM: dict\[str, str\] = \{"platform": "ebay"\}/.test(py) && /\*\*PLATFORM_PARAM/.test(py) && (py.match(/PLATFORM_PARAM\.clear\(\)/g) || []).length === 2);
check('...and the stored non-eBay sales are removed on the next fix pass', /non-eBay sales removed \(eBay only\)/.test(py));
const boards = S._ebayOnlyBoards({ available: true, priciest: [{ itemId: '1234567890' }, { itemId: 'fanatics-9' }, { itemId: 'goldin-3' }, { itemId: null }], mostSold: [1] });
check('home boards cached before the change leave non-eBay sales off Most expensive', boards.priciest.length === 2 && boards.priciest[0].itemId === '1234567890' && boards.mostSold.length === 1, JSON.stringify(boards.priciest));
check('...and a board without sales passes through untouched', S._ebayOnlyBoards({ available: false }).available === false && S._ebayOnlyBoards(null) === null);
// The Python itself: a Fanatics sale is dropped before anything else is read.
const { execFileSync } = require('child_process');
let pyOut = '';
try {
  pyOut = execFileSync('python3', ['-c', [
    'import importlib.util, sys',
    `spec = importlib.util.spec_from_file_location("c", ${JSON.stringify(path.join(ROOT, 'scripts', 'collect-sold-cardapi.py'))})`,
    'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
    'print(m.to_sale({"platform": "Fanatics Collect", "id": "9", "title": "2024 Panini Prizm Bo Nix Silver PSA 10", "price": 500, "sold_at": "2026-11-20"})[1])',
    'print(m.is_ebay({"platform": "eBay"}), m.is_ebay({"platform": "goldin"}))',
    'print(m.list_player("2023 Prizm Victor Wembanyama Spurs Silver PSA 10", "basketball"), "|", m.list_player("Ken Griffey Jr 1989 Upper Deck RC", "baseball"), "|", m.list_player("2023 Basketball City Moment", "basketball"))',
  ].join('\n')], { encoding: 'utf8', env: { ...process.env, CARD_API_KEY: '' }, timeout: 120000 }).trim();
} catch (e) { pyOut = 'python failed: ' + String(e.stderr || e.message).slice(-300); }
// Deploy's runner has no NflCardDB installed (the collector's own workflow
// does): there the source checks above stand in for this one.
if (/No module named '?nflcarddb|python3: not found|ENOENT/.test(pyOut)) console.log('SKIP  the collector really drops a Fanatics sale (NflCardDB is not installed here)');
else {
  check('the collector really drops a Fanatics sale as "not eBay"', /^not eBay\nTrue False\n/.test(pyOut), pyOut);
  // Owner, Dec 2026: "it should just be the players".
  check('basketball and baseball sales are stored under the list\'s player, as the checklists spell it', /\nVictor Wembanyama \| Ken Griffey Jr\. \| None$/.test(pyOut), pyOut);
}
// One collection a day, even when the vendor's allowance is bigger than what a
// run spends (1 Jan 2027: a second start bought the same 9,620 sales again).
// The collector itself runs, with the vendor and the database stood in for.
let twice = '';
try {
  twice = execFileSync('python3', ['-c', [
    'import importlib.util, sqlite3',
    `spec = importlib.util.spec_from_file_location("c", ${JSON.stringify(path.join(ROOT, 'scripts', 'collect-sold-cardapi.py'))})`,
    'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
    'db = sqlite3.connect(":memory:"); m.d1 = lambda q: db.execute(q).fetchall()',
    'runs = []; spend = [0, 300]',
    'def day():\n    runs.append(1); return (spend[1], spend[0], "")',
    'm.process_day = day; m.allowance_left = lambda: 41473; m.log = lambda s: None; m.MATURE_DAYS = 14',
    'a = m.main(); n1 = len(runs); spend[:] = [7000, 8520]; b = m.main(); n2 = len(runs); c = m.main()',
    'print(a, n1, b, n2, c, len(runs))',
  ].join('\n')], { encoding: 'utf8', env: { ...process.env, CARD_API_KEY: 'x', CLOUDFLARE_API_TOKEN: 'x', CLOUDFLARE_ACCOUNT_ID: 'x', CARDAPI_PLAN: 'starter', DRY_RUN: '', CARDAPI_DAY: undefined, CARDAPI_FIX: '', CARDAPI_MODE: '', GITHUB_EVENT_NAME: '', GITHUB_STEP_SUMMARY: '' }, timeout: 120000 }).trim();
} catch (e) { twice = 'python failed: ' + String(e.stderr || e.message).slice(-300); }
if (/No module named '?nflcarddb|python3: not found|ENOENT/.test(twice)) console.log('SKIP  a second start the same day collects nothing (NflCardDB is not installed here)');
else check('a run that got next to nothing is tried again, and after a full one the day is done', /^1 2 0 4 0 4$/.test(twice), twice);
check('...at collection and, once, for the sales already stored', /r\["player"\] = list_player\(/.test(py) && /UPDATE sales SET player = /.test(py));
console.log(failures ? `\n${failures} cardapi check(s) failed` : '\nall cardapi checks passed');
process.exit(failures ? 1 : 0);
