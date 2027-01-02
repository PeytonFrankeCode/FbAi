// Who is visiting: counted at the very front of the Worker, for EVERY request.
//
// The old tally lived in the Express layer, which two things kept blind:
//   1. Pages and assets are served by the ASSETS binding before Express runs,
//      so page views — where bot traffic lands — were never counted at all.
//   2. It kept its counts in each isolate's memory and was flushed only by the
//      cron, which runs in an isolate that serves no visitors: every flush
//      wrote ~0, and the report read "1 request today".
//
// Here each isolate keeps a running tally for the day and writes it to its OWN
// KV key at most once a minute (no shared key, so isolates never overwrite each
// other); the report sums the keys. Pure apart from the tally object, so the
// tests drive it directly.
//
// What is recorded is what tells a bot from a person: the network it came from
// (ASN and its owner — people arrive from home and mobile ISPs, most bots from
// cloud datacentres), the country, whether it says it is a bot, and whether
// Cloudflare knows it as a verified crawler (Googlebot, Bingbot...).

// Cloud and hosting networks. A visitor from one of these is almost always a
// program: people browse from ISPs, not from AWS. Search-engine crawlers also
// live here (Google 15169, Microsoft 8075), which is why a verified bot is
// never counted as a datacentre visitor.
const DATACENTER_ASNS = new Map([
  [16509, 'Amazon AWS'], [14618, 'Amazon AWS'], [8987, 'Amazon AWS'],
  [15169, 'Google'], [396982, 'Google Cloud'], [19527, 'Google'],
  [8075, 'Microsoft Azure'], [8068, 'Microsoft'],
  [14061, 'DigitalOcean'], [16276, 'OVH'], [24940, 'Hetzner'], [213230, 'Hetzner'],
  [63949, 'Akamai/Linode'], [20473, 'Vultr'], [51167, 'Contabo'], [12876, 'Scaleway'],
  [60781, 'Leaseweb'], [28753, 'Leaseweb'], [9009, 'M247'], [31898, 'Oracle Cloud'],
  [45102, 'Alibaba Cloud'], [37963, 'Alibaba Cloud'], [132203, 'Tencent Cloud'], [45090, 'Tencent Cloud'],
  [136907, 'Huawei Cloud'], [55990, 'Huawei Cloud'], [138915, 'Kaopu Cloud'], [135377, 'UCloud'],
  [36352, 'ColoCrossing'], [53667, 'FranTech/BuyVM'], [46844, 'Sharktech'], [62567, 'DigitalOcean'],
  [396356, 'Latitude.sh'], [212238, 'Datacamp/CDN77'], [60068, 'Datacamp/CDN77'], [40021, 'Contabo US'],
  [174, 'Cogent'], [3223, 'Voxility'], [49981, 'WorldStream'], [202425, 'IP Volume'],
  // Nov 11 2026: a wave of browser-looking page views, ads shown, 1.4k views
  // at $0.04 RPM. Every one of these hosting and proxy networks was counted as
  // a person. (The audit read the visitor tallies straight from KV.)
  [203466, 'INTROSERV'], [207990, 'HostRoyale'], [203020, 'HostRoyale'], [30058, 'FDCservers/code200'],
  [10557, 'UAB code200'], [214483, 'RapidSeedbox'], [11798, 'Ace Data Centers'], [46261, 'Aventice'],
  // Nov 12: company networks people do not browse from (Meta's fetchers with a
  // browser user agent, Yandex's crawlers).
  [32934, 'Meta Platforms'], [13238, 'Yandex'],
  // Dec 26 2026: 20,362 loads in twelve hours, nearly all of them the home
  // page, counted as people (the day before had 1,279 in all).
  [402944, 'EGIHosting'], [62874, 'Web2Objects'],
  // Dec 29 2026: 3,264 "human" page views by noon UTC against about 1,000 in
  // a whole normal day, nearly all the home page from US hosts.
  [397731, 'BigTip'], [400463, 'DynaNode'],
  // Dec 30 2026: Server Mania's network under its other name.
  [55286, 'B2 Net Solutions/Server Mania'],
  // Home page only, never the calls a real page makes.
  [52393, 'Mexico ISP'], [266827, 'BohoBeach Club'], [62904, 'CyberGate Web Solutions'],
]);

