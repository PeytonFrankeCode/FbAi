// The price beside each checklist card (Dec 2026).
//
// The build writes data-ck="<player>|<number>" (set pages) or
// "<product>|<number>" (player pages) on each card; the price build stores
// each page's card medians under the same keys; the Worker joins the two.
// The failures that matter: the two sides normalising differently (no price
// ever shows), a key shared by two cards on one page (one card wears the
// other's price), and a price printed from nothing.
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const core = require(path.join(ROOT, 'price-block-core.js'));

let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
};

// ---- the key, both sides ----
{
  check('normKey matches the SQL _normCol: punctuation out, lowercase, spaces collapsed',
    core.normKey("Ja'Marr  Chase") === 'jamarr chase' && core.normKey('RR-12') === 'rr12'
      && core.normKey('D.K. Metcalf') === 'dk metcalf' && core.normKey(null) === '');
  const src = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const m = /function _normCol\(col\)[\s\S]*?for \(const ch of (\[[^\]]+\])/.exec(src);
  const sqlChars = m ? eval(m[1]).map(c => c === "''" ? "'" : c).sort().join('') : '';
  const jsChars = ["'", '.', ',', '"', '`', '’', '-'].sort().join('');
  check('  ...and strips exactly the characters _normCol strips', sqlChars === jsChars, `${sqlChars} vs ${jsChars}`);
  check('the shard is stable and in range',
    core.cardShard('player:bo-nix') === core.cardShard('player:bo-nix')
      && [...Array(200).keys()].every(i => { const s = core.cardShard('set:x' + i); return s >= 0 && s < core.CARD_SHARDS; }));
}

// ---- what a card shows ----
{
  check('a priced card shows its median and how many sold',
    core.cardPriceHtml([5135, 24]).includes('$51.35') && core.cardPriceHtml([5135, 24]).includes('24 sold'));
  check('  ...one sale reads "1 sale"', core.cardPriceHtml([900, 1]).includes('1 sale'));
  check('  ...and no data shows nothing, never "$NaN" or "0 sold"',
    core.cardPriceHtml(undefined) === '' && core.cardPriceHtml([null, 3]) === '' && core.cardPriceHtml([500, 0]) === '');
}

// ---- the build side: the price build's lists ----
{
  const S = require(path.join(ROOT, 'server.js'));
  const productOf = (y, s) => (y === '2024' && s === 'donruss' ? { id: '2024-donruss-football' } : null);
  const playerOf = (p) => (p === 'bo nix' ? { slug: 'bo-nix' } : null);
  const setRows = { results: [
    { y: '2024', s: 'donruss', p: 'bo nix', n: '301', median: 1200, sales: 30 },
    { y: '2024', s: 'donruss', p: 'bo nix', n: '301', median: 9900, sales: 2 }, // same card, other spelling: fewer sales lose
    { y: '2024', s: 'donruss', p: '', n: '5', median: 100, sales: 4 },          // no player: no key
    { y: '1999', s: 'topps', p: 'bo nix', n: '1', median: 100, sales: 4 },      // no page
  ] };
  const playerRows = { results: [
    { y: '2024', s: 'donruss', p: 'bo nix', n: '301', median: 1200, sales: 30 },
    { y: '2024', s: 'donruss', p: 'bo nix', n: '', median: 1200, sales: 30 },
  ] };
  const lists = S._priceCardLists(new Map(), setRows, playerRows, productOf, playerOf, () => true);
  const set = lists.get('set:2024-donruss-football'), pl = lists.get('player:bo-nix');
  check('a set page lists its cards by player|number',
    set && JSON.stringify(set) === JSON.stringify({ 'bo nix|301': [1200, 30] }), JSON.stringify(set));
  check('a player page lists its cards by product|number',
    pl && JSON.stringify(pl) === JSON.stringify({ '2024-donruss-football|301': [1200, 30] }), JSON.stringify(pl));
  const none = S._priceCardLists(new Map(), setRows, playerRows, productOf, playerOf, () => false);
  check('pages the build is not keeping get no list', none.size === 0);
}

// ---- the page side: data-ck only where it names one card ----
{
  const b = fs.readFileSync(path.join(ROOT, 'scripts', 'build-landing-pages.js'), 'utf8');
  check('the build keys cards with the same normKey the price build matches on',
    /normKey: priceNorm/.test(b) && /setCardAttr\(cl, c\)/.test(b));
  check('  ...and leaves a key off when two cards on the page would share it',
    /=== 1 \?/.test(b) || /!== 1/.test(b) || /> 1/.test(b));
}

// ---- the Worker joins them ----
{
  const w = fs.readFileSync(path.join(ROOT, 'worker.js'), 'utf8');
  check('the Worker fills prices only on checklist cards that carry a key',
    /ul\.lp-cards li\[data-ck\]/.test(w) && /class CardPriceFiller/.test(w));
  check('  ...and a subset page reads its product\'s list',
    /export function cardListKeyForPath/.test(w) && /subset:\(\[\^\/\]\+\)\\\//.test(w));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checklist-price checks passed');
process.exit(failures ? 1 : 0);
