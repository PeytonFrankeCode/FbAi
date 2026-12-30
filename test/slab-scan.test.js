// Slab scanner (owner, Dec 2026): the label reader in public/slab.js turns the
// words on a graded card's label into a sold-price search.
const fs = require('fs');
const path = require('path');
const C = require('../public/slab.js');
let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? '  — ' + detail : ''}`); if (!ok) failures++; };
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const ix = C.buildIndex(['Bo Nix', 'patrick mahomes ii', 'Justin Herbert', 'C.J. Stroud', 'Shedeur Sanders', 'Prizm Silver', 'A/B Two', 'Cam Ward', 'Cam Warr'],
  [['a', '2024 Panini Prizm Football', 2024], ['b', '2020 Panini Donruss Optic Football', 2020], ['c', '2020 Donruss Football', 2020], ['d', '2017 Panini Prizm Football', 2017],
    ['e', '2023 Panini Select Football', 2023], ['f', '2025 Topps Chrome Football', 2025], ['g', '2025 Topps Football', 2025]]);
const p = (t) => { const r = C.parseLabel(t, ix); return `${C.cardText(r)} | ${r.grader} ${r.grade}`; };
const is = (label, text, want) => check(label, p(text) === want, p(text));

is('a PSA label', '2024 PANINI PRIZM #333\nBO NIX GEM MT\nSILVER PRIZM 10\n12345678 PSA', '2024 Prizm Bo Nix Silver #333 | PSA 10');
is('letters read as digits and back, and the longest set name', '2O20 PANINI DONRUSS OPTIC\nJUSTIN HERBERT NM-MT\n#153 8 PSA', '2020 Donruss Optic Justin Herbert #153 | PSA 8');
is('a BGS label: Gem Mint is 9.5, and the suffix is left off the search', 'BECKETT\n2017 Panini Prizm #269\nPatrick Mahomes II RC\nGEM MINT 9.5', '2017 Prizm Patrick Mahomes #269 | BGS 9.5');
is('a name one letter out', 'CGC\nGEM MINT 10\n2025 Topps Chrome\nShedeur Sandors\n#201 Refractor', '2025 Topps Chrome Shedeur Sanders Refractor #201 | CGC 10');
is('initials with dots', 'SGC\n2023 PANINI SELECT\nC.J. STROUD\nMINT 9 #44', '2023 Select C.J. Stroud #44 | SGC 9');
is('a maker it cannot read is left to pick, never assumed to be PSA', '2023 PANINI SELECT\nJUSTIN HERBERT\nMINT 9 #44', '2023 Select Justin Herbert #44 | null 9');
is('  ...unless the label uses PSA\'s own shorthand', '2023 PANINI SELECT\nJUSTIN HERBERT\nGEM MT 10', '2023 Select Justin Herbert | PSA 10');
check('a name two players are equally close to is left for the reader to fill in', C.parseLabel('2025 TOPPS\nCAM WARX MINT 9', ix).player === null);
check('background print is not a card', !C.enough(C.parseLabel('EBAY STORE 45 CARDS\nTHANK YOU', ix)));
check('a serial or cert number is not a year', C.parseLabel('BO NIX\n#2024 81202455', ix).year === null);
const m = C.merge([{ player: 'Bo Nix', exact: true, year: 2024, grade: 10 }, { player: 'Bo Mix', exact: false, year: 2024, grade: 9 }, { player: null, year: 2021, grade: 10 }]);
check('several looks are voted on, an exact name counting double', m.player === 'Bo Nix' && m.year === 2024 && m.grade === 10);

const js = read('public/slab.js'); const app = read('public/app.js');
check('it reads on the device: no photo is sent anywhere', !/\/api\//.test(js) && !/https?:\/\//.test(js.replace(/^\s*\/\/.*$/gm, '')));
check('the reader asks before it searches', /Is this your card\?/.test(js) && /See sold prices/.test(js));
check('the text reader ships with the site', ['tesseract.min.js', 'worker.min.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-lstm.wasm.js', 'eng.traineddata.gz', 'LICENSE.md'].every(f => fs.existsSync(path.join(__dirname, '..', 'public', 'vendor', 'ocr', f))));
check('the camera is allowed on our own pages', /camera=\(self\)/.test(read('public/_headers')));
check('it opens from the search tabs and the photo scanner, and loads only then', (read('public/index.html').match(/openSlabScan\(\)/g) || []).length === 3 && !/src="\/?slab\.js/.test(read('public/index.html')) && /_slabLoading\.src = '\/slab\.js'/.test(app));
check('a scan searches Sold', /onSearch\(q\) \{\s*switchSearchSub\('search'\);\s*_setMode\('sold'\);/.test(app));
console.log(failures ? `\n${failures} check(s) failed` : '\nall slab-scan checks passed');
process.exit(failures ? 1 : 0);
