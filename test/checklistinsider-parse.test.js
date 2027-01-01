// Reading a checklistinsider.com page (owner, Oct 2026: "a lot of the new
// checklists don't have the parallels"). The page below copies the site's
// markup: each parallel ends in "<br />" and a line break, most carry pack
// odds, and the Checklist tab heading is not always there, so reading starts
// at the Base heading.
'use strict';
const path = require('path');
const { parsePage, parseParallels } = require(path.join(__dirname, '..', 'scripts', 'import-checklistinsider.js'));

let failures = 0;
const check = (label, ok, detail) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`); if (!ok) failures++; };

const page = `<p>Intro text about parallels.</p><p>&nbsp;</p><h3 id="base-checklist">Base Checklist</h3><div>150 cards.</div><div></div><div><span style="text-decoration: underline;"><em>Parallels</em>:</span><br />
Glitter Holiday (1:3)<br />
Light Blue &amp; White Glitter Holiday (1:13)<br />
Purple Glitter Holiday /99 (1:435)<br />
25th /25 (1:1,725)<br />
Golden Glitter Holiday 1/1 (1:66,377)</div><div>1 Marvin Harrison Jr. - Arizona Cardinals<br />
2 Kyler Murray - Arizona Cardinals<br />
3 Trey McBride - Arizona Cardinals</div><p>&nbsp;</p><h3 id="base-rookies-checklist">Base Rookies Checklist</h3><div>50 cards.</div><div>Odds - 2 per pack.</div><div><span><em>Parallels</em>:</span><br />
Glitter Holiday (1:8)<br />
Red Metallic Holiday /10 (1:6,782)</div><div>151 Fernando Mendoza - Las Vegas Raiders RC<br />
152 Jeremiyah Love - New York Jets RC</div><h3>Team Checklist</h3>`;

const sets = parsePage(page);
const base = sets.find(s => s.name === 'Base');
check('the Base set is read, though reading starts at its own heading', !!base && base.cards.length === 3, JSON.stringify(sets.map(s => s.name)));
check('  ...with every parallel in its list, not only the first',
  base && base.parallels.length === 5, JSON.stringify(base && base.parallels));
check('  ...the pack odds kept out of the names, and the print runs read past them',
  base && base.parallels[0].name === 'Glitter Holiday' && base.parallels[1].name === 'Light Blue & White Glitter Holiday'
  && base.parallels[2].printRun === 99 && base.parallels[3].name === '25th' && base.parallels[3].printRun === 25
  && base.parallels[4].name === 'Golden Glitter Holiday' && base.parallels[4].printRun === 1, JSON.stringify(base && base.parallels));
const rk = sets.find(s => s.name === 'Base Rookies');
check('the next set gets its own list, and its cards are not read as parallels',
  rk && rk.parallels.length === 2 && rk.parallels[1].printRun === 10 && rk.cards.length === 2 && rk.cards[0].rookie, JSON.stringify(rk));
check('a list on one line, and one-of-ones, read right',
  JSON.stringify(parseParallels('Gold /50, Red /25, Black 1/1\nInception - 1/1\nPurple - /150'))
  === JSON.stringify([{ name: 'Gold', printRun: 50 }, { name: 'Red', printRun: 25 }, { name: 'Black', printRun: 1 }, { name: 'Inception', printRun: 1 }, { name: 'Purple', printRun: 150 }]));
// 2026 Panini Prizm: autograph sets list "Versions:", not "Parallels:".
const ver = parsePage(`<h3>Base Checklist</h3><div>1 card.</div><div>1 Sean Taylor - Washington Redskins</div><h3>Patch Autographs Checklist</h3><div>2 cards.</div><div>/199 or less.</div><div>Refer to the Downloads tab for the version breakdown.</div><div><span><em>Versions</em>:</span><br />
Base Auto /149 or less<br />
Preferred Silver /49 or /15<br />
Silver Prizms /99 or less<br />
Gold Prizms /10<br />
Black Finite Prizms 1/1</div><div>1 Derrick Brooks - Tampa Bay Buccaneers /199<br />
2 Joe Montana - San Francisco 49ers /25 (no base)</div><h3>Team Checklist</h3>`).find(s => s.name === 'Patch Autographs');
check('a "Versions" list is read as parallels, without the base card, and a run that differs by card is left out',
  ver && ver.cards.length === 2 && JSON.stringify(ver.parallels) === JSON.stringify([{ name: 'Preferred Silver', printRun: null }, { name: 'Silver Prizms', printRun: null }, { name: 'Gold Prizms', printRun: 10 }, { name: 'Black Finite Prizms', printRun: 1 }]), JSON.stringify(ver));
const acc = parsePage('<h3>Base Checklist</h3><div>2 cards.</div><div>B25-EL Eli Willits - Washington Nationals<br />\nB25-ÉP Émilien Pitre - Tampa Bay Rays</div><h3>Team Checklist</h3>')[0];
check('a card number with an accent is a card', acc && acc.cards.length === 2 && acc.cards[1].number === 'B25-ÉP' && acc.cards[1].player === 'Émilien Pitre', JSON.stringify(acc && acc.cards));
// Which set of ours takes a list (2026 Topps Midnight: its Base and Base
// Autographs share every number and player, and the Base list landed on the
// autographs).
const { matchSetForParallels, fillParallels, cardKey } = require(path.join(__dirname, '..', 'scripts', 'sync-checklistinsider.js'));
const mk = (name, n, from = 1) => ({ name, cards: Array.from({ length: n }, (_, i) => ({ number: String(i + from), player: 'Player ' + (i + from) })) });
const pick = (ours, theirs) => { const i = matchSetForParallels(ours, ours.map(o => new Set(o.cards.map(cardKey))), theirs.cards.map(cardKey), theirs); return i < 0 ? null : ours[i].name; };
const midnight = [mk('Base', 100), mk('Base Autographs', 75)];
check('a Base list goes to the Base, not to an autograph set with the same numbers and players',
  pick(midnight, mk('Base', 100)) === 'Base' && pick(midnight, mk('Base Autographs', 75)) === 'Base Autographs');
const holiday = [mk('Base', 200), mk('Base Chrome', 200)];
check('  ...a Base of 150 finds our Base of 200 (base and rookies together), and the 50 rookies\' own list goes nowhere',
  pick(holiday, mk('Base', 150)) === 'Base' && pick(holiday, mk('Base Chrome', 150)) === 'Base Chrome' && pick(holiday, mk('Base Rookies', 50, 151)) === null);
const gold = [{ name: 'Gold', printRun: 50 }, { name: 'Red', printRun: 5 }];
const a = { parallels: [] }, b = { parallels: [{ name: 'Silver', printRun: null }] }, c = { parallels: [{ name: 'Gold', printRun: 50 }] };
check('  ...a set with no parallels takes theirs, one from another source keeps its own, and a short list we built from the site is replaced',
  fillParallels(a, { parallels: gold }, false) === 2 && a.parallels.length === 2
  && fillParallels(b, { parallels: gold }, false) === 0 && b.parallels[0].name === 'Silver'
  && fillParallels(c, { parallels: gold }, true) === 1 && c.parallels.length === 2);
const src = require('fs').readFileSync(path.join(__dirname, '..', 'scripts', 'sync-checklistinsider.js'), 'utf8');
check('the sync fills a held set with no parallels (and a short list it built itself), and can re-read unchanged pages to do it',
  /function fillParallels\(/.test(src) && /--parallels/.test(src) && /lacksParallels\(load\(direct\)\)/.test(src));

// 2026 Bowman Sapphire: no "Base Checklist" heading and no tab heading; the
// sets are "Base Chrome NFL Sapphire Checklist" and so on, under the page's
// "<product> Checklist" heading (after a "Checklist Rundown" one).
const sapphire = `<h2>2026 Bowman Sapphire Football Checklist Rundown</h2><p>Mixing NFL and NIL players.</p><h3>2026 Bowman Sapphire Football Product Configuration</h3><ul><li>4 cards per pack</li></ul>
<h2>2026 Bowman Sapphire Football Checklist</h2><p>SUBJECT TO CHANGE.</p><h3>Base Chrome NFL Sapphire Checklist</h3><p>100 cards.<br />
Parallels:<br />
Gold Sapphire /50 (1:21)<br />
Padparadscha Sapphire 1/1 (1:1,010)<br />
Broken /0 (1:9)</p><p>BCV-1 Trey McBride - Arizona Cardinals<br />
BCV-2 Michael Wilson - Arizona Cardinals</p><h3>Base Chrome NFL Rookies Sapphire Checklist</h3><p>100 cards.</p><p>BCV-101 Fernando Mendoza - Las Vegas Raiders RC</p>`;
const ss = parsePage(sapphire);
check('a page with no Base or tab heading is read from its "<product> Checklist" heading',
  ss.length === 2 && ss[0].name === 'Base Chrome NFL Sapphire' && ss[0].cards.length === 2 && ss[1].cards[0].rookie === true, JSON.stringify(ss.map(x => [x.name, x.cards.length])));
check('  ...a "/0" on the page is read as unnumbered, not a print run of 0',
  ss[0] && ss[0].parallels.find(p => p.name === 'Broken').printRun === null && ss[0].parallels.find(p => p.name === 'Gold Sapphire').printRun === 50);

// 2026-27 Topps Chrome Basketball was taken for 2026-27 Topps Flagship: the
// brand was the only word they shared.
const { nameWords, sameProductWords } = require('../scripts/sync-checklistinsider.js');
const same = (a, b) => sameProductWords(nameWords(a), nameWords(b));
check('Topps Chrome is not Topps Flagship, nor plain Topps', !same('2026-27-topps-chrome-basketball', '2026-27-topps-flagship-basketball') && !same('2026-topps-chrome-football', '2026-topps-football'));
check('  ...but Flagship is plain Topps, and other spellings of one product still match', same('2026-topps-flagship-football', '2026-topps-football')
  && same('2026-topps-london-games-flagship-football', '2026-topps-london-games-football') && same('2025-26-topps-3-basketball', '2025-26-topps-three-basketball')
  && same('2025-bowman-university-best-football', '2025-bowmans-best-football') && same('2023-24-topps-chrome-ote-basketball', '2023-24-topps-chrome-overtime-elite-basketball')
  && same('2024-topps-inception-baseball', '2024-topps-inception-mlb-baseball'));

// 2026 Immaculate prints each card's run after its team.
const runs = parsePage(`<h2>2026 Panini Immaculate Football Checklist</h2><h3>Base Checklist</h3><p>3 cards.</p><p>1 Sam Leavitt - LSU Tigers /60 RC<br />
2 Emmitt Smith/Barry Sanders - Dallas Cowboys/Detroit Lions /15<br />
3 Tyrese Maxey - Los Angeles Lakers/Philadelphia 76ers</p>`)[0].cards;
check('a print run after the team is the card\'s run, not the team\'s name', runs[0].team === 'LSU Tigers' && runs[0].printRun === 60 && runs[0].rookie === true
  && runs[1].team === 'Dallas Cowboys/Detroit Lions' && runs[1].printRun === 15 && runs[2].team === 'Los Angeles Lakers/Philadelphia 76ers' && !('printRun' in runs[2]), JSON.stringify(runs));

// Dec 31, 2026: lists run together with semicolons, a bracket missing from the
// odds, and "Base /5" among a set's Versions.
const { parseParallels: pp, parallelLines: pl2 } = require('../scripts/import-checklistinsider');
check('"Red /10; Orange /5; Gold 1/1." is three parallels, and broken odds are not part of a name',
  JSON.stringify(pp('Red /10; Orange /5; Gold 1/1.').map(x => [x.name, x.printRun])) === '[["Red",10],["Orange",5],["Gold",1]]' && pp('Padparadscha 1:14,423)')[0].name === 'Padparadscha');
check('  ...and "Base /5" in a Versions list is the card, not a parallel', pl2('Versions:\nBase /5\nBrand Logos /15\n1 Abdul Carter - New York Giants') === 'Brand Logos /15');
check('  ...odds before "Jumbo", a full stop after the odds and a heading in the list are not part of a name',
  JSON.stringify(pp('Gold Geometric Refractor /50 (1:31 Breaker) Jumbo\nSuperFractor 1/1 (1:975).\nBreaker Parallels: Geometric Refractor\nJumbo/FDI Exclusive Parallels').map(x => [x.name, x.printRun])) === '[["Gold Geometric Refractor",50],["SuperFractor",1],["Geometric Refractor",null]]');
{
  const m = require('../scripts/sync-checklistinsider.js').matchSetForParallels, k = new Set(['1|a', '2|b']);
  check('two sets of ours with the same cards and neither of that name: no guess', m([{ name: 'Rookie Numbers' }, { name: 'Rookie Gloves' }], [k, k], ['1|a', '2|b'], { name: 'Rookie Shoes' }) === -1
    && m([{ name: 'Rookie Numbers' }, { name: 'Rookie Gloves' }], [k, k], ['1|a', '2|b'], { name: 'Rookie Gloves' }) === 1);
}
const { versionsAreSets } = require('../scripts/sync-checklistinsider.js');
check('versions we hold as sets of their own are not parallels of another set',
  versionsAreSets([{ name: 'Rookie Numbers' }, { name: 'Rookie Pigskin Laces' }], { name: 'Rookie Pigskin', parallels: [{ name: 'Laces' }] })
  && !versionsAreSets([{ name: 'Rookie Numbers' }], { name: 'Rookie Numbers', parallels: [{ name: 'Gold' }] }));

console.log(failures ? `\n${failures} check(s) failed` : '\nall checklistinsider-parse checks passed');
process.exit(failures ? 1 : 0);
