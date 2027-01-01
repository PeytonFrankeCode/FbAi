// The young quarterback card report (owner, Dec 2026): the page, its figures
// and where it is listed.
'use strict';
process.env.NODE_ENV = 'test'; process.env.CF_WORKER = '1';
const fs = require('fs'), path = require('path');
let failures = 0;
const check = (l, ok, d) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${l}${d ? '  — ' + d : ''}`); if (!ok) failures++; };
const ROOT = path.join(__dirname, '..'), Q = require('../qb-report'), S = require('../server');
(async () => {
  const server = S.app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p) => { const r = await fetch(base + p, { headers: { 'user-agent': 'Mozilla/5.0' } }); return { status: r.status, text: await r.text() }; };
  try {
    const url = '/news/' + Q.SLUG, page = await get(url);
    check('the page is there, for search engines too', page.status === 200 && /content="index, follow, max-image-preview:large"/.test(page.text) && page.text.includes(`<link rel="canonical" href="https://thecardhuddle.com${url}">`));
    check('its title fits a search result, uncut', Q.TITLE.length <= 65 && page.text.includes(`<title>${Q.TITLE}</title>`));
    check('every player is there with their change and a link that exists', Q.QBS.every(q => page.text.includes(`/players/${q.slug}/`) && page.text.includes(Q.pct(q.change)) && fs.existsSync(path.join(ROOT, 'public/players', q.slug))));
    check('every figure clears the floors the page states', Q.QBS.every(q => q.cards >= 12 && q.sales.every(n => n >= 2 * q.cards) && q.silver[2] >= 7 && q.silver[3] >= 7));
    check('the words match the figures', Q.QBS.filter(q => q.change <= -25).length === 6 && Q.QBS.length === 8 && Q.QBS.filter(q => q.change > 0).length === 2);
    check('it credits The Card API and says how it was worked out', /The Card API/.test(page.text) && /same card in the same grade/.test(page.text));
    check('the chart for sharing is there, and is the page\'s picture', fs.existsSync(path.join(ROOT, 'public', Q.IMAGE)) && page.text.includes(`<meta property="og:image" content="https://thecardhuddle.com${Q.IMAGE}">`));
    for (const p of ['/news', '/api/news', '/sitemap-news.xml']) check(`${p} lists it once`, (await get(p)).text.split(Q.SLUG).length === 2);
    check('other article addresses still work as before', (await get('/news/not-a-real-article')).status === 404);
  } catch (e) { check('no error', false, e.stack); }
  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nall QB report checks passed');
  process.exit(failures ? 1 : 0);
})();
