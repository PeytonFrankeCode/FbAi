// Rookie years and the /rookies/ class pages (Dec 2026). Caleb Williams, Jaxson
// Dart, Ashton Jeanty and Bryce Young were each a year early, because college
// products and college cards in pro products counted as rookie cards.
// The page checks need the built pages (npm run build:pages).
const fs = require('fs');
const path = require('path');
const core = require('../price-block-core');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };

// The live table.
const sum = (noun, top) => ({ noun, sales: 50, cards: 20, median: 500, top });
const pages = { 'player:vet': sum('Old Vet', [{ label: '2025 prizm #9', sales: 99, median: 100 }]) };
for (let i = 1; i <= 5; i++) pages[`player:r${i}`] = sum(`Rookie ${i}`, [
  { label: '2024 bowman university #1', sales: 500, median: 100 },
  { label: `2024 prizm #30${i}`, sales: 10 * i, median: 1000 * (6 - i) }]);
const slugs = ['vet', 'r1', 'r2', 'r3', 'r4', 'r5', 'missing'];
const html = core.renderRookieClass({ pages, from: '2026-11-01', to: '2026-12-22' }, slugs, '2024');
check('ranked by sales of the class-year card', html.indexOf('/players/r5/') < html.indexOf('/players/r1/'));
check('names the best seller and the highest median', /best seller is Rookie 5/.test(html) && /highest median here is Rookie 1/.test(html));
check('college cards and other years are left out', !/university/i.test(html) && !/Old Vet/.test(html));
check('under five players: no table', core.renderRookieClass({ pages }, slugs.slice(0, 4), '2024') === '');
check('a failed price map: no table', core.renderRookieClass(null, slugs, '2024') === '' && core.renderRookieClass({ pages: {} }, slugs, '2024') === '');

const worker = fs.readFileSync(path.join(__dirname, '..', 'worker.js'), 'utf8');
check('the Worker knows /rookies/ and fills it', /\(sets\|players\|rookies\)/.test(worker) && worker.includes("rw.on('div[data-rookie-class]'") && /\|\\\/rookies\)\\\/\(/.test(worker));

const read = (p) => { const f = path.join(__dirname, '..', 'public', p, 'index.html'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; };
if (!read('players/caleb-williams')) console.log('SKIP  built pages not here (run npm run build:pages)');
else {
  const YEARS = { 'caleb-williams': 2024, 'jayden-daniels': 2024, 'bo-nix': 2024, 'jaxson-dart': 2025, 'ashton-jeanty': 2025, 'cam-ward': 2025,
    'bryce-young': 2023, 'cj-stroud': 2023, 'brock-purdy': 2022, 'joe-burrow': 2020, 'josh-allen': 2018, 'patrick-mahomes-ii': 2017 };
  for (const [slug, y] of Object.entries(YEARS)) {
    const h = read(`players/${slug}`);
    if (!h) { check(`${slug} page is built`, false); continue; }
    const got = (h.match(/<h2>(\d{4}) [^<]* Rookie Cards<\/h2>/) || [])[1];
    const said = (h.match(/rookie cards are from (\d{4})/) || [])[1], qa = (h.match(/rookie year is (\d{4})/) || [])[1];
    check(`${slug}: rookie year ${y}, said once and the same everywhere`, +got === y && (!said || +said === y) && (!qa || +qa === y), `${got}/${said}/${qa}`);
    check(`${slug} links to his class`, h.includes(`href="/rookies/${y}/"`));
    check(`${slug} is on the class page`, (read(`rookies/${y}`) || '').includes(`href="/players/${slug}/"`));
  }
  check('a veteran with missing early checklists is not a later rookie', !/jason-kelce|allen-robinson/.test(read('rookies/2018') || ''));
  const c = read('rookies/2024') || '', built = new Set(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'public', 'data', 'built-pages.json'), 'utf8')));
  check('class page is indexable, titled and in the sitemap', /content="index, follow"/.test(c) && /<title>2024 Football Rookie Cards/.test(c)
    && fs.readFileSync(path.join(__dirname, '..', 'public', 'sitemap.xml'), 'utf8').includes('/rookies/2024/'));
  const dead = [...c.matchAll(/href="(\/(?:players|sets|rookies)\/[^"#?]*)"/g)].map(m => m[1]).filter(u => !u.endsWith('.css') && !built.has(u));
  check('no link on it leads to a page that was not built', !dead.length, dead.slice(0, 3).join(' '));
}
if (failures) { console.error(`${failures} failed`); process.exit(1); }
console.log('rookie-classes: all checks passed');
