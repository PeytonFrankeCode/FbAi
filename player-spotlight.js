// "The last 30 days" on a player's page (owner, Jan 2027).
//
// Google stopped showing the site on Nov 26, 2026. Most of a player page was a
// checklist every card site has; this puts what only our sales can say at the
// top: whether the player's cards are up or down, the biggest sales, what the
// busiest cards bring raw and graded, and which cards moved.
//
// Built once a day for the pages Google is offered (google-pages.js), from
// each player's own sales through the (player, sold_date) index, so a day's
// build reads a few hundred thousand rows at most. Pure functions: server.js
// runs the queries and stores the result, worker.js prints it.
'use strict';
const { money, esc, thumb, cardSearchHref } = require('./price-block-core.js');

const SPOT_KEY = 'playerspot:v1';
const DAYS = 30;
const MIN_SALES = 15;          // in the last 30 days, or the section stays off
// Up or down is the last 15 days against the 15 before: a month against the
// month before would lean on days the table has already dropped for space.
const TREND_DAYS = 15;
const MIN_TREND_CARDS = 8;     // cards sold in both halves before a trend is claimed
// The collector keeps every sale from $10 up but not always the cheaper ones,
// so a card falling through $10 would go missing rather than count as a fall.
const MIN_TREND_CENTS = 2000;
const MAX_RATIO = 6;           // past this it is two different cards, not a move

const JUNK = /\b(lots?|reprints?|custom|digital|breaks?|box|packs?|case|u pick|you pick|pick your|choose|complete set|facsimile|proxy|rp|aceo|novelty|replica|sticker auto fan|read desc\w*)\b|\(\d+\)|\bx\s?\d+\b/i;

