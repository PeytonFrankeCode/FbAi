// Integration test for the home-page stats, and specifically for the two
// mover boards.
//
// "Biggest increase" is the easiest statistic here to get wrong, because the
// top of a percentage ranking is exactly where the noisiest estimates land. A
// card with two sales either side can post +400% off one lucky copy and outrank
// every genuine move; a player's mean price rises when their expensive cards
// merely trade more often. This site has already shipped that bug once, as a
// +7,127% mover built from sales whose parallel could not be read.
//
// So this fixture is built adversarially: alongside real movers it contains
// exactly the cards that would top a naive board, and the checks assert they do
// NOT appear. A version of these boards with the guards removed fails here.
let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch (err) {
  console.error('FAIL  node:sqlite unavailable on ' + process.version +
                ' — this test needs Node 22.5+. Update the runtime, do not skip it.');
  process.exit(1);
}
const path = require('path');

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE sales (
  item_id TEXT, sold_date TEXT, title TEXT, price_cents INTEGER, currency TEXT,
  listing_format TEXT, grader TEXT, grade TEXT, player TEXT, parallel TEXT,
  year TEXT, set_name TEXT, card_number TEXT, confidence REAL,
  best_offer INTEGER, bids INTEGER, image_url TEXT
)`);
db.exec(`CREATE TABLE daily (sold_date TEXT, sales INTEGER, priced INTEGER, total_cents INTEGER)`);

const DAY = 86400000;
const iso = (off) => new Date(Date.now() + off * DAY).toISOString().slice(0, 10);
const ins = db.prepare(
  `INSERT INTO sales (item_id, sold_date, title, price_cents, player, year, set_name,
                      parallel, card_number, grader, grade, confidence, image_url)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
let n = 0;

// days: -29..0. A move is the period's start against its end (owner, Oct
// 2026): the first 5 days (-30..-26) against the last 5 (-5..0).
const WINDOW = 30;
const RECENT = -2;   // in the last days of the period
const OLDER = -29;   // in its first days

// `sales` per half, at `price` dollars. A title is supplied because the raw-only
// filter reads it, not just the grade columns.
function card(opts) {
  // Base cards by default: the movers boards take base cards only (the market
  // index's rule), so a fixture that should reach them is a base card.
  const { player, set = 'Prizm', parallel = '', number = '1', year = '2022',
          oldPrice, newPrice, oldN, newN, title, grader = '', grade = '' } = opts;
  const t = title || [year, set, player, parallel, `#${number}`].filter(Boolean).join(' ');
  const put = (day, price, count) => {
    for (let k = 0; k < count; k++) {
      ins.run(`x${n++}`, iso(day + (k % 3)), t, Math.round(price * 100), player, year,
              set, parallel, number, grader, grade, 0.9, null);
    }
  };
  put(OLDER, oldPrice, oldN);
  put(RECENT, newPrice, newN);
}

// --- Genuine movers: plenty of sales both sides, a real rise -----------------
card({ player: 'Real Riser', oldPrice: 100, newPrice: 180, oldN: 12, newN: 12 });          // +80%
card({ player: 'Real Riser', parallel: 'Base', number: '2', oldPrice: 40, newPrice: 68, oldN: 10, newN: 10 });   // +70%
card({ player: 'Real Riser', number: '3', oldPrice: 200, newPrice: 320, oldN: 8, newN: 8 });   // +60%

// --- The Most Sold trap: one number, three different cards -------------------
// Taken from the live board. 2026 Topps Fernando Mendoza #301 exists as a base
// rookie, an on-card autograph and a redemption voucher — same player, same
// product, same number, prices an order of magnitude apart. Grouped together
// they averaged out to a figure that described none of them.
card({ player: 'Fernando Mendoza', year: '2026', set: 'Topps', parallel: '', number: '301',
       title: '2026 Topps Flagship Football - Fernando Mendoza RC #301 Las Vegas Raiders',
       oldPrice: 30, newPrice: 30, oldN: 14, newN: 14 });
