#!/usr/bin/env node
/**
 * build-landing-pages.js
 *
 * Generates static, crawlable SEO landing pages from the checklist JSON in
 * public/data/checklists/. Two page types, cross-linked for internal-link
 * equity:
 *
 *   1. Per-set pages   — full checklists, target "<year> <brand> football
 *                        checklist" searches.
 *   2. Per-player pages — a player's cards aggregated across every set, target
 *                        the high-intent "what's my <player> card worth"
 *                        searches. Only generated for players with enough cards
 *                        to make a substantive page (>= MIN_CARDS in >= MIN_SETS
 *                        sets) so we never ship thin/doorway pages.
 *
 * Every card/player click deep-links into the live tool via the existing
 * #prefill= handler, landing the visitor in a sold-price search.
 *
 * Output:
 *   public/sets/index.html                 — sets hub, grouped by year
 *   public/sets/<set-id>/index.html        — one page per set
 *   public/players/index.html              — players hub, A–Z
 *   public/players/<slug>/index.html       — one page per eligible player
 *   public/sets/landing.css                — shared lightweight stylesheet
 *   public/sitemap.xml                     — regenerated to include all pages
 *
 * Re-run any time the checklists change:  npm run build:pages
 */
const { isEarner, PAGES: EARNER_PAGES } = require('../search-earners.js');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
// The same normalisation the sales join uses. Deliberately shared rather than
// reimplemented: if the builder's idea of "the same name" drifts from the
// join's, the join starts dropping pages again and nothing says why.
const { norm: normName } = require(path.join(__dirname, '..', 'set-key.js'));
const { normKey: priceNorm, assignCardKeys } = require(path.join(__dirname, '..', 'price-block-core.js'));

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(PUBLIC_DIR, 'data');
const SITE = 'https://thecardhuddle.com';

// AdSense on the ~8,000 generated pages, off by default.
//
// The tag pulls in the ad auction, which costs LCP and — unless every slot
// has a reserved height — CLS, both of which feed page-experience ranking.
// These pages exist to rank, and Google is still forming its first
// assessment of them, so the trade is bad right now: a few dollars a month
// against the asset the whole build was for. Ownership verification doesn't
// need it either; public/ads.txt covers that.
//
// Set this to the pub id ('ca-pub-…') once the pages have traffic worth
// monetising, and reserve a fixed height on every slot when you do.
// ---- AdSense on the generated pages ---------------------------------------
//
// This was null, which put the ad tag on the app shell and nowhere else. The
// shell renders 207 visible words — a search box and a row of tabs — because
// the checklist, market and inventory panels are display:none until a tab is
// clicked, and their data is fetched on demand rather than served in the HTML.
// Clicking "Checklists" takes the page to 2,128 visible words without changing
// the URL, so none of it is a page anything can crawl or index. The generated
// pages below are where the substance actually has an address.
//
// NOT on every page, though. The build emits roughly 8,200 of these from one
// template, and a thin templated page carrying ads is what Google's policies
// call scaled content.
//
// The rule is the one this file already makes: a page carries ads only if it
// is INDEXABLE. The thin-content thresholds below already decide which pages
// are substantial enough to put in front of Google, and that comment block
// reaches this conclusion on its own — "a monetised site made mostly of thin
// generated pages is a review risk". Reusing that judgement rather than adding
// a second one means the two can never disagree, and never monetises a page we
// have told Google not to index.
//
// Set ADSENSE_CLIENT='' to turn the tag off everywhere again.
// The site's own accounts, and later ad-free subscribers, see no ads (owner,
// Oct 2026): the app sets chAdFree on such a device, and this pauses AdSense's
// ad requests before its script loads. Google's own switch, so nothing is
// requested and nothing is hidden, which its policies forbid.
// It also marks the page, so the boxes the in-content units sit in (below)
// are not left on screen as empty "Advertisement" labels.
// Ads wait for a person (Nov 2026 bot waves): AdSense's pause switch holds ad
// requests until the first real tap, touch, key, wheel turn or mouse move.
const AD_GATE = `<script data-adgate>(function(){try{if(localStorage.getItem('chAdFree')==='1')return}catch(e){}var w=window,d=document,K='0x4AAAAAAGC2OD174V7F2qj1';(w.adsbygoogle=w.adsbygoogle||[]).pauseAdRequests=1;var ON=['pointerdown','touchstart','keydown','wheel'],done=false,human=false,ok=false,open='',bad=false,told=false,wait=0;function tell(r){if(told)return;told=true;try{var b=JSON.stringify({r:r});if(!(navigator.sendBeacon&&navigator.sendBeacon('/api/growth/ads',new Blob([b],{type:'application/json'}))))fetch('/api/growth/ads',{method:'POST',headers:{'Content-Type':'application/json'},body:b,keepalive:true}).catch(function(){})}catch(x){}}function go(e){if(e&&e.isTrusted===false)return;human=true;ON.forEach(function(t){w.removeEventListener(t,go,true)});if(!wait)wait=setTimeout(function(){if(ok||done)return;if(bad){tell('bot');return}open='timeout';load()},6000);load()}function load(){if(done||!human||!(ok||open))return;try{if(localStorage.getItem('chAdFree')==='1')return}catch(x){}done=true;clearTimeout(wait);tell(ok?'ok':'open-'+open);(w.adsbygoogle=w.adsbygoogle||[]).pauseAdRequests=0;var a=d.querySelector('script[data-ad-src]');if(a&&!a.getAttribute('data-loaded')){a.setAttribute('data-loaded','1');var s=d.createElement('script');s.async=true;s.crossOrigin='anonymous';s.src=a.getAttribute('data-ad-src');d.head.appendChild(s)}}ON.forEach(function(t){w.addEventListener(t,go,{capture:true,passive:true})});w.chTsGo=function(){try{var b=d.createElement('div');b.style.cssText='position:absolute;width:0;height:0;overflow:hidden';d.body.appendChild(b);w.turnstile.render(b,{sitekey:K,callback:function(){ok=true;load()},'error-callback':function(c){c=String(c||'');if(/^600/.test(c))bad=true;else{open='error';load()}return true}})}catch(x){open='error';load()}};function ts(){var s=d.createElement('script');s.async=true;s.onerror=function(){open='noscript';load()};s.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=chTsGo';d.head.appendChild(s)}if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',ts);else ts()})();</script>`;
const AD_FREE_GUARD = AD_GATE + `<script data-adfree>try{if(localStorage.getItem('chAdFree')==='1'){(window.adsbygoogle=window.adsbygoogle||[]).pauseAdRequests=1;document.documentElement.className+=' ch-adfree'}}catch(e){}</script>`;
const ADSENSE_CLIENT = process.env.ADSENSE_CLIENT !== undefined
  ? process.env.ADSENSE_CLIENT
  : 'ca-pub-3644779384068007';

const _adsStats = { withAds: 0, withoutAds: 0 };

