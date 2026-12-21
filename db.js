/**
 * Persistent storage module.
 *
 * Three backends, picked at runtime:
 *   - Cloudflare Workers + KV bound: reads/writes go to Cloudflare KV.
 *     KV is async, so we preload all known keys into an in-memory cache on
 *     first request (connectDB(env)). After that, reads are sync from cache
 *     and writes update the cache synchronously while firing async KV puts.
 *   - Cloudflare Workers without KV: in-memory cache only (data lost on
 *     cold start). Same shape as before — non-fatal, just non-persistent.
 *   - Node.js (local / VPS): JSON files on disk + in-memory cache.
 */

const path = require('path');

let fs = null;
try { fs = require('fs'); } catch (_) { /* Workers environment */ }

// Every storage key the server uses. connectDB preloads all of these from KV
// in parallel on first request so subsequent loadData calls are synchronous.
const KNOWN_KEYS = ['users', 'sessions', 'subscriptions', 'alerts', 'priceHistory', 'apiCallLog', 'feedback', 'community', 'floorIndex', 'dms', 'news'];

const cache = {};
// When each preloaded key was last read from KV or written here (ms).
const loadedAt = {};
let kv = null;          // Cloudflare KV namespace binding (set by connectDB)
let nflDb = null;      // NflCardDB Cloudflare D1 binding (set by connectDB)
let assets = null;     // Cloudflare ASSETS binding (set by connectDB)
let ai = null;         // Workers AI binding (set by connectDB)
let gameDays = null;   // One of One: the GameDay Durable Object namespace (set by connectDB)
let photos = null;     // Cloudflare R2 bucket for archived listing photos
let kvReady = false;    // true after preload completes

async function connectDB(env) {
  // Stash the NflCardDB D1 binding if present. Unlike secrets, bindings are
  // objects, so worker.js's string-only copy into process.env never sees them —
  // they have to be captured here, off the env object itself.
  if (env && env.NFLDB) {
    nflDb = env.NFLDB;
    console.log('[DB] NflCardDB D1 binding attached');
  }

  // The assets binding, so large read-only data can be fetched rather than
  // bundled. A Worker compiles its whole script before serving anything, so a
  // megabyte of JSON reachable from server.js is a megabyte compiled on every
  // cold start — that took the site down with error 1102.
  if (env && env.ASSETS) assets = env.ASSETS;

  // R2 bucket holding copies of eBay listing photos. Optional: absent in local
  // Node and on any deploy predating the bucket, and every caller treats a
  // missing binding as "no archive" rather than an error.
  if (env && env.PHOTOS) photos = env.PHOTOS;
  // Workers AI, for Card Huddle for Business answers. Optional like the rest.
  if (env && env.AI) ai = env.AI;
  // One of One's day counter (worker.js GameDay). Absent on Node and in tests,
  // where server.js keeps the day in memory instead.
  if (env && env.GAME_DAY) gameDays = env.GAME_DAY;

  // Stash the KV binding if present. env is only available on Workers.
  if (env && env.KV) {
    kv = env.KV;
    globalThis.__KV_BOUND = true;
    if (!kvReady) {
      try {
        const results = await Promise.all(
          KNOWN_KEYS.map(async (key) => {
            const value = await kv.get(key, 'json');
            return [key, value];
          })
        );
        for (const [key, value] of results) {
          if (value !== null && value !== undefined) cache[key] = value;
          loadedAt[key] = Date.now();
        }
        kvReady = true;
        console.log(`[DB] Loaded ${results.filter(r => r[1] !== null).length}/${KNOWN_KEYS.length} keys from Cloudflare KV`);
      } catch (err) {
        console.error('[DB] KV preload failed, falling back to in-memory only:', err && err.message);
        kv = null;
      }
    }
    return null;
  }

  if (fs) {
    console.log('[DB] file-based storage active');
  } else {
    console.log('[DB] in-memory cache only (no KV binding, no fs — data will not persist)');
  }
  return null;
}

function loadData(name, filePath, defaultValue) {
  if (cache[name] !== undefined) {
    return JSON.parse(JSON.stringify(cache[name]));
  }

  if (fs && filePath) {
    try {
      if (fs.existsSync(filePath)) {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        cache[name] = data;
        return data;
      }
    } catch (e) {
      console.error(`[DB] Error loading ${name} from file:`, e.message);
    }
  }

  return typeof defaultValue === 'function' ? defaultValue() : JSON.parse(JSON.stringify(defaultValue));
}

