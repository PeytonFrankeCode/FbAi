// Player markets for basketball and baseball (owner, Dec 2026: "can we begin to
// open up individual players markets for basketball and baseball?"). Each
// sport gets its own player roster, the main search's player suggestions
// follow the sport, and the Market tab's player search is on for all three.
let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (err) {
  console.error('FAIL  node:sqlite unavailable on ' + process.version + ' — this test needs Node 22.5+.');
  process.exit(1);
}
const fs = require('fs');
const path = require('path');

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE sales (
  item_id TEXT, sold_date TEXT, title TEXT, price_cents INTEGER, currency TEXT,
  listing_format TEXT, grader TEXT, grade TEXT, player TEXT, parallel TEXT,
  year TEXT, set_name TEXT, card_number TEXT, confidence REAL,
  best_offer INTEGER, bids INTEGER, image_url TEXT, sport TEXT
)`);
const DAY = 86400000;
const iso = (off) => new Date(Date.now() + off * DAY).toISOString().slice(0, 10);
const ins = db.prepare(`INSERT INTO sales (item_id, sold_date, title, price_cents, player, year, set_name, parallel, card_number, grader, grade, confidence, sport)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
let n = 0;
const add = (player, set, num, sport, count) => {
  for (let i = 0; i < count; i++) ins.run(`i${n++}`, iso(-i), `2024 ${set} ${player} #${num} PSA 10`, 10000, player, '2024', set, 'Base', num, 'PSA', '10', 0.9, sport);
};
add('Bo Nix', 'Prizm', '1', null, 30);                 // untagged football
add('CJ Stroud', 'Donruss', '2', 'football', 20);
add('Victor Wembanyama', 'Prizm', '136', 'basketball', 40);
add('LeBron James', 'Select', '1', 'basketball', 25);
add('Shohei Ohtani', 'Topps Chrome', '17', 'baseball', 35);
add('Aaron Judge', 'Topps', '99', 'baseball', 15);
// What the NFL parser stored for basketball before the collector used the
// list's names (owner, Dec 2026: "it should just be the players").
add('Victor Wembanyama Spurs', 'Prizm', '136', 'basketball', 30);
add('Basketball', 'Hoops', '5', 'basketball', 30);
add('City', 'Select', '7', 'basketball', 20);
add('Ken Griffey Jr.', 'Upper Deck', '1', 'baseball', 5);

const d1 = {
  prepare(sql) {
    let bound = [];
    const api = {
      bind(...args) { bound = args; return api; },
      all: async () => ({ results: db.prepare(sql).all(...bound) }),
      first: async () => db.prepare(sql).get(...bound) || null,
      run: async () => ({ success: true, meta: db.prepare(sql).run(...bound) }),
    };
    return api;
  },
  batch(stmts) { return Promise.all(stmts.map(st => st.run())); },
};
const store = new Map();
const dbMod = require(path.join(__dirname, '..', 'db.js'));
dbMod.getNflDb = () => d1;
dbMod.cacheGet = async (k) => (store.has(k) ? store.get(k) : null);
dbMod.cachePut = (k, v) => { store.set(k, v); };
globalThis.__kvWaitUntil = () => {};
process.env.CF_WORKER = '1';

const { app } = require(path.join(__dirname, '..', 'server.js'));
const PORT = 3241;
const server = app.listen(PORT);
const call = async (u) => (await fetch(`http://127.0.0.1:${PORT}${u}`)).json();
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const names = (r) => (r.players || []).map(p => p.player).sort().join(', ');

(async () => {
  const fb = await call('/api/player-search?all=1');
  check('football\'s roster is football\'s players only', names(fb) === 'Bo Nix, CJ Stroud', names(fb));
  const bk = await call('/api/player-search?all=1&sport=basketball');
  check('basketball has its own roster, players only (no "Spurs", "Basketball" or "City")', names(bk) === 'LeBron James, Victor Wembanyama', names(bk));
  const wemb = bk.players.find(p => p.player === 'Victor Wembanyama');
  check('...with his "Victor Wembanyama Spurs" sales counted as his', wemb && wemb.sales === 70, JSON.stringify(wemb));
  check('...and the stored names behind a player are not sent to the page', !bk.players.some(p => p.variants));
  const bb = await call('/api/player-search?all=1&sport=baseball');
  check('baseball has its own roster (a "Jr." still matches the list)', names(bb) === 'Aaron Judge, Ken Griffey Jr., Shohei Ohtani', names(bb));
  check('...ranked by sales', bb.players[0].player === 'Shohei Ohtani');
  const q = await call('/api/player-search?q=wemb&sport=basketball');
  check('typing a name searches that sport', names(q) === 'Victor Wembanyama', names(q));
  check('each sport has its own roster cache key', store.has('playerroster:v4') && store.has('playerroster:v4:basketball') && store.has('playerroster:v4:baseball'));
  const cards = await call('/api/player-cards?player=' + encodeURIComponent('shohei ohtani') + '&sport=baseball');
  check('a baseball player\'s top cards come back as searches', cards.player === 'Shohei Ohtani' && (cards.cards || [])[0] && /Topps Chrome Shohei Ohtani #17/.test(cards.cards[0].query), JSON.stringify(cards.cards));
  const wc = await call('/api/player-cards?player=' + encodeURIComponent('victor wembanyama') + '&sport=basketball');
  check('a player\'s top cards read every stored name behind him, named as the roster names him', (wc.cards || [])[0] && wc.cards[0].sales === 70 && /^2024 Prizm Victor Wembanyama #136$/.test(wc.cards[0].query), JSON.stringify(wc.cards));
  const wi = await call('/api/player-index?days=30&player=' + encodeURIComponent('Victor Wembanyama') + '&sport=basketball');
  check('his chart reads them too (no "no sales for this player")', wi.reason !== 'no sales for this player' && !wi.error, JSON.stringify(wi).slice(0, 200));
  const wrong = await call('/api/player-cards?player=' + encodeURIComponent('shohei ohtani'));
  check('...but not under football', wrong.player === null);

  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const vmax = +((srv.match(/const PLAYER_VARIANTS_MAX = (\d+)/) || [])[1]);
  check('a player\'s stored names fit D1\'s 100 parameters in the chart query (bound three times)', vmax > 0 && 3 * (vmax + 1) + 6 <= 100, String(vmax));
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  check('the Market tab\'s player search is on for every market sport', /view\.classList\.toggle\('market-no-search', !football\)/.test(appSrc));
  check('the roster is fetched per sport', /fetch\('\/api\/player-search\?all=1' \+ sq\)/.test(appSrc) && /\/api\/player-cards\?player=' \+ encodeURIComponent\(name\) \+ _mkSportQ\(\)/.test(appSrc));
  server.close();
  console.log(failures ? `\n${failures} player-markets-sports check(s) failed` : '\nall player-markets-sports checks passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); server.close(); process.exit(1); });
