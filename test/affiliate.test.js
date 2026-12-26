// The affiliate dashboard and the 24-hour partner cookie (owner, Nov 2026:
// "make affiliate a tab under the account that brings to a page that if
// approved shows all the stats ... and give the users cookies that stays for
// 24 hours in case they come back and buy something later").
'use strict';
process.env.NODE_ENV = 'test';
process.env.CF_WORKER = '1';
const path = require('path');
const fs = require('fs');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const ROOT = path.join(__dirname, '..');
const S = require(path.join(ROOT, 'server.js'));
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin';

(async () => {
  const server = S.app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
  let n = 40;
  const call = async (p, { method = 'GET', body, token, admin } = {}) => {
    const r = await fetch(base + p, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0',
      'cf-connecting-ip': `198.51.100.${n++ % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(admin ? { 'x-admin-key': process.env.ADMIN_PASSWORD } : {}) } });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  try {
    const stamp = Date.now().toString(36), maker = 'aff' + stamp, code = 'aff' + stamp, buyer = 'buyer' + stamp;
    check('the dashboard needs a sign-in', (await call('/api/partners/dashboard')).status === 401);
    const tok = (await call('/api/auth/register', { method: 'POST', body: { username: maker, password: 'secret123' } })).body.token;
    let r = await call('/api/partners/dashboard', { token: tok });
    check('someone not in the program gets the terms (with the 24-hour credit) to apply', r.status === 200 && r.body.partner === null && r.body.terms.cookieHours === 24 && r.body.terms.rate === 0.15);
    await call('/api/partners/apply', { method: 'POST', token: tok, body: { name: 'Aff', channel: 'https://youtube.com/@aff', payout: 'a@example.com', adult: true, agreeTerms: true } });
    r = await call('/api/partners/dashboard', { token: tok });
    check('...then sees the application pending, no stats yet', r.body.partner.status === 'pending' && !r.body.daily);
    await call('/api/admin/partners/decide', { method: 'POST', admin: true, body: { user: maker, approve: true, code } });
    r = await call('/api/partners/dashboard', { token: tok });
    const d = r.body;
    check('an approved partner gets the full dashboard: link, 30 days day by day, totals, sign-ups, this month', d.link.endsWith('/?ref=' + code) && Array.isArray(d.daily) && d.daily.length === 30
      && d.last30 && 'signupRate' in d.last30 && d.totals && d.signups && d.month && 'fans' in d.month && Array.isArray(d.earnings) && Array.isArray(d.payouts) && d.streamInfo && d.streamInfo.overlayUrl);

    // The 24-hour cookie at checkout.
    await call('/api/auth/register', { method: 'POST', body: { username: buyer, password: 'secret123' } });
    const req = (cookie) => ({ headers: { cookie } });
    check('a buyer with no source of their own, who clicked a partner link in the last day, credits that partner', (await S._checkoutRef(req('a=1; ch_ref=' + code), buyer)) === code);
    check('...but not themselves', (await S._checkoutRef(req('ch_ref=' + code), maker)) === '');
    check('...and not a link that is no approved partner\'s', (await S._checkoutRef(req('ch_ref=org-search'), buyer)) === '' && (await S._checkoutRef(req('ch_ref=nobody' + stamp), buyer)) === '');
    check('no cookie, no credit', (await S._checkoutRef(req(''), buyer)) === '');
  } finally { server.close(); }

  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const growth = read('public/growth.js');
  check('a ?ref= link sets a first-party cookie that lasts 24 hours', /document\.cookie = 'ch_ref=' \+ encodeURIComponent\(src\) \+ '; Max-Age=86400; Path=\/; SameSite=Lax'/.test(growth));
  const app = read('public/app.js');
  check('the account menu has an Affiliate tab that opens /affiliate', /item\("location\.href='\/affiliate'", [^\n]+'Affiliate'\)/.test(app));
  check('...and My Account links to the affiliate page', /href="\/affiliate"/.test(app) && /Open your affiliate page/.test(app));
  const page = read('public/affiliate.html');
  check('the affiliate page reads the dashboard, offers the application, and is open to search (it is the program page)', /\/api\/partners\/dashboard/.test(page) && /\/api\/partners\/apply/.test(page) && /name="robots" content="index, follow"/.test(page) && /rel="canonical" href="https:\/\/thecardhuddle\.com\/affiliate"/.test(page));
  check('...and is a served page', /'affiliate'/.test(read('worker.js')));
  check('the privacy policy explains the cookie', /ch_ref/.test(read('public/privacy.html')) && /24 hours/.test(read('public/privacy.html')));
  check('the plan checkout uses the 24-hour credit', /await _checkoutRef\(req, username\)/.test(read('server.js')));
  console.log(failures ? `\n${failures} affiliate check(s) failed` : '\nall affiliate checks passed');
  process.exit(failures ? 1 : 0);
})();