function saveData(name, filePath, data) {
  cache[name] = JSON.parse(JSON.stringify(data));
  loadedAt[name] = Date.now();

  if (fs && filePath) {
    try {
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    } catch (e) {
      console.error(`[DB] Error saving ${name} to file:`, e.message);
    }
  }

  // Async-write to KV. Route handlers still don't block, but we hand the
  // promise to ctx.waitUntil so Cloudflare doesn't kill the write when the
  // response is sent. Without this, every register/saveData "succeeded"
  // but the data never actually persisted, so accounts disappeared on
  // every cold start / deploy.
  if (kv) {
    const promise = kv.put(name, JSON.stringify(data)).catch(err =>
      console.error(`[DB] KV put ${name} failed:`, err && err.message)
    );
    if (typeof globalThis.__kvWaitUntil === 'function') {
      globalThis.__kvWaitUntil(promise);
    }
  }
}

// Per-user data blobs. Keyed `userdata:<username>` in KV. Async because we
// don't preload these on startup (could be thousands of users); each request
// hits KV directly. For local file mode each user gets their own JSON file
// under data/userdata/<username>.json so the on-disk layout stays sane.
// `__dirname` is undefined in Cloudflare Workers, so resolve lazily and only
// when a filesystem-backed code path actually runs (it never does on CF).
function _userDataDir() {
  const base = (typeof __dirname !== 'undefined') ? __dirname : '.';
  return path.join(base, 'data', 'userdata');
}

async function loadUserData(username) {
  if (!username) return {};
  const safe = String(username).toLowerCase();
  if (!/^[a-z0-9_.-]+$/.test(safe)) return {};
  const key = `userdata:${safe}`;
  if (kv) {
    try {
      const value = await kv.get(key, 'json');
      return value || {};
    } catch (err) {
      console.error(`[DB] KV get ${key} failed:`, err && err.message);
      return {};
    }
  }
  if (fs) {
    const dir = _userDataDir();
    const filePath = path.join(dir, `${safe}.json`);
    try {
      if (fs.existsSync(filePath)) {
        return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      }
    } catch (e) {
      console.error(`[DB] Error loading ${key} from file:`, e.message);
    }
  }
  return {};
}

async function saveUserData(username, data) {
  if (!username) return;
  const safe = String(username).toLowerCase();
  if (!/^[a-z0-9_.-]+$/.test(safe)) return;
  const key = `userdata:${safe}`;
  if (kv) {
    try {
      await kv.put(key, JSON.stringify(data));
    } catch (err) {
      console.error(`[DB] KV put ${key} failed:`, err && err.message);
    }
  }
  if (fs) {
    const dir = _userDataDir();
    const filePath = path.join(dir, `${safe}.json`);
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    } catch (e) {
      console.error(`[DB] Error saving ${key} to file:`, e.message);
    }
  }
}

// Erase a user's synced blob entirely. Used by account deletion, which has to
// actually remove the data rather than blank it — a stored empty object is
// still a record of the account.
async function deleteUserData(username) {
  if (!username) return;
  const safe = String(username).toLowerCase();
  if (!/^[a-z0-9_.-]+$/.test(safe)) return;
  const key = `userdata:${safe}`;
  if (kv) {
    try { await kv.delete(key); }
    catch (err) { console.error(`[DB] KV delete ${key} failed:`, err && err.message); }
  }
  if (fs) {
    const filePath = path.join(_userDataDir(), `${safe}.json`);
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); }
    catch (e) { console.error(`[DB] Error deleting ${key} from file:`, e.message); }
  }
}

// ---- Per-user inventory photos ----
// Card photos are too big for the 1MB userdata blob, so each one gets its own
// KV key: `invphoto:<username>:<photoId>`. Async, no preload (a collector may
// have hundreds). Mirrors the loadUserData shape. On local file mode each
// user's photos live under data/userphotos/<username>/<photoId>.json.
function _safeName(s) {
  const v = String(s == null ? '' : s).toLowerCase();
  return /^[a-z0-9_.-]+$/.test(v) ? v : null;
}

function _userPhotoDir(username) {
  const base = (typeof __dirname !== 'undefined') ? __dirname : '.';
  return path.join(base, 'data', 'userphotos', username);
}

