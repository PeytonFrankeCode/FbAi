// Every eBay link has to carry the affiliate tag.
//
// This is the quietest failure on the site. An untagged link works perfectly:
// the user clicks, eBay loads, the card is there, nothing looks wrong. The
// only symptom is that the EPN dashboard reports fewer clicks than the site
// actually sent, and there is no way to notice that except by going looking.
//
// Three of them shipped that way. app.js wraps outbound links in epnUrl() in
// fifteen places and, in three others, interpolated the raw itemUrl straight
// into an href — the estimate comps, the grading comps, and the card-alert
// rows. Every click through those earned nothing.
//
// The footer of all 2,173 landing pages tells readers we earn commission on
// these links, which makes an untagged one a claim the site does not keep.
const fs = require('fs');
const path = require('path');

let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
};

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');

// ---- the tag itself ----
{
  const m = app.match(/const EPN_PARAMS = '([^']+)'/);
  check('the EPN parameters are present', !!m);
  if (m) {
    const params = new URLSearchParams(m[1]);
    // campid is the only one that decides who gets paid. The rest describe the
    // placement; without campid eBay records the click against nobody.
    check('  ...including a campaign id', /^\d{6,}$/.test(params.get('campid') || ''),
      `campid=${params.get('campid')}`);
    // mkevt=1 is what marks the request as a tracked click. eBay drops the
    // attribution without it even when campid is present.
    check('  ...and mkevt=1, without which the click is not recorded',
      params.get('mkevt') === '1');
  }
}

// ---- every outbound link ----
//
// The check is deliberately structural rather than a list of known-good line
// numbers: a new render function with a raw href is exactly how the last three
// got in, and a hard-coded list would not have caught them.
{
  // Any href built from something that looks like a listing URL — in EITHER
  // syntax. The first version of this only matched template literals
  // (href="${...}"), and app.js builds plenty of markup by concatenation
  // instead (href="' + escHtml(...) + '"). Two untagged links were sitting in
  // that blind spot, one of them the homepage's Most Expensive tiles — the most
  // prominent placement on the site. A guard that covers one syntax is a guard
  // that reports "all tagged" while money leaks through the other.
  const URLISH = '(?:itemUrl|ebayUrl|listingUrl|itemWebUrl)';
  const hrefs = [
    ...app.matchAll(new RegExp(`href="\\$\\{([^}]*${URLISH}[^}]*)\\}"`, 'g')),
    ...app.matchAll(new RegExp(`href=\\\\?["']'\\s*\\+\\s*([^+]*${URLISH}[^+]*)\\+`, 'g')),
  ].map(m => ({ expr: m[1], at: app.slice(0, m.index).split('\n').length }));

  check('outbound listing links were found to check',
    hrefs.length > 0, `${hrefs.length} href interpolations`);

  const untagged = hrefs.filter(h => !/epnUrl\s*\(/.test(h.expr));
  check('every listing link goes through epnUrl()',
    untagged.length === 0,
    untagged.length
      ? untagged.map(h => `app.js:${h.at} → ${h.expr}`).join('  |  ')
      : `all ${hrefs.length} tagged`);
}

// ---- the guard inside epnUrl ----
//
// It must not staple eBay parameters onto a link that is not eBay's, and must
// not turn an empty url into a broken one.
{
  const start = app.indexOf('function epnUrl(');
  const body = start === -1 ? '' : app.slice(start, start + 400);
  check('epnUrl only tags eBay URLs',
    /includes\('ebay\.com'\)/.test(body),
    'otherwise it appends eBay tracking to unrelated hosts');
  check('  ...and appends with & when the url already has a query',
    /includes\('\?'\)\s*\?\s*'&'\s*:\s*'\?'/.test(body),
    'a second ? silently breaks the whole query string');
}

// ---- the two copies of the campaign id ----
//
// public/app.js is a plain browser script and price-block-core.js is a
// CommonJS module the Worker loads; neither can import from the other, so the
// parameters exist twice. A divergence would not throw — it would just credit
// half the site's clicks to a campaign that does not exist, or to nobody.
{
  const core = require(path.join(ROOT, 'price-block-core.js'));
  const m = app.match(/const EPN_PARAMS = '([^']+)'/);
  check('app.js and price-block-core.js carry identical EPN parameters',
    m && m[1] === core.EPN_PARAMS,
    m && m[1] === core.EPN_PARAMS ? 'byte-identical' : `app.js: ${m && m[1]}\n      core:   ${core.EPN_PARAMS}`);
}

