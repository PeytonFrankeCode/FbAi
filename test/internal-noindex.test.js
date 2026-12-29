// Internal pages (admin, desks, diagnostics) must tell crawlers not to index
// them. An AdSense reviewer that finds an admin login or a debug page reads
// the site as unfinished. Pages the public is meant to read are listed here;
// every other .html in public/ has to carry noindex.
const fs = require('fs');
const path = require('path');
const PUB = path.join(__dirname, '..', 'public');
const PUBLIC_PAGES = new Set(['index.html', 'about.html', 'contact.html',
  'methodology.html', 'privacy.html', 'terms.html',
  // Card Huddle for Business: a public landing page; the tool behind it signs in.
  'business.html',
  // Huddle AI: the public page for the one paid plan (owner, Nov 2026).
  'ai.html',
  // Affiliate program: the public page creators share (owner, Dec 2026).
  'affiliate.html', 'partner-terms.html',
  // The Spanish welcome page (owner, Dec 2026).
  'es.html']);

let failures = 0;
for (const f of fs.readdirSync(PUB).filter(f => f.endsWith('.html'))) {
  if (PUBLIC_PAGES.has(f)) continue;
  const ok = /<meta[^>]+name="robots"[^>]+noindex/i.test(fs.readFileSync(path.join(PUB, f), 'utf8'));
  console.log(`${ok ? 'PASS' : 'FAIL'}  internal page ${f} is noindex`);
  if (!ok) failures++;
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall internal-noindex checks passed');
process.exit(failures ? 1 : 0);
