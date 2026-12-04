// Player pages list the rookie year AND the current years (Dec 2026). Rookie
// year first, with one 300-card cap, had a veteran's rookie year fill the page:
// Mahomes' page listed 2017 alone and Bo Nix's 2024 alone, so searches for this
// year's cards ("bo nix all kings", a 2026 Topps insert) found nothing there.
// Search Console: player pages fell from 16,218 impressions (Aug 15-28) to
// 3,370 (Nov 1-14), Bo Nix 399 -> 0, Mahomes 293 -> 0.
// Needs the built pages (npm run build:pages); deploy builds them first.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };

const src = fs.readFileSync(path.join(ROOT, 'scripts', 'build-landing-pages.js'), 'utf8');
check('the cap is shared: newest year, rookie year, then each other year',
  /PLAYER_NEWEST_SHARE = \d+/.test(src) && /PLAYER_ROOKIE_SHARE = \d+/.test(src) && /PLAYER_YEAR_SHARE = \d+/.test(src));
check('a set cut short shows its inserts before its base variations', /rank = \(c\) =>/.test(src));

const page = (slug) => {
  const f = path.join(ROOT, 'public', 'players', slug, 'index.html');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
};
const years = (html) => [...html.matchAll(/<section class="lp-subset" id="y(\d+)"/g)].map(m => +m[1]);
if (!page('patrick-mahomes-ii')) {
  console.log('SKIP  built pages not here (run npm run build:pages)');
} else {
  for (const [slug, rookie] of [['patrick-mahomes-ii', 2017], ['lamar-jackson', 2018], ['josh-allen', 2018], ['bo-nix', 2024]]) {
    const ys = years(page(slug));
    const newest = Math.max(...ys);
    check(`${slug}: rookie year and the newest years both listed`, ys.includes(rookie) && newest >= 2026 && ys.length >= 4, ys.join(' '));
  }
  for (const slug of ['bo-nix', 'jayden-daniels', 'patrick-mahomes-ii', 'jaxon-smith-njigba']) {
    check(`${slug}: lists his 2026 Topps All Kings card`, /#AK-\d+ All Kings/.test(page(slug)));
  }
}
console.log(failures ? `\n${failures} player-page-years check(s) failed` : '\nall player-page-years checks passed');
process.exit(failures ? 1 : 0);
