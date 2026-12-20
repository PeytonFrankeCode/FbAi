// The auction watcher pilot (owner, Nov 2026). Its one job is to record what
// an auction REALLY sold for: the winning bid read after the end, never the
// price seen before it (owner: "what if the numbers are higher than what you
// saw it at?"). Runs the real tick against a SQLite stand-in for D1 and a
// stubbed eBay.
'use strict';
process.env.NODE_ENV = 'test';
process.env.CF_WORKER = '1';
process.env.EBAY_APP_ID = 'test-app';
process.env.EBAY_CERT_ID = 'test-cert';
const path = require('path');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const ROOT = path.join(__dirname, '..');
const { DatabaseSync } = require('node:sqlite');
const axios = require('axios');

// D1's shape over node:sqlite.
const sql = new DatabaseSync(':memory:');
const stmt = (q, b = []) => ({
  bind: (...a) => stmt(q, a),
  run: async () => { sql.prepare(q).run(...b); return { success: true }; },
  all: async () => ({ results: sql.prepare(q).all(...b) }),
  first: async () => sql.prepare(q).get(...b) || null,
});
const fakeD1 = { prepare: (q) => stmt(q), batch: async (l) => Promise.all(l.map(s => s.run())), exec: async (q) => sql.exec(q) };
sql.exec(`CREATE TABLE sales (item_id TEXT PRIMARY KEY, price_cents INTEGER, title TEXT)`);
sql.exec(`CREATE TABLE vendor_sales (item_id TEXT PRIMARY KEY, vendor TEXT, sold_date TEXT)`);

// eBay: three auctions about to end, then their results.
let clock = Date.parse('2026-11-28T12:00:00Z');
const realNow = Date.now;
Date.now = () => clock;
const end = (m) => new Date(clock + m * 60000).toISOString();
const live = [
  { itemId: 'v1|111|0', legacyItemId: '111', title: '2024 Prizm Bo Nix Silver PSA 10', itemEndDate: end(5), currentBidPrice: { value: '80.00' }, bidCount: 7 },
  { itemId: 'v1|222|0', legacyItemId: '222', title: '2023 Topps Chrome Elly De La Cruz', itemEndDate: end(6), currentBidPrice: { value: '20.00' }, bidCount: 3 },
  { itemId: 'v1|333|0', legacyItemId: '333', title: '2022 Hoops Paolo Banchero RC', itemEndDate: end(7), currentBidPrice: { value: '5.00' }, bidCount: 0 },
  { itemId: 'v1|444|0', legacyItemId: '444', title: '2021 Select Ja Morant', itemEndDate: end(8), currentBidPrice: { value: '50.00' }, bidCount: 4 },
];
const finals = {
  'v1|111|0': { itemId: 'v1|111|0', itemEndDate: end(5), currentBidPrice: { value: '112.50' }, bidCount: 15 },   // sniped up
  'v1|222|0': { itemId: 'v1|222|0', itemEndDate: end(6), currentBidPrice: { value: '20.00' }, bidCount: 3 },
  'v1|333|0': { itemId: 'v1|333|0', itemEndDate: end(7), currentBidPrice: { value: '5.00' }, bidCount: 0 },       // no bids: not a sale
  'v1|444|0': { itemId: 'v1|444|0', itemEndDate: end(8), currentBidPrice: { value: '61.00' }, bidCount: 6, reservePriceMet: false }, // reserve missed
};
let bulkRefused = false, bulkCalls = 0, singleCalls = 0, quotaLeft = null, rateReset = null;
axios.post = async () => ({ data: { access_token: 't', expires_in: 7200 } });
axios.get = async (url, opts = {}) => {
  if (url.includes('/developer/analytics/v1_beta/rate_limit/')) {
    if (quotaLeft == null) throw new Error('no reading');
    return { data: { rateLimits: [{ apiName: 'Browse', resources: [{ name: 'buy.browse', rates: [{ remaining: quotaLeft, limit: 5000, ...(rateReset ? { reset: rateReset } : {}) }] }] }] } };
  }
  if (url.endsWith('/item_summary/search')) return { data: { itemSummaries: live } };
  if (url.endsWith('/buy/browse/v1/item/')) {
    bulkCalls++;
    if (bulkRefused) { const e = new Error('403'); e.response = { status: 403 }; throw e; }
    const ids = String(opts.params.item_ids).split(',');
    return { data: { items: ids.map(i => finals[i]).filter(Boolean) } };
  }
  const m = url.match(/\/item\/([^/?]+)$/);
  if (m) { singleCalls++; const it = finals[decodeURIComponent(m[1])]; if (!it) { const e = new Error('404'); e.response = { status: 404 }; throw e; } return { data: it }; }
  throw new Error('unexpected ' + url);
};

const S = require(path.join(ROOT, 'server.js'));

