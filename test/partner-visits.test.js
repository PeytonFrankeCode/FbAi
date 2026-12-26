// Qualified visitor rewards (owner, Dec 2026). $0.30 per 100 visitors who are
// real people, up to 5,000 a month, never tied to ads. Runs the real check
// against a SQLite stand-in for D1.
'use strict';
process.env.NODE_ENV = 'test';
const path = require('path');
const fs = require('fs');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const ROOT = path.join(__dirname, '..');
const { DatabaseSync } = require('node:sqlite');
const sql = new DatabaseSync(':memory:');
const stmt = (q, b = []) => ({
  bind: (...a) => stmt(q, a),
  run: async () => { sql.prepare(q).run(...b); return { success: true }; },
  all: async () => ({ results: sql.prepare(q).all(...b) }),
  first: async () => sql.prepare(q).get(...b) || null,
});
const fakeD1 = { prepare: (q) => stmt(q), batch: async (l) => Promise.all(l.map(s => s.run())), exec: async (q) => sql.exec(q) };

(async () => {
  const S = require(path.join(ROOT, 'server.js'));
  await S.connectDB({ NFLDB: fakeD1 });
  const db = require(path.join(ROOT, 'db.js'));
  await db.recordPut('partner:gridiron', { user: 'gridiron', status: 'approved', code: 'gridiron', termsVersion: 3, nets: ['ownnet'] });
  await db.recordPut('partner:code:gridiron', { user: 'gridiron' });
  await db.recordPut('partner:oldterms', { user: 'oldterms', status: 'approved', code: 'oldterms', termsVersion: 2 });
  await db.recordPut('partner:code:oldterms', { user: 'oldterms' });
  const now = Date.parse('2026-12-10T12:00:00Z');
  const V = (o) => S.partnerVisitCheck({ code: 'gridiron', kind: 'human', score: 0.9, now, ...o });

  check('a person with a good score on a new network qualifies', (await V({ net: 'n1' })).qualified === true);
  check('...the same network again within 30 days does not', (await V({ net: 'n1' })).skip === 'network already counted');
  check('...nor for another partner', (await S.partnerVisitCheck({ code: 'gridiron', kind: 'human', score: 0.9, net: 'n1', now: now + 86400000 })).skip === 'network already counted');
  check('...but counts again after 30 days', (await V({ net: 'n1', country: 'US', now: now + 31 * 86400000 })).qualified === true);
  check('a datacentre or bot visitor does not count', (await V({ net: 'n2', kind: 'datacenter' })).skip === 'not a person');
  check('a reCAPTCHA score under 0.5 does not count', (await V({ net: 'n3', score: 0.4 })).skip === 'human check');
  check('a search with no fresh score (trusted address, Google down) does not count', (await V({ net: 'n4', score: null })).skip === 'human check');
  check('the partner\'s own network does not count', (await V({ net: 'ownnet' })).skip === "partner's own network");
  check('the partner\'s own account does not count', (await V({ net: 'n5', user: 'gridiron' })).skip === 'own account');
  check('a partner who has not accepted Terms version 3 earns nothing', (await S.partnerVisitCheck({ code: 'oldterms', kind: 'human', score: 0.9, net: 'n6', now })).skip === 'terms not accepted');
  check('no partner link, no reward', (await V({ code: 'org-social', net: 'n7' })).skip === 'no partner link');

  // Visitors 2..100 this month: the 100th adds one 30-cent batch.
  let last;
  for (let i = 0; i < 98; i++) last = await V({ net: 'b' + i });
  check('...the 99th visitor this month adds nothing yet', last.month === 99 && !last.batch, JSON.stringify(last));
  last = await V({ net: 'b-100' });
  check('the 100th qualified visitor adds a 30-cent earning', last.month === 100 && last.batch === '2026-12#1', JSON.stringify(last));
  let ledger = await db.recordGet('partner:ledger:gridiron');
  check('...one ledger entry, 100 visits, 30 cents, no member', ledger.length === 1 && ledger[0].visits === 100 && ledger[0].cents === S.PARTNER_VISIT_BATCH_CENTS && ledger[0].member === null);
  const t = S._partnerTotals(ledger, now);
  check('...it counts as earnings on hold, not as a member', t.pending === 30 && t.members === 0 && t.visitBatches === 1, JSON.stringify(t));
  check('...and not as fans on the leaderboard', S._partnerFans(ledger, '2026-12') === 0);

  // The monthly cap: fast-forward the counter to the cap.
  sql.prepare(`UPDATE partner_visits SET qualified = ? WHERE partner = 'gridiron' AND period = '2026-12'`).run(S.PARTNER_VISIT_MONTHLY_CAP - 1);
  last = await V({ net: 'cap-1' });
  check('the visitor reaching 5,000 adds the month\'s last batch', last.batch === '2026-12#50', JSON.stringify(last));
  for (let i = 0; i < 100; i++) last = await V({ net: 'over' + i });
  ledger = await db.recordGet('partner:ledger:gridiron');
  check('past 5,000 a month nothing more is earned', ledger.length === 2 && !last.batch, `${ledger.length} entries`);
  const st = await S._partnerVisitStats('gridiron', now);
  check('the dashboard numbers: counted, capped, turned away', st.month.counted === 5000 && st.month.capped === 100 && st.month.repeats === 2 && st.month.own === 1 && st.month.low === 3, JSON.stringify(st.month));

  // Reward countries (Terms version 4).
  await db.recordPut('partner:v4', { user: 'v4', status: 'approved', code: 'v4', termsVersion: 4 });
  await db.recordPut('partner:code:v4', { user: 'v4' });
  const C = (o) => S.partnerVisitCheck({ code: 'v4', kind: 'human', score: 0.9, now, ...o });
  for (const c of ['US', 'CA', 'GB', 'IE', 'AU', 'NZ', 'PR']) check(`a visitor in ${c} counts`, (await C({ net: 'c-' + c, country: c })).qualified === true);
  check('a visitor elsewhere does not', (await C({ net: 'c-ar', country: 'AR' })).skip === 'outside the reward countries');
  check('...nor one whose country is unknown, or on Tor', (await C({ net: 'c-x' })).skip === 'outside the reward countries' && (await C({ net: 'c-x', country: 'T1' })).skip === 'outside the reward countries');
  check('...and their network is not used up: it counts later from a reward country', (await C({ net: 'c-ar', country: 'US' })).qualified === true);
  check('the dashboard counts them apart', (await S._partnerVisitStats('v4', now)).month.away === 3);
  const before = S.PARTNER_V4_FROM - 1, from = S.PARTNER_V4_FROM;
  check('a partner on version 3 keeps the old rule until the effective date', (await V({ net: 'v3-ar', country: 'AR', now: before })).qualified === true);
  check('...then the new one', (await V({ net: 'v3-ar2', country: 'AR', now: from })).skip === 'outside the reward countries' && (await V({ net: 'v3-us', country: 'US', now: from })).qualified === true);

  // Owner controls.
  await db.recordPut('partner:gridiron', { ...(await db.recordGet('partner:gridiron')), visitsOff: true });
  check('a paused partner earns nothing from visitors', (await V({ net: 'p1', now: now + 40 * 86400000 })).skip === 'paused by the owner');
  process.env.PARTNER_VISITS = 'off';
  check('PARTNER_VISITS=off stops it for everyone', (await V({ net: 'p2' })).skip === 'off');
  delete process.env.PARTNER_VISITS;

  // A live table from before the country rule gains the column, keeping its counts.
  sql.exec('DROP TABLE partner_visits');
  sql.exec('CREATE TABLE partner_visits (partner TEXT NOT NULL, period TEXT NOT NULL, qualified INTEGER NOT NULL DEFAULT 0, repeats INTEGER NOT NULL DEFAULT 0, own INTEGER NOT NULL DEFAULT 0, low INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (partner, period))');
  sql.exec("INSERT INTO partner_visits (partner, period, qualified) VALUES ('v4', '2026-12', 42)");
  delete require.cache[require.resolve(path.join(ROOT, 'server.js'))];
  const S2 = require(path.join(ROOT, 'server.js'));
  await S2.connectDB({ NFLDB: fakeD1 });
  await S2.partnerVisitCheck({ code: 'v4', kind: 'human', score: 0.9, net: 'mig', country: 'BR', now });
  const mig = (await S2._partnerVisitStats('v4', now)).month;
  check('an existing table gains the new column and keeps its counts', mig.qualified === 42 && mig.away === 1, JSON.stringify(mig));

  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const block = src.slice(src.indexOf('// ---- Qualified visitor rewards'), src.indexOf("// What a partner's ledger adds up to"));
  check('the reward never reads ads or ad earnings', block.length > 1000 && !/adsense|rpm|impression|adClick|ad_revenue/i.test(block.replace(/^\s*\/\/.*$/gm, '')));
  check('only a search that passed reCAPTCHA fresh is checked', /_noteCaptcha\('pass'\);\n    _partnerVisitFromSearch\(req, v\.score\);/.test(src));
  const worker = fs.readFileSync(path.join(ROOT, 'worker.js'), 'utf8');
  check('the Worker tells the search what kind of visitor it is (and drops a forged header)', /url\.pathname === '\/api\/search'[\s\S]{0,200}h\.set\('x-visitor-kind', String\(visitorKind/.test(worker));
  check('the Worker sets the country itself', (worker.match(/h\.set\('x-visitor-country', String\(\(request\.cf && request\.cf\.country\) \|\| ''\)\)/g) || []).length === 1);
  const terms = fs.readFileSync(path.join(ROOT, 'public', 'partner-terms.html'), 'utf8');
  // Ended with Terms version 5: only partners still on 3 or 4 keep it.
  await db.recordPut('partner:v5', { user: 'v5', status: 'approved', code: 'v5', termsVersion: 5 });
  await db.recordPut('partner:code:v5', { user: 'v5' });
  check('a partner on version 5 earns nothing for visits', (await S.partnerVisitCheck({ code: 'v5', kind: 'human', score: 0.9, net: 'v5-us', country: 'US', now })).skip === 'ended');
  check('the terms are version 5: no visitor reward, earlier ones honoured, invalid traffic still spelled out', /Version 5 /.test(terms) && /Visits and visitors do not earn a reward/.test(terms) && /still applies to visits counted before/.test(terms) && /<b>Invalid Traffic\.<\/b>/.test(terms) && S.PARTNER_TERMS_VERSION === 5);
  check('the terms say earnings never depend on ads', /depends on whether any advertising is shown, viewed or clicked/i.test(terms));
  const aff = fs.readFileSync(path.join(ROOT, 'public', 'affiliate.html'), 'utf8');
  const landing = aff.slice(0, aff.indexOf('<script>'));
  check('the program page offers no pay for visits', !/\$3\b(?!\.)|per 1,000|qualified visitor/i.test(landing));
  check('...and says the 15% has no country limit, as the terms do', /plan commission \(2\.1\) has no country limit/.test(terms) && /15% on plans counts members anywhere/.test(aff));
  console.log(failures ? `\n${failures} partner-visits check(s) failed` : '\nall partner-visits checks passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