card({ player: 'Fernando Mendoza', year: '2026', set: 'Topps', parallel: '', number: '301',
       title: '2026 Topps Flagship Fernando Mendoza RC #301 Rookie Real One Auto Raiders',
       oldPrice: 900, newPrice: 900, oldN: 9, newN: 9 });
card({ player: 'Fernando Mendoza', year: '2026', set: 'Topps', parallel: '', number: '301',
       title: '2026 Topps Redemption Card Fernando Mendoza Las Vegas Raiders 301',
       oldPrice: 25, newPrice: 25, oldN: 11, newN: 11 });

// --- The other half: one number, three parallels, and a BLANK column ---------
// The parallel column is filled on only 48% of sales. On the rest the parallel
// is in the title and nowhere else, so a SQL GROUP BY puts a plain base rookie,
// a Refractor and a Gold Refractor in one row. Every one of these has an empty
// parallel column on purpose.
card({ player: 'Jaxson Dart', year: '2025', set: 'Topps Chrome', parallel: '', number: '306',
       title: '2025 Topps Chrome Jaxson Dart #306',
       oldPrice: 20, newPrice: 20, oldN: 16, newN: 16 });
card({ player: 'Jaxson Dart', year: '2025', set: 'Topps Chrome', parallel: '', number: '306',
       title: '2025 Topps Chrome Jaxson Dart #306 Refractor',
       oldPrice: 75, newPrice: 75, oldN: 13, newN: 13 });
card({ player: 'Jaxson Dart', year: '2025', set: 'Topps Chrome', parallel: '', number: '306',
       title: '2025 Topps Chrome Jaxson Dart #306 Gold Refractor',
       oldPrice: 400, newPrice: 400, oldN: 10, newN: 10 });

// --- The live board, again: parallels the dictionary cannot read ------------
// "2026 Topps Fernando Mendoza #301" showed a $680 high and a photo of a foil
// card. Unread parallels joined the base pile: "Orange Foilboard /99" reads as
// unmatched, and so does "#301 Lava Foil". Neither is the base card.
(() => {
  const foil = ['2026 Topps Fernando Mendoza #301 Orange Foilboard /99 Raiders',
                '2026 Topps Fernando Mendoza #301 Lava Foil RC'];
  for (let k = 0; k < 12; k++) {
    ins.run(`f${n++}`, iso(RECENT + (k % 3)), foil[k % 2], 68000, 'Fernando Mendoza',
            '2026', 'Topps', '', '301', '', '', 0.9, 'foil.jpg');
  }
  // A plain base title with a photo, so the tile has a photo to pick.
  for (let k = 0; k < 4; k++) {
    ins.run(`b${n++}`, iso(RECENT + (k % 3)), '2026 Topps Fernando Mendoza RC #301 Rookie Card',
            3000, 'Fernando Mendoza', '2026', 'Topps', '', '301', '', '', 0.9, 'base.jpg');
  }
})();

// A base card whose team has a colour in its name must stay a base card.
card({ player: 'Jordan Love', year: '2020', set: 'Prizm', parallel: '', number: '325',
       title: '2020 Panini Prizm Jordan Love RC #325 Green Bay Packers',
       oldPrice: 40, newPrice: 40, oldN: 15, newN: 15 });

// No card number: every card the player has in the product, in one row.
card({ player: 'No Number', year: '2026', set: 'Topps', parallel: '', number: '',
       title: '2026 Topps No Number Rookie Lot',
       oldPrice: 50, newPrice: 50, oldN: 20, newN: 20 });

// --- The movers trap: autographs join the base card's row -------------------
// Same player, number and parallel column; the base card is flat at $20, but
// autographs start trading in the recent half. Mixed, the row reads +700%.
card({ player: 'Kind Mix', parallel: 'Base', number: '5', oldPrice: 20, newPrice: 20,
       oldN: 12, newN: 6, title: '2022 Prizm Kind Mix Base #5' });
