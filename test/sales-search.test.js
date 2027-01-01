// The title index (Dec 30, 2026): a sold search read the whole sales table,
// 2.3 million rows. With the index it must find exactly the same sales.
'use strict';
process.env.NODE_ENV = 'test'; process.env.CF_WORKER = '1';
const path = require('path'), { execFileSync } = require('child_process'), { DatabaseSync } = require('node:sqlite');
let failures = 0;
const check = (l, ok, d) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${l}${d ? '  — ' + d : ''}`); if (!ok) failures++; };
const ROOT = path.join(__dirname, '..');
const B = JSON.parse(execFileSync('python3', ['-c', `
import importlib.util, json
s = importlib.util.spec_from_file_location('b', ${JSON.stringify(path.join(ROOT, 'scripts', 'build-sales-search.py'))}); m = importlib.util.module_from_spec(s); s.loader.exec_module(m)
seen = {}; log = []
def run(sql, params):
    log.append([sql, params])
    if sql.startswith('SELECT v'): return ([{'v': seen[params[0]]}] if params[0] in seen else []), {}
    if sql.startswith('SELECT COALESCE'): return [{'n': 4000}], {}
    if sql == m.SET: seen[params[0]] = params[1]
    return [], {'rows_written': 1}
m.build(run, 1500, lambda s: None); n = len(log); m.build(run, 1500, lambda s: None)
print(json.dumps({'log': log[:n], 'again': len(log) - n, 'drop': m.DROP}))`]).toString());

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE sales (item_id TEXT PRIMARY KEY, sold_date TEXT NOT NULL, title TEXT NOT NULL, price_cents INTEGER, currency TEXT, listing_format TEXT,
  grader TEXT, grade TEXT, player TEXT, best_offer INTEGER, bids INTEGER, image_url TEXT, confidence REAL); CREATE INDEX d ON sales (sold_date DESC);
  CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);`);