(async () => {
  // An in-memory KV that honours expiry on the test clock, for the daily count.
  const kvMap = new Map();
  const fakeKV = {
    get: async (k) => { const e = kvMap.get(k); return e && e.until > Date.now() ? JSON.parse(e.v) : null; },
    put: async (k, v, o) => { kvMap.set(k, { v, until: Date.now() + ((o && o.expirationTtl) || 1e9) * 1000 }); },
    delete: async (k) => { kvMap.delete(k); },
    list: async () => ({ keys: [], list_complete: true }),
  };
  await S.connectDB({ NFLDB: fakeD1, KV: fakeKV });
  const kvPut = (k, v) => fakeKV.put(k, JSON.stringify(v), { expirationTtl: 3600 });
  let r = await S.auctionPilotTick();
  check('a tick picks up to 4 auctions ending soon', r.watched === 4, JSON.stringify(r));
  const row = (id) => sql.prepare('SELECT * FROM auction_pilot WHERE legacy_id = ?').get(id);
  check('...watched, not sold: the price before the end is never a sale', row('111').status === 'watching' && row('111').final_price_cents == null && row('111').pre_price_cents === 8000);

  clock += 9 * 60000;   // 1 minute after the last one ended: too soon
  r = await S.auctionPilotTick();
  check('results are not read until 10 minutes after the end', r.resolved === 0 && row('111').status === 'watching', JSON.stringify(r));

  clock += 15 * 60000;
  r = await S.auctionPilotTick();
  check('after that, each auction is read again (bulk, 20 at a time)', r.resolved === 4 && r.method === 'bulk', JSON.stringify(r));
  check('the sold price is the FINAL winning bid, last-second bids included ($80 seen, $112.50 sold)', row('111').status === 'sold' && row('111').final_price_cents === 11250 && row('111').final_bids === 15);
  check('an auction with no bids is not a sale', row('333').status === 'unsold');
  check('an auction whose reserve was missed is not a sale', row('444').status === 'unsold' && row('444').reserve_met === 0);

  // The cross-check against The Card API's eBay sales of the same item numbers.
  sql.prepare('INSERT INTO sales VALUES (?,?,?)').run('111', 11250, 'x');
  sql.prepare('INSERT INTO sales VALUES (?,?,?)').run('222', 2100, 'x');
  sql.prepare('INSERT INTO vendor_sales VALUES (?,?,?)').run('111', 'thecardapi', '2026-11-28');
  sql.prepare('INSERT INTO vendor_sales VALUES (?,?,?)').run('222', 'thecardapi', '2026-11-28');
  // A pilot sale already published to the site must not count as a match with itself.
  sql.prepare('INSERT INTO sales VALUES (?,?,?)').run('444', 6100, 'x');
  sql.prepare('INSERT INTO vendor_sales VALUES (?,?,?)').run('444', 'auctionwatch', '2026-11-28');
  const rep = await S._auctionPilotReport(fakeD1);
  check('the scorecard compares our sold prices with The Card API\'s for the same items', rep.crossCheck.matched === 2 && rep.crossCheck.exact === 1 && rep.crossCheck.exactPct === 50 && rep.crossCheck.passMark === 95, JSON.stringify(rep.crossCheck));
  check('...lists every mismatch with its eBay link', rep.crossCheck.mismatches[0].item === 'https://www.ebay.com/itm/222' && rep.crossCheck.mismatches[0].ours === 20 && rep.crossCheck.mismatches[0].cardApi === 21);
  check('...measures how often the final price beat the pre-end price', rep.snipes.sold === 2 && rep.snipes.finalAbovePreEnd === 1, JSON.stringify(rep.snipes));
  check('...and counts the last 24 hours: ended, sold, their value and the top sale', rep.last24h && rep.last24h.ended === 4 && rep.last24h.sold === 2 && rep.last24h.soldValue === 132.5 && rep.last24h.topSale === 112.5, JSON.stringify(rep.last24h));
  check('...and gives 20 recent sales with links for a spot check', rep.spotCheck.length === 2 && /ebay\.com\/itm\//.test(rep.spotCheck[0].item));

  // A week later, the same items are read once more.
  clock += 7 * 86400000 + 60000;
  delete finals['v1|222|0'];          // eBay stopped answering for one
  r = await S.auctionPilotTick();
  check('the week-later re-read is off by default (Dec 2026: a third of the calls)', r.weekChecked === 0 && row('111').week_checked_at == null, JSON.stringify(r));
  process.env.AUCTION_PILOT_WEEKCHECK = 'on';
  r = await S.auctionPilotTick();
  delete process.env.AUCTION_PILOT_WEEKCHECK;
  check('a week on, sold items are read again', r.weekChecked === 2 && row('111').week_price_cents === 11250 && row('222').week_price_cents === -1, JSON.stringify(r));

  // Bulk refused: one at a time, a few a tick.
  sql.exec(`DELETE FROM auction_pilot`);
  bulkRefused = true; clock += 60000;
  const bulkBefore = bulkCalls;
  live.forEach((it, i) => { it.itemEndDate = end(5 + i); if (finals[it.itemId]) finals[it.itemId].itemEndDate = it.itemEndDate; });
  finals['v1|222|0'] = { itemId: 'v1|222|0', itemEndDate: live[1].itemEndDate, currentBidPrice: { value: '20.00' }, bidCount: 3 };
  await S.auctionPilotTick();
  clock += 20 * 60000;
  r = await S.auctionPilotTick();
  check('if eBay refuses the bulk read, results are read one at a time instead', r.method === 'single' && singleCalls > 0 && row('111').status === 'sold', JSON.stringify(r));

  const src = require('fs').readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const ens = src.slice(src.indexOf('async function _ensureAuctionPilotTable'), src.indexOf('const _cents ='));
  check('a failed table check is tried again next tick, never remembered as off', /if \(_auctionPilotReady\) return true;/.test(ens) && !/_auctionPilotReady = false/.test(ens) && /skipped: 'no table', error: _auctionPilotTableError/.test(src));
  // The quota guard: never spends the Browse calls kept back for live listings.
  quotaLeft = 1400;
  r = await S.auctionPilotTick();
  check('below the 1,500 kept for live listings, the pilot does nothing', r.skipped === 'quota reserve reached' && r.quotaLeft === 1400, JSON.stringify(r));
  check('  ...and a bulk read eBay refused is not asked again every tick', bulkCalls === bulkBefore + 1, `${bulkCalls - bulkBefore} bulk calls after the refusal`);
  quotaLeft = 4000;
  r = await S.auctionPilotTick();
  check('with quota to spare it takes its full budget (30 a tick)', r.budget === 71 && r.quotaLeft === 4000, JSON.stringify(r));
  // The watcher's own daily cap (owner, Dec 20, 2026: "too much").
  const dayKey = 'auction-pilot:calls:' + new Date(Date.now()).toISOString().slice(0, 10);
  const usedBefore = Number(await S.cacheGet(dayKey)) || 0;
  check('every Browse call a tick makes is counted toward the day', usedBefore > 0 && r.calls > 0 && usedBefore >= r.calls, `${usedBefore} counted, last tick ${r.calls}`);
  await kvPut(dayKey, 995, 3600);
  r = await S.auctionPilotTick();
  check('  ...near the 1,000 a day the tick shrinks to what is left', r.budget === 5 && r.usedToday === 995, JSON.stringify(r));
  await kvPut(dayKey, 1000, 3600);
  r = await S.auctionPilotTick();
  check('  ...and at 1,000 it stops for the day', r.skipped === 'daily cap reached', JSON.stringify(r));
  await kvPut(dayKey, 0, 3600);
  // Paced to last until eBay's reset, weighted to the US evening.
  const P = S._auctionPilotPaced;
  const at = (iso) => Date.parse(iso);
  const morning = P(4100, at('2026-12-16T08:00:00Z'), at('2026-12-17T08:00:00Z'));
  const evening = P(4100, at('2026-12-16T22:00:00Z'), at('2026-12-17T08:00:00Z'));
  check('paced: a US-night tick spends far less than an evening one', morning > 0 && morning * 3 <= evening + 3, `${morning} vs ${evening}`);
  let left = 4100, spent = 0;
  for (let t = at('2026-12-16T08:00:00Z'); t < at('2026-12-17T08:00:00Z'); t += 900000) { const b = Math.min(71, P(left, t, at('2026-12-17T08:00:00Z'))); left -= b; spent += b; }
  check('  ...and spending every tick its share never runs out before the reset', left >= 0 && spent > 3500, `spent ${spent}, left ${left}`);
  check('  ...and nothing to spend means nothing spent', P(0, at('2026-12-16T22:00:00Z'), at('2026-12-17T08:00:00Z')) === 0);
  rateReset = new Date(Date.now() + 10 * 3600000).toISOString();
  quotaLeft = 4000;
  r = await S.auctionPilotTick();
  check('  ...but pacing is off unless AUCTION_PILOT_PACE=on (the site uses the evening quota)', !r.paced && r.budget === 71, JSON.stringify(r));
  process.env.AUCTION_PILOT_PACE = 'on';
  r = await S.auctionPilotTick();
  check('  ...and with it on, the tick paces when eBay says when the count resets', r.paced === true && r.budget < 71, JSON.stringify(r));
  delete process.env.AUCTION_PILOT_PACE;
  rateReset = null;
  quotaLeft = null;
  process.env.AUCTION_PILOT = 'off';
  check('AUCTION_PILOT=off stops it', (await S.auctionPilotTick()).off === true);
  const rep2 = await S._auctionPilotReport(fakeD1);
  check('the scorecard shows the last run, errors included', rep2.lastTick && rep2.lastTick.off === true && rep2.lastTick.at, JSON.stringify(rep2.lastTick));
  Date.now = realNow;
  console.log(failures ? `\n${failures} auction-pilot check(s) failed` : '\nall auction-pilot checks passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
