// "Young quarterback cards, August to December" (owner, Dec 2026: the first
// data report, made to be linked to by card blogs and newsletters).
//
// The figures are a snapshot, worked out once from the sold data and kept
// here, so the page always reads the same and anyone quoting it can be checked.
//
// How they were made: football sales in USD from Aug 3-30 and Dec 1-28, 2026.
// Left out: accepted best offers (the real price is hidden), lots, breaks,
// reprints and customs, sales under $3 (under $5 ungraded), and the auctions
// we follow ourselves. A card counts when the same card, parallel and grade
// sold at least twice in each window; its change is median against median,
// and changes past 6x either way are treated as mismatches. A player's change
// is the median across their cards, weighted by the square root of the
// smaller window's sales. Players need 12 matched cards.
'use strict';
const SLUG = 'young-qb-card-prices-2026';
const PUBLISHED = '2026-12-29';
const TITLE = 'Caleb Williams Cards Up 34%, Most Young QBs Down Since August';
const STANDFIRST = 'We compared what the same football cards sold for before the season and in December. Six of the eight young quarterbacks we could measure fell by a quarter or more.';
const IMAGE = '/reports/young-qb-cards-2026.png';
// change: all matched cards. silver: ungraded Prizm Silver rookie, median in
// August and December, with the sales behind each.
const QBS = [
  { name: 'Caleb Williams', slug: 'caleb-williams', change: 34, cards: 125, sales: [742, 1028], silver: [176, 227.5, 30, 37], year: 2024 },
  { name: 'Shedeur Sanders', slug: 'shedeur-sanders', change: 16, cards: 42, sales: [200, 343], silver: [17.99, 27.75, 27, 48], year: 2025 },
  { name: 'Jaxson Dart', slug: 'jaxson-dart', change: -27, cards: 76, sales: [798, 489], silver: [81.99, 66, 55, 49], year: 2025 },
  { name: 'Bo Nix', slug: 'bo-nix', change: -33, cards: 52, sales: [336, 247], silver: [76, 40, 45, 28], year: 2024 },
  { name: 'Drake Maye', slug: 'drake-maye', change: -33, cards: 53, sales: [438, 175], silver: [149.25, 95, 28, 7], year: 2024 },
  { name: 'Tyler Shough', slug: 'tyler-shough', change: -35, cards: 22, sales: [169, 102], silver: [36, 20, 30, 14], year: 2025 },
  { name: 'Jayden Daniels', slug: 'jayden-daniels', change: -35, cards: 45, sales: [316, 154], silver: [100.49, 46.99, 52, 12], year: 2024 },
  { name: 'Cam Ward', slug: 'cam-ward', change: -43, cards: 14, sales: [196, 73], silver: [50.5, 28.99, 34, 18], year: 2025 },
];
const pct = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(Math.round(n)) + '%';
const usd = (n) => '$' + Math.round(n).toLocaleString('en-US');
const silverChange = (q) => (q.silver[1] / q.silver[0] - 1) * 100;
const cards = QBS.reduce((t, q) => t + q.cards, 0);
const sales = QBS.reduce((t, q) => t + q.sales[0] + q.sales[1], 0);

// Bars either side of zero: -50% at the left edge, +50% at the right.
const bars = () => '<figure class="qb-chart"><figcaption><strong>Change in sold price, August to December 2026</strong><span>Same card, same grade. Median across each player&rsquo;s cards.</span></figcaption><div class="qb-bars">'
  + QBS.map((q) => '<div class="qb-row" title="' + q.name + ': ' + pct(q.change) + ' across ' + q.cards + ' cards, ' + (q.sales[0] + q.sales[1]).toLocaleString('en-US') + ' sales">'
    + '<a href="/players/' + q.slug + '/">' + q.name + '</a><span class="qb-track" aria-hidden="true"><i class="' + (q.change > 0 ? 'up' : 'down') + '" style="width:' + Math.abs(q.change) + '%"></i></span>'
    + '<b>' + pct(q.change) + '</b></div>').join('') + '</div></figure>';
const silverTable = () => '<figure class="sold-table qb-table"><table><thead><tr><th>Prizm Silver rookie, ungraded</th><th class="num">Aug</th><th class="num">Dec</th><th class="num">Change</th></tr></thead><tbody>'
  + QBS.map((q) => '<tr><td><a href="/?q=' + encodeURIComponent(q.year + ' Prizm ' + q.name + ' Silver') + '">' + q.year + ' ' + q.name + '</a></td><td class="num">' + usd(q.silver[0]) + '</td><td class="num">' + usd(q.silver[1]) + '</td><td class="num">' + pct(silverChange(q)) + '</td></tr>').join('')
  + '</tbody></table><figcaption>Middle (median) sold price. Between 7 and 55 sales in each month; Drake Maye&rsquo;s December price is from 7.</figcaption></figure>';
const countTable = () => '<figure class="sold-table qb-table"><table><thead><tr><th>Player</th><th class="num">Change</th><th class="num">Cards</th><th class="num">Aug sales</th><th class="num">Dec sales</th></tr></thead><tbody>'
  + QBS.map((q) => '<tr><td>' + q.name + '</td><td class="num">' + pct(q.change) + '</td><td class="num">' + q.cards + '</td><td class="num">' + q.sales[0].toLocaleString('en-US') + '</td><td class="num">' + q.sales[1].toLocaleString('en-US') + '</td></tr>').join('') + '</tbody></table></figure>';

