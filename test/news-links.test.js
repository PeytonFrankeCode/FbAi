// Articles and player pages link to each other, and articles say who wrote
// them and may be shown with a large picture (owner, Dec 2026: "get our news
// better rankings").
'use strict';
const fs = require('fs'), path = require('path');
let failures = 0;
const check = (l, ok, d) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${l}${!ok && d ? '  — ' + d : ''}`); if (!ok) failures++; };
const NEWS_FILE = path.join(__dirname, '..', 'data', 'news.json');
const had = fs.existsSync(NEWS_FILE) ? fs.readFileSync(NEWS_FILE) : null;
require(path.join(__dirname, '..', 'db.js')).getNflDb = () => null;
process.env.ADMIN_PASSWORD = 'test-key-for-news-links'; process.env.CF_WORKER = '1';
const S = require('../server.js'), Q = require('../qb-report.js');
(async () => {
  const server = S.app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p) => (await fetch(base + p, { headers: { 'user-agent': 'Mozilla/5.0' } })).text();
  const post = (b) => fetch(base + '/api/admin/news', { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-key': process.env.ADMIN_PASSWORD }, body: JSON.stringify(b) });
  try {
    await post({ title: 'Test: Why I’m Still Buying Bo Nix', body: 'He is good.\n\nPatrick Mahomes is better. Nobody beats Patrick Mahomes.\n\nDrake Maye came up once.', status: 'published' });
    await post({ title: 'Test: a draft on Bo Nix', body: 'Bo Nix', status: 'draft' });
    const html = await get('/news/test-why-im-still-buying-bo-nix');
    check('an article links to the player in its title, and one it keeps naming', html.includes('<a href="/players/bo-nix/">Bo Nix card prices</a>') && /<a href="\/players\/patrick-mahomes[a-z-]*\/">Patrick Mahomes/.test(html), html.slice(html.indexOf('story-links"><h2'), html.indexOf('story-links"><h2') + 500));
    check('  ...but not one mentioned in passing', !html.includes('/players/drake-maye'));
    check('  ...and to other stories, never itself', html.includes('<a href="/news/' + Q.SLUG + '">') && !html.includes('<a href="/news/test-why-im-still-buying-bo-nix">'));
    const ld = JSON.parse(html.match(/application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    check('the author is the organization, not a person named after it, and the publisher has a logo', ld.author['@type'] === 'Organization' && ld.publisher.logo && /logo-dark\.png$/.test(ld.publisher.logo.url));
    check('Google may show the picture large', /content="index, follow, max-image-preview:large"/.test(html));
    const nix = S.newsForPlayer('bo-nix');
    check('the player page gets the article and the data report, and no draft', nix.some(a => a.url === '/news/test-why-im-still-buying-bo-nix') && nix.some(a => a.url === '/news/' + Q.SLUG) && !nix.some(a => /draft/.test(a.url)), JSON.stringify(nix));
    check('  ...with or without a II on the name', S.newsForPlayer('patrick-mahomes-ii').length === 1);
    check('  ...and nothing for a passing mention, a namesake or nobody', !S.newsForPlayer('drake-maye').some(a => /test-why/.test(a.url)) && !S.newsForPlayer('bo-nix-2').length && S.newsForPlayerHtml('joe-nobody') === '');
    check('  ...escaped', !/<script/.test(S.newsForPlayerHtml('bo-nix')) && /^<section class="lp-news">/.test(S.newsForPlayerHtml('bo-nix')));
    const map = await get('/sitemap-news.xml');
    check('a story under two days old carries the Google News tags', /xmlns:news=/.test(map) && /test-why-im-still-buying-bo-nix<\/loc>[^\n]*<news:news>/.test(map));
    check('  ...and robots.txt lists the news sitemap', /^Sitemap: https:\/\/thecardhuddle\.com\/sitemap-news\.xml$/m.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'robots.txt'), 'utf8')));
    check('the news page says what it is', /<h1>Football Card News<\/h1>/.test(await get('/news')));
    const w = fs.readFileSync(path.join(__dirname, '..', 'worker.js'), 'utf8');
    check('the Worker puts them under the prices', /newsForPlayerHtml \} = await init\(env\)/.test(w) && (w.match(/newsForPlayerHtml/g) || []).length >= 5);
  } finally { server.close(); if (had) fs.writeFileSync(NEWS_FILE, had); else fs.rmSync(NEWS_FILE, { force: true }); }
  console.log(failures ? `\n${failures} check(s) failed` : '\nall news-links checks passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('THREW', e); process.exit(1); });