// A network the list has not met yet, known by its own name: people browse
// from ISPs and phone carriers, not from a "hosting" or "server" company. The
// words are the ones hosting companies name themselves with; an ISP's name
// carries none of them. "hosting" also counts at the end of a longer word
// ("EGIHosting"), which a whole-word match let through. Cloudflare (13335) is left out on purpose: iCloud
// Private Relay and WARP put real iPhone users on it.
// The last two are server companies whose names say nothing, renting addresses
// across other owners' networks, so a network number alone misses them (Jan 2 2027).
const HOSTING_ORG = /hosting\b|\b(hostroyale|host(ers?)?|servers?|data ?cent(er|re)s?|dedicated|vps|colo(cation)?|seedbox|proxy|proxies|cloud)\b|code200|introserv|datacamp|leaseweb|hetzner|contabo|ovh|linode|vultr|choopa|traffictransitsolution|web2objects/i;
const isHostingOrg = (org) => !!org && HOSTING_ORG.test(String(org));

const BOT_UA = /bot|crawl|spider|slurp|bingpreview|headless|phantom|puppeteer|playwright|selenium|curl|wget|python-requests|python-urllib|aiohttp|httpclient|scrapy|axios|go-http|java\/|okhttp|libwww|node-fetch|undici|feedfetcher|facebookexternalhit|embedly|semrush|ahrefs|mj12|dotbot|petalbot|dataforseo|bytespider|gptbot|claudebot|ccbot|perplexity|amazonbot|applebot|yandex|baiduspider|sogou|keenable/i;

// A browser name no browser sends. Chrome and everything built on it says
// "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/..."; the Dec 29 2026 wave
// left the middle out, or sent "Mozilla/5.0" and nothing else. This catches
// them on any network, Cloudflare's included, where the owner's name cannot.
const FAKE_BROWSER = /^Mozilla\/5\.0$|AppleWebKit\/[\d.]+ Chrome\//;

// SEO-tool and scraper crawlers: they index the site for other people's
// tools and send no visitors. Live, DotBot (Moz, on Wowrack) loaded the home
// page 123 times in 20 minutes — over half of all page views — and, being a
// Cloudflare-verified crawler, was served full pages with the ad tag. These
// get a 403 everywhere but robots.txt (which disallows them by name, for the
// ones that honour it). Search engines and AI assistants are not on the list:
// they can send people.
const BLOCKED_BOTS = ['DotBot', 'AhrefsBot', 'SemrushBot', 'MJ12bot', 'BLEXBot', 'DataForSeoBot', 'PetalBot',
  'Barkrowler', 'serpstatbot', 'Bytespider', 'SeekportBot', 'MegaIndex', 'ZoominfoBot', 'Linguee', 'ImagesiftBot'];
const BLOCKED_UA = new RegExp(BLOCKED_BOTS.join('|'), 'i');
const isBlockedBot = (ua) => BLOCKED_UA.test(String(ua || ''));

const LIMIT = 80;          // keys kept per breakdown, so a botnet cannot grow memory
// At most one KV write per isolate a minute (on the first request, then when a
// minute has passed): tail loss per isolate is under a minute, and the write
// volume stays well inside Workers Paid's KV allowance.
const FLUSH_MS = 60000;

// The headline counts, in the order a KV key's metadata carries them.
// humanPages (Dec 2026): page views by people, the figure to set beside
// AdSense's page views. Last, so older keys' metadata still lines up.
const TALLY_COUNTS = ['total', 'pages', 'api', 'assets', 'verifiedBot', 'declaredBot', 'datacenter', 'human', 'noUa', 'blockedBot', 'humanPages'];