async function loadUserPhoto(username, photoId) {
  const user = _safeName(username);
  const id = _safeName(photoId);
  if (!user || !id) return null;
  const key = `invphoto:${user}:${id}`;
  if (kv) {
    try { return await kv.get(key); } // stored as a plain string (data URL)
    catch (err) { console.error(`[DB] KV get ${key} failed:`, err && err.message); return null; }
  }
  if (fs) {
    const filePath = path.join(_userPhotoDir(user), `${id}.txt`);
    try { if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf-8'); }
    catch (e) { console.error(`[DB] Error loading ${key} from file:`, e.message); }
  }
  return null;
}

async function saveUserPhoto(username, photoId, dataUrl) {
  const user = _safeName(username);
  const id = _safeName(photoId);
  if (!user || !id || !dataUrl) return;
  const key = `invphoto:${user}:${id}`;
  if (kv) {
    try { await kv.put(key, String(dataUrl)); }
    catch (err) { console.error(`[DB] KV put ${key} failed:`, err && err.message); }
  }
  if (fs) {
    const dir = _userPhotoDir(user);
    const filePath = path.join(dir, `${id}.txt`);
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(filePath, String(dataUrl));
    } catch (e) { console.error(`[DB] Error saving ${key} to file:`, e.message); }
  }
}

async function deleteUserPhoto(username, photoId) {
  const user = _safeName(username);
  const id = _safeName(photoId);
  if (!user || !id) return;
  const key = `invphoto:${user}:${id}`;
  if (kv) {
    try { await kv.delete(key); }
    catch (err) { console.error(`[DB] KV delete ${key} failed:`, err && err.message); }
  }
  if (fs) {
    const filePath = path.join(_userPhotoDir(user), `${id}.txt`);
    try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); }
    catch (e) { console.error(`[DB] Error deleting ${key} from file:`, e.message); }
  }
}

// ---- Lightweight TTL cache (Cloudflare KV-backed) ----
// Separate from the preloaded app-state cache above: this is a short-lived,
// self-expiring cache for things like eBay API responses, shared across all
// worker isolates so a traffic spike doesn't re-hit the upstream once per
// isolate. No-op when KV isn't bound (local Node dev) — callers just see a
// miss and fetch fresh.
async function cacheGet(key) {
  if (!kv) return null;
  try { return await kv.get(key, 'json'); } catch (_) { return null; }
}
function cachePut(key, value, ttlSeconds) {
  if (!kv) return;
  try {
    const ttl = Math.max(60, ttlSeconds | 0); // KV minimum is 60s
    const p = kv.put(key, JSON.stringify(value), { expirationTtl: ttl });
    // Fire-and-forget so it never adds latency, but use waitUntil (when the
    // worker provided it) so Cloudflare doesn't drop the write at response time.
    if (typeof globalThis.__kvWaitUntil === 'function') globalThis.__kvWaitUntil(p);
  } catch (_) { /* cache write is best-effort */ }
}

// ---- Durable archive storage (Cloudflare KV, no TTL) ----
// Deliberately separate from cacheGet/cachePut above: those always attach an
// expirationTtl, which is right for a cache and fatal for an archive. These
// write without expiry so records survive indefinitely. Same no-op behaviour
// when KV isn't bound.
async function archiveGet(key) {
  if (!kv) return null;
  try { return await kv.get(key, 'json'); } catch (_) { return null; }
}
async function archivePut(key, value) {
  if (!kv) return false;
  try {
    const p = kv.put(key, JSON.stringify(value)); // no expirationTtl — permanent
    if (typeof globalThis.__kvWaitUntil === 'function') globalThis.__kvWaitUntil(p);
    else await p; // outside a request context, make sure it lands
    return true;
  } catch (err) {
    console.error(`[DB] archive write ${key} failed:`, err && err.message);
    return false;
  }
}

// The NflCardDB D1 handle, or null when the binding is absent (local dev, or
// before the database has been created). Callers must treat null as "source
// unavailable" and fall through to another provider rather than erroring.
function getNflDb() { return nflDb; }
function getAssets() { return assets; }
function getPhotos() { return photos; }
function getAI() { return ai; }
function getGameDays() { return gameDays; }

