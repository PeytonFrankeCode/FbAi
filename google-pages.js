// The pages Google is asked to list (owner, Jan 2027).
//
// On Nov 26, 2026 Google went from showing the site about 400 times a day to
// about 27, with no manual action, security issue or removal behind it. The
// site was offering 2,333 pages, most of them checklists bigger sites also
// have, while 250 players and 100 sets had earned 81% and 97% of the searches
// for their kind. So Google is offered only those, and only while they have
// sold prices of ours on them (or are a new release).
//
// Only Google: every page stays up, linked and open to Bing and the rest, and
// keeps its ads. To undo it, set GOOGLE_PAGES_ONLY to false.
//
// Source: search-earners.js (Jul-Oct 2026) plus Search Console's last 3
// months, exported 2027-01-01; ranked by impressions, a click counting 20.
'use strict';
const GOOGLE_PAGES_ONLY = true;
const PLAYERS = new Set([
  'jaxon-smith-njigba', 'jaxson-dart', 'puka-nacua', 'amon-ra-st-brown', 'myles-garrett', 'caleb-downs',
  'ty-simpson', 'makai-lemon', 'justin-jefferson', 'jared-goff', 'emeka-egbuka', 'tyler-shough',
  'brock-purdy', 'bryce-underwood', 'bo-nix', 'bijan-robinson', 'jayden-daniels', 'christian-mccaffrey',
  'patrick-mahomes-ii', 'sam-darnold', 'garrett-nussmeier', 'saquon-barkley', 'drake-maye',
  'matthew-stafford', 'ceedee-lamb', 'josh-allen', 'tetairoa-mcmillan', 'drew-allar', 'brock-bowers',
  'bryce-young', 'baker-mayfield', 'dak-prescott', 'jeremiah-smith', 'caleb-williams', 'jordan-love',
  'jalen-hurts', 'devon-achane', 'trey-mcbride', 'george-pickens', 'zay-flowers', 'quinshon-judkins',
  'jalen-coker', 'jeffery-simmons', 'lamar-jackson', 'brett-favre', 'travis-hunter', 'carnell-tate',
  'mykel-williams', 'parker-washington', 'jonathan-taylor', 'cooper-kupp', 'dallas-turner', 'jordan-addison',
  'jaylen-waddle', 'pat-bryant', 'michael-penix-jr', 'breece-hall', 'tyson-bagent', 'maxx-crosby',
  'jordyn-tyson', 'jahmyr-gibbs', 'travis-etienne-jr', 'george-kittle', 'kc-concepcion', 'micah-parsons',
  'cam-ward', 'fran-tarkenton', 'aaron-rodgers', 'cam-skattebo', 'denzel-boston', 'fernando-mendoza',
  'dandre-swift', 'omarion-hampton', 'jamarr-chase', 'garrett-wilson', 'kyren-williams', 'ladd-mcconkey',
  'courtland-sutton', 'davante-adams', 'daniel-jones', 'dj-moore', 'arch-manning', 'jerry-rice',
  'isaac-teslaa', 'deshaun-watson', 'brian-burns', 'rashee-rice', 'rj-harvey', 'leonard-williams',
  'colston-loveland', 'keon-coleman', 'james-cook', 'maurice-jones-drew', 'daunte-culpepper', 'devin-neal',
  'fred-warner', 'ray-lewis', 'aaron-jones', 'kyle-hamilton', 'carson-beck', 'javonte-williams',
  'hunter-henry', 'dalton-kincaid', 'stefon-diggs', 'tom-brady', 'nick-emmanwori', 'malik-nabers',
  'joe-burrow', 'kyler-murray', 'jayden-reed', 'christian-okoye', 'rod-smith', 'odell-beckham-jr',
  'chris-olave', 'nic-scourton', 'jaydon-blue', 'penei-sewell', 'brian-urlacher', 'vince-young', 'jim-kelly',
  'lawrence-taylor', 'tj-hockenson', 'tee-higgins', 'bucky-irving', 'marcus-mariota', 'brian-thomas-jr',
  'max-duggan', 'arian-foster', 'derwin-james-jr', 'earl-campbell', 'justin-herbert', 'kyle-shanahan',
  'drew-bledsoe', 'christian-watson', 'mike-evans', 'jameson-williams', 'kyle-mccord', 'nick-foles',
  'nico-collins', 'brian-dawkins', 'antonio-gates', 'cooper-dejean', 'jj-watt', 'eli-stowers',
  'andre-johnson', 'doug-flutie', 'rhamondre-stevenson', 'ollie-gordon-ii', 'avery-johnson', 'julius-peppers',
  'budda-baker', 'don-majkowski', 'brandon-aubrey', 'dj-turner', 'quentin-johnston', 'tyler-higbee',
  'joe-mixon', 'khalil-shakir', 'nick-singleton', 'uchenna-nwosu', 'savion-williams', 'cameron-heyward',
  'dexter-lawrence', 'warren-moon', 'amari-cooper', 'braelon-allen', 'curtis-samuel', 'harrison-smith',
  'dante-moore', 'jadan-baugh', 'antonio-freeman', 'kendre-miller', 'marshawn-lloyd', 'mike-ditka',
  'montez-sweat', 'adrian-peterson', 'barry-sanders', 'derek-carr', 'michael-irvin', 'alan-faneca',
  'kaleb-johnson', 'jamaal-charles', 'adam-vinatieri', 'carson-steele', 'john-elway', 'tanner-mckee',
  'patrick-queen', 'michael-wilson', 'jordan-travis', 'isaiah-likely', 'randall-cunningham', 'cris-carter',
  'peyton-manning', 'russell-wilson', 'tucker-kraft', 'kevin-jennings', 'bobby-wagner', 'mike-singletary',
  'cade-klubnik', 'richard-sherman', 'adonai-mitchell', 'mark-brunell', 'marvin-mims', 'abdul-carter',
  'jack-campbell', 'jack-kiser', 'darrelle-revis', 'joe-alt', 'malik-washington', 'josh-jacobs', 'torry-holt',
  'tre-harris', 'ed-reed', 'hunter-renfrow', 'mike-alstott', 'nick-bolton', 'shaun-alexander', 'zach-thomas',
  'derek-stingley-jr', 'frank-gore', 'jalen-ramsey', 'kyle-williams', 'troy-polamalu', 'larry-fitzgerald',
  'marvin-harrison-jr', 'aj-barner', 'ljarius-sneed', 'mike-sainristil', 'taysom-hill', 'will-campbell',
  'peter-skoronski', 'jerome-bettis', 'jk-dobbins', 'chase-young', 'demarvion-overshown', 'taywan-taylor',
  'jason-kelce', 'jordan-morgan', 'demario-davis', 'terry-mclaurin', 'alex-highsmith', 'darius-leonard',
  'nick-chubb', 'tory-horton', 'dan-marino', 'derrick-henry', 'germie-bernard', 'kurt-warner', 'micah-hyde',
  'terry-bradshaw',
]);
// Names collectors buy most that Google had not been showing.
for (const p of ['cj-stroud', 'shedeur-sanders', 'ashton-jeanty', 'trevor-lawrence', 'jj-mccarthy', 'rome-odunze',
  'sam-laporta', 'joe-montana', 'randy-moss', 'walter-payton', 'travis-kelce', 'tj-watt', 'aidan-hutchinson',
  'jalen-milroe', 'tyler-warren', 'treveyon-henderson', 'nico-iamaleava', 'lanorris-sellers', 'jeremiyah-love',
  'drake-london', 'tua-tagovailoa', 'troy-aikman', 'emmitt-smith', 'deion-sanders', 'michael-vick', 'drew-brees',
  'eli-manning', 'rob-gronkowski', 'tyreek-hill', 'justin-fields', 'xavier-worthy']) PLAYERS.add(p);
