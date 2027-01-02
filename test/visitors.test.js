// Visitors are counted at the front of the Worker, for every request.
//
// The old tally sat behind the ASSETS binding (so no page view ever reached
// it) and was flushed from the cron's isolate (so it always wrote ~0): the
// report read "1 request today" while bots crawled the site. This checks the
// counting itself and that the Worker counts before it routes anything.
const fs = require('fs');
const path = require('path');
const T = require(path.join(__dirname, '..', 'traffic-core.js'));

let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
};

check('a phone on a home ISP is a person', T.classify({ ua: 'Mozilla/5.0 (iPhone)', asn: 7922 }) === 'human');
check('a browser-looking visitor from AWS is a datacentre visitor', T.classify({ ua: 'Mozilla/5.0 (Windows NT 10.0)', asn: 16509 }) === 'datacenter');
// Nov 11 2026: a wave from hosting and proxy networks the list did not have
// was counted as people and shown ads (1.4k views, $0.04 RPM).
{
  const W = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
  const wave = [[203466, 'INTROSERV d.o.o.'], [207990, 'HostRoyale Technologies Pvt Ltd'], [203020, 'RI Networks Pvt. Ltd.'],
    [30058, 'Private Customer'], [10557, 'UAB code200'], [214483, 'RapidSeedbox Ltd'], [11798, 'Ace Data Centers II, LLC'], [46261, 'Aventice LLC']];
  const missed = wave.filter(([asn, org]) => T.classify({ ua: W, asn, asOrg: org }) !== 'datacenter');
  check('the Nov 11 wave\'s hosting and proxy networks are not people', !missed.length, JSON.stringify(missed));
  check('  ...and a hosting network the list has never seen is known by its name',
    T.classify({ ua: W, asn: 999001, asOrg: 'Fast VPS Hosting LLC' }) === 'datacenter' && T.classify({ ua: W, asn: 999002, asOrg: 'Example Cloud Servers' }) === 'datacenter');
  // Dec 26 2026: 20,362 home page loads counted as people: "EGIHosting" is one
  // word, and the name was only matched as a word of its own.
  const human = (asn, asOrg) => T.classify({ ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140', asn, asOrg }) === 'human';
  check('  ...and by a name that only ends in "hosting"', !human(402944, 'EGIHosting') && !human(64500, 'EGIHosting') && !human(64501, 'BlueHosting Inc'));
  const isps = [[7922, 'Comcast Cable Communications, LLC'], [21928, 'T-Mobile USA, Inc.'], [701, 'Verizon Business'], [7018, 'AT&T Services, Inc.'],
    [20115, 'Charter Communications Inc'], [812, 'Rogers Communications Canada Inc.'], [2856, 'British Telecommunications PLC'], [14593, 'Starlink'],
    [13335, 'Cloudflare, Inc.']];
  const lost = isps.filter(([asn, org]) => T.classify({ ua: W, asn, asOrg: org }) !== 'human');
  check('  ...while home ISPs, phone carriers and iCloud Private Relay (Cloudflare) stay people', !lost.length, JSON.stringify(lost));
}
{
  // Dec 29 2026: US hosts loading the home page, counted as people and shown ads.
  const real = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
  check('BigTip and DynaNode are hosts, not people', T.classify({ ua: real, asn: 397731, asOrg: 'BigTip, Inc.' }) === 'datacenter' && T.classify({ ua: real, asn: 400463, asOrg: 'DynaNode LLC' }) === 'datacenter');
  // Jan 2 2027: server companies renting addresses on several owners' networks.
  check('TrafficTransitSolution and Web2Objects are hosts on any network', [[26548, 'TrafficTransitSolution LLC'], [35830, 'TrafficTransitSolution LLC'], [3257, 'Web2Objects LLC']].every(([asn, asOrg]) => T.classify({ ua: real, asn, asOrg }) === 'datacenter'));
  check('the home ISPs beside them stay people', [[6079, 'RCN'], [7922, 'Comcast Cable Communications, LLC'], [13335, 'SpaceX Services, Inc.'], [3257, 'GTT Communications Inc.']].every(([asn, asOrg]) => T.classify({ ua: real, asn, asOrg }) === 'human'));
  check('a half-written Chrome name is a bot, on any network', T.classify({ ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36', asn: 13335 }) === 'declaredBot' && T.classify({ ua: 'Mozilla/5.0', asn: 7922 }) === 'declaredBot');
  const people = [real, real + ' Edg/143.0.0.0', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 14; SM-S921U; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36', 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'];
  check('...and real Chrome, Edge, Safari, iPhone, Android app and Firefox are still people', people.every(ua => T.classify({ ua, asn: 7922 }) === 'human' && T.classify({ ua, asn: 13335, asOrg: 'Cloudflare, Inc.' }) === 'human'));
}
check('python-requests says it is a bot', T.classify({ ua: 'python-requests/2.31', asn: 14061 }) === 'declaredBot');
check('Googlebot verified by Cloudflare is not a datacentre bot, though it comes from Google\'s network',
  T.classify({ ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)', asn: 15169, verifiedBot: true }) === 'verifiedBot');
check('SEO-tool crawlers are blocked, even when Cloudflare verifies them',
  T.classify({ ua: 'Mozilla/5.0 (compatible; DotBot/1.2; +https://opensiteexplorer.org/dotbot)', asn: 23033, verifiedBot: true }) === 'blockedBot'
  && T.classify({ ua: 'Mozilla/5.0 (compatible; AhrefsBot/7.0)', asn: 16276 }) === 'blockedBot');
check('  ...but not search engines or AI assistants', T.classify({ ua: 'Mozilla/5.0 (compatible; bingbot/2.0)', asn: 8075, verifiedBot: true }) === 'verifiedBot'
  && T.classify({ ua: 'Mozilla/5.0 (compatible; ChatGPT-User/1.0)', asn: 8075, verifiedBot: true }) === 'verifiedBot');
const robots = fs.readFileSync(path.join(__dirname, '..', 'public', 'robots.txt'), 'utf8');
check('  ...and robots.txt disallows each of them by name', T.BLOCKED_BOTS.filter(b => b !== 'Linguee')
  .every(b => new RegExp(`User-agent: ${b}\\nDisallow: /`).test(robots)) && /User-agent: \*\nAllow: \//.test(robots));
check('no user agent at all is its own kind', T.classify({ ua: '', asn: 7922 }) === 'noUa');

const day = '2026-09-27';
const a = T.newTally(day), b = T.newTally(day);
T.noteRequest(a, { day, path: '/', ua: 'Mozilla/5.0 (iPhone)', asn: 7922, asOrg: 'Comcast', country: 'US' });
T.noteRequest(a, { day, path: '/players/bo-nix/', ua: 'Mozilla/5.0 (Windows)', asn: 16509, asOrg: 'AMAZON-02', country: 'US' });
T.noteRequest(b, { day, path: '/', ua: 'Mozilla/5.0 (X11)', asn: 45102, asOrg: 'Alibaba', country: 'SG' });
T.noteRequest(b, { day, path: '/app.js', ua: 'Mozilla/5.0 (X11)', asn: 45102, asOrg: 'Alibaba', country: 'SG' });
T.noteRequest(b, { day, path: '/api/search', ua: 'curl/8', asn: 14061, country: 'NL' });
const r = T.mergeTallies([a, b]);
check('isolates are summed', r.requests === 5 && r.isolates === 2 && r.pages === 3 && r.assets === 1 && r.api === 1, JSON.stringify({ req: r.requests, pages: r.pages }));
check('visitors are split by kind', r.visitors.human === 1 && r.visitors.datacenter === 3 && r.visitors.declaredBot === 1, JSON.stringify(r.visitors));
check('page views are broken down by network and country', r.topNetworks.some(x => x.name === '45102 Alibaba' && x.hits === 1)
  && r.topCountries.some(x => x.name === 'SG'), JSON.stringify(r.topNetworks));
check('people\'s page views are counted on their own, for AdSense to be read against',
  r.humanPages === 1 && T.TALLY_COUNTS[T.TALLY_COUNTS.length - 1] === 'humanPages',
  `${a.humanPages + b.humanPages} people page views`);
check('  ...and the daily report (?days=) sums them per day, null before they were counted',
  /url\.searchParams\.get\('days'\)/.test(fs.readFileSync(path.join(__dirname, '..', 'worker.js'), 'utf8'))
    && /humanPages: hasHp \? c\.humanPages : null/.test(fs.readFileSync(path.join(__dirname, '..', 'worker.js'), 'utf8')));
const c = T.newTally('2026-09-26');
T.noteRequest(c, { day: '2026-09-27', path: '/', ua: 'x', asn: 1 });
check('a new day starts a new tally', c.day === '2026-09-27' && c.total === 1);

const worker = fs.readFileSync(path.join(__dirname, '..', 'worker.js'), 'utf8');
const fetchAt = worker.indexOf('async fetch(request, env, ctx)');
const countAt = worker.indexOf('_countVisitor(request, url, env, ctx)', fetchAt);
const assetsAt = worker.indexOf('env.ASSETS.fetch(request)', fetchAt);
check('the Worker counts every request before it serves pages or assets', fetchAt > 0 && countAt > fetchAt && countAt < assetsAt);
check('  ...and each isolate writes its own key, not a shared one', /\$\{VISITORS_PREFIX\}\$\{_visitors\.day\}:\$\{_isolateId\}/.test(worker));
check('blocked crawlers get a 403 everywhere but robots.txt', /visitorKind === 'blockedBot' && url\.pathname !== '\/robots\.txt'/.test(worker)
  && worker.indexOf("visitorKind === 'blockedBot'") < worker.indexOf('env.ASSETS.fetch(request)'));
check('the visitors report is admin only', /key !== env\.ADMIN_PASSWORD/.test(worker));

(async () => {
  const { NO_TAGS_FOR, BotTagRemover, stripsTags } = await import(path.join(__dirname, '..', 'worker.js'));
  check('bots, datacentre visitors and verified crawlers lose the ad and analytics tags; people keep them',
    ['declaredBot', 'noUa', 'datacenter', 'verifiedBot'].every(k => NO_TAGS_FOR.has(k)) && !NO_TAGS_FOR.has('human'));
  const macChrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  check("  ...Bing's renderer, a verified bot with a browser user agent, is stripped",
    stripsTags('verifiedBot', macChrome) && !stripsTags('human', macChrome));
  check("  ...but Google's ad crawlers still see the AdSense code",
    !stripsTags('verifiedBot', 'Mediapartners-Google') && !stripsTags('verifiedBot', 'Mozilla/5.0 (compatible; AdsBot-Google; +http://www.google.com/adsbot.html)'));
  const r = new BotTagRemover();
  const el = (src) => ({ removed: false, getAttribute: (k) => (k === 'src' ? src : null), remove() { this.removed = true; } });
  const ads = el('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1');
  const ga = el('https://www.googletagmanager.com/gtag/js?id=G-37RKDTRBCH');
  const app = el('/app.js?v=1');
  [ads, ga, app].forEach(e => r.element(e));
  check('  ...the AdSense and Analytics scripts come off, the app does not', ads.removed && ga.removed && !app.removed && r.removed === 2);
  check('  ...applied to HTML pages by visitor kind', /if \(stripsTags\(visitorKind, request\.headers\.get\('user-agent'\)\)\) \{\s*out = new HTMLRewriter\(\)\.on\('script\[src\], script\[data-ga\], script\[data-ad-src\]', new BotTagRemover\(\)\)/.test(worker));
  // Analytics loads on a person's first action, from an inline loader; it
  // comes off for bots too.
  const loader = { removed: false, getAttribute: (k) => (k === 'data-ga' ? '' : null), remove() { this.removed = true; } };
  const plain = { removed: false, getAttribute: () => null, remove() { this.removed = true; } };
  r.element(loader); r.element(plain);
  check('  ...the analytics loader comes off too, other inline scripts stay', loader.removed && !plain.removed);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  check('Analytics waits for a person: no gtag.js on load, a loader that starts on a trusted tap, touch, wheel or key (not a scroll or mouse move, which a script or bot can fake)',
    !/<script[^>]*src="https:\/\/www\.googletagmanager\.com\/gtag\/js/.test(html) && /<script data-ga>/.test(html)
      && /e\.isTrusted === false/.test(html) && /var ON = \['pointerdown', 'touchstart', 'keydown', 'wheel'\];/.test(html) && !/var ON = \[[^\]]*'scroll'/.test(html)
      && /held\.forEach/.test(html));
  // Ads wait for a person (Nov 12 2026: US bots on home internet loading the
  // home page, ads shown, AdSense RPM $0.04). AdSense's pause switch holds ad
  // requests until a real tap, touch, key, wheel turn or mouse move.
  {
    const root = path.join(__dirname, '..');
    const pages = ['index', 'about', 'contact', 'methodology', 'privacy'].map(n => [n, fs.readFileSync(path.join(root, 'public', n + '.html'), 'utf8')]);
    const ungated = pages.filter(([, h]) => !/<script data-adgate>[^<]*pauseAdRequests=1[^<]*isTrusted===false[^<]*pauseAdRequests=0[^<]*<\/script>\s*<script data-adfree>/.test(h)).map(([n]) => n);
    const lp = fs.readFileSync(path.join(root, 'scripts', 'build-landing-pages.js'), 'utf8');
    const sv = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    check('ad requests wait for a real tap, key or wheel on every page with ads', !ungated.length
      && /const AD_FREE_GUARD = AD_GATE \+/.test(lp) && /const NEWS_AD_TAG = `<script data-adgate>/.test(sv), JSON.stringify(ungated));
    // Nov 12, again: AdSense counts a page view when its script loads, so the
    // bots' page loads still showed up (2.76K views, 231 impressions). The
    // script itself now loads on the interaction, and a mouse move (which
    // bots fake) is no longer one.
    const eager = pages.filter(([, h]) => /<script async src="https:\/\/pagead2/.test(h) || !/<script async data-ad-src="https:\/\/pagead2/.test(h)).map(([n]) => n);
    check('  ...and the AdSense script itself loads only then, never on page load', !eager.length
      && !/<script async src="https:\/\/pagead2/.test(lp + sv) && /data-ad-src/.test(lp) && /data-ad-src/.test(sv), JSON.stringify(eager));
    check('  ...and a mouse move alone is not a person', pages.every(([, h]) => { const g = (h.match(/<script data-adgate>[^<]*/) || [''])[0]; return g && !/mousemove/.test(g) && /createElement\('script'\)/.test(g); }));
    // Bots that tap and type got past the interaction gate (Nov 2026, page
    // RPM falling), so ads also wait for an invisible Cloudflare Turnstile pass.
    // Nov 2026, later: AdSense counted 4 page views against 25 engaged ones,
    // so a Turnstile that gives no verdict (its script blocked, an error that
    // says nothing about the visitor, no answer 6 s after the tap) no longer
    // keeps the ads off: only a failed challenge (600xxx) does.
    const tsGate = (g) => /sitekey:K/.test(g) && /K='0x4AAAAAAGC2OD174V7F2qj1'/.test(g) && /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js\?render=explicit&onload=chTsGo/.test(g)
      && /if\(done\|\|!human\|\|!\(ok\|\|open\)\)return/.test(g) && /callback:function\(\)\{ok=true;load\(\)\}/.test(g)
      && /if\(\/\^600\/\.test\(c\)\)bad=true;else\{open='error';load\(\)\}/.test(g) && /s\.onerror=function\(\)\{open='noscript';load\(\)\}/.test(g)
      && /if\(bad\)\{tell\('bot'\);return\}open='timeout';load\(\)\},6000\)/.test(g) && /tell\(ok\?'ok':'open-'\+open\)/.test(g);
    check('  ...and only for a visitor Cloudflare Turnstile passes or cannot judge (a tap is not enough)', pages.every(([, h]) => tsGate((h.match(/<script data-adgate>[^<]*/) || [''])[0]))
      && tsGate(lp) && tsGate(sv));
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nall visitors checks passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