// Durable records, one KV key each, listable by prefix with their metadata
// (no TTL). For data many isolates write at once, which the single-blob
// loadData/saveData would lose to the last writer: the Market Movers
// subscribers. A Map stands in off-Workers and in tests.
const _records = new Map();
async function recordPut(key, value, metadata, ttlSeconds) {
  if (!kv) { _records.set(key, { value: JSON.parse(JSON.stringify(value)), metadata: metadata || null }); return; }
  const opts = {};
  if (metadata) opts.metadata = metadata;
  if (ttlSeconds) opts.expirationTtl = Math.max(60, ttlSeconds | 0);
  await kv.put(key, JSON.stringify(value), Object.keys(opts).length ? opts : undefined);
}
async function recordGet(key) {
  if (!kv) { const r = _records.get(key); return r ? JSON.parse(JSON.stringify(r.value)) : null; }
  try { return await kv.get(key, 'json'); } catch (_) { return null; }
}
async function recordDelete(key) {
  if (!kv) { _records.delete(key); return; }
  await kv.delete(key);
}
async function recordList(prefix) {
  if (!kv) return [..._records.entries()].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, r]) => ({ name, metadata: r.metadata }));
  const out = [];
  let cursor;
  do {
    const page = await kv.list({ prefix, cursor });
    out.push(...page.keys);
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return out;
}

// ---- Keeping several Worker isolates in step (owner bug, Oct 2026) ----
// Cloudflare runs more than one copy of the Worker, and each preloads the
// shared keys once. A login, a sign-up or a Stripe plan written by one copy
// was unknown to the others until they restarted, so a collector who logged
// in was told to log in again by the next request that landed elsewhere (the
// Huddle+ buy button looped on the login box). Two fixes:
//  - refreshKeys re-reads named keys from KV when this copy's view is older
//    than maxAgeMs (not right after this copy wrote them, so its own write is
//    never replaced by an older KV read);
//  - each session also lives under its own key (sess:<token>), so any copy can
//    find a session it has never seen, whatever happened to the shared list.
async function refreshKeys(keys, maxAgeMs) {
  if (!kv) return;
  const now = Date.now();
  const stale = keys.filter(k => !(now - (loadedAt[k] || 0) < maxAgeMs));
  if (!stale.length) return;
  for (const k of stale) loadedAt[k] = now; // one refresh at a time per key
  await Promise.all(stale.map(async (k) => {
    try {
      const v = await kv.get(k, 'json');
      if (v !== null && v !== undefined) cache[k] = v;
    } catch (err) { console.error(`[DB] KV refresh ${k} failed:`, err && err.message); }
  }));
}
// Into this copy's view only, with no KV write: what a lookup found elsewhere.
function cacheOnly(name, data) { cache[name] = data; }
const SESSION_KEY = (token) => `sess:${token}`;
function putSessionRecord(token, rec) {
  if (!kv || !token || !rec) return;
  const ttl = Math.max(60, Math.ceil(((Number(rec.expiresAt) || 0) - Date.now()) / 1000));
  const p = kv.put(SESSION_KEY(token), JSON.stringify(rec), { expirationTtl: ttl, metadata: { u: rec.username } })
    .catch(err => console.error('[DB] session put failed:', err && err.message));
  if (typeof globalThis.__kvWaitUntil === 'function') globalThis.__kvWaitUntil(p);
}
async function getSessionRecord(token) {
  if (!kv || !token) return null;
  try { return await kv.get(SESSION_KEY(token), 'json'); } catch (_) { return null; }
}
function deleteSessionRecord(token) {
  if (!kv || !token) return;
  const p = kv.delete(SESSION_KEY(token)).catch(() => {});
  if (typeof globalThis.__kvWaitUntil === 'function') globalThis.__kvWaitUntil(p);
}
// Every stored session of one account, for signing it out everywhere.
async function deleteSessionRecordsFor(username) {
  if (!kv || !username) return 0;
  const u = String(username).toLowerCase();
  let cursor, n = 0;
  do {
    const page = await kv.list({ prefix: 'sess:', cursor });
    for (const k of page.keys) {
      if (k.metadata && String(k.metadata.u || '').toLowerCase() === u) { await kv.delete(k.name).catch(() => {}); n++; }
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return n;
}

module.exports = { refreshKeys, cacheOnly, putSessionRecord, getSessionRecord, deleteSessionRecord, deleteSessionRecordsFor, recordPut, recordGet, recordList, recordDelete, connectDB, loadData, saveData, loadUserData, saveUserData, deleteUserData, loadUserPhoto, saveUserPhoto, deleteUserPhoto, cacheGet, cachePut, archiveGet, archivePut, getNflDb, getAssets, getPhotos, getAI, getGameDays };
