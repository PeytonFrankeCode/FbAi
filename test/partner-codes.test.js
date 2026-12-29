// Partner codes (owner, Dec 2026: "partners get a code for 10% off at
// checkout"): the link name is the code, 10% off a new member's first 3
// months, and the partner is credited for the sale.
'use strict';
process.env.NODE_ENV = 'test';
process.env.CF_WORKER = '1';
process.env.STRIPE_SECRET_KEY = 'sk_test_fake';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin';
const path = require('path'), fs = require('fs');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const ROOT = path.join(__dirname, '..');
const S = require(path.join(ROOT, 'server.js'));
const sessions = [], coupons = {}; let broken = false;
S._bountySetStripe({
  products: { search: async () => ({ data: [{ id: 'prod_1' }] }), create: async () => ({ id: 'prod_1' }) },
  coupons: {
    retrieve: async (id) => { if (broken) throw Object.assign(new Error('down'), { code: 'api_error' }); if (coupons[id]) return coupons[id]; throw Object.assign(new Error('none'), { code: 'resource_missing' }); },
    create: async (c) => { if (coupons[c.id]) throw Object.assign(new Error('dup'), { code: 'resource_already_exists' }); return (coupons[c.id] = c); },
  },
  checkout: { sessions: { create: async (o) => { sessions.push(o); return { url: 'https://stripe.test/pay' }; } } },
});
(async () => {
  const server = S.app.listen(0), base = `http://127.0.0.1:${server.address().port}`;
  let ip = 1;
  const call = async (p, { method = 'GET', body, token, admin, cookie } = {}) => {
    const r = await fetch(base + p, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0',
      'cf-connecting-ip': `198.51.100.${ip++ % 250}`, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(cookie ? { cookie } : {}), ...(admin ? { 'x-admin-key': process.env.ADMIN_PASSWORD } : {}) } });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const join = async (u) => (await call('/api/auth/register', { method: 'POST', body: { username: u, password: 'secret123' } })).body.token;
  const buy = (token, body, cookie) => call('/api/stripe/create-checkout-adfree', { method: 'POST', token, body, cookie });
  try {
    const run = Date.now().toString(36), partners = {};
    for (const n of ['pca', 'pcb']) {
      const user = n + run, token = await join(user);
      await call('/api/partners/apply', { method: 'POST', token, body: { name: 'Chan ' + n, channel: 'https://youtube.com/@x', payout: 'x@example.com', agreeTerms: true, adult: true } });
      if (n === 'pca') check('a code does not work before the partner is approved', (await call('/api/partners/code?c=' + user)).status === 404);
      const r = await call('/api/admin/partners/decide', { method: 'POST', admin: true, body: { user, approve: true, code: n + run } });
      partners[n] = { code: r.body.partner.code, token };
    }
    const A = partners.pca, B = partners.pcb;
    let r = await call('/api/partners/code?c=%20' + A.code.toUpperCase());
    check('the code is the link name, in any case: 10% off, 3 months', r.status === 200 && r.body.code === A.code.toUpperCase() && r.body.percent === 10 && r.body.months === 3, JSON.stringify(r.body));
    for (const c of ['', 'nosuchcode' + run, 'org-search', 'admin']) check(`"${c}" is not a code`, (await call('/api/partners/code?c=' + c)).status === 404);

    const fan = await join('pcfan' + run);
    r = await buy(fan, { tier: 'rookie', code: A.code.toUpperCase() });
    let s = sessions.pop();
    check('checkout takes the coupon, not both kinds of discount', r.status === 200 && s.discounts.length === 1 && s.discounts[0].coupon === 'partner-10off-3mo' && !('allow_promotion_codes' in s));
    check('...credits the partner with no link clicked, and keeps the free trial', s.metadata.ref === A.code && s.metadata.code === A.code && s.subscription_data.trial_period_days === 7);
    const c = coupons['partner-10off-3mo'];
    check('...the coupon is 10% for 3 months, made once', c.percent_off === 10 && c.duration === 'repeating' && c.duration_in_months === 3 && Object.keys(coupons).length === 1);
    await buy(fan, { tier: 'adfree', period: 'yearly', code: A.code }); s = sessions.pop();
    check('Ad-free yearly takes it too', s.discounts[0].coupon === c.id && s.line_items[0].price_data.unit_amount === 1699);
    await buy(fan, { tier: 'rookie', code: B.code }, 'ch_ref=' + A.code); s = sessions.pop();
    check('the code typed wins over the link clicked', s.metadata.ref === B.code);
    await buy(fan, { tier: 'rookie' }, 'ch_ref=' + A.code); s = sessions.pop();
    check('no code: full price, the link still credited, Stripe\'s own code box as before', !s.discounts && s.allow_promotion_codes === true && s.metadata.ref === A.code && !s.metadata.code);

    r = await call('/api/partners/code?c=TCH');
    check('the owner\'s code TCH: the same 10% for 3 months', r.status === 200 && r.body.code === 'TCH' && r.body.percent === 10 && r.body.months === 3);
    await buy(fan, { tier: 'rookie', code: 'TCH' }); s = sessions.pop();
    check('...takes the discount and credits nobody', s.discounts[0].coupon === c.id && s.metadata.code === 'tch' && !s.metadata.ref);
    r = await call('/api/admin/partners/decide', { method: 'POST', admin: true, body: { user: 'pcb' + run, approve: true, code: 'tch' } });
    check('...and no partner can take the name', r.status >= 400, JSON.stringify(r.body).slice(0, 120));

    const n = sessions.length;
    r = await buy(fan, { tier: 'rookie', code: 'typo' + run });
    check('a wrong code stops checkout instead of charging full price', r.status === 400 && r.body.badCode && sessions.length === n);
    check('a partner cannot use their own code', (await buy(A.token, { tier: 'rookie', code: A.code })).status === 400 && sessions.length === n);
    broken = true;
    check('Stripe down: an error, never full price', (await buy(fan, { tier: 'rookie', code: A.code })).status === 500 && sessions.length === n);
    broken = false;

    const subs = { m1: { plan: 'adfree', tier: 'rookie', status: 'active', stripeCustomerId: 'cus_m1', ref: A.code } };
    const e = await S.partnerInvoicePaid({ id: 'in_pc' + run, amount_paid: 449, customer: 'cus_m1' }, subs);
    check('the partner earns 15% of the discounted price', e.entry && e.entry.cents === 67);
    r = await call('/api/admin/partners/decide', { method: 'POST', admin: true, body: { user: 'pca' + run, approve: false } });
    check('a removed partner\'s code stops working', (await call('/api/partners/code?c=' + A.code)).status === 404);

    const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8'), app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8'), terms = fs.readFileSync(path.join(ROOT, 'public/partner-terms.html'), 'utf8');
    check('codes are for a first plan only', /_planCodeNew = \(rec\) => !\(rec && \(rec\.stripeSubscriptionId \|\| rec\.trialUsed\)\)/.test(src));
    check('the plan picker has the code box and sends it', /id="plan-code"/.test(app) && /code: _planCode\.code/.test(app));
    check('the Partner Terms say what the code does', /10% off their first 3 months/.test(terms) && /\(d\) Your code/.test(terms));
  } catch (err) { check('no error', false, err.stack); }
  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nall partner code checks passed');
  process.exit(failures ? 1 : 0);
})();