// ---- the server-rendered link ----
//
// One per page, on ~930 pages. The rel attributes are not optional: Google
// requires "sponsored" on a paid link, and 900-odd followed links all pointing
// at one merchant is a link scheme whatever the intent behind it.
{
  const core = require(path.join(ROOT, 'price-block-core.js'));
  const summary = core.summarise(
    { sales: 500, cards: 100, median: 1200, low: 200, high: 40000 },
    [{ label: 'Some Card #1', sales: 20, median: 1200 }]);
  const html = core.render(summary, {
    noun: '2025 Panini Prizm Football', from: '2026-07-19', to: '2026-08-30',
    shopQuery: '2025 Panini Prizm Football',
  });

  check('the price block carries the affiliate parameters',
    html.includes('campid=5339145753') && html.includes('mkevt=1'));
  check('  ...marked rel="sponsored", as Google requires for a paid link',
    /rel="[^"]*sponsored[^"]*"/.test(html));
  check('  ...and nofollow, so 930 pages pointing at eBay is not a link scheme',
    /rel="[^"]*nofollow[^"]*"/.test(html));

  // A completed sale's listing is closed, and 404s once eBay purges it.
  check('  ...and links to a search, not to an ended listing',
    html.includes('/sch/i.html?_nkw=') && !/ebay\.com\/itm\//.test(html));

  // Density is the whole reason this is one link and not eight.
  const links = (html.match(/href="https:\/\/www\.ebay\.com/g) || []).length;
  check('exactly one outbound affiliate link per page',
    links === 1, `${links} — eight would read as a thin affiliate table`);

  // And it must not appear at all when the caller does not ask for it.
  const noShop = core.render(summary, { noun: 'x', from: 'a', to: 'b' });
  check('  ...and none at all without a shop query',
    !noShop.includes('ebay.com'), 'the block is data first, link second');
}

// ---- the site's own account never sends affiliate clicks (EPN, Oct 2026) ----
{
  const vm = require('vm');
  const grab = (name) => { const i = app.indexOf(`function ${name}(`); return app.slice(i, app.indexOf('\n}\n', i) + 3); };
  const store = new Map();
  const ctx = { localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) } };
  vm.createContext(ctx);
  const decl = app.match(/const EPN_PARAMS = [^\n]+/)[0] + '\n' + app.match(/const NO_AFFILIATE_ACCOUNTS = [^\n]+/)[0] + '\n'
    + app.match(/const NO_AFFILIATE_KEY = [^\n]+/)[0];
  vm.runInContext(decl + '\n' + ['_noAffiliate', '_stripEpn', 'epnUrl'].map(grab).join('\n') + '\nthis.epnUrl = epnUrl;', ctx);
  const item = 'https://www.ebay.com/itm/1234567890';
  check('a visitor gets the tracked link', /campid=5339145753/.test(ctx.epnUrl(item)));
  store.set('cardHuddleCurrentUser', 'cardhuddlecollectors');
  check('  ...the site\'s own account gets the plain eBay link', ctx.epnUrl(item) === item, ctx.epnUrl(item));
  store.delete('cardHuddleCurrentUser');
  check('  ...and so does its device after signing out', ctx.epnUrl(item) === item && store.get('chNoAffiliate') === '1');
  check('  ...and a link tracked elsewhere is cleaned when clicked, on the app and the landing pages',
    /closest\('a\[href\*="campid="\]'\)/.test(app)
    && /localStorage\.getItem\('chNoAffiliate'\)!=='1'/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'build-landing-pages.js'), 'utf8')));
}

