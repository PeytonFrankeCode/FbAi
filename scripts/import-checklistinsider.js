#!/usr/bin/env node
/**
 * Build a checklist from a checklistinsider.com product page.
 *
 *   node scripts/import-checklistinsider.js <page.html | url> --id 2026-topps-inception-football \
 *        --name "2026 Topps Inception Football" --brand "Topps Inception" [--year 2026] [--out file.json]
 *
 * The 2026 Bowman, Flagship and Heritage files were built from the same site
 * by hand-copied text files. This reads the page itself. Its "Checklist" tab is
 * regular: an <h2> per group ("… Autograph Checklist", "… Insert Checklist"),
 * an <h3> per set, then a card count, an optional "Parallels:" block, and one
 * "<number> <player> - <team>" line per card. Dual cards read
 * "A/B - Team/Team"; a rookie carries "RC".
 *
 * Writes the checklist JSON (default: public/data/checklists/<id>.json). Then
 * update index.json, run `npm run checklist:validate` and
 * `npm run build:card-index`.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const decode = (s) => String(s)
  .replace(/<br\s*\/?>|<\/?(?:div|p|li|ul|ol)[^>]*>/gi, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;/g, "'")
  .replace(/&#8211;|&ndash;/g, '-').replace(/&#8220;|&#8221;|&quot;/g, '"').replace(/&#039;|&#39;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/\u00a0/g, ' ');

const slug = (s) => String(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// The group heading decides the category; a set name that says what it is
// overrides it ("… Relic Autographs" inside an autograph group is still an
// autograph, a "… Relics" set in an insert group is memorabilia).
function categoryOf(group, set) {
  const g = group.toLowerCase(), s = set.toLowerCase();
  if (/\bbase\b/.test(s) && !/auto|signature|relic|patch/.test(s)) return 'base';
  if (/auto|signature|signings|signed|\bink\b|marks|script|calligraphy|traces/.test(s)) return 'autograph';
  if (/relic|patch|material|swatch|jersey|memorabilia/.test(s)) return 'memorabilia';
  if (/autograph/.test(g)) return 'autograph';
  if (/relic|memorabilia/.test(g)) return 'memorabilia';
  if (/\bbase\b/.test(g)) return 'base';
  return 'insert';
}

// "Gold Refractor /50", "Gold - #/50", "Red 1/1", "Superfractor - 1/1", "Rainbow Foil".
// The site follows most with pack odds, "Red Metallic /10 (1:4,318)": the
// odds are not part of the name, and left on they hid the print run.
const ODDS = /\s*\((?:[^)]*\d\s*:\s*[\d,]+[^)]*|[^)]*\bodds\b[^)]*|[^)]*\bper (?:pack|box|case)\b[^)]*)\)\s*$/i;
function parseParallels(text) {
  const out = [];
  for (let line of text.split(/\n|;(?![^()]*\))|,(?![^()]*\))(?!\d{3}\b)/)) {
    // "Padparadscha 1:14,423)": odds missing their first bracket. "Gold 1/1.":
    // the end of a sentence.
    line = line.replace(/^\s*[-•*]\s*/, '').replace(/[.\s]+$/, '')
      .replace(/\s*(\([^)]*\))\s*Jumbo$/i, ' $1').replace(/^[\w ]+ parallels:\s*/i, '').replace(ODDS, '').replace(/\s+1:[\d,]+\)$/, '').trim();
    if (!line || /^(tba|none|n\/a)$/i.test(line) || /^(?:\S+ exclusive )?parallels?:?$/i.test(line)) continue;
    // "/199 or less", "/49 or /15": the run differs by card, so none is given.
    line = line.replace(/\s*#?\/\s*\d+\s+or\s+(?:less|fewer|#?\/?\s*\d+)\s*$/i, '');
    // A one-of-one first: read as "/1" it left "Inception - 1" as the name.
    const m = line.match(/^(.*?)\s*[-–]?\s*(?:#\s*)?1\s*\/\s*(1)\s*$/) || line.match(/^(.*?)\s*[-–]?\s*(?:#\s*)?\/\s*(\d+)\s*$/);
    // A leading year is the product's own ("2026 NFL Draft Pin"): the name is
    // what follows it.
    const name = (m ? m[1] : line).replace(/[-–:\s]+$/, '').replace(/^(?:19|20)\d{2}\s+(?=\S)/, '').trim();
    if (!name || name.length > 60) continue;
    // "/0" is a typo on the page, not a print run: kept as unnumbered.
    out.push({ name, printRun: m && Number(m[2]) > 0 ? Number(m[2]) : null });
  }
  return out;
}

// Accents too: "B25-ÉP Émilien Pitre" was dropped.
const CARD_LINE = /^([A-Za-zÀ-ÖØ-öø-ÿ0-9&]+(?:-[A-Za-zÀ-ÖØ-öø-ÿ0-9&]+)*)\s+(.+?)\s+-\s+(.+?)$/;
// A line with a player and team but no number continues the card above it:
// the second (or third) name on a dual card. Stored the way the existing
// files store duals: "A/B", with the team once when both share it.
const CONTINUATION = /^(.+?)\s+-\s+(.+?)$/;
// A card number has a digit in it ("12", "DCC-1") or is an upper-case code
// ("RA-AR", "BOS-A&M"). A first name is neither, hyphenated or not, which is
// what tells "Germie Bernard - Steelers" and "Jaron-Keawe Sagapolutele -
// California" (the second name on a dual card) from a card of their own.
const isNumber = (s) => /\d/.test(s) || (/-/.test(s) && !/[a-z]/.test(s));

function parseCards(text) {
  const cards = [];
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+/g, ' ').trim();
    const m = CARD_LINE.exec(line);
    if (!m || !isNumber(m[1])) {
      const c = CONTINUATION.exec(line);
      const prev = cards[cards.length - 1];
      if (c && prev && !/^(tba|parallels?)/i.test(line)) {
        const team = c[2].replace(/\s*\bRC\b\s*/g, ' ').trim();
        prev.player = `${prev.player}/${c[1].replace(/\s*\bRC\b\s*/g, ' ').trim()}`;
        const teams = prev.team.split('/');
        if (!teams.includes(team) || teams.length > 1) prev.team = `${prev.team}/${team}`;
        if (/\bRC\b/.test(line)) prev.rookie = true;
      }
      continue;
    }
    let [, number, player, team] = m;
    let rookie = false;
    if (/\bRC\b/.test(team)) { rookie = true; team = team.replace(/\s*\bRC\b\s*/g, ' ').trim(); }
    if (/\bRC\b/.test(player)) { rookie = true; player = player.replace(/\s*\bRC\b\s*/g, ' ').trim(); }
    // A note in brackets after the team ("(SSP)", "(Variation)") is kept as a note.
    let note = null;
    const nm = team.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
    if (nm) { team = nm[1].trim(); note = nm[2].trim(); }
    // A run after the team ("LSU Tigers /60") is the card's own print run, not
    // part of the team's name. Digits to the end, so "Lakers/76ers" stays.
    let printRun = null;
    const rm = team.match(/^(.*?)(?:\s*#?\/\s*(\d{1,5})|\s+(1)\/1)$/);
    if (rm && Number(rm[2] || rm[3]) > 0) { team = rm[1].trim(); printRun = Number(rm[2] || rm[3]); }
    const card = { number, player, team };
    if (printRun) card.printRun = printRun;
    if (rookie) card.rookie = true;
    if (note) card.note = note;
    cards.push(card);
  }
  return cards;
}

// The lines of a set's "Parallels:" block. The site ends each with a <br />
// and a line break, so the decoded list has a blank line between entries:
// the block runs to the set's first card (or its odds or card count), not
// to the first blank line, which kept only the first parallel of every set.
function parallelLines(text) {
  // Autograph and relic sets call the same list "Versions:" (2026 Prizm).
  const at = text.search(/\b(?:Parallels?|Versions)\s*:/i);
  if (at < 0) return '';
  const lines = text.slice(at).replace(/^(?:Parallels?|Versions)\s*:\s*/i, '').split('\n');
  const out = [];
  for (const raw of lines) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (!line) continue;
    // "Base Auto /149 or less" in a Versions list is the card itself, not a
    // parallel of it.
    if (/^Versions/i.test(text.slice(at)) && /^base\b(?:.*\bauto(?:graph)?s?\b|\s*(?:\/\s*\d+)?$)/i.test(line)) continue;
    const m = CARD_LINE.exec(line);
    if (m && isNumber(m[1])) break;
    if (/^\d+\s+cards?\b|^odds\b|^print run\b|^(?:base|insert|autograph)s?\b.*\bchecklist$/i.test(line)) break;
    out.push(line);
    if (out.length >= 120) break;
  }
  return out.join('\n');
}