card({ player: 'Kind Mix', parallel: 'Base', number: '5', oldPrice: 300, newPrice: 300,
       oldN: 0, newN: 6, title: '2022 Prizm Kind Mix Base #5 Rookie Auto' });

// --- The trap: a huge percentage off almost no data --------------------------
// Two sales each side. A naive board ranks this first at +900%; the
// minimum-sales-per-half floor must keep it off entirely.
card({ player: 'Thin Sample', oldPrice: 10, newPrice: 100, oldN: 2, newN: 2 });

// --- The trap: a cheap card whose percentage is meaningless ------------------
// $1 -> $6 is +500% and is noise. The price floor must exclude it.
card({ player: 'Penny Common', oldPrice: 1, newPrice: 6, oldN: 20, newN: 20 });

// --- The trap: a slab among raw copies --------------------------------------
// Same card key, but the recent sales are PSA 10s at 10x. That is a different
// market, not a price move, and the raw-only filter must drop the graded rows.
// What remains is flat, so this card must not appear as a riser.
card({ player: 'Slab Mixed', oldPrice: 50, newPrice: 50, oldN: 10, newN: 10 });
(() => {
  const t = '2022 Prizm Slab Mixed #1 PSA 10 GEM MINT';
  for (let k = 0; k < 12; k++) {
    ins.run(`g${n++}`, iso(RECENT + (k % 3)), t, 50000, 'Slab Mixed', '2022', 'Prizm',
            '', '1', 'PSA', '10', 0.9, null);
  }
})();

// --- The trap: a parallel that looks like a base card -----------------------
// The Jaxson Dart shape. The parallel column is blank on half of all sales, so
// the column cannot say which are base cards; the title has to. Older sales are
// the plain base card at $5; the recent ones name a Gold Refractor /50 at $500.
// Mixed, that is +9,900%. The recent sales are not this card at all.
(() => {
  for (let k = 0; k < 14; k++) {
    ins.run(`u${n++}`, iso(OLDER + (k % 3)), '2025 Topps Chrome Title Trap #1 RC', 500,
            'Title Trap', '2025', 'Topps Chrome', '', '1', '', '', 0.9, null);
  }
  for (let k = 0; k < 14; k++) {
    ins.run(`u${n++}`, iso(RECENT + (k % 3)), '2025 Topps Chrome Title Trap #1 Gold Refractor /50', 50000,
            'Title Trap', '2025', 'Topps Chrome', '', '1', '', '', 0.9, null);
  }
})();
// ...and one whose column names the parallel, doubling. Not a base card.
card({ player: 'Column Trap', parallel: 'Silver', number: '4', oldPrice: 50, newPrice: 100, oldN: 10, newN: 10 });

// --- One base card, written two ways ----------------------------------------
// The column says "Rated Rookie" on the older sales and nothing on the newer
// ones. It is one card, and must be one row — named as a Rated Rookie, and
// priced across both halves (+40%).
card({ player: 'Rated Merge', set: 'Donruss', parallel: 'Rated Rookie', number: '7',
       oldPrice: 50, newPrice: 50, oldN: 10, newN: 0 });
card({ player: 'Rated Merge', set: 'Donruss', number: '7',
       oldPrice: 70, newPrice: 70, oldN: 0, newN: 10 });

// --- The trap: one hot card must not carry a whole player -------------------
// Four cards. One triples; the other three are flat. The player's MEDIAN change
// is 0%, so they must not lead the player board — a mean would put them top.
card({ player: 'One Hot Card', number: '1', oldPrice: 50, newPrice: 200, oldN: 10, newN: 10 });
card({ player: 'One Hot Card', parallel: 'Base', number: '2', oldPrice: 50, newPrice: 50, oldN: 10, newN: 10 });
card({ player: 'One Hot Card', number: '3', oldPrice: 60, newPrice: 60, oldN: 10, newN: 10 });
card({ player: 'One Hot Card', number: '4', oldPrice: 70, newPrice: 70, oldN: 10, newN: 10 });

