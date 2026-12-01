// Partner Program Terms (owner, Dec 2026: "make the partner terms and
// conditions to protect us from lawsuits"): accepted to apply, accepted again
// by existing partners before any payout, and the page keeps the clauses
// that matter.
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
  let n = 80;
  const call = async (p, { method = 'GET', body, token, admin } = {}) => {
    const r = await fetch(base + p, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0',
      'cf-connecting-ip': `198.51.100.${n++ % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(admin ? { 'x-admin-key': process.env.ADMIN_PASSWORD } : {}) } });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  try {
    const stamp = Date.now().toString(36), maker = 'terms' + stamp;
    const tok = (await call('/api/auth/register', { method: 'POST', body: { username: maker, password: 'secret123' } })).body.token;
    const app = { name: 'T', channel: 'https://youtube.com/@t', payout: 't@example.com' };
    let r = await call('/api/partners/apply', { method: 'POST', token: tok, body: app });
    check('applying without accepting the terms is refused', r.status === 400 && /Partner Program Terms/.test(r.body.error));
    r = await call('/api/partners/apply', { method: 'POST', token: tok, body: { ...app, agreeTerms: true } });
    check('...with them it goes in, recording the version and when', r.status === 200 && r.body.partner.termsVersion === S.PARTNER_TERMS_VERSION && r.body.partner.termsAcceptedAt && !r.body.partner.needsTerms);

    // An existing partner from before the terms: no version on record.
    await call('/api/admin/partners/decide', { method: 'POST', admin: true, body: { user: maker, approve: true, code: 'terms' + stamp } });
    const rec = await (require(path.join(ROOT, 'db.js'))).recordGet('partner:' + maker);
    delete rec.termsVersion; delete rec.termsAcceptedAt;
    await (require(path.join(ROOT, 'db.js'))).recordPut('partner:' + maker, rec);
    r = await call('/api/partners/dashboard', { token: tok });
    check('a partner from before the terms is asked to accept them', r.body.partner.needsTerms === true && r.body.terms.termsVersion === S.PARTNER_TERMS_VERSION);
    const ledgerKey = 'partner:ledger:' + maker;
    await (require(path.join(ROOT, 'db.js'))).recordPut(ledgerKey, [{ member: 'x', cents: 3000, at: new Date(Date.now() - 40 * 864e5).toISOString() }]);
    r = await call('/api/admin/partners/paid', { method: 'POST', admin: true, body: { user: maker } });
    check('...and cannot be marked paid until they do', r.status === 400 && /hasn't accepted/.test(r.body.error), JSON.stringify(r.body));
    check('accepting needs the current version', (await call('/api/partners/accept-terms', { method: 'POST', token: tok, body: { version: 0 } })).status === 400);
    r = await call('/api/partners/accept-terms', { method: 'POST', token: tok, body: { version: S.PARTNER_TERMS_VERSION } });
    check('...then it is recorded', r.status === 200 && !r.body.partner.needsTerms);
    r = await call('/api/admin/partners/paid', { method: 'POST', admin: true, body: { user: maker } });
    check('...and the payout goes through', r.status === 200 && r.body.cents === 3000, JSON.stringify(r.body));
  } finally { server.close(); }

  const page = fs.readFileSync(path.join(ROOT, 'public', 'partner-terms.html'), 'utf8');
  const has = (re) => re.test(page);
  check('the terms say our records are final', has(/tracking records are the final and binding record/));
  check('...set a 60-day window to question earnings', has(/within <b>60 days<\/b>/) && has(/waived/));
  check('...cap liability and exclude lost profits', has(/greater of \(a\) \$100/) && has(/lost profits/));
  check('...put disputes in Dallas County, Texas, under Texas law, one partner at a time, no jury, one year', has(/laws of the State of Texas/) && has(/Dallas County, Texas/) && has(/not as a plaintiff or class member/) && has(/waive any right to a jury trial/) && has(/within one year/));
  check('...forfeit unpaid earnings for fraud, and require FTC disclosure', has(/forfeit all unpaid earnings/) && has(/FTC/));
  check('...make partners independent contractors responsible for taxes (W-9)', has(/independent contractor/) && has(/W-9/));
  check('...and show the version the server asks for', new RegExp(`Version ${S.PARTNER_TERMS_VERSION} `).test(page));
  check('the page is served', /'partner-terms'/.test(fs.readFileSync(path.join(ROOT, 'worker.js'), 'utf8')));
  const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8'), aff = fs.readFileSync(path.join(ROOT, 'public', 'affiliate.html'), 'utf8');
  check('both application forms have the terms checkbox', /name="agreeTerms"/.test(app) && /name="agreeTerms"/.test(aff) && /\/partner-terms/.test(app) && /\/partner-terms/.test(aff));
  console.log(failures ? `\n${failures} partner-terms check(s) failed` : '\nall partner-terms checks passed');
  process.exit(failures ? 1 : 0);
})();
