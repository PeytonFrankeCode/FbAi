// The Spanish switch (public/i18n.js + the phrase book public/es.js).
const fs = require('fs'), path = require('path'), assert = require('assert');
const pub = (f) => path.join(__dirname, '..', 'public', f);
const read = (f) => fs.readFileSync(pub(f), 'utf8');
const { makeTranslator, pickLang, core } = require(pub('i18n.js'));
global.window = {};
require(pub('es.js'));
const book = window.CH_BOOK.es, t = makeTranslator(book);
let n = 0; const ok = (name, f) => { f(); n++; console.log('  ok', name); };

ok('numbers, quotes, icons, dates and unknown names', () => {
  assert.strictEqual(t('1,234 sales'), '1,234 ventas');
  assert.strictEqual(t('🔔 Alert me when listed'), '🔔 Avisarme cuando se publique');
  assert.strictEqual(t('No exact sales found for "Josh Allen 2018"'), 'No hay ventas exactas de "Josh Allen 2018"');
  assert.strictEqual(t('12 sales · avg $45.00'), '12 ventas · prom. $45.00');
  assert.strictEqual(t('$0 today. Free until Jan 3, then $4.99/month'), '$0 hoy. Gratis hasta el 3 ene; después, $4.99 al mes');
  assert.strictEqual(t('2.5 million+ AI tokens each month'), 'Más de 2.5 millones de tokens de IA al mes');
  for (const s of ['Patrick Mahomes II', '2017 Panini Prizm Silver #269', 'PSA 10', 'Neon Green Pulsar', '$1,020.00']) assert.strictEqual(t(s), s);
});
ok('which language', () => {
  assert.strictEqual(pickLang('', null, 'en-US').lang, 'en');
  assert.strictEqual(pickLang('', null, 'es-AR').lang, 'es');
  assert.strictEqual(pickLang('', 'en', 'es-AR').lang, 'en', 'a pick beats the browser');
  assert.deepStrictEqual(pickLang('?ref=x&lang=es', 'en', 'en-US'), { lang: 'es', save: true });
  assert.strictEqual(pickLang('?lang=xx', null, 'fr-FR').lang, 'en');
});
ok('the book keeps every number and quoted word, and never translates twice', () => {
  const count = (s, re) => (s.match(re) || []).length, seen = new Set();
  for (const line of book.split('\n').filter((l) => l.includes('¦'))) {
    const [en, es] = line.split('¦').map((x) => x.trim());
    assert(es, 'no Spanish: ' + en);
    if (/^\/.+\/$/.test(en)) { for (const g of es.match(/\$\d/g) || []) assert(count(en, /(?<!\\)\((?!\?)/g) >= +g[1], line); continue; }
    assert(!seen.has(en), 'twice in the book: ' + en); seen.add(en);
    // "card #" is the words "card number" there, not a figure.
    if (!/card #/i.test(en)) assert.strictEqual(count(en, /#/g), count(es, /#/g), 'numbers: ' + line);
    assert.strictEqual(count(en, /[“"]@/g), count(es, /[“"]@/g), 'quotes: ' + line);
    const c = core(es)[1];
    assert(t.map[c] === undefined || t.map[c] === c, 'the Spanish is itself a phrase to swap: ' + line);
  }
});
ok('the home page is covered', () => {
  const html = read('index.html').replace(/<(script|style|noscript|svg|textarea)[\s\S]*?<\/\1>/g, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
  const body = html.slice(html.indexOf('<body'));
  const ent = { '&amp;': '&', '&nbsp;': ' ', '&middot;': '·', '&rsquo;': '’', '&copy;': '©', '&quot;': '"', '&#39;': "'", '&rarr;': '→', '&larr;': '←', '&bull;': '•', '&mdash;': '—', '&hellip;': '…', '&ldquo;': '“', '&rdquo;': '”', '&ndash;': '–', '&minus;': '−', '&rsaquo;': '›', '&times;': '×' };
  const texts = [...new Set(body.split(/<[^>]+>/).map((s) => s.replace(/&#(\d+);/g, (_, c) => String.fromCodePoint(+c)).replace(/&[a-z#0-9]+;/g, (m) => ent[m] || m).replace(/\s+/g, ' ').trim()).filter((s) => /[a-z]{3}/i.test(s)))];
  const missing = texts.filter((s) => !t.knows(s)), share = 1 - missing.length / texts.length;
  console.log(`    ${texts.length - missing.length} of ${texts.length} phrases`);
  if (process.env.SHOW) console.log(missing.join('\n'));
  assert(share > 0.88, 'home page phrases missing from es.js:\n' + missing.join('\n'));
  for (const s of ['Checklists', 'Card alerts', 'Sold prices', 'See plans', 'Log In']) assert(t.knows(s) || t.map[s] === s, s);
});
ok('pages load it; English visitors do not download the book', () => {
  for (const f of ['index.html', 'affiliate.html']) {
    assert(/<script src="\/i18n\.js" defer><\/script>/.test(read(f)), f);
    assert(/data-lang-switch/.test(read(f)), f + ' has a switch');
    assert(!/"\/es\.js/.test(read(f)), f);
  }
  for (const f of ['terms.html', 'privacy.html', 'partner-terms.html']) assert(/i18n\.js" data-note-only/.test(read(f)), f + ' stays in English, with a note');
  assert(!/fine'\);[^\n]*\/free trial\/i?\.test\(f\.textContent\)/.test(read('app.js')), 'app.js reads the English text through chEn');
});
ok('/es, the Spanish welcome page', () => {
  const es = read('es.html');
  assert(/<html lang="es">/.test(es) && /growth\.js/.test(es) && /name="lang" value="es"/.test(es));
  assert(/'es'/.test(fs.readFileSync(path.join(__dirname, '..', 'worker.js'), 'utf8').match(/STATIC_PAGES[\s\S]*?\]/)[0]));
});
console.log(`i18n: ${n} checks passed`);