// --- A player who genuinely moved across their whole card list --------------
for (let c = 1; c <= 4; c++) {
  card({ player: 'Broad Riser', number: String(c),
         oldPrice: 100, newPrice: 150, oldN: 10, newN: 10 });   // every card +50%
}

// --- Players on the move: read off the market index ------------------------
// The market measures price as it changes: a card's sale against its own
// previous one, day to day. So the players here trade every day, as the
// market's players do, rather than in two bursts. PSA 10s, because the market
// follows slabs (MARKET_SERIES, Oct 2026).
function daily(player, number, startPrice, perDay) {
  for (let d = -29; d <= -1; d++) {
    const price = startPrice * Math.pow(1 + perDay, d + 29);
    ins.run(`d${n++}`, iso(d), `2023 Prizm ${player} #${number} PSA 10`, Math.round(price * 100),
            player, '2023', 'Prizm', '', number, 'PSA', '10', 0.9, null);
  }
}
// Four cards, each up ~1% a day: a player whose market rose.
for (let c = 1; c <= 4; c++) daily('Steady Climber', String(c), 40, 0.01);
// One card up 5% a day, three flat: the median of each day's resales is flat.
daily('Lone Spike', '1', 40, 0.05);
for (let c = 2; c <= 4; c++) daily('Lone Spike', String(c), 40, 0);
// A handful of resales at a huge move: too little to rank.
for (const [d, price] of [[-20, 10], [-19, 10], [-3, 90], [-2, 90]]) {
  ins.run(`t${n++}`, iso(d), '2023 Prizm Few Resales #1 PSA 10', price * 100, 'Few Resales', '2023', 'Prizm', '', '1', 'PSA', '10', 0.9, null);
}

// --- Set volume, for the demand board ---------------------------------------
// A cheap set that trades constantly must outrank an expensive one that barely
// moves, because demand is how much is changing hands.
for (let k = 0; k < 600; k++) {
  ins.run(`v${n++}`, iso(-(k % WINDOW)), '2023 Busy Set Player A Base', 800,
          `Filler ${k % 40}`, '2023', 'Busy Set', 'Base', String(k % 40), '', '', 0.9, null);
}
for (let k = 0; k < 40; k++) {
  ins.run(`w${n++}`, iso(-(k % WINDOW)), '2023 Quiet Set Player B Base', 90000,
          `Rich ${k % 10}`, '2023', 'Quiet Set', 'Base', String(k % 10), '', '', 0.9, null);
}

// The pre-aggregated totals table the endpoint reads for the headline figures.
db.exec(`INSERT INTO daily (sold_date, sales, priced, total_cents)
         SELECT sold_date, COUNT(*), COUNT(price_cents), SUM(price_cents)
         FROM sales GROUP BY sold_date`);

const d1 = {
  prepare(sql) {
    let bound = [];
    const api = {
      bind(...args) { bound = args; return api; },
      all() { return { results: db.prepare(sql).all(...bound) }; },
      run() { return { success: true, meta: db.prepare(sql).run(...bound) }; },
      first() { return db.prepare(sql).get(...bound) || null; },
    };
    return api;
  },
  batch(stmts) { return stmts.map(st => st.run()); },
};

const dbMod = require(path.join(__dirname, '..', 'db.js'));
dbMod.getNflDb = () => d1;
// The 90-day build's pauses between queries (_soldStatsRun) are wall time, not
// the CPU budget measured below.
process.env.SOLD_STATS_LONG_PAUSE_MS = '1';
process.env.CF_WORKER = '1';

const { app } = require(path.join(__dirname, '..', 'server.js'));
const PORT = 3204;
const server = app.listen(PORT);
const call = async (url) => (await fetch(`http://127.0.0.1:${PORT}${url}`)).json();

let failures = 0;
const check = (label, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
};
const names = (rows) => (rows || []).map(r => r.name || r.player);