function renderBody({ adUnit = '', site = '' } = {}) {
  return '<div style="padding:28px 0 0"><span class="kicker">Data report</span><h1>' + TITLE + '</h1><p class="lede">' + STANDFIRST + '</p>'
    + '<div class="meta"><span>The Card Huddle</span><span>&middot;</span><span>' + PUBLISHED + '</span><span>&middot;</span><span>3 min read</span></div><article>'
    // The takes are the owner's own words (Dec 29, 2026), typos fixed only.
    // Do not reword them; the figures and captions around them are ours.
    + '<p>I believed that Bo Nix was going to have a better season with the new addition of Jaylen Waddle, and of course my Broncos fan bias.</p>'
    + '<p>Nix cards are down about 33% since August. Here is how all eight did:</p>'
    + bars()
    + '<h2>Why Caleb Williams is up 34%</h2><p>I believe that Caleb&rsquo;s prices being so high is a mix of a young team coming together and playing like a team. They have such good young receivers in Burden, Odunze and Loveland. They also have a great record and a bright future ahead of them.</p>'
    + '<h2>The drop that surprised me: Tyler Shough</h2><p>I knew that the rookie glaze would drop off a little bit, but I didn&rsquo;t think it would be that much. Yes, Shough isn&rsquo;t Mahomes, but he doesn&rsquo;t have the best team either. I figured they would come down a little bit, but I didn&rsquo;t think people would abandon him so quickly, especially after his strong start to the season.</p>'
    + adUnit
    + '<h2>Should you buy Jayden Daniels at $47?</h2><p>His ungraded Prizm Silver rookie was about $100 in August. All eight quarterbacks have that card:</p>'
    + silverTable()
    + '<p>I would wait a little longer. Daniels has shown his talent, but I don&rsquo;t think the Commanders can be a contender until they fix their defense. I would wait until the offseason and then maybe purchase one. His talent is one that should not be ignored if he can get his injuries decreased.</p>'
    + '<h2>Who I&rsquo;m watching next: Jaxson Dart</h2><p>I would watch Dart. Eventually coming back from a knee injury will bring some hype, especially to a Giants team in a weak division that has a legit chance at winning their division. With a solid defense and great additions such as Likely and Fields, with Harbaugh, there will be a lot of hype around Dart entering the season.</p>'
    + '<h2>How we worked it out</h2><p>We compared eBay sales from August 3&ndash;30 with December 1&ndash;28, 2026, and only matched the <strong>same card in the same grade</strong>. That gave ' + cards + ' cards and ' + sales.toLocaleString('en-US') + ' sales for these eight players.</p>'
    + countTable()
    + '<ul><li>Each card needed at least two sales in both months, and each player at least 12 matched cards. J.J. McCarthy and Michael Penix Jr. had too few.</li>'
    + '<li>Shedeur Sanders&rsquo; gain is the least certain: counting auctions alone, it shrinks from 16% to about 4%.</li>'
    + '<li>Football cards overall slipped about 7% over the same months. Patrick Mahomes was at &minus;4% and cards from before 2000 at +1%.</li>'
    + '<li>We left out accepted best offers (eBay hides the real price), lots, breaks, reprints and very cheap sales.</li>'
    + '<li>December sales come from <a href="https://www.thecardapi.com" rel="noopener" target="_blank">The Card API</a>. August sales come from our own earlier records. The two don&rsquo;t collect sales in exactly the same way, so treat these as good estimates, not exact figures. Mahomes and vintage cards barely moving suggests the comparison is fair.</li>'
    + '<li>This shows what already happened. It isn&rsquo;t advice on what to buy.</li></ul>'
    + '<h2>Use this chart</h2><p>Writers, podcasters and breakers are welcome to use these numbers and the chart below. Please credit The Card Huddle with a link to this page.</p>'
    + '<figure class="photo"><img src="' + IMAGE + '" width="1200" height="630" loading="lazy" alt="Bar chart of young quarterback card prices from August to December 2026: ' + QBS.map(q => q.name + ' ' + pct(q.change)).join(', ') + '"></figure>'
    + '<p>Want to check a card yourself? <a href="/">Search any football card</a> for its real sold prices, free.</p></article></div>';
}
const CSS = '.qb-chart{margin:28px 0}.qb-chart figcaption strong{display:block;color:var(--fg);font-size:16px}.qb-chart figcaption span{font-size:13.6px;color:var(--fg2)}'
  + '.qb-bars{margin-top:14px;display:grid;gap:10px}.qb-row{display:grid;grid-template-columns:130px 1fr 52px;gap:10px;align-items:center;font-size:14.5px}'
  + '.qb-row a{color:var(--fg)}.qb-row b{text-align:right;color:var(--fg);font-variant-numeric:tabular-nums}'
  + '.qb-track{position:relative;height:18px;background:linear-gradient(var(--fg3),var(--fg3)) center/1px 100% no-repeat}'
  + '.qb-track i{position:absolute;top:0;bottom:0}.qb-track .up{left:50%;background:#3987e5;border-radius:0 4px 4px 0}.qb-track .down{right:50%;background:#e66767;border-radius:4px 0 0 4px}'
  + '.qb-table{overflow-x:auto}.qb-table .num{font-variant-numeric:tabular-nums}'
  + '@media(max-width:640px){.qb-row{grid-template-columns:112px 1fr 46px;gap:8px;font-size:13.5px}.qb-table th,.qb-table td{padding:10px 9px}}';
// Listed with the articles: /news, the app's News tab and the news sitemap.
const LISTING = { slug: SLUG, title: TITLE, standfirst: STANDFIRST, category: 'Data report', author: 'The Card Huddle', status: 'published', publishedAt: PUBLISHED, updatedAt: PUBLISHED, body: STANDFIRST };
module.exports = { SLUG, PUBLISHED, TITLE, STANDFIRST, IMAGE, QBS, LISTING, CSS, pct, silverChange, renderBody };
