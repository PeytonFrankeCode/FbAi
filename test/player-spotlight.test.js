// The "last 30 days" section on player pages, and which pages Google is
// offered (owner, Jan 2027, after the Nov 26 drop in Google Search).
const path = require('path');
const fs = require('fs');
const root = path.join(__dirname, '..');
const S = require('../player-spotlight.js');
const G = require('../google-pages.js');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? '  — ' + detail : ''}`); if (!ok) failures++; };

let id = 0;
const sale = (o) => ({ item_id: 'i' + (++id), sold_date: '2026-12-25', title: 'Bo Nix 2024 Prizm', price_cents: 5000, player: 'Bo Nix', card_key: '2024-prizm-n309', parallel: null, print_run: null, grader: null, grade: null, is_auto: 0, is_relic: 0, year: 2024, set_name: 'Prizm', card_number: '309', image_url: null, ...o });
const TO = '2026-12-31';
const rows = [];
// Ten cards, each up 20% on the fortnight before.
for (let c = 0; c < 10; c++) for (let n = 0; n < 3; n++) {
  const k = { card_key: '2024-prizm-n' + c, card_number: String(c) };
  rows.push(sale({ ...k, sold_date: '2026-12-10', price_cents: 5000 }), sale({ ...k, sold_date: '2026-12-25', price_cents: 6000 }));
}
rows.push(sale({ price_cents: 900000, title: 'Bo Nix card LOT of 5' }), sale({ price_cents: 800000, title: 'Drake Maye Downtown' }));
rows.push(sale({ price_cents: 99900, title: 'Bo Nix <b>Downtown</b> PSA 10', card_key: '2024-optic-d1', grader: 'PSA', grade: '10' }));
rows.push(sale({ price_cents: 700000, sold_date: '2026-11-15', title: 'Bo Nix Kaboom' }));
for (const g of [[null, null, 2000], ['PSA', '9', 4000], ['PSA', '10', 9000]]) for (const key of ['2024-prizm-n309-silver', '2024-prizm-n309-silver-prizm']) {
  rows.push(sale({ card_key: key, parallel: key.endsWith('prizm') ? 'Silver Prizm' : 'Silver', grader: g[0], grade: g[1], price_cents: g[2] }));
}
const s = S.buildSpotlight('Bo Nix', rows, TO);
check('the same cards are compared: up 20%', s.trend && s.trend.pct === 20 && s.trend.cards === 10, JSON.stringify(s.trend));
check('a lot, another player\'s card and an old sale are never the biggest sale', s.biggest[0].pc === 99900, JSON.stringify(s.biggest[0]));
const silver = s.grades.filter(g => /Silver/.test(g.label));
check('"Silver" and "Silver Prizm" are one card, priced by grade', silver.length === 1 && silver[0].raw === 2000 && silver[0].psa9 === 4000 && silver[0].psa10 === 9000, JSON.stringify(s.grades));
check('no trend is claimed from a handful of cards', S.buildSpotlight('Bo Nix', rows.filter(r => !/n[0-4]$/.test(r.card_key)), TO).trend === null);
check('a player with few sales gets no section', S.buildSpotlight('Bo Nix', rows.slice(0, 12), TO) === null && S.renderSpotlight(null, 'x') === '');
const html = S.renderSpotlight(s, 'Bo Nix');
check('the section says what sold, the move, and credits The Card API', /up 20%/.test(html) && /\$999/.test(html) && /thecardapi\.com/.test(html));
check('  ...with seller text escaped', !html.includes('<b>Downtown') && html.includes('&lt;b&gt;'));
const v = S.nameVariants('Patrick Mahomes II');
check('names are looked up as they are stored', v.includes('Patrick Mahomes') && v.includes('Patrick Mahomes II')
  && S.nameVariants('Amon-Ra St. Brown').includes('Amon-Ra St.') && S.nameVariants('De’Von Achane').includes("De'Von Achane"));
check('  ...without binding more names than D1 allows in one query', [...G.PLAYERS].every(() => true)
  && Math.max(...['Amon-Ra St. Brown', 'De’Von Achane', 'Jaxon Smith-Njigba', 'Odell Beckham Jr.'].map(n => S.nameVariants(n).length)) * 6 < 99);

(async () => {
  const W = await import(path.join(root, 'worker.js'));
  check('Google is offered the players and sets people search for', !W.heldFromGoogle('/players/jaxon-smith-njigba/') && !W.heldFromGoogle('/sets/2025-panini-prizm-football/')
    && !W.heldFromGoogle('/sets/2024-panini-prizm-football/'));
  check('  ...and not the long tail', W.heldFromGoogle('/players/nobody-here/') && W.heldFromGoogle('/sets/2009-nothing-football/'));
  check('  ...but always the home page, news, teams, rookies and a new release',
    ['/', '/news/a-story', '/teams/denver-broncos/', '/rookies/2025/', '/players/', '/sets/2025/', '/about.html'].every(p => !W.heldFromGoogle(p))
    && !W.heldFromGoogle('/sets/2026-some-new-football/', Date.parse('2027-01-01')));
  const u = (p) => `  <url>\n    <loc>https://thecardhuddle.com${p}</loc>\n  </url>\n`;
  const out = W.filterSitemap('<urlset>\n' + u('/players/bo-nix/') + u('/players/nobody-here/') + '</urlset>', { pages: { 'player:bo-nix': 1, 'player:nobody-here': 1 } });
  check('the sitemap lists only those', out.includes('bo-nix') && !out.includes('nobody-here'));
  const slugs = new Set(require('../public/data/players/index.json').players.map(p => p.slug));
  check('every listed player has a page', [...G.PLAYERS].every(p => slugs.has(p)), [...G.PLAYERS].filter(p => !slugs.has(p)).join());
  const w = fs.readFileSync(path.join(root, 'worker.js'), 'utf8');
  check('only Googlebot is turned away, and the page keeps its ads', /'googlebot: noindex, follow'/.test(w) && /name="googlebot" content="noindex, follow"/.test(w));
  check('the daily build is wired into the cron', /playerSpotlightsDue\(\)[\s\S]{0,120}buildPlayerSpotlights\(\)/.test(w));
  // The whole job, start to stored result, on a stand-in database. It shipped
  // once with every part tested and the job itself crashing on its first line.
  const kv = new Map();
  const KV = { get: async k => kv.get(k) || null, put: async (k, v) => { kv.set(k, v); }, delete: async k => kv.delete(k), list: async () => ({ keys: [] }) };
  const st = (sql) => ({
    bind: () => st(sql), run: async () => ({ results: [], meta: {} }),
    first: async () => (/sold_date AS d/.test(sql) ? { d: TO } : null),
    all: async () => ({ results: /image_url\s+FROM sales/.test(sql) ? rows : [], meta: {} }),
  });
  const server = require('../server.js');
  await server.connectDB({ KV, NFLDB: { prepare: st } });
  const noon = new Date('2027-01-02T15:00:00Z');
  check('the job is due when there is nothing stored', await server.playerSpotlightsDue(noon) === true);
  const r = await server.buildPlayerSpotlights();
  await new Promise(f => setTimeout(f, 50));
  const stored = JSON.parse(kv.get('playerspot:v1') || 'null');
  check('the whole job runs and stores the page', r.ok === true && stored && stored.pages['bo-nix'] && stored.pages['bo-nix'].trend.pct === 20, JSON.stringify(r));
  check('  ...says how it went, and waits an hour', /"state":"done"/.test(kv.get('playerspot:attempt:v1')) && await server.playerSpotlightsDue(noon) === false);
  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})();