function newTally(day) {
  return { day, total: 0, pages: 0, api: 0, assets: 0,
           verifiedBot: 0, declaredBot: 0, datacenter: 0, human: 0, noUa: 0, blockedBot: 0, humanPages: 0,
           byAsn: {}, byCountry: {}, byUa: {}, byPath: {}, byKindCountry: {} };
}

// What kind of visitor this is, in order of how sure we are.
function classify({ ua = '', asn = null, asOrg = '', verifiedBot = false }) {
  if (isBlockedBot(ua)) return 'blockedBot';
  if (verifiedBot) return 'verifiedBot';
  if (!ua) return 'noUa';
  if (BOT_UA.test(ua) || FAKE_BROWSER.test(ua.trim())) return 'declaredBot';
  if (asn != null && DATACENTER_ASNS.has(Number(asn))) return 'datacenter';
  if (Number(asn) !== 13335 && isHostingOrg(asOrg)) return 'datacenter';
  return 'human';
}

function pathKind(p) {
  if (p.startsWith('/api/')) return 'api';
  if (/\.[a-z0-9]{2,5}$/i.test(p) && !/\.html$/i.test(p)) return 'assets';
  return 'pages';
}

const bump = (obj, k, n = 1) => {
  if (obj[k] !== undefined || Object.keys(obj).length < LIMIT) obj[k] = (obj[k] || 0) + n;
};

// info: { day, path, ua, asn, asOrg, country, verifiedBot }
function noteRequest(t, info) {
  if (t.day !== info.day) Object.assign(t, newTally(info.day));
  const kind = classify(info);
  const pk = pathKind(info.path || '/');
  t.total++;
  t[pk]++;
  t[kind]++;
  // Pages are what bots inflate and what ads are paid on, so the breakdowns
  // are of page views; the totals above still count everything.
  if (pk !== 'pages') return kind;
  if (kind === 'human') t.humanPages++;
  const asnKey = info.asn != null ? `${info.asn} ${String(info.asOrg || DATACENTER_ASNS.get(Number(info.asn)) || '').slice(0, 40)}`.trim() : '(unknown)';
  bump(t.byAsn, asnKey);
  bump(t.byCountry, info.country || '??');
  bump(t.byUa, info.ua ? info.ua.slice(0, 70) : '(none)');
  bump(t.byPath, String(info.path || '/').slice(0, 80));
  bump(t.byKindCountry, `${kind} ${info.country || '??'}`);
  return kind;
}

// Sum the isolates' tallies for a day into one report.
function mergeTallies(tallies) {
  const out = newTally(tallies[0] ? tallies[0].day : '');
  for (const t of tallies) {
    for (const k of TALLY_COUNTS) out[k] += t[k] || 0;
    for (const b of ['byAsn', 'byCountry', 'byUa', 'byPath', 'byKindCountry']) {
      for (const [k, n] of Object.entries(t[b] || {})) out[b][k] = (out[b][k] || 0) + n;
    }
  }
  const top = (o, n = 25) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, hits]) => ({ name, hits }));
  return {
    day: out.day, isolates: tallies.length,
    requests: out.total, pages: out.pages, api: out.api, assets: out.assets, humanPages: out.humanPages,
    visitors: { human: out.human, datacenter: out.datacenter, declaredBot: out.declaredBot, noUa: out.noUa, verifiedBot: out.verifiedBot, blockedBot: out.blockedBot },
    botShare: out.total ? Math.round((1 - out.human / out.total) * 1000) / 10 : null,
    topNetworks: top(out.byAsn), topCountries: top(out.byCountry), topUserAgents: top(out.byUa),
    topPaths: top(out.byPath), byKindAndCountry: top(out.byKindCountry, 40),
  };
}

module.exports = { TALLY_COUNTS, BLOCKED_BOTS, isBlockedBot, DATACENTER_ASNS, isHostingOrg, BOT_UA, FLUSH_MS, newTally, classify, noteRequest, mergeTallies, pathKind };
