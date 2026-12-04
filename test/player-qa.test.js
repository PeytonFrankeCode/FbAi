// Player pages answer the questions collectors search, from the player's own
// cards and sales (owner, Dec 2026). The templated FAQ came off in October
// because every page said the same thing with the name swapped in, which
// AdSense counts as scaled content; these answers must stay specific.
// Needs the built pages (npm run build:pages); deploy builds them first.
const fs = require('fs');
const path = require('path');
const core = require('../price-block-core');

const ROOT = path.join(__dirname, '..');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };

// The live price answer, from the price block.
const sum = core.summarise({ sales: 120, cards: 30, median: 2450, low: 300, high: 90000 }, [
  { label: '2024 Panini Prizm #309', sales: 40, median: 3500 },
  { label: '2024 Donruss Optic #209', sales: 20, median: 2900 },
  { label: '2024 Panini Prizm #309 Silver PSA 10', sales: 12, median: 18500 },
]);
const html = core.render(sum, { noun: 'Bo Nix', from: 'Oct 20', to: 'Dec 3', kind: 'player' });
check('a player page answers what his cards sell for, from his own sales',
  /What are Bo Nix's cards selling for\?/.test(html) && /median Bo Nix card sold for \$24\.50/.test(html)
  && /most-traded card is the 2024 Panini Prizm #309, at a \$35\.00 median over 40 sales/.test(html)
  && /Silver PSA 10 sells highest, at \$185/.test(html));
const lower = core.render(core.summarise({ sales: 90, cards: 20, median: 3969, low: 300, high: 90000 }, [
  { label: '2024 prizm #347', sales: 78, median: 3250 },
  { label: '2024 topps chrome #', sales: 30, median: 21900 },
  { label: '2024 donruss optic #209', sales: 20, median: 9000 },
]), { noun: 'Jayden Daniels', from: 'Oct 20', to: 'Dec 3', kind: 'player' });
check('...names cards capitalised, and never one without a number (live, Dec 2026)',
  /most-traded card is the 2024 Prizm #347/.test(lower) && /the 2024 Donruss Optic #209 sells highest, at \$90/.test(lower) && !/Chrome #(?!\d)/i.test(lower.match(/lp-price-qa">[^<]*/)[0]));
check('...a set page does not', !/selling for/.test(core.render(sum, { noun: '2024 Panini Prizm' })));
check('...and the Worker says which kind of page it fills', /kind: key\.split\(':'\)\[0\]/.test(fs.readFileSync(path.join(ROOT, 'worker.js'), 'utf8')));

const page = (slug) => {
  const f = path.join(ROOT, 'public', 'players', slug, 'index.html');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
};
const qa = (h) => ((h.match(/<section class="lp-qa">[\s\S]*?<\/section>/) || [''])[0]).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
if (!page('patrick-mahomes-ii')) {
  console.log('SKIP  built pages not here (run npm run build:pages)');
} else {
  const m = qa(page('patrick-mahomes-ii'));
  check('Mahomes: his rookie cards by set and number', /rookie year is 2017/.test(m) && /2017 Panini Prizm #269/.test(m) && /2017 Donruss Optic #177/.test(m), m.slice(0, 200));
  check('...his newest cards, the best-known products first', /newest cards\? His newest cards are from 2026: the 2026 Topps Chrome #\d+/.test(m));
  check('...and his rarest', /one-of-one parallels for him/.test(m));
  check('parallels and box variations filed as subsets are not listed', !/Aspirations|Status #|Stat Line|Base - /.test(qa(page('patrick-mahomes-ii')) + qa(page('bo-nix'))));
  check('a rookie year is the first year of pro cards, not college ones (Jaxson Dart: 2025)', /rookie year is 2025\. His rookie cards include the 2025 Panini Prizm #332/.test(qa(page('jaxson-dart'))));
  check('a college player is told "not yet" (Arch Manning)', /Does Arch Manning have rookie cards yet\? Not yet/.test(qa(page('arch-manning'))));
  check('a name ending in s takes an apostrophe alone', /Caleb Downs' rookie cards/.test(qa(page('caleb-downs'))));
  // No two pages share an answer: the whole point.
  const dir = path.join(ROOT, 'public', 'players');
  const seen = new Map();
  let dupes = 0, pages = 0;
  for (const slug of fs.readdirSync(dir)) {
    const h = page(slug);
    if (!h) continue;
    pages++;
    for (const a of (h.match(/<section class="lp-qa">[\s\S]*?<\/section>/) || [''])[0].match(/<p>[\s\S]*?<\/p>/g) || []) {
      if (seen.has(a) && seen.get(a) !== slug) dupes++;
      seen.set(a, slug);
    }
  }
  check('no answer is repeated word for word on another player page', dupes === 0, `${dupes} repeats across ${pages} pages`);
}
console.log(failures ? `\n${failures} player-qa check(s) failed` : '\nall player-qa checks passed');
process.exit(failures ? 1 : 0);