// ---- every affiliate link says it goes to eBay (EPN, Oct 2026) -------------
// EPN reversed commission over links that did not say where they went: a
// photo tile or a bare title is not "clearly labeled". Each epnUrl() anchor
// must carry EBAY_TAG or its own "on eBay" wording before it closes.
{
  const unlabeled = [];
  const re = /href="\$\{escHtml\(epnUrl\(|href="' \+ escHtml\(epnUrl\(/g;
  let m;
  while ((m = re.exec(app))) {
    const close = app.indexOf('</a>', m.index);
    const body = app.slice(m.index, close);
    if (!/EBAY_TAG|on eBay/.test(body)) unlabeled.push(app.slice(0, m.index).split('\n').length);
  }
  check('every eBay affiliate link in the app is labeled "View on eBay"', unlabeled.length === 0,
    unlabeled.length ? 'unlabeled at app.js lines ' + unlabeled.join(', ') : '');
  check('  ...and the label reads "View on eBay"', /const EBAY_TAG = '<span class="ebay-tag">View on eBay &#8599;<\/span>'/.test(app));
  const digest = fs.readFileSync(path.join(ROOT, 'market-digest.js'), 'utf8');
  check('  ...in the Market Movers email too', /includes\('ebay\.com'\) \? '<div[^']*>View on eBay &#8599;<\/div>'/.test(digest));
  check('  ...and on the landing pages\' shop link', /Shop current \$\{esc\(noun\)\} listings on eBay/.test(fs.readFileSync(path.join(ROOT, 'price-block-core.js'), 'utf8')));
}

// ---- the site's own accounts see no ads (owner, Oct 2026) -----------------
// Paused with AdSense's own pauseAdRequests, before its script loads: nothing
// requested and nothing hidden (hiding ads breaks AdSense policy).
{
  const vm = require('vm');
  const grab = (name) => { const i = app.indexOf(`function ${name}(`); return app.slice(i, app.indexOf('\n}\n', i) + 3); };
  const store = new Map();
  const ctx = { window: {}, document: { querySelectorAll: () => [] },
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) } };
  vm.createContext(ctx);
  const decl = ['NO_AFFILIATE_ACCOUNTS', 'AD_FREE_EMAILS', 'AD_FREE_KEY'].map(n => app.match(new RegExp(`const ${n} = [^\\n]+`))[0]).join('\n');
  vm.runInContext(decl + '\n' + grab('_adFree') + grab('_markOwnerAdFree') + grab('_removeAds') + '\nthis._adFree = _adFree;', ctx);
  check('a visitor gets ads', ctx._adFree() === false && !store.has('chAdFree'));
  store.set('cardHuddleCurrentUser', 'PeytonF');
  store.set('cardHuddleUsers', JSON.stringify({ peytonf: { email: 'CardHuddleOffical@gmail.com' } }));
  check('  ...the owner\'s Gmail account does not', ctx._adFree() === true && store.get('chAdFree') === '1' && ctx.window.adsbygoogle.pauseAdRequests === 1);
  store.delete('cardHuddleCurrentUser');
  check('  ...nor that device after signing out', ctx._adFree() === true);
  const pages = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name.endsWith('.html')) pages.push(f); } };
  walk(path.join(ROOT, 'public'));
  const tagged = pages.filter(f => fs.readFileSync(f, 'utf8').includes('adsbygoogle.js'));
  const unguarded = tagged.filter(f => !/<script data-adfree>[^<]*pauseAdRequests=1[^<]*<\/script>\s*<script async data-ad-src="https:\/\/pagead2\.googlesyndication\.com/.test(fs.readFileSync(f, 'utf8')));
  check('every page with the ad tag pauses it first for an ad-free device', tagged.length > 0 && unguarded.length === 0,
    unguarded.length ? unguarded.slice(0, 3).map(f => path.relative(ROOT, f)).join(', ') : `${tagged.length} pages`);
  check('  ...the landing pages and news pages too', /\$\{AD_FREE_GUARD\}\\n  <script async data-ad-src="https:\/\/pagead2/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'build-landing-pages.js'), 'utf8'))
    && /const NEWS_AD_TAG = `(<script data-adgate>[^`]*?<\/script>)?<script data-adfree>/.test(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8')));
}