(async () => {
  const s = await call(`/api/sold-stats?days=${WINDOW}`);
  check('sold-stats returns data', s.available === true,
        s.available ? `${s.pricedSales} priced sales` : `error=${s.error}`);
  if (!s.available) { server.close(); process.exit(1); }

  // ---- the existing boards still work ----
  check('most sold is ranked by sales', (s.mostSold || []).length > 0 &&
        (s.mostSold || []).every((r, i, a) => !i || a[i - 1].sales >= r.sales),
        `${(s.mostSold || []).length} rows, top=${s.mostSold[0] && s.mostSold[0].sales}`);
  check('most expensive is ranked by price', (s.priciest || []).length > 0 &&
        (s.priciest || []).every((r, i, a) => !i || a[i - 1].price >= r.price));

  // ---- lists are computed deep enough for the full leaderboard ----
  check('lists go deeper than the three the home strip shows',
        (s.mostSold || []).length > 3 && (s.topSets || []).length > 1,
        `mostSold=${s.mostSold.length} topSets=${s.topSets.length}`);

  // ---- highest demand by set ----
  const setNames = names(s.topSets);
  check('demand ranks the busy set above the expensive quiet one',
        setNames.indexOf('2023 Busy Set') > -1 &&
        setNames.indexOf('2023 Busy Set') < setNames.indexOf('2023 Quiet Set'),
        setNames.slice(0, 3).join(' | '));

  // ---- card movers: the real one is there ----
  const cardNames = names(s.cardMovers);
  check('a genuine riser reaches the card board',
        cardNames.some(x => /Real Riser/.test(x)),
        (s.cardMovers[0] && `${s.cardMovers[0].name} ${s.cardMovers[0].changePct}%`) || 'empty');

  // ---- card movers: every trap is excluded ----
  check('a +900% card with two sales a side is excluded',
        !cardNames.some(x => /Thin Sample/.test(x)),
        `min ${s.moversBasis.minSalesPerHalf}/half`);
  check('a $1 -> $6 common is excluded',
        !cardNames.some(x => /Penny Common/.test(x)),
        `floor $${s.moversBasis.minPrice}`);
  check('PSA 10s among raw copies do not become a price move',
        !cardNames.some(x => /Slab Mixed/.test(x)), 'raw-only filter');
  check('a parallel named only in the title never reaches the board',
        !cardNames.some(x => /Title Trap/.test(x)), 'base-card title test');
  check('  ...nor one named in the parallel column',
        !cardNames.some(x => /Column Trap/.test(x)), 'base-card column test');
  {
    const merged = (s.cardMovers || []).filter(r => /Rated Merge/.test(r.name));
    check('one base card written two ways is one row, named as a Rated Rookie',
          merged.length === 1 && /Rated Rookie #7$/.test(merged[0].name) && Math.abs(merged[0].changePct - 40) < 0.5,
          merged.map(r => `${r.name} ${r.changePct}%`).join(' | ') || 'missing');
  }
  check('every card on the board is a numbered base card',
        (s.cardMovers || []).every(r => / #\d+$/.test(r.name) && r.kind === 'base'),
        (s.cardMovers || []).filter(r => !/ #\d+$/.test(r.name)).map(r => r.name).join(' | ') || 'all numbered');

  {
    const mix = (s.cardMovers || []).filter(r => /Kind Mix/.test(r.name));
    check('autographs sharing a number do not become a price move',
      mix.every(r => Math.abs(r.changePct) < 5) && !mix.some(r => r.kind === 'auto'),
      mix.map(r => `${r.name} ${r.changePct}%`).join(' | ') || 'none on the board');
  }

  // The single most important property: nothing excluded may outrank the real
  // mover by sneaking in under another name.
  check('the top of the card board is a real mover, not an artefact',
        s.cardMovers.length > 0 && /Real Riser|Broad Riser|One Hot Card|Lone Spike|Steady Climber/.test(s.cardMovers[0].name),
        `${s.cardMovers[0] && s.cardMovers[0].name}`);

  // ---- Players on the move: the market's own players, ranked ----
  const playerNames = names(s.playerMovers);
  const climber = (s.playerMovers || []).find(p => p.player === 'Steady Climber');
  const spike = (s.playerMovers || []).find(p => p.player === 'Lone Spike');
  check('a player whose cards all rose is on the board, risen',
        !!climber && climber.changePct > 15, climber ? `${climber.changePct}% over ${climber.resales} resales` : 'missing');
  check('one spiking card does not carry a player whose others are flat',
        !!spike && Math.abs(spike.changePct) < 5, spike ? `${spike.changePct}% (a mean of cards would read ~+100%)` : 'missing');
  check('the broad riser outranks the one-card player',
        !!climber && !!spike && playerNames.indexOf('Steady Climber') < playerNames.indexOf('Lone Spike'),
        playerNames.slice(0, 3).join(' | '));
  check('a player with a handful of resales is not ranked', !playerNames.includes('Few Resales'),
        `min ${s.playerMovesBasis && s.playerMovesBasis.minResales} resales`);
  {
    const m = await call(`/api/market-index?days=${WINDOW}`);
    const fromMarket = ((m.playerMoves && m.playerMoves.players) || []).map(p => `${p.player} ${p.changePct}`);
    check('the board is the market index\'s own players, with the market\'s numbers',
          fromMarket.length > 0 && JSON.stringify(fromMarket) === JSON.stringify((s.playerMovers || []).map(p => `${p.player} ${p.changePct}`))
          && s.playerMovesBasis && s.playerMovesBasis.source === 'market-index',
          `${fromMarket.length} players, basis ${s.playerMovesBasis && s.playerMovesBasis.source}`);
  }

  // ---- the page must be able to say what it measured ----
  check('the basis of the boards is reported', !!s.moversBasis &&
        s.moversBasis.rawOnly === true && s.moversBasis.cardsConsidered > 0,
        s.moversBasis ? `${s.moversBasis.cardsConsidered} cards, split ${s.moversBasis.splitDate}` : 'missing');

  // ---- Most Sold has to be about ONE card ----------------------------------
  //
  // The board showed "2026 Topps Fernando Mendoza" — 482 sales, $269 average,
  // $11,000 high — with a photo of a PSA-slabbed autograph numbered /5. A base
  // rookie, an on-card auto and a redemption voucher grouped together produce
  // an average that describes none of them, on the most prominent tile on the
  // site.
  //
  // The fixture below is that exact card: one player, one product, one number,
  // three kinds, priced an order of magnitude apart.
  {
    const ms = s.mostSold || [];
    const mine = ms.filter(r => /Fernando Mendoza/.test(r.name));
    const byKind = Object.fromEntries(mine.map(r => [r.kind, r]));

    check('one card at one number is not one row when the kinds differ',
      mine.length === 3,
      mine.length ? mine.map(r => `${r.kind}:${r.sales}@$${r.avgPrice}`).join(' | ')
                  : 'the Mendoza rows are missing entirely');

    check('  ...the base card is priced as a base card',
      byKind.base && byKind.base.avgPrice === 30,
      byKind.base ? `$${byKind.base.avgPrice} avg` : 'no base row');
    check('  ...the autograph as an autograph',
      byKind.auto && byKind.auto.avgPrice === 900,
      byKind.auto ? `$${byKind.auto.avgPrice} avg` : 'no auto row');
    // The one that started this. A voucher is not the card it promises.
    check('  ...and the redemption voucher is neither',
      byKind.redemption && byKind.redemption.avgPrice === 25,
      byKind.redemption ? `$${byKind.redemption.avgPrice} avg` : 'no redemption row');

    // A tile reading "…#301" while holding autographs is not wrong about the
    // price so much as wrong about the card.
    check('  ...and the tile says which kind it is',
      byKind.auto && / Auto$/.test(byKind.auto.name)
      && byKind.redemption && / Redemption$/.test(byKind.redemption.name)
      && byKind.base && !/ (Auto|Relic|Redemption)$/.test(byKind.base.name),
      [byKind.base, byKind.auto, byKind.redemption].filter(Boolean).map(r => r.name).join(' | '));

    // Clicking a row labelled Auto must not run a search for base cards.
    check('  ...and clicking it searches for that kind',
      byKind.auto && /Auto/.test(byKind.auto.query),
      byKind.auto ? byKind.auto.query : '');
  }

  // ---- and the parallels, which the columns do not carry -------------------
  //
  // The parallel column is filled on 48% of sales; on the rest it is in the
  // title and nowhere else. A SQL GROUP BY therefore puts a $20 base rookie, a
  // $75 Refractor and a $400 Gold Refractor in one row. The fixture's three
  // Dart rows all have an EMPTY parallel column, so the only way to tell them
  // apart is to read the title.
  {
    const dart = (s.mostSold || []).filter(r => /Jaxson Dart/.test(r.name));
    const byPar = Object.fromEntries(dart.map(r => [r.parallel, r]));

    check('one number with three parallels is three rows, read from the title',
      dart.length === 3,
      dart.length ? dart.map(r => `${r.parallel}:${r.sales}@$${r.avgPrice}`).join(' | ')
                  : 'the Dart rows are missing');
    check('  ...each priced as itself',
      byPar.Base && byPar.Base.avgPrice === 20
      && byPar.Refractors && byPar.Refractors.avgPrice === 75
      && byPar['Gold Refractors'] && byPar['Gold Refractors'].avgPrice === 400,
      dart.map(r => `${r.parallel}=$${r.avgPrice}`).join(' | '));
    check('  ...and the tile names the parallel',
      byPar.Refractors && /Refractors/.test(byPar.Refractors.name),
      byPar.Refractors ? byPar.Refractors.name : '');

    // A base card's title very often ends in a team name, which reads as
    // "unmatched" rather than "base". Dropping those emptied the board in the
    // first version of this; they belong in the unnamed pile, and the count of
    // them is the size of what is still mixed together.
    check('the board reports how much it could not name',
      s.mostSoldBasis && typeof s.mostSoldBasis.unnamedParallelSales === 'number'
      && s.mostSoldBasis.salesRead > 0 && s.mostSoldBasis.truncated === false,
      JSON.stringify(s.mostSoldBasis));
  }

  // ---- one tile, one parallel ----------------------------------------------
  {
    const ms = s.mostSold || [];
    const base = ms.find(r => /Fernando Mendoza #301$/.test(r.name));
    check('an unread parallel does not join the base tile',
      base && base.avgPrice === 30 && base.topPrice === 30 && base.sales === 32,
      base ? `${base.sales} sales, $${base.avgPrice} avg, $${base.topPrice} high` : 'no base row');
    check('  ...and the base tile shows a base card\'s photo',
      base && base.imageUrl === 'base.jpg', base ? String(base.imageUrl) : '');
    check('  ...and it is counted, not silently lost',
      s.mostSoldBasis && s.mostSoldBasis.unplacedParallelSales >= 12,
      JSON.stringify(s.mostSoldBasis));
    const love = ms.find(r => /Jordan Love/.test(r.name));
    check('a team colour is not a parallel',
      love && love.sales === 30 && love.parallel === 'Base', love ? love.name : 'missing');
    check('a card with no number never makes the board',
      !ms.some(r => /No Number/.test(r.name)) && !ms.some(r => !/#/.test(r.name)),
      ms.filter(r => !/#/.test(r.name)).map(r => r.name).join(' | ') || 'none');
  }

  // ---- it has to fit in a Worker's CPU budget ----
  const t0 = Date.now();
  await call(`/api/sold-stats?days=90`);
  const ms = Date.now() - t0;
  check('sold-stats completes inside the Worker budget', ms < 2000, `${ms}ms`);

  server.close();
  console.log(failures ? `\n${failures} check(s) failed` : '\nall sold-stats checks passed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('THREW:', e && e.stack || e); process.exit(1); });
