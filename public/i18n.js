// The site in another language (owner, Dec 2026: "build the Spanish switch").
//
// The page stays written in English. In Spanish mode this swaps each phrase on
// screen for its line in the phrase book (es.js), as the app draws it. English
// visitors never download the phrase book. Anything not in the book is left
// alone: player, set and card names, what people post, and AI answers.
//
// Which language: ?lang=es in the address, else what the visitor picked, else
// Spanish when their browser asks for it first. Kept in localStorage chLang.
// The legal pages stay in English, the official version, with a note saying so
// (<script src="/i18n.js" data-note-only>).
//
// Another language: a phrase book like es.js, and a line in LANGS.
(function () {
  'use strict';
  var LANGS = {
    en: { name: 'English' },
    es: { name: 'Español', book: '/es.js', note: 'Esta página está disponible solo en inglés. La versión en inglés es la oficial.' }
  };

  // ---- Matching (no page needed: test/i18n.test.js drives it) ----
  // "1,234 sales" and "7 sales" are one phrase, "# sales"; “Josh Allen” in
  // quotes is “@”. The numbers and the quoted words go back in, in order, or
  // where the translation puts {1}, {2} when Spanish needs another order.
  var NUM = /[+\-−]?\$?\d+(?:[.,]\d+)*/g, QUOTED = /“[^”]*”|"[^"]*"/g;
  // Icons, arrows and closing punctuation around a phrase are kept as they are.
  var LEAD = /^[^\p{L}\p{N}“"$@#(¿¡{+\-−]+/u, TRAIL = /[\s→↗↓↻›✓….:]+$/;
  function core(s) {
    var a = (s.match(LEAD) || [''])[0]; s = s.slice(a.length);
    var z = (s.match(TRAIL) || [''])[0];
    return [a, z ? s.slice(0, -z.length) : s, z];
  }
  function shape(s) {
    var q = [], n = [];
    s = s.replace(QUOTED, function (m) { q.push(m.slice(1, -1)); return m[0] + '@' + m[m.length - 1]; });
    s = s.replace(NUM, function (m) { n.push(m); return '#'; });
    return { key: s, q: q, n: n };
  }
  function fill(t, sh) {
    var i = 0, j = 0;
    return t.replace(/\{(\d)\}/g, function (_, k) { return '\u0001' + (k - 1) + '\u0002'; })
      .replace(/#/g, function () { return i < sh.n.length ? '\u0001' + (i++) + '\u0002' : '#'; })
      .replace(/([“"])@(["”])/g, function (m, a, b) { return j < sh.q.length ? a + sh.q[j++] + b : m; })
      .replace(/\u0001(\d+)\u0002/g, function (_, k) { return sh.n[k] === undefined ? '' : sh.n[k]; });
  }
  // The book: one "English¦Spanish" a line; "/pattern/¦Spanish with $1" for a
  // phrase with a name in it.
  function makeTranslator(bookText) {
    var map = Object.create(null), pats = [];
    String(bookText || '').split('\n').forEach(function (line) {
      var i = line.indexOf('¦'); if (i < 1) return;
      var en = line.slice(0, i).trim(), to = line.slice(i + 1).trim();
      if (!to) return;
      if (/^\/.+\/$/.test(en)) { pats.push([new RegExp('^' + en.slice(1, -1) + '$'), to]); return; }
      map[core(en)[1]] = core(to)[1];
    });
    function plain(s) {
      if (map[s] !== undefined) return map[s];
      var sh = shape(s);
      return sh.n.length && map[sh.key] !== undefined ? fill(map[sh.key], sh) : null;
    }
    function one(s) {
      var c = core(s), k = c[1];
      if (!k) return null;
      if (map[k] !== undefined) return c[0] + map[k] + c[2];
      var sh = shape(k);
      if ((sh.n.length || sh.q.length) && map[sh.key] !== undefined) return c[0] + fill(map[sh.key], sh) + c[2];
      for (var i = 0; i < pats.length; i++) if (pats[i][0].test(k)) {
        // What the pattern caught may be a phrase too: "Jan 3", "2.5 million".
        var m = k.match(pats[i][0]);
        return c[0] + pats[i][1].replace(/\$([1-9])/g, function (_, n) { var g = m[n] || '', x = plain(g); return x || g; }) + c[2];
      }
      return null;
    }
    // The phrase, or itself when the book has no line for it.
    function t(text) {
      text = String(text);
      if (!/[A-Za-z]{2}/.test(text)) return text;
      var a = text.match(/^\s*/)[0], z = text.slice(a.length).match(/\s*$/)[0];
      var s = text.slice(a.length, text.length - z.length).replace(/\s+/g, ' ');
      var r = one(s);
      // "12 sales · $45 avg": each piece it knows.
      if (r === null && s.indexOf(' · ') > 0) {
        var hit = false;
        r = s.split(' · ').map(function (p) { var x = one(p); if (x !== null) hit = true; return x === null ? p : x; }).join(' · ');
        if (!hit) r = null;
      }
      // Several sentences in one piece: only when it knows every one.
      if (r === null) {
        var parts = s.split(/([.!?])\s+(?=[A-Z“])/), out = [], all = parts.length > 1;
        for (var i = 0; all && i < parts.length; i += 2) {
          var x = one(parts[i] + (parts[i + 1] || ''));
          if (x === null) all = false; else out.push(x);
        }
        if (all) r = out.join(' ');
      }
      return r === null ? text : a + r + z;
    }
    t.knows = function (s) { return t(s) !== s; };
    t.size = Object.keys(map).length + pats.length;
    t.map = map;
    return t;
  }
  function pickLang(search, saved, browser) {
    var m = /[?&]lang=([a-z]{2})\b/i.exec(search || ''), q = m && m[1].toLowerCase();
    if (q && LANGS[q]) return { lang: q, save: true };
    if (saved && LANGS[saved]) return { lang: saved };
    var b = String(browser || '').slice(0, 2).toLowerCase();
    return { lang: LANGS[b] ? b : 'en' };
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { makeTranslator: makeTranslator, pickLang: pickLang, shape: shape, core: core, LANGS: LANGS }; return; }

  // ---- The page ----
  var d = document, me = d.currentScript, saved = null;
  try { saved = localStorage.getItem('chLang'); } catch (_) {}
  var pick = pickLang(location.search, saved, (navigator.languages && navigator.languages[0]) || navigator.language);
  var lang = pick.lang;
  if (pick.save) try { localStorage.setItem('chLang', lang); } catch (_) {}
  window.chLang = lang;
  window.chSetLang = function (l) {
    if (!LANGS[l]) return;
    try { localStorage.setItem('chLang', l); } catch (_) {}
    var u = new URL(location.href); u.searchParams.delete('lang');
    if (u.href === location.href) location.reload(); else location.replace(u.href);
  };
  // English text of an element whose words were swapped, for code that reads it.
  var orig = new WeakMap();
  window.chEn = function (el) {
    var n = el && el.firstChild, o = n && orig.get(n);
    return o && o.out === n.nodeValue ? o.src : (el ? el.textContent : '');
  };

  // Every [data-lang-switch] button offers the other language.
  function buttons() {
    var to = lang === 'en' ? 'es' : 'en';
    Array.prototype.forEach.call(d.querySelectorAll('[data-lang-switch]'), function (b) {
      (b.querySelector('[data-lang-name]') || b).textContent = LANGS[to].name;
      b.setAttribute('lang', to); b.hidden = false;
      b.onclick = function (e) { e.preventDefault(); window.chSetLang(to); };
    });
  }
  function ready(f) { if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', f); else f(); }
  ready(buttons);
  if (lang === 'en') return;

  if (me && me.hasAttribute('data-note-only')) {
    ready(function () {
      var p = d.createElement('p'); p.lang = lang; p.textContent = LANGS[lang].note;
      p.style.cssText = 'margin:0;padding:.75rem 1rem;text-align:center;font-weight:600;border-bottom:1px solid currentColor';
      d.body.insertBefore(p, d.body.firstChild);
    });
    return;
  }

  // What people wrote, and what the app must read back as typed.
  var SKIP = 'script,style,textarea,noscript,[data-no-i18n],[data-lang-switch],[contenteditable="true"],.community-post-message,.community-post-title,.community-post-author,.dm-msg-text,.hai-msg';
  var ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  function start(t) {
    d.documentElement.lang = lang;
    function text(n) {
      var v = n.nodeValue, o = orig.get(n);
      if (o && o.out === v) return;
      var r = t(v);
      if (r === v) return;
      // An <option> with no value is read by its words: keep the English there.
      var p = n.parentNode;
      if (p && p.nodeName === 'OPTION' && !p.hasAttribute('value')) p.setAttribute('value', p.textContent.trim());
      orig.set(n, { src: v, out: r });
      n.nodeValue = r;
    }
    function attrs(el) {
      for (var i = 0; i < ATTRS.length; i++) {
        var v = el.getAttribute(ATTRS[i]); if (!v) continue;
        var o = orig.get(el); if (o && o[ATTRS[i]] === v) continue;
        var r = t(v); if (r === v) continue;
        if (!o) orig.set(el, o = {});
        o[ATTRS[i]] = r; el.setAttribute(ATTRS[i], r);
      }
    }
    function walk(root) {
      if (root.nodeType === 3) { if (root.parentElement && !root.parentElement.closest(SKIP)) text(root); return; }
      if (root.nodeType !== 1 || root.closest(SKIP)) return;
      attrs(root);
      var w = d.createTreeWalker(root, 5, { acceptNode: function (n) { return n.nodeType === 1 && n.matches(SKIP) ? 2 : 1; } }), n;
      while ((n = w.nextNode())) { if (n.nodeType === 3) text(n); else attrs(n); }
    }
    ['alert', 'confirm'].forEach(function (k) { var f = window[k]; window[k] = function (m) { return f.call(window, m === undefined ? m : t(m)); }; });
    walk(d.documentElement.querySelector('body'));
    new MutationObserver(function (ms) {
      ms.forEach(function (m) {
        if (m.type === 'childList') Array.prototype.forEach.call(m.addedNodes, walk);
        else if (m.type === 'characterData') walk(m.target);
        else if (!m.target.closest(SKIP)) attrs(m.target);
      });
    }).observe(d.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  var s = d.createElement('script');
  s.src = LANGS[lang].book;
  s.onload = function () { var b = window.CH_BOOK && window.CH_BOOK[lang]; if (b) ready(function () { start(makeTranslator(b)); }); };
  d.head.appendChild(s);
})();