let seed = 7; const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n, pick = (a) => a[rnd(a.length)];
const who = ['Bo Nix', 'Michael Penix Jr.', "Ja'Marr Chase", 'Jaxon Smith-Njigba', 'Cam Ward', 'Trent Edwards', 'Cam Skattebo', 'Ronald Acuña Jr.', 'T.J. Watt', 'Patrick Mahomes II'];
const sets = ['Prizm', 'Panini PRIZM', 'Prizms', 'Bowman Chrome', 'Topps Chrome®', 'Donruss/Optic', 'Bomb Squad', 'Select'];
const ins = db.prepare('INSERT INTO sales VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
const add = (i) => ins.run('i' + i, new Date(Date.now() - rnd(700) * 864e5).toISOString().slice(0, 10),
  `${pick(['', '🔥', '(PSA 10) '])}${2015 + rnd(11)} ${pick(sets)} ${pick(who)}${pick([' ', ' - ', ', ', '/'])}${pick(['Silver', 'RC', 'Rookie Auto', 'Base', 'No-Huddle', 'SILVER prizm'])} ${pick(['#', 'No. ', ''])}${rnd(300)}${pick(['', '/99', ' PSA 10', ' PSA10!'])}`,
  rnd(20) ? 100 + rnd(90000) : null, 'USD', 'auction', null, null, 'x', 0, 1, null, 1);
for (let i = 1; i <= 4000; i++) add(i);

let sql = [];
const stmt = (q, b = []) => ({ bind: (...x) => stmt(q, x), first: async () => db.prepare(q).get(...b) || null, run: async () => db.prepare(q).run(...b),
  all: async () => { sql.push(q); return { results: db.prepare(q).all(...b), meta: { rows_read: 1 } }; } });
// The server under test reads this database.
const dbMod = require('../db'); dbMod.getNflDb = () => ({ prepare: (q) => stmt(q) });
const S = require('../server');
(async () => {
  const qs = ['Bo Nix', 'bo nix prizm', 'Penix', 'Cam Ward', "Ja'Marr Chase", 'jamarr chase', 'Jaxon Smith-Njigba', 'smith-nj', 'Ronald Acuña', 'ronald acuna', 'TJ Watt', 'T.J. Watt', 'Mahomes Prizm Silver', '2020 Donruss Optic',
    'Topps Chrome®', 'no-huddle Penix', 'PSA 10 Bo Nix', '#12 Prizm', '"quoted" Prizm', 'Nobody Here', 'prizm silver watt', 'AND OR NOT', 'Bo*'];
  const ask = async (q) => { const r = await S.fetchViaNflCardDb(q, 500, 'test'); return r; };
  const ids = (r) => r.results.map(x => x.itemId || x.id || x.title + x.price).sort().join();
  const before = {};
  const raw = (q, terms) => S._salesFrom({ prepare: (x) => stmt(x) }, terms);
  for (const q of qs) before[q] = ids(await ask(q));
  check('before it is built, searches read the table', sql.length > 0 && !sql.some(s => /sales_search/.test(s)));
  for (const [q, p] of B.log) { if (/^SELECT/.test(q)) continue; db.prepare(q).run(...p); }
  check('built in steps, and a second run does nothing', B.log.filter(x => /^INSERT OR REPLACE/.test(x[0])).length === 3 && B.again === 1);
  check('the index holds every sale', db.prepare("SELECT COUNT(*) n FROM sales_search WHERE sales_search MATCH 'prizm* OR bowman OR topps OR donruss OR bomb OR select'").get().n === 4000);
  S._salesSearchReset(); sql = [];
  const src = await raw('x', ['Bo', 'Nix']);
  check('once built, a search starts from the index', /^\(SELECT rowid AS rid FROM sales_search/.test(src.from) && src.binds[0] === '"bo" AND "nix"');
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT item_id FROM ${src.from} WHERE title LIKE ? ORDER BY sold_date DESC LIMIT 5`).all(...src.binds, '%Bo%').map(r => r.detail).join(' | ');
  check('  ...and looks each sale up, never walking the table', !/SCAN sales\b(?!_)/.test(plan) && /SEARCH sales USING INTEGER PRIMARY KEY/.test(plan), plan);
  let same = 0; const diff = [];
  const run = async (from, binds, q) => {
    const t = q.split(/\s+/).filter(x => x.length > 1);
    const W = t.map(() => 'title LIKE ?').join(' AND ');
    return db.prepare(`SELECT item_id FROM ${from} WHERE ${W} ORDER BY sold_date DESC, item_id`).all(...binds, ...t.map(x => `%${x}%`)).map(r => r.item_id);
  };
  const fresh = new Date().toISOString().slice(0, 10);
  ins.run('new1', fresh, '2026 Prizm Bo Nix Zebra', 5000, 'USD', 'auction', null, null, 'x', 0, 1, null, 1);
  const hit = async (q) => { const s = await raw(q, q.split(' ')); return run(s.from, s.binds, q); };
  check('a sale added later is found', (await hit('Zebra')).join() === 'new1');
  db.prepare("UPDATE sales SET title = '2026 Prizm Bo Nix Tiger' WHERE item_id = 'new1'").run();
  check('  ...a corrected title too', (await hit('Zebra')).length === 0 && (await hit('Tiger')).join() === 'new1');
  db.prepare("DELETE FROM sales WHERE item_id = 'new1'").run();
  check('  ...and a deleted one is gone', (await hit('Tiger')).length === 0 && db.prepare("SELECT COUNT(*) n FROM sales_search WHERE sales_search MATCH 'tiger'").get().n === 0);
  // Every query again, with the index: another limit, so nothing comes from the cache.
  delete require.cache[require.resolve('../server')];
  const S2 = require('../server');
  sql = [];
  for (const q of qs) { const r = ids(await S2.fetchViaNflCardDb(q, 499, 'again')); if (r === before[q]) same++; else diff.push(q + ` ${before[q].split(',').length}->${r.split(',').length}`); }
  check('every search finds the same sales with the index as without', same === qs.length && Object.values(before).filter(Boolean).length > 12, diff.join('; ') || `${same} searches`);
  check('  ...and used it', sql.filter(s => /CROSS JOIN sales/.test(s)).length >= qs.length - 2, String(sql.filter(s => /CROSS JOIN sales/.test(s)).length));
  for (const q of B.drop) db.exec(q);
  check('taken away, searches read the table again', (await S2._salesFrom({ prepare: (q) => stmt(q) }, ['Bo', 'Nix'])).from === 'sales');
  console.log(failures ? `\n${failures} check(s) failed` : '\nall sales-search checks passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
