// Slab scanner (owner, Dec 2026: "scan the bar code on a graded slab and it'll
// pull up the sales history").
//
// A slab's barcode holds only the grader's cert number, and turning that into
// a card takes PSA's paid database. The label has the card printed on it, so
// this reads the words instead: year, set, player, number and grade, from PSA,
// BGS, SGC and CGC alike. The reading runs on the visitor's own phone
// (Tesseract, /vendor/ocr), so it costs nothing and the photo never leaves it.
// The reader always shows what it read, to fix or confirm, before it searches.
//
// Loaded by app.js openSlabScan() the first time it is asked for. The label
// parser at the top is plain functions, tested in test/slab-scan.test.js.
(function (root, factory) {
  const core = factory();
  if (typeof module === 'object' && module.exports) module.exports = core;
  else root.SlabCore = core;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const GRADERS = ['PSA', 'BGS', 'SGC', 'CGC'];
  const PARALLEL = new Set(('silver gold blue green red purple orange pink black white aqua teal emerald ruby sapphire '
    + 'copper bronze yellow neon camo holo hyper mojo cosmic disco lava ice shimmer wave scope laser refractor xfractor '
    + 'pulsar sparkle velocity genesis zebra tiger snakeskin dragon choice reactive cracked fluorescent downtown kaboom '
    + 'color blast negative sepia atomic speckle geometric raywave lazer superfractor').split(' '));
  // Words printed on labels that are never part of a player's name.
  const NOT_NAME = new Set(('gem mint mt nm ex vg pristine rookie rc card football basketball baseball autograph auto autographs '
    + 'authentic psa bgs sgc cgc beckett grading services certified guaranty company panini topps the of and prizm').split(' '));

  const flat = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const letters = (s) => flat(s).toLowerCase().replace(/[^a-z]/g, '');

  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i]; let low = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < low) low = cur[j];
      }
      if (low > max) return max + 1;
      prev = cur;
    }
    return prev[b.length];
  }

  // players: every name on the checklists. products: [id, "2024 Panini Prizm
  // Football", 2024] rows, from the site's own set-index.json.
  function buildIndex(players, products) {
    const byKey = new Map(); const byLen = new Map();
    for (const raw of players) {
      const name = String(raw || '').trim();
      if (/[\/0-9$&]/.test(name) || !/\s/.test(name)) continue;
      const key = letters(name);
      if (key.length < 5 || byKey.has(key)) continue;
      if (name.toLowerCase().split(/\s+/).every(w => NOT_NAME.has(w) || PARALLEL.has(w))) continue;
      byKey.set(key, /[A-Z]/.test(name) ? name : name.replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase()));
      if (!byLen.has(key.length)) byLen.set(key.length, []);
      byLen.get(key.length).push(key);
    }
    const sets = new Map();   // "panini prizm" -> { name, years }
    for (const [, full, year] of products) {
      const name = String(full).replace(/^\d{4}(-\d{2})?\s+/, '').replace(/\s+(Football|Basketball|Baseball)$/i, '').trim();
      const add = (k) => { if (!k || k.length < 4) return; if (!sets.has(k)) sets.set(k, { name: name.replace(/^Panini\s+/, ''), years: new Set() }); sets.get(k).years.add(Number(year)); };
      const k = flat(name).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
      add(k); add(k.replace(/^panini /, ''));
    }
    return { byKey, byLen, sets: [...sets.entries()].sort((a, b) => b[0].length - a[0].length) };
  }

  function readGrader(t) {
    if (/BECKETT|\bB[GV]S\b/.test(t)) return 'BGS';
    if (/\bSGC\b/.test(t)) return 'SGC';
    if (/\bC[GS][CG]\b|CERTIFIED\s+GUARANTY/.test(t)) return 'CGC';
    if (/\bPSA\b/.test(t)) return 'PSA';
    if (/\b(CENTERING|CORNERS|SURFACE)\b/.test(t)) return 'BGS';   // subgrades
    return null;
  }
  // The maker's logo is often missed. Only PSA's own shorthand settles it from
  // the words; anything else is left for the person holding the slab to pick.
  // Seen on real photos: 13 of 16 SGC slabs would have been called PSA.
  function guessGrader(t, grade) {
    return grade !== null && grade !== 9.5 && /GEM\s*MT|NM\s*-\s*MT|EX\s*-\s*MT|VG\s*-\s*EX/.test(t) ? 'PSA' : null;
  }
  // The words say the grade as well as the number does, and the big number is
  // what glare and logos break most, so the words lead and a number beside
  // them only refines (9 or 9.5 for BGS).
  function readGrade(t, grader) {
    const W = [[/PRISTINE/, 10], [/GEM[\s-]*M(IN)?T|GEMMT/, grader === 'BGS' ? 9.5 : 10], [/NM[\s\/-]*M(IN)?T\s*\+/, 8.5], [/NM[\s\/-]*M(IN)?T\b/, 8],
      [/EX[\s-]*MT\s*\+/, 6.5], [/EX[\s-]*MT\b/, 6], [/\bMINT\s*\+/, 9.5], [/\bMINT\b/, 9], [/\bNM\s*\+/, 7.5], [/\bNM\b/, 7],
      [/\bVG[\s-]*EX\s*\+/, 4.5], [/\bVG[\s-]*EX\b/, 4], [/\bEX\s*\+/, 5.5], [/\bEX\b/, 5], [/\bVG\b/, 3], [/\bGOOD\b/, 2]];
    for (const [re, g] of W) {
      const m = re.exec(t);
      if (!m) continue;
      const near = /^[ \t]*[-:]?[ \t]*(10|[1-9](?:\.5)?)(?![\d.])/.exec(t.slice(m.index + m[0].length));
      const n = near ? Number(near[1]) : null;
      return n !== null && Math.abs(n - g) <= 1 ? n : g;
    }
    return null;
  }

  function readYear(t) {
    const now = new Date().getFullYear() + 1;
    for (const m of t.matchAll(/(?<![\dA-Z#])([12][\dOIl]{3})(?:\s*-\s*\d{2})?(?!\d)/g)) {
      const y = Number(m[1].replace(/O/g, '0').replace(/[Il]/g, '1'));
      if (y >= 1930 && y <= now) return y;
    }
    return null;
  }

  function readPlayer(lines, ix, setWords) {
    let best = null; const grams = [];
    for (const line of lines) {
      const w = line.split(/[^A-Za-z.'\u2019-]+/).filter(Boolean);
      for (let i = 0; i < w.length; i++) for (let n = 2; n <= 4 && i + n <= w.length; n++) {
        const part = w.slice(i, i + n); const low = part.map(x => letters(x));
        if (low.some(x => NOT_NAME.has(x)) || low.every(x => setWords.has(x) || PARALLEL.has(x))) continue;
        const key = low.join('');
        if (key.length < 5) continue;
        if (ix.byKey.has(key)) { if (!best || key.length > best.length) best = key; } else grams.push(key);
      }
    }
    if (best) return { name: ix.byKey.get(best), exact: true };
    let hit = null; let tie = false;
    for (const key of new Set(grams)) {
      const max = key.length >= 12 ? 2 : key.length >= 7 ? 1 : 0;
      if (!max) continue;
      for (let L = key.length - max; L <= key.length + max; L++) for (const k of ix.byLen.get(L) || []) {
        const d = lev(key, k, max);
        if (d > max) continue;
        if (!hit || d < hit.d || (d === hit.d && k.length > hit.k.length)) { hit = { k, d }; tie = false; }
        else if (d === hit.d && k.length === hit.k.length && k !== hit.k) tie = true;
      }
    }
    return hit && !tie ? { name: ix.byKey.get(hit.k), exact: false } : null;
  }

  function parseLabel(text, ix) {
    const up = flat(text).toUpperCase();
    const lines = up.split(/\n+/).map(s => s.trim()).filter(Boolean);
    const grader = readGrader(up); const grade = readGrade(up, grader); const year = readYear(up);
    const hay = ' ' + up.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
    let set = null;
    for (const strict of [true, false]) {
      for (const [k, v] of ix.sets) if ((!strict || v.years.has(year)) && hay.includes(' ' + k + ' ')) { set = { key: k, name: v.name }; break; }
      if (set) break;
    }
    const setWords = new Set(set ? set.key.split(' ') : []);
    const player = readPlayer(lines, ix, setWords);
    const inName = new Set(player ? player.name.toLowerCase().split(/[^a-z]+/) : []);
    const parallel = []; 
    for (const w of hay.trim().split(' ')) if (PARALLEL.has(w) && !setWords.has(w) && !inName.has(w) && !parallel.includes(w)) parallel.push(w);
    const num = /#\s?([A-Z]{0,4}-?[A-Z]{0,3}\d{1,4}[A-Z]?|[A-Z]{1,4}-[A-Z]{1,4})(?![A-Z0-9])/.exec(up);
    return { year, set: set && set.name, player: player && player.name, exact: !!(player && player.exact),
      parallel: parallel.slice(0, 3).map(w => w[0].toUpperCase() + w.slice(1)).join(' ') || null,
      auto: /\bAUTO(GRAPH(S|ED)?)?\b/.test(up), number: num && num[1], grader: grader || guessGrader(up, grade), grade };
  }

  // Several looks at one label, voted field by field; an exact name counts double.
  function merge(reads) {
    const out = {};
    for (const f of ['year', 'set', 'player', 'parallel', 'number', 'grader', 'grade', 'auto']) {
      const n = new Map();
      for (const r of reads) if (r && r[f] !== null && r[f] !== undefined && r[f] !== false) n.set(r[f], (n.get(r[f]) || 0) + (f === 'player' && r.exact ? 2 : 1));
      out[f] = [...n.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0])[0] ?? null;
    }
    return out;
  }
  function cardText(r) {
    // Listings mostly leave off a II or Jr., and the search wants every word.
    const name = r.player && r.player.replace(/\s+(Jr\.?|Sr\.?|II|III|IV|V)$/i, '');
    return [r.year, r.set, name, r.parallel, r.auto ? 'Auto' : '', r.number ? '#' + r.number : ''].filter(Boolean).join(' ');
  }
  const enough = (r) => !!(r && r.player && r.year);
  return { GRADERS, buildIndex, parseLabel, merge, cardText, enough, lev };
});

// ---- The screen ----
if (typeof window !== 'undefined' && window.document) (function () {
  'use strict';
  const C = window.SlabCore; const $ = (id) => document.getElementById(id);
  let box = null, stream = null, live = 0, ready = null, opts = {};
  const track = (name, p) => { try { if (window.gtag) window.gtag('event', name, p || {}); } catch (_) {} };

  function load(src) {
    return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('load')); document.head.appendChild(s); });
  }
  const json = (u) => fetch(u).then(r => { if (!r.ok) throw new Error(u); return r.json(); });
  // The reader and the card lists, once a visit: about 5 MB, kept by the browser.
  function start() {
    if (!ready) {
      ready = (async () => {
        const [cards, sports, sets] = await Promise.all([json('/data/card-index.json'), json('/data/sport-players.json').catch(() => ({})), json('/data/set-index.json'),
          window.Tesseract ? null : load('/vendor/ocr/tesseract.min.js')]);
        const names = Object.entries(cards.players).map(([k, v]) => (typeof v === 'string' ? v : k)).concat(...Object.values(sports).filter(Array.isArray));
        const base = location.origin + '/vendor/ocr';
        const w = await window.Tesseract.createWorker('eng', 1, { workerPath: base + '/worker.min.js', corePath: base, langPath: base, gzip: true, workerBlobURL: false });
        return { ix: C.buildIndex(names, sets.products), w };
      })();
      ready.catch(() => { ready = null; });
    }
    return ready;
  }

  // A piece of a photo or video frame, enlarged, grey, and stretched to full contrast.
  function piece(src, x, y, w, h, width) {
    const c = document.createElement('canvas'); c.width = width; c.height = Math.max(1, Math.round(h * width / w));
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height); const a = d.data; const hist = new Uint32Array(256);
    for (let i = 0; i < a.length; i += 4) { const v = (a[i] * 77 + a[i + 1] * 150 + a[i + 2] * 29) >> 8; a[i] = v; hist[v]++; }
    const cut = (a.length / 4) * 0.01; let lo = 0, hi = 255, s = 0;
    while (lo < 255 && (s += hist[lo]) < cut) lo++;
    s = 0; while (hi > lo && (s += hist[hi]) < cut) hi--;
    const k = 255 / Math.max(1, hi - lo);
    for (let i = 0; i < a.length; i += 4) { const v = Math.max(0, Math.min(255, (a[i] - lo) * k)); a[i] = a[i + 1] = a[i + 2] = v; }
    g.putImageData(d, 0, 0); return c;
  }
  async function words(w, canvas, psm, blocks) {
    await w.setParameters({ tessedit_pageseg_mode: String(psm) });
    return (await w.recognize(canvas, {}, { text: true, blocks: !!blocks })).data;
  }

  // A whole photo: look for print near the top, then read again up close.
  async function readPhoto(img) {
    const { ix, w } = await start(); const W = img.width, H = img.height; const reads = [];
    for (const part of W > H * 1.2 ? [1] : [0.38, 1]) {
      const h = Math.round(H * part);
      const a = await words(w, piece(img, 0, 0, W, h, 1800), 11, true); reads.push(C.parseLabel(a.text, ix));
      const ws = (a.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(l => l.words))).filter(x => x.confidence > 55 && /[A-Za-z0-9]{3,}/.test(x.text)).map(x => x.bbox);
      if (ws.length >= 2) {
        const s = W / 1800; const mid = (l) => l.sort((p, q) => p - q)[l.length >> 1];
        const th = mid(ws.map(b => b.y1 - b.y0)); const my = mid(ws.map(b => (b.y0 + b.y1) / 2)); const n = ws.filter(b => Math.abs((b.y0 + b.y1) / 2 - my) < th * 7);
        let x0 = Math.min(...n.map(b => b.x0)), x1 = Math.max(...n.map(b => b.x1)), y0 = Math.min(...n.map(b => b.y0)), y1 = Math.max(...n.map(b => b.y1));
        const px = (x1 - x0) * 0.3 + th * 2, py = th * 2.5;
        x0 = Math.max(0, (x0 - px) * s); x1 = Math.min(W, (x1 + px) * s); y0 = Math.max(0, (y0 - py) * s); y1 = Math.min(H, (y1 + py) * s);
        const c = piece(img, x0, y0, x1 - x0, y1 - y0, 2000);
        reads.push(C.parseLabel((await words(w, c, 6)).text, ix));
        if (!C.enough(C.merge(reads)) || C.merge(reads).grade === null) reads.push(C.parseLabel((await words(w, c, 11)).text, ix));
      }
      if (C.enough(C.merge(reads))) break;
    }
    return C.merge(reads);
  }

  // The camera: read what is inside the guide again and again until two looks agree.
  async function watch(token) {
    const v = $('slab-video'); const { ix, w } = await start(); const reads = []; const t0 = Date.now();
    say('Hold the label inside the box');
    for (let i = 0; token === live; i++) {
      if (!v.videoWidth) { await new Promise(r => setTimeout(r, 200)); continue; }
      const r = v.getBoundingClientRect(), g = $('slab-guide').getBoundingClientRect();
      const s = Math.max(r.width / v.videoWidth, r.height / v.videoHeight);   // object-fit: cover
      const ox = (v.videoWidth * s - r.width) / 2, oy = (v.videoHeight * s - r.height) / 2;
      const c = piece(v, Math.max(0, (g.left - r.left + ox) / s), Math.max(0, (g.top - r.top + oy) / s), g.width / s, g.height / s, 1500);
      const got = C.parseLabel((await words(w, c, i % 2 ? 11 : 6)).text, ix);
      if (token !== live) return;
      if (got.player || got.year) reads.push(got);
      const m = C.merge(reads.slice(-6));
      const agree = reads.filter(x => x.player && x.player === m.player).length;
      if (C.enough(m) && agree >= 2 && (m.grade !== null || agree >= 4)) { show(m, 'camera'); return; }
      if (Date.now() - t0 > 12000) say('Move closer, and tilt it if you see glare');
      await new Promise(r2 => setTimeout(r2, 60));
    }
  }

  const say = (t) => { const e = $('slab-say'); if (e) e.textContent = t; };
  function stop() { live++; if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } const v = $('slab-video'); if (v) v.srcObject = null; }
  function step(name) { for (const n of ['scan', 'busy', 'done']) $('slab-' + n).classList.toggle('hidden', n !== name); }

  async function camera() {
    stop(); step('scan'); say('Getting ready\u2026'); const token = live;
    $('slab-cam').classList.remove('is-off');
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      if (token !== live) { s.getTracks().forEach(t => t.stop()); return; }
      stream = s; $('slab-video').srcObject = s;
    } catch (_) { $('slab-cam').classList.add('is-off'); say('No camera here. Upload a photo of the label instead.'); start().catch(() => {}); return; }
    watch(token).catch(() => { if (token === live) say('The reader did not load. Check your connection and try again.'); });
  }

  async function photo(file) {
    if (!file) return;
    stop(); step('busy');
    try {
      const url = URL.createObjectURL(file); const img = new Image();
      await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = url; });
      const max = 2600, k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      show(await readPhoto(c), 'photo');
    } catch (_) { step('scan'); $('slab-cam').classList.add('is-off'); say('That photo could not be read. Try another one.'); }
  }

  function show(r, how) {
    stop(); step('done');
    const ok = C.enough(r);
    $('slab-found').textContent = ok ? 'Is this your card?' : 'Some of the label was hard to read. Fill in the rest:';
    $('slab-card').value = C.cardText(r);
    $('slab-grader').value = r.grader || '';
    $('slab-grade').value = r.grade === null ? '' : String(r.grade);
    $('slab-check').classList.toggle('hidden', r.grade !== null && !!r.grader);
    track('slab_scan', { how, read: ok ? 'yes' : 'part' });
  }
  function search() {
    const card = $('slab-card').value.replace(/\s+/g, ' ').trim();
    if (card.length < 3) { $('slab-card').focus(); return; }
    const g = $('slab-grader').value && $('slab-grade').value;
    close(); if (opts.onSearch) opts.onSearch(card + (g ? ` ${$('slab-grader').value} ${g}` : ''));
  }
  function close() { stop(); if (box) box.classList.add('hidden'); document.removeEventListener('keydown', esc); }
  function esc(e) { if (e.key === 'Escape') close(); }

  function build() {
    box = document.createElement('div'); box.id = 'slab-modal'; box.className = 'modal-overlay hidden'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', 'slab-title');
    const grades = [10, 9.5, 9, 8.5, 8, 7.5, 7, 6.5, 6, 5.5, 5, 4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1];
    box.innerHTML = `<div class="modal-box modal-box-lg">
      <button type="button" class="login-close" id="slab-x" aria-label="Close">&times;</button>
      <h2 id="slab-title">Scan a Slab</h2>
      <p class="slab-sub">Point your camera at the label on a graded card to see what it has sold for. Works with PSA, BGS, SGC and CGC.</p>
      <div id="slab-scan">
        <div id="slab-cam" class="slab-cam"><video id="slab-video" autoplay playsinline muted></video><div id="slab-guide" class="slab-guide"></div></div>
        <p id="slab-say" class="slab-say" role="status"></p>
        <label class="cam-upload-btn slab-upload">Upload a photo<input type="file" id="slab-file" accept="image/*" /></label>
        <p class="slab-note">The label is read on your device. Your photo is not sent to us.</p>
      </div>
      <div id="slab-busy" class="loading hidden"><div class="spinner"></div><span>Reading the label&hellip;</span></div>
      <div id="slab-done" class="hidden">
        <p id="slab-found" class="slab-found"></p>
        <label class="slab-field">Card<input type="text" id="slab-card" maxlength="110" autocomplete="off" /></label>
        <div class="slab-row"><label class="slab-field">Grader<select id="slab-grader"><option value="">Choose</option>${C.GRADERS.map(g => `<option>${g}</option>`).join('')}</select></label>
        <label class="slab-field">Grade<select id="slab-grade"><option value="">Any grade</option>${grades.map(g => `<option>${g}</option>`).join('')}</select></label></div>
        <p id="slab-check" class="slab-note hidden">Check the grader and grade above.</p>
        <button type="button" class="cam-capture-btn slab-go" id="slab-go">See sold prices</button>
        <button type="button" class="btn-secondary slab-again" id="slab-again">Scan again</button>
      </div></div>`;
    document.body.appendChild(box);
    box.addEventListener('click', (e) => { if (e.target === box) close(); });
    $('slab-x').onclick = close; $('slab-go').onclick = search; $('slab-again').onclick = camera;
    $('slab-card').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
    $('slab-file').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; photo(f); };
  }
  window.SlabScan = { open(o) { opts = o || {}; if (!box) build(); box.classList.remove('hidden'); document.addEventListener('keydown', esc); camera(); }, close, readPhoto };
})();
