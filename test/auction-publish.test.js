// Auction watcher sales onto the site (owner, 30 Nov 2026: "B, but slowly
// ramp it up over the course of 2 weeks"): runs test/auction-publish.py,
// which drives publish_auctions on SQLite. Skipped where NflCardDB is not
// installed (deploy's runner); the source checks below run everywhere.
'use strict';
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const ROOT = path.join(__dirname, '..');
let out = '';
try {
  out = execFileSync('python3', [path.join(__dirname, 'auction-publish.py'), path.join(ROOT, 'scripts', 'collect-sold-cardapi.py')], { encoding: 'utf8', timeout: 120000 });
} catch (e) { out = String(e.stdout || '') + String(e.stderr || e.message); }
if (/No module named '?nflcarddb|python3: not found|ENOENT/.test(out)) console.log('SKIP  publish_auctions on SQLite (NflCardDB is not installed here)');
else {
  process.stdout.write(out.split('\n').filter(l => /^(PASS|FAIL)/.test(l)).join('\n') + '\n');
  check('publish_auctions behaves (see lines above)', /RESULT OK/.test(out), out.slice(-400));
}
const py = fs.readFileSync(path.join(ROOT, 'scripts', 'collect-sold-cardapi.py'), 'utf8');
check('the ramp: 200 a day more, up to 3,000', /AUCTION_RAMP_STEP = 200/.test(py) && /AUCTION_RAMP_MAX = 3000/.test(py));
check('the gate: starts at 3 exact matches, then pauses itself under 95% exact once 20+ are matched (The Card API only)', /AUCTION_GATE_MATCHES = 3/.test(py) && /AUCTION_GATE_EXACT = 0\.95/.test(py) && /AUCTION_RECHECK_MATCHES = 20/.test(py) && /v\.vendor = 'thecardapi'/.test(py));
check('every published sale is tagged so it can be removed', /insert_sql\(mine, vendor=AUCTION_VENDOR\)/.test(py) && /purge-auctionwatch/.test(py));
const wf = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'collect-sold-cardapi.yml'), 'utf8');
check('the daily workflow runs it on main, with the off switch', /CARDAPI_MODE: publish-auctions/.test(wf) && /AUCTION_PUBLISH: \$\{\{ vars\.AUCTION_PUBLISH/.test(wf));
console.log(failures ? `\n${failures} auction-publish check(s) failed` : '\nall auction-publish checks passed');
process.exit(failures ? 1 : 0);
