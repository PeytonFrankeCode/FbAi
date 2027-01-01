// The price block that goes on the checklist and player pages, as pure logic.
//
// 2,173 pages are titled "Checklist & Prices". They carry a checklist and no
// prices, and the lede on each one says "tap any card to see what it's
// actually selling for" — a promise the page itself does not keep. This is
// what keeps it.
//
// Everything here is free of bindings: no D1, no KV, no HTMLRewriter. The
// caller runs the queries and does the writing. What lives here is the part
// that is easy to get quietly wrong — which average to use, what to do with
// too little data, and how to say what the number actually means.
'use strict';

// A page needs this much behind it before a number is worth printing.
//
// Below it the median is noise: three sales of a common base card say nothing
// about the fourth, and a page that prints "median $4.00" from three sales is
// worse than a page that prints nothing, because it looks authoritative. The
// thresholds match the ones /api/debug/price-coverage measured against, so the
// coverage figure and what actually renders cannot disagree.
const MIN_SALES = 20;
const MIN_CARDS = 10;

// How many cards get their own row.
//
// Eight is a block a reader takes in at a glance. It is also short enough that
// the whole map for ~950 pages stays a few hundred KB, which is what lets it
// live in one KV value instead of one per page.
const TOP_CARDS = 8;

// Median, not mean.
//
// A set's sales run from a $2 base card to a $900 one-of-one patch auto, and
// the mean of that is a number no card actually sold for. The median is what a
// typical card in the set trades at, which is the question a reader has.
function median(values) {
  const xs = values.filter(v => typeof v === 'number' && isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = xs.length >> 1;
  return xs.length % 2 ? xs[mid] : Math.round((xs[mid - 1] + xs[mid]) / 2);
}

function money(cents) {
  if (cents == null || !isFinite(cents)) return null;
  const d = cents / 100;
  // Whole dollars above $100: "$1,284" reads better than "$1,284.00", and the
  // cents are false precision on a median anyway.
  return d >= 100
    ? '$' + Math.round(d).toLocaleString('en-US')
    : '$' + d.toFixed(2);
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Turn one page's rows into the thing that gets stored.
//
// `rows` are per-card aggregates for a single page: { label, sales, median }.
// `totals` is the page-wide { sales, cards, median, low, high }.
//
// Returns null when the page does not clear the bar. Null means "render
// nothing at all" — never an empty widget with dashes in it, which is how a
// page ends up looking broken rather than looking quiet.
function summarise(totals, rows) {
  if (!totals) return null;
  const sales = Number(totals.sales || 0);
  const cards = Number(totals.cards || 0);
  if (sales < MIN_SALES || cards < MIN_CARDS) return null;
  if (totals.median == null) return null;

  return {
    sales, cards,
    median: totals.median,
    low: totals.low == null ? null : totals.low,
    high: totals.high == null ? null : totals.high,
    top: (rows || [])
      .filter(r => r && r.label && r.sales > 0 && r.median != null)
      .slice(0, TOP_CARDS)
      .map(r => ({
        label: String(r.label), sales: Number(r.sales), median: Number(r.median),
        img: r.img ? String(r.img) : null,
      })),
  };
}

// The eBay Partner Network parameters.
//
// Duplicated from public/app.js rather than shared, because app.js is a plain
// browser script with no module system to import from. test/affiliate-links.js
// asserts the two copies are byte-identical, which is the closest thing to one
// source of truth available here — and a silent divergence would mean clicks
// credited to nobody.
const EPN_PARAMS = 'mkcid=1&mkrid=711-53200-19255-0&siteid=0&campid=5339145753&toolid=10001&mkevt=1';

// A search, deliberately, not a listing.
//
// The sales behind these medians are COMPLETED. Linking to one sends the
// reader to an ended listing, or a 404 once eBay purges it — the worst
// possible landing for someone who just decided to buy. A search for the same
// set stays valid indefinitely and lands on things that are actually for sale.
function ebaySearchUrl(query) {
  const q = String(query || '').trim();
  if (!q) return '';
  // customid: these links are on the checklist landing pages, which the
  // eBay Partner Network report then shows apart from the app's own.
  return `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(q)}&${EPN_PARAMS}&customid=landing`;
}

// The card photo, sized to the cell and safe when it is gone.
//
// eBay purges images for long-ended listings — that is why the R2 archive
// exists — so on a 45-day window a fraction of these are already dead and more
// die every week. An <img> whose source 404s renders a browser's broken-image
// icon, and eight of those on a page under review for quality is worse than no
// photos at all.
//
// So the img sits inside a span that carries a placeholder glyph, and removes
// itself on error. A dead photo leaves the glyph, the row keeps its height,
// and the table does not reflow as images fail one by one.
//
// The onerror is the only script on the page and it is not load-bearing: with
// JavaScript off, a dead image is a broken icon and everything else still
// renders. Nothing a crawler needs depends on it.
const THUMB_SIZE = 140;

function thumb(url, alt) {
  const u = String(url || '').replace(/\/s-l\d+\.(jpg|jpeg|png|webp)/i, `/s-l${THUMB_SIZE}.$1`);
  if (!u || !/^https:\/\//i.test(u)) return '<span class="lp-thumb"></span>';
  return `<span class="lp-thumb"><img src="${esc(u)}" alt="${esc(alt)}" loading="lazy" `
    + `decoding="async" width="40" height="56" onerror="this.remove()" /></span>`;
}

// Each card in the table opens its own sold prices in the live search
// (owner, Oct 2026): the reader who sees a card's median and wants the sales
// behind it is one tap away, on this site. The label is "player #number" on a
// set page and "year set #number" on a player page, so the page's noun fills
// in whichever half the label leaves out.
const capWords = (s) => String(s || '').replace(/(^|\s)([a-z])/g, (m, sp, ch) => sp + ch.toUpperCase());
function cardSearchHref(noun, label) {
  const q = `${noun && noun !== 'this set' ? noun + ' ' : ''}${label || ''}`.replace(/\s+/g, ' ').trim();
  // After a #, not a ?: see prefillHref in scripts/build-landing-pages.js.
  return '/#prefill=' + encodeURIComponent(q);
}

// The markup.
//
// Plain semantic HTML, no scripts, no classes the landing-page CSS does not
// already define. It is injected into a static page that a crawler reads
// without running JavaScript, so anything that needs JS to appear would be
// invisible to exactly the audience this exists for.
//
// `window` is the date range the numbers come from, and it is not decoration:
// a price with no date on it is a claim about the present that quietly rots.
function render(summary, opts) {
  if (!summary) return '';
  const o = opts || {};
  const noun = o.noun || 'this set';
  const from = o.from || '';
  const to = o.to || '';

  const range = (summary.low != null && summary.high != null && summary.low !== summary.high)
    ? ` <span class="lp-muted">(${esc(money(summary.low))}&ndash;${esc(money(summary.high))})</span>`
    : '';

  const dates = (from && to)
    ? `${esc(from)} to ${esc(to)}`
    : 'the recent sales window';

  let html = '';
  html += `<section class="lp-prices" id="sold-prices">\n`;
  html += `  <h2>Recent eBay sold prices</h2>\n`;
  html += `  <p class="lp-price-lede">`;
  html += `<strong>${summary.sales.toLocaleString('en-US')}</strong> completed sales `;
  html += `across <strong>${summary.cards.toLocaleString('en-US')}</strong> ${o.kind === 'player' ? `different ${esc(noun)} cards` : `different cards in ${esc(noun)}`}, `;
  html += `${dates}. Median sale <strong>${esc(money(summary.median))}</strong>${range}.`;
  html += `</p>\n`;

  if (summary.top.length) {
    html += `  <table class="lp-price-table">\n`;
    html += `    <caption class="lp-muted">Most-traded cards, by number of completed sales</caption>\n`;
    // The photo column has an empty header: it labels nothing, and a screen
    // reader announcing "Photo" before every row adds noise rather than
    // meaning — the alt text on each image already names the card.
    html += `    <thead><tr><th scope="col"><span class="lp-sr">Photo</span></th>`;
    html += `<th scope="col">Card</th><th scope="col">Sales</th><th scope="col">Median</th></tr></thead>\n`;
    html += `    <tbody>\n`;
    for (const r of summary.top) {
      html += `      <tr><td class="lp-thumb-cell">${thumb(r.img, r.label)}</td>`;
      html += `<td><a href="${esc(cardSearchHref(noun, r.label))}">${esc(o.kind === 'player' ? capWords(r.label) : r.label)}</a></td><td>${r.sales.toLocaleString('en-US')}</td>`;
      html += `<td>${esc(money(r.median))}</td></tr>\n`;
    }
    html += `    </tbody>\n  </table>\n`;
  }

  // Exactly one outbound link per page, and it goes here rather than on each
  // of the eight card rows.
  //
  // Eight would be ~7,400 monetised links across the site, added while Google
  // is reviewing it for low-value content — which is the shape of a thin
  // affiliate page whether or not the data above it is real. One clearly
  // labelled link keeps nearly all the intent (a reader who just saw the
  // median and wants to buy clicks whatever is in front of them) at an eighth
  // of the density, and costs one exit per page instead of eight.
  //
  // rel="sponsored" is required by Google for a paid link; nofollow because
  // 900-odd pages all pointing at one merchant with followed links is a link
  // scheme regardless of intent.
  const shopUrl = o.shopQuery ? ebaySearchUrl(o.shopQuery) : '';
  if (shopUrl) {
    html += `  <p class="lp-price-shop"><a href="${esc(shopUrl)}" target="_blank" rel="sponsored nofollow noopener">`;
    html += `Shop current ${esc(noun)} listings on eBay &#8599;</a></p>\n`;
  }

  // A player's page answers "what are his cards selling for" from his own
  // sales (owner, Dec 2026): the median, his most-traded card and the
  // priciest of his busiest cards. Numbers only this page has, so it never
  // reads as the same paragraph with a name swapped in.
  // Only cards with a number are named (a "2024 Topps Chrome #" says
  // nothing), and the stored lowercase keys are capitalised for the sentence.
  const named = o.kind === 'player' ? summary.top.filter(c => /#\s*\S/.test(c.label || '')) : [];
  if (named.length) {
    const who = esc(noun) + (/s$/i.test(noun) ? "'" : "'s");
    const cap = (c) => ({ ...c, label: String(c.label).replace(/(^|\s)([a-z])/g, (m, sp, ch) => sp + ch.toUpperCase()) });
    const busiest = cap(named[0]);
    const top = named.reduce((a, b) => (b.median > a.median ? b : a), named[0]);
    const priciest = top === named[0] ? busiest : cap(top);
    html += `  <h3>What are ${who} cards selling for?</h3>\n  <p class="lp-price-qa">`;
    html += `Across ${summary.sales.toLocaleString('en-US')} eBay sales (${dates}), the median ${esc(noun)} card sold for ${esc(money(summary.median))}. `;
    html += `His most-traded card is the ${esc(busiest.label)}, at a ${esc(money(busiest.median))} median over ${busiest.sales.toLocaleString('en-US')} sales`;
    html += priciest !== busiest
      ? `; of his most-traded cards, the ${esc(priciest.label)} sells highest, at ${esc(money(priciest.median))}.`
      : '.';
    html += `</p>\n`;
  }

  // The honesty line. These are mixed conditions — a raw base card and a PSA
  // 10 of the same card are both in here — and saying so is the difference
  // between a price guide and a misleading one.
  html += `  <p class="lp-muted lp-price-note">Figures are medians of actual completed eBay sales in the period shown, `;
  html += `across all conditions and grades. They are sale records, not appraisals.</p>\n`;
  html += `</section>`;
  return html;
}

// A player page's <title> and description, with the median in them.
//
// The search result is the first thing a collector sees, and "what is it
// worth" is what they searched. The number is the same median the block on
// the page prints, from the same summary, so the snippet never promises a
// price the page does not show. No summary (too few sales) means no change:
// the title stays the checklist title it was built with.
//
// Rewrites a known phrase rather than rebuilding the title, so a page whose
// wording has moved on is left exactly as it was instead of mangled. The
// builder's wording is held to that phrase by test/price-block.test.js.
// Takes text as it sits in the page source (`&amp;`) or decoded (`&`), as an
// attribute may be read either way, and keeps whichever form it was given.
const TITLE_PHRASE = ' — Values &amp; Checklist';

function pricedHead(summary, title, description) {
  const out = { title, description };
  if (!summary || summary.median == null) return out;
  const m = esc(money(summary.median));
  if (typeof title === 'string') {
    for (const amp of ['&amp;', '&']) {
      const phrase = ` — Values ${amp} Checklist`;
      if (title.includes(phrase)) {
        // Shorter than 70 characters (owner, Nov 2026): 65 as the reader
        // sees it and under 70 in the page source (&amp;). The price stays;
        // the brand and then "& Checklist" go first.
        const fits = (t) => { const plain = t.replace(/&amp;/g, '&'); return plain.length <= 65 && plain.replace(/&/g, '&amp;').length < 70; };
        const tries = [
          title.replace(phrase, ` — Median Sale ${m} ${amp} Checklist`),
          title.replace(phrase, ` — Median Sale ${m} ${amp} Checklist`).replace(/ \| The Card Huddle$/, ''),
          title.replace(phrase, ` — Median Sale ${m}`).replace(/ \| The Card Huddle$/, ''),
          title.replace(phrase, ` — ${m} Median`).replace(/ \| The Card Huddle$/, ''),
          title.replace(phrase, ` — ${m} Median`).replace(/ \| The Card Huddle$/, '').replace(/ (Football|Basketball|Baseball) Cards — /, ' — '),
        ];
        out.title = tries.find(fits) || tries[tries.length - 1];
        break;
      }
    }
  }
  if (typeof description === 'string' && description) {
    out.description = `Median sale ${m} across ${summary.sales.toLocaleString('en-US')} recent eBay sales. `
      + description;
  }
  return out;
}

// The key a page looks itself up by. Kept here so the builder and the injector
// cannot disagree about it — they are in different files and one of them
// running with a stale idea of the format would simply render nothing, which
// is the kind of failure that goes unnoticed for weeks.
const keyFor = (kind, id) => `${kind}:${id}`;

// The page a price key belongs to: player:<slug> -> /players/<slug>/,
// set:<id> -> /sets/<id>/, subset:<id>/<slug> -> /sets/<id>/<slug>/.
function pagePath(key) {
  const m = /^(player|set|subset):(.+)$/.exec(String(key || ''));
  if (!m || /[^a-z0-9/-]/.test(m[2])) return null;
  return m[1] === 'player' ? `/players/${m[2]}/` : `/sets/${m[2]}/`;
}

// Which priced pages read differently after a rebuild (owner, Nov 2026: tell
// Bing the day a page's prices move). A page is changed when it is newly
// priced, or its typical price moved by at least `pct`, or it gained at least
// `minSales` sales. Pages that dropped out of the map are not "changed": they
// still show their checklist.
function changedPages(prev, next, { pct = 0.03, minSales = 3 } = {}) {
  const was = (prev && prev.pages) || {}, now = (next && next.pages) || {};
  const out = [];
  for (const [key, s] of Object.entries(now)) {
    const p = was[key];
    if (!p) { out.push(key); continue; }
    const a = Number(p.median) || 0, b = Number(s.median) || 0;
    if ((a > 0 && Math.abs(b - a) / a >= pct) || (Number(s.sales) || 0) - (Number(p.sales) || 0) >= minSales) out.push(key);
  }
  return out;
}

// ---- Prices beside each card in the checklist (owner, Dec 2026) ----
//
// Search Console: 5,415 pages "Crawled - currently not indexed". Most of a
// page is a checklist Google already has from bigger sites; what only this
// site has is what each card sells for. So every card in a priced page's
// checklist with sales behind it shows its median and how many sold.
//
// The daily build stores one list per priced page, `${a}|${number}` -> [median
// cents, sales], where `a` is the player (set pages) or the product id (player
// pages), split across CARD_SHARDS KV values so a page view reads one small
// one. The Worker matches each <li> as the page streams out.
const CARD_SHARDS = 16;
const CARD_KEY_PREFIX = 'priceblocks:cards:v1:';

function cardShard(pageKey) {
  let h = 0;
  for (const ch of String(pageKey || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % CARD_SHARDS;
}

// The same reading as server.js _normCol(): drop ' . , " ` ’ -, lowercase,
// trim, single spaces. The build's keys come out of SQL that way, so the
// checklist's names and numbers have to go through the same steps to match.
function normKey(v) {
  return String(v == null ? '' : v).replace(/['.,"`’-]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

// "$51.35 · 24 sold", or "$4.00 · 1 sale". Plain text in a span: a crawler
// reads it without running anything.
function cardPriceHtml(entry) {
  if (!Array.isArray(entry) || !(entry[1] > 0) || !(Number(entry[0]) > 0)) return '';
  const m = money(Number(entry[0]));
  if (!m) return '';
  const n = Number(entry[1]);
  return ` <span class="lp-cprice">${esc(m)} &middot; ${n.toLocaleString('en-US')} ${n === 1 ? 'sale' : 'sold'}</span>`;
}

// What kind of card a checklist section holds (Dec 2026), as one or more
// letters the price build also derives from each sale: o = an Optic Preview
// inside a non-Optic product, z = oversize, a = autograph, r = memorabilia.
// Two cards that share a player and number (Rated Rookie #327 and Optic
// Rated Rookies Preview #327) usually differ here, so each gets its own price.
// The order of the letters is fixed; server.js builds the same string in SQL.
function cardClass(productName, sectionName) {
  const n = String(sectionName || '').toLowerCase(), pn = String(productName || '').toLowerCase();
  let c = '';
  if (!/optic/.test(pn) && /optic|preview/.test(n)) c += 'o';
  if (/oversize/.test(n)) c += 'z';
  if (/autograph|signature|\bautos?\b|signed/.test(n)) c += 'a';
  if (/\b(jerseys?|patch(es)?|materials?|memorabilia|relics?|swatch(es)?|laundry|tags?|shields?|threads|fabric|nameplates?)\b/.test(n)
    && !/jersey numbers?/.test(n)) c += 'r';
  return c;
}

// Sections that are parallels of the base card under their own heading
// (Donruss's Jersey Number and Season Stat Line, "Base Parallels"). A sale of
// one is priced with the base card, as on every other card, so when the base
// card and these share a key the base card keeps it and these go without.
const PARALLEL_SECTION = /parallel|jersey numbers?|season stat line|aspirations|\bstatus\b|printing plates?|first edition|scorecard|press proof/i;

// Give each checklist entry its price key, or none when a sale could not say
// which of two cards it was. entries: [{ base: 'player|number' or
// 'product|number', product, section }]; returns one key or '' per entry.
function assignCardKeys(entries) {
  const groups = new Map();
  const keys = entries.map(e => {
    const k = `${e.base}|${cardClass(e.product, e.section)}`;
    if (!groups.has(k)) groups.set(k, []);
    return k;
  });
  entries.forEach((e, i) => groups.get(keys[i]).push(i));
  const out = entries.map(() => '');
  for (const [k, idx] of groups) {
    if (idx.length === 1) { out[idx[0]] = k; continue; }
    const main = idx.filter(i => !PARALLEL_SECTION.test(entries[i].section || ''));
    if (main.length === 1) out[main[0]] = k;
  }
  return out;
}

// A rookie class page (/rookies/2024/): the class ranked by eBay sales, each
// with his most-traded card FROM that year. Read off the stored player
// summaries, so it costs no query. College cards of the same year are not
// rookie cards. Fewer than five players with one means no table at all.
const COLLEGE_LABEL = /universit|colleg|\bbowman (chrome )?u\b|draft|prospect|\bonit\b|\bleaf\b/i;
const ROOKIE_ROWS = 25;
function renderRookieClass(blocks, slugs, year) {
  const pages = (blocks && blocks.pages) || {};
  const y = String(year);
  if (!/^\d{4}$/.test(y)) return '';
  const rows = [];
  for (const slug of slugs || []) {
    const s = pages[`player:${slug}`];
    if (!s || !s.noun) continue;
    const card = (s.top || []).find(c => String(c.label).startsWith(y + ' ') && /#\s*\S/.test(c.label) && !COLLEGE_LABEL.test(c.label));
    if (card) rows.push({ slug, name: s.noun, card });
  }
  if (rows.length < 5) return '';
  rows.sort((a, b) => b.card.sales - a.card.sales || a.name.localeCompare(b.name));
  rows.length = Math.min(rows.length, ROOKIE_ROWS);
  const cap = (l) => String(l).replace(/^\d{4} /, '').replace(/(^|\s)([a-z])/g, (m, sp, ch) => sp + ch.toUpperCase());
  const say = (r) => `${esc(r.name)}'s ${esc(cap(r.card.label))}`;
  const best = rows.reduce((a, b) => (b.card.median > a.card.median ? b : a), rows[0]);
  const dates = blocks.from && blocks.to ? ` (${esc(blocks.from)} to ${esc(blocks.to)})` : '';
  let html = `<section class="lp-prices" id="sold-prices">\n  <h2>Best-selling ${y} rookie cards</h2>\n`;
  html += `  <p class="lp-price-lede">The best seller is ${say(rows[0])}: ${rows[0].card.sales.toLocaleString('en-US')} recent eBay sales${dates} at a median of <strong>${esc(money(rows[0].card.median))}</strong>.`;
  if (best !== rows[0]) html += ` The highest median here is ${say(best)}, at <strong>${esc(money(best.card.median))}</strong>.`;
  html += `</p>\n  <table class="lp-price-table">\n    <caption class="lp-muted">Each rookie's most-traded ${y} card, by completed sales</caption>\n`;
  html += `    <thead><tr><th scope="col"><span class="lp-sr">Photo</span></th><th scope="col">Player</th><th scope="col">Sales</th><th scope="col">Median</th></tr></thead>\n    <tbody>\n`;
  for (const r of rows) {
    html += `      <tr><td class="lp-thumb-cell">${thumb(r.card.img, `${r.name} ${r.card.label}`)}</td>`
      + `<td><a href="/players/${esc(r.slug)}/">${esc(r.name)}</a><br /><a class="lp-muted" href="${esc(cardSearchHref(r.name, r.card.label))}">${esc(cap(r.card.label))}</a></td>`
      + `<td>${r.card.sales.toLocaleString('en-US')}</td><td>${esc(money(r.card.median))}</td></tr>\n`;
  }
  html += `    </tbody>\n  </table>\n  <p class="lp-muted lp-price-note">Medians of completed eBay sales across all conditions, grades and parallels of that card number. Sale records, not appraisals. Updated daily.</p>\n</section>`;
  return html;
}

module.exports = {
  renderRookieClass,
  cardClass, assignCardKeys, PARALLEL_SECTION,
  CARD_SHARDS, CARD_KEY_PREFIX, cardShard, normKey, cardPriceHtml,
  MIN_SALES, MIN_CARDS, TOP_CARDS, EPN_PARAMS, THUMB_SIZE, thumb,
  median, money, esc, summarise, render, pricedHead, TITLE_PHRASE, keyFor, pagePath, changedPages, ebaySearchUrl, cardSearchHref,
};
