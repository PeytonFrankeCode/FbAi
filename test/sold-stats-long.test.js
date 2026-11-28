// The 90 and 365-day boards (28 Nov 2026: stuck on their 3 Nov copy because
// D1 refused five multi-million-row queries at once). Long periods run their
// queries one at a time with a pause, each retried once on an overload; short
// periods still run them together.
'use strict';
process.env.NODE_ENV = 'test';
process.env.CF_WORKER = '1';
process.env.SOLD_STATS_LONG_PAUSE_MS = '20';
const path = require('path');
const fs = require('fs');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const ROOT = path.join(__dirname, '..');
const S = require(path.join(ROOT, 'server.js'));

(async () => {
  let running = 0, peak = 0;
  const step = (v, fail) => async () => {
    running++; peak = Math.max(peak, running);
    await new Promise(r => setTimeout(r, 15));
    running--;
    if (fail && fail.n-- > 0) throw new Error('D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.');
    return v;
  };
  let out = await S._soldStatsRun(30, [step(1), step(2), step(3), step(4), step(5)]);
  check('a 30-day board still runs its queries together', peak === 5 && out.join() === '1,2,3,4,5', `peak ${peak}`);
  peak = 0;
  const flaky = { n: 1 };
  out = await S._soldStatsRun(365, [step(1), step(2, flaky), step(3), step(4), step(5)]);
  check('a 365-day board runs them one at a time', peak === 1, `peak ${peak}`);
  check('...and a query D1 refuses as overloaded is tried again', out.join() === '1,2,3,4,5' && flaky.n === -1, out.join());
  check('90 days counts as long', S.SOLD_STATS_LONG_DAYS === 90);
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  check('a visitor never starts a long build (the cron does)', /if \(days < SOLD_STATS_LONG_DAYS && !_soldStatsInFlight\.has/.test(src));
  check('the board build goes through it', /await _soldStatsRun\(days, \[/.test(src));
  console.log(failures ? `\n${failures} sold-stats-long check(s) failed` : '\nall sold-stats-long checks passed');
  process.exit(failures ? 1 : 0);
})();
