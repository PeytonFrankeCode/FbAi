// Partner sign-up rewards (owner, Nov 2026: "make it 15 cents and see how it
// goes"; and "what if the person creates multiple accounts just to make a
// couple of dollars"). A partner earns 15 cents for a free account from their
// link only when it is a Google/Apple account, not theirs or a repeat
// network, and it searches on 3 separate days in its first 30.
// Ended with Terms version 4 (owner, Dec 2026: "I usually only pay if I get
// paid"): new sign-ups count as fans but earn nothing.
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
const DAY = 86400000;

(async () => {
  const server = S.app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, { method = 'GET', body, token, admin, ip = '198.51.100.7' } = {}) => {
    const r = await fetch(base + p, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0',
      'cf-connecting-ip': ip, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(admin ? { 'x-admin-key': process.env.ADMIN_PASSWORD } : {}) } });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  try {
    const stamp = Date.now().toString(36), maker = 'promo' + stamp, code = 'promo' + stamp;
    const tok = (await call('/api/auth/register', { method: 'POST', body: { username: maker, password: 'secret123' }, ip: '203.0.113.1' })).body.token;
    await call('/api/partners/apply', { method: 'POST', token: tok, ip: '203.0.113.1', body: { name: 'Promo', channel: 'https://tiktok.com/@promo', payout: 'p@example.com', adult: true, agreeTerms: true } });
    await call('/api/admin/partners/decide', { method: 'POST', admin: true, body: { user: maker, approve: true, code } });
    let r = await call('/api/partners/me', { token: tok, ip: '203.0.113.1' });
    check('a partner on the current terms is offered no sign-up reward', r.body.terms.signupCents === 0 && r.body.terms.signupDays === 3 && r.body.signups);
    // Under the old terms (version 3) until they accept the new ones or January 10.
    const db = require(path.join(ROOT, 'db.js'));
    const setTerms = async (v) => db.recordPut('partner:' + maker, { ...(await db.recordGet('partner:' + maker)), termsVersion: v });
    await setTerms(3);

    const req = (ip) => ({ headers: { 'cf-connecting-ip': ip } });
    const google = { oauth: { google: 'sub1' } };
    const t0 = Date.parse('2026-12-02T15:00:00Z');
    let rec = await S.partnerSignupStart('fan1' + stamp, code, google, req('192.0.2.10'), t0);
    check('a Google sign-up from the link starts pending', rec && rec.status === 'pending' && rec.partner === maker);
    rec = await S.partnerSignupStart('pw' + stamp, code, { passwordHash: 'x' }, req('192.0.2.11'), t0);
    check('a password sign-up is counted but earns nothing', rec.status === 'not-eligible');
    rec = await S.partnerSignupStart('alt' + stamp, code, google, req('203.0.113.1'), t0);
    check('a sign-up from the partner\'s own network earns nothing', rec.status === 'rejected' && /same network as the partner/.test(rec.reason));
    rec = await S.partnerSignupStart('fan1b' + stamp, code, google, req('192.0.2.10'), t0 + 3600e3);
    check('a second sign-up from the same network as another earns nothing', rec.status === 'rejected' && /same network/.test(rec.reason));
    rec = await S.partnerSignupStart(maker, code, google, req('192.0.2.12'), t0);
    check('the partner\'s own account earns nothing', rec.status === 'rejected' && rec.reason === 'own account');
    check('a link that is no partner\'s records nothing', (await S.partnerSignupStart('x' + stamp, 'org-search', google, req('192.0.2.13'), t0)) === null);

    const fan = 'fan1' + stamp;
    let a = await S.partnerSignupActive(fan, t0);
    check('a day of searching counts once', a.days === 1 && (await S.partnerSignupActive(fan, t0 + 3600e3)).skip === 'already counted today');
    await S.partnerSignupActive(fan, t0 + DAY);
    a = await S.partnerSignupActive(fan, t0 + 5 * DAY);
    check('on the 3rd separate day the partner earns 15 cents', a.qualified === true);
    r = await call('/api/partners/me', { token: tok, ip: '203.0.113.1' });
    check('...shown as a sign-up, held like any earning', r.body.signups.qualified === 1 && r.body.totals.pending === 15 && r.body.recent[0].signup === true && r.body.recent[0].cents === 15, JSON.stringify(r.body.totals));
    check('...and once only', (await S.partnerSignupActive(fan, t0 + 6 * DAY)).skip === 'qualified');

    const slow = 'slow' + stamp;
    await S.partnerSignupStart(slow, code, google, req('192.0.2.20'), t0);
    await S.partnerSignupActive(slow, t0);
    check('an account not used enough within 30 days earns nothing', (await S.partnerSignupActive(slow, t0 + 31 * DAY)).skip === 'expired');

    // Terms version 4: a sign-up counts as a fan and earns nothing.
    const kept = 'kept' + stamp, free = 'free' + stamp;
    await S.partnerSignupStart(kept, code, google, req('192.0.2.30'), t0);
    await setTerms(4);
    rec = await S.partnerSignupStart(free, code, google, req('192.0.2.31'), t0);
    check('under version 4 a new sign-up is worth nothing', rec.status === 'pending' && rec.cents === 0);
    for (const m of [kept, free]) for (const d of [0, 1, 2]) await S.partnerSignupActive(m, t0 + d * DAY);
    const led = await db.recordGet('partner:ledger:' + maker);
    check('...one made under the old terms still earns its 15 cents', led.find(e => e.signup === kept).cents === 15 && led.find(e => e.signup === free).cents === 0);
    check('...the unpaid one is a fan on the leaderboard, not an earning', S._partnerFans(led, '2026-12') === 3 && S._partnerTotals(led, t0 + 6 * DAY).pending === 30);
    r = await call('/api/partners/me', { token: tok, ip: '203.0.113.1' });
    check('...and no $0.00 line in the earnings list', r.body.recent.length === 2 && r.body.recent.every(e => e.cents === 15));
    await call('/api/admin/partners/void-signup', { method: 'POST', admin: true, body: { member: free } });
    check('...voided, it stops counting as a fan', S._partnerFans(await db.recordGet('partner:ledger:' + maker), '2026-12') === 2);
    await setTerms(3);
    rec = await S.partnerSignupStart('late' + stamp, code, google, req('192.0.2.32'), S.PARTNER_V4_FROM);
    check('a partner who never accepted version 4 moves to it on January 10', rec.cents === 0);
    await call('/api/admin/partners/void-signup', { method: 'POST', admin: true, body: { member: kept } });
    await setTerms(4);

    // The owner voids a farmed one.
    check('the sign-up list is admin only', (await call('/api/admin/partners/signups?user=' + maker)).status === 401);
    r = await call('/api/admin/partners/signups?user=' + maker, { admin: true });
    check('Admin lists every sign-up with its status and reason', r.body.signups.length === 9 && r.body.signups.some(x => x.status === 'not-eligible'));
    r = await call('/api/admin/partners/void-signup', { method: 'POST', admin: true, body: { member: fan } });
    check('the owner can void a sign-up reward before it is paid', r.status === 200 && r.body.reversed === 15);
    r = await call('/api/partners/me', { token: tok, ip: '203.0.113.1' });
    check('...and it no longer counts', r.body.totals.pending === 0, JSON.stringify(r.body.totals));
    // A partner's shared price picture carries their link.
    const png = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300, 7)]).toString('base64');
    let sh = await call('/api/share', { method: 'POST', token: tok, body: { q: '2024 Prizm Bo Nix Silver', avg: 142, n: 12, dataUrl: png } });
    check('a partner\'s share link is theirs', sh.status === 200 && sh.body.ref === code, JSON.stringify(sh.body));
    let page = await fetch(base + '/s/' + sh.body.id).then(r => r.text());
    check('...and opening it lands with their code, not ref=share', page.includes('ref=' + code) && !page.includes('ref=share'));
    const plain = await call('/api/share', { method: 'POST', body: { q: '2024 Prizm Bo Nix Silver', avg: 142, n: 12, dataUrl: png } });
    check('anyone else\'s share of the same picture gets its own link, counted as a share', plain.status === 200 && plain.body.id !== sh.body.id && !plain.body.ref);
    page = await fetch(base + '/s/' + plain.body.id).then(r => r.text());
    check('...landing with ref=share', page.includes('ref=share'));
  } finally { server.close(); }

  // Leaderboard: real fans this month, paying members counted x3, voided ones not at all.
  const L = [
    { signup: 'a', member: 'a', cents: 15, at: '2026-12-03T00:00:00Z' },
    { signup: 'b', member: 'b', cents: 15, at: '2026-12-04T00:00:00Z', reversedCents: 15 },
    { member: 'm1', cents: 149, at: '2026-12-05T00:00:00Z' }, { member: 'm1', cents: 149, at: '2026-12-20T00:00:00Z' },
    { signup: 'c', member: 'c', cents: 15, at: '2026-11-30T00:00:00Z' },
  ];
  check('leaderboard fans: earned sign-ups + 3 per paying member, this month only, voided ones out', S._partnerFans(L, '2026-12') === 4, String(S._partnerFans(L, '2026-12')));
  const appSrc = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  check('the home strip shows Featured creators, even when nobody is live', /Featured creators/.test(appSrc) && /if \(!live\.length && !top\.length\)/.test(appSrc));
  const ph = fs.readFileSync(path.join(ROOT, 'public', 'affiliate.html'), 'utf8');
  check('the affiliate page shows the month\'s top partners', /id="lb"/.test(ph) && /\/api\/partners\/leaderboard/.test(ph));
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  check('a signed-in search reports a day of use, once a day', /function _partnerActiveDay\(\)/.test(app) && /async function performSearch\(query, opts = \{\}\) \{\n  _hideHomeContent\(\);\n  _partnerActiveDay\(\);/.test(app) && /'\/api\/partners\/active'/.test(app));
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  check('rewards never use ad figures', !/PARTNER_SIGNUP[\s\S]{0,4000}(adsense|rpm|impression)/i.test(src.slice(src.indexOf('const PARTNER_SIGNUP_CENTS'), src.indexOf('async function _partnerSignupCounts'))));
  const terms = fs.readFileSync(path.join(ROOT, 'public', 'partner-terms.html'), 'utf8');
  check('the partner page no longer offers money for sign-ups, and the terms say so', !/per real free sign-up|every real sign-up 15|15 cents per real/.test(ph) && !/id="signups"/.test(ph) && /Free accounts do not earn a reward/.test(terms));
  console.log(failures ? `\n${failures} partner-signups check(s) failed` : '\nall partner-signups checks passed');
  process.exit(failures ? 1 : 0);
})();