// ---- where each click came from (Oct 2026) --------------------------------
// eBay's report said 332 clicks earned $8 and nothing about which part of the
// site sent them. Each link is labelled as it is clicked (customid), and the
// site counts the same names, so the two can be checked against each other.
{
  const vm = require('vm');
  const grab = (name) => { const i = app.indexOf(`function ${name}(`); return app.slice(i, app.indexOf('\n}\n', i) + 3); };
  const places = app.match(/const _EPN_PLACES = \[[\s\S]*?\];/)[0];
  // A stand-in element: closest() answers for the selectors it is "inside".
  const el = (inside) => ({ closest: (sel) => (inside.some(c => sel.split(',').map(x => x.trim()).includes(c)) ? { dataset: {} } : null) });
  const ctx = { document: { querySelector: () => ({ dataset: { view: 'inventory' } }) }, currentMode: 'sold' };
  vm.createContext(ctx);
  vm.runInContext(places + '\n' + grab('_epnPlacement') + '\nthis.f = _epnPlacement;', ctx);
  check('a click is labelled by where it was: card page, alerts, search results, the tab otherwise',
    ctx.f(el(['.ca-row'])) === 'card-page' && ctx.f(el(['.alert-find'])) === 'alerts'
    && ctx.f(el(['.card'])) === 'search-sold' && ctx.f(el([])) === 'other-inventory');
  check('  ...on the link itself, at click time, for clicks and middle-clicks alike',
    /'customid=' \+ place/.test(app) && /addEventListener\('click', _onEbayClick, true\)/.test(app)
    && /addEventListener\('auxclick', _onEbayClick, true\)/.test(app));
  check('  ...never for the site\'s own accounts, whose links lose all tracking first',
    /if \(_noAffiliate\(\)\) \{ a\.href = _stripEpn\(a\.href\); return; \}/.test(app));
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  check('the site counts the same names, by day, and nothing about the person',
    /app\.post\('\/api\/epn-click'/.test(srv) && /\/\^\[a-z0-9-\]\{1,32\}\$\/\.test\(p\)/.test(srv)
    && /e: small\(_traffic\.epnClicks/.test(srv) && /ebayClicks: row\.epnClicks/.test(srv));
  const core = require(path.join(ROOT, 'price-block-core.js'));
  check('the landing pages\' links say they are the landing pages', /customid=landing$/.test(core.ebaySearchUrl ? core.ebaySearchUrl('x') : fs.readFileSync(path.join(ROOT, 'price-block-core.js'), 'utf8').match(/customid=landing/)[0]));
}

// ---- "Available now on eBay" (Oct 2026) -----------------------------------
// 13 purchases in 90 days averaged $21: most links went to sold listings,
// which are over. Live copies, on the card page and above sold results.
{
  const vm = require('vm');
  const grab = (name) => { const i = app.indexOf(`function ${name}(`); return app.slice(i, app.indexOf('\n}\n', i) + 3); };
  const ctx = { escHtml: (x) => String(x), epnUrl: (u) => u + '?campid=1', roundMoney: (n) => '$' + n, EBAY_TAG: '<span class="ebay-tag">View on eBay</span>' };
  vm.createContext(ctx);
  vm.runInContext(app.match(/const LIVE_STRIP_MAX = \d+;/)[0] + '\n' + grab('_liveStrip') + '\nthis.f = _liveStrip;', ctx);
  const L = (p, i) => ({ title: 'card ' + i, price: String(p), itemUrl: 'https://www.ebay.com/itm/' + i });
  const html = ctx.f([L(90, 1), L(40, 2), L(65, 3), L(0, 4), L(120, 5)], { total: 5, moreLabel: 'See all 5' });
  const prices = [...html.matchAll(/class="live-price">\$(\d+)/g)].map(m => +m[1]);
  check('live listings: the three cheapest priced copies, cheapest first', prices.join(',') === '40,65,90', prices.join(','));
  check('  ...each an affiliate link that says it is eBay', (html.match(/\?campid=1/g) || []).length === 3 && (html.match(/View on eBay/g) || []).length === 3);
  check('  ...with nothing to show, nothing at all', ctx.f([], {}) === '');
  const html2 = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  check('  ...on the card page and above sold results, each labelled for the eBay report',
    /id="ca-live"[^>]*data-epn="card-page-live"/.test(html2) && /box\.dataset\.epn = 'search-live'/.test(app)
    && /if \(isSold\) _searchLiveStrip\(query, seq\)/.test(app));
  check('  ...never a broadened search\'s other cards', /if \(data\.searchType === 'broadened'\) return;/.test(app));
}

// ---- hand-placed ad units on the landing pages (Oct 2026) ------------------
{
  const vm = require('vm');
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'build-landing-pages.js'), 'utf8');
  const grab = (name) => { const i = src.indexOf(`function ${name}(`); return src.slice(i, src.indexOf('\n}\n', i) + 3); };
  const ctx = { ADSENSE_CLIENT: 'ca-pub-3644779384068007', _adsStats: {} };
  vm.createContext(ctx);
  vm.runInContext(src.match(/const LANDING_AD_SLOT = [^\n]+/)[0].replace(/process\.env\.LANDING_AD_SLOT !== undefined \? process\.env\.LANDING_AD_SLOT : /, '')
    + '\n' + src.match(/const LANDING_AD_LONG = \d+;/)[0] + '\n' + src.match(/const LANDING_AD_LONG_CARDS = \d+;/)[0]
    + '\n' + src.match(/const _adUnit = \(\) => `[\s\S]*?`;/)[0] + '\n' + grab('withAdSlots') + '\nthis.f = withAdSlots;', ctx);
  const tag = '<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=x"></script>';
  const page = (body, ads = true) => `<head>${ads ? tag : ''}</head><body><p>intro</p>\n${body}\n    <section class="lp-related">x</section></body>`;
  const two = '    <section class="lp-subset"><ul><li>a</li></ul></section>\n    <section class="lp-subset"><ul><li>b</li></ul></section>';
  const out = ctx.f(page(two));
  const units = out.split('class="lp-ad"').length - 1;
  check('landing pages get the "Landing Page AD" unit before the checklist and after a long one',
    units === 2 && out.indexOf('lp-ad') < out.indexOf('lp-subset') && out.lastIndexOf('lp-ad') < out.indexOf('lp-related')
    && /data-ad-slot="4442737418"/.test(out));
  check('  ...one on a short page', ctx.f(page('    <section class="lp-subset"><ul><li>a</li></ul></section>')).split('class="lp-ad"').length - 1 === 1);
  check('  ...and none on a page without the AdSense tag (the noindexed ones)', ctx.f(page(two, false)) === page(two, false));
  check('  ...labelled as an ad, and hidden on ad-free devices whose requests are paused',
    /Advertisement<\/span>/.test(out) && /\.ch-adfree \.lp-ad\{display:none\}/.test(src)
    && /pauseAdRequests=1;document\.documentElement\.className\+=' ch-adfree'/.test(src));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall affiliate-link checks passed');
process.exit(failures ? 1 : 0);