// ---- Hand-placed ad units (owner, Oct 2026) ----
// Auto ads alone placed whatever Google chose, and on most of these pages
// that was little or nothing. One display unit ("Landing Page AD") goes
// after the page's opening, before the checklist, and on a long page a
// second goes after the checklist, before the links to other pages. Only on
// pages that already carry the AdSense tag (indexable, monetised: see
// adsenseTag), never between a card and its price, and labelled, so no ad
// reads as part of the checklist.
const LANDING_AD_SLOT = process.env.LANDING_AD_SLOT !== undefined ? process.env.LANDING_AD_SLOT : '4442737418';
const LANDING_AD_LONG = 2;         // checklist sections before a page earns a second unit
const LANDING_AD_LONG_CARDS = 40;  // or cards on a single-list page
const _adUnit = () => `    <div class="lp-ad"><span class="lp-ad-label">Advertisement</span>
      <ins class="adsbygoogle" style="display:block" data-ad-client="${ADSENSE_CLIENT}" data-ad-slot="${LANDING_AD_SLOT}" data-ad-format="auto" data-full-width-responsive="true"></ins>
      <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>
    </div>
`;
function withAdSlots(html) {
  if (!LANDING_AD_SLOT || !ADSENSE_CLIENT || !html.includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js')) return html;
  // The checklist: its sections, or on an insert's own page its card list,
  // or on a hub its list of sets.
  const content = /[ ]*<section class="lp-(?:subset|year)"|[ ]*<ul class="lp-(?:cards|set-list)"/g;
  const sections = html.match(content) || [];
  if (!sections.length) return html;
  // Before the first of it.
  const first = html.search(content);
  let out = html.slice(0, first) + _adUnit() + html.slice(first);
  // After it, before the related links, when there is enough of it: two
  // sections, or one list of LANDING_AD_LONG_CARDS cards.
  const cards = (html.match(/<li/g) || []).length;
  if (sections.length >= LANDING_AD_LONG || cards >= LANDING_AD_LONG_CARDS) {
    const rel = out.indexOf('    <section class="lp-related">');
    if (rel > 0) out = out.slice(0, rel) + _adUnit() + out.slice(rel);
  }
  _adsStats.units = (_adsStats.units || 0) + (out.split('class="lp-ad"').length - 1);
  return out;
}

const adsenseTag = (noindex) => {
  const on = !!ADSENSE_CLIENT && !noindex && S.ads;
  if (on) _adsStats.withAds++; else _adsStats.withoutAds++;
  return on
    ? `  ${AD_FREE_GUARD}\n  <script async data-ad-src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}" crossorigin="anonymous"></script>\n`
    : '';
};
const TODAY = new Date().toISOString().slice(0, 10);

// ---- Sitemap <lastmod> -----------------------------------------------------
// Every URL used to claim it changed today, on every deploy. That is both
// untrue and a signal search engines discount, so each page now inherits the
// date of the last commit that actually touched the checklist behind it.
//
// One `git log` pass over the checklist directory, newest commit first: the
// first time a file appears is its most recent change. Needs full history —
// see fetch-depth in .github/workflows/deploy.yml. Falls back to file mtime,
// then to today, so a shallow clone or a missing git still builds.
function checklistCommitDates(rel = 'public/data/checklists/') {
  const dates = new Map(); // basename -> YYYY-MM-DD
  try {
    const out = execFileSync(
      'git', ['log', '--name-only', '--format=%cI', '--', rel],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
    );
    let current = null;
    for (const line of out.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      if (/^\d{4}-\d{2}-\d{2}T/.test(t)) { current = t.slice(0, 10); continue; }
      if (!current) continue;
      const base = path.basename(t);
      if (!dates.has(base)) dates.set(base, current); // first hit = newest
    }
  } catch (e) {
    console.warn('  ! git history unavailable, falling back to file mtimes:', e.message);
  }
  return dates;
}

function fileLastmod(fileName) {
  if (!fileName) return TODAY;
  const fromGit = S.commitDates.get(fileName);
  if (fromGit) return fromGit;
  try {
    return fs.statSync(path.join(S.dir, fileName)).mtime.toISOString().slice(0, 10);
  } catch { return TODAY; }
}

// The last time the player page itself was rebuilt differently, not its
// checklists. A page's lastmod follows its checklists' commit dates, so a
// change to how every player page is put together moved none of them: the
// Dec 4, 2026 fixes (current years listed, not only the rookie year; sold
// prices; the player Q&A) left most player pages telling Google they last
// changed in September, so it had no reason to come back. Move this date
// forward whenever a change alters what every player page shows.
const PLAYER_PAGE_REBUILT = '2026-12-23';

// Newest of a set of dates, for pages that aggregate several checklists.
function newestDate(dates) {
  let best = null;
  for (const d of dates) if (d && (!best || d > best)) best = d;
  return best || TODAY;
}

// The 32 current NFL franchises (clean, high-volume team values). Relocated /
// renamed franchises are merged into their current name so e.g. "Oakland
// Raiders" cards roll up under the Raiders page. College / one-off team values
// are intentionally ignored — only these get pages.
const NFL_TEAMS = [
  'Arizona Cardinals', 'Atlanta Falcons', 'Baltimore Ravens', 'Buffalo Bills',
  'Carolina Panthers', 'Chicago Bears', 'Cincinnati Bengals', 'Cleveland Browns',
  'Dallas Cowboys', 'Denver Broncos', 'Detroit Lions', 'Green Bay Packers',
  'Houston Texans', 'Indianapolis Colts', 'Jacksonville Jaguars', 'Kansas City Chiefs',
  'Las Vegas Raiders', 'Los Angeles Chargers', 'Los Angeles Rams', 'Miami Dolphins',
  'Minnesota Vikings', 'New England Patriots', 'New Orleans Saints', 'New York Giants',
  'New York Jets', 'Philadelphia Eagles', 'Pittsburgh Steelers', 'San Francisco 49ers',
  'Seattle Seahawks', 'Tampa Bay Buccaneers', 'Tennessee Titans', 'Washington Commanders',
];
const TEAM_ALIASES = {
  'Oakland Raiders': 'Las Vegas Raiders', 'Los Angeles Raiders': 'Las Vegas Raiders',
  'San Diego Chargers': 'Los Angeles Chargers', 'St. Louis Rams': 'Los Angeles Rams',
  'St Louis Rams': 'Los Angeles Rams',
  'Washington Football Team': 'Washington Commanders', 'Washington Redskins': 'Washington Commanders',
  'Houston Oilers': 'Tennessee Titans', 'Tennessee Oilers': 'Tennessee Titans',
};
function canonicalTeam(t) {
  const name = S.cleanTeam((t || '').trim());
  if (S.teamSet.has(name)) return name;
  if (S.aliases[name]) return S.aliases[name];
  return null; // college / unknown — no page
}

// The 30 NBA franchises. Relocated ones roll up under today's name, as the
// football teams do ("Seattle SuperSonics" cards on the Thunder page).
const NBA_TEAMS = [
  'Atlanta Hawks', 'Boston Celtics', 'Brooklyn Nets', 'Charlotte Hornets', 'Chicago Bulls',
  'Cleveland Cavaliers', 'Dallas Mavericks', 'Denver Nuggets', 'Detroit Pistons', 'Golden State Warriors',
  'Houston Rockets', 'Indiana Pacers', 'Los Angeles Clippers', 'Los Angeles Lakers', 'Memphis Grizzlies',
  'Miami Heat', 'Milwaukee Bucks', 'Minnesota Timberwolves', 'New Orleans Pelicans', 'New York Knicks',
  'Oklahoma City Thunder', 'Orlando Magic', 'Philadelphia 76ers', 'Phoenix Suns', 'Portland Trail Blazers',
  'Sacramento Kings', 'San Antonio Spurs', 'Toronto Raptors', 'Utah Jazz', 'Washington Wizards',
];
const NBA_ALIASES = {
  'Seattle SuperSonics': 'Oklahoma City Thunder', 'Seattle Supersonics': 'Oklahoma City Thunder',
  'New Jersey Nets': 'Brooklyn Nets', 'Charlotte Bobcats': 'Charlotte Hornets', 'New Orleans Hornets': 'New Orleans Pelicans',
  'Vancouver Grizzlies': 'Memphis Grizzlies', 'LA Clippers': 'Los Angeles Clippers', 'San Diego Clippers': 'Los Angeles Clippers',
  'Washington Bullets': 'Washington Wizards', 'Kansas City Kings': 'Sacramento Kings', 'New Orleans Jazz': 'Utah Jazz',
};
// The 30 MLB franchises, under today's names ("Cleveland Indians" cards on the
// Guardians page, the Expos on the Nationals', Oakland's on the Athletics').
const MLB_TEAMS = [
  'Arizona Diamondbacks', 'Athletics', 'Atlanta Braves', 'Baltimore Orioles', 'Boston Red Sox',
  'Chicago Cubs', 'Chicago White Sox', 'Cincinnati Reds', 'Cleveland Guardians', 'Colorado Rockies',
  'Detroit Tigers', 'Houston Astros', 'Kansas City Royals', 'Los Angeles Angels', 'Los Angeles Dodgers',
  'Miami Marlins', 'Milwaukee Brewers', 'Minnesota Twins', 'New York Mets', 'New York Yankees',
  'Philadelphia Phillies', 'Pittsburgh Pirates', 'San Diego Padres', 'San Francisco Giants', 'Seattle Mariners',
  'St. Louis Cardinals', 'Tampa Bay Rays', 'Texas Rangers', 'Toronto Blue Jays', 'Washington Nationals',
];
const MLB_ALIASES = {
  'Oakland Athletics': 'Athletics', "Oakland A's": 'Athletics', 'Oakland A’s': 'Athletics', 'Philadelphia Athletics': 'Athletics',
  'Kansas City Athletics': 'Athletics', 'Cleveland Indians': 'Cleveland Guardians', 'Brooklyn Dodgers': 'Los Angeles Dodgers',
  'New York Giants': 'San Francisco Giants', 'Montreal Expos': 'Washington Nationals', 'Montréal Expos': 'Washington Nationals',
  'California Angels': 'Los Angeles Angels', 'Anaheim Angels': 'Los Angeles Angels', 'Angels': 'Los Angeles Angels',
  'Los Angeles Angels of Anaheim': 'Los Angeles Angels', 'Milwaukee Braves': 'Atlanta Braves', 'Boston Braves': 'Atlanta Braves',
  'Florida Marlins': 'Miami Marlins', 'Tampa Bay Devil Rays': 'Tampa Bay Rays', 'St. Louis Browns': 'Baltimore Orioles',
  'Seattle Pilots': 'Milwaukee Brewers', 'Houston Colt .45s': 'Houston Astros', 'St Louis Cardinals': 'St. Louis Cardinals',
};

// One pass per sport. Football is the site as it always was: its pages at
// /sets/, /players/, /teams/, with the sold-price blocks the Worker fills in,
// and the only sport whose pages carry ads (the ad rule is "indexable AND
// priced", and only football has our sales data behind it). Basketball and
// baseball get the same pages under /basketball/ and /baseball/, built from
// their own checklist folders, with each card linking into the live search.
const yy = (y) => String((Number(y) + 1) % 100).padStart(2, '0');
const SPORT_CONFIGS = [
  { id: 'football', base: '', Word: 'Football', word: 'football', league: 'NFL', emoji: '&#127944;',
    folder: 'checklists', teams: NFL_TEAMS, aliases: TEAM_ALIASES, prices: true, ads: true,
    brandsLine: 'Panini Prizm, Select, Mosaic, Optic, Donruss and more', cleanTeam: (t) => t, yearLabel: (y) => String(y) },
  { id: 'basketball', base: '/basketball', Word: 'Basketball', word: 'basketball', league: 'NBA', emoji: '&#127936;',
    folder: 'checklists-basketball', teams: NBA_TEAMS, aliases: NBA_ALIASES, prices: false, ads: false,
    brandsLine: 'Panini Prizm, Select, Donruss Optic, Topps Chrome and more',
    cleanTeam: (t) => t.replace(/[®™*]+/g, '').replace(/\s+(RC|SP|SSP)\b.*$/, '').trim(),
    // Basketball products run by season: its 2023 products are the 2023-24 season.
    yearLabel: (y) => /^\d{4}$/.test(String(y)) ? `${y}-${yy(y)}` : String(y) },
  { id: 'baseball', base: '/baseball', Word: 'Baseball', word: 'baseball', league: 'MLB', emoji: '&#9918;',
    folder: 'checklists-baseball', teams: MLB_TEAMS, aliases: MLB_ALIASES, prices: false, ads: false,
    brandsLine: 'Topps Series 1, Topps Chrome, Bowman Chrome, Allen & Ginter and more',
    cleanTeam: (t) => t.replace(/[®™*]+/g, '').replace(/\s+(RC|SP|SSP)\b.*$/, '').trim(),
    yearLabel: (y) => String(y) },
].map(c => ({
  ...c,
  dir: path.join(DATA_DIR, c.folder),
  teamSet: new Set(c.teams),
  wordRe: new RegExp(`\\s+${c.Word}$`, 'i'),
  setsDir: path.join(PUBLIC_DIR, c.base.slice(1), 'sets'),
  playersDir: path.join(PUBLIC_DIR, c.base.slice(1), 'players'),
  teamsDir: path.join(PUBLIC_DIR, c.base.slice(1), 'teams'),
}));
// The sport being built. Every page function reads it.
let S = SPORT_CONFIGS[0];

// Bound page weight: render at most this many cards per page; the rest are
// reachable via the "search all in the app" CTA.
const CARD_CAP = 1000;          // set pages
const PLAYER_CARD_CAP = 340;    // player pages
const PLAYER_NEWEST_SHARE = 140; // of those, the newest year's first claim (what's searched)
const PLAYER_ROOKIE_SHARE = 80;  // the rookie year's
const PLAYER_YEAR_SHARE = 40;    // and each other year's, newest first
const PARALLEL_CAP = 40;
const JSONLD_ITEM_CAP = 50;

// Quality gate for player pages — keeps thin one-card players out.
const MIN_CARDS = 5;
const MIN_SETS = 2;

// A set inside a product earns its own page once it is substantial enough to
// stand alone. Below this it says little the product page doesn't already,
// and a few dozen near-empty pages are worth less than none.
const MIN_SUBSET_CARDS = 25;

// Thin-content thresholds. Pages below these still get built and stay linked —
// they are useful to someone who navigates to them — but they carry
// "noindex, follow" and are left out of the sitemap. The point is to keep the
// indexed set substantial: a page listing six cards from a template is exactly
// the shape Google's scaled-content policy targets, and a few thousand of them
// drag down the pages that do deserve to rank. "follow" keeps their internal
// links flowing PageRank to the pages that stay indexed.
// Raising these de-indexes more; lowering them re-indexes. Build output prints
// the counts so the effect is visible before deploying.
// Raised from 10/30/50, which indexed 7,347 pages against roughly 1,000 that
// earn any impressions at all — about 0.016 clicks per page per day. That ratio
// is the shape the scaled-content policy describes, and it matters more for
// AdSense than for rankings: a monetised site made mostly of thin generated
// pages is a review risk, not merely a slow earner.
//
// Set pages were 65% of the index on their own (4,283 of them) and are where
// almost all of the cut lands. Measured against the checklists:
//
//   sets    >=30: 4,283    >=60: 1,021    >=100: 563    >=200: 165
//   players >=10: 2,659    >=25: 1,802    >=50: 1,227   >=100: 766
//   products >=50:  360   — already sound, left alone
//
// 100/50 lands near 2,200 indexed, roughly double the pages known to earn
// impressions, so it keeps the earners with headroom rather than cutting to
// the bone. Card count is only a proxy for quality; the precise version of
// this prunes on Search Console impressions instead, and is worth doing once
// there is an export to work from.
const INDEX_MIN_PLAYER_CARDS = 50;
const INDEX_MIN_SUBSET_CARDS = 100;
const INDEX_MIN_PRODUCT_CARDS = 50;

// The whole generated site is capped at PAGE_CAP pages (owner, Oct 2026).
//
// It had grown to 66,000: every player with ten cards, every product, every
// insert set, for three sports, of which Google was told to index fewer than
// one in ten. Pages nobody can find and the site itself hides are only cost
// (build time, upload, a thin-site look to an ad network's reviewer), so a page
// is now built only if it earns its place. What does not make the cut is not
// written at all: its address answers 404 (worker.js, data/built-pages.json)
// and no other page links to it (pruneLinks).
//
// Football, in this order until the cap:
//   hubs, year hubs, team pages     always
//   pages Google sends clicks to    search-earners.js, by clicks
//   pages with real price data      the cron's price map, read in CI before the
//                                   build (PRICED_KEYS_FILE), by sales; these
//                                   carry the ads
//   the strongest of the rest       card count against the floor for its kind
// Insert-set (subset) pages only when Google already sends them clicks: the
// Worker keeps the rest out of search (prunedPath).
//
// Basketball and baseball (owner, Oct 2026: keep a few hundred): their
// OTHER_SPORT_PLAYERS biggest players each, and their players hub. Still kept
// out of search by the Worker while those sports are in testing.
//
// Every football page built is open to search; isIndexed() is that set. Google
// alone is offered fewer: worker.js heldFromGoogle, google-pages.js (Jan 2027).
const PAGE_CAP = 4000;
const OTHER_SPORT_PLAYERS = 150;
const INDEX_FLOOR = { product: INDEX_MIN_PRODUCT_CARDS, subset: INDEX_MIN_SUBSET_CARDS, player: INDEX_MIN_PLAYER_CARDS };
let INDEXED = new Set();   // `${sport}:${kind}:${key}`, filled by planIndex()
let BUILT = new Set();     // URL paths, filled by planIndex()
let PLANNED = new Set();   // every generated URL path the plan considered, built or not
const isIndexed = (kind, key) => INDEXED.has(`${S.id}:${kind}:${key}`);
const isBuilt = (urlPath) => BUILT.has(urlPath);

// The price map's keys and sale counts, when CI fetched it (see deploy.yml).
// Missing or unreadable means the plan falls back to card counts alone.
function loadPricedKeys() {
  const f = process.env.PRICED_KEYS_FILE || path.join(__dirname, '..', '.cache', 'priced-keys.json');
  try {
    const d = JSON.parse(fs.readFileSync(f, 'utf8'));
    const pages = (d && d.pages) || {};
    return new Map(Object.entries(pages).map(([k, v]) => [k, Number((v && v.sales) || 1)]));
  } catch (_) { return new Map(); }
}

function planIndex(sports) {
  const priced = loadPricedKeys();
  INDEXED = new Set(); BUILT = new Set(); PLANNED = new Set();
  const cands = [];
  for (const { cfg, ctx } of sports) {
    const b = cfg.base || '';
    if (cfg.id !== 'football') {
      BUILT.add(`${b}/players/`);
      const top = [...ctx.eligible].sort((x, y) => y.cards.length - x.cards.length || (x.name < y.name ? -1 : 1)).slice(0, OTHER_SPORT_PLAYERS);
      for (const p of top) BUILT.add(`${b}/players/${p.slug}/`);
      for (const p of ctx.eligible) PLANNED.add(`${b}/players/${p.slug}/`);
      for (const cl of ctx.checklists) {
        PLANNED.add(`${b}/sets/${cl.id}/`);
        for (const sub of (ctx.subsetIndex.get(cl.id) || [])) PLANNED.add(`${b}/sets/${cl.id}/${sub.slug}/`);
      }
      continue;
    }
    for (const h of ['/sets/', '/players/', '/teams/']) BUILT.add(h);
    for (const y of ctx.years) BUILT.add(`/sets/${y}/`);
    for (const t of ctx.teams) BUILT.add(`/teams/${t.slug}/`);
    if (ctx.rookieYears.length) for (const u of ['', ...ctx.rookieYears.map(y => `${y}/`)]) BUILT.add(`/rookies/${u}`);
    const add = (kind, key, cards, urlPath, priceKey) => {
      PLANNED.add(urlPath);
      const clicks = isEarner(urlPath) ? ((EARNER_PAGES[urlPath] || [1])[0] || 1) : 0;
      const sales = priced.get(priceKey) || 0;
      if (kind === 'subset' && !clicks) return;
      if (!clicks && !sales && cards < INDEX_FLOOR[kind]) return;
      const score = clicks ? 3e6 + clicks : sales ? 2e6 + sales : cards / INDEX_FLOOR[kind];
      cands.push({ id: `${cfg.id}:${kind}:${key}`, kind, path: urlPath, score });
    };
    for (const cl of ctx.checklists) {
      add('product', cl.id, cl.cardCount, `/sets/${cl.id}/`, `set:${cl.id}`);
      for (const sub of (ctx.subsetIndex.get(cl.id) || [])) {
        add('subset', `${cl.id}/${sub.slug}`, (sub.set.cards || []).length, `/sets/${cl.id}/${sub.slug}/`, `subset:${cl.id}/${sub.slug}`);
      }
    }
    for (const p of ctx.eligible) add('player', p.slug, p.cards.length, `/players/${p.slug}/`, `player:${p.slug}`);
  }
  // Stable order for equal scores, so a rebuild picks the same pages.
  cands.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const room = Math.max(0, PAGE_CAP - BUILT.size);
  const picked = cands.slice(0, room);
  const tally = {};
  for (const c of picked) { BUILT.add(c.path); INDEXED.add(c.id); tally[c.kind] = (tally[c.kind] || 0) + 1; }
  const by = (lo) => picked.filter(c => c.score >= lo && c.score < lo * 1.5).length;
  console.log(`page plan: ${BUILT.size} of ${PAGE_CAP} pages — ${BUILT.size - picked.length} hubs, teams and other-sport players, `
    + `${picked.length} of ${cands.length} football candidates (${by(3e6)} with Google clicks, ${by(2e6)} priced${priced.size ? '' : ' — no price map, card counts only'})`);
  console.log('  ' + Object.entries(tally).map(([k, n]) => `${k}: ${n}`).join(', '));
}

// Links to generated pages that were not built come out: a list item that is
// only such a link goes, an inline one becomes plain text, and a list left
// empty goes with its heading. The patterns never cross a closing tag, so one
// item cannot swallow the next.
const GENERATED_PATH = /^(?:\/(?:basketball|baseball))?\/(?:sets|players|teams)\/(?:[^"?#]*\/)?$/;
const deadLink = (href) => GENERATED_PATH.test(href) && !BUILT.has(href);
function pruneLinks(html) {
  return html
    .replace(/[ \t]*<li>\s*<a\b[^>]*?\bhref="([^"]+)"[^>]*>((?:(?!<\/a>)[\s\S])*)<\/a>\s*<\/li>\n?/g, (m, href) => (deadLink(href) ? '' : m))
    .replace(/<a\b[^>]*?\bhref="([^"]+)"[^>]*>((?:(?!<\/a>)[\s\S])*)<\/a>/g, (m, href, inner) => (deadLink(href) ? `<span>${inner}</span>` : m))
    .replace(/(?:[ \t]*<h[23][^>]*>(?:(?!<\/h[23]>)[\s\S])*<\/h[23]>\s*)?[ \t]*<ul[^>]*>\s*<\/ul>\n?/g, '')
    .replace(/[ \t]*<p class="lp-cta-row">\s*(?:<span>(?:(?!<\/span>)[\s\S])*<\/span>\s*)+<\/p>\n?/g, '');
}

// ---- Small helpers --------------------------------------------------------
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function jsonText(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
// The search goes after a #, not a ? (Dec 2026). As /?prefill= each link was a
// separate address serving the home page: 246,000 of them across the site, and
// Google spent its October crawl on copies (18,800 "alternate page with proper
// canonical") instead of the pages here. What follows a # is not an address to
// a crawler, so every one of these is now just the home page.
function prefillHref(q) { return '/#prefill=' + encodeURIComponent(jsonText(q)); }
// Where the Worker injects the sold-price block.
//
// An empty element with the page's own key on it, and nothing else. The prices
// cannot be baked in here: this file runs at build time and the numbers change
// daily, so a static price would be stale the day after a deploy and there
// would be no way to tell by looking.
//
// It is empty rather than a placeholder with dashes in it. If the injection
// never happens — no KV value, a cold isolate that failed to load it, a page
// with too few sales — the reader sees the page exactly as it is today rather
// than an empty table that reads as broken.
// The key that ties a checklist card to a sold row.
//
// It has to be built identically on both sides — here from a checklist entry,
// and in server.js from the sales columns — or every lookup misses and the
// subset pages silently stay empty. normName() is the shared normaliser the
// sales join already uses.
function cardMemberKey(c) {
  return normName(c && c.player) + '|' + normName(c && c.number);
}

// The key the Worker prices a checklist card by (Dec 2026): data-ck on its
// <li>, matched against the daily build's card list for the page. A set's card
// is player|number across the whole product; a player's card is
// product|number, then the card's kind (autograph, memorabilia, Optic
// Preview...; assignCardKeys). Two cards still sharing a key get none: a sale
// cannot say which of the two it was.
const _productCardKeys = new WeakMap();
function productCardKeys(cl) {
  let m = _productCardKeys.get(cl);
  if (m) return m;
  m = new Map();
  const cards = [], entries = [];
  for (const st of cl.sets || []) for (const c of (st.cards || [])) {
    if (!c.player || c.number == null || c.number === '') continue;
    cards.push(c);
    entries.push({ base: `${priceNorm(c.player)}|${priceNorm(c.number)}`, product: cl.name, section: st.name });
  }
  const keys = assignCardKeys(entries);
  cards.forEach((c, i) => { if (keys[i]) m.set(c, keys[i]); });
  _productCardKeys.set(cl, m);
  return m;
}
function setCardAttr(cl, c) {
  const k = productCardKeys(cl).get(c);
  return k ? ` data-ck="${esc(k)}"` : '';
}

function priceSlot(kind, id) {
  // Only football has sold data behind its pages for the Worker to put here.
  if (!S.prices) return '';
  return `    <div class="lp-price-slot" data-price-key="${esc(kind)}:${esc(id)}"></div>`;
}

function slugify(s) {
  return String(s).toLowerCase()
    .replace(/['’.]/g, '')          // drop apostrophes & periods (A.J. -> aj)
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')    // everything else -> hyphen
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}

// ---- Load + index ---------------------------------------------------------
function loadChecklists() {
  const files = fs.readdirSync(S.dir).filter(f => f.endsWith('.json') && f !== 'index.json');
  const list = [];
  for (const f of files) {
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(S.dir, f), 'utf8')); }
    catch (e) { console.warn('  ! skip (bad JSON):', f, e.message); continue; }
    const sets = Array.isArray(j.sets) ? j.sets : [];
    const cardCount = sets.reduce((n, s) => n + (Array.isArray(s.cards) ? s.cards.length : 0), 0);
    if (!j.id || cardCount === 0) continue;
    const parallelCount = sets.reduce((n, s) => n + (Array.isArray(s.parallels) ? s.parallels.length : 0), 0);
    list.push({
      file: f,
      id: j.id,
      name: j.name || ([j.year, j.brand].filter(Boolean).join(' ') + ' ' + S.Word),
      year: Number.isFinite(j.year) ? j.year : null,
      brand: j.brand || '',
      sets, cardCount, parallelCount,
    });
  }
  list.sort((a, b) => (b.year || 0) - (a.year || 0) || a.name.localeCompare(b.name));
  return list;
}

// A team as the checklist wrote it, without the print run some rows carry
// ("Denver Broncos /300" is the Broncos).
function cleanTeam(t) { return String(t || '').replace(/\s*\/\s*\d.*$/, '').replace(/\s+/g, ' ').trim(); }
const fmtN = (n) => Number(n).toLocaleString('en-US');
// Teams by how many of the player's cards name them, with a short form
// dropped when the full name is also there ("Oregon" beside "Oregon Ducks").
function topTeams(p, n) {
  // Only names that read as a team (letters, spaces, . ' &), seen on a few
  // cards: some rows carry card codes stuck to the team ("OregonSS-").
  // And at least 2% of the player's team-labelled cards: a handful of rows
  // label Mahomes or Brady "Washington Commanders", which neither played for.
  const total = [...(p.teamCounts || new Map()).values()].reduce((a, b) => a + b, 0);
  const all = [...(p.teamCounts || new Map()).entries()]
    .filter(([t, c]) => c >= 3 && c >= total * 0.02 && /^[A-Za-z][A-Za-z.'& ]*[A-Za-z.]$/.test(t))
    .sort((a, b) => b[1] - a[1]);
  const kept = [];
  for (const [t] of all) {
    const lt = t.toLowerCase();
    if (kept.some(k => { const lk = k.toLowerCase(); return lk.startsWith(lt + ' ') || lt.startsWith(lk + ' '); })) continue;
    kept.push(t);
  }
  return kept.slice(0, n);
}
const plural = (n, one, many) => `${fmtN(n)} ${n === 1 ? one : (many || one + 's')}`;
// The facts that make each page its own (Oct 2026): what a collector would
// want to know about this player's cards, from the checklists, in plain words.
function playerFacts(p, rookieYear) {
  const cards = p.cards;
  const count = (f) => cards.filter(f).length;
  const autos = count(c => c.category === 'autograph'), mem = count(c => c.category === 'memorabilia');
  const inserts = count(c => c.category === 'insert');
  const parallels = cards.reduce((n, c) => n + (c.parallels || 0), 0);
  const numbered = cards.reduce((n, c) => n + (c.numbered || 0), 0) + count(c => c.printRun);
  const oneOfOne = cards.reduce((n, c) => n + (c.oneOfOne || 0), 0) + count(c => c.printRun === 1);
  const rookieCards = rookieYear ? count(c => c.year === rookieYear && !collegeTeam(c)) : 0;
  const brands = new Map();
  for (const c of cards) if (c.brand) brands.set(c.brand, (brands.get(c.brand) || 0) + 1);
  const topBrands = [...brands.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([b]) => b);
  const teams = topTeams(p, 3);
  const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  const out = [];
  if (rookieYear && rookieCards) out.push(`${p.name}'s rookie cards are from ${S.yearLabel(rookieYear)}, with ${plural(rookieCards, 'card')} that year.`);
  const kinds = [autos && plural(autos, 'autograph'), mem && plural(mem, 'memorabilia card'), inserts && plural(inserts, 'insert')].filter(Boolean);
  if (kinds.length) out.push(`The checklists hold ${list(kinds)} for him${parallels ? `, and ${fmtN(parallels)} parallel versions in all` : ''}${numbered ? `, ${fmtN(numbered)} of them serial-numbered` : ''}${oneOfOne ? ` (${plural(oneOfOne, 'one-of-one')})` : ''}.`);
  if (topBrands.length) out.push(`Most of his cards come from ${list(topBrands)}${teams.length ? `, and he appears for the ${list(teams)}` : ''}.`);
  return out.join(' ');
}
// Questions collectors search, answered from this player's own checklist
// (owner, Dec 2026). The templated FAQ came off in October because every page
// said the same four things with the name swapped in, which AdSense counts as
// scaled content. These answers are the player's actual cards: his rookie
// cards by set and number, his newest releases and inserts, his rarest
// parallels. A question with nothing specific to say is left out, so no page
// carries a filler answer. Search Console (Aug vs Nov 2026) showed these are
// the searches the player pages lost: "jaxson dart rookie card value",
// "bo nix all kings", "aaron rodgers rarest card".
// The products collectors know best first, so an answer names Prizm and
// Optic before a box-set variation.
const QA_PRODUCTS = ['prizm', 'donruss optic', 'topps chrome', 'topps flagship', 'select', 'mosaic', 'donruss',
  'contenders', 'national treasures', 'flawless', 'immaculate', 'phoenix', 'absolute', 'spectra', 'origins', 'certified',
  'prestige', 'score', 'topps', 'bowman chrome', 'bowman'];
const qaRank = (c) => { const n = c.setName.toLowerCase(); const i = QA_PRODUCTS.findIndex(w => n.includes(w)); return i < 0 ? 99 : i; };
// Parallels and box variations some checklists file as their own subsets.
const QA_NOT_A_CARD = /\(|^base - |aspirations|status|parallel|variation|premium|box set|factory set|\bdeca\b|wave|stat line|jersey number|\bba panini\b/i;
// College and draft products come before a player's NFL rookie cards.
const QA_COLLEGE = /university|collegiate|college|draft picks|\bbowman u\b|\bonit\b|nil\b/i;
// A college card names a college team (or comes from a college product); a
// card for an NFL team is a pro card whatever the product is called.
const qaCollege = (c) => (c.team ? !canonicalTeam(c.team) : false) || QA_COLLEGE.test(c.setName) || /prospect/i.test(c.subset || '');
const possessive = (name) => esc(name) + (/s$/i.test(name) ? "'" : "'s");
function cardRef(c) {
  const num = c.number != null && c.number !== '' ? ` #${c.number}` : '';
  const sub = c.subset && !/^base( set)?$/i.test(c.subset) ? ` ${c.subset}` : '';
  return `${c.setName.replace(/ (Football|Basketball|Baseball)$/i, '')}${sub}${num}`;
}
// Flagship sets first, then their box-set and premium versions.
const SET_VERSION = /\b(deca|premium|sapphire|factory set|box( set)?|countdown|advent)\b/i;
const bySetFame = (a, b) => (SET_VERSION.test(a.setName) - SET_VERSION.test(b.setName)) || qaRank(a) - qaRank(b) || a.setName.localeCompare(b.setName);
// A player's base rookie cards that year, the best-known products first.
function rookieBaseCards(p, year) {
  const seen = new Set();
  return p.cards.filter(c => c.year === year && !qaCollege(c)
      && (c.category === 'base' || /^(base( set)?|rookies?|rookie ticket|rated rookies?)$/i.test(c.subset || ''))
      && c.number != null && !QA_NOT_A_CARD.test(c.subset || ''))
    .filter(c => { const k = cardRef(c); return !seen.has(k) && seen.add(k); })
    .sort(bySetFame);
}
function playerQA(p, classYear) {
  let rookieYear = classYear;
  const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  const qa = [];
  const byKey = (cs) => { const seen = new Set(); return cs.filter(c => { const k = cardRef(c); return !seen.has(k) && seen.add(k); }); };
  // Rookie cards: the first year with pro (not college) cards, its base
  // cards, the best-known products first.
  const proYears = p.cards.filter(c => c.year && c.category === 'base' && !qaCollege(c)).map(c => c.year);
  if (proYears.length) {
    const first = Math.min(...proYears);
    // Football's rookie year is settled by rookieYearOf; the page says one year.
    if (!rookieYear || (S.id !== 'football' && first >= rookieYear)) rookieYear = first;
  } else {
    // A college prospect: no pro cards yet, which is the answer people want.
    const college = byKey(p.cards.filter(c => qaCollege(c) && !QA_NOT_A_CARD.test(c.subset || ''))
      .sort((a, b) => (a.category === 'base' ? 0 : 1) - (b.category === 'base' ? 0 : 1) || (a.year || 0) - (b.year || 0)));
    if (college.length) {
      qa.push([`Does ${esc(p.name)} have rookie cards yet?`,
        `Not yet. His cards so far are college cards, including the ${list(college.slice(0, 6).map(c => esc(cardRef(c))))}. `
        + `His rookie cards arrive with the NFL products of his first season, and this page lists them as they are released.`]);
    }
    rookieYear = null;
  }
  if (rookieYear) {
    const yr = p.cards.filter(c => c.year === rookieYear && !qaCollege(c));
    const base = rookieBaseCards(p, rookieYear);
    const autos = yr.filter(c => c.category === 'autograph').length;
    if (base.length) {
      const shown = base.slice(0, 8).map(c => esc(cardRef(c)));
      qa.push([`What are ${possessive(p.name)} rookie cards?`,
        `His rookie year is ${esc(S.yearLabel(rookieYear))}. His rookie cards include the ${list(shown)}`
        + `${base.length > 8 ? `, among ${fmtN(base.length)} base rookie cards that year` : ''}.`
        + `${autos ? ` That year also has ${plural(autos, 'rookie autograph')}.` : ''}`]);
    }
  }
  // Newest cards: the latest year's cards by set and number, the base cards
  // of the best-known products first, then its inserts.
  const newest = Math.max(...p.cards.map(c => c.year || 0));
  if (newest && newest !== rookieYear) {
    const yr = p.cards.filter(c => c.year === newest && !qaCollege(c) && !QA_NOT_A_CARD.test(c.subset || ''));
    const base = byKey(yr.filter(c => c.category === 'base')).sort((a, b) => qaRank(a) - qaRank(b));
    const inserts = byKey(yr.filter(c => c.category !== 'base')).sort((a, b) => qaRank(a) - qaRank(b));
    const refs = [...base.slice(0, 4), ...inserts.slice(0, 4)].slice(0, 7).map(c => esc(cardRef(c)));
    const products = new Set(yr.map(c => c.setId)).size;
    if (refs.length) {
      const current = newest >= new Date().getFullYear() - 1;
      qa.push([`What are ${possessive(p.name)} newest cards?`,
        `His ${current ? 'newest' : 'most recent'} cards are from ${esc(S.yearLabel(newest))}: the ${list(refs)}`
        + `${yr.length > refs.length ? `, among ${plural(byKey(yr).length, 'card')} in ${plural(products, 'product')} that year` : ''}.`]);
    }
  }
  // Rarest: his one-of-one parallels, where most of them are, and the one
  // card of his with the most 1/1 versions.
  const ones = new Map();
  let total = 0, best = null;
  for (const c of p.cards) {
    const n = (c.oneOfOne || 0) + (c.printRun === 1 ? 1 : 0);
    if (!n) continue;
    total += n;
    const k = `${c.year} ${c.setName.replace(/^\d{4}(-\d{2})? /, '').replace(/ (Football|Basketball|Baseball)$/i, '')}`;
    ones.set(k, (ones.get(k) || 0) + n);
    if (!QA_NOT_A_CARD.test(c.subset || '') && (!best || n > best.n || (n === best.n && qaRank(c) < qaRank(best.c)))) best = { c, n };
  }
  if (total) {
    const top = [...ones.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => esc(k));
    qa.push([`What are ${possessive(p.name)} rarest cards?`, total === 1 && best
      ? `His only one-of-one in the checklists is a 1/1 parallel of the ${esc(cardRef(best.c))}.`
      : `The checklists list ${plural(total, 'one-of-one parallel')} for him${top.length > 1 ? `, the most in ${list(top)}` : ` in ${top[0]}`}.`
        + `${best ? ` The card with the most of them is the ${esc(cardRef(best.c))}${best.n > 1 ? `, with ${best.n} different 1/1 versions` : ''}.` : ''}`]);
  }
  if (!qa.length) return '';
  let html = `    <section class="lp-qa">\n      <h2>${esc(p.name)} card questions</h2>\n`;
  for (const [q, a] of qa) html += `      <h3>${q}</h3>\n      <p>${a}</p>\n`;
  return html + `    </section>\n`;
}
function setFacts(cl) {
  const byCat = { base: 0, insert: 0, autograph: 0, memorabilia: 0 };
  const players = new Map();
  let rookies = 0, numbered = 0, oneOfOne = 0, lowest = null;
  for (const s of cl.sets) {
    const n = (s.cards || []).length;
    if (byCat[s.category] != null) byCat[s.category] += n;
    const runs = (Array.isArray(s.parallels) ? s.parallels : []).map(x => Number(x && x.printRun)).filter(r => r > 0);
    numbered += runs.length * n; oneOfOne += runs.filter(r => r === 1).length * n;
    for (const r of runs) if (r > 1 && (lowest == null || r < lowest)) lowest = r;
    for (const c of (s.cards || [])) {
      if (c.rookie) rookies++;
      if (c.player) players.set(c.player, (players.get(c.player) || 0) + 1);
    }
  }
  const top = [...players.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
  const parts = [byCat.base && plural(byCat.base, 'base card'), byCat.insert && plural(byCat.insert, 'insert'),
    byCat.autograph && plural(byCat.autograph, 'autograph'), byCat.memorabilia && plural(byCat.memorabilia, 'memorabilia card')].filter(Boolean);
  const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  const out = [];
  if (parts.length) out.push(`It breaks down into ${list(parts)}${rookies ? `, with ${plural(rookies, 'rookie card')}` : ''}.`);
  if (numbered) out.push(`${fmtN(numbered)} of its parallel cards are serial-numbered${oneOfOne ? `, including ${plural(oneOfOne, 'one-of-one')}` : ''}${lowest ? `; the scarcest numbered run short of a 1/1 is /${lowest}` : ''}.`);
  if (top.length) out.push(`The players with the most cards in it are ${list(top)}.`);
  return out.join(' ');
}

// Build per-player index from all checklists.
function buildPlayerIndex(checklists) {
  const players = new Map(); // name -> { name, cards:[], setIds:Set, years:Set, teams:Set }
  for (const cl of checklists) {
    for (const s of cl.sets) {
      const parallelCount = Array.isArray(s.parallels) ? s.parallels.length : 0;
      for (const c of (s.cards || [])) {
        const name = (c.player || '').trim();
        if (!name) continue;
        let p = players.get(name);
        if (!p) { p = { name, cards: [], setIds: new Set(), years: new Set(), teams: new Set(), teamCounts: new Map() }; players.set(name, p); }
        const runs = (Array.isArray(s.parallels) ? s.parallels : []).map(x => Number(x && x.printRun)).filter(n => n > 0);
        p.cards.push({
          setId: cl.id, setName: cl.name, year: cl.year, brand: cl.brand,
          subset: s.name || 'Set', number: c.number, team: c.team || '', parallels: parallelCount,
          category: s.category || '', printRun: Number(c.printRun) || null, numbered: runs.length, oneOfOne: runs.filter(n => n === 1).length,
        });
        p.setIds.add(cl.id);
        if (cl.year) p.years.add(cl.year);
        const team = cleanTeam(c.team);
        if (team) { p.teams.add(team); p.teamCounts.set(team, (p.teamCounts.get(team) || 0) + 1); }
      }
    }
  }
  return players;
}

// ---- Titles: shorter than 70 characters (owner, Nov 2026) ----------------
// Search results cut a title at about 60-70 characters, and long ones read as
// spammy to a quality review. Each page offers its title from fullest to
// shortest; the first that fits is used. The card or set name always leads,
// so what gets dropped is the brand and the extra words, never the subject.
// Bing still counted 93 titles as too long at 70 (Nov 2026), so a title is
// held to 65 as the reader sees it, and under 70 even counted in the page
// source, where "&" is written "&amp;".
const TITLE_MAX = 65;
const titleFits = (t) => t.length <= TITLE_MAX && esc(t).length < 70;
function fitTitle(...candidates) {
  const list = candidates.filter(Boolean).map(t => String(t).replace(/\s+/g, ' ').trim());
  const hit = list.find(titleFits);
  if (hit) return hit;
  let cut = list[list.length - 1].slice(0, TITLE_MAX - 1).replace(/[\s,&—-]+\S*$/, '').trim();
  while (!titleFits(cut + '…')) cut = cut.replace(/[\s,&—-]*\S+$/, '').trim();
  return cut + '…';
}

// ---- Shared chrome --------------------------------------------------------
let _landingV = null;
const LANDING_CSS_V_GET = () => (_landingV || (_landingV = landingCssVersion()));

function head({ title, description, canonical, extraJsonLd, noindex }) {
  const LANDING_CSS_V = LANDING_CSS_V_GET();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <meta name="robots" content="${noindex ? 'noindex, follow' : 'index, follow'}" />
  <meta name="theme-color" content="#5ece99" />
  <link rel="canonical" href="${esc(canonical)}" />
${adsenseTag(noindex)}

  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="The Card Huddle" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:url" content="${esc(canonical)}" />
  <meta property="og:image" content="${SITE}/og-image.png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <meta name="twitter:image" content="${SITE}/og-image.png" />

  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/sets/landing.css?v=${LANDING_CSS_V}" />
${extraJsonLd || ''}
</head>
<body>
  <header class="lp-header">
    <a class="lp-brand" href="/"><img src="/logo-dark.png" alt="The Card Huddle" /></a>
    <a class="lp-cta-top" href="/">Search Card Prices &rarr;</a>
  </header>`;
}

// The Monday Market Movers email, offered on every landing page (owner, Nov
// 2026): an email list is the one audience search engines cannot take away.
// Hidden until the server says it can send email; a form that can only fail
// is worse than none. Same endpoint and confirm-by-email flow as the app's.
const DIGEST_BOX = `
  <form class="lp-digest" id="lp-digest" hidden novalidate>
    <div class="lp-digest-copy"><strong>&#128236; Market Movers, every Monday</strong><span>The week's biggest risers, hottest players and top sales, free by email.</span></div>
    <div class="lp-digest-row"><input type="email" id="lp-digest-email" autocomplete="email" placeholder="you@email.com" aria-label="Email address" required /><button type="submit">Sign me up</button></div>
    <p class="lp-digest-msg" id="lp-digest-msg" role="status"></p>
  </form>
  <script>(function(){var f=document.getElementById('lp-digest');if(!f||!window.fetch)return;var e=document.getElementById('lp-digest-email'),m=document.getElementById('lp-digest-msg');
  fetch('/api/digest/status').then(function(r){return r.json()}).then(function(d){if(d&&d.enabled)f.hidden=false}).catch(function(){});
  f.addEventListener('submit',function(ev){ev.preventDefault();var v=e.value.trim();if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(v)){m.textContent='Enter a valid email address.';return}
  m.textContent='Signing you up\u2026';fetch('/api/digest/subscribe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:v,source:'landing'})})
  .then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d}})}).then(function(x){m.textContent=x.ok&&x.d&&x.d.ok?(x.d.status==='active'?"You're already signed up. See you Monday!":'Almost done: check your inbox for the confirmation link.'):((x.d&&x.d.error)||'That did not work. Try again.')})
  .catch(function(){m.textContent='Network error. Try again.'})})})();</script>`;

function footer() {
  return `${DIGEST_BOX}
  <footer class="lp-footer">
    <p><a href="/">The Card Huddle</a> &mdash; real eBay sold prices for ${S.word} cards, broken down by grade.</p>
    <p class="lp-muted"><a href="${S.base}/sets/">Checklists</a> &bull; <a href="${S.base}/players/">Players</a> &bull; <a href="${S.base}/teams/">Teams</a> &bull; ${S.id === 'football' ? '<a href="/rookies/">Rookie cards</a> &bull; ' : ''}<a href="/news">News</a> &bull; <a href="/about.html">About</a> &bull; <a href="/methodology.html">How prices work</a> &bull; <a href="/contact.html">Contact</a> &bull; <a href="/privacy.html">Privacy</a> &bull; <a href="/terms.html">Terms</a> &bull; eBay sales data, in part from The Card API &bull; Not affiliated with, endorsed by or sponsored by eBay Inc.</p>
    <p class="lp-muted">Prices are historical sale records, not appraisals or financial advice. As an eBay Partner Network affiliate we may earn a commission on qualifying purchases made through links on this site, at no extra cost to you.</p>
  </footer>
  <script>/* The site's own devices never send affiliate clicks (see epnUrl in app.js). */
  document.addEventListener('click',function(e){try{if(localStorage.getItem('chNoAffiliate')!=='1')return;var a=e.target.closest&&e.target.closest('a[href*="campid="]');if(a)a.href=a.href.replace(/([?&])(?:mkcid|mkrid|siteid|campid|toolid|mkevt|customid)=[^&#]*/g,'$1').replace(/[?&]+(?=#|$)/,'').replace(/\?&+/,'?').replace(/&{2,}/g,'&');}catch(_){}},true);</script>
  <script src="/growth.js" defer></script>
</body>
</html>`;
}

function breadcrumb(items) {
  const parts = items.map(it =>
    it.href ? `<a href="${esc(it.href)}">${esc(it.label)}</a>` : `<span aria-current="page">${esc(it.label)}</span>`);
  return `<nav class="lp-crumbs" aria-label="Breadcrumb">${parts.join('<span class="sep">/</span>')}</nav>`;
}
function ldScript(obj) { return `  <script type="application/ld+json">\n${JSON.stringify(obj)}\n  </script>\n`; }
function breadcrumbJsonLd(items) {
  return ldScript({
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem', position: i + 1, name: jsonText(it.label), ...(it.absUrl ? { item: it.absUrl } : {}),
    })),
  });
}


// ---- Per-set page ---------------------------------------------------------
function buildSetPage(cl, related, playerSlug, subsets) {
  // name -> slug for the sets of this product that got their own page.
  const subsetSlug = new Map((subsets || []).map(x => [x.set.name, x.slug]));
  const title = fitTitle(`${cl.name} Checklist & Card Prices | The Card Huddle`, `${cl.name} Checklist & Prices | The Card Huddle`,
    `${cl.name} Checklist & Card Prices`, `${cl.name} Checklist & Prices`, `${cl.name} Checklist`, cl.name);
  const canonical = `${SITE}${S.base}/sets/${cl.id}/`;
  const setLabel = cl.name.replace(S.wordRe, '');
  const description =
    `Full ${cl.name} checklist — ${cl.cardCount.toLocaleString()} cards across ` +
    `${cl.sets.length} sets with ${cl.parallelCount} parallels. Check real eBay sold ` +
    `prices by grade (Raw, PSA 10, PSA 9) for every card. Free.`;

  const crumbs = [
    { label: 'Home', href: '/', absUrl: SITE + '/' },
    { label: 'Checklists', href: S.base + '/sets/', absUrl: SITE + S.base + '/sets/' },
    { label: setLabel, absUrl: canonical },
  ];
  const sampleCards = [];
  for (const s of cl.sets) {
    for (const c of (s.cards || [])) {
      if (sampleCards.length >= JSONLD_ITEM_CAP) break;
      if (c.player) sampleCards.push(c.player);
    }
    if (sampleCards.length >= JSONLD_ITEM_CAP) break;
  }
  const collectionLd = ldScript({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: jsonText(cl.name + ' Checklist'), url: canonical, description: jsonText(description),
    isPartOf: { '@type': 'WebSite', name: 'The Card Huddle', url: SITE + '/' },
    mainEntity: {
      '@type': 'ItemList', numberOfItems: cl.cardCount,
      itemListElement: sampleCards.map((p, i) => ({ '@type': 'ListItem', position: i + 1, name: jsonText(p + ' — ' + setLabel) })),
    },
  });


  let html = head({ title, description, canonical, noindex: !isIndexed('product', cl.id), extraJsonLd: breadcrumbJsonLd(crumbs) + collectionLd });
  html += `
  <main class="lp-main">
    ${breadcrumb(crumbs)}
    <h1>${esc(cl.name)} Checklist &amp; Prices</h1>
    <p class="lp-lede">The complete <strong>${esc(cl.name)}</strong> checklist — ${cl.cardCount.toLocaleString()} cards across ${cl.sets.length} ${cl.sets.length === 1 ? 'set' : 'sets'} with ${cl.parallelCount} parallels. Tap any card to see what it's actually selling for on eBay right now, broken down by grade (Raw, PSA 10, PSA 9 and more).</p>
${(() => { const f = setFacts(cl); return f ? `    <p class="lp-facts">${esc(f)}</p>` : ''; })()}
    <p class="lp-cta-row">
      <a class="lp-btn" href="${prefillHref(((cl.year ? cl.year + ' ' : '') + cl.brand).trim() || cl.name)}">&#128270; Check live prices for this set</a>
    </p>
${priceSlot('set', cl.id)}
`;

  // Every subset, with its count, ahead of the cards (Oct 2026): past the
  // card cap 2026 Topps showed 3 of its 72 subsets and nothing said the rest
  // existed. Each links to its own page, its section here, or the live tool.
  let rendered = 0, truncated = false;
  const withCards = cl.sets.filter(s => Array.isArray(s.cards) && s.cards.length);
  if (withCards.length > 1) {
    let left = CARD_CAP;
    html += `    <nav class="lp-subnav" aria-label="Subsets"><h2>${withCards.length} subsets</h2><ul class="lp-related-list">\n`;
    withCards.forEach((s, i) => {
      const own = subsetSlug.get(s.name);
      const here = left > 0; left -= s.cards.length;
      const href = own ? `${S.base}/sets/${cl.id}/${own}/` : here ? `#s${i}` : prefillHref(`${cl.year || ''} ${cl.brand} ${s.name}`.replace(/\s+/g, ' ').trim());
      html += `      <li><a href="${href}">${esc(s.name || 'Set')}</a> <span class="lp-count">${s.cards.length}</span></li>\n`;
    });
    html += `    </ul></nav>\n`;
  }
  for (const s of cl.sets) {
    const cards = Array.isArray(s.cards) ? s.cards : [];
    if (!cards.length) continue;
    const parallels = Array.isArray(s.parallels) ? s.parallels : [];
    html += `    <section class="lp-subset" id="s${withCards.indexOf(s)}">\n`;
    const ownPage = subsetSlug.get(s.name);
    const heading = ownPage
      ? `<a href="${S.base}/sets/${cl.id}/${ownPage}/">${esc(s.name || 'Set')}</a>`
      : esc(s.name || 'Set');
    html += `      <h2>${heading} <span class="lp-count">${cards.length} ${cards.length === 1 ? 'card' : 'cards'}</span></h2>\n`;
    if (parallels.length) {
      const shown = parallels.slice(0, PARALLEL_CAP).map(p => {
        const pr = (p && p.printRun) ? ` /${p.printRun}` : '';
        return esc((p && p.name ? p.name : '').replace(/\s+/g, ' ').trim()) + pr;
      }).filter(Boolean);
      const more = parallels.length > PARALLEL_CAP ? ` <span class="lp-muted">+${parallels.length - PARALLEL_CAP} more</span>` : '';
      html += `      <p class="lp-parallels"><strong>Parallels:</strong> ${shown.join(' &bull; ')}${more}</p>\n`;
    }
    html += `      <ul class="lp-cards">\n`;
    for (const c of cards) {
      if (rendered >= CARD_CAP) { truncated = true; break; }
      const player = (c.player || '').toString().trim();
      if (!player) continue;
      const num = c.number != null ? `#${esc(c.number)} ` : '';
      const team = c.team ? ` <span class="lp-team">${esc(c.team)}</span>` : '';
      // Cross-link to the player's page when one exists; otherwise deep-link
      // straight into a price search.
      const slug = playerSlug.get(player);
      const href = slug ? `${S.base}/players/${slug}/` : prefillHref([player, cl.year, cl.brand].filter(Boolean).join(' '));
      html += `        <li${setCardAttr(cl, c)}><a href="${href}">${num}${esc(player)}${team}</a></li>\n`;
      rendered++;
    }
    html += `      </ul>\n    </section>\n`;
    if (truncated) break;
  }
  if (truncated) {
    html += `    <p class="lp-truncate">Showing the first ${rendered.toLocaleString()} cards. <a href="${prefillHref(((cl.year ? cl.year + ' ' : '') + cl.brand).trim())}">Search all ${cl.cardCount.toLocaleString()} cards in the live tool &rarr;</a></p>\n`;
  }
  if (related && related.length) {
    html += `    <section class="lp-related">\n      <h2>More checklists</h2>\n      <ul class="lp-related-list">\n`;
    for (const r of related) html += `        <li><a href="${S.base}/sets/${r.id}/">${esc(r.name)}</a></li>\n`;
    html += `      </ul>\n      <p><a href="${S.base}/sets/">&larr; Browse all ${S.word} card checklists</a></p>\n    </section>\n`;
  }
  html += `  </main>\n` + footer();
  return html;
}

// ---- Sets inside a product ------------------------------------------------
// A product page lists every set it contains, but the searches are for the
// set: "2020 donruss optic rated rookies checklist", not the product. Those
// get their own page — except where a set's card list is identical to one
// already published, which is common because a parallel repeats its parent's
// list verbatim ("Signatures", "Signatures Gold", "Signatures Blue"). Three
// pages of the same names would be near-duplicates competing with each
// other, so only the first is published and the rest stay on the product
// page where they read as what they are: parallels.
function subsetCardKey(cards) {
  return cards.map(c => `${c.number}|${c.player}`).join(',');
}

function eligibleSubsets(cl) {
  const out = [];
  const seenKey = new Map();
  const usedSlug = new Set();
  for (const s of cl.sets) {
    const cards = Array.isArray(s.cards) ? s.cards : [];
    if (cards.length < MIN_SUBSET_CARDS) continue;
    const key = subsetCardKey(cards);
    if (seenKey.has(key)) continue;
    seenKey.set(key, s.name);
    let base = slugify(s.name || 'set') || 'set', slug = base, i = 2;
    while (usedSlug.has(slug)) slug = `${base}-${i++}`;
    usedSlug.add(slug);
    out.push({ set: s, slug });
  }
  return out;
}

function buildSubsetPage(cl, s, slug, siblings, playerSlug) {
  const cards = Array.isArray(s.cards) ? s.cards : [];
  const parallels = Array.isArray(s.parallels) ? s.parallels : [];
  const productLabel = cl.name.replace(S.wordRe, '');
  const setName = (s.name || 'Set').replace(/\s+/g, ' ').trim();
  const fullLabel = `${productLabel} ${setName}`;
  const canonical = `${SITE}${S.base}/sets/${cl.id}/${slug}/`;
  const title = fitTitle(`${fullLabel} Checklist & Card Prices | The Card Huddle`, `${fullLabel} Checklist & Prices | The Card Huddle`,
    `${fullLabel} Checklist & Card Prices`, `${fullLabel} Checklist & Prices`, `${fullLabel} Checklist`, fullLabel);
  const description =
    `Complete ${fullLabel} checklist — all ${cards.length} cards` +
    (parallels.length ? ` and ${parallels.length} parallels` : '') +
    `. Check real eBay sold prices by grade (Raw, PSA 10, PSA 9) for every card. Free.`;

  const crumbs = [
    { label: 'Home', href: '/', absUrl: SITE + '/' },
    { label: 'Checklists', href: S.base + '/sets/', absUrl: SITE + S.base + '/sets/' },
    { label: productLabel, href: `${S.base}/sets/${cl.id}/`, absUrl: `${SITE}${S.base}/sets/${cl.id}/` },
    { label: setName, absUrl: canonical },
  ];

  const names = cards.map(c => (c.player || '').trim()).filter(Boolean);
  const collectionLd = ldScript({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: jsonText(fullLabel + ' Checklist'), url: canonical, description: jsonText(description),
    isPartOf: { '@type': 'WebSite', name: 'The Card Huddle', url: SITE + '/' },
    mainEntity: {
      '@type': 'ItemList', numberOfItems: cards.length,
      itemListElement: names.slice(0, JSONLD_ITEM_CAP).map((p, i) => ({
        '@type': 'ListItem', position: i + 1, name: jsonText(p + ' — ' + fullLabel) })),
    },
  });

  let html = head({ title, description, canonical, noindex: !isIndexed('subset', `${cl.id}/${slug}`), extraJsonLd: breadcrumbJsonLd(crumbs) + collectionLd });
  html += `
  <main class="lp-main">
    ${breadcrumb(crumbs)}
    <h1>${esc(fullLabel)} Checklist &amp; Prices</h1>
    <p class="lp-lede">All <strong>${cards.length}</strong> cards in <strong>${esc(fullLabel)}</strong>${parallels.length ? `, with ${parallels.length} ${parallels.length === 1 ? 'parallel' : 'parallels'}` : ''}. Tap any card for real eBay sold prices by grade — Raw, PSA 10, PSA 9 and more.</p>
    <p class="lp-cta-row">
      <a class="lp-btn" href="${prefillHref(`${cl.year || ''} ${cl.brand} ${setName}`.replace(/\s+/g, ' ').trim())}">&#128270; Check live prices for ${esc(setName)}</a>
    </p>
${priceSlot('subset', cl.id + '/' + slug)}
`;
  if (parallels.length) {
    const shown = parallels.slice(0, PARALLEL_CAP).map(p => {
      const pr = (p && p.printRun) ? ` /${p.printRun}` : '';
      return esc((p && p.name ? p.name : '').replace(/\s+/g, ' ').trim()) + pr;
    }).filter(Boolean);
    const more = parallels.length > PARALLEL_CAP ? ` <span class="lp-muted">+${parallels.length - PARALLEL_CAP} more</span>` : '';
    html += `    <p class="lp-parallels"><strong>Parallels:</strong> ${shown.join(' &bull; ')}${more}</p>\n`;
  }
  html += `    <ul class="lp-cards">\n`;
  let rendered = 0;
  for (const c of cards) {
    if (rendered >= CARD_CAP) break;
    const player = (c.player || '').toString().trim();
    if (!player) continue;
    const num = c.number != null ? `#${esc(c.number)} ` : '';
    const team = c.team ? ` <span class="lp-team">${esc(c.team)}</span>` : '';
    const pslug = playerSlug.get(player);
    const href = pslug ? `${S.base}/players/${pslug}/` : prefillHref([player, cl.year, cl.brand, setName].filter(Boolean).join(' '));
    html += `      <li${setCardAttr(cl, c)}><a href="${href}">${num}${esc(player)}${team}</a></li>\n`;
    rendered++;
  }
  html += `    </ul>\n`;
  if (rendered < cards.length) {
    html += `    <p class="lp-truncate">Showing the first ${rendered.toLocaleString()} of ${cards.length.toLocaleString()} cards. <a href="${prefillHref(`${cl.year || ''} ${cl.brand} ${setName}`.replace(/\s+/g, ' ').trim())}">Search the rest in the live tool &rarr;</a></p>\n`;
  }
  if (siblings && siblings.length) {
    html += `    <section class="lp-related">\n      <h2>Other sets in ${esc(productLabel)}</h2>\n      <ul class="lp-related-list">\n`;
    for (const sib of siblings) {
      html += `        <li><a href="${S.base}/sets/${cl.id}/${sib.slug}/">${esc((sib.set.name || '').replace(/\s+/g, ' ').trim())}</a></li>\n`;
    }
    html += `      </ul>\n      <p><a href="${S.base}/sets/${cl.id}/">&larr; Full ${esc(cl.name)} checklist</a></p>\n    </section>\n`;
  }
  html += `  </main>\n` + footer();
  return html;
}

// ---- Per-year hub ---------------------------------------------------------
// The all-years hub competes for every "<year> football card checklist" search
// at once. A page per year answers one of them properly.
function buildYearHub(year, products, subsetIndex) {
  const canonical = `${SITE}${S.base}/sets/${year}/`;
  const cards = products.reduce((n, p) => n + p.cardCount, 0);
  const title = fitTitle(`${S.yearLabel(year)} ${S.Word} Card Checklists — Every Set & Prices | The Card Huddle`,
    `${S.yearLabel(year)} ${S.Word} Card Checklists & Prices | The Card Huddle`, `${S.yearLabel(year)} ${S.Word} Card Checklists & Prices`,
    `${S.yearLabel(year)} ${S.Word} Card Checklists`);
  const description =
    `Every ${S.yearLabel(year)} ${S.word} card checklist — ${products.length} products, ` +
    `${cards.toLocaleString()} cards. Check real eBay sold prices by grade for any card. Free.`;
  const crumbs = [
    { label: 'Home', href: '/', absUrl: SITE + '/' },
    { label: 'Checklists', href: S.base + '/sets/', absUrl: SITE + S.base + '/sets/' },
    { label: String(year), absUrl: canonical },
  ];
  const listLd = ldScript({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: jsonText(`${S.yearLabel(year)} ${S.Word} Card Checklists`), url: canonical, description: jsonText(description),
    isPartOf: { '@type': 'WebSite', name: 'The Card Huddle', url: SITE + '/' },
    mainEntity: {
      '@type': 'ItemList', numberOfItems: products.length,
      itemListElement: products.slice(0, JSONLD_ITEM_CAP).map((p, i) => ({
        '@type': 'ListItem', position: i + 1, name: jsonText(p.name), url: `${SITE}${S.base}/sets/${p.id}/` })),
    },
  });

  let html = head({ title, description, canonical, extraJsonLd: breadcrumbJsonLd(crumbs) + listLd });
  html += `
  <main class="lp-main">
    ${breadcrumb(crumbs)}
    <h1>${S.yearLabel(year)} ${S.Word} Card Checklists</h1>
    <p class="lp-lede">All <strong>${products.length}</strong> ${S.yearLabel(year)} ${S.word} card products — <strong>${cards.toLocaleString()}</strong> cards in total. Tap any set for the full checklist and real eBay sold prices by grade.</p>
    <ul class="lp-set-list">
`;
  for (const p of products) {
    html += `      <li><a href="${S.base}/sets/${p.id}/"><span class="lp-set-name">${esc(p.name)}</span><span class="lp-set-meta">${p.cardCount.toLocaleString()} cards</span></a></li>\n`;
  }
  html += `    </ul>\n`;
  // Deepest-value internal links: the biggest individual sets of the year.
  const topSubsets = [];
  for (const p of products) {
    for (const sub of (subsetIndex.get(p.id) || [])) {
      topSubsets.push({ product: p, sub, n: (sub.set.cards || []).length });
    }
  }
  topSubsets.sort((a, b) => b.n - a.n);
  if (topSubsets.length) {
    html += `    <section class="lp-related">\n      <h2>Popular ${year} sets</h2>\n      <ul class="lp-related-list">\n`;
    for (const t of topSubsets.slice(0, 24)) {
      const label = `${t.product.brand || t.product.name} ${(t.sub.set.name || '').replace(/\s+/g, ' ').trim()}`;
      html += `        <li><a href="${S.base}/sets/${t.product.id}/${t.sub.slug}/">${esc(label)}</a></li>\n`;
    }
    html += `      </ul>\n    </section>\n`;
  }
  html += `  </main>\n` + footer();
  return html;
}

// ---- Per-player page ------------------------------------------------------
// A player's rookie year. The data has no RC flag, and a player's first card
// is often a college or draft-prospect one (Bo Nix's first are 2022 Bowman
// University), so it is the first year with two or more licensed products,
// leaving those out. Before 2010 one is enough: the checklists hold fewer sets.
//
// Dec 2026: Caleb Williams, Jaxson Dart, Ashton Jeanty and Bryce Young were
// all a year early. "Collegiate" products and ONIT were counted, and so were
// college cards in pro products (2024 Luminance, Ole Miss). A football card
// naming a team outside the league is a college card and never counts, and a
// player with nothing but those has no rookie year yet (null).
const PRE_ROOKIE_PRODUCT = /universit|colleg|\bbowman u\b|draft|prospect|\bleaf\b|\bnil\b|\bonit\b|high school|\bsage\b|\bonyx\b|wild card/i;
const teamName = (t) => String(t || '').replace(/\s*(\/\s*\d|\d+\/\d|\bRC\b|\().*$/, '').trim();
const collegeTeam = (c) => S.id === 'football' && !!teamName(c.team) && !canonicalTeam(teamName(c.team));
// Players whose first cards the checklists do not hold, or hold under an
// earlier name (Josh Hines-Allen was Josh Allen), so the rule reads them late.
const KNOWN_ROOKIE_YEAR = {
  'Jason Kelce': 2011, 'Allen Robinson II': 2014, 'Melvin Gordon III': 2015, 'Raheem Mostert': 2015, 'Robby Anderson': 2016,
  'Taysom Hill': 2017, 'Harrison Butker': 2017, 'Derwin James Jr.': 2018, 'Maxx Crosby': 2019, 'Josh Hines-Allen': 2019,
};
function rookieYearOf(p) {
  if (S.id === 'football' && KNOWN_ROOKIE_YEAR[p.name]) return KNOWN_ROOKIE_YEAR[p.name];
  const perYear = new Map();
  let college = false;
  for (const c of p.cards) {
    if (!c.year) continue;
    if (PRE_ROOKIE_PRODUCT.test(c.setName || '') || collegeTeam(c)) { college = true; continue; }
    if (!perYear.has(c.year)) perYear.set(c.year, new Set());
    perYear.get(c.year).add(c.setId);
  }
  const years = [...perYear.keys()].sort((a, b) => a - b);
  const y = years.find(y => perYear.get(y).size >= (y < 2010 ? 1 : 2));
  if (y || years[0]) return y || years[0];
  const first = [...p.years].sort((a, b) => a - b)[0] || null;
  // Only college cards, and recent ones: a prospect, not a rookie.
  return college && S.id === 'football' && first >= 2021 ? null : first;
}

function buildPlayerPage(p, related, teamSlug, more = {}) {
  // Keeps " — Values & Checklist", the phrase the Worker swaps for the median
  // (price-block-core pricedHead, which fits its own result the same way).
  const title = fitTitle(`${p.name} ${S.Word} Cards — Values & Checklist | The Card Huddle`,
    `${p.name} ${S.Word} Cards — Values & Checklist`, `${p.name} Cards — Values & Checklist`);
  const canonical = `${SITE}${S.base}/players/${p.slug}/`;
  const years = [...p.years].sort((a, b) => a - b);
  const yearRange = years.length ? (years[0] === years[years.length - 1] ? `${years[0]}` : `${years[0]}–${years[years.length - 1]}`) : '';
  const teams = topTeams(p, 2);
  const teamClause = teams.length ? `, including ${teams.join(' and ')} cards` : '';
  const facts = playerFacts(p, rookieYearOf(p));
  const description =
    `${p.name} ${S.word} card price guide — see real eBay sold prices by grade ` +
    `(Raw, PSA 10, PSA 9) for all ${p.cards.length} of his cards across ${p.setIds.size} sets` +
    `${yearRange ? ` (${yearRange})` : ''}. Rookies, parallels, autos & more. Free.`;

  const crumbs = [
    { label: 'Home', href: '/', absUrl: SITE + '/' },
    { label: 'Players', href: S.base + '/players/', absUrl: SITE + S.base + '/players/' },
    { label: p.name, absUrl: canonical },
  ];
  const collectionLd = ldScript({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: jsonText(p.name + ' ' + S.Word + ' Cards'), url: canonical, description: jsonText(description),
    about: { '@type': 'Person', name: jsonText(p.name) },
    isPartOf: { '@type': 'WebSite', name: 'The Card Huddle', url: SITE + '/' },
    mainEntity: {
      '@type': 'ItemList', numberOfItems: p.cards.length,
      // One entry per distinct card: parallels of a card share its name and
      // number, and listing each read as the same line five times over.
      itemListElement: [...new Set(p.cards.map(c => jsonText(`${p.name} ${c.setName} ${c.subset}${c.number != null ? ' #' + c.number : ''}`)))]
        .slice(0, JSONLD_ITEM_CAP).map((name, i) => ({ '@type': 'ListItem', position: i + 1, name })),
    },
  });

  // Group cards by year (desc) then set.
  const byYear = new Map();
  for (const c of p.cards) {
    const y = c.year || 0;
    if (!byYear.has(y)) byYear.set(y, new Map());
    const setsMap = byYear.get(y);
    if (!setsMap.has(c.setId)) setsMap.set(c.setId, { name: c.setName, brand: c.brand, year: c.year, cards: [] });
    setsMap.get(c.setId).cards.push(c);
  }
  // Rookie year first, then newest first (Oct 2026): newest-first alone
  // stopped Josh Allen's page at 300 cards, all 2024-26, without the 2018
  // rookies anyone opens it for.
  // A college prospect has no rookie year (classYear null), so no year is
  // called one.
  const minYear = 'classYear' in more ? more.classYear : (years.length ? years[0] : null);
  const sortedYears = [...byYear.keys()].sort((a, b) => (a === minYear ? -1 : b === minYear ? 1 : b - a));
  const teamLinks = [...new Set([...p.teams].map(canonicalTeam).filter(Boolean))].filter(t => teamSlug && teamSlug.has(t));


  let html = head({ title, description, canonical, noindex: !isIndexed('player', p.slug), extraJsonLd: breadcrumbJsonLd(crumbs) + collectionLd });
  html += `
  <main class="lp-main">
    ${breadcrumb(crumbs)}
    <h1>${esc(p.name)} ${S.Word} Card Values</h1>
    <p class="lp-lede"><strong>${esc(p.name)}</strong> appears on ${fmtN(p.cards.length)} cards across ${fmtN(p.setIds.size)} sets${yearRange ? ` (${yearRange})` : ''}${esc(teamClause)}. Tap any card to see real eBay sold prices by grade — Raw, PSA 10, PSA 9 and more.</p>
${facts ? `    <p class="lp-facts">${esc(facts)}</p>\n` : ''}    <p class="lp-cta-row">
      <a class="lp-btn" href="${prefillHref(p.name)}">&#128270; See all ${esc(p.name)} prices now</a>
    </p>
${priceSlot('player', p.slug)}
${teamLinks.length ? `    <p class="lp-teamline">Teams: ${teamLinks.map(t => `<a href="${S.base}/teams/${teamSlug.get(t)}/">${esc(t)}</a>`).join(' ')}</p>\n` : ''}`;

  // Every year, with its count, even past the cap: the years not listed here
  // open in the live tool.
  const yearCount = (y) => [...byYear.get(y).values()].reduce((n, x) => n + x.cards.length, 0);
  // The cap shared across years (Dec 2026). Rookie year first had a veteran's
  // rookie year fill all 300 slots: Mahomes' page listed 2017 alone, Bo Nix's
  // 2024 alone, and searches for this year's cards ("bo nix all kings") went
  // from 399 impressions a fortnight in August to none. The rookie year gets
  // up to PLAYER_ROOKIE_SHARE, the newest year up to PLAYER_NEWEST_SHARE, the
  // years before it up to PLAYER_YEAR_SHARE each, and what's left goes back to
  // the years in the same order.
  const alloc = new Map(sortedYears.map(y => [y, 0]));
  const newestYear = Math.max(...sortedYears);
  let budget = PLAYER_CARD_CAP;
  for (const y of sortedYears) {
    const share = y === minYear ? PLAYER_ROOKIE_SHARE : y === newestYear ? PLAYER_NEWEST_SHARE : PLAYER_YEAR_SHARE;
    const want = Math.min(yearCount(y), share, budget);
    alloc.set(y, want); budget -= want;
  }
  for (const y of sortedYears) {
    if (budget <= 0) break;
    const more = Math.min(yearCount(y) - alloc.get(y), budget);
    alloc.set(y, alloc.get(y) + more); budget -= more;
  }
  const shownYears = new Set(sortedYears.filter(y => alloc.get(y) > 0));
  if (sortedYears.length > 1) {
    html += `    <nav class="lp-yearnav" aria-label="Years"><strong>Years:</strong> ${[...sortedYears].sort((a, b) => a - b).map(y => {
      const label = `${y ? esc(S.yearLabel(y)) : 'Other'}${y === minYear ? ' (rookie)' : ''} <span class="lp-count">${yearCount(y)}</span>`;
      return shownYears.has(y) ? `<a href="#y${y}">${label}</a>` : `<a href="${prefillHref([p.name, y].filter(Boolean).join(' '))}">${label}</a>`;
    }).join(' ')}</nav>\n`;
  }
  let rendered = 0, truncated = false;
  for (const y of sortedYears) {
    if (!shownYears.has(y)) { truncated = true; continue; }
    const setsMap = byYear.get(y);
    const setList = [...setsMap.values()].sort((a, b) => a.name.localeCompare(b.name));
    // A year cut short takes its cards a set at a time, in turn, so every set
    // (and its inserts) shows some rather than the first sets showing all.
    const take = new Map(setList.map(st => [st, 0]));
    for (let left = alloc.get(y), any = true; left > 0 && any;) {
      any = false;
      for (const st of setList) {
        if (left > 0 && take.get(st) < st.cards.length) { take.set(st, take.get(st) + 1); left--; any = true; }
      }
    }
    html += `    <section class="lp-subset" id="y${y}">\n      <h2>${y ? esc(S.yearLabel(y)) + ' ' : ''}${esc(p.name)} ${y === minYear ? 'Rookie ' : ''}Cards</h2>\n`;
    // The rookie and newest years open; the ones between fold up, so the
    // page is not a wall of checklist (Jan 2027).
    const folded = y !== minYear && y !== newestYear && shownYears.size > 2;
    if (folded) html += `      <details class="lp-fold"><summary>Show the ${esc(S.yearLabel(y))} cards <span class="lp-count">${yearCount(y)}</span></summary>\n`;
    for (const set of setList) {
      const n = take.get(set);
      if (n < set.cards.length) truncated = true;
      // A set with no slot left still gets its row and link.
      html += `      <h3 class="lp-setrow"><a href="${S.base}/sets/${set.cards[0].setId}/">${esc(set.name)}</a> <span class="lp-count">${set.cards.length}</span></h3>\n`;
      if (!n) continue;
      html += `      <ul class="lp-cards">\n`;
      // Cut short, a set shows its base card, then its inserts and
      // autographs ("All Kings" is what people search for), and the base
      // variations ("Base - Golden Mirror Variations") last.
      const rank = (c) => (/^base( set)?$/i.test(c.subset || '') ? 0 : /^base\b/i.test(c.subset || '') ? 2 : 1);
      const ordered = n < set.cards.length ? [...set.cards].sort((a, b) => rank(a) - rank(b)) : set.cards;
      // Price keys for this player's cards in this product (Dec 2026): see
      // assignCardKeys in price-block-core.js.
      const numbered = set.cards.filter(c => c.number != null && c.number !== '' && c.setId);
      const ckeys = assignCardKeys(numbered.map(c => ({ base: `${c.setId}|${priceNorm(c.number)}`, product: c.setName, section: c.subset })));
      const ckOf = new Map(numbered.map((c, i) => [c, ckeys[i]]));
      for (const c of ordered.slice(0, n)) {
        const num = c.number != null ? `#${esc(c.number)} ` : '';
        const par = c.parallels ? ` <span class="lp-team">${c.parallels} parallels</span>` : '';
        const q = [p.name, c.year, c.brand].filter(Boolean).join(' ');
        const ck = ckOf.get(c) ? ` data-ck="${esc(ckOf.get(c))}"` : '';
        html += `        <li${ck}><a href="${prefillHref(q)}">${num}${esc(c.subset)}${par}</a></li>\n`;
        rendered++;
      }
      html += `      </ul>\n`;
    }
    if (folded) html += `      </details>\n`;
    html += `    </section>\n`;
  }
  if (truncated) {
    html += `    <p class="lp-truncate">Showing ${rendered.toLocaleString()} of ${p.cards.length.toLocaleString()} cards. <a href="${prefillHref(p.name)}">Search all ${esc(p.name)} cards in the live tool &rarr;</a></p>\n`;
  }
  html += playerQA(p, minYear);
  // Where a reader goes next (owner, Oct 2026): the rest of the rookie class,
  // the current teammates, then others from the same set. Each list leaves
  // out names an earlier one already gave.
  const seen = new Set([p.slug]);
  const fresh = (list) => (list || []).filter(r => !seen.has(r.slug) && seen.add(r.slug));
  const groups = [
    more.classYear ? [more.classPage ? `<a href="/rookies/${more.classYear}/">${more.classYear} rookie class</a>` : `${esc(S.yearLabel(more.classYear))} rookie class`, fresh(more.rookieClass).slice(0, 12)] : null,
    more.team ? [`More ${esc(more.team)} players`, fresh(more.teammates).slice(0, 12)] : null,
    ['Related players', fresh(related).slice(0, 10)],
  ].filter(g => g && g[1].length);
  if (groups.length) {
    html += `    <section class="lp-related">\n`;
    for (const [h, list] of groups) {
      html += `      <h2>${h}</h2>\n      <ul class="lp-related-list">\n`;
      for (const r of list) html += `        <li><a href="${S.base}/players/${r.slug}/">${esc(r.name)}</a></li>\n`;
      html += `      </ul>\n`;
    }
    html += `      <p><a href="${S.base}/players/">&larr; Browse all player price guides</a></p>\n    </section>\n`;
  }
  html += `  </main>\n` + footer();
  return html;
}

// ---- Rookie classes (owner, Dec 2026: more traffic) -----------------------
// "2024 football rookie cards" is what collectors search, and no page answered
// it: one page per class, with who is in it, each player's base rookie cards
// by set and number, and the class ranked by what is selling. The prices are
// filled in by the Worker from the daily price map (price-block-core
// renderRookieClass). Football only: the other sports have no sales here.
const ROOKIE_FIRST_YEAR = 2017;
const ROOKIE_MIN_PLAYERS = 15;
const ROOKIE_SHOWN = 60;
function rookieClasses(players) {
  const out = new Map();
  if (S.id !== 'football') return out;
  for (const p of players) {
    const y = rookieYearOf(p);
    if (!y || y < ROOKIE_FIRST_YEAR || !rookieBaseCards(p, y).length) continue;
    if (!out.has(y)) out.set(y, []);
    out.get(y).push(p);
  }
  for (const [y, list] of out) if (list.length < ROOKIE_MIN_PLAYERS) out.delete(y);
  return new Map([...out.entries()].sort((a, b) => b[0] - a[0]));
}
const rookieYearNav = (years, cur) => `    <nav class="lp-yearnav" aria-label="Rookie classes"><strong>Classes:</strong> ${years.map(y => (y === cur ? `<strong>${y}</strong>` : `<a href="/rookies/${y}/">${y}</a>`)).join(' ')}</nav>\n`;
function buildRookiePage(year, members, years, sets) {
  const shown = members.slice(0, ROOKIE_SHOWN);
  const canonical = `${SITE}/rookies/${year}/`;
  const title = fitTitle(`${year} Football Rookie Cards: Prices & Checklist | The Card Huddle`, `${year} Football Rookie Cards: Prices & Checklist`);
  const names = shown.slice(0, 5).map(p => p.name);
  const lead = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const description = `What ${year} NFL rookie cards sell for on eBay, and every rookie's card number in Prizm, Donruss Optic, Select and more. ${lead}. Free.`;
  const crumbs = [
    { label: 'Home', href: '/', absUrl: SITE + '/' },
    { label: 'Rookie cards', href: '/rookies/', absUrl: SITE + '/rookies/' },
    { label: String(year), absUrl: canonical },
  ];
  const ld = ldScript({
    '@context': 'https://schema.org', '@type': 'CollectionPage', name: `${year} Football Rookie Cards`, url: canonical,
    description: jsonText(description), isPartOf: { '@type': 'WebSite', name: 'The Card Huddle', url: SITE + '/' },
    mainEntity: { '@type': 'ItemList', numberOfItems: shown.length,
      itemListElement: shown.map((p, i) => ({ '@type': 'ListItem', position: i + 1, name: jsonText(p.name), url: `${SITE}/players/${p.slug}/` })) },
  });
  let html = head({ title, description, canonical, extraJsonLd: breadcrumbJsonLd(crumbs) + ld });
  html += `
  <main class="lp-main">
    ${breadcrumb(crumbs)}
    <h1>${year} Football Rookie Cards: Prices &amp; Checklist</h1>
    <p class="lp-lede">The ${year} NFL rookie class in cards: what they sell for on eBay, and which number to look for in each set. It includes ${esc(lead)}.</p>
${rookieYearNav(years, year)}    <div class="lp-price-slot" data-rookie-class="${year}" data-members="${shown.map(p => p.slug).join(' ')}"></div>
    <section class="lp-subset">
      <h2>${year} rookie card numbers by player</h2>
      <p class="lp-muted">Base rookie cards, the best-known sets first. Tap a player for every card, parallel and price.</p>
      <ul class="lp-rookies">
`;
  for (const p of shown) {
    const base = rookieBaseCards(p, year);
    const refs = base.slice(0, 5).map(c => esc(cardRef(c).replace(/^\d{4} /, '')));
    const team = topTeams(p, 5).map(canonicalTeam).find(Boolean);
    html += `        <li><a href="/players/${p.slug}/">${esc(p.name)}</a>${team ? ` <span class="lp-team">${esc(team)}</span>` : ''}<span class="lp-rookie-cards">${refs.join(' &middot; ')}${base.length > 5 ? ` &middot; ${base.length - 5} more` : ''}</span></li>\n`;
  }
  html += `      </ul>\n    </section>\n    <section class="lp-related">\n`;
  if (sets.length) {
    html += `      <h2>${year} football checklists</h2>\n      <ul class="lp-related-list">\n`;
    for (const cl of sets) html += `        <li><a href="/sets/${cl.id}/">${esc(cl.name.replace(S.wordRe, ''))}</a></li>\n`;
    html += `      </ul>\n`;
  }
  return html + `      <p><a href="/players/">Browse all player price guides</a></p>\n    </section>\n  </main>\n` + footer();
}
function buildRookiesHub(classes) {
  const canonical = `${SITE}/rookies/`;
  const years = [...classes.keys()];
  const title = 'Football Rookie Cards by Year: Prices | The Card Huddle';
  const description = `NFL rookie card prices by class, ${years[years.length - 1]} to ${years[0]}: what each year's rookies sell for on eBay and their card numbers in every set. Free.`;
  const crumbs = [{ label: 'Home', href: '/', absUrl: SITE + '/' }, { label: 'Rookie cards', absUrl: canonical }];
  let html = head({ title, description, canonical, extraJsonLd: breadcrumbJsonLd(crumbs) });
  html += `
  <main class="lp-main">
    ${breadcrumb(crumbs)}
    <h1>Football Rookie Cards by Year</h1>
    <p class="lp-lede">Pick a class to see which rookies are selling, what their cards go for on eBay, and the card number to look for in each set.</p>
`;
  for (const [y, members] of classes) {
    html += `    <section class="lp-subset">\n      <h2><a href="/rookies/${y}/">${y} rookie cards</a> <span class="lp-count">${members.length} players</span></h2>\n      <ul class="lp-related-list">\n`;
    for (const p of members.slice(0, 10)) html += `        <li><a href="/players/${p.slug}/">${esc(p.name)}</a></li>\n`;
    html += `      </ul>\n    </section>\n`;
  }
  return html + `  </main>\n` + footer();
}

// ---- Hubs -----------------------------------------------------------------
function buildSetsHub(list) {
  const title = `${S.Word} Card Checklists & Price Guides | The Card Huddle`;
  const canonical = `${SITE}${S.base}/sets/`;
  const description =
    `Browse complete ${S.word} card checklists for ${list.length} sets — ${S.brandsLine}. See real eBay sold prices by grade for ` +
    `every card. 100% free.`;
  const crumbs = [{ label: 'Home', href: '/', absUrl: SITE + '/' }, { label: 'Checklists', absUrl: canonical }];
  const byYear = new Map();
  for (const cl of list) { const y = cl.year || 'Other'; if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(cl); }
  const years = [...byYear.keys()].sort((a, b) => (a === 'Other' ? 1 : b === 'Other' ? -1 : b - a));
  const itemListLd = ldScript({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: `${S.Word} Card Checklists & Price Guides`, url: canonical, description: jsonText(description),
    isPartOf: { '@type': 'WebSite', name: 'The Card Huddle', url: SITE + '/' },
    mainEntity: {
      '@type': 'ItemList', numberOfItems: list.length,
      itemListElement: list.slice(0, 100).map((cl, i) => ({ '@type': 'ListItem', position: i + 1, name: jsonText(cl.name), url: `${SITE}${S.base}/sets/${cl.id}/` })),
    },
  });
  let html = head({ title, description, canonical, extraJsonLd: breadcrumbJsonLd(crumbs) + itemListLd });
  html += `
  <main class="lp-main">
    ${breadcrumb(crumbs)}
    <h1>${S.Word} Card Checklists &amp; Price Guides</h1>
    <p class="lp-lede">Complete checklists for <strong>${list.length} ${S.word} sets</strong> — every base card, insert and parallel. Tap into any set to see what cards are actually selling for on eBay, broken down by grade. Always free.</p>
    <p class="lp-cta-row"><a class="lp-btn" href="${S.base}/players/">${S.emoji} Browse player price guides &rarr;</a></p>
`;
  for (const y of years) {
    const group = byYear.get(y);
    // The heading links to the year's own hub, so crawlers reach it from
    // here rather than only from the sitemap.
    const yHead = (y === 'Other')
      ? `${esc(S.yearLabel(y))} ${S.Word} Sets`
      : `<a href="${S.base}/sets/${y}/">${esc(S.yearLabel(y))} ${S.Word} Sets</a>`;
    html += `    <section class="lp-year">\n      <h2>${yHead} <span class="lp-count">${group.length}</span></h2>\n      <ul class="lp-set-list">\n`;
    for (const cl of group)
      html += `        <li><a href="${S.base}/sets/${cl.id}/"><span class="lp-set-name">${esc(cl.name.replace(S.wordRe, ''))}</span><span class="lp-set-meta">${cl.cardCount.toLocaleString()} cards</span></a></li>\n`;
    html += `      </ul>\n    </section>\n`;
  }
  html += `  </main>\n` + footer();
  return html;
}

function buildPlayersHub(players) {
  const title = `${S.Word} Card Player Price Guides | The Card Huddle`;
  const canonical = `${SITE}${S.base}/players/`;
  const description =
    `Look up ${S.word} card values by player — ${players.length} price guides covering ` +
    `Mahomes, Allen, rookies and more. Real eBay sold prices by grade for every card. Free.`;
  const crumbs = [{ label: 'Home', href: '/', absUrl: SITE + '/' }, { label: 'Players', absUrl: canonical }];

  const popular = [...players].sort((a, b) => b.cards.length - a.cards.length).slice(0, 60);
  const alpha = [...players].sort((a, b) => a.name.localeCompare(b.name));
  const groups = new Map();
  for (const p of alpha) {
    const ch = (p.name[0] || '#').toUpperCase();
    const key = /[A-Z]/.test(ch) ? ch : '#';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const letters = [...groups.keys()].sort();
  const itemListLd = ldScript({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: `${S.Word} Card Player Price Guides`, url: canonical, description: jsonText(description),
    isPartOf: { '@type': 'WebSite', name: 'The Card Huddle', url: SITE + '/' },
    mainEntity: {
      '@type': 'ItemList', numberOfItems: players.length,
      itemListElement: popular.map((p, i) => ({ '@type': 'ListItem', position: i + 1, name: jsonText(p.name), url: `${SITE}${S.base}/players/${p.slug}/` })),
    },
  });
  let html = head({ title, description, canonical, extraJsonLd: breadcrumbJsonLd(crumbs) + itemListLd });
  html += `
  <main class="lp-main">
    ${breadcrumb(crumbs)}
    <h1>${S.Word} Card Player Price Guides</h1>
    <p class="lp-lede">Look up what any player's cards are worth — <strong>${players.length} price guides</strong> covering every card a player appears on, across all sets. Tap a name to see real eBay sold prices by grade.</p>
    <p class="lp-cta-row"><a class="lp-btn" href="${S.base}/sets/">&#128203; Browse by set checklist &rarr;</a>${S.id === 'football' ? ' <a class="lp-btn" href="/rookies/">Rookie cards by year &rarr;</a>' : ''}</p>
    <section class="lp-subset">
      <h2>Most-searched players</h2>
      <ul class="lp-related-list">
`;
  for (const p of popular) html += `        <li><a href="${S.base}/players/${p.slug}/">${esc(p.name)}</a></li>\n`;
  html += `      </ul>\n    </section>\n`;
  html += `    <nav class="lp-aznav" aria-label="Jump to letter">${letters.map(l => `<a href="#l-${l}">${l}</a>`).join('')}</nav>\n`;
  for (const l of letters) {
    html += `    <section class="lp-year" id="l-${l}">\n      <h2>${l}</h2>\n      <ul class="lp-set-list">\n`;
    for (const p of groups.get(l))
      html += `        <li><a href="${S.base}/players/${p.slug}/"><span class="lp-set-name">${esc(p.name)}</span><span class="lp-set-meta">${p.cards.length} cards</span></a></li>\n`;
    html += `      </ul>\n    </section>\n`;
  }
  html += `  </main>\n` + footer();
  return html;
}

// ---- Team pages -----------------------------------------------------------
function buildTeamIndex(checklists) {
  const teams = new Map();
  for (const cl of checklists) for (const s of cl.sets) for (const c of (s.cards || [])) {
    const ct = canonicalTeam(c.team);
    if (!ct) continue;
    let t = teams.get(ct);
    if (!t) { t = { name: ct, slug: slugify(ct), players: new Map(), cardCount: 0, setIds: new Set() }; teams.set(ct, t); }
    t.cardCount++; t.setIds.add(cl.id);
    const pn = (c.player || '').trim();
    if (pn) t.players.set(pn, (t.players.get(pn) || 0) + 1);
  }
  return teams;
}

const TEAM_PLAYER_CAP = 250;

function buildTeamPage(team, playerSlug, relatedTeams) {
  const title = fitTitle(`${team.name} ${S.Word} Cards — Checklist & Values | The Card Huddle`,
    `${team.name} Cards — Checklist & Values | The Card Huddle`, `${team.name} ${S.Word} Cards — Checklist & Values`,
    `${team.name} Cards — Checklist & Values`, `${team.name} ${S.Word} Cards`);
  const canonical = `${SITE}${S.base}/teams/${team.slug}/`;
  const players = [...team.players.entries()].sort((a, b) => b[1] - a[1]); // [name, count]
  const description =
    `${team.name} ${S.word} card price guide — ${team.cardCount.toLocaleString()} cards ` +
    `for ${players.length} players across ${team.setIds.size} sets. Check real eBay sold ` +
    `prices by grade (Raw, PSA 10, PSA 9) for every card. Free.`;
  const crumbs = [
    { label: 'Home', href: '/', absUrl: SITE + '/' },
    { label: 'Teams', href: S.base + '/teams/', absUrl: SITE + S.base + '/teams/' },
    { label: team.name, absUrl: canonical },
  ];
  const collectionLd = ldScript({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: jsonText(team.name + ' ' + S.Word + ' Cards'), url: canonical, description: jsonText(description),
    about: { '@type': 'SportsTeam', name: jsonText(team.name) },
    isPartOf: { '@type': 'WebSite', name: 'The Card Huddle', url: SITE + '/' },
    mainEntity: {
      '@type': 'ItemList', numberOfItems: players.length,
      itemListElement: players.slice(0, JSONLD_ITEM_CAP).map(([n], i) => ({ '@type': 'ListItem', position: i + 1, name: jsonText(n) })),
    },
  });

  let html = head({ title, description, canonical, extraJsonLd: breadcrumbJsonLd(crumbs) + collectionLd });
  html += `
  <main class="lp-main">
    ${breadcrumb(crumbs)}
    <h1>${esc(team.name)} ${S.Word} Cards</h1>
    <p class="lp-lede">Browse <strong>${esc(team.name)}</strong> ${S.word} cards — ${team.cardCount.toLocaleString()} cards for ${players.length} players across ${team.setIds.size} sets. Tap a player to see real eBay sold prices by grade (Raw, PSA 10, PSA 9 and more).</p>
    <p class="lp-cta-row"><a class="lp-btn" href="${prefillHref(team.name)}">&#128270; Search ${esc(team.name)} cards on eBay</a></p>
    <section class="lp-subset">
      <h2>Players <span class="lp-count">${players.length}</span></h2>
      <ul class="lp-cards">
`;
  let shown = 0;
  for (const [name, count] of players) {
    if (shown >= TEAM_PLAYER_CAP) break;
    const slug = playerSlug.get(name);
    const href = slug ? `${S.base}/players/${slug}/` : prefillHref(`${name} ${team.name}`);
    html += `        <li><a href="${href}">${esc(name)} <span class="lp-team">${count}</span></a></li>\n`;
    shown++;
  }
  html += `      </ul>\n`;
  if (players.length > shown) html += `      <p class="lp-truncate">Showing the top ${shown} players. <a href="${prefillHref(team.name)}">Search all ${esc(team.name)} cards in the live tool &rarr;</a></p>\n`;
  html += `    </section>\n`;
  if (relatedTeams && relatedTeams.length) {
    html += `    <section class="lp-related">\n      <h2>Other teams</h2>\n      <ul class="lp-related-list">\n`;
    for (const r of relatedTeams) html += `        <li><a href="${S.base}/teams/${r.slug}/">${esc(r.name)}</a></li>\n`;
    html += `      </ul>\n      <p><a href="${S.base}/teams/">&larr; Browse all ${S.league} team card guides</a></p>\n    </section>\n`;
  }
  html += `  </main>\n` + footer();
  return html;
}

function buildTeamsHub(teams) {
  const title = `${S.league} Team ${S.Word} Card Guides & Prices | The Card Huddle`;
  const canonical = `${SITE}${S.base}/teams/`;
  const description =
    `Browse ${S.word} cards by ${S.league} team — all ${S.teams.length} franchises. See checklists and real ` +
    `eBay sold prices by grade for every team's players. 100% free.`;
  const crumbs = [{ label: 'Home', href: '/', absUrl: SITE + '/' }, { label: 'Teams', absUrl: canonical }];
  const sorted = [...teams].sort((a, b) => a.name.localeCompare(b.name));
  const itemListLd = ldScript({
    '@context': 'https://schema.org', '@type': 'CollectionPage',
    name: `${S.league} Team ${S.Word} Card Guides`, url: canonical, description: jsonText(description),
    isPartOf: { '@type': 'WebSite', name: 'The Card Huddle', url: SITE + '/' },
    mainEntity: {
      '@type': 'ItemList', numberOfItems: sorted.length,
      itemListElement: sorted.map((t, i) => ({ '@type': 'ListItem', position: i + 1, name: jsonText(t.name), url: `${SITE}${S.base}/teams/${t.slug}/` })),
    },
  });
  let html = head({ title, description, canonical, extraJsonLd: breadcrumbJsonLd(crumbs) + itemListLd });
  html += `
  <main class="lp-main">
    ${breadcrumb(crumbs)}
    <h1>${S.league} Team Card Guides</h1>
    <p class="lp-lede">Browse ${S.word} cards by team — all <strong>${sorted.length} ${S.league} franchises</strong>. Tap a team to see its players and check real eBay sold prices by grade.</p>
    <p class="lp-cta-row"><a class="lp-btn" href="${S.base}/players/">${S.emoji} Browse player price guides &rarr;</a></p>
    <ul class="lp-set-list">
`;
  for (const t of sorted)
    html += `      <li><a href="${S.base}/teams/${t.slug}/"><span class="lp-set-name">${esc(t.name)}</span><span class="lp-set-meta">${t.cardCount.toLocaleString()} cards</span></a></li>\n`;
  html += `    </ul>\n  </main>\n` + footer();
  return html;
}

// ---- Stylesheet -----------------------------------------------------------
// The landing stylesheet's cache key, from its own content.
//
// This was a hard-coded ?v=3 and it had already gone stale twice in one day:
// the price-block styles were added to LANDING_CSS without touching it, so
// every returning visitor to a landing page would have been served the old
// stylesheet and seen the new price block completely unstyled.
//
// Same failure as index.html's ?v=159 and sw.js's 'v1' before it. A cache key
// that a person has to remember to change is a cache key that will be wrong.
const landingCssVersion = () => require('crypto')
  .createHash('sha256').update(LANDING_CSS).digest('hex').slice(0, 10);

const LANDING_CSS = `/* Lightweight stylesheet for SEO landing pages. Brand-matched, self-contained. */
:root{--bg:#0c0e14;--card:#161b28;--text:#edf0f7;--muted:#9aa3b2;--accent:#5ece99;--accent-2:#3fae7d;--border:#2a3142;--amber:#f59e0b}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:'Inter',system-ui,Segoe UI,Roboto,sans-serif;line-height:1.55;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.lp-header{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:1rem 1.25rem;border-bottom:1px solid var(--border);position:sticky;top:0;background:rgba(12,14,20,.92);backdrop-filter:blur(8px);z-index:5}
.lp-brand img{height:38px;width:auto;display:block}
.lp-cta-top{font-weight:600;border:1px solid var(--accent);color:var(--accent);padding:.45rem .9rem;border-radius:8px;font-size:.9rem}
.lp-cta-top:hover{background:rgba(94,206,153,.12);text-decoration:none}
.lp-main{max-width:920px;margin:0 auto;padding:1.5rem 1.25rem 3rem}
.lp-crumbs{font-size:.85rem;color:var(--muted);margin:.5rem 0 1.25rem}
.lp-crumbs .sep{margin:0 .5rem;opacity:.5}
.lp-crumbs span[aria-current]{color:var(--text)}
h1{font-size:2rem;line-height:1.2;font-weight:800;margin:.25rem 0 .75rem}
h2{font-size:1.25rem;font-weight:700;margin:1.75rem 0 .6rem;display:flex;align-items:baseline;gap:.6rem;flex-wrap:wrap}
h3.lp-setrow{font-size:1.02rem;font-weight:600;margin:1.1rem 0 .4rem;display:flex;align-items:baseline;gap:.5rem;flex-wrap:wrap}
.lp-lede{color:#c8cedb;font-size:1.05rem;margin:0 0 1.25rem}
.lp-facts{color:#aab3c5;font-size:.98rem;line-height:1.6;margin:-.5rem 0 1.25rem}
.lp-count{font-size:.8rem;font-weight:600;color:var(--muted);background:var(--card);border:1px solid var(--border);padding:.1rem .5rem;border-radius:999px}
.lp-cta-row{margin:0 0 1.5rem}
.lp-digest{max-width:920px;margin:0 auto 1.5rem;padding:1rem 1.25rem;display:flex;flex-wrap:wrap;gap:.75rem 1.25rem;align-items:center;background:var(--card);border:1px solid var(--border);border-radius:12px}
.lp-digest[hidden]{display:none}
.lp-digest-copy{flex:1 1 16rem;display:flex;flex-direction:column;gap:.15rem}
.lp-digest-copy span{color:var(--muted);font-size:.9rem}
.lp-digest-row{display:flex;gap:.5rem;flex:1 1 18rem}
.lp-digest-row input{flex:1;min-width:0;background:var(--bg);border:1px solid var(--border);color:var(--text);border-radius:8px;padding:.6rem .7rem;font:inherit}
.lp-digest-row button{background:var(--accent);color:#06231a;border:0;border-radius:8px;padding:.6rem 1rem;font-weight:700;cursor:pointer;font:inherit;font-weight:700}
.lp-digest-msg{flex-basis:100%;margin:0;font-size:.88rem;color:var(--muted);min-height:0}
.lp-digest-msg:empty{display:none}
.lp-btn{display:inline-block;background:var(--accent);color:#06231a;font-weight:700;padding:.7rem 1.15rem;border-radius:10px;font-size:.98rem}
.lp-btn:hover{background:var(--accent-2);text-decoration:none}
.lp-subset{border-top:1px solid var(--border);padding-top:.5rem;margin-top:1.5rem}
.lp-parallels{font-size:.85rem;color:var(--muted);margin:.25rem 0 .9rem}
.lp-parallels strong{color:#c8cedb}
.lp-cards{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:.25rem .9rem}
.lp-rookies{list-style:none;padding:0;margin:0}
.lp-rookies li{padding:.55rem 0;border-bottom:1px solid var(--border)}
.lp-rookies a{font-weight:600}
.lp-rookie-cards{display:block;font-size:.86rem;color:#c8cedb;margin-top:.15rem}
.lp-cards li{margin:0}
.lp-cards a{display:block;padding:.3rem .5rem;border-radius:6px;color:var(--text);font-size:.92rem}
.lp-cards a:hover{background:var(--card);text-decoration:none}
.lp-cprice{display:block;color:var(--accent);font-size:.8rem;font-weight:600;margin-top:.1rem}
.lp-team{color:var(--muted);font-size:.82rem}
.lp-truncate{margin:1.5rem 0;padding:.9rem 1rem;background:var(--card);border:1px solid var(--border);border-radius:10px;font-size:.95rem}
.lp-related{border-top:1px solid var(--border);margin-top:2.25rem;padding-top:1rem}
.lp-qa{border-top:1px solid var(--border);margin-top:2.25rem;padding-top:1rem}
.lp-qa h3{font-size:1rem;margin:1.1rem 0 .35rem}
.lp-qa p,.lp-price-qa{color:#c8cedb;line-height:1.6;margin:0}
.lp-related-list{list-style:none;padding:0;margin:0 0 1rem;display:flex;flex-wrap:wrap;gap:.5rem}
.lp-related-list a{display:inline-block;background:var(--card);border:1px solid var(--border);padding:.4rem .75rem;border-radius:8px;font-size:.88rem;color:#c8cedb}
.lp-related-list a:hover{border-color:var(--accent);color:var(--accent);text-decoration:none}
.lp-year{border-top:1px solid var(--border);margin-top:1.75rem;padding-top:.5rem}
.lp-set-list{list-style:none;padding:0;margin:.5rem 0 0;display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:.5rem}
.lp-set-list a{display:flex;align-items:center;justify-content:space-between;gap:.75rem;background:var(--card);border:1px solid var(--border);border-radius:10px;padding:.7rem .9rem;color:var(--text)}
.lp-set-list a:hover{border-color:var(--accent);text-decoration:none}
.lp-set-name{font-weight:600;font-size:.95rem}
.lp-set-meta{color:var(--muted);font-size:.8rem;white-space:nowrap}
.lp-aznav{display:flex;flex-wrap:wrap;gap:.35rem;margin:1.5rem 0 .5rem;position:sticky;top:64px;background:rgba(12,14,20,.92);backdrop-filter:blur(8px);padding:.5rem 0;z-index:4}
.lp-aznav a{display:inline-block;min-width:1.6rem;text-align:center;background:var(--card);border:1px solid var(--border);border-radius:6px;padding:.25rem .35rem;font-size:.82rem;font-weight:600}
.lp-aznav a:hover{border-color:var(--accent);text-decoration:none}
.lp-teamline{margin:-0.75rem 0 1.25rem;font-size:.9rem;color:var(--muted)}
.lp-teamline a{margin-right:.6rem}
.lp-yearnav{margin:0 0 1.25rem;font-size:.9rem;line-height:2}
.lp-yearnav a,.lp-yearnav strong{margin-right:.7rem;white-space:nowrap}
.lp-subnav{margin:0 0 1.5rem}
.lp-subnav h2{font-size:1.1rem}
/* Sold-price block, injected by the Worker into .lp-price-slot. The slot
   itself gets no styles — an empty div must take up no space on the pages
   that have too little data to fill it. */
.lp-prices{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:1rem 1.1rem;margin:1.25rem 0}
.lp-prices h2{margin:0 0 .5rem;font-size:1.1rem}
.lp-price-lede{margin:0 0 .9rem}
.lp-spot td{vertical-align:middle}.lp-spot td:nth-child(3){white-space:nowrap}
.lp-spot h3{margin:1.1rem 0 .4rem;font-size:1rem}
.lp-up{color:#5ece99}.lp-down{color:#ff8a8a}
.lp-moves{margin:0;padding-left:1.1rem;line-height:1.7}
.lp-grades th:nth-child(2),.lp-grades td:nth-child(2){text-align:right;white-space:nowrap}
.lp-fold summary{cursor:pointer;padding:.5rem 0;color:var(--accent,#5ece99);font-weight:600}
.lp-price-table{width:100%;border-collapse:collapse;font-size:.92rem}
.lp-price-table caption{text-align:left;font-size:.82rem;padding-bottom:.4rem}
.lp-price-table th,.lp-price-table td{text-align:left;padding:.4rem .5rem;border-bottom:1px solid var(--border)}
.lp-price-table th:nth-child(3),.lp-price-table td:nth-child(3),
.lp-price-table th:nth-child(4),.lp-price-table td:nth-child(4){text-align:right;white-space:nowrap}
.lp-price-table tr:last-child td{border-bottom:none}
/* Card photo. The span carries the placeholder so a purged eBay image — the
   <img> removes itself on error — leaves the glyph and the row keeps its
   height, instead of the table reflowing as images fail one at a time. */
.lp-thumb-cell{width:44px;padding-right:0}
.lp-thumb{position:relative;display:flex;align-items:center;justify-content:center;
  width:40px;height:56px;border-radius:3px;overflow:hidden;background:rgba(148,163,184,.10)}
.lp-thumb::after{content:'\\1F0A0';font-size:.85rem;opacity:.35}
.lp-thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block}
.lp-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
.lp-price-shop{margin:.9rem 0 0;font-weight:600}
.lp-price-note{font-size:.8rem;margin:.75rem 0 0}
/* A long card label must not push the page sideways on a phone. */
@media (max-width:560px){.lp-prices{overflow-x:auto}.lp-price-table{min-width:100%}}
.lp-muted{color:var(--muted)}
.lp-news{margin:1.5rem 0}
.lp-news ul{margin:0;padding:0;list-style:none}
.lp-news li{padding:.35rem 0;line-height:1.45}
.lp-ad{margin:1.5rem 0;min-height:120px}
.lp-ad-label{display:block;font-size:.7rem;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin-bottom:.35rem}
.ch-adfree .lp-ad{display:none}
.lp-ad:has(ins[data-ad-status="unfilled"]){display:none}
.lp-footer{border-top:1px solid var(--border);padding:1.75rem 1.25rem;text-align:center;color:var(--muted);font-size:.9rem}
.lp-footer a{color:var(--accent)}
@media(max-width:600px){h1{font-size:1.6rem}.lp-main{padding:1rem .9rem 2.5rem}.lp-aznav{top:60px}}
`;

// ---- Sitemap --------------------------------------------------------------
function buildSitemap(list, players, teams, years, subsetIndex) {
  const urls = [];
  const push = (loc, priority, changefreq, lastmod) => {
    const p = loc.slice(SITE.length);
    if (GENERATED_PATH.test(p) && !isBuilt(p)) return;          // not built (planIndex)
    urls.push(`  <url>\n    <loc>${loc}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`);
  };

  // Product id -> date of the last commit that touched its checklist.
  const setDate = new Map(list.map(cl => [cl.id, fileLastmod(cl.file)]));
  const siteDate = newestDate(setDate.values());

  // Hubs move whenever anything under them moves.
  if (S.id === 'football') push(`${SITE}/`, '1.0', 'daily', siteDate);
  push(`${SITE}${S.base}/sets/`, '0.9', 'weekly', siteDate);
  push(`${SITE}${S.base}/players/`, '0.9', 'weekly', siteDate);
  push(`${SITE}${S.base}/teams/`, '0.9', 'weekly', siteDate);
  if (S.id === 'football') for (const u of [...BUILT].filter(u => u.startsWith('/rookies/')).sort()) push(`${SITE}${u}`, '0.9', 'daily', TODAY);

  // Hand-written pages: who runs the site, how to reach us, and how the prices
  // are arrived at. They are not generated from the checklists, so nothing else
  // in this function would ever list them — and an unlisted page that is only
  // reachable from a footer is easy for a crawler to under-weight.
  //
  // The methodology page in particular is the site explaining its own data, and
  // the closest thing here to an answer to "what makes this worth indexing".
  //
  // Their lastmod is the site date rather than a per-file commit date: they are
  // checked in rather than built, so fileLastmod() would need a path for each
  // and gain nothing — these change rarely and together.
  if (S.id === 'football') for (const p of ['about.html', 'methodology.html', 'contact.html']) {
    push(`${SITE}/${p}`, '0.5', 'monthly', siteDate);
  }

  for (const y of years) {
    push(`${SITE}${S.base}/sets/${y}/`, '0.8', 'weekly',
      newestDate(list.filter(c => c.year === y).map(c => setDate.get(c.id))));
  }
  // Anything carrying noindex is left out: listing a page in the sitemap while
  // telling crawlers not to index it is a contradictory signal.
  let skipped = 0;
  for (const cl of list) {
    const d = setDate.get(cl.id);
    if (isIndexed('product', cl.id)) push(`${SITE}${S.base}/sets/${cl.id}/`, '0.7', 'weekly', d);
    else skipped++;
    // A set page is carved out of its product's file, so it shares the date.
    for (const sub of (subsetIndex.get(cl.id) || [])) {
      if (isIndexed('subset', `${cl.id}/${sub.slug}`)) {
        push(`${SITE}${S.base}/sets/${cl.id}/${sub.slug}/`, '0.6', 'weekly', d);
      } else skipped++;
    }
  }
  // Player and team pages are assembled from every checklist they appear in.
  for (const p of players) {
    if (!isIndexed('player', p.slug)) { skipped++; continue; }
    push(`${SITE}${S.base}/players/${p.slug}/`, '0.6', 'weekly',
      newestDate([...[...p.setIds].map(id => setDate.get(id)), PLAYER_PAGE_REBUILT]));
  }
  for (const t of teams) {
    push(`${SITE}${S.base}/teams/${t.slug}/`, '0.7', 'weekly',
      newestDate([...(t.setIds || [])].map(id => setDate.get(id))));
  }
  console.log(`  sitemap: ${urls.length} indexable URLs (${skipped} pages left out: not built, or not offered to search)`);
  return urls;
}

// ---- Wiring ---------------------------------------------------------------
function relatedSets(cl, all) {
  const sameYear = all.filter(x => x.id !== cl.id && x.year === cl.year).slice(0, 6);
  const sameBrand = all.filter(x => x.id !== cl.id && x.brand === cl.brand && x.year !== cl.year).slice(0, 4);
  const seen = new Set([cl.id]); const out = [];
  for (const r of [...sameBrand, ...sameYear]) { if (seen.has(r.id)) continue; seen.add(r.id); out.push(r); if (out.length >= 8) break; }
  return out;
}

function rmDirSafe(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }

// Everything a sport's pages are made from, before a page is written. Split
// from the writing so the index budget can see every sport's candidates first.
function prepareSport() {
  S.commitDates = checklistCommitDates(`public/data/${S.folder}/`);
  console.log(`${S.Word}: building landing pages from`, path.relative(ROOT, S.dir));
  const checklists = loadChecklists();
  const playerIndex = buildPlayerIndex(checklists);

  // One player, one page.
  //
  // buildPlayerIndex keys on the raw checklist string, so a player spelled two
  // ways across two checklists became two players with two pages. Twelve did:
  // "Ja’Marr Chase" (1,215 cards) and "Ja'Marr Chase" (31) differ only by a
  // curly apostrophe; "D.K. Metcalf" and "DK Metcalf" only by the periods.
  //
  // This was found by /api/debug/price-coverage rather than by looking. The
  // sales join reported "cj stroud" as a name two pages answered to, so it
  // refused to guess and dropped 2,006 sales on the floor — and the same for
  // Ja'Marr Chase, J.J. McCarthy and De'Von Achane, all of them star players
  // on pages that get actual traffic.
  //
  // The merge key is punctuation-only — the same norm() the sales join uses.
  // It must NOT strip suffixes: "Marvin Harrison" and "Marvin Harrison Jr."
  // are two people with two pages and merging them would be a worse bug than
  // the one being fixed.
  const canon = new Map();   // norm(name) -> primary player
  const merged = [];         // { from, into } for the redirect map
  // One person under a nickname spelling the punctuation fold cannot see
  // (Nov 2026, from Search Console: /players/ahmad-sauce-gardner/ and
  // /players/sauce-gardner/ were two pages for one player). The nickname's
  // quotes are dropped and the name compared as words.
  const NAME_FOLD = { 'ahmad sauce gardner': 'sauce gardner' };
  const foldKey = (name) => {
    const k = normName(name);
    const words = k.replace(/[“”"'‘’]/g, '').replace(/\s+/g, ' ').trim();
    return NAME_FOLD[words] || k;
  };
  // The name the fold points at leads, so the page is under it.
  const leads = new Set(Object.values(NAME_FOLD));
  for (const p of [...playerIndex.values()].sort((a, b) => (leads.has(normName(b.name)) - leads.has(normName(a.name))) || (b.cards.length - a.cards.length))) {
    const k = foldKey(p.name);
    const prim = canon.get(k);
    if (!prim) { canon.set(k, p); continue; }
    // Fold the smaller spelling into the larger, which is already the primary
    // because the loop runs in card-count order.
    for (const c of p.cards) prim.cards.push(c);
    for (const id of p.setIds) prim.setIds.add(id);
    for (const y of p.years) prim.years.add(y);
    for (const t of p.teams) prim.teams.add(t);
    // Whether this spelling had a page of its own BEFORE the merge decides
    // whether it needs a redirect. Most folded spellings are a handful of
    // cards and never cleared MIN_CARDS, so no URL ever existed to redirect —
    // and inventing one would fill the map with slugs nobody has requested.
    merged.push({
      from: p.name,
      into: prim.name,
      hadPage: p.cards.length >= MIN_CARDS && p.setIds.size >= MIN_SETS && !p.name.includes('/'),
    });
    playerIndex.delete(p.name);
  }

  // Eligible players → assign unique slugs (sorted by card count so the most
  // prominent player wins the cleanest slug on collision).
  const eligible = [...playerIndex.values()]
    .filter(p => p.cards.length >= MIN_CARDS && p.setIds.size >= MIN_SETS && !p.name.includes('/'))
    .sort((a, b) => b.cards.length - a.cards.length);
  const usedSlugs = new Set();
  const playerSlug = new Map(); // name -> slug
  for (const p of eligible) {
    let base = slugify(p.name) || 'player', s = base, i = 2;
    while (usedSlugs.has(s)) s = `${base}-${i++}`;
    usedSlugs.add(s); p.slug = s; playerSlug.set(p.name, s);
  }

  // The URLs the merge just removed.
  //
  // A folded spelling used to get its own page, and because slugify() drops
  // the punctuation that distinguished it, that page was at <base>-2. Those
  // URLs have been crawled — one of them, /players/cj-stroud-2/, is in the
  // current sitemap — so they redirect rather than falling through to the SPA
  // and returning a 200 for a page that no longer exists.
  //
  // A slug a live player legitimately holds is never redirected: after the
  // merge, a -2 can still be two genuinely different people who happen to
  // slugify the same, and sending one to the other would be the collision bug
  // again wearing a different hat.
  const redirects = {};
  for (const { from, into, hadPage } of merged) {
    if (!hadPage) continue;
    const target = playerSlug.get(into);
    if (!target) continue;                       // primary is not an eligible page
    const base = slugify(from) || 'player';
    for (let i = 2; i <= 9; i++) {
      const legacy = `${base}-${i}`;
      if (usedSlugs.has(legacy)) continue;       // a real page owns it
      if (redirects[legacy]) continue;
      redirects[legacy] = target;
      break;
    }
  }
  // Every folded spelling links to its player's page too (Oct 2026): set pages
  // look players up by the checklist's own string, so 2026 Topps #80 "CJ
  // Stroud" fell through to a generic search while "C.J. Stroud" had a page.
  for (const { from, into } of merged) {
    const target = playerSlug.get(into);
    if (target && !playerSlug.has(from)) playerSlug.set(from, target);
  }
  // setId -> eligible players (for related-player suggestions), in popularity order.
  const setPlayers = new Map();
  for (const p of eligible) for (const sid of p.setIds) {
    if (!setPlayers.has(sid)) setPlayers.set(sid, []);
    setPlayers.get(sid).push(p);
  }

  // NFL team index + slug lookup (for player↔team cross-links).
  const teamIndex = buildTeamIndex(checklists);
  const teams = [...teamIndex.values()].sort((a, b) => a.name.localeCompare(b.name));
  const teamSlug = new Map(teams.map(t => [t.name, t.slug]));

  // Sets inside each product that earn their own page, and the years present.
  const subsetIndex = new Map(checklists.map(cl => [cl.id, eligibleSubsets(cl)]));
  const subsetTotal = [...subsetIndex.values()].reduce((n, a) => n + a.length, 0);
  const years = [...new Set(checklists.map(c => c.year).filter(Boolean))].sort((a, b) => b - a);
  const byYear = new Map(years.map(y => [y, checklists.filter(c => c.year === y)]));

  console.log(`  ${checklists.length} sets (${checklists.reduce((n, c) => n + c.cardCount, 0).toLocaleString()} cards)`);
  console.log(`  ${subsetTotal} set pages inside them (>= ${MIN_SUBSET_CARDS} cards, duplicates of a sibling skipped)`);
  console.log(`  ${years.length} year hubs`);
  console.log(`  ${eligible.length} eligible players (>= ${MIN_CARDS} cards in >= ${MIN_SETS} sets)`);
  console.log(`  ${teams.length} ${S.league} team pages`);
  return { checklists, eligible, merged, redirects, setPlayers, teams, teamSlug, playerSlug, subsetIndex, subsetTotal, years, byYear, rookieYears: [...rookieClasses(eligible).keys()] };
}

function buildSport({ checklists, eligible, merged, redirects, setPlayers, teams, teamSlug, playerSlug, subsetIndex, subsetTotal, years, byYear }) {
  // Fresh dirs so removed entries don't linger.
  rmDirSafe(S.setsDir); rmDirSafe(S.playersDir); rmDirSafe(S.teamsDir);
  if (S.id === 'football') rmDirSafe(path.join(PUBLIC_DIR, 'rookies'));
  fs.mkdirSync(S.setsDir, { recursive: true });
  fs.mkdirSync(S.playersDir, { recursive: true });
  fs.mkdirSync(S.teamsDir, { recursive: true });
  // One stylesheet for every sport's pages, at /sets/landing.css.
  if (S.id === 'football') fs.writeFileSync(path.join(S.setsDir, 'landing.css'), LANDING_CSS);

  let bytes = 0, pagesWritten = 0;
  // A page is written only if the plan built it (planIndex), with its links to
  // pages that were not built taken out.
  const emit = (urlPath, make) => {
    if (!isBuilt(urlPath)) return;
    const html = pruneLinks(withAdSlots(make()));
    const dir = path.join(PUBLIC_DIR, urlPath);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), html);
    bytes += Buffer.byteLength(html); pagesWritten++;
  };
  const built = {
    set: (id) => isBuilt(`${S.base}/sets/${id}/`),
    player: (slug) => isBuilt(`${S.base}/players/${slug}/`),
    team: (slug) => isBuilt(`${S.base}/teams/${slug}/`),
  };
  const builtSets = checklists.filter(cl => built.set(cl.id));
  for (const cl of checklists) {
    const subs = subsetIndex.get(cl.id) || [];
    emit(`${S.base}/sets/${cl.id}/`, () => buildSetPage(cl, relatedSets(cl, builtSets), playerSlug, subs));
    for (const sub of subs) {
      const siblings = subs.filter(x => x.slug !== sub.slug).slice(0, 12);
      emit(`${S.base}/sets/${cl.id}/${sub.slug}/`, () => buildSubsetPage(cl, sub.set, sub.slug, siblings, playerSlug));
    }
  }
  for (const y of years) {
    emit(`${S.base}/sets/${y}/`, () => buildYearHub(y, (byYear.get(y) || []).filter(cl => built.set(cl.id)), subsetIndex));
  }
  // Rookie classes and current rosters, for the links at the foot of each
  // player page. A player's class is their rookie year (rookieYearOf) and
  // their team the one on their newest card; within a group, pages that are
  // indexed come first (links that help search too), then the busiest.
  const classOf = new Map(), squadOf = new Map();
  const rank = (a, b) => (isIndexed('player', b.slug) - isIndexed('player', a.slug)) || b.cards.length - a.cards.length || a.name.localeCompare(b.name);
  const nowTeam = (p) => {
    let best = null;
    for (const c of p.cards) if (c.team && (!best || (c.year || 0) > (best.year || 0))) best = c;
    return best ? canonicalTeam(best.team) : null;
  };
  for (const p of eligible) {
    const y = rookieYearOf(p), t = nowTeam(p);
    if (y) { if (!classOf.has(y)) classOf.set(y, []); classOf.get(y).push(p); }
    if (t) { if (!squadOf.has(t)) squadOf.set(t, []); squadOf.get(t).push(p); }
  }
  for (const list of [...classOf.values(), ...squadOf.values()]) list.sort(rank);
  const classes = rookieClasses(eligible.filter(p => built.player(p.slug)));
  for (const y of [...classes.keys()]) if (!isBuilt(`/rookies/${y}/`)) classes.delete(y);
  for (const list of classes.values()) list.sort(rank);
  if (classes.size) emit('/rookies/', () => buildRookiesHub(classes));
  for (const [y, members] of classes) {
    const sets = builtSets.filter(cl => cl.year === y && !PRE_ROOKIE_PRODUCT.test(cl.name))
      .sort((a, b) => bySetFame({ setName: a.name }, { setName: b.name })).slice(0, 16);
    emit(`/rookies/${y}/`, () => buildRookiePage(y, members, [...classes.keys()], sets));
  }
  for (const p of eligible) {
    const sorted = [...p.cards].sort((a, b) => (b.year || 0) - (a.year || 0));
    const primarySet = sorted[0].setId;
    const related = (setPlayers.get(primarySet) || []).filter(x => x.name !== p.name).slice(0, 10);
    const classYear = rookieYearOf(p), team = nowTeam(p);
    const more = {
      classYear, classPage: classes.has(classYear), rookieClass: (classOf.get(classYear) || []).slice(0, 30),
      team, teammates: (squadOf.get(team) || []).slice(0, 30),
    };
    emit(`${S.base}/players/${p.slug}/`, () => buildPlayerPage(p, related, teamSlug, more));
  }
  const builtTeams = teams.filter(t => built.team(t.slug));
  for (const t of teams) {
    const relatedTeams = builtTeams.filter(x => x.slug !== t.slug).slice(0, 8);
    emit(`${S.base}/teams/${t.slug}/`, () => buildTeamPage(t, playerSlug, relatedTeams));
  }

  emit(`${S.base}/sets/`, () => buildSetsHub(builtSets));
  emit(`${S.base}/players/`, () => buildPlayersHub(eligible.filter(p => built.player(p.slug))));

  // A machine-readable list of the player pages, for the same reason
  // checklists/index.json exists: the Worker needs to know what pages there
  // are without loading 361 checklists to work it out.
  //
  // Player pages are 1,228 of the 2,173 indexable URLs — more than half the
  // site, and far more than the 371 product pages. Whether a price block is
  // worth building is mostly a question about THESE pages, and it could not
  // be asked at all until the Worker could see them.
  //
  // Names only, no card lists. The point is coverage, not content.
  // Which subset a sold card belongs to.
  //
  // The sales table has year, set_name, player, card_number and parallel —
  // and no subset column. A subset page therefore cannot be joined by name;
  // it has to be joined by MEMBERSHIP, because a subset is exactly a list of
  // (player, card number) pairs and a sale carries both.
  //
  // The catch is that inserts reuse the base set's numbering, so within one
  // product 28.5% of (player, number) keys belong to more than one subset.
  // Those are omitted rather than assigned to whichever subset was seen
  // first — the same refusal the sales join makes, for the same reason: a
  // guessed attribution puts one subset's prices on another's page.
  //
  // Dropping them was worth checking for bias, since a median built only from
  // the survivors would be misleading if the excluded cards were the valuable
  // ones. They are not: excluded cards belong to slightly LESS prominent
  // players than included ones (median 313 catalogue appearances against 349).
  //
  // Only subsets big enough to be indexed are listed. The whole map is 1.5 MB
  // — small enough for the daily cron to load, which 27 MB of checklists is
  // not.
  const subsetAttribution = {};
  // The complement of the attribution map: the keys it had to leave out.
  //
  // attribution.json answers "which subset is this card in" and can only do so
  // for keys owned by exactly one set. The keys owned by SEVERAL are the ones
  // where a sale's identity is genuinely uncertain, and until now they were
  // simply dropped — which meant nothing could count them or say how much of
  // the dataset they account for.
  //
  // They are worth naming because they are not a rounding error. Across all 361
  // checklists, 27.0% of (player, number) keys belong to more than one set:
  // 63,182 of 234,071, median product 26.2%, worst 92.5%. Every insert restarts
  // numbering at #1 and `sales` has one set_name column holding the PRODUCT, so
  // those collapse together with nothing to separate them.
  //
  // Emitted from the SAME `owners` tally attribution.json is built from, so the
  // two cannot disagree about what "ambiguous" means.
  // Computed over EVERY set, not just the ones big enough to get a page.
  //
  // That is the one place this must NOT follow attribution.json's filter. A
  // subset page is only built for a set of 25+ cards, so attribution ignores
  // the small ones — but card identity in /api/card-analysis has no such
  // filter, and a ten-card insert collides with the base set there exactly as a
  // three-hundred-card one does. Measuring with the page-building threshold
  // would have quietly undercounted the problem by a fifth (49,693 keys against
  // 63,417) and understated it precisely where the cards are rarest.
  //
  // The two maps are therefore NOT complements and must not be read as such.
  // attribution answers "which page does this card belong to"; this answers "is
  // this card's identity certain at all", which is a broader question with a
  // broader domain.
  // Grouped by WHAT KIND of collision it is, which turned out to matter far
  // more than the total.
  //
  // The first version emitted one flat list, and the flat number was
  // misleading: 30.3% of resolved sales sat on an "ambiguous" key, which read
  // as a third of the dataset being unidentifiable. Reading the examples showed
  // most of them were things like "2025 Prizm Tyler Shough #327 Silver" — a
  // plain base rookie, flagged because the checklist also lists #327 in Base
  // Autographs and Rookie Prizm Choice Auto.
  //
  // Those are different cards, but they are not the same PROBLEM. Across all
  // 63,417 ambiguous keys:
  //
  //   65.5%  base against its own autograph or relic version
  //    6.4%  base against a variation of itself (Etch, Image, Full Set)
  //   28.2%  something involving an insert
  //
  // The first is resolved by one word in the title — sellers never omit "auto"
  // or "patch", because it is most of the price. The last is what reading
  // insert names is for. Lumping them together pointed the effort at the wrong
  // one, so the kind travels with the key.
  // The sales join's files (attribution, ambiguity, player index, redirects)
  // are football's: only football has sold data to join.
  if (S.id === 'football') {
    const AUTOISH = new Set(['autograph', 'memorabilia']);
    const subsetAmbiguous = {};
    for (const cl of checklists) {
      const owners = new Map();
      for (const x of (cl.sets || [])) {
        for (const c of (x.cards || [])) {
          const k = cardMemberKey(c);
          if (!owners.has(k)) owners.set(k, []);
          owners.get(k).push(x.category || '');
        }
      }
      const byKind = { auto: [], insert: [], variation: [] };
      for (const [k, cats] of owners) {
        if (cats.length < 2) continue;
        const set = new Set(cats);
        // An insert in the mix is the hard case and wins the classification: it
        // is the one a title's insert name has to resolve.
        if (set.has('insert')) byKind.insert.push(k);
        else if ([...set].some(c => AUTOISH.has(c))) byKind.auto.push(k);
        else byKind.variation.push(k);
      }
      const out = {};
      for (const [kind, list] of Object.entries(byKind)) if (list.length) out[kind] = list.sort();
      if (Object.keys(out).length) subsetAmbiguous[cl.id] = out;
    }

    for (const cl of checklists) {
      const sets = (cl.sets || []).filter(x => (x.cards || []).length >= MIN_SUBSET_CARDS);
      if (!sets.length) continue;
      const owners = new Map();
      for (const x of sets) {
        for (const c of (x.cards || [])) {
          const k = cardMemberKey(c);
          owners.set(k, (owners.get(k) || 0) + 1);
        }
      }
      // Grouped by subset, { slug: [keys] }, so each slug is written once
      // rather than once per card: keyed per card, the repeated slugs were a
      // third of the file and pushed it past what a Worker should load.
      // server.js inverts it back to key -> slug when it reads it.
      const m = {};
      for (const sub of (subsetIndex.get(cl.id) || [])) {
        if ((sub.set.cards || []).length < INDEX_MIN_SUBSET_CARDS) continue;
        for (const c of (sub.set.cards || [])) {
          const k = cardMemberKey(c);
          if (owners.get(k) === 1) (m[sub.slug] = m[sub.slug] || []).push(k);
        }
      }
      if (Object.keys(m).length) subsetAttribution[cl.id] = m;
    }
    fs.mkdirSync(path.join(DATA_DIR, 'subsets'), { recursive: true });
    // Packed for size. Keys are `player|number`, and the same players recur in
    // hundreds of products, so each player is written once in `players` and a
    // key becomes `<index>|<number>`; a subset's keys are one newline-joined
    // string. { players: [...], products: { id: { slug: "12|4\n97|5" } } }.
    // server.js (_attributionFor) and subset-attribution.test.js unpack it.
    const attrPlayers = [], attrIdx = new Map();
    const packed = {};
    for (const [id, groups] of Object.entries(subsetAttribution)) {
      packed[id] = {};
      for (const [slug, keys] of Object.entries(groups)) {
        packed[id][slug] = keys.map(k => {
          const at = k.lastIndexOf('|');
          const pl = k.slice(0, at);
          if (!attrIdx.has(pl)) { attrIdx.set(pl, attrPlayers.length); attrPlayers.push(pl); }
          return `${attrIdx.get(pl)}|${k.slice(at + 1)}`;
        }).join('\n');
      }
    }
    fs.writeFileSync(path.join(DATA_DIR, 'subsets', 'attribution.json'),
      JSON.stringify({ players: attrPlayers, products: packed }) + '\n');
    fs.writeFileSync(path.join(DATA_DIR, 'subsets', 'ambiguous.json'),
      JSON.stringify(subsetAmbiguous) + '\n');

    fs.mkdirSync(path.join(DATA_DIR, 'players'), { recursive: true });
    fs.writeFileSync(path.join(DATA_DIR, 'players', 'redirects.json'), JSON.stringify(redirects) + '\n');
    fs.writeFileSync(path.join(DATA_DIR, 'players', 'index.json'), JSON.stringify({
      generated: new Date().toISOString().slice(0, 10),
      minCards: MIN_CARDS, minSets: MIN_SETS, indexMinCards: INDEX_MIN_PLAYER_CARDS,
      mergedSpellings: merged.length,
      players: eligible.map(p => ({
        name: p.name, slug: p.slug, cards: p.cards.length, sets: p.setIds.size,
        // Built either way; only these are in the sitemap.
        indexable: isIndexed('player', p.slug),
      })),
    }) + '\n');
  }
  emit(`${S.base}/teams/`, () => buildTeamsHub(builtTeams));
  const urls = buildSitemap(checklists, eligible, teams, years, subsetIndex);

  console.log(`  wrote ${pagesWritten} pages (of ${checklists.length} products, ${subsetTotal} sets, ${eligible.length} players, ${teams.length} teams, ${years.length} year hubs, 3 hubs) + sitemap`);
  console.log(`  total generated HTML: ${(bytes / 1024 / 1024).toFixed(1)} MB`);
  {
    const { withAds, withoutAds } = _adsStats;
    const total = withAds + withoutAds;
    console.log(ADSENSE_CLIENT
      ? `  AdSense: ${withAds}/${total} pages carry the tag `
        + `(${total ? Math.round((withAds / total) * 100) : 0}%) — `
        + `the indexable ones; ${withoutAds} noindexed pages carry none; `
        + `${_adsStats.units || 0} hand-placed ad units`
      : '  AdSense: disabled (ADSENSE_CLIENT empty)');
  }
  return urls;
}

function main() {
  const sports = [];
  for (const cfg of SPORT_CONFIGS) {
    if (!fs.existsSync(cfg.dir)) continue;
    S = cfg;
    sports.push({ cfg, ctx: prepareSport() });
  }
  planIndex(sports);
  const urls = [];
  for (const { cfg, ctx } of sports) {
    S = cfg;
    urls.push(...buildSport(ctx));
  }
  // The Huddle AI page (public/ai.html), a hand-written page worth indexing.
  urls.push(`  <url>\n    <loc>${SITE}/ai</loc>\n    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>\n  </url>`);
  // The affiliate program page (public/affiliate.html), shared by creators.
  urls.push(`  <url>\n    <loc>${SITE}/affiliate</loc>\n    <changefreq>monthly</changefreq>\n    <priority>0.5</priority>\n  </url>`);
  // The Spanish welcome page (public/es.html).
  urls.push(`  <url>\n    <loc>${SITE}/es</loc>\n    <changefreq>monthly</changefreq>\n    <priority>0.5</priority>\n  </url>`);
  if (BUILT.size > PAGE_CAP) throw new Error(`${BUILT.size} pages planned, over the ${PAGE_CAP} cap`);
  // What was built, for the Worker: a generated address not on this list
  // answers 404 rather than the app shell (worker.js isBuiltPage).
  fs.writeFileSync(path.join(PUBLIC_DIR, 'data', 'built-pages.json'), JSON.stringify([...BUILT].sort()) + '\n');
  // What was not built, for IndexNow (scripts/indexnow-submit.js --dead): these
  // addresses answer 404 now, and Bing asks to be told rather than find out by
  // crawling tens of thousands of them. Build output, not committed.
  const unbuilt = [...PLANNED].filter(p => !BUILT.has(p)).sort();
  fs.mkdirSync(path.join(__dirname, '..', '.cache'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', '.cache', 'unbuilt-pages.json'), JSON.stringify(unbuilt) + '\n');
  console.log(`unbuilt: ${unbuilt.length} generated addresses answer 404 (.cache/unbuilt-pages.json)`);
  fs.writeFileSync(path.join(PUBLIC_DIR, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  console.log(`sitemap: ${urls.length} indexable URLs across every sport`);
  console.log('  done.');
}

main();