function parsePage(html) {
  // Only the "Checklist" tab: it ends where the team lists begin.
  const start = html.search(/<h2[^>]*>[^<]*Checklist<\/h2>\s*<\/p>\s*<h2>/i);
  // Without the tab heading, from the Base heading itself: from its text,
  // the heading's own tag was cut off and the Base set went unread.
  const base = html.indexOf('Base Checklist');
  // Neither (2026 Bowman Sapphire: "Base Chrome NFL Sapphire Checklist"):
  // from the page's own "<product> Checklist" heading, not its "Rundown".
  const head = html.search(/<h2[^>]*>[^<]*\bChecklist\s*<\/h2>/i);
  const from = start >= 0 ? start : base >= 0 ? Math.max(0, html.lastIndexOf('<h', base)) : head;
  const end = html.indexOf('Team Checklist</h2>', from);
  const body = html.slice(from, end > from ? end : undefined);

  const sets = [];
  let group = '';
  const parts = body.split(/(<h[23][^>]*>[\s\S]*?<\/h[23]>)/i);
  for (let i = 0; i < parts.length; i++) {
    const h = /^<h([23])[^>]*>([\s\S]*?)<\/h\1>$/i.exec(parts[i]);
    if (!h) continue;
    const title = decode(h[2]).trim();
    if (h[1] === '2') { group = title; continue; }
    const name = title.replace(/\s*Checklist\s*$/i, '').trim();
    const text = decode(parts[i + 1] || '');
    const pl = parallelLines(text);
    const cards = parseCards(text);
    if (!cards.length) continue;
    const countMatch = text.match(/(\d+)\s+cards?\./i);
    const set = {
      id: slug(name), name, category: categoryOf(group, name),
      totalCards: countMatch ? Number(countMatch[1]) : cards.length,
      // A card line with no team after it is no parallel (UConn: "1 Paige Bueckers").
      parallels: (pl ? parseParallels(pl) : []).filter(x => x.printRun || !/^(?:[A-Z]{1,4}-)?\d+ [A-Z][a-z]+ [A-Z][a-z]/.test(x.name)),
      cards,
    };
    // A whole set at one print run ("Print run: 25" / "#/25").
    const run = text.match(/(?:print run|numbered)\s*(?:to|:)?\s*#?\/?\s*(\d+)/i);
    if (run && Number(run[1]) > 0) set.printRun = Number(run[1]);
    sets.push(set);
  }
  return sets;
}

module.exports = { parsePage, parseCards, parseParallels, parallelLines, categoryOf };
if (require.main !== module) return;

(async () => {
  const argv = process.argv.slice(2);
  const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
  const src = argv[0];
  const id = opt('id'), name = opt('name'), brand = opt('brand');
  if (!src || !id || !name || !brand) {
    console.error('usage: import-checklistinsider.js <page.html|url> --id ID --name NAME --brand BRAND [--year Y] [--out FILE]');
    process.exit(2);
  }
  const html = /^https?:/.test(src) ? await (await fetch(src)).text() : fs.readFileSync(src, 'utf8');
  const sets = parsePage(html);
  if (!sets.length) { console.error('no sets found: is the checklist published yet?'); process.exit(1); }
  const doc = {
    id, name, year: Number(opt('year', (name.match(/\b(19|20)\d{2}\b/) || [])[0])), brand, sport: 'Football',
    note: 'Built from the published checklist at checklistinsider.com.',
    sets,
  };
  const out = opt('out', path.join(__dirname, '..', 'public', 'data', 'checklists', `${id}.json`));
  fs.writeFileSync(out, JSON.stringify(doc, null, 2) + '\n');
  const cards = sets.reduce((a, s) => a + s.cards.length, 0);
  console.log(`${id}: ${sets.length} sets, ${cards} cards -> ${out}`);
  for (const s of sets) {
    const short = s.totalCards !== s.cards.length ? `  (page says ${s.totalCards})` : '';
    console.log(`  ${s.category.padEnd(11)} ${s.name} — ${s.cards.length} cards, ${s.parallels.length} parallels${short}`);
  }
})();
