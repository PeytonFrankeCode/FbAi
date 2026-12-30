// Searches are for people (Dec 30, 2026): crawlers had used twice the day's
// 5,000 eBay calls by mid-morning, and cost $4 a day in sales-table reads.
'use strict';
process.env.NODE_ENV = 'test'; process.env.CF_WORKER = '1'; process.env.USE_MOCK_DATA = 'true';
const fs = require('fs'), path = require('path');
let failures = 0;
const check = (l, ok, d) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${l}${d ? '  — ' + d : ''}`); if (!ok) failures++; };
const ROOT = path.join(__dirname, '..'), S = require('../server'), T = require('../traffic-core');
(async () => {
  const server = S.app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
  let ip = 1;
  const get = async (p, kind) => { const r = await fetch(base + p, { headers: { 'user-agent': 'Mozilla/5.0', 'cf-connecting-ip': `198.51.100.${ip++}`, ...(kind ? { 'x-visitor-kind': kind } : {}) } });
    return { status: r.status, body: await r.json().catch(() => ({})) }; };
  const stopped = (r) => r.status === 200 && r.body.rateLimited === true && r.body.results.length === 0 && /Live eBay listings|Searches are for people/.test(r.body.rateLimitMessage);
  try {
    const live = ['/api/search', '/api/direct-search', '/api/variants', '/api/marketplace'];
    for (const p of live) {
      for (const kind of ['declaredBot', 'noUa', 'datacenter', 'verifiedBot', 'blockedBot']) check(`${p}: no live search for ${kind}`, stopped(await get(p + '?q=patrick+mahomes', kind)));
      check(`${p}: a person is answered as before`, !stopped(await get(p + '?q=patrick+mahomes', 'human')));
      check(`${p}: so is a request with no kind (local, tests)`, !stopped(await get(p + '?q=patrick+mahomes')));
    }
    check('another case or a trailing slash is no way around', stopped(await get('/API/Direct-Search/?q=patrick+mahomes', 'datacenter')));
    for (const p of live.slice(0, 3)) {
      check(`${p}: a crawler gets no sold search either`, stopped(await get(p + '?q=patrick+mahomes&mode=sold', 'verifiedBot')) && stopped(await get(p + '?q=patrick+mahomes&mode=sold', 'declaredBot')));
      check(`${p}: sold prices still answer someone on a VPN`, !stopped(await get(p + '?q=patrick+mahomes&mode=sold', 'datacenter')));
    }
    check('price estimates: not for crawlers, still for a VPN', stopped(await get('/api/price-estimate?q=patrick+mahomes', 'verifiedBot')) && !stopped(await get('/api/price-estimate?q=patrick+mahomes', 'datacenter')));
    const robots = fs.readFileSync(path.join(ROOT, 'public', 'robots.txt'), 'utf8');
    check('robots.txt keeps the AI crawler off searches, and leaves link previews alone', /User-agent: meta-externalagent\nDisallow: \/api\/\nDisallow: \/\*\?q=/.test(robots) && !/^User-agent: facebookexternalhit/m.test(robots) && /User-agent: \*\nAllow: \/\nDisallow: \/api\/search/.test(robots));
    check('marketplace has no sold mode to hide behind', stopped(await get('/api/marketplace?q=patrick+mahomes&mode=sold', 'datacenter')));

    const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8'), worker = fs.readFileSync(path.join(ROOT, 'worker.js'), 'utf8');
    const list = (s) => (/EBAY_LIVE_PATHS = (?:new Set\()?\[([^\]]+)\]/.exec(s) || [])[1];
    check('the Worker marks the same paths the server guards', list(src) && list(src) === list(worker));
    check('a passed reCAPTCHA lets a VPN user through on /api/search', /kind === 'datacenter' && \(req\.captchaPassed/.test(src) && (src.match(/req\.captchaPassed = true/g) || []).length === 2);
    const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';
    for (const [asn, asOrg] of [[55286, 'B2 Net Solutions Inc.'], [52393, 'Mexico ISP'], [266827, 'BohoBeach Club'], [62904, 'CyberGate Web Solutions']]) check(`${asOrg} is not people`, T.classify({ ua: chrome, asn, asOrg }) === 'datacenter');
    for (const [asn, asOrg] of [[7922, 'Comcast Cable Communications, LLC'], [6079, 'RCN'], [13335, 'Cloudflare London, LLC']]) check(`${asOrg} still is`, T.classify({ ua: chrome, asn, asOrg }) === 'human');
  } catch (e) { check('no error', false, e.stack); }
  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nall live eBay search checks passed');
  process.exit(failures ? 1 : 0);
})();
