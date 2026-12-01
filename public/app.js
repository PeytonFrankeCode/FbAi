// ---- reCAPTCHA ----
//
// Attaches a token to the two endpoints the server guards. Done by wrapping
// fetch once rather than at each call site: /api/search alone is called from
// ten places, and the eleventh would have been the one that silently started
// getting 403s.
//
// Fails open on purpose. If the Google script is blocked, slow, or simply not
// there, the request still goes — the server decides what to do about a
// missing token, and it can be put in report-only mode from the dashboard.
// The browser's job here is to supply evidence, not to withhold requests.
const RECAPTCHA_SITE_KEY = '6LezKsUtAAAAAAszKWqdj9D2ijSOVesaXh6IBBrE';
const RECAPTCHA_GUARDED = ['/api/search', '/api/scan-card'];

function _captchaToken(action) {
  return new Promise((resolve) => {
    const g = window.grecaptcha;
    if (!g || typeof g.ready !== 'function') return resolve(null);
    // Never let a hung script hold a search hostage.
    const bail = setTimeout(() => resolve(null), 3000);
    try {
      g.ready(() => {
        g.execute(RECAPTCHA_SITE_KEY, { action })
          .then(t => { clearTimeout(bail); resolve(t || null); })
          .catch(() => { clearTimeout(bail); resolve(null); });
      });
    } catch (_) { clearTimeout(bail); resolve(null); }
  });
}

(function wrapFetchForCaptcha() {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    let path = '';
    try {
      const url = (input && typeof input === 'object' && input.url) ? input.url : String(input);
      path = new URL(url, window.location.origin).pathname;
    } catch (_) { /* not a URL we can read — treat as unguarded */ }
    if (!RECAPTCHA_GUARDED.includes(path)) return nativeFetch(input, init);

    const action = path === '/api/scan-card' ? 'scan' : 'search';
    return _captchaToken(action).then((token) => {
      if (!token) return nativeFetch(input, init);
      const opts = { ...(init || {}) };
      // Headers can arrive as a Headers instance, an array, or a plain object.
      const h = new Headers((init && init.headers) || (input && input.headers) || {});
      h.set('x-recaptcha-token', token);
      opts.headers = h;
      return nativeFetch(input, opts);
    });
  };
})();

// ---- Theme ----
(function initTheme() {
  const saved = localStorage.getItem('cardHuddleTheme');
  if (saved === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
  }
})();

// Checklist data is split: a tiny index lists all products, and each product
// lives in its own file fetched on demand. First-checklist-load is ~8KB
// instead of 12MB. Files are static assets served by Cloudflare's ASSETS
// binding and cached at the edge.
let _checklistsIndexCache = null;
const _checklistProductCache = {};

async function _fetchJson(url, label) {
  let res;
  try { res = await fetch(url); }
  catch (err) { throw new Error(`Network error loading ${label}: ${err.message}`); }
  if (!res.ok) {
    throw new Error(`Failed to load ${label} (HTTP ${res.status} ${res.statusText || ''})`);
  }
  const text = await res.text();
  if (!text) throw new Error(`${label} response was empty`);
  try { return JSON.parse(text); }
  catch (err) {
    throw new Error(`${label} was not valid JSON (got ${text.length} chars, starts with: ${text.slice(0, 80)})`);
  }
}

// Wrapper around fetch that automatically attaches the session token if present.
// Use for any endpoint that requires a logged-in user (e.g. Pro+ tools).
async function authFetch(url, options = {}) {
  const token = (typeof getSessionToken === 'function') ? getSessionToken() : null;
  const headers = { ...(options.headers || {}) };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return fetch(url, { ...options, headers });
}

// Mimics the old GET /api/checklists shape: { products: [...] }
async function fetchChecklistsList() {
  if (_checklistsIndexCache) return _checklistsIndexCache;
  _checklistsIndexCache = await _fetchJson('/data/checklists/index.json', 'checklist index');
  return _checklistsIndexCache;
}

// Each sport's checklists live in their own folder. fetchChecklistsList()
// stays football: the search, rainbow and suggestion code built on it are
// football-only. The checklist browser lists the picked sport's products with
// fetchSportChecklists(); a product's own file is found from its id, which
// always ends in its sport.
var CHECKLIST_DIRS = { football: '/data/checklists', basketball: '/data/checklists-basketball', baseball: '/data/checklists-baseball' };
var _sportChecklistCache = {};
function _checklistDirFor(productId) {
  const m = /-(basketball|baseball)$/.exec(String(productId));
  return CHECKLIST_DIRS[m ? m[1] : 'football'];
}
async function fetchSportChecklists(sport) {
  if (!CHECKLIST_DIRS[sport] || sport === 'football') return fetchChecklistsList();
  if (!_sportChecklistCache[sport]) {
    _sportChecklistCache[sport] = await _fetchJson(`${CHECKLIST_DIRS[sport]}/index.json`, `${sport} checklist index`);
  }
  return _sportChecklistCache[sport];
}

// Mimics GET /api/checklists/:productId — fetches the per-product file.
async function fetchChecklistProduct(productId) {
  _diagMark('checklist:' + productId);
  if (_checklistProductCache[productId]) return _checklistProductCache[productId];
  const product = await _fetchJson(`${_checklistDirFor(productId)}/${encodeURIComponent(productId)}.json`, `checklist product "${productId}"`);
  _checklistProductCache[productId] = product;
  return product;
}

// Build the variant list for one checklist set. The parser sometimes
// returns parallels:[{name:'Base'}] when no real parallels were detected;
// without this helper, every chip-rendering call site was prepending its
// own 'Base' on top of that one, producing two duplicate Base chips.
// Filters out any parallel that's just 'Base' (case-insensitive) so the
// prepended Base is the only one.
function buildVariants(set, baseExtras = {}) {
  const real = (set && Array.isArray(set.parallels))
    ? set.parallels.filter(p => p && String(p.name).trim().toLowerCase() !== 'base')
    : [];
  return [{ name: 'Base', printRun: '', ...baseExtras }, ...real];
}

// Read a fetch Response as JSON, tolerating empty bodies and HTML error pages.
// Throws an informative Error if the body isn't parseable so the caller's
// catch block can render a useful message instead of a cryptic engine error.
async function safeJson(response) {
  const text = await response.text();
  if (!text) {
    if (response.ok) return {};
    throw new Error(`The server returned an empty ${response.status} response. Please try again in a moment.`);
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    // HTML body on an API endpoint = upstream (Cloudflare/Workers) error page.
    // Show something the user can act on instead of pasting the raw HTML.
    const head = text.slice(0, 64).toLowerCase();
    if (head.includes('<!doctype html') || head.includes('<html')) {
      throw new Error(`The server is having trouble (HTTP ${response.status}). Try again in a minute — if it keeps failing, the worker may need to be redeployed.`);
    }
    const snippet = text.slice(0, 160).replace(/\s+/g, ' ').trim();
    throw new Error(`Server returned non-JSON (HTTP ${response.status}): ${snippet}`);
  }
}

function toggleTheme() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  if (isLight) {
    document.documentElement.removeAttribute('data-theme');
    localStorage.setItem('cardHuddleTheme', 'dark');
  } else {
    document.documentElement.setAttribute('data-theme', 'light');
    localStorage.setItem('cardHuddleTheme', 'light');
  }
}

function showSettings() {
  if (typeof initOfflinePanel === 'function') initOfflinePanel();
  // Export and deletion both need a session, so the row only appears signed in.
  const dataRow = document.getElementById('settings-data-row');
  if (dataRow) dataRow.classList.toggle('hidden', !getSessionToken());
  document.getElementById('settings-overlay').classList.remove('hidden');
}

// ---- Your data: export and account deletion ----
// The privacy policy grants access and erasure; these are the buttons that
// actually honour them without a human in the loop.

async function downloadMyData() {
  const btn = document.getElementById('btn-export-data');
  const token = getSessionToken();
  if (!token) return;
  const original = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Preparing…'; }
  try {
    const res = await fetch('/api/account/export', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cardhuddle-${getCurrentUser() || 'account'}-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoking immediately can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    if (btn) btn.textContent = 'Downloaded ✓';
    setTimeout(() => { if (btn) { btn.textContent = original; btn.disabled = false; } }, 2500);
  } catch (err) {
    console.error('[export]', err);
    if (btn) { btn.textContent = 'Failed — try again'; btn.disabled = false; }
    setTimeout(() => { if (btn) btn.textContent = original; }, 3000);
  }
}

function openDeleteAccount() {
  const overlay = document.getElementById('delete-account-overlay');
  if (!overlay) return;
  const pw = document.getElementById('da-password');
  const cf = document.getElementById('da-confirm');
  const err = document.getElementById('da-error');
  if (pw) pw.value = '';
  if (cf) cf.value = '';
  if (err) { err.classList.add('hidden'); err.textContent = ''; }
  overlay.classList.remove('hidden');
}

function closeDeleteAccount() {
  const overlay = document.getElementById('delete-account-overlay');
  if (overlay) overlay.classList.add('hidden');
}

async function confirmDeleteAccount() {
  const token = getSessionToken();
  const err = document.getElementById('da-error');
  const btn = document.getElementById('da-submit');
  const password = (document.getElementById('da-password') || {}).value || '';
  const confirm = ((document.getElementById('da-confirm') || {}).value || '').trim().toUpperCase();
  const fail = (msg) => {
    if (err) { err.textContent = msg; err.classList.remove('hidden'); }
    if (btn) { btn.disabled = false; btn.textContent = 'Delete my account'; }
  };
  if (!token) return fail('You are not signed in.');
  if (confirm !== 'DELETE') return fail('Type DELETE to confirm.');
  if (btn) { btn.disabled = true; btn.textContent = 'Deleting…'; }
  try {
    const res = await fetch('/api/account/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ password, confirm: 'DELETE' }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return fail(body.error || `Could not delete account (${res.status}).`);

    // Server side is gone; clear this device too, including the local-only
    // copies that never left the browser.
    try {
      disableUserSync();
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith('cardHuddle')) localStorage.removeItem(k);
      }
      localStorage.removeItem('recentSearches');
    } catch (e) { /* storage blocked — nothing local to clear */ }
    setSessionToken(null);
    setCurrentUser(null);
    closeDeleteAccount();
    closeSettings();
    alert('Your account and data have been deleted.');
    location.href = '/';
  } catch (e) {
    console.error('[delete account]', e);
    fail('Network error — please try again.');
  }
}

function closeSettings() {
  document.getElementById('settings-overlay').classList.add('hidden');
}

// Close settings on overlay click
document.addEventListener('click', function(e) {
  const overlay = document.getElementById('settings-overlay');
  if (e.target === overlay) closeSettings();
});

// ---- Tracked Cards / Card Alerts ----

function initTrackedView() {
  const gate = document.getElementById('tracked-gate');
  const content = document.getElementById('tracked-content');
  const upgradeBtn = document.getElementById('tracked-upgrade-btn');
  const user = getCurrentUser();

  // Logged-out users still need a sign-in nudge — every other gate is open.
  if (!user) {
    if (gate) {
      gate.classList.remove('hidden');
      gate.querySelector('h3').textContent = 'Sign in to track cards';
      gate.querySelector('p').textContent = 'Log in or create an account to start tracking cards.';
      if (upgradeBtn) { upgradeBtn.textContent = 'Log In'; upgradeBtn.onclick = () => showLogin(); }
    }
    if (content) content.classList.add('hidden');
    return;
  }

  if (gate) gate.classList.add('hidden');
  if (content) content.classList.remove('hidden');
  loadTrackedCards();
  initTrackedChecklistPicker();
}

// ---- Tracked Cards: "Pick from checklist" picker ----
// Mirrors the data layout of the Checklists/Set-Completion picker but
// stays self-contained inside the Tracked Cards tab. Fills the same
// `#tracked-query-input` that the free-text mode uses, so the form's
// submit handler doesn't need to know which mode generated the value.

let _trackedCl = {
  ready: false,
  productCache: null, // resolved fetchChecklistProduct() data for the current product
};

function switchTrackedMode(mode) {
  document.querySelectorAll('.tracked-mode-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
  const typePanel = document.getElementById('tracked-mode-type');
  const clPanel = document.getElementById('tracked-mode-checklist');
  if (!typePanel || !clPanel) return;
  typePanel.classList.toggle('hidden', mode !== 'type');
  clPanel.classList.toggle('hidden', mode !== 'checklist');
  // Clear the query input on mode-switch so a stale value from the
  // previous mode doesn't accidentally get submitted.
  const q = document.getElementById('tracked-query-input');
  if (q) q.value = '';
  const prev = document.getElementById('tracked-cl-preview');
  if (prev) prev.textContent = '';
}

async function initTrackedChecklistPicker() {
  if (_trackedCl.ready) return;
  const productSel = document.getElementById('tracked-cl-product');
  if (!productSel) return;
  try {
    const idx = await fetchChecklistsList();
    const products = ((idx && idx.products) || []).filter(p => !_isUnreleased(p));
    productSel.innerHTML = '<option value="">Select a product…</option>' + products
      .map(p => `<option value="${escHtml(p.id)}">${escHtml(p.name || p.id)}</option>`)
      .join('');
    _trackedCl.ready = true;
  } catch (err) {
    productSel.innerHTML = '<option value="">(failed to load checklists)</option>';
    console.warn('[tracked] checklist list load failed:', err && err.message || err);
  }
  // Wire all four comboboxes once the underlying selects exist.
  ['tracked-cl-product-combo', 'tracked-cl-set-combo', 'tracked-cl-card-combo', 'tracked-cl-variant-combo']
    .forEach(id => {
      const el = document.getElementById(id);
      if (el) { setupCombobox(el); syncComboboxFromSelect(el); }
    });
}

// Resync each combobox's visible label after we mutate its underlying
// <select>. setupCombobox handles user-driven changes via its own click
// path, but cascading dropdowns mutate the select programmatically and
// need this nudge to repaint the button text.
function syncTrackedCombo(id) {
  syncComboboxFromSelect(document.getElementById(id));
}

async function onTrackedChecklistProduct() {
  const productId = document.getElementById('tracked-cl-product').value;
  const setSel = document.getElementById('tracked-cl-set');
  const cardSel = document.getElementById('tracked-cl-card');
  const variantSel = document.getElementById('tracked-cl-variant');
  resetTrackedSelect(setSel, 'Set…');
  resetTrackedSelect(cardSel, 'Player / card…');
  resetTrackedSelect(variantSel, 'Parallel…');
  setSel.disabled = true;
  cardSel.disabled = true;
  variantSel.disabled = true;
  _trackedCl.productCache = null;
  syncTrackedCombo('tracked-cl-product-combo');
  syncTrackedCombo('tracked-cl-set-combo');
  syncTrackedCombo('tracked-cl-card-combo');
  syncTrackedCombo('tracked-cl-variant-combo');
  applyTrackedComboDisabled();
  trackedClUpdateQuery();
  if (!productId) return;
  try {
    const product = await fetchChecklistProduct(productId);
    _trackedCl.productCache = product;
    const sets = (product && product.sets) || [];
    setSel.innerHTML = '<option value="">Set…</option>' + sets
      .map((s, i) => `<option value="${i}">${escHtml(s.name || `Set ${i + 1}`)}</option>`)
      .join('');
    setSel.disabled = sets.length === 0;
    syncTrackedCombo('tracked-cl-set-combo');
    applyTrackedComboDisabled();
  } catch (err) {
    resetTrackedSelect(setSel, '(failed to load product)');
    console.warn('[tracked] product load failed:', err && err.message || err);
  }
}

function onTrackedChecklistSet() {
  const setIdx = parseInt(document.getElementById('tracked-cl-set').value, 10);
  const cardSel = document.getElementById('tracked-cl-card');
  const variantSel = document.getElementById('tracked-cl-variant');
  resetTrackedSelect(cardSel, 'Player / card…');
  resetTrackedSelect(variantSel, 'Parallel…');
  cardSel.disabled = true;
  variantSel.disabled = true;
  syncTrackedCombo('tracked-cl-set-combo');
  syncTrackedCombo('tracked-cl-card-combo');
  syncTrackedCombo('tracked-cl-variant-combo');
  applyTrackedComboDisabled();
  trackedClUpdateQuery();
  if (!Number.isFinite(setIdx) || !_trackedCl.productCache) return;
  const set = _trackedCl.productCache.sets[setIdx];
  if (!set) return;
  const cards = set.cards || [];
  cardSel.innerHTML = '<option value="">Player / card…</option>' + cards
    .map((c, i) => {
      const label = [c.number && `#${c.number}`, c.player].filter(Boolean).join(' ');
      return `<option value="${i}">${escHtml(label || `Card ${i + 1}`)}</option>`;
    })
    .join('');
  cardSel.disabled = cards.length === 0;
  syncTrackedCombo('tracked-cl-card-combo');
  applyTrackedComboDisabled();
}

function onTrackedChecklistCard() {
  const setIdx = parseInt(document.getElementById('tracked-cl-set').value, 10);
  const cardIdx = parseInt(document.getElementById('tracked-cl-card').value, 10);
  const variantSel = document.getElementById('tracked-cl-variant');
  resetTrackedSelect(variantSel, 'Parallel…');
  variantSel.disabled = true;
  syncTrackedCombo('tracked-cl-card-combo');
  syncTrackedCombo('tracked-cl-variant-combo');
  applyTrackedComboDisabled();
  trackedClUpdateQuery();
  if (!_trackedCl.productCache || !Number.isFinite(setIdx) || !Number.isFinite(cardIdx)) return;
  const set = _trackedCl.productCache.sets[setIdx];
  const card = set && set.cards && set.cards[cardIdx];
  if (!card) return;
  const variants = buildVariants(set, { printRun: card.printRun || '' });
  if (!variants.length) {
    variantSel.innerHTML = '<option value="">(no variants)</option>';
    syncTrackedCombo('tracked-cl-variant-combo');
    return;
  }
  variantSel.innerHTML = variants
    .map((v, i) => `<option value="${i}">${escHtml(v.name)}${v.printRun ? ` /${escHtml(v.printRun)}` : ''}</option>`)
    .join('');
  variantSel.disabled = false;
  // Auto-select first variant so a single card pick already produces a
  // usable query.
  variantSel.selectedIndex = 0;
  syncTrackedCombo('tracked-cl-variant-combo');
  applyTrackedComboDisabled();
  trackedClUpdateQuery();
}

function onTrackedChecklistVariant() {
  syncTrackedCombo('tracked-cl-variant-combo');
  trackedClUpdateQuery();
}

// Combobox toggles are buttons that don't know about the hidden
// <select>'s disabled state, so we mirror it ourselves whenever the
// cascade changes.
function applyTrackedComboDisabled() {
  ['set', 'card', 'variant'].forEach(suffix => {
    const sel = document.getElementById(`tracked-cl-${suffix}`);
    const combo = document.getElementById(`tracked-cl-${suffix}-combo`);
    if (!sel || !combo) return;
    combo.classList.toggle('cl-combo-disabled', !!sel.disabled);
    const toggle = combo.querySelector('.cl-combo-toggle');
    if (toggle) toggle.disabled = !!sel.disabled;
  });
}

function trackedClUpdateQuery() {
  const q = document.getElementById('tracked-query-input');
  const preview = document.getElementById('tracked-cl-preview');
  if (!q) return;
  const product = _trackedCl.productCache;
  const setIdx = parseInt(document.getElementById('tracked-cl-set').value, 10);
  const cardIdx = parseInt(document.getElementById('tracked-cl-card').value, 10);
  const variantIdx = parseInt(document.getElementById('tracked-cl-variant').value, 10);
  if (!product || !Number.isFinite(setIdx) || !Number.isFinite(cardIdx)) {
    q.value = '';
    if (preview) preview.textContent = '';
    return;
  }
  const set = product.sets[setIdx];
  const card = set && set.cards && set.cards[cardIdx];
  if (!set || !card) return;
  const variants = buildVariants(set, { printRun: card.printRun || '' });
  const variant = Number.isFinite(variantIdx) ? variants[variantIdx] : variants[0];
  const baseQuery = buildChecklistQuery(card.player, product.year, product.brand, set.name, set.category, (variant && variant.printRun) || card.printRun || '');
  const variantName = (variant && variant.name && variant.name.toLowerCase() !== 'base') ? variant.name : '';
  const fullQuery = variantName ? `${baseQuery} ${variantName}`.trim() : baseQuery;
  q.value = fullQuery;
  if (preview) preview.textContent = fullQuery ? `Will track: ${fullQuery}` : '';
}

function resetTrackedSelect(el, placeholder) {
  if (!el) return;
  el.innerHTML = `<option value="">${escHtml(placeholder)}</option>`;
}

// ---- Reusable "Pick from checklist" modal ----
// Any feature can call openChecklistPicker({ onPick: ctx => ... }) to
// drop a modal in front of the user. ctx contains:
//   { query: 'full search string',
//     player, year, brand, setName, parallel, printRun, cardNumber }
// onPick is called when the user clicks "Use this card".

let _clPicker = { callback: null, productCache: null, ready: false };

async function openChecklistPicker(opts) {
  opts = opts || {};
  _clPicker.callback = typeof opts.onPick === 'function' ? opts.onPick : null;
  const subtitle = document.getElementById('cl-picker-subtitle');
  if (subtitle && opts.subtitle) subtitle.textContent = opts.subtitle;
  // Reset state on each open so we don't bleed selections from the last
  // feature into this one.
  resetClPicker();
  document.getElementById('cl-picker-modal').classList.remove('hidden');
  if (!_clPicker.ready) await initClPicker();
}

function closeChecklistPicker() {
  document.getElementById('cl-picker-modal').classList.add('hidden');
  _clPicker.callback = null;
}

function confirmChecklistPicker() {
  const ctx = clPickerContext();
  if (!ctx || !ctx.query) return;
  const cb = _clPicker.callback;
  closeChecklistPicker();
  if (cb) cb(ctx);
}

async function initClPicker() {
  const productSel = document.getElementById('cl-picker-product');
  if (!productSel) return;
  try {
    const idx = await fetchChecklistsList();
    const products = ((idx && idx.products) || []).filter(p => !_isUnreleased(p));
    productSel.innerHTML = '<option value="">Select a product…</option>' + products
      .map(p => `<option value="${escHtml(p.id)}">${escHtml(p.name || p.id)}</option>`)
      .join('');
    _clPicker.ready = true;
  } catch (err) {
    productSel.innerHTML = '<option value="">(failed to load checklists)</option>';
    console.warn('[clpicker] checklist list load failed:', err && err.message || err);
  }
  ['cl-picker-product-combo', 'cl-picker-set-combo', 'cl-picker-card-combo', 'cl-picker-variant-combo']
    .forEach(id => {
      const el = document.getElementById(id);
      if (el) { setupCombobox(el); syncComboboxFromSelect(el); }
    });
}

function resetClPicker() {
  const setSel = document.getElementById('cl-picker-set');
  const cardSel = document.getElementById('cl-picker-card');
  const variantSel = document.getElementById('cl-picker-variant');
  const productSel = document.getElementById('cl-picker-product');
  if (productSel) productSel.value = '';
  resetTrackedSelect(setSel, 'Set…');
  resetTrackedSelect(cardSel, 'Player / card…');
  resetTrackedSelect(variantSel, 'Parallel…');
  if (setSel) setSel.disabled = true;
  if (cardSel) cardSel.disabled = true;
  if (variantSel) variantSel.disabled = true;
  _clPicker.productCache = null;
  ['product', 'set', 'card', 'variant'].forEach(s => syncComboboxFromSelect(document.getElementById(`cl-picker-${s}-combo`)));
  applyClPickerDisabled();
  clPickerUpdatePreview();
}

async function onClPickerProduct() {
  const productId = document.getElementById('cl-picker-product').value;
  const setSel = document.getElementById('cl-picker-set');
  const cardSel = document.getElementById('cl-picker-card');
  const variantSel = document.getElementById('cl-picker-variant');
  resetTrackedSelect(setSel, 'Set…');
  resetTrackedSelect(cardSel, 'Player / card…');
  resetTrackedSelect(variantSel, 'Parallel…');
  setSel.disabled = true;
  cardSel.disabled = true;
  variantSel.disabled = true;
  _clPicker.productCache = null;
  ['set', 'card', 'variant'].forEach(s => syncComboboxFromSelect(document.getElementById(`cl-picker-${s}-combo`)));
  applyClPickerDisabled();
  clPickerUpdatePreview();
  if (!productId) return;
  try {
    const product = await fetchChecklistProduct(productId);
    _clPicker.productCache = product;
    const sets = (product && product.sets) || [];
    setSel.innerHTML = '<option value="">Set…</option>' + sets
      .map((s, i) => `<option value="${i}">${escHtml(s.name || `Set ${i + 1}`)}</option>`)
      .join('');
    setSel.disabled = sets.length === 0;
    syncComboboxFromSelect(document.getElementById('cl-picker-set-combo'));
    applyClPickerDisabled();
  } catch (err) {
    resetTrackedSelect(setSel, '(failed to load product)');
    console.warn('[clpicker] product load failed:', err && err.message || err);
  }
}

function onClPickerSet() {
  const setIdx = parseInt(document.getElementById('cl-picker-set').value, 10);
  const cardSel = document.getElementById('cl-picker-card');
  const variantSel = document.getElementById('cl-picker-variant');
  resetTrackedSelect(cardSel, 'Player / card…');
  resetTrackedSelect(variantSel, 'Parallel…');
  cardSel.disabled = true;
  variantSel.disabled = true;
  syncComboboxFromSelect(document.getElementById('cl-picker-card-combo'));
  syncComboboxFromSelect(document.getElementById('cl-picker-variant-combo'));
  applyClPickerDisabled();
  clPickerUpdatePreview();
  if (!Number.isFinite(setIdx) || !_clPicker.productCache) return;
  const set = _clPicker.productCache.sets[setIdx];
  if (!set) return;
  const cards = set.cards || [];
  cardSel.innerHTML = '<option value="">Player / card…</option>' + cards
    .map((c, i) => {
      const label = [c.number && `#${c.number}`, c.player].filter(Boolean).join(' ');
      return `<option value="${i}">${escHtml(label || `Card ${i + 1}`)}</option>`;
    })
    .join('');
  cardSel.disabled = cards.length === 0;
  syncComboboxFromSelect(document.getElementById('cl-picker-card-combo'));
  applyClPickerDisabled();
}

function onClPickerCard() {
  const setIdx = parseInt(document.getElementById('cl-picker-set').value, 10);
  const cardIdx = parseInt(document.getElementById('cl-picker-card').value, 10);
  const variantSel = document.getElementById('cl-picker-variant');
  resetTrackedSelect(variantSel, 'Parallel…');
  variantSel.disabled = true;
  syncComboboxFromSelect(document.getElementById('cl-picker-variant-combo'));
  applyClPickerDisabled();
  clPickerUpdatePreview();
  if (!_clPicker.productCache || !Number.isFinite(setIdx) || !Number.isFinite(cardIdx)) return;
  const set = _clPicker.productCache.sets[setIdx];
  const card = set && set.cards && set.cards[cardIdx];
  if (!card) return;
  const variants = buildVariants(set, { printRun: card.printRun || '' });
  if (!variants.length) {
    variantSel.innerHTML = '<option value="">(no variants)</option>';
    syncComboboxFromSelect(document.getElementById('cl-picker-variant-combo'));
    return;
  }
  variantSel.innerHTML = variants
    .map((v, i) => `<option value="${i}">${escHtml(v.name)}${v.printRun ? ` /${escHtml(v.printRun)}` : ''}</option>`)
    .join('');
  variantSel.disabled = false;
  variantSel.selectedIndex = 0; // auto-pick first parallel so one card pick = usable query
  syncComboboxFromSelect(document.getElementById('cl-picker-variant-combo'));
  applyClPickerDisabled();
  clPickerUpdatePreview();
}

function onClPickerVariant() {
  syncComboboxFromSelect(document.getElementById('cl-picker-variant-combo'));
  clPickerUpdatePreview();
}

function applyClPickerDisabled() {
  ['set', 'card', 'variant'].forEach(suffix => {
    const sel = document.getElementById(`cl-picker-${suffix}`);
    const combo = document.getElementById(`cl-picker-${suffix}-combo`);
    if (!sel || !combo) return;
    combo.classList.toggle('cl-combo-disabled', !!sel.disabled);
    const toggle = combo.querySelector('.cl-combo-toggle');
    if (toggle) toggle.disabled = !!sel.disabled;
  });
}

function clPickerContext() {
  const product = _clPicker.productCache;
  const setIdx = parseInt(document.getElementById('cl-picker-set').value, 10);
  const cardIdx = parseInt(document.getElementById('cl-picker-card').value, 10);
  const variantIdx = parseInt(document.getElementById('cl-picker-variant').value, 10);
  if (!product || !Number.isFinite(setIdx) || !Number.isFinite(cardIdx)) return null;
  const set = product.sets[setIdx];
  const card = set && set.cards && set.cards[cardIdx];
  if (!set || !card) return null;
  const variants = buildVariants(set, { printRun: card.printRun || '' });
  const variant = Number.isFinite(variantIdx) ? variants[variantIdx] : variants[0];
  const baseQuery = buildChecklistQuery(card.player, product.year, product.brand, set.name, set.category, (variant && variant.printRun) || card.printRun || '');
  const variantName = (variant && variant.name && variant.name.toLowerCase() !== 'base') ? variant.name : '';
  const fullQuery = variantName ? `${baseQuery} ${variantName}`.trim() : baseQuery;
  return {
    query: fullQuery,
    player: card.player,
    year: product.year,
    brand: product.brand,
    productName: product.name || product.id,
    setName: set.name || '',
    setCategory: set.category || '',
    parallel: variantName,
    printRun: (variant && variant.printRun) || card.printRun || '',
    cardNumber: card.number || '',
  };
}

function clPickerUpdatePreview() {
  const preview = document.getElementById('cl-picker-preview');
  const pickBtn = document.getElementById('cl-picker-pick');
  const ctx = clPickerContext();
  if (preview) preview.textContent = ctx ? `Will use: ${ctx.query}` : '';
  if (pickBtn) pickBtn.disabled = !ctx;
}

// Convenience: drop a "Pick from checklist" button right before the
// given input. The button opens the picker and fills the input on
// confirm. Used by the simple single-input features (Auto Pricer,
// Market Movers, Grading Advisor, Title Generator).
function attachChecklistPickerButton(inputId, opts) {
  opts = opts || {};
  const input = document.getElementById(inputId);
  if (!input || input._clPickerWired) return;
  input._clPickerWired = true;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'cl-pick-trigger';
  btn.textContent = opts.label || 'Pick from checklist';
  btn.addEventListener('click', () => {
    openChecklistPicker({
      subtitle: opts.subtitle || 'Pick a card to fill in the search.',
      onPick: (ctx) => {
        input.value = ctx.query;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        if (opts.afterPick) opts.afterPick(ctx);
      },
    });
  });
  // Place the button immediately after the input (or its wrapper if
  // any). Falls back to the input's parent.
  const target = input.closest('.pp-search-row') || input.parentElement;
  if (target) target.appendChild(btn);
}

// The Tracked Cards view became the alerts panel (showAlerts); callers of the
// old loader just refresh the bell.
async function loadTrackedCards() { return refreshAlertsBadge(); }

async function addAlertForCard(query) {
  const ok = await createCardAlert(query);
  if (!ok) return;
  document.querySelectorAll('.cl-alert-btn').forEach(btn => {
    if (btn.getAttribute('onclick')?.includes(query.replace(/'/g, "\\'"))) {
      btn.classList.add('cl-alert-active');
      btn.title = 'Tracking this card';
    }
  });
}

// ---- App ----
const form = document.getElementById('search-form');
const input = document.getElementById('search-input');
const btn = document.getElementById('search-btn');
const loading = document.getElementById('loading');
const loadingText = loading.querySelector('span');
const errorMsg = document.getElementById('error-message');
const grid = document.getElementById('results-grid');
const meta = document.getElementById('search-meta');
const suggestionsSection = document.getElementById('suggestions-section');
// The homepage's prose. Follows the suggestions section exactly: present when
// somebody lands, out of the way once they have searched for something.
const aboutSection = document.getElementById('about-section');
const variantsSection = document.getElementById('variants-section');
const variantsGrid = document.getElementById('variants-grid');
const variantsTitle = document.getElementById('variants-title');
const backBtn = document.getElementById('back-btn');
const approxSection = document.getElementById('approx-section');
const skeletonGrid = document.getElementById('skeleton-grid');
const sortControls = document.getElementById('sort-controls');
const recentSection = document.getElementById('recent-section');
const recentChips = document.getElementById('recent-chips');
const similarSection = document.getElementById('similar-section');
const similarGrid = document.getElementById('similar-grid');
const similarTitle = document.getElementById('similar-title');

// State
let cachedVariants = null;
let currentVariantQuery = '';
let currentSearchMode = 'variants'; // 'variants' or 'direct'
let currentMode = 'sold'; // 'forsale' or 'sold'
let currentResults = []; // store results for sorting
let currentResultMode = 'sold'; // mode the visible results actually came from ('sold' | 'forsale'), which may differ from the toggle when we fall back
let currentGradeFilter = 'all'; // 'all' or a grade label from detectGrade()
let currentParallelFilter = 'all'; // 'all' or a parallel name from parseCardTitle()

// ---- Recent Searches (localStorage) ----
const MAX_RECENT = 6;

function getRecentSearches() {
  try {
    return JSON.parse(localStorage.getItem('recentSearches') || '[]');
  } catch { return []; }
}

function addRecentSearch(query) {
  let recent = getRecentSearches();
  recent = recent.filter(q => q.toLowerCase() !== query.toLowerCase());
  recent.unshift(query);
  if (recent.length > MAX_RECENT) recent = recent.slice(0, MAX_RECENT);
  localStorage.setItem('recentSearches', JSON.stringify(recent));
  renderRecentSearches();
}

function removeRecentSearch(query) {
  let recent = getRecentSearches();
  recent = recent.filter(q => q !== query);
  localStorage.setItem('recentSearches', JSON.stringify(recent));
  renderRecentSearches();
}

function renderRecentSearches() {
  const recent = getRecentSearches();
  if (recent.length === 0) {
    recentSection.classList.add('hidden');
    return;
  }
  recentChips.innerHTML = '';
  recent.forEach(query => {
    const chip = document.createElement('button');
    chip.className = 'recent-chip';
    chip.innerHTML = `${escHtml(query)}<span class="remove-recent">&times;</span>`;
    chip.addEventListener('click', (e) => {
      if (e.target.classList.contains('remove-recent')) {
        e.stopPropagation();
        removeRecentSearch(query);
        return;
      }
      input.value = query;
      suggestionsSection.classList.add('hidden');
      if (aboutSection) aboutSection.classList.add('hidden');
      recentSection.classList.add('hidden');
      fetchDirectSearch(query);
    });
    recentChips.appendChild(chip);
  });
  recentSection.classList.remove('hidden');
}

// ---- Search typeahead ----
// Under the main search box, for sold and for sale alike: recent searches,
// then players (the Market tab's roster, fetched once and filtered here), then,
// once a whole player name is typed, that player's most-sold cards as searches
// ready to run (/api/player-cards).
const searchSuggest = document.getElementById('search-suggest');
let _ssItems = [];
let _ssActive = -1;
let _ssSeq = 0;
let _ssTimer = null;
const _ssCards = new Map();

function _ssPlayerCards(name) {
  const k = name.toLowerCase();
  if (!_ssCards.has(k)) {
    _ssCards.set(k, fetch('/api/player-cards?player=' + encodeURIComponent(name)).then(safeJson)
      .then(d => (d && d.available && Array.isArray(d.cards) ? d.cards : []))
      .catch(() => { _ssCards.delete(k); return []; }));
  }
  return _ssCards.get(k);
}

// The longest roster name the box starts with, as a whole word: "patrick
// mahomes prizm" names Patrick Mahomes and leaves "prizm" to narrow his cards.
function _ssWholePlayer(roster, q) {
  let best = null;
  for (const p of roster) {
    const n = p.player.toLowerCase();
    if ((q === n || q.startsWith(n + ' ')) && (!best || n.length > best.player.length)) best = p;
  }
  return best;
}

function _ssHide() {
  _ssItems = []; _ssActive = -1;
  if (searchSuggest) { searchSuggest.classList.add('hidden'); searchSuggest.innerHTML = ''; }
  input.setAttribute('aria-expanded', 'false');
}

function _ssRender() {
  if (!searchSuggest || !_ssItems.length) { _ssHide(); return; }
  searchSuggest.innerHTML = _ssItems.map((it, i) =>
    `<button type="button" role="option" id="ss-opt-${i}" class="search-suggest-item ss-${it.kind}${i === _ssActive ? ' active' : ''}" data-i="${i}" aria-selected="${i === _ssActive}">`
    + `<span class="search-suggest-text">${escHtml(it.text)}</span>`
    + (it.sub ? `<span class="search-suggest-sub">${escHtml(it.sub)}</span>` : '')
    + '</button>').join('');
  searchSuggest.classList.remove('hidden');
  input.setAttribute('aria-expanded', 'true');
  if (_ssActive >= 0) input.setAttribute('aria-activedescendant', 'ss-opt-' + _ssActive);
  else input.removeAttribute('aria-activedescendant');
}

// ---- Card-title typeahead from the checklists ----
// Finishes whatever has been typed into the closest real card titles (owner,
// Oct 2026): "elway 84" into "1984 Topps John Elway #63", "mahomes prizm silver"
// into "2017 Panini Prizm Patrick Mahomes II #269 Silver", in any word order,
// including cards that have not sold lately. scripts/build-card-suggest.js
// cuts the checklists into shards by the first letters of a player's surname;
// sets.json names every product and set once, and the parallels sit apart,
// fetched only when a typed word might be one.
const CS_BASE = '/data/suggest/';
// Words that say something about the copy, not the card. A grade is carried
// onto the suggestion ("psa 10"), the rest are simply not matched.
const CS_GRADERS = new Set(['psa', 'bgs', 'sgc', 'cgc', 'csg', 'hga', 'tag', 'beckett']);
const CS_SKIP = new Set(['raw', 'graded', 'card', 'cards', 'the', 'of', 'and', 'gem', 'mint', 'mt', 'nm']);
const CS_CAT_WORDS = { b: ['base'], i: ['insert'], a: ['auto', 'autograph', 'autographs', 'signed', 'signature'], m: ['relic', 'memorabilia', 'patch', 'jersey', 'mem'] };
const CS_SPORT = { f: 'football', b: 'basketball', s: 'baseball' };
const CS_VARIANT_SET = /variation|oversize|box set|factory set|blaster|sticker|jumbo|reprint|companion|premium set|funko|tattoo|magnet|\bmini/i;
// Brand words a product name carries whether or not anyone types them.
const CS_BRAND = new Set(['panini', 'topps', 'upper', 'deck', 'leaf', 'the']);

function _csFold(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}
// Words of a string, as the matcher sees them: "#RA-PM" gives "ra-pm", "ra", "pm".
function _csWords(s) {
  const out = [];
  for (const w of _csFold(s).replace(/['’`]/g, '').replace(/[^a-z0-9/\-#. ]+/g, ' ').split(/\s+/)) {
    const t = w.replace(/^#+/, '').replace(/\.+$/, '').replace(/\./g, '');
    if (!t) continue;
    out.push(t);
    if (/[-/]/.test(t)) for (const part of t.split(/[-/]/)) if (part) out.push(part);
  }
  return out;
}
// What was typed, split into the words to match and a grade to carry along.
function _csQuery(q) {
  const raw = _csWords(q);
  const words = [];
  let grade = '';
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i];
    if (CS_GRADERS.has(w)) {
      const g = raw[i + 1] && /^\d{1,2}(\.5)?$/.test(raw[i + 1]) ? raw[++i] : '';
      grade = (w === 'beckett' ? 'BGS' : w.toUpperCase()) + (g ? ' ' + g : '');
      continue;
    }
    if (CS_SKIP.has(w)) continue;
    words.push(w);
  }
  // A hyphenated word was also pushed in parts; matching the whole is enough.
  const whole = words.filter((w, i) => !(i > 0 && /[-/]/.test(words[i - 1]) && words[i - 1].split(/[-/]/).includes(w)));
  return { words: whole, grade };
}
// The shard a typed word would live in, or null when it is too short to say.
function _csShardKey(word, split) {
  if (!/^[a-z]/.test(word) || word.length < 2) return null;
  const two = word.slice(0, 2);
  if (split && split.includes(two)) return word.length >= 3 ? word.slice(0, 3) : null;
  return two;
}
// One typo apart: a letter added, dropped or changed ("mahommes", "wemby").
function _csNear(a, b) {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0, j = 0, ed = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++ed > 1) return false;
    if (la > lb) i++; else if (lb > la) j++; else { i++; j++; }
  }
  return ed + (la - i) + (lb - j) <= 1;
}
// How a typed word names one word of a player's name: 3 the word itself,
// 2 the start of it (the word still being typed, or 3+ letters), 1 one typo
// off (4+ letters), 0 not at all.
function _csNameHit(w, t, isLast) {
  if (w === t) return 3;
  if (w.length >= 2 && t.startsWith(w) && (isLast || w.length >= 3)) return 2;
  if (w.length >= 4 && t.length >= 4 && /^[a-z]+$/.test(w)) {
    if (_csNear(w, t)) return 1;
    // The start of a longer name, one typo off: "wemby" for Wembanyama.
    if (w.length >= 5 && t.length > w.length + 1 && (_csNear(w, t.slice(0, w.length)) || _csNear(w, t.slice(0, w.length + 1)))) return 1;
  }
  return 0;
}

// Every card of the shard's players that fits every typed word, best first.
// dict: sets.json. shard: one shard. pars: Map(chunk -> parallels array).
// sold: Map("year|number|player") -> sales, from the sold data, to rank.
//
// Ranked by how well the words name the player first (Oct 2026): "bo nix" is
// Bo Nix, not the 1951 Bowman Willard Nixon that "bo" + "nix..." also fits,
// and then by how many cards the player has, which is how famous they are:
// "mahomes" is Patrick Mahomes II's 2,000 cards before Pat Mahomes's 80.
const _csCardWords = new WeakMap();
function _csMatch(dict, shard, query, opts = {}) {
  const words = query.words;
  if (!words.length) return { cards: [], needPar: [] };
  const sports = opts.sports ? new Set(opts.sports) : null;
  const pars = opts.pars || new Map();
  const sold = opts.sold || new Map();
  const last = words.length - 1;
  const hit = (w, i, toks) => toks.some(t => t === w || (i === last || /^[a-z]/.test(w)) && w.length >= 2 && t.startsWith(w));
  const out = [];
  // Parallel files still wanted, each with the best card waiting on it, so the
  // caller fetches the ones that matter: "mahomes prizm silver" waits on the
  // 2017 Prizm file, not on whichever four came first.
  const needPar = new Map();
  for (const p of shard.players || []) {
    const sport = CS_SPORT[p.s] || p.s;
    if (sports && !sports.has(sport)) continue;
    const nameToks = p._t || (p._t = _csWords(p.n));
    // The player must be named: some typed word is (the start of, or one typo
    // off) their surname, or their whole first name ("lebron").
    const core = nameToks.filter(t => !/^(jr|sr|ii|iii|iv|v)$/.test(t));
    const sur = core[core.length - 1], first = core.length > 1 ? core[0] : '';
    if (!sur) continue;
    // Which typed words the name answers, and how well.
    const nameBy = words.map((w, i) => (/^[a-z]/.test(w) ? Math.max(0, ...core.map(t => _csNameHit(w, t, i === last))) : 0));
    const surHit = words.some((w, i) => _csNameHit(w, sur, i === last) > 0);
    const firstHit = first && first.length >= 2 && words.some((w, i) => first === w || (first.length >= 4 && (i === last && w.length >= 4 && first.startsWith(w) || w.length >= 5 && _csNear(w, first))));
    if (!surHit && !firstHit) continue;
    const nameScore = nameBy.reduce((a, b) => a + b, 0);
    const pop = Math.log2(1 + p.c.length);
    // Their rookie year, read off the checklists: the first year with a
    // quarter as many cards as their biggest. A pre-draft Leaf set or two
    // comes before it and does not count. A search naming no year leads with
    // the rookie cards, which is what most people are after.
    // A checklist that flags rookie cards says so outright, and the year with
    // the most flagged wins: older years are too thin to count (Jordan's 1986
    // is one product, against 32 in his biggest year). With no flags, the
    // first year with a quarter as many products as their biggest: Brady's
    // 2000 has 20, and a pre-draft Leaf or college set or two does not count.
    if (p._ry === undefined) {
      const prods = new Map(), flags = new Map();
      for (const c of p.c) {
        const set0 = dict.sets[c[0]]; const pr0 = set0 && dict.products[set0[0]]; if (!pr0) continue;
        if (!prods.has(pr0[0])) prods.set(pr0[0], new Set());
        prods.get(pr0[0]).add(set0[0]);
        if (c[2]) flags.set(pr0[0], (flags.get(pr0[0]) || 0) + 1);
      }
      const byFlag = [...flags].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
      const max = Math.max(0, ...[...prods.values()].map(x => x.size));
      const counted = [...prods.keys()].sort((a, b) => a - b).find(y => prods.get(y).size >= Math.max(2, max / 4)) || null;
      // A flag in a modern year with only a stray product or two (Ohtani's
      // 2017 Leaf) is not their rookie year; before 1995 the checklists are
      // thin, and the flag is the better witness.
      p._ry = byFlag && (byFlag[0] < 1995 || prods.get(byFlag[0]).size >= max / 4) ? byFlag[0] : counted;
    }
    const namesYear = words.some(w => /^(\d{2}|\d{4})$/.test(w));
    // A word the name answers is spent; only the rest must be found on the card.
    const rest = words.map((w, i) => (nameBy[i] ? null : w));
    for (const c of p.c) {
      const [si, num, rookie, pr] = c;
      const set = dict.sets[si]; if (!set) continue;
      const [pi, setName, cat] = set;
      const prod = dict.products[pi]; if (!prod) continue;
      const [year, prodName] = prod;
      const yy = String(year % 100).padStart(2, '0');
      // A card's words, worked out once per visit: typing re-runs this per key.
      let toks = _csCardWords.get(c);
      if (!toks) {
        toks = [String(year), yy, ..._csWords(prodName), ..._csWords(setName), ...nameToks, ..._csWords(num),
          ...(rookie ? ['rookie', 'rc', 'rookies'] : []), ...(CS_CAT_WORDS[cat] || []), ...(pr ? [String(pr), '/' + pr] : [])];
        _csCardWords.set(c, toks);
      }
      const left = rest.filter((w, i) => w != null && !hit(w, i, toks));
      let parallel = '';
      if (left.length) {
        // What is left may name a parallel of the set: "silver", "gold /10".
        const chunk = Math.floor(si / (dict.parChunk || 2000));
        const list = pars.get(chunk);
        if (!list) {
          const pre = 2 * nameScore + 2 * (rest.filter(w => w != null).length - left.length) + pop + (cat === 'b' ? 3 : 0);
          needPar.set(chunk, Math.max(needPar.get(chunk) || 0, pre));
          continue;
        }
        const options = (list[si % (dict.parChunk || 2000)] || [])
          .map(name => /^prizms?$/i.test(name) ? 'Silver Prizm' : name)   // Panini's plain "Prizm" is the Silver
          .filter(name => { const pt = _csWords(name); return left.every(w => pt.some(t => t === w || t.startsWith(w) && w.length >= 2)); })
          .sort((a, b) => a.length - b.length);
        if (!options.length) continue;
        parallel = options[0];
      }
      // Words the card itself answers count for more than words only a
      // parallel's name answers: "prizm" is the product, not "Silver Prizm".
      let score = 2 * nameScore + 2 * (rest.filter(w => w != null).length - left.length) + pop;
      if (cat === 'b') score += 3;
      if (rookie) score += 2;
      // A variation, box-set or oversized printing after the card itself,
      // unless the words ask for it.
      if (CS_VARIANT_SET.test(setName) && !rest.some(w => w && CS_VARIANT_SET.test(w))) score -= 2;
      if (words.includes(_csFold(num))) score += 4;
      // A typed year beats a card number of the same digits: "elway 84" is
      // his 1984 rookie before his 1995 #84.
      if (words.includes(String(year)) || words.includes(yy)) score += 3;
      else if (!namesYear && year === p._ry) score += 3;
      // Words of the product nobody typed: "2024 prizm" is Prizm before
      // Prizm Deca, once a word names the product at all.
      const prodToks = _csWords(prodName).filter(t => !CS_BRAND.has(t));
      if (rest.some(w => w && prodToks.some(t => t.startsWith(w)))) score -= 0.75 * prodToks.filter(t => !rest.some(w => w && t.startsWith(w))).length;
      if (!parallel) score += 1;
      if (!pr || words.includes(String(pr))) score += 1;   // the common card before its short prints
      const sales = sold.get(year + '|' + _csFold(num) + '|' + _csFold(p.n)) || 0;
      score += Math.min(6, Math.log2(1 + sales));
      const title = [String(year), prodName, setName, p.n, num ? '#' + String(num).replace(/^#/, '') : '', parallel, query.grade]
        .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
      out.push({ title, score, year, rookie: !!rookie, cat, sport, pr: pr || null, sales, player: p.n,
                 nameScore, nameOnly: rest.every(w => w == null), playerCards: p.c.length });
    }
  }
  out.sort((a, b) => b.score - a.score || b.year - a.year || (a.title < b.title ? -1 : 1));
  const seen = new Set();
  const cards = out.filter(c => { const k = c.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  return { cards, needPar: [...needPar].sort((a, b) => b[1] - a[1]).map(x => x[0]), needScore: needPar };
}

// Products and sets for what is typed, when the words name no player:
// "2020 prizm" -> 2020 Panini Prizm, "topps chrome" -> each year of it,
// "prizm color blast" -> that insert. Every word must be in the name.
const _csSetWords = new WeakMap();
function _csProducts(dict, query, opts = {}) {
  const words = query.words;
  if (!words.length || !words.some(w => /^[a-z]{3,}/.test(w))) return [];
  const sports = opts.sports ? new Set(opts.sports) : null;
  const last = words.length - 1;
  const sizes = dict._sizes || (dict._sizes = (() => { const n = new Array(dict.products.length).fill(0); for (const st of dict.sets) n[st[0]]++; return n; })());
  const out = [];
  for (const st of dict.sets) {
    const [pi, setName] = st;
    const prod = dict.products[pi]; if (!prod) continue;
    const [year, prodName, sport] = prod;
    if (sports && !sports.has(sport)) continue;
    let toks = _csSetWords.get(st);
    if (!toks) {
      toks = { prod: [String(year), String(year % 100).padStart(2, '0'), ..._csWords(prodName)], set: _csWords(setName) };
      _csSetWords.set(st, toks);
    }
    const all = toks.prod.concat(toks.set);
    const ok = words.every((w, i) => all.some(t => t === w || (i === last || w.length >= 3) && t.startsWith(w)));
    if (!ok) continue;
    // The product itself unless a word is only in the set's name.
    const needsSet = words.some((w, i) => !toks.prod.some(t => t === w || (i === last || w.length >= 3) && t.startsWith(w)));
    if (needsSet && !setName) continue;
    if (!needsSet && setName) continue;
    const exact = words.filter(w => all.includes(w)).length;
    const extra = toks.prod.slice(2).filter(t => !CS_BRAND.has(t) && !words.some(w => t.startsWith(w))).length;
    // The product itself before one of its sets: "2020 prizm" is 2020 Panini
    // Prizm, not a Select insert called "Black Prizm".
    let score = 2 * exact + Math.log2(1 + sizes[pi]) + (needsSet ? 0 : 6) - 1.5 * extra;
    if (words.includes(String(year)) || words.includes(String(year % 100).padStart(2, '0'))) score += 3;
    score += (year - 1900) / 60;   // the newer of two equal matches
    out.push({ title: [String(year), prodName, setName].filter(Boolean).join(' '), score, sport, year, set: !!setName });
  }
  out.sort((a, b) => b.score - a.score);
  const seen = new Set();
  return out.filter(x => { const k = x.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

// Fetching, each file once per visit.
const _csFiles = new Map();
function _csGet(path) {
  if (!_csFiles.has(path)) {
    _csFiles.set(path, fetch(CS_BASE + path).then(r => (r.ok ? r.json() : null)).catch(() => null)
      .then(j => { if (!j) _csFiles.delete(path); return j; }));
  }
  return _csFiles.get(path);
}
const _csDict = () => _csGet('sets.json');

// The checklist suggestions for what is typed, ranked with what actually sells:
// { players, cards, products }.
async function _csSuggest(q, seq) {
  const none = { players: [], cards: [], products: [] };
  const query = _csQuery(q);
  if (!query.words.some(w => /^[a-z]{2,}/.test(w))) return none;
  const dict = await _csDict();
  if (!dict || seq !== _ssSeq) return none;
  let sports = null;
  try { sports = sportsPrefs().enabled; } catch (_) { /* every sport */ }
  const keys = [...new Set(query.words.map(w => _csShardKey(w, dict.split)).filter(Boolean))].slice(0, 3);
  const shards = (await Promise.all(keys.map(k => _csGet(k + '.json')))).filter(Boolean);
  if (seq !== _ssSeq) return none;
  const sold = new Map();
  const pars = new Map();
  const run = () => {
    const all = [];
    const need = new Map();
    for (const sh of shards) {
      const r = _csMatch(dict, sh, query, { sports, pars, sold });
      all.push(...r.cards);
      r.needScore.forEach((v, n) => need.set(n, Math.max(need.get(n) || 0, v)));
    }
    all.sort((a, b) => b.score - a.score || b.year - a.year);
    return { all, need: [...need].sort((a, b) => b[1] - a[1]).map(x => x[0]) };
  };
  let r = run();
  // Rank by what sells: the sold data's busiest cards for the players in play.
  const names = [...new Set(r.all.slice(0, 12).map(c => c.player))].slice(0, 2);
  if (names.length) {
    const lists = await Promise.all(names.map(n => _ssPlayerCards(n)));
    if (seq !== _ssSeq) return none;
    lists.forEach((list, i) => (list || []).forEach(c => {
      const m = String(c.query || '').match(/^(\d{4})\b.*#(\S+)$/);
      if (m) sold.set(m[1] + '|' + _csFold(m[2]) + '|' + _csFold(names[i]), c.sales || 0);
    }));
    if (sold.size) r = run();
  }
  if (r.need.length && r.all.length < 6) {
    const got = await Promise.all(r.need.slice(0, 4).map(n => _csGet('p/' + n + '.json')));
    if (seq !== _ssSeq) return none;
    r.need.slice(0, 4).forEach((n, i) => { if (got[i]) pars.set(n, got[i]); });
    r = run();
  }
  return _csCompose(r.all, _csProducts(dict, query, { sports }));
}

// What the list shows, from the ranked matches. Pure, so it can be tested.
//  - A query that is only a name ("patrick", "lebron jam") offers the players
//    it could be, most cards first, before any card.
//  - No player holds more than four of the card rows while another is in play.
//  - Products and sets come first when nothing names a player ("2020 prizm").
function _csCompose(all, products) {
  // A star is filed under their first name as well as their surname, so two
  // shards can both hold their cards.
  const once = new Set();
  all = all.filter(c => { const k = c.title.toLowerCase(); if (once.has(k)) return false; once.add(k); return true; });
  const players = [];
  const best = new Map();
  for (const c of all) {
    if (!c.nameOnly) continue;
    const k = c.player + '|' + c.sport;
    const cur = best.get(k);
    if (!cur || c.nameScore > cur.nameScore) best.set(k, { name: c.player, sport: c.sport, cards: c.playerCards, nameScore: c.nameScore });
  }
  const top = Math.max(0, ...[...best.values()].map(p => p.nameScore));
  const most = Math.max(0, ...[...best.values()].map(p => p.cards));
  // Players the words name as well as the best one does, most cards first.
  // A handful of cards next to a star's thousands is a crossover set filing
  // the star under another sport, or a namesake nobody is looking for.
  players.push(...[...best.values()].filter(p => p.nameScore >= top - 1 && p.cards >= Math.max(3, most / 50))
    .sort((a, b) => b.nameScore - a.nameScore || b.cards - a.cards).slice(0, 3));
  const per = new Map();
  const many = new Set(all.slice(0, 20).map(c => c.player)).size > 1;
  const cards = [];
  for (const c of all) {
    const n = per.get(c.player) || 0;
    if (many && n >= 4) continue;
    per.set(c.player, n + 1);
    cards.push(c);
    if (cards.length >= 8) break;
  }
  return { players, cards, products: all.length ? (products || []).slice(0, 2) : (products || []).slice(0, 6) };
}

async function _ssUpdate() {
  if (!searchSuggest) return;
  const q = input.value.trim().toLowerCase().replace(/\s+/g, ' ');
  const seq = ++_ssSeq;
  const items = [];
  getRecentSearches()
    .filter(r => !q || (r.toLowerCase().includes(q) && r.toLowerCase() !== q))
    .slice(0, q ? 3 : 6)
    .forEach(r => items.push({ text: r, sub: 'recent', kind: 'recent' }));

  // The checklists answer from files, the sold roster from the network: the
  // two run side by side so neither waits on the other.
  const checklist = q.length >= 2 ? _csSuggest(q, seq) : Promise.resolve(null);
  const rosterP = q.length >= 2 ? _mkRoster() : Promise.resolve(null);

  const roster = await rosterP;
  if (seq !== _ssSeq) return;
  if (roster) {
    const whole = _ssWholePlayer(roster, q);
    if (whole) {
      const words = q.slice(whole.player.length).trim().split(' ').filter(Boolean);
      if (!words.length) items.push({ text: whole.player, sub: 'all cards', kind: 'search' });
      const cards = await _ssPlayerCards(whole.player);
      if (seq !== _ssSeq) return;
      cards.filter(c => words.every(w => c.query.toLowerCase().includes(w)))
        .slice(0, 4)
        .forEach(c => items.push({ text: c.query, sub: `${(c.sales || 0).toLocaleString('en-US')} sold`, kind: 'card' }));
    }
  }
  // Every card, player and product the checklists know, from what is typed.
  const cs = await checklist;
  if (seq !== _ssSeq) return;
  if (cs) {
    const sportNote = (s) => (s && s !== 'football' ? ' · ' + s : '');
    if (!cs.cards.length || !cs.players.length) {
      cs.products.forEach(p => items.push({ text: p.title, sub: (p.set ? 'set' : 'checklist') + sportNote(p.sport), kind: 'product' }));
    }
    cs.players.forEach(p => items.push({ text: p.name, sub: `${p.cards.toLocaleString('en-US')} cards${sportNote(p.sport)}`, kind: 'player' }));
    cs.cards.forEach(c => items.push({ text: c.title, sub: c.rookie ? 'RC' : c.pr ? '/' + c.pr : c.sales ? `${c.sales.toLocaleString('en-US')} sold` : '', kind: 'card' }));
    if (cs.cards.length && cs.players.length) {
      cs.products.forEach(p => items.push({ text: p.title, sub: (p.set ? 'set' : 'checklist') + sportNote(p.sport), kind: 'product' }));
    }
  }
  // The sold roster's names only when the checklists named nobody.
  if (roster && q.length >= 2 && !items.some(it => it.kind === 'card' || it.kind === 'player') && !_ssWholePlayer(roster, q)) {
    _mkFilterRoster(roster, q).slice(0, 6)
      .forEach(p => items.push({ text: p.player, sub: `${(p.sales || 0).toLocaleString('en-US')} sold`, kind: 'player' }));
  }
  if (seq !== _ssSeq) return;
  // Never offer exactly what is already in the box.
  _ssItems = items.filter((it) => it.kind === 'player' || it.kind === 'search' || it.text.toLowerCase() !== q)
    .filter((it, i, all) => all.findIndex(o => o.text.toLowerCase() === it.text.toLowerCase()) === i)
    .slice(0, 10);
  _ssActive = -1;
  _ssRender();
}

function _ssPick(i) {
  const it = _ssItems[i];
  if (!it) return;
  if (it.kind === 'player' || it.kind === 'product') {
    // A player opens their cards rather than searching every card of theirs;
    // a product waits for the player ("2020 Panini Prizm " then "herbert").
    input.value = it.text + ' ';
    input.focus();
    _ssUpdate();
    return;
  }
  input.value = it.text;
  _ssHide();
  if (form.requestSubmit) form.requestSubmit();
  else form.dispatchEvent(new Event('submit', { cancelable: true }));
}

if (searchSuggest) {
  input.addEventListener('input', () => {
    clearTimeout(_ssTimer);
    // No wait once the roster is here: filtering it costs nothing.
    if (typeof _mkRosterReady !== 'undefined' && _mkRosterReady) _ssUpdate();
    else _ssTimer = setTimeout(_ssUpdate, 150);
  });
  input.addEventListener('focus', () => { _csDict(); _ssUpdate(); });
  input.addEventListener('blur', () => setTimeout(_ssHide, 120));
  input.addEventListener('keydown', (e) => {
    if (searchSuggest.classList.contains('hidden') || !_ssItems.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = _ssItems.length;
      _ssActive = e.key === 'ArrowDown' ? (_ssActive + 1) % n : (_ssActive <= 0 ? n - 1 : _ssActive - 1);
      _ssRender();
    } else if (e.key === 'Enter' && _ssActive >= 0) {
      e.preventDefault();
      _ssPick(_ssActive);
    } else if (e.key === 'Escape') {
      _ssHide();
    }
  });
  // Keep the box focused while a suggestion is pressed, so blur does not
  // close the list before the click lands.
  searchSuggest.addEventListener('mousedown', (e) => e.preventDefault());
  searchSuggest.addEventListener('click', (e) => {
    const b = e.target.closest('.search-suggest-item');
    if (b) _ssPick(Number(b.dataset.i));
  });
  form.addEventListener('submit', () => { clearTimeout(_ssTimer); _ssSeq++; _ssHide(); if (!_scanSearchPending) _hideScanSearchNote(); });
}

// Show recent on load
renderRecentSearches();

// ---- Market pulse (sold-sales snapshot under the search bar) ----
// Reads our own dataset via /api/sold-stats. Stays hidden unless there's real
// data behind it — an empty stats panel is worse than no stats panel.
const _mpLoaded = {}; // days -> payload, so switching back to a tab is instant

// The total-value card's decoration: a fanned stack of three trading cards,
// faint, behind the number. Ornament only; it draws no data.
const MP_HERO_ART = '<svg class="mp-hero-art" viewBox="0 0 160 120" aria-hidden="true" focusable="false">'
  + [[-14, 34], [0, 62], [14, 90]].map(([r, x]) =>
    `<g transform="rotate(${r} ${x} 60)"><rect x="${x - 22}" y="22" width="44" height="62" rx="5" fill="none" stroke="currentColor" stroke-width="2.2"/>`
    + `<rect x="${x - 16}" y="28" width="32" height="34" rx="2" fill="currentColor" opacity=".35"/>`
    + `<line x1="${x - 16}" y1="70" x2="${x + 12}" y2="70" stroke="currentColor" stroke-width="2"/>`
    + `<line x1="${x - 16}" y1="76" x2="${x + 4}" y2="76" stroke="currentColor" stroke-width="2"/></g>`).join('')
  + '</svg>';

// The headline number rolls up to its value, from wherever it last stood, so a
// period switch reads as the market moving. Off under reduced motion.
let _mpHeroShown = 0;
function _mpCountUp(el) {
  if (!el) return;
  const to = Number(el.dataset.count) || 0;
  const from = _mpHeroShown;
  _mpHeroShown = to;
  let reduce = false;
  try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) {}
  if (reduce || from === to || typeof requestAnimationFrame !== 'function') { el.textContent = _mpMoney(to); return; }
  const t0 = performance.now(), ms = 900;
  const step = (now) => {
    if (!el.isConnected) return;
    const k = Math.min(1, (now - t0) / ms);
    const eased = 1 - Math.pow(1 - k, 3);
    el.textContent = _mpMoney(from + (to - from) * eased);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function _mpMoney(n) {
  return '$' + Math.round(Number(n) || 0).toLocaleString('en-US');
}

// Section title -> the board it expands to. One place, so the strip and the
// leaderboard cannot drift apart about what a section is called.
const BOARD_OF = {
  'Most expensive': 'priciest',
  'Most sold': 'mostSold',
  'Biggest movers': 'cardMovers',
  'Players on the move': 'playerMovers',
  'Highest demand sets': 'topSets',
};

// A signed percentage, coloured by direction. Down is not an error state, so it
// gets its own class rather than reusing anything that reads as a failure.
function _mpChange(pct) {
  const n = Number(pct) || 0;
  const cls = n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
  return '<span class="mp-change ' + cls + '">' + (n > 0 ? '+' : '') + n.toFixed(1) + '%</span>';
}

// A failed or empty answer is tried again before the strip gives up: the
// boards are rebuilt after a deploy, and one unlucky request used to hide the
// whole strip until the page was reloaded.
const MP_RETRY_MS = [4000, 12000];
let _mpWanted = 30;
let _mpShownSports = null;   // the sports the strip was last loaded for

// The strip follows the sports switched on in settings, not the one picked on
// a page: search covers all of them, so its market does too. One sport shows
// its own boards; several are merged, so "most expensive" is the most expensive
// across them and "most sold" the most sold.
const _mpSports = () => sportsPrefs().enabled;
function _mpMerge(parts) {
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0];
  const all = (k) => parts.flatMap(p => p[k] || []);
  const priced = parts.reduce((n, p) => n + (Number(p.pricedSales) || 0), 0);
  const total = parts.reduce((n, p) => n + (Number(p.totalValue) || 0), 0);
  const fb = parts.find(p => p.sport === 'football') || {};
  return {
    ...fb, available: true, sports: parts.map(p => p.sport),
    pricedSales: priced, totalValue: total, avgPrice: priced ? total / priced : null,
    priciest: all('priciest').sort((a, b) => b.price - a.price).slice(0, 50),
    mostSold: all('mostSold').sort((a, b) => b.sales - a.sales).slice(0, 50),
    topSets: all('topSets').sort((a, b) => b.sales - a.sales).slice(0, 50),
    cardMovers: all('cardMovers').sort((a, b) => b.changePct - a.changePct).slice(0, 50),
    // The market index's players: football is the only sport with an index.
    playerMovers: fb.playerMovers || [],
  };
}
// Live eBay listings priced under what the card has been selling for
// (server.js _dealsBuild). Each tile goes to the listing through the eBay
// Partner Network link, like every other listing on the site.
let _mpDeals = null;
async function _mpLoadDeals(thumb, head, homeN) {
  const el = document.getElementById('mp-deals');
  if (!el) return;
  try {
    if (!_mpDeals) _mpDeals = await (await fetch('/api/deals')).json();
  } catch (_) { _mpDeals = null; }
  const list = _mpDeals && _mpDeals.available ? (_mpDeals.deals || []) : [];
  if (!list.length || !document.body.contains(el)) { el.innerHTML = ''; return; }
  const n = Math.max(homeN, 6);
  el.innerHTML = '<div class="mp-section mp-deals">' +
    head('Deals right now', 'live on eBay, under recent sold prices', '', 0) +
    '<div class="mp-tiles">' + list.slice(0, n).map(d =>
      '<a class="mp-tile mp-deal" href="' + escHtml(epnUrl(d.itemUrl)) + '" target="_blank" rel="noopener sponsored">' +
      thumb(d.imageUrl, d.title) +
      '<span class="mp-tile-price">' + _mpMoney(d.price) + ' <span class="mp-deal-off">' + d.pctUnder + '% under</span></span>' +
      '<span class="mp-tile-name">' + escHtml(String(d.name || d.title).slice(0, 70)) + '</span>' +
      '<span class="mp-tile-meta">sells ~' + _mpMoney(d.market) + ' &middot; ' +
        (d.shipping == null ? '+ shipping' : d.shipping > 0 ? '+' + _mpMoney(d.shipping) + ' ship' : 'free shipping') + '</span>' +
      EBAY_TAG + '</a>').join('') + '</div>' +
    '<p class="mp-deals-note"><svg class="mp-deals-note-ico" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>' +
    '<span>Buy It Now listings priced at least 15% under what the same raw card sold for over the last 30 days. ' +
    'Prices change fast; check the photos and condition before you buy. Links go to eBay; we may earn a commission.</span></p></div>';
}

// A market-tile photo at eBay's 225px size (the tiles are ~120px wide). index.html's head preloads the
// first three with the same rule, so the browser reuses those downloads.
function _mpPhoto(u) { return String(u || '').replace(/\/s-l\d+\.(jpg|jpeg|png|webp)/i, '/s-l225.$1'); }
async function _mpFetch(period) {
  const sports = _mpSports();
  const key = period + ':' + sports.join(',');
  if (_mpLoaded[key]) return _mpLoaded[key];
  const one = async (sp) => {
    // The default boards (football, 30 days) were asked for by index.html's
    // head, before this script had even downloaded: used once, if they came.
    if (period === 30 && sp === 'football' && window.__mpEarly) {
      const early = window.__mpEarly; window.__mpEarly = null;
      const d = await early.catch(() => null);
      if (d && d.available) return { ...d, sport: sp };
    }
    try {
      const res = await fetch(`/api/sold-stats?days=${period}${sp === 'football' ? '' : '&sport=' + sp}`, { cache: 'no-store' });
      const d = await safeJson(res);
      return d && d.available ? { ...d, sport: sp } : null;
    } catch (_) { return null; }
  };
  // A sport with nothing yet is left out rather than failing the others.
  const data = _mpMerge((await Promise.all(sports.map(one))).filter(Boolean));
  if (data && data.available) _mpLoaded[key] = data;
  return data;
}
// Called by applySport(): a change to the sports switched on reloads the strip.
function _mpRefreshForSports() {
  if (_mpShownSports !== null && _mpShownSports !== _mpSports().join(',')) loadMarketPulse(_mpWanted);
}
function _mpTitle() {
  const sports = _mpSports();
  const el = document.querySelector('#market-pulse .mp-title');
  const text = sports.length === 1 ? `${SPORTS[sports[0]].label} card market` : 'Card market';
  if (el) el.textContent = sports.map(id => SPORTS[id].icon).join(' ') + ' ' + text;
  const wrap = document.getElementById('market-pulse');
  if (wrap) wrap.setAttribute('aria-label', `${text} stats`);
}
async function loadMarketPulse(days, attempt = 0) {
  const period = Number(days) || 30;
  if (!attempt) _mpWanted = period;
  else if (_mpWanted !== period) return; // another period was picked meanwhile
  const wrap = document.getElementById('market-pulse');
  const body = document.getElementById('mp-body');
  if (!wrap || !body) return;

  document.querySelectorAll('.mp-period').forEach(b => {
    const on = Number(b.dataset.days) === period;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });

  const sportsKey = _mpSports().join(',');
  _mpShownSports = sportsKey;
  _mpTitle();
  let data = _mpLoaded[period + ':' + sportsKey];
  if (!data) {
    body.innerHTML = '<div class="mp-loading"><span class="load-spinner sm"></span>Loading…</div>';
    data = await _mpFetch(period);
    if (_mpShownSports !== sportsKey) return;   // the sports changed meanwhile
  }

  if (!data || !data.available) {
    if (attempt < MP_RETRY_MS.length) {
      setTimeout(() => loadMarketPulse(period, attempt + 1), MP_RETRY_MS[attempt]);
      // Keep what is showing (another period's boards) rather than blanking.
      if (!wrap.classList.contains('hidden')) body.innerHTML = '<div class="mp-loading"><span class="load-spinner sm"></span>Loading…</div>';
      return;
    }
    wrap.classList.remove('mp-pending');
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden', 'mp-pending');

  const label = period === 365 ? 'the last year' : `the last ${period} days`;
  const parts = [];

  // Compact context line — the card grids are the point, this is background.
  parts.push(
    // Total value is the headline (owner, Oct 2026); the other two sit under it.
    '<div class="mp-figures">' +
    '<div class="mp-figure mp-figure-hero">' + MP_HERO_ART +
      '<span class="mp-figure-k">Total value <span class="mp-hero-period">' + (period === 365 ? 'Last year' : `Last ${period} days`) + '</span></span>' +
      '<span class="mp-figure-n" data-count="' + Math.round(Number(data.totalValue) || 0) + '">' + _mpMoney(data.totalValue) + '</span></div>' +
    '<div class="mp-figure"><span class="mp-figure-n">' + (data.pricedSales || 0).toLocaleString('en-US') + '</span><span class="mp-figure-k">sales tracked</span></div>' +
    '<div class="mp-figure"><span class="mp-figure-n">' + _mpMoney(data.avgPrice) + '</span><span class="mp-figure-k">average sale</span></div>' +
    '</div>');

  // Photo when we have one, the existing placeholder when we don't, so a card
  // with no image still occupies the same footprint and the grid stays even.
  // The first strip's photos are the largest thing on a phone's first screen
  // (PageSpeed's LCP): fetched at once and first, not lazily. The rest wait
  // until they scroll near. width/height give the box its shape before load.
  let eager = 3;
  // eBay's 225px copy, not the full-size photo: the tiles are ~120px wide,
  // and full-size photos were ~380 KB of the phone's first screen.
  const thumb = (url, alt, sale) => url
    ? '<img class="mp-tile-img" src="' + escHtml(_mpPhoto(url)) + '" alt="' + escHtml(alt) + '" width="120" height="160" '
      + (eager-- > 0 ? 'fetchpriority="high"' : 'loading="lazy"') + ' />'
    : _needPhotoImg('mp-tile-img', alt, sale, 'width="120" height="160"')
      || '<div class="mp-tile-img mp-tile-noimg"><span>&#127183;</span></div>';

  // The strip shows three; the payload holds fifty. Every section head carries
  // the way through to the rest rather than making the strip the whole story.
  const HOME_N = 3;
  const head = (title, sub, board, total) =>
    '<div class="mp-section-head"><span class="mp-section-title">' + escHtml(title) + '</span>' +
    '<span class="mp-section-sub">' + escHtml(sub) + '</span>' +
    (total > HOME_N
      ? '<button class="mp-seeall" data-board="' + escHtml(board) + '">See all ' + total + ' &rarr;</button>'
      : '') +
    '</div>';

  const section = (cls) => (title, sub, board, list, render) => (list && list.length)
    ? '<div class="mp-section">' + head(title, sub, board, list.length) +
      '<div class="' + cls + '">' + list.slice(0, HOME_N).map(render).join('') + '</div></div>'
    : '';
  const tilesFor = section('mp-tiles');
  const rowsFor = section('mp-rows');
  // Kept in the original argument order the two existing calls use.
  const tiles = (title, sub, list, render) =>
    tilesFor(title, sub, title === 'Most sold' ? 'mostSold' : 'priciest', list, render);
  const rows = (title, sub, list, render) =>
    rowsFor(title, sub, BOARD_OF[title], list, render);

  // Deals right now came off the front page (owner, Oct 2026: it made the
  // panel feel cluttered). /api/deals and _mpLoadDeals stay, unused, so it can
  // come back; nothing builds deals while nothing asks.

  parts.push(tiles('Most expensive', label, data.priciest, (r) =>
    '<a class="mp-tile" href="' + escHtml(epnUrl(r.itemUrl)) + '" target="_blank" rel="noopener">' +
    thumb(r.imageUrl, r.title, r) +
    '<span class="mp-tile-price">' + _mpMoney(r.price) + '</span>' +
    '<span class="mp-tile-name">' + escHtml(String(r.title).slice(0, 70)) + '</span>' +
    (r.grade ? '<span class="mp-tile-meta">' + escHtml(r.grade) + '</span>' : '') +
    EBAY_TAG + '</a>'));

  parts.push(tiles('Most sold', label, data.mostSold, (r) =>
    '<button class="mp-tile" data-query="' + escHtml(r.query) + '">' +
    thumb(r.imageUrl, r.name, r) +
    '<span class="mp-tile-price">' + r.sales.toLocaleString('en-US') + ' sold</span>' +
    '<span class="mp-tile-name">' + escHtml(String(r.name).slice(0, 70)) + '</span>' +
    '<span class="mp-tile-meta">' + _mpMoney(r.avgPrice) + ' avg &middot; ' + _mpMoney(r.topPrice) + ' high</span>' +
    '</button>'));

  // Cards and players that moved. Rows rather than photo tiles: the number is
  // the point here, and five sections of identical tiles would read as one
  // undifferentiated wall.
  parts.push(rows('Biggest movers', 'base cards, raw only', data.cardMovers, (r) =>
    '<button class="mp-row" data-query="' + escHtml(r.query) + '">' +
    '<span class="mp-row-name">' + escHtml(String(r.name).slice(0, 60)) + '</span>' +
    '<span class="mp-row-meta">' + _mpMoney(r.older) + ' &rarr; ' + _mpMoney(r.recent) + '</span>' +
    _mpChange(r.changePct) + '</button>'));

  const pmDays = data.playerMovesBasis && data.playerMovesBasis.days;
  parts.push(rows('Players on the move',
    pmDays && pmDays !== period ? `market index, last ${pmDays} days` : 'from the market index',
    data.playerMovers, (r) =>
    '<button class="mp-row" data-query="' + escHtml(r.query) + '">' +
    '<span class="mp-row-name">' + escHtml(r.player) + '</span>' +
    '<span class="mp-row-meta">' + Number(r.resales || 0).toLocaleString('en-US') + ' resales</span>' +
    _mpChange(r.changePct) + '</button>'));

  parts.push(rows('Highest demand sets', 'by cards sold', data.topSets, (r) =>
    '<button class="mp-row" data-query="' + escHtml(r.query) + '">' +
    '<span class="mp-row-name">' + escHtml(r.name) + '</span>' +
    '<span class="mp-row-meta">' + _mpMoney(r.avgPrice) + ' avg</span>' +
    '<span class="mp-row-n">' + r.sales.toLocaleString('en-US') + ' sold</span>' +
    '</button>'));

  body.innerHTML = parts.join('');
  _mpCountUp(body.querySelector('.mp-figure-hero .mp-figure-n'));

  // Tiles and rows run that search — the panel is a way in, not a dead end.
  body.querySelectorAll('[data-query]').forEach(btn => {
    btn.addEventListener('click', () => {
      const q = btn.dataset.query;
      if (!q) return;
      input.value = q;
      addRecentSearch(q);
      fetchDirectSearch(q);
    });
  });

  body.querySelectorAll('.mp-seeall').forEach(btn => {
    btn.addEventListener('click', (e) => {
      // The button sits inside the section head, not inside a tile, but stop
      // the event anyway so a future layout change cannot turn "see all" into
      // "run a search".
      e.stopPropagation();
      _statsBoard = btn.dataset.board;
      _statsDays = period;
      switchView('stats');
    });
  });
}

// ---- Leaderboards (/stats) ----
// Same payload as the home strip, sliced at fifty instead of three. Nothing is
// fetched twice: loadMarketPulse caches by period and this reads that cache.
const STATS_BOARDS = [
  ['mostSold', 'Most sold'],
  ['cardMovers', 'Biggest movers'],
  ['playerMovers', 'Players on the move'],
  ['topSets', 'Highest demand sets'],
  ['priciest', 'Most expensive'],
];
let _statsBoard = 'mostSold';
let _statsDays = 30;

// eBay serves one photo at many sizes, the size encoded as s-l<N> in the path.
// Rows are 34px wide, so asking for the 1600px original the sales table happens
// to hold would pull roughly 200KB per row to paint a thumbnail — 50 of those
// on a phone. 140 covers a 2x display with room to spare.
function _statsThumbUrl(url) {
  const u = String(url || '');
  if (!u) return '';
  return u.replace(/\/s-l\d+\.(jpg|jpeg|png|webp)/i, '/s-l140.$1');
}

// The photo, or the space where one would be.
//
// eBay purges images for long-ended listings, which is the entire reason the
// R2 archive exists — and on the 1y board most of these sales are old enough
// that some photos are already gone. So the <img> sits inside a span that
// carries the placeholder, and onerror hides only the image: a dead photo
// leaves the card glyph and the row keeps its shape, rather than showing a
// browser's broken-image icon fifty times.
function _statsThumb(url, alt, sale) {
  const u = _statsThumbUrl(url);
  return '<span class="st-thumb"' + _itemAttr(sale) + '>' + (u
    ? '<img class="st-img" src="' + escHtml(u) + '" alt="' + escHtml(alt || '') +
      '" loading="lazy" onerror="this.style.display=\'none\'" />'
    : (_needPhotoImg('st-img', alt, sale, '') || '')) + '</span>';
}

// Which boards have a photo to show at all. topSets is deliberately absent:
// its rows are whole sets, and one card's photo would stand in for a thousand.
// So is playerMovers: a player's move is their whole basket, not one card.
const _STATS_WITH_PHOTOS = { priciest: 1, mostSold: 1, cardMovers: 1 };

function _statsRow(board, r, i) {
  const rank = '<span class="st-rank">' + (i + 1) + '</span>';
  const q = r.query ? ' data-query="' + escHtml(r.query) + '"' : '';
  const photo = _STATS_WITH_PHOTOS[board]
    ? _statsThumb(r.imageUrl, r.name || r.title, r)
    : '';
  const cls = photo ? 'st-row st-row-img' : 'st-row';
  const open = '<button class="' + cls + '"' + q + '>' + rank + photo;

  if (board === 'priciest') {
    return '<a class="' + cls + '" href="' + escHtml(epnUrl(r.itemUrl)) + '" target="_blank" rel="noopener">' + rank + photo +
      '<span class="st-name">' + escHtml(String(r.title).slice(0, 90)) + EBAY_TAG + '</span>' +
      '<span class="st-meta">' + escHtml(r.grade || 'raw') + '</span>' +
      '<span class="st-n">' + _mpMoney(r.price) + '</span></a>';
  }
  if (board === 'mostSold') {
    return open +
      '<span class="st-name">' + escHtml(String(r.name).slice(0, 90)) + '</span>' +
      '<span class="st-meta">' + _mpMoney(r.avgPrice) + ' avg &middot; ' + _mpMoney(r.topPrice) + ' high</span>' +
      '<span class="st-n">' + r.sales.toLocaleString('en-US') + ' sold</span></button>';
  }
  if (board === 'cardMovers') {
    return open +
      '<span class="st-name">' + escHtml(String(r.name).slice(0, 90)) + '</span>' +
      '<span class="st-meta">' + _mpMoney(r.older) + ' &rarr; ' + _mpMoney(r.recent) +
      ' &middot; ' + r.sales + ' sales</span>' + _mpChange(r.changePct) + '</button>';
  }
  if (board === 'playerMovers') {
    return open +
      '<span class="st-name">' + escHtml(r.player) + '</span>' +
      '<span class="st-meta">' + Number(r.resales || 0).toLocaleString('en-US') + ' resales</span>' +
      _mpChange(r.changePct) + '</button>';
  }
  return open +
    '<span class="st-name">' + escHtml(r.name) + '</span>' +
    '<span class="st-meta">' + _mpMoney(r.avgPrice) + ' avg &middot; ' + r.players.toLocaleString('en-US') + ' players</span>' +
    '<span class="st-n">' + r.sales.toLocaleString('en-US') + ' sold</span></button>';
}

async function initStatsView() {
  const boardsEl = document.getElementById('stats-boards');
  const periodsEl = document.getElementById('stats-periods');
  const bodyEl = document.getElementById('stats-body');
  const basisEl = document.getElementById('stats-basis');
  if (!boardsEl || !bodyEl) return;

  boardsEl.innerHTML = STATS_BOARDS.map(([id, label]) =>
    '<button class="st-tab' + (id === _statsBoard ? ' active' : '') + '" data-board="' + id + '" role="tab"' +
    ' aria-selected="' + (id === _statsBoard) + '">' + escHtml(label) + '</button>').join('');
  periodsEl.innerHTML = [7, 30, 90, 365].map(d =>
    '<button class="st-period' + (d === _statsDays ? ' active' : '') + '" data-days="' + d + '">' +
    (d === 365 ? '1y' : d + 'd') + '</button>').join('');

  bodyEl.innerHTML = '<div class="mp-loading">Loading…</div>';
  const subEl = document.getElementById('stats-sub');
  if (subEl) {
    const names = _mpSports().map(id => SPORTS[id].label.toLowerCase());
    subEl.textContent = `The top 50 of each, from the eBay sales we track: ${names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] + ', together' : names[0] + ' only'}.`;
  }
  const data = await _mpFetch(_statsDays);

  const list = (data && data[_statsBoard]) || [];
  if (!list.length) {
    bodyEl.innerHTML = '<p class="stats-empty">Nothing to show for this period yet.</p>';
  } else {
    bodyEl.innerHTML = '<div class="st-rows">' + list.map((r, i) => _statsRow(_statsBoard, r, i)).join('') + '</div>';
  }

  // Say what a board measured, so a filtered ranking is not read as the whole
  // market. Only the mover boards are filtered, so only they carry the note.
  const b = data && data.moversBasis;
  const pb = data && data.playerMovesBasis;
  if (basisEl) {
    let note = '';
    if (_statsBoard === 'cardMovers' && b) {
      note = (b.endFrom
          ? `Raw (ungraded) sales only: each card's first ${b.endDays} days of the period (before ${b.startBefore}) `
            + `against its last ${b.endDays} (from ${b.endFrom}). A card needs ${b.minSalesPerHalf}+ sales `
          : `Raw (ungraded) sales only, split at ${b.splitDate}. A card needs ${b.minSalesPerHalf}+ sales `)
        + `on each side and an average above $${b.minPrice} to qualify. `
        + `${b.cardsConsidered.toLocaleString('en-US')} cards cleared that bar.`;
    } else if (_statsBoard === 'playerMovers' && pb) {
      note = (pb.days && pb.days !== _statsDays
          ? `The market doesn't have ${_statsDays === 365 ? 'a year' : _statsDays + ' days'} of history yet, `
            + `so this is the last ${pb.days} days. ` : '')
        + `The market index's own players, each moved the way the market is: resales of their `
        + `base cards (raw, and each grade on its own), compared card against itself. A player needs ${pb.minResales}+ resales `
        + `to be ranked; ${Number(pb.playersConsidered).toLocaleString('en-US')} of the market's `
        + `${Number(pb.playersInMarket).toLocaleString('en-US')} players did.`;
    }
    basisEl.textContent = note;
    basisEl.classList.toggle('hidden', !basisEl.textContent);
  }

  bodyEl.querySelectorAll('[data-query]').forEach(el => {
    el.addEventListener('click', () => {
      const q = el.dataset.query;
      if (!q) return;
      switchView('search');
      input.value = q;
      addRecentSearch(q);
      fetchDirectSearch(q);
    });
  });
  boardsEl.querySelectorAll('.st-tab').forEach(t =>
    t.addEventListener('click', () => { _statsBoard = t.dataset.board; initStatsView(); }));
  periodsEl.querySelectorAll('.st-period').forEach(t =>
    t.addEventListener('click', () => { _statsDays = Number(t.dataset.days); initStatsView(); }));
}

document.querySelectorAll('.mp-period').forEach(btn => {
  btn.addEventListener('click', () => loadMarketPulse(btn.dataset.days));
});
// After the rest of the script has run: the strip reads the sports settings,
// which are defined further down.
setTimeout(() => loadMarketPulse(30), 0);

// Live now (owner, Nov 2026): partner streamers who are live right now, under
// the market boards. They're live while their overlay is open in OBS or for 4
// hours after tapping "I'm live" in My Account. Nothing shows when nobody is.
async function loadLiveNow() {
  const box = document.getElementById('live-now');
  if (!box) return;
  let d;
  try { const r = await fetch('/api/partners/live-now'); if (!r.ok) return; d = await r.json(); } catch (_) { return; }
  const live = ((d && d.partners) || []).filter(p => p.live).slice(0, 8);
  // Featured creators (partner leaderboard, top 3 this month), shown with the
  // live streams or on their own when nobody is live.
  const live2 = new Set(live.map(p => p.code));
  const top = ((d && d.top) || []).filter(p => p.url && !live2.has(p.code));
  if (!live.length && !top.length) { box.hidden = true; box.innerHTML = ''; return; }
  const liveHtml = live.length ? `<div class="live-now-head"><span class="live-dot" aria-hidden="true"></span>Live now<span class="live-now-sub">Card streams from our partners</span></div>
    <div class="live-now-list">${live.map(p => `<a class="live-now-item" href="${escHtml(p.url)}" target="_blank" rel="noopener" onclick="if (typeof gtag === 'function') gtag('event', 'live_now_click', { partner: ${escHtml(JSON.stringify(p.code || ''))} })">
      <span class="live-now-name">${escHtml(p.name)}</span><span class="live-now-plat">${escHtml(p.platformName || 'Live')}</span><span class="live-now-go">Watch &rsaquo;</span></a>`).join('')}</div>` : '';
  const topHtml = top.length ? `<div class="live-now-head${live.length ? ' live-now-head--more' : ''}">&#11088; Featured creators<span class="live-now-sub">Top partners this month &middot; <a href="/partners">become one</a></span></div>
    <div class="live-now-list">${top.map(p => `<a class="live-now-item" href="${escHtml(p.url)}" target="_blank" rel="noopener" onclick="if (typeof gtag === 'function') gtag('event', 'featured_creator_click', { partner: ${escHtml(JSON.stringify(p.code || ''))} })">
      <span class="live-now-name">${escHtml(p.name)}</span>${p.platformName ? `<span class="live-now-plat">${escHtml(p.platformName)}</span>` : ''}<span class="live-now-go">Visit &rsaquo;</span></a>`).join('')}</div>` : '';
  box.innerHTML = liveHtml + topHtml;
  box.hidden = false;
}
setTimeout(loadLiveNow, 1200);
setInterval(() => { if (!document.hidden) loadLiveNow(); }, 2 * 60 * 1000);

// ---- Mode Tabs ----
function updatePriceFilterVisibility() {
  const wrap = document.getElementById('price-filter');
  if (!wrap) return;
  wrap.classList.toggle('hidden', currentMode !== 'forsale');
}

document.querySelectorAll('.mode-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    const newMode = tab.dataset.mode;
    if (newMode === currentMode) return;
    currentMode = newMode;
    document.querySelectorAll('.mode-tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    cachedVariants = null; // clear cached variants since mode changed
    updatePriceFilterVisibility();
    // Re-run current search if there's an active query
    const query = input.value.trim();
    if (query) fetchDirectSearch(query);
  });
});

// Initial visibility + clear button wiring
updatePriceFilterVisibility();
document.getElementById('price-filter-clear')?.addEventListener('click', () => {
  document.getElementById('min-price').value = '';
  document.getElementById('max-price').value = '';
  const query = input.value.trim();
  if (query && currentMode === 'forsale') fetchDirectSearch(query);
});
// Re-run search on Enter in the price fields
['min-price', 'max-price'].forEach(id => {
  document.getElementById(id)?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const query = input.value.trim();
      if (query && currentMode === 'forsale') fetchDirectSearch(query);
    }
  });
});

// Reads current price filter values; returns { min, max } with non-finite
// values omitted. Used by every search call site so a user-set range
// propagates through variants → search → load-more.
function getPriceFilter() {
  const minRaw = document.getElementById('min-price')?.value;
  const maxRaw = document.getElementById('max-price')?.value;
  const out = {};
  const min = parseFloat(minRaw);
  const max = parseFloat(maxRaw);
  if (Number.isFinite(min) && min > 0) out.min = min;
  if (Number.isFinite(max) && max > 0) out.max = max;
  return out;
}

// ---- Sort Controls ----
document.querySelectorAll('.sort-btn').forEach(sortBtn => {
  sortBtn.addEventListener('click', () => {
    document.querySelectorAll('.sort-btn').forEach(b => b.classList.remove('active'));
    sortBtn.classList.add('active');
    applySortToResults(sortBtn.dataset.sort);
  });
});

function applySortToResults(sortType) {
  const base = getFilteredResults();
  if (!base.length) return;

  let sorted = [...base];
  switch (sortType) {
    case 'price-low':
      sorted.sort((a, b) => (parseFloat(a.price) || 0) - (parseFloat(b.price) || 0));
      break;
    case 'price-high':
      sorted.sort((a, b) => (parseFloat(b.price) || 0) - (parseFloat(a.price) || 0));
      break;
    case 'date':
      sorted.sort((a, b) => new Date(b.soldDate || 0) - new Date(a.soldDate || 0));
      break;
    case 'grade':
      // Best grade first, raw last; ties keep their original relative order.
      sorted.sort((a, b) => gradeSortRank(a) - gradeSortRank(b));
      break;
    default: // 'default' — keep original order
      sorted = [...base];
  }

  // Re-render cards only (keep stats bar)
  const statsBar = grid.querySelector('.stats-bar');
  grid.innerHTML = '';
  if (statsBar) grid.appendChild(statsBar);
  if (currentMode === 'sold' && sortType === 'default') {
    renderGradeGroups(grid, sorted);
  } else {
    sorted.forEach((item, i) => {
      const card = buildCard(item);
      card.style.animationDelay = _cardDelay(i);
      grid.appendChild(card);
    });
  }

  // For Sale keeps its "Load more" pager after a re-sort, so paging still works
  // once the user has changed the order. (Sorting used to wipe the button.)
  if (currentMode === 'forsale' && _forsalePaging && _forsalePaging.query) {
    if (_forsalePaging.hasMore) {
      addForsaleLoadMore(grid);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'load-more-wrap';
      wrap.innerHTML = '<span class="cl-listings-end">— end of listings —</span>';
      grid.appendChild(wrap);
    }
  }
}

// ---- Known sets/parallels for client-side detection ----
const CLIENT_KNOWN_SETS = ['Prizm', 'Select', 'Mosaic', 'Optic', 'Donruss', 'Bowman', 'Topps', 'Chronicles',
  'Contenders', 'Score', 'Immaculate', 'Spectra', 'Fleer', 'Hoops', 'Revolution', 'Absolute',
  'Certified', 'Playoff', 'National Treasures'];
const CLIENT_KNOWN_PARALLELS = ['Silver', 'Gold', 'Blue', 'Green', 'Red', 'Purple', 'Orange', 'Pink',
  'Holo', 'Shimmer', 'Hyper', 'Concourse', 'Rainbow', 'Scope', 'Disco', 'Neon', 'Wave', 'Camo',
  'Tie-Dye', 'Black', 'White', 'Aqua', 'Teal', 'Emerald', 'Ruby', 'Sapphire', 'Copper'];

// ---- Parse card details from title ----
const NOISE_WORDS = ['panini', 'psa', 'bgs', 'sgc', 'rc', 'rookie', 'card', 'football', 'nfl',
  'gem', 'mint', 'nm', 'mt', 'nm-mt', 'near', 'better', 'graded', 'raw', 'ungraded', 'auto', 'refractor'];

function parseCardTitle(title) {
  if (!title) return { player: '', set: '', parallel: '', cardNumber: '', year: '' };
  const lower = title.toLowerCase();

  // Year
  const yearMatch = title.match(/\b(201[5-9]|202[0-9])\b/);
  const year = yearMatch ? yearMatch[1] : '';

  // Set
  let set = '';
  for (const s of CLIENT_KNOWN_SETS) {
    if (lower.includes(s.toLowerCase())) { set = s; break; }
  }

  // Parallel (default to Base if set is known but no parallel detected)
  let parallel = '';
  for (const p of CLIENT_KNOWN_PARALLELS) {
    if (lower.includes(p.toLowerCase())) { parallel = p; break; }
  }
  if (!parallel && set) parallel = 'Base';

  // Card number (#123, /99, #/99, No. 123)
  const numMatch = title.match(/#\s*(\d+)|No\.?\s*(\d+)/i);
  const cardNumber = numMatch ? (numMatch[1] || numMatch[2]) : '';

  // Player name: remove known tokens from title to isolate the name
  let name = title;
  if (year) name = name.replace(new RegExp('\\b' + year + '\\b', 'g'), '');
  if (set) name = name.replace(new RegExp('\\b' + set + '\\b', 'gi'), '');
  if (parallel) name = name.replace(new RegExp('\\b' + parallel + '\\b', 'gi'), '');
  for (const w of NOISE_WORDS) {
    name = name.replace(new RegExp('\\b' + w + '\\b', 'gi'), '');
  }
  // Remove card numbers, grading scores, serial numbers like /99
  name = name.replace(/#\s*\d+/g, '');
  name = name.replace(/\/\s*\d+/g, '');
  name = name.replace(/\b\d+\.?\d*\b/g, '');
  // Remove special characters and dashes used as separators
  name = name.replace(/[-–—]/g, ' ');
  name = name.replace(/[#\/\\|:;,!]/g, ' ');
  // Collapse whitespace and take the first 2-3 capitalized words as the player name
  name = name.replace(/\s+/g, ' ').trim();
  const words = name.split(' ').filter(w => w.length > 1);
  // Take leading proper-case words (first letter uppercase) as the player name
  const nameWords = [];
  for (const w of words) {
    if (/^[A-Z]/.test(w) && nameWords.length < 3) {
      nameWords.push(w);
    } else if (nameWords.length > 0) {
      break;
    }
  }
  const player = nameWords.join(' ') || words.slice(0, 2).join(' ');

  return { player, set, parallel, cardNumber, year };
}

function buildShowingText(item) {
  const p = parseCardTitle(item.title);
  const parts = [];
  if (p.player) parts.push(p.player);
  if (p.year) parts.push(p.year);
  if (p.set) parts.push(p.set);
  if (p.parallel) parts.push(p.parallel);
  if (p.cardNumber) parts.push(`#${p.cardNumber}`);
  return parts.length > 0 ? `Showing ${parts.join(' ')}` : `Showing ${item.title}`;
}

function isDirectCardSearch(query) {
  const lower = query.toLowerCase();
  let matches = 0;
  if (/\b(201[5-9]|202[0-9])\b/.test(query)) matches++;
  if (CLIENT_KNOWN_SETS.some(s => lower.includes(s.toLowerCase()))) matches++;
  if (CLIENT_KNOWN_PARALLELS.some(p => lower.includes(p.toLowerCase()))) matches++;
  return matches >= 2;
}

// ---- Skeleton Loader ----
function showSkeleton() {
  skeletonGrid.innerHTML = '';
  for (let i = 0; i < 8; i++) {
    const skel = document.createElement('div');
    skel.className = 'skeleton-card';
    skel.innerHTML = `
      <div class="skeleton-image"></div>
      <div class="skeleton-body">
        <div class="skeleton-line medium"></div>
        <div class="skeleton-line short"></div>
        <div class="skeleton-line price"></div>
      </div>
    `;
    skeletonGrid.appendChild(skel);
  }
  skeletonGrid.classList.remove('hidden');
}

function hideSkeleton() {
  skeletonGrid.classList.add('hidden');
}

// ---- One search at a time ----
// The three searches (variants, direct, version) share the loader and the
// results grid. Without this, starting a search while another was in flight
// let the older one's `finally` hide the loader over a blank grid, and its
// results land over the newer ones; a For Sale fallback did the same to its
// own first attempt. Each search takes a number; only the latest may render
// or touch the loader, and starting one cancels the request before it.
let _searchSeq = 0;
let _searchCtl = null;
let _searchSlowTimers = [];
// How long a search may take before it is reported. Most answer in 0.5–3 s,
// but one queued behind the database's background work can take 15–20 s, and
// a try abandoned at 12 s and sent again started that wait over from zero:
// the second try was as slow as the first, and the search failed at 24 s
// when it would have answered at 18. So one try is given the whole budget,
// and only a dropped connection, which never reached the server, is re-sent.
const SEARCH_ATTEMPT_MS = 35000;

function _beginSearch() {
  const seq = ++_searchSeq;
  _diagMark('search');
  _showSportNote(null);
  if (_searchCtl) _searchCtl.abort();
  _searchCtl = new AbortController();
  _searchSlowTimers.forEach(clearTimeout);
  // A wait with no change on screen reads as frozen, so say it is still going.
  _searchSlowTimers = [
    setTimeout(() => { if (seq === _searchSeq) loadingText.textContent = 'Still searching, checking more sales…'; }, 4000),
    setTimeout(() => { if (seq === _searchSeq) loadingText.textContent = 'Taking longer than usual, hang tight…'; }, 9000),
    setTimeout(() => { if (seq === _searchSeq) loadingText.textContent = 'Almost there, the sales database is busy…'; }, 18000),
  ];
  return seq;
}

// True when a newer search has started since `seq`: that one owns the screen.
function _searchStale(seq) { return seq !== _searchSeq; }

function _endSearch(seq) {
  if (_searchStale(seq)) return;
  _diagMark('search-done');
  _searchSlowTimers.forEach(clearTimeout);
  _searchSlowTimers = [];
  setLoading(false);
  hideSkeleton();
}

// fetch for a search: cancelled when a newer search starts (throws with
// .superseded). A try that drops on a flaky connection is retried once; one
// still waiting at SEARCH_ATTEMPT_MS is reported, not sent again (see above).
async function _searchFetch(url, init, seq) {
  for (let attempt = 1; ; attempt++) {
    const ctl = new AbortController();
    const onCancel = () => ctl.abort();
    if (_searchCtl) _searchCtl.signal.addEventListener('abort', onCancel, { once: true });
    const timer = setTimeout(() => ctl.abort(), SEARCH_ATTEMPT_MS);
    try {
      return await fetch(url, { ...init, signal: ctl.signal });
    } catch (err) {
      if (_searchStale(seq)) { const e = new Error('superseded'); e.superseded = true; throw e; }
      if (err && err.name === 'AbortError') {
        throw new Error('The search is taking too long. Try again in a moment.');
      }
      if (attempt >= 2) throw new Error('Could not reach the server. Check your connection and try again.');
    } finally {
      clearTimeout(timer);
      if (_searchCtl) _searchCtl.signal.removeEventListener('abort', onCancel);
    }
  }
}

// Result cards fade in one after another, but only just: an uncapped stagger
// kept the 40th card invisible for two seconds after the results arrived.
function _cardDelay(i) {
  return `${Math.min(i, 10) * 0.03}s`;
}

// ---- Form submit ----
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const query = input.value.trim();
  if (!query) return;
  suggestionsSection.classList.add('hidden');
  if (aboutSection) aboutSection.classList.add('hidden');
  recentSection.classList.add('hidden');
  addRecentSearch(query);
  await fetchDirectSearch(query);
});

// ---- Suggestion chips ----
document.querySelectorAll('.chip').forEach(chip => {
  chip.addEventListener('click', () => {
    const query = chip.dataset.query;
    input.value = query;
    suggestionsSection.classList.add('hidden');
    if (aboutSection) aboutSection.classList.add('hidden');
    recentSection.classList.add('hidden');
    addRecentSearch(query);
    fetchDirectSearch(query);
  });
});

// ---- Back button ----
backBtn.addEventListener('click', goBackToVariants);

// ---- Fetch Variants (Stage 1) ----
// Spelling (owner, Oct 2026): the server searched a corrected spelling;
// the page carries on with it, puts it in the box, and offers the words as
// typed ("Search instead for …"), which searches with exact=1.
let _spellExactOnce = false;
function _spellApply(data, query, rerun) {
  const old = document.getElementById('spell-note');
  if (old) old.remove();
  if (!data || !data.spelling || !data.spelling.corrected) return query;
  const { original, corrected } = data.spelling;
  const box = document.getElementById('search-input');
  if (box) box.value = corrected;
  const note = document.createElement('div');
  note.id = 'spell-note';
  note.className = 'spell-note';
  note.innerHTML = `Showing results for <b>${escHtml(corrected)}</b>. <button type="button" class="spell-instead">Search instead for ${escHtml(original)}</button>`;
  note.querySelector('.spell-instead').addEventListener('click', () => {
    _spellExactOnce = true;
    if (box) box.value = original;
    rerun(original);
  });
  grid.parentNode.insertBefore(note, grid);
  return corrected;
}
async function fetchVariants(query) {
  currentSearchMode = 'variants';
  currentVariantQuery = query;
  cachedVariants = null;
  currentResults = [];

  // Reset UI
  variantsSection.classList.add('hidden');
  backBtn.classList.add('hidden');
  sortControls.classList.add('hidden');
  resetGradeFilter();
  resetParallelFilter();
  similarSection.classList.add('hidden');
  similarGrid.innerHTML = '';
  grid.innerHTML = '';
  meta.classList.add('hidden');
  errorMsg.classList.add('hidden');

  const seq = _beginSearch();
  loadingText.textContent = currentMode === 'sold' ? 'Finding sold card variants...' : 'Finding card variants...';
  setLoading(true);
  showSkeleton();

  try {
    const params = new URLSearchParams({ q: query, mode: currentMode });
    if (_spellExactOnce) { params.set('exact', '1'); _spellExactOnce = false; }
    if (currentMode === 'forsale') {
      const f = getPriceFilter();
      if (f.min != null) params.set('minPrice', String(f.min));
      if (f.max != null) params.set('maxPrice', String(f.max));
    }
    const token = getSessionToken();
    const response = await _searchFetch(`/api/variants?${params}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }, seq);
    const data = await safeJson(response);
    if (_searchStale(seq)) return;
    query = _spellApply(data, query, fetchVariants);

    if (response.status === 401) {
      if (data && (data.noKey || data.badKey)) {
        setLoading(false);
        hideSkeleton();
        errorMsg.classList.remove('hidden');
        errorMsg.innerHTML = `${escHtml(data.error || 'Sold price data is temporarily unavailable.')}`;
        return;
      }
      showLogin();
      return;
    }
    if (!response.ok) {
      const msg = data.detail ? `${data.error}: ${data.detail}` : (data.error || `Server error ${response.status}`);
      throw new Error(msg);
    }

    if (data.rateLimited || data.soldUnavailable) {
      variantsGrid.innerHTML = '';
      variantsTitle.innerHTML = '';
      const msg = document.createElement('div');
      msg.className = 'no-listings-box';
      msg.innerHTML = '<div class="no-listings-icon">&#9888;&#65039;</div><h3>Sold Search Temporarily Unavailable</h3><p>Sold price search is temporarily unavailable. In the meantime, use For Sale mode to search active listings.</p>';
      variantsGrid.appendChild(msg);
      variantsSection.classList.remove('hidden');
      return;
    }

    cachedVariants = data.variants || [];
    displayVariants(cachedVariants, query, data.mock, data.serial);

  } catch (err) {
    if (err.superseded || _searchStale(seq)) return;
    errorMsg.textContent = `Error: ${err.message}`;
    errorMsg.classList.remove('hidden');
  } finally {
    if (!_searchStale(seq)) {
      _endSearch(seq);
      loadingText.textContent = currentMode === 'sold' ? 'Searching eBay sold listings...' : 'Searching eBay listings...';
    }
  }
}

// ---- Site announcement banner ----
// One announcement at a time, defined here rather than fetched: it changes
// when we ship, not at runtime, and a fetch would mean a network round trip
// before the page can settle.
//
// Dismissal is keyed by BANNER.id, not a single flag, so shipping the next
// announcement shows it to everyone again instead of staying hidden for
// anyone who ever dismissed one.
const BANNER = {
  id: '2026-10-donruss-checklist',
  // What clicking it does: survey opens the beta survey (and the banner is not
  // shown to anyone who already answered it); productId deep-links a checklist,
  // staying in the SPA rather than reloading the page. The beta survey still
  // asks through its own banner after a few searches.
  survey: false,
  productId: '2026-donruss-football',
};

function bannerDismissed() {
  try { return localStorage.getItem('cardHuddleBannerDismissed') === BANNER.id; }
  catch { return false; }
}

function dismissSiteBanner() {
  try { localStorage.setItem('cardHuddleBannerDismissed', BANNER.id); } catch (_) {}
  const el = document.getElementById('site-banner');
  if (el) el.classList.add('hidden');
}

// Opens the announced checklist. Goes through switchView + loadProduct rather
// than an href so it doesn't reload the app to land two clicks away.
function openBannerTarget() {
  if (BANNER.survey) { openSurvey('announce'); return; }
  try {
    switchView('checklist');
    if (typeof loadProduct === 'function') loadProduct(BANNER.productId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    console.warn('[banner] could not open target:', err && err.message);
  }
}

function initSiteBanner() {
  const el = document.getElementById('site-banner');
  // index.html shows it before the first paint; this only hides it again
  // when the announcement is a survey the visitor already answered.
  if (!el || bannerDismissed()) { if (el) el.classList.add('hidden'); return; }
  if (BANNER.survey && _surveyState() === 'done') { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
}

// ---- Sold photos that eBay has since deleted ----
// eBay purges a listing's photos some months after it ends. The cron keeps a
// copy of every sold listing's photo in R2 before that happens, and when an
// eBay image on the page fails to load, this swaps in the copy (served by the
// Worker at /api/photo). One listener for every image on every view: error
// events do not bubble, but they do reach a capturing listener. Tried once
// per image, so a photo with no copy stays as it was rather than looping.
//
// RETIRED (owner, Oct 2026): we no longer keep copies of sellers' photos. An
// eBay image that no longer loads is swapped for a plain card placeholder
// instead, so the tile keeps its shape rather than showing a broken image.
const _PHOTO_GONE = 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 84"><rect width="60" height="84" rx="6" fill="#e5e7eb"/>'
  + '<rect x="12" y="14" width="36" height="44" rx="3" fill="#cbd5e1"/></svg>');

// A gone photo is replaced, best first, with (Oct 2026):
//   1. a newer sale of the same card whose eBay photo is still up,
//   2. a photo from a current eBay listing of the same card,
//   3. a drawn tile naming the card,
// found by /api/card-photo from the sale's item id. Every photo is eBay's own.
//
// A gone eBay photo usually does NOT fail to load: eBay answers 200 with an
// 80x80 grey square at whatever size was asked for. So load is watched as
// well as error, and an 80x80 eBay image counts as gone.
const _isEbayImg = (src) => /^https:\/\/([a-z0-9-]+\.)*ebayimg\.com\//i.test(String(src || ''));
function _ebayPhotoGone(img) {
  return img.naturalWidth === 80 && img.naturalHeight === 80;
}
// The sale an image belongs to: data-item on it or a parent, else the eBay
// item link the row already is.
// An eBay item id, or a Card API sale from another platform ("fanatics-…").
const _SALE_ID_RE = /^(\d{6,20}|[a-z]+-[A-Za-z0-9|_.:-]{1,120})$/;
function _photoItemId(img) {
  const tagged = img.closest('[data-item]');
  if (tagged && _SALE_ID_RE.test(tagged.dataset.item)) return tagged.dataset.item;
  const a = img.closest('a[href*="/itm/"]');
  const m = a && String(a.getAttribute('href')).match(/\/itm\/(?:[^/?#]*\/)?(\d{6,20})/);
  return m ? m[1] : null;
}
// ` data-item="…"` for a sale, from its id or its eBay link.
function _itemAttr(x) {
  const id = x && (x.itemId || (String(x.itemUrl || '').match(/\/itm\/(?:[^/?#]*\/)?(\d{6,20})/) || [])[1]);
  return id && _SALE_ID_RE.test(String(id)) ? ` data-item="${escHtml(String(id))}"` : '';
}

const _cardPhotoReq = new Map();   // item id -> Promise of /api/card-photo's answer
let _cardPhotoActive = 0;
const _cardPhotoWait = [];
function _cardPhoto(itemId) {
  if (_cardPhotoReq.has(itemId)) return _cardPhotoReq.get(itemId);
  // Four at a time: a board of old sales should not fire fifty at once.
  const p = new Promise((resolve) => {
    const run = () => {
      _cardPhotoActive++;
      fetch(`/api/card-photo?itemId=${encodeURIComponent(itemId)}`)
        .then(r => (r.ok ? r.json() : null)).catch(() => null)
        .then((d) => {
          resolve(d);
          _cardPhotoActive--;
          const next = _cardPhotoWait.shift();
          if (next) next();
        });
    };
    if (_cardPhotoActive < 4) run(); else _cardPhotoWait.push(run);
  });
  _cardPhotoReq.set(itemId, p);
  return p;
}

// The last resort: a card-shaped tile with the card's own details on it.
function _cardTileSvg(card) {
  const x = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const cut = (t, n) => { t = String(t || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
  const top = cut([card.year, card.set].filter(Boolean).join(' '), 20);
  const name = String(card.player || '').split(/\s+/);
  const last = name.length > 1 ? name.pop() : '';
  const l1 = cut(name.join(' '), 14), l2 = cut(last, 14);
  const num = card.number ? '#' + String(card.number).replace(/^#/, '') : '';
  const par = cut(card.parallel && !/^base$/i.test(card.parallel) ? card.parallel : '', 18);
  return 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 168">'
    + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1e293b"/><stop offset="1" stop-color="#334155"/></linearGradient></defs>'
    + '<rect width="120" height="168" rx="10" fill="url(#g)"/>'
    + '<rect x="7" y="7" width="106" height="154" rx="7" fill="none" stroke="#f59e0b" stroke-opacity=".55" stroke-width="1.5"/>'
    + '<text x="60" y="30" text-anchor="middle" font-family="system-ui,sans-serif" font-size="10" fill="#cbd5e1">' + x(top) + '</text>'
    + '<text x="60" y="76" text-anchor="middle" font-family="system-ui,sans-serif" font-size="14" font-weight="700" fill="#f8fafc">' + x(l1) + '</text>'
    + '<text x="60" y="94" text-anchor="middle" font-family="system-ui,sans-serif" font-size="14" font-weight="700" fill="#f8fafc">' + x(l2) + '</text>'
    + (par ? '<text x="60" y="118" text-anchor="middle" font-family="system-ui,sans-serif" font-size="10" fill="#fbbf24">' + x(par) + '</text>' : '')
    + (num ? '<text x="60" y="148" text-anchor="middle" font-family="system-ui,sans-serif" font-size="11" fill="#94a3b8">' + x(num) + '</text>' : '')
    + '</svg>');
}

// Show an image again that a row's own onerror hid.
function _photoReveal(img) {
  img.style.display = '';
  img.style.visibility = '';
  if (img.parentElement) img.parentElement.classList.remove('no-img');
}
// 'card': a sale that came with no photo (Fanatics Collect, Yahoo) borrows
// an eBay photo of the same card in the same grade at collection, marked by a
// '#same-card' on its address (scripts/collect-sold-cardapi.py).
const _PHOTO_SOURCE_LABEL = { sale: 'Photo from a later sale', listing: 'Photo from a current listing', card: 'Photo of the same card' };
function _photoLabel(img, source) {
  const text = _PHOTO_SOURCE_LABEL[source];
  if (!text) return;
  img.title = text + ' of this card';
  img.dataset.photoSource = source;
  const host = img.parentElement;
  // Only where there is room to read it; small thumbnails keep the tooltip.
  if (!host || img.getBoundingClientRect().width < 90 || host.querySelector(':scope > .photo-sub-tag')) return;
  host.classList.add('photo-sub-host');
  const tag = document.createElement('span');
  tag.className = 'photo-sub-tag';
  tag.textContent = source === 'sale' ? 'Later sale photo' : source === 'card' ? 'Same card photo' : 'Current listing photo';
  host.appendChild(tag);
}

function _photoGone(img) {
  const stage = img.dataset.photoFix;
  if (stage === 'tile' || stage === 'none') return;
  const id = _photoItemId(img);
  if (stage === 'swapped') {
    // The stand-in itself failed: the tile, if the card is known.
    const card = img._photoCard;
    img.dataset.photoFix = card ? 'tile' : 'none';
    img.src = card ? _cardTileSvg(card) : _PHOTO_GONE;
    return;
  }
  const size = (String(img.currentSrc || img.src).match(/\/s-l(\d+)\./) || [])[1];
  img.dataset.photoFix = 'pending';
  img.src = _PHOTO_GONE;
  if (!id) { img.dataset.photoFix = 'none'; return; }
  _cardPhoto(id).then((d) => {
    if (!img.isConnected) return;
    img._photoCard = (d && d.card) || null;
    if (d && d.photo && d.photo.url) {
      img.dataset.photoFix = 'swapped';
      img.src = size ? String(d.photo.url).replace(/\/s-l\d+\./, `/s-l${size}.`) : d.photo.url;
      _photoReveal(img);
      _photoLabel(img, d.photo.source);
    } else if (d && d.card && d.card.player) {
      img.dataset.photoFix = 'tile';
      img.src = _cardTileSvg(d.card);
      img.title = 'No photo of this card is up on eBay right now';
      _photoReveal(img);
    } else {
      img.dataset.photoFix = 'none';
    }
  });
}

document.addEventListener('error', (e) => {
  const img = e.target;
  if (!img || img.tagName !== 'IMG') return;
  if (img.dataset.photoFix === 'swapped' || _isEbayImg(img.currentSrc || img.src)) _photoGone(img);
}, true);
document.addEventListener('load', (e) => {
  const img = e.target;
  if (!img || img.tagName !== 'IMG' || !_isEbayImg(img.currentSrc || img.src)) return;
  if (_ebayPhotoGone(img)) { _photoGone(img); return; }
  if (!img.dataset.photoSource && /#same-card$/.test(img.getAttribute('src') || '')) _photoLabel(img, 'card');
}, true);

// A board sale that came with no photo (the Card API sends none for Fanatics
// Collect or Yahoo sales; owner, Nov 2026: the Most expensive board's top
// cards had none). Drawn as a waiting image tagged with the sale, then the
// same finder a vanished eBay photo uses fills it: a photo of the same card
// from another sale, else a current listing's, else a drawn card tile. Its
// answer is cached on the server, so each card is looked up once for everyone.
function _needPhotoImg(cls, alt, sale, extra) {
  const id = sale && sale.itemId;
  if (!id || !_SALE_ID_RE.test(String(id))) return '';
  return '<img class="' + cls + '" src="' + _PHOTO_GONE + '" alt="' + escHtml(alt || '') + '" ' + (extra || '')
    + ' data-item="' + escHtml(String(id)) + '" data-need-photo="1" />';
}
function _fillNeedPhotos(root) {
  (root || document).querySelectorAll('img[data-need-photo]').forEach((img) => {
    img.removeAttribute('data-need-photo');
    _photoGone(img);
  });
}
new MutationObserver((muts) => {
  for (const m of muts) {
    for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.matches && n.matches('img[data-need-photo]')) _fillNeedPhotos(n.parentNode);
      else if (n.querySelector && n.querySelector('img[data-need-photo]')) _fillNeedPhotos(n);
    }
  }
}).observe(document.documentElement, { childList: true, subtree: true });

// ---- Sports ----
// Football is the live sport; basketball and baseball are under testing: live
// listings work (the eBay card category covers every sport) and they have
// 2018-2026 checklists, but sold history is thin and the rainbow and market
// pages are football-only, and the page says so wherever it matters. A first visit asks which sports the person collects; Settings
// changes it; the switch above the search picks the one in use. Saved as
// { enabled: [...], active } and synced with the account.
//
// Declared with function/var, not const: the tour and the settings code call
// these before this part of the file has finished running.
var SPORTS_KEY = 'chSports';
var SPORTS = {
  football: { example: 'Patrick Mahomes', label: 'Football', icon: '\u{1F3C8}', testing: false,
    placeholder: 'e.g. Patrick Mahomes or 2020 Prizm Silver Mahomes', short: 'e.g. 2020 Prizm Mahomes',
    chips: [
      ['Patrick Mahomes 2017 Prizm Base', 'Mahomes Prizm Base'], ['Patrick Mahomes 2017 Prizm Silver', 'Mahomes Prizm Silver'],
      ['Joe Burrow 2020 Prizm Base', 'Burrow Prizm Base'], ['Justin Jefferson 2020 Prizm Silver PSA 10', 'Jefferson Prizm Silver PSA 10'],
      ['Josh Allen 2018 Prizm Base', 'Allen Prizm Base'], ["Ja'Marr Chase 2021 Prizm Base", 'Chase Prizm Base']] },
  basketball: { example: 'Victor Wembanyama', label: 'Basketball', icon: '\u{1F3C0}', testing: true,
    placeholder: 'e.g. Victor Wembanyama or 2023 Prizm Wembanyama', short: 'e.g. 2023 Prizm Wemby',
    chips: [
      ['2023 Prizm Victor Wembanyama', 'Wembanyama Prizm'], ['2003 Topps Chrome LeBron James', 'LeBron Topps Chrome RC'],
      ['2018 Prizm Luka Doncic Silver', 'Doncic Prizm Silver'], ['2019 Prizm Zion Williamson', 'Zion Prizm'],
      ['2009 Topps Stephen Curry', 'Curry Topps RC'], ['2024 Prizm Caitlin Clark', 'Caitlin Clark Prizm']] },
  baseball: { example: 'Shohei Ohtani', label: 'Baseball', icon: '\u{26BE}', testing: true,
    placeholder: 'e.g. Shohei Ohtani or 2018 Topps Chrome Ohtani', short: 'e.g. 2018 Chrome Ohtani',
    chips: [
      ['2018 Topps Chrome Shohei Ohtani', 'Ohtani Topps Chrome RC'], ['2011 Topps Update Mike Trout', 'Trout Update RC'],
      ['2019 Bowman Chrome Julio Rodriguez', 'J-Rod Bowman Chrome'], ['2022 Topps Chrome Bobby Witt Jr', 'Witt Jr. Chrome RC'],
      ['2023 Bowman Chrome Paul Skenes', 'Skenes Bowman Chrome'], ['2019 Topps Chrome Juan Soto', 'Soto Chrome']] },
};
var SPORT_IDS = ['football', 'basketball', 'baseball'];

// The saved choice, or null if the person has not been asked yet.
function _sportsSaved() {
  try {
    const v = JSON.parse(localStorage.getItem(SPORTS_KEY) || 'null');
    if (!v || !Array.isArray(v.enabled)) return null;
    const enabled = SPORT_IDS.filter(s => v.enabled.includes(s));
    if (!enabled.length) return null;
    return { enabled, active: enabled.includes(v.active) ? v.active : enabled[0] };
  } catch (_) { return null; }
}
function sportsPrefs() { return _sportsSaved() || { enabled: ['football'], active: 'football' }; }
function activeSport() { return sportsPrefs().active; }
function _saveSports(p) {
  try { localStorage.setItem(SPORTS_KEY, JSON.stringify(p)); } catch (_) {}
  if (typeof schedulePushUserData === 'function') schedulePushUserData();
}

function setSportsEnabled(enabled) {
  enabled = SPORT_IDS.filter(s => enabled.includes(s));
  if (!enabled.length) return false;
  const prev = sportsPrefs();
  _saveSports({ enabled, active: enabled.includes(prev.active) ? prev.active : enabled[0] });
  if (typeof gtag === 'function') { try { gtag('event', 'sports_set', { sports: enabled.join(',') }); } catch (_) {} }
  applySport();
  return true;
}

function setActiveSport(id) {
  const p = sportsPrefs();
  if (!p.enabled.includes(id)) return;
  _saveSports({ ...p, active: id });
  applySport();
}

// Everything on the page that depends on the sports turned on. Search needs
// no pick: it covers every sport that is on (the hint and example searches mix
// them, and results from a sport that is off are hidden). The one pick left,
// `active`, is which sport's checklists the Checklists page lists.
function applySport() {
  const p = sportsPrefs();
  const sport = SPORTS[p.active];
  document.body.dataset.sport = p.active;
  // The football market box means nothing to someone who turned football off.
  document.body.classList.toggle('no-football', !p.enabled.includes('football'));

  // The sport pick on Checklists, Rainbow and Market: one pick for all three,
  // only worth showing with a choice to make.
  document.querySelectorAll('.page-sport-switch').forEach(sw => {
    sw.classList.toggle('hidden', p.enabled.length < 2);
    sw.innerHTML = p.enabled.map(id => `<button type="button" class="sport-pill${id === p.active ? ' active' : ''}" aria-pressed="${id === p.active}" onclick="setActiveSport('${id}')">
        <span aria-hidden="true">${SPORTS[id].icon}</span> ${SPORTS[id].label}${SPORTS[id].testing ? '<span class="sport-testing-tag">Testing</span>' : ''}</button>`).join('');
  });
  // The player, set and team guides: every sport has its own, built from its
  // checklists (football's at /players/ and so on, the others under /basketball/
  // and /baseball/).
  const guides = document.getElementById('checklist-guide-links');
  if (guides) {
    const base = p.active === 'football' ? '' : `/${p.active}`;
    const league = { football: 'NFL', basketball: 'NBA', baseball: 'MLB' }[p.active];
    guides.innerHTML = `<a class="checklist-guide-link" href="${base}/players/">${sport.icon}&nbsp; Player Price Guides</a>
          <a class="checklist-guide-link" href="${base}/sets/">&#128203;&nbsp; All Set Checklists &amp; Prices</a>
          <a class="checklist-guide-link" href="${base}/teams/">${sport.icon}&nbsp; ${league} Team Guides</a>`;
  }

  const input = document.getElementById('search-input');
  if (input) {
    const names = p.enabled.map(id => SPORTS[id].example);
    // A phone's search box shows about 22 characters, which cut the long
    // hint off mid-name (owner, Oct 2026): narrow screens get the short one.
    const narrow = window.matchMedia && window.matchMedia('(max-width: 480px)').matches;
    input.placeholder = p.enabled.length === 1 ? SPORTS[p.enabled[0]][narrow ? 'short' : 'placeholder']
      : narrow ? 'Search a player or card' : `e.g. ${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
  }
  // Same buttons, new searches (their click handlers read data-query): taken
  // in turn from each sport that is on, so every sport gets a fair share.
  const mixed = [];
  for (let i = 0; mixed.length < 6 && i < 6; i++) for (const id of p.enabled) if (SPORTS[id].chips[i] && mixed.length < 6) mixed.push(SPORTS[id].chips[i]);
  document.querySelectorAll('#suggestions-section .chip').forEach((chip, i) => {
    const c = mixed[i];
    chip.classList.toggle('hidden', !c);
    if (c) { chip.dataset.query = c[0]; chip.textContent = c[1]; }
  });

  // Pages still football-only say so when football is off; the Checklists
  // page has every sport, and a lighter note for the ones under testing.
  // Checklists and Rainbow run on the same checklists, so they share the
  // "new and under testing" note; Market says "coming soon" in its own panel.
  for (const id of ['checklist-view', 'rainbow-page', 'market-view']) {
    const view = document.getElementById(id);
    if (!view) continue;
    let n = view.querySelector(':scope > .sport-view-note');
    if (!sport.testing || id === 'market-view') { if (n) n.remove(); continue; }
    if (!n) { n = document.createElement('div'); n.className = 'sport-view-note'; view.prepend(n); }
    n.innerHTML = `${sport.icon} <strong>${sport.label} checklists are new and under testing.</strong> A few sets may be missing cards or parallels. Spot one? Tell us with the feedback button.`;
  }
  if (typeof _applyMarketSport === 'function') _applyMarketSport();
  if (typeof _mpRefreshForSports === 'function') _mpRefreshForSports();
  // The rainbow's product list belongs to one sport: a new pick resets it.
  if (typeof _rainbowListSport !== 'undefined' && _rainbowListSport && _rainbowListSport !== p.active) {
    try { resetRainbowForSport(); } catch (_) {}
  }
  // The checklist list on screen belongs to one sport: a new pick reloads it.
  if (typeof _checklistListSport !== 'undefined' && _checklistListSport && _checklistListSport !== p.active) {
    try { if (checklistData) checklistBack(); loadChecklistProducts(); } catch (_) {}
  }
  const settings = document.getElementById('settings-sports');
  if (settings) settings.innerHTML = _sportChipsHtml(p.enabled, 'settings');
  // The offline packs list one sport at a time from the ones that are on.
  const packs = document.getElementById('offline-packs');
  if (packs && packs.dataset.loaded && typeof initOfflinePanel === 'function') initOfflinePanel();
}

// Which sport a listing is, from its title: the sport or league named, or a
// product line only one sport has. null when the title does not say (most
// football titles don't, and "Prizm" or "Topps Chrome" could be any sport).
var _SPORT_TITLE = [
  ['basketball', /\b(basketball|nba|wnba|euroleague|g league|nba hoops|hoops premium stock)\b/i],
  ['baseball', /\b(baseball|mlb|bowman draft|heritage high number|allen (&|and) ginter|topps update series)\b/i],
  ['football', /\b(football|nfl)\b/i],
];
function _sportOfTitle(title) {
  const t = String(title || '');
  const hits = _SPORT_TITLE.filter(([, re]) => re.test(t)).map(([id]) => id);
  if (hits.length) return hits.length === 1 ? hits[0] : null;
  // Most titles name only the player: a basketball or baseball player on the
  // list (scripts/build-sport-players.js) says the sport.
  if (!_sportPlayers) return null;
  const w = _sportNorm(t).split(' ');
  for (let i = 0; i < w.length - 1; i++) {
    for (const n of [w[i] + ' ' + w[i + 1], i < w.length - 2 ? w[i] + ' ' + w[i + 1] + ' ' + w[i + 2] : '']) {
      if (!n) continue;
      if (_sportPlayers.basketball.has(n)) return 'basketball';
      if (_sportPlayers.baseball.has(n)) return 'baseball';
    }
  }
  return null;
}

// Same normalisation the list is built with.
function _sportNorm(s) {
  return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z' .-]/g, ' ').replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, '').replace(/[.']/g, '')
    .replace(/[-\s]+/g, ' ').trim();
}

// The player list: fetched once, in the background after the page settles,
// so no search waits on it. Until it arrives, titles are read by their words.
var _sportPlayers = null;
function _loadSportPlayers() {
  if (_sportPlayers || _loadSportPlayers.busy) return;
  _loadSportPlayers.busy = true;
  fetch('/data/sport-players.json').then(r => r.ok ? r.json() : null).then(d => {
    if (d) _sportPlayers = { basketball: new Set(d.basketball || []), baseball: new Set(d.baseball || []) };
  }).catch(() => {}).finally(() => { _loadSportPlayers.busy = false; });
}

// A search's results, seen through the sports turned on: listings plainly of a
// sport that is off are dropped (unless that would leave nothing), and the
// sport most of the rest belong to is named, so a testing sport can say so.
function _sportFilterResults(results) {
  const on = new Set(sportsPrefs().enabled);
  const tagged = results.map(r => [r, _sportOfTitle(r.title)]);
  const off = tagged.filter(([, s]) => s && !on.has(s));
  const kept = off.length && off.length < tagged.length ? tagged.filter(([, s]) => !s || on.has(s)) : tagged;
  const hidden = {};
  if (kept !== tagged) for (const [, s] of off) hidden[s] = (hidden[s] || 0) + 1;
  const counts = {};
  for (const [, s] of kept) if (s) counts[s] = (counts[s] || 0) + 1;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  const sport = top && top[1] >= Math.max(2, kept.length * 0.4) ? top[0] : null;
  return { results: kept.map(([r]) => r), hidden, sport };
}

// The note under the search: a testing sport's caveat, and what was hidden.
function _showSportNote(f) {
  const note = document.getElementById('sport-note');
  if (!note) return;
  const parts = [];
  const s = f && f.sport && SPORTS[f.sport];
  if (s && s.testing) {
    parts.push(`<strong>${s.icon} ${s.label} is under testing.</strong> Live listings and 2018&ndash;2026 checklists are in. Sold prices are still thin, so double-check a price before you buy or sell.`);
  }
  const hid = f ? Object.entries(f.hidden) : [];
  if (hid.length) {
    const list = hid.map(([id, n]) => `${n} ${SPORTS[id].label.toLowerCase()}`).join(' and ');
    parts.push(`Hid ${list} listing${hid.reduce((a, [, n]) => a + n, 0) === 1 ? '' : 's'}: ${hid.length === 1 ? 'that sport is' : 'those sports are'} off. <button type="button" class="sport-view-link" onclick="showSettings()">Change in Settings</button>`);
  }
  note.innerHTML = parts.join(' ');
  note.classList.toggle('hidden', !parts.length);
}

function _sportChipsHtml(enabled, where) {
  return SPORT_IDS.map(id => `<label class="sport-chip">
      <input type="checkbox" value="${id}" ${enabled.includes(id) ? 'checked' : ''} ${where === 'settings' ? 'onchange="_sportSettingsChanged(this)"' : ''}>
      <span><span aria-hidden="true">${SPORTS[id].icon}</span> ${SPORTS[id].label}${SPORTS[id].testing ? ' <em>Testing</em>' : ''}</span>
    </label>`).join('');
}

function _sportSettingsChanged(box) {
  const picked = [...document.querySelectorAll('#settings-sports input:checked')].map(i => i.value);
  const msg = document.getElementById('settings-sports-msg');
  if (!picked.length) { box.checked = true; if (msg) msg.textContent = 'Keep at least one sport on.'; return; }
  if (msg) msg.textContent = '';
  setSportsEnabled(picked);
}

// Nothing asks for anything before the first search (Oct 2026): install the
// app, pick your sports, the Monday email and the survey all stacked up on a
// first visit before anyone had looked up a card. Football is the default
// until then; the asks come after, one at a time.
function _hasSearched() { try { return localStorage.getItem('chSearched') === '1'; } catch (_) { return true; } }
function _askOnScreen() {
  return !!document.querySelector('#sports-picker:not(.hidden), #install-hint:not(.hidden), #survey-banner:not(.hidden), #tour:not(.hidden)');
}

// The first-visit question. Football starts ticked; the person must leave at
// least one on. Closing it without choosing keeps football and asks no more.
function maybeAskSports() {
  if (_sportsSaved() || !_hasSearched()) return false;
  const el = document.getElementById('sports-picker');
  if (!el) return false;
  document.getElementById('sports-picker-options').innerHTML = _sportChipsHtml(['football'], 'picker');
  el.classList.remove('hidden');
  return true;
}
function saveSportsPicker(skip) {
  const picked = skip ? ['football']
    : [...document.querySelectorAll('#sports-picker-options input:checked')].map(i => i.value);
  const msg = document.getElementById('sports-picker-msg');
  if (!picked.length) { if (msg) msg.textContent = 'Pick at least one sport.'; return; }
  setSportsEnabled(picked);
  document.getElementById('sports-picker').classList.add('hidden');
  // The tour waited for this; it can run now.
  maybeStartTour();
}

// ---- First-run guided tour ----
// Runs once for a new visitor and is replayable from Settings. Each step
// points at a real element; a step whose element isn't on the page is skipped
// rather than shown pointing at nothing, so the tour survives the nav changing
// without needing to be rewritten alongside it.
const TOUR_KEY = 'cardHuddleTourDone';
const TOUR_STEPS = [
  {
    el: '#search-input',
    title: 'Start with a search',
    body: 'Type a player, year, set or card number — "2024 Prizm Bo Nix" works as well as "Bo Nix". This is the main way in.',
  },
  {
    el: '#mode-tabs',
    title: 'Sold or For Sale',
    body: 'Sold shows what cards actually went for. For Sale shows what people are asking right now. The gap between them is usually the interesting part.',
  },
  {
    el: '#market-pulse',
    title: "What's moving",
    body: 'The priciest cards and the most-traded ones, over 7, 30, 90 days or a year. Click any of them to run that search.',
  },
  {
    el: '.nav-tab[data-view="market"]',
    title: 'The Market tab',
    body: 'A single score for how the football-card market is moving — 100 means it matched its own previous period. You can search a player to see just their market.',
    view: 'market',
  },
  {
    el: '.nav-tab[data-view="checklist"]',
    title: 'Checklists',
    body: 'Every card in a set, so you can see what exists before you go looking for it.',
  },
  {
    el: '.nav-tab[data-view="rainbow"]',
    title: 'Rainbow',
    body: "Every parallel of one card side by side. Tap a tile to mark it owned and track a rainbow you're chasing.",
  },
  {
    el: '.nav-tab[data-view="inventory"]',
    title: 'Your inventory',
    body: 'Track what you own, what you paid, and what it\'s worth now. The chart shows collection value and profit separately.',
  },
];

let _tourStep = 0;
let _tourList = [];
let _tourKeyHandler = null;
let _tourResize = null;

function tourSeen() {
  try { return localStorage.getItem(TOUR_KEY) === '1'; } catch { return true; }
}

function markTourSeen() {
  try { localStorage.setItem(TOUR_KEY, '1'); } catch (_) {}
}

// A step is only usable if its element is actually on the page and visible —
// nav changes shouldn't leave the tour pointing at a gap.
function _tourVisible(sel) {
  const el = document.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  if (el.closest('.hidden')) return null;
  return el;
}

function startTour(force) {
  if (!force && tourSeen()) return;
  _tourList = TOUR_STEPS.filter(s => _tourVisible(s.el));
  const wrap = document.getElementById('tour');
  if (!wrap || _tourList.length === 0) return;

  _tourStep = 0;
  wrap.classList.remove('hidden');
  document.body.classList.add('tour-open');

  _tourKeyHandler = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); endTour(false); }
    else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); tourGo(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); tourGo(-1); }
  };
  document.addEventListener('keydown', _tourKeyHandler);
  // The spotlight is positioned in page coordinates, so it has to follow a
  // resize or a scroll or it drifts off the thing it's pointing at.
  _tourResize = () => _tourRender();
  window.addEventListener('resize', _tourResize);
  window.addEventListener('scroll', _tourResize, { passive: true });

  _tourRender();
}

function tourGo(delta) {
  const next = _tourStep + delta;
  if (next < 0) return;
  if (next >= _tourList.length) { endTour(true); return; }
  _tourStep = next;
  _tourRender();
}

function endTour(completed) {
  const wrap = document.getElementById('tour');
  if (wrap) wrap.classList.add('hidden');
  document.body.classList.remove('tour-open');
  if (_tourKeyHandler) { document.removeEventListener('keydown', _tourKeyHandler); _tourKeyHandler = null; }
  if (_tourResize) {
    window.removeEventListener('resize', _tourResize);
    window.removeEventListener('scroll', _tourResize);
    _tourResize = null;
  }
  // Skipping counts as seen. Someone who dismissed it doesn't want it back
  // every visit — Settings has it if they change their mind.
  markTourSeen();
  void completed;
}

function _tourRender() {
  const step = _tourList[_tourStep];
  if (!step) return;
  const el = _tourVisible(step.el);
  if (!el) { tourGo(1); return; }

  const spot = document.getElementById('tour-spot');
  const pop = document.getElementById('tour-pop');
  if (!spot || !pop) return;

  const r = el.getBoundingClientRect();
  const pad = 6;
  spot.style.top = `${r.top - pad}px`;
  spot.style.left = `${r.left - pad}px`;
  spot.style.width = `${r.width + pad * 2}px`;
  spot.style.height = `${r.height + pad * 2}px`;

  document.getElementById('tour-title').textContent = step.title;
  document.getElementById('tour-body').textContent = step.body;
  document.getElementById('tour-step').textContent = `Step ${_tourStep + 1} of ${_tourList.length}`;
  const back = document.getElementById('tour-back');
  const next = document.getElementById('tour-next');
  if (back) back.style.visibility = _tourStep === 0 ? 'hidden' : 'visible';
  if (next) next.textContent = _tourStep === _tourList.length - 1 ? 'Done' : 'Next';

  const dots = document.getElementById('tour-dots');
  if (dots) {
    dots.innerHTML = _tourList.map((_, i) =>
      `<span class="tour-dot${i === _tourStep ? ' on' : ''}"></span>`).join('');
  }

  // Place the bubble below the target, or above when there isn't room, then
  // clamp both axes so it can never sit off screen on a narrow phone.
  const vw = window.innerWidth, vh = window.innerHeight;
  const pr = pop.getBoundingClientRect();
  const w = pr.width || 320, h = pr.height || 180;
  let top = r.bottom + 14;
  if (top + h > vh - 10) top = Math.max(10, r.top - h - 14);
  let left = r.left + r.width / 2 - w / 2;
  left = Math.max(10, Math.min(left, vw - w - 10));
  pop.style.top = `${top}px`;
  pop.style.left = `${left}px`;

  if (next) next.focus({ preventScroll: true });
}

// First visit only. Deferred so it never competes with the page's own startup
// work, and skipped entirely for anyone who has seen it.
function maybeStartTour() {
  // A first visit answers the sports question first; saving it starts the tour.
  if (tourSeen() || !_sportsSaved()) return;
  setTimeout(() => { if (!document.querySelector('.modal:not(.hidden), .login-overlay:not(.hidden)')) startTour(false); }, 1200);
}

// ---- Display Variants ----
function displayVariants(variants, query, mock, serial) {
  variantsGrid.innerHTML = '';
  variants = Array.isArray(variants) ? variants : [];

  const mockBadge = mock ? ' <span class="mock-badge">DEMO DATA</span>' : '';
  variantsTitle.innerHTML = `Results for &ldquo;${escHtml(query)}&rdquo;${mockBadge}`;
  const subtitle = document.getElementById('variants-subtitle');
  const serialNote = serial ? ` — filtering for /${serial} numbered cards` : '';
  subtitle.textContent = (currentMode === 'sold' ? 'Select a card to view recent sold listings' : 'Select a card to view current listings') + serialNote;

  if (variants.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'no-results';
    empty.textContent = 'No card variants found. Try a broader search term.';
    variantsGrid.appendChild(empty);
  } else {
    variants.forEach((v, i) => {
      const card = buildVariantCard(v);
      card.style.animationDelay = _cardDelay(i);
      variantsGrid.appendChild(card);
    });
  }

  variantsSection.classList.remove('hidden');
}

// ---- Build Variant Card Tile ----
function buildVariantCard(variant) {
  const card = document.createElement('div');
  card.className = 'variant-card';

  const imageHtml = variant.imageUrl
    ? `<img src="${escHtml(variant.imageUrl)}" alt="${escHtml(variant.displayName)}" loading="lazy" />`
    : `<div class="variant-no-image"><span>&#127944;</span></div>`;

  const priceRange = variant.priceRange
    ? `<span class="variant-price-range">$${variant.priceRange.min.toFixed(0)} – $${variant.priceRange.max.toFixed(0)}</span>`
    : '';

  card.innerHTML = `
    <div class="variant-card-image">${imageHtml}</div>
    <div class="variant-card-body">
      <p class="variant-name">${escHtml(variant.displayName)}</p>
      <p class="variant-avg-price">Avg $${variant.avgPrice.toFixed(2)}</p>
      <div class="variant-footer">
        <span class="variant-sales-count">${variant.salesCount} ${currentMode === 'sold' ? 'sales' : 'listings'}</span>
        ${priceRange}
      </div>
    </div>
  `;

  card.addEventListener('click', () => selectVariant(variant));
  return card;
}

// ---- Select a Variant (Stage 2) ----
function selectVariant(variant) {
  variantsSection.classList.add('hidden');
  backBtn.classList.remove('hidden');
  // Show the full search query in the input (includes serial like /4 if present)
  input.value = variant.searchQuery;
  window.scrollTo({ top: 0, behavior: 'smooth' });
  performSearch(variant.searchQuery);
}

// ---- Go Back ----
function goBackToVariants() {
  backBtn.classList.add('hidden');
  approxSection.classList.add('hidden');
  sortControls.classList.add('hidden');
  resetGradeFilter();
  resetParallelFilter();
  const gp = document.getElementById('grade-panel');
  if (gp) gp.classList.add('hidden');
  similarSection.classList.add('hidden');
  similarGrid.innerHTML = '';
  grid.innerHTML = '';
  meta.classList.add('hidden');
  errorMsg.classList.add('hidden');
  currentResults = [];

  if (currentSearchMode === 'direct') {
    // Return to search home
    currentSearchMode = 'variants';
    input.value = '';
    document.body.classList.remove('has-searched');
    suggestionsSection.classList.remove('hidden');
    if (aboutSection) aboutSection.classList.remove('hidden');
    renderRecentSearches();
    return;
  }

  input.value = currentVariantQuery;
  fetchDirectSearch(currentVariantQuery);
}

// ---- Direct Card Search (Stage: direct) ----
// The home page's long-form text (#about-section) is for readers and crawlers
// of the home page itself; once someone searches, it is in the way of the
// results. Hidden here, where every search starts — the form, the chips, the
// home boards, the scanner, links with ?q= — rather than at each caller, which
// is how a board click came to leave it sitting under the results. It stays in
// the HTML, so the home page still carries it; "back to search" shows it again.
function _hideHomeContent() {
  // The market panel too (movers, deals, most expensive): it is the home
  // page's, and under a search it pushed the results down a screen.
  document.body.classList.add('has-searched');
  if (typeof suggestionsSection !== 'undefined' && suggestionsSection) suggestionsSection.classList.add('hidden');
  if (typeof aboutSection !== 'undefined' && aboutSection) aboutSection.classList.add('hidden');
}

// Every lookup counted in Google Analytics, not just the page load.
//
// The site is one page: a search swaps the results without loading anything,
// so GA saw one pageview for a whole session. Someone pricing cards at a show
// runs a hundred lookups an hour and looked like a single visit. Each search
// now sends GA4's standard "search" event (its search terms report reads it)
// and a pageview of its own. The same search fired twice within a moment
// (a button and a form submit, say) is counted once.
let _lastTracked = { key: '', at: 0 };
function _trackSearch(query, kind) {
  const q = String(query || '').trim();
  if (!q || typeof gtag !== 'function') return false;
  const key = `${kind}|${q.toLowerCase()}`;
  const now = Date.now();
  if (key === _lastTracked.key && now - _lastTracked.at < 1500) return false;
  _lastTracked = { key, at: now, seen: _lastTracked.seen };
  // A link that opened on this search (/?q=...) already had its pageview
  // from the page load itself.
  const opened = !_lastTracked.seen && new URLSearchParams(location.search).get('q') === q;
  _lastTracked.seen = true;
  try {
    gtag('event', 'search', { search_term: q, search_kind: kind });
    if (!opened) gtag('event', 'page_view', {
      page_title: `Search: ${q}`,
      page_location: `${location.origin}/?q=${encodeURIComponent(q)}`,
    });
  } catch (_) { /* analytics never breaks a search */ }
  return true;
}

// Live copies of what a sold search found, above its results: the sales say
// what the card goes for, these are where it can be had now. One eBay
// lookup, cached on the server for half an hour, after the sales are on
// screen so it never slows them.
function _searchLiveClear() {
  const old = document.getElementById('search-live');
  if (old) old.remove();
}
async function _searchLiveStrip(query, seq) {
  let data = null;
  try {
    const res = await fetch(`/api/direct-search?${new URLSearchParams({ q: query, mode: 'forsale' })}`);
    data = res.ok ? await res.json() : null;
    _diagMark('live-strip');
  } catch (_) { data = null; }
  if (_searchStale(seq) || !data || !Array.isArray(data.results)) return;
  // Only listings the search itself matched: a broadened search's "similar"
  // listings are other cards, and this strip says it is this one.
  if (data.searchType === 'broadened') return;
  const html = _liveStrip(data.results);
  if (!html) return;
  _searchLiveClear();
  const box = document.createElement('div');
  box.id = 'search-live';
  box.className = 'live-strip live-strip-search';
  box.dataset.epn = 'search-live';
  box.innerHTML = html;
  grid.parentNode.insertBefore(box, grid);
}

async function fetchDirectSearch(query) {
  _hideHomeContent();
  _trackSearch(query, currentMode === 'sold' ? 'sold' : 'forsale');
  _surveyNoteSearch();
  currentSearchMode = 'direct';
  currentResults = [];

  // Reset UI
  variantsSection.classList.add('hidden');
  backBtn.classList.add('hidden');
  approxSection.classList.add('hidden');
  sortControls.classList.add('hidden');
  // The last search's version cards and chips go with it, before this one's
  // arrive — or they stay on screen over the wrong results.
  resetGradeFilter();
  resetParallelFilter();
  const gp = document.getElementById('grade-panel');
  if (gp) gp.classList.add('hidden');
  similarSection.classList.add('hidden');
  similarGrid.innerHTML = '';
  grid.innerHTML = '';
  meta.classList.add('hidden');
  errorMsg.classList.add('hidden');

  _searchLiveClear();
  const seq = _beginSearch();
  const isSold = currentMode === 'sold';
  loadingText.textContent = isSold ? 'Searching eBay sold listings...' : 'Searching eBay listings...';
  setLoading(true);
  showSkeleton();

  try {
    const params = new URLSearchParams({ q: query, mode: currentMode });
    if (_spellExactOnce) { params.set('exact', '1'); _spellExactOnce = false; }
    if (currentMode === 'forsale') {
      const f = getPriceFilter();
      if (f.min != null) params.set('minPrice', String(f.min));
      if (f.max != null) params.set('maxPrice', String(f.max));
    }
    const token = getSessionToken();
    const response = await _searchFetch(`/api/direct-search?${params}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }, seq);
    const data = await safeJson(response);
    if (_searchStale(seq)) return;
    query = _spellApply(data, query, fetchDirectSearch);

    if (response.status === 401) {
      if (data && (data.noKey || data.badKey)) {
        setLoading(false);
        hideSkeleton();
        errorMsg.classList.remove('hidden');
        errorMsg.innerHTML = `${escHtml(data.error || 'Sold price data is temporarily unavailable.')}`;
        return;
      }
      showLogin();
      return;
    }
    if (!response.ok) {
      const msg = data.detail ? `${data.error}: ${data.detail}` : (data.error || `Server error ${response.status}`);
      throw new Error(msg);
    }

    const { mock, searchType, approximateValue, relaxedNote, fallbackNote } = data;
    // Only the sports turned on; says so when a testing sport is what came back.
    const sportView = _sportFilterResults(Array.isArray(data.results) ? data.results : []);
    const results = sportView.results;
    _showSportNote(sportView);
    currentResults = results;
    _searchIdentity = data.cardIdentity || null;
    recordPriceHistory(query, results);

    // Check for rate limiting
    if (data.rateLimited || data.soldUnavailable) {
      meta.classList.add('hidden');
      const msg = document.createElement('div');
      msg.className = 'no-listings-box';
      msg.innerHTML = '<div class="no-listings-icon">&#9888;&#65039;</div><h3>Sold Search Temporarily Unavailable</h3><p>Sold price search is temporarily unavailable. In the meantime, use For Sale mode to search active listings.</p>';
      grid.appendChild(msg);
      backBtn.classList.remove('hidden');
      return;
    }

    // No "estimated value" box on a sold search. A search often does not say
    // enough to price one card: "/1 prizm" priced a one-of-one from a $5 base
    // card, a Cracked Ice and a Green Ice insert at ~$290. The estimate is
    // still computed and still used where the card is known (collection
    // values, data.estimate); the search just does not show it.
    if (searchType === 'broadened' && approximateValue) {
      buildApproxValueSection(approximateValue, query);
      approxSection.classList.remove('hidden');
    }

    // Stats bar. Over the card's own sales only: the similar sales added when
    // there were too few (fallbackNote) are other cards, and their average
    // is not this card's.
    const statRows = fallbackNote ? results.filter(r => !r.similar) : results;
    if (statRows.length > 0) {
      renderStatsBar(isSold ? _withoutDroppedOffers(statRows) : statRows, isSold);
      sortControls.classList.remove('hidden');
      // Reset sort to default
      document.querySelectorAll('.sort-btn').forEach(b => b.classList.remove('active'));
      document.querySelector('.sort-btn[data-sort="default"]').classList.add('active');
    }

    const mockBadge = mock ? ' <span class="mock-badge">DEMO DATA</span>' : '';
    let typeLabel = searchType === 'broadened' ? ' (similar cards)' : '';
    if (searchType === 'relaxed' && relaxedNote) typeLabel = ` <span class="relaxed-badge">${escHtml(relaxedNote)}</span>`;
    if (fallbackNote) typeLabel = ` <span class="relaxed-badge fallback-badge">${escHtml(fallbackNote)}</span>`;
    const listingWord = isSold ? 'sold listing' : 'listing';
    meta.innerHTML = `${results.length} ${listingWord}${results.length !== 1 ? 's' : ''} for &ldquo;${escHtml(query)}&rdquo;${typeLabel}${mockBadge}${_metaAlertBtn(query)}`;
    meta.classList.remove('hidden');

    if (results.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'no-results';
      // "Recent" is deliberate: the sold feed only covers a rolling window, so
      // a card with no hits may simply not have traded inside it.
      empty.textContent = isSold ? 'No recent sold listings found. Try a broader search term.' : 'No listings found. Try a broader search term.';
      grid.appendChild(empty);
      // No estimate here. A search with no comps doesn't say enough to price
      // one card: it priced "Estimated $10.88" off two PSA 9 sales that merely
      // matched the words. Same reason as the sold search's estimate box.
    } else {
      if (isSold) {
        renderGradeGroups(grid, _withoutDroppedOffers(results));
      } else {
        results.forEach((item, i) => {
          const card = buildCard(item);
          card.style.animationDelay = _cardDelay(i);
          grid.appendChild(card);
        });
        // Paginated Load More for For Sale results. Skip when the server
        // had to broaden the query — pagination of a broadened search
        // would pull unrelated items.
        if (searchType !== 'broadened') {
          // The server says where eBay's page ended; the survivors of its
          // filters are fewer, and paging after them re-read listings.
          _forsalePaging = { query, offset: data.nextOffset || results.length, hasMore: data.hasMore !== false, fetching: false };
          addForsaleLoadMore(grid);
        }
      }
      if (isSold) { buildGradeFilter(); buildParallelFilter(query); }
      if (isSold) _searchLiveStrip(query, seq);
      _placeResultsAd();
    }

    backBtn.classList.remove('hidden');

  } catch (err) {
    if (err.superseded || _searchStale(seq)) return;
    errorMsg.textContent = `Error: ${err.message}`;
    errorMsg.classList.remove('hidden');
  } finally {
    _endSearch(seq);
  }
}

// Paginated Load More for the main Search page in For Sale mode. Each click
// fetches the next 40 listings from /api/search via offset and appends them
// before the button. Tracks query and offset so successive clicks stay in
// sync with eBay's ordering.
let _forsalePaging = { query: '', offset: 0, hasMore: false, fetching: false };

function addForsaleLoadMore(grid) {
  let wrap = grid.querySelector('.load-more-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'load-more-wrap';
    grid.appendChild(wrap);
  }
  wrap.innerHTML = '';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'load-more-btn';
  btn.textContent = _forsalePaging.fetching ? 'Loading…' : 'Load 40 more listings';
  btn.disabled = !!_forsalePaging.fetching;
  btn.addEventListener('click', () => loadMoreForsaleResults(grid));
  wrap.appendChild(btn);
}

// A failed page, with the way back: eBay's API drops a request now and then,
// and the listings are still there a moment later.
function _loadMoreFailed(grid, retry) {
  const wrap = grid.querySelector('.load-more-wrap');
  if (!wrap) return;
  wrap.innerHTML = '';
  const note = document.createElement('span');
  note.className = 'no-results';
  note.textContent = "eBay didn't answer that time.";
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'load-more-btn load-more-retry';
  btn.textContent = 'Try again';
  btn.addEventListener('click', retry);
  wrap.append(note, btn);
}

async function loadMoreForsaleResults(grid, skipped = 0) {
  if (_forsalePaging.fetching || !_forsalePaging.hasMore) return;
  _forsalePaging.fetching = true;
  addForsaleLoadMore(grid);
  try {
    const params = new URLSearchParams({ q: _forsalePaging.query, mode: 'forsale', limit: '40', offset: String(_forsalePaging.offset) });
    const f = getPriceFilter();
    if (f.min != null) params.set('minPrice', String(f.min));
    if (f.max != null) params.set('maxPrice', String(f.max));
    const res = await fetch(`/api/search?${params}`);
    const data = await safeJson(res);
    if (!res.ok) throw new Error(data.error || `Server error ${res.status}`);
    // A listing already on screen is not shown twice (eBay's pages shift as
    // listings end between one request and the next).
    const seen = new Set(currentResults.map(r => r.itemId));
    const items = (data.results || []).filter(r => !seen.has(r.itemId));
    _forsalePaging.offset = data.nextOffset || _forsalePaging.offset + 40;
    // eBay's total decides, not how many survived the filters: a page the
    // filters emptied is not the end of the list.
    _forsalePaging.hasMore = data.hasMore != null ? !!data.hasMore : items.length >= 40;
    if (items.length === 0) {
      // Straight on to the next page, a few times at most; then the button.
      if (_forsalePaging.hasMore && skipped < 3) { _forsalePaging.fetching = false; return loadMoreForsaleResults(grid, skipped + 1); }
    } else {
      currentResults.push(...items);
      const activeSort = document.querySelector('.sort-btn.active')?.dataset.sort;
      if (activeSort && activeSort !== 'default') {
        // A sort is active — re-render the whole set so the new page merges into
        // the sorted order (and re-adds the pager) instead of stacking below.
        _forsalePaging.fetching = false;
        applySortToResults(activeSort);
        return;
      }
      const wrap = grid.querySelector('.load-more-wrap');
      let baseIdx = grid.querySelectorAll('.card').length;
      items.forEach(item => {
        const card = buildCard(item);
        card.style.animationDelay = _cardDelay(baseIdx);
        if (wrap) wrap.before(card); else grid.appendChild(card);
        baseIdx++;
      });
    }
  } catch (err) {
    // Not the end of the list: eBay had a moment. Say so and offer the retry,
    // with the page left where it was.
    _forsalePaging.fetching = false;
    _loadMoreFailed(grid, () => loadMoreForsaleResults(grid));
    return;
  }
  _forsalePaging.fetching = false;
  if (!_forsalePaging.hasMore) {
    const wrap = grid.querySelector('.load-more-wrap');
    if (wrap) wrap.innerHTML = '<span class="cl-listings-end">— end of listings —</span>';
  } else {
    addForsaleLoadMore(grid);
  }
}

// ---- Approximate Value Section ----
function buildApproxValueSection(approx, originalQuery) {
  approxSection.innerHTML = `
    <div class="approx-badge">APPROXIMATE VALUE</div>
    <div class="approx-note">No exact sales found for "${escHtml(originalQuery)}"</div>
    <div class="approx-price">~$${approx.medianPrice.toFixed(2)}</div>
    <div class="approx-details">
      <span>Avg: $${approx.avgPrice.toFixed(2)}</span>
      <span>Range: $${approx.priceRange.min.toFixed(0)} – $${approx.priceRange.max.toFixed(0)}</span>
      <span>Based on ${approx.sampleSize} sale${approx.sampleSize !== 1 ? 's' : ''}</span>
    </div>
    <div class="approx-source">Estimated from: ${escHtml(approx.basedOn)}</div>
  `;
}

// ---- Render Stats Bar ----
// An accepted best offer settled under an asking price eBay does not publish,
// and the price we hold for it is that ask — so it is shown in the comps,
// labelled, but kept out of every average, low and high. The same rule the
// server applies to the market index and boards (_noBestOfferSql).
const _isBestOffer = (r) => !!(r && r.saleType === 'offer');

// Where a card trades often, its best offers are removed from the sold results
// altogether — list, stats and chart. With enough auction and listing-price
// sales to read the card from, an offer adds a number we know is wrong (the
// ask) and nothing else. Where the card is rare, an offer may be the only
// price there is, so it stays (and is still kept out of averages while any
// other sale exists). "The card" is its version when the search is grouped by
// checklist version, and the whole result set otherwise.
const OFFER_DROP_MIN_SALES = 3;
let _offerCountsMemo = null;
function _offerGroupKey(r) {
  if (_versionCtx) { const v = _versionOf(r); if (v) return v.key; }
  return '*';
}
function _offerDropped(r) {
  if (!_isBestOffer(r) || currentMode !== 'sold') return false;
  const src = currentResults;
  if (!_offerCountsMemo || _offerCountsMemo.src !== src || _offerCountsMemo.n !== src.length
      || _offerCountsMemo.ctx !== _versionCtx) {
    const counts = new Map();
    for (const x of src) {
      if (_isBestOffer(x)) continue;
      const k = _offerGroupKey(x);
      counts.set(k, (counts.get(k) || 0) + 1);
      if (k !== '*') counts.set('*', (counts.get('*') || 0) + 1);
    }
    _offerCountsMemo = { src, n: src.length, ctx: _versionCtx, counts };
  }
  return (_offerCountsMemo.counts.get(_offerGroupKey(r)) || 0) >= OFFER_DROP_MIN_SALES;
}
const _withoutDroppedOffers = (results) => results.filter(r => !_offerDropped(r));

function renderStatsBar(results, isSold) {
  // If every sale was a best offer there is nothing better to show; say so.
  const offers = isSold ? results.filter(_isBestOffer).length : 0;
  const counted = offers && offers < results.length ? results.filter(r => !_isBestOffer(r)) : results;
  const prices = counted.map(r => parseFloat(r.price)).filter(p => !isNaN(p));
  if (prices.length === 0) return;

  const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
  const minP = Math.min(...prices);
  const maxP = Math.max(...prices);
  const offerNote = !offers ? ''
    : counted === results ? ' <span class="stat-note">(best offers only)</span>'
    : ` <span class="stat-note" title="Best offers are shown in the list but left out of the average, low and high: eBay publishes the asking price, not what was paid">(${offers} best offer${offers === 1 ? '' : 's'} excluded)</span>`;

  const statsEl = document.createElement('div');
  statsEl.className = 'stats-bar';
  statsEl.innerHTML = `
    <div class="stat-item">
      <span class="stat-label">Results</span>
      <span class="stat-value">${results.length}</span>
    </div>
    <div class="stat-item">
      <span class="stat-label">${isSold ? 'Avg Sale' : 'Avg Price'}${offerNote}</span>
      <span class="stat-value">${roundMoney(avg)}</span>
    </div>
    <div class="stat-item">
      <span class="stat-label">Low</span>
      <span class="stat-value">${roundMoney(minP)}</span>
    </div>
    <div class="stat-item">
      <span class="stat-label">High</span>
      <span class="stat-value">${roundMoney(maxP)}</span>
    </div>
  `;
  grid.appendChild(statsEl);

  // Shareable price card — every share is free top-of-funnel marketing.
  const shareRow = document.createElement('div');
  shareRow.className = 'share-row';
  shareRow.innerHTML = `<button class="share-price-btn" onclick="shareSearchResult()" title="Share this card's price">&#128228; Share this price</button>`;
  // One-tap price alert (owner, Nov 2026): a deal price already filled in,
  // 10% under the typical sale, so tracking a card is one tap, not a form.
  if (isSold && prices.length >= 3) {
    const sorted = [...prices].sort((a, b) => a - b);
    const typical = sorted[Math.floor(sorted.length / 2)];
    const under = _alertDealPrice(typical);
    if (under >= 1) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'share-price-btn alert-under-btn';
      b.dataset.under = String(under);
      b.title = 'Get a notification and email when one is listed under this price';
      b.innerHTML = `&#128276; Alert me under $${under.toLocaleString()}`;
      b.onclick = () => _quickPriceAlert(b);
      shareRow.appendChild(b);
    }
  }
  grid.appendChild(shareRow);
}
// 10% under the typical sale, rounded to a price people think in.
function _alertDealPrice(typical) {
  const v = Number(typical) * 0.9;
  if (!(v >= 1)) return 0;   // a card under about a dollar: no alert worth offering
  const step = v >= 1000 ? 50 : v >= 200 ? 10 : v >= 50 ? 5 : 1;
  return Math.max(1, Math.floor(v / step) * step);
}
async function _quickPriceAlert(btn) {
  const query = ((_searchPaging && _searchPaging.query) || (input && input.value) || '').trim();
  const under = Number(btn.dataset.under);
  if (!query || !under) return;
  btn.disabled = true;
  const ok = await createCardAlert(query, 'below', under);
  if (ok) {
    btn.innerHTML = `&#10003; We'll tell you under $${under.toLocaleString()}`;
    btn.classList.add('is-on');
    if (typeof refreshAlertsBadge === 'function') refreshAlertsBadge();
  } else {
    btn.disabled = false;
  }
}

// ---- Search (fetch individual sales for a specific variant) ----
// opts.fallback = true means "sold data is unavailable for this user (no/bad
// sold data is unavailable), so quietly search live For-Sale listings instead and show a
// soft note" — never a dead-end error wall.
// A signed-in member's search counts as a day of use toward the partner who
// referred them (server.js, sign-up rewards). Once a day per browser; the
// server ignores anyone who didn't join from a partner's link.
function _partnerActiveDay() {
  try {
    const tok = getSessionToken();
    if (!tok) return;
    const day = new Date().toISOString().slice(0, 10);
    if (localStorage.getItem('chActiveDay') === day) return;
    localStorage.setItem('chActiveDay', day);
    fetch('/api/partners/active', { method: 'POST', headers: { Authorization: 'Bearer ' + tok }, keepalive: true }).catch(() => {});
  } catch (_) { /* storage off: skip */ }
}
async function performSearch(query, opts = {}) {
  _hideHomeContent();
  _partnerActiveDay();
  // Retries (the For Sale fallback) are the same lookup, not another one.
  if (!opts.fallback) _trackSearch(query, 'version');
  const seq = _beginSearch();
  setLoading(true);
  showSkeleton();
  grid.innerHTML = '';
  errorMsg.classList.add('hidden');
  meta.classList.add('hidden');
  sortControls.classList.add('hidden');
  similarSection.classList.add('hidden');
  similarGrid.innerHTML = '';
  approxSection.classList.add('hidden');
  document.getElementById('grade-panel').classList.add('hidden');
  resetGradeFilter();
  resetParallelFilter();
  currentResults = [];

  const fallback = !!opts.fallback;
  const effectiveMode = fallback ? 'forsale' : currentMode;
  const isSold = effectiveMode === 'sold';
  loadingText.textContent = isSold ? 'Searching eBay sold listings...' : 'Searching eBay listings...';

  try {
    const params = new URLSearchParams({ q: query, limit: '50', mode: effectiveMode });
    if (effectiveMode === 'forsale' && !fallback) {
      const f = getPriceFilter();
      if (f.min != null) params.set('minPrice', String(f.min));
      if (f.max != null) params.set('maxPrice', String(f.max));
    }
    // Sold data is retired — the server returns a soldUnavailable response and
    // the authenticated user record. Pass the session token along.
    const token = getSessionToken();
    const response = await _searchFetch(`/api/search?${params}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    }, seq);
    if (_searchStale(seq)) return;
    if (response.status === 401) {
      const errData = await safeJson(response).catch(() => ({}));
      if (errData && (errData.noKey || errData.badKey)) {
        // No sold-data key for this user → don't dead-end. Fall back to live
        // For-Sale listings with a soft note (handled on re-entry).
        if (!fallback) return performSearch(query, { fallback: true });
        return; // shouldn't happen (For-Sale needs no key)
      }
    }
    const data = await safeJson(response);
    if (_searchStale(seq)) return;

    if (response.status === 401) { showLogin(); return; }
    if (response.status === 503 && effectiveMode === 'sold') {
      if (!fallback) return performSearch(query, { fallback: true });
      setLoading(false);
      const msg = document.createElement('div');
      msg.className = 'no-listings-box';
      msg.innerHTML = '<div class="no-listings-icon">&#9888;&#65039;</div><h3>Sold Data Unavailable</h3><p>' + (data.error || 'The sold listings service is not configured on this server.') + '</p>';
      grid.appendChild(msg);
      return;
    }
    if (response.status === 402 && data && data.limitReached) {
      // Hit today's sold-search cap. Nothing to sell them — it resets tomorrow.
      setLoading(false);
      refreshSoldUsage();
      alert(data.error || `You've hit today's sold-search limit (${data.freeLimit || 25}). It resets tomorrow.`);
      return;
    }
    if (response.status === 403 && data && data.captchaFailed) {
      // A reCAPTCHA token is single-use and expires in two minutes, so the
      // ordinary cause of this is a page left open. Say what to do about it
      // rather than reporting a bare 403.
      setLoading(false);
      const msg = document.createElement('div');
      msg.className = 'no-listings-box';
      msg.innerHTML = '<div class="no-listings-icon">&#128260;</div><h3>Couldn\'t verify this request</h3>'
        + '<p>Reload the page and search again. If it keeps happening, an extension may be blocking Google\'s reCAPTCHA script.</p>';
      grid.appendChild(msg);
      return;
    }
    if (!response.ok) {
      const msg = data.detail ? `${data.error}: ${data.detail}` : (data.error || `Server error ${response.status}`);
      throw new Error(msg);
    }

    const { mock, serial, similarResults } = data;
    // Only the sports turned on; says so when a testing sport is what came back.
    const sportView = _sportFilterResults(Array.isArray(data.results) ? data.results : []);
    const results = sportView.results;
    _showSportNote(sportView);
    currentResults = results;
    _searchIdentity = data.cardIdentity || null;
    currentResultMode = effectiveMode;
    recordPriceHistory(query, results);
    // A sold search may have consumed a free allowance unit — refresh the pill.
    if (effectiveMode === 'sold') refreshSoldUsage();

    // Reset pagination state for the new search
    _searchPaging = {
      query,
      mode: effectiveMode,
      offset: data.offset || 0,
      hasMore: !!data.hasMore,
      fetching: false,
    };

    // Check for rate limiting
    if (data.rateLimited || data.soldUnavailable) {
      if (!fallback) return performSearch(query, { fallback: true });
      meta.classList.add('hidden');
      const msg = document.createElement('div');
      msg.className = 'no-listings-box';
      msg.innerHTML = '<div class="no-listings-icon">&#9888;&#65039;</div><h3>Sold Search Temporarily Unavailable</h3><p>Sold price search is temporarily unavailable. In the meantime, use For Sale mode to search active listings.</p>';
      grid.appendChild(msg);
      return;
    }

    // No "estimated value" box here either: see the direct search above.
    // Sales of the same card at other print runs are still listed below
    // (similarResults), as sales rather than as a price.

    // Stats bar
    if (results.length > 0) {
      renderStatsBar(isSold ? _withoutDroppedOffers(results) : results, isSold);
      sortControls.classList.remove('hidden');
      document.querySelectorAll('.sort-btn').forEach(b => b.classList.remove('active'));
      document.querySelector('.sort-btn[data-sort="default"]').classList.add('active');
    }

    const mockBadge = mock ? ' <span class="mock-badge">DEMO DATA</span>' : '';
    const listingWord = isSold ? 'sold listing' : 'listing';
    meta.innerHTML = `${results.length} ${listingWord}${results.length !== 1 ? 's' : ''} for &ldquo;${escHtml(query)}&rdquo;${mockBadge}${_metaAlertBtn(query)}`;
    meta.classList.remove('hidden');

    if (results.length === 0) {
      // Show "No Listings" box instead of plain text
      const noBox = document.createElement('div');
      noBox.className = 'no-listings-box';
      const serialLabel = serial ? ` /${serial}` : '';
      noBox.innerHTML = `
        <div class="no-listings-icon">&#128269;</div>
        <h3>No Listings Found</h3>
        <p>No ${isSold ? 'recent sold listings' : 'listings'} found for &ldquo;${escHtml(query)}&rdquo;${serialLabel ? ` numbered <strong>${escHtml(serialLabel.trim())}</strong>` : ''}.</p>
      `;
      grid.appendChild(noBox);

      // Show similar numbered cards if available
      if (similarResults && similarResults.length > 0) {
        similarTitle.textContent = `Similar Numbered Cards${serial ? ` (other than /${serial})` : ''}`;
        similarGrid.innerHTML = '';
        similarResults.forEach((item, i) => {
          const card = buildCard(item, { showPrintRun: true });
          card.style.animationDelay = _cardDelay(i);
          similarGrid.appendChild(card);
        });
        similarSection.classList.remove('hidden');
      }
    } else {
      if (isSold) {
        renderGradeGroups(grid, _withoutDroppedOffers(results));
      } else {
        results.forEach((item, i) => {
          const card = buildCard(item);
          card.style.animationDelay = _cardDelay(i);
          grid.appendChild(card);
        });
        // Forsale Load More — uses /api/search offset that the initial
        // performSearch already consumed, so we pick up where it left off.
        _forsalePaging = {
          query,
          offset: data.nextOffset || (_searchPaging.offset || 0) + results.length,
          hasMore: !!_searchPaging.hasMore,
          fetching: false,
        };
        if (_forsalePaging.hasMore) addForsaleLoadMore(grid);
      }
      if (isSold) {
        loadGradePanel(query);
        buildGradeFilter();
        buildParallelFilter(query);
      }

      // Also show similar cards below if serial search returned both
      if (serial && similarResults && similarResults.length > 0) {
        similarTitle.textContent = `Other Numbered Cards`;
        similarGrid.innerHTML = '';
        similarResults.forEach((item, i) => {
          const card = buildCard(item, { showPrintRun: true });
          card.style.animationDelay = _cardDelay(i);
          similarGrid.appendChild(card);
        });
        similarSection.classList.remove('hidden');
      }
    }

    // Soft note: we fell back to live For-Sale listings because sold data
    // wasn't available for this user. Pin it above the results.
    if (fallback) {
      const note = document.createElement('div');
      note.className = 'sold-fallback-note';
      note.innerHTML = `<span class="sold-fallback-icon">&#128161;</span> <span>Showing <strong>live asking prices</strong> for &ldquo;${escHtml(query)}&rdquo;. Sold price history is temporarily unavailable.</span>`;
      grid.insertBefore(note, grid.firstChild);
    }
    _placeResultsAd();

  } catch (err) {
    if (err.superseded || _searchStale(seq)) return;
    errorMsg.textContent = `Error: ${err.message}`;
    errorMsg.classList.remove('hidden');
  } finally {
    // A fallback retry is a newer search: it owns the loader from here.
    if (!_searchStale(seq)) { _endSearch(seq); renderBcwBanner(); }
  }
}

// ---- Grade Value Panel ----
async function loadGradePanel(query) {
  const panel   = document.getElementById('grade-panel');
  const body    = document.getElementById('grade-panel-body');
  const loading = document.getElementById('grade-panel-loading');

  panel.classList.remove('hidden');
  loading.classList.remove('hidden');
  body.innerHTML = '';

  try {
    const grader = (document.getElementById('grading-grader') || {}).value || 'PSA';
    const feeIn = ((document.getElementById('grading-fee') || {}).value || '').trim();
    try { localStorage.setItem('gradingPrefs', JSON.stringify({ grader, fee: feeIn })); } catch (_) { /* private mode */ }
    const res  = await authFetch(`/api/grading-advisor?q=${encodeURIComponent(query)}&grader=${encodeURIComponent(grader)}${feeIn ? '&fee=' + encodeURIComponent(feeIn) : ''}`);
    const data = await res.json();
    if (res.status === 402 && data && data.limitReached) {
      loading.classList.add('hidden');
      refreshSoldUsage();
      body.innerHTML = '<span style="color:var(--text-muted);font-size:0.8rem">Daily sold-search limit reached &mdash; resets tomorrow.</span>';
      return;
    }
    if (!res.ok) throw new Error(data.error);

    const { grades } = data;
    const fmt = v => v != null ? `$${v.toFixed(2)}` : '—';

    const entries = [
      { label: 'Raw',    stats: grades.raw,   color: 'var(--text-secondary)' },
      { label: 'PSA 8',  stats: grades.psa8,  color: '#f59e0b' },
      { label: 'PSA 9',  stats: grades.psa9,  color: '#3b82f6' },
      { label: 'PSA 10', stats: grades.psa10, color: 'var(--accent)' },
    ];

    body.innerHTML = entries.map(({ label, stats, color }) => `
      <div class="grade-chip">
        <span class="grade-chip-label" style="color:${color}">${label}</span>
        <span class="grade-chip-price">${stats ? fmt(stats.median) : '—'}</span>
        ${stats ? `<span class="grade-chip-sales">${stats.sales} sales</span>` : '<span class="grade-chip-sales">no data</span>'}
      </div>
    `).join('');
  } catch {
    body.innerHTML = '<span style="color:var(--text-muted);font-size:0.8rem">Could not load grade data</span>';
  } finally {
    loading.classList.add('hidden');
  }
}

// ---- Price Chart ----

// ---- Team Colors ----
const TEAM_COLORS = {
  mahomes: '#E31837', chiefs: '#E31837',
  brady: '#002244', patriots: '#002244',
  jefferson: '#4F2683', vikings: '#4F2683',
  allen: '#00338D', bills: '#00338D',
  burrow: '#FB4F14', bengals: '#FB4F14',
  chase: '#FB4F14',
  lamb: '#003594', cowboys: '#003594',
  jackson: '#241773', ravens: '#241773',
  purdy: '#AA0000', niners: '#AA0000',
  eagles: '#004C54',
  hurts: '#004C54',
  stroud: '#03202F', texans: '#03202F',
  '49ers': '#AA0000',
};

function getTeamColor(title) {
  const lower = (title || '').toLowerCase();
  for (const [key, color] of Object.entries(TEAM_COLORS)) {
    if (lower.includes(key)) return color;
  }
  return '#52b788';
}

// ---- Date helpers ----
// Whole calendar days from a sale date to today, in the visitor's own
// calendar. A bare "2026-09-29" parsed as a timestamp is midnight UTC, which
// is the evening before in the US, so it read a day off either way.
function _calendarDaysSince(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || '').slice(0, 10));
  if (!m) return null;
  const now = new Date();
  return Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400000);
}

function timeAgo(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return '';
  const cal = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr)) ? _calendarDaysSince(dateStr) : null;
  const days = cal != null ? Math.max(0, cal) : Math.floor((Date.now() - date.getTime()) / 86400000);
  if (days === 0) return 'today';
  if (days === 1) return '1 day ago';
  if (days < 7) return `${days} days ago`;
  const weeks = Math.floor(days / 7);
  if (weeks === 1) return '1 week ago';
  if (weeks < 5) return `${weeks} weeks ago`;
  const months = Math.floor(days / 30);
  if (months === 1) return '1 month ago';
  return `${months} months ago`;
}

// ---- Grade helpers ----
//
// The browser's copy of the grade reader, and it has to agree with
// grade-core.js on the server. This function decides which sales a shopper sees
// grouped under "Raw / Ungraded"; grade-core decides which sales the price
// chart calls raw. When the two disagree the same page contradicts itself, so
// grade-core.test.js asserts the grader lists below match character for
// character.
//
// WHAT WAS WRONG. This knew four graders where the server knows fifteen, and
// had no idea what "GRADED", "SLABBED" or a cert number meant. A Beckett, HGA,
// CSG, GMA or KSA slab therefore landed in Raw / Ungraded, at slab prices,
// beside loose cards — which is the exact complaint that started this work.
//
// It also matched on bare substrings, so 'BGS' was safe but adding the other
// eleven that way would have been a disaster: 'gma' sits inside "Magmatic" and
// "Enigma", 'isa' inside "Isaiah", 'mnt' inside "USMNT". The boundaries below
// are on LETTERS rather than \b, so a digit may follow a grader ("PSA10", the
// commonest way a slab is listed) while a letter may not.
// Kept in step with grade-core.js by grade-core.test — BVG (Beckett Vintage
// Grading) was added there after the raw-filter diagnostic found 102 sales
// carrying it, and a browser list one short would badge those as Ungraded.
const APP_GRADERS = ['PSA', 'BGS', 'BVG', 'BCCG', 'BECKETT', 'SGC', 'CGC', 'CSG',
                     'HGA', 'TAG', 'ISA', 'GMA', 'KSA', 'AGS', 'RCG', 'MNT', 'AGC'];
// Small third-party graders: slabs only with a grade number right after the
// name and never inside a card code. Same list as grade-core.js MINOR_GRADERS.
const APP_MINOR_GRADERS = ['ASG', 'CCG', 'MBA', 'MPE', 'MCG', 'DSG', 'PGI', 'WCG', 'PGS', 'GAI',
                           'UCG', 'SCD', 'GSG', 'CGA', 'SCG', 'FCG', 'CGS', 'BCG', 'ICG', 'PSG',
                           'DCG', 'APG', 'EGS', 'FGS', 'ACE', 'PTA', 'TFG'];
const APP_GRADER_RE = new RegExp(`(?<![A-Za-z])(${APP_GRADERS.concat(APP_MINOR_GRADERS).join('|')})(?![A-Za-z])`, 'gi');
// The number belonging to THIS grader. '/' is excluded along with the digits
// because a number in front of a slash is a print run: "LAUNDRY TAG 1/1" is a
// one-of-one patch card, not a card graded 1.
// Same as grade-core.js GRADE_AFTER, dual-graded slabs included ("BGS 9/10" = card 9).
const APP_GRADE_AFTER = /^[\s._#:-]*(?:gem\s*|gm\s?(?=\d))?(?:mt|mint)?[\s._#:-]*(10(?:\.0)?|[1-9](?:\.5)?)(?:\s*\/\s*(?:auto\s*)?(?:10|[5-9](?:\.5)?)(?![\d./])|(?![\d./]))/i;
// TAG is a grading company and also a part of a card — the manufacturer's tag
// cut from a jersey, which is usually the most valuable card in the product.
// See grade-core.js: measured over 30 days, every common "graded card with no
// grader in the title" was one of these.
const APP_TAG_QUALIFIER = /(laundry|jersey|dual|quad|triple|jumbo|nike|shield|brand|size|name|price|hang|woven|patch|logo|manufacturer)[\s-]*$/i;
const APP_RAW_RE = /\b(raw|ungraded|not\s+graded|no\s+grade)\b/i;
const APP_SLAB_RE = /\b(slab(bed)?|graded|encapsulated|pop\s*\d|cert(ification|ificate|ified)?\s*#?\s*\d)/i;
// The label's own wording with no grader named ("GEM MT 10", "MINT 9"): the
// slab is in the photo, not the text. Same patterns as grade-core.js, checked
// character for character by grade-core.test.
const APP_LABEL_GRADE_RE = /(?<![a-z])(gem\s*-?\s*mint|gem\s*-?\s*mt|gem(?:\s+elite)?|(?<!gem\s*-?\s*)mint|nm\s*-?\s*mt\+?|near\s+mint\s*-?\s*mint|pristine)\s*(10|[1-9](?:\.5)?)(?![\d./%])|(?<![\d./#])10\s+gem(?![a-z])|(?<![a-z])(?<![#-]\s?)gm\s?10(?![\d./%])|\bblack\s+label\b/i;
const APP_HOPE_RE = /\b(candidate|potential|could|would|should|ready|worthy|possible|looks?|like)\b/i;

function detectGrade(title) {
  const t = String(title || '');
  // An explicit raw claim outranks a grader mention, so "raw, PSA 10 candidate"
  // stays where it belongs.
  if (APP_RAW_RE.test(t)) return 'Raw / Ungraded';

  APP_GRADER_RE.lastIndex = 0;
  let m;
  while ((m = APP_GRADER_RE.exec(t)) !== null) {
    let grader = m[1].toUpperCase();
    const g = APP_GRADE_AFTER.exec(t.slice(m.index + m[1].length));
    const num = g ? g[1].replace(/\.0$/, '') : null;
    // A bare "tag", or one with a qualifier in front of it, is cloth. Skipped
    // rather than returned, because a title can name a laundry tag and then a
    // real grader — "Laundry Tag ... PSA 10".
    if (grader === 'TAG' && (num === null || APP_TAG_QUALIFIER.test(t.slice(0, m.index)))) continue;
    if (APP_MINOR_GRADERS.includes(grader)) {
      const tail = t.slice(m.index + m[1].length + (g ? g[0].length : 0));
      if (num === null || /#\s*$/.test(t.slice(0, m.index)) || /^-[A-Za-z0-9]/.test(tail)) continue;
      return 'Graded (other)';
    }
    if (grader === 'BECKETT') grader = 'BGS';   // the same company, two names
    if (grader === 'PSA') {
      return num === '10' ? 'PSA 10' : num === '9.5' ? 'PSA 9.5'
           : num === '9' ? 'PSA 9' : num === '8' ? 'PSA 8' : 'PSA Other';
    }
    // Each top grade is its own market, and everything under them is one
    // "Other" group, as PSA has always been. A single "BGS" group used to hold
    // 9s, 8.5s and a 7.5 Marino at a quarter of their price, so its price
    // described none of them; "SGC" and "CGC" put a 10 with a 5 the same way.
    if (grader === 'BGS') {
      if (num === '10' || /BGS\s*PRISTINE/i.test(t)) return 'BGS 10';
      return num === '9.5' ? 'BGS 9.5' : num === '9' ? 'BGS 9'
           : num === '8.5' ? 'BGS 8.5' : num === '8' ? 'BGS 8' : 'BGS Other';
    }
    if (grader === 'SGC' || grader === 'CGC') {
      return num === '10' ? `${grader} 10` : num === '9.5' ? `${grader} 9.5`
           : num === '9' ? `${grader} 9` : `${grader} Other`;
    }
    // Named, real, and not one of the five the page prices separately. Its own
    // group rather than folded into Raw — these are slabs, and slab money in a
    // raw group is the whole problem.
    return 'Graded (other)';
  }
  // Says it is in a holder without saying who put it there.
  if (APP_SLAB_RE.test(t)) return 'Graded (other)';
  if (APP_LABEL_GRADE_RE.test(t) && !APP_HOPE_RE.test(t)) return 'Graded (other)';
  return 'Raw / Ungraded';
}

// A sale's grade group: its title's, unless the title reads raw and the
// server says its photo shows a slab (photo-slab-core.js). The photo cannot
// say whose slab or what grade, so it joins the slabs the title cannot name.
function itemGrade(item) {
  const g = detectGrade(item && item.title);
  return g === 'Raw / Ungraded' && item && item.photoGraded ? 'Graded (other)' : g;
}

const GRADE_ORDER = ['Raw / Ungraded', 'PSA 10', 'PSA 9.5', 'PSA 9', 'PSA 8', 'PSA Other',
  'BGS 10', 'BGS 9.5', 'BGS 9', 'BGS 8.5', 'BGS 8', 'BGS Other',
  'SGC 10', 'SGC 9.5', 'SGC 9', 'SGC Other', 'CGC 10', 'CGC 9.5', 'CGC 9', 'CGC Other', 'Graded (other)'];

// Ranking for the "Grade" sort — best grade first, raw/ungraded last.
const GRADE_SORT_DESC = ['PSA 10', 'BGS 10', 'SGC 10', 'CGC 10', 'PSA 9.5', 'BGS 9.5', 'SGC 9.5', 'CGC 9.5',
  'PSA 9', 'BGS 9', 'SGC 9', 'CGC 9', 'BGS 8.5', 'PSA 8', 'BGS 8',
  'PSA Other', 'BGS Other', 'SGC Other', 'CGC Other', 'Graded (other)', 'Raw / Ungraded'];
function gradeSortRank(item) {
  const i = GRADE_SORT_DESC.indexOf(itemGrade(item));
  return i < 0 ? GRADE_SORT_DESC.length : i;
}

function groupByGrade(results) {
  const groups = {};
  for (const item of results) {
    const grade = itemGrade(item);
    if (!groups[grade]) groups[grade] = [];
    groups[grade].push(item);
  }
  return GRADE_ORDER.filter(g => groups[g]?.length > 0).map(g => ({ grade: g, items: groups[g] }));
}

let _gradeGroups = [];
let _gradeShown = {};
let _gradeContainers = {};
// Pagination state for "Show more from eBay" — populated by performSearch.
let _searchPaging = { query: '', mode: '', offset: 0, hasMore: false, fetching: false };

// Every listing a search returns is shown in the one list. There used to be a
// collapsed second section, "Other cards matching your search", for listings the server read as a
// different card or the checklist could not place. In use it held the right
// card nearly every time, so it hid good comps behind a click; it is gone.
// What the server read the search as ({ parallel, kind, printRun }), from the
// last sold search's cardIdentity; null when it did not split the results.
let _searchIdentity = null;
let _versionCtx = null;

function renderGradeGroups(grid, results) {
  return _renderGradeGroupsInto(grid, results);
}

function _renderGradeGroupsInto(grid, results) {
  _diagMark('grade-groups');
  _gradeGroups = groupByGrade(results);
  _gradeShown = {};
  _gradeContainers = {};
  let cardIndex = 0;

  for (const group of _gradeGroups) {
    const isRaw = group.grade === 'Raw / Ungraded';
    const initialLimit = isRaw ? 15 : 3;

    const avgPrice = group.items.map(i => parseFloat(i.price)).filter(p => p > 0).reduce((s, p, _, a) => s + p / a.length, 0);
    const header = document.createElement('div');
    header.className = 'grade-section-header';
    header.innerHTML = `<span class="grade-label">${escHtml(group.grade)}</span><span class="grade-meta">${group.items.length} sale${group.items.length !== 1 ? 's' : ''}${avgPrice > 0 ? ` &middot; avg $${avgPrice.toFixed(2)}` : ''}</span>`;
    grid.appendChild(header);

    const container = document.createElement('div');
    container.style.display = 'contents';
    grid.appendChild(container);
    _gradeContainers[group.grade] = container;

    const shown = group.items.slice(0, initialLimit);
    _gradeShown[group.grade] = shown.length;
    for (const item of shown) {
      const card = buildCard(item);
      card.style.animationDelay = _cardDelay(cardIndex);
      container.appendChild(card);
      cardIndex++;
    }
  }

  updateLoadMoreButton(grid);
}

// ---- Parallel classification ----
// Assigns each sold listing to a parallel from the matched checklist product.
// The checklist is the source of truth: 93% of its ~4,000 parallel names are
// multi-word ("Neon Green Pulsar", "Green Ice"), so matching a single colour
// token would collapse hundreds of distinct parallels — and their very
// different prices — into one bucket. We match the longest phrase first and
// only on word boundaries.

// Stripped from titles before matching so a team name never reads as a
// colour parallel ("Green Bay Packers" -> Green). Longest first: the
// full club name has to go before the city half of it.
const PARALLEL_STRIP_TEAMS = [
  'arizona cardinals', 'atlanta falcons', 'baltimore ravens', 'buffalo bills',
  'carolina panthers', 'chicago bears', 'cincinnati bengals', 'cleveland browns',
  'dallas cowboys', 'denver broncos', 'detroit lions', 'green bay packers',
  'houston texans', 'indianapolis colts', 'jacksonville jaguars', 'kansas city chiefs',
  'las vegas raiders', 'los angeles chargers', 'los angeles rams', 'miami dolphins',
  'minnesota vikings', 'new england patriots', 'new orleans saints', 'new york giants',
  'new york jets', 'philadelphia eagles', 'pittsburgh steelers', 'san francisco 49ers',
  'seattle seahawks', 'tampa bay buccaneers', 'tennessee titans', 'washington commanders',
  'green bay', 'kansas city', 'new england', 'new orleans', 'tampa bay', 'las vegas',
  'los angeles', 'san francisco', 'new york',
  // College teams with a colour in the name: rookie cards show the college,
  // and "Patrick Mahomes #403 Red Raiders" read as a Red parallel. A copy of
  // COLOR_TEAM_PHRASES in parallel-index-core.js, which this page cannot
  // load; a test holds this list to it.
  'red raiders', 'crimson tide', 'blue devils', 'mean green',
  'golden bears', 'golden gophers', 'golden hurricane', 'golden flashes',
  'golden eagles', 'golden knights', 'golden lions', 'golden griffins',
  'golden panthers', 'golden rams', 'scarlet knights', 'black knights',
  'blue raiders', 'blue hens', 'rainbow warriors', 'red wolves', 'red hawks',
  'redhawks', 'purple eagles', 'black bears', 'big red', 'syracuse orange',
  'red sea',
].sort((a, b) => b.length - a.length);

const _reEsc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Lowercase, drop the punctuation that splits names inconsistently between
// eBay titles and checklist entries ("A.J." vs "AJ", "Red, White and Blue"),
// and pad with spaces so every \b lookup has something to anchor against.
function _cleanForMatch(s) {
  return ' ' + String(s || '')
    .toLowerCase()
    .replace(/[.,'’]/g, '')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() + ' ';
}

// "Green Ice Prizms" -> "green ice"
// "Mirror Orange - /299 (#1-135), /199 (#136-200)" -> "mirror orange"
function _normalizeParallelName(name) {
  let s = String(name || '').toLowerCase();
  s = s.split(/–|—|\s-\s/)[0];   // drop trailing print-run annotations
  s = s.replace(/\(.*?\)/g, ' ');           // drop parentheticals
  s = s.replace(/\/\s*\d[\d,]*/g, ' ');     // drop "/299"
  // The product suffix carries no information — every parallel in the file has it.
  s = s.replace(/\b(prizms?|refractors?|parallels?|autographs?)\b/g, ' ');
  s = s.replace(/[.,'’]/g, '');
  s = s.replace(/[^a-z0-9\s-]/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

// Turn raw parallel names into regex matchers ordered longest-phrase-first,
// so "neon green pulsar" is tested before "green" and wins.
function _buildParallelMatchers(names) {
  const seen = new Set();
  const out = [];
  for (const raw of names) {
    const norm = _normalizeParallelName(raw);
    if (!norm || norm === 'base' || norm.length < 3) continue;
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push({ norm, label: _titleCase(norm) });
  }
  out.sort((a, b) =>
    b.norm.split(' ').length - a.norm.split(' ').length ||
    b.norm.length - a.norm.length);
  for (const t of out) {
    t.re = new RegExp('\\b' + _reEsc(t.norm).replace(/[\s-]+/g, '[\\s-]+') + '\\b');
  }
  return out;
}

// Used when the query matches no checklist product. Richer than the old
// colour-only list because it reuses the scanner's vocabulary (ice, pulsar,
// sparkle, mojo...), and still phrase-first.
let _fallbackMatchersCache = null;
function _fallbackParallelMatchers() {
  if (!_fallbackMatchersCache) {
    _fallbackMatchersCache = _buildParallelMatchers([
      ...SCAN_KEY_PARALLEL_PHRASES,
      ...SCAN_KEY_PARALLEL_WORDS,
      // Finishes the lists often leave out, so "Purple Shock" is not read as
      // plain Purple, nor "Blue Glitter" as Blue.
      ...VERSION_EXTRA_PARALLEL_WORDS,
    ]);
  }
  return _fallbackMatchersCache;
}

const _COLOUR_WORDS = new Set(['silver', 'gold', 'blue', 'green', 'red', 'purple', 'orange', 'pink', 'black', 'white',
  'aqua', 'teal', 'emerald', 'ruby', 'copper', 'bronze', 'yellow', 'neon', 'lime', 'magenta', 'maroon', 'platinum',
  'light', 'tri', 'color']);
const VERSION_EXTRA_PARALLEL_WORDS = ['press proof', 'die cut', 'x-fractor', 'xfractor', 'shock', 'glitter',
  'nebula', 'electricity', 'jazz', 'rocket', 'flex', 'vinyl', 'lime', 'magenta', 'maroon', 'platinum', 'fotl',
  'first off the line', 'wedges', 'checkerboard', 'stripes', 'hyper', 'negative', 'prism', 'geometric', 'speckle',
  'raywave', 'sepia', 'mini diamond'];

// Context for the active search: which matchers to use and which player name
// to blank out first (so "A.J. Green" never reads as a Green parallel).
let _parallelCtx = null;
let _parallelBuildToken = 0;

function _classifyParallel(title, ctx) {
  if (!ctx) return 'Base';
  let hay = _cleanForMatch(title);
  if (ctx.playerRe) hay = hay.replace(ctx.playerRe, ' ');
  for (const t of PARALLEL_STRIP_TEAMS) {
    hay = hay.replace(new RegExp('\\b' + _reEsc(t).replace(/\s+/g, '[\\s-]+') + '\\b', 'g'), ' ');
  }
  hay = hay.replace(/\s+/g, ' ');
  for (const t of ctx.matchers) if (t.re.test(hay)) return t.label;
  return 'Base';
}

// Classified once and cached on the result. "Load more" appends objects that
// were never in the snapshot, so classify lazily on first read too.
function _parallelOf(r) {
  if (!r) return 'Base';
  if (r._parallel === undefined) r._parallel = _classifyParallel(r.title, _parallelCtx);
  return r._parallel;
}

// ---- Versions: sold results grouped by the checklist card they are ----
//
// A sold search returns every listing that shares the query's words, so a
// search for a Silver Prizm comes back mixed with the base card, the other
// parallels, the player's inserts and autos. Where we hold the checklist for
// the product, each listing is tied to ONE of the player's cards in it (by
// card number when the title has one, otherwise by the insert's name or by
// autograph/relic words) and then to one of THAT set's parallels. The results
// are shown as one card per version, with its average price, above the comps.
//
// Only listings that can be tied to a checklist card count. One naming a card
// number the player does not have in this product, a parallel this set was
// never printed in, or nothing that separates two of his cards, is not
// guessed at: it goes to the collapsed section below the comps, where it is
// still one click away and a wrong call stays visible. (_versionCtx, the
// grouping state, is declared beside renderGradeGroups.)

const _VERSION_SUFFIX_RE = /\b(ii|iii|iv|jr|sr)\b/g;
function _versionName(s) {
  return _cleanForMatch(s).replace(_VERSION_SUFFIX_RE, ' ').replace(/\s+/g, ' ').trim();
}
const _AUTO_RE = /\b(auto|autos|autograph|autographs|autographed|signed|signature|signatures|penmanship|ink)\b/;
const _RELIC_RE = /\b(patch|patches|jersey|jerseys|relic|relics|memorabilia|swatch|materials?|mem)\b/;

function _setKind(name) {
  const n = _cleanForMatch(name);
  if (_AUTO_RE.test(n)) return 'auto';
  if (_RELIC_RE.test(n)) return 'relic';
  return 'base';
}

// Whether an insert code could stand for a set: its letters, in order, in the
// set's name and starting with its first letter ("DT" Downtown, "PB" Prizm
// Break, "PJ" Premier Jerseys).
function _codeFits(pre, c) {
  const w = c.setNorm.replace(/\s+/g, '');
  if (!pre || w[0] !== pre[0]) return false;
  let i = 0;
  for (const ch of w) if (ch === pre[i]) i++;
  return i === pre.length;
}

const _BASE_LIKE_SET_RE = /^(rookies?|rated rookies|veterans?|legends?|retired( players)?)$/i;

// A jumbo / oversized version: the same words the card page splits on.
const _OVERSIZE_RE = /\b(jumbos?|oversized?|over-sized?|box[\s-]?toppers?)\b/;

// Set names that describe nothing a title would single out.
const _GENERIC_SET_RE = /^(base|rookies?|veterans?|retired|legends?|base rookies?|rookies? and veterans?|inserts?)$/;
// Sellers mark a variation "variation", "var" or "SP".
const _VARIATION_RE = /\b(variations?|var|sp|ssp)\b/;

// Product lines a title names that the searched product is not. Not the
// words that are also parallels or inserts ("Prizm" Silver, "Black",
// "Playoff" Ticket, "Elite Series").
const _OTHER_PRODUCT_WORDS = ['optic', 'chrome', 'select', 'mosaic', 'contenders', 'clearly', 'certified', 'absolute',
  'phoenix', 'spectra', 'obsidian', 'immaculate', 'national treasures', 'flawless', 'origins', 'luminance', 'illusions',
  'zenith', 'chronicles', 'sapphire', 'cosmic', 'honors', 'prestige', 'gold standard', 'encased', 'playbook',
  'impeccable', 'plates patches', 'rookies stars', 'heritage', 'finest', 'stadium club', 'bowman'];
function _otherProductNamed(hay, prodNorm) {
  if (/\bpreview\b/.test(hay) && /\boptic\b/.test(prodNorm) && !/\bpreview\b/.test(prodNorm)) return true;
  for (const w of _OTHER_PRODUCT_WORDS) {
    if (prodNorm.includes(w)) continue;
    // Donruss's "Optic Preview", however it is worded ("Optic Rated Rookies
    // Preview").
    if (w === 'optic' && /\bpreview\b/.test(hay)) continue;
    if (new RegExp('\\b' + w + '\\b').test(hay)) return true;
  }
  return /\belite\b(?!\s+series)/.test(hay) && !/\belite\b/.test(prodNorm);
}

// Words that are right as written, however close to a vocabulary word.
const _TYPO_KEEP = new Set(['football', 'panini', 'donruss', 'rookie', 'rookies', 'rated', 'graded', 'insert', 'inserts',
  'prizm', 'prizms', 'chrome', 'optic', 'select', 'mosaic', 'topps', 'bowman', 'sports', 'cards', 'signed', 'texans',
  'giants', 'chiefs', 'raiders', 'chargers', 'bengals', 'bears', 'commanders', 'packers', 'eagles', 'steelers',
  'patriots', 'broncos', 'ravens', 'lions', 'jaguars', 'titans', 'saints', 'falcons', 'panthers', 'rams', 'colts',
  'cowboys', 'dolphins', 'vikings', 'browns', 'seahawks', 'cardinals', 'bills', 'jets', 'mint', 'gem', 'pristine',
  'preview', 'shock', 'hyper', 'scope', 'pandora', 'velocity', 'stars', 'glitter', 'rookie', 'retro', 'kings']);
// Sellers type fast: "Sliver" for Silver, "Prizim", "Refactor", "Draft
// Licks". A word of five letters or more that is not in the vocabulary but is
// one letter off a word that is (a letter wrong, missing, extra, or two
// swapped) is read as that word. Shorter words are left alone: at four
// letters too many real words sit one letter apart.
function _fixTypos(hay, vocab) {
  const near = (a, b) => {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length > b.length) i++;
      else if (a.length < b.length) j++;
      else if (a[i + 1] === b[j] && a[i] === b[j + 1]) { i += 2; j += 2; }   // swapped pair
      else { i++; j++; }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  };
  return hay.replace(/[a-z]{5,}/g, (w) => {
    if (vocab.has(w) || _TYPO_KEEP.has(w)) return w;
    // A plural is not a typo: "football" is not the "Footballs" parallel.
    if (vocab.has(w + 's') || vocab.has(w.replace(/s$/, '')) || vocab.has(w.replace(/es$/, ''))) return w;
    for (const v of vocab) if (v[0] === w[0] || v[1] === w[1]) { if (near(w, v)) return v; }
    return w;
  });
}

// The player's cards in the product, each with its own parallel matchers.
function _buildVersionCtx(product, player, query) {
  if (!product || !Array.isArray(product.sets) || !player || player.length < 3) return null;
  const want = _versionName(player);
  if (!want) return null;
  const cards = [];
  for (const set of product.sets) {
    for (const c of set.cards || []) {
      const who = _versionName(c.player || '');
      if (!who || !(who === want || who.includes(want) || want.includes(who))) continue;
      // "Red, White and Blue" is sold as "Red White Blue": the joining words
      // carry nothing, and left in they let the shorter "Blue" win.
      const names = [];
      for (const par of set.parallels || []) {
        if (!par || !par.name) continue;
        for (const n of [par.name, ...(par.aliases || [])]) names.push(n.replace(/\s*(,|&|\band\b)\s*/gi, ' '));
      }
      const setNorm = _versionName((set.name || '').replace(/\b(base set|set|prizms?)\b/gi, ' '));
      cards.push({
        set: set.name || '',
        setNorm,
        // A set name that says something ("Prizmatic", "Rookie Introduction",
        // "Downtown") can be matched in a title; "Rookies" or "Base" cannot.
        // Each word with or without its plural "s": sellers write "Rated
        // Rookie" for the Rated Rookies set, "Downtowns" for Downtown.
        setRe: setNorm.length >= 4 && !_GENERIC_SET_RE.test(setNorm)
          ? new RegExp('\\b' + setNorm.split(/\s+/).map(w => _reEsc(w.replace(/(?<=[a-z]{3})s$/, '')) + 's?').join('[\\s-]+') + '\\b') : null,
        variation: /\bvariations?\b/.test(setNorm),
        // The rookie run of the base set is often filed as its own "insert"
        // ("Rated Rookies", Mosaic's "Rookies"); it is still the base card.
        base: /^base\b/i.test(set.name || '') || set.category === 'base' || _BASE_LIKE_SET_RE.test(set.name || ''),
        // How much a title that names no set means this one: the product's
        // own base run (Base Set, Rookies, Rated Rookies) most, then other
        // base-category sets, then inserts and parallel runs ("Season Stat
        // Line", "Red", "Rated Rookies Premium"), which a title names.
        primary: (/^base\b/i.test(set.name || '') || _BASE_LIKE_SET_RE.test(set.name || '')) && !/\bvariations?\b/i.test(set.name || '') ? 3
          : set.category === 'base' ? 2 : 0,
        number: String(c.number || '').replace(/^#/, '').toLowerCase(),
        player: c.player || player,
        kind: _setKind(set.name || ''),
        matchers: _buildParallelMatchers(names),
      });
    }
  }
  if (!cards.length) return null;
  // The words a title is read for, to put right a letter-off spelling.
  const vocab = new Set();
  for (const c of cards) {
    for (const w of c.setNorm.split(/\s+/)) if (w.length >= 5) vocab.add(w);
    for (const m of c.matchers) for (const w of m.norm.split(/\s+/)) if (w.length >= 5) vocab.add(w);
  }
  for (const m of _fallbackParallelMatchers()) for (const w of m.norm.split(/\s+/)) if (w.length >= 5) vocab.add(w);
  for (const w of ['prizm', 'refractor', 'rookie', 'rookies', 'draft', 'picks', 'variation', 'autograph']) vocab.add(w);
  return {
    vocab,
    productName: product.name || '',
    // The searched player, as the Market tab's player index knows them.
    player,
    year: product.year || '',
    cards,
    playerRe: new RegExp('\\b' + _reEsc(want).replace(/\s+/g, '[\\s-]+') + '\\b', 'g'),
    // Parallel words from any product. A title naming one that this card's
    // set does not list is a card we cannot confirm.
    generic: _fallbackParallelMatchers(),
  };
}

// Which of the player's cards, and which of its parallels, a title is.
// Returns { key, card, parallel } or null when it cannot be told.
function _matchVersion(title, ctx) {
  if (!ctx) return null;
  let hay = _cleanForMatch(title).replace(ctx.playerRe, ' ');
  for (const t of PARALLEL_STRIP_TEAMS) {
    hay = hay.replace(new RegExp('\\b' + _reEsc(t).replace(/\s+/g, '[\\s-]+') + '\\b', 'g'), ' ');
  }
  hay = hay.replace(/\band\b/g, ' ').replace(/\s+/g, ' ');
  if (ctx.vocab) hay = _fixTypos(hay, ctx.vocab);

  // 1. The card.
  //
  // Several of his cards can share a number (base #325, its variation and its
  // autograph are all #325; Color Blast and Prizmatic are both #3), so a
  // number narrows the field rather than deciding it, and the rest of the
  // title — the set it names, auto or relic words, "variation" — picks
  // among what is left. Two sets still standing is a card we cannot tell.
  const kind = _AUTO_RE.test(hay) ? 'auto' : _RELIC_RE.test(hay) ? 'relic' : 'base';
  let wantsVar = _VARIATION_RE.test(hay);
  const narrow = (cands) => {
    const bySet = new Map();
    for (const c of cands) if (!bySet.has(c.set)) bySet.set(c.set, c);
    let list = [...bySet.values()];
    if (list.length <= 1) return list;
    const named = list.filter(c => c.setRe && c.setRe.test(hay)).sort((x, y) => y.setNorm.length - x.setNorm.length);
    if (named.length) {
      // "Rated Rookie ... Holo Prizm Variation": the variation of the named set.
      const v = wantsVar && !named[0].variation && list.find(c => c.variation && c.setNorm.startsWith(named[0].setNorm));
      return [v || named[0]];
    }
    const ofKind = list.filter(c => c.kind === kind);
    if (ofKind.length) list = ofKind;
    const ofVar = list.filter(c => c.variation === wantsVar);
    if (ofVar.length) list = ofVar;
    // Still more than one, and the title names none of them: the product's
    // base run, when exactly one candidate is it.
    if (list.length > 1) {
      const top = Math.max(...list.map(c => c.primary || 0));
      const tops = list.filter(c => (c.primary || 0) === top);
      if (top > 0 && tops.length === 1) { tops[0]._byPrimary = true; return tops; }
    }
    return list;
  };

  // A sibling product: "2023 Select Draft Picks" is not 2023 Select, and its
  // #2 is a different card from Select's #2.
  const prodNorm = _cleanForMatch(ctx.productName);
  for (const w of ['draft picks', 'collegiate', 'deca', 'update']) {
    if (hay.includes(w) && !prodNorm.includes(w)) return null;
  }
  // "DP" is how sellers shorten Draft Picks.
  if (/\bdp\b/.test(hay) && !prodNorm.includes('draft picks')) return null;
  // Another product line named in the title: "Optic" in a Donruss search,
  // "Chrome" in a Topps one, "Clearly", "Elite". Donruss's own "Optic
  // Preview" parallels are the exception; and the other way about, an Optic
  // search's "Optic Preview" is a Donruss card.
  if (_otherProductNamed(hay, prodNorm)) return null;

  let card = null;
  let noNumberPrimary = false;
  let raw = (String(title).match(/#\s*([a-z0-9]+(?:-[a-z0-9]+)*)/i) || [])[1] || '';
  // A number written without its "#" ("2023 Donruss 339 CJ Stroud"), when
  // it is one of his numbers here and is not a year, a grade, a print run
  // or a serial ("12/99").
  if (!raw) {
    const nums = new Set(ctx.cards.map(c => c.number).filter(n => /^\d+$/.test(n)));
    // Grades in every form sellers write them: "PSA 10", "PSA GEM MT 10",
    // "Mint 9", "(10)". Two digits at least, and never 10: a lone "2" or
    // "10" is far more often a count or a grade than a card number.
    const bare = String(title)
      .replace(/\b(psa|bgs|sgc|cgc|csg|hga|tag|beckett|graded?)\b(\s+[a-z-]+){0,3}\s*\d+(\.\d)?/gi, ' ')
      .replace(/\b(gem|mint|mt|nm|ex|vg|pristine)\s*\d+(\.\d)?/gi, ' ')
      .replace(/\(\s*\d+(\.\d)?\s*\)/g, ' ')
      .replace(/\d+\s*\/\s*\d+|\/\s*\d+/g, ' ').match(/(?:^|\s)(\d{2,3})(?=\s|$)/g) || [];
    const hit = bare.map(x => x.trim()).find(n => +n !== 10 && nums.has(String(+n)));
    if (hit) raw = String(+hit);
  }
  const flat = (x) => x.toLowerCase().replace(/-/g, '').replace(/^([a-z]*)0+(?=\d)/, '$1');
  // "#DT-39", "#RI-5", "#K41": the letters are the insert's code, the
  // checklist keeps the number alone. "#RG-JDS" has no number at all.
  const code = /^([a-z]+)-?(\d+)$/i.exec(raw);
  if (/\d/.test(raw)) {
    let cands = ctx.cards.filter(c => flat(c.number) === flat(raw));
    // "#325b" / "#325A": the variation of #325, where the list has no 325b.
    const lettered = /^(\d+)[a-z]$/i.exec(raw);
    if (!cands.length && lettered) {
      cands = ctx.cards.filter(c => flat(c.number) === lettered[1]);
      if (cands.length) wantsVar = true;
    }
    // "#74TF-12" for the list's "F-12": the same number, and the list's
    // letters at the end of the title's code.
    const coded = /^([a-z0-9]*?[a-z]+)-?(\d+)$/i.exec(raw);
    if (!cands.length && coded) {
      const letters = coded[1].toLowerCase().replace(/\d/g, '');
      cands = ctx.cards.filter(c => {
        const m = /^([a-z]+)(\d+)$/.exec(flat(c.number));
        return m && String(+m[2]) === String(+coded[2]) && letters.endsWith(m[1]);
      });
    }
    if (!cands.length && code) {
      const pre = code[1].toLowerCase(), n = String(+code[2]);
      cands = ctx.cards.filter(c => flat(c.number) === n);
      // Keep the sets the code could stand for: its letters, in order, in the
      // set's name and starting with its first letter ("DT" Downtown, "PB"
      // Prizm Break, "ND" NFL Debut). Nothing fitting means nothing to drop.
      const fits = cands.filter(c => _codeFits(pre, c));
      if (fits.length) cands = fits;
    }
    // The checklist and the card can number the same insert differently
    // (NFL Debut "#ND-3" is 383 in the list); a set the title names settles it.
    // Not the base run: its numbers are the ones a title gets right, so
    // "Rated Rookie #244" in a search for his #339 is some other product's.
    if (!cands.length) cands = ctx.cards.filter(c => c.setRe && c.setRe.test(hay) && !(c.primary > 0));
    if (!cands.length) return null;                 // not his card in this product
    const left = narrow(cands);
    if (left.length !== 1) return null;
    card = left[0];
  } else {
    // An insert named in the title, longest name first.
    const named = ctx.cards
      .filter(c => c.setRe && c.setRe.test(hay))
      .sort((x, y) => y.setNorm.length - x.setNorm.length);
    if (named.length) card = named[0];
    // A coded number with no digits ("#PJ-CJS", "#RG-JDS") is an insert's:
    // its first part is the insert's code, and it is never the base card.
    else if (raw) {
      const pre = raw.includes('-') ? raw.split('-')[0].toLowerCase() : '';
      const fits = pre ? narrow(ctx.cards.filter(c => !c.base && _codeFits(pre, c))) : [];
      if (fits.length !== 1) return null;
      card = fits[0];
    }
    else {
      // Otherwise the kind of card the title describes, if he has exactly one.
      const pool = narrow(ctx.cards.filter(c => kind === 'base' ? c.base && c.kind === 'base' : c.kind === kind));
      if (pool.length !== 1) return null;
      card = pool[0];
      // Chosen as the base run among several, from a title with no number:
      // only on the word of a parallel that run lists, or "Rated Rookie".
      // "My House" with no number is an insert the list may not hold.
      if (card._byPrimary) noNumberPrimary = true;
    }
  }

  // An autograph is always its own set; a title saying "auto" that landed on
  // a set without one is some other card.
  if (kind === 'auto' && card.kind !== 'auto') return null;

  // 2. The parallel. The set's own name comes out first — "Prizmatic" and
  // "Neon Icons" are sets whose names are also parallel words. Then the
  // title's parallel words are read against the set's list and, for what the
  // list does not name ("Orange Disco", "Green Wave"), the wider vocabulary:
  // the card is confirmed, so an unlisted version is labelled as sold rather
  // than dropped. "Holo" alone is not a version — sellers write "Silver Holo
  // Prizm" for the plain Silver.
  let pHay = hay;
  if (card.setRe) pHay = pHay.replace(new RegExp(card.setRe.source, 'g'), ' ');
  const found = [];
  for (const m of [...card.matchers, ...ctx.generic]) {
    const re = new RegExp(m.re.source, 'g');
    let r;
    while ((r = re.exec(pHay))) {
      found.push({ at: r.index, len: r[0].length, norm: m.norm, label: m.label, listed: card.matchers.includes(m) });
    }
  }
  // Longest first, listed names before generic ones; keep what does not overlap.
  found.sort((x, y) => y.len - x.len || (y.listed - x.listed));
  const taken = [];
  for (const f of found) {
    if (taken.some(t => f.at < t.at + t.len && t.at < f.at + f.len)) continue;
    if (taken.some(t => t.norm === f.norm)) continue;
    taken.push(f);
  }
  taken.sort((x, y) => x.at - y.at);
  // "Holo" beside another word is that word's finish ("Silver Holo"); alone,
  // it is a version only where the set lists one (Optic's Holo).
  let words = taken.filter(t => t.norm !== 'holo' || (taken.length === 1 && t.listed));
  // "Silver" beside another parallel is its shine (owner, Oct 2026): a Prizm
  // Red White Blue is silvery anyway, and "Red White Blue Silver" was made a
  // version of its own. Unless the set lists the pairing as one name. The
  // server's grouping key does the same (parallel-index-core.js parallelKey).
  // Word by word: Donruss lists "Press Proof Silver Die-Cut", where Silver is
  // the colour that tells it from the Gold one, and that stays.
  if (words.length > 1 && words.some(w => w.norm === 'silver')) {
    const rest = new Set(words.filter(w => w.norm !== 'silver').flatMap(w => w.norm.split(' ')));
    const listsIt = card.matchers.some(m => {
      const t = m.norm.split(' ');
      return t.length > 1 && t.includes('silver') && t.some(x => rest.has(x)) && t.every(x => x === 'silver' || rest.has(x));
    });
    if (!listsIt) words = words.filter(w => w.norm !== 'silver');
  }
  let parallel = 'Base';
  if (words.length === 1) parallel = words[0].label;
  else if (words.length > 1) {
    // "Orange" + "Disco", in title order; a listed name that covers them all wins.
    const joined = words.map(w => w.norm).join(' ');
    const listed = card.matchers.find(m => m.norm === joined || m.norm.split(' ').sort().join(' ') === words.map(w => w.norm).sort().join(' '));
    // Not a listed name: colours first, then finishes, whatever order the
    // title used, so "Die-Cut Maroon" and "Maroon Die-Cut" are one version.
    const colour = (w) => w.norm.split(' ').every(x => _COLOUR_WORDS.has(x));
    const ordered = [...words.filter(colour), ...words.filter(w => !colour(w))].map(w => w.norm).join(' ');
    parallel = listed ? listed.label : _titleCase(ordered);
  }

  if (noNumberPrimary && !words.some(w => w.listed) && !/\brated rookies?\b/.test(hay)) return null;
  // In Chrome, Finest and Bowman a plain "Refractor" is a version of its
  // own, not a word to drop: the Refractor and the base card are two cards.
  // A coloured one ("Magenta Speckle" with or without "Refractor", sellers
  // write both) keeps its colour's name, so one card is not split in two.
  if (parallel === 'Base' && /\b(chrome|finest|bowman)\b/.test(_cleanForMatch(ctx.productName)) && /\brefractors?\b/.test(pHay)) {
    parallel = 'Refractor';
  }

  // A jumbo / oversized copy is its own card — a case hit at a different
  // price. The set's own name is already out of pHay, so a set that is jumbo
  // by name ("Jumbo Rookie Swatches") is not split from itself.
  if (_OVERSIZE_RE.test(pHay)) parallel = parallel === 'Base' ? 'Jumbo' : `${parallel} Jumbo`;

  const key = `${card.set}|${card.number}|${parallel}`;
  return { key, card, parallel };
}

// ---- Keyword versions: grouping listings no checklist can place ----
//
// Where the search is a card we hold a checklist for, listings are grouped by
// the checklist card they are. Everything else was a flat list. This groups
// those by what their titles say: year, card number, parallel, print run,
// auto / relic, the brand (Topps, Bowman, Donruss...) and the product line
// (Chrome, Optic, Prizm, Contenders...). Only those words: every other word
// in a title is left out, because sellers' filler ("Set-Break", "Sharp",
// "GMCARDS") split one card into many when it counted. So "1986 Topps Jerry
// Rice #161" and "Topps 1986 Jerry Rice RC #161 Sharp" are one version, and
// "2024 Topps #100" and "2024 Topps Chrome #100" are two. A title with no
// number joins the version it otherwise matches; one with no number, brand
// or line is too vague to place. Only versions with two or more sales show.
// KW_BEGIN
// A season year, "2025/26" or "2025-26", reads as its first year: the second
// half is the next year, never a print run. Basketball, hockey and soccer write
// their years this way, and a "/26" read off "2025/26" filed a 1/1 auto as a /26.
// Only when the two halves really are consecutive years, so "2024/50" (a
// serial) is left alone.
// And a grading population, "Pop 1/1" or "POP 12", is how many the grader has
// seen, not how many were printed; "POP 1 /25" keeps its /25. Same pattern as
// card-kind.js POP_COUNT, checked by card-kind.test.
const APP_POP_COUNT = /(?<![a-z])pop(?:ulation)?\.?\s*(?:of\s*)?[:#=-]?\s*\d{1,5}(?:\/\s*\d{1,5}|\s*of\s*\d{1,5})?/gi;
function _stripSeason(title) {
  return String(title || '').replace(APP_POP_COUNT, ' ')
    .replace(/(?<!\d)((?:19|20)\d{2})\s*[\/-]\s*(\d{2})(?!\d)/g, (m, y, yy) => ((+y + 1) % 100 === +yy ? y : m));
}
const KW_MIN_SALES = 2;
const KW_MAX_CARDS = 16;
// When an unnumbered title could be one of several numbered cards, it joins
// the one that leads by this much (sales, at least KW_LEAD_MIN of them).
const KW_LEAD_X = 2;
const KW_LEAD_MIN = 3;
const _KW_BRANDS = ['upper deck', 'press pass', 'panini', 'topps', 'bowman', 'donruss', 'fleer', 'leaf', 'skybox',
  'pacific', 'playoff', 'sage', 'score', 'pro set', 'collector\'s edge', 'wild card'];
const _KW_LINES = ['national treasures', 'gold standard', 'stadium club', 'plates patches', 'rookies stars',
  'draft picks', 'rookie ticket', 'sp authentic', 'spx', 'chrome', 'prizm', 'select', 'mosaic', 'optic', 'chronicles',
  'contenders', 'immaculate', 'spectra', 'hoops', 'revolution', 'absolute', 'certified', 'finest', 'heritage', 'gallery',
  'phoenix', 'origins', 'flawless', 'obsidian', 'elite', 'zenith', 'illusions', 'luminance', 'legacy', 'clearly',
  'limited', 'playbook', 'encased', 'noir', 'royale', 'prestige', 'ultra', 'update', 'reserve', 'best', 'classic',
  'impeccable', 'definitive', 'honors', 'momentum', 'vertex', 'photogenic', 'unparalleled', 'composite', 'luxe',
  'flux', 'xr', 'magnitude', 'certified', 'university', 'sapphire', 'cosmic', 'inception', 'tribute', 'dynasty',
  'triple threads', 'museum', 'transcendent', 'lineage', 'gridiron kings', 'signature series', 'crown royale', 'jumbo',
  'impact', 'dominion', 'paramount', 'tradition', 'stickers', 'aurora', 'vanguard', 'showcase', 'mystique', 'focus',
  'black diamond', 'game time', 'pro visions', 'metal', 'battle arena', 'optichrome', 'rookie rising',
  'downtown', 'kaboom', 'color blast', 'stained glass', 'sensational', 'fireworks', 'uptown'];
// Not lines, though they read like them: "Rated Rookie" and parallels such as
// "Fire Burst" are words some sellers of one card use and others leave out.
const _kwPhraseRe = (list) => list.map(p => ({ p, re: new RegExp('\\b' + _reEsc(p).replace(/[\s']+/g, "[\\s']*") + '\\b') }));
const _KW_BRAND_RES = _kwPhraseRe(_KW_BRANDS);
const _KW_LINE_RES = _kwPhraseRe(_KW_LINES);
const _KW_AUTO_RE = /\b(auto|autos|autograph|autographs|autographed|signed|signature|signatures)\b/;
const _KW_MEM_RE = /\b(patch|patches|relic|relics|jersey|jerseys|memorabilia|swatch|swatches|rpa)\b/;

// What one title says, for grouping. ctx: { playerRe, parallel } — the
// search's player pattern and this listing's parallel (already classified).
function _kwSignature(title, ctx) {
  const raw = String(title || '');
  let hay = _cleanForMatch(raw);
  if (ctx && ctx.playerRe) hay = hay.replace(ctx.playerRe, ' ');
  const year = (raw.match(/\b(19[4-9]\d|20[0-4]\d)\b/) || [])[1] || '';
  // "#FF-6" and "#FF6" are one number.
  // So are Topps' year-coded inserts, "#91TR-1" and "#75TF-3".
  const num = ((raw.match(/#\s*(\d{2}[a-z]{1,4}-?\d{1,4}|[a-z]{0,5}-?\d{1,4}[a-z]?)\b/i) || [])[1] || '').toUpperCase().replace(/-/g, '');
  // "/125" or a serial "17/125"; not a grade's "9.5/10".
  const runM = _stripSeason(raw).match(/(?:^|[\s#(]|\b\d{1,4})\s*\/\s*(\d{1,4})\b/);
  const run = runM && !(runM[1] === '10' && /\d(\.\d)?\s*\/\s*10\b/.test(raw) && /\b(psa|bgs|sgc|cgc|auto)\b/i.test(raw)) ? runM[1] : '';
  const auto = _KW_AUTO_RE.test(hay);
  const mem = _KW_MEM_RE.test(hay);
  const parallel = (ctx && ctx.parallel) || 'Base';
  // A parallel's own words are not a product line ("Gold" the parallel, not
  // "Gold Standard" the product): tested on the title without them.
  let lineHay = hay;
  if (parallel !== 'Base') lineHay = lineHay.replace(new RegExp('\\b' + _reEsc(parallel.toLowerCase()).replace(/\s+/g, '[\\s-]+') + '\\b', 'g'), ' ');
  const found = (res, h) => res.map(t => ({ p: t.p, at: h.search(t.re) })).filter(t => t.at >= 0).sort((a, b) => a.at - b.at).map(t => t.p);
  const brand = found(_KW_BRAND_RES, hay)[0] || '';
  // A word inside a longer line found too is that line ("crown royale", not
  // also "royale").
  const all = found(_KW_LINE_RES, lineHay);
  const line = all.filter(w => !all.some(o => o !== w && o.split(' ').includes(w)));
  return { year, num, run, auto, mem, parallel, brand, line, lineKey: line.slice().sort().join('+') };
}

// Groups listings into versions. Returns the groups (largest first), each
// { key, sig, items }, and marks every listing with r._kw = its group's key.
function _kwGroup(results, ctx) {
  const groups = [];
  const bucketOf = (s) => `${s.year}|${s.parallel}|${s.run}|${s.auto ? 'A' : ''}${s.mem ? 'M' : ''}|${s.lineKey}`;
  const sigs = results.map(r => ({ r, sig: _kwSignature(r.title, { playerRe: ctx && ctx.playerRe, parallel: ctx && ctx.parallelOf ? ctx.parallelOf(r) : 'Base' }) }));
  // Numbered titles first, so an unnumbered one can join the card it matches.
  sigs.sort((a, b) => (b.sig.num ? 1 : 0) - (a.sig.num ? 1 : 0));
  let loose = 0;
  for (const m of sigs) {
    const s = m.sig;
    const bucket = bucketOf(s);
    const vague = !s.num && !s.brand && !s.line.length;
    const cands = vague ? [] : groups.filter(g => g.bucket === bucket
      && (!s.num || !g.sig.num || g.sig.num === s.num)
      // The brand only decides when no product line does: sellers call one
      // Skybox Dominion card "Fleer" and "Skybox" alike.
      && (s.lineKey || !s.brand || !g.brand || g.brand === s.brand));
    // A title with no number joins a numbered card when just one fits, or when
    // one clearly leads the others: a player's base rookie (#301) sells far more
    // than the inserts in the same product (#91TR-1, #BTP-7), and "2026 Topps
    // Fernando Mendoza RC" is that base rookie far more often than not. Without
    // this, the base card showed as two versions, "#301 · Base" and "· Base".
    // Every numbered card is grouped before any unnumbered one, so the counts
    // compared here are final. Too close to call, it stays apart, as before.
    const numberedGroups = cands.filter(g => g.sig.num);
    const numbered = [...new Set(numberedGroups.map(g => g.sig.num))];
    const leader = numberedGroups.slice().sort((a, b) => b.members.length - a.members.length);
    const leads = leader.length > 1 && leader[0].members.length >= KW_LEAD_MIN
      && leader[0].members.length >= KW_LEAD_X * leader[1].members.length ? leader[0] : null;
    const fit = s.num ? cands[0]
      : (numbered.length === 1 ? cands.find(g => g.sig.num) : leads) || cands.find(g => !g.sig.num) || null;
    if (fit) {
      fit.members.push(m);
      if (!fit.brand && s.brand) fit.brand = s.brand;
      if (!fit.sig.num && s.num) fit.sig = s;
    } else {
      groups.push({ bucket: vague ? `loose${loose++}` : bucket, sig: s, brand: s.brand, members: [m] });
    }
  }
  return groups.map((g, i) => {
    const key = `kw:${g.bucket}|${g.brand}|${g.sig.num}|${i}`;
    const items = g.members.map(m => m.r);
    for (const r of items) r._kw = key;
    return { key, sig: { ...g.sig, brand: g.brand }, items };
  }).sort((a, b) => b.items.length - a.items.length);
}

// The version card's labels: a tag ("2025 Donruss Optic") and a title
// ("Jaxson Dart #273 · Holo /99 Auto").
function _kwLabels(g, player) {
  const s = g.sig;
  const tag = [s.year, _titleCase([s.brand, ...s.line].filter(Boolean).join(' '))].filter(Boolean).join(' ');
  const version = [s.parallel, s.run ? `/${s.run}` : '', s.mem ? 'Relic' : '', s.auto ? 'Auto' : ''].filter(Boolean).join(' ');
  const title = `${player || 'Card'}${s.num ? ` #${s.num}` : ''} · ${version}`;
  return { tag, title };
}
// KW_END

// Whether a listing is one of the checklist's cards, placed on a version or
// not. The checklist matcher declines a listing it cannot confirm (a parallel
// the set does not list, two sets that both fit), but that listing is still
// the checklist's card: grouped by its title, it came back as a second box for
// a card already shown above. So a title that names this product's year (or
// none), is not a sibling product, and carries one of the checklist's card
// numbers or names one of its insert sets is left out of the keyword
// grouping. What remains is what the checklist cannot account for.
function _checklistCouldPlace(title, ctx) {
  if (!ctx) return false;
  const raw = String(title || '');
  const yr = (raw.match(/\b(19[4-9]\d|20[0-4]\d)\b/) || [])[1];
  if (yr && ctx.year && String(ctx.year) !== yr) return false;
  const hay = _cleanForMatch(raw).replace(ctx.playerRe, ' ');
  const prodNorm = _cleanForMatch(ctx.productName);
  for (const w of ['draft picks', 'collegiate', 'deca', 'update']) {
    if (hay.includes(w) && !prodNorm.includes(w)) return false;
  }
  const flat = (x) => String(x).toLowerCase().replace(/-/g, '').replace(/^([a-z]*)0+(?=\d)/, '$1');
  const num = (raw.match(/#\s*([a-z0-9]+(?:-[a-z0-9]+)*)/i) || [])[1] || '';
  if (/\d/.test(num)) {
    const code = /^([a-z]+)-?(\d+)$/i.exec(num);
    const want = [flat(num), code ? String(+code[2]) : null].filter(Boolean);
    if (ctx.cards.some(c => want.includes(flat(c.number)))) return true;
  }
  return ctx.cards.some(c => c.setRe && c.setRe.test(hay));
}

// The keyword versions of the current search: the groups with enough sales
// to show, or null when there are none (the parallel chips then stand).
let _kwGroups = null;
function _buildKwGroups(pool, player) {
  _kwGroups = null;
  if (!pool.length) return;
  const groups = _kwGroup(pool, { playerRe: _parallelCtx && _parallelCtx.playerRe, parallelOf: _parallelOf });
  const shown = groups.filter(g => g.items.length >= KW_MIN_SALES).slice(0, KW_MAX_CARDS);
  if (!shown.length) return;
  const name = _titleCase(String(player || '').toLowerCase());
  _kwGroups = shown.map(g => ({ ...g, ..._kwLabels(g, name) }));
}

function _versionOf(r) {
  if (!r || !_versionCtx) return null;
  if (r._version === undefined) r._version = _matchVersion(r.title, _versionCtx);
  return r._version;
}

// What the parallel filter compares against: the version key when grouping,
// the loose parallel name otherwise.
function _filterKeyOf(r) {
  if (_versionCtx) { const v = _versionOf(r); if (v) return v.key; }
  if (_kwGroups) return r._kw || null;
  return _versionCtx ? null : _parallelOf(r);
}

// One card per version, in the same design as a sale card, above the comps.
function _renderVersionGroups() {
  const wrap = document.getElementById('version-groups');
  if (!wrap) return;
  wrap.innerHTML = '';
  if ((!_versionCtx && !_kwGroups) || currentMode !== 'sold' || !currentResults.length) { wrap.classList.add('hidden'); return; }

  // Counts follow the grade filter, as the chips did.
  const pool = _filterResults('parallel');
  const list = [];
  if (_versionCtx) {
    const groups = new Map();
    for (const r of pool) {
      const v = _versionOf(r);
      if (!v) continue;
      if (!groups.has(v.key)) groups.set(v.key, { v, items: [] });
      groups.get(v.key).items.push(r);
    }
    list.push(...[...groups.values()].sort((a, b) =>
      (b.v.card.base - a.v.card.base) || (a.v.parallel === 'Base' ? -1 : b.v.parallel === 'Base' ? 1 : 0)
      || b.items.length - a.items.length || a.v.key.localeCompare(b.v.key)));
  }
  // Keyword versions: the listings no checklist placed, grouped by title.
  const kwList = [];
  if (_kwGroups) {
    for (const g of _kwGroups) {
      const items = pool.filter(r => r._kw === g.key);
      // Two sales still, once best offers and the grade chip have had their
      // say; the one being filtered on stays, so there is a way back.
      if (items.length < KW_MIN_SALES && currentParallelFilter !== g.key) continue;
      if (!items.length) continue;
      kwList.push({ v: { key: g.key, card: { player: g.title.split(' · ')[0], number: '', set: '', base: true },
        parallel: g.sig.parallel, tag: g.tag, title: g.title, byKeywords: true }, items });
    }
  }
  if (!list.length && !kwList.length) { wrap.classList.add('hidden'); return; }

  const clearBtn = currentParallelFilter !== 'all' ? ` &middot; <button type="button" class="other-cards-toggle version-clear">show all</button>` : '';
  const section = (label, meta, cards, first) => {
    const head = document.createElement('div');
    head.className = 'grade-section-header version-groups-header' + (first ? '' : ' version-groups-sub');
    head.innerHTML = `<span class="grade-label">${label}</span><span class="grade-meta">${meta}${first ? clearBtn : ''}</span>`;
    wrap.appendChild(head);
    const clear = head.querySelector('.version-clear');
    if (clear) clear.onclick = () => applyParallelFilter('all');
    const row = document.createElement('div');
    row.className = 'version-grid';
    cards.forEach((g, i) => {
      const card = _buildVersionCard(g);
      card.style.animationDelay = _cardDelay(i);
      row.appendChild(card);
    });
    wrap.appendChild(row);
  };
  const plural = (n) => `${n} version${n === 1 ? '' : 's'}`;
  if (list.length) section('Versions of this card', `${plural(list.length)} in ${escHtml(_versionCtx.productName)}`, list, true);
  if (kwList.length) {
    section(list.length ? 'More versions' : 'Versions of this card',
      `${plural(kwList.length)} grouped by the words in their titles`, kwList, !list.length);
  }
  wrap.classList.remove('hidden');
}

function _buildVersionCard({ v, items }) {
  // Raw and graded copies are different money: one PSA 10 among raw sales more
  // than doubled a Silver's average. With no grade chosen, the headline is the
  // raw average and the slabs are counted beside it; choosing a grade chip
  // restates every card for that grade.
  // Best offers are counted as sales but priced as nothing: the figure we hold
  // for one is the seller's ask (see _isBestOffer).
  const isRaw = (r) => itemGrade(r) === 'Raw / Ungraded';
  const offers = items.filter(_isBestOffer).length;
  const clean = offers < items.length ? items.filter(r => !_isBestOffer(r)) : items;
  const raw = clean.filter(isRaw);
  const graded = clean.length - raw.length;
  const priced = (currentGradeFilter === 'all' && raw.length) ? raw : clean;
  const prices = priced.map(r => parseFloat(r.price) || 0).filter(p => p > 0).sort((a, b) => a - b);
  // The headline is the comp value: the last sale, or the average of the
  // sales within three days of it (_compOf) — how collectors read comps.
  const comp = _compOf(priced);
  const avg = comp ? comp.price : 0;
  const rawTag = priced === raw && graded ? ' raw' : '';
  const avgLabel = comp && comp.count > 1 ? `avg of ${comp.count} recent${rawTag}` : `last comp${rawTag}`;
  const median = _medianPrice(priced);
  // The photo of a typically priced copy, not the dearest.
  const withImg = items.filter(r => r.imageUrl && parseFloat(r.price) > 0)
    .sort((a, b) => Math.abs(parseFloat(a.price) - median) - Math.abs(parseFloat(b.price) - median));
  const img = withImg[0] && withImg[0].imageUrl;
  // The full sold history and graph for this version: the card detail view,
  // opened on one of its own sales — a typically priced raw sale where there
  // is one — since that view resolves a sale to its card and charts every
  // sale of it we hold, by grade. Only our own rows can be resolved that way.
  //
  // A sale whose title says the card's number first: one that never does
  // ("Sharp 1986 Topps 49ers Jerry Rice Rookie Card") is stored with no
  // number, and its page could hold only itself: "1 sale" under a box that
  // said 31.
  const histPool = clean.filter(r => r.source === 'nflcarddb' && r.itemId && r.hasAnalysis);
  const num = String((v.card && v.card.number) || '').replace(/^#/, '').toLowerCase();
  const saysNum = (r) => !num || new RegExp(`#\\s*${num.replace(/[^a-z0-9-]/g, '')}(?![0-9a-z])`, 'i').test(String(r.title || ''));
  const histFrom = histPool.slice()
    .sort((a, b) => (saysNum(b) - saysNum(a)) || (raw.length ? isRaw(b) - isRaw(a) : 0)
      || Math.abs(parseFloat(a.price) - median) - Math.abs(parseFloat(b.price) - median))[0] || null;

  const card = document.createElement('div');
  card.className = 'card version-card' + (currentParallelFilter === v.key ? ' active' : '');
  card.style.setProperty('--team-color', getTeamColor(items[0] && items[0].title));
  // An insert or auto in its plain version is named by its set ("#65 · Rookie
  // Autographs"), not "Base"; the set then need not repeat in the tag.
  const plainInsert = !v.card.base && v.parallel === 'Base';
  const setLabel = v.card.base || plainInsert ? '' : v.card.set;
  const versionLabel = plainInsert ? v.card.set : v.parallel;
  card.innerHTML = `
    <div class="card-accent"></div>
    <div class="sold-badge">${items.length} SOLD</div>
    <div class="card-image-wrap">${img
      ? `<img src="${escHtml(_largeEbayImg(img))}" alt="${escHtml(v.card.player)} ${escHtml(v.parallel)}" loading="lazy" />`
      : `<div class="no-image"><span class="no-image-icon">&#127183;</span><span>No image</span></div>`}</div>
    <div class="card-body">
      <p class="card-tag">${escHtml(v.tag || [_versionCtx && _versionCtx.productName, setLabel].filter(Boolean).join(' · '))}</p>
      <p class="card-title">${v.title ? escHtml(v.title).replace(' · ', ' &middot; ') : `${escHtml(v.card.player)}${v.card.number ? ` #${escHtml(v.card.number.toUpperCase())}` : ''} &middot; ${escHtml(versionLabel)}`}</p>
      <p class="card-price">${avg ? roundMoney(avg) : 'Price N/A'} <span class="version-avg">${avgLabel}</span></p>
      <div class="card-meta">
        <span class="card-date">${items.length} sale${items.length === 1 ? '' : 's'}${rawTag ? ` &middot; ${graded} graded` : ''}${offers ? ` &middot; ${clean === items ? 'best offers only' : `${offers} best offer${offers === 1 ? '' : 's'} excluded`}` : ''}</span>
        ${prices.length > 1 ? `<span class="card-condition">median ${roundMoney(median)} &middot; ${roundMoney(prices[0])}&ndash;${roundMoney(prices[prices.length - 1])}</span>` : ''}
      </div>
      ${histFrom ? '<button type="button" class="version-history-btn">&#128200; Sold history &amp; graph</button>' : ''}
    </div>`;
  _versionMarketPrice(card, priced, v);
  const histBtn = card.querySelector('.version-history-btn');
  if (histBtn) histBtn.addEventListener('click', (e) => {
    e.stopPropagation();                 // the card itself filters the comps
    openCardModal(histFrom);
  });
  card.addEventListener('click', () => {
    applyParallelFilter(currentParallelFilter === v.key ? 'all' : v.key);
    const statsTop = document.getElementById('results-grid');
    if (statsTop && currentParallelFilter !== 'all') statsTop.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  return card;
}

// ---- A version that has not sold in over a week ----
//
// Priced like the card page prices it (server.js _marketEstimate): its recent
// price — the median of its sales in the 30 days up to its last one — moved
// by the player's market since that sale, read off the same player index the
// Market tab shows. "Now" is the newest sale in these results, so a version
// that went quiet while the player kept selling is the one that is moved.
const VERSION_MARKET_AFTER_DAYS = 7;
const VERSION_MARKET_MAX_ADJ = 0.5;
const _versionMarketCache = new Map();
function _versionMarket(player, days) {
  const key = `${player.toLowerCase()}|${days}`;
  if (!_versionMarketCache.has(key)) {
    _versionMarketCache.set(key, fetch(`/api/player-index?${new URLSearchParams({ player, days: String(days) })}`)
      .then(r => r.ok ? r.json() : null).catch(() => null));
  }
  return _versionMarketCache.get(key);
}
const _saleDay = (r) => Math.floor(Date.parse(String((r && r.soldDate) || '')) / 86400000);
// The comp value (server.js _compValue): the last sale, or the average of the
// sales within COMP_RECENT_DAYS of it when there are several.
const COMP_RECENT_DAYS = 3;
function _compOf(list) {
  const sales = (list || []).map(r => ({ day: _saleDay(r), price: parseFloat(r.price) || 0 }))
    .filter(r => r.price > 0 && Number.isFinite(r.day)).sort((a, b) => b.day - a.day);
  if (!sales.length) {
    // Undated: results arrive newest first, so the first priced one is the last comp.
    const first = (list || []).map(r => parseFloat(r.price) || 0).find(p => p > 0);
    return first ? { price: first, count: 1 } : null;
  }
  const recent = sales.filter(r => sales[0].day - r.day <= COMP_RECENT_DAYS);
  return recent.length >= 2
    ? { price: recent.reduce((a, r) => a + r.price, 0) / recent.length, count: recent.length }
    : { price: sales[0].price, count: 1 };
}
// The index knows a player by the name sales carry: the searched spelling
// first ("Patrick Mahomes"), then the checklist's without its suffix.
async function _versionMarketIndex(v, stale) {
  const names = [_versionCtx.player];
  const own = String((v && v.card && v.card.player) || '');
  if (own && !own.includes('/')) names.push(own.replace(/\s+(ii|iii|iv|jr\.?|sr\.?)$/i, '').trim());
  for (const name of [...new Set(names.filter(Boolean))]) {
    for (const days of stale > 30 ? [90] : [30, 90]) {
      const idx = await _versionMarket(name, days);
      if (idx && idx.available && Array.isArray(idx.series) && idx.series.length) return idx;
    }
  }
  return null;
}
function _versionMarketPrice(card, priced, v) {
  if (!_versionCtx || !_versionCtx.player || !priced.length) return;
  const days = priced.map(_saleDay).filter(Number.isFinite);
  const nowDay = Math.max(...(currentResults || []).map(_saleDay).filter(Number.isFinite));
  if (!days.length || !Number.isFinite(nowDay)) return;
  const newest = Math.max(...days);
  const stale = nowDay - newest;
  if (!(stale > VERSION_MARKET_AFTER_DAYS)) return;
  const comp = _compOf(priced);
  if (!comp) return;
  const base = comp.price;
  const ctxAtCall = _versionCtx;
  _versionMarketIndex(v, stale).then(idx => {
    if (_versionCtx !== ctxAtCall || !card.isConnected) return;   // a newer search
    const series = idx ? idx.series : [];
    if (!series.length) return;
    let at = series[0];
    for (const pt of series) { if (_saleDay({ soldDate: pt.date }) <= newest) at = pt; else break; }
    const end = series[series.length - 1];
    if (!(at.score > 0) || !(end.score > 0)) return;
    const ratio = Math.min(1 + VERSION_MARKET_MAX_ADJ, Math.max(1 - VERSION_MARKET_MAX_ADJ, end.score / at.score));
    const pct = Math.round((ratio - 1) * 1000) / 10;
    const priceEl = card.querySelector('.card-price');
    if (priceEl) priceEl.innerHTML = `${roundMoney(base * ratio)} <span class="version-avg">est. value</span>`;
    const meta = card.querySelector('.card-meta');
    if (meta) {
      const note = document.createElement('span');
      note.className = 'card-condition version-market-note';
      note.innerHTML = `last sold ${stale} days ago &middot; market ${pct >= 0 ? '+' : ''}${pct}% since`;
      meta.appendChild(note);
    }
  });
}

// Resolve the search query to one checklist product and harvest its parallel
// names. Highest set-term score wins, then the shortest product name, so
// "2024 Panini Prizm Football" beats "2024 Panini Prizm Deca Football".
// Which catalogued product, and which of its players, a search is about.
//
// Asked of the checklists themselves rather than of a fixed list of set
// words: that list lacked Resurgence, Wild Card and more, a search without a
// year took whichever product's name was shortest (Bo Nix's 2025 Prizm rather
// than his 2024 rookie), and the player was whatever capitalised words were
// left ("Mahomes Rated", "Chrome Bo Nix"). Now:
//   product — one whose own name words are all in the search (maker words like
//             Panini and Topps optional), the most specific first ("Donruss
//             Optic" over "Donruss"); a brand that is also a parallel word
//             ("Black", "One") ranks below a real match;
//   year    — the search's, or else the year most of the sales carry;
//   player  — a player in that product's checklist whose name is in the
//             search, full name first, then a surname only that one of the
//             product's players has.
const _VT_MAKERS = new Set(['panini', 'topps', 'donruss', 'leaf', 'upper', 'deck', 'football']);
const _VT_WEAK_BRAND = new Set(['one', 'limited', 'legacy', 'elements', 'encore', 'honors', 'majestic', 'black',
  'gold', 'standard', 'elite', 'contender', 'kickoff', 'day']);
async function _resolveVersionTarget(query, results) {
  let index;
  try { index = await fetchChecklistsList(); } catch { return null; }
  const q = _cleanForMatch(query);
  const has = (w) => new RegExp('\\b' + _reEsc(w) + '\\b').test(q);
  const year = (q.match(/\b(19|20)\d{2}\b/) || [])[0] || '';
  // Years the sales carry, for a search that names none.
  const yearsSold = new Map();
  if (!year) {
    for (const r of results || []) {
      const y = (String((r && r.title) || '').match(/\b(19|20)\d{2}\b/) || [])[0];
      if (y) yearsSold.set(y, (yearsSold.get(y) || 0) + 1);
    }
  }
  const cands = [];
  for (const p of index.products || []) {
    if (year && String(p.year) !== year) continue;
    // The product's full name, not its brand: 2025 Donruss, Donruss Elite and
    // Donruss Optic are all filed under the brand "Donruss".
    const words = _cleanForMatch(String(p.name || p.brand || '').replace(/\b(19|20)\d{2}\b/g, ' '))
      .split(' ').filter(w => w && w !== 'football');
    const distinct = words.filter(w => !_VT_MAKERS.has(w));
    const need = distinct.length ? distinct : words;
    if (!need.length || !need.every(has)) continue;
    const weak = need.every(w => _VT_WEAK_BRAND.has(w) || (typeof SCAN_KEY_PARALLEL_WORDS !== 'undefined' && SCAN_KEY_PARALLEL_WORDS.has(w)));
    let score = need.length + (distinct.length ? 0.5 : 0) + words.filter(has).length * 0.01 - (weak ? 0.6 : 0);
    if (!year) score += (yearsSold.get(String(p.year)) || 0) / Math.max(1, (results || []).length) * 0.3;
    cands.push({ p, score });
  }
  if (!cands.length) return null;
  cands.sort((x, y) => y.score - x.score || Number(y.p.year) - Number(x.p.year));
  for (const c of cands.slice(0, 6)) {
    let product;
    try { product = await fetchChecklistProduct(c.p.id); } catch { continue; }
    const player = _findChecklistPlayer(product, query);
    if (player) return { product, player };
  }
  return null;
}

// The product's player whose name the search holds. A full name wins; a
// surname alone counts only when no other player in the product shares it.
function _findChecklistPlayer(product, query) {
  const q = ' ' + _versionName(query) + ' ';
  const names = new Map();
  for (const set of (product && product.sets) || []) {
    for (const c of set.cards || []) {
      // A dual card ("Alex Smith/Patrick Mahomes II") is two players, not a
      // third one who shares both surnames.
      for (const one of String(c.player || '').split(/\s*(?:\/|&|\band\b)\s*/)) {
        const n = one.trim();
        if (n && !names.has(n)) names.set(n, _versionName(n));
      }
    }
  }
  let full = null;
  const bySurname = new Map();
  for (const [n, vn] of names) {
    const toks = vn.split(' ').filter(Boolean);
    if (!toks.length) continue;
    if (toks.every(t => q.includes(' ' + t + ' '))) {
      if (!full || vn.length > _versionName(full).length) full = n;
    }
    const last = toks[toks.length - 1];
    if (last.length >= 4) {
      if (!bySurname.has(last)) bySurname.set(last, new Set());
      bySurname.get(last).add(vn);
    }
  }
  if (full) return full;
  for (const [last, set] of bySurname) {
    if (set.size === 1 && q.includes(' ' + last + ' ')) {
      const vn = [...set][0];
      for (const [n, v] of names) if (v === vn) return n;
    }
  }
  return null;
}

async function _resolveParallelVocab(query, results) {
  // The catalogue first: the product and player the search is about.
  const target = await _resolveVersionTarget(query, results).catch(() => null);
  if (target) return _vocabFor(target.product, target.product.name, target.player);
  const cleaned = _cleanForMatch(query);
  const year = (cleaned.match(/\b(19|20)\d{2}\b/) || [])[0] || '';
  const setTerms = SCAN_KEY_SETS.filter(s =>
    new RegExp('\\b' + _reEsc(s).replace(/\s+/g, '[\\s-]+') + '\\b').test(cleaned));
  if (!setTerms.length) return null;

  let index;
  try { index = await fetchChecklistsList(); } catch { return null; }

  const scored = (index.products || [])
    .map(p => {
      const hay = _cleanForMatch(`${p.id} ${p.name} ${p.brand}`);
      const score = setTerms.reduce((s, t) =>
        s + (new RegExp('\\b' + _reEsc(t).replace(/\s+/g, '[\\s-]+') + '\\b').test(hay) ? 1 : 0), 0);
      return { p, score };
    })
    .filter(x => x.score > 0 && (year ? String(x.p.year) === year : true));
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score || (a.p.name || '').length - (b.p.name || '').length);

  let data;
  try { data = await fetchChecklistProduct(scored[0].p.id); } catch { return null; }
  return _vocabFor(data, scored[0].p.name, null);
}

// The parallel vocabulary for one product, and who the search is about.
function _vocabFor(data, fallbackName, player) {
  const names = [];
  for (const set of data.sets || []) {
    for (const par of set.parallels || []) if (par && par.name) names.push(par.name);
  }
  // The generic vocabulary is appended, not substituted: sellers word
  // parallels differently than the checklist does, and some product files
  // list few or none. Checklist names go in first so they win an exact tie,
  // and the longest-phrase-first sort keeps "Green Ice" ahead of bare "ice".
  const matchers = _buildParallelMatchers([
    ...names,
    ...SCAN_KEY_PARALLEL_PHRASES,
    ...SCAN_KEY_PARALLEL_WORDS,
  ]);
  if (!matchers.length) return null;
  return { matchers, productName: data.name || fallbackName || '', product: data, player };
}

// ---- Grade + Parallel filters (sold searches) ----
// Both narrow the value stats, chart and card list. They compose: picking
// PSA 10 and Silver shows Silver PSA 10 sales only.

// `skip` leaves one filter out, which is how each chip row gets counts for
// the pool it is actually choosing between.
function _filterResults(skip) {
  let results = _withoutDroppedOffers(currentResults);
  if (skip !== 'grade' && currentGradeFilter !== 'all') {
    results = results.filter(r => itemGrade(r) === currentGradeFilter);
  }
  if (skip !== 'parallel' && currentParallelFilter !== 'all') {
    results = results.filter(r => _filterKeyOf(r) === currentParallelFilter);
  }
  return results;
}

// What the value stats and chart are computed from.
// Every listing counts in the stats and chart, placed on a version or not:
// the ones the checklist could not place were nearly always the right card.
function _countedResults(results) {
  return results;
}

function getFilteredResults() { return _filterResults(null); }

function _medianPrice(items) {
  const prices = items.map(r => parseFloat(r.price) || 0).filter(p => p > 0).sort((a, b) => a - b);
  if (!prices.length) return 0;
  const mid = Math.floor(prices.length / 2);
  return prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
}

function _chipLabel(text, count, items) {
  const median = _medianPrice(items);
  const medianStr = median ? ` · $${median.toFixed(0)}` : '';
  return `${escHtml(text)} <span class="chip-count">${count}${medianStr}</span>`;
}

function resetGradeFilter() {
  currentGradeFilter = 'all';
  const wrap = document.getElementById('grade-filter');
  if (wrap) { wrap.innerHTML = ''; wrap.classList.add('hidden'); }
}

function resetParallelFilter() {
  currentParallelFilter = 'all';
  _parallelCtx = null;
  _versionCtx = null;
  _kwGroups = null;
  _renderVersionGroups();
  _parallelBuildToken++;
  const wrap = document.getElementById('parallel-filter');
  if (wrap) { wrap.innerHTML = ''; wrap.classList.add('hidden'); }
}

function buildGradeFilter() {
  currentGradeFilter = 'all';
  renderGradeChips();
}

// Counts reflect the parallel filter, so switching parallel restates them.
function renderGradeChips() {
  const wrap = document.getElementById('grade-filter');
  if (!wrap) return;
  wrap.innerHTML = '';
  if (currentMode !== 'sold') { wrap.classList.add('hidden'); return; }

  const pool = _filterResults('grade');
  const groups = groupByGrade(pool);
  // Keep the active chip visible even when the other filter empties it,
  // otherwise there is no way back to "all".
  const keys = groups.map(g => g.grade);
  if (currentGradeFilter !== 'all' && !keys.includes(currentGradeFilter)) {
    groups.push({ grade: currentGradeFilter, items: [] });
  }
  if (groups.length < 2 && currentGradeFilter === 'all') { wrap.classList.add('hidden'); return; }

  const label = document.createElement('span');
  label.className = 'chip-row-label';
  label.textContent = 'Grade:';
  wrap.appendChild(label);

  const addBtn = (key, items, text) => {
    const btn = document.createElement('button');
    btn.className = 'chip-btn' + (currentGradeFilter === key ? ' active' : '');
    btn.dataset.grade = key;
    btn.innerHTML = _chipLabel(text, items.length, items);
    btn.addEventListener('click', () => applyGradeFilter(key));
    wrap.appendChild(btn);
  };
  addBtn('all', pool, 'All');
  for (const g of groups) addBtn(g.grade, g.items, g.grade);
  wrap.classList.remove('hidden');
}

// Resolves the checklist for this query, classifies every result against it,
// then draws the chips. Async: a newer search invalidates an in-flight build.
async function buildParallelFilter(query) {
  _diagMark('parallels');
  currentParallelFilter = 'all';
  // A previous search's grouping must never outlive it.
  _versionCtx = null;
  _kwGroups = null;
  _renderVersionGroups();
  const wrap = document.getElementById('parallel-filter');
  if (!wrap) return;
  wrap.innerHTML = '';
  wrap.classList.add('hidden');
  if (currentMode !== 'sold' || !currentResults.length) return;

  const token = ++_parallelBuildToken;
  let vocab = null;
  try { vocab = await _resolveParallelVocab(query, currentResults); _diagMark('parallels-sort'); } catch (err) {
    console.warn('[parallel-filter]', err && err.message);
  }
  if (token !== _parallelBuildToken) return;

  _parallelCtx = {
    matchers: (vocab && vocab.matchers) || _fallbackParallelMatchers(),
    productName: (vocab && vocab.productName) || '',
    playerRe: null,
  };
  // The checklist's own spelling of the player when the catalogue found one;
  // the words parsed off the search otherwise.
  const player = ((vocab && vocab.player) || parseCardTitle(query).player || '').trim();
  if (player.length > 2) {
    const p = _cleanForMatch(player).trim();
    if (p) _parallelCtx.playerRe = new RegExp('\\b' + _reEsc(p).replace(/\s+/g, '[\\s-]+') + '\\b', 'g');
  }

  for (const r of currentResults) r._parallel = _classifyParallel(r.title, _parallelCtx);

  // Where the query is a card we hold a checklist for, group by that card's
  // versions instead of offering loose parallel chips.
  _versionCtx = _buildVersionCtx(vocab && vocab.product, player, query);
  if (_versionCtx) {
    for (const r of currentResults) r._version = _matchVersion(r.title, _versionCtx);
  }
  // What the checklist could not place (everything, when there is none) is
  // grouped by the words in its titles.
  _buildKwGroups(_versionCtx
    ? currentResults.filter(r => !_versionOf(r) && !_checklistCouldPlace(r.title, _versionCtx))
    : currentResults, player);
  _renderVersionGroups();
  renderParallelChips();
  if (_versionCtx || _kwGroups) _reRenderForFilters();
}

// Counts reflect the grade filter, so switching grade restates them.
function renderParallelChips() {
  const wrap = document.getElementById('parallel-filter');
  if (!wrap) return;
  wrap.innerHTML = '';
  if (currentMode !== 'sold' || !currentResults.length) { wrap.classList.add('hidden'); return; }
  // The version cards are the parallel filter when the card is catalogued.
  if (_versionCtx || _kwGroups) { wrap.classList.add('hidden'); _renderVersionGroups(); return; }

  const pool = _filterResults('parallel');
  const groups = {};
  for (const item of pool) {
    const p = _parallelOf(item);
    (groups[p] = groups[p] || []).push(item);
  }
  if (currentParallelFilter !== 'all' && !groups[currentParallelFilter]) {
    groups[currentParallelFilter] = [];
  }

  const keys = Object.keys(groups).sort((a, b) => {
    if (a === 'Base') return -1;
    if (b === 'Base') return 1;
    return groups[b].length - groups[a].length || a.localeCompare(b);
  });
  if (keys.length < 2 && currentParallelFilter === 'all') { wrap.classList.add('hidden'); return; }

  const label = document.createElement('span');
  label.className = 'chip-row-label';
  label.textContent = 'Parallel:';
  if (_parallelCtx && _parallelCtx.productName) label.title = `Matched to ${_parallelCtx.productName}`;
  wrap.appendChild(label);

  const addBtn = (key, items, text) => {
    const btn = document.createElement('button');
    btn.className = 'chip-btn' + (currentParallelFilter === key ? ' active' : '');
    btn.dataset.parallel = key;
    btn.innerHTML = _chipLabel(text, items.length, items);
    btn.addEventListener('click', () => applyParallelFilter(key));
    wrap.appendChild(btn);
  };
  addBtn('all', pool, 'All');
  for (const key of keys) addBtn(key, groups[key], key);
  wrap.classList.remove('hidden');
}

// Re-render stats, chart and cards for whatever both filters now select,
// and restate the other chip row's counts against the new pool.
function _reRenderForFilters() {
  const filtered = getFilteredResults();
  const counted = _countedResults(filtered);
  grid.innerHTML = '';
  if (counted.length > 0) renderStatsBar(counted, true);
  const sortType = document.querySelector('.sort-btn.active')?.dataset.sort || 'default';
  applySortToResults(sortType);
}

function applyGradeFilter(grade) {
  currentGradeFilter = grade;
  renderGradeChips();
  renderParallelChips();
  _reRenderForFilters();
}

function applyParallelFilter(parallel) {
  currentParallelFilter = parallel;
  _renderVersionGroups();
  renderParallelChips();
  renderGradeChips();
  _reRenderForFilters();
}

function updateLoadMoreButton(grid) {
  let wrap = grid.querySelector('.load-more-wrap');
  const hasCachedMore = _gradeGroups.some(g => (_gradeShown[g.grade] || 0) < g.items.length);
  const hasServerMore = _searchPaging.hasMore;

  if (!hasCachedMore && !hasServerMore) { if (wrap) wrap.remove(); return; }

  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'load-more-wrap';
    grid.appendChild(wrap);
  }
  wrap.innerHTML = '';

  const btn = document.createElement('button');
  btn.className = 'load-more-btn';
  if (hasCachedMore) {
    btn.textContent = 'Show 20 More';
    btn.addEventListener('click', () => loadMoreCards(grid));
  } else {
    btn.textContent = _searchPaging.fetching ? 'Loading…' : 'Load more from eBay';
    btn.disabled = !!_searchPaging.fetching;
    btn.addEventListener('click', () => fetchMoreFromServer(grid));
  }
  wrap.appendChild(btn);
}

async function fetchMoreFromServer(grid) {
  if (_searchPaging.fetching || !_searchPaging.hasMore) return;
  _searchPaging.fetching = true;
  updateLoadMoreButton(grid);
  try {
    const nextOffset = _searchPaging.offset + 50;
    const params = new URLSearchParams({ q: _searchPaging.query, limit: '50', offset: String(nextOffset), mode: _searchPaging.mode });
    if (_searchPaging.mode === 'forsale') {
      const f = getPriceFilter();
      if (f.min != null) params.set('minPrice', String(f.min));
      if (f.max != null) params.set('maxPrice', String(f.max));
    }
    const response = await fetch(`/api/search?${params}`);
    const data = await safeJson(response);
    if (!response.ok) throw new Error(data.error || `Server error ${response.status}`);
    // The same best-offer rule as the first page, counted against it.
    const more = (Array.isArray(data.results) ? data.results : []).filter(r => !_offerDropped(r));
    if (more.length === 0 && !data.hasMore) {
      _searchPaging.hasMore = false;
    } else {
      _searchPaging.offset = nextOffset;
      _searchPaging.hasMore = !!data.hasMore;
      // Merge new results into existing grade groups so Show 20 More keeps working
      const newGroups = groupByGrade(more);
      for (const ng of newGroups) {
        const existing = _gradeGroups.find(g => g.grade === ng.grade);
        if (existing) existing.items.push(...ng.items);
        else _gradeGroups.push(ng);
      }
      // Render the next 20 immediately
      loadMoreCards(grid);
    }
  } catch (err) {
    _searchPaging.fetching = false;
    _loadMoreFailed(grid, () => fetchMoreFromServer(grid));
    return;
  } finally {
    _searchPaging.fetching = false;
    if (grid.querySelector('.load-more-wrap .load-more-retry') == null) updateLoadMoreButton(grid);
  }
}

function loadMoreCards(grid) {
  let remaining = 20;
  let cardIndex = grid.querySelectorAll('.card').length;

  for (const group of _gradeGroups) {
    if (remaining <= 0) break;
    const currentShown = _gradeShown[group.grade] || 0;
    if (currentShown >= group.items.length) continue;

    const toShow = group.items.slice(currentShown, currentShown + remaining);
    const container = _gradeContainers[group.grade];
    for (const item of toShow) {
      const card = buildCard(item);
      card.style.animationDelay = _cardDelay(cardIndex);
      container.appendChild(card);
      cardIndex++;
    }
    _gradeShown[group.grade] = currentShown + toShow.length;
    remaining -= toShow.length;
  }

  updateLoadMoreButton(grid);
}

// ---- Build Sale Card ----
// Small "/25" badge parsed from a listing title. Used to label similar comps
// so you can see which print run each one is at a glance.
function printRunBadgeHtml(title) {
  const pr = parsePrintRun(title);
  return pr ? `<span class="card-pr-badge">/${pr}</span>` : '';
}

function buildCard(item, opts = {}) {
  const card = document.createElement('div');
  card.className = 'card';

  const teamColor = getTeamColor(item.title);
  card.style.setProperty('--team-color', teamColor);

  const price = item.price
    ? `$${parseFloat(item.price).toFixed(2)}`
    : 'Price N/A';

  const isSold = currentMode === 'sold';

  const dateStr = isSold
    ? timeAgo(item.soldDate)
    : (item.soldDate ? new Date(item.soldDate).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '');

  const dateHtml = isSold && dateStr
    ? `<span class="card-date">${dateStr}</span>`
    : !isSold && dateStr
    ? `<span class="card-date">Ends: ${dateStr}</span>`
    : '';

  // A sale added because the card itself had too few (/api/direct-search's
  // fallback) says so on the card, not only in the line above the list.
  const badgeHtml = isSold
    ? (item.similar ? '<div class="sold-badge similar-badge" title="A close card, not this exact one">SIMILAR</div>' : '<div class="sold-badge">SOLD</div>')
    : '<div class="for-sale-badge">FOR SALE</div>';

  const imageHtml = item.imageUrl
    ? `<img src="${escHtml(item.imageUrl)}" alt="${escHtml(item.title)}" loading="lazy"${_itemAttr(item)} />`
    : `<div class="no-image">
         <span class="no-image-icon">&#127183;</span>
         <span>No image</span>
       </div>`;

  // Parse card details for a specific subtitle
  const parsed = parseCardTitle(item.title);
  const tagParts = [parsed.year, parsed.set, parsed.parallel].filter(Boolean);
  const cardTag = tagParts.length >= 2 ? tagParts.join(' ') : '';
  const cardTagHtml = cardTag ? `<p class="card-tag">${escHtml(cardTag)}</p>` : '';

  card.innerHTML = `
    <div class="card-accent"></div>
    ${badgeHtml}
    <div class="card-image-wrap">${imageHtml}</div>
    <div class="card-body">
      ${cardTagHtml}
      <p class="card-title">${escHtml(item.title)}</p>
      <p class="card-price">${price}${opts.showPrintRun ? printRunBadgeHtml(item.title) : ''}</p>
      <div class="card-meta">
        ${dateHtml}
        <span class="card-condition">${escHtml(item.condition)}</span>
        ${isSold ? saleTypeNoteHtml(item) : buyingOptionBadgeHtml(item)}
      </div>
      ${!isSold ? `<a class="card-link" href="${epnUrl(item.itemUrl)}" target="_blank" rel="noopener sponsored noreferrer">View on eBay &#8599;<span class="aff-tag">affiliate link</span></a>` : ''}
    </div>
  `;

  // Open modal on card click (but not when clicking the eBay link)
  // Sold history lives only on a checklist-matched version card ("Sold
  // history & graph"). A single listing opens just its own details: one we
  // could not match to the checklist has no card we can vouch for, and one
  // we did match already has its history on its version card.
  card.addEventListener('click', (e) => {
    if (e.target.closest('.card-link')) return;
    openCardModal(item, { history: false });
  });

  return card;
}

// ---- Card Detail Modal ----
const cardModal = document.getElementById('card-modal');
const cardModalShowing = document.getElementById('card-modal-showing');
const cardModalImage = document.getElementById('card-modal-image');
const cardModalTitle = document.getElementById('card-modal-title');
const cardModalPrice = document.getElementById('card-modal-price');
const cardModalMeta = document.getElementById('card-modal-meta');
const cardModalLink = document.getElementById('card-modal-link');

function openCardModal(item, opts = {}) {
  _diagMark('card');
  // "Showing X card" header with parsed details
  cardModalShowing.textContent = buildShowingText(item);

  // Image
  cardModalImage.innerHTML = item.imageUrl
    ? `<img src="${escHtml(item.imageUrl)}" alt="${escHtml(item.title)}" />`
    : `<div class="no-image"><span class="no-image-icon">&#127183;</span><span>No image</span></div>`;

  // Title & Price
  cardModalTitle.textContent = item.title || '';
  cardModalPrice.textContent = item.price
    ? `$${parseFloat(item.price).toFixed(2)}`
    : 'Price N/A';

  // Meta info
  const isSold = currentMode === 'sold';
  const badgeClass = isSold ? 'sold' : 'for-sale';
  const badgeText = isSold ? 'SOLD' : 'FOR SALE';

  const dateStr = item.soldDate
    ? new Date(item.soldDate).toLocaleDateString('en-US', {
        year: 'numeric', month: 'short', day: 'numeric',
      })
    : '';

  const dateLabel = isSold ? 'Sold' : 'Ends';

  let metaHtml = `<span class="modal-badge ${badgeClass}">${badgeText}</span>`;
  if (dateStr) metaHtml += `<span>${dateLabel}: ${dateStr}</span>`;
  if (item.condition) metaHtml += `<span class="modal-condition">${escHtml(item.condition)}</span>`;
  if (isSold) metaHtml += saleTypeNoteHtml(item);
  cardModalMeta.innerHTML = metaHtml;

  // eBay link — sold items link to completed listings search, not the (possibly relisted) item page
  const isSoldModal = currentMode === 'sold';
  cardModalLink.href = isSoldModal
    ? epnUrl(`https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(item.title)}&LH_Sold=1&LH_Complete=1`)
    : epnUrl(item.itemUrl || '#');
  // rel=sponsored marks these as paid links for search engines; the visible
  // tag is the FTC-facing disclosure, which has to sit next to the link
  // itself rather than only in the footer or the privacy policy.
  cardModalLink.rel = 'noopener sponsored noreferrer';
  cardModalLink.innerHTML = (isSoldModal ? 'View sold listings on eBay ↗' : 'View on eBay ↗')
    + '<span class="aff-tag">affiliate link</span>';

  // Everything we hold on this card, when the sale came from our own dataset.
  if (opts.history === false) { if (typeof _caReset === 'function') _caReset(); }
  else loadCardAnalysis(item);

  renderCardModalPromo();

  // Show modal
  cardModal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeCardModal() {
  cardModal.classList.add('hidden');
  document.body.style.overflow = '';
  // Destroy the analysis chart — Chart.js keeps a live canvas registration,
  // and reopening on another card would otherwise collide with it.
  if (typeof _caReset === 'function') _caReset();
}

// Close on overlay click
cardModal.querySelector('.card-modal-overlay').addEventListener('click', closeCardModal);
// Close on X button
cardModal.querySelector('.card-modal-close').addEventListener('click', closeCardModal);
// Close on Escape key
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !cardModal.classList.contains('hidden')) {
    closeCardModal();
  }
});

// ---- eBay Partner Network Affiliate Tracking ----
const EPN_PARAMS = 'mkcid=1&mkrid=711-53200-19255-0&siteid=0&campid=5339145753&toolid=10001&mkevt=1';
// The site's own accounts never send affiliate clicks (EPN, Oct 2026: clicks
// and purchases by the publisher through its own links are not allowed). Once
// one of these signs in on a device, the device is marked and stays excluded
// after signing out, so a card bought from the owner's phone never earns the
// site a commission. The landing pages honour the same mark.
const NO_AFFILIATE_ACCOUNTS = ['cardhuddlecollectors'];
const NO_AFFILIATE_KEY = 'chNoAffiliate';
// Ad-free (owner, Oct 2026): the site's own accounts never see Google ads, and
// an ad-free plan can set the same flag later. The flag is read by a guard in
// each page's <head> that pauses AdSense's ad requests before its script runs
// (Google's own switch: nothing requested, nothing hidden). It sticks to the
// device, as the affiliate one does, so signing out does not bring ads back
// to the owner's phone.
const AD_FREE_EMAILS = ['cardhuddleoffical@gmail.com'];
const AD_FREE_KEY = 'chAdFree';
function _adFree() {
  try {
    if (localStorage.getItem(AD_FREE_KEY) === '1') return true;
    const name = String(localStorage.getItem('cardHuddleCurrentUser') || '');
    let email = '';
    try {
      const users = JSON.parse(localStorage.getItem('cardHuddleUsers') || '{}');
      const rec = users[name.toLowerCase()] || users[name];
      email = String((rec && rec.email) || '').toLowerCase();
    } catch (_) { /* no local accounts */ }
    if (NO_AFFILIATE_ACCOUNTS.includes(name.toLowerCase()) || AD_FREE_EMAILS.includes(email)) {
      _markOwnerAdFree();
      return true;
    }
  } catch (_) { /* storage blocked: ads as normal */ }
  return false;
}
// The owner's mark: no source, so it is never taken back. Ads already on the
// page (it was opened signed out) go at once, not on the next visit.
function _markOwnerAdFree() {
  try { localStorage.setItem(AD_FREE_KEY, '1'); localStorage.removeItem('chAdFreeSrc'); } catch (_) {}
  _removeAds();
}
_adFree();

// Every ad's label offers the way out: the Ad-free plan.
const AD_LABEL = '<p class="ad-label">Advertisement<span aria-hidden="true"> &middot; </span>'
  + '<button type="button" class="ad-remove-link" onclick="openAdFree()">Remove ads</button></p>';

// ---- The Ad-free plan (owner, Oct 2026): $2.99/mo or $24.99/yr ----
// A paid plan marks the device the way the owner's account does (chAdFree),
// with chAdFreeSrc saying it came from a subscription, so it is taken back
// when the plan ends or the account signs out. The owner's mark has no source
// and is never taken back.
const AD_FREE_SRC_KEY = 'chAdFreeSrc';
let _adFreeState = null;   // { on, billing } from the last check
function _removeAds() {
  document.querySelectorAll('#home-ad, .results-ad, .cl-ad-row, .market-ad').forEach(el => el.remove());
  (window.adsbygoogle = window.adsbygoogle || []).pauseAdRequests = 1;
}
function _dropPlanAdFree() {
  try {
    if (localStorage.getItem(AD_FREE_SRC_KEY) === 'sub') {
      localStorage.removeItem(AD_FREE_KEY);
      localStorage.removeItem(AD_FREE_SRC_KEY);
    }
  } catch (_) {}
}
async function _refreshAdFreePlan() {
  if (!getSessionToken()) { _dropPlanAdFree(); _adFreeState = null; return null; }
  try {
    const r = await authFetch('/api/auth/me');
    if (r.status === 401) { _dropPlanAdFree(); _adFreeState = null; return null; }
    if (!r.ok) return _adFreeState;
    const d = await r.json();
    // A home-screen app on iPhone starts with storage of its own, without the
    // local copy of the account _adFree() reads the email from, so the owner
    // is also recognised by the address the server has.
    if (d && (d.owner || AD_FREE_EMAILS.includes(String(d.email || '').toLowerCase()))) {
      _markOwnerAdFree();
      _adFreeState = { on: true, plus: true, owner: true, tier: d.tier || null, billing: !!(d.subscription && d.subscription.stripeCustomerId) };
      return _adFreeState;
    }
    const sub = d && d.subscription;
    // Ads go with any plan (Ad-free or Huddle+); the AI with Huddle+ only.
    const on = typeof d.adFree === 'boolean' ? d.adFree
      : !!(sub && sub.plan === 'adfree' && (sub.status === 'active' || sub.status === 'trialing'));
    _adFreeState = { on, plus: !!d.huddlePlus, tier: d.tier || null, billing: !!(sub && sub.stripeCustomerId) };
    if (on) {
      try {
        if (localStorage.getItem(AD_FREE_KEY) !== '1') { localStorage.setItem(AD_FREE_KEY, '1'); localStorage.setItem(AD_FREE_SRC_KEY, 'sub'); }
      } catch (_) {}
      _removeAds();
    } else {
      _dropPlanAdFree();
      // The owner's mark is kept on the device, so an account signed in after
      // the owner's looked like it had a plan when it did not. The server
      // has just said this account does not.
      try { localStorage.removeItem(AD_FREE_KEY); localStorage.removeItem(AD_FREE_SRC_KEY); } catch (_) {}
    }
    return _adFreeState;
  } catch (_) { return _adFreeState; }
}

// ---- Plans (owner, Oct 2026): Ad-free, or Huddle+ in three sizes ----
// Each Huddle+ plan is a monthly allowance of AI tokens; the cards say
// plainly what each one buys, from the server's own numbers (/api/ai/usage),
// so the difference between the plans is the real one.
const PLAN_FALLBACK = [
  { id: 'adfree', name: 'Ad-free', monthly: 199, yearly: 1699, tokens: 0, answers: 0, deep: 0 },
  { id: 'rookie', name: 'Huddle+ Rookie', monthly: 499, tokens: 3000000, tokensShown: 2500000, answers: 900, deep: 50 },
  { id: 'veteran', name: 'Huddle+ Veteran', monthly: 999, tokens: 7000000, tokensShown: 6500000, answers: 2100, deep: 115 },
  { id: 'hof', name: 'Huddle+ Hall of Fame', monthly: 1999, tokens: 13000000, tokensShown: 12500000, answers: 3900, deep: 215 },
];
let _plans = null;
let _planTrial = null; // { days, tokens, remind } while this account can still start the free trial
const _usd = (c) => '$' + (c / 100).toFixed(2);
const _num = (n) => Number(n).toLocaleString('en-US');
const _tok = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)} million` : _num(n));
// The day a trial started now would first charge: what a collector most wants
// to know before Stripe asks for a card (owner, Nov 2026).
const _trialEnds = (days) => new Date(Date.now() + days * 86400000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
function _trialStrip() {
  if (!_planTrial) return '';
  const tick = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>';
  return `<div class="trial-strip" role="note">
      <span class="trial-strip-head">Huddle+ free trial</span>
      <span>${tick}<b>$0 due today</b></span>
      <span>${tick}Not charged until ${_trialEnds(_planTrial.days)}</span>
      <span>${tick}Cancel anytime in Manage billing</span>
      ${_planTrial.remind ? `<span>${tick}We'll email you 3 days and 2 days before it ends</span>` : ''}
    </div>`;
}
function _planCard(p, current) {
  const mine = current === p.id;
  const best = p.id === 'veteran';
  const trial = p.tokens && !current && _planTrial;
  const lines = p.tokens
    ? [...(trial ? [`<b>$0 today.</b> Free until ${_trialEnds(_planTrial.days)}, then ${_usd(p.monthly)}/month`] : []), `No ads anywhere`, `<b>About ${_num(p.answers)} AI answers</b> a month`, `or about ${_num(p.deep)} Deep answers`, `${_tok(p.tokensShown || p.tokens)}+ AI tokens each month`]
    : [`No ads anywhere`, `No Huddle AI`, `Supports the free site`];
  return `<div class="plan-card${best ? ' plan-best' : ''}${mine ? ' plan-mine' : ''}" data-tier="${p.id}">
    ${best ? '<span class="plan-badge">Most popular</span>' : ''}${mine ? '<span class="plan-badge plan-badge-mine">Your plan</span>' : ''}
    <div class="plan-name">${escHtml(p.name)}</div>
    <div class="plan-price">${_usd(p.monthly)}<span>/month</span></div>
    <ul class="plan-lines">${lines.map(l => `<li>${l}</li>`).join('')}</ul>
    ${mine ? '<button type="button" class="plan-btn" disabled>Current plan</button>'
      : `<button type="button" class="plan-btn" data-tier="${p.id}" data-period="monthly"${trial ? ' data-trial="1"' : ''}>${current ? 'Switch to this' : trial ? `Start ${_planTrial.days}-day free trial` : 'Choose'}</button>`}
    ${trial && !mine ? '<p class="plan-trial-note">Card needed, nothing charged today</p>' : ''}
    ${p.yearly && !mine ? `<button type="button" class="plan-yearly" data-tier="${p.id}" data-period="yearly">or ${_usd(p.yearly)} a year</button>` : ''}
  </div>`;
}
function _adFreeModal() {
  let m = document.getElementById('adfree-modal');
  if (m) return m;
  m = document.createElement('div');
  m.id = 'adfree-modal';
  m.className = 'adfree-modal hidden';
  m.setAttribute('role', 'dialog');
  m.setAttribute('aria-modal', 'true');
  m.setAttribute('aria-labelledby', 'adfree-title');
  m.innerHTML = `
    <div class="adfree-overlay" onclick="closeAdFree()"></div>
    <div class="adfree-box plan-box">
      <button type="button" class="adfree-close" onclick="closeAdFree()" aria-label="Close"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
      <h3 id="adfree-title" class="adfree-title">Choose your plan</h3>
      <p class="adfree-sub">Every search, price and tool on The Card Huddle stays free. A plan removes the ads, and Huddle+ adds <b>Huddle AI</b>: what any card is worth, whether to grade it, and how a player's market is moving, from real sales.</p>
      <div id="trial-strip-slot"></div>
      <div class="plan-grid" id="plan-grid"></div>
      <p class="adfree-fine" id="adfree-fine">A Deep answer thinks harder on a stronger model and uses about 20 times the tokens of a normal answer. New tokens arrive on the 1st of each month; unused ones do not roll over. Change or cancel anytime. Secure checkout by Stripe.</p>
      <div class="adfree-done hidden" id="adfree-done"><button type="button" class="adfree-manage" id="adfree-manage">Manage billing</button></div>
      <p class="adfree-msg" id="adfree-msg" role="status" aria-live="polite"></p>
    </div>`;
  document.body.appendChild(m);
  m.querySelector('#plan-grid').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tier]');
    if (b && !b.disabled) _startAdFreeCheckout(b.dataset.tier, b.dataset.period, b);
  });
  m.querySelector('#adfree-manage').addEventListener('click', _openAdFreeBilling);
  return m;
}
function _paintPlans(m) {
  const st = _adFreeState || {};
  const current = getSessionToken() && st.on ? (st.tier || (st.owner ? null : 'rookie')) : null;
  m.querySelector('#plan-grid').innerHTML = (_plans || PLAN_FALLBACK).map(p => _planCard(p, current)).join('');
  const strip = m.querySelector('#trial-strip-slot');
  if (strip) strip.innerHTML = current ? '' : _trialStrip();
  m.querySelector('#adfree-title').textContent = st.owner ? 'Plans (you have everything as the owner)' : current ? 'Your plan' : 'Choose your plan';
  m.querySelector('#adfree-done').classList.toggle('hidden', !(current && st.billing));
}
async function openAdFree() {
  const m = _adFreeModal();
  const msg = m.querySelector('#adfree-msg');
  msg.textContent = '';
  _paintPlans(m);
  m.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  const first = m.querySelector('.plan-btn:not([disabled]), .adfree-close');
  if (first) setTimeout(() => first.focus(), 30);
  try {
    const u = await (await authFetch('/api/ai/usage')).json();
    if (u && Array.isArray(u.plans) && u.plans.length) _plans = u.plans;
    _planTrial = u && u.trialEligible ? { days: u.trialDays || 7, tokens: u.trialTokens || 2.5e6, remind: !!u.trialReminders } : null;
    if (_planTrial) { const f = m.querySelector('#adfree-fine'); if (f && !/free trial/.test(f.textContent)) f.textContent = `Free trial: ${_planTrial.days} days on any Huddle+ plan with ${_tok(_planTrial.tokens)}+ AI tokens, then the plan's price each month. Cancel before it ends and you pay nothing. One trial per account. ` + f.textContent; }
    if (u && u.deepTimes) { const f = m.querySelector('#adfree-fine'); f.textContent = f.textContent.replace(/about \d+ times/, `about ${u.deepTimes} times`); }
  } catch (_) { /* the fallback numbers stand */ }
  if (getSessionToken()) await _refreshAdFreePlan();
  _paintPlans(m);
}
function closeAdFree() {
  const m = document.getElementById('adfree-modal');
  if (m) m.classList.add('hidden');
  document.body.style.overflow = '';
}
document.addEventListener('keydown', (e) => {
  const m = document.getElementById('adfree-modal');
  if (e.key === 'Escape' && m && !m.classList.contains('hidden')) closeAdFree();
});
async function _startAdFreeCheckout(tier, period, btn) {
  const msg = document.getElementById('adfree-msg');
  if (!getSessionToken()) {
    // An account to put the plan on first; the box comes back after logging in.
    try { localStorage.setItem('chAdFreeAfterLogin', tier || 'rookie'); } catch (_) {}
    closeAdFree();
    showLogin();
    return;
  }
  const btns = document.querySelectorAll('#plan-grid button[data-tier]');
  btns.forEach(b => { b.disabled = true; });
  if (btn) btn.classList.add('is-loading');
  msg.textContent = (_adFreeState && _adFreeState.on) ? 'Switching your plan…'
    : btn && btn.dataset.trial ? `Opening secure checkout… Stripe asks for a card to start the trial, but charges $0 today. Cancel before ${_trialEnds(_planTrial ? _planTrial.days : 7)} and you pay nothing.`
    : 'Opening secure checkout…';
  try {
    const r = await authFetch('/api/stripe/create-checkout-adfree', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tier, period }),
    });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.url) { location.href = d.url; return; }
    if (r.ok && d.changed) {
      await _refreshAdFreePlan();
      if (_hai) _hai.usage = null;
      _paintPlans(document.getElementById('adfree-modal'));
      msg.textContent = 'Done: your plan is switched. Stripe adjusts the price for the rest of this month.';
      return;
    }
    if (r.status === 401) { closeAdFree(); showLogin(); return; }
    msg.textContent = d.error || 'Checkout is not available right now. Please try again soon.';
  } catch (_) {
    msg.textContent = 'Could not reach checkout. Check your connection and try again.';
  }
  btns.forEach(b => { b.disabled = false; });
  _paintPlans(document.getElementById('adfree-modal'));
}
async function _openAdFreeBilling() {
  const msg = document.getElementById('adfree-msg');
  msg.textContent = 'Opening billing…';
  try {
    const r = await authFetch('/api/stripe/create-portal-session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.url) { location.href = d.url; return; }
    msg.textContent = d.error || 'Billing is not available right now.';
  } catch (_) { msg.textContent = 'Could not reach billing. Try again soon.'; }
}
// ---- Huddle AI (owner, Oct 2026) ----
// Part of Huddle+ (the plan that was Ad-free): AI answers about any card's
// value, grading and the market, from Card Huddle's own sales (/api/ai/ask).
// A panel from the menu; without the plan it explains Huddle+ instead.
const _hai = { msgs: [], busy: false, usage: null, deep: false, photo: null, live: null, chatId: null };
const HAI_CHAT_KEY = 'chHaiChat';
function _haiEl() {
  let el = document.getElementById('hai');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'hai'; el.className = 'hai hidden';
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'hai-title');
  el.innerHTML = `<div class="hai-overlay" onclick="closeHuddleAI()"></div>
    <div class="hai-box">
      <div class="hai-head"><span class="hai-av" aria-hidden="true">&#10024;</span>
        <div class="hai-titles"><b id="hai-title">Huddle AI</b><span id="hai-usage">Answers from real Card Huddle sales</span></div>
        <button type="button" class="hai-hbtn" id="hai-chats-btn" aria-label="Your chats" title="Your chats"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg></button>
        <button type="button" class="hai-hbtn" id="hai-mem-btn" aria-label="What Huddle AI remembers" title="What Huddle AI remembers"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 1 5 3 3 0 0 0 4 3V3zM15 3a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-1 5 3 3 0 0 1-4 3V3z"/></svg></button>
        <button type="button" class="hai-x" onclick="closeHuddleAI()" aria-label="Close">&times;</button></div>
      <div class="hai-side hidden" id="hai-side"></div>
      <div class="hai-meter hidden" id="hai-meter" role="progressbar" aria-label="AI tokens used this month" aria-valuemin="0" aria-valuemax="100"><span id="hai-meter-fill"></span></div>
      <div class="hai-log" id="hai-log" aria-live="polite"></div>
      <div class="hai-gate hidden" id="hai-gate"></div>
      <div class="hai-deep-row hidden" id="hai-deep-row"><label class="hai-deep"><input type="checkbox" id="hai-deep"> <b>Deep answer</b></label><span class="hai-deep-note" id="hai-deep-note">thinks harder, uses about 20× the tokens</span></div>
      <div class="hai-attach hidden" id="hai-attach"><img id="hai-attach-img" alt="Card photo to ask about"><span>Photo attached</span><button type="button" class="hai-attach-x" id="hai-attach-x" aria-label="Remove photo">&times;</button></div>
      <form class="hai-form" id="hai-form"><button type="button" class="hai-mic hai-cam" id="hai-cam" aria-label="Ask about a card photo"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/></svg></button><input type="file" id="hai-file" accept="image/*" hidden><textarea id="hai-q" rows="1" maxlength="500" placeholder="Ask about a card or player…" aria-label="Your question"></textarea>
        <button type="button" class="hai-mic hidden" id="hai-mic" aria-label="Speak your question" aria-pressed="false"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>
        <button type="submit" class="hai-send" id="hai-send" aria-label="Send"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></form>
    </div>`;
  document.body.appendChild(el);
  el.querySelector('#hai-form').addEventListener('submit', (e) => { e.preventDefault(); _haiAsk(); });
  const q = el.querySelector('#hai-q');
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); _haiAsk(); } });
  q.addEventListener('input', () => { q.style.height = 'auto'; q.style.height = Math.min(120, q.scrollHeight) + 'px'; });
  el.querySelector('#hai-deep').addEventListener('change', (e) => { _hai.deep = e.target.checked; });
  el.querySelector('#hai-cam').addEventListener('click', () => el.querySelector('#hai-file').click());
  el.querySelector('#hai-file').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { _haiSetPhoto(await _haiShrink(f)); } catch (_) { _hai.msgs.push({ role: 'assistant', text: 'That photo could not be opened. Try another.', error: true }); _haiPaint(); }
  });
  el.querySelector('#hai-attach-x').addEventListener('click', () => _haiSetPhoto(null));
  el.querySelector('#hai-chats-btn').addEventListener('click', () => _haiSide('chats'));
  el.querySelector('#hai-mem-btn').addEventListener('click', () => _haiSide('memory'));
  el.querySelector('#hai-side').addEventListener('click', _haiSideClick);
  el.querySelector('#hai-log').addEventListener('click', _haiLogClick);
  _haiVoiceSetup(el);
  return el;
}
// Voice questions (owner, Oct 2026): the browser's own speech recognition
// (Safari's is Apple dictation, Chrome's Google's), so it costs nothing per
// question. The words appear in the box as they are heard and the question is
// sent when the speaker stops. The mic shows only where the browser has it.
function _haiVoiceSetup(el) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const mic = el.querySelector('#hai-mic');
  if (!SR || !mic) return;
  mic.classList.remove('hidden');
  const q = el.querySelector('#hai-q');
  const IDLE = 'Ask about a card or player…';
  let rec = null, heard = '', started = false, watchdog = 0, micAsked = false;
  const setOn = (on) => { mic.classList.toggle('on', on); mic.setAttribute('aria-pressed', String(on)); mic.setAttribute('aria-label', on ? 'Stop listening' : 'Speak your question'); };
  const say = (text) => { _hai.msgs.push({ role: 'assistant', text, error: true }); _haiPaint(); };
  // Back to idle whatever state the recogniser was left in. iPhone asks for
  // the microphone and then for speech recognition, and Safari sometimes
  // drops the second prompt: the recogniser then never starts or ends, and
  // the mic stayed stuck until the app was reopened.
  const reset = (abort) => {
    clearTimeout(watchdog);
    if (abort && rec) { try { rec.abort(); } catch (_) { /* gone */ } }
    rec = null; started = false; setOn(false); q.placeholder = IDLE;
  };
  const listen = () => {
    rec = new SR();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    heard = ''; started = false;
    rec.onstart = rec.onaudiostart = () => { started = true; clearTimeout(watchdog); };
    rec.onresult = (e) => {
      let text = '';
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      heard = text.trim();
      q.value = heard; q.dispatchEvent(new Event('input'));
    };
    rec.onerror = (e) => {
      const err = e && e.error;
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        say(started || micAsked ? 'Tap the mic again to speak. If it keeps stopping, allow Microphone and Speech Recognition for this site in Settings, then Safari.'
          : 'Microphone access is off for this site. Turn it on in your browser settings to ask by voice.');
      }
      // "no-speech" and "aborted" are a quiet stop, not a problem to report.
    };
    rec.onend = () => {
      const said = heard;
      reset(false);
      // Sent once the speaker stops, as a typed question would be.
      if (said) _haiAsk();
    };
    try { rec.start(); setOn(true); q.placeholder = 'Listening…'; }
    catch (_) { reset(false); say('Tap the mic again to speak.'); return; }
    // Never started (a permission prompt that vanished): let the next tap work.
    watchdog = setTimeout(() => { if (rec && !started) reset(true); }, 12000);
  };
  mic.addEventListener('click', async () => {
    if (rec) {
      if (started) { try { rec.stop(); } catch (_) { reset(true); } }   // stop: what was heard is sent
      else reset(true);                                                // stuck: start over
      return;
    }
    // The microphone first, on its own, the first time on this page: then
    // the speech-recognition prompt comes alone and is not lost.
    if (!micAsked && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      micAsked = true;
      try { const st = await navigator.mediaDevices.getUserMedia({ audio: true }); st.getTracks().forEach(t => t.stop()); }
      catch (_) { say('Microphone access is off for this site. Turn it on in your browser settings to ask by voice.'); return; }
    }
    listen();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden && rec) reset(true); });
  el.addEventListener('click', (e) => { if (e.target.closest('.hai-x, .hai-overlay') && rec) reset(true); });
}
// The answer's light markdown: paragraphs, "- " bullets and **bold**, on
// escaped text, so nothing the model writes runs as HTML.
// Saved chats and memory (owner, Nov 2026): past conversations on the
// account, and the notes Huddle AI keeps about the collector, both shown in
// a panel over the chat, where they can be opened, deleted or cleared.
let _haiSideView = null;
function _haiSideClose() {
  _haiSideView = null;
  const el = document.getElementById('hai');
  if (el) el.classList.remove('hai-side-open');
  const side = document.getElementById('hai-side');
  if (side) side.classList.add('hidden');
}
async function _haiSide(view) {
  const el = document.getElementById('hai'), side = document.getElementById('hai-side');
  if (_haiSideView === view) { _haiSideClose(); return; }
  _haiSideView = view;
  el.classList.add('hai-side-open'); side.classList.remove('hidden');
  side.innerHTML = '<p class="hai-side-empty">Loading…</p>';
  if (!getSessionToken()) { side.innerHTML = '<p class="hai-side-empty">Log in to keep your chats and what Huddle AI remembers.</p>'; return; }
  try {
    if (view === 'chats') {
      const d = await (await authFetch('/api/ai/chats')).json();
      const list = (d && d.chats) || [];
      side.innerHTML = `<div class="hai-side-head"><b>Your chats</b><button type="button" class="hai-side-new" data-new-chat>+ New chat</button></div>`
        + (list.length ? `<ul class="hai-side-list">${list.map(c => `<li><button type="button" class="hai-side-item${c.id === _hai.chatId ? ' is-on' : ''}" data-chat="${escHtml(c.id)}"><span>${escHtml(c.title || 'Chat')}</span><em>${new Date(c.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</em></button><button type="button" class="hai-side-del" data-del-chat="${escHtml(c.id)}" aria-label="Delete this chat">&times;</button></li>`).join('')}</ul>`
          : '<p class="hai-side-empty">No saved chats yet. Ask a question and it is kept here.</p>');
    } else {
      const d = await (await authFetch('/api/ai/memory')).json();
      const notes = (d && d.notes) || [];
      side.innerHTML = `<div class="hai-side-head"><b>What Huddle AI remembers</b>${notes.length ? '<button type="button" class="hai-side-new" data-forget-all>Forget all</button>' : ''}</div>
        <p class="hai-side-note">It notes what you tell it about your collecting (players, teams, how you grade or sell) so answers fit you. Say "remember…" to add something, or remove notes here.</p>`
        + (notes.length ? `<ul class="hai-side-list">${notes.map(n => `<li><span class="hai-side-mem">${escHtml(n.text)}</span><button type="button" class="hai-side-del" data-del-mem="${escHtml(n.id)}" aria-label="Forget this">&times;</button></li>`).join('')}</ul>`
          : '<p class="hai-side-empty">Nothing yet.</p>');
    }
  } catch (_) { side.innerHTML = '<p class="hai-side-empty">Could not load. Try again.</p>'; }
}
function _haiNewChat() {
  _hai.msgs = []; _hai.chatId = null;
  try { localStorage.removeItem(HAI_CHAT_KEY); } catch (_) {}
  _haiSideClose(); _haiPaint();
}
async function _haiLoadChat(id) {
  try {
    const r = await authFetch(`/api/ai/chats/${encodeURIComponent(id)}`);
    if (!r.ok) throw new Error('gone');
    const d = await r.json();
    _hai.chatId = id;
    try { localStorage.setItem(HAI_CHAT_KEY, id); } catch (_) {}
    _hai.msgs = (d.msgs || []).map(m => m.role === 'user'
      ? { role: 'user', text: m.text || (m.photo ? '📷 Card photo' : ''), photoSaved: !!m.photo }
      : { role: 'assistant', text: m.text, id: m.id, deep: !!m.deep, steps: m.steps || [], followUps: m.followUps || [], visuals: m.visuals || [] });
    return true;
  } catch (_) {
    if (_hai.chatId === id) { _hai.chatId = null; try { localStorage.removeItem(HAI_CHAT_KEY); } catch (_) {} }
    return false;
  }
}
async function _haiSideClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.hasAttribute('data-new-chat')) return _haiNewChat();
  if (t.dataset.chat) { if (await _haiLoadChat(t.dataset.chat)) { _haiSideClose(); _haiPaint(); } return; }
  if (t.dataset.delChat) {
    await authFetch(`/api/ai/chats/${encodeURIComponent(t.dataset.delChat)}`, { method: 'DELETE' }).catch(() => {});
    if (t.dataset.delChat === _hai.chatId) { _hai.msgs = []; _hai.chatId = null; try { localStorage.removeItem(HAI_CHAT_KEY); } catch (_) {} _haiPaint(); }
    _haiSideView = null; return _haiSide('chats');
  }
  if (t.dataset.delMem || t.hasAttribute('data-forget-all')) {
    if (t.hasAttribute('data-forget-all') && !confirm('Forget everything Huddle AI remembers about you?')) return;
    await authFetch(`/api/ai/memory/${encodeURIComponent(t.dataset.delMem || 'all')}`, { method: 'DELETE' }).catch(() => {});
    _haiSideView = null; return _haiSide('memory');
  }
}
// A card photo, shrunk in the browser (longest side 1280px, JPEG) so it
// uploads fast and costs fewer tokens to read.
function _haiShrink(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
    img.src = url;
  });
}
function _haiSetPhoto(dataUrl) {
  _hai.photo = dataUrl || null;
  const box = document.getElementById('hai-attach');
  if (!box) return;
  box.classList.toggle('hidden', !dataUrl);
  if (dataUrl) document.getElementById('hai-attach-img').src = dataUrl;
  const q = document.getElementById('hai-q');
  if (q) q.placeholder = dataUrl ? 'Ask about this card, or just send' : 'Ask about a card or player…';
}
// Thumbs and follow-up chips under an answer.
function _haiLogClick(e) {
  const v = e.target.closest('[data-vote]');
  if (v) {
    const m = _hai.msgs[Number(v.dataset.i)];
    if (!m || m.vote) return;
    m.vote = v.dataset.vote;
    const asked = _hai.msgs.slice(0, Number(v.dataset.i)).reverse().find(x => x.role === 'user');
    authFetch('/api/ai/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: m.id, vote: m.vote, q: asked ? asked.text : '', a: m.text, deep: !!m.deep, photo: !!(asked && asked.photo) }) }).catch(() => {});
    _haiPaint();
    return;
  }
  const more = e.target.closest('[data-sales-more]');
  if (more) { const box = more.closest('.hai-sales'); box.classList.toggle('hai-sales-open'); more.textContent = box.classList.contains('hai-sales-open') ? 'Show fewer' : `Show all ${box.querySelectorAll('.hai-sale').length} sales`; return; }
  const f = e.target.closest('[data-follow]');
  if (f && !_hai.busy) { document.getElementById('hai-q').value = f.dataset.follow; _haiAsk(); }
}
function _haiFormat(text) {
  const inline = (t) => escHtml(t).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  return String(text || '').split(/\n{2,}/).map(block => {
    const lines = block.split('\n').filter(l => l.trim());
    if (lines.length && lines.every(l => /^\s*[-*•]\s+/.test(l))) return `<ul>${lines.map(l => `<li>${inline(l.replace(/^\s*[-*•]\s+/, ''))}</li>`).join('')}</ul>`;
    return `<p>${lines.map(inline).join('<br>')}</p>`;
  }).join('');
}
// The pictures under an answer (owner, Oct 2026): the card's photo with its
// sold prices by day, a player's trend line, and copies for sale on eBay now
// (affiliate links). Drawn from what the AI looked up, as small inline SVG.
function _haiSpark(points, key) {
  const pts = (points || []).filter(p => Number.isFinite(p[key]));
  if (pts.length < 2) return '';
  const W = 240, H = 64, P = 4;
  const vs = pts.map(p => p[key]), lo = Math.min(...vs), hi = Math.max(...vs), span = hi - lo || 1;
  const xy = pts.map((p, i) => [P + (i * (W - 2 * P)) / (pts.length - 1), H - P - ((p[key] - lo) * (H - 2 * P)) / span]);
  const line = xy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${P},${H - P} ${line} ${W - P},${H - P}`;
  const [lx, ly] = xy[xy.length - 1];
  return `<svg class="hai-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Trend over ${pts.length} points">
    <polygon points="${area}" class="hai-spark-area"/><polyline points="${line}" class="hai-spark-line"/><circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="3" class="hai-spark-dot"/></svg>`;
}
// The AI's charts as the market page draws them (owner, Nov 2026): every
// point a dot, tap or drag across to read a day's value, instead of a
// squashed line. The small line shows until Chart.js is there.
let _haiChartN = 0;
function _haiChart(points, key) {
  const pts = (points || []).filter(p => Number.isFinite(p[key]));
  if (pts.length < 2) return '';
  const id = 'haic' + (++_haiChartN);
  const data = { key, labels: pts.map(p => p.date), values: pts.map(p => p[key]) };
  return `<div class="hai-chart-read" id="${id}-r">Tap or drag across the chart</div><div class="hai-chart" id="${id}" data-chart="${escHtml(JSON.stringify(data))}">${_haiSpark(points, key)}</div>`;
}
function _haiMountCharts() {
  const boxes = document.querySelectorAll('#hai-log .hai-chart[data-chart]:not([data-mounted])');
  if (!boxes.length) return;
  if (!_chartReady(_haiMountCharts)) return;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#5ece99';
  const muted = getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim() || '#8a93a6';
  for (const box of boxes) {
    let d; try { d = JSON.parse(box.dataset.chart); } catch (_) { continue; }
    box.dataset.mounted = '1';
    box.innerHTML = '<canvas></canvas>';
    const price = d.key === 'price';
    const fmt = (v) => (price ? _haiMoney(v) : Number(v).toFixed(1));
    const first = d.values[0];
    const chart = new Chart(box.querySelector('canvas'), {
      type: 'line',
      data: { labels: d.labels.map(_haiDay), datasets: [{ data: d.values, borderColor: accent, backgroundColor: accent + '22', fill: true, tension: 0.25,
        borderWidth: 2, pointRadius: d.values.length > 40 ? 1.5 : 3, pointBackgroundColor: accent, pointHoverRadius: 6 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false,
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => fmt(c.parsed.y) } } },
        scales: { x: { ticks: { color: muted, maxTicksLimit: 5, maxRotation: 0, font: { size: 10 } }, grid: { display: false } },
          y: { ticks: { color: muted, maxTicksLimit: 4, font: { size: 10 }, callback: (v) => fmt(v) }, grid: { color: 'rgba(148,163,184,0.12)' } } } },
    });
    (_hai.charts = _hai.charts || []).push(chart);
    attachPointReadout(chart, box.id + '-r', (i) => {
      const v = d.values[i];
      const vs = !price && first ? ` · ${v >= first ? '+' : '−'}${Math.abs(((v - first) / first) * 100).toFixed(1)}% vs start` : '';
      return `<b>${escHtml(_haiDay(d.labels[i]))}</b> · ${escHtml(fmt(v))}${escHtml(vs)}`;
    });
  }
}
function _haiMoney(v) { return v == null ? '-' : '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: v >= 100 ? 0 : 2 }); }
function _haiDay(d) { const t = new Date(`${d}T12:00:00`); return isNaN(t) ? '' : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); }
// The sales an answer is built on (owner, Oct 2026): newest first, five
// shown and the rest a tap away, each to its eBay listing.
function _haiSalesList(rows) {
  if (!Array.isArray(rows) || !rows.length) return '';
  const row = (r, k) => `<li class="hai-sale${k >= 5 ? ' hai-sale-more' : ''}">${r.url ? `<a href="${escHtml(epnUrl(r.url))}" target="_blank" rel="noopener sponsored">` : '<span>'}
    ${r.image ? `<img src="${escHtml(r.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="hai-sale-noimg"></span>'}
    <span class="hai-sale-body"><span class="hai-sale-t">${escHtml(r.title)}</span><span class="hai-sale-m"><em>${escHtml(r.grade || 'Raw')}</em> · ${_haiDay(r.date)}</span></span>
    <b>${_haiMoney(r.price)}</b>${r.url ? `${EBAY_TAG}</a>` : '</span>'}</li>`;
  return `<div class="hai-sales"><span class="hai-card-k">Recent sales</span><ol>${rows.map(row).join('')}</ol>${rows.length > 5
    ? `<button type="button" class="hai-sales-all" data-sales-more>Show all ${rows.length} sales</button>` : ''}<span class="hai-aff">Sold prices from eBay · affiliate links</span></div>`;
}
function _haiVisuals(list) {
  return `<div class="hai-vis">${list.map(v => {
    if (v.kind === 'sales') {
      const pts = v.points || [];
      const span = pts.length >= 2 ? `${_haiDay(pts[0].date)} – ${_haiDay(pts[pts.length - 1].date)}` : '';
      const photo = v.photo && v.photo.src
        ? `<a class="hai-photo" ${v.photo.url ? `href="${escHtml(v.photo.url)}" target="_blank" rel="noopener"` : ''}><img src="${escHtml(v.photo.src)}" alt="${escHtml(v.query || 'Card')}" loading="lazy" referrerpolicy="no-referrer"></a>` : '';
      return `<div class="hai-card">${photo}<div class="hai-card-body">
        <span class="hai-card-k">Sold prices</span><b class="hai-card-v">${_haiMoney(v.median)}</b>
        <span class="hai-card-sub">typical of ${v.n} sale${v.n === 1 ? '' : 's'}${v.low != null && v.high != null && v.low !== v.high ? ` · ${_haiMoney(v.low)}–${_haiMoney(v.high)}` : ''}</span>
        ${_haiChart(pts, 'price')}${span ? `<span class="hai-card-sub">${span}</span>` : ''}
        <a class="hai-more" href="/?q=${encodeURIComponent(v.query || '')}" onclick="closeHuddleAI()">See every sale &rarr;</a></div></div>${_haiSalesList(v.recent)}`;
    }
    if (v.kind === 'grading') {
      return `<div class="hai-card"><div class="hai-card-body">
        <span class="hai-card-k">Grading check · ${escHtml(v.grader)}${v.fee != null ? ` · ${_haiMoney(v.fee)} fee` : ''}</span>
        <table class="hai-grades"><thead><tr><th>Grade</th><th>Typical</th><th>Sales</th><th>After fee</th></tr></thead><tbody>${v.rows.map(r => `<tr><td>${escHtml(r.label)}</td><td>${_haiMoney(r.median)}</td><td>${r.sales}</td><td class="${r.net == null ? '' : r.net > 0 ? 'hai-up' : 'hai-down'}">${r.net == null ? '–' : (r.net > 0 ? '+' : '−') + _haiMoney(Math.abs(r.net))}</td></tr>`).join('')}</tbody></table>
        <a class="hai-more" href="/?q=${encodeURIComponent(v.query || '')}" onclick="closeHuddleAI()">See every sale &rarr;</a></div></div>${_haiSalesList(v.recent)}`;
    }
    if (v.kind === 'trend') {
      const up = v.changePct > 0, flat = !v.changePct;
      return `<div class="hai-card"><div class="hai-card-body">
        <span class="hai-card-k">${escHtml(v.player || 'Player')} · ${v.days} days</span>
        <b class="hai-card-v ${flat ? '' : up ? 'hai-up' : 'hai-down'}">${v.changePct > 0 ? '+' : ''}${v.changePct != null ? v.changePct + '%' : '-'}</b>
        ${_haiChart(v.points, 'value')}</div></div>`;
    }
    if (v.kind === 'listings') {
      return `<div class="hai-live"><span class="hai-card-k">For sale on eBay now</span><div class="hai-live-row">${v.items.map(it => `
        <a class="hai-live-item" href="${escHtml(epnUrl(it.url))}" target="_blank" rel="noopener sponsored">
          ${it.image ? `<img src="${escHtml(it.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="hai-live-noimg"></span>'}
          <b>${_haiMoney(it.price)}</b><span>${escHtml(it.title)}</span>${EBAY_TAG}</a>`).join('')}</div>
        <span class="hai-aff">Asking prices, not sold prices · affiliate links</span></div>`;
    }
    return '';
  }).join('')}</div>`;
}
const HAI_EXAMPLES = ['What is a 2024 Prizm Jayden Daniels Silver worth?', 'Should I grade a raw Bo Nix Prizm rookie?', "How are Brock Purdy's cards doing this month?", 'What is my inventory worth, and which cards have notes?'];
function _haiPaint() {
  const log = document.getElementById('hai-log');
  if (!log) return;
  (_hai.charts || []).forEach(c => { try { c.destroy(); } catch (_) { /* gone */ } });
  _hai.charts = [];
  const intro = `<div class="hai-msg hai-bot"><p>Ask me about any card: what it sells for, whether it's worth grading, or how a player's market is moving.</p>
    <div class="hai-chips">${HAI_EXAMPLES.map(t => `<button type="button" class="hai-chip">${escHtml(t)}</button>`).join('')}</div></div>`;
  const lastBot = _hai.msgs.map((m, i) => (m.role === 'assistant' && !m.error ? i : -1)).filter(i => i >= 0).pop();
  const stepsHtml = (steps, live) => (steps && steps.length
    ? `<details class="hai-steps"${live ? ' open' : ''}><summary>${live ? 'Working on it' : `How I found this · ${steps.length} step${steps.length === 1 ? '' : 's'}`}</summary><ol>${steps.map((t, k) => `<li class="${live && k === steps.length - 1 && !(_hai.live && _hai.live.text) ? 'hai-step-now' : 'hai-step-done'}">${escHtml(t)}</li>`).join('')}</ol></details>` : '');
  log.innerHTML = intro + _hai.msgs.map((m, i) => (m.role === 'assistant' && !m.error ? stepsHtml(m.steps, false) : '') + `<div class="hai-msg hai-${m.role === 'user' ? 'me' : 'bot'}${m.error ? ' hai-err' : ''}">${m.photo ? `<img class="hai-msg-photo" src="${escHtml(m.photo)}" alt="Card photo">` : ''}${m.deep ? '<span class="hai-deep-tag">Deep answer</span>' : ''}${m.role === 'user' ? (m.text ? `<p>${escHtml(m.text)}</p>` : '') : _haiFormat(m.text)}</div>${m.visuals && m.visuals.length ? _haiVisuals(m.visuals) : ''}`
    + (m.role === 'assistant' && !m.error && m.id ? `<div class="hai-fb">${m.vote ? `<span class="hai-fb-thanks">${m.vote === 'up' ? 'Thanks!' : 'Thanks, we will use this to improve.'}</span>`
      : `<button type="button" class="hai-fb-btn" data-vote="up" data-i="${i}" aria-label="Good answer">&#128077;</button><button type="button" class="hai-fb-btn" data-vote="down" data-i="${i}" aria-label="Bad answer">&#128078;</button>`}</div>` : '')
    + (i === lastBot && !_hai.busy && m.followUps && m.followUps.length ? `<div class="hai-follow">${m.followUps.map(t => `<button type="button" class="hai-chip" data-follow="${escHtml(t)}">${escHtml(t)}</button>`).join('')}</div>` : '')).join('')
    + (_hai.busy && _hai.live ? stepsHtml(_hai.live.steps, true) : '')
    + (_hai.busy ? (_hai.live && _hai.live.text
      ? `<div class="hai-msg hai-bot" id="hai-live">${_haiFormat(_hai.live.text)}</div>`
      : `<div class="hai-msg hai-bot hai-typing" aria-label="Thinking"><span></span><span></span><span></span><em id="hai-status">${escHtml((_hai.live && _hai.live.status) || '')}</em></div>`) : '');
  log.querySelectorAll('.hai-chip').forEach(b => b.addEventListener('click', () => {
    if (!_hai.usage || !_hai.usage.plus) return;
    document.getElementById('hai-q').value = b.textContent; _haiAsk();
  }));
  _haiMountCharts();
  log.scrollTop = log.scrollHeight;
}
function _haiUsageLine(u) {
  const el = document.getElementById('hai-usage');
  const meter = document.getElementById('hai-meter'), row = document.getElementById('hai-deep-row');
  if (!el || !u) return;
  const metered = u.plus && !u.unlimited && u.tokens;
  if (meter) meter.classList.toggle('hidden', !metered);
  if (row) row.classList.toggle('hidden', !u.plus);
  if (u.deepTimes) { const n = document.getElementById('hai-deep-note'); if (n) n.textContent = `thinks harder, uses about ${u.deepTimes}× the tokens`; }
  if (!u.plus) { el.textContent = 'Part of Huddle+'; return; }
  if (!metered) { el.textContent = 'Answers from real Card Huddle sales'; return; }
  const pct = Math.min(100, Number(u.pct) || 0);
  const day = new Date(u.resetsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const extra = Number(u.extraTokens) || 0;
  el.innerHTML = `${escHtml(u.tierName || 'Huddle+')} · ${pct < 1 && pct > 0 ? '&lt;1' : Math.round(pct)}% of this month's tokens used · new tokens ${escHtml(day)}`
    + (extra > 0 ? ` · <b>+${escHtml(_tok(extra))} extra</b>` : '')
    + (u.canTopup ? ` · <button type="button" class="hai-topup-link" onclick="openHaiTopup()">Buy tokens</button>` : '');
  const fill = document.getElementById('hai-meter-fill');
  if (fill) { fill.style.width = pct + '%'; fill.className = pct >= 90 ? 'hai-meter-low' : ''; }
  if (meter) meter.setAttribute('aria-valuenow', String(Math.round(pct)));
}
function _haiGate(u) {
  const gate = document.getElementById('hai-gate'), form = document.getElementById('hai-form');
  const out = !!(u && u.plus && !u.unlimited && u.tokens && u.pct >= 100 && !(Number(u.extraTokens) > 0));
  const locked = !u || !u.plus || out;
  gate.classList.toggle('hidden', !locked); form.classList.toggle('hidden', locked);
  document.getElementById('hai').classList.toggle('hai-locked', locked);
  if (!locked) return;
  const rookie = ((u && u.plans) || PLAN_FALLBACK).find(p => p.id === 'rookie') || PLAN_FALLBACK[1];
  gate.innerHTML = out
    ? (u.canTopup
      ? `<p><b>You've used this month's AI tokens.</b> Buy extra tokens to keep going: they never expire. Or wait for new ones on the 1st, or move to a bigger plan.</p><button type="button" class="hai-cta" onclick="openHaiTopup()">Buy extra tokens</button><button type="button" class="hai-cta hai-cta-ghost" onclick="closeHuddleAI(); openAdFree();">See plans</button>`
      : `<p><b>You've used this month's AI tokens.</b> New ones arrive on the 1st, or a bigger plan gives you more right away.</p><button type="button" class="hai-cta" onclick="closeHuddleAI(); openAdFree();">See plans</button>`)
    : !u || !u.signedIn
    ? `<p><b>Huddle AI comes with Huddle+</b>: no ads, plus about ${_num(rookie.answers)} AI answers a month from real sales, from ${_usd(rookie.monthly)} a month.</p><button type="button" class="hai-cta" onclick="closeHuddleAI(); showLogin();">Log in to get started</button>`
    : u.trialEligible
    ? `<p><b>Try Huddle AI free for ${u.trialDays || 7} days.</b> Ask what any card is worth, whether to grade it and how a player's market is moving, answered from real Card Huddle sales. No ads either.</p><button type="button" class="hai-cta" onclick="closeHuddleAI(); openAdFree();">Start your free trial</button><p class="hai-fine">Then from ${_usd(rookie.monthly)}/month. Cancel anytime before the trial ends and you pay nothing.</p>`
    : `<p><b>Huddle AI comes with Huddle+</b>: no ads anywhere, plus about ${_num(rookie.answers)} AI answers a month, answered from real Card Huddle sales.</p><button type="button" class="hai-cta" onclick="closeHuddleAI(); openAdFree();">See plans · from ${_usd(rookie.monthly)}/month</button><p class="hai-fine">Change or cancel anytime.</p>`;
}
// Extra tokens (owner, Nov 2026): Huddle+ members buy any amount from $3 to
// $100 at $1.50 per million tokens; they never expire and are used after the
// month's plan tokens. Collectors see the price and the tokens it buys.
function openHaiTopup() {
  const u = _hai.usage || {};
  const t = u.topup || { pricePerMillion: 1.5, min: 3, max: 100 };
  let box = document.getElementById('hai-topup');
  if (!box) {
    box = document.createElement('div');
    box.id = 'hai-topup';
    box.className = 'hai-topup';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Buy extra AI tokens');
    (document.getElementById('hai') || document.body).appendChild(box);
  }
  const presets = [3, 5, 10, 25].filter(v => v >= t.min && v <= t.max);
  const tokensFor = (usd) => Math.floor((usd / t.pricePerMillion) * 1e6);
  box.innerHTML = `<div class="hai-topup-card">
    <button type="button" class="hai-topup-x" aria-label="Close" onclick="closeHaiTopup()">&times;</button>
    <h3>Extra AI tokens</h3>
    <p class="hai-topup-sub">They never expire, and are used after your plan's monthly tokens run out.</p>
    <div class="hai-topup-presets">${presets.map(v => `<button type="button" data-usd="${v}">$${v}<small>${escHtml(_tok(tokensFor(v)))}</small></button>`).join('')}</div>
    <label class="hai-topup-custom">Or any amount, $${t.min} to $${t.max}
      <span><b>$</b><input id="hai-topup-usd" type="number" inputmode="decimal" min="${t.min}" max="${t.max}" step="1" value="${presets[1] || t.min}"></span>
    </label>
    <p class="hai-topup-get" id="hai-topup-get"></p>
    <button type="button" class="hai-cta" id="hai-topup-buy">Buy tokens</button>
    <p class="hai-fine" id="hai-topup-err"></p>
  </div>`;
  const input = box.querySelector('#hai-topup-usd');
  const get = box.querySelector('#hai-topup-get');
  const err = box.querySelector('#hai-topup-err');
  const paint = () => {
    const v = Number(input.value);
    const ok = v >= t.min && v <= t.max;
    get.textContent = ok ? `You get ${_tok(tokensFor(v))} AI tokens` : `Choose $${t.min} to $${t.max}`;
    box.querySelectorAll('.hai-topup-presets button').forEach(b => b.classList.toggle('active', Number(b.dataset.usd) === v));
    box.querySelector('#hai-topup-buy').disabled = !ok;
  };
  box.querySelectorAll('.hai-topup-presets button').forEach(b => b.addEventListener('click', () => { input.value = b.dataset.usd; paint(); }));
  input.addEventListener('input', paint);
  box.querySelector('#hai-topup-buy').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = 'Opening checkout…'; err.textContent = '';
    try {
      const r = await authFetch('/api/ai/topup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usd: Number(input.value) }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.url) { location.href = d.url; return; }
      err.textContent = d.error || 'Could not start checkout. Try again.';
    } catch (_) { err.textContent = 'Network error. Try again.'; }
    btn.disabled = false; btn.textContent = 'Buy tokens';
  });
  box.classList.remove('hidden');
  paint();
}
function closeHaiTopup() {
  const box = document.getElementById('hai-topup');
  if (box) box.classList.add('hidden');
}

async function _haiLoadUsage() {
  try {
    const r = await authFetch('/api/ai/usage');
    const u = await r.json();
    _hai.usage = u; _haiUsageLine(u); _haiGate(u);
  } catch (_) { /* keeps the last state */ }
}
async function openHuddleAI() {
  const el = _haiEl();
  el.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  _haiPaint();
  if (_hai.usage) { _haiUsageLine(_hai.usage); _haiGate(_hai.usage); }
  // The chat this device was in, from the account, after a reload or on a new visit.
  if (!_hai.msgs.length && getSessionToken()) {
    let saved = null;
    try { saved = localStorage.getItem(HAI_CHAT_KEY); } catch (_) {}
    if (saved && await _haiLoadChat(saved)) _haiPaint();
  }
  await _haiLoadUsage();
  const q = document.getElementById('hai-q');
  if (q && !document.getElementById('hai-form').classList.contains('hidden')) setTimeout(() => q.focus(), 30);
}
function closeHuddleAI() {
  const el = document.getElementById('hai');
  if (el) el.classList.add('hidden');
  document.body.style.overflow = '';
}
document.addEventListener('keydown', (e) => {
  const el = document.getElementById('hai');
  if (e.key === 'Escape' && el && !el.classList.contains('hidden')) closeHuddleAI();
});
async function _haiAsk() {
  const qEl = document.getElementById('hai-q');
  const q = (qEl.value || '').trim();
  const image = _hai.photo;
  if ((!q && !image) || _hai.busy) return;
  const history = _hai.msgs.filter(m => !m.error && m.text).slice(-6).map(m => ({ role: m.role, text: m.text }));
  _hai.msgs.push({ role: 'user', text: q, photo: image || undefined });
  qEl.value = ''; qEl.style.height = 'auto';
  _haiSetPhoto(null);
  _hai.busy = true; _hai.live = { text: '', status: image ? 'Looking at your card' : '', steps: [] }; _haiPaint();
  const deep = !!_hai.deep;
  const done = (d) => {
    _hai.msgs.push({ role: 'assistant', text: d.answer, deep: !!d.deep, id: d.id, followUps: d.followUps || [], steps: Array.isArray(d.steps) ? d.steps : [], visuals: Array.isArray(d.visuals) ? d.visuals : [] });
    if (d.cardsChanged && typeof pullUserData === 'function') pullUserData().catch(() => {});
    if (_hai.usage && !d.unlimited) { _hai.usage.tokensUsed = d.tokensUsed; _hai.usage.pct = d.pct; _haiUsageLine(_hai.usage); _haiGate(_hai.usage); }
    // Extra tokens may have paid for part of this answer: read the balance again.
    if (_hai.usage && Number(_hai.usage.extraTokens) > 0) _haiLoadUsage();
  };
  const failed = (status, d) => {
    _hai.msgs.push({ role: 'assistant', text: (d && d.error) || 'Huddle AI did not answer. Try again.', error: true });
    if (status === 401 || status === 402) _haiLoadUsage();
  };
  try {
    if (!_hai.chatId) {
      _hai.chatId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      try { localStorage.setItem(HAI_CHAT_KEY, _hai.chatId); } catch (_) {}
    }
    const r = await authFetch('/api/ai/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q, history, deep, image, stream: true, chatId: _hai.chatId }) });
    const type = r.headers.get('content-type') || '';
    if (!/event-stream/.test(type) || !r.body) {
      const d = await r.json().catch(() => ({}));
      if (r.ok) done(d); else failed(r.status, d);
    } else {
      // The streamed answer: status lines, the text as it is written, then the finished answer.
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '', finished = false;
      const handle = (event, data) => {
        if (event === 'status') {
          _hai.live.status = data.text;
          if (data.step) { _hai.live.steps.push(data.text); _haiPaint(); }
          else { const st = document.getElementById('hai-status'); if (st) st.textContent = data.text; else if (!_hai.live.text) _haiPaint(); }
        }
        else if (event === 'delta') {
          const first = !_hai.live.text;
          _hai.live.text += data.text;
          const el = document.getElementById('hai-live');
          if (first || !el) _haiPaint(); else el.innerHTML = _haiFormat(_hai.live.text);
          const log = document.getElementById('hai-log'); if (log) log.scrollTop = log.scrollHeight;
        } else if (event === 'reset') { _hai.live.text = ''; _haiPaint(); }
        else if (event === 'done') { finished = true; done(data); }
        else if (event === 'error') { finished = true; failed(data.status, data); }
      };
      for (;;) {
        const { value, done: end } = await reader.read();
        if (end) break;
        buf += dec.decode(value, { stream: true });
        let cut;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, cut); buf = buf.slice(cut + 2);
          const ev = (/^event: (.*)$/m.exec(block) || [])[1], da = (/^data: (.*)$/m.exec(block) || [])[1];
          if (ev && da) { try { handle(ev, JSON.parse(da)); } catch (_) { /* a broken line is skipped */ } }
        }
      }
      if (!finished) failed(0, { error: _hai.live.text ? 'The answer was cut off. Try again.' : 'Huddle AI did not answer. Try again.' });
    }
  } catch (_) {
    _hai.msgs.push({ role: 'assistant', text: 'Could not reach Huddle AI. Check your connection and try again.', error: true });
  }
  _hai.busy = false; _hai.live = null; _haiPaint();
}

// Back from Stripe: say thanks, and wait for the payment to land on the
// account (the webhook can trail the redirect by a few seconds).
(function adFreeReturn() {
  let params;
  try { params = new URLSearchParams(location.search); } catch (_) { return; }
  // Back from buying extra tokens: open Huddle AI once the tokens land.
  if (params.get('payment') === 'success' && params.get('plan') === 'tokens') {
    try { history.replaceState(history.state, '', location.pathname + location.hash); } catch (_) {}
    let tries = 0;
    const poll = async () => {
      try {
        const u = await (await authFetch('/api/ai/usage')).json();
        if (Number(u.extraTokens) > 0 || ++tries >= 8) { _hai.usage = u; openHuddleAI(); return; }
      } catch (_) { if (++tries >= 8) return; }
      setTimeout(poll, 2000);
    };
    setTimeout(poll, 800);
    return;
  }
  if (params.get('payment') === 'success' && params.get('plan') === 'adfree') {
    try { history.replaceState(history.state, '', location.pathname + location.hash); } catch (_) {}
    let tries = 0;
    const poll = async () => {
      const st = await _refreshAdFreePlan();
      if (st && st.on) { openAdFree(); return; }
      if (++tries < 8) setTimeout(poll, 2000);
    };
    poll();
  } else if (getSessionToken()) {
    // Every visit: is the plan still on? Off when it lapsed or was cancelled.
    setTimeout(_refreshAdFreePlan, 1500);
  }
  // Links from the /ai page and creators' posts: ?plans=1 opens the plan
  // picker, ?ai=1 opens Huddle AI, ?partner=1 opens the partner application.
  if (params.get('plans') === '1') setTimeout(openAdFree, 300);
  else if (params.get('partner') === '1') setTimeout(openPartners, 300);
  else if (params.get('ai') === '1') setTimeout(openHuddleAI, 300);
})();

// The front page's ad unit, below the market panel. Built here rather than in
// the HTML so an ad-free device never has an ad slot at all, and pushed once:
// the page is one app, so it never reloads to ask again.
const ADSENSE_CLIENT = 'ca-pub-3644779384068007';
const HOME_AD_SLOT = '4014689556';
function _mountHomeAd() {
  const el = document.getElementById('home-ad');
  if (!el || el.dataset.mounted) return;
  if (_adFree()) { el.remove(); return; }
  el.dataset.mounted = '1';
  el.innerHTML = AD_LABEL
    // A strip, not a block (owner, Oct 2026: the auto size was too big). Google's
    // own way to size a responsive unit: horizontal formats only, and a height
    // set in CSS (.home-ad ins), never a clip.
    + `<ins class="adsbygoogle home-ad-ins" data-ad-client="${ADSENSE_CLIENT}" data-ad-slot="${HOME_AD_SLOT}"`
    + ' data-ad-format="horizontal"></ins>';
  try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) { /* blocked: the box collapses */ }
}

// The results ad (owner, Oct 2026): one tile in the results, after the sixth
// card, the width of the grid, so it reads as part of the feed and sits clear
// of any card's "View on eBay" link. Placed once per search, when the results
// land: a re-sort or filter redraws the grid without it and does not ask
// Google again, since refreshing ads on anything short of new content is
// against AdSense policy. Fewer than four results: no ad.
const RESULTS_AD_SLOT = '9669331752';
const RESULTS_AD_AFTER = 6;
// A second tile deep in a long list ("App In-Content", Oct 2026): a sold
// search often shows 20-40 cards, and AdSense showed 0.5 ads a page view.
// Only once RESULTS_AD2_MIN cards are on screen (a sold search shows 15 raw
// at first, then "Load more"), so a short list keeps
// a single ad; asked of Google the first time it has a place, once a search.
const RESULTS_AD2_SLOT = '6056036132';
const RESULTS_AD2_AFTER = 13;
const RESULTS_AD2_MIN = 15;
let _resultsAdEl = null;
let _resultsAd2El = null;
let _resultsAd2Asked = false;
// Where the tiles go: after the sixth card (or the last, when there are
// fewer), and the second after the thirteenth of a long list.
function _seatResultsAd() {
  if (!grid) return;
  const cards = grid.querySelectorAll('.card');
  const el = _resultsAdEl;
  if (el && cards.length >= 4) {
    const at = cards[Math.min(RESULTS_AD_AFTER, cards.length) - 1];
    if (at.nextElementSibling !== el) at.after(el);
  }
  const el2 = _resultsAd2El;
  if (el2 && cards.length >= RESULTS_AD2_MIN) {
    const at2 = cards[RESULTS_AD2_AFTER - 1];
    if (at2.nextElementSibling !== el2) at2.after(el2);
    if (!_resultsAd2Asked && el2.isConnected) {
      _resultsAd2Asked = true;
      try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) { /* blocked: the tile collapses */ }
    }
  }
}
function _resultsAdTile(slot) {
  const el = document.createElement('div');
  el.className = 'results-ad';
  el.setAttribute('aria-label', 'Advertisement');
  el.innerHTML = AD_LABEL
    + `<ins class="adsbygoogle" style="display:block" data-ad-client="${ADSENSE_CLIENT}" data-ad-slot="${slot}"`
    + ' data-ad-format="auto" data-full-width-responsive="true"></ins>';
  return el;
}
// A new search's tiles, each asked of Google once. The results redraw after
// they land (versions, parallels, filters), so the same tiles are put back in
// their places on every redraw rather than new ones requested.
function _placeResultsAd() {
  if (_adFree() || !grid) return;
  if (_resultsAdEl) _resultsAdEl.remove();
  if (_resultsAd2El) _resultsAd2El.remove();
  _resultsAdEl = _resultsAdTile(RESULTS_AD_SLOT);
  _resultsAd2El = _resultsAdTile(RESULTS_AD2_SLOT);
  _resultsAd2Asked = false;
  _seatResultsAd();
  if (!_resultsAdEl.isConnected) { _resultsAdEl = null; _resultsAd2El = null; return; }   // too few results: no ad
  try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) { /* blocked: the tile collapses */ }
}
if (typeof MutationObserver === 'function' && grid) {
  let queued = false;
  new MutationObserver(() => {
    const placed = (el) => !el || (el.isConnected && grid.contains(el));
    // The second tile also waits here for a list that grows long enough.
    const waiting = _resultsAd2El && !_resultsAd2Asked;
    if (queued || !_resultsAdEl || (placed(_resultsAdEl) && placed(_resultsAd2El) && !waiting)) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; _seatResultsAd(); });
  }).observe(grid, { childList: true, subtree: true });
}
function _noAffiliate() {
  try {
    const u = String(localStorage.getItem('cardHuddleCurrentUser') || '').toLowerCase();
    if (NO_AFFILIATE_ACCOUNTS.includes(u)) { localStorage.setItem(NO_AFFILIATE_KEY, '1'); return true; }
    return localStorage.getItem(NO_AFFILIATE_KEY) === '1';
  } catch (_) { return false; }
}
// An eBay address with the tracking taken back out.
function _stripEpn(url) {
  return String(url).replace(/([?&])(?:mkcid|mkrid|siteid|campid|toolid|mkevt|customid)=[^&#]*/g, '$1')
    .replace(/[?&]+(?=#|$)/, '').replace(/\?&+/, '?').replace(/&{2,}/g, '&');
}
// eBay Partner Network requires every affiliate link to say where it goes.
// Every epnUrl() anchor carries this (or its own "View on eBay" wording).
const EBAY_TAG = '<span class="ebay-tag">View on eBay &#8599;</span>';

function epnUrl(url) {
  if (!url || typeof url !== 'string' || !url.includes('ebay.com')) return url || '#';
  if (_noAffiliate()) return _stripEpn(url);
  return url + (url.includes('?') ? '&' : '?') + EPN_PARAMS;
}
// Where on the site an eBay link was clicked, as eBay's customid (Oct 2026).
// Every link used to carry the same tracking, so the eBay Partner Network
// report could say a click earned but not which part of the site sent it.
// Read at click time from the link's surroundings, so the two dozen places
// that build these links need not each remember to say. Short and fixed:
// eBay shows it as a column, and it must never carry anything about a person.
const _EPN_PLACES = [
  ['.mp-deal', 'home-deals'], ['.mp-tile', 'home-market'], ['.st-row', 'market-boards'],
  ['.ca-row', 'card-page'], ['.alert-find', 'alerts'], ['.ff-card', 'flip-finder'],
  ['.bulk-comp-link', 'bulk-value'], ['.gc-comp-title', 'grading'], ['.cl-listing-item', 'checklist'],
  ['.rainbow-breakdown-row', 'rainbow'], ['.marketplace-card', 'marketplace'],
  ['.seller-listing-title-text', 'seller'], ['.version-card', 'versions'],
];
function _epnPlacement(a) {
  const tagged = a.closest('[data-epn]');
  if (tagged) return tagged.dataset.epn;
  for (const [sel, name] of _EPN_PLACES) if (a.closest(sel)) return name;
  if (a.closest('.card')) return currentMode === 'sold' ? 'search-sold' : 'search-forsale';
  // Else the tab it was on: "other-inventory", "other-stats".
  const tab = document.querySelector('.nav-tab.active');
  const view = tab && tab.dataset && tab.dataset.view;
  return 'other' + (view ? '-' + String(view).replace(/[^a-z0-9-]/gi, '').slice(0, 20).toLowerCase() : '');
}
// Any tracked link built elsewhere (an email, a cached block) is cleaned at
// the moment it is clicked; every other one is labelled with where it was.
function _onEbayClick(e) {
  const a = e.target && e.target.closest && e.target.closest('a[href*="campid="]');
  if (!a) return;
  if (_noAffiliate()) { a.href = _stripEpn(a.href); return; }
  const place = _epnPlacement(a).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32) || 'other';
  a.href = a.href.replace(/([?&])customid=[^&#]*&?/, '$1').replace(/[?&]$/, '')
    + (a.href.includes('?') ? '&' : '?') + 'customid=' + place;
  try {
    const body = new Blob([JSON.stringify({ p: place })], { type: 'application/json' });
    if (!(navigator.sendBeacon && navigator.sendBeacon('/api/epn-click', body))) {
      fetch('/api/epn-click', { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'application/json' } }).catch(() => {});
    }
  } catch (_) { /* a count is never worth a broken click */ }
}
document.addEventListener('click', _onEbayClick, true);
// A middle-click or ctrl-click opens a tab without a click event.
document.addEventListener('auxclick', _onEbayClick, true);

// ---- Helpers ----
// A summary price, for reading at a glance: whole dollars from $10 up
// ($899.99 -> $900, $223.05 -> $223), cents below that, where they matter.
// Individual sales keep their exact price; this is for comps, estimates,
// averages and ranges.
// eBay photo URLs carry their size (…/s-l140.jpg). Search results often come
// back as small thumbnails, which look tiny, or blurry once enlarged; the
// version cards ask for the 500px copy, which every eBay photo has.
function _largeEbayImg(u) {
  return String(u || '').replace(/\/s-l\d+\.(jpg|jpeg|png|webp)/i, '/s-l500.$1');
}
function roundMoney(n) {
  const v = Number(n) || 0;
  return v >= 10 ? '$' + Math.round(v).toLocaleString('en-US') : '$' + v.toFixed(2);
}
function escHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Remove Unicode bidirectional control characters (RLO/LRO/RLE/LRM/RLM and the
// isolate set). A stray U+202E makes a whole message render backwards
// ("Hi there" → "ereht iH") and no amount of CSS direction:ltr can undo it —
// the character itself has to go. Some mobile keyboards inject these; stripping
// them also blocks Trojan-Source-style text spoofing.
function stripBidi(str) {
  return String(str == null ? '' : str).replace(/[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g, '');
}

function setLoading(isLoading) {
  btn.disabled = isLoading;
  loading.classList.toggle('hidden', !isLoading);
}

// ---- Auth (localStorage-based) ----
const loginOverlay = document.getElementById('login-overlay');
const authBtn = document.getElementById('auth-btn');
const authBtnText = document.getElementById('auth-btn-text');
const loginHeading = document.getElementById('login-heading');
const loginSubtext = document.getElementById('login-subtext');
const authSubmitBtn = document.getElementById('auth-submit-btn');
const loginError = document.getElementById('login-error');
const authConfirm = document.getElementById('auth-confirm');
const authEmail = document.getElementById('auth-email');
const loginToggleText = document.getElementById('login-toggle-text');
const loginToggleLink = document.getElementById('login-toggle-link');

let authMode = 'login'; // 'login' or 'signup'

function getUsers() {
  try { return JSON.parse(localStorage.getItem('cardHuddleUsers') || '{}'); }
  catch { return {}; }
}

// Delete plain-text passwords this app used to store.
//
// Stopping the write only protects people who have not signed in yet. Everyone
// who already did is carrying a working password in this origin's storage right
// now, and it stays there until something removes it — so this runs on load and
// rewrites the record without it.
//
// Deliberately not gated on a version flag or a one-shot marker: it is cheap,
// it is idempotent, and a flag is one more thing that can be wrong in the
// direction of leaving the password in place.
function purgeStoredPasswords() {
  try {
    const users = getUsers();
    let found = 0;
    for (const k of Object.keys(users)) {
      if (users[k] && typeof users[k] === 'object' && 'password' in users[k]) {
        delete users[k].password;
        found++;
      }
    }
    if (found) {
      localStorage.setItem('cardHuddleUsers', JSON.stringify(users));
      console.warn('[auth] removed ' + found + ' stored password(s) from local storage');
    }
  } catch (_) { /* storage unavailable or unreadable — nothing to clean */ }
}
purgeStoredPasswords();

function getSessionToken() { return localStorage.getItem('cardHuddleToken') || null; }
function setSessionToken(token) {
  if (token) localStorage.setItem('cardHuddleToken', token);
  else localStorage.removeItem('cardHuddleToken');
  if (token) _growthClaim(token);
}
// Growth (owner, Nov 2026): a new account claims the creator link or post its
// browser first arrived from (growth.js). The server only counts an account
// made in the last ten minutes, so signing in to an old one claims nothing.
function _growthClaim(token) {
  try {
    const src = typeof window.chGrowthRef === 'function' ? window.chGrowthRef() : '';
    if (!src || localStorage.getItem('chRefClaimed') === token.slice(0, 12)) return;
    localStorage.setItem('chRefClaimed', token.slice(0, 12));
    fetch('/api/growth/claim', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ src }) }).catch(() => {});
  } catch (_) { /* storage off: nothing to claim */ }
}

function getCurrentUser() {
  return localStorage.getItem('cardHuddleCurrentUser') || null;
}

function setCurrentUser(username) {
  if (username) {
    localStorage.setItem('cardHuddleCurrentUser', username);
  } else {
    localStorage.removeItem('cardHuddleCurrentUser');
  }
  updateAuthButton();
  _adFree();
  if (username) {
    _refreshAdFreePlan().then(() => {
      let pending = null;
      try { pending = localStorage.getItem('chAdFreeAfterLogin'); localStorage.removeItem('chAdFreeAfterLogin'); } catch (_) {}
      if (pending) openAdFree();
    });
  } else {
    _dropPlanAdFree();
  }
  if (username) { if (typeof startDmPoller === 'function') startDmPoller(); }
  else { if (typeof updateDmBadge === 'function') updateDmBadge(0); if (typeof disconnectDmSocket === 'function') disconnectDmSocket(); }
}

function updateAuthButton() {
  const user = getCurrentUser();
  if (user) {
    authBtnText.textContent = user;
    authBtn.classList.add('logged-in');
    authBtn.onclick = toggleAuthDropdown;
  } else {
    authBtnText.textContent = 'Log In';
    authBtn.classList.remove('logged-in');
    authBtn.onclick = showLogin;
    // Remove dropdown if present
    const existing = document.querySelector('.auth-dropdown');
    if (existing) existing.remove();
  }
}

function toggleAuthDropdown() {
  let dropdown = document.querySelector('.auth-dropdown');
  if (dropdown) {
    dropdown.remove();
    return;
  }

  const user = getCurrentUser() || '';
  const userData = getUsers()[user.toLowerCase()] || {};
  const email = userData.email || '';
  const alertCount = _acctAlertCount();
  const cardCount = getInventory().items.length;
  const icon = (d) => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const item = (onclick, svg, label, extra = '', cls = '') =>
    `<button type="button" class="auth-dropdown-item ${cls}" onclick="closeAuthDropdown(); ${onclick}">${icon(svg)}<span class="auth-dropdown-item-label">${label}</span>${extra}</button>`;
  const count = (n) => n ? `<span class="auth-dropdown-count">${n}</span>` : '';

  dropdown = document.createElement('div');
  dropdown.className = 'auth-dropdown';
  dropdown.setAttribute('role', 'menu');
  dropdown.innerHTML = `
    <div class="auth-dropdown-header">
      <div class="auth-dropdown-avatar">${escHtml((user || '?')[0].toUpperCase())}</div>
      <div class="auth-dropdown-info">
        <div class="auth-dropdown-username">${escHtml(user)}</div>
        <div class="auth-dropdown-email-display">${email ? escHtml(email) : 'No email added'}</div>
      </div>
    </div>
    <div class="auth-dropdown-list">
      ${item('openAccount()', '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>', 'My Account')}
      ${item('showAlerts()', '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>', 'Price Alerts', count(alertCount))}
      ${item("switchView('inventory')", '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>', 'My Collection', count(cardCount))}
      ${item("location.href='/affiliate'", '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>', 'Affiliate')}
      ${item('openAccount(\'giveaways\')', '<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>', 'Giveaways')}
      ${item('showSettings()', '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', 'Settings')}
    </div>
    <div class="auth-dropdown-divider"></div>
    ${item('handleLogout()', '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>', 'Log Out', '', 'auth-dropdown-logout')}
  `;

  // Append to body and position using fixed coords to avoid header overflow:hidden clipping.
  // Kept inside the screen: on a phone the button sits near the right edge.
  document.body.appendChild(dropdown);
  const btnRect = authBtn.getBoundingClientRect();
  dropdown.style.position = 'fixed';
  dropdown.style.top = (btnRect.bottom + 6) + 'px';
  const w = dropdown.offsetWidth;
  dropdown.style.left = Math.max(8, Math.min(btnRect.left, window.innerWidth - w - 8)) + 'px';

  // Close on outside click
  setTimeout(() => {
    document.addEventListener('click', closeDropdownOutside, { once: true });
  }, 0);
}

// How many alerts the signed-in user has, from the last list the alerts code
// loaded. The menu is opened often; it does not refetch.
function _acctAlertCount() {
  return (_alertsCache && Array.isArray(_alertsCache.alerts)) ? _alertsCache.alerts.length : 0;
}

// ---- My Account ----
// Profile, the at-a-glance numbers, and the giveaway entry (a shipping address,
// kept only to mail prizes). Everything is read from and saved to the server,
// so it follows the account to another device.

const _ACCT_STATES = {
  US: 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR GU VI AS MP'.split(' '),
  CA: 'AB BC MB NB NL NS NT NU ON PE QC SK YT'.split(' '),
};
let _acctProfile = null;

async function openAccount(focus) {
  if (!getSessionToken()) { showLogin(); return; }
  const overlay = document.getElementById('account-overlay');
  const body = document.getElementById('account-body');
  overlay.classList.remove('hidden');
  body.innerHTML = '<div class="acct-loading">Loading your account…</div>';
  try {
    const res = await authFetch('/api/account/profile');
    if (res.status === 401) { closeAccount(); showLogin(); return; }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not load your account.');
    _acctProfile = data;
    _renderAccount();
    if (focus === 'giveaways') {
      const g = document.getElementById('acct-giveaways');
      if (g) g.scrollIntoView({ block: 'start' });
    }
    acctPartnerLoad(focus === 'partner');
  } catch (err) {
    body.innerHTML = `<div class="acct-error">${escHtml(err.message || 'Could not load your account.')} <button type="button" class="acct-link" onclick="openAccount()">Try again</button></div>`;
  }
}

function closeAccount() {
  document.getElementById('account-overlay').classList.add('hidden');
}

function _acctDate(iso) {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d) ? d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : '';
}

function _renderAccount() {
  const p = _acctProfile || {};
  const s = p.shipping || {};
  const country = s.country || 'US';
  const signIn = (p.signIn || []).map(m => ({ password: 'Password', google: 'Google', apple: 'Apple' }[m] || m)).join(' + ') || 'Password';
  const cards = getInventory().items.length;
  const weekly = {
    active: '<span class="acct-pill acct-pill--on">Subscribed</span>',
    pending: '<span class="acct-pill">Check your inbox to confirm</span>',
  }[p.weeklyEmail] || (p.email
    ? '<button type="button" class="acct-btn acct-btn--small" onclick="acctSubscribeWeekly(this)">Subscribe</button>'
    : '<span class="acct-muted">Add an email first</span>');
  const field = (id, label, value, attrs = '') =>
    `<label class="acct-field" for="acct-${id}"><span>${label}</span><input id="acct-${id}" name="${id}" value="${escHtml(value || '')}" ${attrs}></label>`;
  const stateOpts = (c) => `<option value="">${c === 'CA' ? 'Province' : 'State'}</option>` +
    _ACCT_STATES[c].map(v => `<option${v === s.state ? ' selected' : ''}>${v}</option>`).join('');

  document.getElementById('account-body').innerHTML = `
    <div class="acct-hero">
      <div class="auth-dropdown-avatar acct-avatar">${escHtml((p.username || '?')[0].toUpperCase())}</div>
      <div>
        <div class="acct-name">${escHtml(p.username || '')}</div>
        <div class="acct-muted">${p.memberSince ? 'Member since ' + escHtml(_acctDate(p.memberSince)) + ' · ' : ''}Signs in with ${escHtml(signIn)}</div>
      </div>
    </div>

    <div class="acct-stats">
      <button type="button" class="acct-stat" onclick="closeAccount(); showAlerts()">
        <span class="acct-stat-num">${(p.alerts && p.alerts.count) || 0}</span><span class="acct-stat-label">Price alerts</span>
      </button>
      <button type="button" class="acct-stat" onclick="closeAccount(); switchView('inventory')">
        <span class="acct-stat-num">${cards}</span><span class="acct-stat-label">Cards in collection</span>
      </button>
      <button type="button" class="acct-stat" onclick="closeAccount(); switchView('play')">
        <span class="acct-stat-num">${(p.game && p.game.streak) || 0}</span><span class="acct-stat-label">Day streak in One of One${p.game && p.game.best ? ' · best ' + p.game.best : ''}</span>
      </button>
    </div>

    <section class="acct-section">
      <h3 class="acct-section-title">Email</h3>
      <p class="acct-muted">Where price alerts and the weekly market email go.</p>
      <form class="acct-inline" onsubmit="event.preventDefault(); acctSaveEmail(this)">
        <input type="email" id="acct-email" value="${escHtml(p.email || '')}" placeholder="you@example.com" autocomplete="email" aria-label="Email address">
        <button type="submit" class="acct-btn">Save</button>
      </form>
      <div class="acct-msg" id="acct-email-msg" role="status"></div>
      <div class="acct-row"><span>Weekly market email</span>${weekly}</div>
    </section>

    <section class="acct-section" id="acct-giveaways">
      <h3 class="acct-section-title">Giveaways</h3>
      <p class="acct-muted">We give away cards now and then. Opt in and add where to ship, so a prize can go straight out to you if you win.</p>
      <label class="acct-switch">
        <input type="checkbox" id="acct-optin" ${p.giveaways ? 'checked' : ''}>
        <span class="acct-switch-track" aria-hidden="true"></span>
        <span>Enter me in giveaways</span>
      </label>
      <form class="acct-address" id="acct-address" onsubmit="event.preventDefault(); acctSaveGiveaways()" novalidate>
        ${field('name', 'Full name', s.name, 'autocomplete="name" maxlength="80"')}
        ${field('line1', 'Street address', s.line1, 'autocomplete="address-line1" maxlength="100"')}
        ${field('line2', 'Apt, suite (optional)', s.line2, 'autocomplete="address-line2" maxlength="100"')}
        <div class="acct-grid">
          ${field('city', 'City', s.city, 'autocomplete="address-level2" maxlength="60"')}
          <label class="acct-field" for="acct-state"><span>${country === 'CA' ? 'Province' : 'State'}</span>
            <select id="acct-state" name="state" autocomplete="address-level1">${stateOpts(country)}</select></label>
        </div>
        <div class="acct-grid">
          ${field('zip', country === 'CA' ? 'Postal code' : 'ZIP code', s.zip, 'autocomplete="postal-code" maxlength="12"')}
          <label class="acct-field" for="acct-country"><span>Country</span>
            <select id="acct-country" name="country" autocomplete="country" onchange="acctCountryChanged(this.value)">
              <option value="US"${country === 'US' ? ' selected' : ''}>United States</option>
              <option value="CA"${country === 'CA' ? ' selected' : ''}>Canada</option>
            </select></label>
        </div>
        ${field('phone', 'Phone (optional, for the carrier)', s.phone, 'type="tel" autocomplete="tel" maxlength="25"')}
        <p class="acct-fine">Only used to mail a prize you win. Never shared or sold. You can remove it any time.</p>
        <div class="acct-actions">
          <button type="submit" class="acct-btn">Save</button>
          ${p.shipping ? '<button type="button" class="acct-link acct-link--danger" onclick="acctRemoveAddress()">Remove my address</button>' : ''}
        </div>
        <div class="acct-msg" id="acct-address-msg" role="status"></div>
      </form>
    </section>

    <section class="acct-section" id="acct-partner">
      <h3 class="acct-section-title">Partner program</h3>
      <div id="acct-partner-body"><p class="acct-muted">Loading&hellip;</p></div>
    </section>

    <div class="acct-footer">
      <button type="button" class="acct-link" onclick="closeAccount(); showSettings()">Settings, export &amp; delete account</button>
      <button type="button" class="acct-link acct-link--danger" onclick="closeAccount(); handleLogout()">Log out</button>
    </div>
  `;
}

// ---- Partner program (owner, Nov 2026) ----
// Creators apply; the owner approves. A partner earns 15% of every payment a
// member they referred makes in their first 12 months (server.js partners).
const _money = (c) => '$' + ((Number(c) || 0) / 100).toFixed(2);
async function acctPartnerLoad(scroll) {
  const box = document.getElementById('acct-partner-body');
  if (!box) return;
  let d;
  try { const r = await authFetch('/api/partners/me'); d = await r.json(); if (!r.ok) throw new Error(d.error || 'Could not load.'); }
  catch (err) { box.innerHTML = `<p class="acct-muted">${escHtml(err.message || 'Could not load the partner program.')}</p>`; return; }
  const t = d.terms || { rate: 0.15, months: 12, holdDays: 30, minPayout: 2500 };
  const pct = Math.round(t.rate * 100);
  const terms = `<ul class="partner-terms">
      <li><b>${pct}% of every payment</b> a member you refer makes, for their first ${t.months} months.</li>
      <li>Members come through your own link. Trials earn once they become paid.</li>
      ${t.signupCents ? `<li><b>${_money(t.signupCents)} for every real sign-up</b>: a free account made from your link with Google or Apple sign-in that searches on ${t.signupDays} different days in its first ${t.signupWindowDays}. Up to ${t.signupMonthlyCap} a month. Your own accounts, or several from one connection, don't count.</li>` : ''}
      <li>Earnings are held ${t.holdDays} days for refunds, then paid by PayPal each month once you have ${_money(t.minPayout)} or more.</li>
      <li>No earning from your own account, and no paid ads on the name The Card Huddle.</li>
      <li><b>Sharing a price counts too:</b> search any card, tap Share, and the picture's link carries your code.</li>
    </ul>`;
  const p = d.partner;
  if (!p || p.status === 'declined') {
    box.innerHTML = `<p class="acct-muted">Make card content? Send your followers to The Card Huddle and earn from every member who joins.</p>${terms}
      ${p && p.status === 'declined' ? `<p class="acct-msg acct-msg--err">Your last application wasn't approved${p.note ? ': ' + escHtml(p.note) : ''}. You can apply again.</p>` : ''}
      <form class="acct-address" id="partner-form" onsubmit="event.preventDefault(); acctPartnerApply(this)" novalidate>
        <label class="acct-field"><span>Your name or channel name</span><input name="name" maxlength="80" required></label>
        <label class="acct-field"><span>Where you post (YouTube, TikTok, Instagram link)</span><input name="channel" maxlength="300" required placeholder="https://"></label>
        <label class="acct-field"><span>About how many followers?</span><input name="audience" maxlength="80" placeholder="e.g. 2,500 on TikTok"></label>
        <label class="acct-field"><span>PayPal email to be paid at</span><input name="payout" type="email" maxlength="200" required></label>
        <label class="acct-field"><span>Anything else? (optional)</span><input name="why" maxlength="1000"></label>
        <label class="acct-check"><input type="checkbox" name="agreeTerms"> I have read and agree to the <a href="/partner-terms" target="_blank" rel="noopener">Partner Program Terms</a>, including the class action and jury trial waivers in section 10</label>
        <div class="acct-actions"><button type="submit" class="acct-btn">Apply</button></div>
        <div class="acct-msg" id="partner-msg" role="status"></div>
      </form>`;
  } else if (p.status === 'pending') {
    box.innerHTML = `<p><b>Application received.</b> We'll look at it and get back to you here. Applied ${escHtml(new Date(p.appliedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }))}.</p>${terms}`;
  } else {
    const s = d.stats || {}, tt = d.totals || {};
    if (p.needsTerms) {
      box.innerHTML = `<p><b>Please accept the Partner Program Terms.</b> We've published updated terms for the program. Accept them to keep earning; what you've already earned is paid either way.</p>
        <p><a href="/partner-terms" target="_blank" rel="noopener">Read the Partner Program Terms</a></p>
        <div class="acct-actions"><button type="button" class="acct-btn" onclick="acctPartnerAcceptTerms(${Number((d.terms || {}).termsVersion) || 1})">I agree to the terms</button></div>
        <div class="acct-msg" id="partner-msg" role="status"></div>`;
      return;
    }
    try { const m = /[?&]ref=([^&]+)/.exec(d.link || ''); if (m) localStorage.setItem('chPartnerCode', decodeURIComponent(m[1])); } catch (_) {}
    const tile = (n, l) => `<div class="partner-tile"><b>${n}</b><span>${l}</span></div>`;
    box.innerHTML = `<p class="acct-muted">You're a partner. Share your link: everyone who joins through it is yours for ${t.months} months. <a href="/affiliate"><b>Open your affiliate dashboard &rsaquo;</b></a></p>
      <div class="partner-link"><input readonly value="${escHtml(d.link)}" id="partner-link" aria-label="Your partner link"><button type="button" class="acct-btn acct-btn--small" onclick="acctPartnerCopy(this)">Copy</button></div>
      <div class="partner-tiles">${tile((s.visits || 0).toLocaleString(), 'Visits')}${tile(s.signups || 0, 'Sign-ups')}${tile(s.trials || 0, 'Trials')}${tile((s.paid || 0) + (s.converted || 0), 'Paying members')}</div>
      ${d.signups ? `<div class="partner-tiles">${tile(d.signups.qualified || 0, 'Sign-ups earned')}${tile(d.signups.pending || 0, `Sign-ups on their way (${t.signupDays} days of use)`)}${tile(d.signups.notEligible || 0, 'Password sign-ups (no reward)')}</div>` : ''}
      <div class="partner-tiles">${tile(_money(tt.pending), `Pending (${t.holdDays}-day hold)`)}${tile(_money(tt.ready), 'Ready to pay')}${tile(_money(tt.paid), 'Paid to you')}</div>
      ${_partnerStreamHtml(d.streamInfo)}
      ${(d.recent || []).length ? `<ul class="partner-recent">${d.recent.map(e => `<li><span>${escHtml(new Date(e.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }))} &middot; ${e.signup ? 'sign-up' : escHtml(e.plan || 'plan') + ' payment'}</span><b>${e.reversed ? 'refunded' : '+' + _money(e.cents)}${e.paid ? ' &middot; paid' : ''}</b></li>`).join('')}</ul>` : '<p class="acct-muted">No earnings yet. They show here as your members pay.</p>'}
      ${terms}`;
  }
  if (scroll) { const sec = document.getElementById('acct-partner'); if (sec) sec.scrollIntoView({ block: 'start' }); }
}
// Live now + stream overlay (owner, Nov 2026): where they stream, an
// "I'm live" switch for the home page's Live now strip, their OBS overlay
// link, and the card the overlay shows.
function _partnerStreamHtml(si) {
  if (!si) return '';
  const plats = si.platforms || {};
  const st = si.stream || {};
  const opts = Object.keys(plats).map(k => `<option value="${k}"${st.platform === k ? ' selected' : ''}>${escHtml(plats[k])}</option>`).join('');
  const liveBtn = si.live
    ? `<button type="button" class="acct-btn acct-btn--small" onclick="acctPartnerLive(false)">End live</button> <span class="partner-live-on">&#9679; You're live on the home page${si.liveUntil ? ' until ' + escHtml(new Date(si.liveUntil).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })) : ''}</span>`
    : `<button type="button" class="acct-btn acct-btn--small" onclick="acctPartnerLive(true)"${st.url ? '' : ' disabled'}>I'm live now</button>`;
  return `<div class="partner-stream">
      <h4>Your stream</h4>
      <p class="acct-muted">Add where you stream and you'll show in the <b>Live now</b> spot on our home page whenever you're live.${si.featured ? '' : ' <b>Your card is hidden from the strip right now.</b>'}</p>
      <form class="partner-stream-form" onsubmit="event.preventDefault(); acctPartnerStream(this)">
        <select name="platform" aria-label="Where you stream"><option value="">Platform</option>${opts}</select>
        <input name="url" maxlength="300" placeholder="https:// link to your stream or channel" value="${escHtml(st.url || '')}" aria-label="Stream link">
        <button type="submit" class="acct-btn acct-btn--small">Save</button>
      </form>
      <div class="partner-live">${liveBtn}</div>
      <h4>Stream overlay</h4>
      <p class="acct-muted">A free overlay for your stream: real sold prices for the card you're showing, this week's top sales, and a QR code of your link. While it's open you show as live automatically.</p>
      ${si.overlayUrl ? `<div class="partner-link"><input readonly value="${escHtml(si.overlayUrl)}" id="partner-overlay-link" aria-label="Your overlay link"><button type="button" class="acct-btn acct-btn--small" onclick="acctPartnerCopy(this, 'partner-overlay-link')">Copy</button></div>
      <p class="acct-muted partner-howto">In OBS or Streamlabs: <b>Sources</b> &rarr; <b>+</b> &rarr; <b>Browser</b>, paste the link, width <b>1920</b>, height <b>1080</b>. Keep it private: it marks you live.</p>
      <form class="partner-stream-form" onsubmit="event.preventDefault(); acctPartnerCard(this)">
        <input name="q" maxlength="120" placeholder="Card on screen, e.g. 2024 Prizm Bo Nix Silver" value="${escHtml(si.overlayCard || '')}" aria-label="Card to show on your overlay">
        <button type="submit" class="acct-btn acct-btn--small">Show</button>
        ${si.overlayCard ? '<button type="button" class="acct-btn acct-btn--small acct-btn--ghost" onclick="acctPartnerCard(null)">Clear</button>' : ''}
      </form>
      <div class="acct-msg" id="partner-stream-msg" role="status"></div>` : ''}
    </div>`;
}
async function _partnerPost(path, body) {
  const msg = document.getElementById('partner-stream-msg');
  try {
    const r = await authFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Could not save.');
    await acctPartnerLoad(false);
    const m = document.getElementById('partner-stream-msg');
    if (m) { m.textContent = 'Saved.'; m.className = 'acct-msg acct-msg--ok'; }
  } catch (err) { if (msg) { msg.textContent = err.message; msg.className = 'acct-msg acct-msg--err'; } else alert(err.message); }
}
function acctPartnerStream(form) { const f = new FormData(form); _partnerPost('/api/partners/stream', { platform: String(f.get('platform') || ''), url: String(f.get('url') || '').trim() }); }
function acctPartnerLive(on) { _partnerPost('/api/partners/live', { on: !!on }); }
function acctPartnerCard(form) { _partnerPost('/api/partners/overlay-card', { q: form ? String(new FormData(form).get('q') || '').trim() : '' }); }

async function acctPartnerAcceptTerms(version) {
  try {
    const r = await authFetch('/api/partners/accept-terms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Could not save.');
    acctPartnerLoad(false);
  } catch (err) { const m = document.getElementById('partner-msg'); if (m) { m.textContent = err.message; m.className = 'acct-msg acct-msg--err'; } }
}
async function acctPartnerApply(form) {
  const f = new FormData(form), body = Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v).trim()]));
  body.agreeTerms = !!(form.elements.agreeTerms && form.elements.agreeTerms.checked);
  const msg = document.getElementById('partner-msg');
  try {
    const r = await authFetch('/api/partners/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Could not apply.');
    acctPartnerLoad(false);
  } catch (err) { if (msg) { msg.textContent = err.message; msg.className = 'acct-msg acct-msg--err'; } }
}
function acctPartnerCopy(btn, id) {
  const i = document.getElementById(id || 'partner-link');
  if (!i) return;
  (navigator.clipboard ? navigator.clipboard.writeText(i.value) : Promise.reject()).then(() => { btn.textContent = 'Copied'; }).catch(() => { i.select(); document.execCommand && document.execCommand('copy'); btn.textContent = 'Copied'; });
  setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
}
// The footer's "Partner program" link: the account page, at the program.
function openPartners() { if (!getSessionToken()) { showLogin(); return; } openAccount('partner'); }

function acctCountryChanged(c) {
  const sel = document.getElementById('acct-state');
  sel.innerHTML = `<option value="">${c === 'CA' ? 'Province' : 'State'}</option>` + _ACCT_STATES[c].map(v => `<option>${v}</option>`).join('');
  sel.previousElementSibling.textContent = c === 'CA' ? 'Province' : 'State';
  document.querySelector('label[for="acct-zip"] span').textContent = c === 'CA' ? 'Postal code' : 'ZIP code';
}

function _acctMsg(id, text, ok) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('acct-msg--ok', !!ok);
  el.classList.toggle('acct-msg--err', !ok);
}

async function acctSaveEmail(form) {
  const input = form.querySelector('input');
  const email = input.value.trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { _acctMsg('acct-email-msg', 'That email address does not look right.'); input.focus(); return; }
  try {
    const res = await authFetch('/api/auth/email', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not save.');
    // The menu reads the email from the local copy of the account.
    const users = getUsers();
    const key = (getCurrentUser() || '').toLowerCase();
    if (users[key]) { users[key].email = data.email; localStorage.setItem('cardHuddleUsers', JSON.stringify(users)); }
    _adFree();
    const changed = (_acctProfile.email || '') !== data.email;
    _acctProfile.email = data.email;
    if (changed) _acctProfile.weeklyEmail = null;
    _renderAccount();
    _acctMsg('acct-email-msg', data.email ? 'Saved.' : 'Email removed.', true);
  } catch (err) {
    _acctMsg('acct-email-msg', err.message);
  }
}

async function acctSubscribeWeekly(btn) {
  btn.disabled = true;
  try {
    const res = await fetch('/api/digest/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: _acctProfile.email, source: 'account' }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not subscribe.');
    _acctProfile.weeklyEmail = data.status;
    _renderAccount();
  } catch (err) {
    btn.disabled = false;
    _acctMsg('acct-email-msg', err.message);
  }
}

function _acctAddress() {
  const v = (id) => (document.getElementById('acct-' + id) || {}).value || '';
  return { name: v('name'), line1: v('line1'), line2: v('line2'), city: v('city'), state: v('state'), zip: v('zip'), country: v('country'), phone: v('phone') };
}

async function acctSaveGiveaways() {
  const optIn = document.getElementById('acct-optin').checked;
  const addr = _acctAddress();
  const blank = !addr.name && !addr.line1 && !addr.city && !addr.zip;
  document.querySelectorAll('#acct-address .acct-field--bad').forEach(el => el.classList.remove('acct-field--bad'));
  try {
    const res = await authFetch('/api/account/giveaways', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ optIn, shipping: blank ? null : addr }) });
    const data = await res.json();
    if (!res.ok) {
      const el = data.field && document.getElementById('acct-' + data.field);
      if (el) { el.closest('.acct-field').classList.add('acct-field--bad'); el.focus(); }
      throw new Error(data.error || 'Could not save.');
    }
    Object.assign(_acctProfile, { giveaways: data.giveaways, shipping: data.shipping, shippingUpdatedAt: data.shippingUpdatedAt });
    _renderAccount();
    _acctMsg('acct-address-msg', data.giveaways ? "You're in! We'll email you if you win." : 'Saved. You are not entered in giveaways.', true);
  } catch (err) {
    _acctMsg('acct-address-msg', err.message);
  }
}

async function acctRemoveAddress() {
  if (!confirm('Remove your shipping address? This also takes you out of giveaways.')) return;
  try {
    const res = await authFetch('/api/account/shipping', { method: 'DELETE' });
    if (!res.ok) throw new Error((await res.json()).error || 'Could not remove it.');
    Object.assign(_acctProfile, { giveaways: false, shipping: null, shippingUpdatedAt: null });
    _renderAccount();
    _acctMsg('acct-address-msg', 'Address removed.', true);
  } catch (err) {
    _acctMsg('acct-address-msg', err.message);
  }
}

function closeDropdownOutside(e) {
  const dropdown = document.querySelector('.auth-dropdown');
  if (dropdown && !dropdown.contains(e.target) && !authBtn.contains(e.target)) {
    dropdown.remove();
  }
}

function closeAuthDropdown() {
  const dropdown = document.querySelector('.auth-dropdown');
  if (dropdown) dropdown.remove();
}

function showLogin() {
  authMode = 'login';
  updateLoginForm();
  loginOverlay.classList.remove('hidden');
  document.getElementById('auth-username').focus();
  ensureSocialAuthMounted();
}

// ---- Social Sign-In (Google / Apple) ----
// Providers are mounted lazily: ask the server which are configured,
// then load the relevant identity SDKs on demand. If neither is enabled
// the whole social-auth row stays hidden and we look exactly like before.
let _socialAuthState = null;

async function ensureSocialAuthMounted() {
  if (_socialAuthState) return _socialAuthState;
  const wrap = document.getElementById('social-auth');
  const googleSlot = document.getElementById('google-signin');
  const appleBtn = document.getElementById('apple-signin');
  if (!wrap) return null;
  _socialAuthState = { google: false, apple: false };
  try {
    const res = await fetch('/api/auth/providers');
    if (!res.ok) return _socialAuthState;
    const data = await res.json();
    if (data.google && data.google.enabled) {
      _socialAuthState.google = true;
      _socialAuthState.googleClientId = data.google.clientId;
      mountGoogleSignIn(data.google.clientId, googleSlot);
    }
    if (data.apple && data.apple.enabled) {
      _socialAuthState.apple = true;
      _socialAuthState.appleClientId = data.apple.clientId;
      mountAppleSignIn(data.apple.clientId, appleBtn);
    }
    if (_socialAuthState.google || _socialAuthState.apple) {
      wrap.classList.remove('hidden');
    }
  } catch (err) {
    console.warn('[auth] providers fetch failed:', err && err.message);
  }
  return _socialAuthState;
}

// Our own "Continue with Google" button is in the slot from the start. Where
// Google's script loads, its official button replaces it; where the script is
// slow or blocked (a weak connection, a content or tracker blocker), ours
// stays, and signs in through Google's redirect page instead
// (/api/auth/google/start), which needs no script on this page. Before, a
// script that never arrived left the panel with an "or" and nothing above it.
const GOOGLE_G_SVG = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
function _googleRedirectSignIn() {
  location.href = '/api/auth/google/start?return=' + encodeURIComponent(location.pathname + location.search);
}
function mountGoogleSignIn(clientId, slot) {
  if (!clientId || !slot) return;
  slot.classList.remove('hidden');
  slot.innerHTML = `<button type="button" class="social-auth-btn social-auth-google" onclick="_googleRedirectSignIn()">${GOOGLE_G_SVG}<span>Continue with Google</span></button>`;
  const render = () => {
    try {
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: handleGoogleCredential,
        ux_mode: 'popup',
        auto_select: false,
      });
      const ours = slot.innerHTML;
      slot.innerHTML = '';
      window.google.accounts.id.renderButton(slot, {
        theme: document.documentElement.getAttribute('data-theme') === 'light' ? 'outline' : 'filled_black',
        size: 'large',
        shape: 'rectangular',
        text: 'continue_with',
        width: 280,
      });
      // If Google's button has not drawn (a blocked frame, an origin Google
      // refuses), put ours back rather than leave the gap.
      setTimeout(() => { if (!slot.childElementCount) slot.innerHTML = ours; }, 2500);
    } catch (err) {
      console.warn('[auth] Google SDK init failed:', err && err.message);
    }
  };
  if (window.google && window.google.accounts && window.google.accounts.id) {
    render();
    return;
  }
  if (document.getElementById('google-id-script')) {
    document.getElementById('google-id-script').addEventListener('load', render);
    return;
  }
  const script = document.createElement('script');
  script.id = 'google-id-script';
  script.src = 'https://accounts.google.com/gsi/client';
  script.async = true;
  script.defer = true;
  script.onload = render;
  script.onerror = () => console.warn('[auth] failed to load Google Identity script');
  document.head.appendChild(script);
}

async function handleGoogleCredential(response) {
  const credential = response && response.credential;
  if (!credential) return;
  loginError.classList.add('hidden');
  try {
    const res = await fetch('/api/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential }),
    });
    const data = await safeJson(res);
    if (!res.ok || !data.token || !data.username) {
      loginError.textContent = (data && data.error) || 'Google sign-in failed.';
      loginError.classList.remove('hidden');
      return;
    }
    setSessionToken(data.token);
    setCurrentUser(data.username);
    if (data.email) {
      const users = getUsers();
      const key = data.username.toLowerCase();
      if (!users[key]) users[key] = {};
      users[key].email = data.email;
      localStorage.setItem('cardHuddleUsers', JSON.stringify(users));
    }
    closeLogin();
    enableUserSync().catch(() => {});
  } catch (err) {
    loginError.textContent = describeAuthError(err);
    loginError.classList.remove('hidden');
  }
}

function mountAppleSignIn(clientId, btn) {
  if (!clientId || !btn) return;
  btn.classList.remove('hidden');
  _socialAuthState.appleClientId = clientId;
  // Apple's JS SDK is optional — we use it for the popup flow when
  // available, otherwise fall back to a manual redirect.
  if (document.getElementById('apple-id-script')) return;
  const script = document.createElement('script');
  script.id = 'apple-id-script';
  script.src = 'https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js';
  script.async = true;
  script.defer = true;
  script.onload = () => {
    try {
      window.AppleID.auth.init({
        clientId,
        scope: 'name email',
        redirectURI: window.location.origin + '/',
        usePopup: true,
      });
    } catch (err) {
      console.warn('[auth] Apple init failed:', err && err.message);
    }
  };
  document.head.appendChild(script);
}

async function handleAppleSignIn() {
  loginError.classList.add('hidden');
  if (!window.AppleID || !window.AppleID.auth) {
    loginError.textContent = 'Apple Sign-In is loading — try again in a moment.';
    loginError.classList.remove('hidden');
    return;
  }
  try {
    const result = await window.AppleID.auth.signIn();
    const idToken = result && result.authorization && result.authorization.id_token;
    if (!idToken) {
      loginError.textContent = 'Apple Sign-In did not return a token.';
      loginError.classList.remove('hidden');
      return;
    }
    const res = await fetch('/api/auth/apple', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id_token: idToken }),
    });
    const data = await safeJson(res);
    if (!res.ok || !data.token || !data.username) {
      loginError.textContent = (data && data.error) || 'Apple sign-in failed.';
      loginError.classList.remove('hidden');
      return;
    }
    setSessionToken(data.token);
    setCurrentUser(data.username);
    if (data.email) {
      const users = getUsers();
      const key = data.username.toLowerCase();
      if (!users[key]) users[key] = {};
      users[key].email = data.email;
      localStorage.setItem('cardHuddleUsers', JSON.stringify(users));
    }
    closeLogin();
    enableUserSync().catch(() => {});
  } catch (err) {
    // popup_closed_by_user is a normal cancellation — don't show as an error
    if (err && /popup_closed|user_cancelled|cancelled/i.test(String(err.error || err.message || err))) return;
    loginError.textContent = describeAuthError(err);
    loginError.classList.remove('hidden');
  }
}

function closeLogin() {
  loginOverlay.classList.add('hidden');
  loginError.classList.add('hidden');
  document.getElementById('login-form').reset();
}

function toggleAuthMode(e) {
  e.preventDefault();
  authMode = authMode === 'login' ? 'signup' : 'login';
  updateLoginForm();
}

function updateLoginForm() {
  loginError.classList.add('hidden');
  if (authMode === 'signup') {
    loginHeading.textContent = 'Create Account';
    loginSubtext.textContent = 'Join The Card Huddle';
    authSubmitBtn.textContent = 'Create Account';
    authConfirm.classList.remove('hidden');
    authConfirm.required = true;
    authEmail.classList.remove('hidden');
    loginToggleText.textContent = 'Already have an account?';
    loginToggleLink.textContent = 'Log In';
  } else {
    loginHeading.textContent = 'Log In';
    loginSubtext.textContent = 'Welcome back to The Card Huddle';
    authSubmitBtn.textContent = 'Log In';
    authConfirm.classList.add('hidden');
    authConfirm.required = false;
    authEmail.classList.add('hidden');
    loginToggleText.textContent = "Don't have an account?";
    loginToggleLink.textContent = 'Sign Up';
  }
}

// Translate a fetch failure into a message that tells the user what to do,
// not a stack trace. AbortError = our own timeout, TypeError = browser
// couldn't open the connection at all.
function describeAuthError(err) {
  const name = err && err.name;
  const msg = (err && err.message) || String(err);
  if (name === 'AbortError') return 'The server took too long to respond. Try again — first sign-up after a quiet period can be slow.';
  if (name === 'TypeError') return 'Could not reach the server. Check your connection and try again.';
  return msg || 'Something went wrong. Try again.';
}

// Cold-start tolerant fetch wrapper. The first hit on a fresh worker has to
// preload KV and import server.js, which on a slow link can push past 15s.
// Bumped to 30s so the timeout doesn't fire mid-handshake.
async function authFetchJson(url, body) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 30000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: abort.signal,
    });
    return { res, data: await safeJson(res) };
  } finally {
    clearTimeout(timer);
  }
}

async function handleAuth(e) {
  e.preventDefault();
  const username = document.getElementById('auth-username').value.trim();
  const password = document.getElementById('auth-password').value;
  loginError.classList.add('hidden');

  const authSubmitBtn = document.getElementById('auth-submit-btn');
  if (authSubmitBtn) authSubmitBtn.disabled = true;

  try {
    if (authMode === 'signup') {
      const confirm = authConfirm.value;
      if (password !== confirm) {
        loginError.textContent = 'Passwords do not match';
        loginError.classList.remove('hidden');
        return false;
      }
      const email = document.getElementById('auth-email').value.trim();
      const { res, data } = await authFetchJson('/api/auth/register', { username, password, email });
      if (!res.ok) {
        loginError.textContent = data.error || 'Registration failed';
        loginError.classList.remove('hidden');
        return false;
      }
      // Server must return { token, username }. If either is missing the
      // user appears "still logged out" after the modal closes, so flag
      // it rather than silently storing undefined.
      if (!data || !data.token || !data.username) {
        console.error('[auth/register] unexpected response shape:', data);
        loginError.textContent = 'Sign-up succeeded but the server response was malformed. Try logging in.';
        loginError.classList.remove('hidden');
        return false;
      }
      setSessionToken(data.token);
      setCurrentUser(data.username);
      // Mirror the credentials into the local users db too, so that if a
      // future KV-read fails (eventual consistency, transient outage) the
      // local-fallback path in login can still let the user in on this
      // device. The /api/auth/login route is what actually authenticates;
      // this is just a belt-and-suspenders cache.
      {
        // The username and email only. The PASSWORD used to be written here
        // too, in plain text, to support a local-login fallback for accounts
        // created before server-side auth existed.
        //
        // That is a real exposure for no real benefit: anything with read
        // access to this origin's storage — an XSS, a shared machine, a
        // browser extension — gets a working password, and people reuse
        // passwords across sites. The fallback it enabled could not reach any
        // server data anyway, because that needs a session token the server
        // only issues for correct credentials.
        const usersLocal = getUsers();
        const lkey = data.username.toLowerCase();
        if (!usersLocal[lkey]) usersLocal[lkey] = {};
        usersLocal[lkey].username = data.username;
        if (email) usersLocal[lkey].email = email;
        delete usersLocal[lkey].password;
        localStorage.setItem('cardHuddleUsers', JSON.stringify(usersLocal));
      }
      closeLogin();
      // Everything below is fire-and-forget: the user is already signed in,
      // so a slow subscription/sync fetch must not block the modal closing
      // or the submit button re-enabling. Any earlier `await` here is what
      // made the screen feel "frozen" after a cold-start register.
      enableUserSync().catch(err => console.warn('[sync] init failed:', err && err.message || err));
    } else {
      const { res, data } = await authFetchJson('/api/auth/login', { username, password });
      if (!res.ok) {
        // A 401 is a 401.
        //
        // This used to consult a local users db and, on a password match, sign
        // the person in on this device without a server session — a fallback
        // for accounts created before server-side auth. It produced exactly
        // what a bug report described: an error message and a "signed in"
        // state at the same time, from the same submit.
        //
        // It was never an authentication bypass — the server never issues a
        // token for bad credentials, and every route that returns user data
        // requires one — but a UI that says both things at once is worse than
        // useless, and keeping it meant storing plain-text passwords to
        // compare against. Neither is worth a fallback for accounts that have
        // had years of logins to migrate.
        loginError.textContent = data.error || 'Login failed';
        loginError.classList.remove('hidden');
        return false;
      }
      if (!data || !data.token || !data.username) {
        console.error('[auth/login] unexpected response shape:', data);
        loginError.textContent = 'Login succeeded but the server response was malformed. Refresh and try again.';
        loginError.classList.remove('hidden');
        return false;
      }
      setSessionToken(data.token);
      setCurrentUser(data.username);
      if (data.email) {
        const users = getUsers();
        const key = data.username.toLowerCase();
        if (!users[key]) users[key] = {};
        users[key].email = data.email;
        localStorage.setItem('cardHuddleUsers', JSON.stringify(users));
      }
      closeLogin();
      enableUserSync().catch(err => console.warn('[sync] init failed:', err && err.message || err));
    }
  } catch (err) {
    loginError.textContent = describeAuthError(err);
    loginError.classList.remove('hidden');
  } finally {
    if (authSubmitBtn) authSubmitBtn.disabled = false;
  }
  return false;
}

function handleLogout() {
  closeAuthDropdown();
  const token = getSessionToken();
  if (token) fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  if (token) _pushForgetDevice(token);
  disableUserSync();
  setSessionToken(null);
  setCurrentUser(null);
}

// Close login modal on overlay click
loginOverlay.addEventListener('click', (e) => {
  if (e.target === loginOverlay) closeLogin();
});

// Close login on Escape
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !loginOverlay.classList.contains('hidden')) {
    closeLogin();
  }
});

// Init auth state on load
updateAuthButton();
// Signed in already (a reopened tab, the home-screen app): ask the server
// whether this account is ad-free, so a new device learns it too.
if (getSessionToken() && getCurrentUser()) _refreshAdFreePlan();

// ---- Soft Limits (Free tier) ----
// Free users get a generous but capped slice of every feature. Pro
// removes the caps. Each gate is a single function so the call site
// stays a one-liner: `if (!checkLimitFoo()) return;`
//
// Daily counters live in localStorage and reset on date change. Cap
// limits (collection size, watchlist size) compare against the
// existing local arrays. proPrompt() shows the pricing modal with a
// short reason in the title bar so the user knows why they're seeing
// it — much higher conversion than a generic "upgrade now".

// Everything is free and uncapped now. Kept only so the (always-passing) limit
// helpers still have values to reference.
const FREE_LIMITS = {
  collection: Infinity,
  watchlist: Infinity,
  dailyGrading: Infinity,
  dailyAutoPricer: Infinity,
};

function _todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}
function _dailyUseGet(name) {
  try {
    const raw = JSON.parse(localStorage.getItem('cardHuddleDailyUse') || '{}');
    if (raw.day !== _todayKey()) return 0;
    return raw.counts && raw.counts[name] ? raw.counts[name] : 0;
  } catch { return 0; }
}
function _dailyUseInc(name) {
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem('cardHuddleDailyUse') || '{}'); } catch {}
  if (raw.day !== _todayKey()) raw = { day: _todayKey(), counts: {} };
  raw.counts = raw.counts || {};
  raw.counts[name] = (raw.counts[name] || 0) + 1;
  localStorage.setItem('cardHuddleDailyUse', JSON.stringify(raw));
}

function dailyUsesLeft(name, limit) {
  if (hasPro()) return Infinity;
  return Math.max(0, limit - _dailyUseGet(name));
}

// Memberships removed — every feature is free, so all gates pass.
function proPrompt() { return true; }
function checkDailyLimit() { return true; }
function checkCapLimit() { return true; }
function proGate() { return true; }

// hasPro() used to return false, which left the Monthly Market Report locked
// for everyone and sent the click to the donation modal. With that modal gone
// the gate had nowhere to send anyone, so it now matches the gates above and
// the feature is simply open.
function hasPro() { return true; }
function showPricing() { /* nothing to sell — every feature is already open */ }

// Only reachable if the server still reports a plan-gated error. Surface what
// it said rather than silently doing nothing.
function showUpgrade(reason) {
  if (reason) alert(reason);
}

// The usage pill it used to update belonged to the free/paid split. Kept as a
// no-op because the sold-search paths still call it on every search.
async function refreshSoldUsage() {
  const pill = document.getElementById('sold-usage-pill');
  if (pill) pill.style.display = 'none';
}

// Today's free-search allowance.
refreshSoldUsage().catch(() => {});

// ---- Sponsors ----
// Add sponsors here as they come on board (BCW, card shops, breakers, etc.).
// Each: { name, img (logo URL), url (affiliate/landing link) }. The strip stays
// hidden until at least one is configured, so it never ships empty.
//   e.g. { name: 'BCW Supplies', img: '/sponsors/bcw.png', url: 'https://www.bcwsupplies.com/?aff=...' }
// The sport in use shapes the search page; a first visit is asked which.
applySport();
maybeAskSports();
setTimeout(_loadSportPlayers, 1500);
// First-run walkthrough. No-ops for anyone who has already seen it.
maybeStartTour();
// After the rest of this file has run: both read the survey's constants,
// which are declared further down.
setTimeout(() => { initSiteBanner(); initSurvey(); }, 0);

// Affiliate / sponsor config. BCW Supplies — card storage & protection.
// Uses the exact ShareASale tracking link (no edits); we deliberately DON'T use
// a BCW logo — their terms (§9.1) only permit logos/banners they provide, so we
// use a clean text + coupon treatment with a clear "affiliate" disclosure to
// stay clearly independent (§2.1.9 / §8.1 + FTC).
const BCW_AFFILIATE = {
  name: 'BCW Supplies',
  url: 'https://www.bcwsupplies.com/?acc=cardhuddle',
  coupon: 'TCH10',
  discount: '10% off',
  // Official BCW logo (cropped from their provided affiliate creative), shown in
  // the sponsor strip and banner.
  logo: 'sponsors/bcw-logo.png',
  // Full BCW banner from ShareASale. Leave '' to use the logo + text/coupon
  // treatment; paste a full banner IMAGE url here to show their whole creative.
  banner: '',
  bannerAlt: 'BCW Supplies — card storage & protection',
};
const SPONSORS = [
  { name: BCW_AFFILIATE.name, url: BCW_AFFILIATE.url, img: BCW_AFFILIATE.logo, coupon: BCW_AFFILIATE.coupon, discount: BCW_AFFILIATE.discount },
];

// Tasteful "protect this card" affiliate callout, shown after a scan returns a
// value. Reused so the link/coupon live in one place.
function _bcwScanCalloutHtml() {
  const b = BCW_AFFILIATE;
  return `<a class="bcw-callout" href="${escHtml(b.url)}" target="_blank" rel="noopener sponsored">`
    + `<span class="bcw-callout-icon">&#128737;&#65039;</span>`
    + `<span class="bcw-callout-text"><strong>Protect this card.</strong> ${escHtml(b.discount)} BCW supplies &mdash; code <strong>${escHtml(b.coupon)}</strong></span>`
    + `<span class="bcw-callout-arrow">&rarr;</span>`
    + `<span class="bcw-callout-aff">affiliate</span>`
    + `</a>`;
}

// Vertical BCW treatment for the card modal's left column, under the photo.
// Same link, coupon and disclosure as everywhere else — only the shape differs,
// because that column is ~220px wide and the other treatments are horizontal.
function renderCardModalPromo() {
  const el = document.getElementById('card-modal-promo');
  if (!el) return;
  // Honours the same dismissal as the results banner: someone who closed it
  // there shouldn't meet it again in the modal.
  if (bcwBannerDismissed()) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  const b = BCW_AFFILIATE;
  const brand = b.logo
    ? `<img class="cm-promo-logo" src="${escHtml(b.logo)}" alt="${escHtml(b.name)}" loading="lazy" />`
    : `<span class="cm-promo-icon">&#128737;&#65039;</span>`;
  el.innerHTML = `<a class="cm-promo-link" href="${escHtml(b.url)}" target="_blank" rel="noopener sponsored">`
    + brand
    + `<span class="cm-promo-text"><strong>Protect this card</strong>Sleeves, toploaders &amp; binders</span>`
    + `<span class="cm-promo-code">${escHtml(b.discount)} &middot; code ${escHtml(b.coupon)}</span>`
    + `<span class="cm-promo-cta">Shop BCW &rarr;</span>`
    + `</a><span class="cm-promo-aff">affiliate</span>`;
  el.classList.remove('hidden');
}

// ---- BCW affiliate banner (under search results, dismissible) ----
// Shows BCW's official banner image when one is configured, otherwise a clean
// text/coupon treatment. Dismiss hides it for a week so it never nags.
const BCW_BANNER_DISMISS_DAYS = 7;
function bcwBannerDismissed() {
  const t = parseInt(localStorage.getItem('cardHuddleBcwBannerDismissed') || '0', 10);
  return !!t && (Date.now() - t) < BCW_BANNER_DISMISS_DAYS * 86400000;
}
function dismissBcwBanner(e) {
  if (e) { e.preventDefault(); e.stopPropagation(); }
  try { localStorage.setItem('cardHuddleBcwBannerDismissed', String(Date.now())); } catch {}
  const el = document.getElementById('bcw-banner');
  if (el) { el.classList.add('hidden'); el.innerHTML = ''; }
}
function bcwBannerInnerHtml() {
  const b = BCW_AFFILIATE;
  let creative;
  if (b.banner) {
    creative = `<img class="bcw-banner-img" src="${escHtml(b.banner)}" alt="${escHtml(b.bannerAlt || b.name)}" loading="lazy" />`;
  } else {
    const brand = b.logo
      ? `<img class="bcw-banner-logo" src="${escHtml(b.logo)}" alt="${escHtml(b.name)}" loading="lazy" />`
      : `<span class="bcw-banner-icon">&#128737;&#65039;</span>`;
    creative = brand
      + `<span class="bcw-banner-text"><strong>Protect &amp; store your cards</strong>`
      + ` &mdash; sleeves, toploaders, binders &amp; more.`
      + ` <span class="bcw-banner-code">${escHtml(b.discount)} &middot; code ${escHtml(b.coupon)}</span></span>`
      + `<span class="bcw-banner-cta">Shop &rarr;</span>`;
  }
  return `<a class="bcw-banner-link" href="${escHtml(b.url)}" target="_blank" rel="noopener sponsored">${creative}</a>`
    + `<span class="bcw-banner-aff">affiliate</span>`
    + `<button class="bcw-banner-x" type="button" onclick="dismissBcwBanner(event)" aria-label="Dismiss">&times;</button>`;
}
function renderBcwBanner() {
  const el = document.getElementById('bcw-banner');
  if (!el) return;
  const hasResults = !!(grid && grid.querySelector('.card'));
  if (!hasResults || bcwBannerDismissed()) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  el.innerHTML = bcwBannerInnerHtml();
  el.classList.remove('hidden');
}

function renderSponsors() {
  const strip = document.getElementById('sponsor-strip');
  if (!strip) return;
  if (!Array.isArray(SPONSORS) || SPONSORS.length === 0) {
    strip.classList.add('hidden');
    return;
  }
  strip.innerHTML = '<span class="sponsor-label">Supported by</span>'
    + SPONSORS.map(s => {
        const label = s.img
          ? `<img src="${escHtml(s.img)}" alt="${escHtml(s.name || 'Sponsor')}" loading="lazy" />`
          : escHtml(s.name || 'Sponsor');
        const coupon = s.coupon
          ? `<span class="sponsor-coupon">${escHtml(s.discount || 'Save')} &middot; ${escHtml(s.coupon)}</span>`
          : '';
        return `<a class="sponsor-item" href="${escHtml(s.url || '#')}" target="_blank" rel="noopener sponsored" title="${escHtml(s.name || '')}">${label}${coupon}</a>`;
      }).join('')
    + '<span class="sponsor-aff-note">affiliate</span>';
  strip.classList.remove('hidden');
}
renderSponsors();

// ---- Checklist Browse Feature ----
const checklistView = document.getElementById('checklist-view');
const checklistProducts = document.getElementById('checklist-products');
const checklistProductGrid = document.getElementById('checklist-product-grid');
const checklistBrowser = document.getElementById('checklist-browser');
const checklistProductName = document.getElementById('checklist-product-name');
const checklistSearch = document.getElementById('checklist-search');
const checklistSets = document.getElementById('checklist-sets');
const checklistCategoryTabs = document.getElementById('checklist-category-tabs');
const mainEl = document.querySelector('main');

let checklistData = null;
let checklistFilter = 'all';
let checklistTeamFilter = '';
let checklistVariantFilters = {}; // { setIndex: { name, printRun } }

const trackedView = document.getElementById('tracked-view');

const collectionView = document.getElementById('collection-view');
const gradingView = document.getElementById('grading-view');
const rainbowPage = document.getElementById('rainbow-page');

// Views retired from the navigation. The code and markup are all still here —
// only the way in is gone — so re-listing a tab in index.html brings the
// feature straight back. Anything routing to one lands on Search instead of a
// blank screen: saved deep links, restored last-view state, and the legacy
// aliases below all funnel through here.
const RETIRED_VIEWS = new Set(['floor', 'seller', 'proplus']);

// The phone menu (index.html, .nav-menu-btn): one button naming the current
// view, opening the same tabs as a list. Desktop keeps the row of tabs.
function _setNavMenuLabel(tab) {
  const label = document.getElementById('nav-menu-label');
  if (label && tab) label.textContent = tab.textContent.trim();
}
function toggleNavMenu(open) {
  const bar = document.querySelector('.nav-bar');
  const btn = document.getElementById('nav-menu-btn');
  if (!bar || !btn) return;
  const was = bar.classList.contains('menu-open');
  const on = typeof open === 'boolean' ? open : !was;
  if (on === was) return;
  bar.classList.toggle('menu-open', on);
  btn.setAttribute('aria-expanded', on ? 'true' : 'false');
  // The drawer covers the page, so the page must not scroll under it.
  document.documentElement.classList.toggle('nav-locked', on && _navIsDrawer());
  if (on) {
    const cur = document.querySelector('.nav-views .nav-tab.active') || document.querySelector('.nav-views .nav-tab');
    if (cur && _navIsDrawer()) setTimeout(() => cur.focus({ preventScroll: true }), 60);
  } else if (bar.contains(document.activeElement)) {
    btn.focus({ preventScroll: true });
  }
}
// The menu button only shows where .nav-views is the drawer.
function _navIsDrawer() {
  const btn = document.getElementById('nav-menu-btn');
  return !!btn && getComputedStyle(btn).display !== 'none';
}
document.addEventListener('click', (e) => {
  const bar = document.querySelector('.nav-bar.menu-open');
  if (bar && !bar.contains(e.target)) toggleNavMenu(false);
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleNavMenu(false); });
// Swipe to open and close the drawer, as in apps (owner, Oct 2026): a swipe
// to the right from the left side of the screen pulls it out, a swipe to the
// left pushes it back. It follows the finger, then settles open or shut by how
// far and how fast it was moved.
//
// What it must not take: the vertical scroll (decided in the first few pixels),
// anything that scrolls sideways itself (tile rows, tables, charts), form
// fields and sliders, the outer 20px where iOS Safari swipes back, and touches
// while a dialog is up.
(function navSwipe() {
  const bar = document.querySelector('.nav-bar');
  const drawer = document.getElementById('nav-views');
  const backdrop = document.getElementById('nav-backdrop');
  if (!bar || !drawer || !backdrop) return;
  const EDGE_SKIP = 20;        // iOS back gesture
  const OPEN_ZONE = 0.5;       // an opening swipe starts in the left half
  const DECIDE = 10;           // px before the direction is decided
  let g = null;

  const scrollsSideways = (el) => {
    for (; el && el !== document.body; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth + 1) {
        const ox = getComputedStyle(el).overflowX;
        if (ox === 'auto' || ox === 'scroll') return true;
      }
    }
    return false;
  };
  const dialogUp = () => !!document.querySelector(
    '.settings-overlay:not(.hidden), .login-overlay:not(.hidden), .modal:not(.hidden), [role="dialog"]:not(.hidden):not(#sports-picker)');

  document.addEventListener('touchstart', (e) => {
    g = null;
    if (e.touches.length !== 1 || !_navIsDrawer()) return;
    const t = e.touches[0];
    const open = bar.classList.contains('menu-open');
    if (!open) {
      if (t.clientX < EDGE_SKIP || t.clientX > window.innerWidth * OPEN_ZONE) return;
      if (e.target.closest('input, textarea, select, canvas, [contenteditable], .no-swipe') || scrollsSideways(e.target)) return;
      if (dialogUp()) return;
    }
    g = { open, x0: t.clientX, y0: t.clientY, t0: e.timeStamp, dx: 0, w: drawer.offsetWidth || 300, live: false };
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!g) return;
    const t = e.touches[0];
    const dx = t.clientX - g.x0, dy = t.clientY - g.y0;
    if (!g.live) {
      if (Math.abs(dx) < DECIDE && Math.abs(dy) < DECIDE) return;
      // Mostly sideways, and the way that moves the drawer, or it is a scroll.
      if (Math.abs(dx) < Math.abs(dy) * 1.3 || (g.open ? dx > 0 : dx < 0)) { g = null; return; }
      g.live = true;
      bar.classList.add('nav-dragging');
    }
    e.preventDefault();
    g.dx = dx;
    const shown = g.open ? Math.min(g.w, Math.max(0, g.w + dx)) : Math.min(g.w, Math.max(0, dx));
    drawer.style.transform = `translateX(${shown - g.w}px)`;
    backdrop.style.opacity = String(shown / g.w);
  }, { passive: false });

  const settle = (e) => {
    if (!g) return;
    const was = g; g = null;
    if (!was.live) return;
    const moved = Math.abs(was.dx), speed = moved / Math.max(1, e.timeStamp - was.t0);
    const commit = moved > was.w * 0.35 || speed > 0.5;
    const wantOpen = was.open ? !commit : commit;
    bar.classList.remove('nav-dragging');
    drawer.style.transform = '';
    backdrop.style.opacity = '';
    if (wantOpen !== was.open) toggleNavMenu(wantOpen);
  };
  document.addEventListener('touchend', settle, { passive: true });
  document.addEventListener('touchcancel', settle, { passive: true });
})();

function switchView(view) {
  // Map legacy top-level view names onto the new 5-tab structure so
  // any deep links / older code paths still route somewhere sensible.
  // grading -> Search subtab, tracked -> My Cards subtab.
  // Tools (Auto-Pricer / Bulk Pricer) is its own 'proplus' tab.
  let searchSub = null;
  let collSub = null;
  let proplusSub = null;
  if (view === 'grading') { view = 'search'; searchSub = 'grading'; }
  // My Cards (collection / tracked) was replaced by Inventory — send any
  // legacy links or deep-links there instead of a page that no longer exists.
  else if (view === 'collection' || view === 'tracked') { view = 'inventory'; }

  // Applied after the aliases above resolve, so 'collection' -> 'inventory'
  // -> 'search' rather than slipping through to a view with no way back.
  if (RETIRED_VIEWS.has(view)) view = 'search';

  document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
  const activeTab = document.querySelector(`.nav-tab[data-view="${view}"]`);
  if (activeTab) activeTab.classList.add('active');
  _setNavMenuLabel(activeTab);
  toggleNavMenu(false);

  const communityView = document.getElementById('community-view');
  const scannerView = document.getElementById('scanner-view');
  const inventoryView = document.getElementById('inventory-view');
  const marketView = document.getElementById('market-view');
  const statsView = document.getElementById('stats-view');
  const newsView = document.getElementById('news-view');
  const bountiesView = document.getElementById('bounties-view');
  const playView = document.getElementById('play-view');
  const searchSubtabs = document.getElementById('search-subtabs');
  mainEl.classList.add('hidden');
  checklistView.classList.add('hidden');
  if (trackedView) trackedView.classList.add('hidden');
  if (collectionView) collectionView.classList.add('hidden');
  gradingView.classList.add('hidden');
  if (rainbowPage) rainbowPage.classList.add('hidden');
  if (communityView) communityView.classList.add('hidden');
  if (scannerView) scannerView.classList.add('hidden');
  if (inventoryView) inventoryView.classList.add('hidden');
  if (marketView) marketView.classList.add('hidden');
  if (statsView) statsView.classList.add('hidden');
  if (newsView) newsView.classList.add('hidden');
  if (bountiesView) bountiesView.classList.add('hidden');
  if (playView) playView.classList.add('hidden');
  if (searchSubtabs) searchSubtabs.classList.add('hidden');

  if (view === 'checklist') {
    checklistView.classList.remove('hidden');
    if (!checklistData) loadChecklistProducts();
  } else if (view === 'rainbow') {
    if (rainbowPage) { rainbowPage.classList.remove('hidden'); initRainbowPage(); }
  } else if (view === 'community') {
    if (communityView) { communityView.classList.remove('hidden'); initCommunityView(); }
  } else if (view === 'inventory') {
    if (inventoryView) {
      inventoryView.classList.remove('hidden');
      initInventoryView();
    }
  } else if (view === 'market') {
    if (marketView) {
      marketView.classList.remove('hidden');
      initMarketView();
      _mkSeatAd();
    }
  } else if (view === 'news') {
    if (newsView) { newsView.classList.remove('hidden'); initNewsView(); }
  } else if (view === 'bounties') {
    if (bountiesView) { bountiesView.classList.remove('hidden'); if (typeof initBountyView === 'function') initBountyView(); }
  } else if (view === 'play') {
    // One of One, the daily game (public/play.js).
    if (playView) { playView.classList.remove('hidden'); if (typeof initPlayView === 'function') initPlayView(); }
  } else if (view === 'stats') {
    if (statsView) {
      statsView.classList.remove('hidden');
      initStatsView();
    }
  } else {
    // Search top-tab. Show the subtab strip and either the main search
    // panel or the Grading Advisor panel based on the (optional) sub.
    if (searchSubtabs) searchSubtabs.classList.remove('hidden');
    switchSearchSub(searchSub || 'search');
  }

  // Keep the URL in sync with the views that have a real, shareable path
  // (/inventory, /stats and /play — the SPA fallback serves index.html for
  // each). Every other view lives at the root path.
  const PATH_VIEWS = { inventory: '/inventory', stats: '/stats', play: '/play' };
  try {
    const path = window.location.pathname;
    const want = PATH_VIEWS[view] || '/';
    // Only rewrite when leaving or entering one of these, so a deep link into
    // some other path is not clobbered on every tab switch.
    if (path !== want && (PATH_VIEWS[view] || Object.values(PATH_VIEWS).includes(path))) {
      window.history.replaceState({}, '', want + window.location.search);
    }
  } catch (_) { /* history API unavailable */ }
}

// ---- Guides & News tab ----
// The list lives in the app; each article opens its own page under /news,
// which is the page Google indexes and the one that carries its ad.
let _newsLoaded = false;
async function initNewsView() {
  if (_newsLoaded) return;
  const box = document.getElementById('news-list');
  const card = (href, kicker, title, sub, meta) => `<a class="news-card" href="${escHtml(href)}">
      <span class="news-kicker">${escHtml(kicker)}</span><strong>${escHtml(title)}</strong>
      ${sub ? `<span class="news-card-sub">${escHtml(sub)}</span>` : ''}${meta ? `<span class="news-meta">${escHtml(meta)}</span>` : ''}</a>`;
  const report = card('/news/market-movers?utm_source=app&utm_medium=news', 'Market Movers · weekly',
    'This week in football cards', 'Risers, fallers, most sold and the biggest sales, from real sold prices.', 'New every Monday');
  try {
    const r = await fetch('/api/news', { cache: 'no-store' });
    const list = r.ok ? await r.json() : [];
    const rows = (Array.isArray(list) ? list : []).map(a => card('/news/' + encodeURIComponent(a.slug), a.category || 'News',
      a.title, a.standfirst, String(a.publishedAt || '').slice(0, 10)));
    box.innerHTML = report + rows.join('');
    _newsLoaded = true;
  } catch (_) {
    box.innerHTML = report + '<p class="news-sub">Could not load the articles. Try again in a moment.</p>';
  }
}

// ---- Chart interaction defaults ----
// Every chart in the app shows its points and responds to a tap, not just a
// hover — a mouse-only readout is unusable on a phone, which is where most of
// this gets looked at. hitRadius is generous because a fingertip is nowhere
// near as precise as a cursor.
// ---- Chart.js, loaded when wanted (Oct 2026) ----
// 205 KB from a CDN, and it used to be a plain <script> ahead of app.js:
// nothing in the app ran, no search result showed and no ad was asked for
// until it had downloaded and run, though a chart appears only once someone
// opens a card, the Market tab or their collection. It now loads once the
// page is idle, and a chart wanted before then draws when it lands
// (_chartReady). If the CDN fails, each chart says so as it did before.
const CHART_SRC = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js';
let _chartP = null;
let _chartFailed = false;
function _loadChart() {
  if (typeof Chart !== 'undefined') return Promise.resolve();
  if (!_chartP) {
    _chartP = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = CHART_SRC;
      s.async = true;
      s.onload = () => { _chartDefaults(); _chartScrubPlugin(); resolve(); };
      s.onerror = () => { _chartFailed = true; resolve(); };
      document.head.appendChild(s);
    });
  }
  return _chartP;
}
// True when a chart can be drawn now. Otherwise starts the load, calls
// redraw once it lands (unless it failed), and returns false.
function _chartReady(redraw) {
  if (typeof Chart !== 'undefined') return true;
  if (!_chartFailed) _loadChart().then(() => { if (typeof Chart !== 'undefined' && redraw) redraw(); });
  return false;
}
// Fetched in the background once the page has settled, so it is usually
// there before anyone opens a chart.
(window.requestIdleCallback || ((f) => setTimeout(f, 1500)))(() => _loadChart(), { timeout: 4000 });

function _chartDefaults() {
  if (typeof Chart === 'undefined') return;
  Chart.defaults.elements.point.hitRadius = 14;
  Chart.defaults.elements.point.hoverRadius = 6;
  Chart.defaults.interaction.mode = 'index';
  Chart.defaults.interaction.intersect = false;
  Chart.defaults.plugins.tooltip.displayColors = false;
  Chart.defaults.plugins.tooltip.padding = 8;
}

// Which data index sits under a screen coordinate.
//
// Deliberately NOT Chart.js's onClick + getElementsAtEventForMode: that path
// only runs for real `click` events, so a finger tap — touchstart/touchend,
// with a synthesized click only sometimes following — can miss it entirely.
// Reading the pixel off the x scale behaves identically for a mouse, a finger
// and a stylus.
function chartIndexAt(chart, clientX) {
  if (!chart || !chart.canvas || !chart.scales || !chart.scales.x || !chart.chartArea) return null;
  const rect = chart.canvas.getBoundingClientRect();
  if (!rect.width) return null;
  const x = clientX - rect.left;
  // Outside the plotting area (axis labels, padding) isn't a point.
  if (x < chart.chartArea.left - 12 || x > chart.chartArea.right + 12) return null;
  const raw = chart.scales.x.getValueForPixel(x);
  if (raw == null || Number.isNaN(raw)) return null;
  const n = (chart.data.labels || []).length;
  if (!n) return null;
  return Math.min(n - 1, Math.max(0, Math.round(raw)));
}

// Wire a chart so tapping or clicking pins the value under the finger, and a
// finger dragged across it scrubs: a dot and a guide line follow it and the
// readout updates as it moves, the way the big card apps do it.
// `format(index)` returns the readout HTML, or falsy to leave it as it was.
//
// Touch is handled here, not by the browser (touch-action: none). Leaving
// vertical panning to the browser (pan-y) still scrolled the page under a
// finger that was scrubbing, since hardly any drag is perfectly level. So the
// first few pixels decide: mostly sideways is a scrub, and the page is held
// still until the finger lifts; mostly up or down is a scroll, which this
// performs on whatever the chart sits in (the card modal or the page), with a
// little momentum so it does not feel dead.
const SCRUB_DECIDE_PX = 6;
function attachPointReadout(chart, elId, format) {
  if (!chart || !chart.canvas) return;
  const canvas = chart.canvas;
  const show = (clientX) => {
    const i = chartIndexAt(chart, clientX);
    if (i == null) return;
    const html = format(i);
    if (html) renderChartReadout(elId, html);
    _chartScrubTo(chart, i);
  };
  canvas.style.touchAction = 'none';
  let g = null;   // the gesture: start point, decided mode, scroll state
  canvas.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    if (!t || e.touches.length > 1) { g = null; return; }
    g = { x0: t.clientX, y0: t.clientY, y: t.clientY, mode: null, scroller: null, v: 0, at: performance.now() };
  }, { passive: true });
  canvas.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (!g || !t) return;
    e.preventDefault();   // nothing moves but what this decides
    if (!g.mode) {
      const dx = Math.abs(t.clientX - g.x0), dy = Math.abs(t.clientY - g.y0);
      if (dx < SCRUB_DECIDE_PX && dy < SCRUB_DECIDE_PX) return;
      g.mode = dx >= dy ? 'scrub' : 'scroll';
      if (g.mode === 'scroll') g.scroller = _scrollParent(canvas);
    }
    if (g.mode === 'scrub') { show(t.clientX); return; }
    const now = performance.now();
    const step = g.y - t.clientY;
    g.scroller.scrollBy(0, step);
    g.v = step / Math.max(1, now - g.at);   // px per ms, for the glide
    g.y = t.clientY; g.at = now;
  }, { passive: false });
  canvas.addEventListener('touchend', (e) => {
    if (!g) return;
    const t = e.changedTouches && e.changedTouches[0];
    if (!g.mode && t) show(t.clientX);            // a tap
    if (g.mode === 'scroll' && Math.abs(g.v) > 0.05) _scrollGlide(g.scroller, g.v);
    g = null;
  }, { passive: true });
  canvas.addEventListener('touchcancel', () => { g = null; }, { passive: true });
  // Mouse and pen: a click pins the point; hover shows the tooltip as before.
  canvas.addEventListener('click', (e) => show(e.clientX));
}

// The element that scrolls around a chart: the card modal when the chart is
// in it, the page otherwise.
function _scrollParent(el) {
  for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n;
  }
  return document.scrollingElement || document.documentElement;
}
// A flick keeps going and slows, as a native scroll would.
function _scrollGlide(scroller, v) {
  let last = performance.now();
  const tick = (now) => {
    const dt = now - last; last = now;
    v *= Math.pow(0.95, dt / 16);
    if (Math.abs(v) < 0.02) return;
    scroller.scrollBy(0, v * dt);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// Point a chart at one index: its dots grow, the tooltip sits on it, and the
// guide line (below) is drawn through it. Stays after the finger lifts, so
// the answer does not leave with the question.
function _chartScrubTo(chart, i) {
  try {
    const els = chart.data.datasets.map((d, di) => ({ datasetIndex: di, index: i }))
      .filter(el => !chart.getDatasetMeta(el.datasetIndex).hidden && chart.getDatasetMeta(el.datasetIndex).data[i]);
    if (!els.length) return;
    chart.$scrubIndex = i;
    chart.setActiveElements(els);
    if (chart.tooltip) {
      const pt = chart.getDatasetMeta(els[0].datasetIndex).data[i];
      chart.tooltip.setActiveElements(els, { x: pt.x, y: pt.y });
    }
    chart.update('none');
  } catch (_) { /* a chart mid-destroy */ }
}

// The guide line through the scrubbed point. Registered once for every chart;
// draws only on a chart that has been scrubbed.
function _chartScrubPlugin() {
  if (typeof Chart === 'undefined' || Chart.__scrubLine) return;
  Chart.__scrubLine = true;
  Chart.register({
    id: 'scrubLine',
    afterDatasetsDraw(chart) {
      const i = chart.$scrubIndex;
      if (i == null || !chart.chartArea) return;
      const meta = chart.getDatasetMeta(0);
      const pt = meta && meta.data && meta.data[i];
      if (!pt) return;
      const { ctx, chartArea } = chart;
      ctx.save();
      ctx.strokeStyle = 'rgba(148,163,184,0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(pt.x, chartArea.top);
      ctx.lineTo(pt.x, chartArea.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = (meta.dataset && meta.dataset.options && meta.dataset.options.borderColor) || '#5ece99';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    },
  });
}

// Show a clicked point's value in a readout under the chart. Tooltips vanish
// the moment a finger lifts, so on touch the tooltip alone answers the
// question and then immediately takes the answer away.
function renderChartReadout(elId, html) {
  const el = document.getElementById(elId);
  if (!el) return;
  if (!html) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.innerHTML = html;
  el.classList.remove('hidden');
}

// ---- Market Index ----
// Reads /api/market-index. The score is an index against the market's own
// previous period: 100 = unchanged. Everything on the page exists to make that
// number auditable — the two components that built it are always shown, so a
// move can be attributed rather than believed.
const MARKET_VIEW_PERIODS = [7, 30, 90];
let _mkDays = 30;
let _mkChart = null;

// Every Market answer already asked for on this visit, by URL, as a promise.
//
// A promise rather than the data, so a prefetch still in flight and the click
// that wants it share one request instead of racing two. Going 7d -> 30d -> 7d,
// or back to the whole market from a player, is then instant. Kept for a few
// minutes: the numbers behind it move daily.
const MK_CLIENT_TTL = 5 * 60 * 1000;
const _mkResp = new Map();
function _mkGet(url) {
  const hit = _mkResp.get(url);
  if (hit && Date.now() - hit.t < MK_CLIENT_TTL) return hit.p;
  const p = fetch(url).then(safeJson).catch(() => null).then(d => {
    // A failure is not an answer worth remembering; the next click retries.
    if (!d || /unavailable|busy/.test(String(d.reason || ''))) _mkResp.delete(url);
    return d;
  });
  _mkResp.set(url, { t: Date.now(), p });
  return p;
}
// The sports with a market (owner, Oct 2026: basketball and baseball joined
// football). The sport rides on every market URL except football's, so each
// sport has its own answers here and on the server.
// A function declaration, not a const: _applyMarketSport runs while the page
// is still starting up (the sport switch), before a const here would exist.
function _isMarketSport(id) { return id === 'football' || id === 'basketball' || id === 'baseball'; }
const _mkSportQ = () => { const s = activeSport(); return s && s !== 'football' && _isMarketSport(s) ? `&sport=${s}` : ''; };
const _mkIndexUrl = (days, player) => (player
  ? `/api/player-index?player=${encodeURIComponent(player)}&days=${days}`
  : `/api/market-index?days=${days}`) + _mkSportQ();
const _mkBasketUrl = (days, player) =>
  `/api/market-basket?days=${days}` + (player ? `&player=${encodeURIComponent(player)}` : '') + _mkSportQ();

// Once a view has drawn, fetch the other periods for the same scope, so the
// next tap on 7d or 90d is already answered. After a pause, so it never
// competes with what is on screen. The whole market's are warmed server-side
// and cheap; for a player only the index is fetched ahead, not the basket.
//
// One at a time, and it stops at the first answer that is not a real one. Each
// uncached answer is a heavy query, and firing four at once is part of what
// pushed the database over its limit; a "busy" answer means it needs a rest,
// not more requests.
function _mkPrefetch(days, player) {
  const run = async () => {
    for (const d of MARKET_VIEW_PERIODS) {
      if (d === days) continue;
      if (days !== _mkDays || player !== _mkPlayer) return;
      const r = await _mkGet(_mkIndexUrl(d, player));
      if (!r || r.available === false && /busy|unavailable/.test(String(r.reason || ''))) return;
      if (!player) await _mkGet(_mkBasketUrl(d, player));
    }
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1500 });
  else setTimeout(run, 400);
}

// Football, basketball and baseball have a market (_isMarketSport); any other
// sport says "coming soon" rather than show an index built on too little.
function _applyMarketSport() {
  const view = document.getElementById('market-view');
  const soon = document.getElementById('market-coming-soon');
  if (!view || !soon) return;
  const id = activeSport();
  const sport = SPORTS[id];
  const football = _isMarketSport(id);
  view.classList.toggle('market-other-sport', !football);
  // The player search reads football's roster, so it is football's alone.
  view.classList.toggle('market-no-search', id !== 'football');
  soon.classList.toggle('hidden', football);
  const sub = document.getElementById('market-sub');
  if (sub) sub.textContent = `How the ${sport.label.toLowerCase()}-card market is moving, from the sales we track.`;
  // A different sport than the page last drew: back to the whole market of
  // that sport, loaded now if the page is on screen.
  if (football && view.dataset.sport && view.dataset.sport !== id) {
    view.dataset.sport = id;
    _mkPlayer = null;
    if (!view.classList.contains('hidden')) { _mkRenderScope(); loadMarketIndex(); }
  }
  if (football) view.dataset.sport = id;
  if (!football) {
    soon.innerHTML = `<div class="mcs-icon" aria-hidden="true">${sport.icon}</div>
      <h3>${sport.label} market data is coming soon</h3>
      <p>We're still collecting ${sport.label.toLowerCase()} sales. The index, movers and player markets arrive once there are enough to be worth reading.</p>
      <p>Until then, search any ${sport.label.toLowerCase()} card for its live listings and recent sales.</p>
      <div class="mcs-actions">
        <button type="button" class="mcs-btn" onclick="switchView('search')">Search ${sport.label.toLowerCase()} cards</button>
        <button type="button" class="mcs-btn mcs-btn-alt" onclick="switchView('checklist')">Browse ${sport.label.toLowerCase()} checklists</button>
      </div>`;
  } else if (view.dataset.otherShown) {
    // Back to football after another sport: the index was never loaded (or is
    // stale), so set the page up now if it is on screen.
    delete view.dataset.otherShown;
    if (!view.classList.contains('hidden')) initMarketView();
  }
  if (!football) view.dataset.otherShown = '1';
}

function initMarketView() {
  _applyMarketSport();
  if (!_isMarketSport(activeSport())) return;   // nothing to load: "coming soon" is shown
  const strip = document.getElementById('market-periods');
  if (strip && !strip.dataset.built) {
    strip.innerHTML = MARKET_VIEW_PERIODS
      .map(d => `<button type="button" class="market-period${d === _mkDays ? ' active' : ''}" data-days="${d}" onclick="setMarketPeriod(${d})">${d}d</button>`)
      .join('');
    strip.dataset.built = '1';
  }
  _mkBindSearch();
  _mkRenderScope();
  loadMarketIndex();
  // Fetched ahead so the first letter typed already has names to match.
  _mkRoster();
}

function setMarketPeriod(days) {
  if (!MARKET_VIEW_PERIODS.includes(days) || days === _mkDays) return;
  _mkDays = days;
  document.querySelectorAll('.market-period').forEach(b => {
    b.classList.toggle('active', parseInt(b.dataset.days, 10) === days);
  });
  loadMarketIndex();
}

// Score -> plain-language read. The bands are deliberately wide: this is built
// on a few weeks of sales, and narrow bands would imply a precision the data
// can't support.
// Bands are much tighter than the old volume score used. Prices move far less
// than turnover does: a 10% shift in what cards actually sell for is a big
// move, where a 10% shift in weekly volume is a quiet week.
function _mkVerdict(score) {
  if (score >= 112) return { label: 'Running hot', cls: 'hot' };
  if (score >= 104) return { label: 'Heating up', cls: 'warm' };
  if (score > 96) return { label: 'Steady', cls: 'flat' };
  if (score > 88) return { label: 'Cooling off', cls: 'cool' };
  return { label: 'Cold', cls: 'cold' };
}

function _mkMoney(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'k';
  return '$' + v.toLocaleString('en-US');
}

function _mkPct(n) {
  const v = Number(n) || 0;
  return (v > 0 ? '+' : '') + v.toFixed(1) + '%';
}

function _mkDateLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00Z');
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

// The latest request wins. This used to be a lock that IGNORED any period or
// player picked while a load was in flight — the button lit up, the old
// numbers stayed, and the page looked slow when it had simply dropped the
// click. Now every pick starts its own load and a superseded one discards its
// answer instead of drawing it.
let _mkSeq = 0;

function _mkClearChart() {
  if (_mkChart) { _mkChart.destroy(); _mkChart = null; }
  renderChartReadout('market-point', '');
}

async function loadMarketIndex() {
  const body = document.getElementById('market-body');
  if (!body) return;
  const seq = ++_mkSeq;
  const days = _mkDays, player = _mkPlayer;

  // One renderer for both scopes. The player index returns the same payload
  // shape on purpose, so a player's number is directly comparable with the
  // market's rather than being a different measure that looks similar.
  //
  // The basket is requested NOW, alongside the index, rather than after the
  // index has drawn. They are independent queries, and in series the page
  // waited for the sum of the two.
  const indexP = _mkGet(_mkIndexUrl(days, player));
  const basketP = _mkGet(_mkBasketUrl(days, player));

  // The loading message only if the answer is not already here — a cached
  // answer should swap in directly, not flash a spinner for one frame.
  const loadingTimer = setTimeout(() => {
    if (seq !== _mkSeq) return;
    _mkClearChart();
    body.innerHTML = '<p class="market-loading"><span class="load-spinner sm"></span>Loading the market…</p>';
  }, 120);
  const data = await indexP;
  clearTimeout(loadingTimer);
  if (seq !== _mkSeq) return;
  _mkClearChart();
  _mkRenderScope();

  if (!data || !data.available) {
    // Say which of the two reasons it is. "Not enough sales yet" is a real
    // state that resolves itself as the dataset grows, and reads very
    // differently from the feature being broken.
    const thin = data && (data.reason === 'not enough paired sales yet' || data.reason === 'not enough repeat sales yet');
    const shortHistory = data && data.reason === 'not enough history yet';
    const noPlayer = data && data.reason === 'no sales for this player';
    const who = _mkPlayer ? escHtml(_mkPlayer) : 'the market';
    let title, text;
    if (shortHistory) {
      // Distinct from thin repeat sales, and the only one of the two that
      // fixes itself: it just needs more days in the dataset.
      title = 'Coming soon for this period';
      text = `This view compares ${_mkDays} days against the ${_mkDays} before them. Try a shorter period.`;
    } else if (thin) {
      title = 'Not enough trading to chart';
      text = `The index follows cards that sell again and again`
           + `${_mkPlayer ? `, and ${who}'s cards haven't traded that often over this period` : ''}.`
           + ` Try a longer period.`;
    } else if (data && data.reason === 'not enough sales for a reliable reading') {
      // A player's number compares their first and last weeks, and one of the
      // two had too few sales to pin down. Saying so beats printing a figure
      // two or three sales could swing by half.
      // Said as what the chart needs, not as a claim about the player: Bo Nix
      // has thousands of sales, and "his cards haven't traded" read as wrong.
      title = 'Not enough repeat sales to chart';
      text = `This chart follows the same cards from the first ${data.windowDays || 7} days of the period to the last, `
           + `and too few of ${who}'s cards sold in both to compare. Try a longer period.`;
    } else if (noPlayer) {
      title = 'No recent sales';
      text = `${who}'s cards haven't sold recently.`;
    } else if (data && data.reason === 'market busy') {
      // The server paused heavy queries after the database hit its limit. Say
      // that, rather than the generic failure: it clears on its own.
      title = 'Market data is refreshing';
      text = 'Check back in a few minutes.';
    } else {
      title = 'Market data is refreshing';
      text = 'Check back in a few minutes.';
    }
    const retry = !data || /unavailable|busy/.test(String(data.reason || ''));
    body.innerHTML = `<div class="market-empty">
      <p class="market-empty-title">${title}</p>
      <p class="market-empty-text">${text}</p>
      ${retry ? '<button type="button" class="market-retry" onclick="loadMarketIndex()">Try again</button>' : ''}
    </div>`;
    return;
  }

  const v = _mkVerdict(data.score);
  const who = _mkPlayer ? escHtml(_mkPlayer) : 'the market';
  const up = (data.changePct || 0) >= 0;
  // A player is measured as a price level, the last few days against the
  // first few (see _playerTrendPayload); the market as a chained index. The
  // page says which, so the number means what it reads as.
  const pooled = data.method === 'player-trend-pooled';
  const trend = data.method === 'player-trend' || pooled;
  const W = data.windowDays || 7;
  const sgn = (n) => `${n >= 0 ? '+' : ''}${n}%`;
  // A thin player's reading (_pooledPlayerTrend): his parallels pooled and the
  // whole market leaned on by how little he has. Said up front, with its range.
  const pooledLine = pooled ? `<div class="market-score-note market-pooled-note">Estimate from light trading${
    data.band ? ` · likely ${sgn(data.band.low)} to ${sgn(data.band.high)}` : ''}${
    data.ownWeight != null && data.ownWeight < 0.995 ? ` · leans ${Math.round((1 - data.ownWeight) * 100)}% on the whole market${
      data.marketChangePct != null ? ` (${sgn(data.marketChangePct)})` : ''}` : ''}</div>` : '';
  const span = trend ? `last ${W} days vs first ${W}` : `over ${data.days} days`;

  body.innerHTML = `
    <div class="market-score-card ${v.cls}">
      <div class="market-score-main">
        <div class="market-score-num">${data.score}</div>
        <div class="market-score-side">
          <div class="market-verdict">${v.label}</div>
          <div class="market-score-note">${up ? '+' : ''}${data.changePct}% ${span}${data.through ? ` · through ${_mkDateLabel(data.through)}` : ''}</div>
          ${pooledLine}
        </div>
      </div>
      <p class="market-score-explain">100 means ${who} is flat. This tracks what cards are <strong>worth</strong>, not how many changed hands &mdash; each card is compared only against ${trend ? 'its own typical price' : 'its own earlier sales'}.</p>
    </div>

    <div class="market-components">
      <div class="market-comp">
        <div class="market-comp-head"><span class="market-comp-label">Price change</span></div>
        <div class="market-comp-value ${up ? 'up' : 'down'}">${up ? '+' : ''}${data.changePct}%</div>
        <div class="market-comp-prev">${trend ? span : 'median across matched cards'}</div>
      </div>
      ${trend ? `
      <div class="market-comp">
        <div class="market-comp-head"><span class="market-comp-label">Cards tracked</span></div>
        <div class="market-comp-value">${data.matchedCards || 0}</div>
        <div class="market-comp-prev">cards, parallels and grades followed</div>
      </div>
      <div class="market-comp">
        <div class="market-comp-head"><span class="market-comp-label">Sales used</span></div>
        <div class="market-comp-value">${(data.totalObservations || 0).toLocaleString('en-US')}</div>
        <div class="market-comp-prev">across the period</div>
      </div>` : `
      <div class="market-comp">
        <div class="market-comp-head"><span class="market-comp-label">Players reporting</span></div>
        <div class="market-comp-value">${(data.matchedCards || 0).toLocaleString('en-US')}</div>
        <div class="market-comp-prev">of the ${data.topPlayers || 125} tracked</div>
      </div>
      <div class="market-comp">
        <div class="market-comp-head"><span class="market-comp-label">Resale gap</span></div>
        <div class="market-comp-value">${data.typicalGapDays != null ? data.typicalGapDays + 'd' : '—'}</div>
        <div class="market-comp-prev">typical gap between the two sales</div>
      </div>`}
    </div>

    <div class="market-chart-card">
      <div class="market-chart-head">
        <span class="market-chart-title">Index over the last ${data.days} days</span>
      </div>
      <div class="market-chart-wrap"><canvas id="market-chart" height="150"></canvas></div>
      <p id="market-chart-empty" class="market-chart-empty hidden"></p>
      <div id="market-point" class="chart-readout hidden"></div>
      <p class="chart-readout-hint">Tap or drag along the chart to see each day's level.</p>
    </div>

    <div id="market-ad-slot" class="market-ad-slot"></div>

    <div class="market-basket" id="market-basket">
      <div class="market-basket-head">
        <span class="market-basket-title">What's driving it</span>
        <span class="market-basket-sub">most-traded graded base cards in the basket</span>
      </div>
      <p class="market-basket-loading" id="market-basket-loading">Loading the cards behind this&hellip;</p>
    </div>

    <div class="market-notes">
      ${pooled ? `<p><strong>Light trading.</strong> ${who}'s cards don't sell often enough to follow card by card, so every sale of a card counts, whatever the parallel: each is divided by its parallel's usual step over the base card (a Silver at about 2&times;, a /99 at about 8&times;) so they share one price line. Where there are only a few of those sales, the reading leans on the whole market's move over the same days, and leans less as ${who}'s own sales add up. The range is where the true change most likely sits.</p>` : ''}
      ${trend ? `<p><strong>How it works.</strong> ${who}'s number follows the ${data.cardsPerPlayer || 10} base cards of theirs that trade most &mdash; the base rookie, the Rated Rookie, each identified by its card number. Every sale is compared with that card's own typical price over the period, so a $10 base and a $200 rookie can share one line, and the level on each day is the middle of those comparisons over the ${W} days before it. The headline is the last ${W} days against the first ${W}. Nothing is carried from one day to the next, so a noisy day moves one point and nothing after it, and a day with no sales has no point rather than an invented one. A player without enough sales at both ends gets no number at all.</p>` : `<p><strong>How it works.</strong> The index tracks the ${data.topPlayers || 600} most actively traded players, and for each of them the ${data.cardsPerPlayer || 10} base cards of theirs that trade most &mdash; the base rookie, the Rated Rookie, each identified by its card number. Parallels, autographs, relics and numbered cards are left out: a Refractor or a /99 is its own market, and the hardest thing in a listing title to read reliably. Where a card sold more than once on a day, those sales are averaged into one price for that day first. Each price is then compared with what that same card last sold for, converted to a per-day rate over its own gap so a card reappearing after months isn't mistaken for a one-day move. Each player contributes one number however many of their cards sold, and the market is the average across players.</p>`}
      <p><strong>Raw and graded, never mixed.</strong> A slab's price is partly the grade's price &mdash; a PSA 10 and a PSA 9 of the same card are different assets that move on population reports and grading turnaround as much as on the card itself &mdash; so each grade is followed as a card of its own and only ever compared with itself. A PSA 10's sale never moves the raw card's line, or the other way round. Listings whose grade we couldn't read are excluded too if anything in the title suggests a slab, which means the odd genuinely raw card is dropped. That is the safer error: a lost sale costs a little sample, a stray slab costs the number.</p>
      <p><strong>What it covers.</strong> ${_mkPlayer ? escHtml(_mkPlayer) + "'s" : 'The'} most-traded base cards, raw and each grade separately, matched on year, set and card number. ${trend
        ? `It rests on ${data.matchedCards || 0} card${data.matchedCards === 1 ? '' : 's'} and ${(data.totalObservations || 0).toLocaleString('en-US')} sales across the period.`
        : `A typical point rests on ${(data.matchedCards || 0).toLocaleString('en-US')} players${data.totalObservations ? `, built from ${data.totalObservations.toLocaleString('en-US')} price comparisons across the period` : ''}.`} Both the player list and each player's cards are picked by how much they actually trade, not by hand. Best-offer sales are excluded, because eBay publishes the asking price rather than what was paid.</p>
    </div>
  `;

  _mkRenderChart(data);
  _mkSeatAd();
  loadMarketBasket(basketP, seq);
  _mkPrefetch(days, player);
}

// The Market tab ad (owner, Oct 2026): a strip under the index chart. The view
// redraws on every period or player change, so one strip per visit is kept and
// put back in its slot after each redraw; Google is asked once, and only when
// the tab is on screen, since a hidden slot cannot be filled.
const MARKET_AD_SLOT = '1900496256';
let _mkAd = { el: null, asked: false };
function _mkSeatAd() {
  if (_adFree()) return;
  const slot = document.getElementById('market-ad-slot');
  if (!slot) return;
  if (!_mkAd.el) {
    const el = document.createElement('aside');
    el.className = 'market-ad';
    el.setAttribute('aria-label', 'Advertisement');
    el.innerHTML = AD_LABEL
      + `<ins class="adsbygoogle market-ad-ins" data-ad-client="${ADSENSE_CLIENT}" data-ad-slot="${MARKET_AD_SLOT}" data-ad-format="horizontal"></ins>`;
    _mkAd.el = el;
  }
  if (_mkAd.el.parentElement !== slot) slot.appendChild(_mkAd.el);
  if (!_mkAd.asked && slot.offsetWidth > 0) {
    _mkAd.asked = true;
    try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) { /* blocked: the strip collapses */ }
  }
}

// The basket is drawn separately from the index so a slow constituent query
// never holds up the headline number. It was already requested by
// loadMarketIndex; this only waits for it.
async function loadMarketBasket(basketP, seq = _mkSeq) {
  const wrap = document.getElementById('market-basket');
  if (!wrap) return;
  const data = await (basketP || _mkGet(_mkBasketUrl(_mkDays, _mkPlayer)));
  // A later view has already been asked for; this answer is stale.
  if (seq !== _mkSeq) return;

  const cards = data && data.available && Array.isArray(data.cards) ? data.cards : [];
  if (!cards.length) { wrap.classList.add('hidden'); return; }
  wrap.classList.remove('hidden');
  wrap.innerHTML = `
    <div class="market-basket-head">
      <span class="market-basket-title">What's driving it</span>
      <span class="market-basket-sub">${cards.length} most-traded graded base card${cards.length === 1 ? '' : 's'} in the basket</span>
    </div>
    <ul class="market-basket-list">
      ${cards.map(c => `
        <li class="market-basket-row">
          ${c.imageUrl
            ? `<img class="mb-thumb" src="${escHtml(c.imageUrl)}" alt="" loading="lazy"
                    onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'mb-thumb mb-noimg',textContent:'\u{1F0CF}'}))" />`
            : '<span class="mb-thumb mb-noimg">&#127183;</span>'}
          <div class="mb-card">
            <span class="mb-name">${escHtml(c.label)}</span>
            ${c.detail ? `<span class="mb-detail">${escHtml(c.detail)}</span>` : ''}
          </div>
          <span class="mb-sales">${(c.sales || 0).toLocaleString('en-US')} sold</span>
          <span class="mb-price">${c.avgPrice != null ? _mkMoney(c.avgPrice) : '—'}</span>
          <span class="mb-change ${!c.changePct ? 'flat' : c.changePct > 0 ? 'up' : 'down'}">${
            !c.changePct ? '0%' : (c.changePct > 0 ? '+' : '') + c.changePct + '%'}</span>
        </li>`).join('')}
    </ul>
    <p class="market-basket-note">Each card's move compares its price at the start of the last ${_mkDays} days with its price at the end: its sales in the first and last few days, or its oldest and newest sale when it did not trade then. 0% means no change was seen: it sold at the same price, or on only one day.</p>`;
}

function _mkRenderChart(data) {
  const canvas = document.getElementById('market-chart');
  const empty = document.getElementById('market-chart-empty');
  if (!canvas) return;
  const series = Array.isArray(data.series) ? data.series : [];

  // Chart.js loads from a CDN. If it didn't, say so plainly instead of
  // leaving an empty rectangle that looks like missing data.
  if (!_chartReady(() => _mkRenderChart(data)) && !_chartFailed) return;
  if (typeof Chart === 'undefined') {
    canvas.classList.add('hidden');
    if (empty) { empty.textContent = 'Chart unavailable right now — the numbers above are unaffected.'; empty.classList.remove('hidden'); }
    return;
  }
  if (series.length < 2) {
    canvas.classList.add('hidden');
    if (empty) { empty.textContent = 'Not enough trading yet to draw a trend.'; empty.classList.remove('hidden'); }
    return;
  }
  canvas.classList.remove('hidden');
  if (empty) empty.classList.add('hidden');

  if (_mkChart) { _mkChart.destroy(); _mkChart = null; }
  const accent = '#5ece99';
  _mkChart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: series.map(p => _mkDateLabel(p.date)),
      datasets: [{
        label: 'Index',
        data: series.map(p => p.score),
        borderColor: accent,
        backgroundColor: 'rgba(94, 206, 153, 0.12)',
        borderWidth: 2,
        // Daily points on the longer periods: 90 dots would read as a bead
        // chain, so the dots shrink as they multiply and hover still finds one.
        // Every point is drawn the same way; how a thin day was filled is the
        // index's business, not something the chart presents to the reader.
        pointRadius: series.length > 60 ? 0 : series.length > 12 ? 1.5 : 3,
        pointBackgroundColor: accent,
        pointBorderColor: accent,
        pointBorderWidth: 1,
        pointHoverRadius: 6,
        tension: series.length > 12 ? 0.15 : 0.25,
        fill: true,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: { label: (ctx) => `Index ${ctx.parsed.y}` },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 6, color: '#8b949e', font: { size: 10 } } },
        y: {
          grid: { color: 'rgba(255,255,255,0.06)' },
          ticks: { color: '#8b949e', font: { size: 10 } },
          // Always keep 100 in frame — the whole chart is read relative to it.
          suggestedMin: Math.min(90, ...series.map(p => p.score)),
          suggestedMax: Math.max(110, ...series.map(p => p.score)),
        },
      },
    },
  });

  attachPointReadout(_mkChart, 'market-point', (i) => {
    const pt = series[i];
    if (!pt) return '';
    const vs = pt.score >= 100 ? 'above' : 'below';
    return `<span class="chart-readout-date">${_mkDateLabel(pt.date)}</span>`
      + `<span class="chart-readout-value">Index ${pt.score}</span>`
      + `<span class="chart-readout-note">${Math.abs(Math.round((pt.score - 100) * 10) / 10)}% ${vs} ${data.method === 'player-trend'
          ? `the first ${data.windowDays || 7} days of the period` : `its previous ${data.days} days`}</span>`;
  });
}

// ---- Market: player search ----
// Selecting a player re-scopes the same index to them. Nothing else about the
// page changes, which is the point — the layout you already read for the whole
// market is the layout you read for a player.
let _mkPlayer = null;
let _mkSuggestTimer = null;
let _mkSuggestSeq = 0;

function _mkRenderScope() {
  const el = document.getElementById('market-scope');
  const clear = document.getElementById('market-clear-player');
  if (clear) clear.classList.toggle('hidden', !_mkPlayer);
  if (!el) return;
  if (!_mkPlayer) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.innerHTML = `<span class="market-scope-label">Showing</span>`
    + `<strong class="market-scope-name">${escHtml(_mkPlayer)}</strong>`
    + `<button type="button" class="market-scope-back" onclick="clearMarketPlayer()">&larr; Whole market</button>`;
  el.classList.remove('hidden');
}

function clearMarketPlayer() {
  _mkPlayer = null;
  const input = document.getElementById('market-player-input');
  if (input) input.value = '';
  _mkHideSuggest();
  _mkRenderScope();
  loadMarketIndex();
}

function selectMarketPlayer(name) {
  _mkPlayer = name;
  const input = document.getElementById('market-player-input');
  if (input) input.value = name;
  _mkHideSuggest();
  _mkRenderScope();
  loadMarketIndex();
}

function _mkHideSuggest() {
  const box = document.getElementById('market-suggest');
  if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
}

// The roster of searchable players, fetched once and filtered here, so typing
// is instant instead of one round trip per pause. The server's own search is
// the fallback if the roster cannot be had.
let _mkRosterP = null;
let _mkRosterReady = false;
function _mkRoster() {
  if (!_mkRosterP) {
    _mkRosterP = fetch('/api/player-search?all=1').then(safeJson).catch(() => null).then(d => {
      const list = d && d.available && Array.isArray(d.players) && d.players.length ? d.players : null;
      if (!list) _mkRosterP = null; else _mkRosterReady = true;
      return list;
    });
  }
  return _mkRosterP;
}

// The same ranking the server uses: substring match, names that START with the
// query first, then by sales.
function _mkFilterRoster(roster, q) {
  const needle = q.toLowerCase();
  return roster.filter(p => p.player.toLowerCase().includes(needle))
    .sort((a, b) => {
      const ap = a.player.toLowerCase().startsWith(needle) ? 0 : 1;
      const bp = b.player.toLowerCase().startsWith(needle) ? 0 : 1;
      return ap !== bp ? ap - bp : b.sales - a.sales;
    })
    .slice(0, 12);
}

async function _mkFetchSuggest(q) {
  const box = document.getElementById('market-suggest');
  if (!box) return;
  // Sequence guard: a slow response for an earlier keystroke must not
  // overwrite the list for what's currently typed.
  const seq = ++_mkSuggestSeq;
  let players = null;
  const roster = await _mkRoster();
  if (roster) {
    players = _mkFilterRoster(roster, q);
  } else {
    try {
      const res = await fetch(`/api/player-search?q=${encodeURIComponent(q)}`);
      const data = await safeJson(res);
      players = (data && data.players) || [];
    } catch (_) { players = []; }
  }
  if (seq !== _mkSuggestSeq) return;

  if (!players.length) {
    box.innerHTML = `<div class="market-suggest-empty">No players match “${escHtml(q)}”.</div>`;
    box.classList.remove('hidden');
    return;
  }
  box.innerHTML = players.map(p =>
    `<button type="button" class="market-suggest-item" onclick="selectMarketPlayer(${JSON.stringify(p.player).replace(/"/g, '&quot;')})">`
    + `<span class="market-suggest-name">${escHtml(p.player)}</span>`
    + `<span class="market-suggest-count">${(p.sales || 0).toLocaleString('en-US')} sales</span>`
    + `</button>`).join('');
  box.classList.remove('hidden');
}

function _mkBindSearch() {
  const input = document.getElementById('market-player-input');
  if (!input || input.dataset.bound) return;
  input.dataset.bound = '1';

  input.addEventListener('input', () => {
    const q = input.value.trim();
    clearTimeout(_mkSuggestTimer);
    if (q.length < 2) { _mkHideSuggest(); return; }
    // No debounce once the roster is here: filtering it costs nothing.
    if (_mkRosterReady) _mkFetchSuggest(q);
    else _mkSuggestTimer = setTimeout(() => _mkFetchSuggest(q), 180);
  });

  input.addEventListener('focus', () => {
    const q = input.value.trim();
    if (q.length >= 2) _mkFetchSuggest(q);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { _mkHideSuggest(); input.blur(); }
    if (e.key === 'Enter') {
      // Enter takes the first suggestion rather than the raw text — the index
      // needs an exact player name, and a near-miss would read as "no sales"
      // when the player is right there in the list.
      const first = document.querySelector('.market-suggest-item');
      if (first) first.click();
    }
  });

  // Clicking away closes the list, but not when the click is a suggestion.
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.market-search')) _mkHideSuggest();
  });
}

// ---- Search top-tab subtabs ----
// Toggles between the main search panel (mainEl), the Grading Advisor,
// and the Card Scanner. All three are siblings in the DOM.
function switchSearchSub(sub) {
  const tabs = document.querySelectorAll('.page-subtab[data-search-sub]');
  tabs.forEach(t => t.classList.toggle('active', t.dataset.searchSub === sub));
  const scannerView = document.getElementById('scanner-view');
  if (sub === 'grading') {
    mainEl.classList.add('hidden');
    gradingView.classList.remove('hidden');
    if (scannerView) { scannerView.classList.add('hidden'); _stopCam('scanner-video'); }
  } else if (sub === 'scanner') {
    mainEl.classList.add('hidden');
    gradingView.classList.add('hidden');
    if (scannerView) { scannerView.classList.remove('hidden'); initScannerView(); }
  } else {
    gradingView.classList.add('hidden');
    if (scannerView) { scannerView.classList.add('hidden'); _stopCam('scanner-video'); }
    mainEl.classList.remove('hidden');
  }
}

// ---- Card Scanner ----
// Sends the card photo to eBay's visual search API, shows the top matching
// listings, then loads sold prices when the user picks the right one.
// Uses the existing Browse API OAuth token — zero extra cost.
let _scannerImageDataUrl = null;
let _scannerBackImageDataUrl = null;
let _scannerLastMedian = null;
let _scannerLastQuery = null;

// Foil/shiny fronts confuse eBay's visual search, so we capture at higher
// resolution than the old 800px to give it more detail to match against.
const SCANNER_IMG_DIM = 1400;
const SCANNER_IMG_QUALITY = 0.85;

function initScannerView() { _startCam('scanner-video', 'scanner-cam-fallback', 'scanner-capture-btn'); }

// ---- Shared camera helpers ----
let _camStreams = {};

async function _startCam(videoId, fallbackId, captureBtnId) {
  const video = document.getElementById(videoId);
  const fallback = document.getElementById(fallbackId);
  const captureBtn = captureBtnId && document.getElementById(captureBtnId);
  if (!video) return;
  if (_camStreams[videoId]) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1400 }, height: { ideal: 1400 } },
      audio: false,
    });
    _camStreams[videoId] = stream;
    video.srcObject = stream;
    video.classList.remove('hidden');
    if (fallback) fallback.classList.add('hidden');
    if (captureBtn) captureBtn.disabled = false;
  } catch {
    video.classList.add('hidden');
    if (fallback) fallback.classList.remove('hidden');
    if (captureBtn) captureBtn.disabled = true;
  }
}

function _stopCam(videoId) {
  const stream = _camStreams[videoId];
  if (stream) { stream.getTracks().forEach(t => t.stop()); delete _camStreams[videoId]; }
  const video = document.getElementById(videoId);
  if (video) video.srcObject = null;
}

function _captureFrame(videoId, maxDim, quality) {
  const video = document.getElementById(videoId);
  if (!video || !video.videoWidth) return null;
  const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
  const w = Math.round(video.videoWidth * scale);
  const h = Math.round(video.videoHeight * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(video, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', quality);
}

function captureScanner() {
  const dataUrl = _captureFrame('scanner-video', SCANNER_IMG_DIM, SCANNER_IMG_QUALITY);
  if (!dataUrl) { alert('Camera not ready. Try again or upload a photo.'); return; }
  _scannerImageDataUrl = dataUrl;
  _stopCam('scanner-video');
  document.getElementById('scanner-preview').src = dataUrl;
  document.querySelector('.cam-scanner-wrap:not(.cam-scanner-compact)')?.classList.add('hidden');
  document.getElementById('scanner-preview-wrap').classList.remove('hidden');
  document.getElementById('scanner-error').classList.add('hidden');
  document.getElementById('scanner-phase-matches').classList.add('hidden');
  document.getElementById('scanner-results').classList.add('hidden');
}

function captureScanFill() {
  const dataUrl = _captureFrame('scan-fill-video', 800, 0.85);
  if (!dataUrl) { alert('Camera not ready. Try again or upload a photo.'); return; }
  _scanFillImageDataUrl = dataUrl;
  _stopCam('scan-fill-video');
  document.getElementById('scan-fill-preview').src = dataUrl;
  document.querySelector('.cam-scanner-compact')?.classList.add('hidden');
  document.getElementById('scan-fill-preview-wrap').classList.remove('hidden');
  document.getElementById('scan-fill-error').classList.add('hidden');
  document.getElementById('scan-fill-phase-matches').classList.add('hidden');
  if (_scanFillAuto()) submitScanFill();
}

async function handleScannerFile(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { alert('Please select an image file.'); return; }
  if (file.size > 8 * 1024 * 1024) { alert('Image is too large (max 8MB).'); return; }
  try {
    _scannerImageDataUrl = await readImageFileAsDataUrl(file, SCANNER_IMG_DIM, SCANNER_IMG_QUALITY);
    _stopCam('scanner-video');
    document.getElementById('scanner-preview').src = _scannerImageDataUrl;
    document.querySelector('.cam-scanner-wrap:not(.cam-scanner-compact)')?.classList.add('hidden');
    document.getElementById('scanner-phase-upload').classList.remove('hidden');
    document.getElementById('scanner-preview-wrap').classList.remove('hidden');
    document.getElementById('scanner-error').classList.add('hidden');
    document.getElementById('scanner-phase-matches').classList.add('hidden');
    document.getElementById('scanner-results').classList.add('hidden');
  } catch (err) {
    alert('Could not load image: ' + (err.message || 'Unknown error'));
  }
}

// Optional back-of-card photo. The back is matte (no glare) and its title
// matches give us the base identity used to re-rank the front matches.
async function handleScannerBackFile(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { alert('Please select an image file.'); return; }
  if (file.size > 8 * 1024 * 1024) { alert('Image is too large (max 8MB).'); return; }
  try {
    _scannerBackImageDataUrl = await readImageFileAsDataUrl(file, SCANNER_IMG_DIM, SCANNER_IMG_QUALITY);
    const prev = document.getElementById('scanner-back-preview');
    if (prev) prev.src = _scannerBackImageDataUrl;
    document.getElementById('scanner-back-preview-wrap').classList.remove('hidden');
    document.getElementById('scanner-back-add-label').classList.add('hidden');
  } catch (err) {
    alert('Could not load image: ' + (err.message || 'Unknown error'));
  }
}

function clearScannerBackImage() {
  _scannerBackImageDataUrl = null;
  const input = document.getElementById('scanner-back-file-input');
  if (input) input.value = '';
  document.getElementById('scanner-back-preview-wrap').classList.add('hidden');
  document.getElementById('scanner-back-add-label').classList.remove('hidden');
}

function clearScannerImage() {
  _scannerImageDataUrl = null;
  _scannerLastMedian = null;
  _scannerLastQuery = null;
  document.getElementById('scanner-file-input').value = '';
  document.getElementById('scanner-phase-upload').classList.remove('hidden');
  document.getElementById('scanner-preview-wrap').classList.add('hidden');
  document.getElementById('scanner-matching').classList.add('hidden');
  document.getElementById('scanner-error').classList.add('hidden');
  document.getElementById('scanner-phase-matches').classList.add('hidden');
  document.getElementById('scanner-results').classList.add('hidden');
  clearScannerBackImage();
  const collBtnWrap = document.getElementById('scanner-collection-btn-wrap');
  if (collBtnWrap) collBtnWrap.classList.add('hidden');
  const camWrap = document.querySelector('.cam-scanner-wrap:not(.cam-scanner-compact)');
  if (camWrap) { camWrap.classList.remove('hidden'); _startCam('scanner-video', 'scanner-cam-fallback', 'scanner-capture-btn'); }
}

function showScannerMatches() {
  document.getElementById('scanner-results').classList.add('hidden');
  document.getElementById('scanner-phase-matches').classList.remove('hidden');
}

async function submitCardScan() {
  if (!_scannerImageDataUrl) { alert('Please select a card photo first.'); return; }

  const matchBtn = document.getElementById('scanner-match-btn');
  const spinner = document.getElementById('scanner-matching');
  const errEl = document.getElementById('scanner-error');

  document.getElementById('scanner-phase-upload').classList.add('hidden');
  spinner.classList.remove('hidden');
  errEl.classList.add('hidden');
  document.getElementById('scanner-phase-matches').classList.add('hidden');
  document.getElementById('scanner-results').classList.add('hidden');
  if (matchBtn) matchBtn.disabled = true;

  try {
    const res = await fetch('/api/scan-card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageData: _scannerImageDataUrl,
        backImageData: _scannerBackImageDataUrl || undefined,
      }),
    });
    const data = await res.json();
    spinner.classList.add('hidden');
    if (matchBtn) matchBtn.disabled = false;

    if (!res.ok) {
      errEl.textContent = data.error || 'Image search failed. Try a clearer photo.';
      errEl.classList.remove('hidden');
      document.getElementById('scanner-phase-upload').classList.remove('hidden');
      return;
    }

    if (!data.matches || !data.matches.length) {
      errEl.textContent = 'No matching cards found. Try a clearer, straight-on photo with good lighting.';
      errEl.classList.remove('hidden');
      document.getElementById('scanner-phase-upload').classList.remove('hidden');
      return;
    }

    // If a back photo was sent, use the back's title matches to re-rank the
    // front matches so the correct card/parallel surfaces first.
    const reconciled = _reconcileMatchesWithBack(data.matches, data.backMatches || []);
    _renderScannerMatches(reconciled.matches, reconciled.identity);
    // Auto-select the best match — prefer one that agrees with the back photo.
    const bestIdx = reconciled.matches.findIndex(m => m._agrees);
    selectScannerMatch(bestIdx >= 0 ? bestIdx : 0, reconciled.matches);
  } catch (err) {
    spinner.classList.add('hidden');
    if (matchBtn) matchBtn.disabled = false;
    document.getElementById('scanner-phase-upload').classList.remove('hidden');
    errEl.textContent = 'Network error. Please try again.';
    errEl.classList.remove('hidden');
  }
}

function _broadenCardTitle(title) {
  return title
    .replace(/\b(PSA|BGS|SGC|CGC|HGA|CSG)\s*\d+(?:\.\d+)?\b/gi, '') // grades
    .replace(/#[\w-]+/g, '')           // card numbers (#269, #BU-4)
    .replace(/\/\d{1,4}\b/g, '')       // print runs (/25, /99)
    .replace(/\b(NM|MT|NM-MT|EX|VG|GD|PR|PO)\b/gi, '') // condition
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

// Key terms that decide which sold comps a scanned listing pulls — the set,
// the parallel/color, print run, grade and card type. Surfaced as labeled
// chips on each match tile so the user can confirm e.g. "Red Ice" instead of
// accidentally picking a plain "Ice" listing.
const SCAN_KEY_SETS = ['national treasures', 'prizm', 'optic', 'select', 'mosaic', 'donruss',
  'contenders', 'chronicles', 'phoenix', 'certified', 'absolute', 'spectra', 'origins',
  'illusions', 'prestige', 'luminance', 'immaculate', 'flawless', 'obsidian', 'playbook',
  'zenith', 'score', 'bowman', 'chrome', 'sage', 'leaf', 'revolution', 'hoops', 'playoff'];
const SCAN_KEY_PARALLEL_PHRASES = ['cracked ice', 'red ice', 'blue ice', 'fast break', 'tie-dye', 'snake skin'];
const SCAN_KEY_PARALLEL_WORDS = new Set(['silver', 'gold', 'blue', 'green', 'red', 'purple', 'orange',
  'pink', 'black', 'white', 'aqua', 'teal', 'emerald', 'ruby', 'sapphire', 'copper', 'bronze',
  'yellow', 'neon', 'camo', 'holo', 'hyper', 'mojo', 'cosmic', 'disco', 'lava', 'ice', 'shimmer',
  'wave', 'tiger', 'snakeskin', 'galaxy', 'choice', 'pulsar', 'sparkle', 'prizmatic', 'laser',
  'lazer', 'scope', 'reactive', 'velocity', 'genesis', 'flash', 'rainbow', 'concourse', 'pandora',
  'refractor', 'atomic', 'dragon', 'butterfly', 'seismic', 'fractor']);

const _titleCase = s => s.replace(/\b\w/g, c => c.toUpperCase());

function _scanKeyTerms(title) {
  const t = String(title || '');
  const lower = t.toLowerCase();
  const out = [];
  const seen = new Set();
  const add = v => { const k = (v || '').toLowerCase(); if (v && !seen.has(k)) { seen.add(k); out.push(v); } };

  // Set / product
  const set = SCAN_KEY_SETS.find(s => new RegExp(`\\b${s}\\b`).test(lower));
  if (set) add(_titleCase(set));

  // Multi-word parallels first (so "Red Ice" stays one chip). Strip each
  // matched phrase from the scratch text so its words aren't re-merged into a
  // stray chip (e.g. "Cracked Ice Concourse" -> "Cracked Ice" + "Concourse").
  let remaining = t;
  for (const p of SCAN_KEY_PARALLEL_PHRASES) {
    if (lower.includes(p)) { add(_titleCase(p)); remaining = remaining.replace(new RegExp(p, 'ig'), ' '); }
  }

  // Single-word parallels, merging consecutive hits in title order
  let run = [];
  const flush = () => { if (run.length) { add(run.join(' ')); run = []; } };
  for (const w of remaining.split(/\s+/)) {
    const clean = w.replace(/[^a-zA-Z-]/g, '');
    if (clean && SCAN_KEY_PARALLEL_WORDS.has(clean.toLowerCase())) run.push(_titleCase(clean));
    else flush();
  }
  flush();

  const pr = parsePrintRun(t); if (pr) add('/' + pr);
  const g = detectGrade(t); if (g && g !== 'Raw / Ungraded') add(g);
  if (/\b(rookie|rc)\b/i.test(t)) add('RC');
  if (/\bauto(graph)?\b/i.test(t)) add('Auto');
  if (/\b(patch|rpa|relic|jersey|memorabilia)\b/i.test(t)) add('Patch');
  return out;
}

function _keyTermsHtml(title) {
  const player = _extractPlayer(title);
  const year = (String(title).match(/\b(19|20)\d{2}\b/) || [])[0] || '';
  const rest = _scanKeyTerms(title);
  const chips = [];
  if (player) chips.push({ text: player, cls: 'scanner-key-chip-player' });
  if (year) chips.push({ text: year, cls: '' });
  rest.forEach(t => chips.push({ text: t, cls: '' }));
  if (!chips.length) return '';
  return `<div class="scanner-key-terms"><span class="scanner-key-label">Key terms</span>${chips.map(c => `<span class="scanner-key-chip ${c.cls}">${escHtml(c.text)}</span>`).join('')}</div>`;
}

// Build the comps search from a listing's key terms (year + player + set +
// parallel + numbering + grade) instead of the noisy full title — and keep the
// print run so comps stay matched to the right numbering.
const _SCAN_STOP = new Set([
  'panini', 'topps', 'leaf', 'sage', 'bowman', 'chrome', 'fanatics',
  'rookie', 'rc', 'auto', 'autograph', 'patch', 'rpa', 'relic', 'jersey', 'memorabilia',
  'base', 'insert', 'parallel', 'mint', 'gem', 'rare', 'hot', 'fire', 'sharp', 'centered',
  'invest', 'investment', 'psa', 'bgs', 'sgc', 'cgc', 'card', 'cards', 'nfl', 'football',
  'the', 'sp', 'ssp', 'numbered', 'of', 'to', 'rated', 'and',
  ...SCAN_KEY_SETS.join(' ').split(/\s+/),
  ...SCAN_KEY_PARALLEL_WORDS,
  ...SCAN_KEY_PARALLEL_PHRASES.join(' ').split(/\s+/),
]);

// Pull the player name — the first run of capitalized, non-stopword tokens
// once years, card numbers, print runs and grades are stripped out.
function _extractPlayer(title) {
  const s = String(title || '')
    .replace(/\b(19|20)\d{2}\b/g, ' ')
    .replace(/#[\w-]+/g, ' ')
    .replace(/\/\d{1,4}\b/g, ' ')
    .replace(/\b(PSA|BGS|SGC|CGC|HGA|CSG)\s*\d+(?:\.\d+)?\b/gi, ' ');
  const name = [];
  for (const w of s.split(/\s+/)) {
    const clean = w.replace(/[^a-zA-Z'.-]/g, '').replace(/\.$/, '');
    if (!clean) continue;
    if (_SCAN_STOP.has(clean.toLowerCase())) { if (name.length) break; else continue; }
    if (/^[A-Z]/.test(clean) && clean.length > 1) { name.push(clean); if (name.length >= 3) break; }
    else if (name.length) break;
  }
  return name.join(' ');
}

function _scanSearchQuery(title) {
  const year = (String(title).match(/\b(19|20)\d{2}\b/) || [])[0] || '';
  const player = _extractPlayer(title);
  const terms = _scanKeyTerms(title); // set, parallel(s), /printrun, grade, RC, Auto, Patch
  const q = [year, player, ...terms].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  // Fall back to a print-run-preserving broaden if we couldn't pull a player.
  if (!player || q.split(' ').length < 3) {
    return String(title)
      .replace(/\b(PSA|BGS|SGC|CGC|HGA|CSG)\s*\d+(?:\.\d+)?\b/gi, '')
      .replace(/#[\w-]+/g, '')
      .replace(/\b(NM|MT|NM-MT|EX|VG|GD|PR|PO)\b/gi, '')
      .replace(/\s+/g, ' ').trim().slice(0, 80);
  }
  return q;
}

// Helper: tally values and return the most common (consensus) one.
function _topTally(tally) {
  let best = '', bestN = 0;
  for (const [k, n] of Object.entries(tally)) { if (n > bestN) { best = k; bestN = n; } }
  return bestN > 0 ? { value: best, count: bestN } : null;
}

// Derive a consensus card identity (player surname, year, set, card number)
// from a list of eBay listing titles — used on the glare-free back matches.
function _identityFromTitles(titles) {
  const players = {}, years = {}, sets = {}, numbers = {};
  const bump = (o, k) => { if (k) o[k] = (o[k] || 0) + 1; };
  for (const t of (titles || [])) {
    const lower = String(t).toLowerCase();
    const p = _extractPlayer(t);
    if (p) bump(players, p.toLowerCase().split(' ').pop());
    bump(years, (String(t).match(/\b(19|20)\d{2}\b/) || [])[0]);
    bump(sets, SCAN_KEY_SETS.find(s => new RegExp(`\\b${s}\\b`).test(lower)));
    const num = (String(t).match(/#([\w-]+)/) || [])[1];
    bump(numbers, num ? num.toLowerCase() : '');
  }
  return {
    player: _topTally(players),
    year: _topTally(years),
    set: _topTally(sets),
    number: _topTally(numbers),
  };
}

// Score a front-match title against the back's consensus identity. Card number
// and player are the strongest identity signals.
function _scoreAgainstIdentity(title, id) {
  const orig = String(title || '');
  const lower = orig.toLowerCase();
  let score = 0;
  if (id.player && lower.includes(id.player.value)) score += 2;
  if (id.year && lower.includes(id.year.value)) score += 1;
  if (id.set && new RegExp(`\\b${id.set.value}\\b`).test(lower)) score += 1;
  if (id.number && new RegExp(`#${id.number.value}\\b`, 'i').test(orig)) score += 3;
  return score;
}

// Re-rank front matches using the back photo's identity. Front matches that
// contradict a confident player consensus are dropped (never to empty). Returns
// { matches, identity } where identity is null when there's nothing usable.
function _reconcileMatchesWithBack(frontMatches, backMatches) {
  if (!backMatches || backMatches.length === 0) return { matches: frontMatches, identity: null };
  const id = _identityFromTitles(backMatches.map(m => m.title));
  const hasSignal = id.player || id.number;
  if (!hasSignal) return { matches: frontMatches, identity: null };

  const scored = frontMatches.map((m, i) => ({
    m, i, score: _scoreAgainstIdentity(m.title, id),
  }));

  // Drop matches that clearly contradict a confident player consensus
  // (seen on 2+ back titles), but only if agreeing matches remain.
  let pool = scored;
  if (id.player && id.player.count >= 2) {
    const agree = scored.filter(s => s.m.title.toLowerCase().includes(id.player.value));
    if (agree.length > 0) pool = agree;
  }

  // Stable sort by score (keep eBay's original order as the tiebreak).
  pool.sort((a, b) => (b.score - a.score) || (a.i - b.i));
  const topScore = pool.length ? pool[0].score : 0;
  const matches = pool.map(s => ({ ...s.m, _agrees: s.score > 0 && s.score === topScore }));
  return { matches, identity: id };
}

function _identityLabel(id) {
  if (!id) return '';
  const parts = [
    id.year && id.year.value,
    id.player && _titleCase(id.player.value),
    id.set && _titleCase(id.set.value),
    id.number && `#${id.number.value.toUpperCase()}`,
  ].filter(Boolean);
  return parts.join(' ');
}

function _renderScannerMatches(matches, backIdentity) {
  const grid = document.getElementById('scanner-matches-grid');
  const note = document.getElementById('scanner-back-note');
  if (note) {
    const label = _identityLabel(backIdentity);
    if (label) {
      note.innerHTML = `&#10003; Card back read as <strong>${escHtml(label)}</strong> — best matches moved to the top.`;
      note.classList.remove('hidden');
    } else {
      note.classList.add('hidden');
    }
  }
  grid.innerHTML = matches.map((m, i) => `
    <div class="scanner-match-card${m._agrees ? ' scanner-match-agrees' : ''}" data-title="${escHtml(m.title)}">
      <div class="scanner-match-card-accent"></div>
      ${m._agrees ? '<span class="scanner-match-badge">&#10003; Matches back</span>' : ''}
      ${m.imageUrl
        ? `<img class="scanner-match-card-img" src="${escHtml(m.imageUrl)}" alt="" loading="lazy" />`
        : '<div class="scanner-match-card-noimg">&#127944;</div>'}
      <div class="scanner-match-card-body">
        <p class="scanner-match-card-title" title="${escHtml(m.title)}">${escHtml(m.title)}</p>
        ${_keyTermsHtml(m.title)}
        <button class="scanner-match-card-btn" onclick="selectScannerMatch(${i})">Use This Listing</button>
      </div>
    </div>
  `).join('');
}

async function selectScannerMatch(index, matchesArr) {
  const cards = document.querySelectorAll('.scanner-match-card');
  const card = cards[index];
  if (!card) return;
  const rawTitle = card.dataset.title || '';
  const broadQuery = _scanSearchQuery(rawTitle);

  cards.forEach(c => c.classList.remove('selected'));
  card.classList.add('selected');

  document.getElementById('scanner-phase-matches').classList.add('hidden');

  const resultsEl = document.getElementById('scanner-results');
  const errEl = document.getElementById('scanner-error');
  errEl.classList.add('hidden');
  resultsEl.classList.remove('hidden');

  _scannerLastQuery = broadQuery;
  _scannerLastMedian = null;

  const matchData = matchesArr && matchesArr[index];
  _renderIdentityCard(rawTitle, matchData, broadQuery);
}

function _renderIdentityCard(rawTitle, matchData, broadQuery) {
  const el = document.getElementById('scanner-id-card');
  const player = _extractPlayer(rawTitle);
  const year = (String(rawTitle).match(/\b(19|20)\d{2}\b/) || [])[0] || '';
  const terms = _scanKeyTerms(rawTitle);
  const imgHtml = matchData && matchData.imageUrl
    ? `<img class="id-card-img" src="${escHtml(matchData.imageUrl)}" alt="" />`
    : '';

  const rows = [];
  if (player) rows.push({ label: 'Player', value: player });
  if (year) rows.push({ label: 'Year', value: year });
  const setTerm = terms.find(t => SCAN_KEY_SETS.some(s => t.toLowerCase() === s));
  if (setTerm) rows.push({ label: 'Set', value: setTerm });
  const parallelTerms = terms.filter(t => {
    const tl = t.toLowerCase();
    return tl !== (setTerm || '').toLowerCase() && !/^\//.test(t) && !/^(psa|bgs|sgc|cgc|hga|csg)\b/i.test(t)
      && !['rc', 'auto', 'patch'].includes(tl);
  });
  if (parallelTerms.length) rows.push({ label: 'Parallel', value: parallelTerms.join(' ') });
  const pr = parsePrintRun(rawTitle); if (pr) rows.push({ label: 'Print Run', value: '/' + pr });
  const g = detectGrade(rawTitle); if (g && g !== 'Raw / Ungraded') rows.push({ label: 'Grade', value: g });
  if (/\b(rookie|rc)\b/i.test(rawTitle)) rows.push({ label: 'Type', value: 'Rookie Card' });
  if (/\bauto(graph)?\b/i.test(rawTitle)) rows.push({ label: 'Features', value: 'Autograph' });
  if (/\b(patch|rpa|relic|jersey|memorabilia)\b/i.test(rawTitle)) rows.push({ label: 'Memorabilia', value: 'Patch / Relic' });

  const cardNum = (String(rawTitle).match(/#([\w-]+)/) || [])[1];
  if (cardNum) rows.push({ label: 'Card #', value: '#' + cardNum });

  el.innerHTML = `
    <div class="id-card">
      ${imgHtml ? `<div class="id-card-img-wrap">${imgHtml}</div>` : ''}
      <div class="id-card-details">
        <h3 class="id-card-name">${escHtml(player || rawTitle)}</h3>
        <div class="id-card-rows">
          ${rows.map(r => `<div class="id-card-row"><span class="id-card-label">${escHtml(r.label)}</span><span class="id-card-value">${escHtml(r.value)}</span></div>`).join('')}
        </div>
        <p class="id-card-full-title" title="${escHtml(rawTitle)}">${escHtml(rawTitle)}</p>
      </div>
    </div>`;
}

function searchFromIdentifiedCard() {
  const q = _scannerLastQuery;
  if (!q) return;
  switchView('search');
  const input = document.getElementById('search-input');
  if (input) { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); }
  performSearch(q);
}

function _renderScannerSoldResults(query, items) {
  _scannerLastQuery = query;
  // Stats bar — same HTML structure as the main search renderStatsBar()
  const pEl = document.getElementById('scanner-price-summary');
  const collBtnWrap = document.getElementById('scanner-collection-btn-wrap');
  if (items.length) {
    const prices = items.map(r => parseFloat(r.price)).filter(p => p > 0);
    const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
    const sorted = [...prices].sort((a, b) => a - b);
    _scannerLastMedian = sorted.length % 2 === 0
      ? (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
      : sorted[Math.floor(sorted.length / 2)];
    pEl.innerHTML = `
      <div class="stats-bar">
        <div class="stat-item"><span class="stat-label">Results</span><span class="stat-value">${items.length}</span></div>
        <div class="stat-item"><span class="stat-label">Avg Sale</span><span class="stat-value">${roundMoney(avg)}</span></div>
        <div class="stat-item"><span class="stat-label">Median</span><span class="stat-value">$${_scannerLastMedian.toFixed(2)}</span></div>
        <div class="stat-item"><span class="stat-label">Low</span><span class="stat-value">$${Math.min(...prices).toFixed(2)}</span></div>
        <div class="stat-item"><span class="stat-label">High</span><span class="stat-value">$${Math.max(...prices).toFixed(2)}</span></div>
      </div>` + _bcwScanCalloutHtml();
    if (collBtnWrap) collBtnWrap.classList.remove('hidden');
  } else {
    _scannerLastMedian = null;
    pEl.innerHTML = '';
    if (collBtnWrap) collBtnWrap.classList.add('hidden');
  }

  // Results cards — reuse buildCard() exactly like the main sold search
  const salesEl = document.getElementById('scanner-sales-list');
  if (items.length) {
    const savedMode = currentMode;
    currentMode = 'sold';
    items.forEach((item, i) => {
      const card = buildCard(item);
      card.style.animationDelay = _cardDelay(i);
      salesEl.appendChild(card);
    });
    currentMode = savedMode;
  } else {
    const ebayUrl = `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(query)}&LH_Sold=1&LH_Complete=1`;
    salesEl.innerHTML = `<p style="color:var(--text-muted);font-size:0.9rem">No recent sold listings found. <a href="${escHtml(epnUrl(ebayUrl))}" target="_blank" rel="noopener">Search on eBay &rarr;</a></p>`;
  }
}

// Sold value (median of recent sold listings) captured from the last
// scanner result, carried into handleAddCard so it can be stored on the
// card as a distinct "Sold Value" alongside Paid and Mkt Value.
let _pendingScannedSoldValue = null;

// ---- Match a scanned card to a checklist entry (for accuracy) ----
let _checklistMatches = [];
let _checklistMatchMeta = { soldValue: null, query: '' };

function _normName(s) {
  return String(s || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
}
function _playerMatches(checklistPlayer, target) {
  const a = _normName(checklistPlayer), b = _normName(target);
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const at = a.split(' '), bt = b.split(' ');
  const al = at[at.length - 1], bl = bt[bt.length - 1];
  return bl.length > 2 && al === bl && at[0][0] === bt[0][0];
}
function _bestParallelIndex(parallels, extracted) {
  if (!parallels || !parallels.length || !extracted || !extracted.length) return -1;
  for (const ex of extracted) {
    const exl = ex.toLowerCase();
    const i = parallels.findIndex(p => p.name && p.name.toLowerCase().includes(exl));
    if (i >= 0) return i;
  }
  return -1;
}

// Search the static checklist data for cards matching a scanned listing.
async function matchChecklistFromQuery(rawQuery) {
  const player = _extractPlayer(rawQuery);
  const year = (String(rawQuery).match(/\b(19|20)\d{2}\b/) || [])[0] || '';
  const lower = String(rawQuery).toLowerCase();
  const setTerms = SCAN_KEY_SETS.filter(s => new RegExp(`\\b${s}\\b`).test(lower));
  const skip = new Set(['rc', 'auto', 'patch']);
  const parallels = _scanKeyTerms(rawQuery).filter(t => {
    const tl = t.toLowerCase();
    return !/^\//.test(t) && !/^(psa|bgs|sgc|cgc|hga|csg)\b/i.test(t) && !skip.has(tl) && !SCAN_KEY_SETS.includes(tl);
  });
  if (!player) return { player: '', year, parallels, cards: [] };

  let index;
  try { index = await fetchChecklistsList(); } catch { return { player, year, parallels, cards: [] }; }
  const products = (index.products || [])
    .map(p => {
      const hay = `${p.id} ${p.name} ${p.brand}`.toLowerCase();
      return { p, score: setTerms.reduce((s, t) => s + (hay.includes(t) ? 1 : 0), 0) };
    })
    .filter(x => (year ? String(x.p.year) === String(year) : true) && (setTerms.length ? x.score > 0 : true))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(x => x.p);

  const cards = [];
  const seen = new Set();
  for (const prod of products) {
    let data;
    try { data = await fetchChecklistProduct(prod.id); } catch { continue; }
    for (const set of data.sets || []) {
      for (const card of set.cards || []) {
        if (!_playerMatches(card.player, player)) continue;
        const key = `${data.id}|${set.name}|${card.number}|${card.player}`;
        if (seen.has(key)) continue;
        seen.add(key);
        cards.push({
          year: data.year, brand: data.brand, setName: set.name, category: set.category || 'base',
          number: card.number || '', player: card.player, team: card.team || '', parallels: set.parallels || [],
        });
        if (cards.length >= 60) break;
      }
      if (cards.length >= 60) break;
    }
    if (cards.length >= 60) break;
  }
  cards.sort((a, b) => (a.category === 'base' ? 0 : 1) - (b.category === 'base' ? 0 : 1));
  return { player, year, parallels, cards: cards.slice(0, 20) };
}

// Photo add → match to checklist for accuracy, with a manual fallback.
async function addScannerCardToCollection() {
  const q = _scannerLastQuery || '';
  _checklistMatchMeta = { soldValue: _scannerLastMedian != null ? _scannerLastMedian : null, query: q };
  document.getElementById('checklist-match-modal').classList.remove('hidden');
  const body = document.getElementById('checklist-match-body');
  body.innerHTML = '<div class="pp-loading"><div class="spinner"></div> Matching to the official checklist…</div>';
  let res;
  try { res = await matchChecklistFromQuery(q); } catch { res = { cards: [] }; }
  _checklistMatches = res.cards || [];
  renderChecklistMatchModal(res);
}

function renderChecklistMatchModal(res) {
  const body = document.getElementById('checklist-match-body');
  if (!body) return;
  if (!_checklistMatches.length) {
    body.innerHTML = `
      <p class="clm-none">No checklist match found${res && res.player ? ` for <strong>${escHtml(res.player)}</strong>` : ''}. You can still add it as a manual card.</p>
      <button class="pp-btn" onclick="addScannerCardManual()">Add manually instead</button>`;
    return;
  }
  const extracted = (res && res.parallels) || [];
  const rows = _checklistMatches.map((c, i) => _checklistCardRowHtml(c, i, extracted, 'addMatchedChecklistCard')).join('');
  body.innerHTML = `
    <div class="clm-matched-label">Matched <strong>${escHtml(res.player)}</strong> &middot; pick the exact card &amp; parallel</div>
    <div class="clm-list">${rows}</div>
    <button class="clm-manual-link" onclick="addScannerCardManual()">None of these — add manually</button>`;
}

// Shared candidate-card row (used by photo match + checklist search add).
function _checklistCardRowHtml(c, i, extractedParallels, addFn) {
  const best = _bestParallelIndex(c.parallels, extractedParallels || []);
  const opts = [`<option value="-1" ${best < 0 ? 'selected' : ''}>Base</option>`]
    .concat((c.parallels || []).map((p, j) =>
      `<option value="${j}" ${best === j ? 'selected' : ''}>${escHtml(p.name)}${p.printRun ? ` /${p.printRun}` : ''}</option>`));
  return `<div class="clm-row">
    <div class="clm-row-main">
      <span class="clm-row-title">${c.year} ${escHtml(c.brand)} &middot; ${escHtml(c.setName)} &middot; #${escHtml(String(c.number))}</span>
      <span class="clm-row-player">${escHtml(c.player)}${c.team ? ' &middot; ' + escHtml(c.team) : ''}</span>
    </div>
    <select id="clm-par-${i}" class="clm-select">${opts.join('')}</select>
    <button class="clm-add-btn" onclick="${addFn}(${i})">Add</button>
  </div>`;
}

// Add the candidate card at index i to the collection (shared core).
function _addChecklistCardByIndex(i) {
  const c = _checklistMatches[i];
  if (!c) return false;
  const sel = document.getElementById(`clm-par-${i}`);
  let parallelName = '', printRun = '';
  const j = sel ? parseInt(sel.value, 10) : -1;
  if (j >= 0 && c.parallels[j]) { parallelName = c.parallels[j].name; printRun = c.parallels[j].printRun || ''; }
  const ok = addToCollectionFromChecklist(c.player, c.year, c.brand, c.setName, parallelName, printRun || '', c.number, c.team, c.category);
  if (!ok) return false;
  if (_checklistMatchMeta.soldValue != null) {
    const coll = getCollection();
    const last = coll[coll.length - 1];
    if (last) { last.soldValue = _checklistMatchMeta.soldValue; saveCollection(coll); }
  }
  renderPortfolio();
  return true;
}

function addMatchedChecklistCard(i) {
  if (!_addChecklistCardByIndex(i)) return;
  closeChecklistMatchModal();
  showPortfolioToast('Added — matched to checklist for accuracy.');
}

function closeChecklistMatchModal() {
  document.getElementById('checklist-match-modal').classList.add('hidden');
}

// Add a card to the collection by photo — scan → checklist match → add.
function addPhotoToCollection() {
  openScanFillModal(null, false, 'collection');
}

// ---- Add from Checklist — uses the standard checklist picker (same product
// → set → card → parallel flow as everywhere else) for a consistent UX. ----
function openChecklistAddModal() {
  openChecklistPicker({
    subtitle: 'Pick a card to add to your collection — its value pulls automatically.',
    onPick: ctx => {
      if (!ctx) return;
      const ok = addToCollectionFromChecklist(
        ctx.player, ctx.year, ctx.brand, ctx.setName,
        ctx.parallel || '', ctx.printRun || '', ctx.cardNumber || '', '', ctx.setCategory || 'base'
      );
      if (ok) { renderPortfolio(); showPortfolioToast('Added to collection — matched to checklist.'); }
    },
  });
}

// Fallback: the original behavior — prefill the manual Add Card modal.
function addScannerCardManual() {
  closeChecklistMatchModal();
  _pendingScannedSoldValue = _checklistMatchMeta.soldValue;
  document.getElementById('add-card-name').value = _checklistMatchMeta.query || _scannerLastQuery || '';
  document.getElementById('add-card-price').value = '';
  document.getElementById('add-card-condition').value = '';
  document.getElementById('add-card-notes').value = '';
  showAddCardModal();
}

// ---- Scan-to-Fill Modal (shared camera scan for any search input) ----
let _scanFillTargetId = null;
let _scanFillIsTextarea = false;
let _scanFillImageDataUrl = null;
let _scanFillMode = 'fill'; // 'fill' = fill an input, 'collection' = add to My Cards
let _scanFillLastMatches = null;

// A photo into a single search box searches straight away (owner, Oct 2026):
// the best match is picked and its sold results load, with the other matches
// a tap away. Bulk lines and My Cards adds keep the picker, where a wrong
// pick is a wrong card added rather than a search to redo.
function _scanFillAuto() { return _scanFillMode === 'fill' && !_scanFillIsTextarea; }

// The match the others agree with most: each title scored against the
// consensus player, year, set and card number of all of them, eBay's order
// breaking ties. One odd listing ranked first by looks does not win alone.
function _bestScanMatchIndex(matches) {
  const list = matches || [];
  if (list.length < 2) return 0;
  const id = _identityFromTitles(list.map(m => m.title));
  let best = 0, bestScore = -1;
  list.forEach((m, i) => {
    const sc = _scoreAgainstIdentity(m.title, id);
    if (sc > bestScore) { best = i; bestScore = sc; }
  });
  return best;
}

// The line above the results saying what the photo was searched as, with the
// way back to the other matches.
function _showScanSearchNote(query) {
  const el = document.getElementById('scan-search-note');
  if (!el) return;
  const others = (_scanFillLastMatches || []).length > 1;
  el.innerHTML = `&#128247; Searched from your photo: <strong>${escHtml(query)}</strong>`
    + (others ? ` <button type="button" class="scan-search-note-btn" onclick="reopenScanMatches()">Not this card?</button>` : '');
  el.classList.remove('hidden');
}
function _hideScanSearchNote() { document.getElementById('scan-search-note')?.classList.add('hidden'); }

function reopenScanMatches() {
  if (!(_scanFillLastMatches || []).length) return;
  _scanFillTargetId = 'search-input';
  _scanFillIsTextarea = false;
  _scanFillMode = 'fill';
  document.getElementById('scan-fill-phase-upload').classList.add('hidden');
  document.getElementById('scan-fill-matching').classList.add('hidden');
  document.getElementById('scan-fill-error').classList.add('hidden');
  _renderScanFillMatches(_scanFillLastMatches);
  document.getElementById('scan-fill-modal').classList.remove('hidden');
}

function openScanFillModal(targetId, isTextarea, mode) {
  _scanFillTargetId = targetId;
  _scanFillIsTextarea = !!isTextarea;
  _scanFillMode = mode || 'fill';
  _scanFillImageDataUrl = null;
  document.getElementById('scan-fill-file-input').value = '';
  document.getElementById('scan-fill-preview-wrap').classList.add('hidden');
  document.getElementById('scan-fill-matching').classList.add('hidden');
  document.getElementById('scan-fill-error').classList.add('hidden');
  document.getElementById('scan-fill-phase-matches').classList.add('hidden');
  document.getElementById('scan-fill-phase-upload').classList.remove('hidden');
  const camWrap = document.querySelector('.cam-scanner-compact');
  if (camWrap) camWrap.classList.remove('hidden');
  document.getElementById('scan-fill-modal').classList.remove('hidden');
  _startCam('scan-fill-video', 'scan-fill-cam-fallback');
}

function closeScanFillModal() {
  document.getElementById('scan-fill-modal').classList.add('hidden');
  _stopCam('scan-fill-video');
  _scanFillImageDataUrl = null;
  _scanFillTargetId = null;
}

function resetScanFill() {
  _scanFillImageDataUrl = null;
  document.getElementById('scan-fill-file-input').value = '';
  document.getElementById('scan-fill-preview-wrap').classList.add('hidden');
  document.getElementById('scan-fill-matching').classList.add('hidden');
  document.getElementById('scan-fill-error').classList.add('hidden');
  document.getElementById('scan-fill-phase-matches').classList.add('hidden');
  document.getElementById('scan-fill-phase-upload').classList.remove('hidden');
  const camWrap = document.querySelector('.cam-scanner-compact');
  if (camWrap) { camWrap.classList.remove('hidden'); _startCam('scan-fill-video', 'scan-fill-cam-fallback'); }
}

async function handleScanFillFile(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { alert('Please select an image file.'); return; }
  if (file.size > 8 * 1024 * 1024) { alert('Image is too large (max 8MB).'); return; }
  try {
    _scanFillImageDataUrl = await readImageFileAsDataUrl(file, 800, 0.85);
    _stopCam('scan-fill-video');
    document.getElementById('scan-fill-preview').src = _scanFillImageDataUrl;
    document.querySelector('.cam-scanner-compact')?.classList.add('hidden');
    document.getElementById('scan-fill-preview-wrap').classList.remove('hidden');
    document.getElementById('scan-fill-error').classList.add('hidden');
    document.getElementById('scan-fill-phase-matches').classList.add('hidden');
  } catch (err) {
    alert('Could not load image: ' + (err.message || 'Unknown error'));
    return;
  }
  if (_scanFillAuto()) submitScanFill();
}

async function submitScanFill() {
  if (!_scanFillImageDataUrl) { alert('Please select a card photo first.'); return; }
  const spinner = document.getElementById('scan-fill-matching');
  const errEl = document.getElementById('scan-fill-error');
  document.getElementById('scan-fill-phase-upload').classList.add('hidden');
  spinner.classList.remove('hidden');
  errEl.classList.add('hidden');
  document.getElementById('scan-fill-phase-matches').classList.add('hidden');
  try {
    const res = await fetch('/api/scan-card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageData: _scanFillImageDataUrl }),
    });
    const data = await res.json();
    spinner.classList.add('hidden');
    if (!res.ok) {
      errEl.textContent = data.error || 'Image search failed. Try a clearer photo.';
      errEl.classList.remove('hidden');
      document.getElementById('scan-fill-phase-upload').classList.remove('hidden');
      return;
    }
    if (!data.matches || !data.matches.length) {
      errEl.textContent = 'No matching cards found. Try a clearer, straight-on photo with good lighting.';
      errEl.classList.remove('hidden');
      document.getElementById('scan-fill-phase-upload').classList.remove('hidden');
      return;
    }
    _scanFillLastMatches = data.matches;
    _renderScanFillMatches(data.matches);
    if (_scanFillAuto()) selectScanFillMatch(_bestScanMatchIndex(data.matches), { auto: true });
  } catch (err) {
    spinner.classList.add('hidden');
    document.getElementById('scan-fill-phase-upload').classList.remove('hidden');
    errEl.textContent = 'Network error. Please try again.';
    errEl.classList.remove('hidden');
  }
}

function _renderScanFillMatches(matches) {
  const grid = document.getElementById('scan-fill-matches-grid');
  grid.innerHTML = matches.map((m, i) => `
    <div class="scanner-match-card" data-title="${escHtml(m.title)}">
      <div class="scanner-match-card-accent"></div>
      ${m.imageUrl
        ? `<img class="scanner-match-card-img" src="${escHtml(m.imageUrl)}" alt="" loading="lazy" />`
        : '<div class="scanner-match-card-noimg">&#127944;</div>'}
      <div class="scanner-match-card-body">
        <p class="scanner-match-card-title" title="${escHtml(m.title)}">${escHtml(m.title)}</p>
        ${_keyTermsHtml(m.title)}
        <button class="scanner-match-card-btn" onclick="selectScanFillMatch(${i})">Use This</button>
      </div>
    </div>
  `).join('');
  document.getElementById('scan-fill-phase-matches').classList.remove('hidden');
}

let _scanSearchPending = false;
function selectScanFillMatch(index, { auto = false } = {}) {
  const cards = document.getElementById('scan-fill-matches-grid').querySelectorAll('.scanner-match-card');
  const card = cards[index];
  if (!card) return;
  const rawTitle = card.dataset.title || '';
  const broadQuery = _scanSearchQuery(rawTitle);
  // Collection mode: route the picked card into the checklist-match → add flow.
  if (_scanFillMode === 'collection') {
    closeScanFillModal();
    _scannerLastQuery = broadQuery;
    _scannerLastMedian = null;
    addScannerCardToCollection();
    return;
  }
  const targetEl = _scanFillTargetId ? document.getElementById(_scanFillTargetId) : null;
  if (targetEl) {
    if (_scanFillIsTextarea) {
      const existing = targetEl.value.trim();
      targetEl.value = existing ? existing + '\n' + broadQuery : broadQuery;
    } else {
      targetEl.value = broadQuery;
    }
    targetEl.dispatchEvent(new Event('input', { bubbles: true }));
    targetEl.focus();
  }
  closeScanFillModal();
  // The front-page search says what the photo was searched as; the note
  // survives this submit only (a typed search after it clears it).
  const onSearch = targetEl && targetEl.id === 'search-input';
  if (onSearch) { _scanSearchPending = true; _showScanSearchNote(broadQuery); }
  // Auto-trigger search so the user sees results immediately.
  const form = targetEl && targetEl.form;
  if (form) form.dispatchEvent(new Event('submit'));
  else if (onSearch) performSearch();
  _scanSearchPending = false;
}

// ---- Pro+ Tools ----
function initProPlusView() {
  const gate = document.getElementById('proplus-gate');
  const content = document.getElementById('proplus-content');
  if (!gate || !content) return;
  // Pro Tools are open access — the gate is kept in the DOM so the upgrade
  // CTA can be re-enabled later by flipping this back to hasPro().
  gate.classList.add('hidden');
  content.classList.remove('hidden');
}

function switchProPlusTab(tab) {
  document.querySelectorAll('.proplus-tab').forEach(t => t.classList.toggle('active', t.dataset.pptab === tab));
  document.querySelectorAll('.pptab-panel').forEach(p => p.classList.toggle('hidden', p.id !== `pptab-${tab}`));
}

async function runFlipFinder() {
  const q = document.getElementById('ff-input').value.trim();
  const minDiscount = document.getElementById('ff-discount').value;
  const minProfit = document.getElementById('ff-minprofit').value || 10;
  const out = document.getElementById('ff-results');
  if (!q) { out.innerHTML = '<p class="pp-error">Enter a card to search.</p>'; return; }
  out.innerHTML = '<div class="pp-loading">&#128269; Scanning eBay for underpriced listings&hellip;</div>';
  try {
    const res = await authFetch(`/api/flip-finder?${new URLSearchParams({ q, minDiscount, minProfit, limit: 20 })}`);
    const data = await res.json();
    if (!res.ok) { out.innerHTML = `<p class="pp-error">${data.error}</p>`; return; }
    if (!data.results?.length) {
      out.innerHTML = `<p class="pp-empty">No flip opportunities found. Try a broader search or lower your discount threshold.<br><small>Sold median: $${data.soldMedian || '—'} from ${data.soldSampleSize || 0} sales</small></p>`;
      return;
    }
    out.innerHTML = `
      <div class="pp-summary">Sold median: <strong>$${data.soldMedian}</strong> &nbsp;·&nbsp; ${data.soldSampleSize} recent sales &nbsp;·&nbsp; ${data.results.length} flip${data.results.length !== 1 ? 's' : ''} found</div>
      <div class="ff-grid">
        ${data.results.map(r => `
          <a class="ff-card" href="${escHtml(epnUrl(`https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(r.title)}`))}" target="_blank" rel="noopener noreferrer">
            ${r.imageUrl ? `<img class="ff-img" src="${escHtml(r.imageUrl)}" alt="" loading="lazy" />` : '<div class="ff-img ff-noimg">No Image</div>'}
            <div class="ff-body">
              <p class="ff-title">${escHtml(r.title)}</p>
              ${EBAY_TAG}
              <div class="ff-prices">
                <span class="ff-listing-price">Listed: <strong>$${r.listingPrice.toFixed(2)}</strong></span>
                <span class="ff-sold-median">Sold median: $${r.soldMedian.toFixed(2)}</span>
              </div>
              <div class="ff-profit-row">
                <span class="ff-profit">+$${r.potentialProfit.toFixed(2)} potential</span>
                <span class="ff-discount">${r.discountPct}% below median</span>
              </div>
            </div>
          </a>`).join('')}
      </div>`;
  } catch (e) { out.innerHTML = `<p class="pp-error">Error: ${e.message}</p>`; }
}

async function runMarketMovers() {
  const q = document.getElementById('mm-input').value.trim();
  const out = document.getElementById('mm-results');
  if (!q) { out.innerHTML = '<p class="pp-error">Enter a card to analyse.</p>'; return; }
  out.innerHTML = '<div class="pp-loading">&#128200; Analysing price trend&hellip;</div>';
  try {
    const res = await authFetch(`/api/market-movers?q=${encodeURIComponent(q)}`);
    const data = await res.json();
    if (!res.ok || data.error) { out.innerHTML = `<p class="pp-error">${data.error || data.message}</p>`; return; }
    if (data.message) { out.innerHTML = `<p class="pp-empty">${data.message}</p>`; return; }
    const arrow = data.trending === 'up' ? '&#8679;' : data.trending === 'down' ? '&#8681;' : '&#8680;';
    const cls = data.trending === 'up' ? 'mm-up' : data.trending === 'down' ? 'mm-down' : 'mm-stable';
    out.innerHTML = `
      <div class="mm-summary ${cls}">
        <span class="mm-arrow">${arrow}</span>
        <span class="mm-change">${data.changePct > 0 ? '+' : ''}${data.changePct}%</span>
        <span class="mm-label">in last 7 days</span>
      </div>
      <div class="mm-stats">
        <div class="mm-stat"><div class="mm-stat-val">$${data.recentAvg}</div><div class="mm-stat-lbl">Avg last 7 days (${data.recentSales} sales)</div></div>
        <div class="mm-stat"><div class="mm-stat-val">$${data.olderAvg}</div><div class="mm-stat-lbl">Prior avg (${data.olderSales} sales)</div></div>
      </div>
      ${data.recentItems?.length ? `<div class="mm-recent-label">Most recent sales</div><div class="mm-recent-list">${data.recentItems.map(i => `<div class="mm-recent-item">${i.imageUrl ? `<img src="${escHtml(i.imageUrl)}" class="mm-thumb" alt="" />` : ''}<span class="mm-recent-title">${escHtml(i.title)}</span><span class="mm-recent-price">$${i.price.toFixed(2)}</span><span class="mm-recent-date">${i.date}</span></div>`).join('')}</div>` : ''}`;
  } catch (e) { out.innerHTML = `<p class="pp-error">Error: ${e.message}</p>`; }
}

let _apComps = [];     // [{ title, price, image, soldDate, url, pr, grade, include }]
let _apUserPR = null;  // user's card print run (number) or null
let _apUserSet = null; // user's card set { name, tier } or null

// Power-law scarcity exponent. Scarcer print runs command a premium that
// scales as a power law, not linearly — an experienced collector knows a /25
// isn't 4x a /99, it's closer to ~2x. 0.65 matches the value the checklist
// estimator (estimateByPrintRun) already uses, so the whole app is consistent.
const AP_SCARCITY_ALPHA = 0.65;

// Effective print run for UNNUMBERED cards so the power law yields a real
// multiplier between numbered and unnumbered comps (kept in sync with
// UNNUMBERED_EFFECTIVE_PR in server.js). At 250, a /25 ≈ 4.5× an unnumbered.
const UNNUMBERED_EFFECTIVE_PR = 250;
// Neutralizer strength (0 = scale comps independently; 1 = collapse to the
// group consensus). Pulls each comp toward the consensus before scaling so one
// off sale (e.g. a /25 that sold under a /50) can't swing the estimate.
const AP_NEUTRALIZER = 0.45;
function apEffectivePR(pr) { return pr && pr > 0 ? pr : UNNUMBERED_EFFECTIVE_PR; }
function apMedian(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const n = s.length;
  if (!n) return null;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

// Set desirability tiers — kept in sync with SET_VALUE_TIERS in server.js.
// Relative weights (not dollars) used to normalize a comp from a different set
// toward the searched card's set: a comp from set B is scaled by
// tier(targetSet)/tier(compSet), clamped. Higher = more premium. Tweak freely.
const SET_VALUE_TIERS = {
  'national treasures': 8, 'flawless': 8, 'immaculate': 6, 'impeccable': 6,
  'spectra': 4, 'obsidian': 4, 'noir': 4, 'encased': 3.5, 'limited': 3.5,
  'gold standard': 3.5, 'majestic': 3.5, 'origins': 3, 'contenders': 3,
  'prizm': 2.5, 'select': 2.5, 'mosaic': 2, 'optic': 2, 'phoenix': 2,
  'certified': 2, 'absolute': 2, 'zenith': 2, 'elements': 2,
  'luminance': 1.8, 'illusions': 1.8, 'chronicles': 1.8, 'photogenic': 1.8,
  'prestige': 1.5,
  'donruss': 1.2, 'score': 1, 'hoops': 1,
};

function clampNum(n, lo, hi) { return Math.min(Math.max(n, lo), hi); }

// Find the most specific known set named in a title → { name, tier } or null.
function detectSetTier(text) {
  const t = ' ' + String(text || '').toLowerCase().replace(/\s+/g, ' ') + ' ';
  let best = null;
  for (const name of Object.keys(SET_VALUE_TIERS)) {
    const re = new RegExp('(^| )' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '( |$)');
    if (re.test(t) && (!best || name.length > best.name.length)) {
      best = { name, tier: SET_VALUE_TIERS[name] };
    }
  }
  return best;
}

// Parse a print-run / serial denominator out of a listing title.
// Handles "/99", "#/25", "12/99" (serial stamp → denominator), "1/1",
// "one of one", "numbered to 99". Skips season ranges like "2020/21".
function parsePrintRun(title) {
  if (!title) return null;
  title = _stripSeason(title);
  const t = title.toLowerCase();
  // X/Y serial stamp — take the denominator, ignoring year ranges (2020/21).
  // One over more than one ("8/8") beats a "1/1" beside it: the last of eight
  // sold as a one-of-one is still a /8.
  for (const frac of title.matchAll(/\b(\d{1,4})\s*\/\s*(\d{1,4})\b/g)) {
    const num = parseInt(frac[1], 10), denom = parseInt(frac[2], 10);
    const looksLikeSeason = num >= 1900 && num <= 2099;
    if (!looksLikeSeason && denom >= 2 && denom <= 5000) return denom;
  }
  if (/\b1\s*\/\s*1\b/.test(title) || /\b1\s*of\s*1\b/.test(t) || /\bone[-\s]of[-\s]one\b/.test(t)) return 1;
  // Bare "/NN" only when NOT preceded by a digit, so a season like "2020/21"
  // (whose "/21" survived the frac check above) isn't misread as a print run.
  const m = title.match(/(?:numbered\s*(?:to\s*)?\/?|#\s*\/|(?<!\d)\/)\s*(\d{1,4})\b/i);
  if (m) {
    const n = parseInt(m[1], 10);
    if (n >= 1 && n <= 5000) return n;
  }
  return null;
}

async function runAutoPricer() {
  const q = document.getElementById('ap-input').value.trim();
  const out = document.getElementById('ap-results');
  if (!q) { out.innerHTML = '<p class="pp-error">Enter a card to price.</p>'; return; }
  _apUserPR = parsePrintRun(q);
  _apUserSet = detectSetTier(q);
  out.innerHTML = '<div class="pp-loading">&#128269; Finding sold comps&hellip;</div>';
  try {
    const res = await authFetch(`/api/auto-price/search?q=${encodeURIComponent(q)}`);
    const data = await res.json();
    if (!res.ok || data.error) { out.innerHTML = `<p class="pp-error">${escHtml(data.error || 'Search failed.')}</p>`; return; }
    if (!data.items || !data.items.length) { out.innerHTML = '<p class="pp-error">No sold listings found for this card.</p>'; return; }
    _apComps = data.items
      .filter(it => it && it.price > 0)
      .slice(0, 10) // cap comps at 10
      .map(it => {
        const pr = parsePrintRun(it.title);
        // A numbered card is priced from numbered copies printed in greater
        // numbers (the same rule as the sold search's estimate): those are
        // ticked; unnumbered and rarer ones start unticked, one click away.
        const include = !_apUserPR || (pr != null && pr > 1 && pr >= _apUserPR);
        return { ...it, pr, set: detectSetTier(it.title), grade: itemGrade(it), include };
      });
    renderApComps(out);
  } catch (e) { out.innerHTML = `<p class="pp-error">Error: ${escHtml(e.message)}</p>`; }
}

function renderApComps(out) {
  const prVal = _apUserPR != null ? _apUserPR : '';
  out.innerHTML = `
    <div class="ap-pick-header">
      <div class="ap-pick-title">Select the comps that match your card</div>
      <div class="ap-pick-sub">Check the sold listings that truly match yours. We adjust each one for print-run differences, then estimate your card's value.</div>
    </div>
    <div class="ap-yourcard-row">
      <label class="ap-pr-label">Your card's print run
        <span class="ap-pr-input-wrap">/<input type="number" id="ap-user-pr" class="ap-pr-input" min="1" max="5000" placeholder="—" value="${prVal}" oninput="_apUserPR = this.value ? parseInt(this.value, 10) : null" /></span>
      </label>
      <span class="ap-pr-hint">${_apUserPR ? `Auto-detected /${_apUserPR} from your search` : 'Leave blank if your card isn\'t serial-numbered'}</span>
    </div>
    <div class="ap-select-actions">
      <button type="button" class="ap-mini-btn" onclick="apSelectAll(true)">Select all</button>
      <button type="button" class="ap-mini-btn" onclick="apSelectAll(false)">Clear</button>
      <span class="ap-select-count" id="ap-select-count"></span>
    </div>
    <div class="ap-comp-grid">
      ${_apComps.map((item, i) => apCompCardHtml(item, i)).join('')}
    </div>
    <button type="button" class="pp-btn ap-calc-btn" onclick="calculateApValue()">&#129518; Estimate My Card's Value</button>
    <div id="ap-value-section"></div>`;
  updateApSelectCount();
}

function apCompCardHtml(item, i) {
  const prTag = item.pr
    ? `<span class="ap-tag ap-tag-pr">/${item.pr}</span>`
    : `<span class="ap-tag ap-tag-unp">unnumbered</span>`;
  const gradeTag = item.grade && item.grade !== 'Raw / Ungraded'
    ? `<span class="ap-tag ap-tag-grade">${escHtml(item.grade)}</span>` : '';
  return `
    <label class="ap-comp-card ${item.include ? 'ap-comp-selected' : ''}" data-i="${i}">
      <input type="checkbox" class="ap-comp-check" ${item.include ? 'checked' : ''} onchange="toggleApComp(${i}, this.checked)" />
      <div class="ap-comp-img-wrap">
        <img class="ap-comp-img" src="${escHtml(item.image)}" onerror="this.parentElement.classList.add('no-img')" alt="" loading="lazy" />
      </div>
      <div class="ap-comp-info">
        <div class="ap-comp-name">${escHtml(item.title)}</div>
        <div class="ap-comp-tags">${prTag}${gradeTag}</div>
        <div class="ap-comp-bottom">
          <span class="ap-comp-price">$${item.price.toFixed(2)}</span>
          <span class="ap-comp-date">${timeAgo(item.soldDate)}</span>
        </div>
      </div>
    </label>`;
}

function toggleApComp(i, checked) {
  if (_apComps[i]) _apComps[i].include = checked;
  const card = document.querySelector(`.ap-comp-card[data-i="${i}"]`);
  if (card) card.classList.toggle('ap-comp-selected', checked);
  updateApSelectCount();
}

function apSelectAll(val) {
  _apComps.forEach(c => { c.include = val; });
  document.querySelectorAll('.ap-comp-check').forEach(el => { el.checked = val; });
  document.querySelectorAll('.ap-comp-card').forEach(el => el.classList.toggle('ap-comp-selected', val));
  updateApSelectCount();
}

function updateApSelectCount() {
  const n = _apComps.filter(c => c.include).length;
  const el = document.getElementById('ap-select-count');
  if (el) el.textContent = `${n} of ${_apComps.length} selected`;
}

// The heart of the revamp: take the comps the user selected, adjust each
// one for the difference between its print run and the user's card's print
// run (the way an experienced collector does it — scarcer = worth more, but
// sub-linearly), then aggregate into an estimated value with a transparent
// breakdown so the reasoning is visible.
function calculateApValue() {
  const section = document.getElementById('ap-value-section');
  if (!section) return;
  const userPR = _apUserPR;
  const sel = _apComps.filter(c => c.include && c.price > 0);
  if (sel.length < 1) {
    section.innerHTML = '<p class="pp-error">Select at least one comp to estimate value.</p>';
    return;
  }

  const med = apMedian;
  const userSet = _apUserSet;
  const targetEffPR = apEffectivePR(userPR);
  const targetFactor = Math.pow(targetEffPR, AP_SCARCITY_ALPHA);

  // Pass 1 — for each comp note its (effective) print run, normalize its price
  // to the target SET's value level, and compute its implied "price @ /1" scale.
  const scored = sel.map(c => {
    const compEffPR = apEffectivePR(c.pr);
    const compSet = c.set || detectSetTier(c.title);
    const notes = [];
    if (userPR && c.pr && c.pr !== userPR) notes.push(c.pr > userPR ? 'rarer than comp' : 'more common than comp');
    else if (userPR && !c.pr) notes.push('comp unnumbered');
    else if (!userPR && c.pr) notes.push('your card unnumbered');
    let setMult = 1;
    if (userSet && compSet && compSet.name !== userSet.name) {
      setMult = clampNum(userSet.tier / compSet.tier, 0.2, 5);
      notes.push(setMult > 1 ? `${userSet.name} > ${compSet.name}` : `${userSet.name} < ${compSet.name}`);
    }
    const prMult = clampNum(Math.pow(compEffPR / targetEffPR, AP_SCARCITY_ALPHA), 0.1, 15);
    const scale = (c.price * setMult) * Math.pow(compEffPR, AP_SCARCITY_ALPHA);
    return { c, compSet, prMult, setMult, scale, notes };
  });

  // Pass 2 — neutralizer: pull each comp's scale toward the group consensus,
  // then value at the target print run.
  const consensusScale = med(scored.map(s => s.scale));
  const sStr = AP_NEUTRALIZER;
  const rows = scored.map(o => {
    const neutralizedScale = Math.pow(consensusScale, sStr) * Math.pow(o.scale, 1 - sStr);
    const adj = neutralizedScale / targetFactor;
    return { title: o.c.title, raw: o.c.price, pr: o.c.pr, set: o.compSet, grade: o.c.grade, prMult: o.prMult, setMult: o.setMult, mult: adj / o.c.price, adj, note: o.notes.join(' · ') };
  });

  const adjPrices = rows.map(r => r.adj);
  const value = med(adjPrices);
  const low = Math.min(...adjPrices);
  const high = Math.max(...adjPrices);

  // Independent cross-check: if the selected comps span multiple print runs
  // and the user's print run is known, fit a log-log regression (same model
  // the checklist value estimator uses) and predict the price at the user's PR.
  let regVal = null;
  if (userPR) {
    const known = sel.filter(c => c.pr).map(c => ({ printRun: c.pr, price: c.price }));
    const est = estimateByPrintRun(userPR, known);
    if (est && isFinite(est.value) && est.value > 0) regVal = est.value;
  }

  // Confidence: more comps + tight spread + little adjustment = higher.
  const adjustedCount = rows.filter(r => Math.abs(r.mult - 1) > 0.01).length;
  const prAdjustedCount = rows.filter(r => Math.abs(r.prMult - 1) > 0.01).length;
  const setAdjustedCount = rows.filter(r => Math.abs(r.setMult - 1) > 0.01).length;
  const spread = value > 0 ? (high - low) / value : 2;
  let confidence = 'medium';
  if (sel.length >= 5 && spread < 0.9 && adjustedCount <= sel.length / 2) confidence = 'high';
  else if (sel.length <= 2 || spread > 1.8) confidence = 'low';

  const grades = [...new Set(sel.map(c => c.grade))];
  const mixedGrades = grades.length > 1;

  const recs = [
    { label: 'Fast Sale', price: value * 0.90, description: 'Move it quickly — priced just under market' },
    { label: 'Optimal',   price: value,        description: 'Fair market value from your adjusted comps' },
    { label: 'Premium',   price: value * 1.12, description: 'Top dollar for a patient seller' },
  ];

  const confColors = { high: '#4ade80', medium: '#fbbf24', low: '#f87171' };
  const confColor = confColors[confidence];
  const fmt = n => `$${n.toFixed(2)}`;
  const prLabel = userPR ? `/${userPR}` : 'unnumbered';

  section.innerHTML = `
    <div class="ap-value-card">
      <div class="ap-value-top">
        <div class="ap-value-label">Estimated value &middot; your ${escHtml(prLabel)} card</div>
        <div class="ap-value-amount">${fmt(value)}</div>
        <div class="ap-value-meta">
          <span class="ap-confidence" style="color:${confColor}">&#9679; ${confidence.charAt(0).toUpperCase() + confidence.slice(1)} confidence</span>
          &nbsp;&middot;&nbsp; ${sel.length} comp${sel.length !== 1 ? 's' : ''}
          &nbsp;&middot;&nbsp; range ${fmt(low)}&ndash;${fmt(high)}
          ${regVal ? ` &nbsp;&middot;&nbsp; regression check <strong>${fmt(regVal)}</strong>` : ''}
        </div>
      </div>
      <div class="ap-recs">
        ${recs.map(r => `
          <div class="ap-rec">
            <div class="ap-rec-label">${r.label}</div>
            <div class="ap-rec-price">${fmt(r.price)}</div>
            <div class="ap-rec-desc">${r.description}</div>
          </div>`).join('')}
      </div>
      ${prAdjustedCount > 0 ? `<div class="ap-method-note">&#9881;&#65039; ${prAdjustedCount} comp${prAdjustedCount !== 1 ? 's were' : ' was'} a different print run than your card, so ${prAdjustedCount !== 1 ? 'they were' : 'it was'} scaled by a power-law scarcity model (a /25 runs ~2&times; a /99, not 4&times;).</div>` : ''}
      ${setAdjustedCount > 0 ? `<div class="ap-method-note">&#127991;&#65039; ${setAdjustedCount} comp${setAdjustedCount !== 1 ? 's were from' : ' was from'} a different set${userSet ? ` than your <strong>${escHtml(userSet.name)}</strong>` : ''}, so ${setAdjustedCount !== 1 ? 'their prices were' : 'its price was'} balanced for set value (e.g. National Treasures &gt; Score).</div>` : ''}
      ${rows.length > 1 && AP_NEUTRALIZER > 0 ? `<div class="ap-method-note">&#9878;&#65039; Comps were neutralized toward their shared consensus before scaling, so one off sale (e.g. a rarer card that happened to sell low) can't swing the estimate.</div>` : ''}
      ${mixedGrades ? `<div class="ap-method-note ap-warn">&#9888;&#65039; Selected comps span multiple grades (${grades.map(escHtml).join(', ')}). For a tighter estimate, include only comps in your card's grade.</div>` : ''}
      <details class="ap-breakdown-wrap">
        <summary>Show the math &mdash; how each comp was adjusted</summary>
        <table class="ap-breakdown">
          <thead><tr><th>Comp</th><th>Sold</th><th>Print run</th><th>Set</th><th>Adj.</th><th>Value</th></tr></thead>
          <tbody>
            ${rows.map(r => {
              const adjBits = [];
              if (Math.abs(r.prMult - 1) > 0.01) adjBits.push(`print run &times;${r.prMult.toFixed(2)}`);
              if (Math.abs(r.setMult - 1) > 0.01) adjBits.push(`set &times;${r.setMult.toFixed(2)}`);
              return `
              <tr>
                <td class="ap-bd-title">${escHtml(r.title.length > 60 ? r.title.slice(0, 57) + '…' : r.title)}${r.grade && r.grade !== 'Raw / Ungraded' ? ` <span class="ap-tag ap-tag-grade">${escHtml(r.grade)}</span>` : ''}</td>
                <td>${fmt(r.raw)}</td>
                <td>${r.pr ? '/' + r.pr : '<span class="ap-bd-muted">—</span>'}</td>
                <td>${r.set ? escHtml(r.set.name) : '<span class="ap-bd-muted">—</span>'}</td>
                <td>${adjBits.length ? `<span class="ap-bd-mult" title="${adjBits.join(', ').replace(/&times;/g,'x')}">&times;${r.mult.toFixed(2)}</span>` : '<span class="ap-bd-muted">—</span>'}</td>
                <td class="ap-bd-adj">${fmt(r.adj)}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
        <div class="ap-breakdown-foot">Value = median of the adjusted comps. Print-run adjustment = (comp print run &divide; your print run)<sup>0.65</sup> (unnumbered cards treated as ~/250); set adjustment = (your set tier &divide; comp set tier); both clamped. Comps are then neutralized toward their shared consensus so a single off sale can't dominate.</div>
      </details>
    </div>`;
  section.querySelector('.ap-value-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

let bulkPriceResults = [];
async function runBulkPricer() {
  if (!proGate('Bulk CSV Pricer')) return;
  const raw = document.getElementById('bulk-input').value.trim();
  const out = document.getElementById('bulk-results');
  if (!raw) { out.innerHTML = '<p class="pp-error">Enter at least one card.</p>'; return; }
  const queries = raw.split('\n').map(l => l.trim()).filter(Boolean).slice(0, 20);
  out.innerHTML = `<div class="pp-loading">Pricing ${queries.length} card${queries.length !== 1 ? 's' : ''}&hellip;</div>`;
  try {
    const res = await authFetch('/api/bulk-price', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ queries }) });
    const data = await res.json();
    if (!res.ok) { out.innerHTML = `<p class="pp-error">${escHtml(data.error || 'Failed')}</p>`; return; }
    bulkPriceResults = (data.results || []).map(r => ({
      ...r,
      comps: (r.comps || []).map(c => ({ ...c, include: true })),
    }));
    renderBulkResults();
  } catch (e) { out.innerHTML = `<p class="pp-error">Error: ${escHtml(e.message)}</p>`; }
}

function renderBulkResults() {
  const out = document.getElementById('bulk-results');
  out.innerHTML = `
    <table class="bulk-table">
      <thead><tr><th>Card</th><th>Median Sold</th><th>Low</th><th>High</th><th># Sales</th><th></th></tr></thead>
      <tbody>
        ${bulkPriceResults.map((r, i) => bulkRowHtml(r, i)).join('')}
      </tbody>
    </table>`;
}

function bulkRowHtml(r, i) {
  const hasComps = r.comps && r.comps.length > 0;
  return `
    <tr class="${r.median != null ? '' : 'bulk-row-na'}" data-bulk-row="${i}">
      <td class="bulk-query">${escHtml(r.query)}</td>
      <td class="bulk-median" data-cell="median">${r.median != null ? `$${r.median.toFixed(2)}` : '—'}</td>
      <td data-cell="low">${r.low != null ? `$${r.low.toFixed(2)}` : '—'}</td>
      <td data-cell="high">${r.high != null ? `$${r.high.toFixed(2)}` : '—'}</td>
      <td data-cell="count">${r.count}</td>
      <td class="bulk-comps-cell">${hasComps ? `<button type="button" class="bulk-comps-btn" onclick="toggleBulkComps(${i})">Comps (${r.comps.length})</button>` : ''}</td>
    </tr>
    ${hasComps ? `<tr class="bulk-comps-row hidden" data-bulk-comps="${i}"><td colspan="6"><div class="bulk-comps-panel"></div></td></tr>` : ''}`;
}

function toggleBulkComps(i) {
  const row = document.querySelector(`tr[data-bulk-comps="${i}"]`);
  if (!row) return;
  if (row.classList.contains('hidden')) {
    renderBulkCompsPanel(i);
    row.classList.remove('hidden');
  } else {
    row.classList.add('hidden');
  }
}

function renderBulkCompsPanel(i) {
  const r = bulkPriceResults[i];
  const panel = document.querySelector(`tr[data-bulk-comps="${i}"] .bulk-comps-panel`);
  if (!panel || !r) return;
  const med = r.median || 0;
  const usedCount = r.comps.filter(c => c.include).length;
  panel.innerHTML = `
    <div class="bulk-comps-head">
      <span class="bulk-comps-summary">${usedCount} of ${r.comps.length} comps used in median</span>
      <button type="button" class="ap-mini-btn" onclick="bulkSelectAllComps(${i}, true)">Include all</button>
      <button type="button" class="ap-mini-btn" onclick="bulkAutoExclude(${i})">Auto-trim highs</button>
    </div>
    <div class="bulk-comps-list">
      ${r.comps.map((c, j) => {
        const high = med && c.price > med * 2;
        return `<label class="bulk-comp ${c.include ? '' : 'bulk-comp-excluded'}">
          <input type="checkbox" ${c.include ? 'checked' : ''} onchange="toggleBulkComp(${i}, ${j}, this.checked)" />
          ${c.image ? `<img class="bulk-comp-img" src="${escHtml(c.image)}" onerror="this.style.visibility='hidden'" loading="lazy" alt="" />` : '<span class="bulk-comp-img"></span>'}
          <span class="bulk-comp-title">${escHtml(c.title)}</span>
          <span class="bulk-comp-price ${high ? 'bulk-comp-high' : ''}">$${c.price.toFixed(2)}${high ? ' <span class="bulk-high-tag">high</span>' : ''}</span>
          ${c.url ? `<a class="bulk-comp-link" href="${escHtml(epnUrl(c.url))}" target="_blank" rel="noopener">View on eBay &#8599;</a>` : '<span class="bulk-comp-link"></span>'}
        </label>`;
      }).join('')}
    </div>`;
}

function toggleBulkComp(i, j, checked) {
  const r = bulkPriceResults[i];
  if (!r || !r.comps[j]) return;
  r.comps[j].include = checked;
  recalcBulkRow(i);
  const panel = document.querySelector(`tr[data-bulk-comps="${i}"] .bulk-comps-panel`);
  if (panel) {
    const label = panel.querySelectorAll('.bulk-comp')[j];
    if (label) label.classList.toggle('bulk-comp-excluded', !checked);
    const summary = panel.querySelector('.bulk-comps-summary');
    if (summary) summary.textContent = `${r.comps.filter(c => c.include).length} of ${r.comps.length} comps used in median`;
  }
}

// Recompute a card's median/low/high/count from only the included comps and
// update its table row in place (so CSV export reflects the exclusions too).
function recalcBulkRow(i) {
  const r = bulkPriceResults[i];
  if (!r) return;
  const prices = r.comps.filter(c => c.include).map(c => c.price).filter(p => p > 0).sort((a, b) => a - b);
  if (prices.length) {
    const n = prices.length;
    const m = n % 2 ? prices[(n - 1) / 2] : (prices[n / 2 - 1] + prices[n / 2]) / 2;
    r.median = Math.round(m * 100) / 100;
    r.low = prices[0]; r.high = prices[n - 1]; r.count = n;
  } else {
    r.median = null; r.low = null; r.high = null; r.count = 0;
  }
  const tr = document.querySelector(`tr[data-bulk-row="${i}"]`);
  if (tr) {
    tr.classList.toggle('bulk-row-na', r.median == null);
    tr.querySelector('[data-cell="median"]').textContent = r.median != null ? `$${r.median.toFixed(2)}` : '—';
    tr.querySelector('[data-cell="low"]').textContent = r.low != null ? `$${r.low.toFixed(2)}` : '—';
    tr.querySelector('[data-cell="high"]').textContent = r.high != null ? `$${r.high.toFixed(2)}` : '—';
    tr.querySelector('[data-cell="count"]').textContent = r.count;
  }
}

function bulkSelectAllComps(i, val) {
  const r = bulkPriceResults[i];
  if (!r) return;
  r.comps.forEach(c => { c.include = val; });
  recalcBulkRow(i);
  renderBulkCompsPanel(i);
}

// Exclude comps priced more than 2x the median of the currently-included
// comps — the "random high ones" the user wants gone.
function bulkAutoExclude(i) {
  const r = bulkPriceResults[i];
  if (!r) return;
  const inc = r.comps.filter(c => c.include).map(c => c.price).sort((a, b) => a - b);
  if (inc.length < 3) { showPortfolioToast('Need at least 3 comps to auto-trim.'); return; }
  const med = inc.length % 2 ? inc[(inc.length - 1) / 2] : (inc[inc.length / 2 - 1] + inc[inc.length / 2]) / 2;
  let trimmed = 0;
  r.comps.forEach(c => { if (c.include && c.price > med * 2) { c.include = false; trimmed++; } });
  recalcBulkRow(i);
  renderBulkCompsPanel(i);
  showPortfolioToast(trimmed ? `Excluded ${trimmed} high comp${trimmed !== 1 ? 's' : ''}.` : 'No high outliers found.');
}

function exportBulkCSV() {
  if (!bulkPriceResults.length) { alert('Run Bulk Pricer first.'); return; }
  const header = 'Card,Median Sold,Low,High,Sales Count';
  const rows = bulkPriceResults.map(r => [r.query, r.median ?? '', r.low ?? '', r.high ?? '', r.count].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
  const csv = [header, ...rows].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `card-prices-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}

// ---- Grading Advisor ----
// Grader and fee are the collector's (Oct 2026), remembered on this device.
// The fee box shows the grader's standard tier until they type their own.
// Must equal server.js GRADER_FEES (test/grading-advisor.test.js).
const GRADING_DEFAULT_FEES = { PSA: 39.99, SGC: 50, CGC: 17 };
function gradingGraderChanged() {
  const g = document.getElementById('grading-grader'), f = document.getElementById('grading-fee');
  if (g && f) f.placeholder = String(GRADING_DEFAULT_FEES[g.value] || '');
}
(function restoreGradingPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem('gradingPrefs') || 'null');
    const g = document.getElementById('grading-grader'), f = document.getElementById('grading-fee');
    if (p && g && GRADING_DEFAULT_FEES[p.grader]) g.value = p.grader;
    if (p && f && p.fee) f.value = p.fee;
  } catch (_) { /* nothing saved */ }
  gradingGraderChanged();
})();
async function runGradingAdvisor(e) {
  e.preventDefault();
  const query = document.getElementById('grading-input').value.trim();
  if (!query) return false;
  if (!checkDailyLimit('grading', FREE_LIMITS.dailyGrading, 'Grading Advisor')) return false;

  const loading  = document.getElementById('grading-loading');
  const errorEl  = document.getElementById('grading-error');
  const results  = document.getElementById('grading-results');
  const btn      = document.getElementById('grading-btn');

  loading.classList.remove('hidden');
  errorEl.classList.add('hidden');
  results.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Analyzing...';

  try {
    const grader = (document.getElementById('grading-grader') || {}).value || 'PSA';
    const feeIn = ((document.getElementById('grading-fee') || {}).value || '').trim();
    try { localStorage.setItem('gradingPrefs', JSON.stringify({ grader, fee: feeIn })); } catch (_) { /* private mode */ }
    const res  = await authFetch(`/api/grading-advisor?q=${encodeURIComponent(query)}&grader=${encodeURIComponent(grader)}${feeIn ? '&fee=' + encodeURIComponent(feeIn) : ''}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to fetch data');
    renderGradingResults(data);
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hidden');
  } finally {
    loading.classList.add('hidden');
    btn.disabled = false;
    btn.textContent = 'Analyze';
  }
  return false;
}

let _gradingComps = {};

function renderGradingResults(data) {
  const { grades, premiums, query } = data;
  // The fee the server's math used; it says, so the page never quotes a
  // different one than it subtracted.
  const fee = Number((data.gradingCost && (data.gradingCost.fee || data.gradingCost.economy)) || 0);
  const feeTxt = fee ? '$' + fee.toFixed(2) : 'grading';
  const feeHead = document.getElementById('grading-fee-head');
  if (feeHead) feeHead.textContent = `Net after ${feeTxt} fee`;
  const tbody  = document.getElementById('grading-tbody');
  const recBox = document.getElementById('grading-recommendation');
  const results = document.getElementById('grading-results');

  // Stash the comps behind each grade so "view" can open the listings.
  _gradingComps = data.comps || {};

  const fmt = v => v != null ? `$${v.toFixed(2)}` : '—';
  const fmtNet = net => {
    if (net == null) return '—';
    const cls = net > 0 ? 'grading-positive' : 'grading-negative';
    return `<span class="${cls}">${net > 0 ? '+' : ''}$${net.toFixed(2)}</span>`;
  };

  const gr = data.grader || 'PSA';
  const disc = document.getElementById('grading-disclaimer');
  if (disc) disc.textContent = `Based on recent eBay sold listings of ${gr}-graded copies. Net figures subtract ${feeTxt} a card${data.gradingCost && data.gradingCost.own ? ', the fee you set' : `, ${(data.gradingCost && data.gradingCost.tier) || 'the standard tier'}; set your own above`}. Shipping and insurance are extra. Results are estimates only.`;
  const rows = [
    { label: 'Raw',    key: 'raw',   stats: grades.raw,   premium: null },
    { label: `${gr} 8`,  key: 'psa8',  stats: grades.psa8,  premium: premiums.psa8  },
    { label: `${gr} 9`,  key: 'psa9',  stats: grades.psa9,  premium: premiums.psa9  },
    { label: `${gr} 10`, key: 'psa10', stats: grades.psa10, premium: premiums.psa10 },
  ];

  tbody.innerHTML = rows.map(({ label, key, stats, premium }) => {
    if (!stats) return `<tr class="grading-no-data"><td>${label}</td><td colspan="6" style="color:var(--text-muted);font-style:italic">No recent sold data found</td></tr>`;
    const gross = premium ? fmt(premium.gross) : '—';
    const net   = premium ? fmtNet(premium.net) : '—';
    const isRaw = label === 'Raw';
    const hasComps = (_gradingComps[key] || []).length > 0;
    const salesCell = hasComps
      ? `<button type="button" class="grading-comps-link" onclick="openGradingComps('${key}')" title="View the sold listings behind this">${stats.sales} <span class="grading-comps-eye">&#128065;</span></button>`
      : `${stats.sales}`;
    return `<tr class="${isRaw ? 'grading-raw-row' : ''}">
      <td><strong>${label}</strong></td>
      <td>${fmt(stats.avg)}</td>
      <td>${fmt(stats.median)}</td>
      <td>${fmt(stats.min)} – ${fmt(stats.max)}</td>
      <td>${salesCell}</td>
      <td>${gross}</td>
      <td>${net}</td>
    </tr>`;
  }).join('');

  // Recommendation banner
  const bestGrade = ['psa10','psa9','psa8'].find(g => premiums[g]?.worthIt);
  if (bestGrade) {
    const label = `${gr} ${bestGrade.replace('psa', '')}`;
    const net   = premiums[bestGrade].net;
    recBox.className = 'grading-recommendation grading-rec-yes';
    recBox.innerHTML = `<span class="grading-rec-icon">✅</span><span class="grading-rec-text"><strong>Grading looks worth it!</strong> A ${label} nets you an estimated <strong>+$${net.toFixed(2)}</strong> after the ${feeTxt} grading fee.</span>`;
  } else if (!grades.psa10 && !grades.psa9 && !grades.psa8) {
    recBox.className = 'grading-recommendation grading-rec-unknown';
    recBox.innerHTML = `<span class="grading-rec-icon">❓</span><span class="grading-rec-text"><strong>Not enough data</strong> — no recent graded sales found for this card.</span>`;
  } else {
    recBox.className = 'grading-recommendation grading-rec-no';
    recBox.innerHTML = `<span class="grading-rec-icon">❌</span><span class="grading-rec-text"><strong>Probably not worth grading</strong> — the grade premium doesn't cover the ${feeTxt} fee based on recent sales.</span>`;
  }

  results.classList.remove('hidden');
}

// ---- Grading Advisor: view the comps behind each grade ----
const _GRADING_GRADE_LABELS = { raw: 'Raw / Ungraded', psa8: 'PSA 8', psa9: 'PSA 9', psa10: 'PSA 10' };

function openGradingComps(key) {
  const comps = _gradingComps[key] || [];
  const modal = document.getElementById('grading-comps-modal');
  const titleEl = document.getElementById('grading-comps-title');
  const body = document.getElementById('grading-comps-body');
  if (!modal || !body) return;

  titleEl.textContent = `${_GRADING_GRADE_LABELS[key] || key} — sold comps`;

  if (!comps.length) {
    body.innerHTML = '<p class="gc-empty">No comps available for this grade.</p>';
  } else {
    const prices = comps.map(c => parseFloat(c.price)).filter(p => !isNaN(p) && p > 0).sort((a, b) => a - b);
    const median = prices.length
      ? (prices.length % 2 ? prices[(prices.length - 1) / 2] : (prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2)
      : null;
    const summary = `<p class="gc-summary">${comps.length} sold ${comps.length === 1 ? 'listing' : 'listings'}${median != null ? ` · median <strong>$${median.toFixed(2)}</strong>` : ''}</p>`;
    const rows = comps.map(c => {
      const price = parseFloat(c.price);
      const priceStr = !isNaN(price) ? `$${price.toFixed(2)}` : (c.price || '');
      const when = _gradingCompDate(c.soldDate);
      const img = c.imageUrl
        ? `<img class="gc-comp-img" src="${escHtml(c.imageUrl)}" alt="" loading="lazy" />`
        : '<div class="gc-comp-img gc-comp-noimg">&#127944;</div>';
      const titleHtml = c.itemUrl
        ? `<a class="gc-comp-title" href="${escHtml(epnUrl(c.itemUrl))}" target="_blank" rel="noopener">${escHtml(c.title || '')}${EBAY_TAG}</a>`
        : `<span class="gc-comp-title">${escHtml(c.title || '')}</span>`;
      return `<div class="gc-comp">
        ${img}
        <div class="gc-comp-main">
          ${titleHtml}
          <div class="gc-comp-meta"><span class="gc-comp-price">${priceStr}</span>${when ? ` · ${escHtml(when)}` : ''}</div>
        </div>
      </div>`;
    }).join('');
    body.innerHTML = summary + `<div class="gc-comp-list">${rows}</div>`;
  }

  modal.classList.remove('hidden');
}

function closeGradingComps() {
  const modal = document.getElementById('grading-comps-modal');
  if (modal) modal.classList.add('hidden');
}

function _gradingCompDate(soldDate) {
  if (!soldDate) return '';
  const d = new Date(soldDate);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}


// Build a shareable square image of the current card's price summary and hand
// it to the native share sheet (or download + copy a link as a fallback).
async function shareSearchResult() {
  const prices = (currentResults || []).map(r => parseFloat(r.price)).filter(p => !isNaN(p));
  const query = (_searchPaging && _searchPaging.query) || (input && input.value) || '';
  if (!prices.length || !query) { alert('Run a search first, then share the price.'); return; }
  const sorted = [...prices].sort((a, b) => a - b);
  const stats = {
    count: prices.length,
    avg: prices.reduce((a, b) => a + b, 0) / prices.length,
    median: sorted[Math.floor(sorted.length / 2)],
    min: sorted[0],
    max: sorted[sorted.length - 1],
    isSold: currentResultMode === 'sold',
  };
  try {
    const blob = await _buildPriceShareImage(query, stats);
    // A link that shows the picture when pasted (server.js /s/<id>), and
    // lands on this card's prices, counted as a share (ref=share).
    let myRef = 'share';
    try { myRef = localStorage.getItem('chPartnerCode') || 'share'; } catch (_) {}
    const link = (await _sharePriceLink(blob, query, stats)) || `${location.origin}/?q=${encodeURIComponent(query)}&ref=${encodeURIComponent(myRef)}`;
    const text = `${query} — ${stats.isSold ? 'avg sold' : 'avg'} $${stats.avg.toFixed(2)} (${stats.count} ${stats.isSold ? 'recent sales' : 'listings'}). Check any card's value free: ${link}`;
    const file = new File([blob], 'card-price.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], text, title: 'Card Price' });
      return;
    }
    // No file sharing (most desktops): the link alone carries the picture.
    if (navigator.share) {
      try { await navigator.share({ title: 'Card Price', text, url: link }); return; } catch (err) { if (err && err.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'card-price.png'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    try { await navigator.clipboard.writeText(text); } catch {}
    alert('Saved your price image — share link copied to your clipboard!');
  } catch {
    alert('Could not create the share image on this device.');
  }
}

async function _sharePriceLink(blob, query, stats) {
  try {
    const dataUrl = await new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = bad; r.readAsDataURL(blob); });
    // Signed in: a partner's share link carries their code (server.js /api/share).
    const tok = getSessionToken();
    const res = await fetch('/api/share', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) },
      body: JSON.stringify({ q: query, avg: stats.avg, n: stats.count, sold: !!stats.isSold, dataUrl }) });
    const d = res.ok ? await safeJson(res) : null;
    return d && d.url ? d.url : null;
  } catch (_) { return null; }
}

function _buildPriceShareImage(query, stats) {
  return new Promise((resolve, reject) => {
    const W = 1080, H = 1080;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const accent = '#5ece99';

    // Background
    const bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0c0e14'); bg.addColorStop(1, '#161b28');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';

    // Brand
    ctx.fillStyle = '#9aa3b2';
    ctx.font = '700 36px system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
    ctx.fillText('THE CARD HUDDLE', W / 2, 120);
    ctx.fillStyle = '#6f7a8c';
    ctx.font = '500 26px system-ui, sans-serif';
    ctx.fillText('Real eBay sold prices', W / 2, 164);

    // Card title (wrapped, up to 3 lines)
    ctx.fillStyle = '#edf0f7';
    ctx.font = '800 58px system-ui, sans-serif';
    const words = String(query).trim().split(/\s+/);
    const lines = []; let line = '';
    for (const w of words) {
      const t = line ? line + ' ' + w : w;
      if (ctx.measureText(t).width > W - 160 && line) { lines.push(line); line = w; } else line = t;
    }
    if (line) lines.push(line);
    if (lines.length > 3) { lines.length = 3; lines[2] = lines[2].replace(/\W*$/, '') + '…'; }
    const titleY = 300 - (lines.length - 1) * 34;
    lines.forEach((ln, i) => ctx.fillText(ln, W / 2, titleY + i * 70));

    const money = (v) => '$' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    // Big average price — shrink to fit the canvas width (4–5 digit prices
    // would otherwise overflow at a fixed size).
    const priceStr = money(stats.avg);
    let pf = 200;
    ctx.font = `800 ${pf}px system-ui, sans-serif`;
    while (ctx.measureText(priceStr).width > W - 120 && pf > 80) { pf -= 8; ctx.font = `800 ${pf}px system-ui, sans-serif`; }
    ctx.fillStyle = accent;
    ctx.fillText(priceStr, W / 2, 620);
    ctx.fillStyle = '#9aa3b2';
    ctx.font = '600 34px system-ui, sans-serif';
    ctx.fillText(`${stats.isSold ? 'Average of' : 'Average across'} ${stats.count} ${stats.isSold ? 'recent eBay sales' : 'live listings'}`, W / 2, 686);

    // Low / Median / High row
    const cells = [['Low', stats.min], ['Median', stats.median], ['High', stats.max]];
    const colW = 300, startX = W / 2 - colW, baseY = 820;
    cells.forEach(([k, v], i) => {
      const x = startX + i * colW;
      ctx.fillStyle = '#6f7a8c';
      ctx.font = '600 30px system-ui, sans-serif';
      ctx.fillText(k, x, baseY);
      ctx.fillStyle = '#edf0f7';
      ctx.font = '800 48px system-ui, sans-serif';
      ctx.fillText(money(v), x, baseY + 64);
    });

    // Footer CTA
    ctx.fillStyle = accent;
    ctx.font = '700 40px system-ui, sans-serif';
    ctx.fillText('Check any card’s value free', W / 2, 980);
    ctx.fillStyle = '#9aa3b2';
    ctx.font = '500 32px system-ui, sans-serif';
    ctx.fillText(location.host, W / 2, 1026);

    // Accent bar
    ctx.fillStyle = accent;
    ctx.fillRect(0, H - 12, W, 12);

    c.toBlob((b) => b ? resolve(b) : reject(new Error('toBlob failed')), 'image/png');
  });
}

var _checklistListSport = null;   // the sport the product list on screen is for

// The company that made a product (owner, Nov 2026: "when you click on a year
// it drops down into the different companies ... Panini, Topps, Onit"), from
// its brand and year. Brands changed hands: Donruss, Playoff and Score are
// Panini's from 2009/2010, Pinnacle's or Playoff's before; Bowman is Topps's
// from 1956; Stadium Club is Topps's.
function checklistMaker(p) {
  const b = String((p && (p.brand || p.name)) || '');
  const y = Number(p && p.year) || 0;
  if (/\bonit\b/i.test(b) || /\bonit\b/i.test(String(p && p.name))) return 'ONIT';
  if (/^bowman/i.test(b)) return y && y < 1956 ? 'Bowman Gum' : 'Topps';
  if (/^(topps|stadium club)/i.test(b)) return 'Topps';
  if (/^(upper deck|sp\b|spx)/i.test(b)) return 'Upper Deck';
  if (/^(fleer|flair|skybox|metal universe)/i.test(b)) return 'Fleer / SkyBox';
  if (/^pacific/i.test(b)) return 'Pacific';
  if (/^(pinnacle|score (select|summit|showcase))/i.test(b) || (/^score/i.test(b) && y < 1999)) return 'Score / Pinnacle';
  if (/^leaf/i.test(b)) return y >= 1999 && y <= 2008 ? 'Donruss / Playoff' : 'Leaf';
  if (/^(sage|press pass|classic\b|classic images|classic nfl|collector'?s edge|pro set|pro line|wild card|action packed|national chicle|kellogg|post\b|philadelphia)/i.test(b)) return 'Other makers';
  if (/^(donruss|playoff|score)/i.test(b)) return y && y < 2009 ? 'Donruss / Playoff' : 'Panini';
  return y >= 2009 || /^panini/i.test(b) ? 'Panini' : 'Other makers';
}
// The order companies are listed in a year: the biggest first, "Other" last.
function _checklistMakers(products) {
  const by = new Map();
  for (const p of products) {
    const m = checklistMaker(p);
    if (!by.has(m)) by.set(m, []);
    by.get(m).push(p);
  }
  // The owner's order: Panini, Topps, ONIT first, then the rest by size.
  const FIRST = ['Panini', 'Topps', 'ONIT', 'Upper Deck', 'Leaf'];
  const rank = (m) => (FIRST.includes(m) ? FIRST.indexOf(m) : m === 'Other makers' ? 99 : 50);
  return [...by.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1].length - a[1].length || a[0].localeCompare(b[0]));
}

async function loadChecklistProducts() {
  checklistProductGrid.innerHTML = '<div class="checklist-loading"><div class="spinner"></div><span>Loading checklists...</span></div>';
  const sport = activeSport();
  _checklistListSport = sport;
  try {
    const data = await fetchSportChecklists(sport);
    if (_checklistListSport !== sport) return;   // the sport changed while it loaded
    checklistProductGrid.innerHTML = '';

    // Group products by year
    const byYear = {};
    data.products.forEach(p => {
      const yr = p.year || 'Other';
      if (!byYear[yr]) byYear[yr] = [];
      byYear[yr].push(p);
    });

    // Sort years descending (newest first)
    const years = Object.keys(byYear).sort((a, b) => b - a);

    years.forEach((year, idx) => {
      const section = document.createElement('div');
      section.className = 'checklist-year-section';

      const header = document.createElement('button');
      header.className = 'checklist-year-header';
      // First year expanded by default
      if (idx === 0) header.classList.add('open');
      // Basketball runs in seasons: its 2023 products are the 2023-24 season.
      const yearLabel = sport === 'basketball' && /^\d{4}$/.test(year)
        ? `${year}-${String((+year + 1) % 100).padStart(2, '0')} season` : String(year);
      header.innerHTML = `
        <span class="checklist-year-label">${escHtml(yearLabel)}</span>
        <span class="checklist-year-count">${byYear[year].length} product${byYear[year].length !== 1 ? 's' : ''}</span>
        <span class="checklist-year-toggle">&#9662;</span>
      `;

      const body = document.createElement('div');
      body.className = 'checklist-year-body';
      if (idx === 0) body.classList.add('open');

      // A year opens onto its companies (Panini, Topps, ONIT...), each with its
      // own products. A year with one company shows its products at once.
      const makers = _checklistMakers(byYear[year]);
      const makeCard = (p) => {
        const card = document.createElement('div');
        card.className = 'checklist-product-card';
        // An unreleased product has no sets and no cards, so "0 sets / 0 cards"
        // would read as a broken row. Say what is actually true instead: the
        // publisher has not put the checklist out yet.
        const stats = p.unreleased
          ? `<span class="checklist-product-soon">Checklist not released yet</span>`
          : `<span>${p.setCount} sets</span>
              <span>${p.totalCards} cards</span>`;
        if (p.unreleased) card.classList.add('unreleased');
        card.innerHTML = `
          <div class="checklist-product-info">
            <h3>${escHtml(p.name)}</h3>
            <div class="checklist-product-stats">
              ${stats}
            </div>
          </div>
          <span class="checklist-product-arrow">&rarr;</span>
        `;
        card.addEventListener('click', () => loadProduct(p.id));
        return card;
      };
      makers.forEach(([maker, list]) => {
        const grid = document.createElement('div');
        grid.className = 'checklist-year-grid';
        list.forEach(p => grid.appendChild(makeCard(p)));
        if (makers.length === 1) { body.appendChild(grid); return; }
        const sec = document.createElement('div');
        sec.className = 'checklist-maker';
        const mh = document.createElement('button');
        mh.type = 'button';
        mh.className = 'checklist-maker-header';
        mh.innerHTML = `<span class="checklist-maker-name">${escHtml(maker)}</span>
          <span class="checklist-year-count">${list.length} product${list.length !== 1 ? 's' : ''}</span>
          <span class="checklist-year-toggle">&#9662;</span>`;
        grid.classList.add('checklist-maker-grid');
        mh.addEventListener('click', () => { mh.classList.toggle('open'); grid.classList.toggle('open'); });
        sec.appendChild(mh);
        sec.appendChild(grid);
        body.appendChild(sec);
      });
      header.addEventListener('click', () => {
        header.classList.toggle('open');
        body.classList.toggle('open');
      });
      section.appendChild(header);
      section.appendChild(body);
      checklistProductGrid.appendChild(section);
    });
  } catch (err) {
    checklistProductGrid.innerHTML = `<p class="checklist-error">Failed to load checklists: ${escHtml(err.message)}</p>`;
  }
}

// A product is unreleased when its file says so. The flag, not the empty set
// list, is the test: a product that failed to import is also empty, and the
// two should not read the same on screen.
function _isUnreleased(p) {
  return !!(p && p.unreleased);
}

// What the browser shows in place of the set list for an unreleased product.
// The note comes from the product file, so the wording is data the publisher
// timeline can change without a deploy.
function renderUnreleasedProduct() {
  const note = (checklistData && checklistData.note)
    || 'Checklist not released yet — it will be added here as soon as the publisher releases it.';
  checklistSets.innerHTML = `<p class="checklist-empty">${escHtml(note)}</p>`;
}

async function loadProduct(productId) {
  checklistProducts.classList.add('hidden');
  checklistBrowser.classList.remove('hidden');
  checklistSets.innerHTML = '<div class="checklist-loading"><div class="spinner"></div><span>Loading...</span></div>';

  try {
    checklistData = await fetchChecklistProduct(productId);
    checklistProductName.textContent = checklistData.name;
    // textContent, not innerHTML: the note is data, and data is never markup.
    const noteEl = document.getElementById('checklist-product-note');
    if (noteEl) {
      noteEl.textContent = checklistData.note || '';
      noteEl.classList.toggle('hidden', !checklistData.note);
    }
    checklistFilter = 'all';
    checklistTeamFilter = '';
    checklistVariantFilters = {};
    checklistSearch.value = '';
    document.querySelectorAll('.checklist-cat-tab').forEach(t => t.classList.toggle('active', t.dataset.cat === 'all'));
    populateTeamFilter();
    // Nothing to filter, search or render for a product whose checklist the
    // publisher has not put out yet. renderChecklistSets() would land on
    // "No matching cards found", which reads like the search went wrong.
    if (_isUnreleased(checklistData)) { renderUnreleasedProduct(); return; }
    renderChecklistSets();
  } catch (err) {
    checklistSets.innerHTML = `<p class="checklist-error">Failed to load: ${escHtml(err.message)}</p>`;
  }
}

function checklistBack() {
  checklistBrowser.classList.add('hidden');
  checklistProducts.classList.remove('hidden');
  checklistData = null;
}

function populateTeamFilter() {
  const select = document.getElementById('checklist-team-filter');
  if (!select || !checklistData) return;
  const teams = new Set();
  (checklistData.sets || []).forEach(s => (s.cards || []).forEach(c => { if (c.team) teams.add(c.team); }));
  const sorted = [...teams].sort();
  select.innerHTML = '<option value="">All Teams</option>' +
    sorted.map(t => `<option value="${escHtml(t)}">${escHtml(t)}</option>`).join('');
  select.value = '';
}

function filterChecklistByTeam(team) {
  checklistTeamFilter = team;
  renderChecklistSets();
}

// Category tabs
checklistCategoryTabs.addEventListener('click', (e) => {
  const tab = e.target.closest('.checklist-cat-tab');
  if (!tab) return;
  checklistFilter = tab.dataset.cat;
  document.querySelectorAll('.checklist-cat-tab').forEach(t => t.classList.toggle('active', t === tab));
  renderChecklistSets();
});

// Search
checklistSearch.addEventListener('input', () => renderChecklistSets());
checklistSearch.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); searchChecklistQuery(); }
});

function renderChecklistSets() {
  if (!checklistData) return;
  const q = checklistSearch.value.toLowerCase().trim();
  checklistSets.innerHTML = '';

  const filteredSets = checklistData.sets.filter(s => {
    if (checklistFilter !== 'all' && s.category !== checklistFilter) return false;
    if (checklistTeamFilter && !s.cards.some(c => c.team === checklistTeamFilter)) return false;
    if (!q) return true;
    // If searching, filter to sets that have matching cards
    return s.cards.some(c =>
      c.player.toLowerCase().includes(q) ||
      c.team.toLowerCase().includes(q) ||
      c.number.toLowerCase().includes(q)
    );
  });

  if (filteredSets.length === 0) {
    checklistSets.innerHTML = '<p class="checklist-empty">No matching cards found.</p>';
    return;
  }

  filteredSets.forEach(set => {
    const setEl = document.createElement('div');
    setEl.className = 'checklist-set';

    // Filter cards by search and team
    let cards = set.cards;
    if (checklistTeamFilter) cards = cards.filter(c => c.team === checklistTeamFilter);
    if (q) {
      cards = cards.filter(c =>
        c.player.toLowerCase().includes(q) ||
        c.team.toLowerCase().includes(q) ||
        c.number.toLowerCase().includes(q)
      );
    }

    const categoryBadge = set.category === 'autograph' ? '<span class="checklist-badge auto">AUTO</span>'
      : set.category === 'memorabilia' ? '<span class="checklist-badge memo">MEMO</span>'
      : set.category === 'insert' ? '<span class="checklist-badge insert">INSERT</span>'
      : '<span class="checklist-badge base">BASE</span>';

    // Parallels summary (clickable to filter)
    const setIdx = checklistData.sets.indexOf(set);
    const activeVariant = checklistVariantFilters[setIdx];
    const parallelsList = set.parallels.map(p => {
      const pr = p.printRun ? ` /${p.printRun}` : '';
      const isActive = activeVariant && activeVariant.name === p.name;
      const nameEsc = escHtml(p.name).replace(/'/g, "\\'");
      const printRunVal = p.printRun || '';
      return `<span class="checklist-parallel ${isActive ? 'checklist-parallel-active' : ''}" onclick="event.stopPropagation(); toggleVariantFilter(${setIdx}, '${nameEsc}', '${printRunVal}')">${escHtml(p.name)}${pr}</span>`;
    }).join('');

    // Detect if this set has per-card print runs
    const hasPrintRuns = cards.some(c => c.printRun);
    const setId = set.id || '';

    setEl.innerHTML = `
      <div class="checklist-set-header" onclick="toggleChecklistSet(this)">
        <div class="checklist-set-title-row">
          ${categoryBadge}
          <h3 class="checklist-set-name">${escHtml(set.name)}</h3>
          <span class="checklist-set-count">${cards.length}${q ? '/' + set.totalCards : ''} cards</span>
          ${activeVariant ? `<span class="checklist-variant-label">${escHtml(activeVariant.name)}${activeVariant.printRun ? ' /' + activeVariant.printRun : ''}</span>` : ''}
          <span class="checklist-set-toggle">&#9660;</span>
        </div>
        <div class="checklist-parallels-row">${parallelsList}</div>
      </div>
      <div class="checklist-set-body">
        <table class="checklist-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Player</th>
              <th>Team</th>
              ${hasPrintRuns || activeVariant?.printRun ? `<th class="cl-pr-header" data-set-id="${escHtml(setId)}" onclick="sortChecklistByPrintRun(this)">Print Run <span class="cl-sort-arrow">&#9660;</span></th>` : ''}
              <th class="cl-val-header">Est. Value</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${cards.map(c => {
              const playerEsc = escHtml(c.player).replace(/'/g, "\\'");
              const year = checklistData.year || '2025';
              const brand = escHtml(checklistData.brand || 'Bowman').replace(/'/g, "\\'");
              const setName = escHtml(set.name).replace(/'/g, "\\'");
              const category = set.category || 'base';
              const cardNum = escHtml(c.number).replace(/'/g, "\\'");
              const printRun = c.printRun ? String(c.printRun) : '';
              const cardNote = c.note ? escHtml(c.note).replace(/'/g, "\\'") : '';
              const variantLabel = activeVariant ? escHtml(activeVariant.name).replace(/'/g, "\\'") : '';
              const variantPR = activeVariant ? (activeVariant.printRun || '') : '';
              const alertVariant = activeVariant ? ` ${activeVariant.name}${activeVariant.printRun ? ' /' + activeVariant.printRun : ''}` : '';
              const alertQuery = `${c.player} ${year} ${checklistData.brand || 'Bowman'} ${set.name}${alertVariant}`.replace(/'/g, "\\'");
              // Show the variant's print run in the table when a variant filter is active
              const displayPR = activeVariant && activeVariant.printRun ? activeVariant.printRun : printRun;
              return `
              <tr data-print-run="${c.printRun || ''}" data-card-num="${c.number}">
                <td class="cl-num">${escHtml(c.number)}</td>
                <td class="cl-player"><a href="#" class="cl-player-link" onclick="event.preventDefault(); togglePlayerListings(this, '${playerEsc}', '${year}', '${brand}', '${setName}', '${category}', '${cardNum}', '${variantPR || printRun}')">${escHtml(c.player)}</a></td>
                <td class="cl-team">${escHtml(c.team)}</td>
                ${hasPrintRuns || activeVariant?.printRun ? `<td class="cl-printrun ${displayPR && parseInt(displayPR) <= 25 ? 'cl-pr-rare' : displayPR && parseInt(displayPR) <= 99 ? 'cl-pr-low' : ''}">${displayPR ? '/' + displayPR : ''}</td>` : ''}
                <td class="cl-value" data-cl-player="${escHtml(c.player)}" data-cl-year="${year}" data-cl-brand="${brand}" data-cl-setname="${escHtml(set.name)}" data-cl-variant="${variantLabel}" data-cl-print-run="${displayPR}"><span class="cl-val-loading">·</span></td>
                <td class="cl-action">
                  <button class="cl-coll-btn" onclick="event.stopPropagation(); addToCollectionFromChecklist('${playerEsc}', '${year}', '${brand}', '${setName}', '${variantLabel}', '${variantPR || printRun}', '${cardNum}', '${escHtml(c.team).replace(/'/g, "\\'")}', '${category}'); this.textContent='&#10003;'; this.classList.add('cl-coll-added')" title="Add to collection">+</button>
                  <button class="cl-alert-btn" onclick="event.stopPropagation(); addAlertForCard('${alertQuery}')" title="Track this card (Pro)">&#128276;</button>
                  <button class="cl-search-btn" onclick="searchFromChecklist('${playerEsc}', '${year}', '${brand}', '${setName}${variantLabel ? ' ' + variantLabel : ''}', '${category}')" title="Search eBay">&#128269;</button>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;

    checklistSets.appendChild(setEl);
  });
}

// ---- Checklist Value Estimation ----
const checklistValueCache = new Map();   // query → {value, confidence, count, ts}
const checklistSetPriceData = new Map(); // setKey → [{printRun, price}] for cross-parallel interpolation
const CL_CACHE_TTL = 30 * 60 * 1000;
let clValueQueue = [];
let clQueueRunning = false;

function toggleChecklistSet(header) {
  const setEl = header.parentElement;
  setEl.classList.toggle('expanded');
  if (setEl.classList.contains('expanded')) { loadChecklistSetValues(setEl); _clSeatAd(setEl); }
}

// The checklist ad (owner, Oct 2026): a strip after the 25th card of the first
// long set opened. Asked of Google once per product; filtering redraws the
// tables, and opening a set again puts the same strip back rather than asking
// again. Only an opened set gets it: Google cannot fill a hidden slot.
const CL_AD_SLOT = '5664392157';
const CL_AD_AFTER = 25;
let _clAd = { data: null, el: null };
function _clSeatAd(setEl) {
  if (_adFree() || !setEl) return;
  if (_clAd.data !== checklistData) _clAd = { data: checklistData, el: null };
  if (_clAd.el && _clAd.el.isConnected) return;         // already showing in an open set
  const rows = setEl.querySelectorAll('.checklist-table tbody tr:not(.cl-ad-row)');
  if (rows.length < CL_AD_AFTER + 1) return;             // a short set stays clean
  const cols = setEl.querySelectorAll('.checklist-table thead th').length || 6;
  const fresh = !_clAd.el;
  if (fresh) {
    const tr = document.createElement('tr');
    tr.className = 'cl-ad-row';
    tr.innerHTML = `<td colspan="${cols}"><div class="cl-ad" aria-label="Advertisement">${AD_LABEL}`
      + `<ins class="adsbygoogle cl-ad-ins" data-ad-client="${ADSENSE_CLIENT}" data-ad-slot="${CL_AD_SLOT}" data-ad-format="horizontal"></ins></div></td>`;
    _clAd.el = tr;
  } else {
    const td = _clAd.el.querySelector('td');
    if (td) td.colSpan = cols;
  }
  rows[CL_AD_AFTER - 1].after(_clAd.el);
  if (fresh) { try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) { /* blocked: the strip collapses */ } }
}

function loadChecklistSetValues(setEl) {
  setEl.querySelectorAll('.cl-value[data-cl-player]').forEach(cell => {
    if (cell.dataset.loaded) return;
    cell.dataset.loaded = '1';
    const { clPlayer, clYear, clBrand, clSetname, clVariant, clPrintRun } = cell.dataset;
    const query = [clPlayer, clYear, clBrand, clSetname, clVariant].filter(Boolean).join(' ');
    const setKey = `${clPlayer}|${clYear}|${clBrand}|${clSetname}`;
    enqueueClValue(query, cell, setKey, clPrintRun ? parseInt(clPrintRun) : null);
  });
}

function enqueueClValue(query, cell, setKey, printRun) {
  clValueQueue.push(async () => {
    const cached = checklistValueCache.get(query);
    if (cached && Date.now() - cached.ts < CL_CACHE_TTL) {
      applyClValue(cell, cached, setKey, printRun);
      return;
    }
    try {
      const res = await fetch(`/api/search?${new URLSearchParams({ q: query, limit: '10', mode: 'sold' })}`);
      if (!res.ok) { applyClValue(cell, null, setKey, printRun); return; }
      const data = await res.json();
      const prices = (data.results || []).map(r => parseFloat(r.price)).filter(p => p > 0);
      if (prices.length) {
        const value = clMedian(prices);
        const result = { value, confidence: 'high', count: prices.length, ts: Date.now() };
        checklistValueCache.set(query, result);
        if (printRun) {
          const arr = checklistSetPriceData.get(setKey) || [];
          if (!arr.find(d => d.printRun === printRun)) arr.push({ printRun, price: value });
          checklistSetPriceData.set(setKey, arr);
        }
        applyClValue(cell, result, setKey, printRun);
      } else {
        checklistValueCache.set(query, { value: null, ts: Date.now() });
        applyClValue(cell, null, setKey, printRun);
      }
    } catch { applyClValue(cell, null, setKey, printRun); }
  });
  runClQueue();
}

async function runClQueue() {
  if (clQueueRunning) return;
  clQueueRunning = true;
  while (clValueQueue.length) {
    await clValueQueue.shift()();
    await new Promise(r => setTimeout(r, 450));
  }
  clQueueRunning = false;
}

function clMedian(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function applyClValue(cell, result, setKey, printRun) {
  if (!cell.isConnected) return;
  if (result?.value) {
    const cls = result.confidence === 'high' ? 'cl-val-real' : result.confidence === 'medium' ? 'cl-val-est' : 'cl-val-low';
    cell.innerHTML = `<span class="cl-value-amt ${cls}" title="${result.count || ''} sales">$${result.value.toFixed(2)}</span>`;
    return;
  }
  if (printRun) {
    const known = checklistSetPriceData.get(setKey) || [];
    const est = estimateByPrintRun(printRun, known);
    if (est) {
      const cls = est.confidence === 'medium' ? 'cl-val-est' : 'cl-val-low';
      const tip = `Estimated from ${known.length} related parallel${known.length !== 1 ? 's' : ''}`;
      cell.innerHTML = `<span class="cl-value-amt ${cls}" title="${tip}">~$${est.value.toFixed(2)}</span>`;
      return;
    }
  }
  cell.innerHTML = `<span class="cl-val-na">—</span>`;
}

// Log-linear regression on print run vs price (log-log space).
// α ≈ 0.65 reflects empirical sports-card scarcity premium (scarcer prints
// command a premium that scales as a power law, not linearly).
function estimateByPrintRun(targetPR, known) {
  const valid = known.filter(d => d.printRun > 0 && d.price > 0 && d.printRun !== targetPR);
  if (!valid.length) return null;
  if (valid.length === 1) {
    const { printRun: bPR, price: bPrice } = valid[0];
    return { value: bPrice * Math.pow(bPR / targetPR, 0.65), confidence: 'low' };
  }
  const xs = valid.map(d => Math.log(d.printRun));
  const ys = valid.map(d => Math.log(d.price));
  const n = valid.length, xm = xs.reduce((a, b) => a + b) / n, ym = ys.reduce((a, b) => a + b) / n;
  const slope = xs.reduce((s, x, i) => s + (x - xm) * (ys[i] - ym), 0) / xs.reduce((s, x) => s + (x - xm) ** 2, 0);
  return { value: Math.exp(slope * Math.log(targetPR) + (ym - slope * xm)), confidence: 'medium' };
}

// Toggle variant/parallel filter for a set
function toggleVariantFilter(setIdx, variantName, printRun) {
  const current = checklistVariantFilters[setIdx];
  if (current && current.name === variantName) {
    // Clicking the same variant again clears the filter
    delete checklistVariantFilters[setIdx];
  } else {
    checklistVariantFilters[setIdx] = { name: variantName, printRun: printRun || '' };
  }
  renderChecklistSets();
}

// Sort checklist table by print run
function sortChecklistByPrintRun(thEl) {
  const table = thEl.closest('table');
  const tbody = table.querySelector('tbody');
  const rows = Array.from(tbody.querySelectorAll('tr'));
  const arrow = thEl.querySelector('.cl-sort-arrow');

  // Toggle sort direction
  const currentDir = thEl.dataset.sortDir || 'none';
  let newDir;
  if (currentDir === 'none' || currentDir === 'desc') {
    newDir = 'asc'; // Low print run first (most rare)
  } else {
    newDir = 'desc'; // High print run first
  }
  thEl.dataset.sortDir = newDir;
  arrow.innerHTML = newDir === 'asc' ? '&#9650;' : '&#9660;';
  arrow.classList.add('cl-sort-active');

  rows.sort((a, b) => {
    const prA = parseInt(a.dataset.printRun) || 99999;
    const prB = parseInt(b.dataset.printRun) || 99999;
    if (newDir === 'asc') return prA - prB;
    return prB - prA;
  });

  rows.forEach(r => tbody.appendChild(r));
}

// Search eBay using whatever is typed in the checklist search bar
function searchChecklistQuery() {
  const q = checklistSearch.value.trim();
  if (!q || q.length < 2) return;
  // Prepend year + brand for context if not already present
  const year = checklistData?.year || '2025';
  const brand = checklistData?.brand || '';
  const hasYear = /\b20\d{2}\b/.test(q);
  const query = hasYear ? q : `${year} ${brand} ${q}`.trim();
  input.value = query;
  switchView('search');
  addRecentSearch(query);
  fetchDirectSearch(query);
}

function searchFromChecklist(player, year, brand, setName, category) {
  const query = buildChecklistQuery(player, year, brand, setName, category);
  input.value = query;
  switchView('search');
  addRecentSearch(query);
  fetchDirectSearch(query);
}

function buildChecklistQuery(player, year, brand, setName, category, printRun) {
  // For base/base-variant sets, just use year + brand + player
  if (!category || category === 'base') {
    // If card has individual print run (Season Stat Line, Jersey Number), include it
    if (printRun) {
      return `${year} ${brand} ${player} /${printRun}`;
    }
    return `${year} ${brand} ${player}`;
  }
  // For autographs, memorabilia, inserts — include the set name for specificity
  // Clean up set name: remove redundant brand name, "Checklist" etc.
  let setLabel = setName || '';
  setLabel = setLabel.replace(/Checklist/gi, '').trim();
  let q = `${year} ${brand} ${setLabel} ${player}`;
  if (printRun) {
    q += ` /${printRun}`;
  }
  return q;
}

// ---- Inline Player Listings in Checklist ----
let activePlayerPanel = null;
// The words a seller would use for the product. Every ONIT product carries
// the brand "ONIT Athlete", but listings say "Onit", plus the line when it is
// not the team set ("Onit Gravity", "Onit Black").
function checklistSearchBrand(data, brand) {
  const name = String((data && data.name) || '');
  if (/^ONIT/i.test(String(brand || '')) || /\bONIT\b/i.test(name)) {
    const line = (/\bONIT (Gravity|Black|Timeless)\b/i.exec(name) || [])[1];
    return line ? `Onit ${line}` : 'Onit';
  }
  return brand;
}

// A set's name as a seller would write it: no "(/15)", no "Checklist", no
// "Standard" (the plain version is the default), no "(2)" from a heading
// printed twice.
function checklistSetWords(setName) {
  return String(setName || '')
    .replace(/\([^)]*\)/g, ' ').replace(/\b(Checklist|Standard)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
}

// The searches to try for one checklist card, most exact first. eBay returns
// only listings with every word, so the full card name often finds nothing;
// each step drops words a seller is least likely to have typed: the set name,
// then the year. The panel says when it fell back.
function checklistQueryLadder(player, year, brand, setName, category, printRun) {
  const b = checklistSearchBrand(typeof checklistData !== 'undefined' ? checklistData : null, brand);
  const set = checklistSetWords(setName);
  const pr = printRun ? ` /${printRun}` : '';
  const steps = [];
  if (category && category !== 'base' && set) steps.push(`${year} ${b} ${set} ${player}${pr}`);
  steps.push(`${year} ${b} ${player}${pr}`);
  if (pr) steps.push(`${year} ${b} ${player}`);
  steps.push(`${b} ${player}`);
  const seen = new Set();
  return steps.map(q => q.replace(/\s+/g, ' ').trim()).filter(q => q && !seen.has(q.toLowerCase()) && seen.add(q.toLowerCase()));
}


function togglePlayerListings(linkEl, player, year, brand, setName, category, cardNum, printRun) {
  const row = linkEl.closest('tr');
  const existingPanel = row.nextElementSibling;

  // If already open for this player, close it
  if (existingPanel && existingPanel.classList.contains('cl-listings-row')) {
    existingPanel.remove();
    linkEl.classList.remove('cl-player-active');
    if (activePlayerPanel === existingPanel) activePlayerPanel = null;
    return;
  }

  // Close any other open panel
  if (activePlayerPanel) {
    const prevLink = activePlayerPanel.previousElementSibling?.querySelector('.cl-player-active');
    if (prevLink) prevLink.classList.remove('cl-player-active');
    activePlayerPanel.remove();
    activePlayerPanel = null;
  }

  linkEl.classList.add('cl-player-active');

  // Create the expandable row
  const panelRow = document.createElement('tr');
  panelRow.className = 'cl-listings-row';
  const td = document.createElement('td');
  // Span all columns: #, Player, Team, (Print Run if present), Action
  const headerCols = row.closest('table').querySelectorAll('thead th').length;
  td.colSpan = headerCols;
  td.className = 'cl-listings-cell';

  const query = checklistQueryLadder(player, year, brand, setName, category, printRun);
  const subtitle = (setName && category !== 'base') ? setName : (printRun ? setName : '');
  const printRunLabel = printRun ? ` /${printRun}` : '';

  const subtitleHtml = subtitle ? `<span class="cl-listings-subtitle">${escHtml(subtitle)}${printRunLabel ? ' <span class="cl-listings-printrun">' + escHtml(printRunLabel) + '</span>' : ''}</span>` : '';
  td.innerHTML = `
    <div class="cl-listings-panel">
      <div class="cl-listings-header">
        <div class="cl-listings-title-group">
          <h4 class="cl-listings-title">${escHtml(player)}</h4>
          ${subtitleHtml}
        </div>
        <div class="cl-listings-tabs">
          <button class="cl-listings-tab active" data-lmode="forsale">For Sale</button>
          <button class="cl-listings-tab" data-lmode="sold">Sold</button>
        </div>
        <button class="cl-listings-close" title="Close">&times;</button>
      </div>
      <div class="cl-listings-body">
        <div class="cl-listings-loading"><div class="spinner"></div><span>Searching eBay...</span></div>
      </div>
    </div>
  `;

  panelRow.appendChild(td);
  row.after(panelRow);
  activePlayerPanel = panelRow;

  // Tab switching
  const tabs = td.querySelectorAll('.cl-listings-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      fetchPlayerListings(td, query, tab.dataset.lmode);
    });
  });

  // Close button
  td.querySelector('.cl-listings-close').addEventListener('click', () => {
    linkEl.classList.remove('cl-player-active');
    panelRow.remove();
    if (activePlayerPanel === panelRow) activePlayerPanel = null;
  });

  // Fetch for-sale by default
  fetchPlayerListings(td, query, 'forsale');
}

// Generate reasoning text from listing results
function generateListingReasoning(results, isSold, serial) {
  const prices = results.map(r => parseFloat(r.price)).filter(p => !isNaN(p));
  if (prices.length === 0) return '';

  const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const spread = high - low;
  const spreadPct = avg > 0 ? ((spread / avg) * 100) : 0;

  const lines = [];

  // Price range insight
  if (prices.length >= 2) {
    if (spreadPct < 20) {
      lines.push(`Tight pricing — most listings clustered around $${avg.toFixed(2)}.`);
    } else if (spreadPct < 50) {
      lines.push(`Moderate spread ($${low.toFixed(2)}–$${high.toFixed(2)}).`);
    } else {
      lines.push(`Wide price range ($${low.toFixed(2)}–$${high.toFixed(2)}) — condition or variant differences likely.`);
    }
  }

  // Market activity
  if (isSold) {
    if (results.length >= 8) {
      lines.push('Active market with strong recent sales volume.');
    } else if (results.length >= 3) {
      lines.push('Moderate sales activity.');
    } else {
      lines.push('Limited recent sales — harder to pin down value.');
    }
  } else {
    if (results.length >= 10) {
      lines.push('Plenty of supply available — buyers have options.');
    } else if (results.length <= 2) {
      lines.push('Very low supply — could command a premium.');
    }
  }

  // Print run context
  if (serial) {
    const pr = parseInt(serial, 10);
    if (pr <= 10) {
      lines.push(`Numbered /${pr} — extremely limited, expect premium pricing.`);
    } else if (pr <= 25) {
      lines.push(`Numbered /${pr} — low print run, scarce card.`);
    } else if (pr <= 99) {
      lines.push(`Numbered /${pr} — short print parallel.`);
    } else if (pr <= 199) {
      lines.push(`Numbered /${pr} — mid-tier numbered parallel.`);
    }
  }

  // Value call
  if (isSold && prices.length >= 3) {
    const median = [...prices].sort((a, b) => a - b)[Math.floor(prices.length / 2)];
    lines.push(`Fair market value is around $${median.toFixed(2)} (median sale).`);
  } else if (!isSold && prices.length >= 2) {
    lines.push(`Best available price is $${low.toFixed(2)}.`);
  }

  return lines.join(' ');
}

// Build a single listing card for checklist inline results
function buildClListingCard(item, mode, opts = {}) {
  const price = item.price ? `$${parseFloat(item.price).toFixed(2)}` : 'N/A';
  const dateStr = item.soldDate
    ? new Date(item.soldDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    : '';
  const isSold = mode === 'sold';
  const badge = isSold
    ? '<span class="cl-item-badge sold">SOLD</span>'
    : '<span class="cl-item-badge forsale">FOR SALE</span>';
  const buyOptBadge = isSold ? '' : buyingOptionBadgeHtml(item);
  const imgHtml = item.imageUrl
    ? `<img src="${escHtml(item.imageUrl)}" alt="" loading="lazy" />`
    : `<div class="cl-item-noimg">&#127944;</div>`;
  return `
    <a class="cl-listing-item" href="${escHtml(epnUrl(item.itemUrl))}" target="_blank" rel="noopener noreferrer">
      <div class="cl-item-img">${imgHtml}</div>
      <div class="cl-item-info">
        <span class="cl-item-price">${price}</span>
        ${opts.showPrintRun ? printRunBadgeHtml(item.title) : ''}
        ${badge}
        ${buyOptBadge}
        ${dateStr ? `<span class="cl-item-date">${dateStr}</span>` : ''}
        ${EBAY_TAG}
      </div>
    </a>
  `;
}

// ---- Global Account Sync ----
// Mirrors the per-user portfolio/watchlist/etc. blobs to the account via
// /api/user/data so accounts are portable across devices. The data still
// lives in localStorage on each device — sync pushes changes up (debounced),
// pulls on page load, sign-in, and whenever the page comes back into view,
// and merges another device's changes in rather than overwriting them (each
// push names the account revision it was built on; see _syncPushOnce).
// Anonymous users are untouched: with no session token, every helper here
// exits silently.
const USER_SYNC_KEYS = [
  'cardHuddleCollection',
  'cardHuddleInventory',
  'cardHuddleWatchlist',
  'cardHuddleCompletion',
  'cardHuddleSellerListings',
  'cardHuddleShowcase',
  'cardHuddleShowcaseSettings',
  'cardHuddleCharacter',
  'cardHuddleBoothLayout',
  'cardHuddleBoothHidden',
  'cardHuddlePortfolioHistory',
  'chSports',
];
const USER_SYNC_DEBOUNCE_MS = 800;
// What this device and the account last agreed on: { owner, rev, data }. A
// merge needs it to tell "changed here" from "changed on another device"
// (and "deleted there" from "added here").
const USER_SYNC_BASE_KEY = 'cardHuddleSyncBase';
// An open page checks for another device's saves this often while visible,
// and whenever it comes back into view. A check that finds nothing new costs
// the server one tiny read.
const USER_SYNC_POLL_MS = 60 * 1000;
const USER_SYNC_MIN_GAP_MS = 5 * 1000;
// `var`, not `let`, deliberately: these are read by functions that can run
// before this part of the script has been evaluated, and `let` would throw
// there (the temporal dead zone) where `var` reads as undefined.
var _userSyncEnabled = false;     // gates push so the initial pull doesn't echo back
var _syncPushOk = null;           // outcome of the last push, for callers that must know
var _userSyncTimer = null;
var _syncTooBigWarned = false;    // one-shot notice when the account blob is over the cap
var _syncQueue = null;            // pulls and pushes run one at a time
var _syncLastPull = 0;
var _syncWatching = false;

function _userSyncPayload() {
  const data = {};
  for (const key of USER_SYNC_KEYS) {
    const raw = localStorage.getItem(key);
    if (raw == null) continue;
    try { data[key] = JSON.parse(raw); }
    catch (_) { /* skip malformed */ }
  }
  return data;
}

function _syncValueEmpty(v) {
  if (v == null) return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object') return Object.keys(v).length === 0;
  return false;
}

function _syncSame(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function _syncOwner() { const u = getCurrentUser(); return u ? String(u).toLowerCase() : null; }

function _syncBaseGet() {
  try { return JSON.parse(localStorage.getItem(USER_SYNC_BASE_KEY) || 'null'); }
  catch (_) { return null; }
}
// The base for the account signed in now; another account's is no base at all.
function _syncBaseFor() {
  const b = _syncBaseGet();
  if (!b || typeof b !== 'object' || !Number.isFinite(b.rev)) return null;
  return b.owner === _syncOwner() ? b : null;
}
function _syncBaseSet(rev, data) {
  try { localStorage.setItem(USER_SYNC_BASE_KEY, JSON.stringify({ owner: _syncOwner(), rev, data })); }
  catch (_) {
    // Out of room. A stale base would make the next merge misread what
    // changed, so keep none: the next merge falls back to the no-base rule.
    try { localStorage.removeItem(USER_SYNC_BASE_KEY); } catch (__) {}
  }
}

// A three-way merge of two versions of a list, by key: what either side added
// is kept, what either side removed goes, unless the other side changed it
// since (an edit outlives a delete). `pick` settles an entry both still have.
function _syncListMerge(B, L, S, keyOf, pick) {
  B = Array.isArray(B) ? B : []; L = Array.isArray(L) ? L : []; S = Array.isArray(S) ? S : [];
  const map = (arr) => { const m = new Map(); for (const x of arr) m.set(keyOf(x), x); return m; };
  const bm = map(B), lm = map(L), sm = map(S);
  const out = [];
  const seen = new Set();
  for (const x of L.concat(S)) {
    const k = keyOf(x);
    if (seen.has(k)) continue;
    seen.add(k);
    const b = bm.get(k), l = lm.get(k), s = sm.get(k);
    let v;
    if (l !== undefined && s !== undefined) v = pick ? pick(b, l, s) : (_syncSame(l, b) ? s : l);
    else {
      const one = l !== undefined ? l : s;
      v = (b === undefined || !_syncSame(one, b)) ? one : undefined;
    }
    if (v !== undefined) out.push(v);
  }
  return out;
}

// The inventory, merged card by card. Two devices that each added cards keep
// both sets; a card deleted on one and untouched on the other goes; a card
// edited on both keeps the later edit (updatedAt). Logs are merged entry by
// entry, and the wallet takes both devices' changes: base + each one's delta.
function _invSyncMerge(B, L, S) {
  const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
  if (!isObj(L) || !isObj(S)) return L;
  if (!isObj(B)) B = {};
  const byId = (x) => (x && x.id) || JSON.stringify(x);
  const newestFirst = (a, b) => (Number(b && b.at) || 0) - (Number(a && a.at) || 0);
  const out = { ...S, ...L };
  out.items = _syncListMerge(B.items, L.items, S.items, byId, (b, l, s) =>
    _syncSame(l, b) ? s : _syncSame(s, b) ? l
      : ((Number(s.updatedAt) || 0) > (Number(l.updatedAt) || 0) ? s : l));
  out.moves = _syncListMerge(B.moves, L.moves, S.moves, (x) => JSON.stringify(x)).sort(newestFirst);
  out.history = _syncListMerge(B.history, L.history, S.history, byId).sort(newestFirst);
  out.walletLog = _syncListMerge(B.walletLog, L.walletLog, S.walletLog, byId).sort(newestFirst);
  const locs = _syncListMerge(B.locations, L.locations, S.locations, (x) => String(x));
  out.locations = locs.length ? locs : (L.locations || S.locations);
  out.netWorthHistory = _syncListMerge(B.netWorthHistory, L.netWorthHistory, S.netWorthHistory, (x) => x && x.d)
    .sort((a, b) => String(a && a.d).localeCompare(String(b && b.d)));
  const bw = Number(B.wallet) || 0;
  out.wallet = Math.max(0, Math.round(((Number(L.wallet) || 0) + (Number(S.wallet) || 0) - bw) * 100) / 100);
  return out;
}

// Merge the account's copy (server) into this device's (local), given what
// they last agreed on (base, or null when this device has no record of it).
function _userSyncMerge(base, local, server) {
  const out = {};
  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  for (const key of USER_SYNC_KEYS) {
    const L = has(local, key) ? local[key] : undefined;
    const S = has(server, key) ? server[key] : undefined;
    let v;
    if (!base) {
      // No record of what was agreed: a first sync on this device. The
      // account wins, except that an empty value there is far more likely to
      // mean "never written" than "cleared on purpose", and letting it win
      // would destroy the only copy of what this device holds.
      v = (S === undefined || (_syncValueEmpty(S) && !_syncValueEmpty(L))) ? L : S;
      // Two inventories that grew apart (sync used to stop after a reload, so
      // a phone and a laptop each kept their own) are combined, not one
      // dropped: every card either has is kept. The wallet is the account's —
      // with nothing to say where the two balances last agreed, adding them
      // would count the same money twice.
      if (key === 'cardHuddleInventory' && !_syncValueEmpty(L) && !_syncValueEmpty(S)
          && S && typeof S === 'object' && !Array.isArray(S)) {
        v = _invSyncMerge({ wallet: L && L.wallet }, L, S);
      }
    } else {
      const B = has(base, key) ? base[key] : undefined;
      if (_syncSame(L, B)) v = S;                 // unchanged here: take theirs
      else if (_syncSame(S, B)) v = L;            // unchanged there: keep ours
      else if (key === 'cardHuddleInventory') v = _invSyncMerge(B, L, S);
      else if (Array.isArray(L) && Array.isArray(S) && L.concat(S).every(x => x && x.id != null)) {
        v = _syncListMerge(B, L, S, (x) => x.id);
      } else v = L;                               // both changed, no finer grain: the later write
    }
    if (v !== undefined) out[key] = v;
  }
  return out;
}

// Take the account's copy at `rev`: merge it into this device's data, record
// it as the new base, and redraw if anything here changed. True when the
// merge holds something the account does not have yet, to be pushed.
function _syncTakeServer(rev, server) {
  server = (server && typeof server === 'object') ? server : {};
  const base = _syncBaseFor();
  const local = _userSyncPayload();
  const merged = _userSyncMerge(base ? base.data : null, local, server);
  let changedHere = false;
  for (const key of USER_SYNC_KEYS) {
    const has = Object.prototype.hasOwnProperty.call(merged, key);
    if (_syncSame(has ? merged[key] : undefined, local[key])) continue;
    changedHere = true;
    if (has) localStorage.setItem(key, JSON.stringify(merged[key]));
    else localStorage.removeItem(key);
  }
  _syncBaseSet(rev, server);
  if (changedHere) _userSyncRerender();
  return USER_SYNC_KEYS.some(key => !_syncSame(merged[key], server[key]));
}

function _syncSerial(fn) {
  const prev = _syncQueue || Promise.resolve();
  const next = prev.then(fn, fn);
  _syncQueue = next.catch(() => {});
  return next;
}

async function _syncPushOnce() {
  if (typeof _diagMark === 'function') _diagMark('sync-push');
  const token = (typeof getSessionToken === 'function') ? getSessionToken() : null;
  if (!token) return;
  // A push built on an old revision is refused with the account's current
  // copy; merge it in and try again. Three rounds is plenty: each one only
  // loses if another device saved in the same second.
  for (let attempt = 0; attempt < 3; attempt++) {
    const base = _syncBaseFor();
    const payload = _userSyncPayload();
    let res;
    try {
      res = await fetch('/api/user/data', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ data: payload, baseRev: base ? base.rev : null }),
      });
    } catch (err) {
      _syncPushOk = false;
      console.warn('[sync] push failed:', err && err.message);
      return;
    }
    if (res.ok) {
      const body = await res.json().catch(() => ({}));
      if (body && Number.isFinite(body.rev)) _syncBaseSet(body.rev, payload);
      _syncPushOk = true;
      _syncTooBigWarned = false; // healthy again
      return;
    }
    if (res.status === 409) {
      const body = await res.json().catch(() => null);
      if (!body || !Number.isFinite(body.rev)) break;
      if (!_syncTakeServer(body.rev, body.data)) { _syncPushOk = true; return; }
      continue;
    }
    _syncPushOk = false;
    if (res.status === 413) {
      // Blob over the 1MB cap — sync is silently failing for EVERYTHING
      // (inventory included). Tell the user once so it's not a mystery.
      console.warn('[sync] push rejected (413): account data over the size cap');
      if (!_syncTooBigWarned && typeof showPortfolioToast === 'function') {
        _syncTooBigWarned = true;
        showPortfolioToast('Your data got too large to sync across devices. Remove some photos, or Reset inventory, to restore syncing.');
      }
    } else {
      console.warn('[sync] push failed HTTP', res.status);
    }
    return;
  }
  _syncPushOk = false;
}

async function pushUserDataNow() {
  return _syncSerial(_syncPushOnce);
}

// Fetch another device's saves, if there are any, and merge them in.
async function pullUserData() {
  return _syncSerial(async () => {
    const token = (typeof getSessionToken === 'function') ? getSessionToken() : null;
    if (!token) return;
    _syncLastPull = Date.now();
    const base = _syncBaseFor();
    const res = await fetch('/api/user/data' + (base ? `?since=${encodeURIComponent(base.rev)}` : ''),
                            { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return;
    const body = await res.json();
    if (!body || body.unchanged) return;
    const rev = Number.isFinite(body.rev) ? body.rev : 0;
    if (_syncTakeServer(rev, body.data)) await _syncPushOnce();
  });
}

// Push right now, skipping the debounce, and report whether the server
// actually took it. For writes that other people are meant to see, "probably
// synced in a second" isn't good enough — the caller needs to know.
async function flushPushUserData() {
  if (_userSyncTimer) { clearTimeout(_userSyncTimer); _userSyncTimer = null; }
  if (!_userSyncEnabled) return false;
  if (!getSessionToken()) return false;
  await pushUserDataNow();
  return _syncPushOk === true;
}

// Save-paths call this on every mutation. Coalesces a burst of writes
// (e.g. bulk-toggling 30 checkboxes in Set Completion) into one PUT.
function schedulePushUserData() {
  if (!_userSyncEnabled) return;
  if (_userSyncTimer) clearTimeout(_userSyncTimer);
  _userSyncTimer = setTimeout(() => { _userSyncTimer = null; pushUserDataNow(); }, USER_SYNC_DEBOUNCE_MS);
}

function _userSyncRerender() {
  // Re-render anything that reads from the synced keys, so a fresh device
  // immediately shows the pulled-down data instead of stale empty state.
  try { if (typeof renderPortfolio === 'function') renderPortfolio(); } catch (_) {}
  try { if (typeof renderWatchlist === 'function') renderWatchlist(); } catch (_) {}
  try { if (typeof renderMyListings === 'function') renderMyListings(); } catch (_) {}
  try { if (typeof refreshRainbowPageFromSync === 'function') refreshRainbowPageFromSync(); } catch (_) {}
  try { if (typeof renderInventory === 'function') renderInventory(); } catch (_) {}
  // Sports chosen on another device: switch, and don't ask this one again.
  try {
    applySport();
    const picker = document.getElementById('sports-picker');
    if (_sportsSaved() && picker && !picker.classList.contains('hidden')) { picker.classList.add('hidden'); maybeStartTour(); }
  } catch (_) {}
}

// A page left open (a phone's home-screen app can stay open for days) checks
// for other devices' saves when it comes back into view, and every minute
// while it is on screen.
function _syncMaybePull() {
  if (!_userSyncEnabled || !getSessionToken()) return;
  if (document.visibilityState === 'hidden') return;
  if (Date.now() - _syncLastPull < USER_SYNC_MIN_GAP_MS) return;
  pullUserData().catch(err => console.warn('[sync] pull failed:', err && err.message));
}
function _syncWatch() {
  if (_syncWatching) return;
  _syncWatching = true;
  document.addEventListener('visibilitychange', _syncMaybePull);
  window.addEventListener('focus', _syncMaybePull);
  window.addEventListener('online', _syncMaybePull);
  setInterval(_syncMaybePull, USER_SYNC_POLL_MS);
}

async function enableUserSync() {
  const token = (typeof getSessionToken === 'function') ? getSessionToken() : null;
  if (!token) return;
  _userSyncEnabled = false; // hold ongoing push off until pull resolves
  // Data left on this device by a different account that signed in here
  // before is that account's, not this one's: never merge it in.
  const prior = _syncBaseGet();
  const me = _syncOwner();
  if (prior && prior.owner && me && prior.owner !== me) {
    for (const key of USER_SYNC_KEYS) localStorage.removeItem(key);
    localStorage.removeItem(USER_SYNC_BASE_KEY);
    _userSyncRerender();
  }
  try {
    await pullUserData();
  } catch (err) {
    console.warn('[sync] pull failed:', err && err.message);
  } finally {
    _userSyncEnabled = true;
    _syncWatch();
  }
}

function disableUserSync() {
  _userSyncEnabled = false;
  if (_userSyncTimer) { clearTimeout(_userSyncTimer); _userSyncTimer = null; }
}

// A page opened while already signed in syncs too. Only signing in used to
// turn sync on, so after the first reload a device stopped both sending its
// changes and receiving anyone else's. After DOMContentLoaded, so everything
// above has been evaluated.
document.addEventListener('DOMContentLoaded', () => {
  if (getSessionToken()) enableUserSync().catch(err => console.warn('[sync] init failed:', err && err.message || err));
});

// ---- Collection & Portfolio (localStorage) ----
function getCollection() {
  try { return JSON.parse(localStorage.getItem('cardHuddleCollection') || '[]'); }
  catch { return []; }
}
function saveCollection(coll) {
  localStorage.setItem('cardHuddleCollection', JSON.stringify(coll));
  schedulePushUserData();
}

function initCollectionView() {
  const gate = document.getElementById('collection-gate');
  const content = document.getElementById('collection-content');
  if (gate) gate.classList.add('hidden');
  if (content) content.classList.remove('hidden');
  renderPortfolio();
}


function switchChecklistSubtab(tab) {
  document.querySelectorAll('.checklist-subtab').forEach(b => b.classList.toggle('active', b.dataset.cltab === tab));
  document.getElementById('checklist-pane-browse').classList.toggle('hidden', tab !== 'browse');
  document.getElementById('checklist-pane-completion').classList.toggle('hidden', tab !== 'completion');
  if (tab === 'completion') loadCompletionProducts();
}

function renderPortfolio() {
  // My Cards was removed (Inventory replaced it). This survives only for the
  // account-sync rerender hook; no-op when its DOM is gone.
  if (!document.getElementById('portfolio-total-cards')) return;
  const coll = getCollection();
  document.getElementById('portfolio-total-cards').textContent = coll.length;
  const totalCost = coll.reduce((s, c) => s + (c.purchasePrice || 0), 0);
  const totalValue = coll.reduce((s, c) => s + (c.estValue || c.purchasePrice || 0), 0);
  const gainLoss = totalValue - totalCost;
  document.getElementById('portfolio-total-cost').textContent = `$${totalCost.toFixed(2)}`;
  document.getElementById('portfolio-total-value').textContent = `$${totalValue.toFixed(2)}`;
  const glEl = document.getElementById('portfolio-gain-loss');
  glEl.textContent = `${gainLoss >= 0 ? '+' : ''}$${gainLoss.toFixed(2)}`;
  glEl.className = `portfolio-stat-value ${gainLoss >= 0 ? 'gain' : 'loss'}`;
  const roiEl = document.getElementById('portfolio-roi');
  if (roiEl) {
    if (totalCost > 0) {
      const roi = ((totalValue - totalCost) / totalCost) * 100;
      roiEl.textContent = `${roi >= 0 ? '+' : ''}${roi.toFixed(1)}%`;
      roiEl.className = `portfolio-stat-value ${roi >= 0 ? 'gain' : 'loss'}`;
    } else {
      roiEl.textContent = '—';
      roiEl.className = 'portfolio-stat-value';
    }
  }

  // Log today's value for the Pro value-over-time chart, then render analytics.
  if (totalValue > 0) recordPortfolioSnapshot(totalValue);
  renderPortfolioAnalytics(coll, totalValue);

  const listEl = document.getElementById('portfolio-list');
  if (coll.length === 0) {
    listEl.innerHTML = `<div class="pf-empty">
      <div class="pf-empty-icon">&#127183;</div>
      <h3>No cards yet</h3>
      <p>Add a card to get started — then hit <strong>Refresh Values</strong> to pull live sold prices.</p>
      <div class="pf-empty-steps">
        <span><strong>1.</strong> Add by Photo, Checklist, or Manual</span>
        <span><strong>2.</strong> Refresh Values for live sold prices</span>
        <span><strong>3.</strong> Tap any value to see the comps used</span>
      </div>
    </div>`;
    return;
  }

  // Valuation summary — how many cards are valued from live comps + freshness.
  const valuedCount = coll.filter(c => (c.comps && c.comps.length) || c.isEstimate).length;
  const lastValued = coll.map(c => c.valuedAt).filter(Boolean).sort().pop();
  const windowLabel = _compsUseAllTime() ? 'all-time comps' : 'last 2 months (free)';
  let html = `<div class="portfolio-valued-summary">${valuedCount} of ${coll.length} card${coll.length !== 1 ? 's' : ''} valued from ${windowLabel}${lastValued ? ` &middot; updated ${timeAgo(lastValued)}` : ''} &middot; <span class="pf-summary-hint">tap any market value to see the comps used</span></div>`;

  // One unified card layout for every entry (checklist, photo, manual), newest
  // first. Each card: identity + tags, Paid / Market (click for comps) / Gain,
  // plus a per-card refresh and remove.
  const entries = coll.map((c, i) => ({ c, i })).reverse();
  html += '<div class="pf-cards">' + entries.map(({ c, i }) => _pfCardHtml(c, i)).join('') + '</div>';

  listEl.innerHTML = html;
}

// ---- Collection Analytics (Pro) ----
// Value-over-time history: one snapshot per day in localStorage, synced across
// devices via USER_SYNC_KEYS. Cheap to keep (≤365 points).
function getPortfolioHistory() {
  try { return JSON.parse(localStorage.getItem('cardHuddlePortfolioHistory') || '[]'); }
  catch { return []; }
}
function recordPortfolioSnapshot(totalValue) {
  if (!(totalValue > 0)) return;
  const today = new Date().toISOString().slice(0, 10);
  let hist = getPortfolioHistory();
  const last = hist[hist.length - 1];
  const rounded = Math.round(totalValue * 100) / 100;
  let newDay = false;
  if (last && last.d === today) {
    last.v = rounded;            // keep today's value current
  } else {
    hist.push({ d: today, v: rounded });
    newDay = true;
  }
  if (hist.length > 365) hist = hist.slice(-365);
  try { localStorage.setItem('cardHuddlePortfolioHistory', JSON.stringify(hist)); } catch {}
  // Only push to the server when a new day is logged, to avoid chatty syncs on
  // every render. Same-day value updates ride along on the next natural push.
  if (newDay) schedulePushUserData();
}

let _pfChart = null;
function renderPortfolioAnalytics(coll, totalValue) {
  const el = document.getElementById('portfolio-analytics');
  if (!el) return;
  if (!coll || coll.length === 0) { el.innerHTML = ''; return; }

  // Biggest movers (need both a paid price and a market value to compute).
  const movers = coll
    .filter(c => (c.purchasePrice || 0) > 0 && (c.estValue || 0) > 0)
    .map(c => {
      const gl = (c.estValue || 0) - (c.purchasePrice || 0);
      return { c, gl, pct: (gl / (c.purchasePrice || 1)) * 100 };
    })
    .sort((a, b) => b.gl - a.gl);
  const gainers = movers.filter(m => m.gl > 0).slice(0, 3);
  const losers = movers.filter(m => m.gl < 0).slice(-3).reverse();

  const moverRow = (m) => {
    const name = escHtml(m.c.player || m.c.name || 'Card');
    const cls = m.gl >= 0 ? 'gain' : 'loss';
    return `<div class="pf-mover"><span class="pf-mover-name">${name}</span>`
      + `<span class="pf-mover-val ${cls}">${m.gl >= 0 ? '+' : ''}$${m.gl.toFixed(2)} (${m.pct >= 0 ? '+' : ''}${m.pct.toFixed(0)}%)</span></div>`;
  };

  const hist = getPortfolioHistory();
  el.innerHTML = `
    <div class="pf-analytics">
      <div class="pf-an-head"><h4>&#128202; Collection Analytics</h4></div>
      <div class="pf-an-chart-wrap">
        ${hist.length >= 2
          ? '<canvas id="pf-value-chart" height="130"></canvas>'
          : '<p class="pf-an-empty">Your value-over-time chart builds as you refresh values day to day — check back tomorrow.</p>'}
      </div>
      <div class="pf-an-movers">
        <div class="pf-an-col"><h5>Top Gainers</h5>${gainers.length ? gainers.map(moverRow).join('') : '<p class="pf-an-empty">Add what you paid + refresh values to see movers.</p>'}</div>
        <div class="pf-an-col"><h5>Top Losers</h5>${losers.length ? losers.map(moverRow).join('') : '<p class="pf-an-empty">No losers right now.</p>'}</div>
      </div>
    </div>`;

  if (hist.length >= 2 && _chartReady(() => { if (document.getElementById('pf-value-chart')) renderPortfolioAnalytics(coll, totalValue); })) {
    const ctx = document.getElementById('pf-value-chart');
    if (ctx) {
      if (_pfChart) { try { _pfChart.destroy(); } catch {} }
      _pfChart = new Chart(ctx, {
        type: 'line',
        data: {
          labels: hist.map(h => h.d.slice(5)),
          datasets: [{ data: hist.map(h => h.v), borderColor: '#5ece99', backgroundColor: 'rgba(94,206,153,0.12)', fill: true, tension: 0.25, pointRadius: 3, borderWidth: 2 }],
        },
        options: {
          plugins: { legend: { display: false } },
          scales: { x: { display: false }, y: { ticks: { callback: (v) => '$' + _caNum(v) } } },
          maintainAspectRatio: false,
        },
      });
    }
  }
}

const _PF_CATEGORY_BADGE = {
  autograph: '<span class="checklist-badge auto">AUTO</span>',
  memorabilia: '<span class="checklist-badge memo">MEMO</span>',
  insert: '<span class="checklist-badge insert">INSERT</span>',
  base: '<span class="checklist-badge base">BASE</span>',
};

// Build one portfolio card tile. `idx` is the real collection index.
function _pfCardHtml(c, idx) {
  const paid = c.purchasePrice || 0;
  const mkt = c.estValue || 0;
  const gl = mkt - paid;
  const roi = paid > 0 ? ((mkt - paid) / paid) * 100 : null;
  const glClass = gl >= 0 ? 'gain' : 'loss';
  const hasMin = c.minPrice != null && c.minPrice !== '';
  const minVal = hasMin ? Number(c.minPrice) : null;
  // Market has slipped below the lowest price the collector will accept.
  const belowFloor = hasMin && mkt > 0 && mkt < minVal;

  const title = c.player ? escHtml(c.player) : escHtml(c.name || 'Card');
  const subParts = c.player
    ? [c.year, c.brand, c.setName].filter(Boolean).map(escHtml)
    : [];
  const sub = subParts.join(' ');

  const tags = [];
  if (c.player && c.category && _PF_CATEGORY_BADGE[c.category]) tags.push(_PF_CATEGORY_BADGE[c.category]);
  if (c.scanned) tags.push('<span class="portfolio-scanned-tag">&#128247; Scanned</span>');
  if (c.cardNumber) tags.push(`<span class="pf-tag pf-tag-num">#${escHtml(c.cardNumber)}</span>`);
  if (c.parallel) tags.push(`<span class="portfolio-parallel-tag">${escHtml(c.parallel)}</span>`);
  if (c.printRun) tags.push(`<span class="cl-printrun-inline ${parseInt(c.printRun) <= 25 ? 'cl-pr-rare' : parseInt(c.printRun) <= 99 ? 'cl-pr-low' : ''}">/${escHtml(c.printRun)}</span>`);
  if (c.condition) tags.push(`<span class="portfolio-cond-tag">${escHtml(c.condition)}</span>`);
  if (c.team) tags.push(`<span class="pf-tag pf-tag-team">${escHtml(c.team)}</span>`);

  const mktInner = mkt > 0
    ? `<span class="pf-money-val">${c.isEstimate ? '~' : ''}$${mkt.toFixed(2)}</span>${_cardValueMetaInline(c)}`
    : '<span class="pf-money-val pf-value-link">Value &rsaquo;</span>';

  return `<div class="pf-card">
    <div class="pf-card-main">
      <div class="pf-card-title">${title}</div>
      ${sub ? `<div class="pf-card-sub">${sub}</div>` : ''}
      ${tags.length ? `<div class="pf-card-tags">${tags.join('')}</div>` : ''}
    </div>
    <div class="pf-card-money">
      <div class="pf-money-col">
        <span class="pf-money-label">Paid</span>
        <span class="pf-money-val pf-money-muted">$${paid.toFixed(2)}</span>
      </div>
      <div class="pf-money-col pf-money-mkt${belowFloor ? ' pf-below-floor' : ''}" onclick="openCardComps(${idx})" title="${belowFloor ? 'Market is below your minimum — ' : ''}View the comps used">
        <span class="pf-money-label">Market &rsaquo;</span>
        ${mktInner}
        ${belowFloor ? '<span class="pf-floor-flag" title="Market value is below your minimum">&#9660; below min</span>' : ''}
      </div>
      <div class="pf-money-col">
        <span class="pf-money-label">Min</span>
        <span class="pf-money-val pf-money-muted">${hasMin ? '$' + minVal.toFixed(2) : '—'}</span>
      </div>
      <div class="pf-money-col">
        <span class="pf-money-label">Gain</span>
        <span class="pf-money-val ${mkt > 0 ? glClass : 'pf-money-muted'}">${mkt > 0 ? `${gl >= 0 ? '+' : ''}$${gl.toFixed(2)}` : '—'}${roi !== null && mkt > 0 ? ` <span class="pf-roi ${glClass}">${roi >= 0 ? '+' : ''}${roi.toFixed(0)}%</span>` : ''}</span>
      </div>
    </div>
    <div class="pf-card-actions">
      <button class="pf-icon-btn pf-refresh-btn" onclick="refreshSingleCard(${idx}, this)" title="Refresh this card's value" ${c.locked ? 'disabled' : ''}>&#8635;</button>
      <button class="pf-icon-btn pf-edit-btn" onclick="openEditCard(${idx})" title="Edit card">&#9998;</button>
      <button class="pf-icon-btn pf-remove-btn" onclick="removeFromCollection(${idx})" title="Remove">&times;</button>
    </div>
  </div>`;
}

// ---- Edit a saved collection card ----
let _editCardIdx = null;

function openEditCard(idx) {
  const coll = getCollection();
  const c = coll[idx];
  if (!c) return;
  _editCardIdx = idx;
  const structured = !!c.player;
  const v = s => escHtml(s == null ? '' : String(s));
  const body = document.getElementById('edit-card-body');
  body.innerHTML = `
    <form id="edit-card-form" onsubmit="return saveEditCard(event)">
      ${structured ? '' : `<label class="ec-label ec-wide">Card name<input id="ec-name" value="${v(c.name)}" placeholder="e.g. Patrick Mahomes 2017 Prizm Silver" /></label>`}
      <div class="ec-grid">
        <label class="ec-label">Player<input id="ec-player" value="${v(c.player)}" placeholder="${structured ? '' : 'optional'}" /></label>
        <label class="ec-label">Year<input id="ec-year" value="${v(c.year)}" /></label>
        <label class="ec-label">Brand / Product<input id="ec-brand" value="${v(c.brand)}" placeholder="e.g. Panini Prizm" /></label>
        <label class="ec-label">Set<input id="ec-set" value="${v(c.setName)}" /></label>
        <label class="ec-label">Parallel<input id="ec-parallel" value="${v(c.parallel)}" /></label>
        <label class="ec-label">Print run /<input id="ec-printrun" value="${v(c.printRun)}" inputmode="numeric" placeholder="e.g. 25" /></label>
        <label class="ec-label">Card #<input id="ec-cardnum" value="${v(c.cardNumber)}" /></label>
        <label class="ec-label">Condition / Grade<input id="ec-cond" value="${v(c.condition)}" placeholder="PSA 10, Raw" /></label>
        <label class="ec-label">Paid $<input id="ec-paid" type="number" step="0.01" min="0" value="${c.purchasePrice != null ? c.purchasePrice : ''}" /></label>
        <label class="ec-label">Min want $<input id="ec-min" type="number" step="0.01" min="0" value="${c.minPrice != null ? c.minPrice : ''}" placeholder="lowest you'll sell for" /></label>
        <label class="ec-label">Market $<input id="ec-market" type="number" step="0.01" min="0" value="${c.manualValue && c.estValue != null ? c.estValue : ''}" placeholder="${!c.manualValue && c.estValue ? 'auto $' + Number(c.estValue).toFixed(2) : 'set your own'}" oninput="_ecMarketChanged()" /></label>
      </div>
      <p class="ec-hint" id="ec-market-hint">Leave Market blank to auto-price from sold comps. Enter a number to set the value yourself (it won't be overwritten on refresh).</p>
      <label class="ec-label ec-wide">Notes<input id="ec-notes" value="${v(c.notes)}" /></label>
      <label class="ec-check" id="ec-revalue-wrap"><input type="checkbox" id="ec-revalue" ${c.manualValue ? '' : 'checked'} ${c.manualValue ? 'disabled' : ''} /> Re-price from sold comps after saving</label>
      <button type="submit" class="pp-btn">Save changes</button>
    </form>`;
  document.getElementById('edit-card-modal').classList.remove('hidden');
}

function closeEditCard() {
  document.getElementById('edit-card-modal').classList.add('hidden');
  _editCardIdx = null;
}

function saveEditCard(e) {
  e.preventDefault();
  const idx = _editCardIdx;
  const coll = getCollection();
  const c = coll[idx];
  if (!c) { closeEditCard(); return false; }
  const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };

  const player = val('ec-player');
  if (player) {
    c.player = player;
    c.year = val('ec-year');
    c.brand = val('ec-brand');
    c.setName = val('ec-set');
    c.parallel = val('ec-parallel');
    c.cardNumber = val('ec-cardnum');
    c.printRun = val('ec-printrun').replace(/[^\d]/g, '');
    delete c.name; // now identified structurally
  } else {
    // Manual card: keep it a free-text name.
    const nameEl = document.getElementById('ec-name');
    c.name = nameEl ? nameEl.value.trim() : (c.name || '');
  }
  c.condition = val('ec-cond');
  c.purchasePrice = parseFloat(val('ec-paid')) || 0;
  const minRaw = val('ec-min');
  if (minRaw === '') delete c.minPrice;
  else c.minPrice = parseFloat(minRaw) || 0;
  c.notes = val('ec-notes');

  // Manual market-value override. A number here replaces the auto value and
  // locks the card so a refresh won't overwrite it; clearing it reverts to
  // auto-pricing from sold comps.
  const marketRaw = val('ec-market');
  if (marketRaw !== '') {
    c.estValue = parseFloat(marketRaw) || 0;
    c.manualValue = true;
    c.locked = true;
    c.isEstimate = false;
  } else if (c.manualValue) {
    delete c.manualValue;
    c.locked = false;
  }

  // Re-price only when the user isn't hand-setting the value.
  const revalue = !c.manualValue && document.getElementById('ec-revalue')?.checked;
  if (revalue) {
    // Identity may have changed — drop stale comps/estimate so the value
    // reflects the edited card, then re-price.
    c.comps = [];
    c.estimate = null;
    c.isEstimate = false;
    c.excludedComps = [];
  }
  saveCollection(coll);
  closeEditCard();
  renderPortfolio();
  if (revalue && buildCardSoldQuery(c)) setTimeout(() => valueCardAt(idx, { silent: true }), 50);
  return false;
}

// When the user types a manual market value, disable the "re-price" checkbox
// (a hand-set value shouldn't be auto-overwritten); re-enable it when cleared.
function _ecMarketChanged() {
  const mkt = document.getElementById('ec-market');
  const rev = document.getElementById('ec-revalue');
  if (!mkt || !rev) return;
  const manual = mkt.value.trim() !== '';
  rev.disabled = manual;
  if (manual) rev.checked = false;
}

function showAddCardModal() {
  document.getElementById('add-card-modal').classList.remove('hidden');
}
function closeAddCardModal() {
  document.getElementById('add-card-modal').classList.add('hidden');
  _pendingScannedSoldValue = null;
}

function handleAddCard(e) {
  e.preventDefault();
  const name = document.getElementById('add-card-name').value.trim();
  const price = parseFloat(document.getElementById('add-card-price').value) || 0;
  const minEl = document.getElementById('add-card-min');
  const minPrice = minEl && minEl.value !== '' ? (parseFloat(minEl.value) || 0) : null;
  const mktEl = document.getElementById('add-card-market');
  const manualMkt = mktEl && mktEl.value !== '' ? (parseFloat(mktEl.value) || 0) : null;
  const condition = document.getElementById('add-card-condition').value.trim();
  const notes = document.getElementById('add-card-notes').value.trim();
  if (!name) return false;

  const coll = getCollection();
  if (!checkCapLimit(coll.length, FREE_LIMITS.collection, 'cards in your collection')) return false;
  const card = { name, purchasePrice: price, condition, notes, addedAt: new Date().toISOString() };
  if (minPrice != null) card.minPrice = minPrice;
  if (manualMkt != null) {
    // Hand-entered market value — lock it so refresh won't overwrite.
    card.estValue = manualMkt;
    card.manualValue = true;
    card.locked = true;
  } else if (_pendingScannedSoldValue != null) {
    // Camera-scanned card: record the sold value as its own field and seed
    // the market value with it, so the portfolio shows Paid / Sold / Mkt.
    card.scanned = true;
    card.soldValue = _pendingScannedSoldValue;
    card.estValue = _pendingScannedSoldValue;
  } else {
    card.estValue = price;
  }
  coll.push(card);
  saveCollection(coll);
  const newIdx = coll.length - 1;
  _pendingScannedSoldValue = null;
  closeAddCardModal();
  document.getElementById('add-card-form').reset();
  renderPortfolio();
  // Auto-value the new card from live sold comps — unless the user set the
  // value by hand (then it stays locked to their number).
  if (manualMkt == null) setTimeout(() => valueCardAt(newIdx, { silent: true }), 50);
  return false;
}

function addToCollectionFromChecklist(player, year, brand, setName, parallel, printRun, cardNumber, team, category) {
  const coll = getCollection();
  if (!checkCapLimit(coll.length, FREE_LIMITS.collection, 'cards in your collection')) return false;
  const name = `${player} ${year} ${brand} ${setName}${parallel ? ' ' + parallel : ''}`;
  coll.push({
    name, purchasePrice: 0, estValue: 0, condition: '', notes: printRun ? `/${printRun}` : '',
    player: player || '', team: team || '', cardNumber: cardNumber || '', setName: setName || '',
    year: year || '', brand: brand || '', parallel: parallel || '', printRun: printRun || '',
    category: category || 'base',
    addedAt: new Date().toISOString()
  });
  saveCollection(coll);
  // Auto-value the new card from live sold comps (non-blocking).
  const newIdx = coll.length - 1;
  setTimeout(() => valueCardAt(newIdx, { silent: true }), 50);
  return true;
}

function removeFromCollection(idx) {
  const coll = getCollection();
  coll.splice(idx, 1);
  saveCollection(coll);
  renderPortfolio();
}

// ---- Collection valuation engine ----
// Builds an accurate sold-comp query per card (including print run + grade),
// pulls the filtered Sold comps, and tracks the comps so the value is
// transparent and editable.
function _cardGradeToken(condition) {
  if (!condition) return '';
  const m = String(condition).match(/\b(PSA|BGS|SGC|CGC|HGA|CSG)\s*(\d+(?:\.\d+)?)\b/i);
  return m ? `${m[1].toUpperCase()} ${m[2]}` : '';
}

function buildCardSoldQuery(c) {
  const grade = _cardGradeToken(c.condition);
  if (c.player) {
    const parts = [c.player, c.year, c.brand];
    // Skip generic "Base Set" set names — the word "set" almost never appears
    // in listing titles and poisons the match. Keep real insert/auto set names.
    if (c.setName && !/^base/i.test(c.setName) && !/base set/i.test(c.setName)) parts.push(c.setName);
    if (c.parallel) parts.push(c.parallel);
    let q = parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    if (c.printRun) q += ` /${c.printRun}`;
    if (grade) q += ` ${grade}`;
    return q.trim();
  }
  let q = c.name || '';
  if (grade && !new RegExp(grade.replace(/\s/g, '\\s*'), 'i').test(q)) q += ` ${grade}`;
  return q.trim();
}

// ---- Strict comp matching (spotless comps) ----
// Only count eBay sold listings whose title matches ALL of the card's key
// terms — player, year, set, exact parallel/color, exact print run, grade —
// and exclude mismatches (other colors, numbered when ours is unnumbered,
// graded when ours is raw). This is what keeps random comps out.
const _PARALLEL_COLORS = ['silver', 'gold', 'blue', 'green', 'red', 'purple', 'orange',
  'pink', 'black', 'white', 'aqua', 'teal', 'emerald', 'ruby', 'sapphire', 'copper',
  'bronze', 'yellow', 'neon', 'lime', 'maroon'];

function _cardSetKeyword(card) {
  const hay = `${card.brand || ''} ${card.setName || ''} ${card.name || ''}`.toLowerCase();
  return SCAN_KEY_SETS.find(s => hay.includes(s)) || '';
}

function _compMatchesCard(card, title) {
  const orig = String(title || '');
  const lower = ' ' + orig.toLowerCase().replace(/\s+/g, ' ') + ' ';

  // Player last name must appear.
  const player = card.player || _extractPlayer(card.name || '');
  if (player) {
    const toks = _normName(player).split(' ').filter(w => w.length > 2);
    const last = toks[toks.length - 1];
    if (last && !lower.includes(last)) return false;
  }
  // Year.
  if (card.year && !lower.includes(String(card.year))) return false;
  // Set / product line.
  const setKw = _cardSetKeyword(card);
  if (setKw && !lower.includes(setKw)) return false;
  // Parallel / color exclusivity.
  const par = String(card.parallel || '').toLowerCase();
  if (par) {
    const generic = new Set(['refractor', 'refractors', 'parallel', 'prizm', 'prizms', 'hobby', 'only', 'variation', 'variations', 'ssp', 'sp', 'the']);
    const pwords = par.split(/\s+/).map(w => w.replace(/[^a-z]/g, '')).filter(w => w.length > 2 && !generic.has(w));
    if (pwords.length && !pwords.every(w => lower.includes(w))) return false;
    const parColor = _PARALLEL_COLORS.find(col => new RegExp('\\b' + col + '\\b').test(par));
    if (parColor && _PARALLEL_COLORS.some(col => col !== parColor && new RegExp('\\b' + col + '\\b').test(lower))) return false;
  } else if (_PARALLEL_COLORS.some(col => new RegExp('\\b' + col + '\\b').test(lower))) {
    return false; // base/no-parallel card: drop colored parallels
  }
  // Print run exactness.
  if (card.printRun) {
    if (!new RegExp('/\\s*' + card.printRun + '(?![0-9])').test(lower)) return false;
  } else if (/\/\s*\d{1,4}\b/.test(lower)) {
    return false; // unnumbered card: drop numbered listings
  }
  // Grade.
  const grade = _cardGradeToken(card.condition);
  if (grade) {
    if (!new RegExp(grade.replace(/\s+/g, '\\s*'), 'i').test(orig)) return false;
  } else if (/\b(psa|bgs|sgc|cgc|hga|csg)\s*\d/i.test(orig)) {
    return false; // raw card: drop graded listings
  }
  return true;
}

// Derive a pseudo-card (key terms) from a free-text/scanned query string so
// the same strict matcher can clean scanner results.
function _cardFromQuery(q) {
  const lower = String(q).toLowerCase();
  let parallel = '';
  for (const p of SCAN_KEY_PARALLEL_PHRASES) if (lower.includes(p)) { parallel = p; break; }
  if (!parallel) for (const w of lower.split(/\s+/)) { const c = w.replace(/[^a-z]/g, ''); if (SCAN_KEY_PARALLEL_WORDS.has(c)) { parallel = c; break; } }
  const g = detectGrade(q);
  const pr = parsePrintRun(q);
  return {
    player: _extractPlayer(q),
    year: (String(q).match(/\b(19|20)\d{2}\b/) || [])[0] || '',
    brand: SCAN_KEY_SETS.find(s => lower.includes(s)) || '',
    parallel,
    printRun: pr ? String(pr) : '',
    condition: g !== 'Raw / Ungraded' ? g : '',
  };
}

function _medianOf(prices) {
  const s = [...prices].sort((a, b) => a - b);
  const n = s.length;
  if (!n) return null;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

const _compKey = comp => comp.url || comp.title;

// Recompute a card's market value from its stored comps minus any the user
// excluded. Returns the comp count used.
function recomputeCardValue(c) {
  const ex = new Set(c.excludedComps || []);
  const prices = (c.comps || []).filter(x => !ex.has(_compKey(x))).map(x => x.price).filter(p => p > 0);
  c.compCount = prices.length;
  if (c.estimate && c.estimate.value > 0) {
    // No exact sale was found — the sold search returned an alternate estimate
    // built from the same player's similar cards, adjusted for print run and
    // set. Use THAT, not the raw median of those differently-numbered comps.
    c.estValue = Math.round(c.estimate.value * 100) / 100;
    c.isEstimate = true;
  } else if (prices.length) {
    // Exact sold comps — straight median of the matching sales.
    c.estValue = Math.round(_medianOf(prices) * 100) / 100;
    c.isEstimate = false;
  } else {
    c.isEstimate = false;
  }
  return prices.length;
}

function _cardConfidence(c) {
  if (!c.comps || !c.comps.length) return null;
  const n = c.compCount != null ? c.compCount : c.comps.length;
  if (c.broadened || n < 3) return 'low';
  if (n < 6) return 'medium';
  return 'high';
}

// Tiny inline meta shown next to a card's market value: confidence dot +
// comp count, and a lock glyph when the value is locked/overridden.
function _cardValueMetaInline(c) {
  // Hand-set value — show a MANUAL tag rather than a comp-confidence dot.
  if (c.manualValue) {
    return '<span class="pf-val-meta"><span class="pf-manual-badge" title="You set this value manually — refresh won\'t change it">MANUAL</span></span>';
  }
  const parts = [];
  if (c.isEstimate && c.estimate) {
    const n = c.estimate.sampleSize || (c.estimate.comps || []).length;
    parts.push(`<span class="pf-est-badge" title="Estimated from ${n} similar sale${n !== 1 ? 's' : ''} — no exact sold listing found">EST</span>`);
  } else {
    const conf = _cardConfidence(c);
    const colors = { high: '#4ade80', medium: '#fbbf24', low: '#f87171' };
    if (conf) parts.push(`<span class="pf-conf-dot" style="color:${colors[conf]}">&#9679;</span>${c.compCount || 0}`);
  }
  if (c.locked) parts.push('&#128274;');
  return parts.length ? `<span class="pf-val-meta">${parts.join(' ')}</span>` : '';
}

// Fetch fresh sold comps for one card (sold data may be temporarily unavailable).
// Comp time window: Pro members value off all-time comps; Free members are
// All-time comp depth is free for everyone now.
const COMP_WINDOW_DAYS_FREE = 60;
// All-time comps are free for everyone now.
function _compsUseAllTime() { return true; }

async function _fetchCardComps(c) {
  const q = buildCardSoldQuery(c);
  if (!q) return null;
  const res = await authFetch(`/api/search?mode=sold&q=${encodeURIComponent(q)}&limit=25`);
  const data = await res.json();
  if (data && data.soldUnavailable) return { soldUnavailable: true };
  if (!res.ok) return { error: data.error || `Error ${res.status}` };
  // Trust the server's keyword engine (matchSoldListings): it already extracts
  // the card's keywords, keeps the listings sharing the most of them, and trims
  // price outliers. So the comps it returns ARE the comps used — we no longer
  // re-filter them client-side (that older strict pass dropped good comps and
  // left cards unvalued).
  let rows = (Array.isArray(data.results) ? data.results : [])
    .map(r => ({
      title: String(r.title || '').slice(0, 90),
      price: parseFloat(r.price),
      url: r.itemUrl || r.url || r.link || '',
      imageUrl: r.imageUrl || r.thumbnailUrl || '',
      soldDate: r.soldDate || '',
    }))
    .filter(x => x.price > 0)
    .slice(0, 20);
  // Free members: only count comps from the last 2 months (keep undated ones
  // so a card never ends up with zero comps just for missing dates).
  let windowed = false;
  if (!_compsUseAllTime()) {
    const cutoff = Date.now() - COMP_WINDOW_DAYS_FREE * 86400000;
    const recent = rows.filter(x => { const t = Date.parse(x.soldDate); return isNaN(t) || t >= cutoff; });
    if (recent.length) { rows = recent; windowed = true; }
  }
  rows.sort((a, b) => a.price - b.price);
  return {
    comps: rows,
    estimate: data.estimate || null,
    broadened: data.searchType === 'broadened',
    relaxed: data.searchType === 'relaxed',
    matchNote: data.relaxedNote || null,
    query: q,
    windowed,
  };
}

// Value a single card by collection index and persist (skips locked cards).
async function valueCardAt(idx, { silent = false } = {}) {
  const coll = getCollection();
  const c = coll[idx];
  if (!c || c.locked) return;
  const r = await _fetchCardComps(c);
  if (!r || r.error) {
    if (!silent && r && r.soldUnavailable) showPortfolioToast('Sold price data is temporarily unavailable, so cards can’t be re-valued right now.');
    return;
  }
  c.comps = r.comps;
  c.estimate = r.estimate || null;
  c.broadened = r.broadened;
  c.relaxed = r.relaxed;
  c.matchNote = r.matchNote;
  c.valueQuery = r.query;
  c.valuedAt = new Date().toISOString();
  c.excludedComps = (c.excludedComps || []).filter(k => c.comps.some(x => _compKey(x) === k));
  recomputeCardValue(c);
  saveCollection(coll);
  renderPortfolio();
}

// Re-value one card from the portfolio list (per-card refresh button).
async function refreshSingleCard(idx, btnEl) {
  if (btnEl) { btnEl.disabled = true; btnEl.classList.add('pf-refreshing'); }
  await valueCardAt(idx);
  // renderPortfolio() inside valueCardAt rebuilds the list, so no need to
  // restore the button — but guard in case the card was already valued/locked.
  if (btnEl && document.body.contains(btnEl)) { btnEl.disabled = false; btnEl.classList.remove('pf-refreshing'); }
}

async function refreshPortfolioValues() {
  const btn = document.getElementById('refresh-market-btn');
  const origHTML = btn ? btn.innerHTML : '';
  const coll = getCollection();
  const targets = coll.filter(c => !c.locked && buildCardSoldQuery(c));
  if (!targets.length) { showPortfolioToast('No cards to value, or all are locked.'); return; }

  let done = 0, refreshed = 0, soldOff = false;
  for (const c of coll) {
    if (c.locked || !buildCardSoldQuery(c)) continue;
    if (btn) { btn.disabled = true; btn.innerHTML = `&#8635; Valuing ${++done}/${targets.length}…`; }
    const r = await _fetchCardComps(c);
    if (r && r.soldUnavailable) { soldOff = true; break; }
    if (r && !r.error) {
      c.comps = r.comps;
      c.estimate = r.estimate || null;
      c.broadened = r.broadened;
      c.relaxed = r.relaxed;
      c.matchNote = r.matchNote;
      c.valueQuery = r.query;
      c.valuedAt = new Date().toISOString();
      c.excludedComps = (c.excludedComps || []).filter(k => c.comps.some(x => _compKey(x) === k));
      recomputeCardValue(c);
      // Count it as valued whether from exact comps OR the alternate estimate.
      if (c.estValue > 0) refreshed++;
    }
  }
  saveCollection(coll);
  renderPortfolio();
  if (btn) { btn.disabled = false; btn.innerHTML = origHTML; }
  showPortfolioToast(soldOff
    ? 'Sold price data is temporarily unavailable.'
    : refreshed > 0
      ? `Valued ${refreshed} card${refreshed !== 1 ? 's' : ''} from live sold comps.`
      : 'No sold comps found. Try more specific card details.');
}

// ---- Per-card comps drilldown (modal) ----
let _compsModalIdx = null;

function openCardComps(idx) {
  const coll = getCollection();
  const c = coll[idx];
  if (!c) return;
  _compsModalIdx = idx;
  document.getElementById('card-comps-modal').classList.remove('hidden');
  renderCardCompsModal();
}

function closeCardComps() {
  document.getElementById('card-comps-modal').classList.add('hidden');
  _compsModalIdx = null;
}

function renderCardCompsModal() {
  const idx = _compsModalIdx;
  const coll = getCollection();
  const c = coll[idx];
  const body = document.getElementById('card-comps-body');
  if (!c || !body) return;
  const title = c.player ? buildCardSoldQuery(c) : (c.name || 'Card');
  const comps = c.comps || [];
  const med = c.estValue || 0;
  const conf = _cardConfidence(c);
  const confColors = { high: '#4ade80', medium: '#fbbf24', low: '#f87171' };

  let listHtml;
  if (c.isEstimate && c.estimate && (c.estimate.comps || []).length) {
    // Alternate (estimated) value — show the similar sales it was built from,
    // each crossed from its actual sold price to the adjusted price.
    const est = c.estimate;
    const adjLabel = est.targetPrintRun ? `/${est.targetPrintRun}` : (est.targetSet || 'this card');
    listHtml = `<div class="ccm-est-note">&#9878;&#65039; No exact sold listing — estimated from ${est.sampleSize} similar sale${est.sampleSize !== 1 ? 's' : ''}, each adjusted to ${escHtml(adjLabel)} for print run${est.adjustedForSet ? ' &amp; set value' : ''}.</div>`;
    listHtml += '<div class="gc-comp-list">' + (est.comps || []).map(x => {
      const img = x.imageUrl
        ? `<img class="gc-comp-img" src="${escHtml(x.imageUrl)}" alt="" loading="lazy" />`
        : '<div class="gc-comp-img gc-comp-noimg">&#127944;</div>';
      const when = _gradingCompDate(x.soldDate);
      const tags = [];
      if (x.printRun) tags.push(`/${x.printRun}`);
      if (x.setName && x.setName !== est.targetSet) tags.push(escHtml(x.setName));
      const titleHtml = x.itemUrl
        ? `<a class="gc-comp-title" href="${escHtml(epnUrl(x.itemUrl))}" target="_blank" rel="noopener">${escHtml(x.title)}${EBAY_TAG}</a>`
        : `<span class="gc-comp-title">${escHtml(x.title)}</span>`;
      return `<div class="gc-comp">
        ${img}
        <div class="gc-comp-main">
          ${titleHtml}
          <div class="gc-comp-meta">
            <span class="gc-comp-price gc-comp-strike">$${Number(x.soldPrice).toFixed(2)}</span>
            <span class="gc-comp-arrow">&rarr;</span>
            <span class="gc-comp-price gc-comp-adj">$${Number(x.adjustedPrice).toFixed(2)}</span>
            ${tags.length ? ` · ${tags.join(' · ')}` : ''}${when ? ` · ${escHtml(when)}` : ''}
          </div>
        </div>
      </div>`;
    }).join('') + '</div>';
  } else if (!comps.length) {
    listHtml = `<div class="gc-empty">No comps yet. Click <strong>Re-value from eBay</strong> to pull live sold listings${buildCardSoldQuery(c) ? '' : ' (add more card details first)'}.</div>`;
  } else {
    // Read-only list of the exact sold comps the value was built from.
    listHtml = '<div class="gc-comp-list">' + comps.map(x => {
      const img = x.imageUrl
        ? `<img class="gc-comp-img" src="${escHtml(x.imageUrl)}" alt="" loading="lazy" />`
        : '<div class="gc-comp-img gc-comp-noimg">&#127944;</div>';
      const when = _gradingCompDate(x.soldDate);
      const titleHtml = x.url
        ? `<a class="gc-comp-title" href="${escHtml(epnUrl(x.url))}" target="_blank" rel="noopener">${escHtml(x.title)}${EBAY_TAG}</a>`
        : `<span class="gc-comp-title">${escHtml(x.title)}</span>`;
      return `<div class="gc-comp">
        ${img}
        <div class="gc-comp-main">
          ${titleHtml}
          <div class="gc-comp-meta"><span class="gc-comp-price">$${x.price.toFixed(2)}</span>${when ? ` · ${escHtml(when)}` : ''}</div>
        </div>
      </div>`;
    }).join('') + '</div>';
  }

  const matchNote = c.broadened
    ? '<span class="ccm-match-note">&middot; similar items (no exact match)</span>'
    : (c.relaxed ? `<span class="ccm-match-note">&middot; ${escHtml(c.matchNote || 'closest matches')}</span>` : '');

  const isEst = c.isEstimate && c.estimate;
  const valueLabel = isEst ? 'estimated value' : 'market value (median)';
  const valueText = med > 0 ? `${isEst ? '~' : ''}$${med.toFixed(2)}` : '—';
  const metaText = isEst
    ? `${c.estimate.sampleSize || (c.estimate.comps || []).length} similar sale${(c.estimate.sampleSize || 0) !== 1 ? 's' : ''}${c.valuedAt ? ` &middot; ${timeAgo(c.valuedAt)}` : ''}`
    : `${c.compCount || 0} comps${c.valuedAt ? ` &middot; ${timeAgo(c.valuedAt)}` : ''} ${matchNote}`;

  body.innerHTML = `
    <div class="ccm-card-name">${escHtml(title)}</div>
    <div class="ccm-value-row">
      <div class="ccm-value">${valueText}<span class="ccm-value-label">${valueLabel}</span></div>
      ${isEst ? '<span class="ccm-conf pf-est-badge">EST</span>' : (conf ? `<span class="ccm-conf" style="color:${confColors[conf]}">&#9679; ${conf} confidence</span>` : '')}
      <span class="ccm-meta">${metaText}</span>
    </div>
    <div class="ccm-window">&#9989; Valued from <strong>all-time</strong> sold comps</div>
    <div class="ccm-actions">
      <button type="button" class="ap-mini-btn" id="ccm-revalue-btn" onclick="revalueCardFromModal()">&#8635; Re-value from eBay</button>
    </div>
    ${listHtml}`;
}

async function revalueCardFromModal() {
  const idx = _compsModalIdx;
  const btn = document.getElementById('ccm-revalue-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Valuing…'; }
  await valueCardAt(idx);
  if (_compsModalIdx === idx) renderCardCompsModal();
}

function showPortfolioToast(msg) {
  let t = document.getElementById('portfolio-toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'portfolio-toast';
    t.className = 'portfolio-toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('visible');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('visible'), 3500);
}

// ---- Monthly Market Report PDF ----
function generateMarketReport() {
  if (!hasPro()) { showPricing(); return; }

  const coll = getCollection();
  const user = getCurrentUser() || 'Collector';
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  const totalCost = coll.reduce((s, c) => s + (c.purchasePrice || 0), 0);
  const totalValue = coll.reduce((s, c) => s + (c.estValue || c.purchasePrice || 0), 0);
  const gainLoss = totalValue - totalCost;
  const roi = totalCost > 0 ? ((totalValue - totalCost) / totalCost) * 100 : null;
  const glSign = gainLoss >= 0 ? '+' : '';
  const glColor = gainLoss >= 0 ? '#10b981' : '#ef4444';
  const roiColor = roi === null ? '#888' : roi >= 0 ? '#10b981' : '#ef4444';

  const cardRows = coll.map(c => {
    const name = c.player ? `${c.player}${c.year ? ' ' + c.year : ''}${c.brand ? ' ' + c.brand : ''}${c.setName ? ' ' + c.setName : ''}${c.parallel ? ' ' + c.parallel : ''}` : c.name || '—';
    const paid = c.purchasePrice || 0;
    const mkt = c.estValue || 0;
    const gl = mkt - paid;
    const r = paid > 0 ? ((mkt - paid) / paid) * 100 : null;
    const glC = gl >= 0 ? '#10b981' : '#ef4444';
    return `<tr>
      <td style="padding:6px 10px;border-bottom:1px solid #2a2a3a;font-size:13px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(name)}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #2a2a3a;text-align:right;font-size:13px">$${paid.toFixed(2)}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #2a2a3a;text-align:right;font-size:13px">${mkt > 0 ? '$' + mkt.toFixed(2) : '—'}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #2a2a3a;text-align:right;font-size:13px;color:${mkt > 0 ? glC : '#888'}">${mkt > 0 ? (gl >= 0 ? '+' : '') + '$' + gl.toFixed(2) : '—'}</td>
      <td style="padding:6px 10px;border-bottom:1px solid #2a2a3a;text-align:right;font-size:13px;color:${r !== null ? glC : '#888'}">${r !== null ? (r >= 0 ? '+' : '') + r.toFixed(1) + '%' : '—'}</td>
    </tr>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8"/>
  <title>The Card Huddle — Market Report ${dateStr}</title>
  <style>
    @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'Helvetica Neue', Arial, sans-serif; background: #0f1117; color: #e2e8f0; padding: 32px; }
    .rpt-header { display: flex; align-items: center; justify-content: space-between; border-bottom: 2px solid #1db954; padding-bottom: 18px; margin-bottom: 24px; }
    .rpt-title { font-size: 22px; font-weight: 800; background: linear-gradient(135deg,#52b788,#38a169); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }
    .rpt-meta { font-size: 12px; color: #8d99ae; text-align: right; }
    .rpt-stats { display: grid; grid-template-columns: repeat(4,1fr); gap: 14px; margin-bottom: 28px; }
    .rpt-stat { background: #1a1f2e; border: 1px solid #2a2a3a; border-radius: 10px; padding: 14px 16px; }
    .rpt-stat-label { font-size: 11px; color: #8d99ae; text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 6px; }
    .rpt-stat-value { font-size: 20px; font-weight: 700; }
    table { width: 100%; border-collapse: collapse; }
    thead th { background: #1a1f2e; padding: 8px 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #8d99ae; text-align: left; }
    thead th:not(:first-child) { text-align: right; }
    .rpt-footer { margin-top: 24px; font-size: 11px; color: #4a5568; text-align: center; border-top: 1px solid #2a2a3a; padding-top: 14px; }
  </style>
</head>
<body>
  <div class="rpt-header">
    <div class="rpt-title">The Card Huddle</div>
    <div class="rpt-meta">Monthly Market Report<br/>${escHtml(user)} &middot; ${dateStr}</div>
  </div>
  <div class="rpt-stats">
    <div class="rpt-stat"><div class="rpt-stat-label">Total Cards</div><div class="rpt-stat-value">${coll.length}</div></div>
    <div class="rpt-stat"><div class="rpt-stat-label">Total Invested</div><div class="rpt-stat-value">$${totalCost.toFixed(2)}</div></div>
    <div class="rpt-stat"><div class="rpt-stat-label">Est. Value</div><div class="rpt-stat-value">$${totalValue.toFixed(2)}</div></div>
    <div class="rpt-stat"><div class="rpt-stat-label">Gain / Loss</div><div class="rpt-stat-value" style="color:${glColor}">${glSign}$${gainLoss.toFixed(2)}</div></div>
  </div>
  <table>
    <thead><tr>
      <th>Card</th><th style="text-align:right">Paid</th><th style="text-align:right">Mkt Value</th><th style="text-align:right">Gain/Loss</th><th style="text-align:right">ROI</th>
    </tr></thead>
    <tbody>${cardRows}</tbody>
  </table>
  <div class="rpt-footer">Generated by The Card Huddle &middot; thecardhuddle.com &middot; ${dateStr}</div>
  <script>window.onload = () => { window.print(); }<\/script>
</body>
</html>`;

  const win = window.open('', '_blank');
  if (win) {
    win.document.write(html);
    win.document.close();
  } else {
    showPortfolioToast('Allow popups to generate the report.');
  }
}

// ---- Player Watchlist ----
function getWatchlist() {
  try { return JSON.parse(localStorage.getItem('cardHuddleWatchlist') || '[]'); }
  catch { return []; }
}
function saveWatchlist(list) {
  localStorage.setItem('cardHuddleWatchlist', JSON.stringify(list));
  schedulePushUserData();
}

function renderWatchlist() {
  const list = getWatchlist();
  const el = document.getElementById('watchlist-list');
  if (!el) return;
  if (list.length === 0) {
    el.innerHTML = '<p class="watchlist-empty">No players on your watchlist yet. Add a card above to start tracking.</p>';
    return;
  }
  el.innerHTML = list.map((item, idx) => {
    const hasCurrent = item.currentPrice != null;
    const hasPrev = item.prevPrice != null;
    const change = hasCurrent && hasPrev ? item.currentPrice - item.prevPrice : null;
    const changePct = hasCurrent && hasPrev && item.prevPrice > 0 ? ((item.currentPrice - item.prevPrice) / item.prevPrice) * 100 : null;
    const changeClass = change === null ? '' : change >= 0 ? 'gain' : 'loss';
    return `<div class="watchlist-card" data-idx="${idx}">
      <div class="watchlist-card-info">
        <div class="watchlist-card-query">${escHtml(item.query)}</div>
        <div class="watchlist-card-meta">Added ${new Date(item.addedAt).toLocaleDateString()}${item.updatedAt ? ' · Updated ' + new Date(item.updatedAt).toLocaleDateString() : ''}</div>
      </div>
      <div class="watchlist-card-prices">
        ${hasCurrent
          ? `<span class="watchlist-price">$${item.currentPrice.toFixed(2)}</span>
             ${change !== null ? `<span class="watchlist-change ${changeClass}">${change >= 0 ? '▲' : '▼'} ${Math.abs(change).toFixed(2)} (${change >= 0 ? '+' : ''}${changePct.toFixed(1)}%)</span>` : ''}`
          : '<span class="watchlist-no-price">No price data</span>'}
      </div>
      <div class="watchlist-card-actions">
        <button class="watchlist-search-btn" onclick="searchFromWatchlist(${idx})" title="Search">&#128269;</button>
        <button class="watchlist-remove-btn" onclick="removeFromWatchlist(${idx})" title="Remove">&times;</button>
      </div>
    </div>`;
  }).join('');
}

function addToWatchlist() {
  const input = document.getElementById('watchlist-input');
  if (!input) return;
  const query = input.value.trim();
  if (!query) return;
  const list = getWatchlist();
  if (list.some(item => item.query.toLowerCase() === query.toLowerCase())) {
    showPortfolioToast('Already on your watchlist.');
    return;
  }
  if (!checkCapLimit(list.length, FREE_LIMITS.watchlist, 'watchlist entries')) return;
  list.push({ query, addedAt: new Date().toISOString(), currentPrice: null, prevPrice: null, updatedAt: null });
  saveWatchlist(list);
  input.value = '';
  renderWatchlist();
}

function removeFromWatchlist(idx) {
  const list = getWatchlist();
  list.splice(idx, 1);
  saveWatchlist(list);
  renderWatchlist();
}

function searchFromWatchlist(idx) {
  const list = getWatchlist();
  if (!list[idx]) return;
  const q = list[idx].query;
  const searchInput = document.getElementById('search-input');
  if (searchInput) {
    searchInput.value = q;
    switchView('search');
    performSearch();
  }
}

async function refreshWatchlistPrices() {
  const list = getWatchlist();
  if (list.length === 0) { showPortfolioToast('Nothing on your watchlist yet.'); return; }

  const btn = document.getElementById('watchlist-refresh-btn');
  const origHTML = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '&#8635; Refreshing…'; }

  let updated = 0;
  for (const item of list) {
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(item.query)}&mode=sold`);
      const data = await res.json();
      let newPrice = null;
      if (data.approximateValue && data.approximateValue.medianPrice) {
        newPrice = data.approximateValue.medianPrice;
      } else if (data.results && data.results.length > 0) {
        const v = data.results.map(r => r.price).filter(p => p > 0).sort((a, b) => a - b);
        if (v.length) {
          const mid = Math.floor(v.length / 2);
          newPrice = v.length % 2 === 0 ? (v[mid - 1] + v[mid]) / 2 : v[mid];
        }
      }
      if (newPrice !== null) {
        item.prevPrice = item.currentPrice;
        item.currentPrice = newPrice;
        item.updatedAt = new Date().toISOString();
        updated++;
      }
    } catch { /* skip */ }
  }

  saveWatchlist(list);
  renderWatchlist();
  if (btn) { btn.disabled = false; btn.innerHTML = origHTML; }
  showPortfolioToast(updated > 0
    ? `Refreshed prices for ${updated} item${updated !== 1 ? 's' : ''}.`
    : 'No price data found.');
}

// ---- Set Completion Tracker ----
let completionData = null;
const rainbowMode = true;
let completionVariantFilters = {}; // { setIndex: { name, printRun } }

function getCompletionState() {
  try { return JSON.parse(localStorage.getItem('cardHuddleCompletion') || '{}'); }
  catch { return {}; }
}
function saveCompletionState(state) {
  localStorage.setItem('cardHuddleCompletion', JSON.stringify(state));
  schedulePushUserData();
}

async function loadCompletionProducts() {
  const select = document.getElementById('completion-product-select');
  if (select.options.length > 1) return; // already loaded
  try {
    const data = await fetchChecklistsList();
    // Unreleased products have no cards to own or complete, so they are listed
    // in the checklist browser only — an empty option here is a dead end.
    data.products.filter(p => !_isUnreleased(p)).forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      // name already contains the year (e.g. "2025 Bowman Football") — don't prepend it again
      opt.textContent = p.name;
      select.appendChild(opt);
    });
    syncComboboxFromSelect(document.getElementById('cl-combo-product'));
  } catch (err) { console.error('Failed to load products for completion:', err); }
}

async function loadCompletionProduct() {
  const select = document.getElementById('completion-product-select');
  const productId = select.value;
  const setsEl = document.getElementById('completion-sets');
  const progressEl = document.getElementById('completion-progress');
  const subtabs = document.getElementById('completion-subtabs');
  if (!productId) {
    setsEl.innerHTML = ''; progressEl.classList.add('hidden');
    subtabs.style.display = 'none';
    document.getElementById('completion-player-panel').style.display = 'none';
    document.getElementById('completion-set-panel').style.display = '';
    return;
  }

  setsEl.innerHTML = '<div class="checklist-loading"><div class="spinner"></div><span>Loading...</span></div>';
  try {
    completionData = await fetchChecklistProduct(productId);
    progressEl.classList.remove('hidden');
    subtabs.style.display = '';
    switchCompletionSubtab('set');
    renderCompletionSets();
    populatePlayerSelect();
  } catch (err) {
    setsEl.innerHTML = `<p>Error loading product.</p>`;
  }
}

function toggleRainbowHelp(e) {
  if (e) e.stopPropagation();
  const pop = document.getElementById('rainbow-help-popover');
  const btn = document.querySelector('.rainbow-help-btn');
  if (!pop || !btn) return;
  const open = pop.classList.toggle('open');
  btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) {
    const dismiss = (ev) => {
      if (pop.contains(ev.target) || btn.contains(ev.target)) return;
      pop.classList.remove('open');
      btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', dismiss);
    };
    setTimeout(() => document.addEventListener('click', dismiss), 0);
  }
}

function toggleCompletionVariantFilter(si, variantName, printRun) {
  const current = completionVariantFilters[si];
  if (current && current.name === variantName) {
    delete completionVariantFilters[si];
  } else {
    completionVariantFilters[si] = { name: variantName, printRun: printRun || '' };
  }
  renderCompletionSets();
}

function renderCompletionSets() {
  if (!completionData) return;
  const state = getCompletionState();
  const productKey = completionData.id || completionData.name;
  const owned = state[productKey] || {};

  let totalCards = 0, ownedCount = 0;
  const setsEl = document.getElementById('completion-sets');

  let html = '';
  completionData.sets.forEach((set, si) => {
    const setKey = `s${si}`;
    const cards = set.cards || [];
    const allVariants = buildVariants(set);

    // Determine which variants to show based on filter
    const activeFilter = completionVariantFilters[si];
    const displayVariants = activeFilter
      ? allVariants.filter(v => v.name === activeFilter.name)
      : allVariants;
    // Find the variant index for the active filter (for checkbox keys)
    const activeVi = activeFilter
      ? allVariants.findIndex(v => v.name === activeFilter.name)
      : -1;

    let setTotal = 0, setOwned = 0;

    // Count totals across ALL variants (not just filtered)
    cards.forEach((c, ci) => {
      allVariants.forEach((v, vi) => {
        setTotal++;
        if (owned[`${setKey}_c${ci}_v${vi}`]) setOwned++;
      });
    });
    totalCards += setTotal;
    ownedCount += setOwned;

    const pct = setTotal > 0 ? Math.round((setOwned / setTotal) * 100) : 0;
    const isComplete = pct === 100;

    const categoryBadge = set.category === 'autograph' ? '<span class="checklist-badge auto">AUTO</span>'
      : set.category === 'memorabilia' ? '<span class="checklist-badge memo">MEMO</span>'
      : set.category === 'insert' ? '<span class="checklist-badge insert">INSERT</span>'
      : '<span class="checklist-badge base">BASE</span>';

    // Build parallel filter badges (like normal checklist)
    const parallelsList = allVariants.map(v => {
      const pr = v.printRun ? ` /${v.printRun}` : '';
      const isActive = activeFilter && activeFilter.name === v.name;
      const nameEsc = escHtml(v.name).replace(/'/g, "\\'");
      return `<span class="checklist-parallel ${isActive ? 'checklist-parallel-active' : ''}" onclick="event.stopPropagation(); toggleCompletionVariantFilter(${si}, '${nameEsc}', '${v.printRun || ''}')">${escHtml(v.name)}${pr}</span>`;
    }).join('');

    const filterLabel = activeFilter ? `<span class="checklist-variant-label">${escHtml(activeFilter.name)}${activeFilter.printRun ? ' /' + activeFilter.printRun : ''}</span>` : '';

    html += `<div class="completion-set ${isComplete ? 'complete' : ''}">
      <div class="completion-set-header" onclick="toggleCompletionSet(${si})">
        <div class="completion-set-title-row">
          ${categoryBadge}
          <span class="completion-set-name">${escHtml(set.name)}</span>
          <span class="completion-set-count">${setOwned}/${setTotal} (${pct}%)</span>
          ${filterLabel}
          <div class="completion-mini-bar"><div class="completion-mini-fill" style="width:${pct}%"></div></div>
        </div>
        <div class="checklist-parallels-row">${parallelsList}</div>
      </div>
      <div class="completion-set-cards hidden" id="completion-cards-${si}">
        <table class="checklist-table completion-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Player</th>
              <th>Team</th>
              <th>Variants</th>
            </tr>
          </thead>
          <tbody>`;

    cards.forEach((c, ci) => {
      const year = completionData.year || '2025';
      const brand = (completionData.brand || 'Bowman').replace(/'/g, "\\'");
      const setName = set.name.replace(/'/g, "\\'");
      const category = set.category || 'base';
      const playerEsc = escHtml(c.player || 'Unknown').replace(/'/g, "\\'");
      const cardNum = escHtml(c.number).replace(/'/g, "\\'");
      const printRun = c.printRun ? String(c.printRun) : '';

      const variantsToRender = activeFilter ? [{ v: displayVariants[0], vi: activeVi }] : allVariants.map((v, vi) => ({ v, vi }));

      // One row per card. All variants for that card render as inline chips.
      // Clicking the chip's LABEL TEXT opens an inline For Sale listings panel
      // for that exact variant; the checkbox still toggles owned state.
      const chipsHtml = variantsToRender.map(({ v, vi }) => {
        const key = `${setKey}_c${ci}_v${vi}`;
        const checked = owned[key] ? 'checked' : '';
        const isOwned = owned[key];
        const prDisplay = v.printRun ? ' /' + v.printRun : '';
        const variantName = (v.name || '').replace(/'/g, "\\'");
        const variantPr = v.printRun ? String(v.printRun) : '';
        return `<label class="completion-variant-check ${isOwned ? 'owned' : ''}">
          <input type="checkbox" ${checked} onchange="toggleCompletionCard('${productKey}','${key}',this)" />
          <span class="completion-variant-text" onclick="event.preventDefault(); event.stopPropagation(); openVariantListings(this, '${playerEsc}', '${year}', '${brand}', '${setName}', '${category}', '${cardNum}', '${variantName}', '${variantPr}')">${escHtml(v.name)}${prDisplay}</span>
        </label>`;
      }).join('');

      // A row is "owned" only when every visible variant on it is checked.
      const allOwned = variantsToRender.length > 0 && variantsToRender.every(({ vi }) => owned[`${setKey}_c${ci}_v${vi}`]);
      const firstVariant = variantsToRender[0]?.v || allVariants[0];
      // Rainbow-cost button — only meaningful when rainbow mode is on AND
      // there's more than one variant on the card. Stores enough data on
      // the button itself so calculateRainbowCost can read it without
      // re-deriving from the table.
      const rainbowBtn = (rainbowMode && allVariants.length > 1)
        ? `<button class="rainbow-cost-btn" onclick="calculateRainbowCost(this, '${productKey}','${setKey}_c${ci}','${playerEsc}','${year}','${brand}','${setName}','${category}','${cardNum}', ${ci})">Rainbow $?</button>`
        : '';
      const rainbowViewBtn = (allVariants.length > 1)
        ? `<button class="rainbow-view-btn" onclick="openRainbowGridForCard(${si}, ${ci})" title="Open rainbow grid">View Rainbow</button>`
        : '';

      html += `<tr class="${allOwned ? 'completion-row-owned' : ''}" data-card-idx="${ci}">
        <td class="cl-num">${escHtml(c.number)}</td>
        <td class="cl-player"><a href="#" class="cl-player-link" onclick="event.preventDefault(); toggleCompletionListings(this, '${playerEsc}', '${year}', '${brand}', '${setName}', '${category}', '${cardNum}', '${(firstVariant && firstVariant.printRun) || printRun}')">${escHtml(c.player || 'Unknown')}</a></td>
        <td class="cl-team">${escHtml(c.team || '')}</td>
        <td class="completion-variant-cell"><div class="completion-variants">${chipsHtml}${rainbowBtn}${rainbowViewBtn}</div></td>
      </tr>`;
    });

    html += `</tbody></table>
      </div></div>`;
  });

  setsEl.innerHTML = html;

  // Update overall progress
  const overallPct = totalCards > 0 ? Math.round((ownedCount / totalCards) * 100) : 0;
  document.getElementById('completion-bar').style.width = overallPct + '%';
  document.getElementById('completion-text').textContent = `${ownedCount} / ${totalCards} cards (${overallPct}%)`;
}

function toggleCompletionSet(idx) {
  const el = document.getElementById(`completion-cards-${idx}`);
  if (!el) return;
  const isHidden = el.classList.toggle('hidden');
  // Mirror open/closed state on the parent set so the chevron CSS can rotate.
  const setEl = el.closest('.completion-set');
  if (setEl) setEl.classList.toggle('expanded', !isHidden);
}

function toggleCompletionCard(productKey, cardKey, checkbox) {
  const state = getCompletionState();
  if (!state[productKey]) state[productKey] = {};
  if (checkbox.checked) {
    state[productKey][cardKey] = true;
  } else {
    delete state[productKey][cardKey];
  }
  saveCompletionState(state);

  // Update the label styling without re-rendering
  const label = checkbox.closest('.completion-variant-check');
  if (label) label.classList.toggle('owned', checkbox.checked);

  // Update counts in-place
  updateCompletionCounts();
}

function updateCompletionCounts() {
  if (!completionData) return;
  const state = getCompletionState();
  const productKey = completionData.id || completionData.name;
  const owned = state[productKey] || {};

  let totalCards = 0, ownedCount = 0;

  completionData.sets.forEach((set, si) => {
    const setKey = `s${si}`;
    const cards = set.cards || [];
    const variants = buildVariants(set);
    let setTotal = 0, setOwned = 0;

    cards.forEach((c, ci) => {
      variants.forEach((v, vi) => {
        setTotal++;
        if (owned[`${setKey}_c${ci}_v${vi}`]) setOwned++;
      });
    });
    totalCards += setTotal;
    ownedCount += setOwned;

    const pct = setTotal > 0 ? Math.round((setOwned / setTotal) * 100) : 0;

    // Update set header count and progress bar
    const setEl = document.querySelectorAll('.completion-set')[si];
    if (setEl) {
      const countEl = setEl.querySelector('.completion-set-count');
      if (countEl) countEl.textContent = `${setOwned}/${setTotal} (${pct}%)`;
      const fillEl = setEl.querySelector('.completion-mini-fill');
      if (fillEl) fillEl.style.width = pct + '%';
      setEl.classList.toggle('complete', pct === 100);
    }

    // Update player counts within this set
    const cardsContainer = document.getElementById(`completion-cards-${si}`);
    if (cardsContainer) {
      const playerGroups = {};
      cards.forEach((c, ci) => {
        const pName = c.player || 'Unknown';
        if (!playerGroups[pName]) playerGroups[pName] = [];
        playerGroups[pName].push({ ci });
      });

      const pctEls = cardsContainer.querySelectorAll('.completion-player-pct');
      let pIdx = 0;
      Object.keys(playerGroups).forEach(playerName => {
        const playerCards = playerGroups[playerName];
        let pOwned = 0, pTotal = 0;
        playerCards.forEach(c => {
          variants.forEach((v, vi) => {
            pTotal++;
            if (owned[`${setKey}_c${c.ci}_v${vi}`]) pOwned++;
          });
        });
        const pctEl = pctEls[pIdx];
        if (pctEl) {
          pctEl.textContent = `${pOwned}/${pTotal}`;
          pctEl.classList.toggle('complete', pOwned === pTotal && pTotal > 0);
        }
        pIdx++;
      });
    }
  });

  // Update overall progress
  const overallPct = totalCards > 0 ? Math.round((ownedCount / totalCards) * 100) : 0;
  const barEl = document.getElementById('completion-bar');
  const textEl = document.getElementById('completion-text');
  if (barEl) barEl.style.width = overallPct + '%';
  if (textEl) textEl.textContent = `${ownedCount} / ${totalCards} cards (${overallPct}%)`;
}

// Toggle inline for-sale listings in completion view
function toggleCompletionListings(linkEl, player, year, brand, setName, category, cardNum, printRun) {
  const group = linkEl.closest('.completion-player-group');
  const slot = group.querySelector('.completion-player-listings-slot');

  // If already open, close it
  if (slot.innerHTML) {
    slot.innerHTML = '';
    linkEl.classList.remove('cl-player-active');
    return;
  }

  linkEl.classList.add('cl-player-active');
  const query = buildChecklistQuery(player, year, brand, setName, category, printRun);

  slot.innerHTML = `
    <div class="cl-listings-panel completion-listings-panel">
      <div class="cl-listings-header">
        <div class="cl-listings-tabs">
          <button class="cl-listings-tab active" data-lmode="forsale">For Sale</button>
          <button class="cl-listings-tab" data-lmode="sold">Sold</button>
        </div>
        <button class="cl-listings-close" title="Close">&times;</button>
      </div>
      <div class="cl-listings-body">
        <div class="cl-listings-loading"><div class="spinner"></div><span>Searching eBay...</span></div>
      </div>
    </div>
  `;

  const tabs = slot.querySelectorAll('.cl-listings-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      fetchPlayerListings(slot, query, tab.dataset.lmode);
    });
  });

  slot.querySelector('.cl-listings-close').addEventListener('click', () => {
    slot.innerHTML = '';
    linkEl.classList.remove('cl-player-active');
  });

  fetchPlayerListings(slot, query, 'forsale');
}

// Open an inline For Sale listings panel for one specific variant
// (e.g. clicking a "Mirror Purple /299" chip on Sauce Gardner's row).
// Works in both views:
//   - Set view: chips live inside a <table>, panel inserted as a new <tr>
//   - Player view: chips live in a div, panel inserted as a sibling div
// Results are filtered "extra strict" — title must include the variant
// name and (if present) the print run, so we don't show off-target hits.
function openVariantListings(spanEl, player, year, brand, setName, category, cardNum, variantName, printRun) {
  const inTable = !!spanEl.closest('tr');
  const variantsWrap = spanEl.closest('.completion-variants');
  const anchor = inTable ? spanEl.closest('tr') : variantsWrap;
  if (!anchor) return;

  // Close any panel currently open right after this anchor
  const existing = anchor.nextElementSibling;
  if (existing && (existing.classList.contains('cl-listings-row') || existing.classList.contains('cl-listings-block'))) {
    existing.remove();
    (variantsWrap || anchor).querySelectorAll('.completion-variant-active').forEach(s => s.classList.remove('completion-variant-active'));
    if (existing.dataset.variantKey === spanEl.dataset.variantKey) return;
  }

  // Mark this chip as active so we know which one is open
  spanEl.classList.add('completion-variant-active');
  const variantKey = `${cardNum}_${variantName}_${printRun}`;
  spanEl.dataset.variantKey = variantKey;

  const innerHtml = `
    <div class="cl-listings-panel completion-listings-panel">
      <div class="cl-listings-header">
        <span class="cl-listings-title">${escHtml(variantName || 'Variant')}${printRun ? ' /' + escHtml(printRun) : ''} — For Sale</span>
        <button class="cl-listings-close" title="Close">&times;</button>
      </div>
      <div class="cl-listings-body">
        <div class="cl-listings-loading"><div class="spinner"></div><span>Searching eBay...</span></div>
      </div>
    </div>`;

  let panel;
  if (inTable) {
    panel = document.createElement('tr');
    panel.className = 'cl-listings-row';
    const colCount = anchor.cells.length || 4;
    panel.innerHTML = `<td colspan="${colCount}">${innerHtml}</td>`;
  } else {
    panel = document.createElement('div');
    panel.className = 'cl-listings-block';
    panel.innerHTML = innerHtml;
  }
  panel.dataset.variantKey = variantKey;
  anchor.parentNode.insertBefore(panel, anchor.nextSibling);
  panel.querySelector('.cl-listings-close').addEventListener('click', () => {
    panel.remove();
    spanEl.classList.remove('completion-variant-active');
  });

  // Build a strict query: standard checklist query + variant name
  const baseQuery = buildChecklistQuery(player, year, brand, setName, category, printRun);
  const query = variantName ? `${baseQuery} ${variantName}` : baseQuery;
  fetchVariantListings(panel.querySelector('.cl-listings-body'), query, variantName, printRun);
}

// AUCTION | BUY_IT_NOW | BOTH (auction with BIN) | UNKNOWN
function classifyBuyingOption(item) {
  const opts = Array.isArray(item.buyingOptions) ? item.buyingOptions : [];
  const hasAuction = opts.includes('AUCTION');
  const hasFixed = opts.includes('FIXED_PRICE');
  if (hasAuction && hasFixed) return 'BOTH';
  if (hasAuction) return 'AUCTION';
  if (hasFixed) return 'BUY_IT_NOW';
  return 'UNKNOWN';
}

// How a sale closed, for sold results. Worth saying because the three mean
// different things when you're reading a comp: an auction price is what the
// market bid that day, a listing price is the seller's number met in full,
// and a best offer settled somewhere under an asking price eBay doesn't
// publish. Silent when the provider didn't tell us, rather than guessing.
function saleTypeNoteHtml(item) {
  const t = item && item.saleType;
  if (t === 'offer')  return '<span class="sale-type sale-type-offer" title="Sold below the asking price — eBay does not publish accepted offer amounts">Best offer</span>';
  if (t === 'auction') {
    const bids = Number(item.bids) > 0 ? ` &middot; ${Number(item.bids)} bid${Number(item.bids) === 1 ? '' : 's'}` : '';
    return `<span class="sale-type sale-type-auction" title="Closed at auction">Auction${bids}</span>`;
  }
  if (t === 'fixed')  return '<span class="sale-type sale-type-fixed" title="Sold at the seller\'s asking price">Listing price</span>';
  return '';
}

function buyingOptionBadgeHtml(item) {
  const kind = classifyBuyingOption(item);
  if (kind === 'AUCTION')    return '<span class="cl-buyopt cl-buyopt-auction">Auction</span>';
  if (kind === 'BUY_IT_NOW') return '<span class="cl-buyopt cl-buyopt-bin">Buy It Now</span>';
  if (kind === 'BOTH')       return '<span class="cl-buyopt cl-buyopt-both">Auction + BIN</span>';
  return '<span class="cl-buyopt cl-buyopt-bin">Buy It Now</span>';
}

function listingCardHtml(item) {
  return `
    <a class="cl-listing-item" href="${escHtml(epnUrl(item.itemUrl))}" target="_blank" rel="noopener noreferrer">
      ${item.imageUrl ? `<img class="cl-listing-img" src="${escHtml(item.imageUrl)}" alt="" loading="lazy" />` : '<div class="cl-listing-noimg">&#127183;</div>'}
      <div class="cl-listing-price">$${parseFloat(item.price).toFixed(2)}</div>
      ${buyingOptionBadgeHtml(item)}
      <div class="cl-listing-title">${escHtml(item.title)}</div>
      ${EBAY_TAG}
    </a>`;
}

// Paginated variant listings — fetches 40 at a time, loads more when the
// sentinel at the bottom of the scrollable grid comes into view. If the
// strict filter wipes the first page, falls back to showing the unfiltered
// API results under a "Similar listings" header.
async function fetchVariantListings(container, query, variantName, printRun, fopts) {
  const state = {
    query, variantName, printRun, fopts: fopts || {},
    offset: 0, pageSize: 40,
    loading: false, hasMore: true,
    mode: 'strict',
    totalShown: 0,
    grid: null, sentinel: null, observer: null,
  };
  container._scrollState = state;
  container.innerHTML = '<div class="cl-listings-loading"><div class="spinner"></div><span>Searching eBay...</span></div>';
  await loadVariantPage(container);
}

async function loadVariantPage(container) {
  const s = container._scrollState;
  if (!s || s.loading || !s.hasMore) return;
  s.loading = true;
  if (s.loadMoreBtn) {
    s.loadMoreBtn.disabled = true;
    s.loadMoreBtn.textContent = 'Loading…';
  }
  try {
    const params = new URLSearchParams({ q: s.query, mode: 'forsale', limit: String(s.pageSize), offset: String(s.offset) });
    if (s.fopts.clientFilter) params.set('filter', 'client');
    const res = await fetch(`/api/search?${params}`);
    const data = await safeJson(res);
    if (!res.ok) throw new Error(data.error || `Server error ${res.status}`);
    const raw = data.results || [];
    let items = (s.mode === 'strict' && s.variantName)
      ? filterStrictVariant(raw, s.variantName, s.printRun, { ...s.fopts, relaxPrintRun: s.relaxed })
      : raw;
    // Before falling back to "similar": the same parallel, with the print run
    // allowed to be missing from the title.
    if (s.offset === 0 && !items.length && s.mode === 'strict' && s.variantName && s.printRun && !s.relaxed) {
      s.relaxed = true;
      items = filterStrictVariant(raw, s.variantName, s.printRun, { ...s.fopts, relaxPrintRun: true });
    }
    if (s.offset === 0 && items.length === 0 && raw.length > 0 && s.mode === 'strict') {
      s.mode = 'similar';
      items = raw;
    }
    s.offset += s.pageSize;
    if (raw.length < s.pageSize) s.hasMore = false;
    renderVariantPage(container, items);
  } catch (err) {
    if (s.totalShown === 0) {
      container.innerHTML = `<div class="cl-listings-empty">Error: ${escHtml(err.message)}</div>`;
    }
  } finally {
    s.loading = false;
    if (s.loadMoreBtn && s.hasMore) {
      s.loadMoreBtn.disabled = false;
      s.loadMoreBtn.textContent = 'Load 40 more listings';
    }
  }
}

function renderVariantPage(container, items) {
  const s = container._scrollState;
  if (!s.grid) {
    if (items.length === 0) {
      container.innerHTML = '<div class="cl-listings-empty">No matching For Sale listings.</div>';
      return;
    }
    const header = s.mode === 'similar'
      ? '<div class="cl-similar-header">No exact matches — showing similar listings</div>'
      : '';
    container.innerHTML = `${header}<div class="cl-listings-grid"></div><div class="cl-load-more-wrap"></div>`;
    s.grid = container.querySelector('.cl-listings-grid');
    s.loadMoreWrap = container.querySelector('.cl-load-more-wrap');
    s.loadMoreBtn = document.createElement('button');
    s.loadMoreBtn.type = 'button';
    s.loadMoreBtn.className = 'cl-load-more-btn';
    s.loadMoreBtn.textContent = 'Load 40 more listings';
    s.loadMoreBtn.addEventListener('click', () => loadVariantPage(container));
    s.loadMoreWrap.appendChild(s.loadMoreBtn);
  }
  if (items.length > 0) {
    s.grid.insertAdjacentHTML('beforeend', items.map(listingCardHtml).join(''));
    s.totalShown += items.length;
  }
  if (!s.hasMore) {
    if (s.totalShown > 0) {
      s.loadMoreWrap.innerHTML = '<span class="cl-listings-end">— end of listings —</span>';
    } else {
      container.innerHTML = '<div class="cl-listings-empty">No matching For Sale listings.</div>';
    }
  }
}

// Strict filter: title must contain the variant name (case-insensitive) AND,
// if a print run is given, the literal "/<n>" must appear. Drops auto/relic
// hits when the variant isn't itself an auto/relic, and drops obviously
// wrong color parallels.
// Generic words in a parallel name that shouldn't be required in the title —
// they're filler ("Prizm", "Parallel") or the synthesized "Base" label.
const _RB_GENERIC_WORDS = new Set(['prizm', 'prizms', 'parallel', 'parallels', 'variation',
  'variations', 'rc', 'rookie', 'sp', 'ssp', 'the', 'of', 'to', 'and', 'card', 'cards',
  'numbered', 'insert', 'base', 'set']);

// Distinctive parallel "effect"/pattern names that denote a SEPARATE parallel,
// so a plain "Blue" should not match a "Blue Ice". Deliberately excludes
// ubiquitous finishes (refractor, holo, prizm, fractor) that are often dropped
// or added inconsistently in titles — gating on those would tank recall on
// Chrome/Bowman.
const _RB_EXCLUSIVE_EFFECTS = ['cracked ice', 'tie-dye', 'tie dye', 'snake skin', 'fast break',
  'ice', 'wave', 'disco', 'mojo', 'shimmer', 'velocity', 'genesis', 'reactive', 'flash',
  'pulsar', 'sparkle', 'hyper', 'cosmic', 'lava', 'tiger', 'snakeskin', 'galaxy', 'choice',
  'scope', 'atomic', 'dragon', 'butterfly', 'seismic', 'concourse', 'pandora', 'camo',
  // Topps Chrome's rainbow: each of these is its own parallel, so a plain
  // "Aqua Refractor" is not an "Aqua RayWave", nor a "Refractor" an X-Fractor.
  'raywave', 'sonar', 'geometric', 'speckle', 'xfractor', 'superfractor', 'negative', 'sepia',
  'logofractor', 'vinyl', 'checker', 'checkerboard', 'zebra', 'peacock', 'fireworks', 'kaleidoscope', 'lazer',
  'pigskin', 'leather', 'pulse', 'mini diamond', 'diamond', 'prism refractor'];

// One spelling per effect before it is looked for: "X-Fractor", "Xfractor"
// and "X Fractor" are one parallel, as are "Ray Wave" and "RayWave".
function _rbEffectText(s) {
  return String(s || '').replace(/\bx[\s-]?fractors?\b/g, 'xfractor').replace(/\bray[\s-]?wave\b/g, 'raywave')
    .replace(/\bsuper[\s-]?fractors?\b/g, 'superfractor').replace(/\blogo[\s-]?fractors?\b/g, 'logofractor')
    .replace(/\blaser\b/g, 'lazer');
}

// Which exclusive effects appear in a string (phrases by substring, single
// words on token boundaries so 'ice' doesn't match "price").
function _rbEffectsIn(s) {
  s = _rbEffectText(s);
  const found = new Set();
  for (const e of _RB_EXCLUSIVE_EFFECTS) {
    const hit = /[ -]/.test(e) ? s.includes(e) : new RegExp('\\b' + e + '\\b').test(s);
    if (hit) found.add(e);
  }
  return found;
}

// Filter For Sale results down to the ones that really are this parallel.
// Thorough but precise: handles the Base tier (exclude any parallel/numbering),
// color exclusivity (a Blue variant never matches a Green listing), multi-color
// parallels, bounded print runs (/25 != /250), and auto/relic exclusion.
// Team names that carry a colour. "Green Bay Packers" is not a Green parallel,
// and before these were taken out, a Packers card could match no parallel but
// Green (and its base card none at all): the colour test read the team.
const _RB_TEAM_COLOR_PHRASES = ['green bay', 'red sox', 'white sox', 'blue jays', 'red wings',
  'blue jackets', 'blue devils', 'black knights', 'red raiders', 'golden state', 'silver knights',
  'orange county', 'red storm', 'blue hens', 'scarlet knights', 'red wolves'];
function _rbWithoutTeams(t) {
  let s = t;
  for (const ph of _RB_TEAM_COLOR_PHRASES) if (s.includes(ph)) s = s.split(ph).join(' ');
  return s;
}
// One word of a parallel's name, the way titles spell it: no plural ("Pink
// Refractors" is "Pink Refractor" on eBay), no punctuation.
const _rbWord = (w) => { w = w.replace(/[^a-z0-9]/g, ''); return w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w; };

// Product lines a title can name that make it another product: a 2024 Topps
// Chrome rainbow is not 2024 Topps Chrome Update, Sapphire or Logofractor.
const _RB_PRODUCT_LINES = ['donruss', 'update', 'sapphire', 'logofractor', 'heritage', 'optic', 'mosaic', 'select',
  'chronicles', 'finest', 'bowman', 'stadium club', 'cosmic', 'gilded', 'obsidian', 'phoenix', 'absolute',
  'certified', 'contenders', 'spectra', 'prestige', 'illusions', 'flawless', 'immaculate', 'national treasures',
  'zenith', 'hoops', 'revolution', 'court kings', 'recon', 'noir', 'photogenic', 'draft picks', 'luminance'];
const _RB_SET_GENERIC = /^(base( set)?|rookies?|base rookies|veterans?|rookie variations?|base variations?|legends?|retired)$/;

function filterStrictVariant(items, variantName, printRun, opts) {
  const relaxPrintRun = !!(opts && opts.relaxPrintRun);
  // The product's own name, and its other sets: a title naming a line the
  // product is not, or another of its sets ("Youthquake" on a base card's
  // rainbow), is another card.
  const productName = String((opts && opts.product) || '').toLowerCase();
  const foreignLines = productName ? _RB_PRODUCT_LINES.filter(w => !productName.includes(w)) : [];
  const ownSet = String((opts && opts.setName) || '').toLowerCase();
  const year = String((opts && opts.year) || '');
  const number = String((opts && opts.number) || '').toLowerCase().replace(/^#/, '').replace(/-/g, '');
  const otherSets = ((opts && opts.otherSets) || []).map(n => String(n).toLowerCase().replace(/\s+/g, ' ').trim())
    .filter(n => n.length >= 5 && !_RB_SET_GENERIC.test(n) && !ownSet.includes(n) && !n.includes(ownSet || '\u0000'));
  const v = (variantName || '').toLowerCase().trim();
  const isBase = !v || v === 'base';
  // An autograph or relic SET's parallels are autographs and relics: its
  // listings say "Auto", and the parallel's own name ("Gold") never does. They
  // used to be thrown out for it, so an autograph rainbow matched nothing.
  const cat = String((opts && opts.category) || '').toLowerCase();
  const setName = String((opts && opts.setName) || '').toLowerCase();
  const wantsAuto = /\bauto/.test(v) || cat === 'autograph' || /\b(auto|autographs?|signatures?|ink)\b/.test(setName);
  const wantsRelic = /\b(patch|relic|jersey|memorabilia)\b/.test(v) || cat === 'memorabilia'
    || /\b(patch|patches|relics?|jerseys?|memorabilia|materials?|swatch|swatches|fabrics?|threads|gear)\b/.test(setName);

  // Distinctive words the title must contain (skip generic filler).
  const words = v.split(/[\s,]+/)
    .map(_rbWord)
    .filter(w => w.length > 2 && !_RB_GENERIC_WORDS.has(w));
  // Colors named in the variant — used for exclusivity (and to allow
  // multi-color parallels like "Red White Blue").
  const variantColors = _PARALLEL_COLORS.filter(c => new RegExp('\\b' + c + '\\b').test(v));
  const variantEffects = _rbEffectsIn(v);
  const prRe = printRun ? new RegExp('/\\s*' + printRun + '(?![0-9])') : null;

  return items.filter(item => {
    const full = String(item.title || '').toLowerCase();
    // Colours and effects are read with team names taken out.
    const title = _rbWithoutTeams(full);
    const tokens = new Set(title.split(/[^a-z0-9]+/).filter(Boolean));
    // "X-Fractor" and "Xfractor", "Tie-Dye" and "Tie Dye": one spelling.
    const compact = full.replace(/[^a-z0-9]/g, '');

    // Print run, bounded so /25 never matches /250. Relaxed mode keeps it as a
    // positive-only signal — many sellers omit "/25" from the title, so a hard
    // requirement here is the single biggest source of "no listing" variants.
    // Even relaxed, a title that names a DIFFERENT print run is a different
    // numbered parallel and stays excluded.
    if (prRe) {
      if (!relaxPrintRun) {
        if (!prRe.test(title.replace(/(?<![a-z])pop(?:ulation)?\.?\s*(?:of\s*)?[:#=-]?\s*\d{1,5}(?:\/\s*\d{1,5}|\s*of\s*\d{1,5})?/gi, ' '))) return false;
      } else {
        // A season ("2025/26") is not a print run, nor a population ("Pop 1/1");
        // inlined, as this function is also run on its own by rainbow-match.test.
        const other = String(title).replace(/(?<![a-z])pop(?:ulation)?\.?\s*(?:of\s*)?[:#=-]?\s*\d{1,5}(?:\/\s*\d{1,5}|\s*of\s*\d{1,5})?/gi, ' ')
          .replace(/(?<!\d)((?:19|20)\d{2})\s*[\/-]\s*(\d{2})(?!\d)/g,
          (m, y, yy) => ((+y + 1) % 100 === +yy ? y : m)).match(/\/\s*(\d{1,4})(?![0-9])/);
        if (other && other[1] !== String(printRun)) return false;
      }
    }

    if (foreignLines.some(w => new RegExp('\\b' + w + '\\b').test(title))) return false;
    // Another year is another card: "2025 Topps Chrome" on 2024's rainbow.
    // A season ("2023-24") carries its first year, which is the product's.
    if (year) {
      const years = (full.match(/\b(19[5-9]\d|20[0-3]\d)\b/g) || []);
      if (years.length && !years.includes(year)) return false;
    }
    // Another card number is another card: #USC200 or SITP-8 is not #88.
    if (number) {
      // "#1/1" and "#5/25" are print runs, not card numbers.
      const nums = [...full.matchAll(/#\s*([a-z]{0,6}-?\d{1,4}[a-z]?)\b(?!\s*\/)/g)].map(m => m[1].replace(/-/g, ''));
      if (nums.length && !nums.includes(number)) return false;
    }
    if (otherSets.some(n => title.includes(n))) return false;

    if (isBase) {
      // Base = no parallel wording, no color, no serial numbering.
      if (_PARALLEL_COLORS.some(c => tokens.has(c))) return false;
      if (SCAN_KEY_PARALLEL_WORDS && [...SCAN_KEY_PARALLEL_WORDS].some(p => tokens.has(p))) return false;
      if (SCAN_KEY_PARALLEL_PHRASES.some(ph => title.includes(ph))) return false;
      if (!printRun && /\/\s*\d{1,4}\b/.test(title)) return false;
    } else {
      // Every distinctive word of the parallel must appear.
      for (const w of words) if (!full.includes(w) && !compact.includes(w)) return false;
      // Color exclusivity: drop listings that carry a color the variant doesn't
      // — a plain "Refractor" included, which took the Pink Refractor's price
      // when the test only ran for parallels that name a colour.
      const bad = _PARALLEL_COLORS.filter(c => !variantColors.includes(c));
      if (bad.some(c => tokens.has(c))) return false;
      // Effect exclusivity: a plain "Blue" shouldn't match a "Blue Ice" — drop
      // listings carrying a distinct parallel effect the variant doesn't name.
      for (const e of _rbEffectsIn(title)) {
        if (!variantEffects.has(e)) return false;
      }
      // And the variant's own effects must be there ("X-Fractor" is not a
      // plain Refractor listing).
      for (const e of variantEffects) if (!_rbEffectsIn(title).has(e)) return false;
    }

    if (!wantsAuto && /\bauto(graph)?\b/.test(title)) return false;
    if (!wantsRelic && /\b(patch|relic|jersey number|memorabilia|logoman)\b/.test(title)) return false;
    // And the other way: an autograph set's rainbow is autographs.
    if (wantsAuto && cat === 'autograph' && !/\b(auto|autograph|autographed|signed|signature|ink)\b/.test(full)) return false;
    return true;
  });
}

// Titles that mean the listing isn't a single genuine copy of the card — lots,
// reprints, customs, digital art, "pick your card" break spots, or damaged
// goods. A cheapest-price search is exactly where these sneak in and wreck the
// total, so we drop them before choosing a price.
const _RB_JUNK_PATTERNS = [
  /\breprints?\b/, /\bre-?print/, /\bcustom\b/, /\bnovelty\b/, /\baceo\b/,
  /\bproxy\b/, /\bdigital\b/, /\bfacsimile\b/,
  /\blots?\b/, /\bbundle\b/, /\bmystery\b/, /\brepack/,
  /\byou\s*pick\b/, /\bu\s*pick\b/, /\bpick\s*(your|a|one|from|the)\b/, /\bchoose\b/,
  /\bcase\s*break\b/, /\bbreak\s*spot\b/, /\brandom\b/,
  /\bdamaged\b/, /\bcreased?\b/, /\bpoor\s*condition\b/, /\bas[-\s]*is\b/, /\btrimmed\b/,
];
function _rbLooksJunk(title) {
  const t = String(title || '').toLowerCase();
  return _RB_JUNK_PATTERNS.some(re => re.test(t));
}

// Choose the cheapest *believable* listing from a variant's matches. Items are
// already filtered to the right parallel; here we drop obvious junk and guard
// against anomalously-cheap outliers (a stray lot or damaged copy) by ignoring
// anything priced far below the pool's middle before taking the lowest that
// remains. Returns { listing, pool } or null when nothing usable is left.
function pickRainbowListing(items) {
  const priced = (items || [])
    .filter(r => parseFloat(r.price) > 0 && !_rbLooksJunk(r.title))
    .sort((a, b) => parseFloat(a.price) - parseFloat(b.price));
  if (priced.length === 0) return null;
  // Too few to reason about outliers — trust the cheapest clean listing.
  if (priced.length < 4) return { listing: priced[0], pool: priced.length };
  // Skip listings priced below 25% of the pool median (near-certainly a lot,
  // damaged copy, or misprice), then take the cheapest believable one.
  const median = parseFloat(priced[Math.floor(priced.length / 2)].price);
  const floor = median * 0.25;
  const believable = priced.find(r => parseFloat(r.price) >= floor) || priced[0];
  return { listing: believable, pool: priced.length };
}

// Rainbow cost — for the card's row, compute cheapest For Sale price for
// each variant, sum them, and render the result in place of the button.
// cardKey looks like 's<si>_c<ci>' so we can read both indices off it.
// Per-rainbow-result store, keyed by an id we put on the result span.
// Lets the user click the green pill to see all the cheapest listings used.
const _rainbowBreakdowns = {};

// Session cache of priced variants, keyed by the exact For Sale query. Re-running
// a rainbow, re-opening the tab, or pricing the same parallel on another card
// reuses the result instead of re-hitting eBay. Only successful fetches are
// cached, so a transient network error retries next time.
const _rbListingCache = new Map();

async function calculateRainbowCost(btn, productKey, cardKey, player, year, brand, setName, category, cardNum, ci) {
  if (!completionData) { btn.textContent = 'Rainbow: data missing'; return; }
  const m = String(cardKey).match(/^s(\d+)_c(\d+)$/);
  const si = m ? parseInt(m[1], 10) : -1;
  const targetSet = completionData.sets[si];
  if (!targetSet) { btn.textContent = 'Rainbow: set missing'; return; }
  const card = (targetSet.cards || [])[ci];
  if (!card) { btn.textContent = 'Rainbow: card missing'; return; }

  const variants = buildVariants(targetSet, { printRun: card.printRun || '' });

  btn.disabled = true;
  btn.textContent = `Pricing 0/${variants.length}…`;

  // Pre-size an array so writers from concurrent workers don't collide
  const perVariant = new Array(variants.length);
  let priced = 0;
  let unknown = 0;

  // Price a single variant: cache-first, then a For Sale fetch (with a timeout
  // so one hung request can't stall the whole rainbow), strict parallel filter,
  // a print-run-relaxed retry when strict finds nothing, and a junk/outlier-
  // aware cheapest pick. Returns { listing, pool } | null.
  async function priceVariant(v) {
    const baseQuery = buildChecklistQuery(player, year, brand, setName, category, v.printRun || '');
    const q = `${baseQuery} ${_rbQueryName(v.name)}`.trim();
    if (_rbListingCache.has(q)) return _rbListingCache.get(q);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      // Pull a wider pool (50) so the cheapest true match isn't missed when
      // eBay returns lots of near-matches ahead of the right parallel.
      const res = await fetch(`/api/search?${new URLSearchParams({ q, mode: 'forsale', limit: '50', filter: 'client' })}`, { signal: ctrl.signal });
      const data = await safeJson(res);
      const raw = data.results || [];
      const fopts = _rbFilterOpts(targetSet, card);
      let matched = filterStrictVariant(raw, v.name, v.printRun || '', fopts);
      if (matched.length === 0 && v.printRun) {
        matched = filterStrictVariant(raw, v.name, v.printRun || '', { ...fopts, relaxPrintRun: true });
      }
      // The cheapest listing of THIS card when any name its number; the
      // cheapest of the parallel only when none do.
      const numbered = _rbNumbered(matched, card.number);
      const picked = pickRainbowListing(numbered.length ? numbered : matched);
      _rbListingCache.set(q, picked); // cache success (incl. genuine empties)
      return picked;
    } catch (_) {
      return null; // transient failure — don't cache, let it retry later
    } finally {
      clearTimeout(timer);
    }
  }

  const CONCURRENCY = 6;
  let idx = 0;
  let done = 0;
  async function worker() {
    while (idx < variants.length) {
      const myIdx = idx++;
      const v = variants[myIdx];
      const picked = await priceVariant(v);
      if (picked && picked.listing) {
        perVariant[myIdx] = { variant: v, listing: picked.listing, pool: picked.pool };
        priced++;
      } else {
        perVariant[myIdx] = { variant: v, listing: null };
        unknown++;
      }
      done++;
      btn.textContent = `Pricing ${done}/${variants.length}…`;
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const total = perVariant.reduce((sum, x) => sum + (x && x.listing ? parseFloat(x.listing.price) : 0), 0);

  // Stash so the click handler can read back what we found
  const breakdownId = `rb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  _rainbowBreakdowns[breakdownId] = {
    cardLabel: `${player} #${card.number}`,
    perVariant,
    priced,
    unknown,
    total,
  };

  const tooltip = unknown > 0
    ? ` title="${unknown} variant${unknown !== 1 ? 's' : ''} had no listings — click for breakdown"`
    : ' title="Click to see the cheapest listing for each variant"';
  btn.outerHTML = `<button class="rainbow-cost-result" data-rb="${breakdownId}" onclick="showRainbowBreakdown(this)"${tooltip}>Rainbow: $${total.toFixed(2)}${unknown > 0 ? ` (${priced}/${variants.length})` : ''}</button>`;
}

// Click handler for the rainbow result pill — opens an inline panel that
// shows every variant and the cheapest listing the calculator picked.
function showRainbowBreakdown(btn) {
  const id = btn.dataset.rb;
  const data = _rainbowBreakdowns[id];
  if (!data) return;

  // Toggle: if a panel already sits right after the row/group, close it
  const inTable = !!btn.closest('tr');
  const anchor = inTable ? btn.closest('tr') : btn.closest('.completion-variants');
  if (!anchor) return;
  const existing = anchor.nextElementSibling;
  if (existing && (existing.classList.contains('cl-listings-row') || existing.classList.contains('cl-listings-block')) && existing.dataset.rbPanel === id) {
    existing.remove();
    btn.classList.remove('rainbow-cost-active');
    return;
  }

  btn.classList.add('rainbow-cost-active');

  // Cheapest priced variants first; variants with no listing sink to the bottom
  // so the panel reads as a shopping list rather than checklist order.
  const entries = data.perVariant.filter(Boolean);
  const withPrice = entries.filter(e => e.listing)
    .sort((a, b) => parseFloat(a.listing.price) - parseFloat(b.listing.price));
  const missing = entries.filter(e => !e.listing);
  const ordered = [...withPrice, ...missing];

  const rows = ordered.map(entry => {
    const v = entry.variant;
    const pr = v.printRun ? ' /' + escHtml(v.printRun) : '';
    if (!entry.listing) {
      return `<div class="rainbow-breakdown-row missing">
        <span class="rainbow-breakdown-name">${escHtml(v.name)}${pr}</span>
        <span class="rainbow-breakdown-price">no listing</span>
      </div>`;
    }
    const item = entry.listing;
    return `<a class="rainbow-breakdown-row" href="${escHtml(epnUrl(item.itemUrl))}" target="_blank" rel="noopener noreferrer">
      ${item.imageUrl ? `<img class="rainbow-breakdown-img" src="${escHtml(item.imageUrl)}" alt="" loading="lazy" />` : '<div class="rainbow-breakdown-noimg">&#127183;</div>'}
      <div class="rainbow-breakdown-meta">
        <div class="rainbow-breakdown-name">${escHtml(v.name)}${pr}</div>
        <div class="rainbow-breakdown-title">${escHtml(item.title)}</div>
        ${EBAY_TAG}
      </div>
      <div class="rainbow-breakdown-price">$${parseFloat(item.price).toFixed(2)}</div>
    </a>`;
  }).join('');

  const innerHtml = `
    <div class="cl-listings-panel rainbow-breakdown-panel">
      <div class="cl-listings-header">
        <span class="cl-listings-title">${escHtml(data.cardLabel)} — Rainbow breakdown · $${data.total.toFixed(2)}${data.unknown > 0 ? ` (${data.priced}/${data.perVariant.length})` : ''}</span>
        <button class="cl-listings-close" title="Close">&times;</button>
      </div>
      <div class="rainbow-breakdown-list">${rows}</div>
    </div>`;

  let panel;
  if (inTable) {
    panel = document.createElement('tr');
    panel.className = 'cl-listings-row';
    const colCount = anchor.cells.length || 4;
    panel.innerHTML = `<td colspan="${colCount}">${innerHtml}</td>`;
  } else {
    panel = document.createElement('div');
    panel.className = 'cl-listings-block';
    panel.innerHTML = innerHtml;
  }
  panel.dataset.rbPanel = id;
  anchor.parentNode.insertBefore(panel, anchor.nextSibling);
  panel.querySelector('.cl-listings-close').addEventListener('click', () => {
    panel.remove();
    btn.classList.remove('rainbow-cost-active');
  });
}

// ---- Completion Sub-tabs & Player Completion ----
function switchCompletionSubtab(tab) {
  document.querySelectorAll('.completion-subtab').forEach(b => b.classList.toggle('active', b.dataset.subtab === tab));
  document.getElementById('completion-set-panel').style.display = tab === 'set' ? '' : 'none';
  document.getElementById('completion-player-panel').style.display = tab === 'player' ? '' : 'none';
  const rb = document.getElementById('completion-rainbow-panel');
  if (rb) rb.style.display = tab === 'rainbow' ? '' : 'none';
  if (tab === 'player' && completionData) loadPlayerCompletion();
  if (tab === 'rainbow') renderRainbowView();
}

function populatePlayerSelect() {
  const select = document.getElementById('completion-player-select');
  // "All players" is the default — shows every player's chips across every set
  // in one scroll, so the click-to-listings + Rainbow cost features work for
  // anyone without re-selecting.
  select.innerHTML = '<option value="__ALL__">All players</option>';
  if (!completionData) return;

  const players = new Set();
  completionData.sets.forEach(set => {
    (set.cards || []).forEach(c => { if (c.player) players.add(c.player); });
  });

  [...players].sort().forEach(p => {
    const opt = document.createElement('option');
    opt.value = p;
    opt.textContent = p;
    select.appendChild(opt);
  });
  syncComboboxFromSelect(document.getElementById('cl-combo-player'));
}

// ---- Searchable Combobox ----
// Backs a hidden <select> so existing onchange handlers still fire.
// Used for both the product selector and the player selector under
// Set Completion.
function setupCombobox(comboEl) {
  if (!comboEl || comboEl._wired) return;
  comboEl._wired = true;
  const toggle = comboEl.querySelector('.cl-combo-toggle');
  const panel = comboEl.querySelector('.cl-combo-panel');
  const search = comboEl.querySelector('.cl-combo-search');
  const list = comboEl.querySelector('.cl-combo-list');
  const select = document.getElementById(comboEl.dataset.target);
  if (!select) return;

  function close() { panel.classList.add('hidden'); search.value = ''; renderList(''); }
  function open() {
    panel.classList.remove('hidden');
    renderList('');
    setTimeout(() => search.focus(), 0);
  }
  function renderList(filter) {
    const f = filter.toLowerCase().trim();
    const items = Array.from(select.options).filter(o => o.textContent.toLowerCase().includes(f));
    if (items.length === 0) {
      list.innerHTML = '<div class="cl-combo-empty">No matches</div>';
      return;
    }
    list.innerHTML = items.map(o =>
      `<button type="button" class="cl-combo-item${o.value === select.value ? ' active' : ''}" data-value="${escHtml(o.value)}">${escHtml(o.textContent)}</button>`
    ).join('');
    list.querySelectorAll('.cl-combo-item').forEach(btn => {
      btn.addEventListener('click', () => {
        select.value = btn.dataset.value;
        comboEl.querySelector('.cl-combo-value').textContent = btn.textContent;
        select.dispatchEvent(new Event('change'));
        close();
      });
    });
  }

  toggle.addEventListener('click', () => {
    if (panel.classList.contains('hidden')) open();
    else close();
  });
  search.addEventListener('input', () => renderList(search.value));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); toggle.focus(); }
    if (e.key === 'Enter') {
      const first = list.querySelector('.cl-combo-item');
      if (first) first.click();
    }
  });
  // Click outside closes
  document.addEventListener('click', (e) => {
    if (!comboEl.contains(e.target)) close();
  });
}

function syncComboboxFromSelect(comboEl) {
  if (!comboEl) return;
  setupCombobox(comboEl);
  const select = document.getElementById(comboEl.dataset.target);
  if (!select) return;
  const sel = select.options[select.selectedIndex];
  const label = comboEl.querySelector('.cl-combo-value');
  if (label) label.textContent = sel ? sel.textContent : (comboEl.dataset.placeholder || 'Select…');
}

// Wire both comboboxes once on load
document.addEventListener('DOMContentLoaded', () => {
  setupCombobox(document.getElementById('cl-combo-product'));
  setupCombobox(document.getElementById('cl-combo-player'));
});

function loadPlayerCompletion() {
  const selected = document.getElementById('completion-player-select').value;
  const setsEl = document.getElementById('player-completion-sets');
  const progressEl = document.getElementById('player-completion-progress');
  if (!selected || !completionData) { setsEl.innerHTML = ''; progressEl.classList.add('hidden'); return; }

  const allMode = selected === '__ALL__';
  const state = getCompletionState();
  const productKey = completionData.id || completionData.name;
  const owned = state[productKey] || {};
  const year = completionData.year || '2025';
  const brand = (completionData.brand || 'Bowman').replace(/'/g, "\\'");

  let totalCards = 0, ownedCount = 0;
  let html = '';

  completionData.sets.forEach((set, si) => {
    const setKey = `s${si}`;
    const allCards = (set.cards || []).map((c, ci) => ({ ...c, ci }));
    // In single-player mode, narrow to that player. In All mode, keep all.
    const cardsHere = allMode ? allCards : allCards.filter(c => c.player === selected);
    if (cardsHere.length === 0) return;

    // Always show all variants (rainbow) for player completion
    const variants = buildVariants(set);

    // Group this set's visible cards by player so each player gets their own
    // chip row inside the set's expandable body.
    const byPlayer = new Map();
    for (const c of cardsHere) {
      const p = c.player || 'Unknown';
      if (!byPlayer.has(p)) byPlayer.set(p, []);
      byPlayer.get(p).push(c);
    }

    let setTotal = 0, setOwned = 0;
    cardsHere.forEach(c => {
      variants.forEach((v, vi) => {
        setTotal++;
        const key = `${setKey}_c${c.ci}_v${vi}`;
        if (owned[key]) setOwned++;
      });
    });

    totalCards += setTotal;
    ownedCount += setOwned;
    const pct = setTotal > 0 ? Math.round((setOwned / setTotal) * 100) : 0;
    const isComplete = pct === 100;

    const categoryBadge = set.category === 'autograph' ? '<span class="checklist-badge auto">AUTO</span>'
      : set.category === 'memorabilia' ? '<span class="checklist-badge memo">MEMO</span>'
      : set.category === 'insert' ? '<span class="checklist-badge insert">INSERT</span>'
      : '<span class="checklist-badge base">BASE</span>';

    const setNameEsc = set.name.replace(/'/g, "\\'");
    const category = set.category || 'base';

    html += `<div class="completion-set ${isComplete ? 'complete' : ''}">
      <div class="completion-set-header" onclick="togglePlayerCompletionSet(${si})">
        ${categoryBadge}
        <span class="completion-set-name">${escHtml(set.name)}</span>
        <span class="completion-set-count">${setOwned}/${setTotal} (${pct}%)</span>
        <div class="completion-mini-bar"><div class="completion-mini-fill" style="width:${pct}%"></div></div>
      </div>
      <div class="completion-set-cards hidden" id="player-completion-cards-${si}">`;

    // One player-group per player in this set
    for (const [playerName, playerCards] of byPlayer.entries()) {
      const playerEsc = escHtml(playerName).replace(/'/g, "\\'");
      const firstCard = playerCards[0];
      const cardNum = escHtml(firstCard.number).replace(/'/g, "\\'");
      const printRun = firstCard.printRun ? String(firstCard.printRun) : '';

      let pTotal = 0, pOwned = 0;
      playerCards.forEach(c => variants.forEach((v, vi) => {
        pTotal++;
        if (owned[`${setKey}_c${c.ci}_v${vi}`]) pOwned++;
      }));
      const pPct = pTotal > 0 ? Math.round((pOwned / pTotal) * 100) : 0;

      html += `<div class="completion-player-group">
        <div class="completion-player-header">
          <span class="completion-player-num">${playerCards.map(c => '#' + escHtml(c.number)).join(', ')}</span>
          <a href="#" class="completion-player-name" onclick="event.preventDefault(); toggleCompletionListings(this, '${playerEsc}', '${year}', '${brand}', '${setNameEsc}', '${category}', '${cardNum}', '${printRun}')">${escHtml(playerName)}</a>
          <span class="completion-player-team">${escHtml(firstCard.team || '')}</span>
          <span class="completion-player-pct ${pPct === 100 ? 'complete' : ''}">${pOwned}/${pTotal}</span>
        </div>
        <div class="completion-variants">`;

      playerCards.forEach(c => {
        const cardNumEsc = escHtml(c.number).replace(/'/g, "\\'");
        variants.forEach((v, vi) => {
          const key = `${setKey}_c${c.ci}_v${vi}`;
          const checked = owned[key] ? 'checked' : '';
          const prDisplay = v.printRun ? ' /' + v.printRun : (c.printRun ? ' /' + c.printRun : '');
          const variantNameEsc = (v.name || '').replace(/'/g, "\\'");
          const variantPr = v.printRun ? String(v.printRun) : (c.printRun ? String(c.printRun) : '');
          html += `<label class="completion-variant-check ${owned[key] ? 'owned' : ''}">
            <input type="checkbox" ${checked} onchange="togglePlayerCompletionCard('${productKey}','${key}',this)" />
            <span class="completion-variant-text" onclick="event.preventDefault(); event.stopPropagation(); openVariantListings(this, '${playerEsc}', '${year}', '${brand}', '${setNameEsc}', '${category}', '${cardNumEsc}', '${variantNameEsc}', '${variantPr}')">${escHtml(v.name)}${prDisplay}</span>
          </label>`;
        });
        // Rainbow cost button per card row when Rainbow Mode is on
        if (rainbowMode && variants.length > 1) {
          html += `<button class="rainbow-cost-btn" onclick="calculateRainbowCost(this, '${productKey}','${setKey}_c${c.ci}','${playerEsc}','${year}','${brand}','${setNameEsc}','${category}','${cardNumEsc}', ${c.ci})">Rainbow $?</button>`;
        }
      });

      html += `</div>
        <div class="completion-player-listings-slot"></div>
      </div>`;
    }

    html += `</div></div>`;
  });

  if (!html) html = '<p style="color:var(--text-muted);font-size:0.85rem;text-align:center;padding:2rem;">No cards found for this selection.</p>';
  setsEl.innerHTML = html;
  progressEl.classList.remove('hidden');

  const overallPct = totalCards > 0 ? Math.round((ownedCount / totalCards) * 100) : 0;
  document.getElementById('player-completion-bar').style.width = overallPct + '%';
  document.getElementById('player-completion-text').textContent = `${ownedCount} / ${totalCards} cards (${overallPct}%)`;
}

function togglePlayerCompletionSet(idx) {
  const el = document.getElementById(`player-completion-cards-${idx}`);
  if (!el) return;
  const isHidden = el.classList.toggle('hidden');
  const setEl = el.closest('.completion-set');
  if (setEl) setEl.classList.toggle('expanded', !isHidden);
}

function togglePlayerCompletionCard(productKey, cardKey, checkbox) {
  const state = getCompletionState();
  if (!state[productKey]) state[productKey] = {};
  if (checkbox.checked) {
    state[productKey][cardKey] = true;
  } else {
    delete state[productKey][cardKey];
  }
  saveCompletionState(state);

  // Update label styling in-place — full re-render on every check was both
  // collapsing the expanded set the user was working in (terrible UX) and
  // making every click feel laggy (rebuilding 50+ player groups + the set
  // view from scratch).
  const label = checkbox.closest('.completion-variant-check');
  if (label) label.classList.toggle('owned', checkbox.checked);

  // Counts stay accurate without a re-render.
  updateCompletionCounts();
}

// ---- Hot/Cold Cards ----
function loadHotCold(days) {
  document.querySelectorAll('.hotcold-period-btn').forEach(b => b.classList.toggle('active', parseInt(b.dataset.days) === days));
  const listEl = document.getElementById('hotcold-list');
  // Use price history from localStorage
  const history = JSON.parse(localStorage.getItem('cardHuddlePriceHistory') || '{}');
  const movers = [];
  const now = Date.now();
  const cutoff = now - days * 86400000;

  for (const [query, entries] of Object.entries(history)) {
    if (entries.length < 2) continue;
    const recent = entries.filter(e => new Date(e.date).getTime() >= cutoff);
    if (recent.length < 1) continue;
    const oldest = entries[0];
    const newest = entries[entries.length - 1];
    const change = newest.avg - oldest.avg;
    const pctChange = oldest.avg > 0 ? (change / oldest.avg) * 100 : 0;
    movers.push({ query, oldAvg: oldest.avg, newAvg: newest.avg, change, pctChange });
  }

  movers.sort((a, b) => Math.abs(b.pctChange) - Math.abs(a.pctChange));

  if (movers.length === 0) {
    listEl.innerHTML = '<p class="hotcold-empty">Not enough price data yet. Search for cards to build price history.</p>';
    return;
  }

  listEl.innerHTML = movers.slice(0, 20).map(m => {
    const isHot = m.change > 0;
    return `<div class="hotcold-item ${isHot ? 'hot' : 'cold'}">
      <span class="hotcold-icon">${isHot ? '&#128293;' : '&#10052;'}</span>
      <span class="hotcold-query">${escHtml(m.query)}</span>
      <span class="hotcold-change ${isHot ? 'gain' : 'loss'}">${isHot ? '+' : ''}${m.pctChange.toFixed(1)}%</span>
      <span class="hotcold-prices">$${m.oldAvg.toFixed(2)} &rarr; $${m.newAvg.toFixed(2)}</span>
    </div>`;
  }).join('');
}

// ---- eBay Seller Section ----

// Seller sub-tab switching
// Legacy shim. The Sell tab is retired; old callers are routed onward.
function switchSellerTab() {
  // Every destination this used to route to is retired; switchView sends
  // 'seller' on to Search rather than a view with no navigation back.
  switchView('seller');
}

// =====================================================================
// Showcase (Sell tab)
// A public-style "virtual table" of your cards. Each card can be marked
// for sale (hands off to an eBay listing/search) or for trade (hands off
// to Veriswap) — The Card Huddle is not part of the transaction.
// Stored client-side for now (synced via schedulePushUserData), the same
// way the collection and seller listings are.
// =====================================================================
const SHOWCASE_KEY = 'cardHuddleShowcase';
const SHOWCASE_SETTINGS_KEY = 'cardHuddleShowcaseSettings';

function getShowcase() {
  try { return JSON.parse(localStorage.getItem(SHOWCASE_KEY) || '[]'); }
  catch { return []; }
}
function saveShowcase(items) {
  localStorage.setItem(SHOWCASE_KEY, JSON.stringify(items));
  schedulePushUserData();
}
function getShowcaseSettings() {
  try { return JSON.parse(localStorage.getItem(SHOWCASE_SETTINGS_KEY) || '{}'); }
  catch { return {}; }
}
function saveShowcaseSettings() {
  const settings = {
    ebayStore: (document.getElementById('showcase-ebay-store')?.value || '').trim(),
    veriswap: (document.getElementById('showcase-veriswap')?.value || '').trim(),
  };
  localStorage.setItem(SHOWCASE_SETTINGS_KEY, JSON.stringify(settings));
  schedulePushUserData();
}

// Build a readable card name from a saved collection card.
function _scCollName(c) {
  if (c.player) {
    return [c.player, c.year, c.brand, c.setName, c.parallel].filter(Boolean).join(' ');
  }
  return c.name || 'Card';
}

// Normalize a Veriswap profile value into a link. Their public URL scheme
// isn't documented, so we make a best effort: full URLs are used as-is,
// "@handle"/"handle" map to veriswap.com/<handle>, otherwise we point at
// veriswap.com so the button always goes somewhere sensible.
function _veriswapLink(v) {
  v = (v || '').trim();
  if (!v) return 'https://veriswap.com';
  if (/^https?:\/\//i.test(v)) return v;
  if (v.startsWith('@')) return 'https://veriswap.com/' + encodeURIComponent(v.slice(1));
  if (v.includes('.') || v.includes('/')) return 'https://' + v.replace(/^\/+/, '');
  return 'https://veriswap.com/' + encodeURIComponent(v);
}

// Where a "For sale" card sends the buyer: its own eBay listing if given,
// otherwise an eBay search for the title (affiliate-wrapped via epnUrl).
function _showcaseEbayLink(entry) {
  const url = (entry.ebayUrl || '').trim();
  if (url) return epnUrl(/^https?:\/\//i.test(url) ? url : 'https://' + url);
  return epnUrl(`https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(entry.title || '')}`);
}

function _showcaseTradeLink(entry) {
  const settings = getShowcaseSettings();
  return _veriswapLink((entry.veriswapUrl || '').trim() || settings.veriswap || '');
}

function initShowcase() {
  const settings = getShowcaseSettings();
  const ebayEl = document.getElementById('showcase-ebay-store');
  const vsEl = document.getElementById('showcase-veriswap');
  if (ebayEl) ebayEl.value = settings.ebayStore || '';
  if (vsEl) vsEl.value = settings.veriswap || '';
  renderShowcase();
}

function renderShowcase() {
  const grid = document.getElementById('showcase-grid');
  if (!grid) return;
  const items = getShowcase();
  if (!items.length) {
    grid.innerHTML = `
      <div class="showcase-empty">
        <div class="showcase-empty-icon">&#127937;</div>
        <h3>Your showcase is empty</h3>
        <p>Build your virtual table in three steps:</p>
        <ol>
          <li>Add cards from your <strong>Inventory</strong> (or add one manually).</li>
          <li>Mark each card <strong>For sale</strong> or <strong>For trade</strong>.</li>
          <li>Buyers tap through to <strong>eBay</strong>; traders tap through to <strong>Veriswap</strong>.</li>
        </ol>
      </div>`;
    return;
  }
  grid.innerHTML = items.map(it => {
    const img = it.imageUrl
      ? `<img class="sc-card-img" src="${escHtml(it.imageUrl)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />`
      : '<div class="sc-card-img sc-card-noimg">No Image</div>';
    const price = (typeof it.price === 'number' && it.price > 0)
      ? `<span class="sc-card-price">$${it.price.toFixed(2)}</span>` : '';
    const forSale = it.status === 'sale' || it.status === 'both';
    const forTrade = it.status === 'trade' || it.status === 'both';
    const badges = [];
    if (forSale) badges.push('<span class="sc-badge sc-badge-sale">For Sale</span>');
    if (forTrade) badges.push('<span class="sc-badge sc-badge-trade">For Trade</span>');
    if (!forSale && !forTrade) badges.push('<span class="sc-badge sc-badge-show">Showcase</span>');
    if (it.valueBox) badges.push('<span class="sc-badge sc-badge-value">Value Box</span>');
    const links = [];
    if (forSale) links.push(`<a class="sc-link sc-link-ebay" href="${escHtml(_showcaseEbayLink(it))}" target="_blank" rel="noopener noreferrer">Buy on eBay &#8599;</a>`);
    if (forTrade) links.push(`<a class="sc-link sc-link-trade" href="${escHtml(_showcaseTradeLink(it))}" target="_blank" rel="noopener noreferrer">Trade on Veriswap &#8599;</a>`);
    return `<div class="sc-card">
      ${img}
      <div class="sc-card-body">
        <div class="sc-card-badges">${badges.join('')}</div>
        <div class="sc-card-title">${escHtml(it.title || 'Card')}</div>
        ${it.note ? `<div class="sc-card-note">${escHtml(it.note)}</div>` : ''}
        ${price}
        <div class="sc-card-links">${links.join('')}</div>
        <div class="sc-card-actions">
          <button type="button" onclick="openShowcaseEdit('${it.id}')">Edit</button>
          <button type="button" class="sc-del-btn" onclick="removeShowcaseCard('${it.id}')">Remove</button>
        </div>
      </div>
    </div>`;
  }).join('');
}

function removeShowcaseCard(id) {
  saveShowcase(getShowcase().filter(it => it.id !== id));
  renderShowcase();
}

// Re-encode a data-URL image at a smaller size. Used to store a lean showcase
// thumbnail instead of the full inventory photo, keeping the synced account
// blob well under its cap.
function _downscaleDataUrl(dataUrl, maxDim = 240, quality = 0.7) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('decode failed'));
    img.onload = () => {
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight)) || 1;
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      try { resolve(c.toDataURL('image/jpeg', quality)); } catch (e) { reject(e); }
    };
    img.src = dataUrl;
  });
}

// --- Add from Inventory picker ---
// Pulls the card's name (+ print run), price (market value) and photo from the
// Inventory tab, which replaced the old My Cards collection.
function openShowcasePicker() {
  const modal = document.getElementById('showcase-picker-modal');
  const body = document.getElementById('showcase-picker-body');
  if (!modal || !body) return;
  const invItems = getInventory().items;
  const photos = getInvPhotos();
  if (!invItems.length) {
    body.innerHTML = `<p class="seller-empty">You don't have any cards in your Inventory yet. Add some on the <strong>Inventory</strong> tab first, or use <strong>+ Add Manually</strong>.</p>`;
  } else {
    body.innerHTML = `
      <div class="sc-picker-list">
        ${invItems.map((it, i) => {
          const pr = _invFmtPrintRun(it.printRun);
          const name = `${it.name}${pr ? ' ' + pr : ''}`;
          const photo = photos[it.id];
          const img = photo
            ? `<img src="${escHtml(photo)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />`
            : '<span class="sc-picker-noimg"></span>';
          const val = (Number(it.value) > 0) ? _invMoney(it.value) : '';
          return `<label class="sc-picker-row">
            <input type="checkbox" class="sc-picker-check" value="${i}" />
            ${img}
            <span class="sc-picker-name">${escHtml(name)}</span>
            <span class="sc-picker-val">${val}</span>
          </label>`;
        }).join('')}
      </div>
      <button type="button" class="seller-save-btn" style="margin-top:0.75rem" onclick="addSelectedToShowcase()">Add selected</button>`;
  }
  modal.classList.remove('hidden');
}
function closeShowcasePicker() {
  document.getElementById('showcase-picker-modal')?.classList.add('hidden');
}
async function addSelectedToShowcase() {
  const invItems = getInventory().items;
  const photos = getInvPhotos();
  const showcase = getShowcase();
  const checks = [...document.querySelectorAll('.sc-picker-check:checked')];
  let added = 0;
  for (const ch of checks) {
    const it = invItems[parseInt(ch.value, 10)];
    if (!it) continue;
    const pr = _invFmtPrintRun(it.printRun);
    // Store a small thumbnail rather than the full inventory photo — the
    // showcase syncs in the 1MB account blob, so keeping it lean protects
    // sync (inventory included) from ever hitting the cap.
    let img = '';
    const full = photos[it.id];
    if (full) { try { img = await _downscaleDataUrl(full, 240, 0.7); } catch (_) { img = full; } }
    showcase.push({
      id: 'sc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      title: `${it.name}${pr ? ' ' + pr : ''}`,
      imageUrl: img,
      price: (Number(it.value) > 0) ? it.value : null,
      status: 'showcase',
      ebayUrl: '',
      veriswapUrl: '',
      note: '',
    });
    added++;
  }
  if (added) saveShowcase(showcase);
  closeShowcasePicker();
  renderShowcase();
}

// --- Add / edit a single showcase card ---
function openShowcaseManual() { openShowcaseEdit(null); }

function openShowcaseEdit(id) {
  const modal = document.getElementById('showcase-edit-modal');
  const body = document.getElementById('showcase-edit-body');
  const titleEl = document.getElementById('showcase-edit-title');
  if (!modal || !body) return;
  const entry = id ? getShowcase().find(it => it.id === id) : null;
  if (titleEl) titleEl.textContent = entry ? 'Edit Showcase Card' : 'Add to Showcase';
  const e = entry || { title: '', imageUrl: '', price: null, status: 'showcase', ebayUrl: '', veriswapUrl: '', note: '', valueBox: false };
  body.innerHTML = `
    <div class="sc-edit-grid">
      <label class="sc-edit-full">Card title
        <input type="text" id="sc-edit-title" value="${escHtml(e.title || '')}" placeholder="e.g. 2023 Prizm Justin Jefferson Silver /199" />
      </label>
      <label>Status
        <select id="sc-edit-status">
          <option value="showcase"${e.status === 'showcase' ? ' selected' : ''}>Showcase only</option>
          <option value="sale"${e.status === 'sale' ? ' selected' : ''}>For sale (eBay)</option>
          <option value="trade"${e.status === 'trade' ? ' selected' : ''}>For trade (Veriswap)</option>
          <option value="both"${e.status === 'both' ? ' selected' : ''}>Sale + trade</option>
        </select>
      </label>
      <label>Price ($)
        <input type="number" id="sc-edit-price" step="0.01" min="0" value="${(typeof e.price === 'number' && e.price > 0) ? e.price : ''}" placeholder="optional" />
      </label>
      <label class="sc-edit-full">Image URL <span class="sc-opt">(optional)</span>
        <input type="url" id="sc-edit-image" value="${escHtml(e.imageUrl || '')}" placeholder="https://i.ebayimg.com/..." />
      </label>
      <label class="sc-edit-full">eBay listing URL <span class="sc-opt">(optional — defaults to an eBay search)</span>
        <input type="url" id="sc-edit-ebay" value="${escHtml(e.ebayUrl || '')}" placeholder="https://www.ebay.com/itm/..." />
      </label>
      <label class="sc-edit-full">Veriswap profile <span class="sc-opt">(optional — defaults to your profile above)</span>
        <input type="text" id="sc-edit-veriswap" value="${escHtml(e.veriswapUrl || '')}" placeholder="veriswap.com/yourname" />
      </label>
      <label class="sc-edit-full">Note <span class="sc-opt">(optional)</span>
        <input type="text" id="sc-edit-note" value="${escHtml(e.note || '')}" placeholder="e.g. open to offers, mint corners" />
      </label>
      <label class="sc-edit-full sc-edit-check">
        <input type="checkbox" id="sc-edit-valuebox"${e.valueBox ? ' checked' : ''} />
        <span>Put in value box <span class="sc-opt">(dollar-box / bulk — shown in its own Value Box menu on The Floor)</span></span>
      </label>
    </div>
    <button type="button" class="seller-save-btn" style="margin-top:0.75rem" onclick="saveShowcaseCard('${id || ''}')">${entry ? 'Save changes' : 'Add to showcase'}</button>`;
  modal.classList.remove('hidden');
}
function closeShowcaseEdit() {
  document.getElementById('showcase-edit-modal')?.classList.add('hidden');
}
function saveShowcaseCard(id) {
  const title = (document.getElementById('sc-edit-title')?.value || '').trim();
  if (!title) { alert('Please enter a card title.'); return; }
  const priceRaw = parseFloat(document.getElementById('sc-edit-price')?.value);
  const data = {
    title,
    imageUrl: (document.getElementById('sc-edit-image')?.value || '').trim(),
    price: (!isNaN(priceRaw) && priceRaw > 0) ? priceRaw : null,
    status: document.getElementById('sc-edit-status')?.value || 'showcase',
    ebayUrl: (document.getElementById('sc-edit-ebay')?.value || '').trim(),
    veriswapUrl: (document.getElementById('sc-edit-veriswap')?.value || '').trim(),
    note: (document.getElementById('sc-edit-note')?.value || '').trim(),
    valueBox: !!document.getElementById('sc-edit-valuebox')?.checked,
  };
  const items = getShowcase();
  if (id) {
    const idx = items.findIndex(it => it.id === id);
    if (idx >= 0) items[idx] = { ...items[idx], ...data };
  } else {
    items.push({ id: 'sc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), ...data });
  }
  saveShowcase(items);
  closeShowcaseEdit();
  renderShowcase();
}

// ============================ Direct Messages ============================
// One-to-one chat so a buyer can DM a booth owner to negotiate a card. Opens
// from the Floor (HUD "Messages" and the per-card "Negotiate" button).
let _dmActiveUser = null;      // username of the open conversation
let _dmStagedCard = null;      // card being negotiated (attached to the next send)
let _dmPollTimer = null;

// Open the floor chat panel. mode = 'floor' (everyone) | 'direct' (DMs).
function openChat(mode) {
  if (!getCurrentUser()) { if (typeof openLoginModal === 'function') openLoginModal(); else alert('Sign in to use chat.'); return; }
  document.getElementById('chat-overlay')?.classList.remove('hidden');
  switchChatTab(mode || 'floor');
}
function closeChat() {
  document.getElementById('chat-overlay')?.classList.add('hidden');
  _dmStagedCard = null;
}
function switchChatTab(tab) {
  document.querySelectorAll('.chat-tab').forEach(b => b.classList.toggle('active', b.dataset.chatTab === tab));
  document.getElementById('chat-floor')?.classList.toggle('hidden', tab !== 'floor');
  document.getElementById('chat-direct')?.classList.toggle('hidden', tab !== 'direct');
  if (tab === 'floor') { if (typeof floorChatActivate === 'function') floorChatActivate(); }
  else loadDmThreads(!_dmActiveUser);
}
// Jump straight into a DM, optionally staging a card to negotiate.
function openDM(user, card) {
  if (!user) return;
  if (!getCurrentUser()) { if (typeof openLoginModal === 'function') openLoginModal(); else alert('Sign in to message collectors.'); return; }
  document.getElementById('floor-booth-modal')?.classList.add('hidden');
  document.getElementById('chat-overlay')?.classList.remove('hidden');
  switchChatTab('direct');
  _dmStagedCard = card && card.title ? card : null;
  openDmConvo(String(user).toLowerCase());
  loadDmThreads(false);
}

async function loadDmThreads(autoOpenFirst) {
  const wrap = document.getElementById('dm-threads');
  if (!wrap) return;
  try {
    const res = await authFetch('/api/dm/threads');
    const data = await res.json();
    const threads = Array.isArray(data.threads) ? data.threads : [];
    // People currently on the floor you can start a new chat with (minus anyone
    // you already have a thread open with).
    const haveThread = new Set(threads.map(t => t.user));
    const people = (typeof window.getFloorPeople === 'function' ? window.getFloorPeople() : [])
      .filter(p => p.username && !haveThread.has(p.username));
    const peopleHtml = people.length ? `
      <div class="dm-people">
        <div class="dm-people-label">Start a new chat</div>
        ${people.map(p => `
          <button type="button" class="dm-person" data-dm-open="${escHtml(p.username)}">
            <span class="dm-person-emoji">${escHtml(p.emoji)}</span>
            <span class="dm-person-name">${escHtml(p.name)}</span>
          </button>`).join('')}
      </div>` : '';
    const threadsHtml = threads.length ? threads.map(t => `
      <button type="button" class="dm-thread${t.user === _dmActiveUser ? ' active' : ''}" data-dm-open="${escHtml(t.user)}">
        <span class="dm-thread-name">${escHtml(t.user)}</span>
        ${t.unread ? `<span class="dm-thread-unread">${t.unread}</span>` : ''}
        <span class="dm-thread-last">${escHtml(t.lastMessage || '')}</span>
      </button>`).join('') : '';
    if (!threads.length && !people.length) {
      wrap.innerHTML = '<p class="dm-empty">No one to message yet. Walk The Floor to meet collectors, or hit <strong>Negotiate</strong> on a card to start a chat.</p>';
    } else {
      wrap.innerHTML = peopleHtml + threadsHtml;
    }
    if (autoOpenFirst && !_dmActiveUser && threads.length) openDmConvo(threads[0].user);
    refreshDmUnread();
  } catch (_) { wrap.innerHTML = '<p class="dm-empty">Couldn’t load messages.</p>'; }
}

async function openDmConvo(user) {
  _dmActiveUser = user;
  const head = document.getElementById('dm-convo-head');
  const list = document.getElementById('dm-messages');
  const convo = document.getElementById('dm-convo');
  if (convo) convo.classList.add('open');
  if (head) head.innerHTML = `<button type="button" class="dm-back" onclick="dmBack()">&larr;</button><span class="dm-convo-name">${escHtml(user)}</span>`;
  if (list) list.innerHTML = '<p class="dm-empty">Loading…</p>';
  renderDmStagedCard();
  document.querySelectorAll('.dm-thread').forEach(el => el.classList.toggle('active', el.dataset.dmOpen === user));
  try {
    const res = await authFetch('/api/dm/with/' + encodeURIComponent(user));
    const data = await res.json();
    renderDmMessages(Array.isArray(data.messages) ? data.messages : []);
    refreshDmUnread();
  } catch (_) { if (list) list.innerHTML = '<p class="dm-empty">Couldn’t load this conversation.</p>'; }
}
function dmBack() { document.getElementById('dm-convo')?.classList.remove('open'); }

function renderDmMessages(messages) {
  const list = document.getElementById('dm-messages');
  if (!list) return;
  const me = (getCurrentUser() || '').toLowerCase();
  if (!messages.length) { list.innerHTML = '<p class="dm-empty">No messages yet — say hello and make an offer.</p>'; return; }
  // Always show oldest → newest so the thread reads top-to-bottom in send order
  // (a stable sort by timestamp guards against any out-of-order delivery).
  messages = messages.map((m, i) => ({ m, i }))
    .sort((a, b) => (String(a.m.at).localeCompare(String(b.m.at))) || (a.i - b.i))
    .map(x => x.m);
  list.innerHTML = messages.map(m => {
    const mine = m.from === me;
    const card = m.card ? `<div class="dm-msg-card">${m.card.imageUrl ? `<img src="${escHtml(m.card.imageUrl)}" alt="" onerror="this.remove()" />` : ''}<span>📇 ${escHtml(m.card.title)}${(typeof m.card.price === 'number' && m.card.price > 0) ? ` · $${m.card.price.toFixed(2)}` : ''}</span></div>` : '';
    const text = m.text ? `<div class="dm-msg-text" dir="ltr">${escHtml(stripBidi(m.text))}</div>` : '';
    return `<div class="dm-msg ${mine ? 'mine' : 'theirs'}">${card}${text}<div class="dm-msg-time">${dmTime(m.at)}</div></div>`;
  }).join('');
  list.scrollTop = list.scrollHeight;
}
function renderDmStagedCard() {
  const el = document.getElementById('dm-card-stage');
  if (!el) return;
  if (_dmStagedCard && _dmStagedCard.title) {
    el.classList.remove('hidden');
    el.innerHTML = `<span class="dm-stage-label">Negotiating:</span> ${_dmStagedCard.imageUrl ? `<img src="${escHtml(_dmStagedCard.imageUrl)}" alt="" onerror="this.remove()" />` : ''}<span class="dm-stage-title">${escHtml(_dmStagedCard.title)}${(typeof _dmStagedCard.price === 'number' && _dmStagedCard.price > 0) ? ` · $${_dmStagedCard.price.toFixed(2)}` : ''}</span><button type="button" class="dm-stage-x" onclick="dmClearCard()">&times;</button>`;
  } else { el.classList.add('hidden'); el.innerHTML = ''; }
}
function dmClearCard() { _dmStagedCard = null; renderDmStagedCard(); }

async function dmSend(ev) {
  if (ev && ev.preventDefault) ev.preventDefault();
  const input = document.getElementById('dm-input');
  const text = stripBidi(input?.value || '').trim();
  if (!_dmActiveUser) return false;
  if (!text && !_dmStagedCard) return false;
  try {
    const res = await authFetch('/api/dm/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: _dmActiveUser, text, card: _dmStagedCard }),
    });
    const data = await res.json();
    if (!res.ok) { alert(data.error || 'Couldn’t send that message.'); return false; }
    if (input) input.value = '';
    _dmStagedCard = null; renderDmStagedCard();
    await openDmConvo(_dmActiveUser);
    loadDmThreads(false);
  } catch (_) { alert('Couldn’t send that message.'); }
  return false;
}

function dmTime(iso) {
  try { const d = new Date(iso); return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  catch (_) { return ''; }
}

async function refreshDmUnread() {
  if (!getCurrentUser()) { updateDmBadge(0); return; }
  try { const res = await authFetch('/api/dm/unread'); const data = await res.json(); updateDmBadge(data.unread || 0); }
  catch (_) { /* leave badge */ }
}
function updateDmBadge(n) {
  document.querySelectorAll('.floor-dm-badge').forEach(b => {
    if (n > 0) { b.textContent = n > 99 ? '99+' : String(n); b.classList.remove('hidden'); }
    else b.classList.add('hidden');
  });
}
function startDmPoller() {
  refreshDmUnread();
  connectDmSocket();
  if (_dmPollTimer) return;
  // a slow poll as a safety net behind the live socket (covers missed events)
  _dmPollTimer = setInterval(() => { if (!document.hidden && getCurrentUser()) refreshDmUnread(); }, 45000);
}

// ---- real-time delivery over the per-user inbox WebSocket ----
let _dmWs = null, _dmWsRetry = null;
function connectDmSocket() {
  if (_dmWs || typeof WebSocket === 'undefined') return;
  const token = (typeof getSessionToken === 'function') ? getSessionToken() : null;
  if (!token || !getCurrentUser()) return;
  let sock;
  try { const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'; sock = new WebSocket(`${proto}//${location.host}/api/dm/ws?token=${encodeURIComponent(token)}`); }
  catch (_) { return; }
  _dmWs = sock;
  sock.addEventListener('message', evt => {
    let msg; try { msg = JSON.parse(evt.data); } catch (_) { return; }
    if (msg && msg.t === 'dm') handleIncomingDm(msg);
  });
  const onClose = () => {
    if (_dmWs === sock) _dmWs = null;
    if (getCurrentUser() && !_dmWsRetry) _dmWsRetry = setTimeout(() => { _dmWsRetry = null; connectDmSocket(); }, 4000);
  };
  sock.addEventListener('close', onClose);
  sock.addEventListener('error', () => { try { sock.close(); } catch (_) {} });
}
function disconnectDmSocket() {
  if (_dmWsRetry) { clearTimeout(_dmWsRetry); _dmWsRetry = null; }
  if (_dmWs) { try { _dmWs.close(); } catch (_) {} _dmWs = null; }
}
function handleIncomingDm(msg) {
  const other = msg.with;
  const m = msg.message || {};
  const me = (getCurrentUser() || '').toLowerCase();
  const incoming = m.from && m.from !== me;        // a message TO me (not my own echo)
  const directOpen = !document.getElementById('chat-overlay')?.classList.contains('hidden')
    && !document.getElementById('chat-direct')?.classList.contains('hidden');
  const watchingThis = directOpen && _dmActiveUser && other === _dmActiveUser;
  if (directOpen) {
    loadDmThreads(false);
    if (watchingThis) openDmConvo(other);          // reloads + marks read
    else refreshDmUnread();
  } else {
    refreshDmUnread();
  }
  // Pop a preview toast unless you're already reading this exact conversation.
  if (incoming && !watchingThis) {
    const preview = m.text || (m.card && m.card.title ? '📇 ' + m.card.title : 'Sent you a card');
    showDmToast(other, preview);
  }
}

// A slide-in chat notification with an icon, sender, and message preview. Used
// for both DMs (someone messaging you) and floor broadcast chat (someone
// messaging everyone). Click runs onClick. Stacks (newest on top), auto-dismiss.
function showChatToast({ icon, from, text, onClick }) {
  let host = document.getElementById('dm-toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'dm-toast-host';
    host.className = 'dm-toast-host';
    document.body.appendChild(host);
  }
  const toast = document.createElement('button');
  toast.type = 'button';
  toast.className = 'dm-toast';
  const body = String(text || '').slice(0, 100);
  toast.innerHTML = `<span class="dm-toast-icon">${escHtml(icon || '💬')}</span><span class="dm-toast-body"><span class="dm-toast-from">${escHtml(from || '')}</span><span class="dm-toast-text">${escHtml(stripBidi(body))}</span></span>`;
  const dismiss = () => { toast.classList.remove('show'); setTimeout(() => toast.remove(), 220); };
  toast.addEventListener('click', () => { dismiss(); if (typeof onClick === 'function') onClick(); });
  host.insertBefore(toast, host.firstChild);
  while (host.children.length > 3) host.removeChild(host.lastChild);   // keep at most 3
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(dismiss, 6000);
}
window.showChatToast = showChatToast;

// DM notification: shown when a direct message arrives and you're not already
// reading that conversation. Click jumps straight into the chat.
function showDmToast(fromUser, preview) {
  if (!fromUser) return;
  showChatToast({ icon: '💬', from: fromUser, text: preview, onClick: () => { if (typeof openDM === 'function') openDM(fromUser); } });
}

// Delegated handlers for thread rows and the per-card "Negotiate" button.
document.addEventListener('click', e => {
  const open = e.target.closest('[data-dm-open]');
  if (open) { openDmConvo(open.dataset.dmOpen); return; }
  const neg = e.target.closest('.sc-link-dm');
  if (neg) {
    const d = neg.dataset;
    openDM(d.dmUser, { title: d.dmTitle || 'Card', imageUrl: d.dmImg || '', price: d.dmPrice ? parseFloat(d.dmPrice) : null });
  }
});
window.openChat = openChat;
window.closeChat = closeChat;
window.switchChatTab = switchChatTab;
window.openDM = openDM;
window.dmSend = dmSend;
window.dmBack = dmBack;
window.dmClearCard = dmClearCard;

// Title character counter
function updateTitleCount() {
  const input = document.getElementById('seller-listing-title');
  const counter = document.getElementById('listing-title-count');
  if (input && counter) counter.textContent = `${input.value.length}/80`;
}

// Toggle auction-specific fields
function toggleAuctionFields() {
  const format = document.getElementById('seller-format').value;
  const auctionFields = document.querySelectorAll('.seller-auction-field');
  const priceLabel = document.getElementById('seller-price-label');
  auctionFields.forEach(f => f.classList.toggle('hidden', format !== 'auction'));
  if (priceLabel) priceLabel.textContent = format === 'auction' ? 'Buy It Now Price ($) (optional)' : 'Buy It Now Price ($)';
  const priceInput = document.getElementById('seller-price');
  if (priceInput) priceInput.required = format !== 'auction';
}

// Toggle custom shipping field
document.addEventListener('change', e => {
  if (e.target && e.target.id === 'seller-shipping') {
    const customField = document.querySelector('.seller-custom-shipping');
    if (customField) customField.classList.toggle('hidden', e.target.value !== 'custom');
  }
});

// Get/save listings from localStorage
function getSellerListings() {
  try { return JSON.parse(localStorage.getItem('cardHuddleSellerListings') || '[]'); }
  catch { return []; }
}
function saveSellerListings(listings) {
  localStorage.setItem('cardHuddleSellerListings', JSON.stringify(listings));
  schedulePushUserData();
}

// Create listing handler
function handleCreateListing(e) {
  e.preventDefault();
  const title = document.getElementById('seller-listing-title').value.trim();
  const category = document.getElementById('seller-category').value;
  const condition = document.getElementById('seller-condition').value;
  const format = document.getElementById('seller-format').value;
  const price = parseFloat(document.getElementById('seller-price').value) || 0;
  const startBid = parseFloat(document.getElementById('seller-start-bid')?.value) || 0;
  const quantity = parseInt(document.getElementById('seller-quantity').value) || 1;
  const shipping = document.getElementById('seller-shipping').value;
  const shippingCost = parseFloat(document.getElementById('seller-shipping-cost')?.value) || 0;
  const description = document.getElementById('seller-description').value.trim();
  const listingUrl = document.getElementById('seller-listing-url').value.trim();
  const photoNotes = document.getElementById('seller-photo-notes').value.trim();

  if (!title) return;

  const listing = {
    id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
    title, category, condition, format, price, startBid, quantity,
    shipping, shippingCost, description, listingUrl, photoNotes,
    createdAt: new Date().toISOString(),
    status: 'draft'
  };

  const listings = getSellerListings();
  listings.unshift(listing);
  saveSellerListings(listings);
  clearListingForm();
  switchSellerTab('mylistings');
}

// Clear the listing form
function clearListingForm() {
  document.getElementById('create-listing-form').reset();
  updateTitleCount();
  toggleAuctionFields();
  document.querySelector('.seller-custom-shipping')?.classList.add('hidden');
}

// Render My Listings
function renderMyListings() {
  const listings = getSellerListings();
  const listEl = document.getElementById('seller-listings-list');
  const countEl = document.getElementById('seller-listing-count');
  const valueEl = document.getElementById('seller-total-value');

  // The Create Listing / My Listings UI was removed when the Sell tab
  // became the Showcase; bail if those elements aren't on the page.
  if (!listEl || !countEl || !valueEl) return;

  countEl.textContent = `${listings.length} listing${listings.length !== 1 ? 's' : ''}`;
  const totalVal = listings.reduce((s, l) => s + (l.price || l.startBid || 0) * (l.quantity || 1), 0);
  valueEl.textContent = `Est. Value: $${totalVal.toFixed(2)}`;

  if (listings.length === 0) {
    listEl.innerHTML = '<p class="seller-empty">No listing drafts yet. Create your first listing above!</p>';
    return;
  }

  const conditionLabels = {
    'ungraded-nm': 'Near Mint', 'ungraded-ex': 'Excellent', 'ungraded-vg': 'Very Good', 'ungraded-good': 'Good',
    'psa10': 'PSA 10', 'psa9': 'PSA 9', 'psa8': 'PSA 8', 'bgs10': 'BGS 10', 'bgs9.5': 'BGS 9.5', 'sgc10': 'SGC 10'
  };
  const shippingLabels = { 'free': 'Free Ship', 'standard': '$3.99 Ship', 'economy': '$2.49 Ship', 'priority': '$7.99 Ship', 'custom': 'Custom Ship' };

  listEl.innerHTML = listings.map(l => {
    const priceDisplay = l.format === 'auction'
      ? (l.startBid ? `$${l.startBid.toFixed(2)} start` : '$0.99 start') + (l.price ? ` / $${l.price.toFixed(2)} BIN` : '')
      : `$${l.price.toFixed(2)}`;
    const shipLabel = l.shipping === 'custom' ? `$${(l.shippingCost || 0).toFixed(2)} Ship` : (shippingLabels[l.shipping] || '');
    const date = new Date(l.createdAt).toLocaleDateString();
    return `<div class="seller-listing-card">
      <div class="seller-listing-info">
        <span class="seller-listing-title-text">${l.listingUrl ? `<a href="${escHtml(epnUrl(l.listingUrl))}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline">${escHtml(l.title)}${EBAY_TAG}</a>` : escHtml(l.title)}</span>
        <div class="seller-listing-meta">
          <span class="seller-listing-badge ${l.format}">${l.format === 'auction' ? 'Auction' : 'BIN'}</span>
          <span>${conditionLabels[l.condition] || l.condition}</span>
          <span>${shipLabel}</span>
          <span>Qty: ${l.quantity}</span>
          <span>${date}</span>
        </div>
      </div>
      <span class="seller-listing-price">${priceDisplay}</span>
      <div class="seller-listing-actions">
        <button onclick="editSellerListing('${l.id}')">Edit</button>
        <button onclick="copyListingToClipboard('${l.id}')">Copy</button>
        <button class="seller-delete-btn" onclick="deleteSellerListing('${l.id}')">Delete</button>
      </div>
    </div>`;
  }).join('');
}

// Delete a listing
function deleteSellerListing(id) {
  const listings = getSellerListings().filter(l => l.id !== id);
  saveSellerListings(listings);
  renderMyListings();
}

// Edit a listing — load it back into the form
function editSellerListing(id) {
  const listings = getSellerListings();
  const listing = listings.find(l => l.id === id);
  if (!listing) return;

  document.getElementById('seller-listing-title').value = listing.title;
  document.getElementById('seller-category').value = listing.category;
  document.getElementById('seller-condition').value = listing.condition;
  document.getElementById('seller-format').value = listing.format;
  document.getElementById('seller-price').value = listing.price || '';
  const startBidEl = document.getElementById('seller-start-bid');
  if (startBidEl) startBidEl.value = listing.startBid || '';
  document.getElementById('seller-quantity').value = listing.quantity || 1;
  document.getElementById('seller-shipping').value = listing.shipping;
  const shipCostEl = document.getElementById('seller-shipping-cost');
  if (shipCostEl) shipCostEl.value = listing.shippingCost || '';
  document.getElementById('seller-description').value = listing.description || '';
  document.getElementById('seller-listing-url').value = listing.listingUrl || '';
  document.getElementById('seller-photo-notes').value = listing.photoNotes || '';

  updateTitleCount();
  toggleAuctionFields();
  if (listing.shipping === 'custom') document.querySelector('.seller-custom-shipping')?.classList.remove('hidden');

  // Remove the old listing so saving creates an updated one
  deleteSellerListing(id);
  switchSellerTab('create');
}

// Copy listing details to clipboard
function copyListingToClipboard(id) {
  const listing = getSellerListings().find(l => l.id === id);
  if (!listing) return;
  const text = `Title: ${listing.title}\nPrice: $${(listing.price || 0).toFixed(2)}\nCondition: ${listing.condition}${listing.listingUrl ? `\nURL: ${listing.listingUrl}` : ''}\nDescription: ${listing.description || 'N/A'}`;
  navigator.clipboard.writeText(text);
}

// Export listings as CSV
function exportListingsCSV() {
  const listings = getSellerListings();
  if (listings.length === 0) return;
  const headers = ['Title', 'Category', 'Condition', 'Format', 'Price', 'Start Bid', 'Quantity', 'Shipping', 'Description', 'URL', 'Created'];
  const rows = listings.map(l => [
    `"${(l.title || '').replace(/"/g, '""')}"`, l.category, l.condition, l.format,
    l.price || '', l.startBid || '', l.quantity || 1, l.shipping,
    `"${(l.description || '').replace(/"/g, '""')}"`, `"${(l.listingUrl || '').replace(/"/g, '""')}"`, l.createdAt
  ]);
  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'ebay-listings.csv'; a.click();
  URL.revokeObjectURL(url);
}

// Title Auto-Fill modal (searches checklist data)
function showTitleAutofill() {
  document.getElementById('title-autofill-modal').classList.remove('hidden');
  document.getElementById('autofill-search-input').focus();
}
function closeTitleAutofill() {
  document.getElementById('title-autofill-modal').classList.add('hidden');
}

// Search the static checklist data for cards matching a free-text query.
// Returns records shaped { year, brand, productName, setName, player, number,
// category, parallels } — replaces the never-implemented /api/player-search.
async function searchChecklistCards(query) {
  const lower = String(query).toLowerCase();
  const tokens = lower.split(/\s+/).filter(Boolean);
  const year = (lower.match(/\b(19|20)\d{2}\b/) || [])[0] || '';
  const setTerms = SCAN_KEY_SETS.filter(s => lower.includes(s));
  const stop = new Set([
    ...SCAN_KEY_SETS.join(' ').split(/\s+/), ...SCAN_KEY_PARALLEL_WORDS,
    'football', 'panini', 'topps', 'rc', 'rookie', 'auto', 'patch', 'base', 'card', 'the',
  ]);
  const playerTokens = tokens.filter(t => t.length > 1 && !/^\d{4}$/.test(t) && !stop.has(t));
  if (!playerTokens.length) return { cards: [], needPlayer: true };

  let index;
  try { index = await fetchChecklistsList(); } catch { return { cards: [] }; }
  let cands = (index.products || [])
    .map(p => {
      const hay = `${p.id} ${p.name} ${p.brand}`.toLowerCase();
      return { p, score: setTerms.reduce((s, t) => s + (hay.includes(t) ? 1 : 0), 0) };
    })
    .filter(x => (year ? String(x.p.year) === year : true) && (setTerms.length ? x.score > 0 : true))
    .sort((a, b) => b.score - a.score);
  const fileCap = (setTerms.length || year) ? 10 : 25;
  cands = cands.slice(0, fileCap).map(x => x.p);

  const datas = await Promise.all(cands.map(p => fetchChecklistProduct(p.id).catch(() => null)));
  const cards = [];
  for (const data of datas) {
    if (!data) continue;
    for (const set of data.sets || []) {
      for (const card of set.cards || []) {
        const pn = _normName(card.player);
        if (!playerTokens.every(t => pn.includes(t))) continue;
        cards.push({
          year: data.year, brand: data.brand, productName: data.name, setName: set.name,
          player: card.player, number: card.number || '', category: set.category || 'base',
          parallels: set.parallels || [],
        });
        if (cards.length >= 80) return { cards };
      }
    }
  }
  return { cards };
}

function _checklistTitleString(c, p) {
  const pr = p.printRun ? ` /${p.printRun}` : '';
  const pName = p.name ? ` ${p.name}` : '';
  const autoTag = c.category === 'autograph' ? ' AUTO' : '';
  const rcTag = /rookie|rated rookie|\brc\b/i.test(`${c.setName} ${c.category}`) ? ' RC' : '';
  let title = `${c.year} ${c.brand} ${c.player} #${c.number}${pName}${pr}${autoTag}${rcTag} Football`.replace(/\s+/g, ' ').trim();
  return title.length > 80 ? title.substring(0, 80).trim() : title;
}

// Build the title-row list shared by Auto-Fill ('use') and Generator ('copy').
function _renderTitleRows(cards, mode) {
  let html = '';
  const seen = new Set();
  for (const c of cards) {
    const variants = [{ name: '', printRun: '' }, ...(c.parallels || []).slice(0, 5)];
    for (const p of variants) {
      const title = _checklistTitleString(c, p);
      if (seen.has(title)) continue;
      seen.add(title);
      const esc = title.replace(/'/g, "\\'").replace(/"/g, '&quot;');
      const btn = mode === 'autofill'
        ? `<button class="listing-copy-btn" onclick="useAutofillTitle('${esc}')">Use</button>`
        : `<button class="listing-copy-btn" onclick="navigator.clipboard.writeText('${esc}');this.textContent='Copied!';setTimeout(()=>this.textContent='Copy',1500)">Copy</button>`;
      html += `<div class="listing-title-row">
        <span class="listing-title-text">${escHtml(title)}</span>
        <span class="listing-title-len">${title.length}/80</span>
        ${btn}
      </div>`;
      if (seen.size >= 60) return html;
    }
  }
  return html;
}

async function searchAutofillTitles() {
  const q = document.getElementById('autofill-search-input').value.trim();
  const resultsEl = document.getElementById('autofill-results');
  if (!q || q.length < 2) return;

  resultsEl.innerHTML = '<div class="checklist-loading"><div class="spinner"></div><span>Searching checklist…</span></div>';
  try {
    const { cards, needPlayer } = await searchChecklistCards(q);
    if (needPlayer) { resultsEl.innerHTML = '<p>Include a player name (e.g. "Mahomes Prizm" or "2023 Justin Jefferson").</p>'; return; }
    if (!cards.length) { resultsEl.innerHTML = '<p>No matching cards found. Try adding the set or year.</p>'; return; }
    resultsEl.innerHTML = _renderTitleRows(cards, 'autofill') || '<p>No titles generated. Try a different search.</p>';
  } catch (err) {
    resultsEl.innerHTML = `<p>Error: ${escHtml(err.message)}</p>`;
  }
}

// Use a generated title and fill the listing form
function useAutofillTitle(title) {
  document.getElementById('seller-listing-title').value = title;
  updateTitleCount();
  closeTitleAutofill();
}

// Title Generator tab (standalone — same as old listing helper)
async function generateListingTitles() {
  const q = document.getElementById('listing-helper-input').value.trim();
  const resultsEl = document.getElementById('listing-helper-results');
  if (!q || q.length < 2) return;

  resultsEl.innerHTML = '<div class="checklist-loading"><div class="spinner"></div><span>Searching checklist…</span></div>';
  try {
    const { cards, needPlayer } = await searchChecklistCards(q);
    if (needPlayer) { resultsEl.innerHTML = '<p>Include a player name (e.g. "Mahomes Prizm" or "2023 Justin Jefferson").</p>'; return; }
    if (!cards.length) { resultsEl.innerHTML = '<p>No matching cards found. Try adding the set or year.</p>'; return; }
    resultsEl.innerHTML = _renderTitleRows(cards, 'generate') || '<p>No titles generated. Try a different search.</p>';
  } catch (err) {
    resultsEl.innerHTML = `<p>Error: ${escHtml(err.message)}</p>`;
  }
}

// Begin polling for unread DMs once the page loads if already signed in.
document.addEventListener('DOMContentLoaded', () => { if (getCurrentUser()) startDmPoller(); });

// Enter key for listing helper & autofill
document.addEventListener('DOMContentLoaded', () => {
  const lhInput = document.getElementById('listing-helper-input');
  if (lhInput) lhInput.addEventListener('keydown', e => { if (e.key === 'Enter') generateListingTitles(); });
  const afInput = document.getElementById('autofill-search-input');
  if (afInput) afInput.addEventListener('keydown', e => { if (e.key === 'Enter') searchAutofillTitles(); });
});

// ---- Community ----
// Shared image helpers. They lived beside the promoted-card uploader, but
// the community composer and the inventory cropper use them too, so they
// stay now that promoted cards are gone.
function readImageFileAsDataUrl(file, maxDim = 800, quality = 0.82) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('File is not an image'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not decode image'));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        try {
          resolve(canvas.toDataURL('image/jpeg', quality));
        } catch (err) {
          reject(err);
        }
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

let _invCropState = null;

function _invCropRenderBox() {
  const s = _invCropState;
  const box = document.getElementById('inv-crop-box');
  if (!s || !box) return;
  box.style.left = s.rect.x + 'px';
  box.style.top = s.rect.y + 'px';
  box.style.width = s.rect.w + 'px';
  box.style.height = s.rect.h + 'px';
}

function _cardBoxFromPixels(data, aw, ah) {
  const px = (x, y) => { const i = (y * aw + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
  // Background = median of samples from the four corners.
  const m = Math.max(2, Math.round(Math.min(aw, ah) * 0.06));
  const samples = [];
  for (let y = 0; y < m; y++) {
    for (let x = 0; x < m; x++) {
      samples.push(px(x, y), px(aw - 1 - x, y), px(x, ah - 1 - y), px(aw - 1 - x, ah - 1 - y));
    }
  }
  const med = (k) => { const s = samples.map(v => v[k]).sort((a, b) => a - b); return s[s.length >> 1]; };
  const bg = [med(0), med(1), med(2)];
  const dist = (p) => Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]);
  const THRESH = 60; // sum of per-channel abs diff — needs a contrasting surface

  const rowCount = new Array(ah).fill(0);
  const colCount = new Array(aw).fill(0);
  let fgTotal = 0;
  for (let y = 0; y < ah; y++) {
    for (let x = 0; x < aw; x++) {
      if (dist(px(x, y)) > THRESH) { rowCount[y]++; colCount[x]++; fgTotal++; }
    }
  }
  if (fgTotal < aw * ah * 0.03) return null; // nothing stood out from the background

  // A row/col belongs to the card when a meaningful fraction is foreground
  // (ignores stray specks/glare on the surface).
  const rowMin = Math.max(2, Math.round(aw * 0.10));
  const colMin = Math.max(2, Math.round(ah * 0.10));
  let top = 0, bot = ah - 1, left = 0, right = aw - 1;
  while (top < bot && rowCount[top] < rowMin) top++;
  while (bot > top && rowCount[bot] < rowMin) bot--;
  while (left < right && colCount[left] < colMin) left++;
  while (right > left && colCount[right] < colMin) right--;

  const bw = right - left + 1, bh = bot - top + 1;
  const areaFrac = (bw * bh) / (aw * ah);
  // Reject unconfident boxes: too small, or basically the whole frame already.
  if (bw < aw * 0.12 || bh < ah * 0.12 || areaFrac > 0.95) return null;
  return { left, top, right, bot };
}

// Map the detected box onto source-image pixels with a small margin.

function _detectCardRect(img) {
  const full = { sx: 0, sy: 0, sw: img.width, sh: img.height };
  try {
    const AN = 200; // analysis dimension cap (keeps this fast)
    const scale = Math.min(1, AN / Math.max(img.width, img.height));
    const aw = Math.max(1, Math.round(img.width * scale));
    const ah = Math.max(1, Math.round(img.height * scale));
    const c = document.createElement('canvas');
    c.width = aw; c.height = ah;
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0, aw, ah);
    const data = cx.getImageData(0, 0, aw, ah).data;
    const box = _cardBoxFromPixels(data, aw, ah);
    if (!box) return full;
    const bw = box.right - box.left + 1, bh = box.bot - box.top + 1;
    const padX = bw * 0.03, padY = bh * 0.03;
    const sx = Math.max(0, (box.left - padX) / scale);
    const sy = Math.max(0, (box.top - padY) / scale);
    const sw = Math.min(img.width - sx, (bw + 2 * padX) / scale);
    const sh = Math.min(img.height - sy, (bh + 2 * padY) / scale);
    if (sw < 8 || sh < 8) return full;
    return { sx, sy, sw, sh };
  } catch (_) { return full; }
}

function openInvCropper(file) {
  return new Promise((resolve) => {
    if (!file || !file.type || !file.type.startsWith('image/')) { resolve(null); return; }
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(null);
      img.onload = () => {
        const maxW = Math.min(480, (window.innerWidth || 480) - 72);
        const maxH = (window.innerHeight || 640) * 0.55;
        const disp = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight, 1) || 1;
        const dw = Math.max(1, Math.round(img.naturalWidth * disp));
        const dh = Math.max(1, Math.round(img.naturalHeight * disp));
        const r = _detectCardRect(img); // source-px auto box (or full frame)
        const rect = {
          x: Math.round(r.sx * disp), y: Math.round(r.sy * disp),
          w: Math.round(r.sw * disp), h: Math.round(r.sh * disp),
        };
        _invCropState = { img, disp, dw, dh, rect, resolve, drag: null };
        const stage = document.getElementById('inv-crop-stage');
        const imgEl = document.getElementById('inv-crop-img');
        if (stage) { stage.style.width = dw + 'px'; stage.style.height = dh + 'px'; }
        if (imgEl) { imgEl.src = img.src; imgEl.style.width = dw + 'px'; imgEl.style.height = dh + 'px'; }
        _invCropRenderBox();
        document.getElementById('inv-crop-modal').classList.remove('hidden');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// ---- The cropper's controls ----
//
// openInvCropper() above hands back a promise and parks its `resolve` on
// _invCropState. The modal's markup has always called these four by name,
// but they were never written, so nothing ever settled that promise: the
// `await openInvCropper(file)` in handleInvPhotoPick waited forever and the
// crop screen sat there with both buttons dead. Every exit below settles it.

// Same budget as readImageFileAsDataUrl — these photos end up in the same
// localStorage, and a full-resolution phone picture would spend the quota
// on its own.
function _invCropToDataUrl(s, src) {
  try {
    const sw = Math.max(1, Math.round(src.sw));
    const sh = Math.max(1, Math.round(src.sh));
    const scale = Math.min(1, 800 / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(
      s.img, Math.round(src.sx), Math.round(src.sy), sw, sh, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.82);
  } catch (_) {
    // Never strand the picker. null reads as "cancelled" to the caller,
    // which closes cleanly — the one thing this must not do is hang.
    return null;
  }
}

// One way out, so the promise settles exactly once and no drag listener
// outlives the modal.
function _invCropFinish(url) {
  const s = _invCropState;
  _invCropState = null;
  _invCropStopDrag();
  const modal = document.getElementById('inv-crop-modal');
  if (modal) modal.classList.add('hidden');
  const imgEl = document.getElementById('inv-crop-img');
  if (imgEl) imgEl.src = '';
  if (s && typeof s.resolve === 'function') s.resolve(url);
}

function cancelInvCrop() { _invCropFinish(null); }

function useInvCropFull() {
  const s = _invCropState;
  if (!s) return;
  _invCropFinish(_invCropToDataUrl(s,
    { sx: 0, sy: 0, sw: s.img.naturalWidth, sh: s.img.naturalHeight }));
}

function applyInvCrop() {
  const s = _invCropState;
  if (!s) return;
  // rect is in display pixels; the source image is disp times larger.
  const inv = 1 / (s.disp || 1);
  _invCropFinish(_invCropToDataUrl(s, {
    sx: s.rect.x * inv, sy: s.rect.y * inv,
    sw: s.rect.w * inv, sh: s.rect.h * inv,
  }));
}

// Dragging the box, or any of its four corners. Listeners go on the window
// rather than the handle: a finger that leaves the little corner square
// mid-drag should keep dragging, not silently stop.
function _invCropStart(ev, mode) {
  const s = _invCropState;
  if (!s) return;
  ev.preventDefault();
  // A corner must not also count as a drag of the whole box beneath it.
  ev.stopPropagation();
  s.drag = { mode, x0: ev.clientX, y0: ev.clientY, rect: { ...s.rect } };
  window.addEventListener('pointermove', _invCropMove, { passive: false });
  window.addEventListener('pointerup', _invCropStopDrag);
  window.addEventListener('pointercancel', _invCropStopDrag);
}

function _invCropMove(ev) {
  const s = _invCropState;
  if (!s || !s.drag) return;
  ev.preventDefault();
  const r0 = s.drag.rect;
  const dx = ev.clientX - s.drag.x0;
  const dy = ev.clientY - s.drag.y0;
  const MIN = 24;
  let { x, y, w, h } = r0;
  switch (s.drag.mode) {
    case 'move': x = r0.x + dx; y = r0.y + dy; break;
    case 'tl': x = r0.x + dx; y = r0.y + dy; w = r0.w - dx; h = r0.h - dy; break;
    case 'tr': y = r0.y + dy; w = r0.w + dx; h = r0.h - dy; break;
    case 'bl': x = r0.x + dx; w = r0.w - dx; h = r0.h + dy; break;
    case 'br': w = r0.w + dx; h = r0.h + dy; break;
    default: return;
  }
  // A corner dragged past its opposite would invert the box. Stop it at MIN
  // and pin the edge that is not moving.
  if (w < MIN) { if (s.drag.mode === 'tl' || s.drag.mode === 'bl') x = r0.x + r0.w - MIN; w = MIN; }
  if (h < MIN) { if (s.drag.mode === 'tl' || s.drag.mode === 'tr') y = r0.y + r0.h - MIN; h = MIN; }
  // And it stays on the photo, or the crop would read pixels that aren't there.
  w = Math.min(w, s.dw);
  h = Math.min(h, s.dh);
  x = Math.max(0, Math.min(x, s.dw - w));
  y = Math.max(0, Math.min(y, s.dh - h));
  s.rect = { x, y, w, h };
  _invCropRenderBox();
}

function _invCropStopDrag() {
  if (_invCropState) _invCropState.drag = null;
  window.removeEventListener('pointermove', _invCropMove);
  window.removeEventListener('pointerup', _invCropStopDrag);
  window.removeEventListener('pointercancel', _invCropStopDrag);
}

let _communityWired = false;
let _communityPostsCache = null;
let _communityImageDataUrl = null;

function initCommunityView() {
  if (!_communityWired) {
    _communityWired = true;
  }
  syncCommunityComposerState();
  loadCommunityPosts(false);
}

// Logged-out members can read but not post — swap the composer for a prompt.
function syncCommunityComposerState() {
  const composer = document.getElementById('community-composer');
  if (!composer) return;
  const user = getCurrentUser();
  composer.classList.toggle('community-locked', !user);
  const btn = document.getElementById('community-post-btn');
  if (btn) {
    btn.textContent = user ? 'Post' : 'Sign in to post';
    btn.classList.toggle('community-post-btn-locked', !user);
  }
  const prompt = document.querySelector('#community-create .community-create-input');
  if (prompt) prompt.textContent = user ? 'Create a post' : 'Sign in to post';
  const avatar = document.getElementById('community-composer-avatar');
  if (avatar) {
    if (user) {
      avatar.textContent = user.charAt(0).toUpperCase();
      avatar.style.background = communityAvatarGradient(user);
    } else {
      avatar.innerHTML = '&#128100;';
      avatar.style.background = '';
    }
  }
}

// The composer opens from the "Create a post" bar (Nov 2026: the old one
// showed five fields at once). Card, price and link sit behind "Card".
function openCommunityComposer() {
  if (!getCurrentUser() || !getSessionToken()) { showLogin(); return; }
  const box = document.getElementById('community-compose');
  const bar = document.getElementById('community-create');
  if (!box) return;
  box.classList.remove('hidden');
  if (bar) bar.classList.add('open');
  const ta = document.getElementById('community-message');
  if (ta) setTimeout(() => ta.focus(), 0);
}
function closeCommunityComposer() {
  const box = document.getElementById('community-compose');
  const bar = document.getElementById('community-create');
  if (box) box.classList.add('hidden');
  if (bar) bar.classList.remove('open');
  hideCommunityError();
}
function toggleCommunityDetails(force) {
  const d = document.getElementById('community-composer-details');
  const btn = document.getElementById('community-details-toggle');
  if (!d) return;
  const show = typeof force === 'boolean' ? force : d.classList.contains('hidden');
  d.classList.toggle('hidden', !show);
  if (btn) btn.classList.toggle('active', show);
  if (show) { const t = document.getElementById('community-title'); if (t) t.focus(); }
}

// Populate the hero counters from the loaded feed.
function updateCommunityStats(posts) {
  const list = Array.isArray(posts) ? posts : [];
  const postsEl = document.getElementById('community-stat-posts');
  const membersEl = document.getElementById('community-stat-members');
  if (postsEl) postsEl.textContent = list.length;
  if (membersEl) {
    const unique = new Set(list.map(p => (p.author || '').toLowerCase()).filter(Boolean));
    membersEl.textContent = unique.size;
  }
}

function updateCommunityCount() {
  const ta = document.getElementById('community-message');
  const count = document.getElementById('community-char-count');
  if (ta && count) count.textContent = `${ta.value.length}/1000`;
}

async function handleCommunityImage(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { showCommunityError('Please choose an image file.'); return; }
  if (file.size > 10 * 1024 * 1024) { showCommunityError('That image is too large (max 10MB).'); return; }
  try {
    // Downscale to keep the stored data URL small enough for the shared feed.
    _communityImageDataUrl = await readImageFileAsDataUrl(file, 900, 0.8);
    const img = document.getElementById('community-image-preview');
    const wrap = document.getElementById('community-image-preview-wrap');
    if (img) img.src = _communityImageDataUrl;
    if (wrap) wrap.classList.remove('hidden');
    hideCommunityError();
  } catch (err) {
    showCommunityError('Could not load that image: ' + (err.message || 'unknown error'));
  }
}

function clearCommunityImage() {
  _communityImageDataUrl = null;
  const wrap = document.getElementById('community-image-preview-wrap');
  const input = document.getElementById('community-image-input');
  if (wrap) wrap.classList.add('hidden');
  if (input) input.value = '';
}

function showCommunityError(msg) {
  const el = document.getElementById('community-composer-error');
  if (el) { el.textContent = msg; el.classList.remove('hidden'); }
}
function hideCommunityError() {
  const el = document.getElementById('community-composer-error');
  if (el) el.classList.add('hidden');
}

async function submitCommunityPost() {
  const user = getCurrentUser();
  const token = getSessionToken();
  if (!user || !token) { showLogin(); return; }

  const message = (document.getElementById('community-message')?.value || '').trim();
  const title = (document.getElementById('community-title')?.value || '').trim();
  const link = (document.getElementById('community-link')?.value || '').trim();
  const priceRaw = (document.getElementById('community-price')?.value || '').trim();
  const price = priceRaw ? parseFloat(priceRaw) : null;

  if (!message && !_communityImageDataUrl) {
    showCommunityError('Add a message or a photo before posting.');
    return;
  }
  hideCommunityError();

  const btn = document.getElementById('community-post-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Posting…'; }

  try {
    const res = await fetch('/api/community/posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message, title, link, price, imageUrl: _communityImageDataUrl || '' }),
    });
    const data = await safeJson(res);
    if (!res.ok) { showCommunityError((data && data.error) || 'Could not post. Please try again.'); return; }

    // Reset the composer and prepend the new post.
    document.getElementById('community-message').value = '';
    document.getElementById('community-title').value = '';
    document.getElementById('community-link').value = '';
    document.getElementById('community-price').value = '';
    clearCommunityImage();
    updateCommunityCount();
    toggleCommunityDetails(false);
    closeCommunityComposer();
    if (!Array.isArray(_communityPostsCache)) _communityPostsCache = [];
    if (data && data.post) _communityPostsCache.unshift(data.post);
    renderCommunityFeed();
  } catch (_) {
    showCommunityError('Network error — please try again.');
  } finally {
    if (btn) { btn.disabled = false; syncCommunityComposerState(); }
  }
}

async function loadCommunityPosts(force) {
  const feed = document.getElementById('community-feed');
  if (feed && !Array.isArray(_communityPostsCache)) {
    feed.innerHTML = `<div class="community-empty"><div class="community-empty-icon">&#9203;</div><p>Loading the community board…</p></div>`;
  }
  if (!force && Array.isArray(_communityPostsCache)) { renderCommunityFeed(); return; }
  try {
    const res = await fetch('/api/community/posts');
    const data = await safeJson(res);
    _communityPostsCache = Array.isArray(data && data.posts) ? data.posts : [];
  } catch (_) {
    _communityPostsCache = _communityPostsCache || [];
  }
  renderCommunityFeed();
}

function renderCommunityFeed() {
  const feed = document.getElementById('community-feed');
  if (!feed) return;
  const posts = Array.isArray(_communityPostsCache) ? _communityPostsCache : [];
  updateCommunityStats(posts);
  if (posts.length === 0) {
    feed.innerHTML = `
      <div class="community-empty">
        <div class="community-empty-icon">&#128172;</div>
        <h3>No posts yet</h3>
        <p>Be the first to share a card and kick off the conversation.</p>
      </div>`;
    return;
  }
  const me = (getCurrentUser() || '').toLowerCase();
  feed.innerHTML = '';
  posts.forEach((p, i) => {
    feed.appendChild(buildCommunityPost(p, me, i));
  });
}

function buildCommunityPost(p, me, i) {
  const el = document.createElement('div');
  el.className = 'community-post';
  el.style.animationDelay = `${Math.min(i, 20) * 0.04}s`;

  const author = escHtml(p.author || 'Collector');
  const initial = author.charAt(0).toUpperCase();
  const when = formatCommunityTime(p.createdAt);
  const isMine = (p.author || '').toLowerCase() === me && me;
  const avatarBg = communityAvatarGradient(p.author);

  let media = '';
  if (p.imageUrl) {
    media = `<div class="community-post-media"><img src="${escHtml(p.imageUrl)}" alt="${escHtml(p.title || 'Card photo')}" loading="lazy" /></div>`;
  }

  const metaBits = [];
  if (p.title) metaBits.push(`<span class="community-post-title">${escHtml(p.title)}</span>`);
  if (p.price != null && p.price > 0) metaBits.push(`<span class="community-post-price">$${Number(p.price).toFixed(2)}</span>`);
  let metaRow = metaBits.length ? `<div class="community-post-cardmeta">${metaBits.join('')}</div>` : '';

  let linkRow = '';
  if (p.link) {
    linkRow = `<a class="community-post-link" href="${escHtml(p.link)}" target="_blank" rel="noopener noreferrer">View listing &rarr;</a>`;
  }

  const msg = p.message ? `<p class="community-post-message">${escHtml(stripBidi(p.message)).replace(/\n/g, '<br>')}</p>` : '';
  const del = isMine ? `<button class="community-post-delete" onclick="deleteCommunityPost('${escHtml(p.id)}')" title="Delete post">&times;</button>` : '';
  // Anyone but the author can report. Logged-out users get the same button; it
  // prompts them to sign in. Posts already reported by this user show a marker.
  const report = !isMine
    ? `<button class="community-post-report" onclick="reportCommunityPost('${escHtml(p.id)}', this)" title="Report this post">&#9873; Report</button>`
    : '';

  const comments = Array.isArray(p.comments) ? p.comments : [];
  const pid = escHtml(p.id);
  const countLabel = comments.length
    ? `${comments.length} ${comments.length === 1 ? 'reply' : 'replies'}`
    : 'Reply';

  el.innerHTML = `
    <div class="community-post-head">
      <div class="community-avatar" style="background:${avatarBg}">${escHtml(initial)}</div>
      <div class="community-post-byline">
        <span class="community-post-author">${author}</span>
        <span class="community-post-dot">&middot;</span>
        <span class="community-post-time">${escHtml(when)}</span>
      </div>
      <div class="community-post-actions">${report}${del}</div>
    </div>
    ${metaRow}
    ${msg}
    ${media}
    ${linkRow}
    <div class="community-post-footer">
      ${buildReactionBar(p, p.id, '')}
      <button class="community-comment-toggle" onclick="toggleComments('${pid}', this)">
        <span class="community-comment-ico">&#128172;</span>
        <span id="comment-count-${pid}">${escHtml(countLabel)}</span>
      </button>
    </div>
    <div class="community-comments hidden" id="comments-${pid}">
      <div class="community-comment-list" id="comment-list-${pid}"></div>
      ${buildCommentComposer(p.id, null)}
    </div>
  `;
  return el;
}

// ---- Reactions ----
// Must mirror COMMUNITY_REACTIONS on the server.
const REACTION_EMOJIS = ['\u{1F44D}', '❤️', '\u{1F525}', '\u{1F602}', '\u{1F62E}'];
function reactionKey(postId, commentId) { return commentId || postId; }

function buildReactionBar(target, postId, commentId) {
  const key = escHtml(reactionKey(postId, commentId));
  return `<div class="community-reactions" id="reactbar-${key}">${reactionBarInner(target, postId, commentId)}</div>`;
}

function reactionBarInner(target, postId, commentId) {
  const counts = (target && target.reactions) || {};
  const mine = (target && target.myReaction) || null;
  const pid = escHtml(postId);
  const cidArg = commentId ? `'${escHtml(commentId)}'` : `''`;
  let chips = '';
  REACTION_EMOJIS.forEach((em, idx) => {
    const n = counts[em] || 0;
    if (!n) return;
    chips += `<button class="community-react-chip${mine === em ? ' mine' : ''}" onclick="reactCommunity('${pid}', ${cidArg}, ${idx})">${em}<span>${n}</span></button>`;
  });
  const opts = REACTION_EMOJIS.map((em, idx) =>
    `<button class="community-react-opt${mine === em ? ' mine' : ''}" onclick="reactCommunity('${pid}', ${cidArg}, ${idx})">${em}</button>`
  ).join('');
  return `${chips}<div class="community-react-add">
    <button class="community-react-trigger${mine ? ' active' : ''}" onclick="toggleReactPicker(event, this)" title="React">☺️<span class="community-react-plus">+</span></button>
    <div class="community-react-picker">${opts}</div>
  </div>`;
}

function toggleReactPicker(ev, btn) {
  ev.stopPropagation();
  const picker = btn.nextElementSibling;
  if (!picker) return;
  const isOpen = picker.classList.contains('open');
  document.querySelectorAll('.community-react-picker.open').forEach(p => p.classList.remove('open'));
  if (!isOpen) {
    picker.classList.add('open');
    // Close on the next outside click.
    setTimeout(() => document.addEventListener('click', closeReactPickers, { once: true }), 0);
  }
}
function closeReactPickers() {
  document.querySelectorAll('.community-react-picker.open').forEach(p => p.classList.remove('open'));
}

function findCachedTarget(postId, commentId) {
  const post = findCachedPost(postId);
  if (!post) return null;
  if (!commentId) return post;
  return (Array.isArray(post.comments) ? post.comments : []).find(c => c.id === commentId) || null;
}

async function reactCommunity(postId, commentId, idx) {
  closeReactPickers();
  const token = getSessionToken();
  if (!token) { showLogin(); return; }
  const emoji = REACTION_EMOJIS[idx];
  if (!emoji) return;
  const target = findCachedTarget(postId, commentId);
  // Optimistic toggle for snappy feedback.
  if (target) {
    const prev = target.myReaction || null;
    const counts = Object.assign({}, target.reactions || {});
    if (prev) counts[prev] = Math.max(0, (counts[prev] || 1) - 1);
    let next = emoji;
    if (prev === emoji) { next = null; }
    else { counts[emoji] = (counts[emoji] || 0) + 1; }
    Object.keys(counts).forEach(k => { if (!counts[k]) delete counts[k]; });
    target.reactions = counts; target.myReaction = next;
    renderReactionBar(postId, commentId);
  }
  try {
    const path = commentId
      ? `/api/community/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}/react`
      : `/api/community/posts/${encodeURIComponent(postId)}/react`;
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ emoji }),
    });
    const data = await safeJson(res);
    if (res.ok && target) {
      target.reactions = (data && data.reactions) || {};
      target.myReaction = (data && data.myReaction) || null;
    }
  } catch (_) { /* keep optimistic state */ }
  renderReactionBar(postId, commentId);
}

function renderReactionBar(postId, commentId) {
  const bar = document.getElementById(`reactbar-${reactionKey(postId, commentId)}`);
  const target = findCachedTarget(postId, commentId);
  if (bar && target) bar.innerHTML = reactionBarInner(target, postId, commentId);
}

// ---- Reply composer (top-level and inline/threaded) ----
// composerKey is the parent comment id for inline replies, else the post id.
function buildCommentComposer(postId, parentId) {
  const user = getCurrentUser();
  const inline = !!parentId;
  if (!user) {
    return inline ? '' : `<div class="community-reply-locked">
      <a href="#" onclick="showLogin();return false;">Sign in</a> to join the conversation.
    </div>`;
  }
  const key = escHtml(parentId || postId);
  const pid = escHtml(postId);
  const par = parentId ? `'${escHtml(parentId)}'` : `''`;
  const bg = communityAvatarGradient(user);
  const initial = escHtml(user.charAt(0).toUpperCase());
  const cancel = inline
    ? `<button class="community-reply-cancel" onclick="closeInlineReply('${escHtml(parentId)}')">Cancel</button>`
    : '';
  return `
    <div class="community-reply${inline ? ' community-reply-inline' : ''}">
      <div class="community-avatar community-reply-avatar" style="background:${bg}">${initial}</div>
      <div class="community-reply-box">
        <textarea id="comment-input-${key}" class="community-reply-input" maxlength="500" rows="1" placeholder="${inline ? 'Write a reply…' : 'Write a reply…'}" onkeydown="commentKeydown(event, '${pid}', ${par})"></textarea>
        <div id="comment-image-wrap-${key}" class="community-reply-preview hidden">
          <img id="comment-image-${key}" alt="Reply photo" />
          <button type="button" class="community-image-remove" onclick="clearCommentImage('${key}')" title="Remove photo">&times;</button>
        </div>
        <div class="community-reply-actions">
          <label class="community-reply-photo" title="Attach a photo">
            <span>&#128247;</span>
            <input type="file" accept="image/*" class="hidden" id="comment-file-${key}" onchange="handleCommentImage('${key}', event)" />
          </label>
          ${cancel}
          <button class="community-reply-send" onclick="submitCommunityComment('${pid}', ${par}, this)">Reply</button>
        </div>
        <p id="comment-error-${key}" class="community-error hidden"></p>
      </div>
    </div>`;
}

// Per-composer pending image, keyed by composerKey (parent id or post id).
const _commentImages = {};

function toggleComments(postId, btn) {
  const wrap = document.getElementById(`comments-${postId}`);
  if (!wrap) return;
  const opening = wrap.classList.contains('hidden');
  wrap.classList.toggle('hidden');
  if (btn) btn.classList.toggle('active', opening);
  if (opening) {
    renderCommentList(postId);
    const ta = document.getElementById(`comment-input-${postId}`);
    if (ta) setTimeout(() => ta.focus(), 0);
  }
}

function findCachedPost(postId) {
  return (Array.isArray(_communityPostsCache) ? _communityPostsCache : []).find(p => p.id === postId);
}

// Build a parent->children tree from the flat comment list.
function buildCommentTree(comments) {
  const byId = {};
  comments.forEach(c => { byId[c.id] = Object.assign({}, c, { children: [] }); });
  const roots = [];
  comments.forEach(c => {
    const node = byId[c.id];
    if (c.parentId && byId[c.parentId]) byId[c.parentId].children.push(node);
    else roots.push(node);
  });
  const sortRec = (arr) => {
    arr.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    arr.forEach(n => sortRec(n.children));
  };
  sortRec(roots);
  return roots;
}

function renderCommentList(postId) {
  const list = document.getElementById(`comment-list-${postId}`);
  const post = findCachedPost(postId);
  if (!list || !post) return;
  const comments = Array.isArray(post.comments) ? post.comments : [];
  const me = (getCurrentUser() || '').toLowerCase();
  const postOwner = (post.author || '').toLowerCase() === me && me;
  if (comments.length === 0) {
    list.innerHTML = `<p class="community-comment-empty">No replies yet — be the first.</p>`;
    return;
  }
  const roots = buildCommentTree(comments);
  list.innerHTML = roots.map(n => buildCommentNode(n, postId, me, postOwner, 0)).join('');
}

const COMMUNITY_MAX_INDENT = 4;
function buildCommentNode(c, postId, me, postOwner, depth) {
  const author = escHtml(c.author || 'Collector');
  const initial = author.charAt(0).toUpperCase();
  const bg = communityAvatarGradient(c.author);
  const when = formatCommunityTime(c.createdAt);
  const loggedIn = !!getCurrentUser();
  const canDelete = ((c.author || '').toLowerCase() === me && me) || postOwner;
  const del = canDelete
    ? `<button class="community-comment-delete" onclick="deleteCommunityComment('${escHtml(postId)}','${escHtml(c.id)}')" title="Delete reply">&times;</button>`
    : '';
  const msg = c.message ? `<div class="community-comment-text">${escHtml(stripBidi(c.message)).replace(/\n/g, '<br>')}</div>` : '';
  const img = c.imageUrl
    ? `<div class="community-comment-media"><img src="${escHtml(c.imageUrl)}" alt="Reply photo" loading="lazy" /></div>`
    : '';
  const replyBtn = loggedIn
    ? `<button class="community-comment-reply-btn" onclick="openInlineReply('${escHtml(postId)}','${escHtml(c.id)}')">Reply</button>`
    : '';
  const children = (c.children || []).map(ch =>
    buildCommentNode(ch, postId, me, postOwner, Math.min(depth + 1, COMMUNITY_MAX_INDENT))
  ).join('');
  const childWrap = children ? `<div class="community-comment-children">${children}</div>` : '';
  return `
    <div class="community-comment">
      <div class="community-avatar community-comment-avatar" style="background:${bg}">${escHtml(initial)}</div>
      <div class="community-comment-body">
        <div class="community-comment-head">
          <span class="community-comment-author">${author}</span>
          <span class="community-comment-time">${escHtml(when)}</span>
          ${del}
        </div>
        ${msg}
        ${img}
        <div class="community-comment-actions">
          ${buildReactionBar(c, postId, c.id)}
          ${replyBtn}
        </div>
        <div class="community-replybox" id="replybox-${escHtml(c.id)}"></div>
        ${childWrap}
      </div>
    </div>`;
}

function openInlineReply(postId, parentId) {
  if (!getCurrentUser()) { showLogin(); return; }
  const box = document.getElementById(`replybox-${parentId}`);
  if (!box) return;
  // Already open — just focus it. Never discard text the user has typed; the
  // composer's own Cancel button is how you close it. (Previously re-clicking
  // Reply here wiped the composer, so a half-typed reply silently vanished.)
  if (box.innerHTML.trim()) {
    const open = box.querySelector('textarea');
    if (open) open.focus();
    return;
  }
  box.innerHTML = buildCommentComposer(postId, parentId);
  const ta = document.getElementById(`comment-input-${parentId}`);
  if (ta) setTimeout(() => ta.focus(), 0);
}
function closeInlineReply(parentId) {
  const box = document.getElementById(`replybox-${parentId}`);
  clearCommentImage(parentId);
  if (box) box.innerHTML = '';
}

async function handleCommentImage(key, e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('image/')) { return; }
  if (file.size > 10 * 1024 * 1024) { return; }
  try {
    _commentImages[key] = await readImageFileAsDataUrl(file, 900, 0.8);
    const img = document.getElementById(`comment-image-${key}`);
    const wrap = document.getElementById(`comment-image-wrap-${key}`);
    if (img) img.src = _commentImages[key];
    if (wrap) wrap.classList.remove('hidden');
  } catch (_) { /* ignore */ }
}

function clearCommentImage(key) {
  delete _commentImages[key];
  const wrap = document.getElementById(`comment-image-wrap-${key}`);
  const input = document.getElementById(`comment-file-${key}`);
  if (wrap) wrap.classList.add('hidden');
  if (input) input.value = '';
}

// Enter sends a reply (Shift+Enter inserts a newline). This is the path most
// people expect, and it sidesteps any confusion with the two "Reply" buttons.
function commentKeydown(ev, postId, parentId) {
  if (ev.key !== 'Enter' || ev.shiftKey) return;
  ev.preventDefault();
  const key = parentId || postId;
  const ta = document.getElementById(`comment-input-${key}`);
  const composer = ta && ta.closest('.community-reply');
  const btn = composer ? composer.querySelector('.community-reply-send') : null;
  submitCommunityComment(postId, parentId || '', btn);
}

async function submitCommunityComment(postId, parentId, btn) {
  const user = getCurrentUser();
  const token = getSessionToken();
  if (!user || !token) { showLogin(); return; }
  const key = parentId || postId;
  const ta = document.getElementById(`comment-input-${key}`);
  const errEl = document.getElementById(`comment-error-${key}`);
  const message = stripBidi(ta && ta.value || '').trim();
  const imageUrl = _commentImages[key] || '';
  if (!message && !imageUrl) {
    if (errEl) { errEl.textContent = 'Add a message or a photo to reply.'; errEl.classList.remove('hidden'); }
    return;
  }
  if (errEl) errEl.classList.add('hidden');
  if (btn) { btn.disabled = true; btn.textContent = 'Replying…'; }
  try {
    const res = await fetch(`/api/community/posts/${encodeURIComponent(postId)}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ message, imageUrl, parentId: parentId || '' }),
    });
    const data = await safeJson(res);
    if (!res.ok) {
      if (errEl) { errEl.textContent = (data && data.error) || 'Could not reply. Please try again.'; errEl.classList.remove('hidden'); }
      return;
    }
    const post = findCachedPost(postId);
    let added = false;
    if (post && data && data.comment) {
      if (!Array.isArray(post.comments)) post.comments = [];
      post.comments.push(data.comment);
      added = true;
    }
    // Clear input + image. Inline composers get removed when the list re-renders.
    if (ta) ta.value = '';
    clearCommentImage(key);
    if (added) {
      renderCommentList(postId);
      updateCommentCount(postId);
    } else {
      // Saved server-side but we couldn't optimistically add it (cache miss /
      // no echo). Pull fresh so the reply still shows instead of vanishing.
      await loadCommunityPosts(true);
      const wrap = document.getElementById(`comments-${postId}`);
      if (wrap && wrap.classList.contains('hidden')) {
        const toggle = wrap.parentElement && wrap.parentElement.querySelector('.community-comment-toggle');
        toggleComments(postId, toggle);
      } else {
        renderCommentList(postId);
      }
    }
  } catch (_) {
    if (errEl) { errEl.textContent = 'Network error — please try again.'; errEl.classList.remove('hidden'); }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Reply'; }
  }
}

async function deleteCommunityComment(postId, commentId) {
  const token = getSessionToken();
  if (!token) { showLogin(); return; }
  if (!confirm('Delete this reply? Any replies to it will be removed too.')) return;
  try {
    const res = await fetch(`/api/community/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await safeJson(res);
    if (res.ok) {
      const post = findCachedPost(postId);
      if (post && Array.isArray(post.comments)) {
        const removed = new Set((data && data.removed) || [commentId]);
        post.comments = post.comments.filter(c => !removed.has(c.id));
      }
      renderCommentList(postId);
      updateCommentCount(postId);
    }
  } catch (_) { /* ignore */ }
}

function updateCommentCount(postId) {
  const post = findCachedPost(postId);
  const el = document.getElementById(`comment-count-${postId}`);
  if (!post || !el) return;
  const n = Array.isArray(post.comments) ? post.comments.length : 0;
  el.textContent = n ? `${n} ${n === 1 ? 'reply' : 'replies'}` : 'Reply';
}

// Deterministic avatar gradient per username so each collector keeps a stable,
// recognisable colour across the feed.
const COMMUNITY_AVATAR_GRADIENTS = [
  ['#5ece99', '#2d8f60'], ['#60a5fa', '#2563eb'], ['#f472b6', '#db2777'],
  ['#fbbf24', '#d97706'], ['#a78bfa', '#7c3aed'], ['#f87171', '#dc2626'],
  ['#34d399', '#059669'], ['#22d3ee', '#0891b2'], ['#fb923c', '#ea580c'],
];
function communityAvatarGradient(name) {
  const s = String(name || '?');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const [a, b] = COMMUNITY_AVATAR_GRADIENTS[h % COMMUNITY_AVATAR_GRADIENTS.length];
  return `linear-gradient(135deg, ${a}, ${b})`;
}

async function deleteCommunityPost(id) {
  const token = getSessionToken();
  if (!token) { showLogin(); return; }
  if (!confirm('Delete this post?')) return;
  try {
    const res = await fetch(`/api/community/posts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      _communityPostsCache = (_communityPostsCache || []).filter(p => p.id !== id);
      renderCommunityFeed();
    }
  } catch (_) { /* ignore */ }
}

async function reportCommunityPost(id, btn) {
  const token = getSessionToken();
  if (!token) { showLogin(); return; }
  const reason = prompt('What’s wrong with this post? (optional)') ?? null;
  if (reason === null) return; // user cancelled
  if (btn) { btn.disabled = true; btn.textContent = 'Reporting…'; }
  try {
    const res = await fetch(`/api/community/posts/${encodeURIComponent(id)}/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reason: reason.trim() }),
    });
    const data = await safeJson(res);
    if (!res.ok) {
      if (btn) { btn.disabled = false; btn.innerHTML = '&#9873; Report'; }
      alert((data && data.error) || 'Could not report this post.');
      return;
    }
    if (data && data.autoHidden) {
      // Enough reports — it's hidden now; drop it from this user's view too.
      _communityPostsCache = (_communityPostsCache || []).filter(p => p.id !== id);
      renderCommunityFeed();
    } else if (btn) {
      btn.innerHTML = '&#10003; Reported';
      btn.classList.add('community-post-reported');
    }
  } catch (_) {
    if (btn) { btn.disabled = false; btn.innerHTML = '&#9873; Report'; }
  }
}

function formatCommunityTime(iso) {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Date.now() - then;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

// ---- Marketplace (eBay Browse) ----
let marketplaceOffset = 0;
let marketplaceQuery = '';
let marketplaceSort = '';

async function searchMarketplace(loadMore) {
  const input = document.getElementById('marketplace-input');
  const sortEl = document.getElementById('marketplace-sort');
  const resultsEl = document.getElementById('marketplace-results');

  if (!loadMore) {
    marketplaceQuery = input.value.trim();
    marketplaceSort = sortEl.value;
    marketplaceOffset = 0;
  }

  if (!marketplaceQuery || marketplaceQuery.length < 2) return;

  if (!loadMore) {
    resultsEl.innerHTML = '<div class="checklist-loading"><div class="spinner"></div><span>Searching eBay...</span></div>';
  } else {
    const btn = document.getElementById('marketplace-load-more');
    if (btn) { btn.disabled = true; btn.textContent = 'Loading...'; }
  }

  try {
    const params = new URLSearchParams({ q: marketplaceQuery, offset: marketplaceOffset, limit: 24 });
    if (marketplaceSort) params.set('sort', marketplaceSort);
    const res = await fetch(`/api/marketplace?${params}`);
    const data = await res.json();

    if (data.error) {
      resultsEl.innerHTML = `<p class="marketplace-empty">Error: ${escHtml(data.detail || data.error)}</p>`;
      return;
    }

    if (!data.results || data.results.length === 0) {
      if (!loadMore) resultsEl.innerHTML = '<p class="marketplace-empty">No listings found. Try a different search.</p>';
      return;
    }

    let html = loadMore ? '' : `<p class="marketplace-count">${data.total.toLocaleString()} listings found</p><div class="marketplace-grid">`;

    data.results.forEach(item => {
      const shipping = item.shippingCost ? `+$${parseFloat(item.shippingCost).toFixed(2)} ship` : 'Free shipping';
      const buyNow = item.buyingOptions?.includes('FIXED_PRICE');
      const auction = item.buyingOptions?.includes('AUCTION');
      const badge = buyNow ? 'Buy It Now' : auction ? 'Auction' : '';

      html += `<a class="marketplace-card" href="${escHtml(epnUrl(item.itemUrl))}" target="_blank" rel="noopener noreferrer">
        ${item.imageUrl ? `<img class="marketplace-card-img" src="${escHtml(item.imageUrl)}" alt="" loading="lazy" />` : '<div class="marketplace-card-img marketplace-no-img">No Image</div>'}
        <div class="marketplace-card-body">
          <p class="marketplace-card-title">${escHtml(item.title)}</p>
          ${EBAY_TAG}
          <div class="marketplace-card-meta">
            <span class="marketplace-card-price">$${parseFloat(item.price).toFixed(2)}</span>
            <span class="marketplace-card-shipping">${shipping}</span>
          </div>
          ${badge ? `<span class="marketplace-card-badge">${badge}</span>` : ''}
          <div class="marketplace-card-seller">
            <span>${escHtml(item.seller)}</span>
            ${item.sellerFeedback ? `<span class="marketplace-seller-fb">${item.sellerFeedback}% positive</span>` : ''}
          </div>
        </div>
      </a>`;
    });

    marketplaceOffset += data.results.length;
    const hasMore = marketplaceOffset < data.total;

    if (!loadMore) {
      html += `</div>`;
      if (hasMore) html += `<button class="marketplace-load-more" id="marketplace-load-more" onclick="searchMarketplace(true)">Load More</button>`;
      resultsEl.innerHTML = html;
    } else {
      const grid = resultsEl.querySelector('.marketplace-grid');
      if (grid) grid.insertAdjacentHTML('beforeend', html);
      const oldBtn = document.getElementById('marketplace-load-more');
      if (oldBtn) {
        if (hasMore) { oldBtn.disabled = false; oldBtn.textContent = 'Load More'; }
        else oldBtn.remove();
      }
    }
  } catch (err) {
    if (!loadMore) resultsEl.innerHTML = `<p class="marketplace-empty">Error: ${escHtml(err.message)}</p>`;
  }
}

// Enter key for marketplace search
document.addEventListener('DOMContentLoaded', () => {
  const mpInput = document.getElementById('marketplace-input');
  if (mpInput) mpInput.addEventListener('keydown', e => { if (e.key === 'Enter') searchMarketplace(); });
});

// Attach the shared "Pick from checklist" button to every feature that
// takes a single search input. Each call drops a styled button after
// the input and wires it to openChecklistPicker.
document.addEventListener('DOMContentLoaded', () => {
  // Pro Tools — Auto Pricer
  attachChecklistPickerButton('ap-input', {
    subtitle: 'Pick a card to auto-price.',
  });
  // Grading Advisor
  attachChecklistPickerButton('grading-input', {
    subtitle: 'Pick a card to compare grade premiums.',
  });
  // Title Generator
  attachChecklistPickerButton('listing-helper-input', {
    subtitle: 'Pick a card to generate listing titles for.',
    label: 'From checklist',
  });
  // eBay Seller — Create Listing title field. Picker fills the title
  // and also a few related fields if they're empty.
  const titleInput = document.getElementById('seller-listing-title');
  if (titleInput && !titleInput._clPickerWired) {
    titleInput._clPickerWired = true;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'seller-autofill-btn cl-pick-trigger';
    btn.textContent = 'From checklist';
    btn.addEventListener('click', () => {
      openChecklistPicker({
        subtitle: 'Pick a card to fill the listing title.',
        onPick: (ctx) => {
          // Build a typical eBay title: "<year> <brand> <player> #<num> <parallel> Football"
          const parts = [ctx.year, ctx.brand, ctx.player];
          if (ctx.cardNumber) parts.push(`#${ctx.cardNumber}`);
          if (ctx.parallel) parts.push(ctx.parallel);
          parts.push('Football');
          let title = parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
          if (title.length > 80) title = title.slice(0, 80).trim();
          titleInput.value = title;
          titleInput.dispatchEvent(new Event('input', { bubbles: true }));
        },
      });
    });
    const row = titleInput.closest('.seller-title-row');
    if (row) row.appendChild(btn);
  }
});

// ---- CSV Export ----
// Human-readable card name for exports — prefers the structured identity
// (player/year/brand/set/parallel), falling back to the free-text name.
function _cardDisplayName(c) {
  if (c.player) {
    return [c.player, c.year, c.brand, c.setName, c.parallel].filter(Boolean).join(' ');
  }
  return c.name || 'Card';
}

function exportCollectionCSV() {
  // CSV export stays free — an easy on-ramp tool.
  const coll = getCollection();
  if (coll.length === 0) { alert('No cards in your collection to export.'); return; }

  const headers = ['Name', 'Purchase Price', 'Est Value', 'Min Price', 'Condition', 'Notes', 'Date Added'];
  const rows = coll.map(c => [
    `"${_cardDisplayName(c).replace(/"/g, '""')}"`,
    (c.purchasePrice || 0).toFixed(2),
    (c.estValue || 0).toFixed(2),
    c.minPrice != null && c.minPrice !== '' ? Number(c.minPrice).toFixed(2) : '',
    `"${(c.condition || '').replace(/"/g, '""')}"`,
    `"${(c.notes || '').replace(/"/g, '""')}"`,
    c.addedAt || '',
  ]);

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'card-huddle-collection.csv'; a.click();
  URL.revokeObjectURL(url);
}

// Export the collection as a printable PDF. Uses the browser's own
// print-to-PDF (no library, works offline) — opens a clean printable page
// and triggers the print dialog, where the user picks "Save as PDF".
// Export the collection as a polished, on-brand PDF. Uses the browser's
// own print-to-PDF via a hidden iframe (no popup, works on mobile). The
// Card Huddle logo is fetched and inlined as a data URI so it renders in
// the srcdoc iframe regardless of base URL.
async function exportCollectionPDF() {
  const coll = getCollection();
  if (coll.length === 0) { alert('No cards in your collection to export.'); return; }

  const esc = (typeof escHtml === 'function') ? escHtml : (s => String(s == null ? '' : s));
  const user = (typeof getCurrentUser === 'function' && getCurrentUser()) || 'Collector';
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  const totalCost = coll.reduce((s, c) => s + (c.purchasePrice || 0), 0);
  const totalValue = coll.reduce((s, c) => s + (c.estValue || c.purchasePrice || 0), 0);
  const totalMin = coll.reduce((s, c) => s + (c.minPrice != null && c.minPrice !== '' ? Number(c.minPrice) : 0), 0);
  const gainLoss = totalValue - totalCost;
  const roi = totalCost > 0 ? (gainLoss / totalCost) * 100 : null;
  const glSign = gainLoss >= 0 ? '+' : '';
  const GAIN = '#5ece99', LOSS = '#f87171';
  const glColor = gainLoss >= 0 ? GAIN : LOSS;

  // Fetch the logo once and inline it so it always renders in the PDF.
  let logoTag = '<div class="ch-logomark">CH</div>';
  try {
    const resp = await fetch(location.origin + '/logo.png', { cache: 'force-cache' });
    const blob = await resp.blob();
    const dataUrl = await new Promise((res, rej) => {
      const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob);
    });
    logoTag = `<img class="ch-logo" src="${dataUrl}" alt="The Card Huddle" />`;
  } catch (_) { /* keep the CH monogram fallback */ }

  const BADGE = {
    base: 'background:#2d6a4f;color:#d1fae5',
    autograph: 'background:#744210;color:#f6ad55',
    insert: 'background:#2b4c7e;color:#90cdf4',
    memorabilia: 'background:#553c6e;color:#d6bcfa',
  };
  const BADGE_LABEL = { base: 'BASE', autograph: 'AUTO', insert: 'INSERT', memorabilia: 'MEMO' };

  const cardRows = coll.map(c => {
    const paid = c.purchasePrice || 0;
    const mkt = c.estValue || 0;
    const hasMin = c.minPrice != null && c.minPrice !== '';
    const minVal = hasMin ? Number(c.minPrice) : null;
    const gl = mkt - paid;
    const r = paid > 0 ? (gl / paid) * 100 : null;
    const glC = gl >= 0 ? GAIN : LOSS;
    const belowFloor = hasMin && mkt > 0 && mkt < minVal;

    const title = c.player ? esc(c.player) : esc(c.name || 'Card');
    const sub = c.player ? [c.year, c.brand, c.setName].filter(Boolean).map(esc).join(' ') : '';

    const tags = [];
    if (c.player && c.category && BADGE[c.category]) tags.push(`<span class="ch-badge" style="${BADGE[c.category]}">${BADGE_LABEL[c.category]}</span>`);
    if (c.cardNumber) tags.push(`<span class="ch-tag">#${esc(c.cardNumber)}</span>`);
    if (c.parallel) tags.push(`<span class="ch-tag ch-tag-par">${esc(c.parallel)}</span>`);
    if (c.printRun) tags.push(`<span class="ch-tag ch-tag-pr">/${esc(c.printRun)}</span>`);
    if (c.condition) tags.push(`<span class="ch-tag">${esc(c.condition)}</span>`);

    return `<div class="ch-row">
      <div class="ch-row-id">
        <div class="ch-row-title">${title}</div>
        ${sub ? `<div class="ch-row-sub">${sub}</div>` : ''}
        ${tags.length ? `<div class="ch-row-tags">${tags.join('')}</div>` : ''}
      </div>
      <div class="ch-row-money">
        <div class="ch-m"><span class="ch-m-l">Paid</span><span class="ch-m-v muted">$${paid.toFixed(2)}</span></div>
        <div class="ch-m ch-m-mkt${belowFloor ? ' below' : ''}"><span class="ch-m-l">Market</span><span class="ch-m-v">${mkt > 0 ? '$' + mkt.toFixed(2) : '—'}</span>${belowFloor ? '<span class="ch-floor">▼ below min</span>' : ''}</div>
        <div class="ch-m"><span class="ch-m-l">Min</span><span class="ch-m-v muted">${hasMin ? '$' + minVal.toFixed(2) : '—'}</span></div>
        <div class="ch-m"><span class="ch-m-l">Gain</span><span class="ch-m-v" style="color:${mkt > 0 ? glC : '#475569'}">${mkt > 0 ? (gl >= 0 ? '+' : '') + '$' + gl.toFixed(2) : '—'}${r !== null && mkt > 0 ? ` <span class="ch-roi" style="color:${glC}">${r >= 0 ? '+' : ''}${r.toFixed(0)}%</span>` : ''}</span></div>
      </div>
    </div>`;
  }).join('');

  const statCard = (label, value, color) =>
    `<div class="ch-stat"><div class="ch-stat-l">${label}</div><div class="ch-stat-v"${color ? ` style="color:${color}"` : ''}>${value}</div></div>`;

  const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"/><title>The Card Huddle — My Collection</title>
<style>
  @page { margin: 0.5in; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Inter','Segoe UI',system-ui,-apple-system,sans-serif; background: #0c0e14;
    background-image: radial-gradient(ellipse 90% 45% at 50% -10%, rgba(94,206,153,0.10) 0%, transparent 62%);
    color: #edf0f7; padding: 30px 30px 40px; -webkit-font-smoothing: antialiased; }
  .ch-head { display: flex; align-items: center; justify-content: space-between; gap: 16px;
    border-bottom: 1px solid #232d42; padding-bottom: 18px; margin-bottom: 22px; }
  .ch-brand { display: flex; align-items: center; gap: 12px; }
  .ch-logo { width: 46px; height: 46px; border-radius: 10px; object-fit: cover; }
  .ch-logomark { width: 46px; height: 46px; border-radius: 10px; display: flex; align-items: center; justify-content: center;
    background: linear-gradient(135deg,#5ece99,#2d6a4f); color: #06231a; font-weight: 900; font-size: 18px; letter-spacing: 0.02em; }
  .ch-wordmark { font-size: 21px; font-weight: 800; letter-spacing: -0.01em;
    background: linear-gradient(135deg,#7edcb0,#5ece99); -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent; }
  .ch-tagline { font-size: 11px; color: #94a3b8; margin-top: 2px; letter-spacing: 0.02em; }
  .ch-meta { text-align: right; font-size: 11px; color: #94a3b8; line-height: 1.6; }
  .ch-meta strong { color: #edf0f7; font-size: 13px; }
  .ch-stats { display: grid; grid-template-columns: repeat(5,1fr); gap: 10px; margin-bottom: 24px; }
  .ch-stat { background: #161b28; border: 1px solid #232d42; border-radius: 11px; padding: 12px 14px; }
  .ch-stat-l { font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.07em; color: #94a3b8; margin-bottom: 6px; }
  .ch-stat-v { font-size: 18px; font-weight: 800; letter-spacing: -0.01em; }
  .ch-section { font-size: 11px; text-transform: uppercase; letter-spacing: 0.09em; color: #94a3b8; margin: 0 2px 10px; }
  .ch-row { display: flex; align-items: center; justify-content: space-between; gap: 16px;
    background: #12172180; border: 1px solid #232d42; border-radius: 11px; padding: 12px 15px; margin-bottom: 9px; break-inside: avoid; }
  .ch-row-id { min-width: 0; flex: 1; }
  .ch-row-title { font-size: 14px; font-weight: 700; color: #edf0f7; }
  .ch-row-sub { font-size: 11px; color: #94a3b8; margin-top: 2px; }
  .ch-row-tags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
  .ch-badge { font-size: 8.5px; font-weight: 800; letter-spacing: 0.09em; padding: 2px 6px; border-radius: 4px; }
  .ch-tag { font-size: 9px; font-weight: 700; padding: 2px 7px; border-radius: 999px; background: #1b2233; color: #94a3b8; border: 1px solid #232d42; }
  .ch-tag-par { color: #7edcb0; border-color: #2d6a4f; }
  .ch-tag-pr { color: #f6ad55; border-color: #744210; font-variant-numeric: tabular-nums; }
  .ch-row-money { display: flex; gap: 6px; flex-shrink: 0; }
  .ch-m { display: flex; flex-direction: column; align-items: flex-end; min-width: 72px; padding: 3px 9px; border-radius: 8px; }
  .ch-m-l { font-size: 8.5px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; margin-bottom: 2px; }
  .ch-m-v { font-size: 13px; font-weight: 800; color: #edf0f7; white-space: nowrap; }
  .ch-m-v.muted { color: #94a3b8; font-weight: 700; }
  .ch-roi { font-size: 9.5px; font-weight: 800; }
  .ch-m-mkt { background: #161b28; border: 1px solid #2d6a4f; }
  .ch-m-mkt .ch-m-l { color: #5ece99; }
  .ch-m-mkt.below { border-color: #f87171; background: rgba(248,113,113,0.10); }
  .ch-m-mkt.below .ch-m-l { color: #f87171; }
  .ch-floor { font-size: 8px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.03em; color: #f87171; margin-top: 2px; }
  .ch-foot { margin-top: 22px; padding-top: 14px; border-top: 1px solid #232d42; text-align: center; font-size: 10px; color: #475569; }
  .ch-foot b { color: #5ece99; font-weight: 700; }
</style></head>
<body>
  <div class="ch-head">
    <div class="ch-brand">
      ${logoTag}
      <div>
        <div class="ch-wordmark">The Card Huddle</div>
        <div class="ch-tagline">Collection Report</div>
      </div>
    </div>
    <div class="ch-meta"><strong>${esc(user)}</strong><br/>${dateStr}<br/>${coll.length} card${coll.length !== 1 ? 's' : ''}</div>
  </div>
  <div class="ch-stats">
    ${statCard('Total Cards', String(coll.length))}
    ${statCard('Invested', '$' + totalCost.toFixed(2))}
    ${statCard('Market Value', '$' + totalValue.toFixed(2))}
    ${statCard('Total Minimum', '$' + totalMin.toFixed(2))}
    ${statCard('Gain / Loss', `${glSign}$${gainLoss.toFixed(2)}${roi !== null ? ` (${roi >= 0 ? '+' : ''}${roi.toFixed(0)}%)` : ''}`, glColor)}
  </div>
  <div class="ch-section">Cards</div>
  ${cardRows}
  <div class="ch-foot">Generated by <b>The Card Huddle</b> &middot; thecardhuddle.com &middot; ${dateStr}</div>
</body></html>`;

  // Print via a hidden iframe — no popup blockers, works on mobile.
  const prev = document.getElementById('pf-print-frame');
  if (prev) prev.remove();
  const frame = document.createElement('iframe');
  frame.id = 'pf-print-frame';
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0;opacity:0;';
  frame.onload = () => {
    try {
      const cw = frame.contentWindow;
      cw.focus();
      cw.print();
    } catch (err) {
      try {
        const blob = new Blob([html], { type: 'text/html' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = 'card-huddle-collection.html'; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      } catch (_) {}
    }
    setTimeout(() => frame.remove(), 60000);
  };
  document.body.appendChild(frame);
  frame.srcdoc = html;
}

// ---- Price History Recording (auto-record after searches) ----
function recordPriceHistory(query, results) {
  if (!results || results.length === 0) return;
  const prices = results.map(r => parseFloat(r.price)).filter(p => !isNaN(p));
  if (prices.length < 2) return;

  const sorted = [...prices].sort((a, b) => a - b);
  const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
  const median = sorted[Math.floor(sorted.length / 2)];
  const today = new Date().toISOString().slice(0, 10);

  const history = JSON.parse(localStorage.getItem('cardHuddlePriceHistory') || '{}');
  const key = query.toLowerCase().trim();
  if (!history[key]) history[key] = [];

  // Don't record same day twice
  if (history[key].length > 0 && history[key][history[key].length - 1].date === today) return;

  history[key].push({ date: today, avg, median, high: Math.max(...prices), low: Math.min(...prices), n: prices.length });
  if (history[key].length > 90) history[key] = history[key].slice(-90);
  localStorage.setItem('cardHuddlePriceHistory', JSON.stringify(history));

  // Also send to server for persistence
  fetch('/api/price-history', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: key, avgPrice: avg, medianPrice: median, highPrice: Math.max(...prices), lowPrice: Math.min(...prices), sampleSize: prices.length }),
  }).catch(() => {});
}

// ---- Comp Analyzer (inline in checklist listings) ----
function buildCompAnalysis(results) {
  if (!results || results.length < 2) return '';
  const prices = results.map(r => parseFloat(r.price)).filter(p => !isNaN(p)).sort((a, b) => a - b);
  if (prices.length < 2) return '';
  const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
  const median = prices[Math.floor(prices.length / 2)];
  return `<div class="comp-analyzer">
    <span class="comp-label">Comp Analysis:</span>
    <span class="comp-stat">Avg: $${avg.toFixed(2)}</span>
    <span class="comp-stat">Med: $${median.toFixed(2)}</span>
    <span class="comp-stat">Hi: $${prices[prices.length - 1].toFixed(2)}</span>
    <span class="comp-stat">Lo: $${prices[0].toFixed(2)}</span>
  </div>`;
}

// Close modals on overlay click
document.addEventListener('click', function(e) {
  ['add-card-modal', 'title-autofill-modal', 'grading-comps-modal'].forEach(id => {
    const el = document.getElementById(id);
    if (e.target === el) el.classList.add('hidden');
  });
});

// ---- Layout Mode (auto-detect screen size, allow manual override) ----
(function initLayoutPicker() {
  const saved = localStorage.getItem('cardHuddleLayout');
  const mode = saved || (window.innerWidth <= 768 ? 'mobile' : 'desktop');
  document.documentElement.classList.toggle('mobile-layout', mode === 'mobile');
  const picker = document.getElementById('layout-picker');
  if (picker) picker.classList.add('hidden');
  updateLayoutButtons(mode);
  if (!saved) localStorage.setItem('cardHuddleLayout', mode);
})();

function setLayoutMode(mode) {
  localStorage.setItem('cardHuddleLayout', mode);
  document.documentElement.classList.toggle('mobile-layout', mode === 'mobile');
  // Hide the first-visit picker popup
  const picker = document.getElementById('layout-picker');
  if (picker) picker.classList.add('hidden');
  // Close settings overlay if open
  const settingsOverlay = document.getElementById('settings-overlay');
  if (settingsOverlay && !settingsOverlay.classList.contains('hidden')) {
    settingsOverlay.classList.add('hidden');
  }
  updateLayoutButtons(mode);
}

function updateLayoutButtons(mode) {
  const dBtn = document.getElementById('layout-btn-desktop');
  const mBtn = document.getElementById('layout-btn-mobile');
  if (dBtn) dBtn.classList.toggle('active', mode === 'desktop');
  if (mBtn) mBtn.classList.toggle('active', mode === 'mobile');
}

async function fetchPlayerListings(container, queries, mode) {
  const ladder = Array.isArray(queries) ? queries : [queries];
  const query = ladder[0];
  const body = container.querySelector('.cl-listings-body');
  body.innerHTML = '<div class="cl-listings-loading"><div class="spinner"></div><span>Searching eBay...</span></div>';

  // For Sale uses infinite scroll; Sold keeps a single fetch with stats.
  if (mode === 'forsale') {
    body._playerState = {
      query, mode,
      offset: 0, pageSize: 40,
      loading: false, hasMore: true,
      totalShown: 0, allPrices: [],
      statsEl: null, grid: null, sentinel: null, observer: null,
      isSimilar: false,
      ladder: ladder.slice(1), fellBackTo: null,
    };
    await loadPlayerPage(body);
    return;
  }

  try {
    // Step down the ladder until a search finds sales.
    let data = null, usedQuery = query;
    for (let i = 0; i < ladder.length; i++) {
      const params = new URLSearchParams({ q: ladder[i], mode, limit: '50' });
      const response = await fetch(`/api/search?${params}`);
      const d = await response.json();
      if (!response.ok) throw new Error(d.error || `Server error ${response.status}`);
      data = d; usedQuery = ladder[i];
      if ((d.results || []).length || d.rateLimited || d.soldUnavailable) break;
    }
    const fellBack = usedQuery !== query;

    const results = data.results || [];
    const serial = data.serial || null;
    const similarResults = data.similarResults || [];
    const searchType = data.searchType || 'exact';
    const approximateValue = data.approximateValue || null;

    if (results.length === 0) {
      let emptyHtml = `<div class="cl-listings-empty">No sold listings found${serial ? ` numbered /${serial}` : ''}.</div>`;
      if (similarResults.length > 0) {
        emptyHtml += `<div class="cl-similar-section">`;
        emptyHtml += `<div class="cl-similar-header">Similar Numbered Cards${serial ? ` (other than /${serial})` : ''}</div>`;
        emptyHtml += `<div class="cl-listings-grid">`;
        similarResults.slice(0, 8).forEach(item => { emptyHtml += buildClListingCard(item, mode, { showPrintRun: true }); });
        emptyHtml += '</div></div>';
      }
      body.innerHTML = emptyHtml;
      return;
    }

    const prices = results.map(r => parseFloat(r.price)).filter(p => !isNaN(p));
    const avg = prices.length ? (prices.reduce((a, b) => a + b, 0) / prices.length) : 0;
    const low = prices.length ? Math.min(...prices) : 0;
    const high = prices.length ? Math.max(...prices) : 0;
    const mockBadge = data.mock ? '<span class="mock-badge" style="font-size:0.65rem;">DEMO</span>' : '';
    const reasoning = generateListingReasoning(results, true, serial);

    let html = '';
    if (fellBack) {
      html += `<div class="cl-broadened-notice"><span class="cl-broadened-icon">&#128270;</span> No sales of this exact card found. Showing sales for <strong>${escHtml(usedQuery)}</strong>.</div>`;
    } else if (searchType === 'broadened') {
      html += `<div class="cl-broadened-notice"><span class="cl-broadened-icon">&#128270;</span> No exact match found. Showing similar items`;
      if (approximateValue) {
        html += ` &mdash; estimated value <strong>~$${approximateValue.medianPrice.toFixed(2)}</strong>`;
        html += ` <span class="cl-broadened-detail">(based on ${approximateValue.sampleSize} ${approximateValue.sampleSize === 1 ? 'sale' : 'sales'} of ${escHtml(approximateValue.basedOn)})</span>`;
      }
      html += `</div>`;
    } else if (searchType === 'relaxed' && data.relaxedNote) {
      html += `<div class="cl-broadened-notice"><span class="cl-broadened-icon">&#128270;</span> No listing matched every keyword. ${escHtml(data.relaxedNote)}.</div>`;
    }
    html += `<div class="cl-listings-stats">
        <span>${results.length} sold${searchType === 'broadened' ? ' (similar)' : ''} ${mockBadge}</span>
        <span>Avg: $${avg.toFixed(2)}</span>
        <span>Low: $${low.toFixed(2)}</span>
        <span>High: $${high.toFixed(2)}</span>
      </div>`;
    if (reasoning) html += `<div class="cl-reasoning">${escHtml(reasoning)}</div>`;
    html += '<div class="cl-listings-grid">';
    results.forEach(item => { html += buildClListingCard(item, mode); });
    html += '</div>';
    if (serial && similarResults.length > 0) {
      html += `<div class="cl-similar-section">`;
      html += `<div class="cl-similar-header">Other Numbered Cards</div>`;
      html += `<div class="cl-listings-grid">`;
      similarResults.slice(0, 6).forEach(item => { html += buildClListingCard(item, mode, { showPrintRun: true }); });
      html += '</div></div>';
    }
    body.innerHTML = html;
  } catch (err) {
    body.innerHTML = `<div class="cl-listings-empty">Error: ${escHtml(err.message)}</div>`;
  }
}

async function loadPlayerPage(body) {
  const s = body._playerState;
  if (!s || s.loading || !s.hasMore) return;
  s.loading = true;
  if (s.loadMoreBtn) {
    s.loadMoreBtn.disabled = true;
    s.loadMoreBtn.textContent = 'Loading…';
  }
  try {
    const params = new URLSearchParams({ q: s.query, mode: 'forsale', limit: String(s.pageSize), offset: String(s.offset) });
    const response = await fetch(`/api/search?${params}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Server error ${response.status}`);

    const raw = data.results || [];
    // Nothing for this search on the first page: try the next, simpler one.
    if (s.offset === 0 && !raw.length && s.ladder && s.ladder.length && !data.rateLimited) {
      s.query = s.ladder.shift();
      s.fellBackTo = s.query;
      s.isSimilar = true;
      s.loading = false;
      return await loadPlayerPage(body);
    }
    if (s.offset === 0 && data.searchType === 'broadened') s.isSimilar = true;
    s.offset += s.pageSize;
    if (raw.length < s.pageSize) s.hasMore = false;
    renderPlayerPage(body, raw, data);
  } catch (err) {
    if (s.totalShown === 0) {
      body.innerHTML = `<div class="cl-listings-empty">Error: ${escHtml(err.message)}</div>`;
    }
  } finally {
    s.loading = false;
    if (s.loadMoreBtn && s.hasMore) {
      s.loadMoreBtn.disabled = false;
      s.loadMoreBtn.textContent = 'Load 40 more listings';
    }
  }
}

function renderPlayerPage(body, items, data) {
  const s = body._playerState;
  if (!s.grid) {
    if (items.length === 0) {
      body.innerHTML = '<div class="cl-listings-empty">No For Sale listings found.</div>';
      return;
    }
    let header = '';
    if (s.fellBackTo) {
      header = `<div class="cl-broadened-notice"><span class="cl-broadened-icon">&#128270;</span> No listings of this exact card right now. Showing listings for <strong>${escHtml(s.fellBackTo)}</strong>.</div>`;
    } else if (s.isSimilar) {
      header = `<div class="cl-broadened-notice"><span class="cl-broadened-icon">&#128270;</span> No exact match found. Showing similar listings.</div>`;
    }
    body.innerHTML = `${header}<div class="cl-listings-stats" data-stats></div><div class="cl-listings-grid"></div><div class="cl-load-more-wrap"></div>`;
    s.statsEl = body.querySelector('[data-stats]');
    s.grid = body.querySelector('.cl-listings-grid');
    s.loadMoreWrap = body.querySelector('.cl-load-more-wrap');
    s.loadMoreBtn = document.createElement('button');
    s.loadMoreBtn.type = 'button';
    s.loadMoreBtn.className = 'cl-load-more-btn';
    s.loadMoreBtn.textContent = 'Load 40 more listings';
    s.loadMoreBtn.addEventListener('click', () => loadPlayerPage(body));
    s.loadMoreWrap.appendChild(s.loadMoreBtn);
  }
  if (items.length > 0) {
    s.grid.insertAdjacentHTML('beforeend', items.map(item => buildClListingCard(item, 'forsale')).join(''));
    s.totalShown += items.length;
    items.forEach(it => {
      const p = parseFloat(it.price);
      if (!isNaN(p)) s.allPrices.push(p);
    });
    updatePlayerStats(s);
  }
  if (!s.hasMore) {
    if (s.totalShown > 0) {
      s.loadMoreWrap.innerHTML = '<span class="cl-listings-end">— end of listings —</span>';
    } else {
      body.innerHTML = '<div class="cl-listings-empty">No For Sale listings found.</div>';
    }
  }
}

function updatePlayerStats(s) {
  if (!s.statsEl) return;
  const prices = s.allPrices;
  if (prices.length === 0) { s.statsEl.innerHTML = ''; return; }
  const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  s.statsEl.innerHTML = `
    <span>${s.totalShown} listings${s.isSimilar ? ' (similar)' : ''}</span>
    <span>Avg: $${avg.toFixed(2)}</span>
    <span>Low: $${low.toFixed(2)}</span>
    <span>High: $${high.toFixed(2)}</span>`;
}

// ---- Feedback / Report Bug ----
function openFeedbackModal(type) {
  const modal = document.getElementById('feedback-modal');
  const title = document.getElementById('feedback-modal-title');
  const typeInput = document.getElementById('feedback-type');
  const msgEl = document.getElementById('feedback-message');
  const statusEl = document.getElementById('feedback-status');

  typeInput.value = type;
  title.textContent = type === 'bug' ? 'Report a Bug' : 'Send Feedback';
  msgEl.placeholder = type === 'bug'
    ? 'Describe the bug: what happened, what you expected, and steps to reproduce...'
    : 'Tell us what you think, suggest features, or share your experience...';
  statusEl.classList.add('hidden');
  modal.classList.remove('hidden');
}

function closeFeedbackModal() {
  document.getElementById('feedback-modal').classList.add('hidden');
  document.getElementById('feedback-form').reset();
  document.getElementById('feedback-status').classList.add('hidden');
}

async function submitFeedback(e) {
  e.preventDefault();
  const type = document.getElementById('feedback-type').value;
  const email = document.getElementById('feedback-email').value.trim();
  const message = document.getElementById('feedback-message').value.trim();
  const statusEl = document.getElementById('feedback-status');

  if (!message) return;

  try {
    const resp = await fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, email, message, timestamp: new Date().toISOString(), userAgent: navigator.userAgent }),
    });

    if (resp.ok) {
      statusEl.textContent = 'Thank you! Your ' + (type === 'bug' ? 'bug report' : 'feedback') + ' has been sent.';
      statusEl.className = 'feedback-status success';
      statusEl.classList.remove('hidden');
      setTimeout(closeFeedbackModal, 2000);
    } else {
      throw new Error('Server error');
    }
  } catch (err) {
    statusEl.textContent = 'Failed to send. Please try again.';
    statusEl.className = 'feedback-status error';
    statusEl.classList.remove('hidden');
  }
}

// ---- Beta survey ----
// Seven questions, about two minutes. Opened from the footer any time, from a
// ?survey=<source> link (the weekly email, the announcement), and offered by a
// banner: after the third search counted across visits, or 30 seconds into a
// return visit. A "no" is asked once more 30 days later, then never again;
// an answer is never asked again.
const SURVEY_KEY = 'chBetaSurvey';          // '' | 'dismissed' | 'dismissed2' | 'done'
const SURVEY_META_KEY = 'chBetaSurveyMeta'; // { searches, visits, lastSeen, dismissedAt }
const SURVEY_AFTER_SEARCHES = 3;
const SURVEY_RETURN_DELAY_MS = 30 * 1000;
const SURVEY_REASK_MS = 30 * 24 * 60 * 60 * 1000;
const SURVEY_VISIT_GAP_MS = 30 * 60 * 1000; // a load this long after the last one is a new visit
let _surveySearches = 0;
let _surveySource = 'footer';
let _surveyOffered = false;                  // the banner shows at most once per page load

function _surveyState() {
  try { return localStorage.getItem(SURVEY_KEY) || ''; } catch (_) { return 'done'; }
}
function _setSurveyState(v) {
  try { localStorage.setItem(SURVEY_KEY, v); } catch (_) {}
}
function _surveyMeta() {
  try { return JSON.parse(localStorage.getItem(SURVEY_META_KEY) || '{}') || {}; } catch (_) { return {}; }
}
function _saveSurveyMeta(m) {
  try { localStorage.setItem(SURVEY_META_KEY, JSON.stringify(m)); } catch (_) {}
}

// Whether the banner may ask now. Pure, so the test reads the rule directly.
// A "no" saved before dismissals were dated counts from the first time it is
// seen here.
function _surveyMayAsk(state, meta, now) {
  if (state === 'done' || state === 'dismissed2') return false;
  if (state === 'dismissed') return !!meta.dismissedAt && now - meta.dismissedAt >= SURVEY_REASK_MS;
  return true;
}

function _surveyOffer(source) {
  if (_surveyOffered) return;
  const m = _surveyMeta();
  const state = _surveyState();
  if (state === 'dismissed' && !m.dismissedAt) { m.dismissedAt = Date.now(); _saveSurveyMeta(m); }
  if (!_surveyMayAsk(state, m, Date.now())) return;
  if (!_hasSearched() || _askOnScreen()) return;
  // The announcement at the top is already asking; one ask on screen is enough.
  const top = document.getElementById('site-banner');
  if (BANNER.survey && top && !top.classList.contains('hidden')) return;
  const b = document.getElementById('survey-banner');
  if (!b) return;
  const text = b.querySelector('.survey-banner-text');
  if (text) text.innerHTML = source === 'return'
    ? '<strong>Welcome back!</strong> The Card Huddle is in beta. Tell us what to build next: a 2-minute survey.'
    : '<strong>The Card Huddle is in beta.</strong> Help shape it: a 2-minute survey.';
  b.dataset.source = source;
  b.classList.remove('hidden');
  _surveyOffered = true;
  if (typeof gtag === 'function') { try { gtag('event', 'survey_offer', { source }); } catch (_) {} }
}

// A "no": the first one waits 30 days before asking again, the second is final.
function _surveyDeclined() {
  const state = _surveyState();
  if (state === '') {
    _setSurveyState('dismissed');
    const m = _surveyMeta(); m.dismissedAt = Date.now(); _saveSurveyMeta(m);
  } else if (state === 'dismissed') {
    _setSurveyState('dismissed2');
  }
}

// Called for every search the person runs. The count is kept across visits,
// so someone who looks up a card or two each time is still asked.
function _surveyNoteSearch() {
  if (!_hasSearched()) {
    try { localStorage.setItem('chSearched', '1'); } catch (_) { /* private mode */ }
    const f = document.getElementById('digest-form');
    if (f && f.dataset.enabled === '1') f.classList.remove('hidden');
    setTimeout(() => { if (!_askOnScreen()) maybeAskSports(); }, 4000);
  }
  _surveySearches++;
  const m = _surveyMeta();
  m.searches = (m.searches || 0) + 1;
  _saveSurveyMeta(m);
  if (m.searches >= SURVEY_AFTER_SEARCHES) _surveyOffer('banner');
}

// On load: count the visit, open the survey for a ?survey= link, and on a
// return visit offer it once they have been here half a minute.
function initSurvey() {
  const now = Date.now();
  const m = _surveyMeta();
  if (!m.lastSeen || now - m.lastSeen > SURVEY_VISIT_GAP_MS) m.visits = (m.visits || 0) + 1;
  m.lastSeen = now;
  _saveSurveyMeta(m);
  let linked = '';
  try {
    const url = new URL(location.href);
    linked = url.searchParams.get('survey') || '';
    if (linked) {
      url.searchParams.delete('survey');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    }
  } catch (_) {}
  if (linked) {
    if (_surveyState() !== 'done') openSurvey(linked.slice(0, 20));
    return;
  }
  if (m.visits >= 2) {
    setTimeout(() => { if (document.visibilityState !== 'hidden') _surveyOffer('return'); }, SURVEY_RETURN_DELAY_MS);
  }
}

function dismissSurveyBanner() {
  const b = document.getElementById('survey-banner');
  if (b) b.classList.add('hidden');
  _surveyDeclined();
}

function openSurvey(source) {
  _surveySource = source || 'footer';
  const b = document.getElementById('survey-banner');
  if (b) b.classList.add('hidden');
  const st = document.getElementById('survey-status');
  if (st) st.classList.add('hidden');
  document.getElementById('survey-modal').classList.remove('hidden');
  if (typeof gtag === 'function') { try { gtag('event', 'survey_open', { source: _surveySource }); } catch (_) {} }
}

function closeSurvey() {
  document.getElementById('survey-modal').classList.add('hidden');
  // Closing one we offered, without answering, counts as a no. Opening it from
  // the footer is the person's own idea, so closing that one asks nothing.
  if (_surveySource !== 'footer' && _surveyState() !== 'done') _surveyDeclined();
}

// The form's answers as the server expects them.
function _surveyAnswers(form) {
  const pick = (name) => { const el = form.querySelector(`input[name="${name}"]:checked`); return el ? el.value : ''; };
  return {
    rating: pick('rating'),
    nps: pick('nps'),
    found: pick('found'),
    uses: [...form.querySelectorAll('input[name="uses"]:checked')].map(el => el.value),
    improve: document.getElementById('survey-improve').value.trim(),
    broken: document.getElementById('survey-broken').value.trim(),
    email: document.getElementById('survey-email').value.trim(),
    website: document.getElementById('survey-website').value,
    page: location.pathname + location.search,
    searches: _surveyMeta().searches || _surveySearches,
    source: _surveySource,
  };
}

async function submitSurvey(e) {
  e.preventDefault();
  const form = document.getElementById('survey-form');
  const st = document.getElementById('survey-status');
  const btn = document.getElementById('survey-submit');
  const show = (msg, ok) => { st.textContent = msg; st.className = 'feedback-status ' + (ok ? 'success' : 'error'); };
  const answers = _surveyAnswers(form);
  if (!answers.rating) { show('Please pick a rating from 1 to 5 (question 1).', false); return; }
  btn.disabled = true;
  try {
    const resp = await fetch('/api/survey', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(answers),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || 'Could not send. Please try again.');
    _setSurveyState('done');
    if (typeof gtag === 'function') { try { gtag('event', 'survey_submit', { rating: Number(answers.rating) }); } catch (_) {} }
    show('Thank you! Your answers help shape the site.', true);
    setTimeout(() => { form.reset(); closeSurvey(); }, 1800);
  } catch (err) {
    show(err.message || 'Could not send. Please try again.', false);
  } finally {
    btn.disabled = false;
  }
}

// ---- Rainbow Grid View ----
// State for the currently-open rainbow grid. _rainbowState.target is the
// {si, ci} of the card whose parallels are being shown. The grid renders
// every parallel as a card-shaped tile; single tap toggles owned, double
// tap (desktop) / long press (touch) opens recent sales for that parallel.
let _rainbowState = { target: null };

function openRainbowGridForCard(si, ci) {
  _rainbowState.target = { si, ci };
  switchCompletionSubtab('rainbow');
}

function closeRainbowView() {
  _rainbowState.target = null;
  switchCompletionSubtab('set');
}

// Order: non-numbered parallels first (preserving the data's order),
// then numbered parallels by print run descending (/199 -> /1).
function sortVariantsForRainbow(variants) {
  const nonNumbered = [];
  const numbered = [];
  variants.forEach((v, originalIdx) => {
    const pr = parseInt(v.printRun, 10);
    if (Number.isFinite(pr) && pr > 0) numbered.push({ v, vi: originalIdx, pr });
    else nonNumbered.push({ v, vi: originalIdx });
  });
  numbered.sort((a, b) => b.pr - a.pr);
  return [...nonNumbered, ...numbered];
}

function renderRainbowView() {
  const empty = document.getElementById('rainbow-empty');
  const view = document.getElementById('rainbow-view');
  if (!empty || !view) return;
  if (!completionData || !_rainbowState.target) {
    empty.classList.remove('hidden');
    view.classList.add('hidden');
    return;
  }
  const { si, ci } = _rainbowState.target;
  const set = completionData.sets[si];
  const card = set && set.cards && set.cards[ci];
  if (!set || !card) {
    empty.classList.remove('hidden');
    view.classList.add('hidden');
    return;
  }
  empty.classList.add('hidden');
  view.classList.remove('hidden');

  const allVariants = buildVariants(set, { printRun: card.printRun || '' });
  const ordered = sortVariantsForRainbow(allVariants);
  const productKey = completionData.id || completionData.name;
  const state = getCompletionState();
  const owned = state[productKey] || {};
  const setKey = `s${si}`;

  const ownedCount = ordered.reduce((n, { vi }) => n + (owned[`${setKey}_c${ci}_v${vi}`] ? 1 : 0), 0);
  document.getElementById('rainbow-card-player').textContent = card.player || 'Unknown';
  const cardNum = card.number ? `#${card.number}` : '';
  document.getElementById('rainbow-card-meta').textContent = [completionData.name, set.name, cardNum].filter(Boolean).join(' · ');
  document.getElementById('rainbow-progress-text').textContent = `${ownedCount} / ${ordered.length} owned`;

  const tilesHtml = ordered.map(({ v, vi }) => {
    const key = `${setKey}_c${ci}_v${vi}`;
    const isOwned = !!owned[key];
    const prDisplay = v.printRun ? ` /${escHtml(String(v.printRun))}` : '';
    const variantName = (v.name || '').replace(/'/g, "\\'");
    const printRun = v.printRun ? String(v.printRun) : '';
    return `<div class="rainbow-tile ${isOwned ? 'owned' : ''}" data-variant-idx="${vi}" data-variant-name="${escHtml(variantName)}" data-variant-pr="${escHtml(printRun)}" data-key="${escHtml(key)}" data-pname="${escHtml(String(v.name || '').toLowerCase())}">
      <div class="rainbow-tile-img-wrap" aria-hidden="true">
        <div class="rainbow-tile-img-placeholder"></div>
      </div>
      <div class="rainbow-check-badge" aria-hidden="true">&#10003;</div>
      <div class="rainbow-tile-name">${escHtml(v.name)}${prDisplay}</div>
      <div class="rainbow-tile-price"></div>
    </div>`;
  }).join('');

  const grid = document.getElementById('rainbow-grid');
  grid.innerHTML = tilesHtml;
  document.getElementById('rainbow-listings-slot').innerHTML = '';

  grid.querySelectorAll('.rainbow-tile').forEach(tile => attachRainbowTileHandlers(tile, productKey, si, ci, card, set));
  loadRainbowTileImages(grid, productKey, si, ci, card, set);
  if (card.player) loadRainbowPrices(productKey, card.player, [{ root: grid, set, card }]);
}

function attachRainbowTileHandlers(tile, productKey, si, ci, card, set) {
  const vi = parseInt(tile.dataset.variantIdx, 10);
  const variantName = tile.dataset.variantName || '';
  const printRun = tile.dataset.variantPr || '';
  const key = tile.dataset.key;
  const setKey = `s${si}`;

  // Toggle helper — keeps localStorage + UI in sync. Returns the new state.
  const toggleOwned = (next) => {
    const state = getCompletionState();
    if (!state[productKey]) state[productKey] = {};
    const desired = (typeof next === 'boolean') ? next : !state[productKey][key];
    if (desired) state[productKey][key] = true;
    else delete state[productKey][key];
    saveCompletionState(state);
    tile.classList.toggle('owned', desired);
    refreshRainbowProgress(tile, productKey, si, ci, set);
    return desired;
  };

  // Long-press handling for touch. We start a 500ms timer on pointerdown;
  // if it fires before pointerup, the upcoming click is interpreted as a
  // "show recent sales" gesture rather than a toggle.
  let longPressTimer = null;
  let longPressFired = false;
  let pointerStart = null;

  tile.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    longPressFired = false;
    pointerStart = { x: e.clientX, y: e.clientY };
    longPressTimer = setTimeout(() => {
      longPressFired = true;
      longPressTimer = null;
      if (navigator.vibrate) try { navigator.vibrate(15); } catch {}
    }, 500);
  });
  const cancelLongPress = () => {
    if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
  };
  tile.addEventListener('pointerup', cancelLongPress);
  tile.addEventListener('pointercancel', () => { cancelLongPress(); longPressFired = false; });
  tile.addEventListener('pointermove', (e) => {
    if (!pointerStart) return;
    const dx = e.clientX - pointerStart.x, dy = e.clientY - pointerStart.y;
    if (dx * dx + dy * dy > 100) cancelLongPress();
  });

  // Double-click detection for desktop: we toggle on each click immediately,
  // and on dblclick we DON'T undo (the two clicks already netted to no
  // change). We just open the listings drawer.
  let clickTimer = null;
  let suppressNextClick = false;
  tile.addEventListener('click', (e) => {
    e.preventDefault();
    if (suppressNextClick) { suppressNextClick = false; return; }
    if (longPressFired) {
      longPressFired = false;
      openRainbowListings(tile, card, set, variantName, printRun);
      return;
    }
    toggleOwned();
  });
  tile.addEventListener('dblclick', (e) => {
    e.preventDefault();
    openRainbowListings(tile, card, set, variantName, printRun);
  });
}

function refreshRainbowProgress(tile, productKey, si, ci, set) {
  const state = getCompletionState();
  const owned = state[productKey] || {};
  const card = set.cards[ci];
  const variants = buildVariants(set, { printRun: card.printRun || '' });
  const setKey = `s${si}`;
  const ownedCount = variants.reduce((n, _, vi) => n + (owned[`${setKey}_c${ci}_v${vi}`] ? 1 : 0), 0);
  // Update the progress text scoped to this card's section so multiple
  // rainbows on the page each track their own count.
  const section = tile && tile.closest ? tile.closest('.rainbow-card-section') : null;
  const el = (section && section.querySelector('.rainbow-progress-text'))
    || document.getElementById('rainbow-progress-text');
  if (el) el.textContent = `${ownedCount} / ${variants.length} owned`;
}

function openRainbowListings(tile, card, set, variantName, printRun) {
  // Each card section has its own listings slot; fall back to the legacy
  // global slot id if we're not inside a section.
  const section = tile && tile.closest ? tile.closest('.rainbow-card-section') : null;
  const slot = (section && section.querySelector('.rainbow-listings-slot'))
    || document.getElementById('rainbow-listings-slot');
  if (!slot) return;
  (section || document).querySelectorAll('.rainbow-tile.active').forEach(t => t.classList.remove('active'));

  // Clicking the same tile twice closes the drawer.
  if (slot.dataset.openKey === tile.dataset.key) {
    slot.innerHTML = '';
    slot.dataset.openKey = '';
    return;
  }
  slot.dataset.openKey = tile.dataset.key;
  tile.classList.add('active');

  const product = completionData;
  const player = card.player || '';
  const year = product.year || '';
  const brand = product.brand || '';
  const setName = set.name || '';
  const category = set.category || '';
  const baseQuery = buildChecklistQuery(player, year, brand, setName, category, printRun);

  const variantLabel = variantName + (printRun ? ' /' + printRun : '');
  slot.innerHTML = `
    <div class="cl-listings-panel rainbow-listings-panel">
      <div class="cl-listings-header">
        <div class="cl-listings-tabs">
          <button class="cl-listings-tab active" data-lmode="forsale">For Sale</button>
          <button class="cl-listings-tab" data-lmode="sold">Sold</button>
        </div>
        <span class="cl-listings-title">${escHtml(variantLabel)}</span>
        <button class="cl-listings-close" title="Close">&times;</button>
      </div>
      <div class="cl-listings-body">
        <div class="cl-listings-loading"><div class="spinner"></div><span>Searching eBay...</span></div>
      </div>
    </div>`;

  const tabs = slot.querySelectorAll('.cl-listings-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const mode = tab.dataset.lmode;
      const body = slot.querySelector('.cl-listings-body');
      body.innerHTML = '<div class="cl-listings-loading"><div class="spinner"></div><span>Searching eBay...</span></div>';
      if (mode === 'sold') {
        fetchRainbowSoldListings(body, baseQuery, variantName, printRun, _rbFilterOpts(set, card));
      } else {
        const q = variantName ? `${baseQuery} ${_rbQueryName(variantName)}` : baseQuery;
        fetchVariantListings(body, q, variantName, printRun, { ..._rbFilterOpts(set, card), clientFilter: true });
      }
    });
  });

  slot.querySelector('.cl-listings-close').addEventListener('click', () => {
    slot.innerHTML = '';
    slot.dataset.openKey = '';
    tile.classList.remove('active');
  });

  const q = variantName ? `${baseQuery} ${_rbQueryName(variantName)}` : baseQuery;
  fetchVariantListings(slot.querySelector('.cl-listings-body'), q, variantName, printRun, { ..._rbFilterOpts(set, card), clientFilter: true });

  slot.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function fetchRainbowSoldListings(container, baseQuery, variantName, printRun, fopts) {
  const q = variantName ? `${baseQuery} ${_rbQueryName(variantName)}` : baseQuery;
  try {
    const res = await fetch(`/api/search?${new URLSearchParams({ q, mode: 'sold', limit: '40' })}`);
    const data = await safeJson(res);
    const raw = data.results || [];
    let items = variantName ? filterStrictVariant(raw, variantName, printRun, fopts) : raw;
    if (variantName && !items.length && printRun) items = filterStrictVariant(raw, variantName, printRun, { ...fopts, relaxPrintRun: true });
    if (items.length === 0 && raw.length > 0) items = raw;
    if (items.length === 0) {
      container.innerHTML = '<div class="cl-listings-empty">No sold listings found for this parallel.</div>';
      return;
    }
    container.innerHTML = `<div class="cl-listings-grid">${items.map(listingCardHtml).join('')}</div>`;
  } catch (err) {
    container.innerHTML = `<div class="cl-listings-empty">Error: ${escHtml(err.message)}</div>`;
  }
}

// For each tile, fetch the cheapest live listing for that parallel and use
// its thumbnail as the tile image — but ONLY if the listing title actually
// contains the parallel name (case-insensitive). This stops eBay's
// fuzzy-match from putting a Genesis card on the Blue Reactive tile.
async function loadRainbowTileImages(grid, productKey, si, ci, card, set) {
  const tiles = Array.from(grid.querySelectorAll('.rainbow-tile'));
  const player = card.player || '';
  const year = completionData.year || '';
  const brand = completionData.brand || '';
  const setName = set.name || '';
  const category = set.category || '';

  const CONCURRENCY = 3;
  let idx = 0;
  async function worker() {
    while (idx < tiles.length) {
      const myIdx = idx++;
      const tile = tiles[myIdx];
      const variantName = tile.dataset.variantName || '';
      const printRun = tile.dataset.variantPr || '';
      const baseQuery = buildChecklistQuery(player, year, brand, setName, category, printRun);
      const q = variantName ? `${baseQuery} ${_rbQueryName(variantName)}` : baseQuery;
      try {
        // 40, not 12: the right parallel is often not in eBay's first dozen.
        const res = await fetch(`/api/search?${new URLSearchParams({ q, mode: 'forsale', limit: '40', filter: 'client' })}`);
        const data = await safeJson(res);
        const raw = data.results || [];
        const fopts = _rbFilterOpts(set, card);
        // A print run in the title is welcome, not required: many sellers
        // leave "/25" out. A title naming a different one is still refused.
        let strict = filterStrictVariant(raw, variantName, printRun, fopts);
        if (!strict.length && printRun) strict = filterStrictVariant(raw, variantName, printRun, { ...fopts, relaxPrintRun: true });
        const verified = _rbNumberFirst(strict
          .filter(r => parseFloat(r.price) > 0 && r.imageUrl)
          .sort((a, b) => parseFloat(a.price) - parseFloat(b.price)), card.number);
        if (verified.length > 0) {
          applyTileImage(tile, verified[0].imageUrl);
        } else {
          tile.classList.add('no-image');
        }
      } catch (_) {
        tile.classList.add('no-image');
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

// A parallel's name as a search says it: "Blue Prizms" is searched as "Blue
// Prizm" and "Red, White, and Blue" without its commas and "and", the way
// sellers write them. The filter decides what matches; this only widens what
// eBay sends back to filter.
// What the rainbow's filter is told about the card it is matching.
function _rbFilterOpts(set, card) {
  const product = (typeof completionData !== 'undefined' && completionData) || {};
  return {
    year: product.year ? String(product.year) : '',
    number: (card && card.number) || '',
    category: (set && set.category) || '',
    setName: (set && set.name) || '',
    product: [product.name, product.brand].filter(Boolean).join(' '),
    otherSets: (product.sets || []).filter(x => x !== set).map(x => x.name),
  };
}
// A listing that names the card's number is the card; one that does not may
// be another card of the player in the same parallel. Those come first.
function _rbNumbered(items, number) {
  const n = String(number || '').toLowerCase().replace(/^#/, '');
  if (!n) return [];
  const re = new RegExp('(#\\s*|\\bno\\.?\\s*)' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![0-9a-z])', 'i');
  return items.filter(r => re.test(r.title || ''));
}
function _rbNumberFirst(items, number) {
  const yes = _rbNumbered(items, number);
  return yes.length ? [...yes, ...items.filter(r => !yes.includes(r))] : items;
}

function _rbQueryName(variantName) {
  return String(variantName || '').replace(/[,&]/g, ' ').replace(/\band\b/gi, ' ')
    .replace(/\b(Prizms|Refractors)\b/g, (w) => w.slice(0, -1)).replace(/\s+/g, ' ').trim();
}

function titleContainsParallel(title, variantName) {
  if (!title || !variantName) return false;
  const t = String(title).toLowerCase();
  const v = String(variantName).toLowerCase().trim();
  if (!v || v === 'base') return true;
  // Strip the set name suffix from parallel names ("Camo Pink Mosaic" -> "Camo Pink")
  // so we look for the distinguishing token rather than the redundant set word.
  return t.includes(v);
}

function applyTileImage(tile, imageUrl) {
  const wrap = tile.querySelector('.rainbow-tile-img-wrap');
  if (!wrap) return;
  wrap.innerHTML = `<img class="rainbow-tile-img" src="${escHtml(imageUrl)}" alt="" loading="lazy" />`;
  tile.classList.add('has-image');
}

// ===== Standalone Rainbow tab =====
// Its own top-level tab: pick a product, then a player, and we render one
// rainbow block per card that player has in the product — the corresponding
// (base) card image alongside a grid of every parallel. Reuses the loaded
// product (the shared `completionData`) plus the same tile/listing/pricing
// helpers the old in-checklist rainbow used.
// The sport whose products the list holds: the sport picked on the page (the
// same pick as Checklists and Market). null until the list first loads.
var _rainbowListSport = null;

function initRainbowPage() {
  setupCombobox(document.getElementById('rb-combo-product'));
  setupCombobox(document.getElementById('rb-combo-player'));
  loadRainbowProducts();
}

async function loadRainbowProducts() {
  const select = document.getElementById('rainbow-product-select');
  const sport = activeSport();
  if (!select || _rainbowListSport === sport) return;
  _rainbowListSport = sport;
  try {
    const data = await fetchSportChecklists(sport);
    if (_rainbowListSport !== sport) return;   // the pick changed while it loaded
    select.innerHTML = '<option value="">Select a product...</option>';
    // Same as the completion picker: nothing to pick inside an unreleased product.
    data.products.filter(p => !_isUnreleased(p)).forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      // name already contains the year (e.g. "2025 Bowman Football", "2023-24 Panini Prizm Basketball")
      opt.textContent = p.name;
      select.appendChild(opt);
    });
    syncComboboxFromSelect(document.getElementById('rb-combo-product'));
  } catch (err) { _rainbowListSport = null; console.error('Failed to load products for rainbow:', err); }
}

// A new sport: clear the product, player and rainbow, and list that sport.
function resetRainbowForSport() {
  const select = document.getElementById('rainbow-product-select');
  if (select) select.value = '';
  loadRainbowProduct();
  _rainbowListSport = null;
  if (rainbowPage && !rainbowPage.classList.contains('hidden')) loadRainbowProducts();
}

async function loadRainbowProduct() {
  const productId = document.getElementById('rainbow-product-select').value;
  const playerSelect = document.getElementById('rainbow-player-select');
  const cardsEl = document.getElementById('rainbow-page-cards');
  const empty = document.getElementById('rainbow-page-empty');
  cardsEl.innerHTML = '';
  playerSelect.innerHTML = '<option value="">Select a player...</option>';
  if (!productId) {
    completionData = null;
    syncComboboxFromSelect(document.getElementById('rb-combo-player'));
    empty.classList.remove('hidden');
    empty.innerHTML = '<p>Pick a <strong>product</strong>, then a <strong>player</strong> to see their rainbow.</p>';
    return;
  }
  empty.classList.remove('hidden');
  empty.innerHTML = '<p>Loading product…</p>';
  try {
    completionData = await fetchChecklistProduct(productId);
    populateRainbowPlayerSelect();
    empty.innerHTML = '<p>Now pick a <strong>player</strong> to see their rainbow.</p>';
  } catch (err) {
    empty.innerHTML = '<p>Error loading product.</p>';
  }
}

function populateRainbowPlayerSelect() {
  const select = document.getElementById('rainbow-player-select');
  select.innerHTML = '<option value="">Select a player...</option>';
  if (!completionData) return;
  const players = new Set();
  (completionData.sets || []).forEach(set => {
    (set.cards || []).forEach(c => { if (c.player) players.add(c.player); });
  });
  [...players].sort().forEach(p => {
    const opt = document.createElement('option');
    opt.value = p;
    opt.textContent = p;
    select.appendChild(opt);
  });
  syncComboboxFromSelect(document.getElementById('rb-combo-player'));
}

function loadRainbowPlayer() {
  const player = document.getElementById('rainbow-player-select').value;
  const cardsEl = document.getElementById('rainbow-page-cards');
  const empty = document.getElementById('rainbow-page-empty');
  cardsEl.innerHTML = '';
  if (!player || !completionData) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');
  renderRainbowPlayerCards(player);
}

function renderRainbowPlayerCards(player) {
  const cardsEl = document.getElementById('rainbow-page-cards');
  if (!completionData) return;
  const productKey = completionData.id || completionData.name;
  const state = getCompletionState();
  const owned = state[productKey] || {};
  const year = completionData.year || '';
  const brand = completionData.brand || '';

  // Every card this player appears on, across every set in the product.
  const matches = [];
  (completionData.sets || []).forEach((set, si) => {
    (set.cards || []).forEach((card, ci) => {
      if (card.player === player) matches.push({ set, si, card, ci });
    });
  });

  if (matches.length === 0) {
    cardsEl.innerHTML = '<div class="rainbow-empty"><p>No cards found for that player in this product.</p></div>';
    return;
  }

  cardsEl.innerHTML = matches.map(({ set, si, card, ci }) => {
    const setKey = `s${si}`;
    const allVariants = buildVariants(set, { printRun: card.printRun || '' });
    const ordered = sortVariantsForRainbow(allVariants);
    const ownedCount = ordered.reduce((n, { vi }) => n + (owned[`${setKey}_c${ci}_v${vi}`] ? 1 : 0), 0);
    const cardNumDisplay = card.number ? `#${String(card.number)}` : '';
    const meta = [completionData.name, set.name, cardNumDisplay].filter(Boolean).join(' · ');

    // onclick args follow the same escaping convention as renderCompletionSets:
    // escHtml (no quote escaping) then backslash-escape single quotes.
    const productKeyArg = escHtml(productKey).replace(/'/g, "\\'");
    const playerArg = escHtml(card.player || 'Unknown').replace(/'/g, "\\'");
    const yearArg = escHtml(String(year)).replace(/'/g, "\\'");
    const brandArg = escHtml(String(brand)).replace(/'/g, "\\'");
    const setNameArg = escHtml(String(set.name || '')).replace(/'/g, "\\'");
    const categoryArg = escHtml(String(set.category || 'base')).replace(/'/g, "\\'");
    const cardNumArg = escHtml(String(card.number || '')).replace(/'/g, "\\'");
    const cardKey = `${setKey}_c${ci}`;

    const tilesHtml = ordered.map(({ v, vi }) => {
      const key = `${setKey}_c${ci}_v${vi}`;
      const isOwned = !!owned[key];
      const prDisplay = v.printRun ? ` /${escHtml(String(v.printRun))}` : '';
      const variantName = (v.name || '').replace(/'/g, "\\'");
      const printRun = v.printRun ? String(v.printRun) : '';
      return `<div class="rainbow-tile ${isOwned ? 'owned' : ''}" data-variant-idx="${vi}" data-variant-name="${escHtml(variantName)}" data-variant-pr="${escHtml(printRun)}" data-key="${escHtml(key)}" data-pname="${escHtml(String(v.name || '').toLowerCase())}">
        <div class="rainbow-tile-img-wrap" aria-hidden="true"><div class="rainbow-tile-img-placeholder"></div></div>
        <div class="rainbow-check-badge" aria-hidden="true">&#10003;</div>
        <div class="rainbow-tile-name">${escHtml(v.name)}${prDisplay}</div>
        <div class="rainbow-tile-price"></div>
      </div>`;
    }).join('');

    const rainbowBtn = allVariants.length > 1
      ? `<button class="rainbow-cost-btn" onclick="calculateRainbowCost(this, '${productKeyArg}','${cardKey}','${playerArg}','${yearArg}','${brandArg}','${setNameArg}','${categoryArg}','${cardNumArg}', ${ci})">Rainbow $?</button>`
      : '';

    return `<div class="rainbow-card-section" data-si="${si}" data-ci="${ci}">
      <div class="rainbow-card-top">
        <div class="rainbow-base-card">
          <div class="rainbow-base-img-wrap"><div class="rainbow-tile-img-placeholder"></div></div>
        </div>
        <div class="rainbow-card-info">
          <div class="rainbow-card-player">${escHtml(card.player || 'Unknown')}</div>
          <div class="rainbow-card-meta">${escHtml(meta)}</div>
          <div class="rainbow-progress"><span class="rainbow-progress-text">${ownedCount} / ${ordered.length} owned</span></div>
          <div class="rainbow-value hidden"></div>
          <div class="completion-variants rainbow-cost-wrap">${rainbowBtn}</div>
        </div>
      </div>
      <div class="rainbow-grid">${tilesHtml}</div>
      <div class="rainbow-listings-slot"></div>
    </div>`;
  }).join('');

  // Wire tile handlers + lazy-load images for each section.
  matches.forEach(({ set, si, card, ci }) => {
    const section = cardsEl.querySelector(`.rainbow-card-section[data-si="${si}"][data-ci="${ci}"]`);
    if (!section) return;
    const grid = section.querySelector('.rainbow-grid');
    grid.querySelectorAll('.rainbow-tile').forEach(tile => attachRainbowTileHandlers(tile, productKey, si, ci, card, set));
    loadRainbowTileImages(grid, productKey, si, ci, card, set);
    const baseWrap = section.querySelector('.rainbow-base-img-wrap');
    if (baseWrap) loadRainbowBaseImage(baseWrap, card, set);
  });
  loadRainbowPrices(productKey, player, matches.map(({ set, si, card, ci }) => ({
    set, card, root: cardsEl.querySelector(`.rainbow-card-section[data-si="${si}"][data-ci="${ci}"]`),
  })));
}

// A price on every tile: what the parallel sells for raw where it has sold,
// and an estimate (marked ~) where it has not, from /api/checklist-prices.
// One request per player; a newer selection makes an older answer moot.
let _rainbowPriceToken = 0;
//   entries: [{ root, set, card }] — the element holding each card's tiles.
async function loadRainbowPrices(productKey, player, entries) {
  const token = ++_rainbowPriceToken;
  let data;
  try {
    const res = await fetch(`/api/checklist-prices?${new URLSearchParams({ product: productKey, player })}`);
    data = await safeJson(res);
  } catch (_) { return; }
  if (token !== _rainbowPriceToken || !data || !data.available) return;
  for (const { root: section, set, card } of entries) {
    const priced = (data.cards || []).find(c => c.set === set.name && String(c.number) === String(card.number));
    if (!section || !priced) continue;
    const byName = new Map((priced.parallels || []).map(p => [String(p.name).toLowerCase(), p]));
    let total = 0, count = 0;
    section.querySelectorAll('.rainbow-tile').forEach(tile => {
      const p = byName.get(tile.dataset.pname || '');
      const el = tile.querySelector('.rainbow-tile-price');
      if (!el || !p || !(p.price > 0)) return;
      const guess = !!p.estimated;
      el.textContent = `${guess ? '~' : ''}$${_caNum(p.price)}`;
      el.classList.toggle('est', guess);
      el.title = guess
        ? `Estimated value${p.low != null ? ` ($${_caNum(p.low)} – $${_caNum(p.high)})` : ''}`
        : `Recent raw price · ${p.sales} sale${p.sales === 1 ? '' : 's'}`;
      total += p.price; count++;
    });
    const valueEl = section.querySelector('.rainbow-value');
    if (valueEl && count > 1) {
      valueEl.textContent = `Rainbow value ≈ $${_caNum(total)}`;
      valueEl.classList.remove('hidden');
    }
  }
}

// Fetch a representative image for the corresponding (base) card and show it
// next to the parallel grid. Uses the cheapest live listing that has an image.
async function loadRainbowBaseImage(wrap, card, set) {
  if (!completionData) return;
  const player = card.player || '';
  const year = completionData.year || '';
  const brand = completionData.brand || '';
  const setName = set.name || '';
  const category = set.category || '';
  const q = buildChecklistQuery(player, year, brand, setName, category, card.printRun || '');
  try {
    const res = await fetch(`/api/search?${new URLSearchParams({ q, mode: 'forsale', limit: '12' })}`);
    const data = await safeJson(res);
    const raw = data.results || [];
    const verified = raw
      .filter(r => r.imageUrl && parseFloat(r.price) > 0)
      .sort((a, b) => parseFloat(a.price) - parseFloat(b.price));
    if (verified.length > 0) {
      wrap.innerHTML = `<img class="rainbow-base-img" src="${escHtml(verified[0].imageUrl)}" alt="" loading="lazy" />`;
      wrap.classList.add('has-image');
    } else {
      wrap.classList.add('no-image');
    }
  } catch (_) {
    wrap.classList.add('no-image');
  }
}

// Re-render the open rainbow after a cross-device data sync so freshly pulled
// owned-state is reflected without a manual reselect.
function refreshRainbowPageFromSync() {
  if (!rainbowPage || rainbowPage.classList.contains('hidden')) return;
  const player = document.getElementById('rainbow-player-select');
  if (player && player.value && completionData) loadRainbowPlayer();
}

// ============================================================
//   PWA: offline support & install (service worker + packs)
// ============================================================
// Registers the service worker, keeps it fresh with a safe one-time reload
// on update, drives the per-year "download for offline" packs, and shows an
// offline banner so users know live prices may be stale at a card show.

// Saved packs, keyed by year for football (as they always were, so packs
// downloaded before other sports existed still show as saved) and by
// "<sport>:<year>" for the others.
function _getOfflineYears() {
  try { return JSON.parse(localStorage.getItem('cardHuddleOfflineYears') || '{}'); }
  catch { return {}; }
}
function _opKey(sport, y) { return sport === 'football' ? String(y) : `${sport}:${y}`; }
function _setOfflineYear(key, rec) {
  const s = _getOfflineYears(); s[key] = rec;
  localStorage.setItem('cardHuddleOfflineYears', JSON.stringify(s));
}
function _delOfflineYear(key) {
  const s = _getOfflineYears(); delete s[key];
  localStorage.setItem('cardHuddleOfflineYears', JSON.stringify(s));
}

// Which sport's years the panel lists. Starts on the sport the Checklists page
// is showing; the pills above the years change it.
var _offlineSport = null;
function setOfflineSport(id) { _offlineSport = id; initOfflinePanel(); }

async function initOfflinePanel() {
  const host = document.getElementById('offline-packs');
  if (!host) return;
  if (!('serviceWorker' in navigator)) {
    host.innerHTML = '<p class="op-note">Offline mode isn’t supported in this browser.</p>';
    return;
  }
  const prefs = sportsPrefs();
  if (!_offlineSport || !prefs.enabled.includes(_offlineSport)) _offlineSport = prefs.active;
  const sport = _offlineSport;
  const dir = CHECKLIST_DIRS[sport];
  if (!host.dataset.loaded) host.innerHTML = '<p class="op-note">Loading years…</p>';
  let index;
  try { index = await (await fetch(`${dir}/index.json`)).json(); }
  catch { host.innerHTML = '<p class="op-note">Couldn’t load the checklist list. Connect once to set up offline packs.</p>'; return; }
  if (sport !== _offlineSport) return;   // the pick changed while it loaded

  const products = (index.products || []).filter(p => !p.unreleased);
  window.__offlineProducts = products;
  window.__offlineSport = sport;
  const years = [...new Set(products.map(p => p.year))].sort((a, b) => b - a);
  const saved = _getOfflineYears();
  const label = (y) => sport === 'basketball' ? `${y}-${String((y + 1) % 100).padStart(2, '0')}` : String(y);
  // The sport pick sits above the downloads, shown when there is a choice.
  const pills = prefs.enabled.length < 2 ? '' : `<div class="sport-switch op-sports" role="group" aria-label="Offline pack sport">`
    + prefs.enabled.map(id => `<button type="button" class="sport-pill${id === sport ? ' active' : ''}" aria-pressed="${id === sport}" onclick="setOfflineSport('${id}')"><span aria-hidden="true">${SPORTS[id].icon}</span> ${SPORTS[id].label}</button>`).join('')
    + `</div>`;

  host.dataset.loaded = '1';
  host.innerHTML = pills + `<p class="op-note">Download a year so its ${SPORTS[sport].label.toLowerCase()} checklists work with no signal at the show. Your collection always works offline; live prices need a connection.</p>`
    + years.map(y => {
      const count = products.filter(p => p.year === y).length;
      const rec = saved[_opKey(sport, y)];
      const status = rec ? `Saved &middot; ${rec.ok}/${count} sets` : `${count} sets`;
      return `<div class="op-row" data-year="${y}">
        <div class="op-row-main"><span class="op-year">${label(y)}${rec ? ' <span class="op-badge">OFFLINE</span>' : ''}</span><span class="op-status" id="op-status-${y}">${status}</span></div>
        <div class="op-row-actions">
          ${rec ? `<button class="op-btn op-remove" onclick="removeYearOffline(${y})">Remove</button>` : ''}
          <button class="op-btn op-dl" id="op-dl-${y}" onclick="downloadYearOffline(${y})">${rec ? 'Update' : 'Download'}</button>
        </div>
      </div>`;
    }).join('');
}

function _yearProductUrls(year) {
  const products = window.__offlineProducts || [];
  const dir = CHECKLIST_DIRS[window.__offlineSport || 'football'];
  return [`${dir}/index.json`,
    ...products.filter(p => p.year === year).map(p => `${dir}/${p.id}.json`)];
}

function downloadYearOffline(year) {
  const sport = window.__offlineSport || 'football';
  const key = _opKey(sport, year);
  const btn = document.getElementById('op-dl-' + year);
  const status = document.getElementById('op-status-' + year);
  const ctrl = navigator.serviceWorker && navigator.serviceWorker.controller;
  if (!ctrl) { if (status) status.textContent = 'Reload the app once, then try again.'; return; }
  const urls = _yearProductUrls(year);
  if (btn) { btn.disabled = true; btn.textContent = '0%'; }

  const onMsg = (e) => {
    const d = e.data || {};
    if (d.tag !== key) return;
    if (d.type === 'CACHE_PROGRESS' && btn) btn.textContent = Math.round((d.done / d.total) * 100) + '%';
    if (d.type === 'CACHE_DONE') {
      navigator.serviceWorker.removeEventListener('message', onMsg);
      _setOfflineYear(key, { ok: d.ok, total: d.total, at: Date.now() });
      initOfflinePanel();
    }
  };
  navigator.serviceWorker.addEventListener('message', onMsg);
  ctrl.postMessage({ type: 'CACHE_URLS', tag: key, urls });
}

function removeYearOffline(year) {
  const sport = window.__offlineSport || 'football';
  const key = _opKey(sport, year);
  const ctrl = navigator.serviceWorker && navigator.serviceWorker.controller;
  // The sport's index stays cached: its other years may still be saved.
  const urls = _yearProductUrls(year).filter(u => !u.endsWith('/index.json'));
  if (ctrl) ctrl.postMessage({ type: 'UNCACHE_URLS', tag: key, urls });
  _delOfflineYear(key);
  initOfflinePanel();
}

function _updateOnlineStatus() {
  const b = document.getElementById('offline-banner');
  if (b) b.classList.toggle('hidden', navigator.onLine);
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // Whether a worker already controls this page. On the very first visit it
    // doesn't — so we must NOT reload when it first takes control (that would
    // flash a reload on every new user). We only reload on a genuine update.
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          // A newer worker is ready and an old one is in control — activate it.
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            nw.postMessage({ type: 'SKIP_WAITING' });
          }
        });
      });
    }).catch(() => {});
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded || !hadController) return; // skip the first-install claim
      reloaded = true; location.reload();
    });
  });
}
window.addEventListener('online', _updateOnlineStatus);
window.addEventListener('offline', _updateOnlineStatus);
document.addEventListener('DOMContentLoaded', _updateOnlineStatus);

// ==================== Inventory (/inventory) ====================
// Card-stock tracker with a light touch: each item is a card name, an
// optional print run (shown on the front of the tile), Auto / Memorabilia
// flags and an optional photo, kept at a location. Items live in
// localStorage under 'cardHuddleInventory' (synced across devices via
// USER_SYNC_KEYS) as { locations: [names], items: [...], moves: [...] }.
// "Moves" is the audit log — every relocation records what went where, so
// packing for a show / unloading back into storage is documented.
//
// Photos are kept OUT of the 1MB userdata blob (inlining them there would
// break sync for the whole account). Instead each photo has its own home:
//   - locally, in 'cardHuddleInventoryPhotos' (a { itemId: dataUrl } map) for
//     instant display, and
//   - server-side, one KV key per photo via /api/inventory/photo/:id, so it
//     follows the account across devices.
// The item's metadata (which DOES sync) carries a `hasPhoto` flag, so a fresh
// device knows to pull each photo it doesn't already have locally.

const INV_DEFAULT_LOCATIONS = ['Home', 'Storage', 'Card Show'];
const INV_MOVE_LOG_CAP = 200;
const INV_MOVES_SHOWN = 25;
const INV_PHOTOS_KEY = 'cardHuddleInventoryPhotos';

let _invFilter = { q: '', location: 'all', type: 'all' };
// Photo chosen in the add/edit modal but not yet committed. undefined = leave
// the item's existing photo untouched, null = remove it, string = new data URL.
let _invPhotoDraft = undefined;

function getInventory() {
  let inv = null;
  try { inv = JSON.parse(localStorage.getItem('cardHuddleInventory') || 'null'); }
  catch (_) { /* malformed — start fresh */ }
  if (!inv || typeof inv !== 'object' || Array.isArray(inv)) inv = {};
  if (!Array.isArray(inv.items)) inv.items = [];
  if (!Array.isArray(inv.locations) || inv.locations.length === 0) {
    inv.locations = INV_DEFAULT_LOCATIONS.slice();
  }
  if (!Array.isArray(inv.moves)) inv.moves = [];
  if (typeof inv.wallet !== 'number' || !isFinite(inv.wallet)) inv.wallet = 0;
  if (!Array.isArray(inv.walletLog)) inv.walletLog = [];
  if (!Array.isArray(inv.history)) inv.history = [];
  if (!Array.isArray(inv.netWorthHistory)) inv.netWorthHistory = [];
  return inv;
}

// Collection value = wallet cash + total card market value. Nothing subtracted —
// this is "what the whole pile is worth right now" regardless of what it cost.
function _invGrossValue(inv) {
  const value = inv.items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.value) || 0), 0);
  return Math.round(((Number(inv.wallet) || 0) + value) * 100) / 100;
}

// Profit value = collection value − what you paid for the cards. The card term
// becomes unrealized gain/loss, so buying at fair value is a wash and the line
// only moves with cash and with cards appreciating/depreciating.
function _invNetWorth(inv) {
  const cost = inv.items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.paid) || 0), 0);
  return Math.round((_invGrossValue(inv) - cost) * 100) / 100;
}

// Upsert today's snapshot (one point per day, last write wins) so the chart
// builds day by day. Each point carries both series: `g` = collection value
// (wallet + cards) and `v` = profit value (after cost). Called from
// saveInventory so every mutation keeps the running totals current.
// Points written before the two-series split have `v` only; the chart renders
// their missing `g` as a gap rather than inventing a number.
function _invRecordNetWorth(inv) {
  if (!Array.isArray(inv.netWorthHistory)) inv.netWorthHistory = [];
  const gross = _invGrossValue(inv);
  const total = _invNetWorth(inv);
  const d = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const last = inv.netWorthHistory[inv.netWorthHistory.length - 1];
  if (last && last.d === d) { last.v = total; last.g = gross; }
  else inv.netWorthHistory.push({ d, v: total, g: gross });
  if (inv.netWorthHistory.length > INV_VALUE_HISTORY_CAP) {
    inv.netWorthHistory.splice(0, inv.netWorthHistory.length - INV_VALUE_HISTORY_CAP);
  }
}

function _invMoney(n) {
  const v = Number(n) || 0;
  const sign = v < 0 ? '-' : '';
  return sign + '$' + Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// Record a market-value point on a card, dated, for its value-over-time graph.
// Only appends when the value actually changed from the last point (or is the
// first), so the graph reflects real updates rather than every save.
const INV_VALUE_HISTORY_CAP = 365;
function _invPushValue(item, value, now) {
  const v = Number(value) || 0;
  if (!Array.isArray(item.valueHistory)) item.valueHistory = [];
  const last = item.valueHistory[item.valueHistory.length - 1];
  if (last && Number(last.value) === v) return;
  item.valueHistory.push({ at: now || Date.now(), value: v });
  if (item.valueHistory.length > INV_VALUE_HISTORY_CAP) {
    item.valueHistory.splice(0, item.valueHistory.length - INV_VALUE_HISTORY_CAP);
  }
}

// Fetch a photo we don't have cached locally but the account has (cross-device).
// Safe to call for any id — no-ops without a token, when already cached, or
// when already attempted this session. Shared by the card list and history.
function _invEnsurePhoto(id) {
  if (!id) return;
  if (getInvPhotos()[id]) return;
  if (!getSessionToken()) return;
  if (_invPhotoFetchTried.has(id)) return;
  _invServerFetchPhoto(id);
}

function saveInventory(inv) {
  _invRecordNetWorth(inv); // keep today's collection-value snapshot current
  // Stamp every card this save changed, whatever changed it: when two devices
  // edit the same card, the account sync keeps the later edit by this stamp.
  let prev = null;
  try { prev = JSON.parse(localStorage.getItem('cardHuddleInventory') || 'null'); } catch (_) {}
  const before = new Map(((prev && Array.isArray(prev.items)) ? prev.items : []).map(i => [i && i.id, JSON.stringify(i)]));
  const now = Date.now();
  for (const it of inv.items) {
    const was = before.get(it && it.id);
    if (was !== undefined && was !== JSON.stringify(it)) it.updatedAt = now;
  }
  localStorage.setItem('cardHuddleInventory', JSON.stringify(inv));
  schedulePushUserData();
}

function initInventoryView() {
  renderInventory();
}

function _invId() {
  return 'inv_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// Normalize a print run for display on the front of the tile. "25" -> "/25",
// "1/1" stays "1/1", "/99" stays "/99". Empty stays empty.
function _invFmtPrintRun(pr) {
  const s = String(pr == null ? '' : pr).trim();
  if (!s) return '';
  return s.includes('/') ? s : '/' + s;
}

// ---- Photo store (local cache + cross-device server sync — see header) ----
function getInvPhotos() {
  try { return JSON.parse(localStorage.getItem(INV_PHOTOS_KEY) || '{}') || {}; }
  catch (_) { return {}; }
}
// Local cache only. Server sync is handled by the _invServer* helpers so the
// two concerns stay separable (anonymous users still get local photos).
function setInvPhotoLocal(id, dataUrl) {
  const map = getInvPhotos();
  if (dataUrl) map[id] = dataUrl; else delete map[id];
  try { localStorage.setItem(INV_PHOTOS_KEY, JSON.stringify(map)); return true; }
  catch (_) {
    alert('Could not save the photo on this device — it may be out of storage. The item was still saved without it.');
    return false;
  }
}

// Push/delete a photo on the server (fire-and-forget; local cache is the fast
// path). No-ops for logged-out users — authFetch simply sends no token.
function _invServerPutPhoto(id, dataUrl) {
  if (!getSessionToken()) return;
  authFetch(`/api/inventory/photo/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataUrl }),
  }).catch(err => console.warn('[inv] photo push failed:', err && err.message));
}
function _invServerDeletePhoto(id) {
  if (!getSessionToken()) return;
  authFetch(`/api/inventory/photo/${encodeURIComponent(id)}`, { method: 'DELETE' })
    .catch(err => console.warn('[inv] photo delete failed:', err && err.message));
}

// Ids we've already tried to pull this session, so a persistent 404/miss
// doesn't loop renderInventory forever.
const _invPhotoFetchTried = new Set();
async function _invServerFetchPhoto(id) {
  if (!getSessionToken()) return;
  _invPhotoFetchTried.add(id);
  try {
    const res = await authFetch(`/api/inventory/photo/${encodeURIComponent(id)}`);
    if (!res.ok) return;
    const { dataUrl } = await res.json();
    if (dataUrl) { setInvPhotoLocal(id, dataUrl); renderInventory(); }
  } catch (err) {
    console.warn('[inv] photo fetch failed:', err && err.message);
  }
}

function _invWhen(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d)) return '';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return d.toLocaleDateString();
}

// The tab row (owner, Nov 2026: "a PC tab ... switch between tabs of PC,
// Storage etc. and see the value"): All, PC, then each location, each with
// its card count and what it is worth. A tab is a shortcut for the location
// and type filters, so the dropdowns stay in step with it.
function _invTabValue(items) {
  return items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.value) || 0), 0);
}
function _renderInvTabs(inv) {
  const el = document.getElementById('inv-tabs');
  if (!el) return;
  if (!inv.items.length) { el.innerHTML = ''; return; }
  const f = _invFilter;
  const tabs = [
    { key: 'all', label: 'All', items: inv.items, on: f.location === 'all' && f.type === 'all' },
    { key: 'pc', label: '\u2764\uFE0F PC', items: inv.items.filter(i => i.pc), on: f.location === 'all' && f.type === 'pc' },
    ...inv.locations.map(l => ({ key: 'loc', loc: l, label: l, items: inv.items.filter(i => i.location === l), on: f.location === l && f.type === 'all' })),
  ];
  el.innerHTML = tabs.map(t => {
    const n = t.items.reduce((s, i) => s + (Number(i.qty) || 0), 0);
    const arg = t.key === 'loc' ? `'loc', ${JSON.stringify(t.loc).replace(/"/g, '&quot;')}` : `'${t.key}'`;
    return `<button type="button" role="tab" aria-selected="${t.on}" class="inv-tab${t.on ? ' active' : ''}${t.key === 'pc' ? ' inv-tab-pc' : ''}" onclick="setInvTab(${arg})">
      <span class="inv-tab-name">${escHtml(t.label)}</span>
      <span class="inv-tab-value">${_invMoney(_invTabValue(t.items))}</span>
      <span class="inv-tab-count">${n} card${n === 1 ? '' : 's'}</span>
    </button>`;
  }).join('');
}
function setInvTab(key, loc) {
  _invFilter.location = key === 'loc' ? loc : 'all';
  _invFilter.type = key === 'pc' ? 'pc' : 'all';
  renderInventory();
}
// The Add/Edit form: a PC card has no price paid to fill in.
function _invPcToggle() {
  const pc = document.getElementById('inv-item-pc');
  const paid = document.getElementById('inv-item-paid');
  if (pc && paid) paid.classList.toggle('hidden', !!pc.checked);
}

function setInvFilter(field, value) {
  _invFilter[field] = field === 'q' ? String(value || '').trim().toLowerCase() : value;
  renderInventory();
}

// Rebuild a <select>'s options, preserving the current selection when the
// option still exists after the rebuild.
function _invFillSelect(el, options, selected) {
  if (!el) return;
  el.innerHTML = options.map(o =>
    `<option value="${escHtml(o.value)}"${o.value === selected ? ' selected' : ''}>${escHtml(o.label)}</option>`
  ).join('');
}

// Your collection this week (owner, Nov 2026): Monday's figures from the
// server (collectionWeekly), above the wallet. Until the first Monday, a
// note saying it is coming and a button to get it as a notification.
let _invWeek = null, _invWeekAt = 0;
function _invWeekPaint(hasCards) {
  const el = document.getElementById('inv-week');
  if (!el) return;
  const w = _invWeek;
  if (!getSessionToken() || (!w && !hasCards)) { el.classList.add('hidden'); return; }
  let html;
  if (w) {
    const dir = w.change == null || Math.abs(w.pct || 0) < 0.5 ? 'flat' : w.change > 0 ? 'up' : 'down';
    const when = w.at ? new Date(w.at).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }) : '';
    html = `<div class="inv-week-main ${dir}"><span class="inv-week-kicker">Your collection this week</span>
      <strong>${escHtml(w.text || '')}</strong>
      <span class="inv-week-sub">${w.priced} of your top ${w.cards} card${w.cards === 1 ? '' : 's'} priced from real sales${when ? ' &middot; ' + escHtml(when) : ''}</span></div>`;
  } else {
    html = `<div class="inv-week-main"><span class="inv-week-kicker">Coming Monday</span>
      <strong>Every Monday we price your cards from that week's real sales and tell you how your collection moved.</strong>
      <span class="inv-week-sub">It arrives by email and, if you turn them on, as a notification.</span></div>`;
  }
  const canPush = typeof _pushSupported === 'function' && _pushSupported() && typeof Notification !== 'undefined' && Notification.permission === 'default';
  if (canPush) html += `<button type="button" class="inv-week-btn" onclick="_invWeekPushOn(this)">Get it as a notification</button>`;
  el.innerHTML = html;
  el.classList.remove('hidden');
}
async function _invWeekLoad(hasCards) {
  if (getSessionToken() && Date.now() - _invWeekAt > 10 * 60 * 1000) {
    _invWeekAt = Date.now();
    try {
      const r = await authFetch('/api/collection-week');
      const d = r.ok ? await safeJson(r) : null;
      _invWeek = d && d.available ? d : null;
    } catch (_) { /* offline: keep what we had */ }
  }
  _invWeekPaint(hasCards);
}
async function _invWeekPushOn(btn) {
  btn.disabled = true; btn.textContent = 'Turning on\u2026';
  try {
    const perm = await Notification.requestPermission();   // from the tap: iPhones insist
    if (perm !== 'granted') { btn.remove(); return; }
    const [reg, key] = await Promise.all([_pushReg(), _pushServerKey()]);
    if (!reg || !key) throw new Error('unavailable');
    const old = await reg.pushManager.getSubscription();
    if (old && !_sameKey(old, key)) await old.unsubscribe();
    const sub = (old && _sameKey(old, key) && old) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: _keyBytes(key) });
    if (!(await _pushSend(sub))) throw new Error('save failed');
    btn.textContent = 'Notifications on';
  } catch (_) {
    btn.disabled = false; btn.textContent = 'Try again';
  }
}

function renderInventory() {
  const listEl = document.getElementById('inventory-list');
  if (!listEl) return; // page not in the DOM (e.g. older cached HTML)
  const inv = getInventory();
  _invWeekLoad(inv.items.length > 0);

  // ---- Stats ----
  const totalUnits = inv.items.reduce((s, i) => s + (Number(i.qty) || 0), 0);
  const totalValue = inv.items.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.value) || 0), 0);
  // PC cards are kept, not traded (owner, Nov 2026): their value counts, but
  // what they cost does not, so they stay out of the net.
  const invOnly = inv.items.filter(i => !i.pc);
  const totalPaid = invOnly.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.paid) || 0), 0);
  const totalNet = invOnly.reduce((s, i) => s + (Number(i.qty) || 0) * (Number(i.value) || 0), 0) - totalPaid;
  const hits = inv.items.filter(i => i.auto || i.mem).length;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('inv-stat-items', String(inv.items.length));
  set('inv-stat-units', String(totalUnits));
  set('inv-stat-value', _invMoney(totalValue));
  set('inv-stat-hits', String(hits));
  set('inv-stat-locations', String(inv.locations.length));
  const netEl = document.getElementById('inv-stat-net');
  if (netEl) {
    netEl.textContent = (totalNet >= 0 ? '+' : '−') + _invMoney(Math.abs(totalNet)).replace('-', '');
    netEl.classList.toggle('inv-net-pos', totalNet >= 0);
    netEl.classList.toggle('inv-net-neg', totalNet < 0);
  }

  renderWallet();
  renderNetWorthChart();
  renderInvHistory();

  // ---- Filter dropdowns ----
  _invFillSelect(document.getElementById('inv-filter-location'),
    [{ value: 'all', label: 'All locations' }, ...inv.locations.map(l => ({ value: l, label: l }))],
    _invFilter.location);
  _invFillSelect(document.getElementById('inv-filter-type'),
    [
      { value: 'all', label: 'All cards' },
      { value: 'auto', label: 'Autos' },
      { value: 'mem', label: 'Memorabilia' },
      { value: 'numbered', label: 'Numbered' },
      { value: 'pc', label: 'PC (Personal)' },
    ],
    _invFilter.type);
  if (_invFilter.location !== 'all' && !inv.locations.includes(_invFilter.location)) _invFilter.location = 'all';
  _renderInvTabs(inv);

  // ---- Item list ----
  const q = _invFilter.q;
  const photos = getInvPhotos();
  const items = inv.items.filter(i => {
    if (_invFilter.location !== 'all' && i.location !== _invFilter.location) return false;
    if (_invFilter.type === 'auto' && !i.auto) return false;
    if (_invFilter.type === 'mem' && !i.mem) return false;
    if (_invFilter.type === 'numbered' && !String(i.printRun || '').trim()) return false;
    if (_invFilter.type === 'pc' && !i.pc) return false;
    if (q && !`${i.name} ${i.printRun || ''} ${i.location} ${i.notes || ''}`.toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  const toFetch = [];
  function _renderInvCard(i) {
    const pr = _invFmtPrintRun(i.printRun);
    const photo = photos[i.id];
    const pending = !photo && i.hasPhoto && !!getSessionToken() && !_invPhotoFetchTried.has(i.id);
    if (pending) toFetch.push(i.id);
    const thumb = photo
      ? `<img src="${escHtml(photo)}" alt="${escHtml(i.name)}" />`
      : (pending
          ? '<div class="inv-thumb-placeholder inv-thumb-loading">&#8987;</div>'
          : '<div class="inv-thumb-placeholder">&#127183;</div>');
    const paid = Number(i.paid) || 0;
    const val = Number(i.value) || 0;
    const net = val - paid;
    const netCls = net >= 0 ? 'inv-net-pos' : 'inv-net-neg';
    // A PC card shows what it is worth, nothing about cost (owner, Nov 2026).
    const pl = i.pc ? `<div class="inv-item-pl inv-item-pl-pc" onclick="openInvDetail('${escHtml(i.id)}')" title="View details & value graph">
      <span class="inv-pl-col"><span class="inv-pl-lbl">Value</span><span class="inv-pl-val">${val > 0 ? _invMoney(val) : '—'}</span></span>
    </div>` : `<div class="inv-item-pl" onclick="openInvDetail('${escHtml(i.id)}')" title="View details & value graph">
      <span class="inv-pl-col"><span class="inv-pl-lbl">Paid</span><span class="inv-pl-neg">${paid > 0 ? '−' + _invMoney(paid).replace('-', '') : '—'}</span></span>
      <span class="inv-pl-col"><span class="inv-pl-lbl">Value</span><span class="inv-pl-val">${val > 0 ? _invMoney(val) : '—'}</span></span>
      <span class="inv-pl-col"><span class="inv-pl-lbl">Net</span><span class="${netCls}">${(paid > 0 || val > 0) ? (net >= 0 ? '+' : '−') + _invMoney(Math.abs(net)).replace('-', '') : '—'}</span></span>
    </div>`;
    return `<div class="inv-item" data-id="${escHtml(i.id)}">
      <div class="inv-item-thumb inv-clickable" onclick="openInvDetail('${escHtml(i.id)}')">${thumb}</div>
      <div class="inv-item-main">
        <div class="inv-item-name inv-clickable" onclick="openInvDetail('${escHtml(i.id)}')">${escHtml(i.name)}${pr ? ` <span class="inv-printrun">${escHtml(pr)}</span>` : ''}</div>
        <div class="inv-item-meta">
          ${i.auto ? '<span class="inv-badge inv-badge-auto">AUTO</span>' : ''}
          ${i.mem ? '<span class="inv-badge inv-badge-mem">MEM</span>' : ''}
          ${i.pc ? '<span class="inv-badge inv-badge-pc">PC</span>' : ''}
          <span class="inv-badge inv-badge-loc">&#128205; ${escHtml(i.location)}</span>
        </div>
        ${i.notes ? `<div class="inv-item-note" title="${escHtml(i.notes)}">${escHtml(i.notes)}</div>` : ''}
      </div>
      ${pl}
      <div class="inv-item-qty">
        <button class="inv-qty-btn" title="Remove one" onclick="adjustInvQty('${escHtml(i.id)}', -1)">&minus;</button>
        <span class="inv-qty-num">${Number(i.qty) || 0}</span>
        <button class="inv-qty-btn" title="Add one" onclick="adjustInvQty('${escHtml(i.id)}', 1)">+</button>
      </div>
      <div class="inv-item-actions">
        <button class="inv-act-btn inv-act-move" onclick="openInvMoveModal('${escHtml(i.id)}')">&#8644; Move</button>
        <button class="inv-act-btn" onclick="openInvItemModal('${escHtml(i.id)}')">Edit</button>
        <button class="inv-act-btn inv-act-del" title="Delete item" onclick="deleteInvItem('${escHtml(i.id)}')">&times;</button>
      </div>
    </div>`;
  }

  if (items.length === 0) {
    listEl.innerHTML = inv.items.length === 0
      ? `<div class="inv-empty">
           <p><strong>Nothing documented yet.</strong></p>
           <p>Add a card with <strong>+ Add Item</strong> — just the name, print run, whether it's an auto or memorabilia, and a photo. Set up your spots under <strong>Locations</strong>, then use <strong>Move</strong> whenever a card changes places — every move is logged below.</p>
         </div>`
      : '<div class="inv-empty"><p>No cards match the current filters.</p></div>';
  } else {
    const invCards = items.filter(i => !i.pc);
    const pcCards = items.filter(i => i.pc);
    let html = '';
    if (invCards.length > 0) {
      if (pcCards.length > 0) html += '<h3 class="inv-section-title">Investment Cards</h3>';
      html += invCards.map(_renderInvCard).join('');
    }
    if (pcCards.length > 0) {
      html += '<h3 class="inv-section-title inv-section-pc">&#10084;&#65039; Personal Collection</h3>';
      html += pcCards.map(_renderInvCard).join('');
    }
    listEl.innerHTML = html;
    toFetch.forEach(id => _invServerFetchPhoto(id));
  }

  // ---- Move log ----
  const movesEl = document.getElementById('inventory-moves');
  if (movesEl) {
    if (inv.moves.length === 0) {
      movesEl.innerHTML = '<p class="inv-moves-empty">No moves logged yet. Use the <strong>&#8644; Move</strong> button on an item when it changes location.</p>';
    } else {
      movesEl.innerHTML = inv.moves.slice(0, INV_MOVES_SHOWN).map(m => `
        <div class="inv-move-row">
          <span class="inv-move-what"><strong>${m.qty}&times;</strong> ${escHtml(m.name)}</span>
          <span class="inv-move-route">${escHtml(m.from)} &rarr; <strong>${escHtml(m.to)}</strong></span>
          ${m.note ? `<span class="inv-move-note">${escHtml(m.note)}</span>` : ''}
          <span class="inv-move-when">${_invWhen(m.at)}</span>
        </div>`).join('');
    }
  }
}

// ---- Add / edit item ----
function openInvItemModal(id) {
  const inv = getInventory();
  const item = id ? inv.items.find(i => i.id === id) : null;
  document.getElementById('inv-item-modal-title').textContent = item ? 'Edit Card' : 'Add Card';
  document.getElementById('inv-item-submit').textContent = item ? 'Save Changes' : 'Add Item';
  document.getElementById('inv-item-id').value = item ? item.id : '';
  document.getElementById('inv-item-name').value = item ? item.name : '';
  document.getElementById('inv-item-printrun').value = item ? (item.printRun || '') : '';
  document.getElementById('inv-item-paid').value = (item && item.paid) ? item.paid : '';
  document.getElementById('inv-item-value').value = (item && item.value) ? item.value : '';
  document.getElementById('inv-item-notes').value = (item && item.notes) || '';
  document.getElementById('inv-item-auto').checked = !!(item && item.auto);
  document.getElementById('inv-item-mem').checked = !!(item && item.mem);
  document.getElementById('inv-item-pc').checked = item ? !!item.pc : _invFilter.type === 'pc';
  _invPcToggle();
  const defaultLoc = _invFilter.location !== 'all' ? _invFilter.location : inv.locations[0];
  _invFillSelect(document.getElementById('inv-item-location'),
    inv.locations.map(l => ({ value: l, label: l })),
    item ? item.location : defaultLoc);
  // Photo: start from the item's stored photo (edit) or blank (add).
  _invPhotoDraft = undefined;
  const existingPhoto = item ? getInvPhotos()[item.id] : null;
  _showInvPhotoPreview(existingPhoto || null);
  const fileInput = document.getElementById('inv-item-photo-input');
  if (fileInput) fileInput.value = '';
  document.getElementById('inv-item-modal').classList.remove('hidden');
  setTimeout(() => document.getElementById('inv-item-name').focus(), 50);
}

function closeInvItemModal() {
  document.getElementById('inv-item-modal').classList.add('hidden');
  _invPhotoDraft = undefined;
}

function handleInvItemSubmit(e) {
  e.preventDefault();
  const inv = getInventory();
  const id = document.getElementById('inv-item-id').value;
  const name = document.getElementById('inv-item-name').value.trim();
  const printRun = document.getElementById('inv-item-printrun').value.trim().slice(0, 20);
  const paidRaw = document.getElementById('inv-item-paid').value;
  const paid = paidRaw === '' ? 0 : Math.max(0, Number(paidRaw) || 0);
  const valueRaw = document.getElementById('inv-item-value').value;
  const value = valueRaw === '' ? 0 : Math.max(0, Number(valueRaw) || 0);
  const auto = document.getElementById('inv-item-auto').checked;
  const mem = document.getElementById('inv-item-mem').checked;
  const pc = document.getElementById('inv-item-pc').checked;
  const location = document.getElementById('inv-item-location').value || inv.locations[0];
  const notes = document.getElementById('inv-item-notes').value.trim().slice(0, 500);
  if (!name) return false;

  const now = Date.now();
  const existing = id ? inv.items.find(i => i.id === id) : null;
  let itemId, item;
  if (existing) {
    Object.assign(existing, { name, printRun, paid, value, auto, mem, pc, location, notes, updatedAt: now });
    itemId = existing.id; item = existing;
  } else {
    itemId = _invId();
    // New cards default to a single copy; the +/- steppers adjust from there.
    item = { id: itemId, name, printRun, paid, value, auto, mem, pc, qty: 1, location, notes, valueHistory: [], addedAt: now, updatedAt: now };
    inv.items.push(item);
  }
  // Log a dated value point whenever a market value is present/changed.
  if (value > 0) _invPushValue(item, value, now);
  // Commit the photo draft. undefined = leave as-is; string = set, null = clear.
  // hasPhoto rides the synced metadata so other devices know to pull the photo.
  if (_invPhotoDraft !== undefined) {
    if (_invPhotoDraft) {
      setInvPhotoLocal(itemId, _invPhotoDraft);
      _invServerPutPhoto(itemId, _invPhotoDraft);
      item.hasPhoto = true;
    } else {
      setInvPhotoLocal(itemId, null);
      _invServerDeletePhoto(itemId);
      item.hasPhoto = false;
    }
  }
  saveInventory(inv);
  closeInvItemModal();
  renderInventory();
  return false;
}

// ---- Photo attach (modal draft) ----
function _showInvPhotoPreview(url) {
  const wrap = document.getElementById('inv-item-photo-preview');
  const img = document.getElementById('inv-item-photo-img');
  if (!wrap || !img) return;
  if (url) { img.src = url; wrap.classList.remove('hidden'); }
  else { img.src = ''; wrap.classList.add('hidden'); }
}

async function handleInvPhotoPick(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = ''; // allow re-picking the same file
  if (!file) return;
  // Opens the cropper (auto-framed to the card) → cropped, downscaled JPEG.
  const url = await openInvCropper(file);
  if (!url) return; // cancelled
  _invPhotoDraft = url;
  _showInvPhotoPreview(url);
}

function clearInvPhotoDraft() {
  _invPhotoDraft = null;
  _showInvPhotoPreview(null);
}

// Full-size photo viewer from a tile thumbnail.
function openInvPhotoViewer(id) {
  const url = getInvPhotos()[id];
  if (url) window.open(url, '_blank');
}

function adjustInvQty(id, delta) {
  const inv = getInventory();
  const item = inv.items.find(i => i.id === id);
  if (!item) return;
  item.qty = Math.max(0, (Number(item.qty) || 0) + delta);
  item.updatedAt = Date.now();
  saveInventory(inv);
  renderInventory();
}

function deleteInvItem(id) {
  const inv = getInventory();
  const item = inv.items.find(i => i.id === id);
  if (!item) return;
  if (!confirm(`Delete "${item.name}" from your inventory?`)) return;
  inv.items = inv.items.filter(i => i.id !== id);
  setInvPhotoLocal(id, null); _invServerDeletePhoto(id); // drop its photo too
  saveInventory(inv);
  renderInventory();
}

// ---- Moving stuff ----
function openInvMoveModal(id) {
  const inv = getInventory();
  const item = inv.items.find(i => i.id === id);
  if (!item) return;
  if (inv.locations.length < 2) {
    alert('Add a second location first (Locations button) so there is somewhere to move to.');
    return;
  }
  document.getElementById('inv-move-id').value = id;
  document.getElementById('inv-move-desc').innerHTML =
    `Moving <strong>${escHtml(item.name)}</strong> &mdash; ${Number(item.qty) || 0} at ${escHtml(item.location)}`;
  const qtyEl = document.getElementById('inv-move-qty');
  qtyEl.value = item.qty || 1;
  qtyEl.max = item.qty || 1;
  const dests = inv.locations.filter(l => l !== item.location);
  _invFillSelect(document.getElementById('inv-move-dest'),
    dests.map(l => ({ value: l, label: l })), dests[0]);
  document.getElementById('inv-move-note').value = '';
  document.getElementById('inv-move-modal').classList.remove('hidden');
}

function closeInvMoveModal() {
  document.getElementById('inv-move-modal').classList.add('hidden');
}

function handleInvMoveSubmit(e) {
  e.preventDefault();
  const inv = getInventory();
  const id = document.getElementById('inv-move-id').value;
  const item = inv.items.find(i => i.id === id);
  if (!item) { closeInvMoveModal(); return false; }
  const dest = document.getElementById('inv-move-dest').value;
  const have = Number(item.qty) || 0;
  const qty = Math.min(have, Math.max(1, Math.floor(Number(document.getElementById('inv-move-qty').value) || 0)));
  const note = document.getElementById('inv-move-note').value.trim();
  if (!dest || dest === item.location || qty < 1) { closeInvMoveModal(); return false; }

  const now = Date.now();
  const from = item.location;
  // Merge into an identical card at the destination when one exists, otherwise
  // relocate (full move) or split off a new stack (partial move). Identity is
  // name + print run + auto/mem — the same fields that define the card.
  const twin = inv.items.find(i =>
    i.id !== item.id && i.location === dest &&
    i.name === item.name && (i.printRun || '') === (item.printRun || '') &&
    !!i.auto === !!item.auto && !!i.mem === !!item.mem);
  if (qty >= have) {
    if (twin) {
      twin.qty = (Number(twin.qty) || 0) + qty;
      twin.updatedAt = now;
      inv.items = inv.items.filter(i => i.id !== item.id);
      // Absorbed — keep the twin's photo, drop this one's (local + server).
      setInvPhotoLocal(item.id, null); _invServerDeletePhoto(item.id);
    } else {
      item.location = dest;
      item.updatedAt = now;
    }
  } else {
    item.qty = have - qty;
    item.updatedAt = now;
    if (twin) {
      twin.qty = (Number(twin.qty) || 0) + qty;
      twin.updatedAt = now;
    } else {
      const newId = _invId();
      const photo = getInvPhotos()[item.id];
      inv.items.push({ ...item, id: newId, qty, location: dest, addedAt: now, updatedAt: now, hasPhoto: !!photo });
      // Split off a copy — the new stack keeps the same photo (local + server).
      if (photo) { setInvPhotoLocal(newId, photo); _invServerPutPhoto(newId, photo); }
    }
  }

  inv.moves.unshift({ at: now, name: item.name, qty, from, to: dest, note });
  if (inv.moves.length > INV_MOVE_LOG_CAP) inv.moves.length = INV_MOVE_LOG_CAP;
  saveInventory(inv);
  closeInvMoveModal();
  renderInventory();
  return false;
}

// ---- Locations ----
function openInvLocationsModal() {
  renderInvLocations();
  document.getElementById('inv-locations-modal').classList.remove('hidden');
}

function closeInvLocationsModal() {
  document.getElementById('inv-locations-modal').classList.add('hidden');
}

function renderInvLocations() {
  const inv = getInventory();
  const listEl = document.getElementById('inv-locations-list');
  if (!listEl) return;
  listEl.innerHTML = inv.locations.map(loc => {
    const here = inv.items.filter(i => i.location === loc);
    const units = here.reduce((s, i) => s + (Number(i.qty) || 0), 0);
    return `<div class="inv-loc-row">
      <span class="inv-loc-name">&#128205; ${escHtml(loc)}</span>
      <span class="inv-loc-count">${here.length} item${here.length === 1 ? '' : 's'} &middot; ${units} unit${units === 1 ? '' : 's'}</span>
      <button class="inv-act-btn inv-act-del" title="Remove location" onclick="removeInvLocation('${escHtml(loc).replace(/'/g, "\\'")}')">&times;</button>
    </div>`;
  }).join('');
}

function handleInvLocationAdd(e) {
  e.preventDefault();
  const input = document.getElementById('inv-location-name');
  const name = input.value.trim().slice(0, 60);
  if (!name) return false;
  const inv = getInventory();
  if (inv.locations.some(l => l.toLowerCase() === name.toLowerCase())) {
    alert('That location already exists.');
    return false;
  }
  inv.locations.push(name);
  saveInventory(inv);
  input.value = '';
  renderInvLocations();
  renderInventory();
  return false;
}

function removeInvLocation(name) {
  const inv = getInventory();
  if (inv.items.some(i => i.location === name)) {
    alert('That location still has items. Move or delete them first.');
    return;
  }
  if (inv.locations.length <= 1) {
    alert('Keep at least one location.');
    return;
  }
  inv.locations = inv.locations.filter(l => l !== name);
  saveInventory(inv);
  renderInvLocations();
  renderInventory();
}

// ---- Export ----
// Wipe the whole inventory back to an empty default state — cards, moves,
// sale/trade history, wallet balance + log, the value graph, and every photo
// (local cache + server copies). Not reversible.
function resetInventory() {
  if (!confirm('Reset your ENTIRE inventory?\n\nThis permanently clears every card, all sale/trade history, your wallet balance and log, the value-over-time graph, and all photos. It cannot be undone.')) return;
  const inv = getInventory();
  // Gather every photo id (items + history + local cache) and delete server-side.
  const ids = new Set(Object.keys(getInvPhotos()));
  inv.items.forEach(i => { if (i.hasPhoto) ids.add(i.id); });
  inv.history.forEach(h => { ['gave', 'got'].forEach(side => _invHistCards(h, side).forEach(c => { if (c.photoId) ids.add(c.photoId); })); });
  ids.forEach(id => _invServerDeletePhoto(id));
  try { localStorage.setItem(INV_PHOTOS_KEY, '{}'); } catch (_) {}

  // Persist a fresh, empty inventory directly (bypassing saveInventory so the
  // net-worth graph starts truly empty rather than seeding a $0 point).
  const fresh = { items: [], locations: INV_DEFAULT_LOCATIONS.slice(), moves: [], wallet: 0, walletLog: [], history: [], netWorthHistory: [] };
  localStorage.setItem('cardHuddleInventory', JSON.stringify(fresh));
  schedulePushUserData();

  _invFilter = { q: '', location: 'all', type: 'all' };
  const sEl = document.getElementById('inv-search'); if (sEl) sEl.value = '';
  if (_invNetWorthChart) { try { _invNetWorthChart.destroy(); } catch (_) {} _invNetWorthChart = null; }
  renderInventory();
}

function exportInventoryCSV() {
  const inv = getInventory();
  if (inv.items.length === 0) { alert('No inventory items to export.'); return; }
  const esc = (s) => `"${String(s == null ? '' : s).replace(/"/g, '""')}"`;
  const headers = ['Name', 'Print Run', 'Paid', 'Value', 'Net', 'Auto', 'Memorabilia', 'Quantity', 'Location', 'Added'];
  const rows = inv.items.map(i => {
    const paid = Number(i.paid) || 0, val = Number(i.value) || 0;
    return [
      esc(i.name), esc(_invFmtPrintRun(i.printRun)),
      paid.toFixed(2), val.toFixed(2), (val - paid).toFixed(2),
      i.auto ? 'Yes' : '', i.mem ? 'Yes' : '',
      Number(i.qty) || 0, esc(i.location),
      i.addedAt ? new Date(i.addedAt).toISOString().slice(0, 10) : '',
    ];
  });
  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'card-huddle-inventory.csv'; a.click();
  URL.revokeObjectURL(url);
}

// ==================== Inventory: Wallet ====================
// A running cash balance that doubles as a budget guideline. Sales credit it
// automatically; the user can add/subtract by hand. Lives in the synced
// inventory blob (wallet + walletLog), so it follows the account like the
// rest of the metadata.
const INV_WALLET_LOG_CAP = 100;
const INV_WALLET_LOG_SHOWN = 8;

function renderWallet() {
  const inv = getInventory();
  const balEl = document.getElementById('inv-wallet-balance');
  if (balEl) {
    balEl.textContent = _invMoney(inv.wallet);
    balEl.classList.toggle('inv-wallet-neg', (Number(inv.wallet) || 0) < 0);
  }
  const logEl = document.getElementById('inv-wallet-log');
  if (logEl) {
    if (inv.walletLog.length === 0) {
      logEl.innerHTML = '<span class="inv-wallet-empty">No wallet activity yet. Add your budget, or log a cash sale to credit it.</span>';
    } else {
      logEl.innerHTML = inv.walletLog.slice(0, INV_WALLET_LOG_SHOWN).map((e, idx) => {
        const up = (Number(e.delta) || 0) >= 0;
        const ref = e.id ? `'${escHtml(e.id)}'` : String(idx);
        return `<div class="inv-wallet-line">
          <span class="inv-wallet-delta ${up ? 'up' : 'down'}">${up ? '+' : '−'}${_invMoney(Math.abs(Number(e.delta) || 0)).replace('-', '')}</span>
          <span class="inv-wallet-lnote">${escHtml(e.note || (up ? 'Added' : 'Subtracted'))}</span>
          <span class="inv-wallet-when">${_invWhen(e.at)}</span>
          <button class="inv-log-del" title="Remove entry (reverses its effect on the balance)" onclick="removeWalletEntry(${ref})">&times;</button>
        </div>`;
      }).join('');
    }
  }
}

// Apply a signed wallet change + log entry to an inventory object IN PLACE
// (no load/save). Callers that already hold an inv snapshot use this so their
// own saveInventory doesn't clobber the change. Positive delta = money in.
function _walletApplyTo(inv, delta, note) {
  let d = Number(delta) || 0;
  const cur = Number(inv.wallet) || 0;
  // The wallet is a budget guideline — it never goes below $0. When a debit
  // (e.g. buying a card) is more than the balance, only take what's there; the
  // card's value shows up in the collection/net worth instead, so nothing is
  // "lost" — the money just became a card.
  if (d < 0 && cur + d < 0) d = -cur;
  d = Math.round(d * 100) / 100;
  if (!d) return; // nothing to apply (already empty, or a no-op delta)
  inv.wallet = Math.round((cur + d) * 100) / 100;
  inv.walletLog.unshift({ id: _invId(), at: Date.now(), delta: d, note: String(note || '').slice(0, 80) });
  if (inv.walletLog.length > INV_WALLET_LOG_CAP) inv.walletLog.length = INV_WALLET_LOG_CAP;
}

// Standalone wallet change (loads + saves). Used by the manual adjust modal.
function _walletApply(delta, note) {
  const d = Number(delta) || 0;
  if (!d) return;
  const inv = getInventory();
  _walletApplyTo(inv, d, note);
  saveInventory(inv);
}

function openWalletModal() {
  const form = document.getElementById('inv-wallet-form');
  if (form) form.reset();
  const add = document.querySelector('input[name="wallet-dir"][value="add"]');
  if (add) add.checked = true;
  document.getElementById('inv-wallet-modal').classList.remove('hidden');
  setTimeout(() => { const a = document.getElementById('inv-wallet-amount'); if (a) a.focus(); }, 50);
}
function closeWalletModal() {
  document.getElementById('inv-wallet-modal').classList.add('hidden');
}
function handleWalletSubmit(e) {
  e.preventDefault();
  const amount = Math.max(0, Number(document.getElementById('inv-wallet-amount').value) || 0);
  if (!amount) { closeWalletModal(); return false; }
  const dirEl = document.querySelector('input[name="wallet-dir"]:checked');
  const dir = dirEl ? dirEl.value : 'add';
  const note = document.getElementById('inv-wallet-note').value.trim()
    || (dir === 'add' ? 'Added to wallet' : 'Subtracted from wallet');
  _walletApply(dir === 'sub' ? -amount : amount, note);
  closeWalletModal();
  renderInventory();
  return false;
}

// ==================== Inventory: Log Sale / Trade ====================
// Record cards leaving (sold or traded) and what came back — cash (optionally
// credited to the wallet) and/or cards (added to active inventory). Cards
// given move out of active cards into the sold/traded history.
// Each side can hold any number of cards, cash, or both — driven by the four
// toggles (gave-has-card/cash, got-has-card/cash) read at submit time. The card
// rows are built here; each keeps its own photo draft, keyed by the row's id.
let _salePhotoDraft = {};
let _saleRowSeq = 0;

function openSaleTradeModal() {
  const form = document.getElementById('inv-sale-form');
  if (form) form.reset();
  _salePhotoDraft = {};
  document.getElementById('inv-sale-gave-list').innerHTML = '';
  document.getElementById('inv-sale-got-list').innerHTML = '';
  _saleAddRow('gave', { focus: false });
  _saleAddRow('got', { focus: false });
  _saleError('');
  setSalePreset('sale');
  document.getElementById('inv-sale-modal').classList.remove('hidden');
}
function closeSaleTradeModal() {
  document.getElementById('inv-sale-modal').classList.add('hidden');
  _salePhotoDraft = {};
}

// One-tap shapes for the common deals; the toggles below still allow any mix.
function setSalePreset(kind) {
  const set = (id, on) => { document.getElementById(id).checked = on; };
  set('inv-sale-gave-has-card', kind !== 'buy');
  set('inv-sale-gave-has-cash', kind === 'buy');
  set('inv-sale-got-has-card', kind !== 'sale');
  set('inv-sale-got-has-cash', kind === 'sale');
  updateSaleGaveUI();
  updateSaleGotUI();
}

// The picker for a card you gave: your active cards, plus a fresh entry.
function _saleGaveOptions() {
  const inv = getInventory();
  return [
    ...inv.items.map(i => ({
      value: i.id,
      label: `${i.name}${_invFmtPrintRun(i.printRun) ? ' ' + _invFmtPrintRun(i.printRun) : ''}${(Number(i.qty) || 0) > 1 ? ` (x${i.qty})` : ''}`,
    })),
    { value: '__fresh__', label: '— Another card (not in my inventory) —' },
  ];
}

function _saleAddRow(side, { focus = true } = {}) {
  const list = document.getElementById(`inv-sale-${side}-list`);
  const id = 'sr' + (++_saleRowSeq);
  const row = document.createElement('div');
  row.className = 'sale-card';
  row.dataset.row = id;
  const photo = `
    <label class="sale-photo" title="Add a photo">
      <input type="file" accept="image/*" class="inv-photo-input" onchange="handleSalePhotoPick(event, '${id}')" />
      <span class="sale-photo-empty">&#128247;<br>Photo</span>
      <img class="sale-photo-img hidden" alt="" />
    </label>`;
  const remove = `<button type="button" class="sale-card-x" aria-label="Remove this card" onclick="_saleRemoveRow('${id}')">&times;</button>`;
  if (side === 'gave') {
    row.innerHTML = `
      <div class="sale-card-top">
        <select class="sale-pick" aria-label="Card you gave" onchange="_saleOnPick(this)"></select>
        ${remove}
      </div>
      <div class="sale-fresh hidden">
        <div class="sale-card-body">
          <div class="sale-card-fields">
            <input type="text" class="sale-name" placeholder="Card name" aria-label="Card name" />
            <input type="text" class="sale-printrun" placeholder="Print run (optional)" aria-label="Print run" />
          </div>
          ${photo}
        </div>
      </div>`;
    const sel = row.querySelector('.sale-pick');
    const opts = _saleGaveOptions();
    // A new row defaults to the next card not already picked in another row.
    const taken = new Set([...list.querySelectorAll('.sale-pick')].map(s => s.value));
    const next = opts.find(o => o.value === '__fresh__' || !taken.has(o.value));
    _invFillSelect(sel, opts, next ? next.value : '__fresh__');
    list.appendChild(row);
    _saleOnPick(sel);
  } else {
    row.innerHTML = `
      <div class="sale-card-top">
        <input type="text" class="sale-name" placeholder="Card you received" aria-label="Card you received" />
        ${remove}
      </div>
      <div class="sale-card-body">
        <div class="sale-card-fields">
          <div class="sale-card-pair">
            <input type="text" class="sale-printrun" placeholder="Print run" aria-label="Print run" />
            <label class="sale-money sale-money--sm"><span aria-hidden="true">$</span><input type="number" class="sale-value" placeholder="Value" min="0" step="0.01" inputmode="decimal" aria-label="Its value (optional)" /></label>
          </div>
          <div class="sale-chips sale-chips--sm">
            <label class="sale-chip"><input type="checkbox" class="sale-auto"><span>Auto</span></label>
            <label class="sale-chip"><input type="checkbox" class="sale-mem"><span>Memorabilia</span></label>
          </div>
        </div>
        ${photo}
      </div>`;
    list.appendChild(row);
  }
  _saleSyncRows(side);
  if (focus) {
    const f = row.querySelector(side === 'gave' ? '.sale-pick' : '.sale-name');
    if (f) f.focus();
  }
}

function _saleRemoveRow(id) {
  const row = document.querySelector(`.sale-card[data-row="${id}"]`);
  if (!row) return;
  const side = row.parentElement.id.includes('gave') ? 'gave' : 'got';
  delete _salePhotoDraft[id];
  row.remove();
  _saleSyncRows(side);
}

// The × shows only when there is more than one card to remove.
function _saleSyncRows(side) {
  const rows = document.querySelectorAll(`#inv-sale-${side}-list .sale-card`);
  rows.forEach(r => r.classList.toggle('sale-card--only', rows.length === 1));
  _updateSaleSubmitLabel();
}

function _saleOnPick(sel) {
  const fresh = sel.closest('.sale-card').querySelector('.sale-fresh');
  if (fresh) fresh.classList.toggle('hidden', sel.value !== '__fresh__');
}

function _saleChk(id) { const el = document.getElementById(id); return !!(el && el.checked); }

function updateSaleGaveUI() {
  document.getElementById('inv-sale-gave-card').classList.toggle('hidden', !_saleChk('inv-sale-gave-has-card'));
  document.getElementById('inv-sale-gave-cash').classList.toggle('hidden', !_saleChk('inv-sale-gave-has-cash'));
  _updateSaleSubmitLabel();
}

function updateSaleGotUI() {
  document.getElementById('inv-sale-cash').classList.toggle('hidden', !_saleChk('inv-sale-got-has-cash'));
  document.getElementById('inv-sale-card-got').classList.toggle('hidden', !_saleChk('inv-sale-got-has-card'));
  _updateSaleSubmitLabel();
}

// Name the button by the dominant shape: card→card = trade, cash→card = buy,
// card→cash = sale, anything else = a generic log. The presets light up to
// match, and a one-line summary reads the deal back.
function _updateSaleSubmitLabel() {
  const submit = document.getElementById('inv-sale-submit');
  if (!submit) return;
  const gaveCard = _saleChk('inv-sale-gave-has-card'), gotCard = _saleChk('inv-sale-got-has-card');
  const gaveCash = _saleChk('inv-sale-gave-has-cash'), gotCash = _saleChk('inv-sale-got-has-cash');
  const kind = (gaveCard && gotCard) ? 'trade' : (!gaveCard && gotCard) ? 'buy' : (gaveCard && gotCash && !gotCard) ? 'sale' : '';
  submit.textContent = { trade: 'Log trade', buy: 'Log purchase', sale: 'Log sale' }[kind] || 'Log it';
  document.querySelectorAll('.sale-preset').forEach(b => b.classList.toggle('active', b.dataset.preset === kind));
  const n = (side) => document.querySelectorAll(`#inv-sale-${side}-list .sale-card`).length;
  const cards = (k) => `${k} card${k === 1 ? '' : 's'}`;
  const side = (card, cash, k) => [card ? cards(k) : '', cash ? 'cash' : ''].filter(Boolean).join(' + ') || 'nothing';
  const summary = document.getElementById('inv-sale-summary');
  if (summary) summary.textContent = `You gave ${side(gaveCard, gaveCash, n('gave'))} → you got ${side(gotCard, gotCash, n('got'))}`;
}

function _saleError(msg, focusEl) {
  const el = document.getElementById('inv-sale-error');
  if (el) el.textContent = msg;
  if (focusEl) focusEl.focus();
  return false;
}

async function handleSalePhotoPick(e, rowId) {
  const file = e.target.files && e.target.files[0];
  e.target.value = ''; // allow re-picking the same file
  if (!file) return;
  const url = await openInvCropper(file);
  if (!url) return; // cancelled
  _salePhotoDraft[rowId] = url;
  const row = document.querySelector(`.sale-card[data-row="${rowId}"]`);
  if (!row) return;
  const img = row.querySelector('.sale-photo-img');
  img.src = url;
  img.classList.remove('hidden');
  row.querySelector('.sale-photo-empty').classList.add('hidden');
}

// Split the cash paid across the cards bought: by their values when all have
// one, else evenly. Whole cents, so the parts add back up to the total.
function _saleSplitCost(total, values) {
  if (!total || !values.length) return values.map(() => 0);
  const cents = Math.round(total * 100);
  const sum = values.reduce((a, v) => a + v, 0);
  const weights = values.every(v => v > 0) ? values.map(v => v / sum) : values.map(() => 1 / values.length);
  const parts = weights.map(w => Math.floor(cents * w));
  let left = cents - parts.reduce((a, p) => a + p, 0);
  for (let i = 0; left > 0; i = (i + 1) % parts.length, left--) parts[i]++;
  return parts.map(p => p / 100);
}

function handleSaleTradeSubmit(e) {
  e.preventDefault();
  _saleError('');
  const inv = getInventory();
  const now = Date.now();
  const gaveCard = _saleChk('inv-sale-gave-has-card');
  const gaveCash = _saleChk('inv-sale-gave-has-cash');
  const gotCard = _saleChk('inv-sale-got-has-card');
  const gotCash = _saleChk('inv-sale-got-has-cash');

  if (!gaveCard && !gaveCash) return _saleError('Pick what you gave: cards, cash, or both.');
  if (!gotCard && !gotCash) return _saleError('Pick what you got: cards, cash, or both.');
  if (!gaveCard && !gotCard) return _saleError('Cash for cash isn’t a sale or trade. Use "Add / adjust money" on the wallet instead.');

  // ---- Phase 1: read + validate everything BEFORE mutating (so a bad field
  // never leaves an orphan photo or half-saved item behind). ----
  const gave = []; // cards given, resolved
  if (gaveCard) {
    const picked = {};
    for (const row of document.querySelectorAll('#inv-sale-gave-list .sale-card')) {
      const sel = row.querySelector('.sale-pick');
      const item = sel.value !== '__fresh__' ? inv.items.find(i => i.id === sel.value) : null;
      if (item) {
        picked[item.id] = (picked[item.id] || 0) + 1;
        if (picked[item.id] > (Number(item.qty) || 1)) return _saleError(`You only have ${Number(item.qty) || 1} of ${item.name}.`, sel);
        gave.push({ row: row.dataset.row, item, name: item.name, printRun: item.printRun || '' });
      } else {
        const nameEl = row.querySelector('.sale-name');
        const name = nameEl.value.trim();
        if (!name) return _saleError('Add the name of each card you gave.', nameEl);
        gave.push({ row: row.dataset.row, item: null, name, printRun: row.querySelector('.sale-printrun').value.trim().slice(0, 20) });
      }
    }
    if (!gave.length) return _saleError('Add the card you gave.');
  }
  const gc = {}; // gave-cash
  if (gaveCash) {
    const el = document.getElementById('inv-sale-gave-cash-amount');
    gc.amount = Math.max(0, Number(el.value) || 0);
    if (!gc.amount) return _saleError('Enter the cash you paid.', el);
    gc.source = document.getElementById('inv-sale-gave-cash-source').value || 'Other';
    gc.fromWallet = document.getElementById('inv-sale-from-wallet').checked;
  }
  const got = []; // cards received, resolved
  if (gotCard) {
    for (const row of document.querySelectorAll('#inv-sale-got-list .sale-card')) {
      const nameEl = row.querySelector('.sale-name');
      const name = nameEl.value.trim();
      if (!name) return _saleError('Add the name of each card you received.', nameEl);
      const raw = row.querySelector('.sale-value').value;
      got.push({
        row: row.dataset.row, name,
        printRun: row.querySelector('.sale-printrun').value.trim().slice(0, 20),
        auto: row.querySelector('.sale-auto').checked,
        mem: row.querySelector('.sale-mem').checked,
        value: raw === '' ? 0 : Math.max(0, Number(raw) || 0),
      });
    }
    if (!got.length) return _saleError('Add the card you received.');
  }
  const rc = {}; // got-cash
  if (gotCash) {
    const el = document.getElementById('inv-sale-cash-amount');
    rc.amount = Math.max(0, Number(el.value) || 0);
    if (!rc.amount) return _saleError('Enter the cash you received.', el);
    rc.source = document.getElementById('inv-sale-cash-source').value || 'Other';
    rc.toWallet = document.getElementById('inv-sale-to-wallet').checked;
  }

  // ---- Phase 2: commit ----
  // Classify: card↔card = trade, cash→card = purchase, card→cash = sale.
  const kind = (gaveCard && gotCard) ? 'traded' : (gotCard ? 'bought' : 'sold');
  const note = document.getElementById('inv-sale-note').value.trim().slice(0, 120);
  const entry = { id: _invId(), at: now, kind, note };
  const names = (cards) => cards.map(c => c.name).join(' + ');

  if (gaveCard) {
    entry.gaveCards = gave.map(g => {
      let photoId = null;
      if (g.item) {
        if (getInvPhotos()[g.item.id] || g.item.hasPhoto) photoId = g.item.id;
      } else if (_salePhotoDraft[g.row]) {
        photoId = _invId();
        setInvPhotoLocal(photoId, _salePhotoDraft[g.row]);
        _invServerPutPhoto(photoId, _salePhotoDraft[g.row]);
      }
      return { name: g.name, printRun: g.printRun, photoId };
    });
    // The single-card fields that older copies of the page still read.
    entry.gaveName = names(gave);
    entry.gavePrintRun = gave.length === 1 ? gave[0].printRun : '';
    entry.gavePhotoId = entry.gaveCards[0].photoId;
  }
  if (gaveCash) {
    entry.gaveCash = gc.amount;
    entry.gaveSource = gc.source;
    entry.fromWallet = gc.fromWallet;
  }
  if (gotCard) {
    // Cost basis = the cash you put into the deal, split across the cards;
    // a card with no value entered defaults to its share.
    const costs = _saleSplitCost(gaveCash ? gc.amount : 0, got.map(r => r.value));
    entry.gotCards = got.map((r, i) => {
      const cost = costs[i];
      const value = r.value === 0 && cost > 0 ? cost : r.value;
      const newId = _invId();
      const hasPhoto = !!_salePhotoDraft[r.row];
      if (hasPhoto) {
        setInvPhotoLocal(newId, _salePhotoDraft[r.row]);
        _invServerPutPhoto(newId, _salePhotoDraft[r.row]);
      }
      inv.items.push({
        id: newId, name: r.name, printRun: r.printRun, paid: cost, value,
        auto: r.auto, mem: r.mem, qty: 1, location: inv.locations[0],
        valueHistory: value > 0 ? [{ at: now, value }] : [],
        hasPhoto, addedAt: now, updatedAt: now,
      });
      return { name: r.name, printRun: r.printRun, auto: r.auto, mem: r.mem, value, itemId: newId, photoId: hasPhoto ? newId : null };
    });
    const first = entry.gotCards[0];
    entry.gotName = names(got);
    entry.gotPrintRun = got.length === 1 ? first.printRun : '';
    entry.gotAuto = first.auto;
    entry.gotMem = first.mem;
    entry.gotValue = entry.gotCards.reduce((a, c) => a + c.value, 0);
    entry.gotItemId = first.itemId;
    entry.gotPhotoId = first.photoId;
  }
  if (gotCash) {
    entry.cashAmount = rc.amount;
    entry.cashSource = rc.source;
    entry.toWallet = rc.toWallet;
    if (rc.toWallet) {
      _walletApplyTo(inv, rc.amount, entry.gaveName ? `Sold ${entry.gaveName} on ${rc.source}` : `Cash received (${rc.source})`);
    }
  }
  if (gaveCash && gc.fromWallet) {
    _walletApplyTo(inv, -gc.amount, entry.gotName ? `Bought ${entry.gotName} on ${gc.source}` : `Cash paid (${gc.source})`);
  }

  // ---- Retire the given cards (one unit per row) ----
  for (const g of gave) {
    if (!g.item) continue;
    const left = (Number(g.item.qty) || 1) - 1;
    if (left > 0) { g.item.qty = left; g.item.updatedAt = now; }
    else { inv.items = inv.items.filter(i => i.id !== g.item.id); }
  }

  inv.history.unshift(entry);
  if (inv.history.length > INV_MOVE_LOG_CAP) inv.history.length = INV_MOVE_LOG_CAP;
  saveInventory(inv);
  closeSaleTradeModal();
  renderInventory();
  return false;
}

// The cards on each side of a logged deal. Entries logged before a side could
// hold several cards carry only the single-card fields.
function _invHistCards(h, side) {
  if (side === 'gave') {
    if (Array.isArray(h.gaveCards)) return h.gaveCards;
    return h.gaveName != null ? [{ name: h.gaveName, printRun: h.gavePrintRun, photoId: h.gavePhotoId }] : [];
  }
  if (Array.isArray(h.gotCards)) return h.gotCards;
  return h.gotName != null ? [{ name: h.gotName, printRun: h.gotPrintRun, photoId: h.gotPhotoId }] : [];
}

const INV_HISTORY_SHOWN = 25;
function renderInvHistory() {
  const el = document.getElementById('inventory-history');
  if (!el) return;
  const inv = getInventory();
  if (inv.history.length === 0) {
    el.innerHTML = '<p class="inv-moves-empty">No sales or trades logged yet. Use <strong>&#128176; Log Sale / Trade</strong> when a card leaves your hands.</p>';
    return;
  }
  const photos = getInvPhotos();
  const cardCell = (name, printRun, photoId) => {
    if (photoId) _invEnsurePhoto(photoId);
    const thumb = photoId && photos[photoId]
      ? `<img src="${escHtml(photos[photoId])}" alt="${escHtml(name)}" />`
      : '<div class="inv-thumb-placeholder">&#127183;</div>';
    const pr = _invFmtPrintRun(printRun);
    return `<div class="inv-hist-cardcell"><div class="inv-hist-thumb">${thumb}</div>
      <span class="inv-hist-name">${escHtml(name || '')}${pr ? ` <span class="inv-printrun">${escHtml(pr)}</span>` : ''}</span></div>`;
  };
  const cashCell = (amount, source, tag) => `<div class="inv-hist-cash">
      <span class="inv-hist-amount">${_invMoney(amount)}</span>
      <span class="inv-hist-src">${escHtml(source || '')}${tag ? ` · ${tag}` : ''}</span>
    </div>`;
  const KIND_LABEL = { sold: 'SOLD', traded: 'TRADED', bought: 'BOUGHT' };
  // A side can hold a card, cash, or both (a card + cash boot).
  const side = (parts) => `<div class="inv-hist-side">${parts.filter(Boolean).join('<span class="inv-hist-plus">+</span>')}</div>`;

  el.innerHTML = inv.history.slice(0, INV_HISTORY_SHOWN).map(h => {
    const gaveHtml = side([
      ..._invHistCards(h, 'gave').map(c => cardCell(c.name, c.printRun, c.photoId)),
      h.gaveCash != null ? cashCell(h.gaveCash, h.gaveSource, h.fromWallet ? 'from wallet' : '') : '',
    ]);
    const gotHtml = side([
      ..._invHistCards(h, 'got').map(c => cardCell(c.name, c.printRun, c.photoId)),
      h.cashAmount != null ? cashCell(h.cashAmount, h.cashSource, h.toWallet ? 'to wallet' : '') : '',
    ]);
    return `<div class="inv-hist-row">
      <span class="inv-hist-kind inv-hist-${h.kind}">${KIND_LABEL[h.kind] || 'LOGGED'}</span>
      ${gaveHtml}
      <span class="inv-hist-arrow">&rarr;</span>
      ${gotHtml}
      ${h.note ? `<span class="inv-hist-note">${escHtml(h.note)}</span>` : ''}
      <span class="inv-move-when">${_invWhen(h.at)}</span>
      <button class="inv-log-del" title="Remove this record" onclick="removeInvHistoryEntry('${escHtml(h.id)}')">&times;</button>
    </div>`;
  }).join('');
}

// ---- Remove history / wallet entries ----
// Trade & sale records are a log — deleting one removes the record only; it
// does NOT restore the card or reverse the wallet (the wallet has its own
// separate entry you can remove independently).
function removeInvHistoryEntry(id) {
  const inv = getInventory();
  const entry = inv.history.find(h => h.id === id);
  if (!entry) return;
  if (!confirm('Remove this sale/trade record? This only deletes the log entry — it won\'t restore the card or change your wallet.')) return;
  inv.history = inv.history.filter(h => h.id !== id);
  saveInventory(inv);
  renderInventory();
}

// Removing a wallet entry reverses its effect on the balance so the log and
// the balance stay consistent. Accepts an id (preferred) or a numeric index
// (legacy entries saved before ids existed).
function removeWalletEntry(ref) {
  const inv = getInventory();
  let idx = -1;
  if (typeof ref === 'number') idx = ref;
  else idx = inv.walletLog.findIndex(e => e.id === ref);
  const entry = inv.walletLog[idx];
  if (!entry) return;
  const delta = Number(entry.delta) || 0;
  const verb = delta >= 0 ? 'add' : 'subtraction';
  if (!confirm(`Remove this wallet ${verb}? Your balance will be adjusted by ${delta >= 0 ? '−' : '+'}${_invMoney(Math.abs(delta)).replace('-', '')} to stay consistent.`)) return;
  // Reverse the entry's effect, but keep the budget from going below $0.
  inv.wallet = Math.max(0, Math.round(((Number(inv.wallet) || 0) - delta) * 100) / 100);
  inv.walletLog.splice(idx, 1);
  saveInventory(inv);
  renderInventory();
}

// ==================== Inventory: Card detail + value graph ====================
let _invDetailChart = null;
let _invDetailId = null;

function openInvDetail(id) {
  const inv = getInventory();
  const item = inv.items.find(i => i.id === id);
  if (!item) return;
  _invDetailId = id;
  _invEnsurePhoto(item.hasPhoto ? item.id : null);
  const photo = getInvPhotos()[item.id];
  const pr = _invFmtPrintRun(item.printRun);
  const paid = Number(item.paid) || 0;
  const val = Number(item.value) || 0;
  const net = val - paid;
  const hist = Array.isArray(item.valueHistory) ? item.valueHistory : [];

  const tags = [
    item.auto ? '<span class="inv-badge inv-badge-auto">AUTO</span>' : '',
    item.mem ? '<span class="inv-badge inv-badge-mem">MEM</span>' : '',
    `<span class="inv-badge inv-badge-loc">&#128205; ${escHtml(item.location)}</span>`,
    (Number(item.qty) || 0) > 1 ? `<span class="inv-badge">x${item.qty}</span>` : '',
  ].filter(Boolean).join(' ');

  const body = document.getElementById('inv-detail-body');
  body.innerHTML = `
    <div class="inv-detail-head">
      <div class="inv-detail-photo">
        ${photo
          ? `<img src="${escHtml(photo)}" alt="${escHtml(item.name)}" onclick="openInvPhotoViewer('${escHtml(item.id)}')" />`
          : '<div class="inv-thumb-placeholder">&#127183;</div>'}
      </div>
      <div class="inv-detail-info">
        <h2 class="inv-detail-name">${escHtml(item.name)}${pr ? ` <span class="inv-printrun">${escHtml(pr)}</span>` : ''}</h2>
        <div class="inv-detail-tags">${tags}</div>
        <div class="inv-detail-pl">
          <div><span class="inv-pl-lbl">Paid</span><span class="inv-pl-neg">${paid > 0 ? '−' + _invMoney(paid).replace('-', '') : '—'}</span></div>
          <div><span class="inv-pl-lbl">Value</span><span class="inv-pl-val">${val > 0 ? _invMoney(val) : '—'}</span></div>
          <div><span class="inv-pl-lbl">Net</span><span class="${net >= 0 ? 'inv-net-pos' : 'inv-net-neg'}">${(paid > 0 || val > 0) ? (net >= 0 ? '+' : '−') + _invMoney(Math.abs(net)).replace('-', '') : '—'}</span></div>
        </div>
        ${item.notes ? `<p class="inv-detail-notes">${escHtml(item.notes).replace(/\n/g, '<br>')}</p>` : ''}
        <button class="inv-act-btn" onclick="openInvItemModal('${escHtml(item.id)}'); closeInvDetail();">Edit card</button>
      </div>
    </div>
    <h3 class="inv-detail-graph-title">Value over time</h3>
    <div class="inv-detail-graph-wrap">
      ${hist.length >= 2
        ? '<canvas id="inv-detail-chart" height="150"></canvas>'
        : '<p class="inv-moves-empty">Update this card\'s market value more than once (Edit card) and the graph will chart it over time.</p>'}
    </div>
    ${hist.length ? `<div class="inv-detail-points">${hist.slice().reverse().map(p =>
      `<div class="inv-detail-point"><span>${_invMoney(p.value)}</span><span class="inv-wallet-when">${_invDateStr(p.at)}</span></div>`
    ).join('')}</div>` : ''}
  `;

  document.getElementById('inv-detail-modal').classList.remove('hidden');

  const detailOpen = () => !document.getElementById('inv-detail-modal').classList.contains('hidden');
  if (hist.length >= 2 && _chartReady(() => { if (detailOpen()) openInvDetail(id); })) {
    const ctx = document.getElementById('inv-detail-chart');
    if (ctx) {
      if (_invDetailChart) { try { _invDetailChart.destroy(); } catch (_) {} }
      _invDetailChart = new Chart(ctx, {
        type: 'line',
        data: {
          labels: hist.map(p => _invDateStr(p.at)),
          datasets: [{
            data: hist.map(p => Number(p.value) || 0),
            borderColor: '#5ece99',
            backgroundColor: 'rgba(94,206,153,0.12)',
            fill: true, tension: 0.25, pointRadius: 3, borderWidth: 2,
          }],
        },
        options: {
          plugins: { legend: { display: false } },
          scales: { y: { ticks: { callback: (v) => '$' + _caNum(v) } } },
          maintainAspectRatio: false,
        },
      });
    }
  }
}

function closeInvDetail() {
  document.getElementById('inv-detail-modal').classList.add('hidden');
  if (_invDetailChart) { try { _invDetailChart.destroy(); } catch (_) {} _invDetailChart = null; }
  _invDetailId = null;
}

function _invDateStr(ts) {
  const d = new Date(ts);
  if (isNaN(d)) return '';
  return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`;
}

// ==================== Inventory: Collection value over time ====================
// Two lines off the same daily snapshots (_invRecordNetWorth):
//   Collection — wallet + total card value, nothing subtracted
//   Profit     — the same figure minus what you paid for the cards
// Chart.js legend entries toggle their line, so you can show either one alone
// or both together by clicking the legend.
const INV_NW_COLOR_TOTAL = '#5ece99';  // brand green — collection value
const INV_NW_COLOR_PROFIT = '#a06ff0'; // purple — validated ΔE 24 vs green under CVD
let _invNetWorthChart = null;
function renderNetWorthChart() {
  const inv = getInventory();
  const nowEl = document.getElementById('inv-networth-now');
  if (nowEl) {
    nowEl.textContent = _invMoney(_invGrossValue(inv));
  }
  const profitEl = document.getElementById('inv-networth-profit');
  if (profitEl) {
    const pv = _invNetWorth(inv);
    profitEl.textContent = _invMoney(pv);
    profitEl.classList.toggle('inv-networth-neg', pv < 0);
  }

  const canvas = document.getElementById('inv-networth-chart');
  const empty = document.getElementById('inv-networth-empty');
  const hist = Array.isArray(inv.netWorthHistory) ? inv.netWorthHistory : [];
  if (!canvas) return;

  if (hist.length >= 2 && !_chartReady(() => renderNetWorthChart()) && !_chartFailed) return;
  if (hist.length < 2 || typeof Chart === 'undefined') {
    if (_invNetWorthChart) { try { _invNetWorthChart.destroy(); } catch (_) {} _invNetWorthChart = null; }
    canvas.classList.add('hidden');
    if (empty) empty.classList.remove('hidden');
    return;
  }
  canvas.classList.remove('hidden');
  if (empty) empty.classList.add('hidden');

  // Text/grid pull from the theme so the chart reads in both light and dark.
  const css = getComputedStyle(document.body);
  const ink = (css.getPropertyValue('--text-secondary') || '#94a3b8').trim();
  const grid = (css.getPropertyValue('--border') || 'rgba(148,163,184,0.15)').trim();

  const line = (label, color, pick) => ({
    label,
    data: hist.map(p => { const n = pick(p); return typeof n === 'number' && isFinite(n) ? n : null; }),
    borderColor: color,
    backgroundColor: color,
    pointBackgroundColor: color,
    fill: false,
    tension: 0.25,
    borderWidth: 2,
    pointRadius: 3,
    pointHoverRadius: 6,
    spanGaps: true, // older points predate the collection-value series
  });

  if (_invNetWorthChart) { try { _invNetWorthChart.destroy(); } catch (_) {} }
  _invNetWorthChart = new Chart(canvas, {
    type: 'line',
    data: {
      labels: hist.map(p => (p.d || '').slice(5)), // MM-DD
      datasets: [
        line('Collection', INV_NW_COLOR_TOTAL, p => Number(p.g)),
        line('Profit', INV_NW_COLOR_PROFIT, p => Number(p.v)),
      ],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          display: true,
          position: 'bottom',
          labels: { color: ink, usePointStyle: true, pointStyle: 'circle', boxWidth: 8, padding: 14 },
        },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${_invMoney(c.parsed.y)}` } },
      },
      scales: {
        x: { display: false },
        y: { ticks: { color: ink, callback: (v) => '$' + _caNum(v) }, grid: { color: grid } },
      },
      maintainAspectRatio: false,
    },
  });
}

// ---- Card analysis (our own sale history for one card) ----
// Only fires for sold results that came from our dataset — everything else
// leaves the modal exactly as it was.
let _caChart = null;
let _caData = null;   // last payload, so the grade dropdown re-renders without refetching
let _caItemId = null; // the sale the open analysis was derived from

// Switch the card history to another parallel of the same card.
//
// The server hands back a representative item id per parallel, so this is the
// same request the modal already makes rather than a fresh search — the
// grouping that decides "same card" stays in one place on the server.
async function _caSwitchParallel(itemId) {
  if (!itemId || itemId === _caItemId) return;
  const sel = document.getElementById('ca-parallel-select');
  if (sel) sel.disabled = true;
  _caSyncCombos();
  try {
    await loadCardAnalysis({ source: 'nflcarddb', itemId, hasAnalysis: true }, { switching: true });
  } catch (_) {
    // Put the dropdown back where it was; the series on screen is still the
    // one it describes.
    const s = document.getElementById('ca-parallel-select');
    if (s) { s.value = _caItemId || s.value; s.disabled = false; }
    _caSyncCombos();
  }
}

// The pickers on screen are combos over the hidden selects; mirror each
// select's options, value, hidden and disabled state onto its combo.
function _caSyncCombos() {
  for (const [comboId, selId] of [['ca-combo-parallel', 'ca-parallel-select'], ['ca-combo-grade', 'ca-grade-select']]) {
    const combo = document.getElementById(comboId);
    const sel = document.getElementById(selId);
    if (!combo || !sel) continue;
    syncComboboxFromSelect(combo);
    combo.classList.toggle('hidden', sel.classList.contains('hidden') || !sel.options.length);
    combo.classList.toggle('cl-combo-disabled', !!sel.disabled);
    const toggle = combo.querySelector('.cl-combo-toggle');
    if (toggle) toggle.disabled = !!sel.disabled;
  }
}

// Only rendered when this card actually sold in more than one parallel —
// a lone dropdown offering the thing already on screen is just clutter.
function _caRenderParallels(data) {
  const sel = document.getElementById('ca-parallel-select');
  if (!sel) return;
  // Every parallel the checklist lists for this card, in checklist order: the
  // sold ones open their own history, the rest show their estimate.
  const cl = Array.isArray(data && data.checklistParallels) ? data.checklistParallels : null;
  if (cl && cl.length > 1 && _caItemId) {
    sel.innerHTML = cl.map((e, i) => e.itemId
      ? `<option value="${escHtml(String(e.itemId))}">${escHtml(_caParallelLabel(e))} (${e.sales})</option>`
      : `<option value="est:${i}">${escHtml(_caParallelLabel(e))} · est. $${_caNum(e.estimate.price)}</option>`).join('');
    sel.value = _caItemId;
    sel.disabled = false;
    sel.onchange = () => {
      const v = sel.value;
      if (v.startsWith('est:')) _caRenderEstimatedView(cl[Number(v.slice(4))]);
      else if (v === _caItemId) _caRenderSoldView();
      else _caSwitchParallel(v);
    };
    sel.classList.remove('hidden');
    _caSyncCombos();
    return;
  }
  const others = Array.isArray(data && data.parallels) ? data.parallels : [];
  if (!others.length || !_caItemId) {
    sel.classList.add('hidden');
    sel.innerHTML = '';
    _caSyncCombos();
    return;
  }
  const currentName = (data.identity && data.identity.parallel) || 'This parallel';
  const all = [
    { name: currentName, sales: data.totalSales || 0, itemId: _caItemId },
    ...others,
  ];
  // Base first, then by how much actually traded. The one on screen sits
  // wherever it belongs rather than being hoisted to the top.
  all.sort((a, b) =>
    (a.name === 'Base' ? -1 : b.name === 'Base' ? 1 : 0) || (b.sales - a.sales));
  sel.innerHTML = all.map(o =>
    `<option value="${escHtml(String(o.itemId))}">${escHtml(o.name)} (${o.sales})</option>`).join('');
  sel.value = _caItemId;
  sel.disabled = false;
  sel.onchange = () => _caSwitchParallel(sel.value);
  sel.classList.remove('hidden');
  _caSyncCombos();
}
let _caSelectedGrade = null;
// Distinct per grade series. Raw and the common grades get fixed hues so a
// grade keeps its colour between cards; anything else cycles the tail.
const CA_COLORS = {
  'Raw': '#94a3b8', 'PSA 10': '#5ece99', 'PSA 9': '#a06ff0',
  'BGS 9.5': '#f2b544', 'SGC 10': '#7fb3ff', 'BGS 9': '#e0655f',
};
const CA_FALLBACK = ['#5ece99', '#a06ff0', '#f2b544', '#7fb3ff', '#e0655f', '#94a3b8'];

// ---- Recommended price ----
// Renders the estimate for the selected grade. How the number was reached is
// always shown: a price built on last week's comps and one built on two-year-old
// comps nudged by a player trend are different claims, and the UI shouldn't
// make them look the same.
const CA_PRICE_METHODS = {
  // Not sold in over a week: its last price, moved by the player's market since.
  'market-adjusted': { label: 'Estimated', how: (e) => `Last sold ${_caSoldAgo(e)} at $${_caNum(e.unadjustedPrice)}${e.compBasis === 'recent-average' ? ` (average of ${e.compCount} sales within three days)` : ''}. Moved ${e.marketPct >= 0 ? 'up' : 'down'} ${Math.abs(e.marketPct)}% with this player's market since then.` },
  // The last comp, or the average of the comps within three days of it.
  'recent-sales': { label: 'Last comp', how: (e) => e.compBasis === 'recent-average'
    ? `Average of the ${e.compCount} sales within three days of the latest, ${_caSoldAgo(e)}.`
    : `The latest sale, ${_caSoldAgo(e)}.` },
  'trend-adjusted': { label: 'Estimated', how: (e) => `No sale since ${_caSoldAgo(e)}. Last sold around $${_caNum(e.unadjustedPrice)}, adjusted ${e.trendPct >= 0 ? 'up' : 'down'} ${Math.abs(e.trendPct)}% for how this player's prices have moved since.${e.trendClamped ? ' The move was capped — the underlying swing was larger than we\'ll apply to one card.' : ''}` },
  'stale-sales': { label: 'Last sold', how: (e) => `Last sold ${_caSoldAgo(e)}; this is its most recent price.` },
  // A checklist parallel this card has not sold in, priced off its sold ones.
  'parallel-ladder': { label: 'Estimated', how: (e) => (e.oneOfOne
      ? `A 1/1 has no comps of its own, so treat the range as the answer. `
      : '') + ({
    ladder: `Priced from this card's own sales and how ${e.parallelName || 'this parallel'} sells against the other parallels across ${e.basedOnCards} cards in this product.`,
    base: `Priced from this card's own sales in its other parallels and how they sell against base in this product.`,
    'line-ladder': `Priced from this card's own sales and how ${e.parallelName || 'this parallel'} sells against the others across ${e.basedOnCards} releases of this product line.`,
    'print-run': `Priced from this card's own sales and how this product's numbered parallels climb as the print run shrinks.`,
    'line-curve': `Priced from this card's own sales and how numbered parallels climb as the print run shrinks across this product line's releases.`,
    'site-curve': `Priced from this card's own sales and how numbered parallels climb as the print run shrinks across every product we track.`,
    unnumbered: `Priced from this card's own sales and how this product's unnumbered parallels typically sell.`,
    'line-unnumbered': `Priced from this card's own sales and how unnumbered parallels typically sell across this product line's releases.`,
  }[e.basis] || `Priced from this card's own sales in its other parallels.`)
    + (e.lifted ? ' Kept above what this card\'s less rare parallels sell for.' : '') },
  'similar-cards': { label: 'Ballpark', how: (e) => `This exact card hasn't sold. Based on ${e.basedOn} sales across ${e.variantCount} other version${e.variantCount === 1 ? '' : 's'} of it — parallels vary a lot, so treat the range as the answer.` },
};

function _caNum(n) {
  const v = Number(n) || 0;
  return v >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 })
                   : v.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

// When this card last sold, as a date and its age from today: "2 days ago
// (Sep 29)". The server's day count runs from the newest sale in the dataset,
// which is a day or two behind the calendar — a sale on that day read "a day
// ago" two days after it.
function _caSoldAgo(e) {
  const iso = e && e.newestSaleDate;
  const n = iso ? _calendarDaysSince(iso) : null;
  if (n == null) return `${_caDaysWord(e && e.newestSaleDays)} ago`;
  const d = new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(n > 300 ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  const ago = n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${_caDaysWord(n)} ago`;
  return `${ago} (${d})`;
}

function _caDaysWord(d) {
  const n = Math.max(0, Math.round(Number(d) || 0));
  if (n <= 1) return 'a day';
  if (n < 31) return `${n} days`;
  if (n < 365) return `${Math.round(n / 30)} months`;
  const y = n / 365;
  return y < 1.6 ? 'over a year' : `over ${Math.floor(y)} years`;
}

// How an estimate for an unsold parallel was reached, step by step, from the
// working the server sends with it: this card's own sales and the base price
// each implies, the parallel's step over base with comps from other cards in
// the product, and the arithmetic — including any lift to stay above a less
// rare parallel. Shown so the method can be checked, not just trusted.
const CA_STEP_BASIS = {
  ladder: (e, w) => `sells at ×${_caFactor(w.factor)} base across ${e.basedOnCards} cards in this product`,
  'line-ladder': (e, w) => `sells at ×${_caFactor(w.factor)} base across ${e.basedOnCards} releases of this product line`,
  'print-run': (e, w) => `×${_caFactor(w.factor)} base, from how this product's numbered parallels climb as the run shrinks`,
  'line-curve': (e, w) => `×${_caFactor(w.factor)} base, from how numbered parallels climb across this product line`,
  'site-curve': (e, w) => `×${_caFactor(w.factor)} base, from how numbered parallels climb across every product we track`,
  unnumbered: (e, w) => `×${_caFactor(w.factor)} base, this product's typical unnumbered parallel`,
  'line-unnumbered': (e, w) => `×${_caFactor(w.factor)} base, this product line's typical unnumbered parallel`,
  base: () => 'is the base card itself',
};
const _caFactor = (f) => (Math.round(Number(f) * 100) / 100).toLocaleString('en-US');
function _caRenderWorkings(estimate) {
  const el = document.getElementById('ca-workings');
  if (!el) return;
  const w = estimate && estimate.workings;
  if (!w) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  const name = escHtml(estimate.parallelName || 'This parallel');
  const anchors = (w.anchors || []).map(a => {
    const how = a.from === 'raw' ? 'raw' : `raw equivalent of its ${escHtml((a.grades || []).join(', ') || 'graded')} sales`;
    return `<li><span class="ca-work-name">${escHtml(a.name)}</span> $${_caNum(a.price)} ${how}`
      + `${a.sales ? ` <span class="ca-work-dim">(${a.sales} sale${a.sales === 1 ? '' : 's'})</span>` : ''}`
      + (a.factor !== 1 ? ` ÷ ${_caFactor(a.factor)} = <strong>$${_caNum(a.level)}</strong> base` : ' = <strong>base</strong>')
      + `</li>`;
  }).join('');
  const start = w.levelFrom === 'card'
    ? `<p><strong>1. This card's own sales</strong>, each moved to its base price along the ladder:</p>`
      + `<ul class="ca-work-list">${anchors}</ul>`
      + `<p>Base price for this card: <strong>$${_caNum(w.level)}</strong>${(w.anchors || []).length > 1 ? ' (the middle of these)' : ''}.</p>`
    : w.levelFrom === 'player'
    ? `<p><strong>1.</strong> No sale of this card yet, so it starts from the player's base price in this product: <strong>$${_caNum(w.level)}</strong>.</p>`
    : `<p><strong>1.</strong> No sale of this card yet, so it starts from a typical card in this product: <strong>$${_caNum(w.level)}</strong>.</p>`;
  const stepFn = CA_STEP_BASIS[estimate.basis] || ((e, x) => `×${_caFactor(x.factor)} base`);
  const examples = (w.examples || []).map(x =>
    `<li><span class="ca-work-name">${escHtml(String(x.card).replace('#', ' #'))}</span> $${_caNum(x.p)} vs $${_caNum(x.r)} base`
    + ` <span class="ca-work-dim">(×${_caFactor(x.p / x.r)})</span></li>`).join('');
  const step = `<p><strong>2. ${name}</strong> ${stepFn(estimate, w)}.</p>`
    + (examples ? `<p class="ca-work-dim">Comps behind that, from other cards in this product (raw medians):</p><ul class="ca-work-list">${examples}</ul>` : '');
  const raw = w.unlifted != null ? w.unlifted : estimate.price;
  let math = `<p><strong>3.</strong> $${_caNum(w.level)} × ${_caFactor(w.factor)} = <strong>$${_caNum(raw)}</strong>.</p>`;
  if (w.liftedAbove) {
    math += `<p>Raised to <strong>$${_caNum(estimate.price)}</strong> to stay above ${escHtml(w.liftedAbove.name)}`
      + ` (${w.liftedAbove.sold ? 'sold' : 'estimated'} at $${_caNum(w.liftedAbove.price)}): a rarer parallel is never priced below a less rare one.</p>`;
  }
  el.innerHTML = `<div class="ca-work-title">How this was priced</div>${start}${step}${math}`;
  el.classList.remove('hidden');
}

function _caRenderPrice(estimate) {
  _caRenderWorkings(estimate);
  const el = document.getElementById('ca-price');
  if (!el) return;
  if (!estimate || estimate.price == null) { el.classList.add('hidden'); el.innerHTML = ''; return; }

  const m = CA_PRICE_METHODS[estimate.method] || { label: 'Estimated', how: () => '' };
  const conf = estimate.confidence || 'low';
  // A range is the honest headline when the estimate isn't built on this card.
  const rangeFirst = estimate.method === 'similar-cards' || !!estimate.oneOfOne;

  const range = (estimate.low != null && estimate.high != null && estimate.low !== estimate.high)
    ? `<span class="ca-price-range">$${_caNum(estimate.low)} – $${_caNum(estimate.high)}</span>` : '';

  el.innerHTML = `
    <div class="ca-price-head">
      <span class="ca-price-label">Recommended price</span>
      <span class="ca-price-conf ${conf}" title="How much to lean on this">${conf} confidence</span>
    </div>
    <div class="ca-price-main">
      ${rangeFirst
        ? `${range}<span class="ca-price-mid">around $${_caNum(estimate.price)}</span>`
        : `<span class="ca-price-value">$${_caNum(estimate.price)}</span>${range}`}
    </div>
    <p class="ca-price-how"><strong>${m.label}.</strong> ${m.how(estimate)}</p>
  `;
  el.classList.remove('hidden');
}

// `keepVisible` is for switching parallels: the section stays put and only its
// series are cleared, so the panel does not collapse and reflow under a finger
// that is still on the dropdown.
function _caReset(keepVisible) {
  const wrap = document.getElementById('card-analysis');
  if (wrap && !keepVisible) wrap.classList.add('hidden');
  if (wrap) wrap.classList.remove('ca-estimated', 'ca-loading');
  if (_caChart) { try { _caChart.destroy(); } catch (_) {} _caChart = null; }
  _caData = null; // don't let one card's series render under the next card
  _caForSale = null;
  _caSelectedGrade = null;
  // Always reopen on Sold rather than the last card's tab — and move the
  // highlight with it, or the next card opens showing Sold content with the
  // For Sale button lit.
  _caTab = 'sold';
  document.querySelectorAll('.ca-tab').forEach(b => {
    const on = b.dataset.catab === 'sold';
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  const listEl = document.getElementById('ca-list-body');
  if (listEl) listEl.innerHTML = '';
  const liveEl = document.getElementById('ca-live');
  if (liveEl) { liveEl.innerHTML = ''; liveEl.classList.add('hidden'); }
  const gradesEl = document.getElementById('ca-grades');
  if (gradesEl) { gradesEl.innerHTML = ''; gradesEl.classList.add('hidden'); }
  // Hidden on every reset: a stale list would offer to switch to parallels of
  // whichever card was open before this one.
  const parSel = document.getElementById('ca-parallel-select');
  if (parSel) { parSel.classList.add('hidden'); parSel.innerHTML = ''; parSel.disabled = false; }
  _caSyncCombos();
  const priceEl = document.getElementById('ca-price');
  if (priceEl) { priceEl.classList.add('hidden'); priceEl.innerHTML = ''; }
  _caRenderWorkings(null);
  renderChartReadout('ca-point', '');
}

async function loadCardAnalysis(item, opts = {}) {
  _caReset(opts.switching);
  // Only our own rows carry an item id we can resolve to a card identity.
  if (!item || item.source !== 'nflcarddb' || !item.itemId) return;
  _caItemId = item.itemId;

  const wrap = document.getElementById('card-analysis');
  const summaryEl = document.getElementById('ca-summary');
  const canvas = document.getElementById('ca-chart');
  if (!wrap || !canvas) return;

  // The result card advertised price history, so show the section straight
  // away rather than leaving a gap where the promised thing should be. It
  // hides again below if the lookup comes back with nothing.
  if (item.hasAnalysis) {
    wrap.classList.remove('hidden');
    if (summaryEl) summaryEl.textContent = 'Loading…';
  }
  // The chart and the sales list animate while they load (see .ca-loading).
  wrap.classList.add('ca-loading');
  const listEl = document.getElementById('ca-list-body');
  if (listEl) listEl.innerHTML = '<div class="ca-skel-row"></div><div class="ca-skel-row"></div><div class="ca-skel-row"></div>';

  let data;
  try {
    const res = await fetch(`/api/card-analysis?itemId=${encodeURIComponent(item.itemId)}`, { cache: 'no-store' });
    data = await safeJson(res);
  } catch (_) { _caReset(); return; }

  // A card with no sales of its own can still carry a similar-variants
  // estimate. Show that alone rather than hiding the section — a ballpark
  // with its reasoning attached beats nothing at all.
  if (data && !data.available && data.estimate) {
    _caReset();
    wrap.classList.remove('hidden');
    // The estimate alone: no chart, and no grade picker left over from the
    // last card opened (it read "Raw (1) $179.95" under a 1/1's estimate).
    wrap.classList.add('ca-estimated');
    const gSel = document.getElementById('ca-grade-select');
    if (gSel) { gSel.innerHTML = ''; gSel.onchange = null; }
    _caSyncCombos();
    if (summaryEl) summaryEl.textContent = data.estimate.parallelName
      ? `Estimated value for ${data.estimate.parallelName}` : 'Estimated value';
    _caRenderPrice(data.estimate);
    return;
  }
  if (!data || !data.available || !Array.isArray(data.grades) || data.grades.length === 0) { _caReset(); return; }

  wrap.classList.remove('hidden');

  _caData = data;
  _caRange = null;   // each card opens on its own default period
  _caRenderParallels(data);
  _caRenderSoldView();
  _caLoadForSale(item.itemId);
}

// The card's own sales: summary, grade picker and chart, from _caData. Also
// how the picker comes back from an estimated parallel to the one on screen.
function _caRenderSoldView() {
  const data = _caData;
  if (!data) return;
  const wrap = document.getElementById('card-analysis');
  if (wrap) wrap.classList.remove('ca-estimated', 'ca-loading');
  const summaryEl = document.getElementById('ca-summary');
  const span = (data.firstSale && data.lastSale && data.firstSale !== data.lastSale)
    ? ` · ${_caDate(data.firstSale)} – ${_caDate(data.lastSale)}`
    : '';
  // A card whose only sales are accepted best offers shows them, and says so:
  // each settled under an asking price nobody published.
  const offers = data.identity && data.identity.offersOnly ? ' · best offers' : '';
  if (summaryEl) summaryEl.textContent = `${data.totalSales.toLocaleString('en-US')} sale${data.totalSales === 1 ? '' : 's'} on record${offers}${span}`;

  // One grade at a time. Raw is the default because it's the widest market and
  // the baseline people reason from; everything else is a click away.
  const sel = document.getElementById('ca-grade-select');
  if (sel) {
    sel.innerHTML = data.grades.map(g =>
      `<option value="${escHtml(g.label)}">${escHtml(g.label)} (${g.sales})</option>`).join('');
    const preferred = data.grades.find(g => g.label === 'Raw') || data.grades[0];
    sel.value = preferred.label;
    sel.disabled = false;
    sel.onchange = () => _caRenderChart(sel.value);
  }
  _caSyncCombos();
  _caRenderChart((data.grades.find(g => g.label === 'Raw') || data.grades[0]).label);
}

// A checklist parallel this card has not sold in: its estimate alone, priced
// off the product's parallel ladder. No chart or sales list — there are no
// sales to draw — and the grade picker says what the figure is for.
function _caRenderEstimatedView(entry) {
  const wrap = document.getElementById('card-analysis');
  if (!wrap || !entry || !entry.estimate) return;
  if (_caChart) { try { _caChart.destroy(); } catch (_) {} _caChart = null; }
  wrap.classList.add('ca-estimated');
  const summaryEl = document.getElementById('ca-summary');
  if (summaryEl) summaryEl.textContent = `Estimated value for ${_caParallelLabel(entry)}`;
  const sel = document.getElementById('ca-grade-select');
  if (sel) {
    sel.innerHTML = '<option value="Raw">Raw · est.</option>';
    sel.value = 'Raw';
    sel.disabled = true;
    sel.onchange = null;
  }
  _caSyncCombos();
  _caRenderPrice({ ...entry.estimate, parallelName: _caParallelLabel(entry) });
  renderChartReadout('ca-point', '');
  const gradesEl = document.getElementById('ca-grades');
  if (gradesEl) gradesEl.classList.add('hidden');
}

// "Price by grade": each grade this card has sold in, most sold first (the
// server's order), with its typical price, range, sales and last sale. The
// grade on the chart is marked; a row switches the chart to its grade.
const _caShortDate = (d) => { const t = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? `${d}T12:00:00` : d); return isNaN(t) ? '' : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
function _caRenderGrades(active) {
  const el = document.getElementById('ca-grades');
  if (!el) return;
  const grades = (_caData && _caData.grades) || [];
  if (!grades.length) { el.innerHTML = ''; el.classList.add('hidden'); return; }
  const money = (v) => (v == null ? '-' : `$${_caNum(v)}`);
  const raw = grades.find(g => g.label === 'Raw');
  el.innerHTML = `<div class="ca-grades-head"><span class="ca-title">Price by grade</span><span class="ca-grades-sub">All sales on record</span></div>
    <table class="ca-grades-table"><thead><tr><th>Grade</th><th class="r">Typical</th><th class="r ca-grades-range">Range</th><th class="r">Sales</th><th class="r">Last sold</th></tr></thead><tbody>${
    grades.slice(0, 8).map(g => {
      const x = raw && g !== raw && raw.median > 0 && g.median > 0 ? g.median / raw.median : null;
      return `<tr class="${g.label === active ? 'on' : ''}" data-grade="${escHtml(g.label)}" tabindex="0" role="button" aria-pressed="${g.label === active}">
        <td class="ca-grades-g">${escHtml(g.label)}${x && x >= 1.5 ? ` <span class="ca-grades-x">${x >= 10 ? Math.round(x) : x.toFixed(1)}x raw</span>` : ''}</td>
        <td class="r"><b>${money(g.median)}</b></td>
        <td class="r ca-grades-range">${g.low != null && g.high != null && g.high !== g.low ? `${money(g.low)}–${money(g.high)}` : '-'}</td>
        <td class="r">${g.sales}</td>
        <td class="r">${g.lastSale ? `${money(g.lastSale.price)} <span class="ca-grades-when">${_caShortDate(g.lastSale.date)}</span>` : '-'}</td></tr>`;
    }).join('')}</tbody></table>`;
  el.classList.remove('hidden');
  const pick = (tr) => {
    const sel = document.getElementById('ca-grade-select');
    if (!tr || !sel || sel.disabled || sel.value === tr.dataset.grade) return;
    sel.value = tr.dataset.grade; _caSyncCombos(); _caRenderChart(sel.value);
  };
  el.onclick = (e) => pick(e.target.closest('tr[data-grade]'));
  el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e.target.closest('tr[data-grade]')); } };
}

const _caParallelLabel = (e) => `${e.name}${e.printRun ? (e.printRun === 1 ? ' 1/1' : ` /${e.printRun}`) : ''}`;

// Draw one grade's price history. Kept separate from the fetch so switching
// grades re-renders from data already in hand.
// The chart's time period (owner, Oct 2026): 7, 30 and 90 days, a year, or
// everything. The price, the change and the sale count above the chart all
// follow it. null = not chosen yet, so each card opens on 30 days when it sold
// on two days or more in them, and on all time when it did not.
const CA_RANGES = [['7', '7D'], ['30', '30D'], ['90', '90D'], ['365', '1Y'], ['all', 'All']];
let _caRange = null;

function _caRangePoints(g, r) {
  if (!g || r === 'all') return (g && g.points) || [];
  const cut = new Date(Date.now() - Number(r) * 864e5).toISOString().slice(0, 10);
  return g.points.filter(p => p.date >= cut);
}

// One period's price, sales and change. The change is the period's start
// against its end, as everywhere on the site: the median of its first sixth
// of days against its last, or its first sale day against its last when
// those overlap. Two sale days at least; one is not a move.
function _caRangeStats(pts) {
  const sales = pts.reduce((a, p) => a + (p.sales || 0), 0);
  const med = (xs) => { const a = xs.slice().sort((x, y) => x - y), m = a.length >> 1; return a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : null; };
  // Each day's median, counted once per sale, so a busy day weighs more.
  const all = []; for (const p of pts) for (let i = 0; i < Math.max(1, p.sales || 1); i++) all.push(p.median);
  const out = { sales, median: med(all), changePct: null, from: null };
  if (pts.length < 2) return out;
  const day = (d) => Date.parse(d + 'T12:00:00Z') / 864e5;
  const first = day(pts[0].date), last = day(pts[pts.length - 1].date);
  const w = Math.max(1, Math.round((last - first) / 6));
  let start = pts.filter(p => day(p.date) < first + w), end = pts.filter(p => day(p.date) > last - w);
  if (!start.length || !end.length || start[start.length - 1].date >= end[0].date) { start = [pts[0]]; end = [pts[pts.length - 1]]; }
  const a = med(start.map(p => p.median)), b = med(end.map(p => p.median));
  if (a > 0 && b > 0) { out.changePct = Math.round(((b - a) / a) * 1000) / 10; out.from = pts[0].date; }
  return out;
}

function _caRenderRange(g) {
  const el = document.getElementById('ca-range');
  if (!el) return;
  el.innerHTML = CA_RANGES.map(([k, t]) => {
    const n = _caRangePoints(g, k).length;
    return `<button type="button" data-range="${k}" class="${k === _caRange ? 'active' : ''}"${n ? '' : ' disabled'}`
      + ` aria-pressed="${k === _caRange}">${t}</button>`;
  }).join('');
  el.onclick = (e) => {
    const b = e.target.closest('button[data-range]');
    if (!b || b.disabled) return;
    _caRange = b.dataset.range;
    _caRenderChart(_caSelectedGrade);
  };
}

function _caRenderChart(label) {
  const canvas = document.getElementById('ca-chart');
  const empty = document.getElementById('ca-chart-empty');
  if (!canvas || !_caData) return;
  const gAll = _caData.grades.find(x => x.label === label) || _caData.grades[0];
  if (_caChart) { try { _caChart.destroy(); } catch (_) {} _caChart = null; }
  if (_caRange === null || (gAll && !_caRangePoints(gAll, _caRange).length)) {
    _caRange = gAll && _caRangePoints(gAll, '30').length >= 2 ? '30' : 'all';
  }
  _caRenderRange(gAll);
  _caRenderGrades(gAll && gAll.label);
  const rangePts = _caRangePoints(gAll, _caRange);
  const rs = _caRangeStats(rangePts);
  const span = { '7': '7d', '30': '30d', '90': '90d', '365': '1y' }[_caRange];
  // The grade, narrowed to the period: its points and its headline figures.
  const g = gAll && { ...gAll, points: rangePts, median: rs.median != null ? Math.round(rs.median * 100) / 100 : gAll.median,
    sales: rs.sales || gAll.sales, changePct: gAll.trendSuppressed ? null : rs.changePct, changeFrom: rs.from };

  // Headline figure for the selected grade only. Median rather than mean:
  // card sales carry big outliers (one graded copy in a raw run drags a mean
  // well above what a typical copy actually sells for).
  const statEl = document.getElementById('ca-stat');
  if (statEl) {
    if (!g) { statEl.innerHTML = ''; }
    else {
      // A suppressed trend says so. The server withholds the percentage when
      // the prices in a group span too wide a range to be one card, and a
      // number that silently vanishes reads as the page being broken — which
      // is roughly how the five-figure percentages it replaced read too.
      const chg = g.changePct != null
        ? `<span class="ca-chg ${g.changePct >= 0 ? 'up' : 'down'}" title="Latest sales against the first in this period${g.changeFrom ? ' (' + escHtml(g.changeFrom) + ')' : ''}">${g.changePct >= 0 ? '+' : ''}${g.changePct}% <small>${span ? 'vs ' + span + ' ago' : 'all time'}</small></span>`
        : g.trendSuppressed
        ? `<span class="ca-chg flat" title="${escHtml(g.trendSuppressed)}">no trend</span>`
        : '';
      statEl.innerHTML =
        `<span class="ca-stat-price">$${g.median.toLocaleString('en-US')}</span>` +
        chg +
        `<span class="ca-stat-n">${g.sales} sale${g.sales === 1 ? '' : 's'}</span>`;
    }
  }

  _caRenderPrice(g && g.estimate);

  // Sales left off the chart as spikes (3x or more of the sales around them).
  const spikeEl = document.getElementById('ca-spikes');
  if (spikeEl) {
    const n = (gAll && gAll.spikesHidden) || 0;
    spikeEl.textContent = n ? `${n} sale${n === 1 ? '' : 's'} at 3× or more of the typical price ${n === 1 ? 'is' : 'are'} left off the chart, as one-off spikes.` : '';
    spikeEl.classList.toggle('hidden', !n);
  }

  _caSelectedGrade = gAll ? gAll.label : null;
  _caSyncTabLabels();
  if (_caTab === 'sold') _caRenderList();

  // Every sale is charted, however few: one sale is a dot, two a line between
  // them. The trend figure above is what is held back on thin data, not the
  // sales themselves.
  if (g && g.points.length && !_chartReady(() => _caRenderChart(label)) && !_chartFailed) return;
  if (!g || !g.points.length || typeof Chart === 'undefined') {
    canvas.classList.add('hidden');
    if (empty) {
      empty.classList.remove('hidden');
      empty.textContent = g
        ? `Only ${g.sales} sale${g.sales === 1 ? '' : 's'} on record for ${g.label} — not enough to chart yet.`
        : 'No sales to chart.';
    }
    return;
  }
  canvas.classList.remove('hidden');
  if (empty) empty.classList.add('hidden');

  const color = CA_COLORS[g.label] || CA_FALLBACK[0];
  const css = getComputedStyle(document.body);
  const ink = (css.getPropertyValue('--text-secondary') || '#94a3b8').trim();
  const grid = (css.getPropertyValue('--border') || 'rgba(148,163,184,0.15)').trim();

  _caChart = new Chart(canvas, {
    type: 'line',
    data: {
      labels: g.points.map(p => p.date.slice(5)),
      datasets: [{
        label: g.label,
        data: g.points.map(p => p.median),
        borderColor: color,
        backgroundColor: color.replace(')', ', 0.12)').replace('rgb', 'rgba'),
        // Few points are drawn larger, so a lone sale is easy to see and tap.
        fill: false, tension: 0.25, borderWidth: 2,
        pointRadius: g.points.length <= 3 ? 5 : 3, pointHoverRadius: 7,
      }],
    },
    options: {
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false }, // the dropdown already names the series
        tooltip: {
          callbacks: {
            label: (c) => {
              const pt = g.points[c.dataIndex];
              return `$${_caNum(c.parsed.y)} · ${pt.sales} sale${pt.sales === 1 ? '' : 's'}`;
            },
          },
        },
      },
      scales: {
        x: { ticks: { color: ink, maxTicksLimit: 6, font: { size: 9 } }, grid: { display: false } },
        // Rounded: a $0.99 card's axis read "$0.9900000000000001" off the
        // float steps Chart.js picks between ticks.
        y: { ticks: { color: ink, callback: (v) => '$' + _caNum(v), font: { size: 9 }, maxTicksLimit: 6 }, grid: { color: grid } },
      },
      maintainAspectRatio: false,
    },
  });

  attachPointReadout(_caChart, 'ca-point', (i) => {
    const pt = g.points[i];
    if (!pt) return '';
    // "median of N sales" rather than "sold for" when the day had more than
    // one — the point is a day's median, not a single sale.
    return `<span class="chart-readout-date">${_caDate(pt.date)}</span>`
      + `<span class="chart-readout-value">$${pt.median.toLocaleString('en-US')}</span>`
      + `<span class="chart-readout-note">${pt.sales === 1
          ? `one ${escHtml(g.label)} sale`
          : `median of ${pt.sales} ${escHtml(g.label)} sales`}</span>`;
  });
}

function _caDate(d) {
  // A bare "2026-09-13" parses as UTC midnight, which is the 12th in every US
  // time zone: the readout said Sep 12 under a point labelled 09-13.
  const t = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? `${d}T12:00:00` : d);
  return isNaN(t) ? '' : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' });
}

// ---- "Available now on eBay" (Oct 2026) ----
// Copies of the card for sale right now, where someone has just looked at
// what it sells for. Most of the site's eBay links went to sold listings,
// which are over: eBay still paid on whatever was bought within a day, but
// that came to $21 a purchase. A live listing can be bought on the spot, at
// the card's own price. Cheapest first, a few at most, and always saying it
// is eBay (EBAY_TAG): the Partner Network requires it.
const LIVE_STRIP_MAX = 3;
function _liveStrip(listings, opts = {}) {
  const rows = (listings || []).filter(r => r && r.itemUrl && parseFloat(r.price) > 0)
    .sort((a, b) => parseFloat(a.price) - parseFloat(b.price)).slice(0, opts.max || LIVE_STRIP_MAX);
  if (!rows.length) return '';
  const more = opts.total > rows.length && opts.moreLabel
    ? `<button type="button" class="live-more">${escHtml(opts.moreLabel)}</button>` : '';
  return `<div class="live-head"><span class="live-title">Available now on eBay</span>${more}</div>
    <div class="live-rows">${rows.map(r => `
      <a class="live-row" href="${escHtml(epnUrl(r.itemUrl))}" target="_blank" rel="noopener sponsored">
        ${r.imageUrl ? `<img class="live-img" src="${escHtml(r.imageUrl)}" alt="" loading="lazy" />` : '<span class="live-img live-noimg">&#127183;</span>'}
        <span class="live-text"><span class="live-name">${escHtml(String(r.title || '').slice(0, 80))}</span>
          <span class="live-meta">${escHtml(r.condition || '')}${EBAY_TAG}</span></span>
        <span class="live-price">${roundMoney(parseFloat(r.price))}</span>
      </a>`).join('')}</div>`;
}

// One row per listing. Shared by both lists so sold and for-sale look alike.
function _caRow(r, right) {
  const thumb = r.imageUrl
    ? `<img class="ca-row-img" src="${escHtml(r.imageUrl)}" alt="" loading="lazy"${_itemAttr(r)} />`
    : `<div class="ca-row-img ca-row-noimg"><span>&#127183;</span></div>`;
  return `<a class="ca-row" href="${escHtml(epnUrl(r.itemUrl))}" target="_blank" rel="noopener">
    ${thumb}
    <span class="ca-row-title">${escHtml(String(r.title || '').slice(0, 95))}${EBAY_TAG}</span>
    <span class="ca-row-right">${right}</span>
  </a>`;
}

// Which list the box is showing, and the for-sale payload once it lands.
// Sold is the default: the section is card history, and it's data we already
// hold, so it paints immediately rather than waiting on eBay.
let _caTab = 'sold';
let _caForSale = null;

function _caSetTab(tab) {
  _caTab = tab;
  document.querySelectorAll('.ca-tab').forEach(b => {
    const on = b.dataset.catab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  _caRenderList();
}

// Keep the tab labels honest about what's behind them, so switching to an
// empty tab is never a surprise.
function _caSyncTabLabels() {
  const g = _caData && _caData.grades.find(x => x.label === _caSelectedGrade);
  const soldBtn = document.getElementById('ca-tab-sold');
  const fsBtn = document.getElementById('ca-tab-forsale');
  if (soldBtn) soldBtn.textContent = g ? `Sold (${g.sales.toLocaleString('en-US')})` : 'Sold';
  if (fsBtn) {
    fsBtn.textContent = _caForSale === null
      ? 'For Sale…'
      : `For Sale (${_caForSale.results.length})`;
  }
}

function _caRenderList() {
  const el = document.getElementById('ca-list-body');
  if (!el) return;

  if (_caTab === 'forsale') {
    if (_caForSale === null) { el.innerHTML = '<p class="ca-list-empty"><span class="load-spinner sm"></span>Checking eBay for active listings…</p>'; return; }
    const rows = _caForSale.results || [];
    el.innerHTML = rows.length
      ? rows.map(r => _caRow(r,
          `<span class="ca-row-price">$${Number(r.price).toFixed(2)}</span>` +
          (r.condition ? `<span class="ca-row-date">${escHtml(r.condition)}</span>` : ''))).join('')
      : '<p class="ca-list-empty">No active listings for this card right now.</p>';
    return;
  }

  const g = _caData && _caData.grades.find(x => x.label === _caSelectedGrade);
  const rows = (g && Array.isArray(g.recent)) ? g.recent : [];
  if (!rows.length) {
    el.innerHTML = `<p class="ca-list-empty">No ${g ? escHtml(g.label) : ''} sales on record.</p>`;
    return;
  }
  const more = g.sales > rows.length
    ? `<p class="ca-list-more">Showing the ${rows.length} most recent of ${g.sales.toLocaleString('en-US')}.</p>` : '';
  el.innerHTML = rows.map(r => _caRow(r,
    `<span class="ca-row-price">$${Number(r.price).toLocaleString('en-US')}</span>` +
    `<span class="ca-row-date">${escHtml(_caDate(r.soldDate))}</span>`)).join('') + more;
}

// Active listings for the same card. Loaded once per card, after the history —
// it's an eBay round-trip and the history shouldn't wait on it.
async function _caLoadForSale(itemId) {
  _caForSale = null;
  _caSyncTabLabels();
  if (_caTab === 'forsale') _caRenderList();
  let data;
  try {
    const res = await fetch(`/api/card-forsale?itemId=${encodeURIComponent(itemId)}`, { cache: 'no-store' });
    data = await safeJson(res);
  } catch (_) { data = null; }
  // A failed lookup and no listings look the same to the user; both mean
  // "nothing to show here", not an error worth surfacing.
  _caForSale = { results: (data && Array.isArray(data.results)) ? data.results : [] };
  _caSyncTabLabels();
  if (_caTab === 'forsale') _caRenderList();
  const live = document.getElementById('ca-live');
  if (live) {
    const html = _liveStrip(_caForSale.results, { total: _caForSale.results.length, moreLabel: `See all ${_caForSale.results.length}` });
    live.innerHTML = html;
    live.classList.toggle('hidden', !html);
    const btn = live.querySelector('.live-more');
    if (btn) btn.addEventListener('click', () => {
      _caSetTab('forsale');
      const list = document.getElementById('ca-list-body');
      if (list) list.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
}

document.querySelectorAll('.ca-tab').forEach(btn => {
  btn.addEventListener('click', () => _caSetTab(btn.dataset.catab));
});

// ---- Open the view the URL actually asks for ----
// /inventory and /stats are served index.html by the SPA fallback, so without
// this the app boots on Search and then rewrites the address bar back to "/" —
// a shared link silently landing somewhere else. The paths were already
// described in switchView as "real, shareable"; this is what makes that true.
(function bootFromPath() {
  try {
    const routes = { '/inventory': 'inventory', '/stats': 'stats', '/play': 'play' };
    // Always route, including at '/'. Routing only when the path named a view
    // left the default view to the markup, and that was two sources of truth:
    // index.html hardcodes <button class="nav-tab active" data-view="search">,
    // while the chrome that tab implies — the Search / Grading Advisor / Scan
    // Card subtab strip — ships hidden and is revealed only by
    // switchView('search'). A first load at '/' never called switchView at
    // all, so Search read as the active tab with its subtabs missing, until you
    // clicked another tab and came back and the strip appeared out of nowhere.
    // switchView is now the only thing that decides what a view looks like.
    const view = routes[window.location.pathname.replace(/\/+$/, '') || '/'] || 'search';
    switchView(view);
  } catch (_) { /* leave the default view alone */ }
})();

// ---- Market Movers email signup (under the market boards) ----
// Posts the address; the server mails a confirmation link, and only a
// confirmed address gets the Monday email.
document.addEventListener('DOMContentLoaded', () => {
  const f = document.getElementById('digest-form');
  if (!f) return;
  const emailEl = document.getElementById('digest-email');
  const btnEl = document.getElementById('digest-btn');
  const msg = document.getElementById('digest-msg');
  const say = (text, cls) => { msg.textContent = text; msg.className = 'digest-msg' + (cls ? ' ' + cls : ''); };
  // Shown only once the server can send email; a form that can only fail is
  // worse than none.
  fetch('/api/digest/status').then(r => safeJson(r)).then(d => {
    if (!d || !d.enabled) return;
    f.dataset.enabled = '1';
    if (_hasSearched()) f.classList.remove('hidden');
  }).catch(() => {});
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = emailEl.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { say('Enter a valid email address.', 'err'); return; }
    btnEl.disabled = true;
    say('Signing you up\u2026');
    try {
      const res = await fetch('/api/digest/subscribe', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, source: 'home' }),
      });
      const data = await safeJson(res);
      if (res.ok && data && data.ok) {
        say(data.status === 'active' ? "You're already signed up. See you Monday!" : 'Almost done: check your inbox for the confirmation link.', 'ok');
        emailEl.value = '';
      } else {
        say((data && data.error) || 'Something went wrong. Please try again.', 'err');
      }
    } catch (_) {
      say('Something went wrong. Please try again.', 'err');
    } finally {
      btnEl.disabled = false;
    }
  });
});

// ?q=<search> opens that sold search: the links in the Market Movers email
// (and any shared link) land on the card they name, not the front page.
// ?prefill=<card> is what every card on the player, set and price-list pages
// links to (owner, Oct 2026): it opens the card in For Sale, searched.
function _setMode(mode) {
  if (mode !== 'sold' && mode !== 'forsale') return;
  currentMode = mode;
  document.querySelectorAll('.mode-tab').forEach(t => t.classList.toggle('active', t.dataset.mode === mode));
  cachedVariants = null;
  updatePriceFilterVisibility();
}
document.addEventListener('DOMContentLoaded', () => {
  let q = '', prefill = '';
  try {
    const p = new URLSearchParams(location.search);
    q = (p.get('q') || '').trim().slice(0, 120);
    prefill = (p.get('prefill') || '').trim().slice(0, 120);
  } catch (_) { return; }
  if ((!q && !prefill) || location.pathname !== '/') return;
  setTimeout(() => {
    if (prefill) _setMode('forsale');
    const term = prefill || q;
    input.value = term;
    addRecentSearch(term);
    fetchDirectSearch(term);
  }, 0);
});

// ---- Card alerts: the header bell and its panel ----
// The server checks eBay's newest listings for each tracked card every half
// hour; new ones are kept on the alert (and emailed when email is set up).
// The bell shows how many are unread; opening the panel marks them seen.
let _alertsCache = null;
function _metaAlertBtn(query) {
  const q = String(query || '').trim();
  if (q.length < 3) return '';
  const on = _alertsCache && _alertsCache.alerts.some(a => a.query.toLowerCase() === q.toLowerCase() && !a.priceThreshold);
  return on
    ? ' <button type="button" class="meta-alert-btn is-on" disabled>&#128276; Tracking</button>'
    : ` <button type="button" class="meta-alert-btn" data-alert-q="${escHtml(q)}">&#128276; Alert me when listed</button>`;
}
async function createCardAlert(query, priceCondition = null, priceThreshold = null) {
  if (!getCurrentUser() || !getSessionToken()) { showLogin(); return false; }
  try {
    const res = await authFetch('/api/alerts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, label: query, priceCondition, priceThreshold }),
    });
    const data = await safeJson(res);
    if (res.status === 401) { showLogin(); return false; }
    if (!res.ok) { window.alert((data && data.error) || 'Could not track that card'); return false; }
    if (data && data.alerts) _alertsCache = data;
    return true;
  } catch (_) {
    window.alert('Network error. Try again.');
    return false;
  }
}
async function _fetchAlerts() {
  if (!getSessionToken()) return null;
  try {
    const res = await authFetch('/api/alerts', { cache: 'no-store' });
    if (!res.ok) return null;
    _alertsCache = await safeJson(res);
    return _alertsCache;
  } catch (_) { return null; }
}
async function refreshAlertsBadge() {
  const badge = document.getElementById('alerts-badge');
  const data = await _fetchAlerts();
  if (!badge) return data;
  const n = data ? data.alerts.reduce((t, a) => t + (a.unread || 0), 0) : 0;
  badge.textContent = n > 99 ? '99+' : String(n);
  badge.classList.toggle('hidden', !n);
  return data;
}
function _renderAlerts(data) {
  const list = document.getElementById('alerts-list');
  const note = document.getElementById('alerts-email-note');
  if (note) note.textContent = data && data.emailEnabled && data.email ? ` and we email ${data.email}` : '';
  if (!list) return;
  if (!data || !data.alerts.length) {
    list.innerHTML = '<p class="alerts-empty">No alerts yet. Track a card above, or tap &#128276; on a search or checklist.</p>';
    return;
  }
  const money = (p) => p != null && p !== '' ? '$' + Number(p).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '';
  list.innerHTML = data.alerts.map(a => {
    const cond = a.priceThreshold ? ` · ${a.priceCondition === 'below' ? 'at or below' : 'at or above'} ${money(a.priceThreshold)}` : '';
    const checked = a.lastChecked ? `checked ${new Date(a.lastChecked).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'first check within half an hour';
    const finds = (a.found || []).map((f, i) => `
      <li class="alert-find${i < (a.unread || 0) ? ' is-new' : ''}"><a href="${escHtml(epnUrl(f.itemUrl))}" target="_blank" rel="noopener">
        ${f.imageUrl ? `<img src="${escHtml(f.imageUrl)}" alt="" loading="lazy">` : '<span class="alert-noimg"></span>'}
        <span class="alert-find-title">${escHtml(f.title)}${EBAY_TAG}</span>
        <span class="alert-find-price">${escHtml(money(f.price))}</span></a></li>`).join('');
    return `<div class="alert-item" data-id="${escHtml(a.id)}">
      <div class="alert-head">
        <div class="alert-title">${escHtml(a.label)}${a.unread ? `<span class="alert-new">${a.unread} new</span>` : ''}
          <div class="alert-sub">${escHtml(checked + cond)}</div></div>
        <button class="alert-del" data-del="${escHtml(a.id)}" title="Stop tracking" aria-label="Stop tracking">&times;</button>
      </div>
      ${finds ? `<ul class="alert-finds">${finds}</ul>` : ''}
    </div>`;
  }).join('');
}
async function showAlerts() {
  if (!getCurrentUser() || !getSessionToken()) { showLogin(); return; }
  document.getElementById('alerts-overlay').classList.remove('hidden');
  _renderPushRow();
  const data = await _fetchAlerts();
  _renderAlerts(data);
  if (data && data.alerts.some(a => a.unread)) {
    authFetch('/api/alerts/seen', { method: 'POST' }).catch(() => {});
    const badge = document.getElementById('alerts-badge');
    if (badge) badge.classList.add('hidden');
  }
}
function closeAlerts() { document.getElementById('alerts-overlay').classList.add('hidden'); }

document.addEventListener('DOMContentLoaded', () => {
  const overlay = document.getElementById('alerts-overlay');
  if (overlay) overlay.addEventListener('click', (e) => { if (e.target === overlay) closeAlerts(); });
  const list = document.getElementById('alerts-list');
  if (list) list.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    if (!del) return;
    const res = await authFetch(`/api/alerts/${encodeURIComponent(del.dataset.del)}`, { method: 'DELETE' }).catch(() => null);
    const data = res && res.ok ? await safeJson(res) : null;
    if (data && data.alerts) { _alertsCache = data; _renderAlerts(data); } else { _renderAlerts(await _fetchAlerts()); }
  });
  const f = document.getElementById('alerts-form');
  if (f) f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('alerts-error');
    const q = document.getElementById('alerts-query').value.trim();
    const cond = document.getElementById('alerts-cond').value || null;
    const price = document.getElementById('alerts-price').value;
    err.classList.add('hidden');
    if (q.length < 3) { err.textContent = 'Enter a card to track.'; err.classList.remove('hidden'); return; }
    if (cond && !(parseFloat(price) > 0)) { err.textContent = 'Enter a price for that condition.'; err.classList.remove('hidden'); return; }
    const res = await authFetch('/api/alerts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: q, label: q, priceCondition: cond, priceThreshold: cond ? parseFloat(price) : null }),
    }).catch(() => null);
    const data = res ? await safeJson(res) : null;
    if (!res || !res.ok) { err.textContent = (data && data.error) || 'Could not track that card.'; err.classList.remove('hidden'); return; }
    f.reset();
    // Drawn from the saved list the server sends back, not a second read.
    _alertsCache = data;
    _renderAlerts(data);
  });
  // "Alert me when listed" on a search's result line.
  const metaEl = document.getElementById('search-meta');
  if (metaEl) metaEl.addEventListener('click', async (e) => {
    const b = e.target.closest('.meta-alert-btn[data-alert-q]');
    if (!b) return;
    b.disabled = true;
    if (await createCardAlert(b.dataset.alertQ)) {
      b.outerHTML = '<button type="button" class="meta-alert-btn is-on" disabled>&#128276; Tracking</button>';
    } else {
      b.disabled = false;
    }
  });
  // The bell's count: now, and every five minutes while the page is open.
  refreshAlertsBadge();
  setInterval(() => { if (!document.hidden) refreshAlertsBadge(); }, 5 * 60 * 1000);
  // The alert email's "Manage your alerts" link.
  try { if (new URLSearchParams(location.search).get('view') === 'alerts') setTimeout(showAlerts, 0); } catch (_) {}
  // The affiliate dashboard's "My Account > Partner program" link.
  try { const acc = new URLSearchParams(location.search).get('account'); if (acc === 'partner' && getSessionToken()) setTimeout(() => openAccount('partner'), 0); } catch (_) {}
});

// ===== Phone notifications for alerts (owner, Oct 2026) =====
// A row in the alerts panel turns on push for this device; the server sends
// one when an alert finds a listing (web-push-core.js). iPhones only allow it
// from the home-screen app, so there the row points at the install steps.
function _pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
function _keyBytes(b64) {
  const s = b64.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}
async function _pushReg() {
  // ready never settles when the worker failed to register; don't hang on it.
  return Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(() => r(null), 4000))]);
}
async function _pushServerKey() {
  const r = await fetch('/api/push/key').catch(() => null);
  const j = r && r.ok ? await safeJson(r) : null;
  return j && j.publicKey;
}
async function _pushState() {
  if (_installOS() === 'ios' && !_isInstalled()) return { state: 'ios-install' };
  if (!_pushSupported()) return { state: 'unsupported' };
  if (Notification.permission === 'denied') return { state: 'denied' };
  const reg = await _pushReg();
  if (!reg) return { state: 'unsupported' };
  const sub = await reg.pushManager.getSubscription().catch(() => null);
  return { state: sub && Notification.permission === 'granted' ? 'on' : 'off', reg, sub };
}
function _sameKey(sub, key) {
  try {
    const a = new Uint8Array(sub.options.applicationServerKey), b = _keyBytes(key);
    return a.length === b.length && a.every((v, i) => v === b[i]);
  } catch (_) { return true; } // can't tell: leave it be
}
async function _pushSend(sub) {
  const res = await authFetch('/api/push/subscribe', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }),
  }).catch(() => null);
  return !!(res && res.ok);
}
async function _renderPushRow(note) {
  const row = document.getElementById('push-row');
  if (!row) return;
  const st = await _pushState();
  // Keep the server in step with this device: the account may have changed,
  // or the server's keys (then the old subscription can't be sent to).
  if (st.state === 'on') {
    const key = await _pushServerKey();
    if (key && !_sameKey(st.sub, key)) {
      try { await st.sub.unsubscribe(); st.sub = await st.reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: _keyBytes(key) }); } catch (_) {}
    }
    _pushSend(st.sub);
  }
  const bell = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>';
  const html = {
    on: `<span class="push-ico on">${bell}</span><div class="push-text"><strong>Notifications on</strong><span>${note || 'This device gets a ping when a tracked card is listed.'}</span></div>
         <div class="push-btns"><button type="button" class="push-btn ghost" onclick="pushTest()">Test</button><button type="button" class="push-btn ghost" onclick="pushOff()">Turn off</button></div>`,
    off: `<span class="push-ico">${bell}</span><div class="push-text"><strong>Get notified on this device</strong><span>${note || 'A ping the moment a tracked card is listed.'}</span></div>
          <div class="push-btns"><button type="button" class="push-btn" onclick="pushOn()">Turn on</button></div>`,
    denied: `<span class="push-ico">${bell}</span><div class="push-text"><strong>Notifications are blocked</strong><span>Allow notifications for thecardhuddle.com in your browser's site settings, then reopen this panel.</span></div>`,
    'ios-install': `<span class="push-ico">${bell}</span><div class="push-text"><strong>Want alerts on your iPhone?</strong><span>iPhones send notifications from the home-screen app. Add it, open it from there, and turn them on here.</span></div>
          <div class="push-btns"><button type="button" class="push-btn" onclick="closeAlerts(); openInstallApp('push')">How to add it</button></div>`,
  }[st.state];
  row.innerHTML = html || '';
  row.classList.toggle('hidden', !html);
}
async function pushOn() {
  const btn = document.querySelector('#push-row .push-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Turning on…'; }
  try {
    // Asked from the tap itself: iPhones refuse the prompt otherwise.
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { _installTrack('push_denied', { os: _installOS() }); return _renderPushRow(); }
    const [reg, key] = await Promise.all([_pushReg(), _pushServerKey()]);
    if (!reg || !key) throw new Error('unavailable');
    const old = await reg.pushManager.getSubscription();
    if (old && !_sameKey(old, key)) await old.unsubscribe();
    const sub = (old && _sameKey(old, key) && old) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: _keyBytes(key) });
    if (!(await _pushSend(sub))) throw new Error('save failed');
    _installTrack('push_on', { os: _installOS(), installed: _isInstalled() });
    _renderPushRow('All set! Tap Test to see one.');
  } catch (_) {
    _renderPushRow("Couldn't turn them on just now. Try again in a moment.");
  }
}
async function pushOff() {
  const st = await _pushState();
  if (st.sub) {
    await authFetch('/api/push/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: st.sub.endpoint }) }).catch(() => {});
    await st.sub.unsubscribe().catch(() => {});
  }
  _installTrack('push_off', {});
  _renderPushRow('Turned off. You can turn them back on any time.');
}
async function pushTest() {
  const res = await authFetch('/api/push/test', { method: 'POST' }).catch(() => null);
  const j = res ? await safeJson(res) : null;
  _renderPushRow(res && res.status === 429 ? 'Give it a few seconds between tests.'
    : j && j.sent ? 'Test sent! It should pop up in a few seconds.' : "That one didn't go through. Try turning notifications off and on.");
}
// Signing out: this device should stop getting that account's alerts.
async function _pushForgetDevice(token) {
  try {
    if (!_pushSupported()) return;
    const reg = await _pushReg();
    const sub = reg && await reg.pushManager.getSubscription();
    if (!sub) return;
    await fetch('/api/push/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
    await sub.unsubscribe();
  } catch (_) {}
}

// ===== Get the app (owner, Oct 2026) =====
// The site installs as a full-screen app (manifest.json + sw.js). Chrome and
// Edge hand us a one-tap install (beforeinstallprompt); iPhones and the other
// browsers can't be prompted, so they get the steps instead. The menu always
// offers it until installed; phones also get one quiet banner, a few seconds
// into a second visit, that "Not now" puts away for three weeks.
const INSTALL_SNOOZE_MS = 21 * 24 * 3600 * 1000;
let _installPrompt = null;
function _isInstalled() {
  try { if (window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: fullscreen)').matches) return true; } catch (_) {}
  return window.navigator.standalone === true;
}
function _installOS() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'desktop';
}
function _installTrack(name, extra) {
  if (typeof gtag === 'function') { try { gtag('event', name, extra || {}); } catch (_) {} }
}
function _lsGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
function _lsSet(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // we show our own button rather than Chrome's mini-bar
  _installPrompt = e;
  _syncInstallUI();
});
window.addEventListener('appinstalled', () => {
  _installPrompt = null;
  _lsSet('chInstalled', '1');
  _installTrack('app_installed', { os: _installOS() });
  closeInstallApp();
  _syncInstallUI();
});

function _syncInstallUI() {
  const installed = _isInstalled();
  const nav = document.getElementById('nav-install');
  // Desktop browsers without a one-tap install have no home screen to add to.
  if (nav) nav.classList.toggle('hidden', installed || (_installOS() === 'desktop' && !_installPrompt));
  const now = document.getElementById('install-now');
  if (now) now.classList.toggle('hidden', !_installPrompt);
  if (installed) document.getElementById('install-hint')?.classList.add('hidden');
}

function openInstallApp(source) {
  _installTrack('install_open', { source, os: _installOS(), prompt: !!_installPrompt });
  document.getElementById('install-hint')?.classList.add('hidden');
  // Where Chrome can install in one tap, the banner's button just does it.
  if (_installPrompt && source === 'banner') { installNow(); return; }
  const sheet = document.getElementById('install-sheet');
  if (!sheet) return;
  setInstallTab(_installOS() === 'android' ? 'android' : 'ios');
  document.getElementById('install-phone-label')?.classList.toggle('hidden', _installOS() !== 'desktop');
  _syncInstallUI();
  sheet.classList.remove('hidden');
  document.documentElement.classList.add('install-open');
}
function closeInstallApp() {
  document.getElementById('install-sheet')?.classList.add('hidden');
  document.documentElement.classList.remove('install-open');
}
function setInstallTab(os) {
  document.querySelectorAll('.install-tabs [data-os]').forEach(b => b.setAttribute('aria-selected', b.dataset.os === os ? 'true' : 'false'));
  document.querySelectorAll('.install-steps[data-os]').forEach(el => el.classList.toggle('hidden', el.dataset.os !== os));
}
async function installNow() {
  const p = _installPrompt;
  if (!p) { openInstallApp('fallback'); return; }
  _installPrompt = null; // a prompt can be shown only once
  try {
    p.prompt();
    const choice = await p.userChoice;
    _installTrack('install_choice', { outcome: choice && choice.outcome });
    if (choice && choice.outcome === 'dismissed') _lsSet('chInstallSnooze', String(Date.now()));
  } catch (_) {}
  closeInstallApp();
  _syncInstallUI();
}
function dismissInstallHint() {
  document.getElementById('install-hint')?.classList.add('hidden');
  _lsSet('chInstallSnooze', String(Date.now()));
  _installTrack('install_hint_dismiss', { os: _installOS() });
}

(function initInstallHint() {
  const visits = (parseInt(_lsGet('chVisits') || '0', 10) || 0) + 1;
  _lsSet('chVisits', String(visits));
  const start = () => {
    _syncInstallUI();
    if (_isInstalled() || _installOS() === 'desktop') return;
    if (visits < 2 || _lsGet('chInstalled') === '1' || !_hasSearched()) return;
    const snoozed = parseInt(_lsGet('chInstallSnooze') || '0', 10) || 0;
    if (Date.now() - snoozed < INSTALL_SNOOZE_MS) return;
    setTimeout(function show(tries) {
      // Never over a dialog, the login, or an open menu; try again shortly.
      const busy = document.querySelector('.login-overlay:not(.hidden), .settings-overlay:not(.hidden), .modal-overlay:not(.hidden), .install-sheet:not(.hidden), .nav-bar.menu-open, #tour:not(.hidden), #sports-picker:not(.hidden), #survey-banner:not(.hidden)');
      if (busy) { if ((tries || 0) < 10) setTimeout(() => show((tries || 0) + 1), 6000); return; }
      document.getElementById('install-hint')?.classList.remove('hidden');
      _installTrack('install_hint_show', { os: _installOS() });
    }, 5000);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
document.addEventListener('keydown', (e) => {
  const s = document.getElementById('install-sheet');
  if (e.key === 'Escape' && s && !s.classList.contains('hidden')) closeInstallApp();
});

// ---- Frame stall watch (owner, Oct 2026) ----
// "The spinner freezes, and in other places too", on the owner's iPad, where
// the test browser here cannot follow. On the owner's own account only, for
// 20 minutes after each page load, this notes every moment the page stopped
// drawing for 250ms or more, what was on screen and what had just started,
// and sends them to /api/diag/stalls. Visitors never run it.
// A function declaration on window, so a mark made while the page is still
// starting up (before this code runs) is safe.
function _diagMark(what) {
  const at = performance.now();
  window.__diag = { what, at };
  // The last few, so a stall shows the steps that led into it.
  (window.__diagTrail = window.__diagTrail || []).push([what, at]);
  if (window.__diagTrail.length > 8) window.__diagTrail.shift();
}
(function stallWatch() {
  let owner = false;
  try { owner = _noAffiliate() && !!getSessionToken(); } catch (_) { owner = false; }
  if (!owner || typeof requestAnimationFrame !== 'function') return;
  const until = performance.now() + 20 * 60 * 1000;
  const batch = [];
  let last = performance.now();
  const shown = (sel) => { const el = document.querySelector(sel); return !!(el && !el.classList.contains('hidden') && el.offsetParent !== null); };
  const tick = (now) => {
    const gap = now - last; last = now;
    if (gap >= 250 && !document.hidden && batch.length < 200) {
      const tab = document.querySelector('.nav-tab.active');
      batch.push({ t: Math.round(now), gap: Math.round(gap), view: (tab && tab.dataset.view) || '', what: (window.__diag || {}).what || 'load',
        since: Math.round(now - ((window.__diag || {}).at || 0)), loading: shown('#loading'), modal: shown('#card-modal'), ai: shown('#hai'),
        trail: (window.__diagTrail || []).map(([w, at]) => `${w}@${Math.round(at - (now - gap))}`).join(' ') });
    }
    if (now < until) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  document.addEventListener('visibilitychange', () => { last = performance.now(); });
  // Writes to the phone's storage block the page while they run; note the slow ones.
  try {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      const t = performance.now(); const r = set.call(this, k, v); const d = performance.now() - t;
      if (d >= 30 && batch.length < 200) batch.push({ t: Math.round(t), gap: Math.round(d), what: 'storage', err: `${k} ${String(v).length} chars` });
      return r;
    };
  } catch (_) { /* storage not wrappable: skipped */ }
  window.addEventListener('error', (e) => { if (batch.length < 200) batch.push({ t: Math.round(performance.now()), gap: 0, what: 'error', err: String((e && e.message) || e) }); });
  const send = () => {
    if (!batch.length) return;
    const body = JSON.stringify({ token: getSessionToken(), ua: navigator.userAgent, stalls: batch.splice(0, 60) });
    try {
      if (navigator.sendBeacon) navigator.sendBeacon('/api/diag/stalls', new Blob([body], { type: 'application/json' }));
      else fetch('/api/diag/stalls', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true });
    } catch (_) { /* a lost batch is fine */ }
  };
  setInterval(send, 30000);
  window.addEventListener('pagehide', send);
})();

_mountHomeAd();