const SETS = new Set([
  '2025-panini-select-football', '2025-panini-rookies-stars-football', '2025-donruss-optic-football',
  '2025-panini-prizm-football', '2023-panini-prizm-football', '2024-topps-resurgence-football',
  '2025-panini-photogenic-football', '2025-panini-black-football', '2025-panini-luminance-football',
  '2025-bowman-football', '2024-panini-contenders-football', '2023-panini-phoenix-football',
  '2024-panini-totally-certified-football', '2022-panini-prizm-football', '2025-panini-flawless-football',
  '2024-topps-chrome-football', '2022-panini-illusions-football', '2023-panini-spectra-football',
  '2025-panini-national-treasures-football', '2024-topps-inception-football', '2023-donruss-optic-football',
  '2023-panini-absolute-football', '2025-panini-absolute-football', '2023-bowman-university-alabama-football',
  '2025-panini-impeccable-football', '2024-panini-prestige-football', '2024-topps-midnight-football',
  '2024-panini-photogenic-football', '2023-panini-national-treasures-football', '2022-leaf-trinity-football',
  '2022-bowman-chrome-university-football', '2024-panini-phoenix-football', '2025-panini-mosaic-football',
  '2025-bowmans-best-football', '2025-panini-prizm-draft-picks-football', '2024-panini-impeccable-football',
  '2025-topps-signature-class-football', '2022-panini-limited-football', '2023-donruss-football',
  '2025-panini-honors-football', '2024-clearly-donruss-football', '2025-donruss-football',
  '2023-panini-one-football', '2017-panini-vertex-football', '2022-panini-prestige-football',
  '2025-panini-prizm-black-football', '2025-topps-finest-football', '2022-donruss-optic-football',
  '2024-donruss-optic-football', '2022-panini-mosaic-football',
  '2022-panini-mosaic-draft-picks-collegiate-football', '2024-panini-absolute-football',
  '2022-panini-select-football', '1988-topps-football', '1993-topps-stadium-club-football',
  '2022-panini-flawless-collegiate-football', '2022-panini-one-football',
  '2023-panini-prizm-draft-picks-football', '1993-score-football',
  '2024-panini-national-treasures-collegiate-football', '2025-panini-immaculate-football',
  '2024-topps-finest-football', '2020-donruss-football', '2022-panini-black-football', '1998-bowman-football',
  '2019-panini-playbook-football', '2025-panini-certified-football', '2023-panini-prestige-football',
  '2023-panini-black-football', '2019-panini-impeccable-football', '2021-panini-prizm-football',
  '2022-panini-national-treasures-collegiate-football', '2023-panini-contenders-optic-football',
  '1997-donruss-football', '2025-bowman-university-chrome-football',
  '1994-upper-deck-collectors-choice-football', '2018-panini-rookies-stars-football',
  '2022-panini-luminance-football', '2022-panini-xr-football', '2024-panini-spectra-football',
  '1996-pacific-football', '2022-panini-flawless-football', '2023-panini-flawless-football',
  '2023-panini-rookies-stars-football', '2025-bowman-sapphire-football', '2025-panini-phoenix-football',
  '2022-panini-rookies-stars-football', '2024-panini-flawless-football', '2020-panini-mosaic-football',
  '2023-panini-mosaic-football', '1997-score-football', '2023-topps-composite-football',
  '2022-select-draft-picks-football', '2024-panini-prizm-deca-football',
  '2024-topps-signature-class-football', '2022-panini-playbook-football', '2023-leaf-draft-football',
  '2024-panini-illusions-football', '2024-panini-zenith-football', '2022-panini-obsidian-football',
]);

// The sets collectors trade most, whether or not Google has shown them yet:
// 2024 Prizm was not in the last 3 months' searches at all.
const FLAGSHIP = /^202\d-(panini-(prizm|select|mosaic|contenders|national-treasures|immaculate)|donruss|donruss-optic|topps|topps-chrome|topps-cosmic-chrome|bowman|bowman-chrome)-football$/;

// Whether Google is offered this address. Only player and set pages are ever
// held back: the home page, news, rookie classes and team pages are not. A new
// release (worker.js newRelease) is let through by the caller.
function forGoogle(path) {
  if (!GOOGLE_PAGES_ONLY) return true;
  const m = /^\/(players|sets)\/([^/]+)(\/[^/]+)?\/?$/.exec(String(path || ''));
  if (!m || /^\d{4}$/.test(m[2])) return true;   // not one of those, or a year page (/sets/2025/)
  if (m[3]) return false;                    // an insert set inside a product
  return m[1] === 'players' ? PLAYERS.has(m[2]) : SETS.has(m[2]) || FLAGSHIP.test(m[2]);
}

module.exports = { forGoogle, GOOGLE_PAGES_ONLY, PLAYERS, SETS, FLAGSHIP };