// The spellings a page's player is stored under. The sales table keeps the
// name as the parser wrote it, and the index needs it exactly.
function nameVariants(name) {
  const out = new Set();
  const add = (v) => { const s = String(v || '').replace(/\s+/g, ' ').trim(); if (s) out.add(s); };
  const bare = String(name || '').replace(/\s+(jr|sr|ii|iii|iv|v)\.?$/i, '');
  for (const v of [name, bare.includes(' ') ? bare : name]) {
    for (const h of new Set([v, String(v).replace(/-/g, ' ')])) {
      add(h); add(h.replace(/’/g, "'")); add(h.replace(/'/g, '’')); add(h.replace(/\./g, '')); add(h.replace(/['’]/g, '')); add(h.replace(/[.'’]/g, ''));
    }
  }
  // "Amon-Ra St. Brown" is also stored as "Amon-Ra St.Brown" and, where the
  // parser split it, "Amon-Ra St. / St. Brown" or just "Amon-Ra St."
  // (most of them). The title still has to say Brown.
  for (const v of [...out]) {
    const m = /^(.+ St)\.? (\S+)$/.exec(v);
    if (m) { add(m[1]); add(`${m[1]}.`); add(`${m[1]}.${m[2]}`); add(`${m[1]}. / St. ${m[2]}`); add(`${m[1]}. / St ${m[2]}`); }
  }
  return [...out];
}

const med = (a) => { const s = a.slice().sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : Math.round((s[h - 1] + s[h]) / 2); };
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const plainPar = (r) => String(r.parallel || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\b(prizms?|base)\b/g, ' ').replace(/\s+/g, ' ').trim();
const gradeOf = (r) => (r.grader ? `${String(r.grader).toUpperCase()} ${r.grade == null ? '' : String(r.grade).replace(/\.0$/, '')}`.trim() : 'Raw');
// One exact card: same card, parallel, print run, autograph and patch or not.
// A seller's "Silver" and "Silver Prizm" are one card under two stored keys.
const cardKey = (r) => [String(r.card_key || '').replace(/-prizms?$/, ''), plainPar(r), r.print_run || '', r.is_auto ? 1 : 0, r.is_relic ? 1 : 0].join('|');

// "2023 Prizm #390 Silver Auto". The product as stored, the number when known.
function cardLabel(r) {
  const set = String(r.set_name || '').replace(/^\d{4}(-\d{2})?\s+/, '').trim();
  const par = plainPar(r) ? String(r.parallel).replace(/\s+/g, ' ').trim() : '';
  const bits = [r.year, set, r.card_number ? `#${r.card_number}` : '', par, r.print_run ? `/${String(r.print_run).replace(/^.*\//, '')}` : '', r.is_auto && !/auto/i.test(par) ? 'Auto' : ''];
  return bits.filter(Boolean).join(' ').replace(/\s+/g, ' ');
}

// rows: one player's sales over the last 60 days or so. `to` is the newest day
// the whole table holds, so a quiet player is not measured from their last sale.
function buildSpotlight(name, rows, to) {
  const last = String(name || '').replace(/\s+(jr|sr|ii|iii|iv|v)\.?$/i, '').split(' ').pop().toLowerCase().replace(/[^a-z]/g, '');
  const from = addDays(to, -(DAYS - 1)), before = addDays(to, -(2 * DAYS - 1));
  const half = addDays(to, -(TREND_DAYS - 1)), halfBefore = addDays(to, -(2 * TREND_DAYS - 1));
  const seen = new Set();
  const good = (rows || []).filter(r => {
    const t = String(r.title || '');
    if (!r.item_id || seen.has(r.item_id) || !(Number(r.price_cents) > 0)) return false;
    seen.add(r.item_id);
    if (JUNK.test(t) || !t.toLowerCase().replace(/[^a-z]/g, '').includes(last)) return false;
    const d = String(r.sold_date).slice(0, 10);
    return d >= before && d <= to;
  }).map(r => ({ ...r, d: String(r.sold_date).slice(0, 10), pc: Number(r.price_cents) }));
  const now = good.filter(r => r.d >= from);
  if (now.length < MIN_SALES) return null;

  // Same card, same grade, in both halves.
  const groups = new Map();
  for (const r of good) {
    if (!r.card_key || r.d < halfBefore) continue;
    const k = `${cardKey(r)}|${gradeOf(r)}`;
    let g = groups.get(k);
    if (!g) groups.set(k, g = { r, a: [], b: [] });
    (r.d >= half ? g.b : g.a).push(r.pc);
  }
  const moves = [];
  for (const g of groups.values()) {
    if (g.a.length < 2 || g.b.length < 2) continue;
    const was = med(g.a), is = med(g.b);
    if (was < MIN_TREND_CENTS || is / was > MAX_RATIO || was / is > MAX_RATIO) continue;
    moves.push({ g, was, is, x: Math.log(is / was), w: Math.sqrt(Math.min(g.a.length, g.b.length)) });
  }
  let trend = null;
  if (moves.length >= MIN_TREND_CARDS) {
    const s = moves.slice().sort((x, y) => x.x - y.x), t = s.reduce((n, m) => n + m.w, 0);
    let c = 0, mid = 0;
    for (const m of s) { c += m.w; if (c >= t / 2) { mid = m.x; break; } }
    trend = { pct: Math.round((Math.exp(mid) - 1) * 100), cards: moves.length };
  }
  const movers = (dir) => moves
    .filter(m => m.g.a.length >= 3 && m.g.b.length >= 3 && m.g.r.card_number && dir * (m.is / m.was - 1) >= 0.15)
    .sort((x, y) => dir * (y.x - x.x)).slice(0, 3)
    .map(m => ({ label: cardLabel(m.g.r), grade: gradeOf(m.g.r), was: m.was, is: m.is, n: m.g.b.length }));

  const biggest = [];
  const shown = new Set();
  for (const r of now.slice().sort((x, y) => y.pc - x.pc || (x.item_id < y.item_id ? -1 : 1))) {
    const k = `${cardKey(r)}|${gradeOf(r)}`;
    if (shown.has(k)) continue;              // each card once, at its best price
    shown.add(k);
    biggest.push({ title: String(r.title).replace(/\s+/g, ' ').trim().slice(0, 110), pc: r.pc, d: r.d, img: r.image_url || null });
    if (biggest.length === 5) break;
  }

  // Raw, PSA 9 and PSA 10 of the busiest plain cards, over both months.
  const cards = new Map();
  for (const r of good) {
    if (!r.card_key || !r.card_number || r.is_auto || r.is_relic || r.print_run) continue;
    const k = cardKey(r);
    let c = cards.get(k);
    if (!c) cards.set(k, c = { r, n: 0, g: {} });
    c.n++;
    (c.g[gradeOf(r)] = c.g[gradeOf(r)] || []).push(r.pc);
  }
  const at = (c, g) => ((c.g[g] || []).length >= 2 ? med(c.g[g]) : null);
  const grades = [...cards.values()]
    .map(c => ({ label: cardLabel(c.r), n: c.n, raw: at(c, 'Raw'), psa9: at(c, 'PSA 9'), psa10: at(c, 'PSA 10') }))
    .filter(c => c.raw && c.psa10 && c.psa10 >= c.raw)
    .sort((x, y) => y.n - x.n || (x.label < y.label ? -1 : 1)).slice(0, 5);

  return { from, to, sales: now.length, trend, biggest, grades, up: movers(1), down: movers(-1) };
}

const day = (d) => { const [, m, x] = d.split('-').map(Number); return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${x}`; };

function renderSpotlight(s, name) {
  if (!s || !(s.biggest || []).length) return '';
  const who = esc(name), whose = who + (/s$/i.test(name) ? "'" : "'s");
  let h = `<section class="lp-prices lp-spot" id="last-30-days">\n  <h2>${who} cards: the last 30 days</h2>\n`;
  h += `  <p class="lp-price-lede"><strong>${s.sales.toLocaleString('en-US')}</strong> ${who} cards sold on eBay from ${day(s.from)} to ${day(s.to)}. `;
  if (s.trend) {
    const p = s.trend.pct;
    h += Math.abs(p) < 3
      ? `Prices are <strong>about flat</strong> over the last ${TREND_DAYS} days`
      : `Prices are <strong class="${p > 0 ? 'lp-up' : 'lp-down'}">${p > 0 ? 'up' : 'down'} ${Math.abs(p)}%</strong> over the last ${TREND_DAYS} days`;
    h += `, comparing ${s.trend.cards} cards, each in the same grade, with the ${TREND_DAYS} days before. `;
  }
  h += `The biggest sale was <strong>${esc(money(s.biggest[0].pc))}</strong> on ${day(s.biggest[0].d)}.</p>\n`;

  h += `  <h3>Biggest ${who} card sales</h3>\n  <table class="lp-price-table">\n    <thead><tr><th scope="col"><span class="lp-sr">Photo</span></th><th scope="col">Card</th><th scope="col">Sold</th><th scope="col">Price</th></tr></thead>\n    <tbody>\n`;
  for (const b of s.biggest) h += `      <tr><td class="lp-thumb-cell">${thumb(b.img, b.title)}</td><td>${esc(b.title)}</td><td>${day(b.d)}</td><td>${esc(money(b.pc))}</td></tr>\n`;
  h += `    </tbody>\n  </table>\n`;

  const cell = (v) => `<td>${v ? esc(money(v)) : '&ndash;'}</td>`;
  const link = (label) => `<a href="${esc(cardSearchHref(name, label))}">${esc(label)}</a>`;
  if (s.grades.length) {
    h += `  <h3>What ${whose} cards sell for raw and graded</h3>\n  <table class="lp-price-table lp-grades">\n    <thead><tr><th scope="col">Card</th><th scope="col">Raw</th><th scope="col">PSA 9</th><th scope="col">PSA 10</th></tr></thead>\n    <tbody>\n`;
    for (const g of s.grades) h += `      <tr><td>${link(g.label)}</td>${cell(g.raw)}${cell(g.psa9)}${cell(g.psa10)}</tr>\n`;
    h += `    </tbody>\n  </table>\n`;
  }
  if (s.up.length || s.down.length) {
    h += `  <h3>${whose} cards on the move in the last ${TREND_DAYS} days</h3>\n  <ul class="lp-moves">\n`;
    for (const [list, cls, word] of [[s.up, 'lp-up', 'up'], [s.down, 'lp-down', 'down']]) {
      for (const m of list) h += `    <li>${link(m.label)}${m.grade === 'Raw' ? '' : ` ${esc(m.grade)}`}: ${esc(money(m.was))} to ${esc(money(m.is))} <strong class="${cls}">${word} ${Math.abs(Math.round((m.is / m.was - 1) * 100))}%</strong></li>\n`;
    }
    h += `  </ul>\n`;
  }
  h += `  <p class="lp-muted lp-price-note">Middle prices of completed eBay sales, best offers, lots and breaks left out. In part from <a href="https://www.thecardapi.com" rel="noopener" target="_blank">The Card API</a>. Updated daily. Past sales, not advice.</p>\n</section>`;
  return h;
}

module.exports = { SPOT_KEY, DAYS, MIN_SALES, MIN_TREND_CARDS, MIN_TREND_CENTS, nameVariants, buildSpotlight, renderSpotlight, cardLabel, addDays };
